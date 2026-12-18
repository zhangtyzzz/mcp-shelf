// Immutable package bodies. The active pointer, history and approval change
// together in one config save. No file from the candidate is served before it.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fail, token } from './config.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const conflict = () => fail('Skill or assignments changed. Review the versions again.', 409);
const valid = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function audience(cfg, id, current) {
  const grant = cfg.skillApprovals[id];
  const profiles = cfg.profiles.filter(p => p.skillIds.includes(id)).map(p => p.id).sort();
  const approved = !!grant && grant.version === current && !grant.frozen;
  const expected = sha(JSON.stringify([id, current, grant?.version, grant?.frozen, profiles]));
  return { profiles, approved, expected };
}

export class Versions {
  constructor(cfg) {
    this.cfg = cfg;
    this.dir = path.join(cfg.dir, 'oauth');
  }

  file(key, version) {
    if (!/^[a-f0-9]{24}$/.test(key) || (version !== undefined && !valid(version))) throw conflict();
    return path.join(this.dir, '_skill-' + key + (version ? '-' + version : '') + '.json');
  }

  record(key) {
    return this.cfg.get().skillVersions?.[key];
  }

  async read(key, version = this.record(key)?.current) {
    const file = this.file(key, version);
    const stat = await fs.promises.lstat(file);
    if (!stat.isFile() || stat.size > 26 * 1024 * 1024) throw conflict();
    return JSON.parse(await fs.promises.readFile(file, 'utf8'));
  }

  write(key, snapshot, version) {
    const file = this.file(key, version);
    fs.mkdirSync(this.dir, {recursive:true, mode:0o700});
    const temp = file + '.' + token() + '.tmp';
    try {
      fs.writeFileSync(temp, JSON.stringify(snapshot), {mode:0o600, flag:'wx'});
      fs.renameSync(temp, file);
    } finally { fs.rmSync(temp, {force:true}); }
  }

  // Keep the three most recent distinct predecessors, including the version
  // left behind on rollback. Unreferenced files are never used for discovery.
  publish(old, next, snapshot, expected) {
    const cfg = this.cfg.get();
    const key = next.source.snapshotKey;
    const prior = this.record(key);
    if (old.id !== next.id || old.version === next.version || prior && prior.current !== old.version) throw conflict();
    const a = audience(cfg, old.id, old.version);
    if (a.expected !== expected || (cfg.skillApprovals[old.id] && !a.approved)) throw conflict();
    const previous = [old.version, ...(prior?.history || []).filter(v => v !== next.version)];
    const record = {current:next.version, history:previous.slice(0,3), updatedAt: Date.now()};
    const skillChecks = {...cfg.skillChecks};
    delete skillChecks[old.id];
    const skillApprovals = {...cfg.skillApprovals};
    if (a.approved) skillApprovals[old.id] = {...next.source, version:next.version};
    if (!prior) this.write(key, old.snapshot, old.version);
    this.write(key, snapshot, next.version);
    this.cfg.save({...cfg, skillChecks, skillApprovals, skillVersions:{...cfg.skillVersions,[key]:record}});
    // An interrupted transition can leave an unreferenced copy. A committed
    // pointer always takes priority over the original alpha.3 snapshot.
    for (const version of [undefined, ...previous.slice(3)]) {
      try { fs.rmSync(this.file(key,version), {force:true}); } catch { /* private orphan */ }
    }
  }

  remove(item) {
    const key = item.source.snapshotKey;
    const cfg = this.cfg.get();
    const skillVersions = {...cfg.skillVersions};
    const skillChecks = {...cfg.skillChecks};
    delete skillVersions[key];
    delete skillChecks[item.id];
    // Remove any legacy fallback first so a restart cannot resurrect the Skill.
    fs.rmSync(this.file(key), {force:true});
    this.cfg.save({...cfg, skillVersions, skillChecks});
    for (const file of fs.readdirSync(this.dir)) {
      if (file.startsWith('_skill-' + key + '-') && file.endsWith('.json')) {
        fs.rmSync(path.join(this.dir,file), {force:true});
      }
    }
  }
}

// LCS on the changed middle only, with a fixed work budget. For large
// rewrites show both blocks instead of allocating an unbounded diff matrix.
function lineDiff(a, b) {
  const split = text => text.match(/[^\n]*\n|[^\n]+$/g) || [];
  const left = split(a), right = split(b);
  let start = 0, x = left.length, y = right.length;
  while (start < x && start < y && left[start] === right[start]) start++;
  while (x > start && y > start && left[x-1] === right[y-1]) { x--; y--; }
  const rows = x-start+1, cols = y-start+1;
  const lengths = rows * cols <= 500000 ? new Uint32Array(rows*cols) : null;
  if (lengths) for (let i=x-1; i>=start; i--) for (let j=y-1; j>=start; j--) {
    const k = (i-start)*cols+j-start;
    lengths[k] = left[i] === right[j] ? 1 + lengths[k+cols+1] : Math.max(lengths[k+cols], lengths[k+1]);
  }
  const lines = [];
  let i=start, j=start;
  while (i<x || j<y) {
    const k = (i-start)*cols+j-start;
    if (i<x && j<y && left[i] === right[j]) { lines.push(' '+left[i++]); j++; }
    else if (j===y || (i<x && (!lengths || lengths[k+cols] >= lengths[k+1]))) lines.push('-'+left[i++]);
    else lines.push('+'+right[j++]);
  }
  return { start:start+1, lines };
}

export function changes(before, after) {
  const index = snapshot => new Map(snapshot.files.map(f => [f.path, f.data]));
  const left = index(before), right = index(after);
  const diff = [];
  let remaining = 512 * 1024;
  for (const name of [...new Set([...left.keys(),...right.keys()])].sort()) {
    if (left.get(name) === right.get(name)) continue;
    const a = Buffer.from(left.get(name) || '', 'base64'), b = Buffer.from(right.get(name) || '', 'base64');
    const status = !left.has(name) ? 'added' : !right.has(name) ? 'removed' : 'modified';
    const entry = { path:name, status, before:a.length, after:b.length,
      oldHash:left.has(name) ? sha(a) : null, newHash:right.has(name) ? sha(b) : null };
    if (a.length + b.length > Math.min(remaining, 128 * 1024)) entry.kind = 'large';
    else if (a.includes(0) || b.includes(0)) entry.kind = 'binary';
    else {
      const decode = buf => new TextDecoder('utf-8', {fatal:true,ignoreBOM:true}).decode(buf);
      try {
        const oldText = decode(a), newText = decode(b);
        if ((oldText + newText).split('\n').length > 4000) entry.kind = 'large';
        else {
          entry.kind = 'text';
          entry.diff = lineDiff(oldText,newText);
          remaining -= a.length+b.length;
        }
      } catch { entry.kind = 'binary'; }
    }
    diff.push(entry);
  }
  return diff;
}
