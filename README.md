# artifacts

Universal artifact system for agents - API only (MCP + REST)

## Description

Artifacts is a zero-dependency artifact management system providing both MCP and REST APIs. It allows agents to create, store, retrieve, and manage artifacts of various types (HTML, Markdown, SVG, images, etc.) with full versioning support.

- **Zero dependencies**: Pure Node.js, no npm packages required
- **Node.js**: >= 22
- **API only**: MCP server + REST endpoints (no web UI)

## Quick Start

```bash
# Start the server on a random port
node bin/artifacts.js serve

# Start on a specific port
node bin/artifacts.js serve --port 4789

# With custom token and artifacts home
node bin/artifacts.js serve --port 4789 --token my-secret-token --artifacts-home /path/to/artifacts
```

The server generates a token automatically and saves configuration to `$ARTIFACTS_HOME/server.json` (or `~/.artifacts/server.json` if ARTIFACTS_HOME is not set).

## REST API Endpoints

All REST endpoints require the `X-Artifacts-Token` header and a valid `Host` header (127.0.0.1 or localhost).

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/health` | Health check |
| GET | `/api/artifacts` | List all artifacts |
| GET | `/api/artifacts/{slug}` | Get artifact metadata and content |
| GET | `/api/artifacts/{slug}/raw` | Get raw artifact content |
| GET | `/api/artifacts/{slug}/versions` | List artifact versions |
| POST | `/api/artifacts/{slug}/comments` | Add a comment to an artifact |
| GET | `/api/artifacts/{slug}/comments` | Get all comments for an artifact |

## MCP Tools

The MCP server exposes the following tools via the `/mcp` endpoint:

- `artifacts_create`: Create a new artifact
- `artifacts_get`: Get artifact by slug
- `artifacts_list`: List all artifacts
- `artifacts_update`: Update an existing artifact (creates version)
- `artifacts_delete`: Delete an artifact
- `artifacts_open`: Open artifact URL
- `artifacts_list_versions`: List versions of an artifact
- `artifacts_restore_version`: Restore a specific version

A `POST /mcp` that only carries JSON-RPC notifications (single or batch) gets `202 Accepted` with an empty body.

## Security

- All requests require `X-Artifacts-Token` header
- `Host` header must be `127.0.0.1` or `localhost` (returns 404 otherwise)
- Invalid or missing token returns 404 (never 401/403, to avoid confirming the port is live)
- Invalid Host header returns 404. A missing Host header also returns 404 for HTTP/1.0; HTTP/1.1 requires it, so Node.js itself answers 400 before the server sees the request

## Storage

Artifacts are stored in the `ARTIFACTS_HOME` directory (default: `~/.artifacts`):

- Each artifact is saved as `{slug}.{ext}` (e.g., `my-artifact.html`)
- Metadata is stored in `index.json`
- Versions are stored in `.versions/{slug}/`
- Comments are stored per artifact in the metadata
- Server configuration is saved to `server.json`

## Running Tests

```bash
npm test
```

All tests require Node.js >= 22.

## License

MIT
