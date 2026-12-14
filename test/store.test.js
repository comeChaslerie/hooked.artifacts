/**
 * Storage tests
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { ArtifactsServer } from '../server/index.js';
import { addUser } from '../server/users.js';
import { initStorage, getArtifactMetadata, createArtifact, listArtifacts } from '../server/store.js';
import { createTempArtifactsHome, cleanupTempDir, makeHttpRequest as httpRequest } from './utils.js';

describe('Storage', () => {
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
    token = addUser(tempDir, 'test');
  });

  after(async () => {
    await server.stop();
    cleanupTempDir(tempDir);
    delete process.env.ARTIFACTS_HOME;
  });

  const request = (path, options = {}) => {
    return httpRequest(`http://127.0.0.1:${port}${path}`, {
      ...options,
      headers: { Authorization: `Bearer ${token}`, ...(options.headers || {}) }
    });
  };

  describe('Health', () => {
    it('should return health status', async () => {
      const response = await request('/api/health');
      assert.strictEqual(response.status, 200);
      assert.deepStrictEqual(response.body, { ok: true });
    });
  });

  describe('Create', () => {
    it('should create an artifact via MCP', async () => {
      const response = await httpRequest(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'artifacts_create',
            arguments: { name: 'Test Artifact', type: 'html', content: '<h1>Hello</h1>' }
          }
        })
      });
      assert.strictEqual(response.status, 200);
      assert(response.body.result.structuredContent.slug);
    });

    it('should handle slug collision', async () => {
      const r1 = await httpRequest(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          jsonrpc: '2.0', id: 1, method: 'tools/call',
          params: { name: 'artifacts_create', arguments: { name: 'coll-test', type: 'html', content: '<h1>1</h1>' } }
        })
      });
      const s1 = r1.body.result.structuredContent.slug;
      const r2 = await httpRequest(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          jsonrpc: '2.0', id: 2, method: 'tools/call',
          params: { name: 'artifacts_create', arguments: { name: 'coll-test', type: 'html', content: '<h1>2</h1>' } }
        })
      });
      const s2 = r2.body.result.structuredContent.slug;
      assert.notStrictEqual(s1, s2);
      assert(s1.endsWith('-2') || s2.endsWith('-2'));
    });
  });

  describe('List', () => {
    it('should list artifacts', async () => {
      const response = await request('/api/artifacts');
      assert.strictEqual(response.status, 200);
      assert(Array.isArray(response.body));
    });
  });

  describe('Get', () => {
    it('should get artifact by slug', async () => {
      const cr = await httpRequest(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          jsonrpc: '2.0', id: 1, method: 'tools/call',
          params: { name: 'artifacts_create', arguments: { name: 'GetTest', type: 'markdown', content: '# Test' } }
        })
      });
      const slug = cr.body.result.structuredContent.slug;
      const response = await request(`/api/artifacts/${slug}`);
      assert.strictEqual(response.status, 200);
      assert.strictEqual(response.body.slug, slug);
      assert.strictEqual(response.body.name, 'GetTest');
      assert.strictEqual(response.body.content, '# Test');
    });
  });

  describe('Raw', () => {
    it('should get raw artifact content', async () => {
      const cr = await httpRequest(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          jsonrpc: '2.0', id: 1, method: 'tools/call',
          params: { name: 'artifacts_create', arguments: { name: 'RawTest', type: 'html', content: '<h1>Raw</h1>' } }
        })
      });
      const slug = cr.body.result.structuredContent.slug;
      const response = await request(`/api/artifacts/${slug}/raw`);
      assert.strictEqual(response.status, 200);
      assert(response.text.includes('<h1>Raw</h1>'));
    });
  });

  describe('Comments', () => {
    it('should add and get comments', async () => {
      const cr = await httpRequest(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          jsonrpc: '2.0', id: 1, method: 'tools/call',
          params: { name: 'artifacts_create', arguments: { name: 'CommentTest', type: 'html', content: '<h1>C</h1>' } }
        })
      });
      const slug = cr.body.result.structuredContent.slug;
      const cm = await request(`/api/artifacts/${slug}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ zone: { type: 'html', selector: 'h1', text: 'C' }, comment: 'Test comment' })
      });
      assert.strictEqual(cm.status, 201);
      const cg = await request(`/api/artifacts/${slug}/comments`);
      assert.strictEqual(cg.status, 200);
      assert(cg.body.comments.length >= 1);
      assert.strictEqual(cg.body.comments[0].comment, 'Test comment');
    });
  });
});

describe('Storage: inherited Object properties', () => {
  let home;

  before(() => {
    home = createTempArtifactsHome();
    initStorage(home);
  });

  after(() => { cleanupTempDir(home); });

  it('does not take an Object.prototype property for an artifact', () => {
    assert.strictEqual(getArtifactMetadata(home, '__proto__'), null);
    assert.strictEqual(getArtifactMetadata(home, 'constructor'), null);
  });

  it('stores an artifact named __proto__ under another slug', () => {
    const { slug } = createArtifact(home, '__proto__', 'markdown', 'x');
    assert.strictEqual(slug, '__proto__-2');
    assert(listArtifacts(home).some(a => a.slug === slug));
  });
});
