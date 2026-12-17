/**
 * Isolation between users: data over MCP and REST, and SSE notifications
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { request } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { ArtifactsServer } from '../server/index.js';
import { addUser, renewToken, removeUser } from '../server/users.js';
import { createTempArtifactsHome, cleanupTempDir, waitFor, makeHttpRequest } from './utils.js';

describe('Isolation between users', () => {
  let server;
  let home;
  let tokens;

  before(async () => {
    home = createTempArtifactsHome();
    tokens = { alice: addUser(home, 'alice'), bob: addUser(home, 'bob') };
    server = new ArtifactsServer({ port: 0, artifactsHome: home });
    server.init();
    await server.start();
  });

  after(async () => {
    await server.stop();
    cleanupTempDir(home);
  });

  const api = (user, path, { method = 'GET', body } = {}) => makeHttpRequest(`http://127.0.0.1:${server.port}${path}`, {
    method, body, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokens[user]}` }
  });

  // Resolves with the tool's structured result, or { error } when the call fails.
  const callTool = async (user, name, args) => {
    const response = await api(user, '/mcp', {
      method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }
    });
    assert.strictEqual(response.status, 200);
    return response.body.error ? { error: response.body.error.message } : JSON.parse(response.body.result.content[0].text);
  };

  describe('artifacts', () => {
    let slug;

    before(async () => {
      ({ slug } = await callTool('alice', 'artifacts_create', { name: 'Notes', type: 'markdown', content: 'alice v1' }));
      await callTool('alice', 'artifacts_update', { slug, content: 'alice v2' });
      await api('alice', `/api/artifacts/${slug}/comments`, { method: 'POST', body: { zone: 'z', comment: 'by alice' } });
    });

    it("does not let bob list alice's artifacts", async () => {
      assert.deepStrictEqual(await callTool('bob', 'artifacts_list', {}), []);
      assert.deepStrictEqual((await api('bob', '/api/artifacts')).body, []);
    });

    it("does not let bob read alice's artifact over MCP", async () => {
      for (const [name, args] of [
        ['artifacts_get', { slug }], ['artifacts_open', { slug }], ['artifacts_list_versions', { slug }]
      ]) {
        const result = await callTool('bob', name, args);
        assert.match(result.error ?? '', /not found/i, name);
      }
    });

    it("does not let bob modify, restore or delete alice's artifact over MCP", async () => {
      for (const [name, args] of [
        ['artifacts_update', { slug, content: 'by bob' }],
        ['artifacts_restore_version', { slug, version: 1 }],
        ['artifacts_delete', { slug }]
      ]) {
        const result = await callTool('bob', name, args);
        assert.match(result.error ?? '', /not found/i, name);
      }
      const artifact = await callTool('alice', 'artifacts_get', { slug });
      assert.strictEqual(artifact.content, 'alice v2');
      assert.strictEqual(artifact.version, 2);
    });

    it("does not let bob read alice's artifact over REST", async () => {
      for (const path of [
        `/api/artifacts/${slug}`, `/api/artifacts/${slug}/raw`, `/api/artifacts/${slug}/versions`, `/api/artifacts/${slug}/history`
      ]) {
        assert.strictEqual((await api('bob', path)).status, 404, path);
      }
      assert.deepStrictEqual((await api('bob', `/api/artifacts/${slug}/comments`)).body.comments, []);
    });

    it("does not let bob edit or restore alice's artifact over REST", async () => {
      for (const [method, path, body] of [
        ['PUT', `/api/artifacts/${slug}`, { content: 'by bob', baseVersion: 2 }],
        ['PATCH', `/api/artifacts/${slug}`, { baseVersion: 2, edits: [{ oldText: 'alice', newText: 'bob' }] }],
        ['POST', `/api/artifacts/${slug}/restore`, { version: 1, baseVersion: 2 }]
      ]) {
        assert.strictEqual((await api('bob', path, { method, body })).status, 404, `${method} ${path}`);
      }
      const artifact = await callTool('alice', 'artifacts_get', { slug });
      assert.strictEqual(artifact.content, 'alice v2');
      assert.strictEqual(artifact.version, 2);
    });

    it("does not let bob comment alice's artifact", async () => {
      const posted = await api('bob', `/api/artifacts/${slug}/comments`, { method: 'POST', body: { zone: 'z', comment: 'by bob' } });
      assert.strictEqual(posted.status, 400);
      const { comments } = (await api('alice', `/api/artifacts/${slug}/comments`)).body;
      assert.deepStrictEqual(comments.map(c => c.comment), ['by alice']);
    });

    for (const inherited of ['__proto__', 'constructor']) {
      it(`does not let a comment on "${inherited}" reach another user's comments`, async () => {
        const posted = await api('alice', `/api/artifacts/${inherited}/comments`, {
          method: 'POST', body: { zone: 'z', comment: `on ${inherited}` }
        });
        assert.strictEqual(posted.status, 400);
        assert.strictEqual(({}).sessions, undefined);
        assert.strictEqual(Object.sessions, undefined);
        assert.deepStrictEqual((await api('bob', `/api/artifacts/${inherited}/comments`)).body.comments, []);

        const { slug: bobSlug } = await callTool('bob', 'artifacts_create', { name: `Bob ${inherited}`, type: 'markdown', content: 'b' });
        await api('bob', `/api/artifacts/${bobSlug}/comments`, { method: 'POST', body: { zone: 'z', comment: 'by bob' } });
        const { comments } = (await api('alice', `/api/artifacts/${slug}/comments`)).body;
        assert.deepStrictEqual(comments.map(c => c.comment), ['by alice']);
      });
    }

    it('answers not found to MCP tools called on "__proto__"', async () => {
      for (const [name, args] of [
        ['artifacts_get', { slug: '__proto__' }],
        ['artifacts_update', { slug: '__proto__', content: 'x' }],
        ['artifacts_delete', { slug: '__proto__' }]
      ]) {
        assert.deepStrictEqual(await callTool('alice', name, args), { error: 'Artifact not found: __proto__' }, name);
      }
    });

    it('lets both users own the same slug without collision', async () => {
      const bobs = await callTool('bob', 'artifacts_create', { name: 'Notes', type: 'markdown', content: 'bob v1' });
      assert.strictEqual(bobs.slug, slug);

      assert.strictEqual((await api('bob', `/api/artifacts/${slug}/raw`)).text, 'bob v1');
      assert.strictEqual((await api('alice', `/api/artifacts/${slug}/raw`)).text, 'alice v2');

      await callTool('bob', 'artifacts_delete', { slug });
      assert.strictEqual((await api('alice', `/api/artifacts/${slug}`)).status, 200);
    });
  });

  describe('SSE notifications', () => {
    // Opens GET /mcp and collects the JSON-RPC messages received on the stream.
    const openStream = async (token) => {
      const messages = [];
      const req = request({
        host: '127.0.0.1', port: server.port, path: '/mcp', method: 'GET',
        headers: { Authorization: `Bearer ${token}` }
      });
      req.end();
      const [res] = await once(req, 'response');
      res.setEncoding('utf-8');
      let buffer = '';
      res.on('data', (chunk) => {
        buffer += chunk;
        const events = buffer.split('\n\n');
        buffer = events.pop();
        for (const event of events) messages.push(JSON.parse(event.replace(/^data: /, '')));
      });
      // true when the server ends the stream; false when the test destroys it first.
      const ended = new Promise((resolve) => {
        res.on('end', () => resolve(true));
        res.on('error', () => resolve(false));
      });
      await waitFor(() => messages.length > 0);
      const methods = () => messages.map(m => m.method).filter(m => m !== 'server/connected');
      return { methods, ended, close: () => req.destroy() };
    };

    // Fails instead of hanging when the server keeps the stream open.
    const endedByServer = (stream) => Promise.race([stream.ended, delay(2000).then(() => 'still open')]);

    it("does not send bob's notifications to alice", async () => {
      const aliceStream = await openStream(tokens.alice);
      const bobStream = await openStream(tokens.bob);
      try {
        const { slug } = await callTool('bob', 'artifacts_create', { name: 'Bob only', type: 'html', content: '<p>1</p>' });
        await callTool('bob', 'artifacts_update', { slug, content: '<p>2</p>' });
        await api('bob', `/api/artifacts/${slug}/comments`, { method: 'POST', body: { zone: 'z', comment: 'c' } });

        assert(await waitFor(() => bobStream.methods().length === 2), String(bobStream.methods()));
        assert.deepStrictEqual(bobStream.methods(), ['artifacts/updated', 'artifacts/comment']);
        assert.deepStrictEqual(aliceStream.methods(), []);
      } finally {
        aliceStream.close();
        bobStream.close();
      }
    });

    it('closes a stream opened with a renewed token, without sending it anything', async () => {
      const carol = addUser(home, 'carol');
      tokens.carol = carol;
      const oldStream = await openStream(carol);
      try {
        tokens.carol = renewToken(home, 'carol');
        const newStream = await openStream(tokens.carol);
        try {
          const { slug } = await callTool('carol', 'artifacts_create', { name: 'Doc', type: 'html', content: '<p>1</p>' });
          await callTool('carol', 'artifacts_update', { slug, content: '<p>2</p>' });

          assert(await waitFor(() => newStream.methods().length === 1));
          assert.strictEqual(await endedByServer(oldStream), true);
          assert.deepStrictEqual(oldStream.methods(), []);
        } finally {
          newStream.close();
        }
      } finally {
        oldStream.close();
      }
    });

    it("closes the stream of a removed account at the next notification, even another user's", async () => {
      const daveStream = await openStream(addUser(home, 'dave'));
      try {
        removeUser(home, 'dave');
        const { slug } = await callTool('bob', 'artifacts_create', { name: 'Trigger', type: 'html', content: '<p>1</p>' });
        await callTool('bob', 'artifacts_update', { slug, content: '<p>2</p>' });

        assert.strictEqual(await endedByServer(daveStream), true);
        assert.deepStrictEqual(daveStream.methods(), []);
      } finally {
        daveStream.close();
      }
    });
  });

  describe('account changes without restart', () => {
    it('rejects a renewed token with 404 and accepts the new one', async () => {
      const oldToken = addUser(home, 'erin');
      const newToken = renewToken(home, 'erin');
      const health = (token) => makeHttpRequest(`http://127.0.0.1:${server.port}/api/health`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      assert.strictEqual((await health(oldToken)).status, 404);
      assert.strictEqual((await health(newToken)).status, 200);
    });

    it("rejects a removed account's token with 404", async () => {
      const token = addUser(home, 'frank');
      const health = () => makeHttpRequest(`http://127.0.0.1:${server.port}/api/health`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      assert.strictEqual((await health()).status, 200);
      removeUser(home, 'frank');
      assert.strictEqual((await health()).status, 404);
    });
  });
});
