// Monochrome charts (Chart.js 4). Series are told apart by line style and marker, not colour.
// Colours come from the CSS theme, so charts follow the light/dark switch.
// Libraries load from ./vendor first (bundled in the zip), then from three public CDNs in turn.
// With none of them, pages fall back to tables and the map to a sketch.

const SOURCES = {
  chart: [
    { js: 'vendor/chart.umd.js' },
    { js: 'https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.js' },
    { js: 'https://unpkg.com/chart.js@4.4.1/dist/chart.umd.js' },
    { js: 'https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.js' },
  ],
  leaflet: [
    { js: 'vendor/leaflet/leaflet.js', css: 'vendor/leaflet/leaflet.css' },
    { js: 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js', css: 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css' },
    { js: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js', css: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css' },
    { js: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js', css: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css' },
  ],
};

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve(src);
    s.onerror = () => { s.remove(); reject(new Error(`failed ${src}`)); };
    document.head.appendChild(s);
  });
}
function loadCss(href) {
  const l = document.createElement('link');
  l.rel = 'stylesheet';
  l.href = href;
  // insert before our own stylesheet so app.css overrides Leaflet defaults
  const ours = document.querySelector('link[href="css/app.css"]');
  document.head.insertBefore(l, ours);
}

// Try each source in order until the library's global appears.
async function loadFirst(list, ready) {
  for (const src of list) {
    try {
      await loadScript(src.js);
      if (!ready()) continue;
      if (src.css) loadCss(src.css);
      return true;
    } catch { /* try the next source */ }
  }
  return false;
}

let chartPromise = null;
let leafletPromise = null;
export function ensureChart() {
  if (window.Chart) return Promise.resolve(true);
  if (!chartPromise) chartPromise = loadFirst(SOURCES.chart, () => Boolean(window.Chart));
  return chartPromise;
}
export function ensureLeaflet() {
  if (window.L) return Promise.resolve(true);
  if (!leafletPromise) leafletPromise = loadFirst(SOURCES.leaflet, () => Boolean(window.L));
  return leafletPromise;
}

export function colors() {
  const s = getComputedStyle(document.documentElement);
  const v = (n) => s.getPropertyValue(n).trim();
  return {
    fg: v('--fg'), muted: v('--muted'), dim: v('--dim'), line: v('--line'), line2: v('--line-2'), bg: v('--bg'),
    red: v('--red'), band: v('--band'),
    group: {
      investigate: v('--g-investigate'), multi_cause: v('--g-multi'), verify_reports: v('--g-verify'),
      degraded: v('--g-stale'), artifact: v('--g-artifact'), watch: v('--g-watch'), monitor: v('--g-routine'),
    },
  };
}

function theme() {
  const C = window.Chart;
  const c = colors();
  C.defaults.color = c.muted;
  C.defaults.font.family = getComputedStyle(document.body).fontFamily;
  C.defaults.font.size = 11;
  C.defaults.borderColor = c.line2;
  C.defaults.animation = false;
  C.defaults.maintainAspectRatio = false;
  C.defaults.plugins.legend.labels.usePointStyle = true;
  C.defaults.plugins.legend.labels.pointStyle = 'rect';
  C.defaults.plugins.legend.labels.boxWidth = 9;
  C.defaults.plugins.legend.labels.boxHeight = 9;
  C.defaults.plugins.legend.labels.color = c.fg;
  C.defaults.plugins.tooltip.backgroundColor = c.bg;
  C.defaults.plugins.tooltip.borderColor = c.fg;
  C.defaults.plugins.tooltip.borderWidth = 1;
  C.defaults.plugins.tooltip.cornerRadius = 0;
  C.defaults.plugins.tooltip.titleColor = c.fg;
  C.defaults.plugins.tooltip.bodyColor = c.fg;
  C.defaults.plugins.tooltip.usePointStyle = true;
  C.defaults.elements.bar.borderRadius = 0;
  return c;
}

const registry = new Set();
export function destroyCharts() {
  registry.forEach((ch) => { try { ch.destroy(); } catch { /* already gone */ } });
  registry.clear();
}

function make(canvas, build) {
  if (!canvas) return null;
  if (!window.Chart) {
    if (canvas.parentElement) canvas.parentElement.innerHTML = '<div class="chart-fallback">Charts are not available offline. The same numbers are in the tables on this page.</div>';
    return null;
  }
  const c = theme();
  const chart = new window.Chart(canvas.getContext('2d'), build(c));
  registry.add(chart);
  return chart;
}

const axis = (c, title, extra = {}) => ({
  grid: { color: c.line2, drawTicks: false },
  border: { color: c.line },
  ticks: { color: c.muted, padding: 6, maxRotation: 0, autoSkip: true, maxTicksLimit: 8 },
  title: title ? { display: true, text: title, color: c.muted } : { display: false },
  ...extra,
});
const shortTs = (s) => (s ? s.slice(5, 10) + (s.slice(11, 16) !== '00:00' ? ' ' + s.slice(11, 16) : '') : '');

// Night flow with the normal range (median ± 2 sigma). Hollow squares = generated history.
export function nightFlowChart(canvas, series, base) {
  return make(canvas, (c) => ({
    type: 'line',
    data: {
      labels: series.map((p) => shortTs(p.ts)),
      datasets: [
        { label: 'Night flow (kL/h)', data: series.map((p) => p.night_flow), borderColor: c.fg, borderWidth: 2, tension: 0, order: 1,
          pointStyle: 'rect', pointRadius: series.map((p) => (p.origin === 'generated' ? 3 : 4.5)), pointBorderColor: c.fg,
          pointBackgroundColor: series.map((p) => (p.origin === 'generated' ? c.bg : c.fg)) },
        { label: 'Normal (median)', data: series.map(() => base?.nf_median), borderColor: c.muted, borderDash: [4, 4], borderWidth: 1, pointRadius: 0, pointStyle: 'line', order: 2 },
        { label: 'Normal range (median ± 2 sigma)', data: series.map(() => base?.nf_band?.[1]), borderWidth: 0, pointRadius: 0, backgroundColor: c.band, fill: '+1', order: 3 },
        { label: '_low', data: series.map(() => base?.nf_band?.[0]), borderWidth: 0, pointRadius: 0, fill: false, order: 3 },
      ],
    },
    options: {
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { labels: { filter: (i) => !i.text.startsWith('_') } },
        tooltip: { filter: (i) => !i.dataset.label.startsWith('_'),
          callbacks: { afterTitle: (items) => { const p = series[items[0].dataIndex]; return p ? `${p.origin}${p.flags ? ' · ' + p.flags.join('|') : ''}` : ''; } } },
      },
      scales: { x: axis(c, ''), y: axis(c, 'kL/h') },
    },
  }));
}

export function balanceChart(canvas, series) {
  return make(canvas, (c) => ({
    type: 'line',
    data: {
      labels: series.map((p) => shortTs(p.ts)),
      datasets: [
        { label: 'Water in (kL/day)', data: series.map((p) => p.inflow), borderColor: c.fg, borderWidth: 2, pointStyle: 'rect', pointRadius: 3,
          pointBackgroundColor: c.bg, pointBorderColor: c.fg, tension: 0 },
        { label: 'Water billed (kL/day)', data: series.map((p) => p.consumption), borderColor: c.muted, borderDash: [5, 4], borderWidth: 1.5,
          pointStyle: 'rect', pointRadius: 3, pointBackgroundColor: c.muted, pointBorderColor: c.muted, tension: 0 },
      ],
    },
    options: { interaction: { mode: 'index', intersect: false }, scales: { x: axis(c, ''), y: axis(c, 'kL/day') } },
  }));
}

export function lossChart(canvas, series, medianLoss) {
  return make(canvas, (c) => ({
    type: 'bar',
    data: {
      labels: series.map((p) => shortTs(p.ts)),
      datasets: [
        { label: 'Unaccounted water = in − billed (kL/day)', data: series.map((p) => p.loss), maxBarThickness: 14, borderWidth: 1,
          backgroundColor: series.map((p) => (p.loss !== null && p.loss < 0 ? 'transparent' : p.origin === 'generated' ? c.dim : c.fg)),
          borderColor: series.map((p) => (p.loss !== null && p.loss < 0 ? c.fg : p.origin === 'generated' ? c.dim : c.fg)) },
        { type: 'line', label: 'Normal loss (median)', data: series.map(() => medianLoss), borderColor: c.muted, borderDash: [4, 4], borderWidth: 1, pointRadius: 0, pointStyle: 'line' },
      ],
    },
    options: { interaction: { mode: 'index', intersect: false }, scales: { x: axis(c, ''), y: axis(c, 'kL/day') } },
  }));
}

export function priorityBars(canvas, rows) {
  return make(canvas, (c) => ({
    type: 'bar',
    data: {
      labels: rows.map((r) => r.dma_id),
      datasets: [{ label: 'Priority (0–100)', data: rows.map((r) => r.priority_score), maxBarThickness: 16, borderWidth: 1,
        backgroundColor: rows.map((r) => c.group[r.lane] || c.dim), borderColor: rows.map((r) => (r.lane === 'monitor' ? c.line : c.group[r.lane] || c.dim)) }],
    },
    options: {
      indexAxis: 'y',
      plugins: { legend: { display: false },
        tooltip: { callbacks: { afterLabel: (ctx) => { const r = rows[ctx.dataIndex]; return `group: ${r.lane} · confidence ${Math.round(r.confidence * 100)}%${r.review_required ? ' · needs review' : ''}`; } } } },
      scales: { x: axis(c, 'priority', { min: 0, max: 100 }), y: axis(c, '', { grid: { display: false } }) },
    },
  }));
}

export function riskMatrix(canvas, rows) {
  const labels = {
    id: 'pointLabels',
    afterDatasetsDraw(chart) {
      const c = colors();
      const { ctx } = chart;
      ctx.save();
      ctx.font = `11px ${getComputedStyle(document.body).fontFamily}`;
      ctx.fillStyle = c.fg;
      chart.getDatasetMeta(0).data.forEach((pt, i) => ctx.fillText(rows[i].dma_id.replace('DMA-', ''), pt.x + 8, pt.y - 6));
      ctx.restore();
    },
  };
  return make(canvas, (c) => ({
    type: 'scatter',
    data: { datasets: [{ label: 'Area', data: rows.map((r) => ({ x: r.physical_loss_probability ?? 0, y: r.impact_score ?? 0 })), pointStyle: 'rect',
      pointRadius: 6, pointHoverRadius: 8, backgroundColor: rows.map((r) => (r.lane === 'investigate' ? c.red : c.fg)), borderColor: c.bg, borderWidth: 1 }] },
    options: {
      plugins: { legend: { display: false },
        tooltip: { callbacks: { label: (ctx) => { const r = rows[ctx.dataIndex]; return `${r.dma_id}: leak chance ${Math.round((r.physical_loss_probability ?? 0) * 100)}%, impact ${(r.impact_score ?? 0).toFixed(2)}`; } } } },
      scales: { x: axis(c, 'Chance of a real leak', { min: 0, max: 1 }), y: axis(c, 'Impact', { min: 0, max: 1 }) },
    },
    plugins: [labels],
  }));
}

export function waterfallChart(canvas, steps) {
  return make(canvas, (c) => ({
    type: 'bar',
    data: {
      labels: steps.map((s) => (s.role === 'prior' ? 'Start' : s.label.split(':')[0])),
      datasets: [{ label: 'moves the odds', data: steps.map((s) => s.value), maxBarThickness: 18, borderWidth: 1,
        backgroundColor: steps.map((s) => (s.role === 'prior' ? c.dim : s.value >= 0 ? c.fg : 'transparent')),
        borderColor: steps.map((s) => (s.role === 'prior' ? c.dim : c.fg)) }],
    },
    options: { indexAxis: 'y', plugins: { legend: { display: false } }, scales: { x: axis(c, 'log-odds'), y: axis(c, '', { grid: { display: false } }) } },
  }));
}

export function pairBars(canvas, labels, a, b, labelA, labelB, yTitle) {
  return make(canvas, (c) => ({
    type: 'bar',
    data: { labels, datasets: [
      { label: labelA, data: a, backgroundColor: c.dim, borderColor: c.dim, borderWidth: 1, maxBarThickness: 16 },
      { label: labelB, data: b, backgroundColor: c.fg, borderColor: c.fg, borderWidth: 1, maxBarThickness: 16 },
    ] },
    options: { interaction: { mode: 'index', intersect: false }, scales: { x: axis(c, ''), y: axis(c, yTitle, { beginAtZero: true, ticks: { precision: 0, color: c.muted } }) } },
  }));
}

export function driftChart(canvas, path, h) {
  return make(canvas, (c) => ({
    type: 'line',
    data: { labels: path.map((p) => shortTs(p.ts)), datasets: [
      { label: 'Drift score (CUSUM)', data: path.map((p) => p.s), borderColor: c.fg, borderWidth: 2, pointStyle: 'rect', pointRadius: 3, pointBackgroundColor: c.fg, tension: 0 },
      { label: `Alarm line (${h})`, data: path.map(() => h), borderColor: c.red, borderDash: [5, 4], borderWidth: 1, pointRadius: 0, pointStyle: 'line' },
    ] },
    options: { interaction: { mode: 'index', intersect: false }, scales: { x: axis(c, ''), y: axis(c, 'S', { beginAtZero: true }) } },
  }));
}
