/**
 * Server lifecycle tests
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { request } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { ArtifactsServer } from '../server/index.js';
import { createTempArtifactsHome, cleanupTempDir } from './utils.js';

function openSseStream(port, token) {
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1',
      port,
      path: '/mcp',
      method: 'GET',
      headers: { 'X-Artifacts-Token': token, Host: `127.0.0.1:${port}` }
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
    const sse = await openSseStream(port, server.token);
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

  it('should keep server.json pointing to the running server when another start fails', async () => {
    const running = new ArtifactsServer({ port: 0, artifactsHome: tempDir });
    running.init();
    const port = await running.start();
    const conflicting = new ArtifactsServer({ port, artifactsHome: tempDir });
    conflicting.init();
    try {
      await assert.rejects(conflicting.start(), { code: 'EADDRINUSE' });
      const config = JSON.parse(readFileSync(join(tempDir, 'server.json'), 'utf-8'));
      assert.strictEqual(config.token, running.token);
    } finally {
      await running.stop();
    }
  });
});
