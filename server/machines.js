'use strict';
// Other machines: each one runs its own MYUBUNTU container. This instance keeps the list and proxies
// /node/<id>/... to http://<machine>/... so the browser only ever talks to one dashboard.
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { loadJSON, saveJSON } = require('./util');

const FILE = 'machines.json';
let machines = loadJSON(FILE, []);
const status = {}; // id -> { online, hostname, ip, os, checked, error }

const insecure = new https.Agent({ rejectUnauthorized: false, keepAlive: true });
const plain = new http.Agent({ keepAlive: true });

function norm(url) {
  let u = String(url || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//.test(u)) u = 'http://' + u;
  return u;
}

function authHeader(m) {
  return m.user ? { Authorization: 'Basic ' + Buffer.from(`${m.user}:${m.pass || ''}`).toString('base64') } : {};
}

function getJSON(m, p, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const url = new URL(norm(m.url) + p);
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.get(url, { headers: authHeader(m), timeout, agent: url.protocol === 'https:' ? insecure : plain }, (res) => {
      let b = '';
      res.on('data', c => { b += c; });
      res.on('end', () => {
        if (res.statusCode === 401) return reject(new Error('utilizador/password errados'));
        if (res.statusCode >= 400) return reject(new Error(`HTTP ${res.statusCode}`));
        try { resolve(JSON.parse(b)); } catch (_) { reject(new Error('não parece um MYUBUNTU')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('sem resposta')));
    req.on('error', reject);
  });
}

async function check(m) {
  try {
    const j = await getJSON(m, '/api/info');
    const i = j.info || {};
    status[m.id] = { online: true, hostname: i.hostname, ip: i.ip, os: i.os, checked: Date.now() };
  } catch (e) {
    status[m.id] = { ...(status[m.id] || {}), online: false, error: e.message, checked: Date.now() };
  }
  return status[m.id];
}

function checkAll() { return Promise.all(machines.map(check)); }
setInterval(checkAll, 30000).unref();
setTimeout(checkAll, 1500).unref();

function list() {
  return machines.map(m => ({ id: m.id, name: m.name, url: m.url, user: m.user || '', hasPass: !!m.pass, ...(status[m.id] || {}) }));
}

async function test(body) {
  const m = { url: body.url, user: body.user, pass: body.pass };
  const j = await getJSON(m, '/api/info');
  return { ok: true, hostname: (j.info || {}).hostname, os: (j.info || {}).os };
}

async function add(body) {
  if (!body.url) throw new Error('Indica o endereço (ex.: 192.168.1.110:8088)');
  const m = { id: crypto.randomBytes(4).toString('hex'), name: String(body.name || '').trim(), url: norm(body.url), user: body.user || '', pass: body.pass || '' };
  const t = await test(m);
  if (!m.name) m.name = t.hostname || m.url;
  machines.push(m);
  saveJSON(FILE, machines);
  await check(m);
  return list().find(x => x.id === m.id);
}

function update(id, body) {
  const m = machines.find(x => x.id === id);
  if (!m) throw new Error('máquina não encontrada');
  if (body.name !== undefined) m.name = String(body.name).trim();
  if (body.url !== undefined) m.url = norm(body.url);
  if (body.user !== undefined) m.user = body.user;
  if (body.pass) m.pass = body.pass;
  saveJSON(FILE, machines);
  check(m);
  return m;
}

function remove(id) {
  machines = machines.filter(x => x.id !== id);
  delete status[id];
  saveJSON(FILE, machines);
}

// Stream any request (including SSE and the LAN speed test) to the remote MYUBUNTU.
function proxy(id, rest, req, res) {
  const m = machines.find(x => x.id === id);
  if (!m) { res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'máquina desconhecida' })); }
  const url = new URL(norm(m.url) + rest);
  const lib = url.protocol === 'https:' ? https : http;
  const headers = { ...req.headers, ...authHeader(m), host: url.host };
  delete headers.authorization;
  Object.assign(headers, authHeader(m));
  delete headers['accept-encoding'];
  const preq = lib.request(url, { method: req.method, headers, agent: url.protocol === 'https:' ? insecure : plain }, (pres) => {
    const h = { ...pres.headers };
    delete h['www-authenticate']; // never trigger a browser login prompt for the remote
    res.writeHead(pres.statusCode, h);
    pres.pipe(res);
  });
  preq.on('error', (e) => {
    if (!res.headersSent) { res.writeHead(502, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: `${m.name}: ${e.message}` })); }
    else res.end();
  });
  res.on('close', () => preq.destroy()); // browser went away (e.g. closed an SSE stream)
  req.pipe(preq);
}

module.exports = { list, add, update, remove, test, proxy, checkAll };
