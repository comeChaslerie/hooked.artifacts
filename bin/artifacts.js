#!/usr/bin/env node
/**
 * Artifacts CLI
 */

import { createServerAsync } from '../server/index.js';
import { readFileSync } from 'node:fs';
import { parseArgs as parseCliArgs } from 'node:util';

const args = process.argv.slice(2);
const command = args[0];

if (!command) {
  printUsage();
  process.exit(1);
}

switch (command) {
  case 'serve': runServe(args.slice(1)); break;
  case '--help': case '-h': printUsage(); process.exit(0);
  case '--version': case '-v': printVersion(); process.exit(0);
  default: printUsage(); process.exit(1);
}

async function runServe(args) {
  const options = parseServeArgs(args);
  try {
    const server = await createServerAsync(options);
    console.log(`\nArtifacts server started on http://127.0.0.1:${server.port}`);
    console.log(`Token: ${server.token}`);
    console.log(`MCP endpoint: http://127.0.0.1:${server.port}/mcp`);
    console.log(`API endpoint: http://127.0.0.1:${server.port}/api`);
    console.log('\nPress Ctrl+C to stop\n');
    process.on('SIGINT', async () => { console.log('\nStopping...'); await server.stop(); process.exit(0); });
    process.on('SIGTERM', async () => { console.log('\nStopping...'); await server.stop(); process.exit(0); });
  } catch (err) {
    console.error('Failed to start server:', err.message);
    process.exit(1);
  }
}

function parseServeArgs(args) {
  let values, positionals;
  try {
    ({ values, positionals } = parseCliArgs({
      args,
      allowPositionals: true,
      options: {
        port: { type: 'string' },
        token: { type: 'string' },
        'artifacts-home': { type: 'string' }
      }
    }));
  } catch (err) {
    exitWithUsage(err.message);
  }
  if (positionals.length > 1) exitWithUsage(`Unexpected argument: ${positionals[1]}`);
  const rawPort = values.port ?? positionals[0];
  return {
    port: rawPort === undefined ? undefined : parsePort(rawPort),
    token: values.token,
    artifactsHome: values['artifacts-home']
  };
}

function parsePort(value) {
  const port = Number(value);
  if (!/^\d+$/.test(value) || port > 65535) exitWithUsage(`Invalid port: ${value}`);
  return port;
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

Options:
  --port <port>       Port to listen on (default: random)
  --artifacts-home    Override ARTIFACTS_HOME directory
  --token <token>     Use specific token (default: auto-generated)

Examples:
  artifacts serve                     # Start server on random port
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
