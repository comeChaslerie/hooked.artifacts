/**
 * Edits from a front end over REST (PUT, PATCH, restore), and how agents learn about them
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { EventEmitter } from 'node:events';
import { ArtifactsServer } from '../server/index.js';
import { addUser } from '../server/users.js';
import { notify } from '../server/notify.js';
import { createTempArtifactsHome, cleanupTempDir, makeHttpRequest } from './utils.js';

describe('Edits over REST', () => {
  let server;
  let home;
  let token;

  before(async () => {
    home = createTempArtifactsHome();
    token = addUser(home, 'alice');
    server = new ArtifactsServer({ port: 0, artifactsHome: home });
    server.init();
    await server.start();
  });

  after(async () => {
    await server.stop();
    cleanupTempDir(home);
  });

  const api = (path, { method = 'GET', body } = {}) => makeHttpRequest(`http://127.0.0.1:${server.port}${path}`, {
    method, body, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
  });

  // Resolves with the tool's structured result, or { error } when the call fails.
  const callTool = async (name, args) => {
    const response = await api('/mcp', {
      method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }
    });
    return response.body.error ? { error: response.body.error.message } : response.body.result.structuredContent;
  };

  const create = async (type, content) => (await callTool('artifacts_create', { name: `Doc ${type}`, type, content })).slug;
  const contentOf = async (slug) => (await api(`/api/artifacts/${slug}/raw`)).text;

  describe('PUT /api/artifacts/{slug}', () => {
    it('replaces the content as the next version, written by the user', async () => {
      const slug = await create('markdown', '# Draft');

      const response = await api(`/api/artifacts/${slug}`, { method: 'PUT', body: { content: '# Final', baseVersion: 1 } });

      assert.strictEqual(response.status, 200);
      assert.deepStrictEqual(Object.keys(response.body).sort(), ['slug', 'updatedAt', 'version']);
      assert.strictEqual(response.body.version, 2);
      const artifact = (await api(`/api/artifacts/${slug}`)).body;
      assert.strictEqual(artifact.content, '# Final');
      assert.strictEqual(artifact.version, 2);
      assert.strictEqual(artifact.updatedBy, 'user');
      const { versions } = (await api(`/api/artifacts/${slug}/versions`)).body;
      assert.deepStrictEqual(versions.map(({ version, by }) => ({ version, by })), [{ version: 1, by: 'agent' }]);
    });

    it('answers 409 with the current version when the edit was made on an older one', async () => {
      const slug = await create('markdown', 'v1');
      await callTool('artifacts_update', { slug, content: 'v2 by the agent' });

      const response = await api(`/api/artifacts/${slug}`, { method: 'PUT', body: { content: 'v2 by the user', baseVersion: 1 } });

      assert.strictEqual(response.status, 409);
      assert.strictEqual(response.body.version, 2);
      assert.strictEqual(await contentOf(slug), 'v2 by the agent');
    });

    for (const [label, body, status] of [
      ['without baseVersion', { content: 'x' }, 400],
      ['with a content that is not a string', { content: 42, baseVersion: 1 }, 400],
      ['with a body that is not JSON', 'content=x', 400]
    ]) {
      it(`answers ${status} ${label}, and keeps the content`, async () => {
        const slug = await create('markdown', 'kept');
        const response = await api(`/api/artifacts/${slug}`, { method: 'PUT', body });
        assert.strictEqual(response.status, status);
        assert.strictEqual(await contentOf(slug), 'kept');
      });
    }

    it('answers 404 to an unknown artifact', async () => {
      const response = await api('/api/artifacts/missing', { method: 'PUT', body: { content: 'x', baseVersion: 1 } });
      assert.strictEqual(response.status, 404);
    });
  });

  describe('PATCH /api/artifacts/{slug}', () => {
    it('edits the visible text of an HTML artifact and keeps its markup', async () => {
      const slug = await create('html', '<h1 class="t">Q3 plan</h1><script>const q = "Q3";</script>');

      const response = await api(`/api/artifacts/${slug}`, {
        method: 'PATCH', body: { baseVersion: 1, edits: [{ oldText: 'Q3', newText: 'Q4 & beyond' }] }
      });

      assert.strictEqual(response.status, 200);
      assert.strictEqual(response.body.version, 2);
      assert.strictEqual(await contentOf(slug), '<h1 class="t">Q4 &amp; beyond plan</h1><script>const q = "Q3";</script>');
    });

    it('answers 422 with the failed edit when the text is not found, and creates no version', async () => {
      const slug = await create('svg', '<svg><text>Label</text></svg>');

      const response = await api(`/api/artifacts/${slug}`, {
        method: 'PATCH', body: { baseVersion: 1, edits: [{ oldText: 'Label', newText: 'Name' }, { oldText: 'Missing', newText: 'x' }] }
      });

      assert.strictEqual(response.status, 422);
      assert.deepStrictEqual({ edit: response.body.edit, matches: response.body.matches }, { edit: 1, matches: 0 });
      assert.strictEqual(await contentOf(slug), '<svg><text>Label</text></svg>');
      assert.deepStrictEqual((await api(`/api/artifacts/${slug}/versions`)).body.versions, []);
    });

    it('answers 409 to a stale baseVersion before looking at the edits', async () => {
      const slug = await create('html', '<p>one</p>');
      await callTool('artifacts_update', { slug, content: '<p>two</p>' });

      const response = await api(`/api/artifacts/${slug}`, {
        method: 'PATCH', body: { baseVersion: 1, edits: [{ oldText: 'one', newText: 'uno' }] }
      });

      assert.strictEqual(response.status, 409);
      assert.strictEqual(response.body.version, 2);
    });

    it('answers 400 to a markdown artifact, whose source is its text: PUT replaces it', async () => {
      const slug = await create('markdown', 'Hello');
      const response = await api(`/api/artifacts/${slug}`, {
        method: 'PATCH', body: { baseVersion: 1, edits: [{ oldText: 'Hello', newText: 'Hi' }] }
      });
      assert.strictEqual(response.status, 400);
      assert.strictEqual(await contentOf(slug), 'Hello');
    });
  });

  describe('PATCH /api/artifacts/{slug} with blocks', () => {
    const patch = (slug, body) => api(`/api/artifacts/${slug}`, { method: 'PATCH', body });

    it('converts a block the GET route named, as the next version, written by the user', async () => {
      const slug = await create('markdown', '# Plan\n\nGoals\n');
      const { version, blocks, blockTypes } = (await api(`/api/artifacts/${slug}`)).body;
      assert.deepStrictEqual(blocks.map(({ id, type }) => ({ id, type })), [{ id: 0, type: 'heading-1' }, { id: 1, type: 'paragraph' }]);
      assert.ok(blockTypes.includes('heading-2'));

      const response = await patch(slug, { baseVersion: version, blocks: [{ id: 1, type: 'heading-2' }] });

      assert.strictEqual(response.status, 200);
      assert.strictEqual(response.body.version, 2);
      assert.strictEqual(await contentOf(slug), '# Plan\n\n## Goals\n');
      assert.strictEqual((await api(`/api/artifacts/${slug}`)).body.updatedBy, 'user');
      await api(`/api/artifacts/${slug}/restore`, { method: 'POST', body: { version: 1, baseVersion: 2 } });
      assert.strictEqual(await contentOf(slug), '# Plan\n\nGoals\n');
    });

    it('answers 422 with the block that cannot be converted, and converts none', async () => {
      const slug = await create('markdown', 'Goals\n\n---');
      const response = await patch(slug, { baseVersion: 1, blocks: [{ id: 0, type: 'quote' }, { id: 1, type: 'quote' }] });
      assert.strictEqual(response.status, 422);
      assert.strictEqual(response.body.block, 1);
      assert.strictEqual(await contentOf(slug), 'Goals\n\n---');
      assert.deepStrictEqual((await api(`/api/artifacts/${slug}/versions`)).body.versions, []);
    });

    it('answers 409 to a stale baseVersion before looking at the blocks', async () => {
      const slug = await create('markdown', 'one');
      await callTool('artifacts_update', { slug, content: 'two' });
      const response = await patch(slug, { baseVersion: 1, blocks: [{ id: 9, type: 'quote' }] });
      assert.strictEqual(response.status, 409);
      assert.strictEqual(response.body.version, 2);
    });

    it('answers 400 without baseVersion, to an unknown type, with edits too, and to an HTML artifact', async () => {
      const slug = await create('markdown', 'one');
      const blocks = [{ id: 0, type: 'quote' }];
      assert.strictEqual((await patch(slug, { blocks })).status, 400);
      assert.strictEqual((await patch(slug, { baseVersion: 1, blocks: [{ id: 0, type: 'table' }] })).status, 400);
      assert.strictEqual((await patch(slug, { baseVersion: 1, blocks, edits: [{ oldText: 'one', newText: 'two' }] })).status, 400);
      assert.strictEqual((await patch(await create('html', '<p>one</p>'), { baseVersion: 1, blocks })).status, 400);
      assert.strictEqual(await contentOf(slug), 'one');
    });

    it('gives no blocks for an HTML artifact', async () => {
      const artifact = (await api(`/api/artifacts/${await create('html', '<p>one</p>')}`)).body;
      assert.strictEqual('blocks' in artifact, false);
    });
  });

  describe('PATCH /api/artifacts/{slug} with a move', () => {
    const PAGE = '<h1>Plan</h1>\n<p>one</p>\n<p>two</p>\n';
    const patch = (slug, body) => api(`/api/artifacts/${slug}`, { method: 'PATCH', body });

    it('gives the elements their ids on demand, and never saves them', async () => {
      const slug = await create('html', PAGE);
      const { version, content } = (await api(`/api/artifacts/${slug}?elementIds=1`)).body;
      assert.strictEqual(version, 1);
      assert.strictEqual(content, '<h1 data-artifact-element="1">Plan</h1>\n<p data-artifact-element="2">one</p>\n<p data-artifact-element="3">two</p>\n');

      const response = await patch(slug, { baseVersion: 1, move: { element: 3, before: 2 } });

      assert.strictEqual(response.status, 200);
      assert.strictEqual(response.body.version, 2);
      assert.strictEqual(await contentOf(slug), '<h1>Plan</h1>\n<p>two</p>\n<p>one</p>\n');
      assert.strictEqual((await api(`/api/artifacts/${slug}`)).body.updatedBy, 'user');
    });

    it('keeps the ids through a text edit', async () => {
      const slug = await create('html', PAGE);
      await patch(slug, { baseVersion: 1, edits: [{ oldText: 'one', newText: '<b>1</b>' }] });
      assert.strictEqual((await patch(slug, { baseVersion: 2, move: { element: 3, before: 1 } })).status, 200);
      assert.strictEqual(await contentOf(slug), '<p>two</p>\n<h1>Plan</h1>\n<p>&lt;b&gt;1&lt;/b&gt;</p>\n');
    });

    it('answers 409 to a stale baseVersion, whose ids may name other elements', async () => {
      const slug = await create('html', PAGE);
      await patch(slug, { baseVersion: 1, move: { element: 3, before: 2 } });
      const response = await patch(slug, { baseVersion: 1, move: { element: 3, before: 2 } });
      assert.strictEqual(response.status, 409);
      assert.strictEqual(response.body.version, 2);
    });

    it('answers 422 with the reason to a move that cannot apply, and creates no version', async () => {
      const slug = await create('html', '<ul><li>a</li></ul><p>b</p>');
      const response = await patch(slug, { baseVersion: 1, move: { element: 2, after: 3 } });
      assert.strictEqual(response.status, 422);
      assert.match(response.body.error, /<li> cannot go in <body>/);
      assert.deepStrictEqual((await api(`/api/artifacts/${slug}/versions`)).body.versions, []);
    });

    for (const [label, type, body] of [
      ['an incomplete move', 'html', { move: { element: 1 } }],
      ['a move and text edits at once', 'html', { move: { element: 3, before: 2 }, edits: [{ oldText: 'one', newText: '1' }] }],
      ['a move in an SVG', 'svg', { move: { element: 3, before: 2 } }]
    ]) {
      it(`answers 400 to ${label}`, async () => {
        const slug = await create(type, PAGE);
        assert.strictEqual((await patch(slug, { baseVersion: 1, ...body })).status, 400);
        assert.strictEqual(await contentOf(slug), PAGE);
      });
    }
  });

  describe('POST /api/artifacts/{slug}/restore', () => {
    it('restores a version as the next one, written by the user', async () => {
      const slug = await create('markdown', 'v1');
      await callTool('artifacts_update', { slug, content: 'v2' });

      const response = await api(`/api/artifacts/${slug}/restore`, { method: 'POST', body: { version: 1, baseVersion: 2 } });

      assert.strictEqual(response.status, 200);
      assert.strictEqual(response.body.version, 3);
      assert.strictEqual(await contentOf(slug), 'v1');
      assert.strictEqual((await api(`/api/artifacts/${slug}`)).body.updatedBy, 'user');
    });

    it('answers 409 to a stale baseVersion and 400 to an unknown version', async () => {
      const slug = await create('markdown', 'v1');
      await callTool('artifacts_update', { slug, content: 'v2' });

      assert.strictEqual((await api(`/api/artifacts/${slug}/restore`, { method: 'POST', body: { version: 1, baseVersion: 1 } })).status, 409);
      assert.strictEqual((await api(`/api/artifacts/${slug}/restore`, { method: 'POST', body: { version: 9, baseVersion: 2 } })).status, 400);
      assert.strictEqual(await contentOf(slug), 'v2');
    });
  });

  it('notifies the account that the user updated the artifact', async () => {
    const slug = await create('markdown', 'v1');
    const received = [];
    const client = notify.addClient({ write: (chunk) => received.push(JSON.parse(chunk.replace(/^data: /, ''))) }, new EventEmitter(), {
      username: 'alice', isAuthorized: () => true
    });
    try {
      await api(`/api/artifacts/${slug}`, { method: 'PUT', body: { content: 'v2', baseVersion: 1 } });
    } finally {
      notify.removeClient(client);
    }
    assert.deepStrictEqual(received.map(({ method, params }) => ({ method, slug: params.slug, by: params.by })),
      [{ method: 'artifacts/updated', slug, by: 'user' }]);
  });

  describe('agents after a user edit', () => {
    it('refuses artifacts_update without baseVersion, and says how to read the edit first', async () => {
      const slug = await create('markdown', 'v1');
      await api(`/api/artifacts/${slug}`, { method: 'PUT', body: { content: 'v2 by the user', baseVersion: 1 } });

      const result = await callTool('artifacts_update', { slug, content: 'v2 by the agent' });

      assert.match(result.error ?? '', /artifacts_get/);
      assert.match(result.error, /baseVersion: 2/);
      assert.strictEqual(await contentOf(slug), 'v2 by the user');
    });

    it('accepts artifacts_update with the version artifacts_get reported, then without baseVersion again', async () => {
      const slug = await create('markdown', 'v1');
      await api(`/api/artifacts/${slug}`, { method: 'PUT', body: { content: 'v2 by the user', baseVersion: 1 } });

      const read = await callTool('artifacts_get', { slug });
      assert.deepStrictEqual({ version: read.version, updatedBy: read.updatedBy }, { version: 2, updatedBy: 'user' });

      assert.ifError((await callTool('artifacts_update', { slug, content: 'v3 merged', baseVersion: read.version })).error);
      assert.ifError((await callTool('artifacts_update', { slug, content: 'v4' })).error);
      assert.strictEqual(await contentOf(slug), 'v4');
    });

    it('refuses artifacts_update with a stale baseVersion, whoever wrote last', async () => {
      const slug = await create('markdown', 'v1');
      await callTool('artifacts_update', { slug, content: 'v2' });

      const result = await callTool('artifacts_update', { slug, content: 'v3', baseVersion: 1 });

      assert.match(result.error ?? '', /current version is 2/);
      assert.strictEqual(await contentOf(slug), 'v2');
    });
  });
});
