# artifacts

Universal artifact system for agents - API only (MCP + REST)

## Description

Artifacts is a zero-dependency artifact management system providing both MCP and REST APIs. It allows agents to create, store, retrieve, and manage artifacts of various types (HTML, Markdown, SVG, images, etc.) with full versioning support.

- **Zero dependencies**: Pure Node.js, no npm packages required
- **Node.js**: >= 22
- **API only**: MCP server + REST endpoints (no web UI)

## Quick Start

```bash
# Create a user: prints its token once, store it now
node bin/artifacts.js user add come

# Start the server on a random port
node bin/artifacts.js serve

# Start on a specific port, with a custom artifacts home
node bin/artifacts.js serve --port 4789 --artifacts-home /path/to/artifacts
```

Every request carries the user's token in `Authorization: Bearer <token>`. The server writes its endpoints (never a token) to `$ARTIFACTS_HOME/server.json` (or `~/.artifacts/server.json` if `ARTIFACTS_HOME` is not set) for local port discovery.

## User accounts

Accounts are managed only from the command line, on the server machine. There is no administration route in the API. Every command accepts `--artifacts-home <dir>` (default: `ARTIFACTS_HOME`, then `~/.artifacts`), like `serve`.

| Command | Effect |
|---------|--------|
| `artifacts user add <name>` | Creates the account and its data directory, and prints its token **once**. Fails if the name exists. |
| `artifacts user list` | Lists names and creation dates. Never prints a token or a hash. |
| `artifacts user token <name>` | Replaces the token and prints the new one once. The previous token stops working immediately. |
| `artifacts user remove <name>` | Removes the account **and** its data directory, so a future account with the same name inherits nothing. |

A name has 1 to 32 characters among `a-z`, `0-9`, `_` and `-`, and starts with a letter or a digit. Any other name is refused, uppercase included: on a case-insensitive file system, `Come` and `come` would share a directory.

Changes apply to the running server without a restart.

## Configuring an MCP client

A client only needs the MCP URL and one header. Nothing ties it to a vendor: any MCP client that speaks Streamable HTTP and can send a header works.

```bash
# Any HTTP client: curl
curl -X POST http://127.0.0.1:4789/mcp \
  -H "Authorization: Bearer $ARTIFACTS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

# Claude Code
claude mcp add --transport http artifacts http://127.0.0.1:4789/mcp \
  --header "Authorization: Bearer $ARTIFACTS_TOKEN"
```

A client that only speaks stdio can go through a local relay such as [`mcp-remote`](https://github.com/geelen/mcp-remote). The space of `Bearer <token>` lives in an environment variable, because some clients mangle spaces in arguments:

```json
{
  "mcpServers": {
    "artifacts": {
      "command": "npx",
      "args": ["mcp-remote", "https://box.tailnet.ts.net/mcp", "--header", "Authorization:${AUTH_HEADER}"],
      "env": { "AUTH_HEADER": "Bearer art_..." }
    }
  }
}
```

## Remote access

The server has no TLS. Expose it only on a trusted network or through a VPN you manage.

| Option | Default | Effect |
|--------|---------|--------|
| `--host <address>` | `127.0.0.1` | Address to listen on. A warning is printed when it is not a loopback address. |
| `--allowed-host <name>` | | Extra name accepted in the `Host` header. Repeatable. |

The `Host` header must be `127.0.0.1`, `localhost`, the `--host` address (unless it is `0.0.0.0` or `::`) or an `--allowed-host` name. Its port is ignored.

### Limits

An authenticated account cannot flood the server:

| Option | Default | Effect |
|--------|---------|--------|
| `--max-body-size <bytes>` | `10485760` (10 MiB) | Largest accepted request body. Above it, `413` and the connection is closed; the check uses `Content-Length` when present and the bytes actually received (chunked bodies). A client still sending a large body may see the connection reset instead of the `413`. |
| `--rate-limit <n>` | `300` | Requests per user per minute. Above it, `429` with a `Retry-After` header (seconds), and the connection is closed. `0` disables it. |

The rate limit counts per user, never per IP address: behind `tailscale serve` or a reverse proxy, every request comes from `127.0.0.1`. A JSON-RPC batch counts as many requests as it holds messages; opening an SSE stream counts as one. Requests without a valid token are not counted (they get a 404).

Each user can have at most 4 request bodies being received at the same time; more get `429` with `Retry-After: 1`, and their connection is closed so their body is not read. Memory used by request bodies therefore stays below number of accounts × 4 × `--max-body-size`: on a small machine, lower `--max-body-size`.

### Recipe: Tailscale

Keep the server on the loopback address and let `tailscale serve` provide HTTPS to your tailnet only:

```bash
node bin/artifacts.js serve --port 4789 --allowed-host box.tailnet.ts.net
tailscale serve --bg --https=443 http://127.0.0.1:4789
```

Replace `box.tailnet.ts.net` with `<machine>.<tailnet>.ts.net`, the name of the server machine in your tailnet. Clients then use `https://box.tailnet.ts.net/mcp`. Run `tailscale serve --https=443 off` to stop exposing it.

## REST API Endpoints

All REST endpoints require the `Authorization: Bearer <token>` header and an allowed `Host` header. They only see the artifacts of the token's user.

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

`GET /mcp` opens an SSE stream that receives the `artifacts/updated` and `artifacts/comment` notifications of the token's user only. A stream opened with a token that was since replaced or removed is closed, at the latest at the next notification.

## Security

- One token per user, generated by the server: `art_` followed by 32 random bytes in base64url. The prefix lets secret scanners spot a leaked token.
- Only the SHA-256 of each token is stored, in `users.json` (mode 0600). The token itself is shown once, at creation or renewal.
- Each user's data lives in its own directory. The user always comes from the token, never from a tool argument, a URL parameter or another header.
- A missing, malformed or unknown token returns 404 (never 401/403, to avoid confirming the port is live)
- Request bodies are capped (`--max-body-size`, 413) and each user is rate limited (`--rate-limit`, 429), see [Limits](#limits)
- Invalid Host header returns 404. A missing Host header also returns 404 for HTTP/1.0; HTTP/1.1 requires it, so Node.js itself answers 400 before the server sees the request

## Storage

`ARTIFACTS_HOME` (default: `~/.artifacts`) contains:

- `users.json`: accounts and token hashes
- `server.json`: endpoints of the running server, for local discovery
- `users/<name>/`: one directory per user (mode 0700), containing:
  - each artifact as `{slug}.{ext}` (e.g., `my-artifact.html`)
  - metadata, comments included, in `index.json`
  - versions in `.versions/{slug}/v{n}.{ext}`

Paths are not stored in `index.json`, so `ARTIFACTS_HOME` can be moved. Artifacts left at the root of `ARTIFACTS_HOME` by earlier versions are ignored.

## Running Tests

```bash
npm test
```

All tests require Node.js >= 22.

## License

MIT
