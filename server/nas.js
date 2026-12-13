'use strict';
// NAS monitoring over SNMP v2c (tested target: D-Link ShareCenter DNS-340L, works with any net-snmp based NAS).
// Settings are edited from the dashboard and stored in /data/nas.json.
const snmp = require('net-snmp');
const http = require('http');
const https = require('https');
const { loadJSON, saveJSON } = require('./util');
const { createStore } = require('./sysstore');
const plugs = require('./plugs');

const FILE = 'nas.json';
const POLL_MS = 5000;
const RING = 300;

const DEFAULTS = {
  enabled: false,
  host: process.env.NAS_HOST || '',
  port: Number(process.env.NAS_SNMP_PORT) || 161,
  community: process.env.NAS_SNMP_COMMUNITY || 'public',
  name: process.env.NAS_NAME || 'NAS',
  model: 'DNS-340L',
  bays: 4,
  powerPlugId: '',       // one of the smart plugs added in the Plugs section
  powerUrl: '',          // Shelly / Tasmota / any JSON endpoint returning watts
  powerField: '',        // optional dot.path inside that JSON
  powerBaseW: 12,        // estimate: enclosure + board + fan
  powerDiskW: 5,         // estimate: per spinning disk
  webUrl: '',            // link to the NAS web UI
  readTables: true,      // D-Link disk table (slow: ~30 s). The volume table is never read: it freezes snmpd on the DNS-340L
};

let cfg = { ...DEFAULTS, ...loadJSON(FILE, {}) };
if (process.env.NAS_HOST && !loadJSON(FILE, null)) cfg.enabled = true;

const store = createStore('nas-sysstats.json');
const rings = { cpu: [], mem: [], watts: [], temp: [] };
let session = null;
let snapshot = null;
let timer = null;
let lastStatic = 0;
let staticInfo = {};
let prevCpu = null;
let prevNet = null;
let ifIndexes = null;
let listeners = [];
let polling = false;
let version = null; // detected: snmp.Version2c or snmp.Version1

// ---------------- OIDs ----------------
const O = {
  sysDescr: '1.3.6.1.2.1.1.1.0', sysUpTime: '1.3.6.1.2.1.1.3.0', sysName: '1.3.6.1.2.1.1.5.0',
  // UCD-SNMP-MIB
  cpuUser: '1.3.6.1.4.1.2021.11.50.0', cpuNice: '1.3.6.1.4.1.2021.11.51.0', cpuSystem: '1.3.6.1.4.1.2021.11.52.0',
  cpuIdle: '1.3.6.1.4.1.2021.11.53.0', cpuWait: '1.3.6.1.4.1.2021.11.54.0', cpuIrq: '1.3.6.1.4.1.2021.11.56.0', cpuSoftIrq: '1.3.6.1.4.1.2021.11.61.0',
  ssCpuIdle: '1.3.6.1.4.1.2021.11.11.0',
  memTotal: '1.3.6.1.4.1.2021.4.5.0', memAvail: '1.3.6.1.4.1.2021.4.6.0', memBuffer: '1.3.6.1.4.1.2021.4.14.0', memCached: '1.3.6.1.4.1.2021.4.15.0',
  swapTotal: '1.3.6.1.4.1.2021.4.3.0', swapAvail: '1.3.6.1.4.1.2021.4.4.0',
  load1: '1.3.6.1.4.1.2021.10.1.3.1', load5: '1.3.6.1.4.1.2021.10.1.3.2', load15: '1.3.6.1.4.1.2021.10.1.3.3',
};
const HR_PROC_LOAD = '1.3.6.1.2.1.25.3.3.1.2';
const HR_STORAGE = '1.3.6.1.2.1.25.2.3.1';
const IF_DESCR = '1.3.6.1.2.1.2.2.1.2';
const IF_HC_IN = '1.3.6.1.2.1.31.1.1.1.6';
const IF_HC_OUT = '1.3.6.1.2.1.31.1.1.1.10';
const IF_IN = '1.3.6.1.2.1.2.2.1.10';
const IF_OUT = '1.3.6.1.2.1.2.2.1.16';
const DLINK = '1.3.6.1.4.1.171.50.1.10.1.1'; // DNS-340L-MIB nasAgent

// ---------------- SNMP helpers ----------------
function makeSession(c, ver) {
  const sess = snmp.createSession(c.host, c.community || 'public', { version: ver, port: Number(c.port) || 161, timeout: 7000, retries: 0 });
  sess.on('error', () => { /* socket errors surface through requests */ });
  return sess;
}

// Ask sysName with v2c, then v1. Returns the version that answered (or null).
async function detectVersion(c) {
  for (const ver of [snmp.Version2c, snmp.Version1]) {
    const sess = snmp.createSession(c.host, c.community || 'public', { version: ver, port: Number(c.port) || 161, timeout: 4000, retries: 1 });
    sess.on('error', () => {});
    const ok = await new Promise((res) => sess.get([O.sysName], (err, vbs) => res(!err && vbs && !snmp.isVarbindError(vbs[0]))));
    try { sess.close(); } catch (_) { /* ignore */ }
    if (ok) return ver;
  }
  return null;
}

async function openSession() {
  if (session) try { session.close(); } catch (_) { /* ignore */ }
  session = null;
  if (!version) version = await detectVersion(cfg);
  if (!version) throw new Error('sem resposta SNMP (v2c nem v1) — confirma IP, community e se o SNMP está ligado');
  session = makeSession(cfg, version);
}

function val(vb) {
  if (!vb || snmp.isVarbindError(vb)) return null;
  const v = vb.value;
  if (vb.type === snmp.ObjectType.Counter64 && Buffer.isBuffer(v)) {
    let n = 0;
    for (const byte of v) n = n * 256 + byte;
    return n;
  }
  if (Buffer.isBuffer(v)) return v.toString('utf8').replace(/\0/g, '').trim();
  if (typeof v === 'bigint') return Number(v);
  return v;
}

function rawGet(sess, oids) {
  return new Promise((resolve, reject) => {
    sess.get(oids, (err, vbs) => {
      if (err) return reject(err);
      const out = {};
      (vbs || []).forEach((vb, i) => { out[oids[i]] = val(vb); });
      resolve(out);
    });
  });
}

async function get(oids, sess = session) {
  if (!sess) throw new Error('sessão SNMP fechada');
  try {
    return await rawGet(sess, oids);
  } catch (e) {
    const timedOut = e instanceof snmp.RequestTimedOutError;
    if (!(e instanceof snmp.RequestFailedError) && !(timedOut && oids.length > 1)) throw e;
    // ask one by one; an OID that times out on its own is just reported as missing
    const out = {};
    let answered = 0;
    for (const o of oids) {
      try { Object.assign(out, await rawGet(sess, [o])); answered++; }
      catch (e2) {
        if (!(e2 instanceof snmp.RequestFailedError) && !(e2 instanceof snmp.RequestTimedOutError)) throw e2;
        out[o] = null;
      }
    }
    if (!answered && timedOut) throw e;
    return out;
  }
}

function getMap(map) {
  const keys = Object.keys(map);
  return get(keys.map(k => map[k])).then(r => Object.fromEntries(keys.map(k => [k, r[map[k]]])));
}

function walk(oid, max = 400, sess = session, ver = version) {
  return new Promise((resolve) => {
    const rows = [];
    if (!sess) return resolve(rows);
    const fn = ver === snmp.Version1 ? 'walk' : 'subtree';
    if (fn === 'walk') {
      sess.walk(oid, (vbs) => {
        for (const vb of vbs) { if (!vb.oid.startsWith(oid + '.')) return true; if (!snmp.isVarbindError(vb)) rows.push({ oid: vb.oid, value: val(vb) }); }
        return rows.length > max;
      }, () => resolve(rows));
      return;
    }
    sess.subtree(oid, 20, (vbs) => {
      for (const vb of vbs) if (!snmp.isVarbindError(vb)) rows.push({ oid: vb.oid, value: val(vb) });
      if (rows.length > max) return true;
      return false;
    }, (err) => resolve(err && !rows.length ? [] : rows));
  });
}

// Walk with GetNext, one row per request. Stops at the end of the subtree, after max rows or on the first timeout
// (keeps what it already got) — the DNS-340L agent stalls on some tables, so GetBulk would lose everything.
function nextWalk(base, { max = 120, sess = session } = {}) {
  return new Promise((resolve) => {
    const rows = [];
    if (!sess) return resolve(rows);
    let cur = base;
    const step = () => {
      sess.getNext([cur], (err, vbs) => {
        if (err || !vbs || !vbs[0] || snmp.isVarbindError(vbs[0])) return resolve(rows);
        const vb = vbs[0];
        if (!vb.oid.startsWith(base + '.') || vb.oid === cur) return resolve(rows);
        rows.push({ oid: vb.oid, value: val(vb) });
        cur = vb.oid;
        if (rows.length >= max) return resolve(rows);
        step();
      });
    };
    step();
  });
}

// "914.4 GB" / "1.8TB" / "1874326528 KB" -> bytes
function parseSize(s) {
  if (s == null) return null;
  if (typeof s === 'number') return s;
  const m = String(s).replace(',', '.').match(/([\d.]+)\s*([KMGTP]?)i?B?/i);
  if (!m) return null;
  const mult = { '': 1, K: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15 }[m[2].toUpperCase()];
  return Number(m[1]) * mult;
}
function parseTempC(s) {
  if (s == null) return null;
  const str = String(s);
  const cg = str.match(/Centigrade\s*[:=]\s*(-?[\d.]+)/i); // DNS-340L: "Centigrade:49  Fahrenheit:120"
  if (cg) return Number(cg[1]);
  const c = str.match(/(-?[\d.]+)\s*°?\s*C\b/i);
  if (c) return Number(c[1]);
  const f = str.match(/(-?[\d.]+)\s*°?\s*F\b/i) || str.match(/Fahrenheit\s*[:=]\s*(-?[\d.]+)/i);
  if (f) return Math.round(((Number(f[1]) - 32) * 5) / 9);
  const n = Number(str);
  return Number.isFinite(n) ? n : null;
}

function table(rows, base) {
  // -> { idx: { col: value } }
  const t = {};
  for (const r of rows) {
    if (!r.oid.startsWith(base + '.')) continue;
    const [col, ...idx] = r.oid.slice(base.length + 1).split('.');
    const k = idx.join('.');
    (t[k] || (t[k] = {}))[col] = r.value;
  }
  return t;
}

// ---------------- power ----------------
function fetchJSON(url) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https') ? https : http;
    const req = lib.get(url, { timeout: 3000, rejectUnauthorized: false }, (res) => {
      let b = '';
      res.on('data', c => { b += c; });
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(new Error('resposta não é JSON')); } });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}
function findWatts(obj, path) {
  if (path) return path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);
  const keys = ['apower', 'Power', 'power', 'active_power', 'act_power', 'watts', 'W'];
  const seen = new Set();
  const stack = [obj];
  while (stack.length) {
    const o = stack.shift();
    if (!o || typeof o !== 'object' || seen.has(o)) continue;
    seen.add(o);
    for (const k of keys) if (typeof o[k] === 'number') return o[k];
    for (const v of Object.values(o)) if (v && typeof v === 'object') stack.push(v);
  }
  return null;
}

// ---------------- polling ----------------
// D-Link tables (volumes / disks / UPS) are slow or hang on some firmwares: try them in the background
// with a long timeout, at most every 10 minutes, never blocking the live poll.
let tables = { volumes: [], disks: [], ups: [], tried: Date.now() - 600000 + 20000, ok: false, busy: false };
function loadTablesInBackground() {
  if (!cfg.readTables) return;
  if (tables.busy || Date.now() - tables.tried < 600000) return;
  tables.busy = true;
  tables.tried = Date.now();
  const sess = snmp.createSession(cfg.host, cfg.community, { version: version || snmp.Version2c, port: cfg.port, timeout: 35000, retries: 0 });
  sess.on('error', () => {});
  (async () => {
    // Only the disk table (.10). Never .9 (volumes): on the DNS-340L it hangs the agent until restart.
    const drows = await nextWalk(`${DLINK}.10`, { max: 60, sess });
    const disks = table(drows, `${DLINK}.10.1`);
    const list = Object.values(disks).map(d => ({ vendor: d[2] || '', model: String(d[3] || '').replace(/^WDC\s+/, 'WD '), serial: d[4] || '', temp: parseTempC(d[5]), capacity: String(d[6] || '').replace(/\.$/, '') }));
    if (list.length) { tables.disks = list; tables.ok = true; tables.at = Date.now(); }
  })().catch(() => {}).finally(() => { tables.busy = false; try { sess.close(); } catch (_) { /* ignore */ } });
}

// Fallback for volumes: the NAS shares this server already mounts (NFS/CIFS from the NAS IP).
// D-Link naming: HD_a2 -> Volume_1, HD_b2 -> Volume_2, ...
let hostMounts = [];
function setHostFilesystems(list) { hostMounts = list || []; }
function volumesFromMounts() {
  const seen = new Map();
  for (const f of hostMounts) {
    if (!f.network || !cfg.host || !String(f.dev).includes(cfg.host)) continue;
    const m = String(f.dev).match(/HD_([a-h])\d/i);
    const name = m ? `Volume_${m[1].toLowerCase().charCodeAt(0) - 96}` : String(f.dev).split(':').pop();
    const key = m ? name : `${f.total}|${f.used}`; // same disk mounted twice -> one entry
    if (!seen.has(key)) seen.set(key, { name, fs: f.type, raid: '', total: f.total, used: f.used, free: f.free, source: 'mount', mount: f.mount });
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

async function pollStatic() {
  const sc = await get([`${DLINK}.2.0`, `${DLINK}.3.0`, `${DLINK}.7.0`, `${DLINK}.8.0`]).catch(() => ({}));
  if (sc[`${DLINK}.7.0`] == null && staticInfo.tempRaw != null) sc[`${DLINK}.7.0`] = staticInfo.tempRaw; // keep last value on a slow reply
  staticInfo = {
    dlink: sc[`${DLINK}.7.0`] != null || sc[`${DLINK}.3.0`] != null,
    firmware: sc[`${DLINK}.2.0`],
    hostname: sc[`${DLINK}.3.0`],
    tempRaw: sc[`${DLINK}.7.0`],
    fanRaw: sc[`${DLINK}.8.0`],
  };
  if (!ifIndexes) {
    const ifs = await nextWalk(IF_DESCR, { max: 20 });
    ifIndexes = ifs.filter(r => /^(eth|egiga|bond|en)/i.test(String(r.value))).map(r => ({ idx: r.oid.slice(IF_DESCR.length + 1), name: r.value }));
  }
}

async function poll() {
  if (!cfg.enabled || !cfg.host || polling || tables.busy) return;
  polling = true;
  const t = Date.now();
  try {
    if (!session) await openSession();
    if (t - lastStatic > 30000) { lastStatic = t; await pollStatic(); }
    loadTablesInBackground();
    const s = await getMap(O);
    if (s.sysUpTime == null && s.sysName == null) throw new Error('sem resposta SNMP (IP, community ou SNMP desligado?)');

    // CPU
    let cpu = null;
    if (s.cpuIdle != null && s.cpuUser != null) {
      const busy = (s.cpuUser || 0) + (s.cpuNice || 0) + (s.cpuSystem || 0) + (s.cpuIrq || 0) + (s.cpuSoftIrq || 0);
      const total = busy + (s.cpuIdle || 0) + (s.cpuWait || 0);
      if (prevCpu && total > prevCpu.total) cpu = Math.max(0, Math.min(100, ((busy - prevCpu.busy) / (total - prevCpu.total)) * 100));
      prevCpu = { busy, total };
    }
    if (cpu == null && s.ssCpuIdle != null && !prevCpu) cpu = 100 - s.ssCpuIdle;
    if (cpu == null && !prevCpu) {
      const loads = (await walk(HR_PROC_LOAD)).map(r => Number(r.value)).filter(Number.isFinite);
      if (loads.length) cpu = loads.reduce((a, b) => a + b, 0) / loads.length;
    }

    // RAM (UCD values are in kB)
    let mem = null;
    if (s.memTotal) {
      const total = s.memTotal * 1024;
      const freeish = ((s.memAvail || 0) + (s.memBuffer || 0) + (s.memCached || 0)) * 1024;
      mem = { total, used: Math.max(0, total - freeish), cached: ((s.memBuffer || 0) + (s.memCached || 0)) * 1024, swapTotal: (s.swapTotal || 0) * 1024, swapUsed: ((s.swapTotal || 0) - (s.swapAvail || 0)) * 1024 };
    }

    // network
    let net = null;
    if (ifIndexes && ifIndexes.length) {
      const oids = [];
      for (const i of ifIndexes) oids.push(`${IF_HC_IN}.${i.idx}`, `${IF_HC_OUT}.${i.idx}`, `${IF_IN}.${i.idx}`, `${IF_OUT}.${i.idx}`);
      const r = await get(oids);
      let rx = 0, tx = 0;
      for (const i of ifIndexes) {
        rx += Number(r[`${IF_HC_IN}.${i.idx}`] ?? r[`${IF_IN}.${i.idx}`] ?? 0);
        tx += Number(r[`${IF_HC_OUT}.${i.idx}`] ?? r[`${IF_OUT}.${i.idx}`] ?? 0);
      }
      if (prevNet) {
        const dt = (t - prevNet.t) / 1000;
        let drx = rx - prevNet.rx, dtx = tx - prevNet.tx;
        if (drx < 0) drx += 2 ** 32; // 32-bit counter wrap
        if (dtx < 0) dtx += 2 ** 32;
        net = { rx: (drx * 8) / dt, tx: (dtx * 8) / dt };
      }
      prevNet = { rx, tx, t };
    }

    const temp = parseTempC(staticInfo.tempRaw);
    const fanStr = staticInfo.fanRaw != null ? String(staticInfo.fanRaw).trim() : null;
    const rpmM = fanStr && fanStr.match(/(\d+)\s*rpm/i);
    const fan = fanStr == null ? null : rpmM ? `${rpmM[1]} RPM` : /stop|off/i.test(fanStr) ? 'parada' : fanStr.replace(/^fan\d*:\s*/i, '');
    const volumes = tables.volumes.length ? tables.volumes : volumesFromMounts();
    const diskList = tables.disks;

    // power
    let power = null;
    if (cfg.powerPlugId) {
      const w = plugs.watts(cfg.powerPlugId);
      if (w != null) power = { watts: w, source: 'plug' };
    }
    if (!power && cfg.powerUrl) {
      try {
        const w = Number(findWatts(await fetchJSON(cfg.powerUrl), cfg.powerField));
        if (Number.isFinite(w)) power = { watts: w, source: 'plug' };
      } catch (e) { power = { watts: null, source: 'plug', error: e.message }; }
    }
    if (!power || power.watts == null) {
      const nDisks = diskList.length || volumes.length;
      const w = Number(cfg.powerBaseW) + nDisks * Number(cfg.powerDiskW) + ((cpu || 0) / 100) * 3;
      power = { watts: w, source: 'estimate', error: power && power.error };
    }

    const sample = { cpu, mem: mem ? (mem.used / mem.total) * 100 : null, watts: power.watts, temp };
    store.add(sample);
    for (const k of Object.keys(rings)) { if (sample[k] != null) { rings[k].push(sample[k]); while (rings[k].length > RING) rings[k].shift(); } }

    snapshot = {
      ok: true, t,
      name: cfg.name, model: cfg.model, bays: cfg.bays, webUrl: cfg.webUrl, host: cfg.host,
      snmp: version === snmp.Version1 ? 'v1' : 'v2c',
      hostname: staticInfo.hostname || s.sysName, firmware: staticInfo.firmware, descr: s.sysDescr,
      uptime: s.sysUpTime != null ? s.sysUpTime / 100 : null,
      load: [s.load1, s.load5, s.load15].map(x => (x == null ? null : Number(x))),
      cpu, mem, net, temp, fan, power,
      volumes, disks: diskList, ups: tables.ups, tablesOk: tables.ok,
    };
  } catch (e) {
    snapshot = { ok: false, t, name: cfg.name, model: cfg.model, bays: cfg.bays, host: cfg.host, error: e.message };
    try { session.close(); } catch (_) { /* ignore */ }
    session = null; version = null; prevCpu = null; prevNet = null; ifIndexes = null; lastStatic = 0;
  }
  polling = false;
  listeners.forEach(fn => fn(snapshot));
}

function start() {
  clearInterval(timer);
  snapshot = null;
  if (session) { try { session.close(); } catch (_) { /* ignore */ } session = null; }
  prevCpu = null; prevNet = null; ifIndexes = null; lastStatic = 0; version = null;
  tables = { volumes: [], disks: [], ups: [], tried: Date.now() - 600000 + 20000, ok: false, busy: false };
  if (cfg.enabled && cfg.host) { poll(); timer = setInterval(poll, POLL_MS); }
  else listeners.forEach(fn => fn(null));
}

// One-off probe used by the "Testar ligação" button: reports what the NAS exposes.
async function test(c) {
  c = { ...c, port: Number(c.port) || 161, community: c.community || 'public' };
  const ver = await detectVersion(c);
  if (!ver) return { ok: false, error: `Sem resposta SNMP de ${c.host}:${c.port} (tentei v2c e v1). Confirma o IP, a community e se o SNMP está ligado e aplicado na NAS.` };
  const s = makeSession(c, ver);
  try {
    const r = { ...(await get([O.sysDescr, O.sysName, O.cpuIdle, O.ssCpuIdle, O.memTotal], s)), ...(await get([`${DLINK}.3.0`, `${DLINK}.7.0`, `${DLINK}.8.0`], s).catch(() => ({}))) };
    const hrp = r[O.cpuIdle] == null && r[O.ssCpuIdle] == null ? await nextWalk(HR_PROC_LOAD, { max: 8, sess: s }) : [];
    const vrow = []; // never probe the D-Link tables here: they can freeze the NAS's SNMP agent
    const mountVols = hostMounts.filter(f => f.network && String(f.dev).includes(c.host)).length;
    const res = {
      ok: true, version: ver === snmp.Version1 ? 'v1' : 'v2c', descr: r[O.sysDescr], name: r[O.sysName],
      checks: {
        cpu: r[O.cpuIdle] != null || r[O.ssCpuIdle] != null || hrp.length > 0,
        ram: r[O.memTotal] != null,
        dlink: r[`${DLINK}.3.0`] != null || r[`${DLINK}.7.0`] != null,
        temperature: parseTempC(r[`${DLINK}.7.0`]) != null,
        fan: r[`${DLINK}.8.0`] != null,
        volumes: mountVols > 0,
        disks: !!c.readTables,
      },
      temp: parseTempC(r[`${DLINK}.7.0`]),
      volumesVia: mountVols ? 'mount' : null,
    };
    if (c.powerUrl) {
      try { const w = Number(findWatts(await fetchJSON(c.powerUrl), c.powerField)); res.checks.plug = Number.isFinite(w); res.plugWatts = w; }
      catch (e) { res.checks.plug = false; res.plugError = e.message; }
    }
    return res;
  } catch (e) {
    return { ok: false, error: e.message };
  } finally {
    try { s.close(); } catch (_) { /* ignore */ }
  }
}

function saveConfig(c) {
  const clean = {};
  for (const k of Object.keys(DEFAULTS)) if (c[k] !== undefined) clean[k] = typeof DEFAULTS[k] === 'number' ? Number(c[k]) : typeof DEFAULTS[k] === 'boolean' ? !!c[k] : String(c[k]).trim();
  cfg = { ...cfg, ...clean };
  saveJSON(FILE, cfg);
  start();
  return cfg;
}

module.exports = {
  start,
  test,
  saveConfig,
  config: () => cfg,
  snapshot: () => snapshot,
  rings: () => rings,
  restoreRings: (r) => { if (r) for (const k of Object.keys(rings)) if (Array.isArray(r[k])) rings[k].push(...r[k].slice(-RING)); },
  history: (r) => store.history(r),
  persist: () => store.persist(),
  onUpdate: (fn) => listeners.push(fn),
  setHostFilesystems,
  _parse: { parseSize, parseTempC, volumesFromMounts },
};
