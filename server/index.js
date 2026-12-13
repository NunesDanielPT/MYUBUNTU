'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const metrics = require('./metrics');
const net = require('./netstore');
const sys = require('./sysstore');
const nas = require('./nas');
const plugs = require('./plugs');
const machines = require('./machines');
const portainer = require('./portainer');
const speedtest = require('./speedtest');
const { ensureDataDir, loadJSON, saveJSON, DATA_DIR } = require('./util');

const PORT = Number(process.env.PORT || 8080);
const PUBLIC = path.join(__dirname, '..', 'public');
const USER = process.env.DASH_USER || '';
const PASS = process.env.DASH_PASSWORD || '';

ensureDataDir();

// Is /data a real mount (bind/volume)? If not, history is lost when the container is re-created.
let dataPersistent = true;
try {
  const mi = fs.readFileSync('/proc/self/mountinfo', 'utf8');
  dataPersistent = mi.split('\n').some(l => l.split(' ')[4] === DATA_DIR);
} catch (_) { /* not linux */ }

// ---------------- sampling loop ----------------
let info = null;
let snapshot = {};
const powerRing = [];
const cpuRing = [];
const memRing = [];
const tempRing = [];
const gpuRing = [];
const clients = new Set();

function broadcast(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) { try { res.write(msg); } catch (_) { clients.delete(res); } }
}

async function tick() {
  try {
    const [netc, cpu, mem, disks, fsys, power, sensors] = await Promise.all([
      metrics.readNet(), metrics.readCpu(), metrics.readMem(), metrics.readDiskIO(),
      metrics.readFilesystems(), metrics.readPower(), metrics.readSensors(),
    ]);
    const gpu = await metrics.readGpu(power).catch(() => []);
    net.addSample(netc);
    nas.setHostFilesystems(fsys);
    if (info) info.netIfaces = Object.keys(netc.ifaces);
    if (power.watts != null) { powerRing.push({ t: Date.now(), w: power.watts }); while (powerRing.length > 300) powerRing.shift(); }
    sys.add({ gpu: gpu.length && gpu[0].busy != null ? gpu[0].busy : null, cpu: cpu ? cpu.total : null, mem: mem && mem.total ? (mem.used / mem.total) * 100 : null, watts: power.watts, temp: sensors.cpuTemp });
    if (cpu) { cpuRing.push(cpu.total); while (cpuRing.length > 300) cpuRing.shift(); }
    if (mem && mem.total) { memRing.push((mem.used / mem.total) * 100); while (memRing.length > 300) memRing.shift(); }
    if (gpu.length && gpu[0].busy != null) { gpuRing.push(gpu[0].busy); while (gpuRing.length > 300) gpuRing.shift(); }
    if (sensors.cpuTemp != null) { tempRing.push(sensors.cpuTemp); while (tempRing.length > 300) tempRing.shift(); }
    snapshot = { t: Date.now(), gpu, cpu, mem, disks, fs: fsys, power, sensors, net: net.today(), speedtestRunning: speedtest.isRunning() };
    if (clients.size) broadcast('metrics', snapshot);
  } catch (e) {
    console.error('[tick]', e.message);
  }
}

function saveRings() {
  saveJSON('rings.json', { t: Date.now(), net: net.live(), power: powerRing, cpu: cpuRing, mem: memRing, temp: tempRing, gpu: gpuRing, nas: nas.rings(), plugs: plugs.rings() });
}
function restoreRings() {
  const r = loadJSON('rings.json', null);
  if (!r || Date.now() - r.t > 15 * 60e3) return; // too old to be "live"
  net.restoreLive(r.net);
  for (const [ring, src] of [[powerRing, r.power], [cpuRing, r.cpu], [memRing, r.mem], [tempRing, r.temp], [gpuRing, r.gpu]]) if (Array.isArray(src)) ring.push(...src.slice(-300));
  nas.restoreRings(r.nas);
  plugs.restoreRings(r.plugs);
}
function persistAll() { net.persist(); sys.persist(); nas.persist(); plugs.persist(); saveRings(); }

(async () => {
  restoreRings();
  info = await metrics.systemInfo();
  info.dataPersistent = dataPersistent;
  console.log(`[myubuntu] data dir ${DATA_DIR} ${dataPersistent ? 'is persistent' : 'is NOT a mount — history will be lost on update!'}`);
  console.log(`[myubuntu] host=${info.hostname} proc=${metrics.PROC} sys=${metrics.SYS} root=${metrics.ROOT} net=${info.netScope}`);
  await tick();
  setInterval(tick, 1000);
  setInterval(persistAll, 30000);
  nas.onUpdate((snap) => broadcast('nas', snap));
  nas.start();
  plugs.onUpdate((l) => broadcast('plugs', l));
  plugs.start();
})();

function shutdown() { try { persistAll(); } finally { process.exit(0); } }
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

// ---------------- helpers ----------------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2' };

function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      const txt = Buffer.concat(chunks).toString('utf8');
      try { resolve(txt ? JSON.parse(txt) : {}); } catch (e) { reject(new Error('JSON inválido')); }
    });
    req.on('error', reject);
  });
}

function authOk(req) {
  if (!USER || !PASS) return true;
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return false;
  const [u, ...p] = Buffer.from(h.slice(6), 'base64').toString().split(':');
  const a = Buffer.from(`${u}:${p.join(':')}`);
  const b = Buffer.from(`${USER}:${PASS}`);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function serveStatic(req, res, pathname) {
  let file = path.normalize(path.join(PUBLIC, pathname === '/' ? 'index.html' : pathname));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { file = path.join(PUBLIC, 'index.html'); }
    fs.readFile(file, (e, data) => {
      if (e) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  });
}

// random payload for the LAN test (incompressible)
const RAND = crypto.randomBytes(1024 * 1024);

// ---------------- router ----------------
const server = http.createServer(async (req, res) => {
  if (req.url === '/healthz') { res.writeHead(200); return res.end('ok'); }
  if (!authOk(req)) {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="MYUBUNTU"' });
    return res.end('auth required');
  }
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  const m = req.method;

  try {
    // ---- live stream (SSE)
    if (p === '/api/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(`event: hello\ndata: ${JSON.stringify({ info, live: net.live(), power: powerRing, cpu: cpuRing, mem: memRing, temp: tempRing, gpu: gpuRing, plugs: plugs.list(), plugRings: plugs.rings(), nas: { snapshot: nas.snapshot(), rings: nas.rings(), enabled: nas.config().enabled && !!nas.config().host } })}\n\n`);
      if (snapshot.t) res.write(`event: metrics\ndata: ${JSON.stringify(snapshot)}\n\n`);
      clients.add(res);
      const ka = setInterval(() => res.write(': ka\n\n'), 20000);
      req.on('close', () => { clearInterval(ka); clients.delete(res); });
      return;
    }

    if (p === '/api/info' && m === 'GET') return send(res, 200, { info, snapshot });
    if (p === '/api/net/history' && m === 'GET') return send(res, 200, net.history(url.searchParams.get('range') || '30'));
    if (p === '/api/sys/history' && m === 'GET') return send(res, 200, sys.history(url.searchParams.get('range') || 'today'));
    // ---- multi-machine proxy: /node/<id>/... -> that machine's MYUBUNTU
    let mm;
    if ((mm = req.url.match(/^\/node\/([0-9a-f]+)(\/.*)$/))) return machines.proxy(mm[1], mm[2], req, res);

    // ---- machines (central only)
    if (p === '/api/machines' && m === 'GET') return send(res, 200, machines.list());
    if (p === '/api/machines' && m === 'POST') return send(res, 200, await machines.add(await readBody(req)));
    if (p === '/api/machines/test' && m === 'POST') return send(res, 200, await machines.test(await readBody(req)));
    if ((mm = p.match(/^\/api\/machines\/([0-9a-f]+)$/))) {
      if (m === 'PUT') return send(res, 200, machines.update(mm[1], await readBody(req)));
      if (m === 'DELETE') { machines.remove(mm[1]); return send(res, 200, { ok: true }); }
    }

    // ---- UI settings (which modules are visible), per machine (central only)
    if (p === '/api/ui' && m === 'GET') return send(res, 200, loadJSON('ui.json', {}));
    if (p === '/api/ui' && m === 'PUT') { const b = await readBody(req); const cur = loadJSON('ui.json', {}); cur[String(b.node || 'local')] = b.settings || {}; saveJSON('ui.json', cur); return send(res, 200, cur); }

    // ---- smart plugs
    if (p === '/api/plugs' && m === 'GET') return send(res, 200, { plugs: plugs.list(), types: plugs.types() });
    if (p === '/api/plugs' && m === 'POST') return send(res, 200, await plugs.add(await readBody(req)));
    if (p === '/api/plugs/detect' && m === 'POST') { const b = await readBody(req); return send(res, 200, (await plugs.detect(b.host, b)) || { type: null }); }
    if ((mm = p.match(/^\/api\/plugs\/([0-9a-f]+)\/toggle$/)) && m === 'POST') { const b = await readBody(req); return send(res, 200, await plugs.toggle(mm[1], b.on)); }
    if ((mm = p.match(/^\/api\/plugs\/([0-9a-f]+)\/history$/)) && m === 'GET') return send(res, 200, plugs.history(mm[1], url.searchParams.get('range') || 'today'));
    if ((mm = p.match(/^\/api\/plugs\/([0-9a-f]+)$/))) {
      if (m === 'PUT') return send(res, 200, plugs.update(mm[1], await readBody(req)));
      if (m === 'DELETE') { plugs.remove(mm[1]); return send(res, 200, { ok: true }); }
    }

    if (p === '/api/nas/history' && m === 'GET') return send(res, 200, nas.history(url.searchParams.get('range') || 'today'));
    if (p === '/api/nas/config' && m === 'GET') return send(res, 200, nas.config());
    if (p === '/api/nas/config' && m === 'PUT') { const b = await readBody(req); return send(res, 200, nas.saveConfig(b)); }
    if (p === '/api/nas/test' && m === 'POST') { const b = await readBody(req); return send(res, 200, await nas.test(b)); }
    if (p === '/api/disks/refresh' && m === 'POST') return send(res, 200, await metrics.readFilesystems(true));

    // ---- LAN speed test (browser <-> server)
    if (p === '/api/lan/ping') { res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain' }); return res.end('pong'); }
    if (p === '/api/lan/down' && m === 'GET') {
      const mb = Math.min(2000, Math.max(1, Number(url.searchParams.get('mb')) || 100));
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'Content-Length': mb * RAND.length });
      let sent = 0;
      const pump = () => {
        while (sent < mb) {
          sent++;
          if (!res.write(RAND)) { res.once('drain', pump); return; }
        }
        res.end();
      };
      req.on('close', () => { sent = mb; });
      return pump();
    }
    if (p === '/api/lan/up' && m === 'POST') {
      let n = 0;
      req.on('data', c => { n += c.length; });
      req.on('end', () => send(res, 200, { bytes: n }));
      return;
    }
    if (p === '/api/lan/result' && m === 'POST') {
      const b = await readBody(req);
      b.client = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').replace('::ffff:', '');
      const e = speedtest.addLanResult(b);
      broadcast('speedtest', { phase: 'history' });
      return send(res, 200, e);
    }

    // ---- Internet speed test
    if (p === '/api/speedtest/servers' && m === 'GET') return send(res, 200, await speedtest.servers(url.searchParams.get('refresh') === '1'));
    if (p === '/api/speedtest/history' && m === 'GET') return send(res, 200, speedtest.history());
    if (p === '/api/speedtest/history' && m === 'DELETE') { speedtest.clearHistory(); return send(res, 200, { ok: true }); }
    if (p === '/api/speedtest/run' && m === 'POST') {
      const b = await readBody(req);
      const r = speedtest.run({ serverId: b.serverId, label: b.label || (b.serverId ? 'Servidor escolhido' : 'Internet (auto)') }, ev => broadcast('speedtest', ev));
      return send(res, 200, r);
    }

    // ---- Portainer
    if (p === '/api/docker/overview' && m === 'GET') {
      if (!portainer.configured()) return send(res, 200, { error: 'PORTAINER_TOKEN não definido', stacks: [] });
      return send(res, 200, await portainer.overview());
    }
    let r;
    if ((r = p.match(/^\/api\/docker\/containers\/([\w.-]+)\/(start|stop|restart|kill|pause|unpause)$/)) && m === 'POST') return send(res, 200, await portainer.containerAction(r[1], r[2]));
    if ((r = p.match(/^\/api\/docker\/containers\/([\w.-]+)\/recreate$/)) && m === 'POST') { const b = await readBody(req); return send(res, 200, await portainer.containerRecreate(r[1], b.pull)); }
    if ((r = p.match(/^\/api\/docker\/containers\/([\w.-]+)\/logs$/)) && m === 'GET') { res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(await portainer.containerLogs(r[1], url.searchParams.get('tail'))); }
    if ((r = p.match(/^\/api\/docker\/containers\/([\w.-]+)\/stats$/)) && m === 'GET') return send(res, 200, await portainer.containerStats(r[1]));
    if ((r = p.match(/^\/api\/docker\/stacks\/(\d+)\/file$/)) && m === 'GET') return send(res, 200, await portainer.stackFile(r[1]));
    if ((r = p.match(/^\/api\/docker\/stacks\/(\d+)$/)) && m === 'PUT') { const b = await readBody(req); return send(res, 200, await portainer.stackUpdate(r[1], b.content, b.env, { pull: b.pull, prune: b.prune })); }
    if ((r = p.match(/^\/api\/docker\/stacks\/(\d+)\/(start|stop)$/)) && m === 'POST') return send(res, 200, await portainer.stackAction(r[1], r[2]));

    if (p.startsWith('/api/')) return send(res, 404, { error: 'not found' });
    return serveStatic(req, res, p);
  } catch (e) {
    console.error('[api]', m, p, e.message);
    if (!res.headersSent) send(res, e.status && e.status < 600 ? e.status : 500, { error: e.message });
    else try { res.end(); } catch (_) { /* ignore */ }
  }
});

server.listen(PORT, () => console.log(`[myubuntu] listening on :${PORT}`));
