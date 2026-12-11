#!/usr/bin/env node
/**
 * Artifacts CLI
 */

import { createServerAsync } from '../server/index.js';
import { generateToken, getArtifactsHome } from '../server/auth.js';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const args = process.argv.slice(2);
const command = args[0];

if (!command) {
  printUsage();
  process.exit(1);
}

switch (command) {
  case 'serve': runServe(args.slice(1)); break;
  case 'ui': runUI(args.slice(1)); break;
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

async function runUI(args) {
  const options = parseUIArgs(args);
  try {
    const { createAppServer } = await import('../app/server.js');
    const appServer = await createAppServer(options);
    console.log(`\nArtifacts UI started on http://127.0.0.1:${appServer.port}`);
    console.log(`Proxying API to http://127.0.0.1:${options.serverPort}/api`);
    console.log('\nPress Ctrl+C to stop\n');
    process.appServer = appServer;
    process.on('SIGINT', async () => { console.log('\nStopping...'); await appServer.stop(); process.exit(0); });
    process.on('SIGTERM', async () => { console.log('\nStopping...'); await appServer.stop(); process.exit(0); });
  } catch (err) {
    console.error('Failed to start UI:', err.message);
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

function parseUIArgs(args) {
  const options = {};
  let i = 0;
  while (i < args.length) {
    switch (args[i]) {
      case '--port': options.port = parseInt(args[++i], 10); break;
      case '--server-port': options.serverPort = parseInt(args[++i], 10); break;
      case '--server-token': options.serverToken = args[++i]; break;
      default:
        const port = parseInt(args[i], 10);
        if (!isNaN(port)) { options.port = port; i++; }
        else { console.error(`Unknown option: ${args[i]}`); printUsage(); process.exit(1); }
    }
    i++;
  }
  if (!options.serverToken) {
    try {
      const possiblePaths = [
        join(homedir(), '.artifacts', 'server.json'),
        join(homedir(), '.artifacts/server.json')
      ];
      for (const path of possiblePaths) {
        if (existsSync(path)) {
          const config = JSON.parse(readFileSync(path, 'utf-8'));
          if (config.token) {
            options.serverToken = config.token;
            if (config.endpoint) {
              options.serverPort = parseInt(new URL(config.endpoint).port, 10);
            }
            break;
          }
        }
      }
    } catch {}
  }
  if (!options.serverPort) options.serverPort = 4789;
  return options;
}

function printUsage() {
  console.log(`
Usage:
  artifacts serve [options] [port]    Start the artifacts server
  artifacts ui [options] [port]      Start the web UI

Options for serve:
  --port <port>       Port to listen on (default: random)
  --artifacts-home    Override ARTIFACTS_HOME directory
  --token <token>     Use specific token (default: auto-generated)

Options for ui:
  --port <port>       Port to listen on (default: 4790)
  --server-port       Artifacts server port (default: from ~/.artifacts/server.json or 4789)
  --server-token      Artifacts server token (default: from ~/.artifacts/server.json)

Examples:
  artifacts serve                     # Start server on random port
  artifacts serve --port 4789         # Start server on port 4789
  artifacts ui --port 4790            # Start UI on port 4790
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
