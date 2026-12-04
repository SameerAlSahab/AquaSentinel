// Intelligence views: DMA Monitoring, Leak Detection, NRW Analytics, Pressure Monitoring,
// Citizen Complaint Intelligence, Duplicate Detection, AI Explanation Panel.
import {
  api, esc, $, $$, fmt, kpi, table, laneBadge, confBadge, feedBadge, statusBadge, evidenceList, caveatList,
  renderExplanation, meter, errorText,
} from '../ui.js';
import { nightFlowChart, flowBalanceChart, lossChart, cusumChart, groupedBars } from '../charts.js';
import { pageHead, bindExplain, renderWaterfalls } from './command.js';

const PATTERN_BADGE = {
  physical_leak: 'critical', leak_and_surge: 'serious', billing_artifact: 'info', demand_surge: 'warning',
  watch: 'neutral', normal: 'good', insufficient: 'neutral',
};
export const patternBadge = (p, label) => `<span class="badge ${PATTERN_BADGE[p] || 'neutral'}">${esc(label || p || '—')}</span>`;

function strip(timeline) {
  if (!timeline || !timeline.length) return '<span class="dim small">—</span>';
  return `<div class="strip">${timeline.map((t) => `<span class="cell" data-p="${esc(t.pattern)}" title="${esc(t.ts)}: ${esc(t.pattern)} (rule physical ${fmt.num(t.physical, 2)})"></span>`).join('')}</div>`;
}
const STRIP_LEGEND = `<div class="legend"><span><i style="background:var(--critical)"></i>physical loss</span><span><i style="background:var(--serious)"></i>surge + loss</span><span><i style="background:#6b8fb8"></i>billing artifact</span><span><i style="background:var(--warning)"></i>demand surge</span><span><i style="background:#00a888"></i>watch</span><span><i style="background:#26344a"></i>normal</span></div>`;

// ------------------------------------------------------------------- DMA Monitoring
export async function dmas(el, param) {
  if (param) return dmaDetail(el, param);
  const d = await api.get('/api/v1/dmas');
  el.innerHTML = `
    ${pageHead('DMA Monitoring', `${d.items.length} district metering areas · deviations are measured against each DMA's own 28-day baseline`)}
    <div class="card flush">${table([
    { label: '#', render: (r) => `<b>${r.rank ?? '—'}</b>` },
    { label: 'DMA', render: (r) => `<a href="#/dmas/${esc(r.dma_id)}"><span class="tag">${esc(r.dma_id)}</span></a><div class="tiny dim">${esc(r.name)}</div>` },
    { label: 'Population', align: 'right', render: (r) => fmt.int(r.population_est) },
    { label: 'Pattern', render: (r) => patternBadge(r.pattern, r.pattern_label) },
    { label: 'Night flow', align: 'right', render: (r) => `${fmt.num(r.current?.night_flow_kl_h, 1)} <span class="dim tiny">kL/h</span><div class="tiny ${Math.abs(r.features?.nf_pct || 0) > 0.08 ? 'hl' : 'dim'}">${fmt.spct(r.features?.nf_pct)} vs base</div>` },
    { label: 'Apparent loss', align: 'right', render: (r) => `${fmt.num(r.current?.apparent_loss_kl, 1)} <span class="dim tiny">kL/d</span><div class="tiny dim">base ${fmt.num(r.baseline?.loss_median, 1)}</div>` },
    { label: 'Latest obs.', render: (r) => `<span class="mono small">${fmt.short(r.current?.ts)}</span><div class="tiny dim">${esc(r.current?.origin || '')} · ${esc((r.current?.effective_flags || []).join('|'))}</div>` },
    { label: 'Baseline', render: (r) => `<span class="small">${r.baseline?.n_rows ?? '—'} d</span><div class="tiny dim">${r.baseline?.n_generated ?? '—'} generated</div>` },
    { label: 'Pressure feed', render: (r) => feedBadge(r.feed?.status) },
    { label: 'Reports 24h', align: 'right', render: (r) => r.reports_24h ?? 0 },
    { label: 'Lane', render: (r) => laneBadge(r.lane) },
    { label: 'Confidence', render: (r) => confBadge(r.confidence, r.confidence_band) },
  ], d.items, { rowAttrs: (r) => `class="clickable" data-go="${esc(r.dma_id)}"` })}</div>`;
  $$('[data-go]', el).forEach((tr) => tr.addEventListener('click', () => { location.hash = `#/dmas/${tr.dataset.go}`; }));
}

async function dmaDetail(el, id) {
  const d = await api.get(`/api/v1/dmas/${encodeURIComponent(id)}`);
  const t = d.temporal || {};
  const h = d.hydraulic || {};
  const r = d.reports || {};
  const q = d.queue_item || {};
  const cur = t.current || {};
  const base = t.baseline || {};
  const series = t.series || [];
  el.innerHTML = `
    ${pageHead(`${d.dma.dma_id} · ${d.dma.name}`, `Zone ${esc(d.dma.zone_code)} · population ≈ ${fmt.int(d.dma.population_est)} · pipe ≈ ${fmt.num(d.dma.pipe_km_est, 1)} km · boundary ${esc(d.boundary?.origin || 'n/a')}`,
    `<a class="btn" href="#/dmas">← All DMAs</a><button class="btn primary" data-explain="${esc(id)}">Explain ranking</button>${q.case_id ? `<a class="btn" href="#/cases/${esc(q.case_id)}">${esc(q.case_id)}</a>` : ''}`)}
    <div class="flex wrap" style="margin-bottom:12px">${laneBadge(q.lane, q.lane_label)} ${confBadge(q.confidence, q.confidence_band)} ${patternBadge(t.pattern, t.pattern_label)} ${feedBadge(h.feed?.status)}
      <span class="small dim">rank #${q.rank ?? '—'} · priority ${fmt.num(q.priority_score, 1)}</span></div>
    <div class="grid g6">
      ${kpi('Night flow', `${fmt.num(cur.night_flow_kl_h, 1)}<span class="small dim"> kL/h</span>`, `${fmt.spct(t.features?.nf_pct)} · z ${fmt.num(t.features?.nf_z, 1)}`)}
      ${kpi('Apparent loss', `${fmt.num(cur.apparent_loss_kl, 1)}<span class="small dim"> kL/d</span>`, `baseline ${fmt.num(base.loss_median, 1)} · z ${fmt.num(t.features?.loss_z, 1)}`)}
      ${kpi('Inflow', `${fmt.num(cur.inflow_kl, 0)}<span class="small dim"> kL/d</span>`, `${fmt.spct(t.features?.inflow_pct)} vs baseline`)}
      ${kpi('Metered', `${fmt.num(cur.metered_consumption_kl, 0)}<span class="small dim"> kL/d</span>`, `${fmt.spct(t.features?.cons_pct)} vs baseline`)}
      ${kpi('NRW band', t.nrw_band_kl_day ? `${t.nrw_band_kl_day[0]}–${t.nrw_band_kl_day[1]}` : '—', 'excess kL/day (estimated)')}
      ${kpi('Temporal reliability', fmt.num(t.reliability, 2), `${base.n_rows ?? '—'}-day baseline, ${base.n_generated ?? '—'} generated`)}
    </div>
    <div class="small dim" style="margin:8px 0 2px">Latest observation <span class="mono">${esc(cur.ts || '—')}</span> (${esc(cur.origin || '')}) · effective flags <b>${esc((cur.effective_flags || []).join('|'))}</b>${(cur.overlays || []).length ? ` · overlay applied at ${esc(cur.overlays.map((o) => o.applies_at).join(', '))} (values retained)` : ''}</div>
    <div class="grid g3" style="margin-top:12px">
      <div class="card"><h3>Night flow vs baseline band</h3><div class="chart-box"><canvas id="c-nf"></canvas></div><div class="tiny dim">Hollow markers = generated history (origin=generated); filled = observed / scenario rows.</div></div>
      <div class="card"><h3>Inflow vs metered consumption</h3><div class="chart-box"><canvas id="c-bal"></canvas></div></div>
      <div class="card"><h3>Apparent loss</h3><div class="chart-box"><canvas id="c-loss"></canvas></div><div class="tiny dim">Negative bars (slate) = billing-batch signature, not leakage.</div></div>
    </div>
    <div class="grid g3" style="margin-top:14px">
      <div class="card"><h3>Temporal / NRW role</h3>${evidenceList(t.evidence)}<div class="sep"></div>${caveatList(t.caveats)}
        <div class="sep"></div><div class="small">Last 14 days ${strip(t.timeline)}</div>${STRIP_LEGEND}</div>
      <div class="card"><h3>Hydraulic role</h3>
        <div class="kv"><span class="k">Feed</span><span>${feedBadge(h.feed?.status)} ${esc(h.feed?.note || '')}</span>
        <span class="k">Last live</span><span class="mono small">${esc(h.feed?.last_live_at || 'not supplied')}</span>
        <span class="k">Score / reliability</span><span>${fmt.num(h.hydraulic_score, 2)} / ${fmt.num(h.reliability, 2)}</span></div>
        <div class="sep"></div>${evidenceList(h.evidence)}<div class="sep"></div>${caveatList(h.caveats)}</div>
      <div class="card"><h3>Citizen-report role</h3>
        <div class="kv"><span class="k">Reports 6h / 24h</span><span>${r.raw_6h ?? 0} / ${r.raw_24h ?? 0}</span>
        <span class="k">Unique incidents</span><span>${r.unique_incidents_24h ?? 0} (dup ratio ${fmt.pct(r.dup_ratio)})</span>
        <span class="k">Score / reliability</span><span>${fmt.num(r.report_score, 2)} / ${fmt.num(r.reliability, 2)}</span></div>
        <div class="sep"></div>${evidenceList(r.evidence)}<div class="sep"></div>${caveatList(r.caveats)}</div>
    </div>
    <div class="grid g2" style="margin-top:14px">
      <div class="card flush"><h3>Work orders</h3>${table([
    { label: 'WO', render: (w) => `<span class="tag">${esc(w.wo_id)}</span>` }, { label: 'Type', key: 'type' },
    { label: 'Status', render: (w) => statusBadge(w.status) }, { label: 'Opened', render: (w) => `<span class="mono small">${fmt.short(w.opened_at)}</span>` },
    { label: 'SLA h', align: 'right', key: 'sla_hours_remaining' }, { label: 'Assignee role', render: (w) => esc(w.assignee_role || '— (unassigned)') },
    { label: 'Resolution', render: (w) => esc(w.resolution_code || '') },
  ], d.work_orders, { empty: 'No work orders' })}</div>
      <div class="card flush"><h3>Critical sites & recent reports</h3>${table([
    { label: 'Site', render: (s) => `${esc(s.name)}<div class="tiny dim">${esc(s.site_type)}</div>` }, { label: 'ID', render: (s) => `<span class="tag">${esc(s.site_id)}</span>` },
  ], d.sites, { empty: 'No critical sites' })}
        ${table([{ label: 'Report', render: (x) => `<span class="tag">${esc(x.report_id)}</span>` }, { label: 'Text', render: (x) => `<span class="bn small">${esc(x.text)}</span>` }, { label: 'Dup', render: (x) => esc(x.dup_status || '') }], d.report_list, { empty: 'No reports mapped to this DMA' })}</div>
    </div>`;
  if (series.length) {
    nightFlowChart($('#c-nf', el), series, base);
    flowBalanceChart($('#c-bal', el), series);
    lossChart($('#c-loss', el), series, base.loss_median);
  }
  bindExplain(el);
}

// ------------------------------------------------------------------- Leak Detection
export async function leaks(el) {
  const d = await api.get('/api/v1/temporal');
  const items = (d.items || []).slice().sort((a, b) => b.physical_score - a.physical_score);
  const mc = d.model_card || {};
  el.innerHTML = `
    ${pageHead('Leak Detection – Temporal / NRW role', `Robust baseline (median + MAD) · night-flow & loss-balance z-scores · CUSUM drift · RandomForest pattern classifier (${esc(mc.version || '')}, ${mc.available ? 'available' : 'unavailable – rule fallback'})`,
    '<button class="btn" id="btn-validate">Run offline validation</button>')}
    <div class="card flush">${table([
    { label: 'DMA', render: (t) => `<a href="#/dmas/${esc(t.dma_id)}"><span class="tag">${esc(t.dma_id)}</span></a>` },
    { label: 'Pattern', render: (t) => patternBadge(t.pattern, t.pattern_label) },
    { label: 'Physical score', render: (t) => `<b>${fmt.num(t.physical_score, 2)}</b>${meter(t.physical_score)}<div class="tiny dim">rule ${fmt.num(t.rule_physical, 2)}</div>` },
    { label: 'Night flow Δ / z', align: 'right', render: (t) => `${fmt.spct(t.features?.nf_pct)}<div class="tiny dim">z ${fmt.num(t.features?.nf_z, 1)}</div>` },
    { label: 'Loss Δ share / z', align: 'right', render: (t) => `${fmt.spct(t.features?.loss_share)}<div class="tiny dim">z ${fmt.num(t.features?.loss_z, 1)}</div>` },
    { label: 'Consumption Δ', align: 'right', render: (t) => fmt.spct(t.features?.cons_pct) },
    { label: 'CUSUM', render: (t) => (t.cusum ? `${t.cusum.alarm ? '<span class="badge critical">alarm</span>' : '<span class="badge outline">ok</span>'} <span class="mono small">S=${t.cusum.stat}</span><div class="tiny dim">${t.cusum.onset ? 'since ' + fmt.short(t.cusum.onset) : ''}${t.cusum.recovering ? ' recovering' : ''}</div>` : '—') },
    { label: 'ML classifier', render: (t) => (t.model_probs ? `<span class="small">${esc(t.model_primary || '')}</span><div class="tiny ${t.model_agrees === false ? 'hl' : 'dim'}">${t.model_agrees === false ? '⚠ disagrees with rules' : 'agrees with rules'}</div>` : '<span class="dim small">fallback</span>') },
    { label: 'Last 14 days', render: (t) => strip(t.timeline) },
    { label: 'Reliability', align: 'right', render: (t) => fmt.num(t.reliability, 2) },
  ], items, { rowAttrs: (t) => `class="clickable" data-sel="${esc(t.dma_id)}"` })}</div>
    ${STRIP_LEGEND}
    <div class="grid g2" style="margin-top:14px">
      <div class="card"><h3>CUSUM drift – <span id="cusum-dma"></span></h3><div class="chart-box"><canvas id="c-cusum"></canvas></div></div>
      <div class="card"><h3>Night flow vs band – <span id="nf-dma"></span></h3><div class="chart-box"><canvas id="c-nf2"></canvas></div></div>
    </div>
    <div class="grid g2" style="margin-top:14px">
      <div class="card"><h3>Model card</h3><div class="kv">
        <span class="k">Algorithm</span><span>${esc(mc.algorithm || '')}</span>
        <span class="k">Training data</span><span>${esc(mc.training_data || '')}</span>
        <span class="k">Synthetic hold-out acc.</span><span>${fmt.pct(mc.synthetic_holdout_accuracy, 1)}</span>
        <span class="k">Classes</span><span>${esc((mc.classes || []).join(', '))}</span>
        <span class="k">Features</span><span class="small">${esc((mc.features || []).join(', '))}</span></div></div>
      <div class="card" id="validation"><h3>Offline validation (ground_truth_tag – evaluation only)</h3><div class="dim small">Press "Run offline validation". Tags are never used for ranking.</div></div>
    </div>`;
  let charts = [];
  const select = (id) => {
    const t = items.find((x) => x.dma_id === id) || items[0];
    if (!t) return;
    charts.forEach((c) => c && c.destroy());
    $('#cusum-dma', el).textContent = t.dma_id;
    $('#nf-dma', el).textContent = t.dma_id;
    $$('[data-sel]', el).forEach((tr) => tr.classList.toggle('selected', tr.dataset.sel === t.dma_id));
    charts = [
      t.cusum ? cusumChart($('#c-cusum', el), t.cusum.path, t.cusum.h) : null,
      (t.series || []).length ? nightFlowChart($('#c-nf2', el), t.series, t.baseline) : null,
    ];
  };
  $$('[data-sel]', el).forEach((tr) => tr.addEventListener('click', () => select(tr.dataset.sel)));
  select(items[0]?.dma_id);
  $('#btn-validate', el).addEventListener('click', async () => {
    const box = $('#validation', el);
    box.innerHTML = '<h3>Offline validation</h3><div class="loading">Running…</div>';
    try {
      const v = await api.get('/api/v1/validation');
      box.innerHTML = `<h3>Offline validation (ground_truth_tag – evaluation only)</h3>
        <div class="flex wrap" style="margin-bottom:8px"><span class="badge info">rule accuracy ${fmt.pct(v.rule_accuracy)}</span><span class="badge info">model accuracy ${fmt.pct(v.model_accuracy)}</span><span class="badge outline">${v.tagged_rows_in_scope} tagged rows</span></div>
        ${table([{ label: 'DMA', key: 'dma_id' }, { label: 'ts', render: (r) => `<span class="mono small">${fmt.short(r.ts)}</span>` }, { label: 'Tag', key: 'ground_truth_tag' },
    { label: 'Rule', render: (r) => `${esc(r.rule_pattern)} ${r.rule_correct ? '✓' : '✗'}` }, { label: 'Model', render: (r) => `${esc(r.model_pattern || '—')} ${r.model_correct === null ? '' : r.model_correct ? '✓' : '✗'}` }], v.rows)}
        <div class="sep"></div>${(v.limitations || []).map((l) => `<div class="small dim">• ${esc(l)}</div>`).join('')}`;
    } catch (err) { box.innerHTML = `<h3>Offline validation</h3><div class="caveat">${esc(errorText(err))}</div>`; }
  });
}

// ------------------------------------------------------------------- NRW Analytics
export async function nrw(el) {
  const d = await api.get('/api/v1/nrw');
  const items = d.items || [];
  const CLS = { physical_loss_suspected: ['critical', 'Suspected physical loss'], billing_artifact: ['info', 'Billing artifact'], demand_surge: ['warning', 'Demand surge'], normal_or_watch: ['good', 'Normal / watch'] };
  el.innerHTML = `
    ${pageHead('NRW Analytics', 'Apparent loss = inflow − metered consumption. A billing batch raises metered only (loss goes negative = artifact); a demand surge raises both (loss stable); a leak raises inflow and night flow (loss widens).')}
    <div class="grid g4">
      ${kpi('Suspected excess NRW', `${fmt.num(d.total_excess_kl_day, 0)}<span class="small dim"> kL/day</span>`, 'sum of band mid-points', 'critical')}
      ${kpi('Physical-loss DMAs', items.filter((i) => i.classification === 'physical_loss_suspected').length, 'needs verification')}
      ${kpi('Billing artifacts', items.filter((i) => i.classification === 'billing_artifact').length, 'desk review – not leakage')}
      ${kpi('Demand surges', items.filter((i) => i.classification === 'demand_surge').length, 'not counted as loss')}
    </div>
    <div class="card flush" style="margin-top:14px">${table([
    { label: 'DMA', render: (i) => `<span class="tag">${esc(i.dma_id)}</span><div class="tiny dim">${esc(i.name)}</div>` },
    { label: 'Classification', render: (i) => { const [c, l] = CLS[i.classification] || ['neutral', i.classification]; return `<span class="badge ${c}">${esc(l)}</span>`; } },
    { label: 'Apparent loss now', align: 'right', render: (i) => `${fmt.num(i.apparent_loss_kl, 1)} kL/d` },
    { label: 'Baseline loss', align: 'right', render: (i) => `${fmt.num(i.loss_median_kl, 1)} kL/d` },
    { label: 'Loss % of inflow', align: 'right', render: (i) => (i.nrw_pct_of_inflow === null ? '—' : `${fmt.num(i.nrw_pct_of_inflow, 1)}%`) },
    { label: 'Excess band', align: 'right', render: (i) => (i.nrw_band_kl_day ? `${i.nrw_band_kl_day[0]}–${i.nrw_band_kl_day[1]} kL/d` : '—') },
    { label: 'Latest', render: (i) => `<span class="mono small">${fmt.short(i.last_ts)}</span>` },
    { label: 'Reliability', align: 'right', render: (i) => fmt.num(i.reliability, 2) },
  ], items, { rowAttrs: (i) => `class="clickable" data-sel="${esc(i.dma_id)}"` })}</div>
    <div class="grid g2" style="margin-top:14px">
      <div class="card"><h3>Apparent loss – <span id="sel-a"></span></h3><div class="chart-box"><canvas id="c-l"></canvas></div></div>
      <div class="card"><h3>Inflow vs metered – <span id="sel-b"></span></h3><div class="chart-box"><canvas id="c-b"></canvas></div></div>
    </div>`;
  let charts = [];
  const select = (id) => {
    const i = items.find((x) => x.dma_id === id) || items[0];
    if (!i) return;
    charts.forEach((c) => c && c.destroy());
    $('#sel-a', el).textContent = i.dma_id;
    $('#sel-b', el).textContent = i.dma_id;
    $$('[data-sel]', el).forEach((tr) => tr.classList.toggle('selected', tr.dataset.sel === i.dma_id));
    charts = [lossChart($('#c-l', el), i.series || [], i.loss_median_kl), flowBalanceChart($('#c-b', el), i.series || [])];
  };
  $$('[data-sel]', el).forEach((tr) => tr.addEventListener('click', () => select(tr.dataset.sel)));
  const first = items.find((i) => i.classification !== 'normal_or_watch') || items[0];
  select(first?.dma_id);
}

// ------------------------------------------------------------------- Pressure Monitoring
export async function pressure(el) {
  const d = await api.get('/api/v1/pressure');
  const items = d.items || [];
  el.innerHTML = `
    ${pageHead('Pressure Monitoring – Hydraulic role', `Global ingest status <b>${esc(d.global_ingest_status)}</b> · stale / offline feeds put the DMA in degraded mode: evidence frozen at the last live reading, confidence lowered`)}
    <div class="grid g4">
      ${items.map((h) => `<div class="card" style="${h.degraded ? 'border-color:rgba(152,135,239,0.6)' : ''}">
        <div class="flex between"><span class="tag">${esc(h.dma_id)}</span>${feedBadge(h.feed?.status)}</div>
        <div class="small" style="margin-top:8px">${esc(h.feed?.note || '')}</div>
        <div class="kv small" style="margin-top:8px">
          <span class="k">Sensor(s)</span><span class="mono">${esc((h.feed?.sensor_ids || []).join(', ') || '—')}</span>
          <span class="k">Last live (UTC)</span><span class="mono">${esc(h.feed?.last_live_at || 'not supplied')}</span>
          <span class="k">Staleness</span><span>${h.feed?.staleness_min !== null && h.feed?.staleness_min !== undefined ? h.feed.staleness_min + ' min' : '—'}</span>
          <span class="k">Reliability</span><span>${fmt.num(h.reliability, 2)} ${meter(h.reliability, 'conf')}</span>
          <span class="k">Hydraulic score</span><span>${fmt.num(h.hydraulic_score, 2)}</span></div>
        ${h.degraded ? '<div class="badge degraded" style="margin-top:8px">◌ degraded mode – values frozen</div>' : ''}
      </div>`).join('')}
    </div>
    <div class="grid g2" style="margin-top:14px">
      <div class="card flush"><h3>Pressure events</h3>${table([
    { label: 'Event', render: (e) => `<span class="tag">${esc(e.event_id)}</span>` }, { label: 'DMA', key: 'dma_id' },
    { label: 'Severity', render: (e) => `<span class="badge ${e.severity === 'high' ? 'critical' : e.severity === 'medium' ? 'serious' : 'warning'}">${esc(e.severity)}</span>` },
    { label: 'kPa', align: 'right', key: 'pressure_kpa' }, { label: 'Start', render: (e) => `<span class="mono small">${fmt.short(e.ts_start)}</span>` },
    { label: 'End', render: (e) => `<span class="mono small">${e.ts_end ? fmt.short(e.ts_end) : 'ongoing'}</span>` }, { label: 'Sensor', key: 'sensor_id' },
  ], d.events || [])}</div>
      <div class="card flush"><h3>Work-order stress</h3>${table([
    { label: 'DMA', key: 'dma_id' }, { label: 'WO', render: (w) => `<span class="tag">${esc(w.wo_id)}</span>` }, { label: 'Type', key: 'type' },
    { label: 'Status', render: (w) => statusBadge(w.status) }, { label: 'Age d', align: 'right', key: 'age_days' }, { label: 'Stress', align: 'right', render: (w) => fmt.num(w.stress, 2) },
  ], items.flatMap((h) => (h.work_orders || []).map((w) => ({ ...w, dma_id: h.dma_id }))))}</div>
    </div>
    <div class="card" style="margin-top:14px"><h3>Hydraulic caveats</h3>${caveatList(items.flatMap((h) => h.caveats.map((c) => `${h.dma_id}: ${c}`)))}</div>`;
}

// ------------------------------------------------------------------- Citizen complaints
export async function reports(el) {
  const d = await api.get('/api/v1/reports');
  const st = d.stats || {};
  let mode = 'all';
  const byDma = Object.values(d.by_dma || {}).filter((x) => x.raw_24h || x.incidents_48h);
  el.innerHTML = `
    ${pageHead('Citizen Complaint Intelligence', 'Bangla / English / Banglish · normalisation → language check → concepts → category → landmark → DMA mapping → dedup. Report volume alone never proves a leak.')}
    <div class="grid g6">
      ${kpi('Reports', st.total ?? 0, 'in the 30-day window')}
      ${kpi('Unique incidents', st.unique_incidents ?? 0, 'after clustering', 'good')}
      ${kpi('Explicit duplicates', st.explicit_duplicates ?? 0, 'duplicate_of set')}
      ${kpi('Similarity duplicates', st.similarity_duplicates ?? 0, 'found by text/concept similarity', 'warning')}
      ${kpi('Language label fixes', st.language_label_mismatches ?? 0, 'e.g. Banglish labelled en')}
      ${kpi('Needs review', st.unresolved_or_ambiguous ?? 0, 'ambiguous / unmapped location', 'critical')}
    </div>
    <div class="grid g3" style="margin-top:14px">
      <div class="card span2"><h3>Report volume by DMA (24 h): raw vs unique</h3><div class="chart-box"><canvas id="c-vol"></canvas></div></div>
      <div class="card"><h3>Volume analysis</h3>${table([
    { label: 'DMA', key: 'dma_id' }, { label: '6h', align: 'right', key: 'raw_6h' }, { label: '24h', align: 'right', key: 'raw_24h' },
    { label: 'Unique', align: 'right', key: 'unique_incidents_24h' }, { label: 'p-value', align: 'right', render: (x) => (x.p_value < 0.001 ? '<0.001' : fmt.num(x.p_value, 3)) },
    { label: 'Flood', render: (x) => (x.flood ? '<span class="badge warning">flood</span>' : '') },
  ], byDma, { empty: 'No recent reports' })}<div class="tiny dim">Background expectation 0.5 reports/day per 45k population (assumption, see DATA_NOTE).</div></div>
    </div>
    <div class="toolbar" style="margin-top:14px"><div class="seg" id="r-mode"><button data-m="all" class="on">All reports</button><button data-m="review">Review queue</button></div></div>
    <div class="card flush" id="r-table"></div>`;
  const draw = () => {
    const rows = mode === 'review' ? d.review_queue : d.reports;
    $('#r-table', el).innerHTML = table([
      { label: 'Time (UTC)', render: (x) => `<span class="mono small">${fmt.short(x.ts)}</span>` },
      { label: 'Report', render: (x) => `<span class="tag">${esc(x.report_id)}</span><div class="tiny dim">${esc(x.channel)}</div>` },
      { label: 'Text', render: (x) => `<div class="report-text bn" lang="bn">${esc(x.text)}</div><div class="tiny dim mono">${esc(x.normalized)}</div>` },
      { label: 'Language', render: (x) => `${esc(x.language_provided)} → <b>${esc(x.language_detected)}</b>${x.language_label_ok ? '' : ' <span class="badge warning">label fixed</span>'}` },
      { label: 'Category', render: (x) => `<span class="small">${esc(x.category_label)}</span><div>${(x.concepts || []).map((c) => `<span class="chip">${esc(c)}</span>`).join('')}</div>${(x.notes || []).map((n) => `<div class="tiny dim">${esc(n)}</div>`).join('')}` },
      { label: 'Landmark → DMA', render: (x) => `<span class="small">${esc((x.landmarks || []).join(', ') || x.landmark_field || '—')}</span><div>${x.dma_id ? `<span class="tag">${esc(x.dma_id)}</span>` : '<span class="badge critical">unmapped</span>'} <span class="tiny dim">${esc(x.dma_method)} ${fmt.num(x.dma_confidence, 2)}</span></div>${(x.mapping_flags || []).map((f) => `<div class="tiny hl">⚠ ${esc(f)}</div>`).join('')}` },
      { label: 'Duplicate status', render: (x) => `${x.dup_status === 'primary' ? '<span class="badge good">primary</span>' : x.dup_status === 'explicit_duplicate' ? '<span class="badge info">explicit dup</span>' : '<span class="badge warning">similar dup</span>'}<div class="tiny dim">${esc(x.incident_id || '')}${x.dup_link ? ' → ' + esc(x.dup_link.of) + (x.dup_link.score !== undefined ? ` (${fmt.num(x.dup_link.score, 2)})` : '') : ''}</div>` },
    ], rows, { empty: 'Nothing to review' });
  };
  $$('#r-mode button', el).forEach((b) => b.addEventListener('click', () => {
    mode = b.dataset.m;
    $$('#r-mode button', el).forEach((x) => x.classList.toggle('on', x === b));
    draw();
  }));
  draw();
  groupedBars($('#c-vol', el), byDma.map((x) => x.dma_id), byDma.map((x) => x.raw_24h), byDma.map((x) => x.unique_incidents_24h), 'Raw reports', 'Unique incidents', 'reports');
}

// ------------------------------------------------------------------- Duplicate detection
export async function duplicates(el) {
  const d = await api.get('/api/v1/reports/incidents');
  const incs = d.incidents || [];
  el.innerHTML = `
    ${pageHead('Duplicate Complaint Detection', 'Union-find clustering: explicit duplicate_of links + TF-IDF character n-gram cosine + cross-lingual concept Jaccard + same landmark, within the same DMA and a 3-hour window. Wording groups collapse near-identical reposts.')}
    <div class="grid g4" style="margin-bottom:14px">
      ${kpi('Incidents', incs.length, 'clusters')}
      ${kpi('Reports clustered', incs.reduce((a, i) => a + i.n_reports, 0), 'total')}
      ${kpi('Explicit links', incs.reduce((a, i) => a + i.explicit_duplicates, 0), 'from duplicate_of')}
      ${kpi('Similarity links', incs.reduce((a, i) => a + i.similarity_duplicates, 0), 'found by the model', 'warning')}
    </div>
    ${incs.map((i) => {
    const members = Object.fromEntries((i.members || []).map((m) => [m.report_id, m]));
    return `<div class="cluster">
        <div class="cluster-head"><b>${esc(i.incident_id)}</b><span class="tag">${esc(i.dma_id || 'unmapped')}</span>
          <span class="badge ${i.n_reports > 1 ? 'warning' : 'outline'}">${i.n_reports} report(s)</span>
          <span class="badge outline">${i.distinct_wordings} distinct wording(s)</span>
          <span class="small">${esc(i.category_label)} · ${esc(i.landmark || 'no landmark')}</span>
          <span class="small dim">${fmt.short(i.first_ts)} → ${fmt.short(i.last_ts)} (${i.duration_min} min)</span>
          <span class="small dim">channels: ${Object.entries(i.channels).map(([k, v]) => `${esc(k)}×${v}`).join(', ')}</span>
          <span class="small">effective independent reports <b>${fmt.num(i.effective_independent_reports, 1)}</b> · strength ${fmt.num(i.strength, 2)}</span></div>
        <div class="cluster-body">
          ${(i.wording_groups || []).map((g) => `<div class="wording">${g.map((rid) => {
      const m = members[rid] || {};
      return `<div class="flex wrap small" style="padding:3px 0"><span class="tag">${esc(rid)}</span><span class="bn">${esc(m.text || '')}</span>
              <span class="chip">${esc(m.channel || '')}</span><span class="chip">${esc(m.language_detected || '')}</span>
              ${m.dup_status === 'primary' ? '<span class="badge good">primary</span>' : m.dup_status === 'explicit_duplicate' ? `<span class="badge info">explicit → ${esc(m.dup_link?.of)}</span>` : `<span class="badge warning">${esc(m.dup_link?.method || 'similar')} → ${esc(m.dup_link?.of)} (${fmt.num(m.dup_link?.score, 2)})</span>`}</div>`;
    }).join('')}</div>`).join('')}
        </div></div>`;
  }).join('') || '<div class="empty">No reports</div>'}`;
}

// ------------------------------------------------------------------- AI Explanation Panel
export async function explain(el, param) {
  const q = await api.get('/api/v1/queue');
  const items = q.items || [];
  const id = param || items[0]?.dma_id;
  el.innerHTML = `
    ${pageHead('AI Explanation Panel', 'Every recommendation is decomposed into role signals, fusion contributions, fired policies, evidence with sources, alternatives and the decisions left to humans. Text is template-bound to stored fields – no invented readings.')}
    <div class="toolbar"><label class="small dim">DMA</label><select class="input" id="ex-sel" style="max-width:360px">
      ${items.map((i) => `<option value="${esc(i.dma_id)}" ${i.dma_id === id ? 'selected' : ''}>#${i.rank} ${esc(i.dma_id)} – ${esc(i.headline)}</option>`).join('')}
    </select></div>
    <div id="ex-body"><div class="loading">Loading…</div></div>`;
  $('#ex-sel', el).addEventListener('change', (e) => { location.hash = `#/explain/${e.target.value}`; });
  if (!id) return;
  const data = await api.get(`/api/v1/explain/${encodeURIComponent(id)}`);
  $('#ex-body', el).innerHTML = renderExplanation(data, { full: true });
  renderWaterfalls(el);
}
