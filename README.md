<div align="center">

# hooked.artifacts

**A self-hosted artifact server for AI agents.**<br>
Agents publish HTML, Markdown and SVG pages over MCP, every change is versioned,<br>
and people read, edit and comment them over a plain REST API.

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
- **Editable by people, safely.** A front end can change the words of a page, or move its blocks, without showing its source, and an edit can never break the markup. An agent never overwrites an edit it has not read.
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
| `artifacts_get` | `slug` | `{ slug, name, type, content, version, createdAt, updatedAt, updatedBy }` |
| `artifacts_list` | | `[{ slug, name, type, ext, createdAt, updatedAt, versions }]` |
| `artifacts_update` | `slug`, `content`, `baseVersion`? | `{ slug, version }`: the number given to the previous content |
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

**Versions.** `artifacts_update` and `artifacts_restore_version` first save the current content as the next numbered version (`v1`, `v2`, …), then write the new content. `artifacts_list_versions` lists these saved versions, and restoring one never loses the content it replaces. The current content is `version` in `artifacts_get`: the number it will get once archived.

**Who wrote what.** `updatedBy` says who wrote the current content: `agent` over MCP, `user` over the [REST edit routes](#edit-from-a-front-end). Each saved version carries the same information as `by`. Artifacts and versions written before this field existed have neither, and all come from an agent.

**After a user edit.** Once a person has edited an artifact, `artifacts_update` refuses to overwrite it until the agent passes `baseVersion`: the error tells it to read the edit with `artifacts_get` first, then to pass the `version` it reported. An agent that writes from its own stale copy therefore cannot erase an edit it has not seen. Once the agent has written again, `baseVersion` is optional again. Given at any time, a `baseVersion` that is no longer the current version is refused.

**URLs.** The `url` of `artifacts_create` and `artifacts_open` is the path `/app/artifacts/{slug}`, for a front end to resolve. This server serves nothing at that path.

### Notifications

`GET /mcp` opens an SSE stream. It starts with a `server/connected` event, then receives the notifications of the token's user only:

| Notification | Sent after | `params` |
|--------------|------------|----------|
| `artifacts/updated` | an update, a restore or a delete, over MCP or REST | `{ slug, by, timestamp }`: `by` is `agent` or `user` |
| `artifacts/comment` | a comment posted over REST | `{ slug, zone, comment, timestamp }` |

A stream opened with a token that was since replaced or removed is closed, at the latest at the next notification.

## REST API

Every route requires the `Authorization: Bearer <token>` header and an allowed `Host` header, `/api/health` included. A route only sees the artifacts of the token's user.

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/health` | Health check: `{ "ok": true }` |
| `GET` | `/api/artifacts` | List all artifacts |
| `GET` | `/api/artifacts/{slug}` | Get artifact metadata and content, with its [blocks](#markdown-blocks) for a Markdown one. `?elementIds=1` for an HTML one: see [Moves](#moves) |
| `GET` | `/api/artifacts/{slug}/raw` | Get raw artifact content, with its content type |
| `GET` | `/api/artifacts/{slug}/versions` | List artifact versions |
| `GET` | `/api/artifacts/{slug}/history` | List what each version changed. See [History](#history) |
| `PUT` | `/api/artifacts/{slug}` | Replace the content. See [Edit from a front end](#edit-from-a-front-end) |
| `PATCH` | `/api/artifacts/{slug}` | Edit the visible text of an HTML or SVG artifact, change the type of Markdown blocks, or move an element of an HTML artifact |
| `POST` | `/api/artifacts/{slug}/restore` | Restore a saved version |
| `POST` | `/api/artifacts/{slug}/comments` | Add a comment to an artifact: `201` |
| `GET` | `/api/artifacts/{slug}/comments` | Get all comments for an artifact |

A comment carries a free-form `zone`, the part of the artifact it is about, and its text:

```bash
curl -s -X POST http://127.0.0.1:4789/api/artifacts/hello-world/comments \
  -H "Authorization: Bearer $ARTIFACTS_TOKEN" \
  -d '{"zone":"h1","comment":"Bigger title, please"}'
```

### Edit from a front end

A person can change an artifact from a front end, without going through an agent. Each edit becomes the next version, written by `user`: it can be restored like any other, and the agent [cannot overwrite it unread](#mcp-tools).

**Every edit says which version it was made on**, in `baseVersion`: the `version` that `GET /api/artifacts/{slug}` returned, or that the previous edit answered. When the artifact has changed since (an agent wrote in between), the edit is refused with `409` and the current `version`: reload, then edit again.

| Route | Body | Use |
|-------|------|-----|
| `PUT /api/artifacts/{slug}` | `{ content, baseVersion }` | Replace the whole content. For an editor that produces the whole document, such as a WYSIWYG Markdown editor. |
| `PATCH /api/artifacts/{slug}` | `{ baseVersion, edits: [{ oldText, newText, occurrence? }] }` | Change the words of an HTML or SVG page, without touching its markup. |
| `PATCH /api/artifacts/{slug}` | `{ baseVersion, blocks: [{ id, type }] }` | Change the type of [Markdown blocks](#markdown-blocks): a paragraph becomes a title, a list a quote… |
| `PATCH /api/artifacts/{slug}` | `{ baseVersion, move: { element, before \| after } }` | Move an element of an HTML page. See [Moves](#moves). |
| `POST /api/artifacts/{slug}/restore` | `{ version, baseVersion }` | Restore a saved version: an undo. |

All of them answer `200` with `{ slug, version, updatedAt }`, where `version` is the new current version, and notify `artifacts/updated` with `by: "user"`.

#### History

`GET /api/artifacts/{slug}/history` lists every version, newest first, for a front end that shows who changed what and lets a person go back:

```json
{
  "slug": "q3-plan",
  "version": 3,
  "history": [
    { "version": 3, "at": "2026-01-03T10:00:00.000Z", "by": "user", "restoredFrom": 1, "change": { "before": "Q4", "after": "Q3" } },
    { "version": 2, "at": "2026-01-02T10:00:00.000Z", "by": "user", "change": { "before": "Q3", "after": "Q4" } },
    { "version": 1, "at": "2026-01-01T10:00:00.000Z", "by": "agent", "change": null }
  ]
}
```

- The first entry is the current version. Any other one can be given to `restore` as `version`, with the top-level `version` as `baseVersion`.
- `at` is when the version was written. (`timestamp` in `/versions` is when it was archived, that is when the next one was written.)
- `restoredFrom` is there only when the version came from a restore. Restores made before this field existed do not have it.
- `change` gives the words replaced and the words put in their place, 200 characters at most each. One side is empty when words were only added or removed, both when only the markup, a style or a script changed. Several changes in one version are given as one, from the first to the last. It is `null` for the first version, for an image, and when the file of a version is missing.

**Text edits.** `PATCH` only sees the visible text of the page: never a tag, an attribute, a comment, a `<script>` or a `<style>`. It reads that text as a browser exposes it in a DOM text node (`Node.data`, not `innerText`): entities decoded, line endings as LF, whitespace kept. So a front end can let people click on the rendered page, change a sentence, and send what they saw and what they typed:

```bash
curl -s -X PATCH http://127.0.0.1:4789/api/artifacts/q3-plan \
  -H "Authorization: Bearer $ARTIFACTS_TOKEN" \
  -d '{"baseVersion":3,"edits":[{"oldText":"Q3 roadmap","newText":"Q4 roadmap"}]}'
```

- `newText` is escaped: typing `<b>` writes `&lt;b&gt;`. An edit cannot break the markup or add any.
- Everything outside the replaced text stays byte for byte as it was, entities and formatting included.
- `oldText` must appear exactly once in one run of text, the text between two tags. Text that the page splits across elements (`Hello <b>world</b>`) is edited one run at a time. When it appears several times, as in a table full of `TBD`, `occurrence` picks one: `1` for the first, in document order.
- Edits apply in order, each on the result of the previous one, all or nothing. When one cannot apply, nothing is written and the answer is `422` with `edit` (its index) and `matches` (how many times `oldText` appears: `0`, or more than one without `occurrence`).
- A Markdown artifact's source is already its text: replace it with `PUT`. `edits` on a `markdown` or `image` artifact answers `400`.

#### Markdown blocks

`GET /api/artifacts/{slug}` splits a Markdown artifact into blocks, so that a front end needs no Markdown rule to name one. Render these blocks rather than splitting the source again: the page and the server then always agree on what a block is.

```json
{
  "slug": "q3-plan", "type": "markdown", "version": 3, "content": "# Q3 plan\n\n- [x] Hire\n",
  "blockTypes": ["paragraph", "heading-1", "…", "code"],
  "blocks": [
    { "id": 0, "type": "heading-1", "start": 0, "end": 9, "lines": [{ "parts": [{ "text": "Q3 plan", "start": 2 }] }] },
    { "id": 1, "type": "task-list", "start": 11, "end": 21,
      "lines": [{ "parts": [{ "text": "Hire", "start": 17 }], "depth": 0, "ordered": false, "checked": true }] }
  ]
}
```

- `blockTypes` lists the types a block can be converted to: `paragraph`, `heading-1` to `heading-6`, `quote`, `bullet-list`, `numbered-list`, `task-list` and `code`. A block of another type (`table`, `html`, `divider`) cannot be converted.
- `lines` are the lines the reader sees, or the items of a list. A line the source wraps has several `parts`, to be joined by a space. Inline markup (`**bold**`, links) is left in `text`. `start` and `end` are indexes in `content`.
- A list item has its `depth` and `ordered`, and `checked` when it has a checkbox. A line with `continues` goes on with the item above, after a line break.
- Blocks are flat: a quote is one block whatever it holds, and a code block or a second paragraph inside a list item is a block of its own, between the two parts of the list.

To change the type of a block, send its `id` and the new `type`:

```bash
curl -s -X PATCH http://127.0.0.1:4789/api/artifacts/q3-plan \
  -H "Authorization: Bearer $ARTIFACTS_TOKEN" \
  -d '{"baseVersion":3,"blocks":[{"id":1,"type":"numbered-list"}]}'
```

- Every `id` is the one of `baseVersion`, also when one request converts several blocks.
- The words and their inline markup are kept, and everything outside the block stays byte for byte. A blank line is added next to the block only where it would otherwise merge with its neighbour.
- What the new type cannot hold is lost: the checkboxes of a task list, the language and the blank lines of a code block, the line breaks and the levels of a list that becomes a title.
- The result is read again before it is written. When Markdown would not read it as the type asked, or would read another block differently (`# install` from a code block cannot be a paragraph), nothing is written and the answer is `422` with `block`, the id of the block.
- `blocks` and `edits` in one request, or `blocks` on an artifact that is not Markdown, answer `400`.

#### Moves

A person can drag an element of an HTML page before or after another one, in the same container or not. The front end shows the page and sends two ids; the server finds the elements in the source, checks the move and rewrites the page.

1. `GET /api/artifacts/{slug}?elementIds=1` answers the artifact with a `data-artifact-element="<id>"` attribute on each element that can be moved. This copy is for display only: never save it. Without the parameter, and in every other route, the content is as written.
2. `PATCH` sends the ids of the element to move and of the one it goes next to:

```bash
curl -s -X PATCH http://127.0.0.1:4789/api/artifacts/q3-plan \
  -H "Authorization: Bearer $ARTIFACTS_TOKEN" \
  -d '{"baseVersion":3,"move":{"element":12,"before":7}}'
```

- **Ids belong to one version.** They come from the source and are not stored. A text edit keeps them; after a move, get the page again.
- **Only the place changes.** The element keeps its source byte for byte, and so does the rest of the page. The blank space between the element and its neighbour goes with it.
- **An element without an id cannot be moved**: one that a script of the page creates, what is inside an inline `<svg>`, a table cell or caption, a `<summary>`, anything that does not show (`<script>`, `<style>`, …). If a script copies an element, the copy has the same id: let people drag only the elements whose id is unique in the page.
- `422`, with the reason in `error` and nothing written: the element would go inside itself, is already there, or has no place there (a `<tr>` outside a table, a block inside a `<p>`, a `<li>` outside a list). The server reads the rewritten page as a browser would, and refuses it if anything else than this element changed place.
- **In doubt, nothing moves.** In some malformed pages (formatting tags closed in the wrong order, content directly in a `<table>`), the browser rearranges the source, so a place on screen is not a place in the source. Such a page has no id at all, and a move answers `422`.
- One move per request, and no `edits` or `blocks` with it.

Status codes: `400` invalid body (no `baseVersion`, wrong types), `404` unknown artifact, `409` stale `baseVersion`, `422` edit that cannot apply.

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
- **Edits change words, the type of Markdown blocks and the place of HTML elements, nothing else.** Adding a row, or putting an element in an empty container (a move needs a neighbour), takes a `PUT` of the whole content, or the agent. Text that a page's scripts write at run time is not in the source, so it cannot be edited. Of the named entities, only the common ones are decoded (`&amp;`, `&nbsp;`, `&mdash;`, …): text spanning another one cannot be matched.
- **No binary images over MCP yet.** An `image` artifact is written exactly as the `content` string received, without base64 decoding, so a PNG does not survive the trip.

## Development

```bash
npm test   # node --test: nothing to install first
```

CI runs a syntax check and the tests on Node.js 22, 24 and the current LTS, for every pull request and every push to `main`.

```text
bin/artifacts.js      CLI: serve and user commands
server/index.js       HTTP server: Host check, authentication, routing, REST API
server/mcp.js         MCP over Streamable HTTP: JSON-RPC, batches, SSE
server/tools.js       the eight artifacts_* tools, bound to one user
server/store.js       files, index.json and versions of one user's directory
server/text-edits.js  edits of the visible text of HTML and SVG
server/markdown-blocks.js   the blocks of a Markdown source
server/block-conversions.js changes of the type of Markdown blocks
server/element-moves.js     moves of an element in HTML, and the ids that name elements
server/element-tree.js      the elements of an HTML page as a browser reads them, with their place in the source
server/text-change.js the words that changed between two versions
server/users.js       accounts, token hashes, users.json
server/auth.js        Host allowlist, bearer token, server.json
server/limits.js      request body cap and per-user rate limit
server/notify.js      SSE notifications, per user
test/                 unit, isolation, limits and end-to-end tests
```

## License

MIT
