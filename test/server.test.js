/**
 * Server lifecycle tests
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import { readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { request } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { ArtifactsServer, createServerAsync } from '../server/index.js';
import { addUser } from '../server/users.js';
import { createTempArtifactsHome, cleanupTempDir, makeHttpRequest } from './utils.js';

function openSseStream(port, token) {
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1',
      port,
      path: '/mcp',
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Host: `127.0.0.1:${port}` }
    }, (res) => res.once('data', () => resolve(req)));
    req.on('error', reject);
    req.end();
  });
}

describe('Server lifecycle', () => {
  let tempDir;

  beforeEach(() => {
    tempDir = createTempArtifactsHome();
    process.env.ARTIFACTS_HOME = tempDir;
  });

  afterEach(() => {
    cleanupTempDir(tempDir);
    delete process.env.ARTIFACTS_HOME;
  });

  it('should stop while an SSE client is connected', async () => {
    const server = new ArtifactsServer({ port: 0, artifactsHome: tempDir });
    server.init();
    const port = await server.start();
    const sse = await openSseStream(port, addUser(tempDir, 'test'));
    try {
      const outcome = await Promise.race([
        server.stop().then(() => 'stopped'),
        delay(1000).then(() => 'timeout')
      ]);
      assert.strictEqual(outcome, 'stopped');
    } finally {
      sse.destroy();
    }
  });

  it('should write a server.json endpoint that answers with --host localhost', async () => {
    const token = addUser(tempDir, 'test');
    const server = await createServerAsync({ port: 0, host: 'localhost', artifactsHome: tempDir });
    try {
      const { endpoint } = JSON.parse(readFileSync(join(tempDir, 'server.json'), 'utf-8'));
      const response = await makeHttpRequest(`${endpoint}/api/health`, { headers: { Authorization: `Bearer ${token}` } });
      assert.strictEqual(response.status, 200);
    } finally {
      await server.stop();
    }
  });

  it('should keep server.json pointing to the running server when another start fails', async () => {
    const running = new ArtifactsServer({ port: 0, artifactsHome: tempDir });
    running.init();
    const port = await running.start();
    const conflicting = new ArtifactsServer({ port, artifactsHome: tempDir });
    conflicting.init();
    try {
      await assert.rejects(conflicting.start(), { code: 'EADDRINUSE' });
      const config = JSON.parse(readFileSync(join(tempDir, 'server.json'), 'utf-8'));
      assert.deepStrictEqual(config, {
        endpoint: `http://127.0.0.1:${port}`,
        mcpEndpoint: `http://127.0.0.1:${port}/mcp`
      });
    } finally {
      await running.stop();
    }
  });

  it('should restore a version after ARTIFACTS_HOME was moved', async () => {
    const token = addUser(tempDir, 'test');
    const callTool = async (port, name, args) => {
      const response = await makeHttpRequest(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }
      });
      assert.ifError(response.body.error);
      return response.body.result.structuredContent;
    };

    const before = new ArtifactsServer({ port: 0, artifactsHome: tempDir });
    before.init();
    const { slug } = await callTool(await before.start(), 'artifacts_create', { name: 'Moved', type: 'markdown', content: 'v1' });
    await callTool(before.port, 'artifacts_update', { slug, content: 'v2' });
    await before.stop();

    const movedHome = `${tempDir}-moved`;
    renameSync(tempDir, movedHome);
    tempDir = movedHome; // cleaned up by afterEach

    const after = new ArtifactsServer({ port: 0, artifactsHome: movedHome });
    after.init();
    const port = await after.start();
    try {
      await callTool(port, 'artifacts_restore_version', { slug, version: 1 });
      assert.strictEqual((await callTool(port, 'artifacts_get', { slug })).content, 'v1');
    } finally {
      await after.stop();
    }
  });
});
