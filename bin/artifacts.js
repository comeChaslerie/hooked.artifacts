#!/usr/bin/env node
/**
 * Artifacts CLI
 */

import { createServerAsync } from '../server/index.js';
import { getArtifactsHome, isLoopbackAddress } from '../server/auth.js';
import { addUser, listUsers, renewToken, removeUser, getUserHome } from '../server/users.js';
import { listArtifacts } from '../server/store.js';
import { readFileSync } from 'node:fs';
import { constants } from 'node:buffer';
import { parseArgs as parseCliArgs } from 'node:util';

const args = process.argv.slice(2);
const command = args[0];

if (!command) {
  printUsage();
  process.exit(1);
}

switch (command) {
  case 'serve': runServe(args.slice(1)); break;
  case 'user': runUser(args.slice(1)); break;
  case '--help': case '-h': printUsage(); process.exit(0);
  case '--version': case '-v': printVersion(); process.exit(0);
  default: printUsage(); process.exit(1);
}

async function runServe(args) {
  const options = parseServeArgs(args);
  try {
    const server = await createServerAsync(options);
    const { mcpEndpoint, apiEndpoint, artifactsHome, host, maxBodySize, rateLimit } = server.getInfo();
    console.log(`\nArtifacts server listening on ${host}:${server.port}`);
    console.log(`MCP endpoint: ${mcpEndpoint}`);
    console.log(`API endpoint: ${apiEndpoint}`);
    const rateLimitText = rateLimit === 0 ? 'no rate limit' : `${rateLimit} requests per minute per user`;
    console.log(`Limits: ${rateLimitText}, request body up to ${maxBodySize} bytes`);
    const userCount = listUsers(artifactsHome).length;
    console.log(`Users: ${userCount}`);
    if (userCount === 0) {
      console.warn('Warning: no user yet, every request will be rejected. Create one with `artifacts user add <name>`.');
    }
    if (!isLoopbackAddress(host)) {
      console.warn(`Warning: listening on ${host}, not a loopback address. Traffic is not encrypted (no TLS): use a trusted network or a VPN only.`);
    }
    console.log('\nPress Ctrl+C to stop\n');
    process.on('SIGINT', async () => { console.log('\nStopping...'); await server.stop(); process.exit(0); });
    process.on('SIGTERM', async () => { console.log('\nStopping...'); await server.stop(); process.exit(0); });
  } catch (err) {
    console.error('Failed to start server:', err.message);
    process.exit(1);
  }
}

function parseServeArgs(args) {
  const { values, positionals } = parseOrExit(args, {
    port: { type: 'string' },
    host: { type: 'string' },
    'allowed-host': { type: 'string', multiple: true },
    'max-body-size': { type: 'string' },
    'rate-limit': { type: 'string' },
    'artifacts-home': { type: 'string' }
  });
  if (positionals.length > 1) exitWithUsage(`Unexpected argument: ${positionals[1]}`);
  const rawPort = values.port ?? positionals[0];
  return {
    port: rawPort === undefined ? undefined : parsePort(rawPort),
    host: values.host,
    allowedHosts: values['allowed-host'],
    maxBodySize: parseOptionalInteger(values['max-body-size'], '--max-body-size', 1, constants.MAX_STRING_LENGTH),
    rateLimit: parseOptionalInteger(values['rate-limit'], '--rate-limit', 0),
    artifactsHome: values['artifacts-home']
  };
}

function runUser(args) {
  const { values, positionals } = parseOrExit(args, { 'artifacts-home': { type: 'string' } });
  const [subcommand, name, extra] = positionals;
  const artifactsHome = getArtifactsHome(values['artifacts-home']);
  if (!['add', 'list', 'token', 'remove'].includes(subcommand)) {
    exitWithUsage(`Unknown user command: ${subcommand ?? '(none)'}`);
  }
  const needsName = subcommand !== 'list';
  if (extra !== undefined || (needsName ? name === undefined : name !== undefined)) {
    exitWithUsage(`Usage: artifacts user ${subcommand}${needsName ? ' <name>' : ''}`);
  }

  try {
    switch (subcommand) {
      case 'add': {
        const token = addUser(artifactsHome, name);
        console.log(`User "${name}" created. Data directory: ${getUserHome(artifactsHome, name)}`);
        printTokenOnce(token);
        break;
      }
      case 'list': {
        const users = listUsers(artifactsHome);
        if (users.length === 0) console.log('No user. Create one with `artifacts user add <name>`.');
        for (const user of users) console.log(`${user.name}\tcreated ${user.createdAt}`);
        break;
      }
      case 'token': {
        const token = renewToken(artifactsHome, name);
        console.log(`New token for "${name}". The previous one no longer works.`);
        printTokenOnce(token);
        break;
      }
      case 'remove': {
        const artifactCount = listArtifacts(getUserHome(artifactsHome, name)).length;
        const { userHome } = removeUser(artifactsHome, name);
        console.log(`Removed user "${name}" and its data directory ${userHome} (${artifactCount} artifact(s)).`);
        break;
      }
    }
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}

function printTokenOnce(token) {
  console.log(`\nToken (shown only once, store it now):\n\n  ${token}\n`);
  console.log('Clients send it in the header:  Authorization: Bearer <token>');
}

function parseOrExit(args, options) {
  try {
    return parseCliArgs({ args, allowPositionals: true, options });
  } catch (err) {
    exitWithUsage(err.message);
  }
}

function parsePort(value) {
  const port = Number(value);
  if (!/^\d+$/.test(value) || port > 65535) exitWithUsage(`Invalid port: ${value}`);
  return port;
}

function parseOptionalInteger(value, option, min, max) {
  if (value === undefined) return undefined;
  const number = Number(value);
  const tooLarge = max !== undefined && number > max;
  if (!/^\d+$/.test(value) || number < min || !Number.isSafeInteger(number) || tooLarge) {
    const expected = max === undefined ? `an integer >= ${min}` : `an integer between ${min} and ${max}`;
    exitWithUsage(`Invalid ${option}: ${value} (expected ${expected})`);
  }
  return number;
}

function exitWithUsage(message) {
  console.error(message);
  printUsage();
  process.exit(1);
}

function printUsage() {
  console.log(`
Usage:
  artifacts serve [options] [port]    Start the artifacts server
  artifacts user add <name>           Create a user and print its token (once)
  artifacts user list                 List users and their creation dates
  artifacts user token <name>         Replace the user's token and print the new one (once)
  artifacts user remove <name>        Remove the user and all its artifacts

Serve options:
  --port <port>             Port to listen on (default: random)
  --host <address>          Address to listen on (default: 127.0.0.1)
  --allowed-host <name>     Extra accepted Host header name (repeatable)
  --max-body-size <bytes>   Max request body size, 413 above (default: 10485760, 10 MiB)
  --rate-limit <n>          Max requests per user per minute, 429 above; 0 disables (default: 300)

Common options:
  --artifacts-home <dir>    Override ARTIFACTS_HOME directory (default: ~/.artifacts)

User names: 1 to 32 characters among a-z, 0-9, "_" and "-", starting with a letter or a digit.

Examples:
  artifacts user add come             # Create user "come"
  artifacts serve --port 4789         # Start server on port 4789
`);
}

function printVersion() {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf-8'));
    console.log(`artifacts v${pkg.version}`);
  } catch {
    console.log('artifacts v1.0.0');
  }
}
