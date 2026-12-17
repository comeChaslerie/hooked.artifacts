/**
 * End-to-end tests: `artifacts user add` and `artifacts serve` run as separate processes,
 * and clients only know what a real agent knows: the token printed once by the CLI and
 * the endpoints of the server.json written in ARTIFACTS_HOME.
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { connect } from 'node:net';
import { createTempArtifactsHome, cleanupTempDir, waitFor, spawnCli, makeHttpRequest, CLI_PATH } from './utils.js';

const ALL_TOOLS = [
  'artifacts_create', 'artifacts_update', 'artifacts_get', 'artifacts_list',
  'artifacts_delete', 'artifacts_open', 'artifacts_list_versions', 'artifacts_restore_version'
];

describe('E2E: artifacts serve', () => {
  let home;
  let cli;
  let config;
  let token;

  before(async () => {
    home = createTempArtifactsHome();
    const added = execFileSync(process.execPath, [CLI_PATH, 'user', 'add', 'e2e', '--artifacts-home', home], { encoding: 'utf-8' });
    token = added.match(/art_[A-Za-z0-9_-]{43}/)[0];
    cli = spawnCli(['serve', '--port', '0', '--artifacts-home', home]);
    const configPath = join(home, 'server.json');
    const ready = await waitFor(() => (config = JSON.parse(readFileSync(configPath, 'utf-8'))));
    assert(ready, `server.json never appeared. CLI output:\n${cli.output()}`);
  });

  after(async () => {
    cli.child.kill('SIGTERM');
    await cli.exited;
    cleanupTempDir(home);
  });

  const api = (path, { method = 'GET', body } = {}) => makeHttpRequest(`${config.endpoint}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body
  });

  let rpcId = 0;
  const rpc = async (method, params) => {
    const response = await makeHttpRequest(config.mcpEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: { jsonrpc: '2.0', id: ++rpcId, method, params }
    });
    assert.strictEqual(response.status, 200);
    return response.body;
  };

  const callTool = async (name, args) => {
    const response = await rpc('tools/call', { name, arguments: args });
    assert.ifError(response.error);
    return response.result.structuredContent;
  };

  describe('artifact lifecycle over MCP and REST', () => {
    let slug;

    it('initializes an MCP session and lists every tool', async () => {
      const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '0' } });
      assert.strictEqual(init.result.protocolVersion, '2025-06-18');

      const { result } = await rpc('tools/list', {});
      assert.deepStrictEqual(result.tools.map(t => t.name).sort(), [...ALL_TOOLS].sort());
    });

    it('creates an artifact over MCP and serves it over REST', async () => {
      ({ slug } = await callTool('artifacts_create', { name: 'E2E notes', type: 'markdown', content: '# v1' }));

      const list = await api('/api/artifacts');
      assert.deepStrictEqual(list.body.map(a => a.slug), [slug]);

      const artifact = await api(`/api/artifacts/${slug}`);
      assert.strictEqual(artifact.status, 200);
      assert.strictEqual(artifact.body.content, '# v1');
      assert.strictEqual(artifact.body.version, 1);

      const raw = await api(`/api/artifacts/${slug}/raw`);
      assert.strictEqual(raw.headers['content-type'], 'text/markdown');
      assert.strictEqual(raw.text, '# v1');
    });

    it('updates it over MCP and archives the previous content as version 1', async () => {
      await callTool('artifacts_update', { slug, content: '# v2' });

      const artifact = await api(`/api/artifacts/${slug}`);
      assert.strictEqual(artifact.body.content, '# v2');
      assert.strictEqual(artifact.body.version, 2);

      const versions = await api(`/api/artifacts/${slug}/versions`);
      assert.deepStrictEqual(versions.body.versions.map(v => v.version), [1]);
      const mcpVersions = await callTool('artifacts_list_versions', { slug });
      assert.deepStrictEqual(mcpVersions.versions, versions.body.versions);
    });

    it('restores version 1 over MCP, archiving the replaced content', async () => {
      await callTool('artifacts_restore_version', { slug, version: 1 });

      const raw = await api(`/api/artifacts/${slug}/raw`);
      assert.strictEqual(raw.text, '# v1');
      const viaMcp = await callTool('artifacts_get', { slug });
      assert.strictEqual(viaMcp.content, '# v1');

      const versions = await api(`/api/artifacts/${slug}/versions`);
      assert.deepStrictEqual(versions.body.versions.map(v => v.version), [1, 2]);
    });

    it('stores comments posted over REST', async () => {
      const posted = await api(`/api/artifacts/${slug}/comments`, {
        method: 'POST',
        body: { zone: 'title', comment: 'Rename to "E2E report"' }
      });
      assert.strictEqual(posted.status, 201);

      const { body } = await api(`/api/artifacts/${slug}/comments`);
      assert.deepStrictEqual(
        body.comments.map(({ zone, comment }) => ({ zone, comment })),
        [{ zone: 'title', comment: 'Rename to "E2E report"' }]
      );
    });

    it('deletes it over MCP, with its versions', async () => {
      await callTool('artifacts_delete', { slug });

      assert.deepStrictEqual((await api('/api/artifacts')).body, []);
      for (const path of [`/api/artifacts/${slug}`, `/api/artifacts/${slug}/raw`, `/api/artifacts/${slug}/versions`]) {
        assert.strictEqual((await api(path)).status, 404, path);
      }
      const get = await rpc('tools/call', { name: 'artifacts_get', arguments: { slug } });
      assert.match(get.error.message, /not found/i);
    });
  });

  describe('authentication on every route', () => {
    let routes;

    before(async () => {
      const { slug } = await callTool('artifacts_create', { name: 'Auth target', type: 'html', content: '<p>ok</p>' });
      const listTools = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      routes = [
        { method: 'GET', path: '/api/health' },
        { method: 'GET', path: '/api/artifacts' },
        { method: 'GET', path: `/api/artifacts/${slug}` },
        { method: 'GET', path: `/api/artifacts/${slug}/raw` },
        { method: 'GET', path: `/api/artifacts/${slug}/versions` },
        { method: 'GET', path: `/api/artifacts/${slug}/history` },
        { method: 'GET', path: `/api/artifacts/${slug}/comments` },
        { method: 'POST', path: `/api/artifacts/${slug}/comments`, body: JSON.stringify({ zone: 'z', comment: 'c' }) },
        // Sent in this order with valid credentials: each edit is made on the version the previous one left.
        { method: 'PUT', path: `/api/artifacts/${slug}`, body: JSON.stringify({ content: '<p>ok</p>', baseVersion: 1 }) },
        { method: 'PATCH', path: `/api/artifacts/${slug}`, body: JSON.stringify({ baseVersion: 2, edits: [{ oldText: 'ok', newText: 'fine' }] }) },
        { method: 'POST', path: `/api/artifacts/${slug}/restore`, body: JSON.stringify({ version: 1, baseVersion: 3 }) },
        { method: 'POST', path: '/mcp', body: listTools },
        // A valid GET /mcp opens an SSE stream that never ends: only rejected requests are sent there.
        { method: 'GET', path: '/mcp', streams: true }
      ];
    });

    it('serves every non-streaming route with valid credentials', async () => {
      for (const { method, path, body, streams } of routes) {
        if (streams) continue;
        const response = await makeHttpRequest(`${config.endpoint}${path}`, {
          method, body, headers: { Authorization: `Bearer ${token}` }
        });
        assert(response.status < 300, `${method} ${path} -> ${response.status}`);
      }
    });

    const rejectedCredentials = [
      { label: 'no token', headers: {} },
      { label: 'a wrong token', headers: { Authorization: 'Bearer wrong-token' } },
      { label: 'the former X-Artifacts-Token header', headers: {}, withTokenIn: 'X-Artifacts-Token' },
      { label: 'a foreign Host', headers: { Host: 'example.com' }, withTokenIn: 'Authorization' },
      { label: 'a Host that only starts with localhost', headers: { Host: 'localhost.example.com' }, withTokenIn: 'Authorization' }
    ];

    const tokenHeader = (name) => {
      if (name === 'Authorization') return { Authorization: `Bearer ${token}` };
      return name ? { [name]: token } : {};
    };

    for (const { label, headers, withTokenIn } of rejectedCredentials) {
      it(`answers 404 Not Found everywhere with ${label}`, async () => {
        for (const { method, path, body } of routes) {
          const response = await makeHttpRequest(`${config.endpoint}${path}`, {
            method, body,
            headers: { ...headers, ...tokenHeader(withTokenIn) }
          });
          assert.strictEqual(response.status, 404, `${method} ${path}`);
          assert.strictEqual(response.text, 'Not Found', `${method} ${path}`);
        }
      });
    }

    // Node's HTTP client always sends Host, and Node's server answers 400 to an HTTP/1.1
    // request without one before our handler runs: only HTTP/1.0 reaches the app check.
    it('answers 404 everywhere to an HTTP/1.0 request without Host', async () => {
      for (const { method, path } of routes) {
        const statusLine = await sendWithoutHost(config.endpoint, method, path, token);
        assert.strictEqual(statusLine, 'HTTP/1.1 404 Not Found', `${method} ${path}`);
      }
    });

    it('answers 404 to an invalid absolute-form target, and keeps serving', async () => {
      const { hostname, port } = new URL(config.endpoint);
      const statusLine = await new Promise((resolve, reject) => {
        let received = '';
        const socket = connect(Number(port), hostname, () => {
          socket.write(`GET http://[x/api/health HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${token}\r\nConnection: close\r\n\r\n`);
        });
        socket.on('data', (chunk) => { received += chunk; });
        socket.on('end', () => resolve(received.split('\r\n')[0]));
        socket.on('error', reject);
      });
      assert.strictEqual(statusLine, 'HTTP/1.1 404 Not Found');
      assert.strictEqual((await api('/api/health')).status, 200);
    });

    it('has no side effect when a request is rejected', async () => {
      const [{ slug }] = (await api('/api/artifacts')).body;
      const wrongToken = { 'Content-Type': 'application/json', Authorization: 'Bearer wrong-token' };

      await makeHttpRequest(`${config.endpoint}/api/artifacts/${slug}/comments`, {
        method: 'POST', headers: wrongToken, body: { zone: 'z', comment: 'should not be stored' }
      });
      await makeHttpRequest(config.mcpEndpoint, {
        method: 'POST', headers: wrongToken,
        body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'artifacts_delete', arguments: { slug } } }
      });
      const before = (await api(`/api/artifacts/${slug}`)).body;
      await makeHttpRequest(`${config.endpoint}/api/artifacts/${slug}`, {
        method: 'PUT', headers: wrongToken, body: { content: 'should not be written', baseVersion: before.version }
      });

      const comments = (await api(`/api/artifacts/${slug}/comments`)).body.comments;
      assert(!comments.some(c => c.comment === 'should not be stored'), JSON.stringify(comments));
      const after = await api(`/api/artifacts/${slug}`);
      assert.strictEqual(after.status, 200);
      assert.deepStrictEqual({ content: after.body.content, version: after.body.version }, { content: before.content, version: before.version });
    });
  });
});

function sendWithoutHost(endpoint, method, path, token) {
  const { hostname, port } = new URL(endpoint);
  return new Promise((resolve, reject) => {
    let received = '';
    const socket = connect(Number(port), hostname, () => {
      socket.write(`${method} ${path} HTTP/1.0\r\nAuthorization: Bearer ${token}\r\nContent-Length: 0\r\n\r\n`);
    });
    socket.on('data', (chunk) => { received += chunk; });
    socket.on('end', () => resolve(received.split('\r\n')[0]));
    socket.on('error', reject);
  });
}
