# Profile authorization

[简体中文](access.zh-CN.md) · [CLI](cli.md) · [Skills](skills.md)

Use a separate profile URL and credential for each audience. The main endpoint reaches all globally approved tools. It never distributes Skills. Assigning a tool to a profile cannot enable a disabled connection or approve an upstream tool.

## Switch tool exposure

In **Connect Agents**, change **Tool exposure** or run `mcp-shelf profile update reader --tool-mode direct`. Switch back with `--tool-mode gateway`. Both modes share the connection scope, tool rules, Skills, URL and token. Reconnect clients to refresh their tool lists.

Gateway offers `list_mcps`, `search_tool` and `call_tool`. Direct lists the authorized tools themselves. One explicitly selected connection keeps original names. For multiple selections or **All**, use names such as `parallel__web_search`. A temporary outage leaves other names intact. Long or ambiguous names use a shortened alias with a hash. Copy the exact name from the preview or `tools/list`. Permissions still use original names. An empty selection exposes no tools.

## Definition changes

Gateway and Direct keep existing grants for a tool under the same name on the same connection. New names start disabled. A change of connection identity still resets approvals. Calls must match the current input schema. A server can change behavior without changing its name or metadata, so grant access only to upstreams you trust.

In **Tool Catalog**, select the changed count to filter the list. **View changes** compares the upstream title, description, inputs, outputs and annotations. **Mark as read** updates the comparison point for all admins. It leaves permissions untouched. **Mark all as read** handles every matching notice, including results beyond the display limit. Search and connection filters limit the action. Newer changes stay unread. From the CLI use `tool list --state changed`, `tool get <tool_id>` and `tool mark-read <tool_id>`. Use `tool mark-read --all` for the whole catalog or add `--server ID` to limit the scope.

Shelf keeps one encrypted comparison snapshot per approved tool, up to 128,000 bytes per definition and 8 MiB for encrypted snapshots in total. Snapshots stay out of backups and MCP responses. Older installations and restored backups have only hashes. When a comparison is incomplete, the workbench indicates missing history. Details show up to 80 changed fields.

## Choose a policy per connection

In **Connect Agents**, edit a profile, choose the connections, then expand a connection under tool permissions. Filter by name to manage a large catalog. A checkbox selection is a fixed list, even if you check every visible tool.

| Rule | Stored under `toolGrants` | Newly approved tools |
| --- | --- | --- |
| Inherit | Connection key absent | Included |
| Selected tools | Array of original tool names | Excluded unless named |
| No tools | Empty array | Excluded |

Removing a connection from scope preserves its restriction. A temporarily unavailable tool keeps its saved selection. The rule applies to the connection ID and tool name. If you repurpose an ID, review the profiles before approving tools again.

For example, start the local demo and approve `demo/echo` and `demo/add` in Tool Catalog. Then run:

```sh
mcp-shelf profile add reader --server demo --only-tool demo/echo
mcp-shelf profile add calculator --server demo --tool-mode direct --only-tool demo/add
mcp-shelf profile access reader --json
mcp-shelf profile update reader --no-tools demo
mcp-shelf profile update reader --inherit-tools demo
```

Repeat `--only-tool` to replace the selection for the named connection. Other connections retain their rules. `--all` includes future enabled connections. Prefer a fixed selection for narrow profiles. Profiles always need separate Skill assignments. A remote Skill requires its source connection, even if the connection has no permitted tools.

The access report uses the current catalog without contacting upstreams. An allowed decision describes policy, not a successful network check. Refresh a connection or inspect a Skill to verify its availability. A delegated tool can call anything its upstream account permits. Restrict the upstream account to control operations inside that tool.

## Administrator API

POST to `/api/profiles` with the profile fields. PUT to `/api/profiles/<id>` preserves omitted fields. Sending `toolGrants` replaces that entire map. Include the previous access fields as `expectedAccess` to detect concurrent edits. HTTP 409 requires reloading and reconciling changes. GET `/api/profiles/<id>/access` explains decisions. Never expose these administrator routes to MCP clients.

```json
{
  "id": "reader",
  "scope": "selected",
  "servers": ["demo"],
  "toolMode": "gateway",
  "toolGrants": { "demo": ["echo"] },
  "skillIds": []
}
```

## Implementation contract

- `config.mjs` validates and persists data. Config v3 and backup v2 require an explicit grant map on saved profiles. Older configurations migrate once. Legacy backups are rejected. Skill assignments and approvals are excluded from backups.
- `access.mjs` defines connection scope, tool and Skill decisions. Add new policy dimensions here. Unavailable discovery data cannot turn a denial into approval.
- `catalog.mjs` projects the policy onto reminders, discovery, exact lookups, previews, calls and change notifications. `tool_changes.mjs` tracks definition changes separately from authorization.
- `server.mjs` handles authentication, validation and routing. Task results are bound to the requesting profile and checked after waits. Revocation cannot undo an upstream action already sent.
- `skills.mjs` enforces approved manifest versions and file integrity in addition to profile decisions. A Skill never grants tool access.
- For new transports or interfaces, test two profiles over the same upstream, explicit deny, newly approved tools, exact lookup, direct and gateway calls, in-flight revocation, task results, backup restore and credentials. Keep CLI, API, English and Simplified Chinese labels in sync.
