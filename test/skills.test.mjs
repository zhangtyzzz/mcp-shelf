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
  await f.api('servers',{...demo,id:'other',allowlist:['add','echo']},201);
  await f.api('profiles/reader',{servers:['demo','other'],toolGrants:{other:['echo']}},200,'PUT');
  assert.deepEqual(await tools(),['demo__add','other__echo']);
  assert.equal((await f.rpc(profile,'tools/call',{...input,name:'demo__add'})).structuredContent.sum,5);
  assert.equal((await f.rpc(profile,'tools/call',{...input,name:'other__add'})).isError,true);
  assert.equal((await f.rpc(profile,'tools/call',{name:'other__echo',arguments:{text:'ok'}})).structuredContent.echo,'ok');
  for (const toolMode of ['gateway','direct']) {
    await f.api('profiles/reader',{toolMode},200,'PUT');
    assert.deepEqual(await skills(),[entry.uri]);
    assert.deepEqual(await tools(),toolMode === 'gateway' ? ['list_mcps','search_tool','call_tool'] : ['demo__add','other__echo']);
  }
  await f.api('profiles/reader',{servers:['demo']},200,'PUT');
  await f.api('servers/demo',{...demo,allowlist:[]},200,'PUT');
  assert.deepEqual(await tools(),[]);
  assert.deepEqual(await skills(),[entry.uri]);
  await f.api('servers/demo',{...demo,allowlist:['add']},200,'PUT');
  await f.api('skills/'+id+'/revoke',{});
  assert.deepEqual(await tools(),['add']);
  assert.deepEqual(await skills(),[]);
});

test('device snapshots need explicit approval, survive restart and stay out of exports', async t => {
  const f = await instance(t,true);
  const file = (path, data) => ({path, data:Buffer.from(data).toString('base64')});
  const main = file('SKILL.md',markdown);
  for (const path of ['../secret','a/.env','id_rsa','x/credentials.json','/file','a\\b']) {
    await f.api('skills/preview',{files:[main,file(path,'no')]},400);
  }
  await f.api('skills/preview',{files:[main,main]},400);
  await f.api('skills/preview',{files:[file('SKILL.md','no metadata')]},400);
  const input = {files:[main,file('refs/check.md','sample')]};
  const preview = await f.api('skills/preview',input);
  assert.equal(preview.markdown,markdown);
  assert.deepEqual((await f.api('skills')).skills,[]);
  await f.api('skills/import',{version:'wrong'},409);
  const {id} = await f.api('skills/import',preview,201);
  await f.api('skills/preview',input);
  await f.api('skills/import',preview,409);
  await f.restart();
  const {skills} = await f.api('skills/refresh',{});
  assert.equal(skills.length,2);
  assert.equal(skills.find(s=>s.imported).state,'pending');
  await f.api('profiles',{id:'unapproved',skillIds:[id]},400);
  await f.api('skills/'+id+'/approve',preview);
  const p = await f.api('profiles',{id:'reader',skillIds:[id]},201);
  const saved = path.join(f.dir,'oauth','_skill-'+id.slice(-24)+'.json');
  if (process.platform !== 'win32') assert.equal(fs.statSync(saved).mode & 0o777,0o600);
  assert.ok(!JSON.stringify(await f.api('backup')).includes(main.data));
  assert.ok(!fs.readFileSync(path.join(f.dir,'config.json'),'utf8').includes(main.data));
  await f.restart();
  assert.equal((await f.rpc(p,'skills/list')).skills.length,1);
  const uri = preview.entry.uri.replace('SKILL.md','refs/check.md');
  assert.equal((await f.rpc(p,'resources/read',{uri})).contents[0].text,'sample');
  await f.api('skills/'+id,undefined,409,'DELETE');
  await f.api('skills/'+id+'/revoke',{});
  await f.api('skills/'+id,undefined,200,'DELETE');
  assert.equal(fs.existsSync(saved),false);
  assert.equal((await f.rpc(p,'skills/list')).skills.length,0);
});

test('public links resolve only on GitHub, verify each blob and require selection when ambiguous', async t => {
  const {fromLink} = await import('../src/skill_links.mjs');
  const blob = path => ({path,type:'blob',mode:'100644',size:Buffer.byteLength(markdown),
    sha:createHash('sha1').update('blob '+Buffer.byteLength(markdown)+'\0').update(markdown).digest('hex')});
  const tree = [blob('skills/review/SKILL.md'),blob('skills/other/SKILL.md')];
  const calls = [];
  t.mock.method(globalThis,'fetch',async (url,options) => {
    calls.push(url);
    assert.equal(options.redirect,'error');
    return url.startsWith('https://api.github.com/') ? Response.json({tree}) : new Response(markdown);
  });
  const read = link => fromLink(link,()=>true,100000);
  for (const link of ['https://skills.sh/','https://localhost/foo/bar','http://github.com/a/b',
      'https://github.com@localhost/a/b','https://github.com/a/b?token=foo','https://example.org/SKILL.md']) {
    await assert.rejects(read(link));
  }
  assert.equal(calls.length,0);
  const {choices} = await read('https://github.com/example/library');
  assert.equal(choices.length,2);
  for (const link of ['https://www.skills.sh/example/library/review',choices[0].url,
      'https://github.com/example/library/blob/main/skills/review/SKILL.md',
      'https://raw.githubusercontent.com/example/library/main/skills/review/SKILL.md']) {
    const pkg = await read(link);
    assert.deepEqual(pkg.files,[{path:'SKILL.md',data:Buffer.from(markdown).toString('base64')}]);
    assert.match(calls.at(-1),/^https:\/\/raw\.githubusercontent\.com\/example\/library\/(main|HEAD)\/skills\/review\/SKILL.md$/);
  }
  tree[0].sha='changed';
  await assert.rejects(read(choices[0].url),/changed/);
  tree[0].mode='120000';
  await assert.rejects(read(choices[0].url),/Unsafe/);
});

test('a reviewed folder update preserves access and URI, rejects stale reviews and rolls back offline', async t => {
  const f = await instance(t);
  const file = (path,text) => ({path,data:Buffer.from(text).toString('base64')});
  const body = n => ({files:[file('SKILL.md',markdown),file('refs/check.md','start\n'+n+'\nend\n'),
    ...(n===0 ? [file('past.txt','old')] : [file('new.bin',[0,1,2])])]});
  const preview = n => f.api('skills/preview',body(n));
  const first = await preview(0);
  const {id} = await f.api('skills/import',first,201);
  const route = 'skills/'+id, apply = (r,status=200) => f.api(route+'/apply',{version:r.version,expected:r.update.expected},status);
  await f.api(route+'/approve',first);
  const p = await f.api('profiles',{id:'reader',skillIds:[id]},201);
  const other = await f.api('profiles',{id:'other',scope:'all'},201);
  const uri = first.entry.uri.replace('SKILL.md','refs/check.md');
  const read = async () => (await f.rpc(p,'resources/read',{uri})).contents[0].text;
  const candidate = await preview(1);
  assert.deepEqual(candidate.update.files.map(x=>x.status),['added','removed','modified']);
  assert.equal(candidate.update.files[0].kind,'binary');
  assert.deepEqual(candidate.update.files[2].diff,{start:2,lines:['-0\n','+1\n']});
  assert.deepEqual(candidate.update.profiles,['reader']);
  assert.equal(await read(),'start\n0\nend\n');
  await f.api('profiles',{id:'reader2',skillIds:[id]},201);
  await apply(candidate,409);
  const next = await preview(1);
  const competing = await preview(2);
  await apply(next);
  await apply(competing,409);
  assert.equal(await read(),'start\n1\nend\n');
  assert.equal((await f.rpc(other,'skills/list')).skills.length,0);
  await f.restart();
  assert.equal(await read(),'start\n1\nend\n');
  const skill = (await f.api('skills')).skills[0];
  assert.deepEqual(skill.history,[first.version]);
  const rollback = await f.api('skills/preview',{id,target:first.version});
  await apply(rollback);
  assert.equal(await read(),'start\n0\nend\n');
  for (let n=2; n<=5; n++) await apply(await preview(n));
  assert.equal((await f.api('skills')).skills[0].history.length,3);
  await f.api('skills/preview',{id,target:first.version},409);
  const stale = await preview(6);
  await f.api(route+'/revoke',{});
  await apply(stale,409);
  await apply(await preview(6));
  assert.equal((await f.api('skills')).skills[0].state,'pending');
  await f.api(route,undefined,200,'DELETE');
  await f.restart();
  assert.equal((await f.api('skills')).skills.length,0);
  assert.equal(fs.readdirSync(path.join(f.dir,'oauth')).filter(x=>x.startsWith('_skill-')).length,0);
});

test('link checks group by repository, compare only the Skill subtree and never publish unreviewed bytes', async t => {
  const f = await instance(t);
  const actual = globalThis.fetch;
  const files = {'skills/review/SKILL.md':markdown,'skills/review/ref.txt':'one',
    'skills/other/SKILL.md':markdown.replace('name: review','name: other')};
  let trees=0, downloads=0, offline=false;
  t.mock.method(globalThis,'fetch',async (url,options) => {
    if (String(url).startsWith('https://api.github.com/')) {
      trees++;
      if (offline) return new Response('',{status:429});
      return Response.json({tree:Object.entries(files).map(([path,text])=>({
        path,type:'blob',mode:'100644',size:Buffer.byteLength(text),
        sha:createHash('sha1').update('blob '+Buffer.byteLength(text)+'\0').update(text).digest('hex')
      }))});
    }
    if (String(url).startsWith('https://raw.githubusercontent.com/')) {
      downloads++;
      return new Response(files[url.split('/HEAD/')[1]]);
    }
    return actual(url,options);
  });
  const imported = [];
  for (const name of ['review','other']) {
    const preview = await f.api('skills/preview',{link:'https://skills.sh/org/repo/'+name});
    const {id} = await f.api('skills/import',preview,201);
    await f.api('skills/'+id+'/approve',{version:preview.version});
    imported.push(id);
  }
  const [id,other] = imported;
  const p = await f.api('profiles',{id:'reader',skillIds:[id]},201);
  const uri = (await f.rpc(p,'skills/list')).skills[0].uri.replace('SKILL.md','ref.txt');
  const read = async () => (await f.rpc(p,'resources/read',{uri})).contents[0].text;
  trees=downloads=0;
  files['skills/review/ref.txt']='two';
  files['README.md']='unrelated';
  const result = await f.api('skills/check',{});
  assert.deepEqual(Object.fromEntries(result.results.map(x=>[x.id,x.status])),{[id]:'available',[other]:'current'});
  assert.equal(trees,1);
  assert.equal(downloads,0);
  assert.equal(await read(),'one');
  const draft = await f.api('skills/preview',{id});
  files['skills/review/ref.txt']='three';
  await f.api('skills/'+id+'/apply',{version:draft.version,expected:draft.update.expected});
  assert.equal(await read(),'two');
  offline=true;
  assert.equal((await f.api('skills/'+id+'/check',{})).results[0].status,'failed');
  await f.api('skills/schedule',{enabled:false});
  await f.restart();
  assert.equal((await f.api('state')).skillAutoCheck,false);
  assert.equal(await read(),'two');
  assert.equal((await f.api('skills')).skills.find(x=>x.id===id).check.status,'failed');
});

test('a failed publish or damaged history cannot replace a working package', async t => {
  const f = await instance(t);
  const preview = text => f.api('skills/preview',{files:[{path:'SKILL.md',data:Buffer.from(markdown+text).toString('base64')}]});
  const a = await preview('one');
  const {id} = await f.api('skills/import',{version:a.version},201);
  await f.api('skills/'+id+'/approve',{version:a.version});
  const p = await f.api('profiles',{id:'protected',skillIds:[id]},201);
  const read = async () => (await f.rpc(p,'resources/read',{uri:a.entry.uri})).contents[0].text;
  const b = await preview('two');
  const apply = status => f.api('skills/'+id+'/apply',{version:b.version,expected:b.update.expected},status);
  const save = f.app.config.save;
  f.app.config.save = () => {throw Error('write unavailable')};
  try { await apply(500); } finally {f.app.config.save=save;}
  assert.equal(await read(),markdown+'one');
  await f.restart();
  assert.equal(await read(),markdown+'one');
  await preview('two');
  await apply(200);
  const logs = (await f.api('logs')).logs;
  assert.ok(logs.some(x=>x.source==='admin' && x.action==='skills/update'));
  assert.ok(!JSON.stringify(logs).includes(markdown));
  const original = path.join(f.dir,'oauth','_skill-'+id.slice(-24)+'-'+a.version+'.json');
  fs.writeFileSync(original,JSON.stringify({files:[{path:'SKILL.md',data:Buffer.from(markdown+'edited').toString('base64')}]}));
  await f.api('skills/preview',{id,target:a.version},409);
  assert.equal(await read(),markdown+'two');
});
