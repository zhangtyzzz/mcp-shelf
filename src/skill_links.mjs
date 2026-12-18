// Resolve public repository data only. Never forward gateway credentials or follow redirects.
import { createHash } from 'node:crypto';
import { fail } from './config.mjs';

const badLink = () => fail('Use a skills.sh Skill page or a public GitHub repository, folder or SKILL.md link.');
const encode = s => s.split('/').map(encodeURIComponent).join('/');
function parseLink(value) {
  if (typeof value !== 'string' || value.length > 2048 || !/^https:\/\/[^?#\\\s]+$/.test(value)) throw badLink();
  let url, parts;
  try {
    url = new URL(value);
    parts = url.pathname.replace(/\/$/, '').slice(1).split('/').map(decodeURIComponent);
  } catch { throw badLink(); }
  if (url.username || url.password || url.port || parts.length < 2 ||
      parts.some(p => !p || p === '.' || p === '..' || /[/\\\x00-\x1f]/.test(p))) throw badLink();
  const [owner, repo, kind, ref, ...rest] = parts;
  if (![owner,repo].every(s => /^[a-z0-9_.-]{1,100}$/i.test(s))) throw badLink();
  const base = { repo: owner + '/' + repo, ref: 'HEAD' };
  if (['skills.sh','www.skills.sh'].includes(url.hostname) && parts.length === 3) return {...base, slug: kind};
  const raw = url.hostname === 'raw.githubusercontent.com';
  if (!raw && url.hostname !== 'github.com') throw badLink();
  if (!raw && !kind) return base;
  const branch = raw ? kind : ref;
  if (!/^[a-z0-9_.-]{1,120}$/i.test(branch || '') || (!raw && !['tree','blob'].includes(kind))) throw badLink();
  const path = raw ? parts.slice(3) : rest;
  if ((raw || kind !== 'tree') && path.pop() !== 'SKILL.md') throw badLink();
  return {...base, ref: branch, folder: path.join('/')};
}

async function read(url, max, signal) {
  const response = await fetch(url, { signal, redirect: 'error', headers: {'user-agent':'MCP-Shelf'} });
  if (!response.ok) {
    await response.body?.cancel();
    throw fail(response.status === 403 || response.status === 429
      ? 'GitHub access limited. Try later or upload a folder.'
      : 'GitHub could not read this public repository or file.', 502);
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > max) throw fail('GitHub response exceeds the size limit.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function repository(link) {
  const {repo,ref} = parseLink(link);
  return repo + '/' + ref;
}

const blobId = bytes => createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');

export async function fromLink(link, safePath, limit, {compare, cache, signal: outer} = {}) {
  const { repo, ref, folder, slug } = parseLink(link);
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45000), ...(outer ? [outer] : [])]);
  try {
    const url = 'https://api.github.com/repos/' + repo + '/git/trees/' + ref + '?recursive=1';
    if (cache && !cache.has(url)) cache.set(url, read(url, 12*1024*1024, signal).then(bytes => JSON.parse(bytes)));
    const data = cache ? await cache.get(url) : JSON.parse(await read(url, 12*1024*1024, signal));
    if (data.truncated || !Array.isArray(data.tree)) throw fail('Repository too large. Upload the Skill folder instead.');
    const dirs = data.tree.filter(f => /(^|\/)SKILL\.md$/.test(f.path) && !f.path.split('/').some(s => s.startsWith('.')))
      .map(f => f.path.split('/').slice(0,-1).join('/'));
    if (!dirs.length) throw fail('No SKILL.md found in this repository.');
    const matches = dirs.filter(d => folder !== undefined ? d === folder : !slug || d.split('/').at(-1) === slug);
    const root = 'https://github.com/' + repo + '/tree/' + ref;
    if (folder !== undefined && !matches.length) throw fail('Choose the directory containing SKILL.md.');
    if (matches.length !== 1) {
      if (dirs.length > 256) throw fail('Paste a direct GitHub folder link.');
      return { choices: dirs.map(d => ({ label: d || repo, url: root + '/' + encode(d) })) };
    }
    const dir = matches[0];
    const prefix = dir ? dir + '/' : '';
    const files = data.tree.filter(f => f.type !== 'tree' && f.path.startsWith(prefix))
      .map(f => ({...f, relative: f.path.slice(prefix.length)}));
    if (files.length > 512 || files.some(f => !safePath(f.relative) || f.type !== 'blob' ||
        !['100644','100755'].includes(f.mode) || !Number.isSafeInteger(f.size) || f.size < 0) ||
        files.reduce((n,f) => n+f.size, 0) > limit) throw fail('Unsafe or oversized folder. Check the files and upload a clean folder.');
    if (compare) {
      if (files.some(f => !/^[a-f0-9]{40}$/.test(f.sha))) throw fail('Invalid GitHub tree.', 502);
      const local = new Map(compare.files.map(f => [f.path, f.data]));
      return { available: local.size !== files.length || files.some(f =>
        !local.has(f.relative) || blobId(Buffer.from(local.get(f.relative),'base64')) !== f.sha) };
    }
    let index = 0;
    async function worker() {
      while (index < files.length) {
        const f = files[index++];
        const bytes = await read('https://raw.githubusercontent.com/' + repo + '/' + ref + '/' + encode(f.path), f.size, signal);
        const oid = blobId(bytes);
        if (oid !== f.sha) throw fail('GitHub content changed. Preview again.', 409);
        f.data = bytes.toString('base64');
      }
    }
    await Promise.all(Array.from({length: 6}, worker));
    return { link: root + '/' + encode(dir), files: files.map(f => ({path:f.relative, data:f.data})) };
  } catch (e) {
    if (e.status) throw e;
    throw fail('GitHub request failed. Try again or upload the folder.', 502);
  } finally { controller.abort(); }
}
