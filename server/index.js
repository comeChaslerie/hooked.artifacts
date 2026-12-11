/**
 * Artifacts Server
 * Main HTTP server that handles /mcp and /api/* endpoints
 */

import { createServer } from 'node:http';
import { URL } from 'node:url';
import { generateToken, validateRequest, writeServerConfig, getArtifactsHome, isValidHost } from './auth.js';
import { initStorage, createArtifact, updateArtifact, getArtifact, getArtifactRaw, listArtifacts, deleteArtifact, listVersions, restoreVersion, addComment, getComments } from './store.js';
import { MCPServer } from './mcp.js';
import createTools from './tools.js';
import { notify } from './notify.js';

const DEFAULT_PORT = 4789;

/**
 * Artifacts Server
 */
export class ArtifactsServer {
  constructor(options = {}) {
    this.port = options.port || 0;
    this.token = options.token || generateToken();
    this.artifactsHome = getArtifactsHome(options.artifactsHome);
    this.server = null;
    this.mcpServer = null;
  }

  init() {
    initStorage(this.artifactsHome);
    writeServerConfig(this.artifactsHome, this.port || DEFAULT_PORT, this.token);
    const tools = createTools(this.artifactsHome);
    this.mcpServer = new MCPServer(this.token, tools);
    this.server = createServer(this.handleRequest.bind(this));
    this.server.on('error', (err) => { console.error('Server error:', err.message); });
  }

  async start() {
    return new Promise((resolve, reject) => {
      this.server.listen(this.port, '127.0.0.1', () => {
        const address = this.server.address();
        this.port = address.port;
        writeServerConfig(this.artifactsHome, this.port, this.token);
        resolve(this.port);
      });
      this.server.on('error', reject);
    });
  }

  async stop() {
    return new Promise((resolve) => {
      if (this.server) {
        this.server.close(() => { notify.closeAll(); resolve(); });
      } else { resolve(); }
    });
  }

  handleRequest(req, res) {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = url.pathname;
    const host = req.headers.host;

    if (!isValidHost(host)) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
      return;
    }

    const token = req.headers['x-artifacts-token'];
    if (!token) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing X-Artifacts-Token header' }));
      return;
    }
    if (token !== this.token) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid token' }));
      return;
    }

    try {
      if (pathname === '/mcp' && req.method === 'POST') {
        this.mcpServer.handlePost(req, res);
      } else if (pathname === '/mcp' && req.method === 'GET') {
        this.mcpServer.handleGet(req, res);
      } else if (pathname.startsWith('/api/')) {
        this.handleApiRequest(req, res, url);
      } else {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not Found');
      }
    } catch (err) {
      console.error('Request error:', err);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    }
  }

  handleApiRequest(req, res, url) {
    const pathname = url.pathname;
    const method = req.method;

    if (pathname === '/api/health' && method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (pathname === '/api/artifacts' && method === 'GET') {
      try {
        const artifacts = listArtifacts(this.artifactsHome);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(artifacts));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    const slugMatch = pathname.match(/^\/api\/artifacts\/([^\/\?]+)$/);
    if (slugMatch && method === 'GET') {
      try {
        const artifact = getArtifact(this.artifactsHome, slugMatch[1]);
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
        const content = getArtifactRaw(this.artifactsHome, rawMatch[1]);
        const metadata = getArtifact(this.artifactsHome, rawMatch[1]);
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
      let body = '';
      req.on('data', chunk => { body += chunk.toString(); });
      req.on('end', () => {
        try {
          const { zone, comment } = JSON.parse(body);
          const result = addComment(this.artifactsHome, commentsMatch[1], zone, comment);
          notify.broadcast('artifacts/comment', { slug: commentsMatch[1], zone, comment, timestamp: new Date().toISOString() });
          res.writeHead(201, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: err.message }));
        }
      });
      return;
    }

    if (commentsMatch && method === 'GET') {
      try {
        const comments = getComments(this.artifactsHome, commentsMatch[1]);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ slug: commentsMatch[1], comments }));
      } catch (err) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    const versionsMatch = pathname.match(/^\/api\/artifacts\/([^\/\?]+)\/versions$/);
    if (versionsMatch && method === 'GET') {
      try {
        const versions = listVersions(this.artifactsHome, versionsMatch[1]);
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
    return {
      port: this.port,
      token: this.token,
      artifactsHome: this.artifactsHome,
      mcpEndpoint: `http://127.0.0.1:${this.port}/mcp`,
      apiEndpoint: `http://127.0.0.1:${this.port}/api`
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
