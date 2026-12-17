/**
 * The history of an artifact over REST: every version with who wrote it, when, and what changed
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { ArtifactsServer } from '../server/index.js';
import { addUser } from '../server/users.js';
import { createArtifact, updateArtifact, readIndex, writeIndex } from '../server/store.js';
import { createTempArtifactsHome, cleanupTempDir, makeHttpRequest } from './utils.js';

describe('GET /api/artifacts/{slug}/history', () => {
  let server;
  let home;
  let userHome;
  let token;

  before(async () => {
    home = createTempArtifactsHome();
    token = addUser(home, 'alice');
    userHome = join(home, 'users', 'alice');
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
  const create = (type, content) => createArtifact(userHome, `Doc ${type}`, type, content).slug;
  const historyOf = async (slug) => (await api(`/api/artifacts/${slug}/history`)).body;
  const withoutTime = ({ at, ...entry }) => entry;

  it('lists the only version of a new artifact, which changed nothing', async () => {
    const slug = create('html', '<p>One</p>');
    const response = await api(`/api/artifacts/${slug}/history`);
    assert.strictEqual(response.status, 200);
    const { createdAt } = (await api(`/api/artifacts/${slug}`)).body;
    assert.deepStrictEqual(response.body, {
      slug, version: 1, history: [{ version: 1, at: createdAt, by: 'agent', change: null }]
    });
  });

  it('lists every version, the current one first, with its author and the words it changed', async () => {
    const slug = create('html', '<p>One apple</p>');
    updateArtifact(userHome, slug, '<p>Two apples</p>');
    await api(`/api/artifacts/${slug}`, {
      method: 'PATCH', body: { baseVersion: 2, edits: [{ oldText: 'Two apples', newText: 'Two pears' }] }
    });

    const { version, history } = await historyOf(slug);

    assert.strictEqual(version, 3);
    assert.deepStrictEqual(history.map(withoutTime), [
      { version: 3, by: 'user', change: { before: 'apples', after: 'pears' } },
      { version: 2, by: 'agent', change: { before: 'One apple', after: 'Two apples' } },
      { version: 1, by: 'agent', change: null }
    ]);
  });

  it('dates a version from when it was written, not from when it was replaced', async () => {
    const slug = create('markdown', 'one');
    const index = readIndex(userHome);
    Object.assign(index[slug], {
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-03T00:00:00.000Z',
      versions: [{ version: 1, timestamp: '2026-01-02T00:00:00.000Z' }, { version: 2, timestamp: '2026-01-03T00:00:00.000Z' }]
    });
    writeIndex(userHome, index);

    const { history } = await historyOf(slug);

    assert.deepStrictEqual(history.map(({ version, at }) => [version, at]), [
      [3, '2026-01-03T00:00:00.000Z'], [2, '2026-01-02T00:00:00.000Z'], [1, '2026-01-01T00:00:00.000Z']
    ]);
  });

  it('says which version a restore brought back, and restores any version of the history', async () => {
    const slug = create('markdown', 'one');
    updateArtifact(userHome, slug, 'two');
    updateArtifact(userHome, slug, 'three');

    await api(`/api/artifacts/${slug}/restore`, { method: 'POST', body: { version: 1, baseVersion: 3 } });
    await api(`/api/artifacts/${slug}`, { method: 'PUT', body: { content: 'one more', baseVersion: 4 } });

    assert.deepStrictEqual((await historyOf(slug)).history.slice(0, 3).map(withoutTime), [
      { version: 5, by: 'user', change: { before: '', after: 'more' } },
      { version: 4, by: 'user', restoredFrom: 1, change: { before: 'three', after: 'one' } },
      { version: 3, by: 'agent', change: { before: 'two', after: 'three' } }
    ]);
  });

  it('still lists a version whose file is gone, without its change', async () => {
    const slug = create('markdown', 'one');
    updateArtifact(userHome, slug, 'two');
    rmSync(join(userHome, '.versions', slug, 'v1.md'));

    assert.deepStrictEqual((await historyOf(slug)).history.map(withoutTime), [
      { version: 2, by: 'agent', change: null }, { version: 1, by: 'agent', change: null }
    ]);
  });

  it('answers 404 to an unknown artifact', async () => {
    assert.strictEqual((await api('/api/artifacts/missing/history')).status, 404);
  });
});
