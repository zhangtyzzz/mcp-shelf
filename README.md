# MCP Shelf

> **English** · [简体中文](README.zh-CN.md)

[![Node.js >= 22](https://img.shields.io/badge/node-%3E%3D22-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-2e5073.svg)](LICENSE)
[![Zero Build](https://img.shields.io/badge/ui-zero--build%20ESM-5856d6)](#)
[![i18n](https://img.shields.io/badge/i18n-en%20%7C%20zh--CN-2b644d)](#internationalization)

**Share MCP tools and Agent Skills across your agents. Control what each one can use.**

MCP Shelf is a lightweight, zero-build MCP gateway and workbench. Run it locally or host it yourself. Give each project a profile with its own endpoint, approved tools and reviewed Skills. Clients can discover tools through the gateway or use a direct profile to list the permitted tools across connections.

> [!TIP]
> **AI agents start here.** Every workbench action is also a `mcp-shelf` CLI command with `--json` output: deploy, add connections, approve tools, scope access profiles, connect clients, export and import. Run `mcp-shelf help --json` for the machine-readable manifest, or jump to [CLI for AI agents](#cli-for-ai-agents).

![MCP Shelf Tool Catalog](docs/catalog.png)

## Why MCP Shelf?

| Problem | Traditional Setup (Direct MCPs) | MCP Shelf |
|---|---|---|
| Multi-agent config sprawl | Maintain separate configs for Grok, Codex, Claude, Antigravity | **Configure once, share everywhere** |
| Context window bloat | All upstream JSON schemas dumped into every turn | **Compact server summary + on-demand search** via 3 gateway meta-tools |
| "Blind" search gateways | Models don't know which servers exist unless prompted | **Auto-injected server summary** in MCP `initialize.instructions` and meta-tool descriptions |
| Security & governance | Upstream tools exposed all-or-nothing | **Deny-by-default allowlist**, Ajv schema validation, live playground, and activity log |
| Skill distribution | Manually copy instructions and supporting files | Review changes, publish to selected profiles and roll back offline |
| Cross-device access | Tied to one machine | **Local & Remote modes** — run on loopback or deploy via Docker behind Caddy / NPM |
| Automation | Click through every client's settings by hand | **AI-native CLI** — agents deploy, configure, approve and back up Shelf from a shell |

## Architecture

![MCP Shelf system architecture with agent and admin entry points, upstream transports, and persistent state](docs/architecture/system.en.png)

[Tool discovery and access checks](docs/architecture/catalog.en.png) · [OAuth trust boundaries](docs/architecture/oauth.en.png) · [D2 sources](docs/architecture)

## Gateway mode (default)

A [direct profile](docs/access.md) can expose tools from multiple connections together. [Skills](docs/skills.md) are assigned separately in either mode.

| Meta-Tool | Purpose |
|---|---|
| `list_mcps` | Lists enabled upstream connections, status, approved tool counts, and previews. |
| `search_tool` | Searches approved upstream tools by keyword or exact `tool_id` (with CJK bigram fallback). Returns full `inputSchema` / `outputSchema` and a `how_to_call` hint by default (`include_schema: false` for compact names). |
| `call_tool` | Proxy-invokes one approved upstream tool by `server/tool` ID after local JSON Schema validation, preserving structured content and upstream error flags. |

Clients can receive `notifications/tools/list_changed` on the authenticated SSE stream opened with `GET /mcp` (or `GET /mcp/<profile>`). The stdio bridge forwards the same notification. Each `tools/list` request returns the current meta-tool descriptions. Run `search_tool` again to see edits to individual upstream tool descriptions. Clients that cache tool definitions and do not listen for notifications may need to reconnect. The summary in the model-facing tool definitions reflects configured approvals, so upstream discovery and health checks leave the prompt prefix stable. Use `list_mcps` or `search_tool` for current availability.

The summary previews up to 20 connections, switching to a compact list of server IDs when the descriptions exceed its character budget. Use `list_mcps` with `next_offset` to page through the full catalog.

Shelf reads each enabled connection with approved tools once at startup. If that fails, the first relevant discovery or call can try again immediately. There are no scheduled discovery retries. Further failures gate discovery requests for 30, 60, 120 and then 300 seconds. Concurrent requests share a single refresh.

Gateway and Direct share a 60-second in-memory directory. Discovery can return the last complete directory while refreshing it on demand. A call targets only its own connection, bypasses discovery backoff and requires a live client, fresh schema and current approval. Shelf never caches results or automatically replays a failed call.

## Quick Start

Requires **Node.js 22+** (macOS / Linux).

```sh
git clone https://github.com/zhangtyzzz/mcp-shelf.git MCP-Shelf
cd MCP-Shelf
npm ci
```

### Option A: Local Gateway (Default `MCP_SHELF_MODE=local`)

```sh
npm start
```

Open the [local workbench](http://127.0.0.1:8787) and set up your first connection.

1. In **Connections**, choose a preset under **Templates**, use **Add Connection**, or paste JSON containing `mcpServers` with **Import JSON**. For a legacy SSE upstream, choose **Legacy HTTP+SSE** or use `"type": "sse"` in the JSON.
2. Click **Fetch Tools** to test the connection. Review and approve the tools you want to expose in **Tool Catalog**.
3. Open **Connect Agents**, copy the **Streamable HTTP** URL into your client, and sign in with OAuth 2.1 or set a Bearer token. Access profiles have their own URLs and credentials.

See [integration examples](docs/integrations/README.md) for step-by-step setup and verification.

**Direct mode** uses the same profile permissions as Gateway. One selected connection keeps original names. Multiple connections or **All** use names such as `parallel__web_search`. In **Connect Agents**, create a profile and choose **Direct**, or run `mcp-shelf profile add native --server exa --server parallel --tool-mode direct`. Use the profile URL. A delegated call tool can exercise the permissions of its upstream account. Review that account before approval.

An upstream URL can include public query options such as `?bouquet=ptc`. Configure credentials separately under **Authentication**. Changing the query string resets tool approvals for that connection.

Choose **Bearer token** under **Authentication** to paste an upstream token for encrypted storage or enter a reference such as `${MY_MCP_TOKEN}` to use an environment variable from the Shelf server process.

Keep **Encrypt remote URLs** selected when importing a hosted endpoint whose URL is itself a credential. Shelf keeps the encryption key in the instance's data directory. Re-enter protected URLs and pasted tokens after restoring a Shelf JSON backup on another instance.

Put the CLI on your `PATH` to manage Shelf from a terminal or an AI agent (see [CLI for AI agents](#cli-for-ai-agents)):

```sh
npm link
mcp-shelf start    # Start the local gateway in the background
mcp-shelf help     # Every command; add --json for a machine-readable manifest
```

Custom port or config directory:

```sh
MCP_SHELF_PORT=8788 MCP_SHELF_HOME=~/.config/mcp-shelf-alt npm start
```

### Option B: Self-Hosted Docker Deployment (`MCP_SHELF_MODE=remote`)

Prebuilt multi-arch (`linux/amd64`, `linux/arm64`) images are automatically published to GHCR:
- `ghcr.io/zhangtyzzz/mcp-shelf:stable` / `:latest` — published from a formal `vX.Y.Z` tag after that commit passes protocol and browser CI.
- `ghcr.io/zhangtyzzz/mcp-shelf:master-<sha>` — builds from the `master` branch.
- `ghcr.io/zhangtyzzz/mcp-shelf:alpha` — preview builds from the `alpha` branch and `vX.Y.Z-alpha.N` tags.

Deploy MCP Shelf on your VPS behind **Caddy**, **Nginx Proxy Manager**, or **Cloudflare Tunnel** so all your devices share one authenticated MCP gateway:

```sh
export MCP_SHELF_ADMIN_PASSWORD=$(openssl rand -base64 24)
export MCP_SHELF_PUBLIC_URL=https://mcp.example.com

docker compose up -d
```

MCP Shelf OAuth access tokens default to 24 hours. Set `MCP_SHELF_OAUTH_ACCESS_TTL_SECONDS` in the Docker environment to override the lifetime for newly issued tokens. Previously issued access tokens keep their original expiry. OAuth clients that support token refresh can renew automatically. Refresh tokens rotate on use and expire 30 days after authorization.

See [deploy/Caddyfile.example](deploy/Caddyfile.example) for a 5-line automatic HTTPS reverse proxy config.

**Remote Mode Security:**
- Refuses to start unless `MCP_SHELF_ADMIN_PASSWORD` is at least 12 characters.
- Admin workbench protected by `scrypt` password verification, per-IP brute-force rate limiting (10 attempts / 15 min, enforced under concurrent requests), and HMAC-SHA256 signed `HttpOnly; SameSite=Strict; Secure` session cookies. The session signing key is a separate random secret in the data directory, unrelated to any MCP token. Changing the admin password signs out every browser, and sign-outs persist across restarts.
- `/mcp` endpoint uses an independent 64-hex-char `Authorization: Bearer <TOKEN>` that can be revealed, copied, or rotated anytime from **Connect Agents**.
- The OAuth consent page shows where the authorization code will be sent, warns about non-local redirect addresses, and requires an explicit access scope.
- Behind a reverse proxy, set `MCP_SHELF_TRUST_PROXY=true` (the bundled `docker-compose.yml` does) so rate limits apply per client and HTTPS is detected. Only enable it when the port is reachable exclusively through the proxy.

## CLI for AI agents

MCP Shelf ships a first-class CLI, so anything a person can do in the workbench an agent can do from a shell. Admin commands call the same REST API as the workbench, which keeps tool permissions, definition notices and `tools/list_changed` notifications identical.

```sh
npm link                      # once, from the repo: puts `mcp-shelf` on PATH
node src/main.mjs <command>   # or run it in place without linking
```

**Contract for agents**

| Rule | Behavior |
|---|---|
| Discover | `mcp-shelf help --json` lists every command, option, environment variable and exit code. `mcp-shelf help <command>` adds examples. |
| Output | Human-readable text by default. Add `--json` to any command for structured stdout. In `--json` mode, errors are printed to stdout as `{"error":{"message","exitCode","hint"}}`. |
| Exit codes | `0` ok · `1` failed · `2` usage error · `3` gateway unreachable · `4` sign-in required |
| Next steps | Commands that change state print the follow-up command (`next` in JSON), e.g. which tools still need approval. |
| Safety | Removing, rotating and restoring require `--yes`. Newly discovered upstream tools stay denied until `tool approve`. |
| Secrets | Passwords and tokens are read from stdin, files or environment variables, never from flag values. `connect` redacts the token unless `--show-token`. |
| Target | `--gateway <URL>`, then `MCP_SHELF_URL`, then the `login` default, then `http://127.0.0.1:$MCP_SHELF_PORT`. |

**Playbook**

```sh
# Run locally
mcp-shelf start                                   # background gateway; waits for /healthz
mcp-shelf status

# Add upstream MCP servers (their tools start denied)
mcp-shelf templates
mcp-shelf server add --template exa
mcp-shelf server add context7 --command npx -- -y @upstash/context7-mcp
mcp-shelf server add linear --url https://mcp.linear.app/mcp --auth oauth
mcp-shelf server oauth linear --open --wait
printf %s "$TOKEN" | mcp-shelf server add acme --url https://mcp.acme.dev/mcp --bearer-token-stdin
printf %s "$SECRET_URL" | mcp-shelf server add hosted --url-stdin   # URL with an embedded key, stored encrypted

# Control permissions
mcp-shelf tool list --state pending
mcp-shelf tool approve --server context7 --all
mcp-shelf tool approve --server linear --read-only    # only tools annotated readOnlyHint
mcp-shelf tool approve exa/web_search_exa
mcp-shelf tool revoke linear/delete_issue
mcp-shelf tool get context7/resolve-library-id         # read the inputSchema before calling
mcp-shelf tool call context7/resolve-library-id --args '{"libraryName":"react"}'

# Access profiles: a scoped endpoint and token per machine or project
mcp-shelf profile add laptop --server exa --server context7
mcp-shelf profile update laptop --add-server linear
mcp-shelf connect --profile laptop --show-token --json

# Export, import, restore
mcp-shelf export -o shelf-backup.json
mcp-shelf import ~/.cursor/mcp.json --refresh     # add connections from an mcpServers file
mcp-shelf restore shelf-backup.json --yes         # replace the whole configuration

# Health
mcp-shelf doctor                                  # every problem comes with a fix command
```

**Remote deployment**

```sh
mcp-shelf deploy docker --public-url https://mcp.example.com --up   # compose file, 0600 .env, Caddyfile
mcp-shelf login --gateway https://mcp.example.com --password-file mcp-shelf-deploy/.env
mcp-shelf server list                             # now targets the remote gateway
docker exec mcp-shelf node src/main.mjs doctor    # or run the CLI inside the container
```

`deploy docker` generates the admin password into `.env` and never prints it. `login` stores only the signed 24-hour session cookie in `~/.config/mcp-shelf/cli-sessions.json` (mode `0600`). When `MCP_SHELF_ADMIN_PASSWORD` is set, admin commands sign in on their own without saving anything.

**Command map**

| Area | Commands |
|---|---|
| Run & deploy | `start`, `stop`, `serve`, `status`, `doctor`, `deploy docker` |
| Remote sign-in | `login`, `logout` |
| Connections | `server list`, `server get`, `server add`, `server update`, `server enable`, `server disable`, `server remove`, `server refresh`, `server oauth`, `server oauth-reset`, `templates` |
| Tools | `tool list`, `tool get`, `tool approve`, `tool revoke`, `tool mark-read`, `tool describe`, `tool call` |
| Access profiles | `profile list`, `profile access`, `profile add`, `profile update`, `profile remove`, `profile token`, `profile rotate` |
| Connect agents | `connect`, `stdio`, `token show`, `token rotate` |
| Backup | `export`, `import`, `restore` |
| Admin | `settings get`, `settings set`, `meta get`, `meta set`, `meta reset`, `logs`, `logs clear`, `tasks`, `tasks cancel`, `config` |

Full reference with every option: [docs/cli.md](docs/cli.md). It is generated by `mcp-shelf help --markdown`, and the test suite fails if it falls out of date.

## Skills

[Distribute static Skills](docs/skills.md) from skills.sh, public GitHub, a folder on your device, a read-only server directory or an HTTP upstream. Approve trusted versions in the catalog and assign them to a profile. Clients need MCP `2026-07-28` and the Skills extension.

## Backup and restore

Use **Download Backup** in **Connections** to save Shelf connections, tool approvals, settings, descriptions and access profiles. **Restore Backup** replaces the configuration from a supported Shelf backup. Existing profiles with the same ID keep their token. Configure environment variables and authorize new connections separately. Gateway tokens and OAuth credentials are stored outside the downloaded backup. From a shell, use `mcp-shelf export -o shelf-backup.json` and `mcp-shelf restore shelf-backup.json --yes`.

## Access profiles and upgrades

Choose the connections and [tool rules](docs/access.md) for each profile. Inherit global approvals, select specific tools, or deny every tool on a connection while keeping its assigned Skills. Run `mcp-shelf profile access <id>` to explain current access.

For OAuth on `/mcp/<profile>`, use the full endpoint URL as the resource. The consent page binds the grant to that profile.

On first launch, Shelf upgrades configuration v1 or v2 to v3, preserving tokens and connection scope. A private snapshot stays beside the config as `config.v1.json` or `config.v2.json`. Keep the data directory private. Backups now require format v2. Export a fresh backup after upgrading. Restoring clears Skill approvals and assignments.

## Internationalization

The web workbench ships with built-in, zero-dependency i18n (**English** default + **简体中文**), switchable live from the top bar. Adding another language only requires dropping a single dictionary file in `ui/locales/<code>.js` and registering it in [ui/i18n.js](ui/i18n.js) — see [CONTRIBUTING.md](CONTRIBUTING.md).

## Security Boundaries

- Shelf stores local configuration at `~/.config/mcp-shelf/config.json` (mode `0600`). Environment credentials are referenced by name through `envKeys` and `bearerEnv`. Private endpoint URLs and pasted Bearer tokens are encrypted. Shelf stores OAuth tokens separately from configuration backups.
- Local mode binds strictly to `127.0.0.1` with `Host`, `Origin`, `Sec-Fetch-Site`, and CSRF checks.
- Newly discovered tools are blocked by default. Changing an upstream command, URL, or credential setting automatically resets approvals.
- A tool keeps its approval under the same connection and name, including when upstream behavior changes. **Tool Catalog → View changes** compares definitions. Revoke access if you no longer trust the tool. New names require approval.
- Encryption at rest protects `config.json` and downloaded backups. The encryption key, upstream OAuth tokens, and session state live in the `oauth/` folder of the data directory with mode `0600`. Anyone who can read that folder as the Shelf user can use these credentials.
- Request body limit 1 MiB, upstream output limit 512 KB, discovery timeout 12s, tool call timeout 30s, no automatic write retries.

## Testing

```sh
npm test                          # Protocol, allowlist, backup/restore, remote auth, security & CLI tests
npm run test:ui                   # Playwright E2E (desktop/mobile, i18n, playground, live MCP)
node test/codex.mjs --roundtrip   # Codex CLI discovery & tool call roundtrip
node test/grok.mjs                # Grok Build CLI registration & doctor check
node test/claude.mjs              # Claude Code CLI connectivity check
```

## License

[MIT](LICENSE)
