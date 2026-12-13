/* MYUBUNTU dashboard */
(function () {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const { BarChart, LineChart, ring, speedGauge, Tip } = window.Charts;
  const C = { dl: '#338ced', ul: '#e76624', cpu: '#00a888', mem: '#9887ef', pw: '#d28e05' };
  const PALETTE = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];

  // ---------------- formatting ----------------
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function fmtBytes(b, dec = 2) { // decimal (network)
    if (!(b > 0)) return '0 B';
    const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']; let i = 0;
    while (b >= 1000 && i < u.length - 1) { b /= 1000; i++; }
    return `${b.toFixed(i === 0 ? 0 : b >= 100 ? 1 : dec)} ${u[i]}`;
  }
  function fmtBin(b, dec = 1) { // binary (RAM / disk)
    if (!(b > 0)) return '0 B';
    const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']; let i = 0;
    while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
    return `${b.toFixed(i === 0 ? 0 : b >= 100 ? 0 : dec)} ${u[i]}`;
  }
  function fmtBits(bps, dec = 1) {
    if (!(bps > 0)) return '0 b/s';
    const u = ['b/s', 'Kb/s', 'Mb/s', 'Gb/s', 'Tb/s']; let i = 0;
    while (bps >= 1000 && i < u.length - 1) { bps /= 1000; i++; }
    return `${bps.toFixed(i === 0 ? 0 : bps >= 100 ? 0 : dec)} ${u[i]}`;
  }
  const fmtRate = (Bps) => fmtBytes(Bps, 1) + '/s';
  function split(str) { const i = str.lastIndexOf(' '); return `${str.slice(0, i)}<small>${str.slice(i + 1)}</small>`; }
  function fmtUptime(s) {
    s = Math.floor(s || 0);
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    return d ? `${d}d ${h}h ${m}m` : h ? `${h}h ${m}m` : `${m}m`;
  }
  const fmtMbps = (v) => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2));
  const timeStr = (t) => new Date(t).toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  // ---------------- toasts & confirm ----------------
  function toast(msg, type = '') {
    const el = document.createElement('div');
    el.className = 'toast ' + type;
    el.textContent = msg;
    $('#toasts').appendChild(el);
    setTimeout(() => el.remove(), type === 'err' ? 8000 : 4000);
  }
  function ask(title, text, { checkbox, okLabel = 'Confirmar', danger = false } = {}) {
    return new Promise((resolve) => {
      const m = document.createElement('div');
      m.className = 'modal';
      m.innerHTML = `<div class="modal-box" style="height:auto;max-width:460px">
        <div class="drawer-head"><h2>${esc(title)}</h2></div>
        <div style="padding:18px 22px;color:var(--text-2)">${text}
          ${checkbox ? `<label style="display:flex;gap:8px;margin-top:14px;color:var(--text)"><input type="checkbox" id="ask-cb"> ${esc(checkbox)}</label>` : ''}
        </div>
        <div class="ed-actions" style="padding:0 22px 18px">
          <button class="btn ghost" data-a="no">Cancelar</button>
          <button class="btn ${danger ? 'danger' : 'primary'}" data-a="ok">${esc(okLabel)}</button>
        </div></div>`;
      document.body.appendChild(m);
      const done = (ok) => { const checked = !!(m.querySelector('#ask-cb') || {}).checked; m.remove(); resolve({ ok, checked }); };
      m.addEventListener('click', (e) => { if (e.target === m) done(false); const a = e.target.dataset.a; if (a) done(a === 'ok'); });
    });
  }

  // Which machine is shown: ?node=<id> routes every call through this server's /node/<id> proxy.
  const NODE = new URLSearchParams(location.search).get('node') || '';
  const CENTRAL = /^\/api\/(ui|machines)(\/|$|\?)/;
  const P = (path) => (NODE && path.startsWith('/api/') && !CENTRAL.test(path) ? `/node/${NODE}${path}` : path);

  async function api(path, opts = {}) {
    const r = await fetch(P(path), { ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) } });
    const ct = r.headers.get('content-type') || '';
    const body = ct.includes('json') ? await r.json() : await r.text();
    if (!r.ok) throw new Error((body && body.error) || body || `HTTP ${r.status}`);
    return body;
  }

  // ---------------- state ----------------
  const RING = 300;
  const state = { gpu: [], plugRings: {}, plugs: [], nasRings: { cpu: [], mem: [], watts: [], temp: [] }, nasSnap: null, info: null, live: [], power: [], cpu: [], mem: [], temp: [], memTotal: 0, disk: {}, range: localStorage.getItem('range') || '30', hist: null };

  // charts
  const netBars = new BarChart($('#net-chart'), {
    tooltip: (i, d) => {
      const p = d.points[i];
      return `<div class="t">${esc(d.title(p))}</div>
        <div class="r"><span><i style="background:${C.dl}"></i>Download</span><b>${fmtBytes(p.rx)}</b></div>
        <div class="r"><span><i style="background:${C.ul}"></i>Upload</span><b>${fmtBytes(p.tx)}</b></div>
        <div class="r"><span>Pico ↓ / ↑</span><b>${fmtBits(p.peakRx)} / ${fmtBits(p.peakTx)}</b></div>`;
    },
  });
  const netLive = new LineChart($('#net-live'), {
    tooltip: (i) => {
      const p = state.live[i];
      return `<div class="t">${timeStr(p.t)}</div>
        <div class="r"><span><i style="background:${C.dl}"></i>Download</span><b>${fmtBits(p.rx)}</b></div>
        <div class="r"><span><i style="background:${C.ul}"></i>Upload</span><b>${fmtBits(p.tx)}</b></div>`;
    },
  });
  const sparkNet = new LineChart($('#spark-net'), { interactive: false });
  const sparkCpu = new LineChart($('#spark-cpu'), { tooltip: (i) => `<div class="t">CPU</div><b>${state.cpu[i].toFixed(1)}%</b>` });
  const sparkMem = new LineChart($('#spark-mem'), { tooltip: (i) => `<div class="t">RAM</div><b>${state.mem[i].toFixed(1)}%</b>` });
  const sparkPw = new LineChart($('#spark-pw'), { tooltip: (i) => `<div class="t">${timeStr(state.power[i].t)}</div><b>${state.power[i].w.toFixed(1)} W</b>` });

  // ---------------- header ----------------
  function renderInfo() {
    const i = state.info;
    if (!i) return;
    $('#hostname').textContent = i.hostname.toUpperCase();
    $('#hostsub').textContent = [i.os, i.kernel && 'kernel ' + i.kernel].filter(Boolean).join(' · ');
    $('#cpu-model').textContent = (i.cpuModel || '').replace(/\(R\)|\(TM\)|CPU /g, '').replace(/\s+/g, ' ');
    document.title = `${i.hostname.toUpperCase()} · MYUBUNTU`;
  }
  function renderChips(m) {
    const i = state.info || {};
    const chips = [];
    if (i.ip) chips.push(`IP <b>${esc(i.ip)}</b>`);
    if (m && m.cpu) chips.push(`Uptime <b>${fmtUptime(m.cpu.uptime)}</b>`);
    if (m && m.cpu) chips.push(`Load <b>${m.cpu.load[0].toFixed(2)}</b>`);
    if (m && m.mem) chips.push(`RAM <b>${fmtBin(m.mem.total, 0)}</b>`);
    if (m && m.cpu && m.cpu.cores.length) chips.push(`<b>${m.cpu.cores.length}</b> threads`);
    if (i.dataPersistent === false) chips.push(`<span style="color:var(--bad)" title="/data não está montado num volume — o histórico perde-se ao atualizar">⚠ histórico não persistente</span>`);
    if (i.netScope && i.netScope !== 'host') chips.push(`<span style="color:var(--warn)">rede: só container</span>`);
    $('#chips').innerHTML = chips.map(c => `<span class="chip">${c}</span>`).join('');
  }

  // ---------------- metrics ----------------
  function push(arr, v, n = RING) { arr.push(v); while (arr.length > n) arr.shift(); }

  function onMetrics(m) {
    renderChips(m);
    // network KPIs
    const n = m.net;
    $('#k-dl').innerHTML = split(fmtBytes(n.rx));
    $('#k-ul').innerHTML = split(fmtBytes(n.tx));
    $('#k-dl-foot').textContent = `total hoje ${fmtBytes(n.rx + n.tx)}`;
    $('#k-ul-foot').textContent = n.rx > 0 ? `rácio ↑/↓ ${(n.tx / n.rx).toFixed(2)}` : ' ';
    $('#k-pdl').textContent = fmtBits(n.peakRx, 2);
    $('#k-pul').textContent = fmtBits(n.peakTx, 2);
    $('#k-rdl').textContent = fmtBits(n.rateRx);
    $('#k-rul').textContent = fmtBits(n.rateTx);
    push(state.live, { t: m.t, rx: n.rateRx, tx: n.rateTx });
    drawLive();

    // CPU
    if (m.cpu) {
      push(state.cpu, m.cpu.total);
      ring($('#ring-cpu'), m.cpu.total, C.cpu, `${m.cpu.total.toFixed(0)}%`, 'utilização');
      $('#cpu-load').textContent = m.cpu.load.map(v => v.toFixed(2)).join(' / ');
      $('#cpu-up').textContent = fmtUptime(m.cpu.uptime);
      const cores = $('#cores');
      if (cores.children.length !== m.cpu.cores.length) cores.innerHTML = m.cpu.cores.map((_, i) => `<div class="core" title="CPU ${i}"><i></i><span></span></div>`).join('');
      m.cpu.cores.forEach((v, i) => { const c = cores.children[i]; c.firstChild.style.height = `${v}%`; c.lastChild.textContent = `${v.toFixed(0)}`; });
      sparkCpu.set({ series: [{ data: state.cpu, color: C.cpu }], max: 100, axes: false, capacity: RING, fillA: 0.25, lineWidth: 1.5 });
    }
    if (m.sensors && m.sensors.cpuTemp != null) push(state.temp, m.sensors.cpuTemp);
    if (m.mem) state.memTotal = m.mem.total;
    $('#cpu-temp').innerHTML = m.sensors && m.sensors.cpuTemp != null ? tempHtml(m.sensors.cpuTemp) : '—';

    // RAM
    if (m.mem) {
      const pct = (m.mem.used / m.mem.total) * 100;
      push(state.mem, pct);
      ring($('#ring-mem'), pct, C.mem, `${pct.toFixed(0)}%`, fmtBin(m.mem.used));
      $('#mem-total').textContent = `${fmtBin(m.mem.total, 0)} total`;
      $('#mem-used').textContent = fmtBin(m.mem.used);
      $('#mem-avail').textContent = fmtBin(m.mem.available);
      $('#mem-cache').textContent = fmtBin(m.mem.cached);
      const sp = m.mem.swapTotal ? (m.mem.swapUsed / m.mem.swapTotal) * 100 : 0;
      $('#swap-bar').style.width = `${sp}%`;
      $('#swap-txt').textContent = m.mem.swapTotal ? `${fmtBin(m.mem.swapUsed)} / ${fmtBin(m.mem.swapTotal)}` : 'sem swap';
      sparkMem.set({ series: [{ data: state.mem, color: C.mem }], max: 100, axes: false, capacity: RING, fillA: 0.25, lineWidth: 1.5 });
    }

    renderGpu(m.gpu || []);
    renderPower(m.power, m.sensors);
    renderDisks(m.fs, m.disks);
  }

  function tempHtml(c) {
    const col = c >= 85 ? 'var(--bad)' : c >= 70 ? 'var(--warn)' : 'var(--text)';
    return `<span style="color:${col}">${c.toFixed(0)} °C</span>`;
  }

  function renderPower(p, sensors) {
    if (p && p.watts != null) push(state.power, { t: Date.now(), w: p.watts });
    const srcLabel = { psys: 'plataforma (RAPL psys)', package: 'CPU package (RAPL)', battery: 'bateria' };
    if (p && p.watts != null) {
      $('#pw-now').textContent = p.watts.toFixed(1);
      $('#pw-src').textContent = srcLabel[p.source] || '';
    } else {
      $('#pw-now').textContent = '—';
      $('#pw-src').textContent = 'sensor de energia indisponível';
    }
    const ws = state.power.map(x => x.w);
    if (ws.length) {
      const avg = ws.reduce((a, b) => a + b, 0) / ws.length;
      $('#pw-avg').textContent = `${avg.toFixed(1)} W`;
      $('#pw-max').textContent = `${Math.max(...ws).toFixed(1)} W`;
      $('#pw-day').textContent = `${((avg * 24) / 1000).toFixed(2)} kWh`;
      sparkPw.set({ series: [{ data: ws, color: C.pw }], axes: false, capacity: RING, fillA: 0.3, lineWidth: 1.5, max: Charts.niceMax(Math.max(...ws) * 1.1) });
    }
    const chips = [];
    if (p) {
      for (const d of p.domains || []) chips.push(`<span>${esc(d.name)} <b>${d.watts.toFixed(1)} W</b></span>`);
      if (p.battery) chips.push(`<span>🔋 ${p.battery.capacity != null ? p.battery.capacity + '%' : ''} ${esc(p.battery.status)}${p.battery.watts ? ` <b>${p.battery.watts.toFixed(1)} W</b>` : ''}</span>`);
      if (p.ac != null) chips.push(`<span>${p.ac ? '🔌 corrente ligada' : '⚠️ sem corrente'}</span>`);
    }
    $('#pw-domains').innerHTML = chips.join('');
    const fans = (sensors && sensors.fans) || [];
    $('#fans').innerHTML = fans.map(f => `<span><span class="fan-ico" style="animation-duration:${f.rpm > 0 ? Math.max(0.15, 2000 / f.rpm) : 0}s">✣</span> ${esc(f.label)} <b>${f.rpm} rpm</b></span>`).join('');
  }

  function renderDisks(fsl, disks) {
    const list = $('#fs-list');
    if (fsl) {
      list.innerHTML = fsl.map(f => {
        const pct = f.total ? (f.used / f.total) * 100 : 0;
        const col = pct >= 90 ? 'var(--bad)' : pct >= 75 ? 'var(--warn)' : 'linear-gradient(90deg,#00a888,#338ced)';
        return `<div class="fs">
          <div class="fs-top"><b>${esc(f.mount)}</b><span>${esc(f.dev)} · ${esc(f.type)}${f.network ? ' · rede' : ''}</span></div>
          <div class="bar"><i style="width:${pct}%;background:${col}"></i></div>
          <div class="fs-nums"><span><b>${fmtBin(f.used)}</b> usados de ${fmtBin(f.total)}</span><span><b>${pct.toFixed(0)}%</b> · livre ${fmtBin(f.free)}</span></div>
        </div>`;
      }).join('') || '<div class="empty">Sem filesystems detetados</div>';
    }
    const dio = $('#dio-list');
    for (const d of disks || []) {
      let s = state.disk[d.name];
      if (!s) {
        const el = document.createElement('div');
        el.className = 'dio-card';
        el.innerHTML = `<div class="dio-top"><span><b>${esc(d.name)}</b> ${esc(d.model || '')}</span><span>${fmtBin(d.size, 0)} · ${d.rotational ? 'HDD' : 'SSD'}</span></div>
          <div class="dio-nums"><span class="r" title="leitura">▼ <b></b></span><span class="w" title="escrita">▲ <b></b></span><span class="muted" title="tempo ocupado">ocupado <b></b></span></div>
          <canvas class="spark"></canvas>`;
        dio.appendChild(el);
        s = state.disk[d.name] = { el, r: [], w: [], chart: null };
        s.chart = new LineChart(el.querySelector('canvas'), {
          tooltip: (i) => `<div class="t">${esc(d.name)}</div><div class="r"><span><i style="background:${C.cpu}"></i>leitura</span><b>${fmtRate(s.r[i])}</b></div><div class="r"><span><i style="background:${C.mem}"></i>escrita</span><b>${fmtRate(s.w[i])}</b></div>`,
        });
      }
      push(s.r, d.readBps, 120); push(s.w, d.writeBps, 120);
      const b = s.el.querySelectorAll('.dio-nums b');
      b[0].textContent = fmtRate(d.readBps); b[1].textContent = fmtRate(d.writeBps); b[2].textContent = `${d.util.toFixed(0)}%`;
      s.chart.set({ series: [{ data: s.r, color: C.cpu, fill: true }, { data: s.w, color: C.mem, fill: true }], axes: false, capacity: 120, fillA: 0.2, lineWidth: 1.5, max: Charts.niceMax(Math.max(1e6, ...s.r, ...s.w)) });
    }
  }

  // ---------------- network chart ----------------
  function drawLive() {
    const data = state.live;
    sparkNet.set({ series: [{ data: data.map(p => p.rx), color: C.dl }, { data: data.map(p => p.tx), color: C.ul }], axes: false, capacity: RING, fillA: 0.25, lineWidth: 1.5 });
    if (state.range !== 'live') return;
    netLive.set({
      series: [{ data: data.map(p => p.rx), color: C.dl }, { data: data.map(p => p.tx), color: C.ul }],
      fmtY: (v) => fmtBits(v, 0), xLabels: data.map(p => timeStr(p.t).slice(0, 5)), capacity: RING,
    });
    const rx = data.map(p => p.rx), tx = data.map(p => p.tx);
    const avg = a => a.reduce((x, y) => x + y, 0) / (a.length || 1);
    $('#net-sum').innerHTML = [
      ['↓ agora', fmtBits(rx[rx.length - 1] || 0)], ['↑ agora', fmtBits(tx[tx.length - 1] || 0)],
      ['↓ média 5 min', fmtBits(avg(rx))], ['↑ média 5 min', fmtBits(avg(tx))],
      ['Máx 5 min ↓ / ↑', `${fmtBits(Math.max(0, ...rx), 0)} / ${fmtBits(Math.max(0, ...tx), 0)}`],
    ].map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join('');
  }

  async function loadHistory() {
    if (state.range === 'live') return;
    try {
      const h = await api(`/api/net/history?range=${state.range}`);
      state.hist = h;
      const titles = { hour: (p) => `${p.key.slice(8, 10)}/${p.key.slice(5, 7)} · ${p.key.slice(11)}:00`, day: (p) => new Date(p.key + 'T12:00').toLocaleDateString('pt-PT', { weekday: 'long', day: '2-digit', month: 'long' }), month: (p) => p.label };
      netBars.set({
        labels: h.points.map(p => p.label),
        points: h.points,
        series: [{ data: h.points.map(p => p.rx), color: C.dl }, { data: h.points.map(p => p.tx), color: C.ul }],
        fmtY: (v) => fmtBytes(v, 0),
        title: titles[h.unit],
      });
      const sum = (k) => h.points.reduce((a, p) => a + p[k], 0);
      const withData = h.points.filter(p => p.rx + p.tx > 0).length || 1;
      const unitLbl = h.unit === 'hour' ? 'hora' : h.unit === 'month' ? 'mês' : 'dia';
      $('#net-sum').innerHTML = [
        ['↓ total', fmtBytes(sum('rx'))], ['↑ total', fmtBytes(sum('tx'))],
        ['Pico ↓', fmtBits(Math.max(0, ...h.points.map(p => p.peakRx)), 2)], ['Pico ↑', fmtBits(Math.max(0, ...h.points.map(p => p.peakTx)), 2)],
        [`Média por ${unitLbl}`, fmtBytes((sum('rx') + sum('tx')) / withData)],
      ].map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join('');
    } catch (e) { toast('Histórico: ' + e.message, 'err'); }
  }

  function setRange(r) {
    state.range = r;
    localStorage.setItem('range', r);
    $$('#range-tabs button').forEach(b => b.classList.toggle('on', b.dataset.r === r));
    $('#net-chart').classList.toggle('hidden', r === 'live');
    $('#net-live').classList.toggle('hidden', r !== 'live');
    Tip.hide();
    if (r === 'live') drawLive(); else loadHistory();
  }
  $('#range-tabs').addEventListener('click', (e) => { const r = e.target.dataset.r; if (r) setRange(r); });

  // ---------------- SSE ----------------
  function connect() {
    const es = new EventSource(P('/api/stream'));
    es.addEventListener('hello', (e) => {
      const d = JSON.parse(e.data);
      state.info = d.info;
      state.live = (d.live || []).slice(-RING);
      state.power = (d.power || []).slice(-RING);
      state.cpu = (d.cpu || []).slice(-RING);
      state.mem = (d.mem || []).slice(-RING);
      state.temp = (d.temp || []).slice(-RING);
      state.gpu = (d.gpu || []).slice(-RING);
      state.plugRings = d.plugRings || {};
      if (d.plugs) renderPlugs(d.plugs);
      if (d.nas) { state.nasRings = d.nas.rings || state.nasRings; renderNas(d.nas.enabled ? d.nas.snapshot : null, d.nas.enabled); }
      renderInfo();
      $('#net-ifaces').textContent = d.info.netIfaces && d.info.netIfaces.length ? `interfaces: ${d.info.netIfaces.join(', ')}` : '';
    });
    es.addEventListener('metrics', (e) => onMetrics(JSON.parse(e.data)));
    es.addEventListener('plugs', (e) => { const l = JSON.parse(e.data); for (const p of l) if (p.ok && p.watts != null) push(state.plugRings[p.id] || (state.plugRings[p.id] = []), p.watts); renderPlugs(l); });
    es.addEventListener('nas', (e) => { const snap = JSON.parse(e.data); if (snap && snap.ok) pushNasRings(snap); renderNas(snap, !!snap); });
    es.addEventListener('speedtest', (e) => onSpeedEvent(JSON.parse(e.data)));
    es.onopen = () => { $('#conn').classList.add('on'); $('#conn span').textContent = 'ao vivo'; };
    es.onerror = () => { $('#conn').classList.remove('on'); $('#conn span').textContent = 'a religar…'; };
  }

  // ---------------- stacks ----------------
  let overview = null;
  let current = null; // open stack name
  const statsCache = {};

  function colorFor(name) { let h = 0; for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0; return PALETTE[h % PALETTE.length]; }

  async function loadStacks() {
    try {
      overview = await api('/api/docker/overview');
      if (overview.error) { $('#stacks').innerHTML = `<div class="empty">${esc(overview.error)}</div>`; return; }
      renderStacks();
      if (current) renderDrawer();
    } catch (e) {
      $('#stacks').innerHTML = `<div class="empty">Não foi possível falar com o Portainer: ${esc(e.message)}</div>`;
    }
  }

  function renderStacks() {
    const q = $('#stack-filter').value.trim().toLowerCase();
    const list = overview.stacks.filter(s => !q || s.name.toLowerCase().includes(q) || s.containers.some(c => c.name.toLowerCase().includes(q)));
    $('#stacks').innerHTML = list.map(s => {
      const col = s.standalone ? '#636c7c' : colorFor(s.name);
      const allUp = s.total && s.running === s.total;
      const badge = s.standalone ? '<span class="badge">avulsos</span>'
        : s.managed && s.status === 'inactive' ? '<span class="badge bad">parada</span>'
        : allUp ? '<span class="badge ok">a correr</span>' : s.running ? '<span class="badge warn">parcial</span>' : '<span class="badge bad">parada</span>';
      return `<button class="stack" data-name="${esc(s.name)}">
        <div class="stack-top">
          <div class="stack-ico" style="background:linear-gradient(135deg,${col},${Charts.hexA(col, 0.55)})">${esc(s.name[0].toUpperCase())}</div>
          <div style="min-width:0"><div class="stack-name">${esc(s.name)}</div>
          <div class="stack-sub">${s.managed ? (s.git ? 'Portainer · Git' : 'Portainer') : s.standalone ? 'containers sem stack' : 'externa (compose)'} ${badge}</div></div>
        </div>
        <div class="stack-count"><b>${s.running}</b>/${s.total}</div>
        <div class="stack-dots">${s.containers.map(c => `<i class="${esc(c.state)}" title="${esc(c.name)} — ${esc(c.status)}"></i>`).join('')}</div>
      </button>`;
    }).join('') || '<div class="empty">Sem stacks</div>';
  }
  $('#stacks').addEventListener('click', (e) => { const b = e.target.closest('.stack'); if (b) openDrawer(b.dataset.name); });
  $('#stack-filter').addEventListener('input', () => overview && renderStacks());
  $('#stacks-refresh').addEventListener('click', loadStacks);

  const getStack = () => overview && overview.stacks.find(s => s.name === current);

  function openDrawer(name) {
    current = name;
    edStack = null;
    $('#drawer').classList.add('on');
    $('#drawer-ov').classList.add('on');
    switchTab('containers');
    renderDrawer();
    loadStats();
  }
  function closeDrawer() {
    current = null;
    $('#drawer').classList.remove('on');
    $('#drawer-ov').classList.remove('on');
  }
  $('#dr-close').addEventListener('click', closeDrawer);
  $('#drawer-ov').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { if (!$('#set-modal').classList.contains('hidden')) $('#set-modal').classList.add('hidden'); else if (!$('#nas-modal').classList.contains('hidden')) $('#nas-modal').classList.add('hidden'); else if (!$('#logs').classList.contains('hidden')) closeLogs(); else if ($('#xp').classList.contains('on')) closeXp(); else closeDrawer(); } });

  function switchTab(t) {
    $$('.dr-tabs button').forEach(b => b.classList.toggle('on', b.dataset.t === t));
    $('#dr-containers').classList.toggle('hidden', t !== 'containers');
    $('#dr-editor').classList.toggle('hidden', t !== 'editor');
    if (t === 'editor') loadEditor();
  }
  $('.dr-tabs').addEventListener('click', (e) => { if (e.target.dataset.t) switchTab(e.target.dataset.t); });

  function renderDrawer() {
    const s = getStack();
    if (!s) return;
    $('#dr-title').textContent = s.name;
    $('#dr-kind').textContent = s.standalone ? 'containers sem stack' : s.managed ? `stack ${s.type}${s.git ? ' · git' : ''} · #${s.id}` : 'stack externa (criada fora do Portainer)';
    $('#dr-start').classList.toggle('hidden', !!s.standalone);
    $('#dr-stop').classList.toggle('hidden', !!s.standalone);
    $('.dr-tabs [data-t="editor"]').classList.toggle('hidden', !s.managed);
    const host = (state.info && state.info.ip) || location.hostname;
    $('#dr-containers').innerHTML = s.containers.map(c => {
      const st = statsCache[c.id];
      const running = c.state === 'running';
      const ports = c.ports.map(p => `<a class="port" href="http://${host}:${p.pub}" target="_blank" rel="noopener">:${p.pub}</a>`).join('');
      return `<div class="ctr" data-id="${esc(c.id)}">
        <span class="st ${esc(c.state)}"></span>
        <div style="min-width:0">
          <div class="ctr-name">${esc(c.name)} ${c.health ? `<span class="badge ${c.health === 'healthy' ? 'ok' : c.health === 'unhealthy' ? 'bad' : 'warn'}">${esc(c.health)}</span>` : ''}</div>
          <div class="ctr-meta">${ports}${esc(c.image)} · ${esc(c.status)}</div>
          ${running && st ? `<div class="ctr-stats"><span>CPU <b>${st.cpu.toFixed(1)}%</b></span><span>RAM <b>${fmtBin(st.mem)}</b></span><span>Rede total <b>↓${fmtBytes(st.rx, 1)} ↑${fmtBytes(st.tx, 1)}</b></span></div>` : ''}
        </div>
        <div class="ctr-actions">
          ${running
            ? `<button class="btn icon danger" data-a="stop" title="Parar">■</button><button class="btn icon" data-a="restart" title="Reiniciar">↻</button>`
            : `<button class="btn icon ok" data-a="start" title="Iniciar">▶</button>`}
          <button class="btn" data-a="recreate" title="Recriar container">⟳ Recriar</button>
          <button class="btn" data-a="logs" title="Logs">Logs</button>
        </div>
      </div>`;
    }).join('') || '<div class="empty">Sem containers</div>';
  }

  async function loadStats() {
    const s = getStack();
    if (!s) return;
    await Promise.all(s.containers.filter(c => c.state === 'running').map(async (c) => {
      try { statsCache[c.id] = await api(`/api/docker/containers/${c.id}/stats`); } catch (_) { /* ignore */ }
    }));
    if (current === s.name) renderDrawer();
  }

  $('#dr-containers').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-a]');
    if (!b) return;
    const row = b.closest('.ctr');
    const id = row.dataset.id;
    const c = getStack().containers.find(x => x.id === id);
    const a = b.dataset.a;
    if (a === 'logs') return openLogs(c);
    let body = null;
    if (a === 'stop') { if (!(await ask('Parar container', `Parar <b>${esc(c.name)}</b>?`, { okLabel: 'Parar', danger: true })).ok) return; }
    if (a === 'recreate') {
      const r = await ask('Recriar container', `Recriar <b>${esc(c.name)}</b>? O container é destruído e criado de novo com a mesma configuração.`, { checkbox: 'Fazer pull da imagem mais recente', okLabel: 'Recriar' });
      if (!r.ok) return;
      body = JSON.stringify({ pull: r.checked });
    }
    row.classList.add('busy');
    const labels = { start: 'iniciado', stop: 'parado', restart: 'reiniciado', recreate: 'recriado' };
    try {
      await api(`/api/docker/containers/${id}/${a}`, { method: 'POST', body });
      toast(`${c.name} ${labels[a]}`, 'ok');
    } catch (err) { toast(`${c.name}: ${err.message}`, 'err'); }
    await loadStacks();
    loadStats();
  });

  async function stackPower(action) {
    const s = getStack();
    if (!s) return;
    const verb = action === 'start' ? 'Iniciar' : 'Parar';
    if (!(await ask(`${verb} stack`, `${verb} a stack <b>${esc(s.name)}</b>${s.managed ? '' : ' (todos os containers)'}?`, { okLabel: verb, danger: action === 'stop' })).ok) return;
    try {
      if (s.managed) await api(`/api/docker/stacks/${s.id}/${action}`, { method: 'POST' });
      else await Promise.all(s.containers.map(c => api(`/api/docker/containers/${c.id}/${action}`, { method: 'POST' }).catch(() => null)));
      toast(`Stack ${s.name}: ${action === 'start' ? 'iniciada' : 'parada'}`, 'ok');
    } catch (e) { toast(e.message, 'err'); }
    loadStacks();
  }
  $('#dr-start').addEventListener('click', () => stackPower('start'));
  $('#dr-stop').addEventListener('click', () => stackPower('stop'));

  // ---------------- editor ----------------
  const ta = $('#ed-text');
  let edStack = null;
  function syncGutter() {
    const n = ta.value.split('\n').length;
    const g = $('#ed-gutter');
    if (g._n !== n) { g.textContent = Array.from({ length: n }, (_, i) => i + 1).join('\n'); g._n = n; }
    g.scrollTop = ta.scrollTop;
  }
  ta.addEventListener('input', syncGutter);
  ta.addEventListener('scroll', () => { $('#ed-gutter').scrollTop = ta.scrollTop; });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const s = ta.selectionStart, en = ta.selectionEnd;
      ta.setRangeText('  ', s, en, 'end');
      syncGutter();
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); $('#ed-save').click(); }
  });

  function envRow(k = '', v = '') {
    const d = document.createElement('div');
    d.className = 'env-row';
    d.innerHTML = `<input class="input k" placeholder="NOME" value="${esc(k)}"><input class="input v" placeholder="valor" value="${esc(v)}"><button class="btn icon ghost" title="Remover">✕</button>`;
    d.querySelector('button').onclick = () => d.remove();
    $('#env-list').appendChild(d);
  }
  $('#env-add').addEventListener('click', () => envRow());

  async function loadEditor() {
    const s = getStack();
    if (!s || !s.managed) return;
    if (edStack === s.id) return;
    ta.value = 'a carregar…';
    $('#env-list').innerHTML = '';
    try {
      const f = await api(`/api/docker/stacks/${s.id}/file`);
      edStack = s.id;
      ta.value = f.content;
      ta.readOnly = f.git;
      $('#ed-info').innerHTML = f.git
        ? `Stack ligada a Git (<a href="${esc(f.gitUrl)}" target="_blank" rel="noopener">${esc(f.gitUrl)}</a>) — o ficheiro é só de leitura aqui. "Redeploy" volta a puxar do repositório.`
        : 'Edita o docker-compose e carrega em <b>Guardar &amp; redeploy</b> (Ctrl+S). Os containers alterados são recriados.';
      $('#ed-save').textContent = f.git ? 'Redeploy do Git' : 'Guardar & redeploy';
      (f.env || []).forEach(e => envRow(e.name, e.value));
      syncGutter();
    } catch (e) { ta.value = ''; $('#ed-info').textContent = 'Erro: ' + e.message; }
  }

  $('#ed-save').addEventListener('click', async () => {
    const s = getStack();
    if (!s || !s.managed) return;
    const r = await ask('Redeploy', `Aplicar alterações e fazer redeploy da stack <b>${esc(s.name)}</b>?`, { okLabel: 'Redeploy' });
    if (!r.ok) return;
    const env = $$('#env-list .env-row').map(d => ({ name: d.querySelector('.k').value.trim(), value: d.querySelector('.v').value })).filter(e => e.name);
    const btn = $('#ed-save');
    btn.disabled = true;
    const old = btn.textContent;
    btn.innerHTML = '<span class="spin"></span> a fazer deploy…';
    try {
      await api(`/api/docker/stacks/${s.id}`, { method: 'PUT', body: JSON.stringify({ content: ta.value, env, pull: $('#ed-pull').checked, prune: $('#ed-prune').checked }) });
      toast(`Stack ${s.name} atualizada`, 'ok');
      edStack = null;
    } catch (e) { toast('Deploy falhou: ' + e.message, 'err'); }
    btn.disabled = false;
    btn.textContent = old;
    loadStacks();
  });

  // ---------------- logs ----------------
  let logsC = null, logsTimer = null;
  async function fetchLogs() {
    if (!logsC) return;
    const pre = $('#logs-body');
    const atBottom = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 30;
    try {
      const txt = await (await fetch(P(`/api/docker/containers/${logsC.id}/logs?tail=500`))).text();
      pre.textContent = txt || '(sem logs)';
      if (atBottom) pre.scrollTop = pre.scrollHeight;
    } catch (e) { pre.textContent = 'Erro: ' + e.message; }
  }
  function openLogs(c) {
    logsC = c;
    $('#logs-title').textContent = `Logs · ${c.name}`;
    $('#logs-body').textContent = 'a carregar…';
    $('#logs').classList.remove('hidden');
    fetchLogs().then(() => { const p = $('#logs-body'); p.scrollTop = p.scrollHeight; });
    clearInterval(logsTimer);
    logsTimer = setInterval(() => { if ($('#logs-follow').checked) fetchLogs(); }, 3000);
  }
  function closeLogs() { logsC = null; clearInterval(logsTimer); $('#logs').classList.add('hidden'); }
  $('#logs-close').addEventListener('click', closeLogs);
  $('#logs').addEventListener('click', (e) => { if (e.target.id === 'logs') closeLogs(); });

  // ---------------- speedtest ----------------
  const st = { busy: false };
  const gaugeEl = $('#st-gauge');
  speedGauge(gaugeEl, 0);

  function setBusy(b, label) {
    st.busy = b;
    ['#st-auto', '#st-pt', '#st-lan'].forEach(s => { $(s).disabled = b; });
    $('#st-status').innerHTML = b ? `<span class="spin"></span> ${esc(label || 'a testar…')}` : '';
  }
  function resetReadout() {
    ['#st-ping', '#st-jit', '#st-down', '#st-up'].forEach(s => { $(s).textContent = '—'; });
    $('#st-val').textContent = '0';
    speedGauge(gaugeEl, 0);
  }
  function gaugeVal(v, phase, color) {
    $('#st-val').textContent = fmtMbps(v);
    $('#st-phase').textContent = phase;
    speedGauge(gaugeEl, v, color);
  }

  function onSpeedEvent(ev) {
    switch (ev.phase) {
      case 'start': resetReadout(); setBusy(true, ev.label); $('#st-phase').textContent = 'a preparar'; $('#st-server').textContent = ' '; break;
      case 'server': $('#st-server').textContent = `${ev.server.name} — ${ev.server.location} (${ev.server.country}) · ${ev.isp || ''}`; break;
      case 'ping': $('#st-phase').textContent = 'latência'; $('#st-ping').textContent = `${ev.latency.toFixed(1)} ms`; $('#st-jit').textContent = `${ev.jitter.toFixed(1)} ms`; break;
      case 'download': gaugeVal(ev.mbps, 'download', C.dl); $('#st-down').textContent = fmtMbps(ev.mbps); break;
      case 'upload': gaugeVal(ev.mbps, 'upload', C.ul); $('#st-up').textContent = fmtMbps(ev.mbps); break;
      case 'done': {
        const r = ev.result;
        $('#st-ping').textContent = `${r.ping.toFixed(1)} ms`; $('#st-jit').textContent = `${r.jitter.toFixed(1)} ms`;
        $('#st-down').textContent = fmtMbps(r.down); $('#st-up').textContent = fmtMbps(r.up);
        gaugeVal(r.down, 'concluído', null);
        setBusy(false);
        loadSpeedHistory();
        break;
      }
      case 'error': setBusy(false); $('#st-phase').textContent = 'erro'; toast('Speedtest: ' + ev.message, 'err'); break;
      case 'retry': $('#st-phase').textContent = 'a repetir…'; break;
      case 'fallback': resetReadout(); $('#st-phase').textContent = 'cloudflare'; toast(ev.message); break;
      case 'history': loadSpeedHistory(); break;
      default: break;
    }
  }

  async function runInternet(serverId, label) {
    if (st.busy) return;
    try { await api('/api/speedtest/run', { method: 'POST', body: JSON.stringify({ serverId, label }) }); }
    catch (e) { toast(e.message, 'err'); }
  }
  $('#st-auto').addEventListener('click', () => runInternet(null, 'Internet (auto)'));
  $('#st-pt').addEventListener('click', () => {
    const sel = $('#st-servers');
    if (!sel.value) return toast('Escolhe um servidor', 'err');
    runInternet(sel.value, sel.options[sel.selectedIndex].dataset.label);
  });

  async function loadServers() {
    const sel = $('#st-servers');
    try {
      const list = await api('/api/speedtest/servers');
      const pt = list.filter(s => /portugal/i.test(s.country));
      const use = pt.length ? pt : list;
      sel.innerHTML = use.map(s => `<option value="${s.id}" data-label="${esc(s.name + ' — ' + s.location)}">${esc(s.name)} — ${esc(s.location)}${pt.length ? '' : ' (' + esc(s.country) + ')'}</option>`).join('') || '<option value="">sem servidores</option>';
      const saved = localStorage.getItem('stServer');
      if (saved && use.some(s => String(s.id) === saved)) sel.value = saved;
    } catch (e) { sel.innerHTML = `<option value="">Ookla indisponível — usa o botão Internet</option>`; sel.title = e.message; }
  }
  $('#st-servers').addEventListener('change', (e) => localStorage.setItem('stServer', e.target.value));

  async function loadSpeedHistory() {
    try {
      const h = await api('/api/speedtest/history');
      $('#st-history').innerHTML = h.map(r => `<div class="st-row">
        <div class="lbl"><b>${r.kind === 'lan' ? '🏠 ' : '🌍 '}${esc(r.label)}</b><small>${new Date(r.t).toLocaleString('pt-PT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}${r.server ? ' · ' + esc(r.server) : ''}</small></div>
        <div>${r.ping ? r.ping.toFixed(1) + ' ms' : '—'}</div>
        <div class="dl">↓ ${fmtMbps(r.down)}</div>
        <div class="ul">↑ ${fmtMbps(r.up)}</div>
      </div>`).join('') || '<div class="empty small">Ainda sem testes</div>';
    } catch (_) { /* ignore */ }
  }
  $('#st-clear').addEventListener('click', async () => {
    if (!(await ask('Limpar histórico', 'Apagar todos os resultados de speedtest guardados?', { okLabel: 'Limpar', danger: true })).ok) return;
    await api('/api/speedtest/history', { method: 'DELETE' });
    loadSpeedHistory();
  });

  // LAN test: browser <-> server
  const LAN_SECS = 8;
  async function lanTest() {
    if (st.busy) return;
    resetReadout();
    setBusy(true, 'rede local');
    $('#st-server').textContent = `este dispositivo ⇄ ${state.info ? state.info.hostname : location.host}`;
    try {
      // ping
      $('#st-phase').textContent = 'latência';
      const pings = [];
      for (let i = 0; i < 16; i++) {
        const t0 = performance.now();
        await fetch(P(`/api/lan/ping?_=${Math.random()}`), { cache: 'no-store' });
        pings.push(performance.now() - t0);
      }
      pings.shift();
      const sorted = [...pings].sort((a, b) => a - b);
      const ping = sorted[Math.floor(sorted.length / 2)];
      let jit = 0; for (let i = 1; i < pings.length; i++) jit += Math.abs(pings[i] - pings[i - 1]); jit /= pings.length - 1;
      $('#st-ping').textContent = `${ping.toFixed(1)} ms`; $('#st-jit').textContent = `${jit.toFixed(1)} ms`;

      const down = await lanDownload();
      $('#st-down').textContent = fmtMbps(down);
      const up = await lanUpload();
      $('#st-up').textContent = fmtMbps(up);
      gaugeVal(down, 'concluído', null);
      await api('/api/lan/result', { method: 'POST', body: JSON.stringify({ ping, jitter: jit, down, up }) });
    } catch (e) { toast('Teste local: ' + e.message, 'err'); $('#st-phase').textContent = 'erro'; }
    setBusy(false);
    loadSpeedHistory();
  }
  $('#st-lan').addEventListener('click', lanTest);

  function lanDownload() {
    return new Promise((resolve) => {
      const ctrl = new AbortController();
      let bytes = 0, warmBytes = 0, warmT = 0;
      const t0 = performance.now();
      const WARM = 1500;
      const worker = async () => {
        while (!ctrl.signal.aborted) {
          try {
            const r = await fetch(P(`/api/lan/down?mb=400&_=${Math.random()}`), { cache: 'no-store', signal: ctrl.signal });
            const rd = r.body.getReader();
            for (;;) { const { done, value } = await rd.read(); if (done) break; bytes += value.length; }
          } catch (_) { return; }
        }
      };
      for (let i = 0; i < 6; i++) worker();
      let lastB = 0, lastT = t0;
      const iv = setInterval(() => {
        const now = performance.now();
        const inst = ((bytes - lastB) * 8) / ((now - lastT) / 1000) / 1e6;
        lastB = bytes; lastT = now;
        if (!warmT && now - t0 >= WARM) { warmT = now; warmBytes = bytes; }
        gaugeVal(inst, 'download', C.dl);
        if (now - t0 >= LAN_SECS * 1000) {
          clearInterval(iv); ctrl.abort();
          resolve(((bytes - warmBytes) * 8) / ((now - warmT) / 1000) / 1e6);
        }
      }, 250);
    });
  }

  function lanUpload() {
    return new Promise((resolve) => {
      const chunk = new Uint8Array(16 * 1024 * 1024);
      for (let i = 0; i < chunk.length; i += 65536) crypto.getRandomValues(chunk.subarray(i, Math.min(i + 65536, chunk.length)));
      const blob = new Blob([chunk]);
      let bytes = 0, stop = false, warmBytes = 0, warmT = 0;
      const xhrs = new Set();
      const t0 = performance.now();
      const send = () => {
        if (stop) return;
        const x = new XMLHttpRequest();
        let last = 0;
        x.upload.onprogress = (e) => { bytes += e.loaded - last; last = e.loaded; };
        x.onloadend = () => { xhrs.delete(x); send(); };
        x.open('POST', P(`/api/lan/up?_=${Math.random()}`));
        xhrs.add(x);
        x.send(blob);
      };
      for (let i = 0; i < 4; i++) send();
      let lastB = 0, lastT = t0;
      const iv = setInterval(() => {
        const now = performance.now();
        const inst = ((bytes - lastB) * 8) / ((now - lastT) / 1000) / 1e6;
        lastB = bytes; lastT = now;
        if (!warmT && now - t0 >= 1500) { warmT = now; warmBytes = bytes; }
        gaugeVal(inst, 'upload', C.ul);
        if (now - t0 >= LAN_SECS * 1000) {
          clearInterval(iv); stop = true;
          xhrs.forEach(x => x.abort());
          resolve(((bytes - warmBytes) * 8) / ((now - warmT) / 1000) / 1e6);
        }
      }, 250);
    });
  }

  // ---------------- expanded history (CPU / RAM / power) ----------------
  const TEMP_C = '#e24d8b';
  const pctFmt = (v) => `${v.toFixed(1)}%`;
  const XP = {
    cpu: {
      title: 'CPU',
      metrics: [
        { id: 'cpu', label: 'Utilização', color: C.cpu, max: 100, fmt: pctFmt, axis: (v) => `${v.toFixed(0)}%`, live: () => state.cpu },
        { id: 'temp', label: 'Temperatura', color: TEMP_C, fmt: (v) => `${v.toFixed(1)} °C`, axis: (v) => `${v.toFixed(0)} °C`, live: () => state.temp, minMax: 50 },
      ],
    },
    mem: {
      title: 'Memória RAM',
      metrics: [
        { id: 'mem', label: 'Utilização', color: C.mem, max: 100, fmt: (v) => `${v.toFixed(1)}%${state.memTotal ? ` · ${fmtBin((v / 100) * state.memTotal)}` : ''}`, axis: (v) => `${v.toFixed(0)}%`, live: () => state.mem },
      ],
    },
    power: {
      title: 'Energia',
      metrics: [
        { id: 'watts', label: 'Potência (W)', color: C.pw, fmt: (v) => `${v.toFixed(1)} W`, axis: (v) => `${v.toFixed(v < 10 ? 1 : 0)} W`, live: () => state.power.map(p => p.w), minMax: 5 },
        { id: 'wh', label: 'Consumo (kWh)', color: C.pw, bars: true, fmt: (v) => fmtKwh(v), axis: (v) => fmtKwh(v), noLive: true },
      ],
    },
  };
  XP.gpu = {
    title: 'GPU',
    metrics: [{ id: 'gpu', label: 'Utilização', color: '#e24d8b', max: 100, fmt: pctFmt, axis: (v) => `${v.toFixed(0)}%`, live: () => state.gpu }],
  };
  function plugXp(id) {
    const p = state.plugs.find(x => x.id === id) || { name: 'Tomada' };
    return {
      title: `Tomada · ${p.name}`,
      endpoint: `/api/plugs/${id}/history`,
      step: 5,
      metrics: [
        { id: 'watts', label: 'Potência (W)', color: C.pw, fmt: (v) => `${v.toFixed(1)} W`, axis: (v) => `${v.toFixed(v < 10 ? 1 : 0)} W`, live: () => state.plugRings[id] || [], minMax: 5 },
        { id: 'wh', label: 'Consumo (kWh)', color: C.pw, bars: true, fmt: (v) => fmtKwh(v), axis: (v) => fmtKwh(v), noLive: true },
      ],
    };
  }
  XP.nas = {
    title: 'NAS',
    endpoint: '/api/nas/history',
    step: 5,
    metrics: [
      { id: 'cpu', label: 'CPU', color: C.cpu, max: 100, fmt: pctFmt, axis: (v) => `${v.toFixed(0)}%`, live: () => state.nasRings.cpu },
      { id: 'mem', label: 'RAM', color: C.mem, max: 100, fmt: (v) => `${v.toFixed(1)}%${state.nasSnap && state.nasSnap.mem ? ` · ${fmtBin((v / 100) * state.nasSnap.mem.total)}` : ''}`, axis: (v) => `${v.toFixed(0)}%`, live: () => state.nasRings.mem },
      { id: 'temp', label: 'Temperatura', color: TEMP_C, fmt: (v) => `${v.toFixed(1)} °C`, axis: (v) => `${v.toFixed(0)} °C`, live: () => state.nasRings.temp, minMax: 50 },
      { id: 'watts', label: 'Potência (W)', color: C.pw, fmt: (v) => `${v.toFixed(1)} W`, axis: (v) => `${v.toFixed(v < 10 ? 1 : 0)} W`, live: () => state.nasRings.watts, minMax: 5 },
      { id: 'wh', label: 'Consumo (kWh)', color: C.pw, bars: true, fmt: (v) => fmtKwh(v), axis: (v) => fmtKwh(v), noLive: true },
    ],
  };
  function fmtKwh(wh) { if (!(wh > 0)) return '0 Wh'; return wh >= 1000 ? `${(wh / 1000).toFixed(2)} kWh` : `${wh.toFixed(wh < 10 ? 2 : 0)} Wh`; }

  const xp = { key: null, metric: 0, range: localStorage.getItem('xpRange') || 'today', data: null, live: null };
  const xpLine = new LineChart($('#xp-line'), { tooltip: (i) => xpTip(i) });
  const xpBars = new BarChart($('#xp-bars'), { tooltip: (i) => xpTip(i) });

  function curMetric() { return XP[xp.key].metrics[xp.metric]; }
  const xpStep = () => XP[xp.key].step || 1;
  const agoLbl = (sec) => (sec >= 60 ? `${Math.floor(sec / 60)}m${sec % 60 ? String(sec % 60).padStart(2, '0') + 's' : ''}` : `${sec}s`);

  function xpTip(i) {
    const mt = curMetric();
    if (xp.range === 'live' && !mt.bars) {
      const arr = xp.live || [];
      const ago = (arr.length - 1 - i) * xpStep();
      return `<div class="t">há ${agoLbl(ago)}</div><b>${arr[i] != null ? mt.fmt(arr[i]) : '—'}</b>`;
    }
    const p = xp.data.points[i];
    if (mt.bars) {
      return `<div class="t">${esc(p.title)}</div>
        <div class="r"><span><i style="background:${mt.color}"></i>Consumo</span><b>${fmtKwh(p.wh || 0)}</b></div>
        ${p.watts ? `<div class="r"><span>Média / pico</span><b>${p.watts.avg.toFixed(1)} / ${p.watts.max.toFixed(1)} W</b></div>` : ''}`;
    }
    const v = p[mt.id];
    if (!v) return `<div class="t">${esc(p.title)}</div><span class="muted">sem dados</span>`;
    return `<div class="t">${esc(p.title)}</div>
      <div class="r"><span><i style="background:${mt.color}"></i>Média</span><b>${mt.fmt(v.avg)}</b></div>
      <div class="r"><span><i class="dash" style="color:${mt.color}"></i>Pico</span><b>${mt.fmt(v.max)}</b></div>
      <div class="r"><span>Mínimo</span><b>${mt.fmt(v.min)}</b></div>
      ${mt.id === 'watts' && p.wh ? `<div class="r"><span>Consumo</span><b>${fmtKwh(p.wh)}</b></div>` : ''}`;
  }

  function openXp(key) {
    if (key.startsWith('plug:')) XP[key] = plugXp(key.slice(5));
    xp.key = key;
    xp.metric = 0;
    $('#xp-title').textContent = XP[key].title;
    $('#xp-metric').innerHTML = XP[key].metrics.map((m, i) => `<button data-m="${i}" class="${i === 0 ? 'on' : ''}">${esc(m.label)}</button>`).join('');
    $('#xp-metric').classList.toggle('hidden', XP[key].metrics.length < 2);
    $('#xp').classList.add('on');
    document.body.style.overflow = 'hidden';
    renderXpHead();
    loadXp();
  }
  function closeXp() {
    xp.key = null;
    $('#xp').classList.remove('on');
    document.body.style.overflow = '';
    Tip.hide();
  }
  function renderXpHead() {
    const mt = curMetric();
    $('#xp-dot').style.background = mt.color;
    $$('#xp-metric button').forEach(b => b.classList.toggle('on', Number(b.dataset.m) === xp.metric));
    if (mt.noLive && xp.range === 'live') xp.range = 'today';
    $$('#xp-range button').forEach(b => { b.classList.toggle('on', b.dataset.r === xp.range); b.classList.toggle('hidden', !!mt.noLive && b.dataset.r === 'live'); });
    $('#xp-legend').innerHTML = mt.bars
      ? `<span><i style="background:${mt.color}"></i>Consumo por período</span>`
      : xp.range === 'live'
        ? `<span><i style="background:${mt.color}"></i>${esc(mt.label)} · ao vivo, a cada ${xpStep()} s</span>`
        : `<span><i style="background:${mt.color}"></i>Média</span><span style="color:${mt.color}"><i class="dash"></i><span class="muted">Pico</span></span>`;
  }
  $('#xp-metric').addEventListener('click', (e) => { if (e.target.dataset.m == null) return; xp.metric = Number(e.target.dataset.m); renderXpHead(); loadXp(); });
  $('#xp-range').addEventListener('click', (e) => { const r = e.target.dataset.r; if (!r) return; xp.range = r; localStorage.setItem('xpRange', r); renderXpHead(); loadXp(); });
  $('#xp-min').addEventListener('click', closeXp);
  $('#xp').addEventListener('click', (e) => { if (e.target.id === 'xp') closeXp(); });
  document.addEventListener('click', (e) => { const b = e.target.closest('.xp-btn'); if (b) openXp(b.dataset.xp); });

  async function loadXp() {
    if (!xp.key) return;
    const mt = curMetric();
    Tip.hide();
    if (xp.range === 'live' && !mt.bars) { drawXpLive(); return; }
    try {
      xp.data = await api(`${XP[xp.key].endpoint || '/api/sys/history'}?range=${xp.range}`);
      drawXp();
    } catch (e) { toast('Histórico: ' + e.message, 'err'); }
  }

  function tile(k, v, sub) { return `<div><span>${k}</span><b>${v}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</div>`; }

  function drawXpLive() {
    const mt = curMetric();
    const arr = mt.live().slice(-RING);
    xp.live = arr;
    $('#xp-bars').classList.add('hidden');
    $('#xp-line').classList.remove('hidden');
    $('#xp-empty').classList.toggle('hidden', arr.length > 0);
    xpLine.set({ series: [{ data: arr, color: mt.color }], max: mt.max, minMax: mt.minMax, fmtY: mt.axis, capacity: RING,
      xLabels: arr.map((_, i) => `-${agoLbl((arr.length - 1 - i) * xpStep())}`) });
    if (!arr.length) { $('#xp-sum').innerHTML = ''; return; }
    const avg = arr.reduce((a, b) => a + b, 0) / arr.length;
    const win = `${Math.round((arr.length * xpStep()) / 60)} min`;
    $('#xp-sum').innerHTML = tile('Agora', mt.fmt(arr[arr.length - 1])) + tile(`Média ${win}`, mt.fmt(avg)) + tile(`Pico ${win}`, mt.fmt(Math.max(...arr))) + tile(`Mínimo ${win}`, mt.fmt(Math.min(...arr)));
  }

  function drawXp() {
    const mt = curMetric();
    const pts = xp.data.points;
    const unitLbl = { '5min': '5 min', hour: 'hora', day: 'dia', month: 'mês' }[xp.data.unit];
    if (mt.bars) {
      $('#xp-line').classList.add('hidden');
      $('#xp-bars').classList.remove('hidden');
      const vals = pts.map(p => p.wh || 0);
      const total = vals.reduce((a, b) => a + b, 0);
      $('#xp-empty').classList.toggle('hidden', total > 0);
      xpBars.set({ labels: pts.map(p => p.label), series: [{ data: vals, color: mt.color }], fmtY: mt.axis, minMax: 1 });
      const withData = pts.filter(p => p.wh > 0);
      const top = withData.reduce((a, p) => (!a || p.wh > a.wh ? p : a), null);
      const w = pts.map(p => p.watts).filter(Boolean);
      const avgW = w.length ? w.reduce((a, b) => a + b.avg, 0) / w.length : null;
      $('#xp-sum').innerHTML = tile('Consumo total', fmtKwh(total))
        + tile(`Média por ${unitLbl}`, fmtKwh(withData.length ? total / withData.length : 0))
        + tile(`Maior consumo`, top ? fmtKwh(top.wh) : '—', top ? top.title : '')
        + tile('Potência média', avgW != null ? `${avgW.toFixed(1)} W` : '—')
        + tile('Projeção anual', avgW != null ? `${((avgW * 24 * 365) / 1000).toFixed(0)} kWh` : '—', 'à potência média');
      return;
    }
    $('#xp-bars').classList.add('hidden');
    $('#xp-line').classList.remove('hidden');
    const avg = pts.map(p => (p[mt.id] ? p[mt.id].avg : null));
    const mx = pts.map(p => (p[mt.id] ? p[mt.id].max : null));
    const has = pts.filter(p => p[mt.id]);
    $('#xp-empty').classList.toggle('hidden', has.length > 0);
    xpLine.set({
      series: [{ data: avg, color: mt.color }, { data: mx, color: Charts.hexA(mt.color, 0.85), fill: false, dash: [5, 4], width: 1.5, noDot: false }],
      max: mt.max, minMax: mt.minMax, fmtY: mt.axis, xLabels: pts.map(p => p.label), fillA: 0.28,
    });
    if (!has.length) { $('#xp-sum').innerHTML = ''; return; }
    const peak = has.reduce((a, p) => (!a || p[mt.id].max > a[mt.id].max ? p : a), null);
    const low = has.reduce((a, p) => (!a || p[mt.id].min < a[mt.id].min ? p : a), null);
    const mean = has.reduce((a, p) => a + p[mt.id].avg, 0) / has.length;
    const busiest = has.reduce((a, p) => (!a || p[mt.id].avg > a[mt.id].avg ? p : a), null);
    let html = tile('Média', mt.fmt(mean))
      + tile('Pico máximo', mt.fmt(peak[mt.id].max), peak.title)
      + tile('Mínimo', mt.fmt(low[mt.id].min), low.title)
      + tile(`${unitLbl[0].toUpperCase() + unitLbl.slice(1)} mais carregado`, mt.fmt(busiest[mt.id].avg), busiest.title);
    if (mt.id === 'cpu') {
      const t = pts.map(p => p.temp).filter(Boolean);
      if (t.length && xp.key === 'cpu') html += tile('Temperatura máx.', `${Math.max(...t.map(x => x.max)).toFixed(0)} °C`);
    }
    if (mt.id === 'watts') html += tile('Consumo no período', fmtKwh(pts.reduce((a, p) => a + (p.wh || 0), 0)));
    $('#xp-sum').innerHTML = html;
  }

  // keep the live view moving / refresh history while open
  setInterval(() => { if (xp.key && xp.range === 'live' && !curMetric().bars) drawXpLive(); }, 1000);
  setInterval(() => { if (xp.key && xp.range !== 'live') loadXp(); }, 30000);

  // ---------------- NAS ----------------
  function pushNasRings(snap) {
    const r = state.nasRings;
    const add = (k, v) => { if (v != null) push(r[k], v); };
    add('cpu', snap.cpu); add('mem', snap.mem ? (snap.mem.used / snap.mem.total) * 100 : null);
    add('temp', snap.temp); add('watts', snap.power ? snap.power.watts : null);
  }

  function nasSvg(snap, bays) {
    bays = Math.max(1, Math.min(8, Number(bays) || 4));
    const disks = (snap && snap.disks) || [];
    const ok = snap && snap.ok;
    const active = snap && snap.net && (snap.net.rx + snap.net.tx) > 200e3;
    const W = 34 + bays * 30;
    let slots = '';
    for (let i = 0; i < bays; i++) {
      const x = 22 + i * 30;
      const d = disks[i];
      const present = !!d || (!disks.length && snap && (snap.volumes || []).length > i);
      const col = !ok ? '#3a404c' : !present ? '#2c313b' : d && d.temp >= 55 ? '#eb6263' : d && d.temp >= 48 ? '#d28e05' : '#22c55e';
      let grill = '';
      for (let g = 0; g < 9; g++) grill += `<line x1="${x + 5}" x2="${x + 17}" y1="${52 + g * 9}" y2="${52 + g * 9}" stroke="rgba(255,255,255,.07)" stroke-width="2" stroke-linecap="round"/>`;
      slots += `<rect x="${x}" y="40" width="22" height="104" rx="5" fill="#0b0e14" stroke="rgba(255,255,255,.07)"/>${grill}
        <circle cx="${x + 11}" cy="160" r="3.6" fill="${col}" ${present && ok && active ? 'class="nas-led-blink"' : ''}/>
        ${present && ok ? `<circle cx="${x + 11}" cy="160" r="8" fill="${col}" opacity=".18"/>` : ''}`;
      if (d && d.temp != null && ok) slots += `<text x="${x + 11}" y="178" fill="#7b8494" font-size="8.5" text-anchor="middle">${Math.round(d.temp)}°</text>`;
    }
    const pw = ok ? '#338ced' : snap ? '#eb6263' : '#3a404c';
    return `<svg viewBox="0 0 ${W} 196" xmlns="http://www.w3.org/2000/svg">
      <defs><linearGradient id="nb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2b313d"/><stop offset="1" stop-color="#13161d"/></linearGradient></defs>
      <rect x="6" y="6" width="${W - 12}" height="184" rx="16" fill="url(#nb)" stroke="rgba(255,255,255,.1)"/>
      <rect x="14" y="10" width="${W - 28}" height="2" rx="1" fill="rgba(255,255,255,.12)"/>
      <circle cx="${W - 24}" cy="24" r="4.5" fill="${pw}"/><circle cx="${W - 24}" cy="24" r="9" fill="${pw}" opacity=".2"/>
      <text x="20" y="28" fill="#9aa3b2" font-size="10" font-weight="700" letter-spacing="1">${esc(((snap && snap.model) || 'NAS').toUpperCase())}</text>
      ${slots}
    </svg>`;
  }

  function renderNas(snap, enabled) {
    state.nasSnap = snap && snap.ok ? snap : state.nasSnap;
    const configured = enabled && snap !== null;
    $('#nas-empty').classList.toggle('hidden', !!configured);
    $('#nas-body').classList.toggle('hidden', !configured || !(snap && snap.ok) && !state.nasSnap);
    $('#nas-xp').classList.toggle('hidden', !configured);
    $('#nas-err').classList.toggle('hidden', !(snap && !snap.ok));
    if (!configured) { $('#nas-img-empty').innerHTML = nasSvg(null, 4); $('#nas-title').textContent = 'NAS'; $('#nas-sub').textContent = ''; $('#nas-web').classList.add('hidden'); return; }
    if (!snap.ok) {
      $('#nas-err').textContent = `Sem ligação à NAS (${snap.host}): ${snap.error}`;
      $('#nas-img').innerHTML = nasSvg(snap, snap.bays);
      return;
    }
    $('#nas-title').textContent = `NAS · ${snap.name || snap.hostname || 'NAS'}`;
    $('#nas-sub').textContent = [snap.model, snap.host, snap.snmp && `SNMP ${snap.snmp}`, snap.firmware && `fw ${snap.firmware}`].filter(Boolean).join(' · ');
    const web = $('#nas-web');
    web.classList.toggle('hidden', !snap.webUrl);
    if (snap.webUrl) web.href = snap.webUrl;
    $('#nas-img').innerHTML = nasSvg(snap, snap.bays);
    ring($('#ring-nas-cpu'), snap.cpu || 0, C.cpu, snap.cpu != null ? `${snap.cpu.toFixed(0)}%` : '—', 'CPU');
    if (snap.mem) {
      const pct = (snap.mem.used / snap.mem.total) * 100;
      ring($('#ring-nas-mem'), pct, C.mem, `${pct.toFixed(0)}%`, fmtBin(snap.mem.used));
      $('#nas-mem-lbl').textContent = `RAM · ${fmtBin(snap.mem.total, 0)}`;
    } else ring($('#ring-nas-mem'), 0, C.mem, '—', 'sem dados');
    const p = snap.power || {};
    $('#nas-w').textContent = p.watts != null ? `${p.source === 'estimate' ? '≈ ' : ''}${p.watts.toFixed(1)} W` : '—';
    $('#nas-w-src').textContent = p.source === 'plug' ? 'tomada inteligente' : `estimativa${p.error ? ' (tomada: ' + p.error + ')' : ''}`;
    $('#nas-temp').innerHTML = snap.temp != null ? tempHtml(snap.temp) : '—';
    $('#nas-fan').textContent = snap.fan != null ? `ventoinha ${snap.fan}` : '';
    $('#nas-net').innerHTML = snap.net ? `<span class="arrow dl">↓</span>${fmtBits(snap.net.rx)}` : '—';
    $('#nas-net2').textContent = snap.net ? `↑ ${fmtBits(snap.net.tx)}` : '';
    $('#nas-up').textContent = snap.uptime != null ? fmtUptime(snap.uptime) : '—';
    $('#nas-load').textContent = snap.load && snap.load[0] != null ? `load ${snap.load.map(x => (x == null ? '—' : x.toFixed(2))).join(' / ')}` : '';
    const vols = (snap.volumes || []).map(v => {
      const pct = v.total ? ((v.used || 0) / v.total) * 100 : 0;
      const col = pct >= 90 ? 'var(--bad)' : pct >= 75 ? 'var(--warn)' : 'linear-gradient(90deg,#00a888,#338ced)';
      return `<div class="fs nas-vol"><div class="fs-top"><b>${esc(v.name)}</b><span>${esc([v.raid, v.fs, v.source === 'mount' ? 'via ' + v.mount : ''].filter(Boolean).join(' · '))}</span></div>
        <div class="bar"><i style="width:${pct}%;background:${col}"></i></div>
        <div class="fs-nums"><span><b>${fmtBytes(v.used || 0, 1)}</b> de ${fmtBytes(v.total, 1)}</span><span><b>${pct.toFixed(0)}%</b> · livre ${fmtBytes(v.free || 0, 1)}</span></div></div>`;
    }).join('');
    const disks = (snap.disks || []).map((d, i) => `<span>HD${i + 1} ${esc(d.model || d.vendor)} ${d.capacity ? esc(d.capacity) : ''}${d.temp != null ? ` · <b>${Math.round(d.temp)}°C</b>` : ''}</span>`).join('');
    $('#nas-vols').innerHTML = (vols || '<div class="muted small">Sem volumes: monta as partilhas da NAS (NFS/SMB) no servidor e aparecem aqui.</div>') + (disks ? `<div class="nas-disks">${disks}</div>` : '');
  }

  // settings modal
  const NF = { enabled: '#nf-enabled', host: '#nf-host', community: '#nf-community', port: '#nf-port', name: '#nf-name', model: '#nf-model', bays: '#nf-bays', webUrl: '#nf-web', powerUrl: '#nf-plug', powerField: '#nf-field', powerBaseW: '#nf-base', powerDiskW: '#nf-disk', readTables: '#nf-tables', powerPlugId: '#nf-plugid' };
  function nfRead() {
    const o = {};
    for (const [k, sel] of Object.entries(NF)) o[k] = (sel === '#nf-enabled' || sel === '#nf-tables') ? $(sel).checked : $(sel).value;
    return o;
  }
  async function openNasCfg() {
    $('#nf-test').innerHTML = '';
    $('#nf-plugid').innerHTML = '<option value="">— nenhuma (usar URL ou estimativa) —</option>' + state.plugs.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
    try {
      const c = await api('/api/nas/config');
      for (const [k, sel] of Object.entries(NF)) { if (sel === '#nf-enabled') $(sel).checked = c.enabled || !c.host; else if (sel === '#nf-tables') $(sel).checked = !!c.readTables; else $(sel).value = c[k] ?? ''; }
    } catch (e) { toast(e.message, 'err'); }
    $('#nas-modal').classList.remove('hidden');
    $('#nf-host').focus();
  }
  $('#nas-cfg').addEventListener('click', openNasCfg);
  $('#nas-setup').addEventListener('click', openNasCfg);
  $('#nf-close').addEventListener('click', () => $('#nas-modal').classList.add('hidden'));
  $('#nas-modal').addEventListener('click', (e) => { if (e.target.id === 'nas-modal') $('#nas-modal').classList.add('hidden'); });
  $('#nf-try').addEventListener('click', async () => {
    const c = nfRead();
    if (!c.host) return toast('Mete o IP da NAS', 'err');
    const box = $('#nf-test');
    box.innerHTML = '<span><span class="spin"></span> a testar…</span>';
    try {
      const r = await api('/api/nas/test', { method: 'POST', body: JSON.stringify(c) });
      if (!r.ok) { box.innerHTML = `<span class="no">✕ ${esc(r.error)}</span>`; return; }
      const L = { cpu: 'CPU', ram: 'RAM', dlink: 'MIB D-Link', temperature: `Temperatura do sistema${r.temp != null ? ` (${r.temp} °C)` : ''}`, fan: 'Ventoinha', disks: 'Leitura dos discos (a cada 10 min)', volumes: `Volumes${r.volumesVia === 'mount' ? ' (pelas partilhas montadas no servidor)' : ''}`, plug: 'Tomada inteligente' };
      box.innerHTML = `<span class="ok">✓ Ligado por SNMP ${esc(r.version || '')}: ${esc(r.name || '')} ${esc((r.descr || '').slice(0, 80))}</span>`
        + Object.entries(r.checks).map(([k, v]) => `<span class="${v ? 'ok' : 'no'}">${v ? '✓' : '✕'} ${L[k] || k}${k === 'plug' && v ? ` (${r.plugWatts} W)` : ''}${k === 'plug' && !v && r.plugError ? ` — ${esc(r.plugError)}` : ''}</span>`).join('');
    } catch (e) { box.innerHTML = `<span class="no">✕ ${esc(e.message)}</span>`; }
  });
  $('#nf-save').addEventListener('click', async () => {
    const c = nfRead();
    if (c.enabled && !c.host) return toast('Mete o IP da NAS', 'err');
    try {
      await api('/api/nas/config', { method: 'PUT', body: JSON.stringify(c) });
      toast('Definições da NAS guardadas', 'ok');
      $('#nas-modal').classList.add('hidden');
      state.nasRings = { cpu: [], mem: [], watts: [], temp: [] };
    } catch (e) { toast(e.message, 'err'); }
  });
  $('#nas-img-empty').innerHTML = nasSvg(null, 4);

  // ---------------- GPU ----------------
  const sparkGpu = new LineChart($('#spark-gpu'), { tooltip: (i) => `<div class="t">GPU</div><b>${(state.gpu[i] || 0).toFixed(1)}%</b>` });
  function renderGpu(list) {
    state.hasGpu = list.length > 0;
    applyModules();
    if (!list.length) return;
    const g = list[0];
    if (g.busy != null) push(state.gpu, g.busy);
    $('#gpu-name').textContent = g.name || g.vendor || 'GPU';
    ring($('#ring-gpu'), g.busy || 0, '#e24d8b', g.busy != null ? `${g.busy.toFixed(0)}%` : '—', 'utilização');
    $('#gpu-freq').textContent = g.freq != null ? `${Math.round(g.freq)}${g.freqMax ? ' / ' + Math.round(g.freqMax) : ''} MHz` : '—';
    $('#gpu-temp').innerHTML = g.temp != null ? tempHtml(g.temp) : '—';
    $('#gpu-w').textContent = g.watts != null ? `${g.watts.toFixed(1)} W` : '—';
    const hasVram = g.vramTotal > 0;
    $('#gpu-vram-line').classList.toggle('hidden', !hasVram);
    if (hasVram) { $('#gpu-vram-bar').style.width = `${(g.vramUsed / g.vramTotal) * 100}%`; $('#gpu-vram').textContent = `${fmtBin(g.vramUsed)} / ${fmtBin(g.vramTotal)}`; }
    $('#gpu-more').textContent = list.length > 1 ? 'Outras: ' + list.slice(1).map(x => `${x.name}${x.busy != null ? ' ' + x.busy.toFixed(0) + '%' : ''}`).join(' · ') : '';
    sparkGpu.set({ series: [{ data: state.gpu, color: '#e24d8b' }], max: 100, axes: false, capacity: RING, fillA: 0.25, lineWidth: 1.5 });
  }

  // ---------------- modules (show / hide sections) ----------------
  const MODS = [
    { id: 'net', label: 'Tráfego de rede', ico: '🌐' }, { id: 'cpu', label: 'CPU', ico: '🧠' }, { id: 'mem', label: 'Memória RAM', ico: '🧮' },
    { id: 'power', label: 'Energia', ico: '⚡' }, { id: 'gpu', label: 'GPU', ico: '🎮' }, { id: 'nas', label: 'NAS', ico: '🗄️' },
    { id: 'plugs', label: 'Tomadas inteligentes', ico: '🔌' }, { id: 'disks', label: 'Discos', ico: '💽' }, { id: 'stacks', label: 'Stacks & Containers', ico: '🐳' },
    { id: 'speedtest', label: 'Speedtest', ico: '🚀' },
  ];
  let uiAll = {};
  const nodeKey = NODE || 'local';
  const modOn = (id) => !uiAll[nodeKey] || !uiAll[nodeKey].modules || uiAll[nodeKey].modules[id] !== false;
  function applyModules() {
    $$('[data-mod]').forEach(el => {
      const id = el.dataset.mod;
      el.classList.toggle('mod-off', !modOn(id) || (id === 'gpu' && !state.hasGpu));
    });
  }
  function renderMods() {
    $('#mods').innerHTML = MODS.map(m => `<label class="mod"><span class="mod-ico">${m.ico}</span><span class="mod-l">${esc(m.label)}${m.id === 'gpu' && !state.hasGpu ? '<small>nenhuma GPU detetada</small>' : ''}</span>
      <span class="switch"><input type="checkbox" data-m="${m.id}" ${modOn(m.id) ? 'checked' : ''}><i></i></span></label>`).join('');
  }
  $('#mods').addEventListener('change', async (e) => {
    const id = e.target.dataset.m;
    if (!id) return;
    const cur = uiAll[nodeKey] || { modules: {} };
    cur.modules = { ...(cur.modules || {}), [id]: e.target.checked };
    uiAll[nodeKey] = cur;
    applyModules();
    try { uiAll = await api('/api/ui', { method: 'PUT', body: JSON.stringify({ node: nodeKey, settings: cur }) }); } catch (err) { toast(err.message, 'err'); }
  });
  async function loadUi() { try { uiAll = await api('/api/ui'); } catch (_) { uiAll = {}; } applyModules(); }

  // ---------------- settings modal ----------------
  function setTab(t) {
    $$('#set-tabs button').forEach(b => b.classList.toggle('on', b.dataset.t === t));
    ['mods', 'machines', 'plugs'].forEach(x => $(`#set-${x}`).classList.toggle('hidden', x !== t));
    if (t === 'mods') renderMods();
    if (t === 'machines') loadMachines();
    if (t === 'plugs') loadPlugCfg();
  }
  function openSettings(tab = 'mods') {
    $('#set-node').textContent = state.info ? `${state.info.hostname}${NODE ? ' (máquina remota)' : ''}` : '';
    $('#set-modal').classList.remove('hidden');
    setTab(tab);
  }
  $('#settings-btn').addEventListener('click', () => openSettings());
  $('#set-close').addEventListener('click', () => $('#set-modal').classList.add('hidden'));
  $('#set-modal').addEventListener('click', (e) => { if (e.target.id === 'set-modal') $('#set-modal').classList.add('hidden'); });
  $('#set-tabs').addEventListener('click', (e) => { if (e.target.dataset.t) setTab(e.target.dataset.t); });

  // ---------------- machines ----------------
  let machinesList = [];
  let localName = '';
  async function loadMachines() {
    try { machinesList = await api('/api/machines'); } catch (_) { machinesList = []; }
    $('#mach-list').innerHTML = machinesList.map(m => `<div class="mach">
        <i class="dot ${m.online ? 'on' : 'off'}"></i>
        <div class="grow"><b>${esc(m.name)}</b><small>${esc(m.url)}${m.hostname ? ' · ' + esc(m.hostname) : ''}${m.online === false ? ' · offline: ' + esc(m.error || '') : ''}</small></div>
        <a class="btn" href="?node=${m.id}">Abrir</a>
        <button class="btn icon ghost danger" data-del="${m.id}" title="Remover">✕</button></div>`).join('') || '<div class="muted small">Ainda não juntaste outras máquinas.</div>';
    renderNodeMenu();
  }
  $('#mach-list').addEventListener('click', async (e) => {
    const id = e.target.dataset.del;
    if (!id) return;
    const m = machinesList.find(x => x.id === id);
    if (!(await ask('Remover máquina', `Remover <b>${esc(m.name)}</b> desta lista? (A máquina e o histórico dela não são apagados.)`, { okLabel: 'Remover', danger: true })).ok) return;
    await api(`/api/machines/${id}`, { method: 'DELETE' });
    loadMachines();
  });
  const mfRead = () => ({ name: $('#mf-name').value, url: $('#mf-url').value, user: $('#mf-user').value, pass: $('#mf-pass').value });
  $('#mf-try').addEventListener('click', async () => {
    const box = $('#mf-test');
    box.innerHTML = '<span><span class="spin"></span> a testar…</span>';
    try { const r = await api('/api/machines/test', { method: 'POST', body: JSON.stringify(mfRead()) }); box.innerHTML = `<span class="ok">✓ Ligado a ${esc(r.hostname)} · ${esc(r.os || '')}</span>`; }
    catch (err) { box.innerHTML = `<span class="no">✕ ${esc(err.message)}</span>`; }
  });
  $('#mf-add').addEventListener('click', async () => {
    const box = $('#mf-test');
    box.innerHTML = '<span><span class="spin"></span> a adicionar…</span>';
    try {
      const m = await api('/api/machines', { method: 'POST', body: JSON.stringify(mfRead()) });
      box.innerHTML = `<span class="ok">✓ ${esc(m.name)} adicionada</span>`;
      ['#mf-name', '#mf-url', '#mf-user', '#mf-pass'].forEach(x => { $(x).value = ''; });
      loadMachines();
    } catch (err) { box.innerHTML = `<span class="no">✕ ${esc(err.message)}</span>`; }
  });

  function renderNodeMenu() {
    const cur = NODE;
    const items = [`<a class="nm ${!cur ? 'on' : ''}" href="${location.pathname}"><i class="dot on"></i><span><b>${esc(localName || 'Este servidor')}</b><small>este servidor</small></span></a>`]
      .concat(machinesList.map(m => `<a class="nm ${cur === m.id ? 'on' : ''}" href="?node=${m.id}"><i class="dot ${m.online ? 'on' : 'off'}"></i><span><b>${esc(m.name)}</b><small>${esc(m.hostname || m.url)}</small></span></a>`));
    items.push('<button class="nm add" id="nm-manage">⚙ Gerir máquinas…</button>');
    $('#node-menu').innerHTML = items.join('');
    $('#node-btn').classList.toggle('multi', machinesList.length > 0 || !!cur);
  }
  $('#node-btn').addEventListener('click', (e) => { e.stopPropagation(); loadMachines(); $('#node-menu').classList.toggle('hidden'); });
  document.addEventListener('click', (e) => {
    if (e.target.id === 'nm-manage') { $('#node-menu').classList.add('hidden'); openSettings('machines'); return; }
    if (!e.target.closest('#node-menu')) $('#node-menu').classList.add('hidden');
  });
  async function loadLocalName() {
    try { const j = await (await fetch('/api/info')).json(); localName = (j.info && j.info.hostname || '').toUpperCase(); } catch (_) { /* ignore */ }
    if (NODE) await loadMachines(); else { try { machinesList = await api('/api/machines'); } catch (_) { /* ignore */ } renderNodeMenu(); }
  }

  // ---------------- smart plugs ----------------
  const plugCharts = {};
  const PLUG_SVG = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0z"/><path d="M12 17v4"/></svg>';
  function renderPlugs(list) {
    state.plugs = list;
    const box = $('#plugs');
    const total = list.filter(p => p.ok && p.watts != null).reduce((a, p) => a + p.watts, 0);
    $('#plugs-total').textContent = list.length ? `total agora ${total.toFixed(1)} W` : '';
    if (!list.length) { box.innerHTML = '<div class="empty">Ainda não há tomadas. Adiciona uma Shelly ou Tasmota para veres o consumo real de cada aparelho.</div>'; Object.keys(plugCharts).forEach(k => delete plugCharts[k]); return; }
    const ids = list.map(p => p.id);
    [...box.children].forEach(el => { if (!el.dataset.id || !ids.includes(el.dataset.id)) { el.remove(); delete plugCharts[el.dataset.id]; } });
    for (const p of list) {
      let el = box.querySelector(`[data-id="${p.id}"]`);
      if (!el) {
        el = document.createElement('div');
        el.className = 'plug';
        el.dataset.id = p.id;
        el.innerHTML = `<div class="plug-top"><div class="plug-ico">${PLUG_SVG}</div><div class="grow"><b class="pn"></b><small class="pt"></small></div>
          <label class="switch ${p.canToggle ? '' : 'hidden'}" title="Ligar / desligar"><input type="checkbox"><i></i></label></div>
          <div class="plug-w"><b class="pw">—</b><span>W</span></div>
          <div class="plug-meta pm"></div>
          <canvas class="spark"></canvas>
          <div class="plug-foot"><span class="pe muted small"></span><button class="btn xp-btn" data-xp="plug:${p.id}">⤢ Histórico</button></div>`;
        box.appendChild(el);
        el.querySelector('input').addEventListener('change', (e) => togglePlug(p.id, e.target));
        plugCharts[p.id] = new LineChart(el.querySelector('canvas'), { tooltip: (i) => `<b>${(state.plugRings[p.id] || [])[i]?.toFixed(1)} W</b>` });
      }
      el.classList.toggle('off', p.on === false);
      el.classList.toggle('err', !p.ok);
      el.querySelector('.pn').textContent = p.name;
      el.querySelector('.pt').textContent = `${p.typeLabel || p.type} · ${p.host}`;
      const inp = el.querySelector('input');
      if (document.activeElement !== inp && p.on != null) inp.checked = !!p.on;
      el.querySelector('.pw').textContent = p.ok && p.watts != null ? p.watts.toFixed(1) : '—';
      el.querySelector('.pm').textContent = [`hoje ${fmtKwh(p.todayWh || 0)}`, `24 h ${fmtKwh(p.last24Wh || 0)}`, p.voltage ? `${Math.round(p.voltage)} V` : '', p.temp != null ? `${Math.round(p.temp)} °C` : ''].filter(Boolean).join(' · ');
      el.querySelector('.pe').textContent = p.ok ? (p.on === false ? 'desligada' : '') : `sem ligação: ${p.error || ''}`;
      const ring = state.plugRings[p.id] || [];
      plugCharts[p.id].set({ series: [{ data: ring, color: C.pw }], axes: false, capacity: RING, fillA: 0.3, lineWidth: 1.5, max: Charts.niceMax(Math.max(5, ...ring) * 1.1) });
    }
  }
  async function togglePlug(id, input) {
    const p = state.plugs.find(x => x.id === id);
    const on = input.checked;
    if (!on && !(await ask('Desligar tomada', `Desligar <b>${esc(p.name)}</b>? O aparelho ligado a esta tomada fica sem energia.`, { okLabel: 'Desligar', danger: true })).ok) { input.checked = true; return; }
    try { await api(`/api/plugs/${id}/toggle`, { method: 'POST', body: JSON.stringify({ on }) }); toast(`${p.name}: ${on ? 'ligada' : 'desligada'}`, 'ok'); }
    catch (e) { input.checked = !on; toast(e.message, 'err'); }
  }
  $('#plugs-add').addEventListener('click', () => openSettings('plugs'));

  async function loadPlugCfg() {
    try {
      const r = await api('/api/plugs');
      const sel = $('#pf-type');
      if (sel.options.length < 2) sel.innerHTML = '<option value="auto">Detetar automaticamente</option>' + Object.entries(r.types).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
      $('#plug-list').innerHTML = r.plugs.map(p => `<div class="mach"><i class="dot ${p.ok ? 'on' : 'off'}"></i>
        <div class="grow"><b>${esc(p.name)}</b><small>${esc(p.typeLabel || p.type)} · ${esc(p.host)}${p.ok && p.watts != null ? ' · ' + p.watts.toFixed(1) + ' W' : ''}</small></div>
        <button class="btn icon ghost danger" data-pdel="${p.id}" title="Remover">✕</button></div>`).join('') || '<div class="muted small">Sem tomadas.</div>';
    } catch (e) { $('#plug-list').innerHTML = `<div class="no">${esc(e.message)}</div>`; }
  }
  $('#plug-list').addEventListener('click', async (e) => {
    const id = e.target.dataset.pdel;
    if (!id) return;
    const p = state.plugs.find(x => x.id === id) || { name: 'tomada' };
    if (!(await ask('Remover tomada', `Remover <b>${esc(p.name)}</b> do MYUBUNTU? (A tomada continua a funcionar normalmente.)`, { okLabel: 'Remover', danger: true })).ok) return;
    await api(`/api/plugs/${id}`, { method: 'DELETE' });
    loadPlugCfg();
  });
  $('#pf-add').addEventListener('click', async () => {
    const box = $('#pf-test');
    const body = { name: $('#pf-name').value, host: $('#pf-host').value, type: $('#pf-type').value, channel: $('#pf-channel').value, user: $('#pf-user').value, pass: $('#pf-pass').value, field: $('#pf-field').value };
    box.innerHTML = '<span><span class="spin"></span> a procurar a tomada…</span>';
    try {
      const p = await api('/api/plugs', { method: 'POST', body: JSON.stringify(body) });
      box.innerHTML = `<span class="ok">✓ ${esc(p.name)} adicionada</span>`;
      ['#pf-name', '#pf-host', '#pf-user', '#pf-pass', '#pf-field'].forEach(x => { $(x).value = ''; });
      loadPlugCfg();
    } catch (e) { box.innerHTML = `<span class="no">✕ ${esc(e.message)}</span>`; }
  });

  // ---------------- boot ----------------
  setRange(state.range);
  loadUi();
  loadLocalName();
  connect();
  loadStacks();
  loadServers();
  loadSpeedHistory();
  setInterval(() => { if (state.range !== 'live') loadHistory(); }, 60000);
  setInterval(loadStacks, 10000);
  setInterval(() => { if (current) loadStats(); }, 6000);
})();
