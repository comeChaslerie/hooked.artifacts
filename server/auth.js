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
 * Write server config to server.json with mode 0600
 * @param {string} artifactsHome
 * @param {number} port
 * @param {string} token
 */
export function writeServerConfig(artifactsHome, port, token) {
  const configDir = artifactsHome;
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
 * Returns: { valid: boolean, hostInvalid: boolean, tokenMissing: boolean, tokenInvalid: boolean }
 * @param {import('node:http').IncomingMessage} req
 * @param {string} expectedToken
 * @returns {object} validation result
 */
export function validateRequest(req, expectedToken) {
  const host = req.headers.host;
  if (!isValidHost(host)) {
    return { valid: false, hostInvalid: true, tokenMissing: false, tokenInvalid: false };
  }

  const token = req.headers['x-artifacts-token'];
  if (!token) {
    return { valid: false, hostInvalid: false, tokenMissing: true, tokenInvalid: false };
  }
  if (token !== expectedToken) {
    return { valid: false, hostInvalid: false, tokenMissing: false, tokenInvalid: true };
  }

  return { valid: true, hostInvalid: false, tokenMissing: false, tokenInvalid: false };
}

/**
 * Create auth middleware with proper HTTP status codes
 * @param {string} token
 * @returns {Function} middleware function
 */
export function createAuthMiddleware(token) {
  return (req, res, next) => {
    const result = validateRequest(req, token);
    if (!result.valid) {
      if (result.hostInvalid) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not Found');
      } else if (result.tokenMissing) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Missing X-Artifacts-Token header' }));
      } else if (result.tokenInvalid) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid token' }));
      }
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
