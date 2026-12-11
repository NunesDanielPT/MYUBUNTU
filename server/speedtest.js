'use strict';
// Internet speed test.
//  - Primary engine: official Ookla Speedtest CLI (streams JSONL progress).
//  - Fallback engine: Cloudflare (speed.cloudflare.com), pure Node, no binary needed.
// SPEEDTEST_ENGINE = auto (default: Ookla, retry, then Cloudflare) | ookla | cloudflare
const { spawn, execFile } = require('child_process');
const https = require('https');
const crypto = require('crypto');
const { loadJSON, saveJSON } = require('./util');

const BIN = process.env.SPEEDTEST_BIN || 'speedtest';
const ENGINE = (process.env.SPEEDTEST_ENGINE || 'auto').toLowerCase();
const LICENSE = ['--accept-license', '--accept-gdpr'];
const HIST_FILE = 'speedtests.json';
const OOKLA_TRIES = 2;

let history = loadJSON(HIST_FILE, []);
let running = false;
let serversCache = { t: 0, list: [] };

function addHistory(entry) {
  const e = { id: crypto.randomUUID(), t: Date.now(), ...entry };
  history.unshift(e);
  history = history.slice(0, 60);
  saveJSON(HIST_FILE, history);
  return e;
}

function cleanErr(s) {
  s = String(s || '').trim().split('\n').filter(Boolean).pop() || '';
  try { const j = JSON.parse(s); s = j.message || j.error || s; } catch (_) { /* plain text */ }
  return s.replace(/^\[error\]\s*/i, '').slice(0, 300);
}

function servers(force) {
  if (!force && Date.now() - serversCache.t < 3600e3 && serversCache.list.length) return Promise.resolve(serversCache.list);
  if (ENGINE === 'cloudflare') return Promise.resolve([]);
  return new Promise((resolve, reject) => {
    execFile(BIN, [...LICENSE, '--servers', '-f', 'json'], { timeout: 30000 }, (err, stdout, stderr) => {
      if (err) return reject(new Error('Ookla: ' + (cleanErr(stderr) || cleanErr(stdout) || err.message)));
      try {
        const j = JSON.parse(stdout.trim().split('\n').pop());
        serversCache = { t: Date.now(), list: (j.servers || []).map(s => ({ id: s.id, name: s.name, location: s.location, country: s.country, host: s.host })) };
        resolve(serversCache.list);
      } catch (e) { reject(new Error('Resposta inválida do speedtest')); }
    });
  });
}

// ---------------------------------------------------------------- Ookla
function runOokla({ serverId }, emit) {
  return new Promise((resolve, reject) => {
    const args = [...LICENSE, '-f', 'jsonl', '-p', 'yes'];
    if (serverId) args.push('-s', String(Number(serverId)));
    let proc;
    try { proc = spawn(BIN, args); } catch (e) { return reject(e); }
    let buf = '';
    let err = '';
    let lastError = '';
    let result = null;
    const onLine = (line) => {
      let j;
      try { j = JSON.parse(line); } catch (_) { return; }
      switch (j.type) {
        case 'testStart': emit({ phase: 'server', server: j.server, isp: j.isp }); break;
        case 'ping': emit({ phase: 'ping', latency: j.ping.latency, jitter: j.ping.jitter, progress: j.ping.progress }); break;
        case 'download': emit({ phase: 'download', mbps: (j.download.bandwidth * 8) / 1e6, progress: j.download.progress }); break;
        case 'upload': emit({ phase: 'upload', mbps: (j.upload.bandwidth * 8) / 1e6, progress: j.upload.progress }); break;
        case 'result':
          result = {
            ping: j.ping.latency,
            jitter: j.ping.jitter,
            down: (j.download.bandwidth * 8) / 1e6,
            up: (j.upload.bandwidth * 8) / 1e6,
            loss: j.packetLoss,
            isp: j.isp,
            server: j.server ? `${j.server.name} — ${j.server.location}` : '',
            url: j.result && j.result.url,
          };
          break;
        case 'log': if (j.level === 'error') lastError = j.message; break;
        default: break;
      }
    };
    proc.stdout.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); }
    });
    proc.stderr.on('data', (d) => { err += d.toString(); });
    proc.on('error', (e) => reject(new Error('Ookla CLI não encontrado: ' + e.message)));
    proc.on('close', (code) => {
      if (buf.trim()) onLine(buf.trim());
      if (result) return resolve(result);
      reject(new Error(lastError || cleanErr(err) || `Ookla terminou com código ${code}`));
    });
  });
}

// ---------------------------------------------------------------- Cloudflare
const CF = 'speed.cloudflare.com';
const cfAgent = new https.Agent({ keepAlive: true, maxSockets: 16 });

function cfGet(path, onData) {
  return new Promise((resolve, reject) => {
    const req = https.get({ host: CF, path, agent: cfAgent, headers: { 'User-Agent': 'MYUBUNTU' }, timeout: 15000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => { if (onData) onData(c.length); else chunks.push(c); });
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

async function cfLatency() {
  const times = [];
  for (let i = 0; i < 12; i++) {
    const t0 = process.hrtime.bigint();
    await cfGet('/__down?bytes=0');
    times.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  times.shift(); // first one includes TLS handshake
  const sorted = [...times].sort((a, b) => a - b);
  let jit = 0;
  for (let i = 1; i < times.length; i++) jit += Math.abs(times[i] - times[i - 1]);
  return { latency: sorted[Math.floor(sorted.length / 2)], jitter: jit / (times.length - 1) };
}

function measure(seconds, workers, startWorker, emitRate) {
  return new Promise((resolve) => {
    const state = { bytes: 0, stop: false };
    const t0 = Date.now();
    let warmT = 0, warmB = 0, lastB = 0, lastT = t0;
    for (let i = 0; i < workers; i++) startWorker(state);
    const iv = setInterval(() => {
      const now = Date.now();
      emitRate(((state.bytes - lastB) * 8) / ((now - lastT) / 1000) / 1e6, Math.min(1, (now - t0) / (seconds * 1000)));
      lastB = state.bytes; lastT = now;
      if (!warmT && now - t0 >= 1500) { warmT = now; warmB = state.bytes; }
      if (now - t0 >= seconds * 1000) {
        clearInterval(iv);
        state.stop = true;
        if (state.cleanup) state.cleanup();
        resolve(((state.bytes - warmB) * 8) / ((now - warmT) / 1000) / 1e6);
      }
    }, 250);
  });
}

async function runCloudflare(emit) {
  let meta = {};
  try { meta = JSON.parse((await cfGet('/meta')).body); } catch (_) { /* optional */ }
  emit({ phase: 'server', server: { name: `Cloudflare ${meta.colo || ''}`.trim(), location: meta.city || '', country: meta.country || '' }, isp: meta.asOrganization || '' });

  const lat = await cfLatency();
  emit({ phase: 'ping', latency: lat.latency, jitter: lat.jitter, progress: 1 });

  const reqs = new Set();
  const down = await measure(10, 6, (st) => {
    st.cleanup = () => reqs.forEach(r => r.destroy());
    const loop = () => {
      if (st.stop) return;
      const req = https.get({ host: CF, path: '/__down?bytes=50000000', agent: cfAgent, headers: { 'User-Agent': 'MYUBUNTU' } }, (res) => {
        res.on('data', (c) => { st.bytes += c.length; });
        res.on('end', () => { reqs.delete(req); loop(); });
        res.on('error', () => { reqs.delete(req); setTimeout(loop, 200); });
      });
      req.on('error', () => { reqs.delete(req); if (!st.stop) setTimeout(loop, 300); });
      reqs.add(req);
    };
    loop();
  }, (mbps, progress) => emit({ phase: 'download', mbps, progress }));
  if (!(down > 0)) throw new Error('Cloudflare: download falhou (sem ligação a speed.cloudflare.com?)');

  const chunk = crypto.randomBytes(256 * 1024);
  const upReqs = new Set();
  const up = await measure(10, 4, (st) => {
    st.cleanup = () => upReqs.forEach(r => r.destroy());
    const loop = () => {
      if (st.stop) return;
      const size = 16 * chunk.length; // 4 MB per request
      const req = https.request({ host: CF, path: '/__up', method: 'POST', agent: cfAgent, headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': size, 'User-Agent': 'MYUBUNTU' } }, (res) => {
        res.resume();
        res.on('end', () => { upReqs.delete(req); loop(); });
      });
      req.on('error', () => { upReqs.delete(req); if (!st.stop) setTimeout(loop, 300); });
      upReqs.add(req);
      let sent = 0;
      const write = () => {
        while (sent < size && !st.stop) {
          sent += chunk.length;
          const ok = req.write(chunk, () => { st.bytes += chunk.length; });
          if (!ok) { req.once('drain', write); return; }
        }
        if (!st.stop) req.end();
      };
      write();
    };
    loop();
  }, (mbps, progress) => emit({ phase: 'upload', mbps, progress }));

  return {
    ping: lat.latency,
    jitter: lat.jitter,
    down,
    up,
    isp: meta.asOrganization || '',
    server: `Cloudflare ${meta.colo || ''}${meta.city ? ' — ' + meta.city : ''}`,
  };
}

// ---------------------------------------------------------------- orchestration
function run({ serverId, label }, emit) {
  if (running) throw new Error('Já existe um teste a decorrer');
  running = true;
  emit({ phase: 'start', label });
  (async () => {
    let lastErr = null;
    if (ENGINE !== 'cloudflare') {
      for (let attempt = 1; attempt <= OOKLA_TRIES; attempt++) {
        try {
          const r = await runOokla({ serverId }, emit);
          const e = addHistory({ kind: 'internet', label, ...r });
          emit({ phase: 'done', result: e });
          return;
        } catch (e) {
          lastErr = e;
          console.warn(`[speedtest] Ookla attempt ${attempt} failed: ${e.message}`);
          if (attempt < OOKLA_TRIES) { emit({ phase: 'retry', message: e.message }); await new Promise(r => setTimeout(r, 1500)); }
        }
      }
      if (ENGINE === 'ookla') { emit({ phase: 'error', message: lastErr.message }); return; }
      emit({ phase: 'fallback', message: `Ookla falhou (${lastErr.message}) — a usar Cloudflare` });
    }
    try {
      const r = await runCloudflare(emit);
      const e = addHistory({ kind: 'internet', label: `${label} · Cloudflare`, ...r });
      emit({ phase: 'done', result: e });
    } catch (e) {
      emit({ phase: 'error', message: (lastErr ? `Ookla: ${lastErr.message} · ` : '') + `Cloudflare: ${e.message}` });
    }
  })().finally(() => { running = false; });
  return { ok: true };
}

module.exports = {
  run,
  servers,
  isRunning: () => running,
  history: () => history,
  addLanResult: (r) => addHistory({ kind: 'lan', label: 'Rede local', ping: Number(r.ping) || 0, jitter: Number(r.jitter) || 0, down: Number(r.down) || 0, up: Number(r.up) || 0, server: String(r.client || '').slice(0, 80) }),
  clearHistory: () => { history = []; saveJSON(HIST_FILE, history); },
};
