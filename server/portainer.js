'use strict';
// Thin Portainer API client (API key auth). Self-signed HTTPS is accepted (local Portainer).
const http = require('http');
const https = require('https');

const TOKEN = process.env.PORTAINER_TOKEN || '';
const CANDIDATES = (process.env.PORTAINER_URL
  ? [process.env.PORTAINER_URL]
  : ['https://portainer:9443', 'http://portainer:9000', `https://${process.env.HOST_IP || '192.168.0.221'}:9443`, `http://${process.env.HOST_IP || '192.168.0.221'}:9000`]
).map(u => u.replace(/\/+$/, ''));

const insecureAgent = new https.Agent({ rejectUnauthorized: false, keepAlive: true });
const httpAgent = new http.Agent({ keepAlive: true });

let BASE = null;
let endpointId = process.env.PORTAINER_ENDPOINT_ID ? Number(process.env.PORTAINER_ENDPOINT_ID) : null;

function rawRequest(base, method, p, body, timeout = 20000) {
  return new Promise((resolve, reject) => {
    const url = new URL(base + p);
    const lib = url.protocol === 'https:' ? https : http;
    const data = body == null ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const req = lib.request(url, {
      method,
      agent: url.protocol === 'https:' ? insecureAgent : httpAgent,
      headers: {
        'X-API-Key': TOKEN,
        Accept: 'application/json',
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}),
      },
      timeout,
    }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, buffer: Buffer.concat(chunks) }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function resolveBase() {
  if (BASE) return BASE;
  if (!TOKEN) throw new Error('PORTAINER_TOKEN não definido');
  let lastErr = null;
  for (const c of CANDIDATES) {
    try {
      const r = await rawRequest(c, 'GET', '/api/system/status', null, 4000);
      if (r.status < 500) { BASE = c; console.log('[portainer] using', c); return BASE; }
    } catch (e) { lastErr = e; }
  }
  throw new Error('Portainer inacessível (' + CANDIDATES.join(', ') + ')' + (lastErr ? ': ' + lastErr.message : ''));
}

async function req(method, p, body, { raw = false, timeout } = {}) {
  const base = await resolveBase();
  let r;
  try { r = await rawRequest(base, method, p, body, timeout); }
  catch (e) { BASE = null; throw e; }
  if (raw) return r;
  const txt = r.buffer.toString('utf8');
  let json = null;
  try { json = txt ? JSON.parse(txt) : null; } catch (_) { /* not json */ }
  if (r.status >= 400) {
    const msg = (json && (json.message || json.details)) || txt || `HTTP ${r.status}`;
    const err = new Error(`${msg}`.slice(0, 400));
    err.status = r.status;
    throw err;
  }
  return json;
}

async function getEndpointId() {
  if (endpointId) return endpointId;
  const eps = await req('GET', '/api/endpoints');
  const ep = (eps || []).find(e => [1, 2].includes(e.Type) && e.Status === 1) || (eps || [])[0];
  if (!ep) throw new Error('Nenhum environment encontrado no Portainer');
  endpointId = ep.Id;
  return endpointId;
}

const D = async (p) => `/api/endpoints/${await getEndpointId()}/docker${p}`;

// ---------- overview: stacks + containers grouped ----------
async function overview() {
  const eid = await getEndpointId();
  const [stacks, containers] = await Promise.all([
    req('GET', '/api/stacks').catch(() => []),
    req('GET', await D('/containers/json?all=1')),
  ]);
  const groups = new Map();
  for (const s of stacks || []) {
    if (s.EndpointId && s.EndpointId !== eid) continue;
    groups.set(s.Name.toLowerCase(), {
      id: s.Id,
      name: s.Name,
      managed: true,
      git: !!s.GitConfig,
      gitUrl: s.GitConfig ? s.GitConfig.URL : null,
      status: s.Status === 1 ? 'active' : 'inactive',
      type: s.Type === 1 ? 'swarm' : s.Type === 2 ? 'compose' : 'kubernetes',
      created: s.CreationDate,
      updated: s.UpdateDate,
      containers: [],
    });
  }
  const standalone = [];
  for (const c of containers || []) {
    const proj = c.Labels && (c.Labels['com.docker.compose.project'] || c.Labels['com.docker.stack.namespace']);
    const item = {
      id: c.Id,
      name: (c.Names && c.Names[0] || '').replace(/^\//, ''),
      service: c.Labels && c.Labels['com.docker.compose.service'],
      image: c.Image,
      state: c.State,
      status: c.Status,
      created: c.Created,
      ports: (c.Ports || []).filter(p => p.PublicPort).map(p => ({ pub: p.PublicPort, priv: p.PrivatePort, type: p.Type, ip: p.IP }))
        .filter((p, i, a) => a.findIndex(q => q.pub === p.pub && q.type === p.type) === i),
      health: /\((healthy|unhealthy|health: starting)\)/.exec(c.Status || '') ? RegExp.$1 : null,
    };
    if (proj) {
      const key = proj.toLowerCase();
      if (!groups.has(key)) groups.set(key, { id: null, name: proj, managed: false, status: 'active', type: 'compose', containers: [] });
      groups.get(key).containers.push(item);
    } else standalone.push(item);
  }
  const list = [...groups.values()];
  for (const g of list) {
    g.containers.sort((a, b) => a.name.localeCompare(b.name));
    g.running = g.containers.filter(c => c.state === 'running').length;
    g.total = g.containers.length;
    if (g.managed && g.status === 'inactive') g.running = 0;
  }
  list.sort((a, b) => a.name.localeCompare(b.name));
  if (standalone.length) {
    list.push({ id: null, name: 'Sem stack', managed: false, standalone: true, status: 'active', type: 'standalone', containers: standalone.sort((a, b) => a.name.localeCompare(b.name)), running: standalone.filter(c => c.state === 'running').length, total: standalone.length });
  }
  return { endpointId: eid, portainer: BASE, stacks: list };
}

// ---------- containers ----------
async function containerAction(id, action) {
  if (!['start', 'stop', 'restart', 'kill', 'pause', 'unpause'].includes(action)) throw new Error('ação inválida');
  await req('POST', await D(`/containers/${encodeURIComponent(id)}/${action}`), null, { timeout: 60000 });
  return { ok: true };
}

async function containerRecreate(id, pull) {
  const eid = await getEndpointId();
  return req('POST', `/api/docker/${eid}/containers/${encodeURIComponent(id)}/recreate`, { PullImage: !!pull }, { timeout: 300000 });
}

function demux(buf) {
  // Docker multiplexed stream: [stream(1) 0 0 0 size(4 BE)] payload
  if (buf.length >= 8 && buf[0] <= 2 && buf[1] === 0 && buf[2] === 0 && buf[3] === 0) {
    const parts = [];
    let i = 0;
    while (i + 8 <= buf.length) {
      const size = buf.readUInt32BE(i + 4);
      parts.push(buf.slice(i + 8, i + 8 + size));
      i += 8 + size;
    }
    return Buffer.concat(parts).toString('utf8');
  }
  return buf.toString('utf8');
}

async function containerLogs(id, tail = 300) {
  const r = await req('GET', await D(`/containers/${encodeURIComponent(id)}/logs?stdout=1&stderr=1&timestamps=1&tail=${Number(tail) || 300}`), null, { raw: true });
  if (r.status >= 400) throw new Error(r.buffer.toString('utf8').slice(0, 300));
  return demux(r.buffer);
}

async function containerStats(id) {
  const s = await req('GET', await D(`/containers/${encodeURIComponent(id)}/stats?stream=false`), null, { timeout: 15000 });
  if (!s || !s.cpu_stats) return null;
  const cpuDelta = s.cpu_stats.cpu_usage.total_usage - (s.precpu_stats.cpu_usage ? s.precpu_stats.cpu_usage.total_usage : 0);
  const sysDelta = s.cpu_stats.system_cpu_usage - (s.precpu_stats.system_cpu_usage || 0);
  const cpus = s.cpu_stats.online_cpus || (s.cpu_stats.cpu_usage.percpu_usage || []).length || 1;
  const cpu = sysDelta > 0 && cpuDelta > 0 ? (cpuDelta / sysDelta) * cpus * 100 : 0;
  const ms = s.memory_stats || {};
  const cache = ms.stats ? (ms.stats.inactive_file != null ? ms.stats.inactive_file : ms.stats.cache || 0) : 0;
  const mem = Math.max(0, (ms.usage || 0) - cache);
  let rx = 0, tx = 0;
  for (const n of Object.values(s.networks || {})) { rx += n.rx_bytes; tx += n.tx_bytes; }
  return { cpu, mem, memLimit: ms.limit || 0, rx, tx };
}

// ---------- stacks ----------
async function stackGet(id) { return req('GET', `/api/stacks/${Number(id)}`); }

async function stackFile(id) {
  const [s, f] = await Promise.all([stackGet(id), req('GET', `/api/stacks/${Number(id)}/file`)]);
  return { name: s.Name, git: !!s.GitConfig, gitUrl: s.GitConfig ? s.GitConfig.URL : null, env: s.Env || [], content: f.StackFileContent || '' };
}

async function stackUpdate(id, content, env, opts = {}) {
  const s = await stackGet(id);
  const eid = s.EndpointId || await getEndpointId();
  if (s.GitConfig) {
    return req('PUT', `/api/stacks/${s.Id}/git/redeploy?endpointId=${eid}`, {
      env: env || s.Env || [], prune: !!opts.prune, pullImage: !!opts.pull, repositoryReferenceName: s.GitConfig.ReferenceName,
    }, { timeout: 600000 });
  }
  return req('PUT', `/api/stacks/${s.Id}?endpointId=${eid}`, {
    stackFileContent: content, env: env || s.Env || [], prune: !!opts.prune, pullImage: !!opts.pull,
  }, { timeout: 600000 });
}

async function stackAction(id, action) {
  if (!['start', 'stop'].includes(action)) throw new Error('ação inválida');
  const s = await stackGet(id);
  const eid = s.EndpointId || await getEndpointId();
  return req('POST', `/api/stacks/${s.Id}/${action}?endpointId=${eid}`, null, { timeout: 300000 });
}

module.exports = { overview, containerAction, containerRecreate, containerLogs, containerStats, stackFile, stackUpdate, stackAction, configured: () => !!TOKEN };
