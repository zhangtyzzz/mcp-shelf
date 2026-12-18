import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { launch } from '../src/main.mjs';

const version = '2026-07-28';
const ns = 'io.modelcontextprotocol/';
const markdown = '---\nname: review\ndescription: Review public docs\nmetadata:\n  kind: test\n---\nRead refs/check.md\n';
async function instance(t, local = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-skills-'));
  const root = path.join(dir, 'library');
  const folder = path.join(root, 'review');
  if (local) {
    fs.mkdirSync(path.join(folder, 'refs'), {recursive: true});
    fs.writeFileSync(path.join(folder, 'SKILL.md'), markdown);
    fs.writeFileSync(path.join(folder, 'refs/check.md'), 'check 😀');
    fs.writeFileSync(path.join(folder, 'binary.bin'), Buffer.from([255,0,123]));
  }
  const opts = {dir, port: 0, skillsRoot: local ? root : ''};
  let app = await launch(opts);
  t.after(async () => { await app.close(); fs.rmSync(dir, {recursive:true,force:true}); });
  async function api(route, body, expected = 200, method = body ? 'POST' : 'GET') {
    const {csrf} = await (await fetch(app.url + '/api/state')).json();
    const response = await fetch(app.url + '/api/' + route, { method,
      headers: {'content-type':'application/json','x-shelf-csrf':csrf}, body:JSON.stringify(body) });
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    return data;
  }
  async function rpc(profile, method, extra = {}, override = {}) {
    const headers = { authorization: 'Bearer ' + (profile?.token || app.config.get().token),
      'content-type':'application/json', accept:'application/json, text/event-stream',
      'mcp-protocol-version':version, 'mcp-method':method, ...override };
    if (method === 'resources/read' || method === 'tools/call') headers['mcp-name'] = extra.uri || extra.name;
    const params = {_meta:{[ns+'protocolVersion']:version,[ns+'clientCapabilities']:{}}, ...extra};
    const res = await fetch(app.url+'/mcp'+(profile ? '/'+profile.profile.id : ''), { method:'POST',headers,
      body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}) });
    const data = await res.json();
    return data.error || data.result;
  }
  async function publish(server) {
    const {skills} = await api('skills/refresh',{server});
    assert.equal(skills.length,1);
    const {id, state} = skills[0];
    assert.equal(state,'pending');
    const record = await api('skills/'+id);
    await api('skills/'+id+'/approve',{version:'stale'},409);
    await api('skills/'+id+'/approve',{version:record.version});
    const profile = await api('profiles',{id:'reader',skillIds:[id],servers:server ? [server] : []},201);
    return {id,profile,entry:record.entry};
  }
  return {dir,folder,api,rpc,publish,get app(){return app;},async restart(){await app.close();app=await launch(opts);}};
}

test('stateless discovery validates headers and preserves legacy tool exposure', async t => {
  const {rpc} = await instance(t);
  const discovery = await rpc(null,'server/discover');
  assert.deepEqual(discovery.capabilities.extensions[ns+'skills'],{});
  assert.equal(discovery.cacheScope,'private');
  assert.equal((await rpc(null,'tools/list')).tools.length,3);
  assert.equal((await rpc(null,'tools/list',{_meta:{}})).code,-32602);
  assert.equal((await rpc(null,'tools/list',{}, {'mcp-method':'tools/call'})).code,-32020);
  assert.equal((await rpc(null,'tools/call',{name:'list_mcps'})).resultType,'complete');
});

test('static manifests are private and rechecked on read, approval, restart and revocation', async t => {
  const f = await instance(t,true);
  const {profile,id,entry} = await f.publish();
  const {uri} = entry;
  assert.deepEqual((await f.rpc(null,'skills/list')).skills,[]);
  assert.equal((await f.rpc(null,'resources/read',{uri})).code,-32602);
  const other = await f.api('profiles',{id:'other',scope:'all'},201);
  assert.equal((await f.rpc(other,'skills/get',{uri})).code,-32602);
  assert.equal((await f.rpc(profile,'skills/get',{uri})).skill.frontmatter.metadata.kind,'test');
  assert.equal((await f.rpc(profile,'resources/list')).resources[0].uri,uri);
  assert.equal((await f.rpc(profile,'resources/read',{uri})).contents[0].text,markdown);
  const ref = entry.resources.find(r=>r.uri.endsWith('check.md'));
  assert.equal(ref.size,Buffer.byteLength('check 😀'));
  assert.equal(ref.digest,'sha256:'+createHash('sha256').update('check 😀').digest('hex'));
  assert.equal((await f.rpc(profile,'resources/read',{uri:uri.replace('SKILL.md','binary.bin')})).contents[0].blob,'/wB7');
  assert.equal((await f.rpc(profile,'resources/read',{uri:uri+'/%2e%2e/secret'})).code,-32602);
  assert.ok(!JSON.stringify(await f.api('backup')).includes(id));
  await f.restart();
  assert.equal((await f.rpc(profile,'skills/list')).skills[0].uri,uri);
  fs.writeFileSync(path.join(f.folder,'more.md'),'new');
  assert.equal((await f.rpc(profile,'resources/read',{uri})).code,-32602);
  fs.unlinkSync(path.join(f.folder,'more.md'));
  assert.deepEqual((await f.rpc(profile,'skills/list')).skills,[]);
  const {version} = await f.api('skills/'+id);
  await f.api('skills/'+id+'/approve',{version});
  assert.equal((await f.rpc(profile,'skills/list')).skills.length,1);
  await f.api('skills/'+id+'/revoke',{});
  assert.deepEqual((await f.rpc(profile,'skills/list')).skills,[]);
});

test('rejects symlinks, hidden files and unsafe YAML', async t => {
  const f = await instance(t,true);
  const refresh = async () => assert.deepEqual((await f.api('skills/refresh',{})).rejected,['review']);
  const link = path.join(f.folder,'escape');
  fs.symlinkSync(path.join(f.dir,'config.json'),link);
  await refresh();
  fs.unlinkSync(link);
  fs.writeFileSync(path.join(f.folder,'.env'),'test');
  await refresh();
  fs.unlinkSync(path.join(f.folder,'.env'));
  fs.writeFileSync(path.join(f.folder,'SKILL.md'),markdown.replace('name: review','name: &a review\nother: *a'));
  await refresh();
});

test('remote static Skills require both approvals and the source connection', async t => {
  const upstream = await instance(t,true);
  const {profile} = await upstream.publish();
  const f = await instance(t);
  const source = {id:'inner',enabled:true,transport:'http',url:upstream.app.url+'/mcp/reader',
    authMode:'bearer', bearerToken:profile.token};
  await f.api('servers',source,201);
  const {entry,profile:reader} = await f.publish('inner');
  const {uri} = entry;
  assert.equal((await f.rpc(reader,'resources/read',{uri})).contents[0].text,markdown);
  await f.api('profiles/reader',{toolGrants:{inner:[]}},200,'PUT');
  assert.equal((await f.rpc(reader,'resources/read',{uri})).contents[0].text,markdown);
  await f.api('profiles/reader',{servers:[]},200,'PUT');
  assert.deepEqual((await f.rpc(reader,'skills/list')).skills,[]);
  await f.api('profiles/reader',{servers:['inner']},200,'PUT');
  fs.writeFileSync(path.join(upstream.folder,'refs/check.md'),'tampered');
  assert.equal((await f.rpc(reader,'resources/read',{uri})).code,-32602);
});

test('official v2 client discovers and verifies the entry and its supporting files', async t => {
  const { Client, StreamableHTTPClientTransport } = await import('@modelcontextprotocol/client');
  const { SkillsClient } = await import('@modelcontextprotocol/client/ext/skills');
  const f = await instance(t,true);
  const {profile,entry} = await f.publish();
  const client = new Client({name:'skills-check',version:'1.0.0'}, {versionNegotiation:{mode:'auto'}});
  t.after(() => client.close());
  const transport = new StreamableHTTPClientTransport(new URL(f.app.url+'/mcp/reader'), {
    requestInit: {headers:{Authorization:'Bearer '+profile.token}}
  });
  await client.connect(transport);
  const reader = new SkillsClient(client);
  assert.equal(reader.supported,true);
  assert.equal((await client.listTools()).tools.length,3);
  const {skills} = await reader.list();
  assert.equal(skills[0].uri,entry.uri);
  const {skill} = await reader.get(entry.uri);
  assert.equal((await reader.read(skill)).verified,true);
  assert.equal((await reader.read(skill, 'refs/check.md')).text,'check 😀');
});

test('a direct profile independently controls Skill access and tool approvals', async t => {
  const f = await instance(t,true);
  const {profile,id,entry} = await f.publish();
  await f.api('demo',{},201);
  const demo = (await f.api('state')).servers[0];
  await f.api('servers/demo',{...demo,allowlist:['add']},200,'PUT');
  await f.api('profiles/reader',{servers:['demo'],toolMode:'direct'},200,'PUT');
  const tools = async () => (await f.rpc(profile,'tools/list')).tools.map(x=>x.name);
  const skills = async () => (await f.rpc(profile,'skills/list')).skills.map(x=>x.uri);
  assert.deepEqual(await tools(),['add']);
  assert.deepEqual(await skills(),[entry.uri]);
  const input = { name:'add', arguments:{a:2,b:3} };
  assert.equal((await f.rpc(profile,'tools/call',input)).structuredContent.sum,5);
  await f.api('servers/demo',{...demo,allowlist:[]},200,'PUT');
  assert.deepEqual(await tools(),[]);
  assert.deepEqual(await skills(),[entry.uri]);
  await f.api('servers/demo',{...demo,allowlist:['add']},200,'PUT');
  await f.api('skills/'+id+'/revoke',{});
  assert.deepEqual(await tools(),['add']);
  assert.deepEqual(await skills(),[]);
});
