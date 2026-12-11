/**
 * Test utilities for artifacts
 */

import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

export function createTempArtifactsHome() {
  const tempDir = join(tmpdir(), `artifacts-test-${randomBytes(8).toString('hex')}`);
  mkdirSync(tempDir, { recursive: true, mode: 0o700 });
  return tempDir;
}

export function cleanupTempDir(path) {
  if (existsSync(path)) {
    rmSync(path, { recursive: true, force: true });
  }
}

export function generateTestToken() {
  const bytes = randomBytes(32);
  return bytes.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

export async function waitFor(condition, timeout = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (await condition()) return true;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return false;
}

export function makeHttpRequest(url, options = {}) {
  const { method = 'GET', headers = {}, body = null } = options;
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const useHttps = parsed.protocol === 'https:';
    const request = useHttps ? httpsRequest : httpRequest;
    const opts = {
      hostname: parsed.hostname,
      port: parsed.port || (useHttps ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method,
      headers
    };
    const req = request(opts, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk.toString(); });
      res.on('end', () => {
        try {
          const parsed = data ? JSON.parse(data) : null;
          resolve({ status: res.statusCode, headers: res.headers, body: parsed, text: data });
        } catch {
          resolve({ status: res.statusCode, headers: res.headers, text: data });
        }
      });
    });
    req.on('error', reject);
    if (body) {
      if (typeof body === 'object') {
        req.write(JSON.stringify(body));
      } else {
        req.write(body);
      }
    }
    req.end();
  });
}

export default { createTempArtifactsHome, cleanupTempDir, generateTestToken, waitFor, httpRequest: makeHttpRequest };
