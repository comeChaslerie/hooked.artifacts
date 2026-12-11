/**
 * Authentication module for artifacts server
 * Generates and validates 32-byte base64url tokens
 * Enforces Host header guard (127.0.0.1/localhost only)
 * Writes server.json to ~/.artifacts with mode 0600
 */

import { randomBytes } from 'node:crypto';
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';

const TOKEN_LENGTH = 32;
const VALID_HOSTS = new Set(['127.0.0.1', 'localhost']);

/**
 * Generate a random 32-byte token as base64url string
 * @returns {string} base64url encoded token
 */
export function generateToken() {
  const bytes = randomBytes(TOKEN_LENGTH);
  return base64url(bytes);
}

/**
 * Validate base64url token length (32 bytes = 43 chars)
 * @param {string} token - token to validate
 * @returns {boolean}
 */
export function isValidTokenFormat(token) {
  if (typeof token !== 'string') return false;
  return token.length === 43 && /^[A-Za-z0-9_-]+$/.test(token);
}

/**
 * Convert buffer to base64url string
 * @param {Buffer} buf
 * @returns {string}
 */
function base64url(buf) {
  return buf.toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

/**
 * Get artifacts home directory
 * @param {string} envOverride - optional ARTIFACTS_HOME override
 * @returns {string}
 */
export function getArtifactsHome(envOverride) {
  return envOverride || process.env.ARTIFACTS_HOME || join(homedir(), '.artifacts');
}

/**
 * Write server config to ~/.artifacts/server.json with mode 0600
 * @param {string} artifactsHome
 * @param {number} port
 * @param {string} token
 */
export function writeServerConfig(artifactsHome, port, token) {
  const configDir = join(homedir(), '.artifacts');
  const configPath = join(configDir, 'server.json');

  if (!existsSync(configDir)) {
    mkdirSync(configDir, { recursive: true, mode: 0o700 });
  }

  const config = {
    endpoint: `http://127.0.0.1:${port}`,
    token: token,
    mcpEndpoint: `http://127.0.0.1:${port}/mcp`
  };

  writeFileSync(configPath, JSON.stringify(config, null, 2), { mode: 0o600 });
  return configPath;
}

/**
 * Validate Host header
 * @param {string} host - Host header value
 * @returns {boolean}
 */
export function isValidHost(host) {
  if (!host) return false;
  const hostname = host.split(':')[0].toLowerCase();
  return VALID_HOSTS.has(hostname);
}

/**
 * Validate request authentication
 * @param {import('node:http').IncomingMessage} req
 * @param {string} expectedToken
 * @returns {boolean}
 */
export function validateRequest(req, expectedToken) {
  const host = req.headers.host;
  if (!isValidHost(host)) {
    return false;
  }

  const token = req.headers['x-artifacts-token'];
  if (!token || token !== expectedToken) {
    return false;
  }

  return true;
}

/**
 * Create auth middleware that returns 404 for invalid requests
 * @param {string} token
 * @returns {Function} middleware function
 */
export function createAuthMiddleware(token) {
  return (req, res, next) => {
    if (!validateRequest(req, token)) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
      return;
    }
    next();
  };
}

export default {
  generateToken,
  isValidTokenFormat,
  getArtifactsHome,
  writeServerConfig,
  isValidHost,
  validateRequest,
  createAuthMiddleware
};
