import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { chromium } from 'playwright-core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { launch, httpClient } from '../src/main.mjs';
import { APP_VERSION, profile as parseProfile } from '../src/config.mjs';

function detectBrowser() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome'
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

// Measure the common controls themselves. A clipped panel can hide an overflowing
// row even when document.scrollWidth looks correct.
async function checkListLayout(browser, url) {
  const page = await browser.newPage();
  const long = 'upstream'.repeat(12);
  await page.route('**/api/state*', async route => {
    const response = await route.fetch();
    const state = await response.json();
    const demo = state.servers[0];
    state.startupDiscoveryPending = false;
    state.servers = [
      { ...demo, label: 'Short' },
      { ...demo, id: 'research', description: 'A long upstream description. '.repeat(12) },
      { ...demo, id: 'signed-in', authMode: 'oauth', oauthStatus: 'connected' },
      { ...demo, id: 'signed-out', authMode: 'oauth', oauthStatus: 'required', label: long, status: 'stale', error: long },
      { ...demo, id: 'off', enabled: false, status: 'disabled' }
    ];
    state.skills = ['review', long, 'writer'].map((name, i) => ({
      id: name, name, profiles: [], link: 'https://github.com/example/skills', imported: true,
      state: i === 2 ? 'pending' : 'approved', check: { status: i ? 'available' : 'current', at: new Date() }
    }));
    await route.fulfill({ response, json: state });
  });
  await page.route('**/api/logs', route => route.fulfill({ json: {
    logs: ['ok', 'upstream_error'].map((status, i) => ({
      id: i, status, action: 'call_tool', source: 'agent', at: new Date(),
      durationMs: i ? 60500 : 1, target: i ? long : 'demo/echo', detail: i ? long : ''
    }))
  }}));
  await page.goto(url);
  for (const locale of ['en', 'zh-CN']) {
    await page.locator('#lang-select').selectOption(locale);
    for (const [view, row, controls, count] of [
      ['sources', '.source-row', '[data-key^="edit:"], [data-key^="toggle:"]', 5],
      ['skills', '.skill-row-head', '[data-key^="inspect-"], [aria-expanded]', 3],
      ['logs', '.log-row-head', '.log-meta > *', 2]
    ]) {
      await page.locator('[data-view="' + view + '"]').click();
      await page.locator(row).first().waitFor();
      for (const width of [1480, 1060, 1000, 850, 611, 390, 320]) {
        await page.setViewportSize({ width, height: 880 });
        const context = [view, locale, width].join(' ');
        const rows = await page.locator(row).evaluateAll((nodes, controls) => nodes.map(node => {
          const rect = el => el.getBoundingClientRect();
          const buttons = [...node.querySelectorAll(controls)];
          const refresh = node.querySelector('[data-key^="refresh:"]');
          const group = refresh ? [refresh, ...buttons] : buttons;
          return {
            columns: buttons.map(el => rect(el).x),
            centers: group.map(el => rect(el).y + rect(el).height / 2),
            refresh: refresh ? rect(refresh).x : null,
            overflow: [node, ...node.querySelectorAll('*')]
              .filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
              .map(el => [el.className || el.tagName, el.scrollWidth, el.clientWidth])
          };
        }), controls);
        assert.equal(rows.length, count, context);
        const fetches = rows.map(r => r.refresh).filter(x => x !== null);
        if (view === 'sources') {
          assert.equal(fetches.length, 4, context);
          assert.equal(new Set(fetches).size, 1, context);
        }
        for (const result of rows) {
          assert.deepEqual(result.overflow, [], context);
          assert.equal(result.columns.length, view === 'logs' ? 3 : 2, context);
          assert.deepEqual(result.columns, rows[0].columns, context);
          assert.ok(Math.max(...result.centers) - Math.min(...result.centers) < 1, context);
        }
      }
    }
  }
  await page.close();
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-ui-'));
const skillsRoot = path.join(dir, 'fixtures');
fs.mkdirSync(path.join(skillsRoot, 'review'), { recursive: true });
fs.writeFileSync(path.join(skillsRoot, 'review', 'SKILL.md'), '---\nname: review\ndescription: Review documentation\n---\nReview.');
const app = await launch({ dir, port: 0, demo: true, skillsRoot });
const c = new Client({ name: 'ui-test', version: '1' });
let browser;
let oauthApp;

try {
  browser = await chromium.launch({ headless: true, executablePath: detectBrowser() });
  await checkListLayout(browser, app.url);
  const p = await browser.newPage({ viewport: { width: 1360, height: 880 } });
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));

  // Default locale is English
  const summary = p.waitForResponse(app.url + '/api/state?tools=names');
  await p.goto(app.url);
  await p.getByRole('heading', { name: 'Connections', exact: true }).waitFor();
  assert.equal((await (await summary).json()).toolNamesOnly, true);
  assert.equal(await p.title(), 'MCP Shelf · Tools & Skills');
  assert.equal(await p.locator('#mode-label').textContent(), 'Local instance');
  // Footer version comes from /api/state, not a hard-coded HTML badge.
  assert.equal(await p.locator('#app-version').textContent(), 'v' + APP_VERSION);
  assert.equal(await p.locator('nav').getAttribute('aria-label'), 'Workspace navigation');

  // Verify live i18n switching (en -> zh-CN -> en)
  await p.locator('#lang-select').selectOption('zh-CN');
  await p.getByRole('heading', { name: '连接管理', exact: true }).waitFor();
  assert.equal(await p.title(), 'MCP Shelf · 工具与技能');
  assert.equal(await p.locator('nav').getAttribute('aria-label'), '工作区导航');
  assert.equal(await p.locator('#lang-select').getAttribute('aria-label'), '界面语言');
  await p.locator('#lang-select').selectOption('en');
  await p.getByRole('heading', { name: 'Connections', exact: true }).waitFor();

  await p.getByText('Connected', { exact: true }).waitFor();

  let showCached = true;
  const summaryRoute = url => url.pathname === '/api/state' && url.searchParams.get('tools') === 'names';
  const cachedState = async route => {
    if (!showCached) return route.continue();
    const response = await route.fetch();
    const state = await response.json();
    state.servers.find(server => server.id === 'demo').status = 'stale';
    await route.fulfill({ response, json: state });
  };
  await p.route(summaryRoute, cachedState);
  await p.reload();
  await p.getByText('Cached tools · retry on access', { exact: true }).waitFor();
  showCached = false;
  await p.getByRole('button', { name: /Connections/ }).click();
  await p.getByText('Connected', { exact: true }).waitFor();
  await p.unroute(summaryRoute, cachedState);

  // The first Tools visit replaces the summary with the complete catalog.
  const full = p.waitForResponse(app.url + '/api/state');
  await p.getByRole('button', { name: /Tool Catalog/ }).click();
  await p.getByRole('heading', { name: 'demo/echo', exact: true }).waitFor();
  const fullState = await (await full).json();
  assert.equal(fullState.toolNamesOnly, undefined);
  assert.ok(fullState.servers.find(server => server.id === 'demo').tools.some(tool => tool.inputSchema));

  // Simulate viewing the catalog while startup discovery is still completing.
  let showPending = true;
  let echoDiscovered = false;
  const startingState = async route => {
    if (!showPending) return route.continue();
    const response = await route.fetch();
    const state = await response.json();
    state.startupDiscoveryPending = true;
    state.servers = state.servers.map(server => ({
      ...server,
      tools: server.tools.filter(tool => echoDiscovered && tool.tool_id === 'demo/echo')
    }));
    await route.fulfill({ response, json: state });
  };
  await p.route('**/api/state', startingState);
  await p.goto(app.url + '/?startup-test#tools');
  await p.getByRole('status').getByText('Reading approved tools from upstream connections…').waitFor();
  await p.getByRole('checkbox', { name: 'Approved only' }).check();
  await p.getByRole('searchbox', { name: 'Search tools' }).fill('echo');
  echoDiscovered = true;
  await p.getByRole('heading', { name: 'demo/echo', exact: true }).waitFor();
  assert.ok(await p.getByText('Reading approved tools from upstream connections…', { exact: true }).isVisible());
  assert.equal(await p.locator('.tool').count(), 1);
  assert.equal(await p.getByRole('searchbox', { name: 'Search tools' }).inputValue(), 'echo');
  await p.getByRole('searchbox', { name: 'Search tools' }).fill('');
  showPending = false;
  await p.getByRole('heading', { name: 'demo/add', exact: true }).waitFor();
  await p.getByRole('checkbox', { name: 'Approved only' }).uncheck();
  await p.unroute('**/api/state', startingState);

  // Tools view: edit description (details stays open across save), search, and playground test
  await p.getByRole('button', { name: /Tool Catalog/ }).click();
  const echo = p.locator('.tool').filter({ has: p.getByRole('heading', { name: 'demo/echo', exact: true }) });
  await echo.getByText('Allowed', { exact: true }).waitFor();
  await echo.getByText('Schema & Playground', { exact: true }).click();
  // Unsaved override drafts survive the re-render triggered by Revoke/Allow, and focus
  // returns to the logically same toggle button.
  const echoDesc = echo.getByRole('textbox', { name: 'Override description for demo/echo' });
  await echoDesc.fill('Unsaved draft text');
  await echo.getByRole('button', { name: 'Revoke', exact: true }).click();
  await echo.getByText('Blocked', { exact: true }).waitFor();
  assert.equal(await echoDesc.inputValue(), 'Unsaved draft text');
  assert.equal(await p.evaluate(() => document.activeElement?.dataset.key), 'allow:demo/echo');
  await echo.getByRole('button', { name: 'Allow', exact: true }).click();
  await echo.getByText('Allowed', { exact: true }).waitFor();
  assert.equal(await echoDesc.inputValue(), 'Unsaved draft text');
  await echo.getByRole('textbox', { name: 'Override description for demo/echo' }).fill('Echo <img src=x onerror=alert(1)>');
  await echo.getByRole('button', { name: 'Save Description', exact: true }).click();
  await echo.getByText('Echo <img src=x onerror=alert(1)>', { exact: true }).waitFor();
  assert.equal(await echo.locator('img').count(), 0);

  await p.getByRole('searchbox', { name: 'Search tools' }).fill('Echo');
  assert.equal(await p.locator('.tool').count(), 1);
  // Details remains open after save/filter
  await echo
    .getByRole('textbox', { name: 'Override description for demo/echo' })
    .fill('Echo a given string for end-to-end verification.');
  await echo.getByRole('button', { name: 'Save Description', exact: true }).click();
  await echo.getByText('Echo a given string for end-to-end verification.', { exact: true }).waitFor();

  // Playground test call
  await echo.getByRole('textbox', { name: 'JSON arguments for demo/echo' }).fill('{"text":"UI Playground"}');
  await echo.getByRole('button', { name: 'Run Tool', exact: true }).click();
  await echo.getByText('Succeeded', { exact: true }).waitFor();
  await echo.getByText('UI Playground').waitFor();

  await p.getByRole('searchbox', { name: 'Search tools' }).fill('');
  if (process.env.SHELF_SHOT) await p.screenshot({ path: process.env.SHELF_SHOT, fullPage: true });

  // Meta-tool descriptions
  await p.getByRole('button', { name: /Meta-Tools/ }).click();
  await p.getByRole('textbox', { name: 'search_tool', exact: true }).fill('Custom search description');
  await p.getByRole('button', { name: 'Save Descriptions' }).click();
  await p.getByText('Meta-tool descriptions saved', { exact: true }).waitFor();

  // Live MCP client verification
  await c.connect(httpClient(app.url + '/mcp', { Authorization: 'Bearer ' + app.config.get().token }));
  const listedTools = await c.listTools();
  assert.ok(listedTools.tools[1].description.startsWith('Custom search description'));
  assert.match(listedTools.tools[1].description, /Connected MCP servers:\n- demo \(2 tools\):/);
  assert.deepEqual(
    (await c.callTool({ name: 'call_tool', arguments: { tool_id: 'demo/echo', arguments: { text: 'UI → MCP' } } }))
      .structuredContent,
    { echo: 'UI → MCP' }
  );

  // Activity logs: Replay only for exact (non-lossy) argument previews, and open payload
  // panels stay open across auto-refresh.
  const fakeLog = (id, detail, argsPreview, argsLossy) => ({
    id, at: new Date().toISOString(), source: 'agent', action: 'call_tool', target: 'demo/echo',
    status: 'ok', durationMs: 1, detail, argsPreview, argsLossy, resultPreview: '{"ok":true}'
  });
  const fakeLogs = [
    fakeLog(9002, 'lossy-entry', '{"token":"[redacted]"}', true),
    fakeLog(9001, 'exact-entry', '{"text":"replay me"}', false)
  ];
  const fakeLogsRoute = async route => {
    if (route.request().method() !== 'GET') return route.continue();
    await route.fulfill({ json: { logs: [...fakeLogs] } });
  };
  await p.route('**/api/logs', fakeLogsRoute);
  await p.getByRole('button', { name: /Activity/ }).click();
  const lossyRow = p.locator('.log-row').filter({ hasText: 'lossy-entry' });
  const exactRow = p.locator('.log-row').filter({ hasText: 'exact-entry' });
  await lossyRow.getByText('Inspect payload', { exact: true }).click();
  await lossyRow.getByText('Arguments were redacted or truncated; replay unavailable.', { exact: true }).waitFor();
  assert.equal(await lossyRow.getByRole('button', { name: 'Open in Playground' }).count(), 0);
  await exactRow.getByText('Inspect payload', { exact: true }).click();
  await exactRow.getByRole('button', { name: 'Open in Playground', exact: true }).waitFor();
  await p.getByRole('checkbox', { name: 'Auto-refresh (3s)' }).check();
  fakeLogs.unshift(fakeLog(9003, 'newer-entry', '{"text":"later"}', false));
  await p.locator('.log-row').filter({ hasText: 'newer-entry' }).waitFor({ timeout: 8000 });
  assert.equal(await lossyRow.locator('details').evaluate(d => d.open), true);
  assert.equal(await exactRow.locator('details').evaluate(d => d.open), true);
  assert.equal(await p.getByText('3 / 3 entries', { exact: true }).count(), 1);
  await p.getByRole('checkbox', { name: 'Auto-refresh (3s)' }).uncheck();
  await exactRow.getByRole('button', { name: 'Open in Playground', exact: true }).click();
  await p.getByRole('textbox', { name: 'JSON arguments for demo/echo' }).waitFor();
  assert.equal(await p.getByRole('textbox', { name: 'JSON arguments for demo/echo' }).inputValue(), '{"text":"replay me"}');
  await p.unroute('**/api/logs', fakeLogsRoute);
  await p.getByRole('searchbox', { name: 'Search tools' }).fill('');

  // Activity logs view
  await p.getByRole('button', { name: /Activity/ }).click();
  await p.getByRole('heading', { name: 'Activity Log', exact: true }).waitFor();
  assert.ok((await p.locator('.log-row').count()) >= 2);
  await p.getByRole('button', { name: 'Clear', exact: true }).click();
  await p.getByText('No activity yet', { exact: true }).waitFor();

  await p.locator('[data-view="skills"]').click();
  const checkSkillsLayout = async () => {
    const panels = await p.locator('.skill-stack > .panel').evaluateAll(elements =>
      elements.map(el => el.getBoundingClientRect().toJSON()));
    assert.equal(panels.length, 2);
    assert.ok(panels[1].top - panels[0].bottom >= 16);
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  };
  await p.getByRole('button', {name:'Preview',exact:true}).waitFor();
  await checkSkillsLayout();
  await p.setViewportSize({width:320,height:850});
  await checkSkillsLayout();
  await p.setViewportSize({width:390,height:850});
  await p.locator('#lang-select').selectOption('zh-CN');
  await p.getByRole('button', {name:'本机导入'}).click();
  await checkSkillsLayout();
  // Chromium headless shell cannot open an OS directory picker. Supply its FileList.
  await p.locator('input[webkitdirectory]').evaluate((input, markdown) => {
    const transfer = new DataTransfer();
    for (const [name, text] of [['SKILL.md',markdown],['refs/guide.md','Example']]) {
      const file = new File([text], name.split('/').pop());
      Object.defineProperty(file, 'webkitRelativePath', {value:'review/'+name});
      transfer.items.add(file);
    }
    input.files = transfer.files;
    input.dispatchEvent(new Event('change'));
  }, fs.readFileSync(path.join(skillsRoot,'review','SKILL.md'),'utf8'));
  await p.getByText(/refs\/guide.md/).waitFor();
  await p.getByRole('button', {name:'上传并预览'}).click();
  await p.getByRole('button', {name:'加入技能目录'}).waitFor();
  assert.doesNotMatch(await p.locator('.skill-preview').innerText(), /\bnull\b/);
  await p.getByRole('button', {name:'加入技能目录'}).click();
  await p.locator('.skill-row-head').getByText('待授权',{exact:true}).waitFor();
  await checkSkillsLayout();
  await p.locator('.skill-row-head').getByRole('button',{name:'授权',exact:true}).waitFor();
  await p.locator('.skill-row-head').getByRole('button',{name:'详情'}).click();
  await p.locator('.skill-review summary').filter({hasText:'SKILL.md'}).waitFor();
  assert.equal(await p.locator('.skill-review pre:visible').count(), 0);
  await p.locator('#lang-select').selectOption('en');
  await p.getByRole('button',{name:'From device'}).click();
  await p.locator('input[accept=".md"]').setInputFiles({
    name:'SKILL.md',mimeType:'text/markdown',buffer:Buffer.from('---\nname: review\ndescription: Review documentation\n---\nRevised instructions.')
  });
  await p.getByRole('button',{name:'Upload for preview'}).click();
  await p.locator('.change-code').getByText(/Revised instructions/).waitFor();
  await p.getByRole('button',{name:'Save for review'}).click();
  await p.locator('.skill-diff').waitFor({state:'hidden'});
  const manageSkill = p.locator('.skill-stack').getByRole('button',{name:'Manage',exact:true});
  await manageSkill.click();
  await p.getByRole('button',{name:'History',exact:true}).click();
  await p.getByRole('button',{name:'Compare before rollback'}).click();
  await checkSkillsLayout();
  await p.getByRole('button',{name:'Restore for review'}).click();
  await p.locator('.skill-diff').waitFor({state:'hidden'});
  await manageSkill.click();
  p.once('dialog', dialog => dialog.accept());
  await p.locator('.skill-stack').getByRole('button', {name:'Remove',exact:true}).click();
  await p.locator('.skill-empty').waitFor();
  await p.setViewportSize({width:1360,height:880});
  await p.getByRole('button', {name:'Discover', exact:true}).click();
  await p.getByRole('button', {name:'Discover Skills'}).click();
  const approveSkill = p.locator('.skill-row-head').getByRole('button', {name:'Approve',exact:true});
  await approveSkill.waitFor();
  assert.equal(await p.locator('.skill-review pre').count(), 0);
  await approveSkill.click();
  await p.locator('.skill-row-head').getByText('approved', {exact:true}).waitFor();
  assert.equal(await approveSkill.count(), 0);
  await p.locator('.skill-row-head').getByRole('button', {name:'Details'}).click();
  const manifest = p.locator('.skill-review').getByText('Manifest (JSON)');
  await manifest.waitFor();
  assert.equal(await p.locator('.skill-review pre:visible').count(), 0);
  await manifest.click();
  await p.getByText(/sha256:/).waitFor();

  // Generic endpoint and explicit profile scope
  await p.getByRole('button', { name: /Connect Agents/ }).click();
  await p.getByRole('heading', { name: 'Streamable HTTP', exact: true }).waitFor();
  await p.getByText(app.url + '/mcp', { exact: true }).waitFor();
  await p.getByRole('button', { name: 'Copy URL', exact: true }).waitFor();
  await p.getByRole('button', { name: 'Show & Copy MCP Token', exact: true }).waitFor();
  assert.equal(await p.getByRole('tablist').count(), 0);
  await p.getByRole('button', { name: '+ New Profile' }).click();
  const pd = p.getByRole('dialog');
  await pd.getByLabel('Profile ID').fill('vps-demo');
  await pd.getByLabel('Display Name').fill('VPS Demo');
  await pd.getByLabel('review (Server directory)').check();
  assert.equal(await pd.getByLabel('Connection Access').inputValue(), 'selected');
  await pd.getByLabel('Connection Access').selectOption('all');
  await pd.getByLabel('Local Demo (demo)', {exact:true}).waitFor({ state: 'hidden' });
  await pd.getByRole('button', { name: 'Save Profile' }).click();
  const profile = p.locator('article').filter({ hasText: 'VPS Demo' });
  await profile.getByText(/All enabled connections/).waitFor();
  await profile.getByRole('button', { name: 'Edit', exact: true }).click();
  assert.equal(await pd.getByLabel('review (Server directory)').isChecked(), true);
  await pd.getByLabel('Connection Access').selectOption('selected');
  await pd.getByLabel('Local Demo (demo)', {exact:true}).waitFor();
  await pd.getByRole('button', { name: 'Save Profile' }).click();
  await profile.getByText(/No connection access/).waitFor();
  await profile.getByRole('button', { name: 'Edit', exact: true }).click();
  await pd.getByLabel('Tool exposure').selectOption('direct');
  const saveProfile = pd.getByRole('button', {name:'Save Profile'});
  const demoBox = pd.getByLabel('Local Demo (demo)', {exact:true});
  assert.equal(await demoBox.isChecked(), false);
  assert.equal(await saveProfile.isEnabled(), true);
  await demoBox.check();
  const preview = pd.locator('#direct-preview');
  assert.match(await preview.textContent(), /Tools · 2/);
  await pd.locator('.grant-row summary').click();
  const rule = pd.getByRole('combobox', { name: 'Tool permissions for demo' });
  assert.equal(await rule.inputValue(), 'inherit');
  await rule.selectOption('custom');
  assert.match(await preview.textContent(), /Tools · 0/);
  await pd.getByRole('searchbox', { name: 'Filter tools by name' }).fill('ech');
  assert.equal(await pd.getByLabel('add', { exact: true }).isVisible(), false);
  await pd.getByRole('button', { name: 'Select visible tools' }).click();
  assert.equal(await pd.getByLabel('add', { exact: true }).isChecked(), false);
  await pd.getByRole('button', { name: 'Clear visible tools' }).click();
  await pd.getByLabel('echo', { exact: true }).check();
  assert.match(await preview.textContent(), /Tools · 1.*1 not exposed.*echo/);
  await pd.getByLabel('Tool exposure').selectOption('gateway');
  assert.equal(await demoBox.isChecked(), true);
  await pd.getByLabel('Tool exposure').selectOption('direct');
  assert.equal(await demoBox.isChecked(), true);
  assert.equal(await pd.getByLabel('echo', { exact: true }).isChecked(), true);
  await rule.selectOption('none');
  assert.match(await preview.textContent(), /Tools · 0/);
  assert.equal(await pd.getByLabel('review (Server directory)').isChecked(), true);
  await rule.selectOption('custom');
  await p.setViewportSize({ width: 390, height: 844 });
  assert.ok(await pd.locator('.form-inner').evaluate(el => el.scrollWidth <= el.clientWidth));
  await p.setViewportSize({ width: 1360, height: 880 });
  await pd.getByRole('button', { name: 'Save Profile' }).click();
  await profile.getByText('Direct', { exact: true }).waitFor();
  await profile.locator('summary').click();
  await profile.getByText('demo · echo').waitFor();
  const more = profile.getByRole('button', { name: 'More actions for VPS Demo' });
  const rotate = profile.getByRole('button', { name: 'Rotate', exact: true });
  assert.equal(await rotate.isVisible(), false);
  await more.click();
  await rotate.press('Escape');
  assert.equal(await rotate.isVisible(), false);
  await profile.getByRole('button', { name: 'Show & Copy Token' }).click();
  await profile.locator('pre').waitFor();
  await profile.getByRole('button', { name: 'Close' }).click();
  assert.equal(await profile.locator('pre').count(), 0);
  assert.deepEqual(app.config.get().profiles.find(x => x.id === 'vps-demo').toolGrants.demo, ['echo']);

  await p.setViewportSize({ width: 390, height: 844 });
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  // Save and reopen a real multi-connection profile with pinned tools and a Skill.
  const original = app.config.get();
  const second = { ...original.servers.find(s => s.id === 'demo'), id:'second', label:'Second' };
  const draft = { ...original.profiles.find(x => x.id === 'vps-demo'), servers:['second','demo'],
    toolMode:'gateway', toolGrants:{ demo:['echo'], second:['add'] } };
  app.config.save({ ...original, servers:[...original.servers,second], profiles:[draft] });
  await app.catalog.refresh(second, true);
  for (const toolMode of ['direct','gateway']) {
    await p.reload();
    await profile.getByRole('button', { name: 'Edit', exact: true }).click();
    await pd.getByLabel('Tool exposure').selectOption(toolMode);
    assert.equal(await pd.locator('input[name=srv]:checked').count(),2);
    assert.equal(await pd.getByLabel('review (Server directory)').isChecked(),true);
    if (toolMode === 'direct') assert.match(await preview.textContent(), /Tools · 2.*demo__echo · second__add/);
    assert.ok(await pd.locator('.form-inner').evaluate(el => el.scrollWidth <= el.clientWidth));
    await saveProfile.click();
    await pd.waitFor({state:'hidden'});
    assert.deepEqual(app.config.get().profiles[0],{...draft,toolMode});
  }
  app.config.save(original);

  const longProfiles = async route => {
    const response = await route.fetch();
    const json = await response.json();
    const demo = json.servers[0];
    json.servers = [demo, {...demo, label:'Second', id:'second',
      directPreview:demo.directPreview.map(t => ({...t, qualifiedName:'second__'+t.name}))}];
    json.profiles = ['Research', 'Shared', 'Engineering'].map((label, i) => ({
      ...json.profiles[0], label, id: label.toLowerCase(), toolMode: 'gateway',
      description: i === 1 ? 'Read-only web research, technical documentation and scientific literature discovery and citation lookup.' : 'Shared research tools',
      servers: i === 2 ? [demo.id, 'second'] : Array.from({ length: i === 1 ? 8 : 16 }, (_, n) => 'research-connection-' + n),
      toolGrants: {}, skillIds: []
    }));
    await route.fulfill({response, json});
  };
  await p.route('**/api/state*', longProfiles);
  await p.reload();
  await p.locator('.profile-row').first().waitFor();
  await p.locator('.profile-row').last().getByRole('button',{name:'Edit',exact:true}).click();
  await pd.getByLabel('Tool exposure').selectOption('direct');
  assert.equal(await saveProfile.isEnabled(), true);
  assert.equal(await pd.locator('.grant-row:visible').count(), 2);
  assert.match(await preview.textContent(), /Tools · 4.*demo__echo.*second__echo/);
  await pd.getByLabel('Tool exposure').selectOption('gateway');
  assert.equal(await pd.locator('input[name=srv]:checked').count(), 2);
  await pd.getByLabel('Connection Access').selectOption('all');
  await pd.getByLabel('Tool exposure').selectOption('direct');
  assert.equal(await pd.getByLabel('Connection Access').inputValue(), 'all');
  assert.match(await preview.textContent(), /Tools · 4.*demo__echo.*second__echo/);
  await pd.getByLabel('Tool exposure').selectOption('gateway');
  assert.equal(await pd.getByLabel('Connection Access').inputValue(), 'all');
  await pd.getByRole('button',{name:'Cancel'}).click();
  for (const width of [1280, 850, 390, 320]) {
    await p.setViewportSize({width, height: 850});
    const offsets = await p.locator('.profile-row > .actions').evaluateAll(rows =>
      rows.map(row => Array.from(row.querySelectorAll('button'), el => el.getBoundingClientRect().left)));
    assert.equal(offsets.length, 3);
    assert.deepEqual(offsets[0], offsets[1]);
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  }
  await p.locator('.profile-row summary').first().click();
  await p.getByText(/research-connection-15/).first().waitFor();
  await p.unroute('**/api/state*', longProfiles);
  await p.reload();
  await profile.waitFor();

  // Curated Templates dialog (Exa Search)
  await p.getByRole('button', { name: /Connections/ }).click();
  await p.getByRole('button', { name: 'Templates', exact: true }).click();
  const td = p.getByRole('dialog');
  await td.getByText('Exa Search (Free)', { exact: true }).waitFor();
  await td.getByRole('button', { name: 'Cancel', exact: true }).click();
  await p.getByRole('button', { name: /Add Connection/ }).click();
  const d = p.getByRole('dialog');
  await d.getByLabel('Connection ID').fill('sleeping-http');
  await d.getByLabel('Display Name').fill('Test Server');
  await d.getByLabel('Transport').selectOption('http');
  const queryUrl = 'http://127.0.0.1:9/mcp?bouquet=ptc';
  await d.getByLabel('Streamable HTTP URL').fill(queryUrl);
  await d.getByText('Use public query options only. Set credentials under Authentication.').waitFor();
  await d.getByLabel('Authentication').selectOption({ label: 'Bearer token' });
  const tokenField = d.getByLabel('Bearer token', { exact: true });
  await d.getByText(/\$\{MY_MCP_TOKEN\}/).waitFor();
  assert.equal(await tokenField.getAttribute('type'), 'password');
  const token = 'ui-fixture-bearer-token';
  await tokenField.fill(token);
  const customHeader = 'ui-fixture-api-key';
  await d.getByText('Custom headers', { exact: true }).click();
  await d.getByRole('button', { name: 'Add header', exact: true }).click();
  await d.getByLabel('Header name').fill('X-API-Key');
  await d.getByLabel('Tool call timeout (seconds)').fill('120');
  await d.getByLabel('Enable connection').uncheck();
  await d.getByRole('button', { name: 'Save Connection' }).click();
  await p.getByText('Test Server', { exact: true }).waitFor();
  assert.equal(await p.getByText('Disabled', { exact: true }).count(), 1);
  const httpRow = p.locator('.row').filter({ has: p.getByRole('heading', { name: 'Test Server', exact: true }) });
  await httpRow.getByRole('button', { name: 'Edit', exact: true }).click();
  assert.equal(await d.getByLabel('Header value').evaluate(input => document.activeElement === input), true);
  await d.getByLabel('Header value').fill(customHeader);
  await d.getByRole('button', { name: 'Save Connection' }).click();
  await d.waitFor({ state: 'hidden' });
  await httpRow.getByRole('button', { name: 'Edit', exact: true }).click();
  assert.equal(await tokenField.inputValue(), '');
  assert.equal(await d.getByLabel('Header name').inputValue(), 'x-api-key');
  assert.equal(await d.getByLabel('Header value').getAttribute('type'), 'password');
  assert.equal(await d.getByLabel('Header value').inputValue(), '');
  assert.equal(await d.getByLabel('Header value').getAttribute('placeholder'), 'Saved');
  assert.equal(await d.getByLabel('Tool call timeout (seconds)').inputValue(), '120');
  await d.getByText('Leave blank to keep the saved token.').waitFor();
  await d.getByRole('button', { name: 'Save Connection' }).click();
  await d.waitFor({ state: 'hidden' });

  await p.getByRole('button', { name: 'Import JSON', exact: true }).click();
  const importDialog = p.getByRole('dialog', { name: 'Import MCP Server JSON' });
  const configInput = importDialog.getByLabel('MCP server configuration');
  await configInput.fill('{invalid');
  await importDialog.getByRole('button', { name: 'Import Connections' }).click();
  await importDialog.getByRole('alert').getByText('Enter valid JSON containing mcpServers.').waitFor();
  await configInput.fill(JSON.stringify({ mcpServers: {
    'sample-sse': { type: 'sse', url: 'https://example.com/private-path/sse?key=fixture', disabled: true }
  } }));
  assert.equal(await importDialog.getByLabel('Encrypt remote URLs').isChecked(), true);
  await importDialog.getByRole('button', { name: 'Import Connections' }).click();
  const sseRow = p.locator('.row').filter({ has: p.getByRole('heading', { name: 'sample-sse', exact: true }) });
  await sseRow.getByText(/HTTP\+SSE/).waitFor();
  await sseRow.getByRole('button', { name: 'Edit', exact: true }).click();
  const sseDialog = p.getByRole('dialog');
  assert.equal(await sseDialog.getByLabel('Transport').inputValue(), 'sse');
  assert.equal(await sseDialog.getByLabel('SSE endpoint URL').inputValue(), '');
  assert.equal(await sseDialog.getByLabel('Store URL as an encrypted credential').isChecked(), true);
  await sseDialog.getByText('Leave the URL blank when editing to keep the saved credential.').waitFor();
  await sseDialog.getByLabel('Transport').selectOption({ label: 'Remote endpoint · Streamable HTTP' });
  await sseDialog.getByLabel('Streamable HTTP URL').waitFor();
  await sseDialog.getByLabel('Transport').selectOption({ label: 'Remote endpoint · Legacy HTTP+SSE' });
  await sseDialog.getByLabel('SSE endpoint URL').waitFor();
  await sseDialog.getByRole('button', { name: 'Cancel', exact: true }).click();

  // Only Shelf backup files can be restored.
  const downloading = p.waitForEvent('download');
  await p.getByRole('button', { name: 'Download Backup', exact: true }).click();
  const downloaded = await downloading;
  const backupPath = await downloaded.path();
  const backup = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
  assert.equal(backup.format, 'mcp-shelf-backup');
  assert.equal(backup.servers.find(s => s.id === 'sleeping-http').label, 'Test Server');
  assert.equal(backup.servers.find(s => s.id === 'sleeping-http').url, queryUrl);
  assert.match(backup.servers.find(s => s.id === 'sleeping-http').privateBearerToken, /^v1\./);
  assert.match(backup.servers.find(s => s.id === 'sleeping-http').privateHeaders['x-api-key'], /^v1\./);
  assert.equal(JSON.stringify(backup).includes(customHeader), false);
  assert.equal(JSON.stringify(backup).includes(token), false);

  await p.getByRole('button', { name: 'Restore Backup', exact: true }).click();
  const restore = p.getByRole('dialog');
  const file = restore.getByLabel('MCP Shelf backup file');
  const restoreButton = restore.getByRole('button', { name: 'Restore Backup', exact: true });
  await file.setInputFiles({
    name: 'external-mcp.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{"mcpServers":{}}')
  });
  p.once('dialog', dialog => dialog.accept());
  await restoreButton.click();
  await restore.getByRole('alert').getByText('Expected a supported MCP Shelf backup file.').waitFor();
  await file.setInputFiles(backupPath);
  p.once('dialog', dialog => dialog.accept());
  await restoreButton.click();
  await p.getByText('MCP Shelf backup restored.', { exact: true }).waitFor();

  // Mocked server responses: icon filtering, unknown setting values, non-JSON errors,
  // and central handling of an expired admin session.
  await p.setViewportSize({ width: 1360, height: 880 });
  let unread = true;
  let echoUnread = true;
  const batches = [];
  await p.route('**/api/tool-changes/mark-read', async route => {
    const { items } = route.request().postDataJSON();
    batches.push(items);
    const read = items.map(t => t.tool_id);
    if (read.includes('demo/echo')) echoUnread = false;
    if (read.includes('demo/changed')) unread = false;
    await route.fulfill({ json: { read, skipped: [] } });
  });
  await p.route('**/api/tool-changes', async route => {
    const body = route.request().postDataJSON();
    assert.equal(body.name, 'changed');
    if (body.readHash === 'new') unread = false;
    await route.fulfill({ json: { hash: 'new', fields: [
      {path:['description'],before:'Original text',after:'Updated <img src=x> text'},
      {path:['inputSchema','properties','long'.repeat(32)],after:{type:'string'}}
    ] } });
  });
  const decorate = async route => {
    const response = await route.fetch();
    const state = await response.json();
    const demo = state.servers.find(s => s.id === 'demo');
    demo.allowlist = ['echo', 'changed'];
    demo.tools.push({ ...demo.tools[0], tool_id:'demo/changed', name:'changed', definitionChanged:unread });
    for (const tool of demo.tools) {
      if (tool.name === 'echo') tool.definitionChanged = echoUnread;
      if (tool.name === 'add') {
        tool.title = 'LongTitle'.repeat(15);
        tool.description = 'Multi-step research and comparison across sources. '.repeat(10);
        tool.annotations = { readOnlyHint:true, idempotentHint:true };
      }
      tool.icons = tool.name === 'echo'
        ? [{ src: 'https://example.com/icon.png' }]
        : [{ src: 'data:image/png;base64,iVBORw0KGgo=' }];
    }
    state.settings = { ...state.settings, logLimit: 123, idleMinutes: 7 };
    await route.fulfill({ response, json: state });
  };
  await p.route('**/api/state', decorate);
  await p.goto(app.url + '/#tools');
  await p.getByRole('heading', { name: 'demo/add', exact: true }).waitFor();
  const cardOf = id => p.locator('.tool').filter({ has: p.getByRole('heading', { name: id, exact: true }) });
  assert.equal(await cardOf('demo/echo').locator('img').count(), 0);
  assert.equal(await cardOf('demo/add').locator('img.tool-icon').count(), 1);
  // Long copy and a definition notice must not move the access columns.
  for (const locale of ['zh-CN', 'en']) {
    await p.locator('#lang-select').selectOption(locale);
    await cardOf('demo/changed').locator('[data-key="changes:demo/changed"]').waitFor();
    for (const width of [1360, 850, 390, 320]) {
      await p.setViewportSize({width, height:880});
      assert.ok(await p.locator('#tool-results .panel-head').evaluate(h => h.scrollWidth <= h.clientWidth));
      assert.ok(await p.locator('[data-key="mark-all-read"]').isVisible());
      const changeButton = cardOf('demo/changed').locator('.change-link');
      await changeButton.click();
      const changes = p.locator('dialog.tool-changes');
      await changes.waitFor();
      assert.equal(await changes.locator('img').count(), 0);
      assert.match(await changes.innerText(), /Original text/);
      assert.match(await changes.innerText(), /Updated <img src=x> text/);
      assert.ok(await changes.locator('.changes-body').evaluate(r => r.scrollWidth <= r.clientWidth));
      await p.keyboard.press('Escape');
      assert.ok(await cardOf('demo/changed').locator('.pill.ok').isVisible());
      const bulk = await p.locator('#tool-results .panel-head > .actions button').evaluateAll(buttons =>
        buttons.map(b => b.getBoundingClientRect().top));
      assert.equal(bulk.length, 2);
      assert.equal(bulk[0], bulk[1]);
      const controls = await p.locator('.tool-top > .actions').evaluateAll(rows =>
        rows.map(row => Array.from(row.children, node => {
          const {x,y,width,height} = node.getBoundingClientRect();
          return {x, width, center:y+height/2};
        })));
      assert.equal(controls.length, 3);
      for (const [status, toggle] of controls) {
        assert.ok(Math.abs(status.center - toggle.center) < 1);
        assert.equal(status.x, controls[0][0].x);
        assert.equal(toggle.x, controls[0][1].x);
        assert.ok(status.x + status.width < toggle.x && toggle.x + toggle.width <= width);
      }
      const badges = await cardOf('demo/add').locator('.badge').evaluateAll(nodes =>
        nodes.map(n => n.getBoundingClientRect().top));
      assert.equal(badges.length, 2);
      assert.equal(badges[0], badges[1]);
      assert.ok(await p.locator('.tool').evaluateAll(rows => rows.every(r => r.scrollWidth <= r.clientWidth)));
    }
  }
  const markAll = p.locator('[data-key="mark-all-read"]');
  const searchTools = p.locator('[data-key="tools-search"]');
  await searchTools.fill('demo/echo');
  assert.equal(await markAll.innerText(), 'Mark 1 as read');
  await markAll.click();
  await markAll.waitFor({state:'hidden'});
  assert.deepEqual(batches[0].map(t => t.tool_id), ['demo/echo']);
  assert.match(batches[0][0].hash, /^[0-9a-f]{12}$/);
  await searchTools.fill('');
  await p.locator('[data-key="changed-only"]').click();
  assert.equal(await p.locator('.tool').count(), 1);
  await cardOf('demo/changed').locator('.change-link').click();
  await p.locator('[data-key="mark-read"]').click();
  await cardOf('demo/add').waitFor();
  assert.equal(await p.locator('#tool-results .change-link').count(), 0);
  assert.ok(await cardOf('demo/changed').locator('.pill.ok').isVisible());
  unread = echoUnread = true;
  await p.reload();
  await p.locator('[data-key="changed-only"]').click();
  assert.equal(await p.locator('.tool').count(), 2);
  await markAll.click();
  await markAll.waitFor({state:'hidden'});
  assert.deepEqual(batches[1].map(t => t.tool_id).sort(), ['demo/changed','demo/echo']);
  assert.equal(await p.locator('.tool .pill.ok').count(), 2);
  assert.equal(await p.locator('.tool').count(), 3);
  await p.setViewportSize({width:1360, height:880});
  await p.getByRole('button', { name: /Activity/ }).click();
  assert.equal(await p.getByRole('combobox', { name: 'Max entries' }).inputValue(), '123');
  assert.equal(await p.getByRole('combobox', { name: 'Stdio idle sleep' }).inputValue(), '7');
  await p.unroute('**/api/state', decorate);

  const htmlError = route => route.fulfill({ status: 502, contentType: 'text/html', body: '<html>bad gateway</html>' });
  await p.route('**/api/logs', htmlError);
  await p.getByRole('button', { name: 'Refresh', exact: true }).click();
  await p.locator('#toast').getByText(/^502\b/).waitFor();
  await p.unroute('**/api/logs', htmlError);

  const expiredMessage = 'Sign in to the admin console first.';
  const expired = route => route.fulfill({ status: 401, json: { error: expiredMessage, auth_required: true } });
  await p.route('**/api/settings', expired);
  await p.getByRole('combobox', { name: 'Max entries' }).selectOption('50');
  await p.getByRole('heading', { name: 'Sign in to MCP Shelf', exact: true }).waitFor();
  assert.notEqual(await p.locator('#toast').textContent(), expiredMessage);
  await p.unroute('**/api/settings', expired);

  const adminPassword = 'browser-test-password';
  oauthApp = await launch({ dir: path.join(dir, 'remote'), port: 0, mode: 'remote', host: '127.0.0.1', adminPassword });
  oauthApp.config.save({
    ...oauthApp.config.get(),
    profiles: [parseProfile({ id: 'browser-scope', scope: 'selected', servers: [] })]
  });
  await p.goto(oauthApp.url);
  await p.getByRole('heading', { name: 'Sign in to MCP Shelf', exact: true }).waitFor();
  assert.equal(await p.title(), 'MCP Shelf · Tools & Skills');
  assert.equal(await p.locator('#instance-tag').innerText(), 'Remote');
  assert.equal(await p.locator('#mode-label').textContent(), 'Remote instance');
  await p.locator('#lang-select').selectOption('zh-CN');
  await p.getByRole('heading', { name: '登录 MCP Shelf 管理台', exact: true }).waitFor();
  assert.equal(await p.title(), 'MCP Shelf · 工具与技能');
  assert.equal(await p.locator('aside header small').textContent(), '工具与技能');
  assert.equal(await p.locator('#instance-tag').innerText(), '远程实例');
  assert.equal(await p.locator('#mode-label').textContent(), '远程实例');

  const unlocked = p.waitForResponse(oauthApp.url + '/api/state?tools=names');
  await p.getByLabel('管理密码').fill(adminPassword);
  await p.getByRole('button', { name: '解锁工作台' }).click();
  await p.getByRole('heading', { name: '连接管理', exact: true }).waitFor();
  assert.equal((await (await unlocked).json()).toolNamesOnly, true);
  await p.getByRole('button', { name: '接入 Agent' }).click();
  await p.getByRole('button', { name: '退出登录' }).click();
  await p.getByRole('heading', { name: '登录 MCP Shelf 管理台', exact: true }).waitFor();

  // OAuth uses a native browser form, so Chromium controls the Origin header.
  const callback = app.url + '/healthz';
  const registration = await fetch(oauthApp.url + '/oauth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: 'Browser OAuth Test', redirect_uris: [callback] })
  });
  assert.equal(registration.status, 201);
  const { client_id: clientId } = await registration.json();
  const verifier = randomBytes(32).toString('base64url');
  const authorize = new URL(oauthApp.url + '/oauth/authorize');
  const profileResource = oauthApp.url + '/mcp/browser-scope';
  authorize.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: callback,
    response_type: 'code',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    state: 'browser-oauth-state',
    resource: profileResource
  });
  await p.goto(authorize.href);
  const submit = async (password) => {
    await p.getByLabel('Admin Password').fill(password);
    const [response] = await Promise.all([
      p.waitForResponse((r) => r.url() === oauthApp.url + '/oauth/authorize' && r.request().method() === 'POST'),
      p.getByRole('button', { name: 'Authorize', exact: true }).click()
    ]);
    return response;
  };
  const retry = await submit('wrong-password');
  assert.equal(retry.status(), 401, `OAuth browser form sent Origin: ${await retry.request().headerValue('origin')}`);
  await p.getByRole('alert').getByText('Invalid admin password.').waitFor();
  await p.getByText('browser-scope', { exact: true }).waitFor();
  const [approved, redirected] = await Promise.all([
    submit(adminPassword),
    p.waitForResponse((r) => r.url().startsWith(callback + '?'))
  ]);
  assert.equal(approved.status(), 200);
  assert.equal(await approved.request().headerValue('origin'), oauthApp.url);
  assert.equal(redirected.status(), 200);
  assert.equal(await redirected.request().headerValue('referer'), null);
  const result = new URL(redirected.url());
  assert.equal(result.searchParams.get('state'), 'browser-oauth-state');
  const exchange = await fetch(oauthApp.url + '/oauth/token', {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: result.searchParams.get('code'),
      client_id: clientId,
      redirect_uri: callback,
      code_verifier: verifier,
      resource: profileResource
    })
  });
  assert.equal(exchange.status, 200);
  const { access_token: accessToken } = await exchange.json();
  const toolList = await fetch(profileResource, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + accessToken,
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
  });
  assert.equal(toolList.status, 200);
  assert.ok((await toolList.json()).result.tools.some(tool => tool.name === 'search_tool'));

  assert.deepEqual(errors, []);
  console.log(
    'PASS Chromium browser: i18n (en/zh-CN), desktop/mobile layout, connection editor, backup/restore, permissions, descriptions, search, playground, activity logs, live MCP and OAuth authorization.'
  );
} finally {
  await browser?.close();
  await c.close();
  await oauthApp?.close();
  await app.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
