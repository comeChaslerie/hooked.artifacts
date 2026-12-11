/**
 * Artifacts Web App Server
 */

import { createServer } from 'node:http';
import { readFileSync, existsSync, createReadStream, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(__dirname, 'public');

/**
 * App Server - Static file server + proxy to artifacts server
 */
export class AppServer {
  constructor(options = {}) {
    this.port = options.port || 4790;
    this.serverPort = options.serverPort || 4789;
    this.serverToken = options.serverToken || '';
    this.server = null;
  }

  init() {
    this.server = createServer(this.handleRequest.bind(this));
    this.server.on('error', (err) => { console.error('App server error:', err.message); });
  }

  async start() {
    return new Promise((resolve, reject) => {
      this.server.listen(this.port, '127.0.0.1', () => { resolve(this.port); });
      this.server.on('error', reject);
    });
  }

  async stop() {
    return new Promise((resolve) => {
      if (this.server) { this.server.close(resolve); } else { resolve(); }
    });
  }

  handleRequest(req, res) {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = url.pathname;
    const securityHeaders = {
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'"
    };

    try {
      if (pathname.startsWith('/api/')) {
        this.handleProxyRequest(req, res, url);
        return;
      }
      this.handleStaticRequest(req, res, pathname, securityHeaders);
    } catch (err) {
      console.error('Request error:', err);
      if (!res.headersSent) {
        res.writeHead(500, { ...securityHeaders, 'Content-Type': 'text/plain' });
        res.end('Internal Server Error');
      }
    }
  }

  handleProxyRequest(req, res, url) {
    const searchParams = new URLSearchParams(url.search);
    searchParams.delete('token');
    const options = {
      hostname: '127.0.0.1',
      port: this.serverPort,
      path: `${url.pathname}${searchParams.toString() ? '?' + searchParams.toString() : ''}`,
      method: req.method,
      headers: { ...req.headers }
    };
    if (this.serverToken) {
      options.headers['x-artifacts-token'] = this.serverToken;
    }
    delete options.headers.host;

    const proxyReq = httpRequest(options, (proxyRes) => {
      const responseHeaders = { ...proxyRes.headers };
      delete responseHeaders['x-artifacts-token'];
      responseHeaders['Referrer-Policy'] = 'no-referrer';
      responseHeaders['Content-Security-Policy'] = "default-src 'self'";
      res.writeHead(proxyRes.statusCode, responseHeaders);
      proxyRes.pipe(res);
    });

    proxyReq.on('error', (err) => {
      console.error('Proxy error:', err);
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'text/plain', ...securityHeaders });
        res.end('Bad Gateway');
      }
    });

    req.pipe(proxyReq);
  }

  handleStaticRequest(req, res, pathname, securityHeaders) {
    let cleanPath = pathname.replace(/\/+/g, '/').replace(/\/$/, '');
    if (cleanPath === '') cleanPath = '/index.html';
    if (cleanPath.includes('..')) {
      res.writeHead(403, { ...securityHeaders, 'Content-Type': 'text/plain' });
      res.end('Forbidden');
      return;
    }

    let filePath = join(PUBLIC_DIR, cleanPath.substring(1));
    if (!existsSync(filePath) && !filePath.endsWith('.html')) {
      filePath = join(PUBLIC_DIR, cleanPath.substring(1), 'index.html');
    }
    if (!existsSync(filePath) && !cleanPath.endsWith('.html') && !cleanPath.endsWith('/')) {
      filePath = join(PUBLIC_DIR, cleanPath.substring(1) + '.html');
    }
    if (!existsSync(filePath)) {
      filePath = join(PUBLIC_DIR, 'index.html');
    }

    try {
      const stats = statSync(filePath);
      if (!stats.isFile()) throw new Error('Not a file');
      const relativePath = relative(PUBLIC_DIR, filePath);
      if (relativePath.startsWith('..')) throw new Error('Path traversal detected');
      const contentType = this.getContentType(filePath);
      res.writeHead(200, { ...securityHeaders, 'Content-Type': contentType, 'Content-Length': stats.size });
      const fileStream = createReadStream(filePath);
      fileStream.pipe(res);
    } catch (err) {
      const indexPath = join(PUBLIC_DIR, 'index.html');
      if (existsSync(indexPath) && !filePath.endsWith('index.html')) {
        this.serveFile(indexPath, req, res, securityHeaders);
        return;
      }
      if (!res.headersSent) {
        res.writeHead(404, { ...securityHeaders, 'Content-Type': 'text/plain' });
        res.end('Not Found');
      }
    }
  }

  serveFile(path, req, res, securityHeaders) {
    try {
      const stats = statSync(path);
      const contentType = this.getContentType(path);
      res.writeHead(200, { ...securityHeaders, 'Content-Type': contentType, 'Content-Length': stats.size });
      const fileStream = createReadStream(path);
      fileStream.pipe(res);
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { ...securityHeaders, 'Content-Type': 'text/plain' });
        res.end('Internal Server Error');
      }
    }
  }

  getContentType(path) {
    const ext = path.substring(path.lastIndexOf('.') + 1).toLowerCase();
    const types = {
      html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8',
      css: 'text/css; charset=utf-8', js: 'application/javascript; charset=utf-8',
      json: 'application/json; charset=utf-8', mjs: 'application/javascript; charset=utf-8',
      png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
      gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
      ico: 'image/x-icon', txt: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8'
    };
    return types[ext] || 'application/octet-stream';
  }
}

export async function createAppServer(options = {}) {
  const server = new AppServer(options);
  server.init();
  await server.start();
  return server;
}

export default AppServer;
