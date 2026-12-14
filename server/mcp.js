/**
 * MCP (Model Context Protocol) server implementation
 * Handles JSON-RPC 2.0 requests and SSE connections
 * Implements: initialize, ping, tools/list, tools/call
 * Notifications (per user): artifacts/comment, artifacts/updated
 */

import { notify } from './notify.js';
import { sendTooManyRequests } from './limits.js';

const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

// Protocol methods we answer with an empty result (not an error) so MCP clients
// (pi, Claude Code, …) don't fail the whole handshake.
const EMPTY_RESULT_METHODS = {
  'resources/list': { resources: [] },
  'resources/templates/list': { resourceTemplates: [] },
  'prompts/list': { prompts: [] },
  'roots/list': { roots: [] },
  'logging/setLevel': {},
  'completion/complete': { completion: { values: [] } },
};

const TOOLS_LIST = [
  { name: 'artifacts_create', description: 'Create a new artifact',
    inputSchema: { type: 'object', properties: {
      name: { type: 'string' }, type: { type: 'string', enum: ['html','markdown','svg','image'] },
      content: { type: 'string' }
    }, required: ['name','type','content'] }},
  { name: 'artifacts_update', description: 'Update an artifact',
    inputSchema: { type: 'object', properties: {
      slug: { type: 'string' }, content: { type: 'string' }
    }, required: ['slug','content'] }},
  { name: 'artifacts_get', description: 'Get artifact',
    inputSchema: { type: 'object', properties: { slug: { type: 'string' } }, required: ['slug'] }},
  { name: 'artifacts_list', description: 'List all artifacts',
    inputSchema: { type: 'object', properties: {} }},
  { name: 'artifacts_delete', description: 'Delete artifact',
    inputSchema: { type: 'object', properties: { slug: { type: 'string' } }, required: ['slug'] }},
  { name: 'artifacts_open', description: 'Get artifact URL',
    inputSchema: { type: 'object', properties: { slug: { type: 'string' } }, required: ['slug'] }},
  { name: 'artifacts_list_versions', description: 'List artifact versions',
    inputSchema: { type: 'object', properties: { slug: { type: 'string' } }, required: ['slug'] }},
  { name: 'artifacts_restore_version', description: 'Restore artifact version',
    inputSchema: { type: 'object', properties: {
      slug: { type: 'string' }, version: { type: 'number' }
    }, required: ['slug','version'] }},
];

/**
 * MCP Server - handles POST /mcp and GET /mcp (SSE)
 *
 * Holds no user state: the caller authenticates each request and passes a context
 * { username, isAuthorized, tools } where tools is bound to that user's directory.
 */
export class MCPServer {
  /**
   * @param {{ bodyReader: import('./limits.js').BodyReader, rateLimiter: import('./limits.js').RateLimiter }} limits
   *   rateLimiter has already counted the HTTP request itself; a batch adds its other messages.
   */
  constructor({ bodyReader, rateLimiter }) {
    this.bodyReader = bodyReader;
    this.rateLimiter = rateLimiter;
  }

  /**
   * Handle POST /mcp - JSON-RPC request
   */
  async handlePost(req, res, context) {
    const body = await this.bodyReader.readOrRespond(req, res, context.username);
    if (body === null) return;
    try {
      let request;
      try {
        request = JSON.parse(body);
      } catch {
        this.writeJson(res, { jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null });
        return;
      }
      // JSON-RPC batch: array of requests → array of responses (HTTP 200)
      if (Array.isArray(request)) {
        if (request.length > 1) {
          const rateLimit = this.rateLimiter.consume(context.username, request.length - 1);
          if (!rateLimit.allowed) return sendTooManyRequests(res, rateLimit.retryAfterSeconds);
        }
        const responses = [];
        for (const r of request) {
          const resp = await this.dispatch(r, context);
          if (resp) responses.push(resp);
        }
        if (responses.length) this.writeJson(res, responses);
        else this.writeAccepted(res);
        return;
      }
      const resp = await this.dispatch(request, context);
      if (resp) this.writeJson(res, resp);
      else this.writeAccepted(res);
    } catch (err) {
      // An unhandled rejection here would stop the process for every account.
      console.error('MCP error:', err);
      if (!res.headersSent) this.writeJson(res, { jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null });
    }
  }

  // Notifications get no JSON-RPC response, but the HTTP request must still end:
  // the MCP Streamable HTTP transport expects 202 Accepted with no body.
  writeAccepted(res) {
    res.writeHead(202);
    res.end();
  }

  /**
   * Handle GET /mcp - SSE connection
   */
  handleGet(req, res, { username, isAuthorized }) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive'
    });
    notify.addClient(res, req, { username, isAuthorized });
    res.write('data: {"jsonrpc":"2.0","method":"server/connected","params":{}}\n\n');
  }

  writeJson(res, obj) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(obj));
  }

  /**
   * Dispatch a single JSON-RPC request, returning the response object.
   * Returns null for notifications (no response per JSON-RPC spec).
   */
  async dispatch(request, context) {
    if (!request || typeof request !== 'object' || Array.isArray(request)
        || request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
      return { jsonrpc: '2.0', error: { code: -32600, message: 'Invalid Request' }, id: request?.id ?? null };
    }
    const method = request.method;
    const params = request.params || {};
    const id = request.id ?? 1;

    switch (method) {
      case 'initialize': return this.handleInitialize(id, params);
      case 'ping': return { jsonrpc: '2.0', id, result: {} };
      case 'tools/list': return { jsonrpc: '2.0', id, result: { tools: TOOLS_LIST } };
      case 'tools/call': return await this.handleToolsCall(id, params, context.tools);
      default:
        if (process.env.ARTIFACTS_MCP_DEBUG) console.error('[mcp] unhandled method:', method);
        if (method.startsWith('notifications/')) return null; // notifications: no response
        if (EMPTY_RESULT_METHODS[method]) {
          return { jsonrpc: '2.0', id, result: EMPTY_RESULT_METHODS[method] };
        }
        return { jsonrpc: '2.0', error: { code: -32601, message: 'Method not found' }, id };
    }
  }

  handleInitialize(id, params) {
    const requested = params?.protocolVersion;
    const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[0];
    return {
      jsonrpc: '2.0', id,
      result: {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'artifacts', version: '1.0.0' }
      }
    };
  }

  async handleToolsCall(id, params, tools) {
    const toolName = params?.name;
    const toolArgs = params?.arguments || {};
    if (!toolName) return { jsonrpc: '2.0', error: { code: -32602, message: 'name is required' }, id };
    // Unknown tool → Method not found (-32601), per JSON-RPC convention
    if (!TOOLS_LIST.some(t => t.name === toolName)) {
      return { jsonrpc: '2.0', error: { code: -32601, message: `Unknown tool: ${toolName}` }, id };
    }
    try {
      const result = await tools.executeTool(toolName, toolArgs);
      // MCP spec: result.content must be an array of content blocks; structuredContent
      // carries the raw JSON value for clients that read it (pi, Claude Code, …).
      const isPlainObject = result !== null && typeof result === 'object' && !Array.isArray(result);
      return {
        jsonrpc: '2.0', id,
        result: {
          content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result) }],
          ...(isPlainObject ? { structuredContent: result } : {}),
        },
      };
    } catch (err) {
      return { jsonrpc: '2.0', error: { code: -32603, message: err.message || 'Internal error' }, id };
    }
  }
}

export default MCPServer;
