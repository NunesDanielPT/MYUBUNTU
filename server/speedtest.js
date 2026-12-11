'use strict';
// Internet speed test using the official Ookla Speedtest CLI (streams JSONL progress).
const { spawn, execFile } = require('child_process');
const crypto = require('crypto');
const { loadJSON, saveJSON } = require('./util');

const BIN = process.env.SPEEDTEST_BIN || 'speedtest';
const LICENSE = ['--accept-license', '--accept-gdpr'];
const HIST_FILE = 'speedtests.json';

let history = loadJSON(HIST_FILE, []);
let running = null;
let serversCache = { t: 0, list: [] };

function addHistory(entry) {
  history.unshift({ id: crypto.randomUUID(), t: Date.now(), ...entry });
  history = history.slice(0, 60);
  saveJSON(HIST_FILE, history);
}

function servers(force) {
  if (!force && Date.now() - serversCache.t < 3600e3 && serversCache.list.length) return Promise.resolve(serversCache.list);
  return new Promise((resolve, reject) => {
    execFile(BIN, [...LICENSE, '--servers', '-f', 'json'], { timeout: 30000 }, (err, stdout) => {
      if (err) return reject(new Error('Speedtest CLI: ' + err.message));
      try {
        const j = JSON.parse(stdout.trim().split('\n').pop());
        serversCache = { t: Date.now(), list: (j.servers || []).map(s => ({ id: s.id, name: s.name, location: s.location, country: s.country, host: s.host })) };
        resolve(serversCache.list);
      } catch (e) { reject(new Error('Resposta inválida do speedtest')); }
    });
  });
}

// emit(event) is called with {phase, ...}
function run({ serverId, label }, emit) {
  if (running) throw new Error('Já existe um teste a decorrer');
  const args = [...LICENSE, '-f', 'jsonl', '-p', 'yes'];
  if (serverId) args.push('-s', String(Number(serverId)));
  const proc = spawn(BIN, args);
  running = proc;
  let buf = '';
  let server = null;
  let finished = false;
  emit({ phase: 'start', label });
  const onLine = (line) => {
    let j;
    try { j = JSON.parse(line); } catch (_) { return; }
    switch (j.type) {
      case 'testStart': server = j.server; emit({ phase: 'server', server: j.server, isp: j.isp }); break;
      case 'ping': emit({ phase: 'ping', latency: j.ping.latency, jitter: j.ping.jitter, progress: j.ping.progress }); break;
      case 'download': emit({ phase: 'download', mbps: (j.download.bandwidth * 8) / 1e6, progress: j.download.progress }); break;
      case 'upload': emit({ phase: 'upload', mbps: (j.upload.bandwidth * 8) / 1e6, progress: j.upload.progress }); break;
      case 'result': {
        finished = true;
        const r = {
          kind: 'internet',
          label,
          ping: j.ping.latency,
          jitter: j.ping.jitter,
          down: (j.download.bandwidth * 8) / 1e6,
          up: (j.upload.bandwidth * 8) / 1e6,
          loss: j.packetLoss,
          isp: j.isp,
          server: j.server ? `${j.server.name} — ${j.server.location}` : '',
          url: j.result && j.result.url,
        };
        addHistory(r);
        emit({ phase: 'done', result: r });
        break;
      }
      case 'log':
        if (j.level === 'error') emit({ phase: 'error', message: j.message });
        break;
      default: break;
    }
  };
  proc.stdout.on('data', (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); }
  });
  let err = '';
  proc.stderr.on('data', (d) => { err += d.toString(); });
  proc.on('error', (e) => { running = null; emit({ phase: 'error', message: 'Speedtest CLI não encontrado: ' + e.message }); });
  proc.on('close', (code) => {
    running = null;
    if (buf.trim()) onLine(buf.trim());
    if (!finished) {
      let msg = err.trim().split('\n').pop() || `terminou com código ${code}`;
      try { msg = JSON.parse(msg).message || msg; } catch (_) { /* plain text */ }
      emit({ phase: 'error', message: msg });
    }
  });
  return { ok: true, server };
}

module.exports = {
  run,
  servers,
  isRunning: () => !!running,
  history: () => history,
  addLanResult: (r) => {
    const e = { kind: 'lan', label: 'Rede local', ping: Number(r.ping) || 0, jitter: Number(r.jitter) || 0, down: Number(r.down) || 0, up: Number(r.up) || 0, server: String(r.client || '').slice(0, 80) };
    addHistory(e);
    return e;
  },
  clearHistory: () => { history = []; saveJSON(HIST_FILE, history); },
};
