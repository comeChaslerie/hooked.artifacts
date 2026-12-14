/**
 * Authentication tests
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { ArtifactsServer } from '../server/index.js';
import { createTempArtifactsHome, cleanupTempDir, waitFor, makeHttpRequest as httpRequest } from './utils.js';

describe('Authentication', () => {
  let server;
  let tempDir;
  let port;
  let token;

  before(async () => {
    tempDir = createTempArtifactsHome();
    process.env.ARTIFACTS_HOME = tempDir;
    server = new ArtifactsServer({ port: 0, artifactsHome: tempDir });
    server.init();
    port = await server.start();
    token = server.token;
  });

  after(async () => {
    await server.stop();
    cleanupTempDir(tempDir);
    delete process.env.ARTIFACTS_HOME;
  });

  it('should return 404 without token', async () => {
    const response = await httpRequest(`http://127.0.0.1:${port}/api/artifacts`);
    assert.strictEqual(response.status, 404);
  });

  it('should return 404 with wrong token', async () => {
    const response = await httpRequest(`http://127.0.0.1:${port}/api/artifacts`, {
      headers: { 'X-Artifacts-Token': 'wrong-token' }
    });
    assert.strictEqual(response.status, 404);
  });

  it('should return 404 with invalid Host header', async () => {
    const response = await httpRequest(`http://127.0.0.1:${port}/api/artifacts`, {
      headers: { 'X-Artifacts-Token': token, 'Host': 'example.com' }
    });
    assert.strictEqual(response.status, 404);
  });

  it('should accept valid token and Host', async () => {
    const response = await httpRequest(`http://127.0.0.1:${port}/api/artifacts`, {
      headers: { 'X-Artifacts-Token': token, 'Host': '127.0.0.1' }
    });
    assert.strictEqual(response.status, 200);
    assert(Array.isArray(response.body));
  });

  it('should accept localhost as Host header', async () => {
    const response = await httpRequest(`http://127.0.0.1:${port}/api/artifacts`, {
      headers: { 'X-Artifacts-Token': token, 'Host': 'localhost' }
    });
    assert.strictEqual(response.status, 200);
  });

  it('should return 404 without token on MCP endpoint', async () => {
    const response = await httpRequest(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
    });
    assert.strictEqual(response.status, 404);
  });

  it('should accept valid token on MCP endpoint', async () => {
    const response = await httpRequest(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Artifacts-Token': token },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
    });
    assert.strictEqual(response.status, 200);
    assert(response.body.jsonrpc === '2.0');
    assert(response.body.id === 1);
  });
});

describe('CLI', () => {
  let cliHome;

  before(() => {
    cliHome = createTempArtifactsHome();
  });

  after(() => {
    cleanupTempDir(cliHome);
  });

  // Never throws: resolves with the exit code, even when the CLI fails or runs past the timeout.
  const runCli = (args) => new Promise((resolve) => {
    execFile(process.execPath, ['bin/artifacts.js', ...args], {
      timeout: 5000,
      env: { ...process.env, ARTIFACTS_HOME: cliHome }
    }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
  });

  it('should not have ui command', async () => {
    const { code, stdout, stderr } = await runCli(['ui']);
    assert.strictEqual(code, 1);
    assert(stdout.includes('Usage:') || stderr.includes('Usage:'));
  });

  it('should reject a non-numeric port', async () => {
    const { code, stderr } = await runCli(['serve', '--artifacts-home', cliHome, '--port', 'abc']);
    assert.strictEqual(code, 1);
    assert(stderr.includes('Invalid port: abc'), stderr);
  });

  it('should reject --port without a value', async () => {
    const { code, stderr } = await runCli(['serve', '--artifacts-home', cliHome, '--port']);
    assert.strictEqual(code, 1);
    assert(stderr.includes('--port'), stderr);
  });

  it('should accept a positional port followed by options, and stop on SIGTERM', async () => {
    const child = spawn(process.execPath, ['bin/artifacts.js', 'serve', '0', '--token', 'cli-test-token', '--artifacts-home', cliHome], {
      env: { ...process.env, ARTIFACTS_HOME: cliHome }
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    const exited = once(child, 'exit');

    const started = await waitFor(() => output.includes('Press Ctrl+C'));
    child.kill('SIGTERM');
    const [code] = await exited;

    assert(started, output);
    assert(output.includes('Token: cli-test-token'), output);
    assert.strictEqual(code, 0);
  });
});
