<div align="center">

# hooked.artifacts

**A self-hosted artifact server for AI agents.**<br>
Agents publish HTML, Markdown and SVG pages over MCP, every change is versioned,<br>
and people read and comment them over a plain REST API.

[![CI](https://github.com/comeChaslerie/hooked.artifacts/actions/workflows/ci.yml/badge.svg)](https://github.com/comeChaslerie/hooked.artifacts/actions/workflows/ci.yml)
![Node.js >= 22](https://img.shields.io/badge/node-%3E%3D%2022-339933?logo=nodedotjs&logoColor=white)
![Zero dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)
![MCP Streamable HTTP](https://img.shields.io/badge/MCP-Streamable%20HTTP-6e56cf)
![License: MIT](https://img.shields.io/badge/license-MIT-blue)

[Quick start](#quick-start) · [Command line](#command-line) · [Connect a client](#connect-an-mcp-client) · [MCP tools](#mcp-tools) · [REST API](#rest-api) · [Remote access](#remote-access) · [Security](#security)

</div>

---

## Why

- **Zero dependencies.** Pure Node.js ≥ 22: nothing to download, nothing to audit beyond this repository.
- **Any MCP client.** Streamable HTTP and one header: Claude Code, pi, or any client that can send `Authorization`. Stdio-only clients go through a relay.
- **Versioned.** An update or a restore never loses the previous content: it becomes a numbered version you can restore.
- **Multi-user, isolated.** One account and one token per person. An account only ever sees its own artifacts.
- **Quiet by default.** Listens on loopback only. Without a valid token and an allowed `Host`, every route answers the same `404`, so a scanner cannot even tell the server is there. Request bodies are capped and each user is rate limited.
- **API only.** MCP for agents, REST for everything else, SSE for live notifications. No web UI to host.

## How it works

```mermaid
flowchart LR
    agent["Agent<br/>Claude Code, pi, …"] -->|"MCP tools<br/>POST /mcp"| server["artifacts serve"]
    viewer["Viewer<br/>front end, scripts, curl"] -->|"REST<br/>/api/…"| server
    server -.->|"SSE notifications<br/>GET /mcp"| watcher["Watcher"]
    server --- disk[("ARTIFACTS_HOME<br/>one folder per user")]
```

Every request carries a user's token. The server resolves the user from that token alone, then reads and writes only in that user's directory.

## Quick start

**1. Install** the `artifacts` command. No dependency gets downloaded.

```bash
npm install -g github:comeChaslerie/hooked.artifacts
```

> From a clone, `node bin/artifacts.js` works wherever `artifacts` appears below.

**2. Create an account.** Its token (`art_…`) is printed **once**: store it now.

```bash
artifacts user add alice
export ARTIFACTS_TOKEN=art_...   # the token printed above
```

**3. Start the server.**

```bash
artifacts serve --port 4789
```

**4. Publish a first artifact** over MCP, then read it back over REST.

```bash
curl -s http://127.0.0.1:4789/mcp \
  -H "Authorization: Bearer $ARTIFACTS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"artifacts_create","arguments":{"name":"Hello world","type":"html","content":"<h1>Hello</h1>"}}}'

curl -s http://127.0.0.1:4789/api/artifacts/hello-world/raw \
  -H "Authorization: Bearer $ARTIFACTS_TOKEN"
# <h1>Hello</h1>
```

**5. Plug in your agent:** see [Connect an MCP client](#connect-an-mcp-client).

## Command line

### `artifacts serve`

| Option | Default | Effect |
|--------|---------|--------|
| `--port <port>` | random | Port to listen on. Also accepted as a positional argument: `artifacts serve 4789`. |
| `--host <address>` | `127.0.0.1` | Address to listen on. See [Remote access](#remote-access). |
| `--allowed-host <name>` | | Extra name accepted in the `Host` header. Repeatable. |
| `--max-body-size <bytes>` | `10485760` (10 MiB) | Largest accepted request body. See [Limits](#limits). |
| `--rate-limit <n>` | `300` | Requests per user per minute. `0` disables it. See [Limits](#limits). |
| `--artifacts-home <dir>` | `ARTIFACTS_HOME`, then `~/.artifacts` | Data directory. |

At start-up the server prints its endpoints, its limits and its number of users. It warns when there is no user yet (every request would be rejected) and when it listens on an address that is not loopback. `Ctrl+C` or `SIGTERM` stops it cleanly, closing the open SSE streams.

The server writes its endpoints, never a token, to `$ARTIFACTS_HOME/server.json` for local port discovery:

```json
{ "endpoint": "http://127.0.0.1:4789", "mcpEndpoint": "http://127.0.0.1:4789/mcp" }
```

### `artifacts user`

Accounts are managed only from the command line, on the server machine: the API has no administration route. Every command accepts `--artifacts-home <dir>`, like `serve`.

| Command | Effect |
|---------|--------|
| `artifacts user add <name>` | Creates the account and its data directory, and prints its token **once**. Fails if the name exists. |
| `artifacts user list` | Lists names and creation dates. Never prints a token or a hash. |
| `artifacts user token <name>` | Replaces the token and prints the new one once. The previous token stops working immediately. |
| `artifacts user remove <name>` | Removes the account **and** its data directory, so a future account with the same name inherits nothing. |

A name has 1 to 32 characters among `a-z`, `0-9`, `_` and `-`, and starts with a letter or a digit. Any other name is refused, uppercase included: on a case-insensitive file system, `Alice` and `alice` would share a directory.

Changes apply to the running server without a restart.

### Environment

| Variable | Effect |
|----------|--------|
| `ARTIFACTS_HOME` | Data directory (default: `~/.artifacts`). `--artifacts-home` takes precedence. |
| `ARTIFACTS_MCP_DEBUG` | When set, logs to stderr the MCP methods that have no dedicated handler. |

## Connect an MCP client

A client only needs the MCP URL and one header. Nothing ties it to a vendor: any MCP client that speaks Streamable HTTP and can send a header works.

**Claude Code**

```bash
claude mcp add --transport http artifacts http://127.0.0.1:4789/mcp \
  --header "Authorization: Bearer $ARTIFACTS_TOKEN"
```

Add `--scope user` to make it available in every project.

**Any HTTP client**

```bash
curl -X POST http://127.0.0.1:4789/mcp \
  -H "Authorization: Bearer $ARTIFACTS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

<details>
<summary><b>Stdio-only clients</b>, through <code>mcp-remote</code></summary>

<br>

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

</details>

<details>
<summary><b>Protocol details</b></summary>

<br>

- Transport: MCP Streamable HTTP, with JSON responses. Protocol versions `2025-06-18`, `2025-03-26` and `2024-11-05`; a client asking for another one gets `2025-06-18`.
- Methods: `initialize`, `ping`, `tools/list` and `tools/call`. `resources/list`, `prompts/list` and a few other optional methods answer an empty result, so that client handshakes do not fail.
- JSON-RPC batches are accepted.
- A `POST /mcp` that only carries JSON-RPC notifications (single or batch) gets `202 Accepted` with an empty body.
- A tool result comes both as a JSON text block in `content` and as `structuredContent`.

</details>

## MCP tools

| Tool | Arguments | Returns |
|------|-----------|---------|
| `artifacts_create` | `name`, `type`, `content` | `{ slug, url }` |
| `artifacts_get` | `slug` | `{ slug, name, type, content, version, createdAt, updatedAt }` |
| `artifacts_list` | | `[{ slug, name, type, ext, createdAt, updatedAt, versions }]` |
| `artifacts_update` | `slug`, `content` | `{ slug, version }`: the number given to the previous content |
| `artifacts_delete` | `slug` | `{ slug, deleted: true }`: the artifact goes with all its versions |
| `artifacts_open` | `slug` | `{ url }` |
| `artifacts_list_versions` | `slug` | `{ slug, versions: [{ version, timestamp }] }` |
| `artifacts_restore_version` | `slug`, `version` | `{ slug, version, restoredAt }` |

**Types.**

| `type` | Stored as | Served as |
|--------|-----------|-----------|
| `html` | `{slug}.html` | `text/html` |
| `markdown` | `{slug}.md` | `text/markdown` |
| `svg` | `{slug}.svg` | `image/svg+xml` |
| `image` | `{slug}.png` | `image/png` |

**Slugs.** The slug comes from the name: lowercased, spaces turned into `-`, characters outside `a-z`, `0-9`, `_` and `-` dropped. A slug already taken gets `-2`, `-3`, … So `Hello world` becomes `hello-world`.

**Versions.** `artifacts_update` and `artifacts_restore_version` first save the current content as the next numbered version (`v1`, `v2`, …), then write the new content. `artifacts_list_versions` lists these saved versions, and restoring one never loses the content it replaces.

**URLs.** The `url` of `artifacts_create` and `artifacts_open` is the path `/app/artifacts/{slug}`, for a front end to resolve. This server serves nothing at that path.

### Notifications

`GET /mcp` opens an SSE stream. It starts with a `server/connected` event, then receives the notifications of the token's user only:

| Notification | Sent after | `params` |
|--------------|------------|----------|
| `artifacts/updated` | an update, a restore or a delete | `{ slug, timestamp }` |
| `artifacts/comment` | a comment posted over REST | `{ slug, zone, comment, timestamp }` |

A stream opened with a token that was since replaced or removed is closed, at the latest at the next notification.

## REST API

Every route requires the `Authorization: Bearer <token>` header and an allowed `Host` header, `/api/health` included. A route only sees the artifacts of the token's user.

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/health` | Health check: `{ "ok": true }` |
| `GET` | `/api/artifacts` | List all artifacts |
| `GET` | `/api/artifacts/{slug}` | Get artifact metadata and content |
| `GET` | `/api/artifacts/{slug}/raw` | Get raw artifact content, with its content type |
| `GET` | `/api/artifacts/{slug}/versions` | List artifact versions |
| `POST` | `/api/artifacts/{slug}/comments` | Add a comment to an artifact: `201` |
| `GET` | `/api/artifacts/{slug}/comments` | Get all comments for an artifact |

A comment carries a free-form `zone`, the part of the artifact it is about, and its text:

```bash
curl -s -X POST http://127.0.0.1:4789/api/artifacts/hello-world/comments \
  -H "Authorization: Bearer $ARTIFACTS_TOKEN" \
  -d '{"zone":"h1","comment":"Bigger title, please"}'
```

## Remote access

> [!WARNING]
> The server has no TLS. Expose it only on a trusted network or through a VPN you manage.

| Option | Default | Effect |
|--------|---------|--------|
| `--host <address>` | `127.0.0.1` | Address to listen on. A warning is printed when it is not a loopback address. |
| `--allowed-host <name>` | | Extra name accepted in the `Host` header. Repeatable. |

The `Host` header must be `127.0.0.1`, `localhost`, the `--host` address (unless it is `0.0.0.0` or `::`) or an `--allowed-host` name. Its port is ignored.

### Recipe: Tailscale

Keep the server on the loopback address and let `tailscale serve` provide HTTPS to your tailnet only:

```bash
artifacts serve --port 4789 --allowed-host box.tailnet.ts.net
tailscale serve --bg --https=443 http://127.0.0.1:4789
```

Replace `box.tailnet.ts.net` with `<machine>.<tailnet>.ts.net`, the name of the server machine in your tailnet. Clients then use `https://box.tailnet.ts.net/mcp`. Run `tailscale serve --https=443 off` to stop exposing it.

### Limits

An authenticated account cannot flood the server:

| Option | Default | Effect |
|--------|---------|--------|
| `--max-body-size <bytes>` | `10485760` (10 MiB) | Largest accepted request body. Above it, `413` and the connection is closed; the check uses `Content-Length` when present and the bytes actually received (chunked bodies). A client still sending a large body may see the connection reset instead of the `413`. |
| `--rate-limit <n>` | `300` | Requests per user per minute. Above it, `429` with a `Retry-After` header (seconds), and the connection is closed. `0` disables it. |

The rate limit counts per user, never per IP address: behind `tailscale serve` or a reverse proxy, every request comes from `127.0.0.1`. A JSON-RPC batch counts as many requests as it holds messages; opening an SSE stream counts as one. Requests without a valid token are not counted (they get a 404).

Each user can have at most 4 request bodies being received at the same time; more get `429` with `Retry-After: 1`, and their connection is closed so their body is not read. Memory used by request bodies therefore stays below number of accounts × 4 × `--max-body-size`: on a small machine, lower `--max-body-size`.

## Security

- One token per user, generated by the server: `art_` followed by 32 random bytes in base64url. The prefix lets secret scanners spot a leaked token.
- Only the SHA-256 of each token is stored, in `users.json` (mode 0600). The token itself is shown once, at creation or renewal.
- Each user's data lives in its own directory. The user always comes from the token, never from a tool argument, a URL parameter or another header.
- A missing, malformed or unknown token returns 404 (never 401/403, to avoid confirming the port is live).
- Request bodies are capped (`--max-body-size`, 413) and each user is rate limited (`--rate-limit`, 429), see [Limits](#limits).
- An invalid `Host` header returns 404. A missing `Host` header also returns 404 for HTTP/1.0; HTTP/1.1 requires it, so Node.js itself answers 400 before the server sees the request.

## Storage

```text
~/.artifacts/                    ARTIFACTS_HOME
├── users.json                   accounts and token hashes (0600)
├── server.json                  endpoints of the running server (0600)
└── users/
    └── alice/                   one directory per user (0700)
        ├── index.json           metadata, versions and comments
        ├── hello-world.html     current content: {slug}.{ext}
        └── .versions/
            └── hello-world/
                └── v1.html      previous contents: v{n}.{ext}
```

Paths are not stored in `index.json`, so `ARTIFACTS_HOME` can be moved. Artifacts left at the root of `ARTIFACTS_HOME` by earlier versions are ignored.

## Use with hooked

[hooked](https://github.com/qjoly/hooked) is a local cockpit for Claude Code sessions. Its Universal Artifacts extension (in progress) shows, in a session lens, the artifacts a session created, updated, opened or read on this server. It needs the server's URL (the `endpoint` of `server.json`) and the token of the account the agents use.

## Known limitations

- **No TLS.** Keep the server on loopback, or reach it through a VPN or `tailscale serve`.
- **No web UI.** Nothing is served at the `url` the tools return: a front end has to fetch `/api/artifacts/{slug}/raw` with the token.
- **No binary images over MCP yet.** An `image` artifact is written exactly as the `content` string received, without base64 decoding, so a PNG does not survive the trip.

## Development

```bash
npm test   # node --test: nothing to install first
```

CI runs a syntax check and the tests on Node.js 22, 24 and the current LTS, for every pull request and every push to `main`.

```text
bin/artifacts.js    CLI: serve and user commands
server/index.js     HTTP server: Host check, authentication, routing, REST API
server/mcp.js       MCP over Streamable HTTP: JSON-RPC, batches, SSE
server/tools.js     the eight artifacts_* tools, bound to one user
server/store.js     files, index.json and versions of one user's directory
server/users.js     accounts, token hashes, users.json
server/auth.js      Host allowlist, bearer token, server.json
server/limits.js    request body cap and per-user rate limit
server/notify.js    SSE notifications, per user
test/               unit, isolation, limits and end-to-end tests
```

## License

MIT
