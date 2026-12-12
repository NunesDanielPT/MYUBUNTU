'use strict';
// Network traffic accounting: per-day totals + daily peaks, hourly buckets (48 h), per-minute ring (24 h), live 1 s ring (5 min).
const { dayKey, hourKey, loadJSON, saveJSON } = require('./util');

const FILE = 'netstats.json';
const DAY_RETENTION = 800;

const db = loadJSON(FILE, null) || { days: {}, hours: {}, minutes: [], since: Date.now() };
db.days = db.days || {};
db.hours = db.hours || {};
db.minutes = db.minutes || [];

const live = []; // {t, rx, tx} bits/s
let prev = null;
let curMinute = null;
let lastRate = { rx: 0, tx: 0 };

function bucket(map, key) {
  if (!map[key]) map[key] = { rx: 0, tx: 0, peakRx: 0, peakTx: 0 };
  return map[key];
}

function addSample(counters) {
  const now = process.hrtime.bigint();
  const wall = Date.now();
  if (!prev) { prev = { ...counters, t: now }; return; }
  const dt = Number(now - prev.t) / 1e9;
  if (dt <= 0) return;
  let drx = counters.rx - prev.rx;
  let dtx = counters.tx - prev.tx;
  // counter reset (reboot / interface re-created) -> drop this sample
  if (drx < 0 || dtx < 0) { prev = { ...counters, t: now }; return; }
  prev = { ...counters, t: now };

  const rxBps = (drx * 8) / dt;
  const txBps = (dtx * 8) / dt;
  lastRate = { rx: rxBps, tx: txBps };

  const d = new Date(wall);
  const day = bucket(db.days, dayKey(d));
  const hour = bucket(db.hours, hourKey(d));
  for (const b of [day, hour]) {
    b.rx += drx; b.tx += dtx;
    if (rxBps > b.peakRx) b.peakRx = rxBps;
    if (txBps > b.peakTx) b.peakTx = txBps;
  }

  live.push({ t: wall, rx: rxBps, tx: txBps });
  while (live.length > 300) live.shift();

  const mKey = Math.floor(wall / 60000) * 60000;
  if (!curMinute || curMinute.t !== mKey) {
    if (curMinute) { db.minutes.push(curMinute); while (db.minutes.length > 1440) db.minutes.shift(); }
    curMinute = { t: mKey, rx: 0, tx: 0 };
  }
  curMinute.rx += drx; curMinute.tx += dtx;
}

function prune() {
  const days = Object.keys(db.days).sort();
  while (days.length > DAY_RETENTION) delete db.days[days.shift()];
  const hours = Object.keys(db.hours).sort();
  while (hours.length > 72) delete db.hours[hours.shift()];
}

function persist() { prune(); saveJSON(FILE, db); }

function today() {
  const b = db.days[dayKey()] || { rx: 0, tx: 0, peakRx: 0, peakTx: 0 };
  return { ...b, rateRx: lastRate.rx, rateTx: lastRate.tx };
}

// range: 'today' (24 hourly bars), number of days, or 'year' (12 monthly bars)
function history(range) {
  const out = [];
  if (range === 'today') {
    const now = new Date();
    for (let i = 23; i >= 0; i--) {
      const d = new Date(now.getTime() - i * 3600e3);
      const k = hourKey(d);
      const b = db.hours[k] || { rx: 0, tx: 0, peakRx: 0, peakTx: 0 };
      out.push({ key: k, label: k.slice(11) + 'h', ...b });
    }
    return { unit: 'hour', points: out };
  }
  if (range === 'year') {
    const months = {};
    for (const [k, v] of Object.entries(db.days)) {
      const m = k.slice(0, 7);
      const b = months[m] || (months[m] = { rx: 0, tx: 0, peakRx: 0, peakTx: 0, days: 0 });
      b.rx += v.rx; b.tx += v.tx; b.days++;
      b.peakRx = Math.max(b.peakRx, v.peakRx); b.peakTx = Math.max(b.peakTx, v.peakTx);
    }
    const now = new Date();
    const mNames = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 15);
      const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const b = months[k] || { rx: 0, tx: 0, peakRx: 0, peakTx: 0, days: 0 };
      out.push({ key: k, label: `${mNames[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`, ...b });
    }
    return { unit: 'month', points: out };
  }
  const n = Math.max(1, Math.min(800, Number(range) || 30));
  const now = Date.now();
  for (let i = n - 1; i >= 0; i--) {
    const k = dayKey(new Date(now - i * 86400e3));
    const b = db.days[k] || { rx: 0, tx: 0, peakRx: 0, peakTx: 0 };
    out.push({ key: k, label: `${k.slice(8, 10)}/${k.slice(5, 7)}`, ...b });
  }
  return { unit: 'day', points: out };
}

function restoreLive(arr) { if (Array.isArray(arr)) { live.length = 0; live.push(...arr.slice(-300)); } }

module.exports = { addSample, persist, today, history, live: () => live, restoreLive, since: () => db.since };
