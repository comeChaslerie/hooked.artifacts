# SPEC — artifacts

Universal artifact system usable by **any** agent (Claude Code via hooked, pi, any ACP
agent, any other harness). Everything goes through the MCP; nothing is harness-specific.

## 1. Principles

- Standalone repo, **zero runtime dependencies**, Node stdlib only (consistent with hooked).
- Two processes:
  - `artifacts serve` — the core server: MCP (streamable HTTP) + REST API on one port.
  - `artifacts ui` — the web app: static server + proxy to the artifacts server.
- The browser never sees the token: the ui process injects it server-side when proxying.
- Any harness can use the system by connecting to `/mcp` (streamable HTTP) with the token.

## 2. Security model (validated)

- Server binds `127.0.0.1` only, never `0.0.0.0`.
- On launch, generate a random token (`crypto.randomBytes(32)`, base64url) and print:
  `http://127.0.0.1:<port>/?token=<token>` — plus the MCP endpoint with the same token.
- Every request (REST and `/mcp`) must carry header `X-Artifacts-Token: <token>`,
  otherwise answer **404** (never 403, to avoid confirming the port is live).
- Reject any `Host` header that is not `127.0.0.1` / `localhost` (DNS-rebinding guard).
- Also write the endpoint + token to `~/.artifacts/server.json` with mode `0600`
  so other local tools (other harnesses) can discover it.
- The web app served to the browser must set `Referrer-Policy: no-referrer`,
  CSP `default-src 'self'` (no external resources), and remove `?token=` from the
  address bar via `history.replaceState` right after load.

## 3. Storage

- Root: `~/.artifacts/` (override with `ARTIFACTS_HOME`).
- One artifact = **one single file**: `~/.artifacts/<slug>.<ext>`.
- Slug derived from the artifact name; on collision append `-2`, `-3`, …
- Metadata index: `~/.artifacts/index.json` — map slug → `{ name, type, ext, createdAt, updatedAt, versions, sessions: [...] }`.
- Versioning: every `update` first archives the current file into
  `~/.artifacts/.versions/<slug>/v<N>.<ext>` before overwriting. `list_versions` /
  `restore_version` read from there.
- An artifact has **exactly one type** among the supported types; a conversation can
  hold several artifacts (one per slug).

## 4. Types

| type       | ext            | rendering in the app                         | zone selection                     |
|------------|----------------|----------------------------------------------|------------------------------------|
| `html`     | `.html`        | sandboxed iframe (`sandbox="allow-scripts"`) | DOM element: CSS selector + text   |
| `markdown` | `.md`          | rendered markdown                            | line range + text                  |
| `svg`      | `.svg`         | inline                                       | element selector + text            |
| `image`    | `.png/.jpg/.jpeg/.webp/.gif` | `<img>`                              | click coordinates (x,y in %)       |

## 5. MCP server (the heart of the system)

- Endpoint `POST /mcp` and `GET /mcp` (SSE), streamable HTTP, JSON-RPC 2.0, hand-rolled.
- Token required via header on both. Methods: `initialize`, `ping`, `tools/list`, `tools/call`.
- Server→client push: on the SSE connection of each session, send notification
  `artifacts/comment` (and `artifacts/updated`) so the agent learns about changes
  requested from the app **without polling**.

### Tools (prefix `artifacts_`)

- `artifacts_create { name, type, content }` → `{ slug, url }` (`url` = app URL of the artifact)
- `artifacts_update { slug, content }` → archives previous version, writes new one → `{ slug, version }`
- `artifacts_get { slug }` → `{ slug, name, type, content, version }`
- `artifacts_list {}` → all artifacts with metadata
- `artifacts_delete { slug }` → removes file + versions + index entry
- `artifacts_open { slug }` → opens/forwards the app URL (returns it; the ui process opens the browser)
- `artifacts_list_versions { slug }` → versions with timestamps
- `artifacts_restore_version { slug, version }` → restores a version as the new current one

## 6. REST API (consumed by the ui proxy, documented for harnesses like hooked)

Base: `http://127.0.0.1:<port>/api`, header `X-Artifacts-Token` required.

- `GET  /api/artifacts` → list (metadata)
- `GET  /api/artifacts/<slug>` → metadata + content
- `GET  /api/artifacts/<slug>/raw` → raw file bytes (for inline preview in hooked)
- `POST /api/artifacts/<slug>/comments` `{ zone, comment }` → stores the comment and
  broadcasts `artifacts/comment` to all connected MCP sessions
- `GET  /api/artifacts/<slug>/versions` → version list
- `GET  /api/health` → `{ ok: true }` (token required too)

`zone` shape: `{ type: "html"|"markdown"|"svg"|"image", selector?, lines?, text, x?, y? }`
plus the user's `comment` text. Sent to the agent as-is (plain text + comment).

## 7. Web app (`artifacts ui`)

- Own HTTP server (default `127.0.0.1:4790`), serves static files from `app/`.
- Proxies `/api/*` to the artifacts server, injecting `X-Artifacts-Token` server-side.
- Pages: artifact list; artifact view with type-appropriate renderer.
- Read-only: **no manual source editing** — changes go through the agent
  (select a zone → write a comment → send).
- Selection mode: click/drag to select a zone, shows the extracted text/coords,
  comment box, POSTs to `/api/artifacts/<slug>/comments`.
- On `artifacts/updated` (SSE or poll through the proxy) refresh the view.

## 8. hooked integration (later, in the hooked repo)

- hooked reads `docs/api.md` (contract above), detects `artifacts_*` tool calls in
  transcripts and shows an inline preview via `GET /api/artifacts/<slug>/raw`.
- Nothing in this repo may depend on hooked.

## 9. Testing

- `node --test test/` with fixtures under a temp `ARTIFACTS_HOME`.
- Tests: slug collision, versioning, token auth (404 without/with wrong token),
  Host guard, MCP initialize/tools/list/tools/call round-trip, comment broadcast.
