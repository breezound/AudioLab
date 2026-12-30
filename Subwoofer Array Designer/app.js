const viewport = document.getElementById('viewport');
const canvas = document.getElementById('field');
const ctx = canvas.getContext('2d');

const els = {
  modeTabs: document.querySelectorAll('.bz-seg-btn'),
  modeBadge: document.getElementById('modeBadge'),
  freq: document.getElementById('freq'),
  freqVal: document.getElementById('freqVal'),
  freqPresets: document.querySelectorAll('#freqPresets button'),
  dist: document.getElementById('dist'),
  distVal: document.getElementById('distVal'),
  count: document.getElementById('count'),
  countVal: document.getElementById('countVal'),
  countGroup: document.getElementById('countGroup'),
  arcAngle: document.getElementById('arcAngle'),
  arcVal: document.getElementById('arcVal'),
  arcGroup: document.getElementById('arcGroup'),
  temp: document.getElementById('temp'),
  tempVal: document.getElementById('tempVal'),
  speedVal: document.getElementById('speedVal'),
  lambdaVal: document.getElementById('lambdaVal'),
  qLambdaVal: document.getElementById('qLambdaVal'),
  fbVal: document.getElementById('fbVal'),
  dspList: document.getElementById('dspList'),
  probeReadout: document.getElementById('probeReadout'),
  snapQuarterBtn: document.getElementById('snapQuarterBtn'),
  copyDspBtn: document.getElementById('copyDspBtn'),
  exportPngBtn: document.getElementById('exportPngBtn'),
  logoUpload: document.getElementById('logoUpload'),
  logoContainer: document.getElementById('logoContainer')
};

const STEP = 4;
let currentMode = 'cardioid';
let viewW = 720;
let viewH = 540;
let scale = 15;
let cx = 360;
let cy = 310;

let cachedHeatmap = null;
let lastDbGrid = null;
let lastSources = [];
let lastMeta = { c: 347.8, f: 63, d: 1.38 };
let customLogoImg = null;
let hoverPos = null;

// --- Slider Fill Visual Sync ---
function syncSliderTrack(input) {
  const min = +input.min;
  const max = +input.max;
  const val = +input.value;
  const pct = ((val - min) / (max - min)) * 100;
  input.style.setProperty('--pct', `${pct}%`);
}

// --- Acoustic Physics Engine ---
function buildSources(mode, count, d, arcDeg, c) {
  const sources = [];
  if (mode === 'cardioid') {
    const rearDelayMs = (d / c) * 1000;
    sources.push({ label: 'SUB 1 (Front)', short: 'F1', x: 0, y: d / 2, delayMs: 0, inv: false });
    sources.push({ label: 'SUB 2 (Rear)', short: 'R2', x: 0, y: -d / 2, delayMs: rearDelayMs, inv: true });
    return sources;
  }

  if (mode === 'endfire') {
    const n = Math.min(4, Math.max(2, count));
    for (let i = 0; i < n; i++) {
      const y = (i - (n - 1) / 2) * d;
      const delayMs = i * (d / c) * 1000;
      sources.push({ label: `EF-${i + 1}`, short: `E${i + 1}`, x: 0, y, delayMs, inv: false });
    }
    return sources;
  }

  if (mode === 'arc') {
    const width = (count - 1) * d;
    const rad = (arcDeg * Math.PI) / 180;
    const R = arcDeg <= 1 ? 1e6 : (width / 2) / Math.tan(rad / 2);

    const raw = [];
    for (let i = 0; i < count; i++) {
      const x = (i - (count - 1) / 2) * d;
      const extraDist = arcDeg <= 1 ? 0 : Math.hypot(x, R) - R;
      raw.push({ label: `SUB ${i + 1}`, short: `S${i + 1}`, x, y: 0, delayMs: (extraDist / c) * 1000, inv: false });
    }
    const minDelay = Math.min(...raw.map(s => s.delayMs));
    return raw.map(s => ({ ...s, delayMs: s.delayMs - minDelay }));
  }

  for (let i = 0; i < count; i++) {
    const x = (i - (count - 1) / 2) * d;
    sources.push({ label: `SUB ${i + 1}`, short: `S${i + 1}`, x, y: 0, delayMs: 0, inv: false });
  }
  return sources;
}

function calcFieldMag(mx, my, sources, f, c) {
  const k = (2 * Math.PI * f) / c;
  let re = 0;
  let im = 0;
  for (const s of sources) {
    const r = Math.max(0.6, Math.hypot(mx - s.x, my - s.y));
    const phase = k * r + 2 * Math.PI * f * (s.delayMs / 1000) + (s.inv ? Math.PI : 0);
    const amp = 1 / r;
    re += amp * Math.cos(phase);
    im += amp * Math.sin(phase);
  }
  return Math.hypot(re, im);
}

function colorMap(norm) {
  const stops = [
    [0.00, [9, 11, 16]],
    [0.18, [27, 35, 64]],
    [0.36, [106, 20, 56]],
    [0.62, [229, 25, 55]],
    [0.84, [255, 120, 51]],
    [1.00, [255, 240, 153]]
  ];
  const t = Math.max(0, Math.min(1, norm));
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, c0] = stops[i];
    const [t1, c1] = stops[i + 1];
    if (t >= t0 && t <= t1) {
      const p = (t - t0) / (t1 - t0);
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * p),
        Math.round(c0[1] + (c1[1] - c0[1]) * p),
        Math.round(c0[2] + (c1[2] - c0[2]) * p)
      ];
    }
  }
  return [255, 240, 153];
}

// --- Viewport Resize ---
function resizeCanvas() {
  const rect = viewport.getBoundingClientRect();
  viewW = Math.max(320, Math.floor(rect.width / STEP) * STEP);
  viewH = Math.max(320, Math.floor(rect.height / STEP) * STEP);
  canvas.width = viewW;
  canvas.height = viewH;
  cx = viewW * 0.48;
  cy = viewH * 0.56;
  scale = Math.min(viewW, viewH) / 36;
  computeAndRender();
}

// --- Main Compute & Render ---
function updateControlsState() {
  els.arcGroup.style.display = currentMode === 'arc' ? 'flex' : 'none';
  if (currentMode === 'cardioid') {
    els.countGroup.style.display = 'none';
    els.modeBadge.textContent = '1F + 1R';
  } else {
    els.countGroup.style.display = 'flex';
    els.count.max = currentMode === 'endfire' ? 4 : 8;
    if (+els.count.value > +els.count.max) els.count.value = els.count.max;
    const labels = {
      endfire: `${els.count.value}-BOX LINE`,
      arc: `${els.count.value}-BOX ARC`,
      broadside: `${els.count.value}-BOX WIDE`
    };
    els.modeBadge.textContent = labels[currentMode];
  }
  [els.freq, els.dist, els.count, els.arcAngle, els.temp].forEach(syncSliderTrack);
}

function computeAndRender() {
  updateControlsState();

  const count = +els.count.value;
  const f = +els.freq.value;
  const d = +els.dist.value;
  const arcDeg = +els.arcAngle.value;
  const temp = +els.temp.value;

  const c = 343 + 0.6 * (temp - 20);
  const lambda = c / f;
  const qLambda = lambda / 4;

  els.countVal.textContent = count;
  els.freqVal.textContent = f;
  els.distVal.textContent = d.toFixed(2);
  els.arcVal.textContent = arcDeg;
  els.tempVal.textContent = temp;

  els.speedVal.textContent = c.toFixed(1);
  els.lambdaVal.textContent = lambda.toFixed(2);
  els.qLambdaVal.textContent = qLambda.toFixed(2);

  // Sync preset buttons highlight
  els.freqPresets.forEach(btn => {
    btn.classList.toggle('active', +btn.dataset.f === f);
  });

  const sources = buildSources(currentMode, count, d, arcDeg, c);
  lastSources = sources;
  lastMeta = { c, f, d };

  // F/B Rejection (+/- 10m)
  const fMag = calcFieldMag(0, 10, sources, f, c);
  const rMag = calcFieldMag(0, -10, sources, f, c);
  const fbDb = 20 * Math.log10((fMag + 1e-9) / (rMag + 1e-9));
  els.fbVal.textContent = `${fbDb >= 0 ? '+' : ''}${fbDb.toFixed(1)}`;

  // DSP Channel Cards
  els.dspList.innerHTML = sources.map(s => `
    <div class="bz-dsp-row">
      <div class="bz-ch-info">
        <div class="bz-ch-name">
          <span class="bz-ch-dot ${s.inv ? 'inv' : ''}"></span>
          ${s.label}
        </div>
        <div class="bz-ch-pos">X ${s.x >= 0 ? '+' : ''}${s.x.toFixed(2)}m · Y ${s.y >= 0 ? '+' : ''}${s.y.toFixed(2)}m</div>
      </div>
      <div class="bz-ch-delay">${s.delayMs.toFixed(2)} ms</div>
      <span class="bz-pol-tag ${s.inv ? 'inv' : 'norm'}">${s.inv ? 'Ø INV' : '+ NORM'}</span>
    </div>
  `).join('');

  // Compute 2D Acoustic Grid
  const cols = viewW / STEP;
  const rows = viewH / STEP;
  const mags = new Float32Array(cols * rows);
  let refMag = 1e-6;

  let idx = 0;
  for (let py = 0; py < viewH; py += STEP) {
    const my = (cy - py) / scale;
    for (let px = 0; px < viewW; px += STEP) {
      const mx = (px - cx) / scale;
      const mag = calcFieldMag(mx, my, sources, f, c);
      mags[idx++] = mag;
      if (my >= 2.5 && Math.hypot(mx, my) >= 3.0 && mag > refMag) {
        refMag = mag;
      }
    }
  }

  lastDbGrid = new Float32Array(cols * rows);
  const img = ctx.createImageData(viewW, viewH);

  idx = 0;
  for (let py = 0; py < viewH; py += STEP) {
    for (let px = 0; px < viewW; px += STEP) {
      const db = 20 * Math.log10((mags[idx] + 1e-9) / refMag);
      lastDbGrid[idx++] = db;
      const [r, g, b] = colorMap((db + 24) / 24);
      for (let oy = 0; oy < STEP; oy++) {
        for (let ox = 0; ox < STEP; ox++) {
          const p = ((py + oy) * viewW + (px + ox)) * 4;
          img.data[p] = r;
          img.data[p + 1] = g;
          img.data[p + 2] = b;
          img.data[p + 3] = 255;
        }
      }
    }
  }

  cachedHeatmap = img;
  drawOverlay();
}

function drawOverlay() {
  if (!cachedHeatmap) return;
  ctx.putImageData(cachedHeatmap, 0, 0);

  ctx.save();

  // Polar Radar Rings (5m, 10m, 15m, 20m)
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 5]);
  [5, 10, 15, 20].forEach(rm => {
    const radPx = rm * scale;
    ctx.beginPath();
    ctx.arc(cx, cy, radPx, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.font = '500 10px "JetBrains Mono", monospace';
    ctx.fillText(`${rm}m`, cx + 5, cy - radPx + 12);
  });

  // Radial Angle Guides (-60, -30, +30, +60 deg)
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  const maxRad = 22 * scale;
  [-60, -30, 30, 60].forEach(deg => {
    const rad = (deg * Math.PI) / 180;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.sin(rad) * maxRad, cy - Math.cos(rad) * maxRad);
    ctx.stroke();
  });
  ctx.setLineDash([]);

  // Stage Line & Center Axis
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.beginPath();
  ctx.moveTo(0, cy); ctx.lineTo(viewW, cy);
  ctx.moveTo(cx, 0); ctx.lineTo(cx, viewH);
  ctx.stroke();

  // Subwoofer Cabinets + Orientation Indicators
  for (const s of lastSources) {
    const sx = cx + s.x * scale;
    const sy = cy - s.y * scale;

    ctx.fillStyle = s.inv ? '#E51937' : '#F3F5F8';
    ctx.strokeStyle = '#0A0C0F';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(sx - 7, sy - 6, 14, 12, 2.5);
    ctx.fill();
    ctx.stroke();

    // Directional tick (Front = up, Inverted Rear = down)
    ctx.fillStyle = '#0A0C0F';
    ctx.beginPath();
    if (s.inv) {
      ctx.moveTo(sx - 3, sy - 1); ctx.lineTo(sx + 3, sy - 1); ctx.lineTo(sx, sy + 3);
    } else {
      ctx.moveTo(sx - 3, sy + 2); ctx.lineTo(sx + 3, sy + 2); ctx.lineTo(sx, sy - 2.5);
    }
    ctx.closePath();
    ctx.fill();
  }

  // Watermark Logo (Bottom Right, clear of colorbar)
  drawWatermark();

  // Hover Probe Crosshair
  if (hoverPos) {
    const { px, py } = hoverPos;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.65)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(px, py, 7, 0, Math.PI * 2);
    ctx.moveTo(px - 12, py); ctx.lineTo(px - 4, py);
    ctx.moveTo(px + 4, py); ctx.lineTo(px + 12, py);
    ctx.moveTo(px, py - 12); ctx.lineTo(px, py - 4);
    ctx.moveTo(px, py + 4); ctx.lineTo(px, py + 12);
    ctx.stroke();
  }

  ctx.restore();
}

function drawWatermark() {
  ctx.save();
  const padR = 16;
  const padB = 14;
  if (customLogoImg) {
    const h = 28;
    const w = (customLogoImg.width / customLogoImg.height) * h;
    ctx.globalAlpha = 0.85;
    ctx.drawImage(customLogoImg, viewW - w - padR, viewH - h - padB, w, h);
  } else {
    const bw = 136;
    const bh = 24;
    const bx = viewW - bw - padR;
    const by = viewH - bh - padB;
    ctx.fillStyle = 'rgba(10, 12, 15, 0.78)';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, bh, 6);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 10.5px "Inter", sans-serif';
    ctx.fillText('BREEZOUND', bx + 10, by + 15.5);
    ctx.fillStyle = '#E51937';
    ctx.fillText('LAB', bx + 102, by + 15.5);
  }
  ctx.restore();
}

// --- Interactions ---
els.modeTabs.forEach(btn => {
  btn.addEventListener('click', () => {
    els.modeTabs.forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    currentMode = btn.dataset.mode;
    computeAndRender();
  });
});

[els.freq, els.dist, els.count, els.arcAngle, els.temp].forEach(el => {
  el.addEventListener('input', computeAndRender);
});

els.freqPresets.forEach(btn => {
  btn.addEventListener('click', () => {
    els.freq.value = btn.dataset.f;
    computeAndRender();
  });
});

els.snapQuarterBtn.addEventListener('click', () => {
  const c = 343 + 0.6 * (+els.temp.value - 20);
  const q = Math.min(4.0, Math.max(0.5, (c / +els.freq.value) / 4));
  els.dist.value = q.toFixed(2);
  computeAndRender();
});

els.copyDspBtn.addEventListener('click', async () => {
  const lines = [
    `BREEZOUND AudioLab — Sub Array DSP Sheet`,
    `Topology: ${currentMode.toUpperCase()} | Target: ${lastMeta.f} Hz | d: ${lastMeta.d.toFixed(2)} m | c: ${lastMeta.c.toFixed(1)} m/s`,
    `------------------------------------------------------`,
    ...lastSources.map(s =>
      `${s.label.padEnd(14)} | X:${s.x.toFixed(2)}m Y:${s.y.toFixed(2)}m | Delay: ${s.delayMs.toFixed(2)} ms | ${s.inv ? 'INV (180°)' : 'NORM (+)'}`
    )
  ];
  try {
    await navigator.clipboard.writeText(lines.join('\n'));
    els.copyDspBtn.textContent = 'Copied ✓';
    setTimeout(() => (els.copyDspBtn.textContent = 'Copy DSP'), 1500);
  } catch {
    alert(lines.join('\n'));
  }
});

els.exportPngBtn.addEventListener('click', () => {
  hoverPos = null;
  drawOverlay();
  const link = document.createElement('a');
  link.download = `breezound-subarray-${currentMode}-${lastMeta.f}hz.png`;
  link.href = canvas.toDataURL('image/png');
  link.click();
});

els.logoUpload.addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    customLogoImg = img;
    els.logoContainer.innerHTML = '';
    const headerImg = document.createElement('img');
    headerImg.src = url;
    els.logoContainer.appendChild(headerImg);
    drawOverlay();
  };
  img.src = url;
});

canvas.addEventListener('mousemove', (e) => {
  if (!lastDbGrid) return;
  const rect = canvas.getBoundingClientRect();
  const px = ((e.clientX - rect.left) / rect.width) * viewW;
  const py = ((e.clientY - rect.top) / rect.height) * viewH;
  const gx = Math.min(viewW / STEP - 1, Math.max(0, Math.floor(px / STEP)));
  const gy = Math.min(viewH / STEP - 1, Math.max(0, Math.floor(py / STEP)));
  const db = lastDbGrid[gy * (viewW / STEP) + gx];
  const mx = (px - cx) / scale;
  const my = (cy - py) / scale;

  hoverPos = { px, py };
  els.probeReadout.innerHTML =
    `X ${mx >= 0 ? '+' : ''}${mx.toFixed(1)}m · Y ${my >= 0 ? '+' : ''}${my.toFixed(1)}m &nbsp;|&nbsp; <strong style="color:#FF7589">${db.toFixed(1)} dB</strong>`;
  drawOverlay();
});

canvas.addEventListener('mouseleave', () => {
  hoverPos = null;
  els.probeReadout.innerHTML = '<span class="probe-muted">Move cursor to probe SPL</span>';
  drawOverlay();
});

new ResizeObserver(resizeCanvas).observe(viewport);
resizeCanvas();