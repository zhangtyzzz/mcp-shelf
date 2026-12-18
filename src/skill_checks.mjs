import { fromLink, repository } from './skill_links.mjs';
import { fail } from './config.mjs';

const day = 24 * 60 * 60 * 1000;

// A status check compares file names and Git blob IDs. Only a separate
// review request downloads content. Share one tree per repository and ref.
export class SkillChecks {
  constructor(cfg, items, versions, safePath, limit) {
    Object.assign(this, {cfg, items, versions, safePath, limit});
    this.controller = new AbortController();
  }

  start() {
    const tick = () => {
      if (this.cfg.get().skillAutoCheck !== false && !this.busy) this.check(null, true).catch(() => {});
    };
    this.startup = setTimeout(tick,60000).unref();
    this.interval = setInterval(tick, 3600000).unref();
  }

  close() {
    this.controller.abort();
    clearTimeout(this.startup);
    clearInterval(this.interval);
  }

  async check(id, dueOnly = false) {
    if (this.busy) throw fail('An update check is already running.', 409);
    const groups = new Map();
    const checked = this.cfg.get().skillChecks || {};
    for (const item of this.items.values()) {
      if (!item.source.link || (id && item.id !== id)) continue;
      if (dueOnly && Date.now() - (checked[item.id]?.at || 0) < day) continue;
      const repo = repository(item.source.link);
      if (!groups.has(repo)) groups.set(repo, []);
      groups.get(repo).push(item);
    }
    if (id && !groups.size) throw fail('Choose a Skill imported from a public link.');
    if (!groups.size) return { results: [] };
    this.busy = true;
    const results = [];
    const queue = [...groups.values()];
    const signal = AbortSignal.any([this.controller.signal,AbortSignal.timeout(45000)]);
    const worker = async () => {
      while (queue.length && !this.controller.signal.aborted) {
        const group = queue.shift();
        const cache = new Map();
        for (const item of group) {
          if (this.controller.signal.aborted) return;
          const {id,source,version} = item;
          const result = {id,version,at:Date.now()};
          try {
            signal.throwIfAborted();
            const compare = await this.versions.read(source.snapshotKey);
            const {available} = await fromLink(source.link, this.safePath, this.limit, {compare,cache,signal});
            if (typeof available !== 'boolean') throw fail('Unable to identify the source directory.');
            result.status = available ? 'available' : 'current';
          } catch (e) {
            result.status = 'failed';
            result.error = e.status ? e.message : 'Unable to check this Skill. Try again later.';
          }
          results.push(result);
        }
      }
    };
    try {
      await Promise.all([worker(), worker(), worker()]);
      if (this.controller.signal.aborted) return {results:[]};
      const cfg = this.cfg.get();
      const skillChecks = {...cfg.skillChecks};
      const fresh = results.filter(r => this.items.get(r.id)?.version === r.version);
      for (const {id, ...status} of fresh) skillChecks[id] = status;
      this.cfg.save({...cfg, skillChecks});
      return {results:fresh};
    } finally { this.busy = false; }
  }
}
