/**
 * Request authentication helpers: Host header allowlist, bearer token,
 * and the server.json written for local port discovery.
 */

import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { isIP } from 'node:net';

export const DEFAULT_LISTEN_HOST = '127.0.0.1';
const ALWAYS_ALLOWED_HOSTS = ['127.0.0.1', 'localhost'];
const WILDCARD_ADDRESSES = new Set(['0.0.0.0', '::']);

/**
 * Get artifacts home directory
 * @param {string} envOverride - optional ARTIFACTS_HOME override
 * @returns {string}
 */
export function getArtifactsHome(envOverride) {
  return envOverride || process.env.ARTIFACTS_HOME || join(homedir(), '.artifacts');
}

export function isWildcardAddress(address) {
  return WILDCARD_ADDRESSES.has(address);
}

export function isLoopbackAddress(address) {
  return address === 'localhost' || address === '::1' || (isIP(address) === 4 && address.startsWith('127.'));
}

/**
 * Hostnames accepted in the Host header: loopback names, the listen address when
 * it names one interface, and the names given with --allowed-host.
 */
export function buildAllowedHosts(listenHost = DEFAULT_LISTEN_HOST, extraHosts = []) {
  const hosts = [...ALWAYS_ALLOWED_HOSTS, ...extraHosts];
  if (!isWildcardAddress(listenHost)) hosts.push(listenHost);
  return new Set(hosts.map(normalizeHostname));
}

// Brackets are dropped so that "[::1]" (Host header) and "::1" (--host) compare equal.
function normalizeHostname(hostname) {
  return hostname.toLowerCase().replace(/^\[(.*)\]$/, '$1');
}

/**
 * Hostname part of a Host header, without the port: "example.com:4789" → "example.com",
 * "[::1]:4789" → "::1". Returns null for an empty or malformed header.
 */
export function parseHostHeader(host) {
  if (!host) return null;
  const match = host.match(/^(\[[^\]\s]+\]|[^:\[\]\s]+)(?::\d*)?$/);
  return match ? normalizeHostname(match[1]) : null;
}

export function isAllowedHost(host, allowedHosts) {
  const hostname = parseHostHeader(host);
  return hostname !== null && allowedHosts.has(hostname);
}

export function getBearerToken(req) {
  const match = req.headers.authorization?.match(/^Bearer +(\S+)\s*$/i);
  return match ? match[1] : null;
}

/**
 * Base URL clients on this machine use to reach a server listening on `listenHost`.
 * Its host is always both an address the server listens on and an allowed Host.
 */
export function getLocalEndpoint(listenHost, port) {
  const host = isWildcardAddress(listenHost) ? '127.0.0.1' : listenHost;
  return `http://${isIP(host) === 6 ? `[${host}]` : host}:${port}`;
}

/**
 * Write server.json (endpoints only, never a token) with mode 0600
 * @param {string} artifactsHome
 * @param {string} endpoint - base URL, e.g. http://127.0.0.1:4789
 */
export function writeServerConfig(artifactsHome, endpoint) {
  mkdirSync(artifactsHome, { recursive: true, mode: 0o700 });
  const configPath = join(artifactsHome, 'server.json');
  const config = { endpoint, mcpEndpoint: `${endpoint}/mcp` };
  writeFileSync(configPath, JSON.stringify(config, null, 2), { mode: 0o600 });
  return configPath;
}
