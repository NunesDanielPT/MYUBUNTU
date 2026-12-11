/* Tiny canvas/SVG chart kit for MYUBUNTU (no dependencies). */
(function () {
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const tipEl = () => document.getElementById('tip');

  const Tip = {
    show(x, y, html) {
      const t = tipEl();
      t.innerHTML = html;
      t.style.display = 'block';
      const r = t.getBoundingClientRect();
      let left = x + 16, top = y - r.height / 2;
      if (left + r.width > innerWidth - 8) left = x - r.width - 16;
      top = Math.max(8, Math.min(innerHeight - r.height - 8, top));
      t.style.left = left + 'px';
      t.style.top = top + 'px';
    },
    hide() { tipEl().style.display = 'none'; },
  };

  function niceMax(v) {
    if (!(v > 0)) return 1;
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
    return 10 * p;
  }

  function hexA(hex, a) {
    const h = hex.replace('#', '');
    const n = parseInt(h.length === 3 ? h.split('').map(c => c + c).join('') : h, 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }

  function roundTop(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h);
    ctx.beginPath();
    ctx.moveTo(x, y + h);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h);
    ctx.closePath();
  }

  class Chart {
    constructor(canvas, opts) {
      this.c = canvas;
      this.ctx = canvas.getContext('2d');
      this.opts = opts || {};
      this.hover = -1;
      this.ro = new ResizeObserver(() => this.draw());
      this.ro.observe(canvas);
      if (this.opts.interactive !== false) {
        canvas.addEventListener('mousemove', (e) => this.onMove(e));
        canvas.addEventListener('mouseleave', () => { this.hover = -1; Tip.hide(); this.draw(); });
      }
    }
    set(data) { this.data = data; this.draw(); }
    size() {
      const dpr = window.devicePixelRatio || 1;
      const w = this.c.clientWidth, h = this.c.clientHeight;
      if (this.c.width !== Math.round(w * dpr) || this.c.height !== Math.round(h * dpr)) {
        this.c.width = Math.round(w * dpr);
        this.c.height = Math.round(h * dpr);
      }
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return { w, h };
    }
    onMove(e) {
      if (!this.layout) return;
      const r = this.c.getBoundingClientRect();
      const x = e.clientX - r.left;
      const L = this.layout;
      if (x < L.x0 - 4 || x > L.x1 + 4 || !L.n) { if (this.hover !== -1) { this.hover = -1; Tip.hide(); this.draw(); } return; }
      const i = L.indexAt(x);
      if (i !== this.hover) { this.hover = i; this.draw(); }
      if (i >= 0 && this.opts.tooltip) Tip.show(e.clientX, e.clientY, this.opts.tooltip(i, this.data));
    }
    axes(ctx, w, h, max, fmt, padL) {
      const top = 10, bottom = h - 24;
      ctx.font = '11px Inter, system-ui, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'right';
      for (let k = 0; k <= 4; k++) {
        const y = bottom - ((bottom - top) * k) / 4;
        ctx.strokeStyle = k === 0 ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.05)';
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(padL, Math.round(y) + 0.5); ctx.lineTo(w, Math.round(y) + 0.5); ctx.stroke();
        ctx.fillStyle = css('--text-3');
        ctx.fillText(fmt((max * k) / 4), padL - 8, y);
      }
      return { top, bottom };
    }
  }

  // ---------------- grouped bar chart ----------------
  class BarChart extends Chart {
    draw() {
      const { w, h } = this.size();
      const ctx = this.ctx;
      ctx.clearRect(0, 0, w, h);
      const d = this.data;
      if (!d || !d.labels.length) return;
      const n = d.labels.length;
      const max = niceMax(Math.max(d.minMax || 1, ...d.series.flatMap(s => s.data).filter(v => v != null)));
      const padL = 62;
      const { top, bottom } = this.axes(ctx, w, h, max, d.fmtY, padL);
      const plotW = w - padL - 4;
      const gw = plotW / n;
      const ns = d.series.length;
      const bw = Math.max(1.5, Math.min(22, (gw * 0.78 - (ns - 1) * 2) / ns));
      const groupW = bw * ns + (ns - 1) * 2;
      this.layout = { x0: padL, x1: w, n, indexAt: (x) => Math.max(0, Math.min(n - 1, Math.floor((x - padL) / gw))) };

      if (this.hover >= 0) {
        ctx.fillStyle = 'rgba(255,255,255,0.05)';
        ctx.fillRect(padL + this.hover * gw, top, gw, bottom - top);
      }
      for (let i = 0; i < n; i++) {
        const gx = padL + i * gw + (gw - groupW) / 2;
        d.series.forEach((s, j) => {
          const v = s.data[i] || 0;
          const bh = Math.max(v > 0 ? 2 : 0, ((bottom - top) * v) / max);
          const x = gx + j * (bw + 2);
          const grad = ctx.createLinearGradient(0, bottom - bh, 0, bottom);
          const dim = this.hover >= 0 && this.hover !== i;
          grad.addColorStop(0, hexA(s.color, dim ? 0.45 : 1));
          grad.addColorStop(1, hexA(s.color, dim ? 0.25 : 0.55));
          ctx.fillStyle = grad;
          roundTop(ctx, x, bottom - bh, bw, bh, Math.min(4, bw / 2));
          ctx.fill();
        });
      }
      // x labels (thinned)
      ctx.fillStyle = css('--text-3');
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(plotW / 58))));
      for (let i = 0; i < n; i += every) ctx.fillText(d.labels[i], padL + i * gw + gw / 2, bottom + 7);
    }
  }

  // ---------------- line / area chart ----------------
  class LineChart extends Chart {
    draw() {
      const { w, h } = this.size();
      const ctx = this.ctx;
      ctx.clearRect(0, 0, w, h);
      const d = this.data;
      if (!d || !d.series.length || !d.series[0].data.length) return;
      const n = d.series[0].data.length;
      const max = d.max || niceMax(Math.max(d.minMax || 1, ...d.series.flatMap(s => s.data).filter(v => v != null)));
      const axes = d.axes !== false;
      const padL = axes ? 62 : 0;
      let top = 4, bottom = h - 1;
      if (axes) ({ top, bottom } = this.axes(ctx, w, h, max, d.fmtY, padL));
      const plotW = w - padL - (axes ? 4 : 0);
      const span = Math.max(1, (d.capacity || n) - 1);
      const offset = (d.capacity || n) - n;
      const X = (i) => padL + ((i + offset) / span) * plotW;
      const Y = (v) => bottom - ((bottom - top) * Math.min(v, max)) / max;
      this.layout = { x0: padL + (offset / span) * plotW, x1: padL + plotW, n, indexAt: (x) => Math.max(0, Math.min(n - 1, Math.round(((x - padL) / plotW) * span - offset))) };

      for (const s of d.series) {
        // split into contiguous segments (null = no data)
        const segs = [];
        let cur = null;
        for (let i = 0; i < n; i++) {
          const v = s.data[i];
          if (v == null) { cur = null; continue; }
          if (!cur) { cur = []; segs.push(cur); }
          cur.push(i);
        }
        const trace = (seg) => {
          seg.forEach((i, j) => {
            const x = X(i), y = Y(s.data[i]);
            if (j === 0) ctx.moveTo(x, y);
            else { const pi = seg[j - 1]; const px = X(pi), py = Y(s.data[pi]); const mx = (px + x) / 2; ctx.bezierCurveTo(mx, py, mx, y, x, y); }
          });
        };
        for (const seg of segs) {
          if (s.fill !== false) {
            ctx.beginPath(); trace(seg);
            ctx.lineTo(X(seg[seg.length - 1]), bottom); ctx.lineTo(X(seg[0]), bottom); ctx.closePath();
            const g = ctx.createLinearGradient(0, top, 0, bottom);
            g.addColorStop(0, hexA(s.color, d.fillA || 0.32));
            g.addColorStop(1, hexA(s.color, 0));
            ctx.fillStyle = g; ctx.fill();
          }
          ctx.beginPath(); trace(seg);
          if (seg.length === 1) ctx.arc(X(seg[0]), Y(s.data[seg[0]]), 1.5, 0, Math.PI * 2);
          ctx.setLineDash(s.dash || []);
          ctx.strokeStyle = s.color; ctx.lineWidth = s.width || d.lineWidth || 2; ctx.lineJoin = 'round';
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }
      if (this.hover >= 0 && this.hover < n) {
        const x = X(this.hover);
        ctx.strokeStyle = 'rgba(255,255,255,0.25)'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x + 0.5, top); ctx.lineTo(x + 0.5, bottom); ctx.stroke();
        for (const s of d.series) {
          if (s.data[this.hover] == null || s.noDot) continue;
          ctx.beginPath(); ctx.arc(x, Y(s.data[this.hover]), 4.5, 0, Math.PI * 2);
          ctx.fillStyle = s.color; ctx.fill();
          ctx.lineWidth = 2; ctx.strokeStyle = '#0e131d'; ctx.stroke();
        }
      }
      if (axes && d.xLabels) {
        ctx.fillStyle = css('--text-3'); ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.font = '11px Inter, system-ui, sans-serif';
        const total = d.capacity || n;
        const every = Math.max(1, Math.ceil(total / Math.max(2, Math.floor(plotW / 80))));
        for (let i = 0; i < n; i++) {
          if ((i + offset) % every !== 0) continue;
          const x = X(i);
          if (x < padL + 20 || x > w - 20) continue;
          ctx.fillText(d.xLabels[i], x, bottom + 7);
        }
      }
    }
  }

  // ---------------- SVG ring gauge ----------------
  function ring(el, pct, color, big, small) {
    const r = 54, c = 2 * Math.PI * r;
    const p = Math.max(0, Math.min(100, pct || 0));
    if (!el._init) {
      el.innerHTML = `<svg viewBox="0 0 132 132">
        <defs><linearGradient id="g-${el.id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${color}" stop-opacity="0.65"/><stop offset="1" stop-color="${color}"/></linearGradient></defs>
        <circle cx="66" cy="66" r="${r}" fill="none" stroke="rgba(255,255,255,0.07)" stroke-width="11"/>
        <circle class="arc" cx="66" cy="66" r="${r}" fill="none" stroke="url(#g-${el.id})" stroke-width="11" stroke-linecap="round"
          stroke-dasharray="${c}" stroke-dashoffset="${c}" transform="rotate(-90 66 66)" style="transition: stroke-dashoffset .6s ease"/>
        <text class="big" x="66" y="66" text-anchor="middle" fill="#eef1f6" font-size="26" font-weight="750"></text>
        <text class="small" x="66" y="86" text-anchor="middle" fill="#9aa3b2" font-size="11"></text>
      </svg>`;
      el._init = true;
    }
    el.querySelector('.arc').setAttribute('stroke-dashoffset', c * (1 - p / 100));
    el.querySelector('.big').textContent = big;
    el.querySelector('.small').textContent = small || '';
  }

  // ---------------- speed gauge (semi-circle, non-linear scale) ----------------
  const GAUGE_MARKS = [0, 10, 50, 100, 250, 500, 1000, 2500];
  function gaugePos(v) {
    const m = GAUGE_MARKS;
    if (v <= 0) return 0;
    for (let i = 1; i < m.length; i++) if (v <= m[i]) return (i - 1 + (v - m[i - 1]) / (m[i] - m[i - 1])) / (m.length - 1);
    return 1;
  }
  function speedGauge(svg, value, color) {
    const cx = 120, cy = 128, r = 98;
    // sweep 162 deg across the top, left -> right
    const pt = (f, rr) => { const ang = Math.PI * 0.95 - Math.PI * 0.9 * f; return [cx + rr * Math.cos(ang), cy - rr * Math.sin(ang)]; };
    const arc = (f0, f1, rr) => { const [x0, y0] = pt(f0, rr), [x1, y1] = pt(f1, rr); return `M${x0},${y0} A${rr},${rr} 0 0 1 ${x1},${y1}`; };
    if (!svg._init) {
      let ticks = '';
      GAUGE_MARKS.forEach((m, i) => {
        const f = i / (GAUGE_MARKS.length - 1);
        const [tx, ty] = pt(f, r - 24);
        ticks += `<text x="${tx}" y="${ty}" fill="#636c7c" font-size="9.5" text-anchor="middle" dominant-baseline="middle">${m >= 1000 ? m / 1000 + 'G' : m}</text>`;
      });
      svg.innerHTML = `
        <defs><linearGradient id="sg" x1="0" x2="1"><stop offset="0" stop-color="#338ced"/><stop offset="0.6" stop-color="#9887ef"/><stop offset="1" stop-color="#e76624"/></linearGradient></defs>
        <path d="${arc(0, 1, r)}" fill="none" stroke="rgba(255,255,255,0.07)" stroke-width="14" stroke-linecap="round"/>
        <path class="val" d="" fill="none" stroke="url(#sg)" stroke-width="14" stroke-linecap="round"/>
        ${ticks}
        <circle class="knob" r="6" fill="#fff" stroke="#0e131d" stroke-width="3" cx="-20" cy="-20"/>`;
      svg._init = true;
    }
    const f = gaugePos(value);
    const p = svg.querySelector('.val');
    p.setAttribute('d', f > 0.002 ? arc(0, f, r) : '');
    if (color) p.setAttribute('stroke', color); else p.setAttribute('stroke', 'url(#sg)');
    const [kx, ky] = pt(f, r);
    const k = svg.querySelector('.knob');
    k.setAttribute('cx', kx); k.setAttribute('cy', ky);
  }

  window.Charts = { BarChart, LineChart, ring, speedGauge, Tip, niceMax, hexA };
})();
