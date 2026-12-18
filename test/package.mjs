// Exercise the actual tarball with production dependencies in an isolated home.
// Run separately from npm test because installation may contact the registry.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';

const exec = promisify(execFile);
const project = fileURLToPath(new URL('../', import.meta.url));
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'shelf-package-'));
const home = path.join(tmp, 'data');
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('MCP_SHELF_')));
let gateway;
try {
  const { stdout } = await exec('npm', ['pack', '--json', '--pack-destination', tmp], {cwd:project, env});
  const [pkg] = JSON.parse(stdout);
  const files = pkg.files.map(file => file.path);
  assert.ok(files.every(file => /^(src\/|ui\/|docs\/|README(?:\.zh-CN)?\.md$|LICENSE$|CHANGELOG.md$|package.json$)/.test(file)));
  for (const file of ['README.zh-CN.md', 'src/access.mjs', 'ui/locales/zh-CN.js', 'docs/skills.md']) {
    assert.ok(files.includes(file), 'Missing ' + file);
  }
  await exec('npm', ['install', '--prefix', tmp, '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', path.join(tmp,pkg.filename)], {cwd:tmp, env});
  const bin = path.join(tmp,'node_modules/mcp-shelf/src/main.mjs');
  const { launch, defaults } = await import(pathToFileURL(bin));
  await fs.mkdir(home);
  const token = randomBytes(32).toString('hex');
  const previous = { version:2, token, descriptions: defaults, servers:[], profiles:[{
    id:'reader', scope:'selected', servers:['demo'], token:randomBytes(32).toString('hex')
  }] };
  await fs.writeFile(path.join(home,'config.json'),JSON.stringify(previous),{mode:0o600});
  gateway = await launch({ dir:home, port:0, demo:true, host:'127.0.0.1', mode:'local', publicUrl:'', skillsRoot:'' });
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(home,'config.v2.json'))),previous);
  assert.equal(gateway.config.get().version,3);
  assert.equal(gateway.config.get().token,token);
  const cli = async (...args) => JSON.parse((await exec(process.execPath, [bin,...args,'--json'], {
    cwd:tmp, env:{...env,MCP_SHELF_HOME:home,MCP_SHELF_URL:gateway.url}
  })).stdout);
  await cli('server','refresh','demo');
  await cli('profile','update','reader','--tool-mode','direct','--only-tool','demo/add');
  const backup = await cli('export');
  assert.equal(backup.version,2);
  assert.ok(!JSON.stringify(backup).includes(previous.profiles[0].token));
  const backupPath = path.join(tmp,'backup.json');
  await fs.writeFile(backupPath,JSON.stringify(backup),{mode:0o600});
  await cli('profile','update','reader','--no-tools','demo');
  await cli('restore',backupPath,'--yes');
  const response = await fetch(gateway.url+'/mcp/reader',{
    method:'POST', headers:{authorization:'Bearer '+previous.profiles[0].token,
      'content-type':'application/json',accept:'application/json, text/event-stream'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list',params:{}})
  });
  assert.deepEqual((await response.json()).result.tools.map(t=>t.name),['add']);
  console.log('PASS packaged MCP Shelf ' + pkg.version + ' with production dependencies, migration, restricted profile and restore');
} finally {
  await gateway?.close();
  await fs.rm(tmp,{recursive:true,force:true});
}
