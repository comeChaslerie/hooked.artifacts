/**
 * Request body size limit and per-user rate limit
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { request } from 'node:http';
import { ArtifactsServer } from '../server/index.js';
import { DEFAULT_RATE_LIMIT, MAX_CONCURRENT_BODY_READS, RateLimiter } from '../server/limits.js';
import { addUser, getUserHome } from '../server/users.js';
import { createArtifact } from '../server/store.js';
import { createTempArtifactsHome, cleanupTempDir, makeHttpRequest } from './utils.js';

const MAX_BODY_SIZE = 64;

async function startServer(options) {
  const artifactsHome = createTempArtifactsHome();
  const server = new ArtifactsServer({ port: 0, artifactsHome, ...options });
  server.init();
  await server.start();
  return server;
}

async function stopServer(server) {
  await server.stop();
  cleanupTempDir(server.artifactsHome);
}

// Sends the headers and `body` but never ends the request: the response must come
// without the server waiting for the rest of the body. Gives up after 2 s and closes
// the connection, so a server that waits fails the test instead of hanging it.
function sendUnfinishedRequest(port, { path, headers, body }) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: 'POST', headers }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => {
        req.destroy();
        resolve({ status: res.statusCode, headers: res.headers, text });
      });
    });
    req.setTimeout(2000, () => req.destroy(new Error('No response: the server waits for the body')));
    req.on('error', reject);
    if (body) req.write(body);
    else req.flushHeaders();
  });
}

describe('Request body size limit', () => {
  let server;
  let token;

  before(async () => {
    server = await startServer({ maxBodySize: MAX_BODY_SIZE });
    token = addUser(server.artifactsHome, 'alice');
  });

  after(() => stopServer(server));

  const auth = () => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' });
  const ping = (headers = auth()) => makeHttpRequest(`http://127.0.0.1:${server.port}/mcp`, {
    method: 'POST', headers, body: { jsonrpc: '2.0', id: 1, method: 'ping' }
  });

  for (const path of ['/mcp', '/api/artifacts/any/comments']) {
    it(`answers 413 on ${path} from Content-Length alone, without reading the body`, async () => {
      const response = await sendUnfinishedRequest(server.port, {
        path, headers: { ...auth(), 'Content-Length': String(MAX_BODY_SIZE + 1) }
      });
      assert.strictEqual(response.status, 413);
      assert.strictEqual(response.headers.connection, 'close');
      assert.match(JSON.parse(response.text).error, /exceeds 64 bytes/);
    });

    it(`answers 413 on ${path} as soon as a chunked body grows past the limit`, async () => {
      const response = await sendUnfinishedRequest(server.port, {
        path, headers: { ...auth(), 'Transfer-Encoding': 'chunked' }, body: 'x'.repeat(MAX_BODY_SIZE + 1)
      });
      assert.strictEqual(response.status, 413);
      assert.strictEqual(response.headers.connection, 'close');
    });
  }

  it('accepts a body of exactly the limit', async () => {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }).padEnd(MAX_BODY_SIZE, ' ');
    const response = await makeHttpRequest(`http://127.0.0.1:${server.port}/mcp`, {
      method: 'POST', headers: { ...auth(), 'Content-Length': String(MAX_BODY_SIZE) }, body
    });
    assert.strictEqual(response.status, 200);
    assert.deepStrictEqual(response.body, { jsonrpc: '2.0', id: 1, result: {} });
  });

  it('keeps a multi-byte character split across chunks intact', async () => {
    const { slug } = createArtifact(getUserHome(server.artifactsHome, 'alice'), 'n', 'markdown', 'x');
    const comment = await new Promise((resolve, reject) => {
      const body = Buffer.from(JSON.stringify({ zone: 'z', comment: 'é' }));
      const split = body.indexOf(Buffer.from('é')) + 1;
      const req = request({
        host: '127.0.0.1', port: server.port, path: `/api/artifacts/${slug}/comments`, method: 'POST', headers: auth()
      }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.on('error', reject);
      req.write(body.subarray(0, split));
      setTimeout(() => req.end(body.subarray(split)), 20);
    });
    assert.strictEqual(comment, 201);
    const comments = await makeHttpRequest(`http://127.0.0.1:${server.port}/api/artifacts/${slug}/comments`, { headers: auth() });
    assert.strictEqual(comments.body.comments[0].comment, 'é');
  });

  it('checks the size only after authentication', async () => {
    const response = await sendUnfinishedRequest(server.port, {
      path: '/mcp', headers: { 'Content-Length': String(MAX_BODY_SIZE + 1) }
    });
    assert.strictEqual(response.status, 404);
  });

  it('keeps serving after a rejected body', async () => {
    assert.strictEqual((await ping()).status, 200);
  });
});

describe('Concurrent request bodies', () => {
  let server;
  let tokens;

  before(async () => {
    server = await startServer();
    tokens = { alice: addUser(server.artifactsHome, 'alice'), bob: addUser(server.artifactsHome, 'bob') };
  });

  after(() => stopServer(server));

  const ping = (user) => makeHttpRequest(`http://127.0.0.1:${server.port}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokens[user]}`, 'Content-Type': 'application/json' },
    body: { jsonrpc: '2.0', id: 1, method: 'ping' }
  });

  // Retries for up to 1 s: the server may not have registered the previous requests yet.
  async function pingUntil(user, status) {
    const deadline = Date.now() + 1000;
    let response;
    do {
      response = await ping(user);
      if (response.status === status) return response;
      await new Promise((resolve) => setTimeout(resolve, 20));
    } while (Date.now() < deadline);
    return response;
  }

  it('limits the request bodies a user sends at the same time, and frees a slot when the client aborts', async () => {
    const pending = [];
    for (let i = 0; i < MAX_CONCURRENT_BODY_READS; i++) {
      const req = request({
        host: '127.0.0.1', port: server.port, path: '/mcp', method: 'POST',
        headers: { Authorization: `Bearer ${tokens.alice}`, 'Content-Type': 'application/json', 'Content-Length': '1000' }
      });
      req.on('error', () => {});
      req.write('x'.repeat(10));
      pending.push(req);
    }
    try {
      const refused = await pingUntil('alice', 429);
      assert.strictEqual(refused.status, 429);
      assert.strictEqual(refused.headers['retry-after'], '1');
      assert.strictEqual(refused.headers.connection, 'close');
      assert.strictEqual((await ping('bob')).status, 200);
    } finally {
      for (const req of pending) req.destroy();
    }
    assert.strictEqual((await pingUntil('alice', 200)).status, 200);
  });
});

describe('Per-user rate limit', () => {
  const LIMIT = 3;
  let server;
  let userCount = 0;

  before(async () => {
    server = await startServer({ rateLimit: LIMIT });
  });

  after(() => stopServer(server));

  // A fresh account per test: each one starts with a full quota.
  const newUser = () => addUser(server.artifactsHome, `user${++userCount}`);
  const health = (token) => makeHttpRequest(`http://127.0.0.1:${server.port}/api/health`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  const postMcp = (token, body) => makeHttpRequest(`http://127.0.0.1:${server.port}/mcp`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body
  });
  const ping = (id) => ({ jsonrpc: '2.0', id, method: 'ping' });

  it('answers 429 with Retry-After past the limit', async () => {
    const token = newUser();
    for (let i = 0; i < LIMIT; i++) assert.strictEqual((await health(token)).status, 200);
    const refused = await health(token);
    assert.strictEqual(refused.status, 429);
    const retryAfter = Number(refused.headers['retry-after']);
    assert(retryAfter >= 1 && retryAfter <= 60, refused.headers['retry-after']);
    assert.strictEqual(refused.headers.connection, 'close');
    assert.deepStrictEqual(refused.body, { error: 'Too many requests' });
  });

  it('does not affect another user', async () => {
    const limited = newUser();
    const other = newUser();
    for (let i = 0; i <= LIMIT; i++) await health(limited);
    assert.strictEqual((await health(limited)).status, 429);
    assert.strictEqual((await health(other)).status, 200);
  });

  it('does not limit unauthenticated requests', async () => {
    for (let i = 0; i <= LIMIT; i++) assert.strictEqual((await health('art_unknown')).status, 404);
  });

  it('counts a JSON-RPC batch as many requests as it holds messages', async () => {
    const token = newUser();
    const batch = await postMcp(token, [ping(1), ping(2), ping(3)]);
    assert.strictEqual(batch.status, 200);
    assert.strictEqual(batch.body.length, 3);
    assert.strictEqual((await postMcp(token, ping(4))).status, 429);
  });

  it('refuses a whole batch that goes past the limit', async () => {
    const token = newUser();
    const refused = await postMcp(token, [ping(1), ping(2), ping(3), ping(4)]);
    assert.strictEqual(refused.status, 429);
    assert(Number(refused.headers['retry-after']) >= 1);
    // The refused HTTP request counted 1, its other messages nothing.
    assert.strictEqual((await postMcp(token, ping(5))).status, 200);
    assert.strictEqual((await postMcp(token, ping(6))).status, 200);
    assert.strictEqual((await postMcp(token, ping(7))).status, 429);
  });

  it('counts the opening of an SSE stream as one request', async () => {
    const token = newUser();
    const stream = await new Promise((resolve, reject) => {
      const req = request({
        host: '127.0.0.1', port: server.port, path: '/mcp', method: 'GET', headers: { Authorization: `Bearer ${token}` }
      }, (res) => res.once('data', () => resolve(req)));
      req.on('error', reject);
      req.end();
    });
    try {
      for (let i = 1; i < LIMIT; i++) assert.strictEqual((await health(token)).status, 200);
      assert.strictEqual((await health(token)).status, 429);
    } finally {
      stream.destroy();
    }
  });

  it('is disabled by a limit of 0, not replaced by the default', async () => {
    const unlimited = await startServer({ rateLimit: 0 });
    try {
      const token = addUser(unlimited.artifactsHome, 'alice');
      // Sequential: that many simultaneous connections would overflow the listen backlog on macOS.
      for (let i = 0; i <= DEFAULT_RATE_LIMIT; i++) {
        const response = await makeHttpRequest(`http://127.0.0.1:${unlimited.port}/api/health`, {
          headers: { Authorization: `Bearer ${token}` }
        });
        assert.strictEqual(response.status, 200, `request ${i + 1}`);
      }
    } finally {
      await stopServer(unlimited);
    }
  });
});

describe('RateLimiter', () => {
  const clockAt = (start = 0) => {
    const clock = { time: start, now: () => clock.time };
    return clock;
  };

  it('allows up to the limit within a window, then gives the seconds left', () => {
    const clock = clockAt();
    const limiter = new RateLimiter({ limit: 2, windowMs: 60_000, now: clock.now });
    assert.deepStrictEqual(limiter.consume('alice'), { allowed: true });
    assert.deepStrictEqual(limiter.consume('alice'), { allowed: true });
    clock.time = 15_500;
    assert.deepStrictEqual(limiter.consume('alice'), { allowed: false, retryAfterSeconds: 45 });
  });

  it('resets once the window is over', () => {
    const clock = clockAt();
    const limiter = new RateLimiter({ limit: 1, windowMs: 60_000, now: clock.now });
    limiter.consume('alice');
    assert.strictEqual(limiter.consume('alice').allowed, false);
    clock.time = 60_000;
    assert.strictEqual(limiter.consume('alice').allowed, true);
  });

  it('counts a batch at once and counts nothing when refused', () => {
    const limiter = new RateLimiter({ limit: 3, now: () => 0 });
    assert.strictEqual(limiter.consume('alice', 4).allowed, false);
    assert.strictEqual(limiter.consume('alice', 3).allowed, true);
    assert.strictEqual(limiter.consume('alice').allowed, false);
  });

  it('keeps one counter per key', () => {
    const limiter = new RateLimiter({ limit: 1, now: () => 0 });
    limiter.consume('alice');
    assert.strictEqual(limiter.consume('alice').allowed, false);
    assert.strictEqual(limiter.consume('bob').allowed, true);
  });

  it('never refuses with a limit of 0', () => {
    const limiter = new RateLimiter({ limit: 0, now: () => 0 });
    for (let i = 0; i < 1000; i++) assert.strictEqual(limiter.consume('alice').allowed, true);
    assert.strictEqual(limiter.size, 0);
  });

  it('purges the counters of expired windows', () => {
    const clock = clockAt();
    const limiter = new RateLimiter({ limit: 5, windowMs: 60_000, now: clock.now });
    for (const key of ['a', 'b', 'c']) limiter.consume(key);
    assert.strictEqual(limiter.size, 3);
    clock.time = 60_000;
    limiter.consume('d');
    assert.strictEqual(limiter.size, 1);
  });
});
