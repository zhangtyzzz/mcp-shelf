# Distributing Skills

[简体中文](skills.zh-CN.md) · [CLI reference](cli.md)

MCP Shelf serves [static Agent Skills](https://modelcontextprotocol.io/extensions/skills/overview) through authenticated Streamable HTTP profiles. Each Skill contains a `SKILL.md` and optional supporting files. Shelf does not execute these files or modify installed Skills.

## Import from a link or device

In **Skills**, choose **From link** and paste a skills.sh detail URL such as `https://skills.sh/vercel-labs/skills/find-skills`, a public GitHub repository, folder or SKILL.md URL. Shelf reads the public GitHub tree and checks each file against its Git blob ID. Choose the intended folder when prompted. Review the actual repository, name, file list and instructions. A link identifies a source, not an audit or endorsement. Private repositories, redirects and branch names containing slashes are unsupported. GitHub rate limits can affect previews.

Use **From device** to select one Skill folder, including its references, or a standalone `SKILL.md`. Review files for sensitive content **before** uploading for preview. Keep the package under 16 MiB and 512 files. A reverse proxy may impose a smaller limit on the encoded request. Avoid hidden files, credentials and nested repositories. **Discover** still reads the server directory or an existing MCP connection.

**Add to catalog** saves a copy of the preview. Previews expire after five minutes or when evicted from the four most recent entries. Review the manifest, approve the version and assign it to an access profile. Copies do not auto-update. To replace one, revoke its access, remove it and import the new version. Removal leaves the original untouched. Shelf stores copies as private `oauth/_skill-*.json` files under its data directory. Back up the full data directory privately. Configuration exports exclude the files and grants. Restoring a configuration leaves saved copies pending review.

## Publish from a directory

1. Set `MCP_SHELF_SKILLS_ROOT` to a trusted read-only parent directory before starting the gateway. For example, `MCP_SHELF_SKILLS_ROOT=/srv/skills mcp-shelf serve` can discover `/srv/skills/review/SKILL.md`. For Docker, mount the directory read-only and set the variable to the container path. Local discovery is off by default.
2. Open **Skills**, choose **Local directory** and click **Discover Skills**. Review the files at their source and compare the manifest before approving. Include only material intended for distribution. Clients may execute scripts. File hashes verify consistency without establishing trust.
3. In **Connect Agents**, create or edit a profile, select the Skill and save. A profile with zero connections can still serve local Skills. Tool approvals remain independent.
4. Connect an extension-aware client using the profile URL and OAuth or its Bearer token. Verify that the client can list the Skill, retrieve its entry by URI and open a relative reference. The main URL exposes no Skills.

The folder name must match the YAML frontmatter name. Use lowercase letters, digits and single hyphens, up to 64 characters. Include a nonempty description. Each package supports up to 512 files and 16 MiB total. Hidden files, links, unusual paths and common key filenames can cause rejection. These checks do not detect arbitrary secrets. Use a dedicated directory. Each discovery accepts up to 128 packages.

## Publish from an upstream

Choose an enabled Streamable HTTP connection instead of a local directory. The upstream must implement modern discovery and the Skills extension with static manifests. You can enter a specific `skill://…/SKILL.md` URI for unlisted entries. Shelf reads the manifest first and requests files from the configured endpoint only when needed. The profile must include that connection. Reauthorize expired OAuth credentials in Connections.

Use relative file references. Shelf creates a distinct URI namespace for each origin and original entry URI. Generated manifests, remote directories, noncanonical paths and other URI schemes are unsupported.

## Use the CLI

Run one discovery command for the intended source. Substitute the ID and version returned by your instance.

```sh
mcp-shelf skill refresh
mcp-shelf skill refresh --server docs
mcp-shelf skill list
mcp-shelf skill inspect <id> --json
mcp-shelf skill approve <id> --manifest-version <version>
mcp-shelf profile add reader --skill <id>
mcp-shelf profile update reader --server docs --skill <remote-id>
mcp-shelf connect --profile reader
```

Repeat `--skill` to set multiple entries. The option replaces the selection. Use `profile update reader --clear-skills` to remove all assignments or `skill revoke <id>` to remove approval and all assignments for one Skill.

## Compatibility and recovery

Use MCP revision `2026-07-28` with `server/discover`, `skills/list`, `skills/get` and `resources/read`. For the official TypeScript client v2, set `versionNegotiation: { mode: 'auto' }` and use `SkillsClient`. Clients that only use legacy initialization, including Shelf’s local stdio bridge, retain their tool interface. Modern HTTP currently omits subscriptions, directory reads and the modern Tasks extension.

If a manifest changes or verification fails, access freezes. Rediscover, inspect the source and approve the reviewed version again. Revocation blocks future reads. Previously downloaded files may remain with the client. Gateway backups omit Skill contents, approvals and assignments. After restoring, rediscover, review and assign Skills again.
