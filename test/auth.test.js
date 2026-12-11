/**
 * Authentication tests
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { ArtifactsServer } from '../server/index.js';
import { createTempArtifactsHome, cleanupTempDir, makeHttpRequest as httpRequest } from './utils.js';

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
