import fs from 'node:fs/promises';
import disk, { constants } from 'node:fs';
import { Versions, audience, changes } from './skill_versions.mjs';
import { SkillChecks } from './skill_checks.mjs';
import { fromLink } from './skill_links.mjs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { parseDocument } from 'yaml';
import { fail, rec, signature } from './config.mjs';
import { currentProfile, profileAllows, skillDecision } from './access.mjs';
import { extension, remoteReader } from './modern.mjs';

const limit = 16 * 1024 * 1024;
const hash = value => createHash('sha256').update(value).digest('hex');
const digest = bytes => 'sha256:' + hash(bytes);
const validName = name => typeof name === 'string' && name.length <= 64 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name);
const safePart = x => /^[\p{L}\p{N}_-][\p{L}\p{N}._ -]{0,199}$/u.test(x) &&
  !/^(?:credentials|secrets?|id_rsa|id_ed25519|private[-_]key)(?:\.|$)|\.(?:pem|key|p12|pfx|jks|env)$/i.test(x);
const entryName = 'SKILL.md';
const unavailable = () => fail('Skill unavailable. Review the source and refresh.');
const check = condition => { if (!condition) throw unavailable(); };
const utf8 = bytes => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);

function frontmatter(bytes) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(utf8(bytes));
  check(match && match[1].length < 65536);
  const doc = parseDocument(match[1], { strict: true, uniqueKeys: true, stringKeys: true });
  check(!doc.errors.length && !doc.warnings.length);
  const parsed = doc.toJS({ maxAliasCount: 0 });
  check(isDeepStrictEqual(parsed, JSON.parse(JSON.stringify(parsed))));
  return parsed;
}

function validate(meta) {
  check(rec(meta) && validName(meta.name) && typeof meta.description === 'string' &&
    meta.description.trim() && meta.description.length <= 1024 && JSON.stringify(meta).length < 65536);
}

// Read only regular files below a trusted, read-only mount. Check the opened
// inode as well as the path and bound the actual read even if a file grows.
async function bytesAt(root, filename, remaining) {
  const before = await fs.lstat(filename);
  check(before.isFile() && before.nlink === 1 && before.size <= remaining &&
    filename.startsWith(root + path.sep) && await fs.realpath(filename) === filename);
  const file = await fs.open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    check(stat.isFile() && stat.dev === before.dev && stat.ino === before.ino &&
      stat.size === before.size && await fs.realpath(filename) === filename);
    const bytes = Buffer.alloc(stat.size + 1);
    let n = 0;
    while (n < bytes.length) {
      const { bytesRead } = await file.read(bytes, n, bytes.length - n, n);
      if (!bytesRead) break;
      n += bytesRead;
    }
    check(n === stat.size);
    return bytes.subarray(0, n);
  } finally { await file.close(); }
}

function pack(origin, identity, meta, files, source) {
  validate(meta);
  check(files.length && files.length <= 512 && files.some(f => f.path === entryName));
  files.sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const key = hash(identity).slice(0, 24);
  const id = meta.name + '-' + key;
  const root = 'skill://' + key + '/' + meta.name + '/';
  const resources = files.map(f => ({
    uri: root + f.path.split('/').map(encodeURIComponent).join('/'), size: f.size, digest: f.digest
  }));
  check(new Set(resources.map(f => f.uri)).size === files.length);
  const entry = { uri: root + entryName, frontmatter: meta, resources };
  const version = hash(JSON.stringify([identity, entry]));
  return { id, origin, entry, files, version, source };
}

async function localPack(root, name, wanted) {
  check(validName(name));
  const base = path.join(root, name);
  let total = 0, count = 0, meta;
  const files = [];
  async function visit(dir, depth) {
    check(depth <= 16 && (await fs.lstat(dir)).isDirectory() && await fs.realpath(dir) === dir);
    for await (const item of await fs.opendir(dir)) {
      check(++count <= 1024 && safePart(item.name));
      const file = path.join(dir, item.name);
      if (item.isDirectory()) { await visit(file, depth + 1); continue; }
      check(item.isFile() && files.length < 512);
      const rel = path.relative(base, file).split(path.sep).join('/');
      const bytes = await bytesAt(root, file, limit - total);
      total += bytes.length;
      if (rel === entryName) meta = frontmatter(bytes);
      files.push({ path: rel, digest: digest(bytes), size: bytes.length, bytes: wanted === true || wanted === rel ? bytes : undefined });
    }
  }
  await visit(base, 0);
  check(meta?.name === name);
  return pack(null, 'local:' + base, meta, files, { name });
}

// CLI uploads use the same regular-file and path checks as server discovery.
export async function deviceFiles(folder, file) {
  const selected = path.resolve(folder || file);
  if ((await fs.lstat(selected)).isSymbolicLink()) throw fail('Select the original source instead of a symbolic link.');
  const real = await fs.realpath(selected);
  if (folder) {
    const item = await localPack(path.dirname(real),path.basename(real),true);
    return item.files.map(f => ({path:f.path,data:f.bytes.toString('base64')}));
  }
  check(path.basename(real) === entryName);
  const bytes = await bytesAt(path.dirname(real),real,limit);
  return [{path:entryName,data:bytes.toString('base64')}];
}

function upstreamPack(server, item) {
  const { uri, frontmatter: meta, resources } = item;
  validate(meta);
  check(typeof uri === 'string' && /^skill:\/\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*\/SKILL\.md$/.test(uri) &&
    uri.endsWith('/' + meta.name + '/SKILL.md') && new URL(uri).href === uri &&
    Array.isArray(resources) && resources.length <= 512);
  const base = uri.slice(0, -entryName.length);
  let total = 0;
  const files = resources.map(f => {
    check(typeof f.uri === 'string' && f.uri.startsWith(base) && f.uri.length < 4096 &&
      /^sha256:[0-9a-f]{64}$/.test(f.digest) && Number.isSafeInteger(f.size) && f.size >= 0);
    total += f.size;
    const parts = f.uri.slice(base.length).split('/').map(decodeURIComponent);
    check(total <= limit && parts.every(safePart) && base + parts.map(encodeURIComponent).join('/') === f.uri);
    return { path: parts.join('/'), original: f.uri, digest: f.digest, size: f.size };
  });
  return pack(server.id, JSON.stringify([server.id, signature(server), uri]), meta, files, { server: server.id, uri });
}

const safePath = value => typeof value === 'string' && value.length <= 1024 &&
  value.split('/').length <= 17 && value.split('/').every(safePart);

function snapshotPack(snapshot, wanted) {
  const { link, files } = snapshot;
  check(link === undefined || (typeof link === 'string' && link.startsWith('https://github.com/')));
  if (!Array.isArray(files) || !files.length || files.length > 512) throw fail('Choose up to 512 files.');
  let total = 0, meta;
  const entries = files.map(file => {
    if (!safePath(file?.path) || typeof file.data !== 'string') throw fail('Remove hidden, unsafe or sensitive files before importing.');
    const bytes = Buffer.from(file.data, 'base64');
    total += bytes.length;
    if (total > limit || bytes.toString('base64') !== file.data) throw fail('Invalid file data or package exceeds 16 MiB.');
    if (file.path === entryName) {
      try { meta = frontmatter(bytes); validate(meta); }
      catch { throw fail('Check SKILL.md frontmatter. Include a lowercase hyphenated name and a description.'); }
    }
    return { path: file.path, size: bytes.length, digest: digest(bytes), bytes: wanted === file.path ? bytes : undefined };
  });
  if (!meta) throw fail('Choose a folder with SKILL.md at its root.');
  const identity = 'snapshot:' + (link || meta.name);
  const snapshotKey = hash(identity).slice(0,24);
  return pack(null, identity, meta, entries, { name: meta.name, snapshotKey, link });
}

export class Skills {
  constructor(cfg, oauth, root) {
    this.cfg = cfg;
    this.oauth = oauth;
    this.root = root;
    this.items = new Map();
    this.versions = new Versions(cfg);
    this.checks = new SkillChecks(cfg, this.items, this.versions, safePath, limit);
    this.inflight = 0;
    this.previews = new Map();
    this.previewing = false;
    this.frozen = new Set();
  }

  reset() {
    for (const version of this.previews.keys()) this.dropPreview(version);
    for (const [id,item] of this.items) if (!item.source.snapshotKey) this.items.delete(id);
    this.frozen.clear();
  }

  close() {
    this.checks.close();
    this.reset();
  }

  async readSnapshot(key, wanted) {
    const version = this.versions.record(key)?.current;
    const item = snapshotPack(await this.versions.read(key,version), wanted);
    check(item.source.snapshotKey === key && (!version || item.version === version));
    return item;
  }

  async compare(item, snapshot) {
    const old = this.items.get(item.id);
    if (!old) return;
    const before = await this.versions.read(item.source.snapshotKey);
    const base = snapshotPack(before);
    if (old.version !== base.version || base.id !== item.id) throw fail('Installed version changed. Reopen the Skill.',409);
    return { id:item.id, current:old.version, ...audience(this.cfg.get(),item.id,old.version),
      files:changes(before,snapshot) };
  }

  dropPreview(version) {
    clearTimeout(this.previews.get(version)?.timer);
    this.previews.delete(version);
  }

  async preview(input) {
    if (this.previewing) throw fail('Another preview is loading.', 429);
    this.previewing = true;
    try {
      let snapshot;
      if (input?.id !== undefined) {
        const source = this.items.get(input.id)?.source;
        if (!source?.snapshotKey) throw fail('Choose an imported Skill.');
        if (input.target !== undefined) {
          if (!this.versions.record(source.snapshotKey)?.history.includes(input.target)) throw fail('Version not in history.',409);
          snapshot = await this.versions.read(source.snapshotKey, input.target);
        } else {
          if (!source.link) throw fail('Upload the replacement folder to preview changes.');
          snapshot = await fromLink(source.link, safePath, limit);
        }
      } else {
        snapshot = input?.link !== undefined ? await fromLink(input.link, safePath, limit) : { files: input?.files };
      }
      if (snapshot.choices) return snapshot;
      const item = snapshotPack(snapshot, entryName);
      snapshot.files = snapshot.files.map(({path, data}) => ({path, data}));
      if (input?.id && (item.id !== input.id || input.target && item.version !== input.target)) {
        throw fail('Skill identity or history changed. Check the source before importing.',409);
      }
      const update = await this.compare(item,snapshot);
      const { entry, version } = item;
      const text = item.files.find(f => f.path === entryName).bytes.toString('utf8');
      this.dropPreview(version);
      if (this.previews.size >= 4) this.dropPreview(this.previews.keys().next().value);
      const timer = setTimeout(() => this.dropPreview(version), 300000).unref();
      this.previews.set(version, { snapshot, timer, rollback:!!input?.target, expected:update?.expected, expires: Date.now() + 300000 });
      return { entry, version, update, link: snapshot.link, markdown: text.slice(0,65536), truncated: text.length > 65536 };
    } finally { this.previewing = false; }
  }

  saveSnapshot(version) {
    const draft = this.previews.get(version);
    if (!draft || draft.expires <= Date.now()) throw fail('Preview expired. Preview again.', 409);
    const item = snapshotPack(draft.snapshot);
    const key = item.source.snapshotKey;
    if (draft.expected || this.versions.record(key) || disk.existsSync(this.versions.file(key)) || this.items.has(item.id)) {
      throw fail('Skill already exists. Review the changes before updating.',409);
    }
    check(this.items.size < 256);
    this.versions.write(key,draft.snapshot);
    this.dropPreview(version);
    this.remember(item);
    return { id: item.id };
  }

  async apply(id, {version, expected}) {
    const draft = this.previews.get(version);
    const old = this.items.get(id);
    if (!draft || !expected || expected !== draft.expected || !old?.source.snapshotKey || this.frozen.has(id)) {
      throw fail('Preview expired or access changed. Review again.',409);
    }
    const snapshot = await this.versions.read(old.source.snapshotKey);
    const base = snapshotPack(snapshot);
    if (draft !== this.previews.get(version) || draft.expires <= Date.now() ||
        this.items.get(id)?.version !== old.version || base.version !== old.version ||
        base.id !== id || this.frozen.has(id)) throw fail('Current version changed. Review again.',409);
    const next = snapshotPack(draft.snapshot);
    this.versions.publish({...base,snapshot}, next, draft.snapshot, expected);
    this.dropPreview(version);
    this.remember(next);
    return {id,version,rollback:draft.rollback};
  }

  removeSnapshot(id) {
    const key = this.items.get(id)?.source.snapshotKey;
    if (!key) throw fail('Imported Skill not found.', 404);
    if (this.cfg.get().skillApprovals[id]) throw fail('Revoke access before removing this Skill.', 409);
    this.versions.remove(this.items.get(id));
    this.items.delete(id);
  }

  validateAssignment(profile, previous) {
    for (const id of profile.skillIds) {
      if (previous?.skillIds.includes(id)) continue;
      const grant = this.cfg.get().skillApprovals[id];
      if (!grant || grant.frozen) throw fail('Approve the Skill before assigning it.');
      if (grant.server && !profileAllows(profile, grant.server)) {
        throw fail('Select the source connection for this Skill.');
      }
    }
  }

  async init() {
    if (this.root) {
      this.root = await fs.realpath(this.root);
      check(this.root !== path.parse(this.root).root && (await fs.stat(this.root)).isDirectory());
    }
    for (const [id, grant] of Object.entries(this.cfg.get().skillApprovals)) {
      this.items.set(id, { id, origin: grant.server || null, source: grant });
    }
    const directory = path.join(this.cfg.dir, 'oauth');
    const keys = new Set(Object.keys(this.cfg.get().skillVersions || {}));
    if (disk.existsSync(directory)) for (const filename of disk.readdirSync(directory)) {
      const key = /^_skill-([a-f0-9]{24})\.json$/.exec(filename)?.[1];
      if (key) keys.add(key);
    }
    for (const key of keys) {
      try { this.remember(await this.readSnapshot(key)); }
      catch {
        for (const [id,item] of this.items) if (item.source.snapshotKey === key) this.freeze(id);
      }
    }
  }

  server(id) {
    const s = this.cfg.get().servers.find(s => s.id === id && s.enabled && s.transport === 'http');
    check(s);
    return s;
  }

  async load(source, wanted) {
    if (source.snapshotKey) return this.readSnapshot(source.snapshotKey, wanted);
    if (!source.server) {
      check(this.root);
      return localPack(this.root, source.name, wanted);
    }
    const s = this.server(source.server);
    const rpc = remoteReader(this.cfg, this.oauth, s);
    const { skill } = await rpc('skills/get', { uri: source.uri });
    check(skill?.uri === source.uri);
    return upstreamPack(s, skill);
  }

  // Only an explicit admin refresh enumerates a directory or upstream.
  async refresh({ server, uri } = {}) {
    const next = [];
    const rejected = [];
    if (!server) {
      if (!this.root) throw fail('Set MCP_SHELF_SKILLS_ROOT to a read-only directory.');
      for await (const item of await fs.opendir(this.root)) {
        if (!item.isDirectory() || !validName(item.name)) continue;
        check(next.length + rejected.length < 128);
        try { next.push(await localPack(this.root, item.name)); }
        catch { rejected.push(item.name); }
      }
    } else {
      const s = this.server(server);
      const rpc = remoteReader(this.cfg, this.oauth, s);
      try {
        const caps = (await rpc('server/discover')).capabilities;
        check(caps?.resources && caps.extensions?.[extension]);
        if (uri) {
          check(typeof uri === 'string' && uri.startsWith('skill://') && uri.length <= 2048);
          next.push(await this.load({ server, uri }));
        } else {
          let cursor;
          for (let page = 0; page < 20; page++) {
            const result = await rpc('skills/list', { cursor });
            check(Array.isArray(result.skills));
            for (const skill of result.skills) {
              check(next.length + rejected.length < 128);
              try { next.push(upstreamPack(s, skill)); }
              catch { rejected.push(validName(skill?.frontmatter?.name) ? skill.frontmatter.name : '?'); }
            }
            cursor = result.nextCursor;
            if (!cursor) break;
            check(typeof cursor === 'string' && page < 19);
          }
        }
        check(signature(this.server(server)) === signature(s));
      } catch { throw fail('Unable to discover static Skills on this connection.', 502); }
    }
    const ids = new Set(next.map(x => x.id));
    check(ids.size === next.length);
    if (!uri) for (const [id, item] of this.items) {
      if (item.source.snapshotKey || item.origin !== (server || null) || ids.has(id)) continue;
      if (!this.cfg.get().skillApprovals[id]) this.items.delete(id);
      else if (!server) this.freeze(id);
    }
    check(this.items.size + next.filter(x => !this.items.has(x.id)).length <= 256);
    for (const item of next) this.remember(item);
    return { skills: this.summary(), rejected };
  }

  remember(item) {
    this.items.set(item.id, item);
    const grant = this.cfg.get().skillApprovals[item.id];
    if (grant && grant.version !== item.version) this.freeze(item.id);
  }

  freeze(id) {
    const cfg = this.cfg.get();
    if (!cfg.skillApprovals[id]) return;
    this.frozen.add(id);
    if (cfg.skillApprovals[id] && !cfg.skillApprovals[id].frozen) {
      this.cfg.save({ ...cfg, skillApprovals: { ...cfg.skillApprovals, [id]: { ...cfg.skillApprovals[id], frozen: true } } });
    }
  }

  summary() {
    const cfg = this.cfg.get();
    return [...this.items.values()].map(({ id, entry, origin, version, source }) => {
      const grant = cfg.skillApprovals[id];
      const record = source.snapshotKey && this.versions.record(source.snapshotKey);
      const status = cfg.skillChecks?.[id];
      return { id, server: origin, check:status?.version === version ? status : undefined,
        history:record?.history, updatedAt:record?.updatedAt, fileCount:entry?.resources.length,
        imported: !!source.snapshotKey, link: source.link, name: entry?.frontmatter.name || source.name || id,
        description: entry?.frontmatter.description, version: version || grant?.version,
        state: !grant ? 'pending' : grant.frozen || this.frozen.has(id) ? 'changed' : 'approved',
        profiles: cfg.profiles.filter(p => p.skillIds.includes(id)).map(p => p.id) };
    });
  }

  async inspect(id, wanted) {
    const prior = this.items.get(id);
    check(prior);
    try {
      const item = await this.load(prior.source, wanted);
      check(item.id === id && this.items.get(id)?.id === id);
      if (prior.source.snapshotKey) check(this.items.get(id).version === prior.version);
      this.remember({ ...item, files: item.files.map(({ bytes, ...rest }) => rest) });
      return item;
    } catch {
      if (this.items.get(id)?.version === prior.version) this.freeze(id);
      throw unavailable();
    }
  }

  async approve(id, version) {
    const item = await this.inspect(id);
    if (this.items.get(id)?.version !== version || item.version !== version) throw fail('Manifest changed. Inspect the new version before approval.', 409);
    const cfg = this.cfg.get();
    this.cfg.save({ ...cfg, skillApprovals: { ...cfg.skillApprovals, [id]: { ...item.source, version } } });
    this.frozen.delete(id);
  }

  invalidate(server) {
    for (const [id, item] of this.items) {
      if (item.origin !== server) continue;
      this.revoke(id);
      this.items.delete(id);
    }
  }

  revoke(id) {
    const cfg = this.cfg.get();
    const skillApprovals = { ...cfg.skillApprovals };
    delete skillApprovals[id];
    this.cfg.save({ ...cfg, skillApprovals,
      profiles: cfg.profiles.map(p => ({ ...p, skillIds: p.skillIds.filter(x => x !== id) })) });
    this.frozen.delete(id);
  }

  canRead(profile, id) {
    const cfg = this.cfg.get();
    return !this.frozen.has(id) && skillDecision(cfg, currentProfile(cfg, profile), id) === 'allowed';
  }

  async request(profile, method, params) {
    if (this.inflight >= 8) throw fail('Skill request capacity reached.', 503);
    this.inflight++;
    try { return await this.serve(profile, method, params); }
    finally { this.inflight--; }
  }

  async serve(profile, method, { uri, cursor }) {
    const listing = method.endsWith('/list');
    if (!listing) check(typeof uri === 'string' && uri.length < 8192);
    const ids = (profile?.skillIds || []).filter(id => this.canRead(profile, id)).sort();
    const entries = [];
    const fingerprint = hash(JSON.stringify([profile?.id, ids.map(id => this.cfg.get().skillApprovals[id].version)]));
    const start = cursor === undefined ? 0 : Number(String(cursor).split('.')[1]);
    check(cursor === undefined || (listing && Number.isInteger(start) && start > 0 && start < ids.length && cursor === fingerprint + '.' + start));
    let nextCursor;
    for (let i = start; i < ids.length; i++) {
      const id = ids[i];
      if (!this.canRead(profile, id)) continue;
      if (!listing && !uri.startsWith('skill://' + id.slice(-24) + '/')) continue;
      if (listing && entries.length >= 8) { nextCursor = fingerprint + '.' + i; break; }
      let item;
      try {
        const pathPart = !listing && method === 'resources/read' ? decodeURIComponent(uri.split('/').slice(4).join('/')) : undefined;
        item = await this.inspect(id, pathPart);
        check(this.canRead(profile, id) && item.version === this.cfg.get().skillApprovals[id].version);
      } catch { if (listing) continue; throw unavailable(); }
      const { entry } = item;
      if (listing) { entries.push({ id, entry, version: item.version }); continue; }
      if (method === 'skills/get') { check(uri === entry.uri); return { skill: entry }; }
      const index = entry.resources.findIndex(f => f.uri === uri);
      check(index >= 0);
      const file = item.files[index];
      let bytes = file.bytes;
      try {
        if (item.origin) {
          const rpc = remoteReader(this.cfg, this.oauth, this.server(item.origin));
          const { contents } = await rpc('resources/read', { uri: file.original });
          check(contents?.length === 1 && contents[0].uri === file.original);
          bytes = typeof contents[0].text === 'string' ? Buffer.from(contents[0].text) : Buffer.from(contents[0].blob, 'base64');
        }
        check(bytes?.length === file.size && digest(bytes) === file.digest);
        if (uri === entry.uri) check(isDeepStrictEqual(frontmatter(bytes), entry.frontmatter));
      } catch { this.freeze(id); throw unavailable(); }
      check(this.canRead(profile, id) && this.cfg.get().skillApprovals[id].version === item.version);
      let content;
      try { content = { text: utf8(bytes) }; } catch { content = { blob: bytes.toString('base64') }; }
      return { contents: [{ uri, ...content }] };
    }
    check(listing);
    const skills = entries.filter(x => this.canRead(profile, x.id) &&
      this.cfg.get().skillApprovals[x.id].version === x.version).map(x => x.entry);
    return method === 'skills/list' ? { skills, nextCursor } : {
      resources: skills.map(x => ({ uri: x.uri, name: x.frontmatter.name, description: x.frontmatter.description, mimeType: 'text/markdown' })),
      nextCursor
    };
  }
}
