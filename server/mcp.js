/**
 * MCP server - JSON-RPC 2.0 over HTTP with SSE
 */

import { isValidHost } from './auth.js';
import { notify } from './notify.js';

export class MCPServer {
  constructor(token, tools) {
    this.token = token;
    this.tools = tools;
  }

  async handlePost(req, res) {
    const requestToken = req.headers['x-artifacts-token'];
    if (!requestToken || requestToken !== this.token) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
      return;
    }
    const host = req.headers.host;
    if (!isValidHost(host)) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
      return;
    }

    let body = '';
    req.on('data', chunk => { body += chunk.toString(); });
    req.on('end', async () => {
      try {
        let message;
        try { message = JSON.parse(body); }
        catch (err) {
          this.sendErrorResponse(res, -32700, 'Parse error');
          return;
        }
        const response = await this.handleMessage(message);
        if (response === null) {
          res.writeHead(204);
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
        res.end(JSON.stringify(Array.isArray(response) ? response : response));
      } catch (err) {
        this.sendErrorResponse(res, -32603, err.message);
      }
    });
    req.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end('Bad Request');
      }
    });
  }

  handleGet(req, res) {
    const requestToken = req.headers['x-artifacts-token'];
    if (!requestToken || requestToken !== this.token) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
      return;
    }
    const host = req.headers.host;
    if (!isValidHost(host)) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Cache-Control'
    });

    const keepAlive = setInterval(() => {
      try { res.write(': keep-alive\n\n'); } catch { clearInterval(keepAlive); }
    }, 30000);

    notify.addClient(res, req);
    const handshake = JSON.stringify({
      jsonrpc: '2.0',
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {}, notifications: ['artifacts/comment', 'artifacts/updated'] },
        serverInfo: { name: 'artifacts', version: '1.0.0' }
      }
    });
    res.write(`data: ${handshake}\n\n`);

    req.on('close', () => { clearInterval(keepAlive); notify.removeClient({ res, req }); });
    req.on('aborted', () => { clearInterval(keepAlive); notify.removeClient({ res, req }); });
  }

  async handleMessage(message) {
    if (Array.isArray(message)) {
      const responses = await Promise.all(message.map(m => this.handleSingleMessage(m)));
      return responses.filter(r => r !== null);
    }
    return this.handleSingleMessage(message);
  }

  async handleSingleMessage(message) {
    const { jsonrpc, id, method, params } = message;
    if (jsonrpc !== '2.0') {
      return this.createErrorResponse(id, -32600, 'Invalid JSON-RPC version');
    }
    if (id === undefined || id === null) return null;

    try {
      switch (method) {
        case 'initialize': return this.handleInitialize(id, params);
        case 'ping': return this.handlePing(id);
        case 'tools/list': return this.handleToolsList(id);
        case 'tools/call': return await this.handleToolsCall(id, params);
        default: return this.createErrorResponse(id, -32601, `Method not found: ${method}`);
      }
    } catch (err) {
      return this.createErrorResponse(id, -32603, err.message);
    }
  }

  handleInitialize(id, params) {
    return {
      jsonrpc: '2.0', id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {}, notifications: ['artifacts/comment', 'artifacts/updated'] },
        serverInfo: { name: 'artifacts', version: '1.0.0' }
      }
    };
  }

  handlePing(id) {
    return { jsonrpc: '2.0', id, result: {} };
  }

  handleToolsList(id) {
    const tools = Object.entries(this.tools).map(([name, def]) => ({
      name, description: def.description || '',
      inputSchema: def.inputSchema || { type: 'object', properties: {} }
    }));
    return { jsonrpc: '2.0', id, result: { tools } };
  }

  async handleToolsCall(id, params) {
    const { name, arguments: args } = params;
    const tool = this.tools[name];
    if (!tool) {
      return this.createErrorResponse(id, -32601, `Tool not found: ${name}`);
    }
    try {
      const result = await tool.handler(args);
      this.maybeBroadcastNotification(name, args, result);
      return { jsonrpc: '2.0', id, result: { content: result, isError: false } };
    } catch (err) {
      return { jsonrpc: '2.0', id, result: { content: { error: err.message }, isError: true } };
    }
  }

  maybeBroadcastNotification(toolName, args, result) {
    switch (toolName) {
      case 'artifacts_create':
      case 'artifacts_update':
      case 'artifacts_delete':
      case 'artifacts_restore_version':
        if (args.slug) {
          notify.broadcast('artifacts/updated', { slug: args.slug, timestamp: new Date().toISOString() });
        }
        break;
    }
  }

  createErrorResponse(id, code, message) {
    return { jsonrpc: '2.0', id, error: { code, message } };
  }

  sendErrorResponse(res, code, message) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code, message } }));
  }
}

export default MCPServer;
