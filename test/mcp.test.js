/**
 * MCP tests
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { ArtifactsServer } from '../server/index.js';
import { addUser } from '../server/users.js';
import { createTempArtifactsHome, cleanupTempDir, makeHttpRequest as httpRequest } from './utils.js';

describe('MCP', () => {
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

  const mcpRequest = (body, headers = {}) => {
    return httpRequest(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...headers },
      body
    });
  };

  describe('initialize', () => {
    it('should return server info', async () => {
      const response = await mcpRequest(JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'initialize', params: {}
      }));
      assert.strictEqual(response.status, 200);
      assert(response.body.jsonrpc === '2.0');
      assert(response.body.id === 1);
      assert(response.body.result.protocolVersion);
      assert.strictEqual(response.body.result.serverInfo.name, 'artifacts');
    });
  });

  describe('ping', () => {
    it('should respond to ping', async () => {
      const response = await mcpRequest(JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'ping', params: {}
      }));
      assert.strictEqual(response.status, 200);
      assert(response.body.jsonrpc === '2.0');
      assert.deepStrictEqual(response.body.result, {});
    });
  });

  describe('tools/list', () => {
    it('should list all tools', async () => {
      const response = await mcpRequest(JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'tools/list', params: {}
      }));
      assert.strictEqual(response.status, 200);
      assert(Array.isArray(response.body.result.tools));
      const toolNames = response.body.result.tools.map(t => t.name);
      assert(toolNames.includes('artifacts_create'));
      assert(toolNames.includes('artifacts_get'));
      assert(toolNames.includes('artifacts_list'));
    });
  });

  describe('tools/call', () => {
    it('should call artifacts_list', async () => {
      const response = await mcpRequest(JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name: 'artifacts_list', arguments: {} }
      }));
      assert.strictEqual(response.status, 200);
      assert(!response.body.result.isError);
      assert(Array.isArray(response.body.result.content));
    });

    it('should handle unknown tool', async () => {
      const response = await mcpRequest(JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name: 'unknown_tool', arguments: {} }
      }));
      assert.strictEqual(response.status, 200);
      assert(response.body.error);
      assert.strictEqual(response.body.error.code, -32601);
    });

    it('should handle invalid JSON-RPC version', async () => {
      const response = await mcpRequest(JSON.stringify({
        jsonrpc: '1.0', id: 1, method: 'ping'
      }));
      assert.strictEqual(response.status, 200);
      assert(response.body.error);
      assert.strictEqual(response.body.error.code, -32600);
    });

    it('should answer Invalid Request to a request without a string method, and keep serving', async () => {
      const missing = await mcpRequest(JSON.stringify({ jsonrpc: '2.0', id: 1 }));
      assert.strictEqual(missing.body.error.code, -32600);
      assert.strictEqual(missing.body.id, 1);

      const notString = await mcpRequest(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 5 }));
      assert.strictEqual(notString.body.error.code, -32600);

      const ping = await mcpRequest(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'ping' }));
      assert.deepStrictEqual(ping.body.result, {});
    });

    it('should handle unknown method', async () => {
      const response = await mcpRequest(JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'unknown_method'
      }));
      assert.strictEqual(response.status, 200);
      assert(response.body.error);
      assert.strictEqual(response.body.error.code, -32601);
    });
  });

  describe('Batch requests', () => {
    it('should handle batch requests', async () => {
      const response = await mcpRequest(JSON.stringify([
        { jsonrpc: '2.0', id: 1, method: 'ping' },
        { jsonrpc: '2.0', id: 2, method: 'initialize' }
      ]));
      assert.strictEqual(response.status, 200);
      assert(Array.isArray(response.body));
      assert(response.body.length === 2);
    });

    it('should answer only the requests of a batch mixing requests and notifications', async () => {
      const response = await mcpRequest(JSON.stringify([
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 7, method: 'ping' }
      ]));
      assert.strictEqual(response.status, 200);
      assert.deepStrictEqual(response.body, [{ jsonrpc: '2.0', id: 7, result: {} }]);
    });
  });

  // MCP clients send notifications/initialized right after initialize: a request left open hangs them.
  describe('Notifications', () => {
    // Aborting destroys the socket: a hanging request fails fast instead of also blocking server.stop().
    const postNotifications = (body) => fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(1000)
    });

    it('should answer 202 Accepted with an empty body', async () => {
      const response = await postNotifications({ jsonrpc: '2.0', method: 'notifications/initialized' });
      assert.strictEqual(response.status, 202);
      assert.strictEqual(await response.text(), '');
    });

    it('should answer 202 Accepted to a batch of notifications only', async () => {
      const response = await postNotifications([
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } }
      ]);
      assert.strictEqual(response.status, 202);
      assert.strictEqual(await response.text(), '');
    });
  });
});
