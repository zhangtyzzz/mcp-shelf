// Only the admin API sees historical definitions. Discovery and authorization
// always use the current catalog, even when a snapshot is missing or unreadable.
import { fail, rec } from './config.mjs';

const snapshotLimit = 8 * 1024 * 1024;
const maxFields = 80;

export function changed(server, tool) {
  const baseline = server.approvedHashes?.[tool.name];
  return Boolean(server.allowlist.includes(tool.name) && baseline && baseline !== tool.schemaHash);
}

// Capture one bounded, encrypted comparison point per approved tool. A legacy
// hash can show that something changed but cannot reconstruct the old text.
export function trackDefinitions(cfg, server, tools, readName) {
  const config = cfg.get();
  const snapshots = { ...config.toolSnapshots };
  const hashes = Object.assign(Object.create(null), server.approvedHashes);
  const prefix = server.id + '/';
  const approved = new Set(server.allowlist);
  let size = 0;
  let dirty = !config.servers.includes(server);
  for (const [id, value] of Object.entries(snapshots)) {
    if (id.startsWith(prefix) && !approved.has(id.slice(prefix.length))) {
      delete snapshots[id];
      dirty = true;
    } else size += value.length;
  }
  for (const tool of tools) {
    const { name, schemaHash, legacyHash, definition } = tool;
    if (!approved.has(name)) continue;
    const id = prefix + name;
    if (!hashes[name] || hashes[name] === legacyHash || readName === name) {
      hashes[name] = schemaHash;
      size -= snapshots[id]?.length || 0;
      delete snapshots[id];
      dirty = true;
    }
    if (snapshots[id] || !definition || size >= snapshotLimit) continue;
    // Missing local encryption material must never stop a revocation.
    let sealed;
    try { sealed = cfg.sealDefinition(id, definition); } catch { continue; }
    if (size + sealed.length > snapshotLimit) continue;
    size += sealed.length;
    snapshots[id] = sealed;
    dirty = true;
  }
  if (!dirty) return config;
  return {
    ...config, toolSnapshots: snapshots,
    servers: config.servers.map(s => s.id === server.id ? { ...server, approvedHashes: hashes } : s)
  };
}

export function definitionChanges(cfg, server, tool, readHash) {
  if (!tool || !changed(server, tool))
    throw fail('No pending change for this tool. Refresh the catalog.', 409);
  if (readHash !== undefined) {
    if (tool.schemaHash !== readHash) throw fail('The tool changed again. Refresh the catalog.', 409);
    cfg.save(trackDefinitions(cfg, server, [tool], tool.name));
    return { ok: true };
  }
  const id = server.id + '/' + tool.name;
  const sealed = cfg.get().toolSnapshots?.[id];
  let prior;
  if (sealed) {
    try { prior = cfg.openDefinition(id, sealed); } catch { /* No usable comparison point. */ }
  }
  const fields = [];
  let truncated = false;
  function compare(path, before, after) {
    if (truncated || JSON.stringify(before) === JSON.stringify(after)) return;
    if (fields.length >= maxFields) { truncated = true; return; }
    if (rec(before) && rec(after)) {
      for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        compare([...path, key], Object.hasOwn(before, key) ? before[key] : undefined,
          Object.hasOwn(after, key) ? after[key] : undefined);
        if (truncated) break;
      }
    } else {
      fields.push({ path, before, after });
    }
  }
  const current = tool.definition;
  if (prior && current) compare([], prior.value, current.value);
  const incomplete = !prior || !current || prior.hash !== server.approvedHashes[tool.name];
  const fallback = current?.value ?? { title: tool.title, description: tool.description,
    inputSchema: tool.inputSchema, outputSchema: tool.outputSchema, annotations: tool.annotations };
  return { hash: tool.schemaHash, fields, incomplete, truncated, ...(!fields.length ? { current: fallback } : {}) };
}
