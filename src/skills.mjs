import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { parseDocument } from 'yaml';
import { fail, rec, signature } from './config.mjs';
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
      files.push({ path: rel, digest: digest(bytes), size: bytes.length, bytes: wanted === rel ? bytes : undefined });
    }
  }
  await visit(base, 0);
  check(meta?.name === name);
  return pack(null, 'local:' + base, meta, files, { name });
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

export class Skills {
  constructor(cfg, oauth, root) {
    this.cfg = cfg;
    this.oauth = oauth;
    this.root = root;
    this.items = new Map();
    this.inflight = 0;
    this.frozen = new Set();
  }

  reset() {
    this.items.clear();
    this.frozen.clear();
  }

  validateAssignment(profile, previous) {
    for (const id of profile.skillIds) {
      if (previous?.skillIds.includes(id)) continue;
      const grant = this.cfg.get().skillApprovals[id];
      if (!grant || grant.frozen) throw fail('Approve the Skill before assigning it.');
      if (grant.server && profile.scope !== 'all' && !profile.servers.includes(grant.server)) {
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
  }

  server(id) {
    const s = this.cfg.get().servers.find(s => s.id === id && s.enabled && s.transport === 'http');
    check(s);
    return s;
  }

  async load(source, wanted) {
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
      if (item.origin !== (server || null) || ids.has(id)) continue;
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
      return { id, server: origin, name: entry?.frontmatter.name || source.name || id,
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
      this.remember({ ...item, files: item.files.map(({ bytes, ...rest }) => rest) });
      return item;
    } catch {
      this.freeze(id);
      throw unavailable();
    }
  }

  async approve(id, version) {
    const item = await this.inspect(id);
    if (item.version !== version) throw fail('Manifest changed. Inspect the new version before approval.', 409);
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
    const grant = cfg.skillApprovals[id];
    const current = profile && cfg.profiles.find(p => p.id === profile.id && p.token === profile.token);
    return Boolean(grant && !grant.frozen && !this.frozen.has(id) && current?.skillIds.includes(id) &&
      (!grant.server || ((current.scope === 'all' || current.servers.includes(grant.server)) &&
        cfg.servers.some(s => s.enabled && s.id === grant.server))));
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
