import {
  LOCALES,
  applyStaticTranslations,
  detectLocale,
  getLocale,
  setLocale,
  t
} from './i18n.js';

const $ = (s) => document.querySelector(s);

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'on') {
      for (const [event, fn] of Object.entries(v)) e.addEventListener(event, fn);
    } else if (['value', 'checked', 'disabled', 'open'].includes(k)) {
      e[k] = v;
    } else if (v !== undefined && v !== null) {
      e.setAttribute(k, v);
    }
  }
  e.append(...children.flat(Infinity).filter((x) => x != null));
  return e;
}

// `key` is a stable identifier (data-key) used to restore focus to the logically
// same control after a re-render replaces the DOM node.
const btn = (label, onclick, css = '', key) =>
  el('button', { type: 'button', class: css, 'data-key': key, on: { click: onclick } }, label);
const pill = (label, cls = '') => el('span', { class: 'pill ' + cls }, label);
const actions = (...children) => el('div', { class: 'actions' }, children);
// Keep related controls together when a toolbar has to break across lines.
const actionGroup = (...children) => el('div', { class: 'action-group' }, children);
const panel = (title, extra, ...children) =>
  el(
    'section',
    { class: 'panel' },
    el('header', { class: 'panel-head' }, el('h2', {}, title), extra),
    children
  );
const empty = (label, desc, cta) =>
  el('div', { class: 'blank' }, el('b', {}, label), el('div', {}, desc), cta);
const hero = (code, title, sub, cta) =>
  el(
    'header',
    { class: 'hero' },
    el('div', {}, el('div', { class: 'kicker' }, code), el('h1', {}, title), el('p', {}, sub)),
    cta
  );
const hint = (text) => el('p', { class: 'hint' }, text);

const routeKeys = {
  sources: 'nav.sources',
  tools: 'nav.tools',
  logs: 'nav.logs',
  meta: 'nav.meta',
  skills: 'nav.skills',
  clients: 'nav.clients'
};

const statusKeys = {
  ready: 'status.ready',
  stale: 'status.stale',
  disabled: 'status.disabled',
  idle: 'status.idle',
  error: 'status.error'
};
const statusStyles = { ready: 'ok', stale: 'warn', error: 'bad' };

const logStatuses = {
  ok: ['log.ok', 'ok'],
  blocked: ['log.blocked', 'warn'],
  invalid: ['log.invalid', 'warn'],
  upstream_error: ['log.upstream_error', 'bad'],
  error: ['log.error', 'bad']
};

let state;
let logs = [];
let view = Object.hasOwn(routeKeys, location.hash.slice(1)) ? location.hash.slice(1) : 'sources';
let viewNavigation = 0;
let q = '';
let filter = '';
let allowOnly = false;
let changesOnly = false;
let logSourceFilter = '';
let logAutoRefresh = false;
let logPollTimer = null;
let discoveryTimer;
let toastTimer;
let editing;
let originButton;
let busy = false;
let needsLogin = false;
let pendingFocusKey;

const expandedTools = new Set();
const tryArgsCache = new Map();
const tryResults = new Map();
// Unsaved override-description drafts keyed by tool_id; survive re-renders until saved.
const descDrafts = new Map();
// Activity log entries whose payload <details> the user opened, keyed by log id.
const openLogDetails = new Set();

async function request(route, method = 'GET', data) {
  const r = await fetch('/api/' + route, {
    method,
    headers: {
      ...(method !== 'GET' && state?.csrf ? { 'X-Shelf-CSRF': state.csrf } : {}),
      ...(data !== undefined ? { 'Content-Type': 'application/json' } : {})
    },
    body: data === undefined ? undefined : JSON.stringify(data)
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const fallback = `${r.status} ${r.statusText}`.trim() || t('toast.requestFailed');
    const err = Error((j && typeof j.error === 'string' && j.error) || fallback);
    err.status = r.status;
    err.authRequired = !!j?.auth_required;
    if (r.status === 401 && err.authRequired) {
      // Session expired or missing: switch to the sign-in screen once and let callers
      // stop silently (err.handled) instead of toasting.
      err.handled = true;
      if (!needsLogin) renderLogin();
    }
    throw err;
  }
  return j;
}

function failToast(err) {
  if (!err?.handled) toast(err?.message || t('toast.requestFailed'), true);
}

function findByKey(root, key) {
  if (!key) return null;
  return [...root.querySelectorAll('[data-key]')].find((node) => node.dataset.key === key) || null;
}

// Re-render `container` via `fn` while keeping focus (and caret) on the logically
// same control, identified by its data-key, if the focused node was replaced.
function preserveFocus(container, fn) {
  const active = document.activeElement;
  const activeKey = active && container.contains(active) ? active.dataset?.key : undefined;
  const key = pendingFocusKey || activeKey;
  pendingFocusKey = undefined;
  let caret = null;
  if (activeKey && typeof active.selectionStart === 'number') {
    caret = [active.selectionStart, active.selectionEnd];
  }
  fn();
  if (!key || (active?.isConnected && key === activeKey)) return;
  const next = findByKey(container, key);
  if (!next) return;
  next.focus({ preventScroll: true });
  if (caret && key === activeKey && typeof next.setSelectionRange === 'function') {
    try {
      next.setSelectionRange(caret[0], caret[1]);
    } catch {}
  }
}

function updateInstanceChrome() {
  const mode = needsLogin ? 'remote' : state?.mode;
  if (!mode) return;
  const remote = mode === 'remote';
  const tag = $('#instance-tag');
  if (tag) {
    const prefix = remote ? t('top.remote') : t(state.demo ? 'top.localDemo' : 'top.local');
    tag.textContent = needsLogin || (remote && state.publicUrl) ? prefix : `${prefix} · :${state.port}`;
    tag.parentElement.hidden = false;
  }
  const modeLabel = $('#mode-label');
  if (modeLabel) {
    modeLabel.textContent = t(remote ? 'footer.remote' : 'footer.local');
  }
  const versionLabel = $('#app-version');
  if (versionLabel && !needsLogin && state?.version) {
    versionLabel.textContent = `v${state.version}`;
  }
}

const summaryStateRoute = 'state?tools=names';

function applyState(next) {
  state = next;
  needsLogin = false;
  updateInstanceChrome();
}

async function load(route = 'state') {
  applyState(await request(route));
}

function syncDiscovery() {
  clearTimeout(discoveryTimer);
  const discoveryPending = state?.startupDiscoveryPending;
  if (needsLogin || !discoveryPending || !['sources', 'tools'].includes(view)) return;

  const canRefresh = () =>
    !busy && !needsLogin && !document.hidden && !document.querySelector('dialog[open]') &&
    !document.activeElement?.closest('.tool textarea');
  discoveryTimer = setTimeout(async () => {
    if (canRefresh()) {
      const previous = state;
      try {
        const next = await request(previous.toolNamesOnly ? summaryStateRoute : 'state');
        const changed = next.startupDiscoveryPending !== previous.startupDiscoveryPending ||
          next.servers.length !== previous.servers.length ||
          next.servers.some((s, i) => {
            const old = previous.servers[i];
            return s.id !== old.id || s.status !== old.status || s.tools.length !== old.tools.length;
          });
        if (state === previous && changed && canRefresh()) {
          state = next;
          if (view === 'tools') preserveFocus($('#content'), () => toolRows($('#tool-results')));
          if (view === 'sources') render();
        }
      } catch {
        // 401 is handled centrally by request(); other errors retry on the next tick.
      }
    }
    syncDiscovery();
  }, 2000);
}

async function loadLogs() {
  const res = await request('logs');
  logs = res.logs || [];
}

function toast(message, bad = false) {
  const node = $('#toast');
  node.textContent = message;
  node.className = bad ? 'err' : '';
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    node.hidden = true;
  }, 4000);
}

async function reloadView() {
  await load();
  if (view === 'logs') await loadLogs();
  render();
}

async function run(e, fn, message) {
  const target = e?.currentTarget;
  if (busy) {
    pendingFocusKey = undefined;
    toast(t('toast.busy'));
    return;
  }
  busy = true;
  if (target) target.disabled = true;
  pendingFocusKey = pendingFocusKey || target?.dataset?.key;
  try {
    let out;
    try {
      out = await fn();
    } catch (err) {
      if (err.handled) return;
      try {
        await reloadView();
      } catch {}
      toast(err.message, true);
      return;
    }
    const msg = typeof message === 'function' ? message(out) : message;
    try {
      await reloadView();
    } catch (err) {
      // The action itself succeeded; only the follow-up refresh failed.
      if (err.handled) return;
      toast(msg ? t('toast.reloadFailed', { message: msg, error: err.message }) : err.message, true);
      return;
    }
    if (msg) toast(msg);
  } finally {
    busy = false;
    pendingFocusKey = undefined;
    if (target) target.disabled = false;
  }
}

// Button that disables itself while `fn` runs and toasts any error.
const asyncBtn = (label, fn, cls = '', key) =>
  btn(
    label,
    async (e) => {
      const target = e.currentTarget;
      target.disabled = true;
      try {
        await fn(e);
      } catch (err) {
        failToast(err);
      } finally {
        target.disabled = false;
      }
    },
    cls,
    key
  );

const update = ({ tools, directPreview, gatewayPreview, status, error, missingEnvKeys, oauthStatus, ...s }, more) =>
  request('servers/' + s.id, 'PUT', { ...s, ...more });

function skeletonFromSchema(schema) {
  if (!schema || typeof schema !== 'object' || !schema.properties) return '{}';
  const obj = {};
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  for (const [key, prop] of Object.entries(schema.properties)) {
    if (!required.has(key) && Object.keys(schema.properties).length > 5) continue;
    const tp = Array.isArray(prop?.type) ? prop.type[0] : prop?.type;
    if (prop?.default !== undefined) obj[key] = prop.default;
    else if (Array.isArray(prop?.enum) && prop.enum.length) obj[key] = prop.enum[0];
    else if (tp === 'string') obj[key] = '';
    else if (tp === 'number' || tp === 'integer') obj[key] = 0;
    else if (tp === 'boolean') obj[key] = false;
    else if (tp === 'array') obj[key] = [];
    else if (tp === 'object') obj[key] = {};
    else obj[key] = '';
  }
  return JSON.stringify(obj, null, 2);
}

function annotationBadges(annotations) {
  if (!annotations || typeof annotations !== 'object') return [];
  const badges = [];
  if (annotations.readOnlyHint === true) {
    badges.push(el('span', { class: 'badge', title: t('tools.badge.readOnlyTip') }, t('tools.badge.readOnly')));
  }
  if (annotations.destructiveHint === true) {
    badges.push(
      el('span', { class: 'badge warn', title: t('tools.badge.destructiveTip') }, t('tools.badge.destructive'))
    );
  }
  if (annotations.idempotentHint === true) {
    badges.push(
      el('span', { class: 'badge', title: t('tools.badge.idempotentTip') }, t('tools.badge.idempotent'))
    );
  }
  return badges;
}

function sources() {
  const all = state.servers;
  const hasEnabled = all.some((s) => s.enabled);
  const metrics = el(
    'div',
    { class: 'metrics' },
    [
      [t('sources.metric.servers'), all.length],
      [
        t('sources.metric.tools'),
        all
          .filter((s) => s.enabled)
          .reduce((n, s) => n + s.tools.filter((tl) => s.allowlist.includes(tl.name)).length, 0)
      ],
      [t('sources.metric.meta'), state.meta.length]
    ].map(([l, n]) => el('div', { class: 'metric' }, l, el('b', {}, String(n).padStart(2, '0'))))
  );

  const rows = all.map((s) => {
    const allowedCount = s.tools.filter((tl) => s.allowlist.includes(tl.name)).length;
    return el(
      'article',
      { class: 'row source-row' },
      el(
        'div',
        { class: 'row-main' },
        el('span', { class: 'symbol' }, s.transport === 'stdio' ? '⌘' : '↗'),
        el(
          'div',
          {},
          el(
            'div',
            { class: 'row-heading' },
            el('h3', {}, s.label),
            pill(t(statusKeys[s.status] || 'status.idle'), statusStyles[s.status]),
            s.oauthStatus
              ? pill(
                  s.oauthStatus === 'connected' ? t('sources.oauthConnected') : t('sources.oauthRequired'),
                  s.oauthStatus === 'connected' ? 'ok' : 'warn'
                )
              : null
          ),
          el(
            'div',
            { class: 'sub mono' },
            t('sources.metaLine', {
              id: s.id,
              transport: { stdio: 'stdio', http: 'Streamable HTTP', sse: 'HTTP+SSE' }[s.transport],
              discovered: s.tools.length,
              allowed: allowedCount
            })
          ),
          s.description ? el('p', {}, s.description) : null,
          s.missingEnvKeys?.length
            ? el('div', { class: 'warn-note' }, t('sources.missingEnv', { keys: s.missingEnvKeys.join(', ') }))
            : null,
          s.error ? el('div', { class: 'err' }, s.error) : null
        )
      ),
      actions(
        s.enabled && s.authMode === 'oauth' && s.oauthStatus !== 'connected'
          ? asyncBtn(
              t('sources.oauthSignIn'),
              async () => {
                const res = await request('servers/' + s.id + '/oauth/start', 'POST');
                if (res.status === 'authorized') {
                  await load();
                  render();
                  toast(t('toast.oauthAuthorized'));
                } else if (res.authorizeUrl) {
                  const u = new URL(res.authorizeUrl);
                  const safe =
                    u.protocol === 'https:' ||
                    (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname));
                  if (!safe) throw new Error(t('toast.oauthUnsafeUrl'));
                  window.open(u.href, '_blank', 'noopener,noreferrer');
                  toast(t('toast.oauthStarted'));
                }
              },
              'mini primary',
              'oauth:' + s.id
            )
          : null,
        s.authMode === 'oauth' && s.oauthStatus === 'connected'
          ? btn(
              t('sources.oauthSignOut'),
              (e) => run(e, () => request('servers/' + s.id + '/oauth/logout', 'POST'), t('toast.oauthCleared')),
              'mini',
              'oauth:' + s.id
            )
          : null,
        actionGroup(
          s.enabled
            ? btn(
                t('sources.refresh'),
                (e) => run(e, () => request('servers/' + s.id + '/refresh', 'POST'), t('toast.refreshed')),
                'mini',
                'refresh:' + s.id
              )
            : null,
          btn(t('sources.edit'), (e) => openEditor(s, e.currentTarget), 'mini', 'edit:' + s.id),
          btn(
            s.enabled ? t('sources.disable') : t('sources.enable'),
            (e) =>
              run(
                e,
                () => update(s, { enabled: !s.enabled }),
                s.enabled ? t('toast.disabled') : t('toast.enabled')
              ),
            'mini',
            'toggle:' + s.id
          )
        )
      )
    );
  });

  const panelExtra = actions(
    asyncBtn(
      t('backup.download'),
      async () => {
        const data = await request('backup');
        const blob = new Blob([JSON.stringify(data) + '\n'], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = el('a', { href: url, download: 'mcp-shelf-backup.json', hidden: '' });
        document.body.append(link);
        link.click();
        link.remove();
        // Revoke later: some browsers start the download asynchronously after click().
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        toast(t('backup.downloaded'));
      },
      'mini',
      'backup-download'
    ),
    btn(t('backup.restore'), (e) => openRestore(e.currentTarget), 'mini', 'backup-restore'),
    hasEnabled
      ? btn(
          t('sources.refreshAll'),
          (e) =>
            run(
              e,
              () => request('servers/refresh-all', 'POST'),
              (res) => {
                const okCount = (res.results || []).filter((r) => r.status === 'ready').length;
                return t('toast.refreshedAll', { total: res.results?.length || 0, ready: okCount });
              }
            ),
          'mini',
          'refresh-all'
        )
      : null
  );

  return [
    hero(
      t('sources.kicker'),
      t('sources.title'),
      t('sources.sub'),
      actions(
        btn(t('import.open'), (e) => openImport(e.currentTarget), '', 'import-open'),
        btn(t('sources.templates'), (e) => openTemplates(e.currentTarget), '', 'templates-open'),
        btn(t('sources.add'), (e) => openEditor(null, e.currentTarget), 'primary', 'add-source')
      )
    ),
    metrics,
    panel(
      [t('sources.panel'), el('span', { class: 'sub' }, t('sources.count', { count: all.length }))],
      panelExtra,
      rows.length
        ? rows
        : empty(
            t('sources.emptyTitle'),
            t('sources.emptyDesc'),
            btn(t('sources.templates'), (e) => openTemplates(e.currentTarget), 'primary')
          )
    ),
    hint(t('sources.hint'))
  ];
}

// Applies an allow/revoke to many tools. The server's PUT expects the full source
// object, so re-read state first and build each PUT from fresh server objects instead
// of the (possibly stale) objects captured when the catalog was rendered.
async function batchToggle(rows, allow) {
  await load();
  const byServer = new Map();
  for (const { s: stale, tl } of rows) {
    const s = state.servers.find((x) => x.id === stale.id);
    if (!s?.enabled) continue;
    const set = byServer.get(s.id) || { s, names: new Set(s.allowlist) };
    if (allow) set.names.add(tl.name);
    else set.names.delete(tl.name);
    byServer.set(s.id, set);
  }
  for (const { s, names } of byServer.values()) {
    const next = [...names];
    if (next.length !== s.allowlist.length || next.some((x) => !s.allowlist.includes(x))) {
      await update(s, { allowlist: next });
    }
  }
}

async function showToolChanges(server, tool) {
  const ref = { server: server.id, name: tool.name };
  const diff = await request('tool-changes', 'POST', ref);
  const value = v => v === undefined ? '—' : typeof v === 'string' && v ? v : JSON.stringify(v, null, 2);
  const dialog = el('dialog', { class: 'tool-changes', 'aria-labelledby': 'change-title' },
    el('header', {}, el('div', {}, el('small', {}, t('tools.changed')),
      el('h2', { id: 'change-title', class: 'mono' }, tool.tool_id))),
    el('div', { class: 'changes-body' },
      hint(t('tools.accessKept')),
      diff.incomplete ? hint(t('tools.noBaseline')) : null,
      diff.fields.map(({ path, before, after }) => el('section', {},
        el('strong', {}, t('tools.field.' + path[0])),
        path.length > 1 ? el('code', {}, path.slice(1).join(' › ')) : null,
        el('div', { class: 'change-pair' },
          el('div', {}, el('span', { class: 'sub' }, t('tools.before')), el('pre', {}, value(before))),
          el('div', {}, el('span', { class: 'sub' }, t('tools.after')), el('pre', {}, value(after)))))),
      diff.truncated ? hint(t('tools.moreChanges')) : null,
      !diff.fields.length ? el('section', {}, el('strong', {}, t('tools.after')),
        el('pre', {}, value(diff.current))) : null),
    el('footer', {},
      btn(t('dialog.close'), () => dialog.close()),
      btn(t('tools.markRead'), e => {
        dialog.close();
        pendingFocusKey = 'allow:' + tool.tool_id;
        run(e, () => request('tool-changes', 'POST', { ...ref, readHash: diff.hash }), t('tools.read'));
      }, 'primary', 'mark-read'))
  );
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
}

function toolCard(s, tl) {
  const has = s.allowlist.includes(tl.name);
  const isOpen = expandedTools.has(tl.tool_id);
  const area = el('textarea', {
    'aria-label': t('tools.customDescAria', { toolId: tl.tool_id }),
    'data-key': 'desc:' + tl.tool_id,
    value: descDrafts.has(tl.tool_id) ? descDrafts.get(tl.tool_id) : s.overrides[tl.name] || '',
    maxlength: 2400,
    rows: 3,
    placeholder: t('tools.customDescPlaceholder'),
    on: {
      input: (e) => {
        descDrafts.set(tl.tool_id, e.target.value);
      }
    }
  });

  const defaultArgs = tryArgsCache.has(tl.tool_id)
    ? tryArgsCache.get(tl.tool_id)
    : skeletonFromSchema(tl.inputSchema);
  let tryBtn;
  const tryInput = el('textarea', {
    'aria-label': t('tools.tryAria', { toolId: tl.tool_id }),
    'data-key': 'try:' + tl.tool_id,
    class: 'mono',
    rows: 3,
    value: defaultArgs,
    on: {
      input: (e) => {
        tryArgsCache.set(tl.tool_id, e.target.value);
      },
      keydown: (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
          e.preventDefault();
          tryBtn?.click();
        }
      }
    }
  });

  const resultBox = el('div');
  const renderTryResult = () => {
    const res = tryResults.get(tl.tool_id);
    if (!res) {
      resultBox.replaceChildren();
      return;
    }
    const isErr = res.isError || res.result?.isError;
    resultBox.replaceChildren(
      el(
        'div',
        { class: 'try-result' + (isErr ? ' err' : '') },
        el(
          'div',
          {},
          el('strong', {}, isErr ? t('tools.tryErr') : t('tools.tryOk')),
          res.durationMs != null ? ` · ${res.durationMs} ms` : ''
        ),
        el('pre', {}, typeof res.body === 'string' ? res.body : JSON.stringify(res.body, null, 2))
      )
    );
  };
  renderTryResult();

  const resetArgsBtn = btn(
    t('tools.tryReset'),
    () => {
      const sk = skeletonFromSchema(tl.inputSchema);
      tryInput.value = sk;
      tryArgsCache.set(tl.tool_id, sk);
    },
    'mini',
    'try-reset:' + tl.tool_id
  );

  tryBtn = btn(
    t('tools.tryRun'),
    async (e) => {
      let parsedArgs;
      try {
        parsedArgs = JSON.parse(tryInput.value.trim() || '{}');
        if (!parsedArgs || typeof parsedArgs !== 'object' || Array.isArray(parsedArgs)) {
          throw Error(t('tools.tryMustObj'));
        }
      } catch (err) {
        tryResults.set(tl.tool_id, {
          isError: true,
          body: t('tools.tryInvalidJson', { error: err.message })
        });
        renderTryResult();
        return;
      }
      const target = e.currentTarget;
      target.disabled = true;
      try {
        const res = await request('tools/test', 'POST', {
          tool_id: tl.tool_id,
          arguments: parsedArgs
        });
        tryResults.set(tl.tool_id, {
          isError: !!res.result?.isError,
          durationMs: res.durationMs,
          result: res.result,
          body: res.result?.structuredContent ?? res.result?.content ?? res.result
        });
        renderTryResult();
      } catch (err) {
        if (err.handled) return;
        tryResults.set(tl.tool_id, { isError: true, body: err.message });
        renderTryResult();
      } finally {
        target.disabled = false;
      }
    },
    'mini',
    'try-run:' + tl.tool_id
  );

  const detailsEl = el(
    'details',
    {
      open: isOpen,
      on: {
        toggle: (e) => {
          if (e.currentTarget.open) expandedTools.add(tl.tool_id);
          else expandedTools.delete(tl.tool_id);
        }
      }
    },
    el('summary', { 'data-key': 'details:' + tl.tool_id }, t('tools.details')),
    el(
      'p',
      { class: 'sub' },
      tl.schemaHash
        ? t('tools.inputSchemaHash', { hash: tl.schemaHash })
        : t('tools.inputSchema')
    ),
    el('pre', { class: 'snippet' }, JSON.stringify(tl.inputSchema, null, 2)),
    tl.outputSchema
      ? el(
          'div',
          {},
          el('p', { class: 'sub' }, t('tools.outputSchema')),
          el('pre', { class: 'snippet' }, JSON.stringify(tl.outputSchema, null, 2))
        )
      : null,
    el('label', {}, t('tools.customDesc'), area),
    btn(
      t('tools.saveDesc'),
      (e) =>
        run(
          e,
          async () => {
            await update(s, { overrides: { ...s.overrides, [tl.name]: area.value } });
            descDrafts.delete(tl.tool_id);
          },
          t('toast.descSaved')
        ),
      'mini',
      'save-desc:' + tl.tool_id
    ),
    s.enabled
      ? el(
          'div',
          { class: 'try-box' },
          el(
            'div',
            { class: 'try-head' },
            el('span', { class: 'sub' }, t('tools.tryTitle')),
            actions(resetArgsBtn, tryBtn)
          ),
          tryInput,
          resultBox
        )
      : null
  );

  // Only inline data: image icons are rendered; remote icon URLs are ignored so the
  // admin UI never makes third-party requests (CSP is img-src 'self' data:).
  const icon = Array.isArray(tl.icons)
    ? tl.icons.find((i) => typeof i?.src === 'string' && i.src.startsWith('data:image/'))
    : undefined;
  const allowed = has && s.enabled;
  const badges = annotationBadges(tl.annotations);

  return el(
    'article',
    { class: 'tool' },
    el(
      'div',
      { class: 'tool-top' },
      el(
        'div',
        { class: 'tool-title' },
        icon ? el('img', { class: 'tool-icon', src: icon.src, alt: '' }) : null,
        el('h2', { class: 'mono' }, tl.tool_id),
        tl.title ? el('span', { class: 'sub' }, tl.title) : null,
        badges.length ? actions(badges) : null,
        tl.definitionChanged
          ? asyncBtn(t('tools.changed'), () => showToolChanges(s, tl), 'mini change-link', 'changes:' + tl.tool_id)
          : null
      ),
      actions(
        pill(allowed ? t('tools.allowed') : t('tools.blocked'), allowed ? 'ok' : ''),
        btn(
          has ? t('tools.revoke') : t('tools.allow'),
          (e) =>
            run(
              e,
              () =>
                update(s, {
                  allowlist: has
                    ? s.allowlist.filter((n) => n !== tl.name)
                    : [...s.allowlist, tl.name]
                }),
              has ? t('toast.revoked') : t('toast.allowed')
            ),
          'mini',
          'allow:' + tl.tool_id
        )
      )
    ),
    el('p', {}, tl.description || t('tools.noDesc')),
    detailsEl
  );
}

function toolRows(body) {
  const needle = q.trim().normalize('NFKC').toLowerCase();
  const connections = state.servers.filter((s) => !filter || s.id === filter);
  const matches = connections
    .flatMap((s) => s.tools.map((tl) => ({ s, tl })))
    .filter(
      ({ s, tl }) =>
        (!allowOnly || (s.enabled && s.allowlist.includes(tl.name))) &&
        (!needle ||
          (tl.tool_id + ' ' + tl.description + ' ' + s.label)
            .normalize('NFKC')
            .toLowerCase()
            .includes(needle))
    );

  const changed = matches.filter(({ tl }) => tl.definitionChanged);
  if (!changed.length) changesOnly = false;
  const rows = changesOnly ? changed : matches;
  const changeFilter = changed.length ? el('button', {
    type: 'button', class: 'mini change-link', 'aria-pressed': String(changesOnly), 'data-key': 'changed-only',
    on: { click: () => {
      changesOnly = !changesOnly;
      preserveFocus(body, () => toolRows(body));
    } }
  }, changesOnly ? t('tools.showAll') : t('tools.changedCount', { count: changed.length })) : null;

  const scoped = Boolean(needle || filter || allowOnly);
  const markAll = changed.length ? btn(
    scoped ? t('tools.markMatching', { count: changed.length }) : t('tools.markAll'),
    e => {
      const items = changed.map(({ tl }) => ({ tool_id: tl.tool_id, hash: tl.schemaHash }));
      pendingFocusKey = 'tools-filter';
      run(e, () => request('tool-changes/mark-read', 'POST', { items }),
        ({ read, skipped }) => t(skipped.length ? 'tools.someRead' : 'tools.allRead',
          { count: read.length, skipped: skipped.length }));
    },
    'mini mark-all-read', 'mark-all-read'
  ) : null;
  if (markAll) markAll.title = t('tools.readScope', { count: changed.length });

  const missingApprovals = connections.filter((s) => s.enabled).reduce((count, s) => {
    const discovered = new Set(s.tools.map((tl) => tl.name));
    return count + s.allowlist.filter((name) => !discovered.has(name)).length;
  }, 0);
  const isReading = state.startupDiscoveryPending && missingApprovals > 0;
  const discoveryNote = isReading
    ? t('tools.readingApproved')
    : allowOnly && missingApprovals
      ? t('tools.approvedUnavailable', { count: missingApprovals })
      : '';

  const countLabel =
    rows.length > 300
      ? t('tools.countCapped', { count: rows.length })
      : t('tools.count', { count: rows.length });
  const enabledRows = rows.filter(({ s }) => s.enabled);
  const canAllowAny = enabledRows.some(({ s, tl }) => !s.allowlist.includes(tl.name));
  const canRevokeAny = enabledRows.some(({ s, tl }) => s.allowlist.includes(tl.name));

  const headExtra = actions(
    el('span', { class: 'sub' }, countLabel),
    canAllowAny
      ? btn(
          t('tools.allowAll'),
          (e) => {
            if (!confirm(t('tools.confirmAllowAll', { count: enabledRows.length }))) return;
            run(e, () => batchToggle(enabledRows, true), t('toast.batchAllowed'));
          },
          'mini',
          'allow-all'
        )
      : null,
    canRevokeAny
      ? btn(
          t('tools.revokeAll'),
          (e) => {
            if (!confirm(t('tools.confirmRevokeAll'))) return;
            run(e, () => batchToggle(enabledRows, false), t('toast.batchRevoked'));
          },
          'mini',
          'revoke-all'
        )
      : null
  );

  body.replaceChildren(
    panel(
      [t('tools.panel'), changeFilter ? el('span', { class: 'change-actions' }, changeFilter, markAll) : null],
      headExtra,
      discoveryNote ? el('p', { class: 'inside sub', role: 'status' }, discoveryNote) : null,
      rows.length
        ? rows.slice(0, 300).map(({ s, tl }) => toolCard(s, tl))
        : !isReading ? empty(t('tools.emptyTitle'), t('tools.emptyDesc')) : null
    )
  );
}

function tools() {
  const body = el('div', { id: 'tool-results' });
  toolRows(body);
  const input = el('input', {
    type: 'search',
    'aria-label': t('tools.searchAria'),
    'data-key': 'tools-search',
    placeholder: t('tools.searchPlaceholder'),
    value: q,
    on: {
      input: (e) => {
        q = e.target.value;
        toolRows(body);
      }
    }
  });
  const select = el(
    'select',
    {
      'aria-label': t('tools.filterServerAria'),
      'data-key': 'tools-filter',
      on: {
        change: (e) => {
          filter = e.target.value;
          toolRows(body);
        }
      }
    },
    el('option', { value: '' }, t('tools.allServers')),
    state.servers.map((s) => el('option', { value: s.id }, s.label))
  );
  select.value = filter;
  const allowed = el(
    'label',
    { class: 'check' },
    el('input', {
      type: 'checkbox',
      'data-key': 'tools-allow-only',
      checked: allowOnly,
      on: {
        change: (e) => {
          allowOnly = e.target.checked;
          toolRows(body);
        }
      }
    }),
    t('tools.allowOnly')
  );
  return [
    hero(t('tools.kicker'), t('tools.title'), t('tools.sub')),
    el('div', { class: 'filters' }, input, select, allowed),
    body
  ];
}

const logsSignature = (list) => `${list.length}:${list[0]?.id ?? ''}`;

// True while the user is working inside the content area (choosing an option,
// typing, or selecting log text to copy), so polling should not touch the DOM.
function userIsInteracting() {
  const content = $('#content');
  const active = document.activeElement;
  if (active && content.contains(active) && active.matches('select, textarea, input:not([type=checkbox])')) {
    return true;
  }
  const sel = document.getSelection();
  return !!(sel && !sel.isCollapsed && sel.anchorNode && content.contains(sel.anchorNode));
}

function syncLogPolling() {
  clearInterval(logPollTimer);
  logPollTimer = null;
  if (view === 'logs' && logAutoRefresh && !needsLogin) {
    logPollTimer = setInterval(async () => {
      if (document.hidden || view !== 'logs' || busy || needsLogin || userIsInteracting()) return;
      const before = logsSignature(logs);
      const wasEmpty = logs.length === 0;
      try {
        await loadLogs();
      } catch {
        return; // 401 is handled centrally; transient errors retry next tick.
      }
      if (view !== 'logs' || logsSignature(logs) === before) return;
      // The hero's Clear button depends on whether any entries exist.
      if (wasEmpty !== (logs.length === 0) || !$('#log-list')) render();
      else updateLogList();
    }, 3000);
  }
}

function formatLogTime(iso) {
  try {
    return new Date(iso).toLocaleTimeString(getLocale(), { hour12: false });
  } catch {
    return iso;
  }
}

function logRow(item) {
  const [labelKey, cls] = logStatuses[item.status] || [item.status, ''];
  const hasPayload = Boolean(item.argsPreview || item.resultPreview);
  const canReplay = item.action === 'call_tool' && item.argsPreview;
  return el(
    'article',
    { class: 'log-row' },
    el(
      'div',
      { class: 'log-row-head' },
      el(
        'div',
        { class: 'log-main' },
        el(
          'div',
          { class: 'log-title' },
          pill(t('log.source.' + (['admin','playground'].includes(item.source) ? item.source : 'agent'))),
          el('strong', { class: 'mono' }, item.action),
          el('code', { class: 'sub' }, item.target)
        ),
        item.detail ? el('div', { class: 'sub' }, item.detail) : null
      ),
      el(
        'div',
        { class: 'log-meta' },
        pill(t(labelKey), cls),
        el('span', { class: 'mono' }, `${item.durationMs} ms`),
        el('span', { class: 'mono' }, formatLogTime(item.at))
      )
    ),
    hasPayload
      ? el(
          'details',
          {
            class: 'log-details',
            open: openLogDetails.has(item.id),
            on: {
              toggle: (e) => {
                if (e.currentTarget.open) openLogDetails.add(item.id);
                else openLogDetails.delete(item.id);
              }
            }
          },
          el('summary', { 'data-key': 'log-details:' + item.id }, t('logs.detailsToggle')),
          item.argsPreview
            ? el('div', {}, el('div', { class: 'sub' }, t('logs.argsLabel')), el('pre', { class: 'snippet' }, item.argsPreview))
            : null,
          item.resultPreview
            ? el(
                'div',
                {},
                el('div', { class: 'sub' }, t('logs.resultLabel')),
                el('pre', { class: 'snippet' }, item.resultPreview)
              )
            : null,
          // Replay only exact argument previews: a redacted or truncated preview would
          // replay different arguments than the original call.
          canReplay && item.argsLossy === false
            ? btn(
                t('logs.replay'),
                () => {
                  tryArgsCache.set(item.target, item.argsPreview);
                  expandedTools.add(item.target);
                  q = item.target;
                  void switchView('tools');
                },
                'mini',
                'log-replay:' + item.id
              )
            : canReplay
              ? el('p', { class: 'sub log-replay-note' }, t('logs.replayUnavailable'))
              : null
        )
      : null
  );
}

const filteredLogs = () => logs.filter((item) => !logSourceFilter || item.source === logSourceFilter);
const logCountText = (filtered) => t('logs.count', { shown: filtered.length, total: logs.length });

function logListChildren(filtered) {
  return filtered.length ? filtered.map(logRow) : [empty(t('logs.emptyTitle'), t('logs.emptyDesc'))];
}

// Re-render only the log list and its counter, keeping the settings bar, filters and
// open payload panels intact.
function updateLogList() {
  const list = $('#log-list');
  if (!list) return;
  const filtered = filteredLogs();
  preserveFocus(list, () => list.replaceChildren(...logListChildren(filtered)));
  const count = $('#log-count');
  if (count) count.textContent = logCountText(filtered);
}

// Selects may not contain the stored value (e.g. a logLimit set via the API);
// show it as an extra option instead of a blank select.
function ensureOption(select, value, label = String(value)) {
  const v = String(value);
  if (![...select.options].some((o) => o.value === v)) select.append(el('option', { value: v }, label));
  select.value = v;
}

function logsView() {
  const filtered = filteredLogs();

  const sourceSelect = el(
    'select',
    {
      'aria-label': t('logs.filterAria'),
      'data-key': 'logs-source',
      class: 'auto-select',
      on: {
        change: (e) => {
          logSourceFilter = e.target.value;
          updateLogList();
        }
      }
    },
    el('option', { value: '' }, t('logs.allSources')),
    el('option', { value: 'agent' }, t('logs.onlyAgent')),
    el('option', { value: 'admin' }, t('log.source.admin')),
    el('option', { value: 'playground' }, t('logs.onlyPlayground'))
  );
  sourceSelect.value = logSourceFilter;

  const currentSettings = state.settings || { logLimit: 200, logDetails: false, idleMinutes: 10 };
  const saveSetting = (e, patch) =>
    run(e, () => request('settings', 'PUT', patch), t('toast.settingsSaved'));

  const limitSelect = el(
    'select',
    {
      class: 'auto-select',
      'aria-label': t('logs.maxEntries'),
      'data-key': 'setting-logLimit',
      on: { change: (e) => saveSetting(e, { logLimit: Number(e.target.value) }) }
    },
    el('option', { value: '0' }, t('logs.disabled')),
    el('option', { value: '50' }, '50'),
    el('option', { value: '200' }, '200'),
    el('option', { value: '500' }, '500'),
    el('option', { value: '1000' }, '1000')
  );
  ensureOption(limitSelect, currentSettings.logLimit);

  const idleSelect = el(
    'select',
    {
      class: 'auto-select',
      'aria-label': t('logs.idleLabel'),
      'data-key': 'setting-idleMinutes',
      on: { change: (e) => saveSetting(e, { idleMinutes: Number(e.target.value) }) }
    },
    el('option', { value: '0' }, t('logs.idleOff')),
    el('option', { value: '5' }, t('logs.idleMin', { m: 5 })),
    el('option', { value: '10' }, t('logs.idleMin', { m: 10 })),
    el('option', { value: '30' }, t('logs.idleMin', { m: 30 })),
    el('option', { value: '60' }, t('logs.idleMin', { m: 60 }))
  );
  ensureOption(idleSelect, currentSettings.idleMinutes, t('logs.idleMin', { m: currentSettings.idleMinutes }));

  const detailsCheck = el(
    'label',
    { class: 'check' },
    el('input', {
      type: 'checkbox',
      'data-key': 'setting-logDetails',
      checked: currentSettings.logDetails,
      on: { change: (e) => saveSetting(e, { logDetails: e.target.checked }) }
    }),
    t('logs.recordDetails')
  );

  const settingsBar = el(
    'div',
    { class: 'settings-bar' },
    el('label', { class: 'settings-field' }, t('logs.maxEntries'), limitSelect),
    detailsCheck,
    el('label', { class: 'settings-field' }, t('logs.idleLabel'), idleSelect)
  );

  const autoCheck = el(
    'label',
    { class: 'check' },
    el('input', {
      type: 'checkbox',
      'data-key': 'logs-auto',
      checked: logAutoRefresh,
      on: {
        change: (e) => {
          logAutoRefresh = e.target.checked;
          syncLogPolling();
        }
      }
    }),
    t('logs.autoRefresh')
  );

  return [
    hero(
      t('logs.kicker'),
      t('logs.title'),
      t('logs.sub'),
      actions(
        autoCheck,
        btn(t('logs.refresh'), (e) => run(e, () => loadLogs(), t('toast.logsRefreshed')), '', 'logs-refresh'),
        logs.length
          ? btn(
              t('logs.clear'),
              (e) => {
                pendingFocusKey = 'logs-refresh';
                run(e, () => request('logs', 'DELETE'), t('toast.logsCleared'));
              },
              'danger',
              'logs-clear'
            )
          : null
      )
    ),
    settingsBar,
    panel(
      t('logs.panel'),
      actions(sourceSelect, el('span', { class: 'sub', id: 'log-count' }, logCountText(filtered))),
      el('div', { id: 'log-list' }, logListChildren(filtered))
    )
  ];
}

function meta() {
  const areas = {};
  const cards = state.meta.map((m) => {
    const input = el('textarea', {
      'aria-label': m.name,
      rows: 3,
      maxlength: 2400,
      value: state.descriptions[m.name]
    });
    areas[m.name] = input;
    return panel(
      m.title,
      el('code', { class: 'sub' }, m.name),
      el(
        'div',
        { class: 'inside' },
        el('p', {}, m.name === 'call_tool' ? t('meta.callToolNote') : t('meta.otherNote')),
        input
      )
    );
  });
  const save = btn(
    t('meta.save'),
    (e) =>
      run(
        e,
        () =>
          request(
            'descriptions',
            'PUT',
            Object.fromEntries(Object.entries(areas).map(([k, v]) => [k, v.value]))
          ),
        t('toast.metaSaved')
      ),
    'primary',
    'meta-save'
  );
  const fill = btn(
    t('meta.reset'),
    () => {
      for (const [k, v] of Object.entries(areas)) v.value = state.defaults[k];
      toast(t('toast.metaFilled'));
    },
    '',
    'meta-reset'
  );
  const reminderPanel = panel(
    t('meta.reminderTitle'),
    pill(t('meta.fingerprint', { fp: state.fingerprint || '—' }), 'ok'),
    el(
      'div',
      { class: 'inside' },
      el('p', {}, t('meta.reminderDesc')),
      el('pre', { class: 'snippet' }, state.serverReminder || t('meta.reminderEmpty'))
    )
  );
  return [
    hero(t('meta.kicker'), t('meta.title'), t('meta.sub'), save),
    el('div', { class: 'stack' }, reminderPanel, ...cards),
    hint(t('meta.hint')),
    fill
  ];
}

function copyEndpoint(url, key) {
  return btn(
    t('clients.copyEndpoint'),
    async () => {
      try {
        await navigator.clipboard.writeText(url);
        toast(t('toast.copied'));
      } catch {
        toast(t('toast.copyFailed'), true);
      }
    },
    'mini primary',
    key
  );
}

function clients() {
  const remoteUrl = state.remoteEndpoint;
  const tokenBox = el('div');
  const setupPanel = panel(
    t('clients.setupTitle'),
    actions(
      copyEndpoint(remoteUrl, 'copy-endpoint'),
      state.mode === 'remote'
        ? asyncBtn(
            t('clients.logout'),
            async () => {
              await request('auth/logout', 'POST');
              location.reload();
            },
            'mini',
            'logout'
          )
        : null
    ),
    el(
      'div',
      { class: 'inside' },
      el('pre', { class: 'snippet' }, remoteUrl),
      el('p', {}, t('clients.authHint')),
      el(
        'div',
        { class: 'token-controls' },
        actions(
          asyncBtn(
            t('clients.showToken'),
            async () => {
              const res = await request('token', 'POST');
              tokenBox.replaceChildren(el('pre', { class: 'snippet' }, res.token));
              try {
                await navigator.clipboard.writeText(res.token);
                toast(t('toast.tokenCopied'));
              } catch {
                toast(t('toast.tokenShown'));
              }
            },
            'mini',
            'token-show'
          ),
          asyncBtn(
            t('clients.rotateToken'),
            async () => {
              if (!confirm(t('clients.confirmRotate'))) return;
              const res = await request('token/rotate', 'POST');
              tokenBox.replaceChildren(el('pre', { class: 'snippet' }, res.token));
              toast(t('toast.tokenRotated'));
            },
            'mini danger',
            'token-rotate'
          )
        ),
        tokenBox
      )
    )
  );

  const profilesList = state.profiles || [];
  const profileRows = profilesList.map((pr) => {
    const ids = pr.scope === 'all' ? state.servers.filter(s => s.enabled).map(s => s.id) : pr.servers;
    const grants = pr.toolGrants || {};
    const scopeLabel = pr.scope === 'all' ? t('profiles.allServers')
      : !ids.length ? t('profiles.noServers')
      : ids.length === 1 ? ids[0] : t('profiles.connections', { count: ids.length });
    const summary = [
      scopeLabel,
      Object.keys(grants).length ? t('profiles.rules', { count: Object.keys(grants).length }) : '',
      pr.skillIds.length ? t('profiles.skills', { count: pr.skillIds.length }) : ''
    ].filter(Boolean).join(' · ');
    const endpoint = remoteUrl + '/' + pr.id;
    const tokOut = el('div');
    const showToken = (value) => {
      const snippet = el('pre', { class: 'snippet' }, value);
      const close = btn(t('dialog.close'), () => tokOut.replaceChildren(), 'mini');
      tokOut.replaceChildren(snippet, close);
      setTimeout(() => { snippet.remove(); close.remove(); }, 60000);
    };
    const more = btn('⋯', () => {
      extra.hidden = !extra.hidden;
      more.setAttribute('aria-expanded', String(!extra.hidden));
    }, 'mini profile-more', 'profile-more:' + pr.id);
    more.title = t('profiles.more', { name: pr.label });
    more.setAttribute('aria-label', more.title);
    more.setAttribute('aria-expanded', 'false');
    const extra = el('div', { class: 'profile-extra', hidden: '', on: {
      keydown: e => {
        if (e.key === 'Escape') { more.click(); more.focus(); }
      }
    } },
      actions(
        asyncBtn(
          t('profiles.rotate'),
          async () => {
            if (!confirm(t('clients.confirmRotate'))) return;
            const res = await request(`profiles/${pr.id}/rotate`, 'POST');
            showToken(res.token);
            toast(t('toast.profileRotated'));
          },
          'mini',
          'profile-rotate:' + pr.id
        ),
        btn(
          t('profiles.delete'),
          (e) => {
            if (!confirm(t('profiles.confirmDelete', { id: pr.id }))) return;
            pendingFocusKey = 'profile-add';
            run(e, () => request('profiles/' + pr.id, 'DELETE'), t('toast.profileDeleted'));
          },
          'mini danger',
          'profile-delete:' + pr.id
        )
      )
    );
    return el(
      'article', { class: 'row profile-row' },
      el('div', { class: 'profile-info' },
        el('div', { class: 'row-heading' },
          el('h3', {}, pr.label), pill(t('profiles.' + pr.toolMode)), el('span', { class: 'mono sub' }, '/' + pr.id)
        ),
        ids.length || pr.skillIds.length
          ? el('details', { class: 'profile-scope' },
              el('summary', {}, summary),
              el('ul', {}, ids.map(id => {
                const tools = grants[id];
                return el('li', {}, el('strong', {}, id), ' · ',
                  !Array.isArray(tools) ? t('profiles.inherit') : tools.join(', ') || t('profiles.none'));
              })),
              pr.skillIds.length ? el('div', {}, t('profiles.skills', { count: pr.skillIds.length }), ' · ', pr.skillIds.join(', ')) : null
            )
          : el('div', { class: 'sub' }, summary),
        pr.description ? el('p', {}, pr.description) : null
      ),
      actions(
        copyEndpoint(endpoint, 'profile-copy:' + pr.id),
        asyncBtn(
          t('profiles.copyToken'),
          async () => {
            const res = await request(`profiles/${pr.id}/token`, 'POST');
            showToken(`${endpoint}\nAuthorization: Bearer ${res.token}`);
            try {
              await navigator.clipboard.writeText(res.token);
              toast(t('toast.profileTokenCopied'));
            } catch {
              toast(t('toast.tokenShown'));
            }
          },
          'mini',
          'profile-token:' + pr.id
        ),
        actionGroup(
          btn(t('profiles.edit'), (e) => openProfileEditor(pr, e.currentTarget), 'mini', 'profile-edit:' + pr.id),
          more
        )
      ),
      extra,
      tokOut
    );
  });

  const profilesPanel = panel(
    t('profiles.title'),
    btn(t('profiles.add'), (e) => openProfileEditor(null, e.currentTarget), 'mini primary', 'profile-add'),
    el('p', { class: 'profile-intro sub' }, t('profiles.sub')),
    profileRows.length ? profileRows : el('div', { class: 'inside' }, el('p', { class: 'sub' }, t('profiles.empty')))
  );

  return [
    hero(t('clients.kicker'), t('clients.title'), t('clients.sub')),
    el('div', { class: 'stack' }, setupPanel, profilesPanel)
  ];
}

function skillOrigin(item) {
  return item.server || (item.link ? item.link.split('/').slice(3,5).join('/') : t(item.imported ? 'skills.upload' : 'skills.local'));
}

function skillImporter() {
  const modes = ['link', 'upload', 'discover'];
  const form = el('div', { class: 'skill-form' });
  const preview = el('div', { class: 'skill-preview', 'aria-live': 'polite' });
  let generation = 0;
  const clear = () => { generation++; preview.replaceChildren(); };
  const switches = modes.map(mode => btn(t('skills.' + mode), () => select(mode), 'mini', 'import-' + mode));

  async function show(data, ticket) {
    preview.replaceChildren(hint(t('skills.loading')));
    try {
      const result = await request('skills/preview', 'POST', data);
      if (ticket !== generation) return;
      if (result.choices) {
        const choice = el('select', { 'aria-label': t('skills.choose') },
          result.choices.map(x => el('option', { value: x.url }, x.label)));
        preview.replaceChildren(hint(t('skills.choose')), el('div', {class:'skill-controls'}, choice,
          asyncBtn(t('skills.preview'), () => show({ link: choice.value }, ++generation), 'primary')));
        return;
      }
      if (result.update) {
        preview.replaceChildren(skillChanges(result,clear));
        return;
      }
      const { entry, version, link, markdown, truncated } = result;
      const names = entry.resources.map(r => decodeURIComponent(r.uri.split('/').slice(4).join('/')));
      preview.replaceChildren(
        el('strong', {}, entry.frontmatter.name), hint(entry.frontmatter.description),
        ...(link ? [el('a', { href: link, target:'_blank', rel:'noopener noreferrer' }, link)] : []),
        el('details', {}, el('summary', {}, t('skills.files', { count: names.length })),
          el('pre', {class:'snippet'}, names.join('\n'))),
        el('pre', {class:'snippet'}, markdown + (truncated ? '\n…' : '')),
        hint(t('skills.pendingHint')),
        actions(btn(t('skills.save'), e => run(e, () => request('skills/import', 'POST', { version }), t('skills.added')), 'primary'),
          btn(t('dialog.close'), clear)));
    } catch (err) {
      if (ticket === generation && !err.handled) preview.replaceChildren(el('p', {role:'alert'}, err.message));
    }
  }

  function select(mode) {
    clear();
    switches.forEach((b,i) => b.setAttribute('aria-pressed', String(modes[i] === mode)));
    if (mode === 'link') {
      const link = el('input', { type:'url', 'aria-label':t('skills.link'), placeholder:'https://skills.sh/vercel-labs/skills/find-skills',
        on: { input: clear } });
      const submit = asyncBtn(t('skills.preview'), () => {
        if (!link.value.trim()) { link.focus(); return; }
        return show({link:link.value.trim()}, ++generation);
      }, 'primary');
      link.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) submit.click(); };
      form.replaceChildren(hint(t('skills.linkHint')), el('div', {class:'skill-controls'}, link, submit));
    } else if (mode === 'upload') {
      const selected = el('div', {class:'skill-selected'});
      function picker(folder) {
        const input = el('input', { type:'file', hidden:'', ...(folder ? {webkitdirectory:''} : {accept:'.md'}) });
        input.onchange = () => {
          clear();
          const files = Array.from(input.files);
          input.value = '';
          if (!files.length) return;
          const paths = files.map(f => folder ? f.webkitRelativePath.split('/').slice(1).join('/') : f.name);
          if (!paths.includes('SKILL.md') || files.length > 512 || files.reduce((n,f) => n+f.size, 0) > 16777216 ||
              paths.some(p => p.split('/').some(s => s.startsWith('.') || /^(?:credentials|secrets?|id_rsa|id_ed25519|private[-_]key)(?:\.|$)|\.(?:pem|key|p12|pfx|jks|env)$/i.test(s)))) {
            selected.replaceChildren(el('p', {role:'alert'}, t('skills.invalid')));
            return;
          }
          selected.replaceChildren(el('pre', {class:'snippet'}, paths.join('\n')), hint(t('skills.uploadHint')),
            asyncBtn(t('skills.send'), async () => {
              const ticket = ++generation;
              const payload = [];
              for (const [i,file] of files.entries()) {
                const bytes = new Uint8Array(await file.arrayBuffer());
                let text = '';
                for (let j=0; j<bytes.length; j+=16384) text += String.fromCharCode(...bytes.subarray(j,j+16384));
                payload.push({path:paths[i],data:btoa(text)});
              }
              if (ticket === generation) await show({files:payload}, ticket);
            }, 'primary'));
        };
        return [input, btn(t(folder ? 'skills.folder' : 'skills.file'), () => input.click())];
      }
      form.replaceChildren(hint(t('skills.fileHint')), actions(picker(true), picker(false)), selected);
    } else {
      const source = el('select', { 'aria-label': t('skills.source') },
        el('option', { value: '' }, t('skills.local')),
        state.servers.filter(s => s.transport === 'http' && s.enabled)
          .map(s => el('option', { value: s.id }, s.label + ' (' + s.id + ')')));
      const uri = el('input', { placeholder: 'skill://…/SKILL.md', 'aria-label': t('skills.uri'), hidden: '' });
      const info = hint('');
      const refresh = btn(t('skills.refresh'), e => run(e, () => request('skills/refresh', 'POST', {
        server: source.value || undefined, uri: source.value && uri.value || undefined
      }), out => out.rejected.length ? t('skills.rejected', { names: out.rejected.join(', ') }) : t('toast.refreshed')), 'primary');
      source.onchange = () => {
        uri.hidden = !source.value;
        uri.value = '';
        refresh.disabled = !source.value && !state.skillsRootConfigured;
        info.textContent = t(source.value ? 'skills.remote' : refresh.disabled ? 'skills.setup' : 'skills.configured');
      };
      source.onchange();
      form.replaceChildren(info, el('div', { class:'skill-controls' }, source, uri, refresh));
    }
  }
  select('link');
  return panel(t('skills.add'), null, el('div', {class:'inside skill-import'},
    el('div', {class:'skill-switch', role:'group', 'aria-label':t('skills.source')}, switches), form, preview));
}

function skillChanges(result, close, rollback = false) {
  const {version, update} = result;
  const {files, current, profiles, approved, expected, id} = update;
  if (!files.length) return actions(pill(t('skills.current'), 'ok'), btn(t('dialog.close'), close, 'mini'));
  const fileRows = files.map((file, idx) => {
    const kind = file.kind;
    const hashes = [file.oldHash, file.newHash].filter(Boolean).join(' → ');
    return el('details', {class:'change-file',open: idx === 0 && kind === 'text'},
      el('summary', {}, el('span', {class:'change-label ' + file.status}, t('skills.' + file.status + (file.status === 'modified' ? '' : 'File'))),
        el('code', {}, file.path), el('span', {class:'sub'}, ' · ' + file.before + ' → ' + file.after + ' B')),
      kind === 'text' ? el('pre', {class:'snippet change-code',dir:'ltr'},
        el('span', {class:'sub'}, '@@ ' + file.diff.start + ' @@'),
        file.diff.lines.map(line => el('span', {class:line[0] === '+' ? 'added' : line[0] === '-' ? 'removed' : ''},
          line.endsWith('\n') ? line.slice(0,-1) : line + ' ⏎∅')))
        : hint(t('skills.' + kind)),
      el('details', {class:'hashes'}, el('summary', {}, 'SHA-256'),
        el('div', {class:'sub mono'}, hashes)));
  });
  const label = rollback ? (approved ? 'rollbackApproved' : 'rollback') : (approved ? 'publish' : 'replace');
  return el('div', {class:'skill-diff'},
    el('strong', {}, t(rollback ? 'skills.rollbackReview' : 'skills.diffTitle', {name:result.entry.frontmatter.name})),
    el('div', {class:'mono'}, current.slice(0,12) + ' → ' + version.slice(0,12)),
    hint(t('skills.files', {count:files.length}) + ' · ' + t('skills.profiles', {names:profiles.join(', ') || '—'})),
    fileRows, hint(t(approved ? 'skills.liveHint' : 'skills.pendingHint')),
    actions(btn(t('skills.' + label), e => run(e, () => request('skills/' + id + '/apply','POST',{version,expected}),
      t('skills.switched')), 'primary'), btn(t('dialog.close'),close)));
}

function skillCheckButton(id) {
  return btn(t(id ? 'skills.check' : 'skills.checkAll'), e => {
    e.currentTarget.textContent = t('skills.checking');
    return run(e, () => request(id ? 'skills/' + id + '/check' : 'skills/check','POST',{}),
      ({results}) => t('skills.checked', {
        count:results.length, updates:results.filter(r => r.status === 'available').length,
        failed:results.filter(r => r.status === 'failed').length
      }));
  }, 'mini', 'check-' + (id || 'all'));
}

function skillRow(item) {
  const route = 'skills/' + item.id;
  const details = el('div', {class:'skill-review'});
  const close = () => details.replaceChildren();
  const approve = version => btn(t('skills.approve'), e =>
    run(e, () => request(route + '/approve','POST',{version}), t('skills.granted')),
    'mini primary', 'approve-' + item.id);
  const review = asyncBtn(t('skills.inspect'), async () => {
    const {entry, version, markdown} = await request(route);
    const files = entry.resources.map(r => decodeURIComponent(r.uri.split('/').slice(4).join('/')));
    details.replaceChildren(
      hint(t('skills.warning')),
      el('details', {}, el('summary', {}, t('skills.files', {count:files.length})),
        el('pre', {class:'snippet'}, files.join('\n'))),
      ...(markdown ? [el('details', {}, el('summary', {}, 'SKILL.md'), el('pre', {class:'snippet'}, markdown))] : []),
      el('details', {}, el('summary', {}, t('skills.manifest')),
        el('pre', {class:'snippet'}, JSON.stringify(entry, null, 2))),
      actions(item.state === 'changed' ? approve(version) : null, btn(t('dialog.close'), close, 'mini')));
  }, 'mini', 'inspect-' + item.id);

  const remove = item.state === 'pending';
  const danger = btn(t(remove ? 'skills.remove' : 'skills.revoke'), e => {
    if (!confirm(t(remove ? 'skills.removeConfirm' : 'skills.confirm', {name:item.name}))) return;
    run(e, () => remove ? request(route,'DELETE') : request(route + '/revoke','POST'),
      t(remove ? 'skills.removed' : 'skills.saved'));
  }, 'mini danger');
  const compare = async target => {
    details.replaceChildren(hint(t('skills.loading')));
    try {
      const result = await request('skills/preview','POST',{id:item.id,target});
      details.replaceChildren(skillChanges(result,close,!!target));
    } catch (e) { close(); throw e; }
  };
  const history = item.history?.length ? btn(t('skills.history'), () => {
    details.replaceChildren(el('strong',{},t('skills.historyHint')),
      ...item.history.map(version => actions(el('code', {}, version.slice(0,12)),
        asyncBtn(t('skills.compare'), () => compare(version), 'mini'))),
      btn(t('dialog.close'),close,'mini'));
  },'mini') : null;
  const check = item.check;
  const available = check?.status === 'available';
  const secondary = actions(item.link ? skillCheckButton(item.id) : null, history, !remove || item.imported ? danger : null);
  secondary.hidden = true;
  const manage = btn(t('skills.manage'), () => {
    secondary.hidden = !secondary.hidden;
    manage.setAttribute('aria-expanded',String(!secondary.hidden));
  }, 'mini');
  manage.setAttribute('aria-expanded','false');
  return el('article', {class:'inside'},
    el('div',{class:'skill-row-head'},
      actions(el('b',{},item.name), pill(t('skills.'+item.state),item.state === 'approved' ? 'ok' : 'warn'),
        check ? pill(t('skills.'+check.status), available ? 'warn' : check.status === 'failed' ? 'bad' : '') : null),
      actions(remove ? approve(item.version) : null,
        available ? asyncBtn(t('skills.diff'), () => compare(), remove ? 'mini' : 'mini primary') : null,
        actionGroup(review, secondary.childElementCount ? manage : null))),
    secondary,
    item.description ? el('p',{},item.description) : null,
    el('div',{class:'skill-meta sub'},
      item.link ? el('a',{href:item.link, target:'_blank', rel:'noopener noreferrer'}, item.link.split('/').slice(3,5).join('/')) : el('span',{},skillOrigin(item)),
      item.version ? el('code', {title:item.version},item.version.slice(0,12)) : null,
      item.fileCount ? el('span',{},t('skills.files',{count:item.fileCount})) : null,
      el('span',{},t('skills.profiles',{names:item.profiles.join(', ') || '—'})),
      check ? el('span',{},t('skills.lastCheck',{time:new Date(check.at).toLocaleString(getLocale())})) : null),
    check?.error ? el('p',{role:'alert'},check.error) : null,
    details);
}

function skillsView() {
  const linked = state.skills.filter(s => s.link);
  const updates = linked.filter(s => s.check?.status === 'available').length;
  const catalog = el('div');
  const search = el('input', {type:'search',placeholder:t('skills.search'),'aria-label':t('skills.search')});
  const filter = el('select', {'aria-label':t('skills.filter')},
    ['all','available','pending','approved','failed'].map(k => el('option',{value:k}, t('skills.'+k))));
  const rows = state.skills.map(skillRow);
  const none = el('p', {class:'skill-empty',hidden:''}, t('skills.noMatches'));
  function narrow() {
    const needle = search.value.trim().toLowerCase();
    rows.forEach((row,i) => {
      const item = state.skills[i];
      row.hidden = (!['all',item.state,item.check?.status].includes(filter.value) ||
        ![item.name,item.link,item.server,item.description,...item.profiles].join(' ').toLowerCase().includes(needle));
    });
    none.hidden = rows.some(row => !row.hidden);
  }
  search.oninput = filter.onchange = narrow;
  const schedule = el('input', {type:'checkbox',checked:state.skillAutoCheck});
  schedule.onchange = e => run(e, () => request('skills/schedule','POST',{enabled:schedule.checked}),t('skills.scheduleSaved'));
  const tools = el('div',{class:'skill-toolbar'},
    search,filter,linked.length ? el('label',{},schedule,t('skills.daily')) : null);
  catalog.append(...rows,none);
  return [
    hero(t('skills.kicker'),t('nav.skills'),t('skills.sub')),
    el('div',{class:'stack skill-stack'},skillImporter(),
      panel(t('skills.catalog') + ' · ' + rows.length,
        actions(updates ? pill(t('skills.updates',{count:updates}),'warn') : null, linked.length ? skillCheckButton() : null),
        rows.length ? [tools,catalog] : el('p',{class:'skill-empty'},t('skills.empty'))))
  ];
}

function render() {
  if (needsLogin) {
    renderLogin();
    return;
  }
  $('#crumb').textContent = t(routeKeys[view]);
  for (const b of document.querySelectorAll('nav button')) {
    if (b.dataset.view === view) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  const views = { sources, tools, logs: logsView, meta, clients, skills: skillsView };
  const content = $('#content');
  preserveFocus(content, () => content.replaceChildren(...views[view]()));
  content.removeAttribute('aria-busy');
  syncDiscovery();
}

// Dialogs remember the control that opened them by node and by data-key, so focus can
// return to the logically same control even after a save re-rendered the view.
let originKey;
function rememberOrigin(button) {
  originButton = button;
  originKey = button?.dataset?.key;
}
function returnFocus() {
  if (originButton?.isConnected) originButton.focus();
  else findByKey(document, originKey)?.focus();
}

// Connection editor dialog
const dialog = $('#dialog');
const form = $('#form');
const f = (name) => form.elements.namedItem(name);
const headerList = $('#headers-list');

function addHeader(name = '', saved = false) {
  const nameInput = el('input', { type: 'text', maxlength: 80, placeholder: 'x-api-key' });
  nameInput.value = name;
  const valueInput = el('input', {
    type: 'password', maxlength: 8192, autocomplete: 'new-password',
    placeholder: saved ? t('dialog.headerSaved') : ''
  });
  const row = el('div', { class: 'header-row' }, [
    el('label', {}, [t('dialog.headerName'), nameInput]),
    el('label', {}, [t('dialog.headerValue'), valueInput]),
    btn(t('dialog.removeHeader'), () => row.remove())
  ]);
  headerList.append(row);
  return nameInput;
}

$('#add-header').onclick = () => addHeader().focus();

function transport() {
  const type = f('transport').value;
  const std = type === 'stdio';
  const sse = type === 'sse';
  const isPrivate = f('privateUrl').checked;
  $('#stdio').hidden = !std;
  $('#http').hidden = std;
  $('#headers-wrap').hidden = type !== 'http';
  f('toolTimeoutSeconds').disabled = std;
  f('command').required = std;
  f('url').required = !std && !(isPrivate && editing?.privateUrl);
  f('url').type = isPrivate ? 'password' : 'text';
  f('url').autocomplete = isPrivate ? 'new-password' : 'off';
  f('url').placeholder = isPrivate && editing?.privateUrl ? '' : sse ? 'https://example.com/sse' : 'https://example.com/mcp';
  f('url').setAttribute('aria-describedby', isPrivate ? 'private-url-hint' : 'http-url-hint');
  $('#http-url-hint').hidden = isPrivate;
  $('#private-url-hint').hidden = !isPrivate;
  const urlLabel = $('#connection-url-label');
  urlLabel.dataset.i18n = sse ? 'dialog.sseUrl' : 'dialog.url';
  urlLabel.textContent = t(urlLabel.dataset.i18n);
  const useBearer = !std && f('authMode').value === 'bearer';
  const tokenStored = editing?.bearerTokenStored;
  $('#bearer-wrap').hidden = !useBearer;
  $('#bearer-saved-hint').hidden = !tokenStored;
  f('bearerToken').required = useBearer && !tokenStored;
  f('bearerToken').setAttribute('aria-describedby', tokenStored ? 'bearer-hint bearer-saved-hint' : 'bearer-hint');
}

function openEditor(s, button, isPrefill = false) {
  editing = isPrefill ? null : s;
  rememberOrigin(button);
  form.reset();
  f('id').readOnly = !!editing;
  for (const k of ['id', 'label', 'description', 'transport', 'command', 'cwd', 'url', 'authMode']) {
    if (s?.[k]) f(k).value = s[k];
  }
  if (!s?.authMode) f('authMode').value = s?.bearerEnv ? 'bearer' : 'none';
  if (s?.bearerEnv) f('bearerToken').value = '${' + s.bearerEnv + '}';
  f('privateUrl').checked = s?.privateUrl === true;
  f('enabled').checked = s ? s.enabled : true;
  f('args').value = s?.args ? JSON.stringify(s.args) : '';
  f('envKeys').value = s?.envKeys?.join(', ') || '';
  f('toolTimeoutSeconds').value = s?.toolTimeoutSeconds || '';
  headerList.replaceChildren();
  const headerFields = Object.entries(s?.headerFields ?? {});
  for (const [name, saved] of headerFields) addHeader(name, saved);
  $('#headers-wrap').open = headerFields.length > 0;
  if (headerFields.length === 1 && !headerFields[0][1]) {
    headerList.querySelector('input[type=password]').setAttribute('data-pending', '');
  }
  $('#form-title').textContent = editing ? t('dialog.editTitle') : t('dialog.addTitle');
  $('#error').textContent = '';
  $('#delete-source')?.remove();
  if (editing) {
    const remove = btn(
      t('dialog.delete'),
      (e) => {
        if (confirm(t('dialog.confirmDelete'))) {
          dialog.close();
          // The edited row disappears, so land focus on a control that always exists.
          pendingFocusKey = 'add-source';
          originKey = 'add-source';
          void run(e, () => request('servers/' + editing.id, 'DELETE'), t('toast.deleted'));
        }
      },
      'danger'
    );
    remove.id = 'delete-source';
    $('#cancel').before(remove);
  }
  transport();
  dialog.showModal();
  // Start on the first editable field rather than the close button.
  (headerList.querySelector('[data-pending]') || (editing ? f('label') : f('id'))).focus();
}

$('#x').onclick = $('#cancel').onclick = () => dialog.close();
dialog.addEventListener('close', () => {
  f('bearerToken').value = '';
  headerList.replaceChildren();
  returnFocus();
});
f('transport').addEventListener('change', transport);
f('authMode').addEventListener('change', transport);
f('privateUrl').addEventListener('change', transport);

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const error = $('#error');
  error.textContent = '';
  let args = [];
  if (f('transport').value === 'stdio') {
    try {
      args = JSON.parse(f('args').value || '[]');
      if (!Array.isArray(args) || args.some((x) => typeof x !== 'string')) throw Error();
    } catch {
      error.textContent = t('dialog.argsError');
      return;
    }
  }
  const data = {
    ...Object.fromEntries(
      ['id', 'label', 'description', 'transport', 'command', 'cwd', 'url', 'authMode'].map((k) => [
        k,
        f(k).value
      ])
    ),
    args,
    envKeys: f('envKeys').value.split(/[,\s]+/).filter(Boolean),
    privateUrl: f('privateUrl').checked,
    enabled: f('enabled').checked
  };
  if (data.transport !== 'stdio' && data.authMode === 'bearer') data.bearerToken = f('bearerToken').value;
  if (data.transport !== 'stdio') data.toolTimeoutSeconds = f('toolTimeoutSeconds').valueAsNumber || 30;
  if (data.transport === 'http') {
    const entries = new Map();
    for (const row of headerList.children) {
      const [nameInput, valueInput] = row.querySelectorAll('input');
      const name = nameInput.value.trim().toLowerCase();
      if (!name && !valueInput.value) continue;
      if (!name || entries.has(name)) {
        error.textContent = t('dialog.headerNameError');
        return;
      }
      entries.set(name, valueInput.value || null);
    }
    data.headers = Object.fromEntries(entries);
  }
  const submit = form.querySelector('[type=submit]');
  submit.disabled = true;
  try {
    const r = await (editing ? update(editing, data) : request('servers', 'POST', data));
    const discover = data.enabled && (!editing || r.permissions_reset || !editing.enabled) &&
      Object.values(data.headers ?? {}).some((value) => value !== null);
    dialog.close();
    let discoveryError;
    if (discover) {
      try {
        await request('servers/' + data.id + '/refresh', 'POST');
      } catch (err) {
        discoveryError = err;
      }
    }
    await load();
    render();
    returnFocus();
    if (discoveryError) toast(t('toast.savedDiscoveryError', { error: discoveryError.message }), true);
    else toast(r.permissions_reset ? t('toast.savedReset') : t('toast.saved'));
  } catch (err) {
    if (err.handled) return;
    if (dialog.open) error.textContent = err.message;
    else toast(err.message, true);
  } finally {
    submit.disabled = false;
  }
});

const importDialog = $('#import-dialog');
const importForm = $('#import-form');
const importJson = $('#import-json');
const importError = $('#import-error');

function openImport(button) {
  rememberOrigin(button);
  importForm.reset();
  importError.textContent = '';
  importDialog.showModal();
  importJson.focus();
}

$('#import-x').onclick = $('#import-cancel').onclick = () => importDialog.close();
importDialog.addEventListener('close', () => {
  importForm.reset();
  returnFocus();
});

importForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  importError.textContent = '';
  let payload;
  try {
    payload = JSON.parse(importJson.value);
  } catch {
    importError.textContent = t('import.invalidJson');
    return;
  }
  const submit = importForm.querySelector('[type=submit]');
  submit.disabled = true;
  try {
    const { imported } = await request('servers/import', 'POST', {
      mcpServers: payload?.mcpServers,
      protectRemoteUrls: $('#import-protect-urls').checked
    });
    importDialog.close();
    await load();
    render();
    returnFocus();
    toast(t('import.saved', { count: imported }));
  } catch (err) {
    if (err.handled) return;
    if (importDialog.open) importError.textContent = err.message;
    else toast(err.message, true);
  } finally {
    submit.disabled = false;
  }
});

// Curated templates dialog
const templatesDialog = $('#templates-dialog');
const templatesList = $('#templates-list');

function openTemplates(button) {
  rememberOrigin(button);
  const existingIds = new Set((state.servers || []).map((s) => s.id));
  templatesList.replaceChildren(
    ...(state.templates || []).map((tpl) => {
      const exists = existingIds.has(tpl.id);
      return el(
        'div',
        { class: 'template-card' },
        el(
          'div',
          { class: 'template-card-head' },
          el('strong', {}, tpl.label),
          pill(tpl.transport === 'http' ? (tpl.authMode === 'oauth' ? 'HTTP · OAuth' : 'HTTP') : 'stdio')
        ),
        el('p', {}, tpl.description),
        actions(
          exists
            ? pill(t('templates.added'), 'ok')
            : btn(
                t('templates.use'),
                () => {
                  templatesDialog.close();
                  openEditor(tpl, button, true);
                },
                'mini primary'
              )
        )
      );
    })
  );
  templatesDialog.showModal();
  templatesList.querySelector('button')?.focus();
}

$('#templates-x').onclick = $('#templates-close').onclick = () => templatesDialog.close();
templatesDialog.addEventListener('close', () => returnFocus());

// Access Profile editor dialog
const profileDialog = $('#profile-dialog');
const profileForm = $('#profile-form');
const pf = (name) => profileForm.elements.namedItem(name);
let editingProfile = null;

// Draft rules stay independent of connection selection and never infer
// inheritance from an empty list or a temporarily unavailable catalog.
let grantRows = [];
function connectionGrant(server, grants) {
  const configured = Object.hasOwn(grants, server.id);
  const selected = new Set(configured ? grants[server.id] : []);
  let activeMode, available;
  const label = t('profiles.policy', { server: server.id });
  const policy = el('select', { 'aria-label': label },
    ...['inherit', 'custom', 'none'].map(key => el('option', { value: key }, t('profiles.' + key))));
  policy.value = !configured ? 'inherit' : selected.size ? 'custom' : 'none';
  const mode = pill('');
  const count = el('span', { class: 'sub' });
  const summary = el('summary', {}, el('b', {}, server.label + ' (' + server.id + ')'), count, mode);
  const message = el('div', { class: 'sub', 'aria-live': 'polite' });
  const picker = el('div', { class: 'grant-picker' });
  const row = el('details', { class: 'grant-row' }, summary,
    el('div', { class: 'grant-body' }, policy, message, picker));
  const allows = name => policy.value === 'inherit' || (policy.value === 'custom' && selected.has(name));
  const names = () => [...new Set([...available, ...selected])].sort();
  let ready = false;

  function update() {
    if (activeMode !== pf('toolMode').value) {
      activeMode = pf('toolMode').value;
      const tools = activeMode === 'direct' ? server.directPreview : server.gatewayPreview;
      available = new Set((tools || server.directPreview).map(tool => tool.name));
      picker.replaceChildren();
      ready = false;
    }
    const choice = policy.value;
    mode.textContent = t('profiles.' + choice);
    mode.className = 'pill' + (choice === 'inherit' ? '' : ' warn');
    count.textContent = t('profiles.count', {
      allowed: [...available].filter(allows).length, total: available.size
    });
    const custom = choice === 'custom';
    picker.hidden = !custom;
    message.hidden = custom && selected.size > 0;
    message.textContent = t(custom ? 'profiles.noSelection' : 'profiles.' + choice + 'Hint');
    if (!custom || ready || !row.open) return;
    ready = true;
    const filter = el('input', { type: 'search', placeholder: t('profiles.filter'), 'aria-label': t('profiles.filter') });
    filter.onkeydown = e => { if (e.key === 'Enter') e.preventDefault(); };
    const list = el('div', { class: 'grant-list' });
    const emptyRow = el('span', { class: 'sub' }, t('profiles.noMatch'));
    const items = names().map(name => {
      const box = el('input', { type: 'checkbox', value: name, checked: selected.has(name) });
      box.onchange = () => {
        if (box.checked) selected.add(name);
        else selected.delete(name);
      };
      const item = el('label', { class: 'check' }, box, el('span', { class: 'mono' }, name),
        available.has(name) ? null : pill(t('profiles.unavailable'), 'warn'));
      return { name, box, item };
    });
    function match() {
      const query = filter.value.trim().toLowerCase();
      for (const { name, item } of items) item.hidden = !name.toLowerCase().includes(query);
      emptyRow.hidden = items.some(({ item }) => !item.hidden);
    }
    filter.oninput = match;
    list.append(...items.map(({ item }) => item), emptyRow);
    function changeAll(checked) {
      for (const { name, box, item } of items) {
        if (item.hidden || (checked && !available.has(name))) continue;
        box.checked = checked;
        box.onchange();
      }
      updateProfileScope();
    }
    picker.append(filter, actions(
      btn(t('profiles.allNow'), () => changeAll(true), 'mini'),
      btn(t('profiles.clearTools'), () => changeAll(false), 'mini')
    ), list);
    match();
  }
  row.ontoggle = update;
  return {
    id: server.id, row, update, allows,
    value: () => policy.value === 'inherit' ? undefined : policy.value === 'none' ? [] : [...selected].sort()
  };
}

function openProfileEditor(pr, button) {
  editingProfile = pr;
  rememberOrigin(button);
  profileForm.reset();
  pf('id').readOnly = !!pr;
  pf('scope').value = pr?.scope || 'selected';
  pf('toolMode').value = pr?.toolMode || 'gateway';
  if (pr) {
    pf('id').value = pr.id;
    pf('label').value = pr.label || '';
    pf('description').value = pr.description || '';
  }
  $('#profile-title').textContent = pr ? t('profiles.dialogEdit') : t('profiles.dialogAdd');
  $('#profile-error').textContent = '';
  const selected = new Set(pr?.servers || []);
  $('#profile-servers').replaceChildren(
    ...(state.servers || []).map((s) =>
      el(
        'label',
        { class: 'check' },
        el('input', { type: 'checkbox', name: 'srv', value: s.id, checked: selected.has(s.id) }),
        `${s.label} (${s.id})`
      )
    )
  );
  const filter = $('#profile-connection-filter');
  filter.hidden = state.servers.length < 6;
  filter.onkeydown = e => { if (e.key === 'Enter') e.preventDefault(); };
  filter.oninput = updateProfileScope;
  grantRows = state.servers.map(s => connectionGrant(s, pr?.toolGrants || {}));
  $('#grant-rows').replaceChildren(...grantRows.map(g => g.row));
  const options = state.skills.filter(x => x.state === 'approved' || pr?.skillIds.includes(x.id));
  $('#profile-skills-section').hidden = !options.length;
  $('#profile-skills').replaceChildren(...options.map(x => el('label', { class: 'check' },
    el('input', { type: 'checkbox', name: 'skill', value: x.id, checked: pr?.skillIds.includes(x.id) || false }),
    x.name + ' (' + (skillOrigin(x)) + ')')));
  updateProfileScope();
  profileDialog.showModal();
  (pr ? pf('label') : pf('id')).focus();
}

// Keep configured order and any saved IDs missing from this catalog snapshot.
function profileSelection(name, previous = []) {
  const selected = new Set(previous);
  for (const box of profileForm.querySelectorAll(`input[name="${name}"]`)) {
    if (box.checked) selected.add(box.value);
    else selected.delete(box.value);
  }
  return [...selected];
}

function updateProfileScope() {
  const direct = pf('toolMode').value === 'direct';
  const all = pf('scope').value === 'all';
  $('#profile-server-fields').hidden = all;
  $('#direct-details').hidden = !direct;
  const selected = new Set(profileSelection('srv', editingProfile?.servers));
  const filter = $('#profile-connection-filter');
  filter.hidden = state.servers.length < 6;
  const query = filter.hidden ? '' : filter.value.trim().toLowerCase();
  const labels = $('#profile-servers').children;
  for (const [index, grant] of grantRows.entries()) {
    const filtered = !labels[index].textContent.toLowerCase().includes(query);
    labels[index].hidden = filtered;
    grant.row.hidden = filtered || (!all && !selected.has(grant.id));
    if (!grant.row.hidden) grant.update();
  }
  $('#profile-no-results').hidden = !query || [...labels].some(label => !label.hidden);
  $('#profile-grants').hidden = !grantRows.some(g => !g.row.hidden);
  if (!direct) return;
  const names = [];
  let bytes = 0, total = 0;
  for (const [index, grant] of grantRows.entries()) {
    if (!all && !selected.has(grant.id)) continue;
    const server = state.servers[index];
    total += server.tools.length;
    for (const tool of server.directPreview) {
      if (!grant.allows(tool.name)) continue;
      const name = all || selected.size > 1 ? tool.qualifiedName : tool.name;
      names.push(name);
      bytes += tool.bytes + name.length - tool.name.length;
    }
  }
  $('#direct-preview').textContent = [
    t('profiles.preview', { count: names.length, bytes, pending: total - names.length }),
    ...names.sort()
  ].join(' · ');
}

profileForm.addEventListener('change', updateProfileScope);
$('#profile-x').onclick = $('#profile-cancel').onclick = () => profileDialog.close();
profileDialog.addEventListener('close', () => returnFocus());

profileForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const errNode = $('#profile-error');
  errNode.textContent = '';
  const servers = profileSelection('srv', editingProfile?.servers);
  const toolGrants = { ...editingProfile?.toolGrants };
  for (const grant of grantRows) {
    const names = grant.value();
    if (names === undefined) delete toolGrants[grant.id];
    else toolGrants[grant.id] = names;
  }
  const payload = {
    toolGrants,
    id: pf('id').value,
    label: pf('label').value,
    description: pf('description').value,
    skillIds: profileSelection('skill', editingProfile?.skillIds),
    toolMode: pf('toolMode').value,
    scope: pf('scope').value,
    servers
  };
  const submit = profileForm.querySelector('[type=submit]');
  submit.disabled = true;
  try {
    if (editingProfile) {
      const { scope, servers, toolMode, toolGrants = {}, skillIds = [] } = editingProfile;
      payload.expectedAccess = { scope, servers, toolMode, toolGrants, skillIds };
      await request('profiles/' + editingProfile.id, 'PUT', payload);
    } else {
      await request('profiles', 'POST', payload);
    }
    profileDialog.close();
    await load();
    render();
    returnFocus();
    toast(t('toast.profileSaved'));
  } catch (err) {
    if (err.handled) return;
    if (editingProfile && err.status === 409) {
      errNode.replaceChildren(t('profiles.conflict'), asyncBtn(t('profiles.refresh'), async () => {
        await load();
        profileDialog.close();
        render();
      }, 'mini'));
      errNode.scrollIntoView({ block: 'nearest' });
    } else if (profileDialog.open) errNode.textContent = err.message;
    else toast(err.message, true);
  } finally {
    submit.disabled = false;
  }
});

const restoreDialog = $('#restore-dialog');
const restoreForm = $('#restore-form');
const restoreFile = $('#restore-file');
const restoreError = $('#restore-error');

function openRestore(button) {
  rememberOrigin(button);
  restoreForm.reset();
  restoreError.textContent = '';
  restoreDialog.showModal();
  restoreFile.focus();
}

$('#restore-x').onclick = $('#restore-cancel').onclick = () => restoreDialog.close();
restoreDialog.addEventListener('close', () => returnFocus());

restoreForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const file = restoreFile.files[0];
  if (!file || !confirm(t('backup.confirm'))) return;
  const submit = restoreForm.querySelector('[type=submit]');
  submit.disabled = true;
  restoreError.textContent = '';
  try {
    const raw = await file.text();
    let backup;
    try {
      backup = JSON.parse(raw);
    } catch {
      throw new Error(t('backup.invalidJson'));
    }
    await request('restore', 'POST', backup);
    restoreDialog.close();
    await load();
    render();
    returnFocus();
    toast(t('backup.restored'));
  } catch (err) {
    if (err.handled) return;
    if (restoreDialog.open) restoreError.textContent = err.message;
    else toast(err.message, true);
  } finally {
    submit.disabled = false;
  }
});

// Language switcher
const langSelect = $('#lang-select');
for (const loc of LOCALES) {
  langSelect.append(el('option', { value: loc.code }, loc.label));
}
langSelect.addEventListener('change', async (e) => {
  await setLocale(e.target.value, true);
  applyStaticTranslations();
  updateInstanceChrome();
  if (state || needsLogin) render();
});

async function switchView(nextView, pushHash = true) {
  if (!Object.hasOwn(routeKeys, nextView) || !state || needsLogin) return;
  const navigation = ++viewNavigation;
  // Read the last known state on navigation. Admin reads never probe upstreams.
  const needsCatalog = nextView === 'tools' && state.toolNamesOnly;
  const checkRecovery = ['sources', 'tools', 'clients'].includes(nextView) &&
    state.servers.some(s => s.status === 'stale' || s.status === 'error');
  if (needsCatalog || checkRecovery) {
    try {
      const next = await request(nextView !== 'tools' && state.toolNamesOnly ? summaryStateRoute : 'state');
      if (navigation !== viewNavigation || needsLogin) return;
      applyState(next);
    } catch (err) {
      if (navigation === viewNavigation) failToast(err);
      return;
    }
  }
  view = nextView;
  if (pushHash && location.hash !== '#' + view) {
    history.replaceState(null, '', '#' + view);
  }
  if (view === 'logs') {
    try {
      await loadLogs();
    } catch (err) {
      failToast(err);
      if (err.handled) return;
    }
  }
  syncLogPolling();
  render();
}

document.querySelector('nav').addEventListener('click', (e) => {
  const b = e.target.closest('[data-view]');
  if (b) void switchView(b.dataset.view);
});

window.addEventListener('hashchange', () => {
  const next = location.hash.slice(1);
  if (Object.hasOwn(routeKeys, next)) {
    void switchView(next, false);
  }
});

document.addEventListener('keydown', (e) => {
  if (
    e.key === '/' &&
    view === 'tools' &&
    !dialog.open &&
    !importDialog.open &&
    !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)
  ) {
    e.preventDefault();
    document.querySelector('input[type="search"]')?.focus();
  }
});

function renderLogin() {
  needsLogin = true;
  clearInterval(logPollTimer);
  logPollTimer = null;
  clearTimeout(discoveryTimer);
  for (const open of document.querySelectorAll('dialog[open]')) open.close();
  updateInstanceChrome();
  const pwd = el('input', {
    type: 'password',
    required: true,
    autocomplete: 'current-password',
    placeholder: t('login.placeholder')
  });
  const errEl = el('p', { class: 'err', role: 'alert' });
  const submit = el('button', { type: 'submit', class: 'primary' }, t('login.submit'));
  const loginForm = el(
    'form',
    {
      class: 'login-card',
      on: {
        submit: async (e) => {
          e.preventDefault();
          errEl.textContent = '';
          submit.disabled = true;
          try {
            await request('auth/login', 'POST', { password: pwd.value });
            await boot();
          } catch (err) {
            errEl.textContent = err.message;
          } finally {
            submit.disabled = false;
          }
        }
      }
    },
    el('div', { class: 'kicker' }, t('login.kicker')),
    el('h2', {}, t('login.title')),
    el('p', { class: 'sub' }, t('login.sub')),
    el('label', {}, t('login.password'), pwd),
    errEl,
    actions(submit)
  );
  $('#crumb').textContent = t('login.title');
  $('#content').replaceChildren(el('div', { class: 'login-wrap' }, loginForm));
  $('#content').removeAttribute('aria-busy');
  pwd.focus();
}

async function boot() {
  const initialLang = detectLocale();
  await setLocale(initialLang, false);
  langSelect.value = getLocale();
  applyStaticTranslations();
  try {
    await load(view === 'tools' ? 'state' : summaryStateRoute);
    if (view === 'logs') await loadLogs();
    syncLogPolling();
    render();
  } catch (e) {
    if (e.status === 401 || e.authRequired) {
      if (!needsLogin) renderLogin();
    } else {
      $('#content').replaceChildren(
        empty(t('error.offlineTitle'), e.message, btn(t('error.retry'), () => location.reload()))
      );
    }
  }
}

await boot();
