// Chart helpers (Chart.js 4). Libraries load from ./vendor first, then the CDN; if neither is
// reachable the UI degrades to tables/text (charts are never the only carrier of a value).

const CDN = {
  chart: 'https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.js',
  leafletJs: 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js',
  leafletCss: 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css',
};
const LOCAL = {
  chart: 'vendor/chart.umd.js',
  leafletJs: 'vendor/leaflet/leaflet.js',
  leafletCss: 'vendor/leaflet/leaflet.css',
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
  document.head.appendChild(l);
}

let chartPromise = null;
let leafletPromise = null;
export function ensureChart() {
  if (window.Chart) return Promise.resolve(true);
  if (!chartPromise) {
    chartPromise = loadScript(LOCAL.chart).catch(() => loadScript(CDN.chart)).then(() => {
      applyTheme();
      return true;
    }).catch(() => false);
  }
  return chartPromise;
}
export function ensureLeaflet() {
  if (window.L) return Promise.resolve(true);
  if (!leafletPromise) {
    leafletPromise = loadScript(LOCAL.leafletJs).then(() => { loadCss(LOCAL.leafletCss); return true; })
      .catch(() => loadScript(CDN.leafletJs).then(() => { loadCss(CDN.leafletCss); return true; }))
      .catch(() => false);
  }
  return leafletPromise;
}

// Palette (dark-surface steps of the validated reference palette) – fixed order, never cycled.
export const SERIES = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
export const INK = { text: '#e8eef7', text2: '#9aabc3', grid: '#26344a', axis: '#47566d', band: 'rgba(154,171,195,0.16)' };
export const STATUS = { good: '#0aac23', warning: '#fbb315', serious: '#f18a59', critical: '#dc3c3d' };
export const LANE_COLORS = {
  investigate: '#dc3c3d', multi_cause: '#f18a59', degraded: '#9887ef', verify_reports: '#fbb315',
  artifact: '#6b8fb8', watch: '#00a888', monitor: '#5b6b82',
};

function applyTheme() {
  const C = window.Chart;
  if (!C) return;
  C.defaults.color = INK.text2;
  C.defaults.font.family = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  C.defaults.font.size = 11.5;
  C.defaults.borderColor = INK.grid;
  C.defaults.plugins.legend.labels.boxWidth = 10;
  C.defaults.plugins.legend.labels.boxHeight = 10;
  C.defaults.plugins.tooltip.backgroundColor = '#0b1424';
  C.defaults.plugins.tooltip.borderColor = 'rgba(255,255,255,0.16)';
  C.defaults.plugins.tooltip.borderWidth = 1;
  C.defaults.plugins.tooltip.titleColor = INK.text;
  C.defaults.plugins.tooltip.bodyColor = INK.text;
  C.defaults.animation = false;
  C.defaults.maintainAspectRatio = false;
}

const registry = new Set();
export function destroyCharts() {
  registry.forEach((c) => { try { c.destroy(); } catch { /* ignore */ } });
  registry.clear();
}

function make(canvas, config) {
  if (!window.Chart || !canvas) {
    if (canvas && canvas.parentElement) canvas.parentElement.innerHTML = '<div class="chart-fallback">Chart library unavailable (offline). Values are listed in the tables on this page.</div>';
    return null;
  }
  const chart = new window.Chart(canvas.getContext('2d'), config);
  registry.add(chart);
  return chart;
}

const axis = (title, extra = {}) => ({
  grid: { color: INK.grid, drawTicks: false },
  border: { color: INK.axis },
  ticks: { color: INK.text2, padding: 6, maxRotation: 0, autoSkip: true, maxTicksLimit: 8 },
  title: title ? { display: true, text: title, color: INK.text2 } : { display: false },
  ...extra,
});

const shortTs = (s) => (s ? s.slice(5, 10) + (s.slice(11, 16) !== '00:00' ? ' ' + s.slice(11, 16) : '') : '');

// Night flow with baseline band (median ± 2σ). Generated history drawn with hollow markers.
export function nightFlowChart(canvas, series, baseline) {
  const labels = series.map((p) => shortTs(p.ts));
  const lo = baseline?.nf_band?.[0];
  const hi = baseline?.nf_band?.[1];
  const ds = [
    { label: 'Baseline band (median ± 2σ)', data: series.map(() => hi), borderWidth: 0, pointRadius: 0, backgroundColor: INK.band, fill: '+1', order: 3 },
    { label: '_lo', data: series.map(() => lo), borderWidth: 0, pointRadius: 0, fill: false, order: 3 },
    { label: 'Baseline median', data: series.map(() => baseline?.nf_median), borderColor: INK.text2, borderDash: [4, 4], borderWidth: 1, pointRadius: 0, order: 2 },
    {
      label: 'Night flow (kL/h)', data: series.map((p) => p.night_flow), borderColor: SERIES[0], borderWidth: 2, tension: 0.2, order: 1,
      pointRadius: series.map((p) => (p.origin === 'generated' ? 2 : 4)),
      pointBackgroundColor: series.map((p) => (p.origin === 'generated' ? 'transparent' : SERIES[0])),
      pointBorderColor: SERIES[0],
    },
  ];
  return make(canvas, {
    type: 'line', data: { labels, datasets: ds },
    options: {
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { labels: { filter: (i) => !i.text.startsWith('_') } },
        tooltip: { filter: (i) => !i.dataset.label.startsWith('_'), callbacks: { afterTitle: (items) => { const p = series[items[0].dataIndex]; return p ? `${p.origin}${p.flags && p.flags.join ? ' · ' + p.flags.join('|') : ''}` : ''; } } },
      },
      scales: { x: axis(''), y: axis('kL/h') },
    },
  });
}

export function flowBalanceChart(canvas, series) {
  return make(canvas, {
    type: 'line',
    data: {
      labels: series.map((p) => shortTs(p.ts)),
      datasets: [
        { label: 'Inflow (kL/day)', data: series.map((p) => p.inflow), borderColor: SERIES[0], borderWidth: 2, pointRadius: 2, tension: 0.2 },
        { label: 'Metered consumption (kL/day)', data: series.map((p) => p.consumption), borderColor: SERIES[1], borderWidth: 2, pointRadius: 2, tension: 0.2 },
      ],
    },
    options: { interaction: { mode: 'index', intersect: false }, scales: { x: axis(''), y: axis('kL/day') } },
  });
}

export function lossChart(canvas, series, medianLoss) {
  return make(canvas, {
    type: 'bar',
    data: {
      labels: series.map((p) => shortTs(p.ts)),
      datasets: [
        { label: 'Apparent loss = inflow − metered (kL/day)', data: series.map((p) => p.loss), borderRadius: 4, borderSkipped: false, maxBarThickness: 16,
          backgroundColor: series.map((p) => (p.loss !== null && p.loss < 0 ? '#6b8fb8' : (p.origin === 'generated' ? 'rgba(51,140,237,0.45)' : SERIES[0]))) },
        { type: 'line', label: 'Baseline median loss', data: series.map(() => medianLoss), borderColor: INK.text2, borderDash: [4, 4], borderWidth: 1, pointRadius: 0 },
      ],
    },
    options: { interaction: { mode: 'index', intersect: false }, scales: { x: axis(''), y: axis('kL/day') } },
  });
}

export function priorityBars(canvas, rows) {
  return make(canvas, {
    type: 'bar',
    data: {
      labels: rows.map((r) => r.dma_id),
      datasets: [{ label: 'Priority (0–100)', data: rows.map((r) => r.priority_score), backgroundColor: rows.map((r) => LANE_COLORS[r.lane] || '#5b6b82'), borderRadius: 4, maxBarThickness: 18 }],
    },
    options: {
      indexAxis: 'y',
      plugins: { legend: { display: false }, tooltip: { callbacks: { afterLabel: (c) => { const r = rows[c.dataIndex]; return `lane: ${r.lane} · confidence ${(r.confidence * 100).toFixed(0)}%${r.review_required ? ' · review required' : ''}`; } } } },
      scales: { x: axis('priority', { min: 0, max: 100 }), y: axis('', { grid: { display: false } }) },
    },
  });
}

export function riskMatrix(canvas, rows) {
  const labelPlugin = {
    id: 'pointLabels',
    afterDatasetsDraw(chart) {
      const { ctx } = chart;
      ctx.save();
      ctx.font = '600 11px system-ui, sans-serif';
      ctx.fillStyle = INK.text;
      chart.getDatasetMeta(0).data.forEach((pt, i) => { ctx.fillText(rows[i].dma_id.replace('DMA-', ''), pt.x + 8, pt.y - 6); });
      ctx.restore();
    },
  };
  return make(canvas, {
    type: 'scatter',
    data: { datasets: [{ label: 'DMA', data: rows.map((r) => ({ x: r.physical_loss_probability ?? 0, y: r.impact_score ?? 0 })), pointRadius: 7, pointHoverRadius: 9,
      backgroundColor: rows.map((r) => LANE_COLORS[r.lane] || '#5b6b82'), borderColor: '#0a111d', borderWidth: 2 }] },
    options: {
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => { const r = rows[c.dataIndex]; return `${r.dma_id}: p(loss) ${((r.physical_loss_probability ?? 0) * 100).toFixed(0)}%, impact ${(r.impact_score ?? 0).toFixed(2)}, ${r.lane}`; } } } },
      scales: { x: axis('Fused physical-loss probability', { min: 0, max: 1 }), y: axis('Impact score', { min: 0, max: 1 }) },
    },
    plugins: [labelPlugin],
  });
}

export function waterfallChart(canvas, steps) {
  return make(canvas, {
    type: 'bar',
    data: {
      labels: steps.map((s) => (s.role === 'prior' ? 'Prior' : s.role.charAt(0).toUpperCase() + s.role.slice(1))),
      datasets: [{ label: 'Δ log-odds', data: steps.map((s) => s.value), backgroundColor: steps.map((s) => (s.role === 'prior' ? '#5b6b82' : s.value >= 0 ? SERIES[0] : STATUS.critical)), borderRadius: 4, maxBarThickness: 20 }],
    },
    options: { indexAxis: 'y', plugins: { legend: { display: false } }, scales: { x: axis('log-odds'), y: axis('', { grid: { display: false } }) } },
  });
}

export function groupedBars(canvas, labels, a, b, labelA, labelB, yTitle) {
  return make(canvas, {
    type: 'bar',
    data: { labels, datasets: [
      { label: labelA, data: a, backgroundColor: SERIES[0], borderRadius: 4, maxBarThickness: 18 },
      { label: labelB, data: b, backgroundColor: SERIES[1], borderRadius: 4, maxBarThickness: 18 },
    ] },
    options: { interaction: { mode: 'index', intersect: false }, scales: { x: axis(''), y: axis(yTitle, { beginAtZero: true }) } },
  });
}

export function singleBars(canvas, labels, values, label, yTitle, colors) {
  return make(canvas, {
    type: 'bar',
    data: { labels, datasets: [{ label, data: values, backgroundColor: colors || SERIES[0], borderRadius: 4, maxBarThickness: 22 }] },
    options: { plugins: { legend: { display: false } }, scales: { x: axis(''), y: axis(yTitle, { beginAtZero: true }) } },
  });
}

export function cusumChart(canvas, path, h) {
  return make(canvas, {
    type: 'line',
    data: { labels: path.map((p) => shortTs(p.ts)), datasets: [
      { label: 'CUSUM statistic S', data: path.map((p) => p.s), borderColor: SERIES[0], borderWidth: 2, pointRadius: 3 },
      { label: `Alarm threshold h=${h}`, data: path.map(() => h), borderColor: STATUS.critical, borderDash: [5, 4], borderWidth: 1, pointRadius: 0 },
    ] },
    options: { interaction: { mode: 'index', intersect: false }, scales: { x: axis(''), y: axis('S', { beginAtZero: true }) } },
  });
}
