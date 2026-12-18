# Distributing Skills

[简体中文](skills.zh-CN.md) · [CLI reference](cli.md)

MCP Shelf serves [static Agent Skills](https://modelcontextprotocol.io/extensions/skills/overview) through authenticated Streamable HTTP profiles. Each Skill contains a `SKILL.md` and optional supporting files. Shelf does not execute these files or modify installed Skills.

## Import from a link or device

In **Skills**, choose **From link** and paste a skills.sh detail URL such as `https://skills.sh/vercel-labs/skills/find-skills`, a public GitHub repository, folder or SKILL.md URL. Shelf reads the public GitHub tree and checks each file against its Git blob ID. Choose the intended folder when prompted. Review the actual repository, name, file list and instructions. A link identifies a source, not an audit or endorsement. Private repositories, redirects and branch names containing slashes are unsupported. GitHub rate limits can affect previews.

Use **From device** to select one Skill folder, including its references, or a standalone `SKILL.md`. Review files for sensitive content **before** uploading for preview. Keep the package under 16 MiB and 512 files. A reverse proxy may impose a smaller limit on the encoded request. Avoid hidden files, credentials and nested repositories. **Discover** still reads the server directory or an existing MCP connection.

**Add to catalog** saves a copy of the preview. Previews expire after five minutes or when evicted from the four most recent entries. Choose **Approve** on the catalog row for a version you trust, then assign it to an access profile. **Details** offers an optional file list, the saved instructions when available, and the JSON manifest. Removal deletes the saved copy and its history. The original stays untouched. Shelf stores copies as private `oauth/_skill-*.json` files under its data directory. Back up the full data directory privately. Configuration exports exclude the files and grants. Restoring a configuration leaves saved copies pending review.

## Review updates and roll back

**Check all links** compares the files under each saved GitHub path with the current local copy. Each repository and ref shares one tree request per round. Changes outside the selected folder and file mode changes alone do not affect the delivered bytes. A link following HEAD or a branch tracks that ref. A commit link stays pinned. **Check daily** is enabled by default for linked Skills. Turn it off in the catalog to prevent scheduled GitHub reads. No check can publish an update. Failed checks leave the current copy available.

1. Choose **Review changes**. For device imports, preview the same Skill name again with the full replacement folder. Omitting existing files removes them from the candidate. Directory discovery and remote MCP manifests keep their existing source verification rules.
2. Inspect the affected profiles and changes. Text diffs show changed lines, with size and SHA-256 available per file. For binaries or large changes, verify the files at the source before approval. Review limits are 128 KiB and 4,000 lines per pair and 512 KiB total. Version labels abbreviate the manifest digest.
3. **Approve and update** publishes only the reviewed snapshot. Existing profiles keep their assignments, Skill URI and tool permissions. Pending copies remain pending. A stale review, changed assignments or a mismatched version requires a fresh preview. Clients may need to fetch the Skill again.
4. **Manage → History** lets you compare and restore any of three previous distinct versions without contacting GitHub. The version you leave becomes a rollback option. The activity log records successful changes while the process is running. It excludes package contents.

For a safe trial, import a test folder, edit one reference, then preview the folder again. Save, compare the previous version and restore it. Use a separate test profile to validate delivery.

## Publish from a directory

1. Set `MCP_SHELF_SKILLS_ROOT` to a trusted read-only parent directory before starting the gateway. For example, `MCP_SHELF_SKILLS_ROOT=/srv/skills mcp-shelf serve` can discover `/srv/skills/review/SKILL.md`. For Docker, mount the directory read-only and set the variable to the container path. Local discovery is off by default.
2. Open **Skills**, choose **Discover → Server directory** and click **Discover Skills**. Check the files at their source and choose **Approve** in the catalog. Include only material intended for distribution. Clients may execute scripts. File hashes verify consistency without establishing trust.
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

Preview before making changes. Use the exact `version` and `update.expected` from the preview. The latter identifies the reviewed active version, approval and profile assignments.

```sh
mcp-shelf skill preview --link https://skills.sh/vercel-labs/skills/find-skills --json
mcp-shelf skill preview --folder ./review --json
mcp-shelf skill import --manifest-version <version>
mcp-shelf skill schedule daily
mcp-shelf skill check
mcp-shelf skill preview <id> --json
mcp-shelf skill apply <id> --manifest-version <version> --expected <review-hash>
mcp-shelf skill preview <id> --target <previous-version> --json
```

Repeat `--skill` to set multiple entries. The option replaces the selection. Use `profile update reader --clear-skills` to remove all assignments or `skill revoke <id>` to remove approval and all assignments for one Skill.

## Compatibility and recovery

Use MCP revision `2026-07-28` with `server/discover`, `skills/list`, `skills/get` and `resources/read`. For the official TypeScript client v2, set `versionNegotiation: { mode: 'auto' }` and use `SkillsClient`. Clients that only use legacy initialization, including Shelf’s local stdio bridge, retain their tool interface. Modern HTTP currently omits subscriptions, directory reads and the modern Tasks extension.

If a manifest changes or verification fails, access freezes. Rediscover, inspect the source and approve the reviewed version again. Revocation blocks future reads. Previously downloaded files may remain with the client. Gateway backups omit Skill contents, approvals and assignments. After restoring, rediscover, review and assign Skills again.
