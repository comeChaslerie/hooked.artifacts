/**
 * Authentication tests: bearer tokens, Host allowlist, CLI
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { constants } from 'node:buffer';
import { join } from 'node:path';
import { ArtifactsServer } from '../server/index.js';
import { addUser } from '../server/users.js';
import { buildAllowedHosts, isAllowedHost, parseHostHeader, getLocalEndpoint } from '../server/auth.js';
import { createTempArtifactsHome, cleanupTempDir, waitFor, spawnCli, makeHttpRequest as httpRequest } from './utils.js';

describe('Authentication', () => {
  let server;
  let tempDir;
  let port;
  let token;

  before(async () => {
    tempDir = createTempArtifactsHome();
    token = addUser(tempDir, 'test');
    server = new ArtifactsServer({ port: 0, artifactsHome: tempDir });
    server.init();
    port = await server.start();
  });

  after(async () => {
    await server.stop();
    cleanupTempDir(tempDir);
  });

  const listArtifacts = (headers) => httpRequest(`http://127.0.0.1:${port}/api/artifacts`, { headers });

  it('should return 404 without token', async () => {
    assert.strictEqual((await listArtifacts({})).status, 404);
  });

  for (const [label, authorization] of [
    ['an unknown token', () => `Bearer art_${'A'.repeat(43)}`],
    ['a malformed token', () => 'Bearer wrong-token'],
    ['the token without its scheme', () => token],
    ['a Basic scheme', () => `Basic ${token}`]
  ]) {
    it(`should return 404 with ${label}`, async () => {
      const response = await listArtifacts({ Authorization: authorization() });
      assert.strictEqual(response.status, 404);
      assert.strictEqual(response.text, 'Not Found');
    });
  }

  it('should ignore the former X-Artifacts-Token header', async () => {
    assert.strictEqual((await listArtifacts({ 'X-Artifacts-Token': token })).status, 404);
  });

  it('should accept a valid bearer token, whatever the case of the scheme', async () => {
    for (const scheme of ['Bearer', 'bearer']) {
      const response = await listArtifacts({ Authorization: `${scheme} ${token}` });
      assert.strictEqual(response.status, 200, scheme);
      assert(Array.isArray(response.body));
    }
  });

  it('should return 404 with invalid Host header', async () => {
    const response = await listArtifacts({ Authorization: `Bearer ${token}`, Host: 'example.com' });
    assert.strictEqual(response.status, 404);
  });

  it('should accept localhost as Host header', async () => {
    const response = await listArtifacts({ Authorization: `Bearer ${token}`, Host: 'localhost' });
    assert.strictEqual(response.status, 200);
  });

  it('should answer 404, not crash, on an unparsable Host header', async () => {
    const response = await listArtifacts({ Authorization: `Bearer ${token}`, Host: 'a b' });
    assert.strictEqual(response.status, 404);
    assert.strictEqual((await listArtifacts({ Authorization: `Bearer ${token}` })).status, 200);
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
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
    });
    assert.strictEqual(response.status, 200);
    assert(response.body.jsonrpc === '2.0');
    assert(response.body.id === 1);
  });
});

describe('Host allowlist', () => {
  it('parses the hostname out of a Host header, IPv6 included', () => {
    assert.strictEqual(parseHostHeader('127.0.0.1:4789'), '127.0.0.1');
    assert.strictEqual(parseHostHeader('LocalHost'), 'localhost');
    assert.strictEqual(parseHostHeader('[::1]:4789'), '::1');
    assert.strictEqual(parseHostHeader('[::1]'), '::1');
    for (const malformed of [undefined, '', '::1', 'a b', '[::1', 'host:port']) {
      assert.strictEqual(parseHostHeader(malformed), null, String(malformed));
    }
  });

  it('allows loopback names, the listen address and the extra names', () => {
    const allowed = buildAllowedHosts('192.168.1.10', ['Box.tailnet.ts.net']);
    for (const host of ['127.0.0.1:1', 'localhost', '192.168.1.10:4789', 'box.tailnet.ts.net']) {
      assert(isAllowedHost(host, allowed), host);
    }
    assert(!isAllowedHost('other.ts.net', allowed));
    assert(!isAllowedHost('box.tailnet.ts.net.evil.com', allowed));
  });

  it('does not allow a wildcard listen address as a Host', () => {
    assert(!isAllowedHost('0.0.0.0', buildAllowedHosts('0.0.0.0')));
    assert(!isAllowedHost('[::]:80', buildAllowedHosts('::')));
  });

  it('allows a precise IPv6 listen address in brackets', () => {
    assert(isAllowedHost('[::1]:4789', buildAllowedHosts('::1')));
  });

  it('gives a local endpoint on 127.0.0.1 for wildcard addresses, the listen address otherwise', () => {
    assert.strictEqual(getLocalEndpoint('127.0.0.1', 1), 'http://127.0.0.1:1');
    assert.strictEqual(getLocalEndpoint('0.0.0.0', 1), 'http://127.0.0.1:1');
    assert.strictEqual(getLocalEndpoint('::', 1), 'http://127.0.0.1:1');
    assert.strictEqual(getLocalEndpoint('::1', 1), 'http://[::1]:1');
    assert.strictEqual(getLocalEndpoint('localhost', 1), 'http://localhost:1');
    assert.strictEqual(getLocalEndpoint('192.168.1.10', 1), 'http://192.168.1.10:1');
    assert.strictEqual(getLocalEndpoint('fd7a::1', 1), 'http://[fd7a::1]:1');
  });

  describe('with --host and --allowed-host', () => {
    let server;
    let tempDir;
    let token;

    before(async () => {
      tempDir = createTempArtifactsHome();
      token = addUser(tempDir, 'test');
      server = new ArtifactsServer({
        port: 0, host: '127.0.0.1', allowedHosts: ['box.tailnet.ts.net'], artifactsHome: tempDir
      });
      server.init();
      await server.start();
    });

    after(async () => {
      await server.stop();
      cleanupTempDir(tempDir);
    });

    const health = (host) => httpRequest(`http://127.0.0.1:${server.port}/api/health`, {
      headers: { Authorization: `Bearer ${token}`, Host: host }
    });

    it('accepts the allowed Host names', async () => {
      for (const host of ['box.tailnet.ts.net', 'BOX.tailnet.ts.net:443', `127.0.0.1:${server.port}`]) {
        assert.strictEqual((await health(host)).status, 200, host);
      }
    });

    it('answers 404 to any other Host', async () => {
      for (const host of ['example.com', 'other.tailnet.ts.net']) {
        const response = await health(host);
        assert.strictEqual(response.status, 404, host);
        assert.strictEqual(response.text, 'Not Found');
      }
    });

    it('writes server.json without any token', () => {
      const config = JSON.parse(readFileSync(join(tempDir, 'server.json'), 'utf-8'));
      assert.deepStrictEqual(config, {
        endpoint: `http://127.0.0.1:${server.port}`,
        mcpEndpoint: `http://127.0.0.1:${server.port}/mcp`
      });
    });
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

  const printedToken = (stdout) => stdout.match(/art_[A-Za-z0-9_-]{43}/)?.[0];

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

  for (const [option, value] of [['--rate-limit', '-1'], ['--rate-limit', 'abc'], ['--max-body-size', '0'], ['--max-body-size', '1.5']]) {
    it(`should reject ${option} ${value}`, async () => {
      const { code, stderr } = await runCli(['serve', '--artifacts-home', cliHome, `${option}=${value}`]);
      assert.strictEqual(code, 1);
      assert(stderr.includes(`Invalid ${option}: ${value}`), stderr);
    });
  }

  it('should reject a --max-body-size too large to convert the body to a string', async () => {
    const tooLarge = String(constants.MAX_STRING_LENGTH + 1);
    const { code, stderr } = await runCli(['serve', '--artifacts-home', cliHome, '--max-body-size', tooLarge]);
    assert.notStrictEqual(code, 0);
    assert(stderr.includes('expected an integer between 1 and'), stderr);
  });

  it('should print the limits given at startup', async () => {
    const { child, output, exited } = spawnCli([
      'serve', '--port', '0', '--rate-limit', '0', '--max-body-size', '1024', '--artifacts-home', cliHome
    ]);
    const started = await waitFor(() => output().includes('Press Ctrl+C'));
    child.kill('SIGTERM');
    await exited;
    assert(started, output());
    assert(output().includes('Limits: no rate limit, request body up to 1024 bytes'), output());
  });

  it('should no longer accept --token', async () => {
    const { code, stderr } = await runCli(['serve', '--artifacts-home', cliHome, '--token', 'x']);
    assert.strictEqual(code, 1);
    assert(stderr.includes('--token'), stderr);
  });

  it('should warn when there is no user, never print a token, and stop on SIGTERM', async () => {
    const emptyHome = createTempArtifactsHome();
    const { child, output, exited } = spawnCli(['serve', '0', '--artifacts-home', emptyHome]);
    try {
      const started = await waitFor(() => output().includes('Press Ctrl+C'));
      child.kill('SIGTERM');
      const [code] = await exited;

      assert(started, output());
      assert(output().includes('Users: 0'), output());
      assert(output().includes('artifacts user add <name>'), output());
      assert(!/token/i.test(output()), output());
      assert(!output().includes('not a loopback address'), output());
      assert.strictEqual(code, 0);
    } finally {
      cleanupTempDir(emptyHome);
    }
  });

  it('should warn when listening on a non-loopback address', async () => {
    const { child, output, exited } = spawnCli(['serve', '--port', '0', '--host', '0.0.0.0', '--artifacts-home', cliHome]);
    const started = await waitFor(() => output().includes('Press Ctrl+C'));
    child.kill('SIGTERM');
    await exited;
    assert(started, output());
    assert(output().includes('not a loopback address'), output());
  });

  it('manages accounts: add, list, token, remove', async () => {
    const added = await runCli(['user', 'add', 'alice', '--artifacts-home', cliHome]);
    assert.strictEqual(added.code, 0, added.stderr);
    const firstToken = printedToken(added.stdout);
    assert(firstToken, added.stdout);

    const duplicate = await runCli(['user', 'add', 'alice', '--artifacts-home', cliHome]);
    assert.strictEqual(duplicate.code, 1);
    assert(duplicate.stderr.includes('already exists'), duplicate.stderr);

    const listed = await runCli(['user', 'list', '--artifacts-home', cliHome]);
    assert.strictEqual(listed.code, 0, listed.stderr);
    assert(listed.stdout.includes('alice'), listed.stdout);
    assert(!listed.stdout.includes(firstToken));
    assert(!/[0-9a-f]{64}/.test(listed.stdout), 'list must not print the hash');

    const renewed = await runCli(['user', 'token', 'alice', '--artifacts-home', cliHome]);
    assert.strictEqual(renewed.code, 0, renewed.stderr);
    const secondToken = printedToken(renewed.stdout);
    assert(secondToken && secondToken !== firstToken, renewed.stdout);

    const removed = await runCli(['user', 'remove', 'alice', '--artifacts-home', cliHome]);
    assert.strictEqual(removed.code, 0, removed.stderr);
    assert(removed.stdout.includes(join(cliHome, 'users', 'alice')), removed.stdout);
    assert(!existsSync(join(cliHome, 'users', 'alice')));
  });

  it('uses ARTIFACTS_HOME when --artifacts-home is not given', async () => {
    const { code, stderr } = await runCli(['user', 'add', 'bob']);
    assert.strictEqual(code, 0, stderr);
    assert(existsSync(join(cliHome, 'users', 'bob')));
  });

  for (const name of ['..', 'a/b', 'Come', '', 'x'.repeat(33), '-abc']) {
    it(`should refuse the username "${name}"`, async () => {
      // "--" so that "-abc" reaches the name check instead of being parsed as options.
      const { code, stderr } = await runCli(['user', 'add', '--artifacts-home', cliHome, '--', name]);
      assert.strictEqual(code, 1);
      assert(stderr.includes('Invalid username'), stderr);
    });
  }

  it('should refuse to renew or remove an unknown user', async () => {
    for (const subcommand of ['token', 'remove']) {
      const { code, stderr } = await runCli(['user', subcommand, 'ghost', '--artifacts-home', cliHome]);
      assert.strictEqual(code, 1, subcommand);
      assert(stderr.includes('does not exist'), stderr);
    }
  });

  it('should reject an unknown user command or a missing name', async () => {
    for (const args of [['user'], ['user', 'rename', 'x'], ['user', 'add'], ['user', 'list', 'extra']]) {
      const { code } = await runCli([...args, '--artifacts-home', cliHome]);
      assert.strictEqual(code, 1, args.join(' '));
    }
  });
});
