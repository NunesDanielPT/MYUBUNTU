'use strict';
// Smart plugs: Shelly Gen2/Plus/Pro (RPC), Shelly Gen1 (Plug S…), Tasmota, or any JSON endpoint.
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { loadJSON, saveJSON } = require('./util');
const { createStore } = require('./sysstore');

const FILE = 'plugs.json';
const POLL_MS = 5000;
const RING = 300;

let plugs = loadJSON(FILE, []);
const state = {}; // id -> { ok, watts, on, todayWh, totalWh, voltage, current, temp, error, t }
const rings = {}; // id -> [watts]
const stores = {};
let timer = null;
const listeners = [];

function store(id) { return stores[id] || (stores[id] = createStore(`plug-${id}.json`)); }

function request(url, { user, pass, timeout = 4000 } = {}) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https') ? https : http;
    const headers = {};
    if (user) headers.Authorization = 'Basic ' + Buffer.from(`${user}:${pass || ''}`).toString('base64');
    const req = lib.get(url, { timeout, headers, rejectUnauthorized: false }, (res) => {
      let b = '';
      res.on('data', c => { b += c; });
      res.on('end', () => {
        if (res.statusCode === 401) return reject(new Error('autenticação necessária (utilizador/password)'));
        if (res.statusCode >= 400) return reject(new Error(`HTTP ${res.statusCode}`));
        try { resolve(JSON.parse(b)); } catch (_) { reject(new Error('resposta não é JSON')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('sem resposta (timeout)')));
    req.on('error', reject);
  });
}

const baseUrl = (p) => {
  const h = String(p.host || '').trim().replace(/\/+$/, '');
  return /^https?:\/\//.test(h) ? h : `http://${h}`;
};

function deepFind(obj, keys) {
  const stack = [obj];
  const seen = new Set();
  while (stack.length) {
    const o = stack.shift();
    if (!o || typeof o !== 'object' || seen.has(o)) continue;
    seen.add(o);
    for (const k of keys) if (typeof o[k] === 'number') return o[k];
    for (const v of Object.values(o)) if (v && typeof v === 'object') stack.push(v);
  }
  return null;
}

// --- per-type readers -> { watts, on, totalWh, voltage, current, temp }
const DRIVERS = {
  shelly2: {
    label: 'Shelly Gen2/Plus/Pro',
    async read(p) {
      const ch = Number(p.channel) || 0;
      const j = await request(`${baseUrl(p)}/rpc/Switch.GetStatus?id=${ch}`, p);
      return { watts: j.apower, on: j.output, totalWh: j.aenergy ? j.aenergy.total : null, voltage: j.voltage, current: j.current, temp: j.temperature ? j.temperature.tC : null };
    },
    async set(p, on) { await request(`${baseUrl(p)}/rpc/Switch.Set?id=${Number(p.channel) || 0}&on=${on ? 'true' : 'false'}`, p); },
  },
  shelly1: {
    label: 'Shelly Gen1 (Plug S, 1PM…)',
    async read(p) {
      const ch = Number(p.channel) || 0;
      const j = await request(`${baseUrl(p)}/status`, p);
      const m = (j.meters || j.emeters || [])[ch] || {};
      const r = (j.relays || [])[ch] || {};
      return { watts: m.power, on: r.ison, totalWh: m.total != null ? m.total / 60 : null, voltage: m.voltage, temp: j.temperature != null ? j.temperature : (j.tmp ? j.tmp.tC : null) };
    },
    async set(p, on) { await request(`${baseUrl(p)}/relay/${Number(p.channel) || 0}?turn=${on ? 'on' : 'off'}`, p); },
  },
  tasmota: {
    label: 'Tasmota',
    async read(p) {
      const j = await request(`${baseUrl(p)}/cm?cmnd=${encodeURIComponent('Status 10')}${p.user ? `&user=${encodeURIComponent(p.user)}&password=${encodeURIComponent(p.pass || '')}` : ''}`, {});
      const e = (j.StatusSNS && j.StatusSNS.ENERGY) || {};
      const s = await request(`${baseUrl(p)}/cm?cmnd=Power${p.user ? `&user=${encodeURIComponent(p.user)}&password=${encodeURIComponent(p.pass || '')}` : ''}`, {}).catch(() => ({}));
      const pw = s.POWER || s.POWER1;
      return { watts: e.Power, on: pw == null ? null : pw === 'ON', totalWh: e.Total != null ? e.Total * 1000 : null, voltage: e.Voltage, current: e.Current };
    },
    async set(p, on) { await request(`${baseUrl(p)}/cm?cmnd=${encodeURIComponent(`Power ${on ? 'On' : 'Off'}`)}${p.user ? `&user=${encodeURIComponent(p.user)}&password=${encodeURIComponent(p.pass || '')}` : ''}`, {}); },
  },
  json: {
    label: 'Outro (URL JSON)',
    async read(p) {
      const j = await request(baseUrl(p), p);
      const w = p.field ? p.field.split('.').reduce((o, k) => (o == null ? o : o[k]), j) : deepFind(j, ['apower', 'Power', 'power', 'active_power', 'act_power', 'watts', 'W']);
      return { watts: Number(w), on: null };
    },
  },
};

async function detect(host, auth = {}) {
  const p = { host, ...auth };
  try {
    const j = await request(`${baseUrl(p)}/shelly`, p);
    if (j.gen >= 2) return { type: 'shelly2', model: j.model || j.app || 'Shelly', name: j.name || '' };
    if (j.type) return { type: 'shelly1', model: j.type, name: '' };
  } catch (_) { /* not a shelly */ }
  try {
    const j = await request(`${baseUrl(p)}/cm?cmnd=Status`, p);
    if (j.Status) return { type: 'tasmota', model: 'Tasmota', name: j.Status.DeviceName || j.Status.FriendlyName && j.Status.FriendlyName[0] || '' };
  } catch (_) { /* not tasmota */ }
  return null;
}

// ---- polling
async function pollOne(p) {
  const drv = DRIVERS[p.type];
  if (!drv) return;
  try {
    const r = await drv.read(p);
    const watts = Number(r.watts);
    state[p.id] = { ok: true, t: Date.now(), watts: Number.isFinite(watts) ? watts : null, on: r.on, totalWh: r.totalWh, voltage: r.voltage, current: r.current, temp: r.temp };
    if (Number.isFinite(watts)) {
      store(p.id).add({ watts });
      const ring = rings[p.id] || (rings[p.id] = []);
      ring.push(watts);
      while (ring.length > RING) ring.shift();
    }
  } catch (e) {
    state[p.id] = { ...(state[p.id] || {}), ok: false, t: Date.now(), error: e.message };
  }
}

function todayWh(id) {
  const h = store(id).history('today');
  // sum of the last 24 h is shown as "24 h"; today's value comes from the daily bucket
  const d = store(id).history('1').points[0];
  return { last24: h.points.reduce((a, x) => a + (x.wh || 0), 0), today: d ? d.wh || 0 : 0 };
}

function list() {
  return plugs.map(p => {
    const e = todayWh(p.id);
    return { id: p.id, name: p.name, type: p.type, typeLabel: (DRIVERS[p.type] || {}).label, host: p.host, channel: p.channel || 0, canToggle: !!(DRIVERS[p.type] && DRIVERS[p.type].set), ...(state[p.id] || {}), todayWh: e.today, last24Wh: e.last24 };
  });
}

async function poll() {
  await Promise.all(plugs.map(pollOne));
  const l = list();
  listeners.forEach(fn => fn(l));
}

function start() {
  clearInterval(timer);
  if (plugs.length) { poll(); timer = setInterval(poll, POLL_MS); }
}

function save() { saveJSON(FILE, plugs); start(); }

async function add(body) {
  const host = String(body.host || '').trim();
  if (!host) throw new Error('Indica o IP ou URL da tomada');
  let type = body.type && body.type !== 'auto' ? body.type : null;
  let detected = null;
  if (!type) {
    detected = await detect(host, { user: body.user, pass: body.pass });
    if (!detected) throw new Error('Não reconheci a tomada (Shelly/Tasmota). Escolhe o tipo à mão ou usa "Outro (URL JSON)".');
    type = detected.type;
  }
  if (!DRIVERS[type]) throw new Error('tipo inválido');
  const p = {
    id: crypto.randomBytes(4).toString('hex'),
    name: String(body.name || (detected && detected.name) || (detected && detected.model) || host).slice(0, 40),
    type, host, channel: Number(body.channel) || 0, field: body.field || '', user: body.user || '', pass: body.pass || '',
  };
  await DRIVERS[type].read(p); // fail fast if unreachable
  plugs.push(p);
  save();
  return { ...p, pass: undefined };
}

function update(id, body) {
  const p = plugs.find(x => x.id === id);
  if (!p) throw new Error('tomada não encontrada');
  for (const k of ['name', 'host', 'channel', 'field', 'user', 'pass', 'type']) if (body[k] !== undefined) p[k] = k === 'channel' ? Number(body[k]) || 0 : String(body[k]);
  save();
  return p;
}

function remove(id) {
  plugs = plugs.filter(x => x.id !== id);
  delete state[id]; delete rings[id];
  save();
}

async function toggle(id, on) {
  const p = plugs.find(x => x.id === id);
  if (!p) throw new Error('tomada não encontrada');
  const drv = DRIVERS[p.type];
  if (!drv.set) throw new Error('esta tomada não suporta ligar/desligar');
  await drv.set(p, !!on);
  await pollOne(p);
  listeners.forEach(fn => fn(list()));
  return state[id];
}

module.exports = {
  start, list, add, update, remove, toggle, detect,
  types: () => Object.fromEntries(Object.entries(DRIVERS).map(([k, v]) => [k, v.label])),
  rings: () => rings,
  restoreRings: (r) => { if (r) for (const [k, v] of Object.entries(r)) if (Array.isArray(v)) rings[k] = v.slice(-RING); },
  watts: (id) => (state[id] && state[id].ok ? state[id].watts : null),
  history: (id, range) => store(id).history(range),
  persist: () => Object.values(stores).forEach(s => s.persist()),
  onUpdate: (fn) => listeners.push(fn),
};
