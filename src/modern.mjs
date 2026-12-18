// HTTP binding for stateless MCP. Keep the session-based SDK on its own path.
import { APP_NAME, APP_VERSION, rec } from './config.mjs';
import { SUPPORTED_PROTOCOL_VERSIONS } from '@modelcontextprotocol/sdk/types.js';

export const revision = '2026-07-28';
export const extension = 'io.modelcontextprotocol/skills';
const prefix = 'io.modelcontextprotocol/';
const versions = [revision, ...SUPPORTED_PROTOCOL_VERSIONS];
const info = { name: APP_NAME, version: APP_VERSION };
const cache = { ttlMs: 0, cacheScope: 'private' };

export function modernRequest(headers, request) {
  return headers['mcp-protocol-version'] === revision || request?.method === 'server/discover' ||
    request?.method?.startsWith?.('skills/') || request?.params?._meta?.[prefix + 'protocolVersion'] !== undefined;
}

function nameHeader(value) {
  const encoded = /^=\?base64\?([A-Za-z0-9+/]+=*)\?=$/.exec(value);
  if (!encoded) return value;
  const bytes = Buffer.from(encoded[1], 'base64');
  return bytes.toString('base64') === encoded[1] ? bytes.toString() : null;
}

export async function serveModern({ headers, request, json, tools, call, instructions, skills, profile, signal, record }) {
  const { id, method, params } = request || {};
  const error = (status, code, message, data) =>
    json(status, { jsonrpc: '2.0', id: id ?? null, error: { code, message, data } });
  if (request?.jsonrpc !== '2.0' || typeof method !== 'string' ||
      !(typeof id === 'string' || Number.isSafeInteger(id))) return error(400, -32600, 'Invalid request');
  const meta = params?._meta;
  const version = meta?.[prefix + 'protocolVersion'];
  if (!rec(params) || typeof version !== 'string' || !rec(meta?.[prefix + 'clientCapabilities'])) {
    return error(400, -32602, 'Missing protocol metadata');
  }
  const name = method === 'resources/read' ? params.uri : params.name;
  if (headers['mcp-protocol-version'] !== version || headers['mcp-method'] !== method ||
      (['resources/read', 'tools/call', 'prompts/get'].includes(method) &&
       (typeof name !== 'string' || nameHeader(headers['mcp-name']) !== name))) {
    return error(400, -32020, 'MCP header mismatch');
  }
  if (version !== revision) return error(400, -32022, 'Unsupported protocol version', { requested: version, supported: versions });
  const success = result => json(200, { jsonrpc: '2.0', id, result: {
    ...result, resultType: 'complete', ...(method === 'tools/call' ? {} : cache)
  } });
  try {
    switch (method) {
      case 'server/discover':
        return success({
          supportedVersions: versions,
          capabilities: { tools: {}, resources: {}, extensions: { [extension]: {} } },
          _meta: { [prefix + 'serverInfo']: info }, instructions
        });
      case 'tools/list':
        return success(await tools(profile, params.cursor));
      case 'tools/call':
        if (params.arguments !== undefined && !rec(params.arguments)) return error(400, -32602, 'Invalid arguments');
        return success(await call(profile, params, { signal }));
      case 'resources/templates/list':
        return success({ resourceTemplates: [] });
      case 'skills/list':
      case 'skills/get':
      case 'resources/list':
      case 'resources/read':
        {
          const start = Date.now();
          const event = { source: profile ? 'profile:' + profile.id : 'agent', action: method };
          try {
            const result = await skills.request(profile, method, params);
            const target = result.contents?.[0].uri || result.skill?.uri || '';
            record({ ...event, target, status: 'ok', durationMs: Date.now() - start });
            return success(result);
          } catch (error) {
            record({ ...event, target: '', status: 'blocked', durationMs: Date.now() - start });
            throw error;
          }
        }
      default:
        return error(404, -32601, 'Method not found');
    }
  } catch (e) {
    if (e.status === 503) return error(503, -32603, 'Skill request capacity reached');
    if (e.code === -32602 || e.status === 400) return error(400, -32602, 'Invalid parameters or unavailable resource');
    return error(500, -32603, 'Request failed');
  }
}

// Use only the configured endpoint. A skill URI is never a fetch target.
export function remoteReader(cfg, oauth, source) {
  const url = cfg.resolveEndpoint(source);
  const headers = new Headers(source.privateHeaders ? cfg.resolveHeaders(source) : {});
  const bearer = source.authMode === 'oauth' ? oauth.read(source.id).tokens?.access_token : cfg.resolveBearerToken(source);
  if (source.authMode === 'oauth' && !bearer) throw Error('OAuth required');
  if (bearer) headers.set('Authorization', 'Bearer ' + bearer);
  headers.set('content-type', 'application/json');
  headers.set('accept', 'application/json, text/event-stream');
  headers.set('mcp-protocol-version', revision);
  let next = 0;
  return async (method, args = {}) => {
    const id = ++next;
    const h = new Headers(headers);
    h.set('mcp-method', method);
    if (method === 'resources/read') h.set('mcp-name', args.uri);
    const res = await fetch(url, {
      method: 'POST', headers: h, redirect: 'error', signal: AbortSignal.timeout(12000),
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params: { ...args, _meta: {
        [prefix + 'protocolVersion']: revision, [prefix + 'clientCapabilities']: {}, [prefix + 'clientInfo']: info
      } } })
    });
    if (!res.ok) { await res.body?.cancel(); throw Error('Upstream error'); }
    const max = method === 'resources/read' ? 32 * 1024 * 1024 : 4 * 1024 * 1024;
    const stream = res.headers.get('content-type')?.includes('text/event-stream');
    let n = 0, text = '';
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const extract = message => {
      if (message.id !== id || message.jsonrpc !== '2.0' || message.result?.resultType !== 'complete') throw Error('Invalid response');
      return message.result;
    };
    for await (const chunk of res.body) {
      n += chunk.length;
      if (n > max) throw Error('Response too large');
      text += decoder.decode(chunk, { stream: true });
      if (stream) {
        const events = text.split(/\r?\n\r?\n/);
        text = events.pop();
        for (const event of events) {
          const data = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n');
          if (!data) continue;
          const msg = JSON.parse(data);
          if (msg.id === id) return extract(msg);
        }
      }
    }
    return extract(JSON.parse(text + decoder.decode()));
  };
}
