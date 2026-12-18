/**
 * Artifacts Server
 * Main HTTP server that handles /mcp and /api/* endpoints
 */

import { createServer } from 'node:http';
import { URL } from 'node:url';
import { mkdirSync } from 'node:fs';
import {
  DEFAULT_LISTEN_HOST, getArtifactsHome, buildAllowedHosts, isAllowedHost, getBearerToken, getLocalEndpoint, writeServerConfig
} from './auth.js';
import {
  getArtifact, getArtifactRaw, listArtifacts, listVersions, listHistory, addComment, getComments,
  getArtifactMetadata, currentVersion, updateArtifact, editArtifactText, convertArtifactBlocks, moveArtifactElement,
  restoreVersion, VersionConflictError
} from './store.js';
import { TextEditError } from './text-edits.js';
import { BLOCK_TYPES, parseBlocks } from './markdown-blocks.js';
import { BlockConversionError } from './block-conversions.js';
import { ElementMoveError, withElementIds } from './element-moves.js';
import { findUserByToken, findUserByTokenSha256, getUserHome } from './users.js';
import { MCPServer } from './mcp.js';
import createTools from './tools.js';
import { notify } from './notify.js';
import {
  BodyReader, DEFAULT_MAX_BODY_SIZE, DEFAULT_RATE_LIMIT, RateLimiter, sendTooManyRequests
} from './limits.js';

/**
 * Artifacts Server
 */
export class ArtifactsServer {
  constructor(options = {}) {
    this.port = options.port || 0;
    this.host = options.host || DEFAULT_LISTEN_HOST;
    this.allowedHosts = buildAllowedHosts(this.host, options.allowedHosts);
    this.artifactsHome = getArtifactsHome(options.artifactsHome);
    this.bodyReader = new BodyReader({ maxBodySize: options.maxBodySize ?? DEFAULT_MAX_BODY_SIZE });
    this.rateLimiter = new RateLimiter({ limit: options.rateLimit ?? DEFAULT_RATE_LIMIT });
    this.server = null;
    this.mcpServer = null;
  }

  init() {
    mkdirSync(this.artifactsHome, { recursive: true, mode: 0o700 });
    this.mcpServer = new MCPServer({ bodyReader: this.bodyReader, rateLimiter: this.rateLimiter });
    this.server = createServer(this.handleRequest.bind(this));
    this.server.on('error', (err) => { console.error('Server error:', err.message); });
  }

  async start() {
    return new Promise((resolve, reject) => {
      this.server.listen(this.port, this.host, () => {
        const address = this.server.address();
        this.port = address.port;
        writeServerConfig(this.artifactsHome, this.getEndpoint());
        resolve(this.port);
      });
      this.server.on('error', reject);
    });
  }

  async stop() {
    return new Promise((resolve) => {
      if (this.server) {
        // SSE streams never end on their own: close them first, or server.close() waits forever.
        notify.closeAll();
        this.server.close(() => resolve());
      } else { resolve(); }
    });
  }

  getEndpoint() {
    return getLocalEndpoint(this.host, this.port);
  }

  /**
   * Resolves the user from the bearer token, and only from it: never from a tool
   * argument, a URL parameter or another header. Returns null when unauthenticated.
   */
  authenticate(req) {
    const user = findUserByToken(this.artifactsHome, getBearerToken(req));
    if (!user) return null;
    const userHome = getUserHome(this.artifactsHome, user.name);
    return {
      username: user.name,
      userHome,
      tools: createTools(userHome, user.name),
      // Re-checked by long-lived SSE streams: false once the token is renewed or the account removed.
      isAuthorized: () => findUserByTokenSha256(this.artifactsHome, user.tokenSha256)?.name === user.name
    };
  }

  handleRequest(req, res) {
    // Never confirm the port is live: a rejected Host or token gets the same 404 as an unknown route.
    if (!isAllowedHost(req.headers.host, this.allowedHosts)) return this.notFound(res);
    const context = this.authenticate(req);
    if (!context) return this.notFound(res);
    // Keyed by user, not by IP: behind `tailscale serve` or a proxy every request comes from 127.0.0.1.
    const rateLimit = this.rateLimiter.consume(context.username);
    if (!rateLimit.allowed) return sendTooManyRequests(res, rateLimit.retryAfterSeconds);

    // Fixed base: the Host header is only used for the allowlist check above.
    let url;
    try { url = new URL(req.url || '/', 'http://localhost'); } catch { return this.notFound(res); }
    const pathname = url.pathname;

    try {
      if (pathname === '/mcp' && req.method === 'POST') {
        this.mcpServer.handlePost(req, res, context);
      } else if (pathname === '/mcp' && req.method === 'GET') {
        this.mcpServer.handleGet(req, res, context);
      } else if (pathname.startsWith('/api/')) {
        this.handleApiRequest(req, res, url, context);
      } else {
        this.notFound(res);
      }
    } catch (err) {
      console.error('Request error:', err);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    }
  }

  notFound(res) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
  }

  handleApiRequest(req, res, url, { username, userHome }) {
    const pathname = url.pathname;
    const method = req.method;

    if (pathname === '/api/health' && method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (pathname === '/api/artifacts' && method === 'GET') {
      try {
        const artifacts = listArtifacts(userHome);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(artifacts));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    const slugMatch = pathname.match(/^\/api\/artifacts\/([^\/\?]+)$/);
    if (slugMatch && method === 'PUT') {
      this.handleUserEdit(req, res, slugMatch[1], { username, userHome }, ({ content, baseVersion }) => {
        if (typeof content !== 'string') throw new Error('content must be a string');
        updateArtifact(userHome, slugMatch[1], content, { by: 'user', baseVersion });
      });
      return;
    }

    if (slugMatch && method === 'PATCH') {
      this.handleUserEdit(req, res, slugMatch[1], { username, userHome }, ({ edits, blocks, move, baseVersion }) => {
        const given = [edits, blocks, move].filter((change) => change !== undefined);
        if (given.length > 1) throw new Error('Pass only one of edits, blocks and move');
        const options = { by: 'user', baseVersion };
        if (blocks !== undefined) convertArtifactBlocks(userHome, slugMatch[1], blocks, options);
        else if (move !== undefined) moveArtifactElement(userHome, slugMatch[1], move, options);
        else editArtifactText(userHome, slugMatch[1], edits, options);
      });
      return;
    }

    if (slugMatch && method === 'GET') {
      try {
        const artifact = getArtifact(userHome, slugMatch[1]);
        if (artifact.type === 'markdown') Object.assign(artifact, { blockTypes: BLOCK_TYPES, blocks: parseBlocks(artifact.content) });
        if (artifact.type === 'html' && url.searchParams.get('elementIds') === '1') artifact.content = withElementIds(artifact.content);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(artifact));
      } catch (err) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    const rawMatch = pathname.match(/^\/api\/artifacts\/([^\/\?]+)\/raw$/);
    if (rawMatch && method === 'GET') {
      try {
        const content = getArtifactRaw(userHome, rawMatch[1]);
        const metadata = getArtifact(userHome, rawMatch[1]);
        const contentType = this.getContentType(metadata.type, metadata.ext);
        res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': content.length });
        res.end(content);
      } catch (err) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    const commentsMatch = pathname.match(/^\/api\/artifacts\/([^\/\?]+)\/comments$/);
    if (commentsMatch && method === 'POST') {
      this.handleAddComment(req, res, commentsMatch[1], { username, userHome });
      return;
    }

    if (commentsMatch && method === 'GET') {
      try {
        const comments = getComments(userHome, commentsMatch[1]);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ slug: commentsMatch[1], comments }));
      } catch (err) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    const restoreMatch = pathname.match(/^\/api\/artifacts\/([^\/\?]+)\/restore$/);
    if (restoreMatch && method === 'POST') {
      this.handleUserEdit(req, res, restoreMatch[1], { username, userHome }, ({ version, baseVersion }) => {
        if (!Number.isInteger(version)) throw new Error('version must be an integer');
        restoreVersion(userHome, restoreMatch[1], version, { by: 'user', baseVersion });
      });
      return;
    }

    const historyMatch = pathname.match(/^\/api\/artifacts\/([^\/\?]+)\/history$/);
    if (historyMatch && method === 'GET') {
      try {
        const history = listHistory(userHome, historyMatch[1]);
        this.sendJson(res, 200, { slug: historyMatch[1], version: history[0].version, history });
      } catch (err) {
        this.sendJson(res, 404, { error: err.message });
      }
      return;
    }

    const versionsMatch = pathname.match(/^\/api\/artifacts\/([^\/\?]+)\/versions$/);
    if (versionsMatch && method === 'GET') {
      try {
        const versions = listVersions(userHome, versionsMatch[1]);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ slug: versionsMatch[1], versions }));
      } catch (err) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  }

  async handleAddComment(req, res, slug, { username, userHome }) {
    const body = await this.bodyReader.readOrRespond(req, res, username);
    if (body === null) return;
    try {
      const { zone, comment } = JSON.parse(body);
      const result = addComment(userHome, slug, zone, comment);
      notify.notifyComment(username, slug, zone, comment);
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
  }

  /**
   * A person's edit from a front end. `write(input)` applies it to the store; it throws a plain
   * Error on invalid input. Every edit says which version it was made on (`baseVersion`), so
   * that one made on a page the agent has since rewritten is refused instead of erasing the agent's work.
   */
  async handleUserEdit(req, res, slug, { username, userHome }, write) {
    const body = await this.bodyReader.readOrRespond(req, res, username);
    if (body === null) return;
    let input;
    try { input = JSON.parse(body); } catch { return this.sendJson(res, 400, { error: 'The body must be JSON' }); }
    if (!Number.isInteger(input?.baseVersion)) {
      return this.sendJson(res, 400, { error: 'baseVersion is required: the version the edit was made on' });
    }
    if (!getArtifactMetadata(userHome, slug)) return this.sendJson(res, 404, { error: `Artifact not found: ${slug}` });
    // Nothing may escape: the caller does not await, and an unhandled rejection stops the server.
    try {
      write(input);
      notify.notifyUpdated(username, slug, 'user');
      const metadata = getArtifactMetadata(userHome, slug);
      this.sendJson(res, 200, { slug, version: currentVersion(metadata), updatedAt: metadata.updatedAt });
    } catch (err) {
      if (err instanceof VersionConflictError) return this.sendJson(res, 409, { error: err.message, version: err.currentVersion });
      if (err instanceof TextEditError) return this.sendJson(res, 422, { error: err.message, edit: err.edit, matches: err.matches });
      if (err instanceof BlockConversionError) return this.sendJson(res, 422, { error: err.message, block: err.block });
      if (err instanceof ElementMoveError) return this.sendJson(res, 422, { error: err.message });
      this.sendJson(res, 400, { error: err.message });
    }
  }

  sendJson(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  }

  getContentType(type, ext) {
    switch (type) {
      case 'html': return 'text/html';
      case 'markdown': return 'text/markdown';
      case 'svg': return 'image/svg+xml';
      case 'image':
        switch (ext) {
          case '.png': return 'image/png';
          case '.jpg':
          case '.jpeg': return 'image/jpeg';
          case '.webp': return 'image/webp';
          case '.gif': return 'image/gif';
          default: return 'application/octet-stream';
        }
      default: return 'application/octet-stream';
    }
  }

  getInfo() {
    const endpoint = this.getEndpoint();
    return {
      port: this.port,
      host: this.host,
      maxBodySize: this.bodyReader.maxBodySize,
      rateLimit: this.rateLimiter.limit,
      artifactsHome: this.artifactsHome,
      mcpEndpoint: `${endpoint}/mcp`,
      apiEndpoint: `${endpoint}/api`
    };
  }
}

export async function createServerAsync(options = {}) {
  const server = new ArtifactsServer(options);
  server.init();
  await server.start();
  return server;
}

export default ArtifactsServer;
