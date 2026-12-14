/**
 * User accounts: ARTIFACTS_HOME/users.json and one data directory per user.
 *
 * Only the CLI writes users.json; the server reads it on every request, so an
 * account added, renewed or removed by the CLI applies without a restart.
 * Only the SHA-256 of each token is stored, never the token itself.
 */

import { randomBytes, createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { initStorage } from './store.js';

const USERS_FILE = 'users.json';
const USERS_DIR = 'users';
// Lowercase only: on a case-insensitive file system (APFS by default), "Come" and
// "come" would share a directory. No dot or slash: the name becomes a path segment.
const USERNAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;
// The art_ prefix lets secret scanners spot a leaked token.
const TOKEN_PREFIX = 'art_';
const TOKEN_PATTERN = /^art_[A-Za-z0-9_-]{43}$/;

export function validateUsername(name) {
  if (typeof name !== 'string' || !USERNAME_PATTERN.test(name)) {
    throw new Error(
      `Invalid username: "${name}". Use 1 to 32 characters among a-z, 0-9, "_" and "-", starting with a letter or a digit.`
    );
  }
}

export function getUserHome(artifactsHome, name) {
  validateUsername(name);
  return join(artifactsHome, USERS_DIR, name);
}

function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

function generateToken() {
  return TOKEN_PREFIX + randomBytes(32).toString('base64url');
}

// Throws on a corrupted file: the CLI must never overwrite existing accounts with an empty list.
function readUsers(artifactsHome) {
  const path = join(artifactsHome, USERS_FILE);
  if (!existsSync(path)) return {};
  const users = JSON.parse(readFileSync(path, 'utf-8'));
  if (!users || typeof users !== 'object' || Array.isArray(users)) throw new Error(`${USERS_FILE}: expected an object`);
  return users;
}

// Write then rename: the server, reading concurrently, never sees a half-written file.
function writeUsers(artifactsHome, users) {
  mkdirSync(artifactsHome, { recursive: true, mode: 0o700 });
  const path = join(artifactsHome, USERS_FILE);
  const tempPath = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(tempPath, JSON.stringify(users, null, 2), { mode: 0o600 });
  renameSync(tempPath, path);
}

function readExistingUser(artifactsHome, name) {
  validateUsername(name);
  const users = readUsers(artifactsHome);
  if (!Object.hasOwn(users, name)) throw new Error(`User "${name}" does not exist`);
  return users;
}

/** Creates the account and its data directory. Returns the token, which is not stored. */
export function addUser(artifactsHome, name) {
  validateUsername(name);
  const users = readUsers(artifactsHome);
  if (Object.hasOwn(users, name)) throw new Error(`User "${name}" already exists`);
  const userHome = getUserHome(artifactsHome, name);
  if (existsSync(userHome)) throw new Error(`Data directory ${userHome} already exists: remove it first`);
  const token = generateToken();
  users[name] = { tokenSha256: hashToken(token), createdAt: new Date().toISOString() };
  initStorage(userHome);
  writeUsers(artifactsHome, users);
  return token;
}

export function listUsers(artifactsHome) {
  return Object.entries(readUsers(artifactsHome)).map(([name, user]) => ({ name, createdAt: user?.createdAt }));
}

/** Replaces the user's token: the previous one stops working at once. Returns the new token. */
export function renewToken(artifactsHome, name) {
  const users = readExistingUser(artifactsHome, name);
  const token = generateToken();
  users[name] = { ...users[name], tokenSha256: hashToken(token) };
  writeUsers(artifactsHome, users);
  return token;
}

/**
 * Removes the account, then its data directory, so that a future account with the
 * same name does not inherit the data.
 */
export function removeUser(artifactsHome, name) {
  const users = readExistingUser(artifactsHome, name);
  delete users[name];
  writeUsers(artifactsHome, users);
  const userHome = getUserHome(artifactsHome, name);
  rmSync(userHome, { recursive: true, force: true });
  return { name, userHome };
}

/**
 * Returns { name, tokenSha256 } for a valid token, null otherwise (missing,
 * malformed or unknown token, unreadable users.json).
 */
export function findUserByToken(artifactsHome, token) {
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return null;
  return findUserByTokenSha256(artifactsHome, hashToken(token));
}

export function findUserByTokenSha256(artifactsHome, tokenSha256) {
  let users;
  try {
    users = readUsers(artifactsHome);
  } catch (err) {
    console.error(`Cannot read ${USERS_FILE}:`, err.message);
    return null;
  }
  for (const [name, user] of Object.entries(users)) {
    // A hand-edited entry must never turn into a path outside users/.
    if (user?.tokenSha256 === tokenSha256 && USERNAME_PATTERN.test(name)) return { name, tokenSha256 };
  }
  return null;
}
