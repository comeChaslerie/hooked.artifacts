/**
 * Test utilities for artifacts
 */

import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const CLI_PATH = fileURLToPath(new URL('../bin/artifacts.js', import.meta.url));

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

// Starts the CLI as a user would. `exited` is created right away so an early exit is never missed.
export function spawnCli(args, env = {}) {
  const child = spawn(process.execPath, [CLI_PATH, ...args], { env: { ...process.env, ...env } });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  return { child, output: () => output, exited: once(child, 'exit') };
}

export default { createTempArtifactsHome, cleanupTempDir, generateTestToken, waitFor, httpRequest: makeHttpRequest };
