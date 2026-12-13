'use strict';
// Host metrics read straight from the host's /proc and /sys (bind-mounted into the container).
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch (_) { return false; } }
function readSync(p) { try { return fs.readFileSync(p, 'utf8'); } catch (_) { return null; } }
async function read(p) { try { return await fsp.readFile(p, 'utf8'); } catch (_) { return null; } }
async function readNum(p) { const s = await read(p); if (s == null) return null; const n = Number(s.trim()); return Number.isFinite(n) ? n : null; }

const PROC = isDir(process.env.HOST_PROC || '/host/proc') ? (process.env.HOST_PROC || '/host/proc') : '/proc';
const SYS = isDir(process.env.HOST_SYS || '/host/sys') ? (process.env.HOST_SYS || '/host/sys') : '/sys';
const ROOT = isDir(path.join(process.env.HOST_ROOT || '/hostfs', 'etc')) ? (process.env.HOST_ROOT || '/hostfs') : '/';

// Network counters: /proc/1/net/dev of the HOST procfs = host network namespace (no network_mode: host needed).
let NETDEV = path.join(PROC, '1/net/dev');
let netScope = 'host';
if (readSync(NETDEV) == null) { NETDEV = path.join(PROC, 'net/dev'); netScope = PROC === '/proc' ? 'container' : 'host?'; }

const IFACE_EXCLUDE = /^(lo|docker|br-|veth|virbr|tun|tap|wg|tailscale|zt|cni|flannel|kube|vnet|dummy|lxc|lxd|podman|cali|vxlan|ifb|sit|ip6tnl|gre)/;
const IFACE_ONLY = (process.env.NET_IFACES || '').split(',').map(s => s.trim()).filter(Boolean);

function parseNetDev(txt) {
  const out = {};
  if (!txt) return out;
  for (const line of txt.split('\n').slice(2)) {
    const m = line.match(/^\s*([^:]+):\s*(.*)$/);
    if (!m) continue;
    const f = m[2].trim().split(/\s+/).map(Number);
    out[m[1].trim()] = { rx: f[0], tx: f[8] };
  }
  return out;
}

function selectIfaces(all) {
  const names = Object.keys(all);
  if (IFACE_ONLY.length) return names.filter(n => IFACE_ONLY.includes(n));
  return names.filter(n => !IFACE_EXCLUDE.test(n));
}

async function readNet() {
  const all = parseNetDev(await read(NETDEV));
  const sel = selectIfaces(all);
  let rx = 0, tx = 0;
  const ifaces = {};
  for (const n of sel) { rx += all[n].rx; tx += all[n].tx; ifaces[n] = all[n]; }
  return { rx, tx, ifaces };
}

// ---------- static-ish system info ----------
async function systemInfo() {
  const osr = (await read(path.join(ROOT, 'etc/os-release'))) || '';
  const pretty = (osr.match(/^PRETTY_NAME="?([^"\n]*)"?/m) || [])[1] || 'Linux';
  const cpuinfo = (await read(path.join(PROC, 'cpuinfo'))) || '';
  const model = ((cpuinfo.match(/^model name\s*:\s*(.*)$/m) || [])[1] || '').replace(/\s+/g, ' ').trim();
  const hostname = ((await read(path.join(PROC, 'sys/kernel/hostname'))) || '').trim();
  const kernel = ((await read(path.join(PROC, 'sys/kernel/osrelease'))) || '').trim();
  return {
    hostname: process.env.HOST_NAME || hostname || 'ubuntu',
    ip: process.env.HOST_IP || '',
    os: pretty,
    kernel,
    cpuModel: model,
    netScope,
    netIfaces: [],
  };
}

// ---------- CPU ----------
let prevCpu = null;
async function readCpu() {
  const txt = await read(path.join(PROC, 'stat'));
  if (!txt) return null;
  const cur = {};
  for (const line of txt.split('\n')) {
    if (!line.startsWith('cpu')) continue;
    const p = line.trim().split(/\s+/);
    const v = p.slice(1).map(Number);
    const idle = v[3] + (v[4] || 0);
    const total = v.slice(0, 8).reduce((a, b) => a + b, 0);
    cur[p[0]] = { idle, total };
  }
  let res = null;
  if (prevCpu) {
    const pct = k => {
      const a = prevCpu[k], b = cur[k];
      if (!a || !b) return 0;
      const dt = b.total - a.total, di = b.idle - a.idle;
      return dt > 0 ? Math.max(0, Math.min(100, (1 - di / dt) * 100)) : 0;
    };
    const cores = Object.keys(cur).filter(k => k !== 'cpu').sort((a, b) => Number(a.slice(3)) - Number(b.slice(3))).map(pct);
    res = { total: pct('cpu'), cores };
  }
  prevCpu = cur;
  const la = ((await read(path.join(PROC, 'loadavg'))) || '0 0 0').split(' ').slice(0, 3).map(Number);
  const up = Number(((await read(path.join(PROC, 'uptime'))) || '0').split(' ')[0]);
  return res ? { ...res, load: la, uptime: up } : { total: 0, cores: [], load: la, uptime: up };
}

// ---------- Memory ----------
async function readMem() {
  const txt = await read(path.join(PROC, 'meminfo'));
  if (!txt) return null;
  const m = {};
  for (const line of txt.split('\n')) {
    const r = line.match(/^(\w+):\s+(\d+)/);
    if (r) m[r[1]] = Number(r[2]) * 1024;
  }
  const total = m.MemTotal || 0;
  const avail = m.MemAvailable != null ? m.MemAvailable : (m.MemFree + (m.Cached || 0) + (m.Buffers || 0));
  return {
    total,
    used: total - avail,
    available: avail,
    cached: (m.Cached || 0) + (m.Buffers || 0) + (m.SReclaimable || 0),
    swapTotal: m.SwapTotal || 0,
    swapUsed: (m.SwapTotal || 0) - (m.SwapFree || 0),
  };
}

// ---------- Disk I/O ----------
const DISK_RE = /^(sd[a-z]+|nvme\d+n\d+|mmcblk\d+|vd[a-z]+|xvd[a-z]+|hd[a-z]+|md\d+)$/;
let prevDisk = null, prevDiskT = 0;
const diskModel = {};
async function readDiskIO() {
  const txt = await read(path.join(PROC, 'diskstats'));
  if (!txt) return [];
  const now = Date.now();
  const cur = {};
  for (const line of txt.split('\n')) {
    const p = line.trim().split(/\s+/);
    if (p.length < 14 || !DISK_RE.test(p[2])) continue;
    cur[p[2]] = { r: Number(p[5]) * 512, w: Number(p[9]) * 512, busy: Number(p[12]) };
  }
  const out = [];
  const dt = (now - prevDiskT) / 1000;
  for (const [name, c] of Object.entries(cur)) {
    const sizeSectors = await readNum(path.join(SYS, 'block', name, 'size'));
    if (!sizeSectors || sizeSectors * 512 < 1e9) continue; // skip tiny/virtual devices
    if (diskModel[name] === undefined) {
      diskModel[name] = ((await read(path.join(SYS, 'block', name, 'device/model'))) || '').trim();
    }
    const rot = await readNum(path.join(SYS, 'block', name, 'queue/rotational'));
    const p = prevDisk && prevDisk[name];
    out.push({
      name,
      model: diskModel[name],
      size: sizeSectors * 512,
      rotational: rot === 1,
      readBps: p && dt > 0 ? Math.max(0, (c.r - p.r) / dt) : 0,
      writeBps: p && dt > 0 ? Math.max(0, (c.w - p.w) / dt) : 0,
      util: p && dt > 0 ? Math.min(100, Math.max(0, (c.busy - p.busy) / (dt * 10))) : 0,
    });
  }
  prevDisk = cur; prevDiskT = now;
  return out;
}

// ---------- Filesystems (usage) ----------
const FS_TYPES = new Set(['ext2', 'ext3', 'ext4', 'xfs', 'btrfs', 'zfs', 'vfat', 'exfat', 'ntfs', 'ntfs3', 'fuseblk', 'f2fs', 'hfsplus', 'apfs', 'cifs', 'smb3', 'nfs', 'nfs4']);
const NET_FS = new Set(['cifs', 'smb3', 'nfs', 'nfs4']);
const FS_SKIP = /^\/(snap|var\/lib\/docker|var\/snap|run|proc|sys|dev)(\/|$)/;
let fsCache = [];
let fsLast = 0;
const fsPending = new Set();

function statfsTimeout(p, ms) {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), ms);
    fs.statfs(p, (err, s) => { clearTimeout(t); resolve(err ? null : s); });
  });
}

async function readFilesystems(force) {
  if (!force && Date.now() - fsLast < 15000) return fsCache;
  fsLast = Date.now();
  const txt = (await read(path.join(PROC, '1/mounts'))) || (await read(path.join(PROC, 'mounts'))) || '';
  const seen = new Set();
  const out = [];
  for (const line of txt.split('\n')) {
    const [dev, mpRaw, type] = line.split(' ');
    if (!dev || !FS_TYPES.has(type)) continue;
    const mp = mpRaw.replace(/\\040/g, ' ');
    if (FS_SKIP.test(mp)) continue;
    if (seen.has(dev)) continue;
    seen.add(dev);
    const key = dev + '|' + mp;
    if (fsPending.has(key)) continue; // a previous statfs is still hanging (offline NAS)
    fsPending.add(key);
    const s = await statfsTimeout(path.join(ROOT, mp), NET_FS.has(type) ? 1500 : 3000);
    fsPending.delete(key);
    if (!s || !s.blocks) continue;
    const total = s.blocks * s.bsize;
    const free = s.bavail * s.bsize;
    const used = (s.blocks - s.bfree) * s.bsize;
    out.push({ dev, mount: mp, type, total, used, free, network: NET_FS.has(type) });
  }
  out.sort((a, b) => (a.mount === '/' ? -1 : b.mount === '/' ? 1 : a.mount.localeCompare(b.mount)));
  fsCache = out;
  return out;
}

// ---------- Power (Intel RAPL + battery) ----------
let raplDomains = null;
let prevRapl = {};
async function discoverRapl() {
  const base = path.join(SYS, 'class/powercap');
  const list = [];
  let entries = [];
  try { entries = await fsp.readdir(base); } catch (_) { return list; }
  for (const e of entries) {
    if (!/^intel-rapl:\d+(:\d+)?$/.test(e)) continue;
    const dir = path.join(base, e);
    const name = ((await read(path.join(dir, 'name'))) || e).trim();
    const max = await readNum(path.join(dir, 'max_energy_range_uj'));
    const test = await readNum(path.join(dir, 'energy_uj'));
    if (test == null) continue; // not readable
    list.push({ id: e, name, dir, max: max || 2 ** 32, top: !e.split(':')[2] });
  }
  return list;
}

async function readPower() {
  if (raplDomains === null) raplDomains = await discoverRapl();
  const now = process.hrtime.bigint();
  const domains = [];
  for (const d of raplDomains) {
    const e = await readNum(path.join(d.dir, 'energy_uj'));
    if (e == null) continue;
    const p = prevRapl[d.id];
    let w = null;
    if (p) {
      let de = e - p.e;
      if (de < 0) de += d.max;
      const dt = Number(now - p.t) / 1e9;
      if (dt > 0) w = de / dt / 1e6;
    }
    prevRapl[d.id] = { e, t: now };
    if (w != null) domains.push({ name: d.name, top: d.top, watts: w });
  }
  // battery / AC (MacBook)
  let battery = null;
  let ac = null;
  try {
    const psBase = path.join(SYS, 'class/power_supply');
    for (const e of await fsp.readdir(psBase)) {
      const dir = path.join(psBase, e);
      const type = ((await read(path.join(dir, 'type'))) || '').trim();
      if (type === 'Mains') ac = (await readNum(path.join(dir, 'online'))) === 1;
      if (type === 'Battery') {
        let pw = await readNum(path.join(dir, 'power_now'));
        if (pw == null) {
          const cur = await readNum(path.join(dir, 'current_now'));
          const vol = await readNum(path.join(dir, 'voltage_now'));
          if (cur != null && vol != null) pw = (cur * vol) / 1e6;
        }
        battery = {
          name: e,
          capacity: await readNum(path.join(dir, 'capacity')),
          status: ((await read(path.join(dir, 'status'))) || '').trim(),
          watts: pw != null ? pw / 1e6 : null,
        };
      }
    }
  } catch (_) { /* no power_supply */ }

  const psys = domains.find(d => d.name === 'psys');
  const pkg = domains.filter(d => d.top && /^package/.test(d.name));
  let main = null, source = null;
  if (psys) { main = psys.watts; source = 'psys'; }
  else if (pkg.length) {
    main = pkg.reduce((a, d) => a + d.watts, 0);
    const dram = domains.find(d => d.name === 'dram');
    if (dram) main += dram.watts;
    source = 'package';
  } else if (battery && battery.watts && battery.status === 'Discharging') { main = battery.watts; source = 'battery'; }
  return { watts: main, source, domains, battery, ac };
}

// ---------- Temperatures & fans ----------
async function readSensors() {
  const base = path.join(SYS, 'class/hwmon');
  const temps = [];
  const fans = [];
  let entries = [];
  try { entries = await fsp.readdir(base); } catch (_) { return { temps, fans, cpuTemp: null }; }
  for (const h of entries) {
    const dir = path.join(base, h);
    const chip = ((await read(path.join(dir, 'name'))) || h).trim();
    let files = [];
    try { files = await fsp.readdir(dir); } catch (_) { continue; }
    for (const f of files) {
      let m = f.match(/^temp(\d+)_input$/);
      if (m) {
        const v = await readNum(path.join(dir, f));
        if (v == null || v <= 0) continue;
        const label = ((await read(path.join(dir, `temp${m[1]}_label`))) || '').trim();
        temps.push({ chip, label: label || `${chip} ${m[1]}`, c: v / 1000 });
      }
      m = f.match(/^fan(\d+)_input$/);
      if (m) {
        const v = await readNum(path.join(dir, f));
        if (v == null) continue;
        const label = ((await read(path.join(dir, `fan${m[1]}_label`))) || '').trim();
        const max = await readNum(path.join(dir, `fan${m[1]}_max`));
        fans.push({ chip, label: label || `Fan ${m[1]}`, rpm: v, max });
      }
    }
  }
  const pkg = temps.find(t => t.chip === 'coretemp' && /package/i.test(t.label));
  const core = temps.filter(t => t.chip === 'coretemp');
  const cpuTemp = pkg ? pkg.c : core.length ? Math.max(...core.map(t => t.c)) : (temps.find(t => /k10temp|cpu|acpitz/i.test(t.chip)) || {}).c || null;
  return { temps, fans, cpuTemp };
}


// ---------- GPU ----------
// Intel iGPU: busy% from RC6 residency (time the GPU spends idle), frequency, power from RAPL "uncore".
// AMD: gpu_busy_percent, VRAM, hwmon power/temperature. NVIDIA: nvidia-smi when the NVIDIA runtime exposes it.
const { execFile } = require('child_process');
const VENDORS = { '0x8086': 'Intel', '0x1002': 'AMD', '0x10de': 'NVIDIA' };
let gpuCards = null;
const prevRc6 = {};
let nvidiaOk = null;

async function firstNum(paths) { for (const p of paths) { const v = await readNum(p); if (v != null) return v; } return null; }

async function discoverGpus() {
  const base = path.join(SYS, 'class/drm');
  const out = [];
  let entries = [];
  try { entries = await fsp.readdir(base); } catch (_) { return out; }
  for (const e of entries) {
    if (!/^card\d+$/.test(e)) continue;
    const dir = path.join(base, e);
    const vendorId = ((await read(path.join(dir, 'device/vendor'))) || '').trim();
    let driver = '';
    try { driver = path.basename(await fsp.realpath(path.join(dir, 'device/driver'))); } catch (_) { /* none */ }
    const vendor = VENDORS[vendorId] || driver || 'GPU';
    const uevent = (await read(path.join(dir, 'device/uevent'))) || '';
    const pci = (uevent.match(/PCI_SLOT_NAME=(.*)/) || [])[1] || '';
    let hwmon = null;
    try { const h = await fsp.readdir(path.join(dir, 'device/hwmon')); if (h[0]) hwmon = path.join(dir, 'device/hwmon', h[0]); } catch (_) { /* none */ }
    out.push({ id: e, dir, vendor, driver, pci, hwmon });
  }
  return out;
}

function nvidiaSmi() {
  return new Promise((resolve) => {
    if (nvidiaOk === false) return resolve([]);
    execFile('nvidia-smi', ['--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,clocks.gr,clocks.max.gr', '--format=csv,noheader,nounits'], { timeout: 4000 }, (err, stdout) => {
      if (err) { nvidiaOk = false; return resolve([]); }
      nvidiaOk = true;
      const num = (x) => { const n = Number(String(x).trim()); return Number.isFinite(n) ? n : null; };
      resolve(stdout.trim().split('\n').filter(Boolean).map((l, i) => {
        const f = l.split(',');
        return { id: `nvidia${i}`, vendor: 'NVIDIA', name: f[0].trim(), busy: num(f[1]), vramUsed: num(f[2]) * 1048576, vramTotal: num(f[3]) * 1048576, temp: num(f[4]), watts: num(f[5]), freq: num(f[6]), freqMax: num(f[7]) };
      }));
    });
  });
}

async function readGpu(power) {
  if (gpuCards === null) gpuCards = await discoverGpus();
  const out = [];
  const now = Date.now();
  for (const g of gpuCards) {
    const d = g.dir;
    const item = { id: g.id, vendor: g.vendor, driver: g.driver, name: `${g.vendor} ${g.driver === 'i915' || g.driver === 'xe' ? 'iGPU' : 'GPU'}`.trim(), busy: null, freq: null, freqMax: null, temp: null, watts: null, vramUsed: null, vramTotal: null };
    if (g.driver === 'i915' || g.driver === 'xe' || g.vendor === 'Intel') {
      item.freq = await firstNum([path.join(d, 'gt_act_freq_mhz'), path.join(d, 'gt/gt0/rps_act_freq_mhz'), path.join(d, 'gt_cur_freq_mhz'), path.join(d, 'gt/gt0/rps_cur_freq_mhz'), path.join(d, 'device/tile0/gt0/freq0/act_freq')]);
      item.freqMax = await firstNum([path.join(d, 'gt_RP0_freq_mhz'), path.join(d, 'gt/gt0/rps_RP0_freq_mhz'), path.join(d, 'gt_max_freq_mhz'), path.join(d, 'device/tile0/gt0/freq0/rp0_freq')]);
      const rc6 = await firstNum([path.join(d, 'gt/gt0/rc6_residency_ms'), path.join(d, 'power/rc6_residency_ms'), path.join(d, 'device/tile0/gt0/gtidle/idle_residency_ms')]);
      if (rc6 != null) {
        const p = prevRc6[g.id];
        if (p && now > p.t) item.busy = Math.max(0, Math.min(100, (1 - (rc6 - p.rc6) / (now - p.t)) * 100));
        prevRc6[g.id] = { rc6, t: now };
      } else if (item.freq != null && item.freqMax) {
        item.busy = null; // no residency counter: only frequency is shown
      }
      const uncore = power && (power.domains || []).find(x => x.name === 'uncore');
      if (uncore) item.watts = uncore.watts;
    }
    if (g.vendor === 'AMD' || g.driver === 'amdgpu' || g.driver === 'radeon') {
      item.busy = await readNum(path.join(d, 'device/gpu_busy_percent'));
      item.vramUsed = await readNum(path.join(d, 'device/mem_info_vram_used'));
      item.vramTotal = await readNum(path.join(d, 'device/mem_info_vram_total'));
      const sclk = (await read(path.join(d, 'device/pp_dpm_sclk'))) || '';
      const cur = sclk.split('\n').find(l => l.includes('*'));
      if (cur) item.freq = Number((cur.match(/(\d+)\s*Mhz/i) || [])[1]) || null;
    }
    if (g.hwmon) {
      const t = await readNum(path.join(g.hwmon, 'temp1_input'));
      if (t != null) item.temp = t / 1000;
      const pw = await firstNum([path.join(g.hwmon, 'power1_average'), path.join(g.hwmon, 'power1_input')]);
      if (pw != null) item.watts = pw / 1e6;
    }
    if (g.vendor === 'NVIDIA') continue; // handled by nvidia-smi below
    out.push(item);
  }
  out.push(...(await nvidiaSmi()));
  return out;
}

module.exports = { readGpu, PROC, SYS, ROOT, readNet, systemInfo, readCpu, readMem, readDiskIO, readFilesystems, readPower, readSensors, netScope: () => netScope };
