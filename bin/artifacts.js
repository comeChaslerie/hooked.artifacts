#!/usr/bin/env node
/**
 * Artifacts CLI
 */

import { createServerAsync } from '../server/index.js';
import { generateToken, getArtifactsHome } from '../server/auth.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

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
  const options = parseArgs(args);
  const token = options.token || generateToken();
  try {
    const server = new (await import('../server/index.js')).ArtifactsServer({
      port: options.port,
      token,
      artifactsHome: options.artifactsHome
    });
    server.init();
    const port = await server.start();
    console.log(`\nArtifacts server started on http://127.0.0.1:${port}`);
    console.log(`Token: ${token}`);
    console.log(`MCP endpoint: http://127.0.0.1:${port}/mcp`);
    console.log(`API endpoint: http://127.0.0.1:${port}/api`);
    console.log('\nPress Ctrl+C to stop\n');
    process.artifactsServer = server;
    process.on('SIGINT', async () => { console.log('\nStopping...'); await server.stop(); process.exit(0); });
    process.on('SIGTERM', async () => { console.log('\nStopping...'); await server.stop(); process.exit(0); });
  } catch (err) {
    console.error('Failed to start server:', err.message);
    process.exit(1);
  }
}

function parseArgs(args) {
  const options = {};
  let i = 0;
  while (i < args.length) {
    switch (args[i]) {
      case '--port': options.port = parseInt(args[++i], 10); break;
      case '--artifacts-home': options.artifactsHome = args[++i]; break;
      case '--token': options.token = args[++i]; break;
      default:
        const port = parseInt(args[i], 10);
        if (!isNaN(port)) { options.port = port; i++; }
        else { console.error(`Unknown option: ${args[i]}`); printUsage(); process.exit(1); }
    }
    i++;
  }
  return options;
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
