'use strict';
// System metric history (CPU %, RAM %, watts, CPU temp): per-minute ring (24 h), hourly (120 days), daily (800 days).
const { dayKey, hourKey, loadJSON, saveJSON } = require('./util');

const KEYS = ['cpu', 'mem', 'watts', 'temp', 'gpu'];
const HOURS_KEEP = 121 * 24;
const DAYS_KEEP = 800;
const pad = (n) => String(n).padStart(2, '0');

function createStore(FILE) {
const db = loadJSON(FILE, null) || {};
db.minutes = db.minutes || [];
db.hours = db.hours || {};
db.days = db.days || {};

let curMinute = null;
let lastT = 0;

function addTo(b, k, v) {
  const s = b[k] || (b[k] = { n: 0, s: 0, x: -Infinity, m: Infinity });
  s.n++; s.s += v;
  if (v > s.x) s.x = v;
  if (v < s.m) s.m = v;
}

function add(sample) {
  const now = Date.now();
  const dt = lastT ? Math.min(10, (now - lastT) / 1000) : 1;
  lastT = now;
  const d = new Date(now);
  const hk = hourKey(d), dk = dayKey(d);
  const hour = db.hours[hk] || (db.hours[hk] = {});
  const day = db.days[dk] || (db.days[dk] = {});
  const mKey = Math.floor(now / 60000) * 60000;
  if (!curMinute || curMinute.t !== mKey) {
    if (curMinute) { db.minutes.push(curMinute); while (db.minutes.length > 1440) db.minutes.shift(); }
    curMinute = { t: mKey };
  }
  for (const k of KEYS) {
    const v = sample[k];
    if (v == null || !Number.isFinite(v)) continue;
    addTo(curMinute, k, v); addTo(hour, k, v); addTo(day, k, v);
  }
  if (sample.watts != null && Number.isFinite(sample.watts)) {
    const wh = (sample.watts * dt) / 3600;
    hour.wh = (hour.wh || 0) + wh;
    day.wh = (day.wh || 0) + wh;
    curMinute.wh = (curMinute.wh || 0) + wh;
  }
}

function persist() {
  const hk = Object.keys(db.hours).sort();
  while (hk.length > HOURS_KEEP) delete db.hours[hk.shift()];
  const dk = Object.keys(db.days).sort();
  while (dk.length > DAYS_KEEP) delete db.days[dk.shift()];
  saveJSON(FILE, curMinute ? { ...db, minutes: [...db.minutes, curMinute].slice(-1440) } : db);
}

// merge several raw buckets into one {key: {avg,max,min}, wh}
function merge(buckets) {
  const out = { wh: 0 };
  const acc = {};
  for (const b of buckets) {
    if (!b) continue;
    if (b.wh) out.wh += b.wh;
    for (const k of KEYS) {
      const s = b[k];
      if (!s || !s.n) continue;
      const a = acc[k] || (acc[k] = { n: 0, s: 0, x: -Infinity, m: Infinity });
      a.n += s.n; a.s += s.s;
      if (s.x > a.x) a.x = s.x;
      if (s.m < a.m) a.m = s.m;
    }
  }
  for (const k of KEYS) {
    const a = acc[k];
    out[k] = a ? { avg: a.s / a.n, max: a.x, min: a.m } : null;
  }
  return out;
}

function history(range) {
  const points = [];
  const now = Date.now();
  if (range === 'today') {
    // 5-minute points over the last 24 h
    const mins = curMinute ? [...db.minutes, curMinute] : db.minutes;
    const start = Math.floor((now - 24 * 3600e3) / 300000) * 300000;
    const groups = new Map();
    for (const m of mins) {
      if (m.t < start) continue;
      const g = Math.floor(m.t / 300000) * 300000;
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(m);
    }
    for (let t = start; t <= now; t += 300000) {
      const d = new Date(t);
      const lbl = d.toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit', timeZone: process.env.TZ || 'Europe/Lisbon' });
      points.push({ key: t, label: lbl, title: lbl, ...merge(groups.get(t) || []) });
    }
    return { unit: '5min', points };
  }
  if (range === '5' || range === '10') {
    const n = Number(range) * 24;
    for (let i = n - 1; i >= 0; i--) {
      const k = hourKey(new Date(now - i * 3600e3));
      points.push({ key: k, label: `${k.slice(8, 10)}/${k.slice(5, 7)} ${k.slice(11)}h`, title: `${k.slice(8, 10)}/${k.slice(5, 7)} · ${k.slice(11)}:00`, ...merge([db.hours[k]]) });
    }
    return { unit: 'hour', points };
  }
  if (range === 'year') {
    const months = {};
    for (const [k, v] of Object.entries(db.days)) (months[k.slice(0, 7)] || (months[k.slice(0, 7)] = [])).push(v);
    const mNames = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
    const d0 = new Date();
    for (let i = 11; i >= 0; i--) {
      const d = new Date(d0.getFullYear(), d0.getMonth() - i, 15);
      const k = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
      const lbl = `${mNames[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`;
      points.push({ key: k, label: lbl, title: lbl, ...merge(months[k] || []) });
    }
    return { unit: 'month', points };
  }
  const n = Math.max(1, Math.min(800, Number(range) || 30));
  for (let i = n - 1; i >= 0; i--) {
    const k = dayKey(new Date(now - i * 86400e3));
    points.push({ key: k, label: `${k.slice(8, 10)}/${k.slice(5, 7)}`, title: `${k.slice(8, 10)}/${k.slice(5, 7)}/${k.slice(0, 4)}`, ...merge([db.days[k]]) });
  }
  return { unit: 'day', points };
}

return { add, persist, history };
}

const host = createStore('sysstats.json');
module.exports = { ...host, createStore };
