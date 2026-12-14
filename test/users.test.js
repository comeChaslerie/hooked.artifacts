/**
 * User accounts tests: users.json, tokens and per-user directories
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  validateUsername, addUser, listUsers, renewToken, removeUser, findUserByToken, getUserHome
} from '../server/users.js';
import { createTempArtifactsHome, cleanupTempDir } from './utils.js';

describe('Usernames', () => {
  for (const name of ['come', 'a', 'user_1', 'team-a', 'x'.repeat(32), '0day']) {
    it(`accepts "${name}"`, () => {
      assert.doesNotThrow(() => validateUsername(name));
    });
  }

  for (const name of ['..', 'a/b', 'Come', '', 'x'.repeat(33), '-abc', '_abc', 'a b', 'a.b']) {
    it(`refuses "${name}"`, () => {
      assert.throws(() => validateUsername(name), /Invalid username/);
    });
  }
});

describe('User accounts', () => {
  let home;

  beforeEach(() => { home = createTempArtifactsHome(); });
  afterEach(() => { cleanupTempDir(home); });

  const usersFile = () => join(home, 'users.json');

  it('creates the account and its 0700 data directory, and returns an art_ token', () => {
    const token = addUser(home, 'come');

    assert.match(token, /^art_[A-Za-z0-9_-]{43}$/);
    const userHome = getUserHome(home, 'come');
    assert.strictEqual(userHome, join(home, 'users', 'come'));
    assert.strictEqual(statSync(userHome).mode & 0o777, 0o700);
    assert(existsSync(join(userHome, 'index.json')));
  });

  it('stores only the SHA-256 of the token, in a 0600 users.json', () => {
    const token = addUser(home, 'come');

    const raw = readFileSync(usersFile(), 'utf-8');
    assert(!raw.includes(token), 'users.json must never contain the token');
    assert(!raw.includes(token.slice(4)), 'users.json must never contain the token');
    const users = JSON.parse(raw);
    assert.match(users.come.tokenSha256, /^[0-9a-f]{64}$/);
    assert(!Number.isNaN(Date.parse(users.come.createdAt)));
    assert.strictEqual(statSync(usersFile()).mode & 0o777, 0o600);
  });

  it('refuses to create an existing account', () => {
    addUser(home, 'come');
    assert.throws(() => addUser(home, 'come'), /already exists/);
  });

  it('does not mistake an Object.prototype property for an existing account', () => {
    assert.throws(() => renewToken(home, 'constructor'), /does not exist/);
    assert.doesNotThrow(() => addUser(home, 'constructor'));
  });

  it('refuses an invalid name without writing anything', () => {
    assert.throws(() => addUser(home, '../evil'), /Invalid username/);
    assert(!existsSync(usersFile()));
    assert(!existsSync(join(home, 'evil')));
  });

  it('lists names and creation dates, never tokens or hashes', () => {
    addUser(home, 'come');
    addUser(home, 'alice');

    const users = listUsers(home);
    assert.deepStrictEqual(users.map(u => u.name).sort(), ['alice', 'come']);
    for (const user of users) {
      assert.deepStrictEqual(Object.keys(user).sort(), ['createdAt', 'name']);
    }
  });

  it('resolves a token to its user, and nothing else', () => {
    const token = addUser(home, 'come');
    addUser(home, 'alice');

    assert.strictEqual(findUserByToken(home, token)?.name, 'come');
    for (const wrong of [undefined, '', 'art_', token.slice(4), `${token}x`, `art_${'A'.repeat(43)}`]) {
      assert.strictEqual(findUserByToken(home, wrong), null, String(wrong));
    }
  });

  it('renews a token: the old one stops working immediately, the new one works', () => {
    const oldToken = addUser(home, 'come');
    const newToken = renewToken(home, 'come');

    assert.notStrictEqual(newToken, oldToken);
    assert.strictEqual(findUserByToken(home, oldToken), null);
    assert.strictEqual(findUserByToken(home, newToken)?.name, 'come');
  });

  it('removes the account and its data directory', () => {
    const token = addUser(home, 'come');
    const userHome = getUserHome(home, 'come');

    const removed = removeUser(home, 'come');

    assert.strictEqual(removed.userHome, userHome);
    assert(!existsSync(userHome));
    assert.strictEqual(findUserByToken(home, token), null);
    assert.deepStrictEqual(listUsers(home), []);
  });

  it('refuses to renew or remove an unknown account', () => {
    assert.throws(() => renewToken(home, 'ghost'), /does not exist/);
    assert.throws(() => removeUser(home, 'ghost'), /does not exist/);
  });

  it('ignores an entry whose name is not a valid username', () => {
    const token = addUser(home, 'come');
    const users = JSON.parse(readFileSync(usersFile(), 'utf-8'));
    writeFileSync(usersFile(), JSON.stringify({ '..': users.come }));

    assert.strictEqual(findUserByToken(home, token), null);
  });

  it('refuses to overwrite a corrupted users.json', () => {
    writeFileSync(usersFile(), '{ not json');
    assert.throws(() => addUser(home, 'come'));
    assert.strictEqual(readFileSync(usersFile(), 'utf-8'), '{ not json');
  });

  for (const content of ['null', '[]']) {
    it(`rejects tokens without throwing, and refuses to overwrite, a users.json set to ${content}`, () => {
      writeFileSync(usersFile(), content);
      assert.strictEqual(findUserByToken(home, 'art_' + 'A'.repeat(43)), null);
      assert.throws(() => addUser(home, 'x'));
      assert.strictEqual(readFileSync(usersFile(), 'utf-8'), content);
    });
  }

  it('refuses to create an account over an existing data directory', () => {
    mkdirSync(join(home, 'users', 'bob'), { recursive: true });
    assert.throws(() => addUser(home, 'bob'), /already exists/);
    assert(!listUsers(home).some(u => u.name === 'bob'));
  });
});
