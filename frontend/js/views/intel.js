// INVESTIGATE: Areas, Leak signals, Water balance, Pressure, Complaints, Why this rank.
import {
  api, esc, $, $$, fmt, kpi, table, pageHead, tabs, groupBadge, patternBadge, confBadge, feedBadge,
  evidenceList, cautionList, renderWhy, meter, errorText, idTag, PROBLEM_TEXT, LANG_TEXT, CHANNEL_TEXT,
} from '../ui.js';
import { nightFlowChart, balanceChart, lossChart, driftChart, pairBars } from '../charts.js';
import { bindWhy, drawWaterfalls } from './command.js';

function strip(timeline) {
  if (!timeline || !timeline.length) return '<span class="dim small">—</span>';
  return `<div class="strip">${timeline.map((t) => `<span class="cell" data-p="${esc(t.pattern)}" title="${esc(t.ts)}: ${esc(t.pattern.replace(/_/g, ' '))}"></span>`).join('')}</div>`;
}
const STRIP_KEY = `<div class="legend">
  <span><i style="background:var(--red);border-color:var(--red)"></i>real leak</span>
  <span><i style="background:var(--fg)"></i>leak and demand surge</span>
  <span><i style="background:repeating-linear-gradient(135deg,var(--fg) 0 2px,transparent 2px 4px)"></i>billing artifact</span>
  <span><i style="background:var(--dim)"></i>demand surge</span>
  <span><i style="border-color:var(--fg)"></i>watch</span>
  <span><i style="background:var(--line-2)"></i>normal</span></div>`;

// ------------------------------------------------------------------ 04 Areas (DMAs)
export async function areas(el, param) {
  if (param) return areaDetail(el, param);
  const d = await api.get('/api/v1/dmas');
  el.innerHTML = `
    ${pageHead('Areas (DMAs)', 'All district metered areas. Each one is compared with its own normal over the last 28 days, never with other areas. Click a row to open the area.')}
    <div class="card flush">${table([
    { label: '#', render: (r) => r.rank ?? '—' },
    { label: 'Area', render: (r) => `${idTag(r.dma_id)}<div class="tiny muted">${esc(r.name)}</div>` },
    { label: 'People', align: 'right', render: (r) => fmt.int(r.population_est) },
    { label: 'Pattern', render: (r) => patternBadge(r.pattern, r.pattern_label) },
    { label: 'Night flow', align: 'right', render: (r) => `${fmt.num(r.current?.night_flow_kl_h, 1)} kL/h<div class="tiny muted">${fmt.spct(r.features?.nf_pct)} vs normal</div>` },
    { label: 'Unaccounted water', align: 'right', render: (r) => `${fmt.num(r.current?.apparent_loss_kl, 1)} kL/d<div class="tiny muted">normal ${fmt.num(r.baseline?.loss_median, 1)}</div>` },
    { label: 'Latest reading', render: (r) => `${fmt.short(r.current?.ts)}<div class="tiny muted">${esc(r.current?.origin || '')} · ${esc((r.current?.effective_flags || []).join('|'))}</div>` },
    { label: 'History', render: (r) => `${r.baseline?.n_rows ?? '—'} days<div class="tiny muted">${r.baseline?.n_generated ?? '—'} generated</div>` },
    { label: 'Pressure sensor', render: (r) => feedBadge(r.feed?.status) },
    { label: 'Complaints 24h', align: 'right', render: (r) => r.reports_24h ?? 0 },
    { label: 'Group', render: (r) => groupBadge(r.lane) },
    { label: 'Confidence', render: (r) => confBadge(r.confidence) },
  ], d.items, { rowAttrs: (r) => `class="clickable" data-go="${esc(r.dma_id)}"` })}</div>`;
  $$('[data-go]', el).forEach((tr) => tr.addEventListener('click', () => { location.hash = `#/areas/${tr.dataset.go}`; }));
}

async function areaDetail(el, id) {
  const d = await api.get(`/api/v1/dmas/${encodeURIComponent(id)}`);
  const t = d.temporal || {};
  const h = d.hydraulic || {};
  const r = d.reports || {};
  const q = d.queue_item || {};
  const cur = t.current || {};
  const base = t.baseline || {};
  const f = t.features || {};
  const series = t.series || [];
  el.innerHTML = `
    ${pageHead(`${d.dma.dma_id}: ${d.dma.name}`,
    `Zone ${esc(d.dma.zone_code)} / about ${fmt.int(d.dma.population_est)} people / about ${fmt.num(d.dma.pipe_km_est, 1)} km of pipe / boundary: ${d.boundary?.origin === 'generated' ? 'drawn by us' : 'supplied'}`,
    `<a class="btn" href="#/areas">All areas</a><button class="btn primary" data-why="${esc(id)}">Why this rank</button>${q.case_id ? `<a class="btn" href="#/cases/${esc(q.case_id)}">${esc(q.case_id)}</a>` : ''}`)}
    <div class="flex wrap" style="margin-bottom:12px">${groupBadge(q.lane)} ${confBadge(q.confidence)} ${patternBadge(t.pattern, t.pattern_label)} ${feedBadge(h.feed?.status)}
      <span class="small muted">rank #${q.rank ?? '—'} / priority ${fmt.num(q.priority_score, 1)}</span></div>
    <div class="grid g6">
      ${kpi('Night flow', `${fmt.num(cur.night_flow_kl_h, 1)} <small>kL/h</small>`, `${fmt.spct(f.nf_pct)} / z ${fmt.num(f.nf_z, 1)}`)}
      ${kpi('Unaccounted water', `${fmt.num(cur.apparent_loss_kl, 1)} <small>kL/d</small>`, `normal ${fmt.num(base.loss_median, 1)} / z ${fmt.num(f.loss_z, 1)}`)}
      ${kpi('Water in', `${fmt.num(cur.inflow_kl, 0)} <small>kL/d</small>`, `${fmt.spct(f.inflow_pct)} vs normal`)}
      ${kpi('Water billed', `${fmt.num(cur.metered_consumption_kl, 0)} <small>kL/d</small>`, `${fmt.spct(f.cons_pct)} vs normal`)}
      ${kpi('Extra loss estimate', t.nrw_band_kl_day ? `${t.nrw_band_kl_day[0]}-${t.nrw_band_kl_day[1]}` : '—', 'kL/day above normal')}
      ${kpi('Trust in flow data', fmt.num(t.reliability, 2), `${base.n_rows ?? '—'} days of history, ${base.n_generated ?? '—'} generated`)}
    </div>
    <div class="small muted" style="margin:10px 0 2px">Latest reading <span style="color:var(--fg)">${esc(cur.ts || '—')}</span> (${esc(cur.origin || '')}). Flags: ${esc((cur.effective_flags || []).join('|'))}${(cur.overlays || []).length ? `. Marked late at ${esc(cur.overlays.map((o) => o.applies_at).join(', '))} – the reading and its time are kept as they were.` : ''}</div>
    <div class="grid g3 mt">
      <div class="card"><h3>Night flow against normal</h3><div class="chart-box"><canvas id="c-nf"></canvas></div>
        <div class="chart-note">Hollow squares are generated history. Filled squares are real or scenario readings.</div></div>
      <div class="card"><h3>Water in against water billed</h3><div class="chart-box"><canvas id="c-bal"></canvas></div>
        <div class="chart-note">A leak opens a gap: more water goes in than is billed.</div></div>
      <div class="card"><h3>Unaccounted water</h3><div class="chart-box"><canvas id="c-loss"></canvas></div>
        <div class="chart-note">Outlined bars are negative: that is what a billing batch looks like, not a leak.</div></div>
    </div>
    <div class="grid g3 mt">
      <div class="card"><h3>Flow trend</h3>${evidenceList(t.evidence)}<div class="sep"></div>${cautionList(t.caveats)}
        <div class="sep"></div><div class="small muted" style="margin-bottom:6px">Last 14 readings</div>${strip(t.timeline)}${STRIP_KEY}</div>
      <div class="card"><h3>Pressure</h3>
        <div class="kv"><span class="k">Feed</span><span>${feedBadge(h.feed?.status)} ${esc(h.feed?.note || '')}</span>
        <span class="k">Last live reading</span><span>${esc(h.feed?.last_live_at || 'not supplied')}</span>
        <span class="k">Score / trust</span><span>${fmt.num(h.hydraulic_score, 2)} / ${fmt.num(h.reliability, 2)}</span></div>
        <div class="sep"></div>${evidenceList(h.evidence)}<div class="sep"></div>${cautionList(h.caveats)}</div>
      <div class="card"><h3>Complaints</h3>
        <div class="kv"><span class="k">Last 6h / 24h</span><span>${r.raw_6h ?? 0} / ${r.raw_24h ?? 0}</span>
        <span class="k">Distinct problems</span><span>${r.unique_incidents_24h ?? 0} (${fmt.pct(r.dup_ratio)} repeats)</span>
        <span class="k">Score / trust</span><span>${fmt.num(r.report_score, 2)} / ${fmt.num(r.reliability, 2)}</span></div>
        <div class="sep"></div>${evidenceList(r.evidence)}<div class="sep"></div>${cautionList(r.caveats)}</div>
    </div>
    <div class="grid g2 mt">
      <div class="card flush"><h3>Work orders</h3>${table([
    { label: 'Work order', render: (w) => idTag(w.wo_id) }, { label: 'Type', render: (w) => esc((w.type || '').replace(/_/g, ' ')) },
    { label: 'Status', key: 'status' }, { label: 'Opened', render: (w) => fmt.short(w.opened_at) },
    { label: 'SLA left (h)', align: 'right', key: 'sla_hours_remaining' }, { label: 'Owner role', render: (w) => esc(w.assignee_role || 'not assigned') },
    { label: 'Result', render: (w) => esc((w.resolution_code || '').replace(/_/g, ' ')) },
  ], d.work_orders, { empty: 'No work orders' })}</div>
      <div class="card flush"><h3>Sites and complaints in this area</h3>${table([
    { label: 'Site', render: (s) => `${esc(s.name)}<div class="tiny muted">${esc(s.site_type)}</div>` }, { label: 'ID', render: (s) => idTag(s.site_id) },
  ], d.sites, { empty: 'No hospitals, clinics or schools listed' })}
        ${table([{ label: 'Complaint', render: (x) => idTag(x.report_id) }, { label: 'What they wrote', render: (x) => `<span class="bn small">${esc(x.text)}</span>` },
    { label: 'Repeat?', render: (x) => esc((x.dup_status || '').replace(/_/g, ' ')) }], d.report_list, { empty: 'No complaints mapped to this area' })}</div>
    </div>`;
  if (series.length) {
    nightFlowChart($('#c-nf', el), series, base);
    balanceChart($('#c-bal', el), series);
    lossChart($('#c-loss', el), series, base.loss_median);
  }
  bindWhy(el);
}

// ------------------------------------------------------------------ 05 Leak signals
export async function leaks(el) {
  const d = await api.get('/api/v1/temporal');
  const items = (d.items || []).slice().sort((a, b) => b.physical_score - a.physical_score);
  const mc = d.model_card || {};
  el.innerHTML = `
    ${pageHead('Leak signals', `How far each area has moved from its own normal. Night flow and water balance are scored against the area's median (z-scores), CUSUM tracks slow drift, and a random-forest classifier gives a second opinion (${esc(mc.version || '')}, ${mc.available ? 'running' : 'off – rules only'}).`,
    '<button class="btn" id="btn-check">Check against known cases</button>')}
    <div class="card flush">${table([
    { label: 'Area', render: (t) => idTag(t.dma_id) },
    { label: 'Pattern', render: (t) => patternBadge(t.pattern, t.pattern_label) },
    { label: 'Leak score', render: (t) => `${fmt.num(t.physical_score, 2)}${meter(t.physical_score)}<div class="tiny muted">rules alone: ${fmt.num(t.rule_physical, 2)}</div>` },
    { label: 'Night flow change / z', align: 'right', render: (t) => `${fmt.spct(t.features?.nf_pct)}<div class="tiny muted">z ${fmt.num(t.features?.nf_z, 1)}</div>` },
    { label: 'Loss change / z', align: 'right', render: (t) => `${fmt.spct(t.features?.loss_share)}<div class="tiny muted">z ${fmt.num(t.features?.loss_z, 1)}</div>` },
    { label: 'Billed water change', align: 'right', render: (t) => fmt.spct(t.features?.cons_pct) },
    { label: 'Drift (CUSUM)', render: (t) => (t.cusum ? `${t.cusum.alarm ? '<span class="tag red">alarm</span>' : '<span class="tag">ok</span>'} S=${t.cusum.stat}<div class="tiny muted">${t.cusum.onset ? `since ${fmt.short(t.cusum.onset)}` : ''}${t.cusum.recovering ? ' · settling down' : ''}</div>` : '—') },
    { label: 'Second opinion', render: (t) => (t.model_probs ? `<span class="small">${esc((t.model_primary || '').replace(/_/g, ' '))}</span><div class="tiny ${t.model_agrees === false ? 'redtext' : 'muted'}">${t.model_agrees === false ? 'disagrees with rules' : 'agrees with rules'}</div>` : '<span class="dim small">off</span>') },
    { label: 'Last 14', render: (t) => strip(t.timeline) },
    { label: 'Trust', align: 'right', render: (t) => fmt.num(t.reliability, 2) },
  ], items, { rowAttrs: (t) => `class="clickable" data-sel="${esc(t.dma_id)}"` })}</div>
    ${STRIP_KEY}
    <div class="grid g2 mt">
      <div class="card"><h3>Slow drift – <span id="sel-a"></span></h3><div class="chart-box"><canvas id="c-drift"></canvas></div>
        <div class="chart-note">The score climbs while night flow stays above normal. Crossing the red line raises an alarm.</div></div>
      <div class="card"><h3>Night flow against normal – <span id="sel-b"></span></h3><div class="chart-box"><canvas id="c-nf2"></canvas></div></div>
    </div>
    <div class="grid g2 mt">
      <div class="card"><h3>About the second opinion (model)</h3><div class="kv">
        <span class="k">Method</span><span>${esc(mc.algorithm || '')}</span>
        <span class="k">Trained on</span><span>${esc(mc.training_data || '')}</span>
        <span class="k">Accuracy on held-out examples</span><span>${fmt.pct(mc.synthetic_holdout_accuracy, 1)}</span>
        <span class="k">Can tell apart</span><span>${esc((mc.classes || []).map((x) => x.replace(/_/g, ' ')).join(', '))}</span></div></div>
      <div class="card" id="known"><h3>Check against known cases</h3><div class="small muted">Compares our reading of each labelled day with the label in the data pack. Labels are only used here, never for ranking.</div></div>
    </div>`;
  let current = [];
  const select = (id) => {
    const t = items.find((x) => x.dma_id === id) || items[0];
    if (!t) return;
    current.forEach((c) => c && c.destroy());
    $('#sel-a', el).textContent = t.dma_id;
    $('#sel-b', el).textContent = t.dma_id;
    $$('[data-sel]', el).forEach((tr) => tr.classList.toggle('selected', tr.dataset.sel === t.dma_id));
    current = [
      t.cusum ? driftChart($('#c-drift', el), t.cusum.path, t.cusum.h) : null,
      (t.series || []).length ? nightFlowChart($('#c-nf2', el), t.series, t.baseline) : null,
    ];
  };
  $$('[data-sel]', el).forEach((tr) => tr.addEventListener('click', () => select(tr.dataset.sel)));
  select(items[0]?.dma_id);
  $('#btn-check', el).addEventListener('click', async () => {
    const box = $('#known', el);
    box.innerHTML = '<h3>Check against known cases</h3><div class="loading">Checking</div>';
    try {
      const v = await api.get('/api/v1/validation');
      box.innerHTML = `<h3>Check against known cases</h3>
        <div class="flex wrap" style="margin-bottom:8px"><span class="tag">rules match ${fmt.pct(v.rule_accuracy)}</span><span class="tag">model matches ${fmt.pct(v.model_accuracy)}</span><span class="tag dim">${v.tagged_rows_in_scope} labelled days</span></div>
        ${table([{ label: 'Area', render: (x) => idTag(x.dma_id) }, { label: 'Day', render: (x) => fmt.short(x.ts) }, { label: 'Label in pack', render: (x) => esc(x.ground_truth_tag.replace(/_/g, ' ')) },
    { label: 'Rules say', render: (x) => `${esc(x.rule_pattern.replace(/_/g, ' '))} ${x.rule_correct ? '✓' : '✗'}` },
    { label: 'Model says', render: (x) => `${esc((x.model_pattern || '—').replace(/_/g, ' '))} ${x.model_correct === null ? '' : x.model_correct ? '✓' : '✗'}` }], v.rows)}
        <div class="sep"></div>${(v.limitations || []).map((l) => `<div class="caution">${esc(l)}</div>`).join('')}`;
    } catch (err) { box.innerHTML = `<h3>Check against known cases</h3><div class="error-box">${esc(errorText(err))}</div>`; }
  });
}

// ------------------------------------------------------------------ 06 Water balance
export async function balance(el) {
  const d = await api.get('/api/v1/nrw');
  const items = d.items || [];
  const CLS = { physical_loss_suspected: ['red', 'Likely a leak'], billing_artifact: ['hatch', 'Likely a data error'], demand_surge: ['dim', 'Demand went up'], normal_or_watch: ['dim', 'Normal'] };
  const count = (c) => items.filter((i) => i.classification === c).length;
  el.innerHTML = `
    ${pageHead('Water balance', 'Unaccounted water = water in − water billed. A billing batch pushes billed water up, so unaccounted goes negative: a data error, not a leak. Hot weather pushes both up together. A leak pushes water in and night flow up.')}
    <div class="grid g4">
      ${kpi('Suspected extra loss', `${fmt.num(d.total_excess_kl_day, 0)} <small>kL/day</small>`, 'areas that look like a leak', d.total_excess_kl_day > 0)}
      ${kpi('Likely leaks', count('physical_loss_suspected'), 'need a field check')}
      ${kpi('Likely data errors', count('billing_artifact'), 'desk check, no crew')}
      ${kpi('Demand surges', count('demand_surge'), 'not counted as loss')}
    </div>
    <div class="card flush mt">${table([
    { label: 'Area', render: (i) => `${idTag(i.dma_id)}<div class="tiny muted">${esc(i.name)}</div>` },
    { label: 'Reading', render: (i) => { const [c, l] = CLS[i.classification] || ['dim', i.classification]; return `<span class="tag ${c}">${esc(l)}</span>`; } },
    { label: 'Unaccounted now', align: 'right', render: (i) => `${fmt.num(i.apparent_loss_kl, 1)} kL/d` },
    { label: 'Normal', align: 'right', render: (i) => `${fmt.num(i.loss_median_kl, 1)} kL/d` },
    { label: 'Share of water in', align: 'right', render: (i) => (i.nrw_pct_of_inflow === null ? '—' : `${fmt.num(i.nrw_pct_of_inflow, 1)}%`) },
    { label: 'Extra loss estimate', align: 'right', render: (i) => (i.nrw_band_kl_day ? `${i.nrw_band_kl_day[0]}-${i.nrw_band_kl_day[1]} kL/d` : '—') },
    { label: 'Latest', render: (i) => fmt.short(i.last_ts) },
    { label: 'Trust', align: 'right', render: (i) => fmt.num(i.reliability, 2) },
  ], items, { rowAttrs: (i) => `class="clickable" data-sel="${esc(i.dma_id)}"` })}</div>
    <div class="grid g2 mt">
      <div class="card"><h3>Unaccounted water – <span id="sel-a"></span></h3><div class="chart-box"><canvas id="c-l"></canvas></div>
        <div class="chart-note">Outlined bars are negative (billing batch). Grey bars are generated history.</div></div>
      <div class="card"><h3>Water in against water billed – <span id="sel-b"></span></h3><div class="chart-box"><canvas id="c-b"></canvas></div></div>
    </div>`;
  let current = [];
  const select = (id) => {
    const i = items.find((x) => x.dma_id === id) || items[0];
    if (!i) return;
    current.forEach((c) => c && c.destroy());
    $('#sel-a', el).textContent = i.dma_id;
    $('#sel-b', el).textContent = i.dma_id;
    $$('[data-sel]', el).forEach((tr) => tr.classList.toggle('selected', tr.dataset.sel === i.dma_id));
    current = [lossChart($('#c-l', el), i.series || [], i.loss_median_kl), balanceChart($('#c-b', el), i.series || [])];
  };
  $$('[data-sel]', el).forEach((tr) => tr.addEventListener('click', () => select(tr.dataset.sel)));
  select((items.find((i) => i.classification !== 'normal_or_watch') || items[0])?.dma_id);
}

// ------------------------------------------------------------------ 07 Pressure
export async function pressure(el) {
  const d = await api.get('/api/v1/pressure');
  const items = d.items || [];
  const wos = items.flatMap((h) => (h.work_orders || []).map((w) => ({ ...w, dma_id: h.dma_id })));
  el.innerHTML = `
    ${pageHead('Pressure', `Pressure sensors and recent pressure drops for each area. Data feeds: <b>${d.global_ingest_status === 'ok' ? 'on time' : 'some late'}</b>. When a sensor is late or offline we keep its last reading, mark it, and trust it less.`)}
    <div class="grid g4">
      ${items.map((h) => `<div class="card ${h.degraded ? 'stale' : ''}">
        <div class="flex between"><b>${esc(h.dma_id)}</b>${feedBadge(h.feed?.status)}</div>
        <div class="small muted" style="margin:6px 0">${esc(h.feed?.note || '')}</div>
        <div class="kv small" style="grid-template-columns:110px 1fr">
          <span class="k">Sensor</span><span>${esc((h.feed?.sensor_ids || []).join(', ') || 'none')}</span>
          <span class="k">Last live</span><span>${esc(h.feed?.last_live_at || 'not supplied')}</span>
          <span class="k">Late by</span><span>${h.feed?.staleness_min !== null && h.feed?.staleness_min !== undefined ? `${h.feed.staleness_min} min` : '—'}</span>
          <span class="k">Trust</span><span>${fmt.num(h.reliability, 2)}${meter(h.reliability)}</span>
          <span class="k">Pressure score</span><span>${fmt.num(h.hydraulic_score, 2)}</span></div>
        ${h.degraded ? '<div class="small strong" style="margin-top:6px">◌ stale – last reading kept, trusted less</div>' : ''}
      </div>`).join('')}
    </div>
    <div class="grid g2 mt">
      <div class="card flush"><h3>Pressure drops</h3>${table([
    { label: 'Event', render: (e) => idTag(e.event_id) }, { label: 'Area', key: 'dma_id' },
    { label: 'How bad', render: (e) => `<span class="tag ${e.severity === 'high' ? 'red' : ''}">${esc(e.severity)}</span>` },
    { label: 'kPa', align: 'right', key: 'pressure_kpa' }, { label: 'Started', render: (e) => fmt.short(e.ts_start) },
    { label: 'Ended', render: (e) => (e.ts_end ? fmt.short(e.ts_end) : 'still going') }, { label: 'Sensor', key: 'sensor_id' },
  ], d.events || [], { empty: 'No pressure drops recorded' })}</div>
      <div class="card flush"><h3>Open work orders and their age</h3>${table([
    { label: 'Area', key: 'dma_id' }, { label: 'Work order', render: (w) => idTag(w.wo_id) }, { label: 'Type', render: (w) => esc((w.type || '').replace(/_/g, ' ')) },
    { label: 'Status', key: 'status' }, { label: 'Age (days)', align: 'right', key: 'age_days' }, { label: 'Weight', align: 'right', render: (w) => fmt.num(w.stress, 2) },
  ], wos, { empty: 'No work orders' })}</div>
    </div>
    <div class="card mt"><h3>Cautions</h3>${cautionList(items.flatMap((h) => (h.caveats || []).map((c) => `${h.dma_id}: ${c}`)))}</div>`;
}

// ------------------------------------------------------------------ 08 Complaints (all / repeats / needs a person)
export async function complaints(el, param) {
  const tab = ['repeats', 'review'].includes(param) ? param : 'all';
  const [d, inc] = await Promise.all([api.get('/api/v1/reports'), api.get('/api/v1/reports/incidents')]);
  const st = d.stats || {};
  const byArea = Object.values(d.by_dma || {}).filter((x) => x.raw_24h || x.incidents_48h);
  const head = `
    ${pageHead('Complaints', 'Citizen complaints in Bangla, English and Banglish. Each one is cleaned up, its language checked, the problem and place picked out, matched to an area, and repeats are merged. Many repeats of one post count as one problem: volume alone never proves a leak.')}
    <div class="grid g6">
      ${kpi('Complaints', st.total ?? 0, 'last 30 days')}
      ${kpi('Distinct problems', st.unique_incidents ?? 0, 'after merging repeats')}
      ${kpi('Marked as repeats', st.explicit_duplicates ?? 0, 'by the sender system')}
      ${kpi('Repeats we found', st.similarity_duplicates ?? 0, 'same place, same problem, close in time')}
      ${kpi('Language labels fixed', st.language_label_mismatches ?? 0, 'e.g. Banglish marked as English')}
      ${kpi('Need a person', st.unresolved_or_ambiguous ?? 0, 'place unclear or conflicting', (st.unresolved_or_ambiguous || 0) > 0)}
    </div>
    <div class="grid wide-left mt">
      <div class="card"><h3>Complaints vs distinct problems, last 24 h</h3><div class="chart-box short"><canvas id="c-vol"></canvas></div></div>
      <div class="card flush"><h3>Is it a flood of complaints?</h3>${table([
    { label: 'Area', key: 'dma_id' }, { label: '6h', align: 'right', key: 'raw_6h' }, { label: '24h', align: 'right', key: 'raw_24h' },
    { label: 'Distinct', align: 'right', key: 'unique_incidents_24h' },
    { label: 'Flood', render: (x) => (x.flood ? '<span class="yes">yes</span>' : '<span class="no">no</span>') },
  ], byArea, { empty: 'No recent complaints' })}<div class="tiny muted" style="padding:8px 14px">"Flood" = 5+ in 6 hours and far above the usual rate (about 0.5 a day per 45,000 people).</div></div>
    </div>
    <div class="mt">${tabs([
    { id: 'all', label: 'All complaints', href: '#/complaints', count: (d.reports || []).length },
    { id: 'repeats', label: 'Repeats merged', href: '#/complaints/repeats', count: (inc.incidents || []).filter((i) => i.n_reports > 1).length },
    { id: 'review', label: 'Needs a person', href: '#/complaints/review', count: (d.review_queue || []).length },
  ], tab)}</div>
    <div id="c-body"></div>`;
  el.innerHTML = head;
  const body = $('#c-body', el);
  if (tab === 'repeats') body.innerHTML = repeatsHtml(inc.incidents || []);
  else body.innerHTML = `<div class="card flush">${complaintTable(tab === 'review' ? d.review_queue : d.reports, tab === 'review' ? 'Nothing needs a person right now' : 'No complaints')}</div>`;
  pairBars($('#c-vol', el), byArea.map((x) => x.dma_id.replace('DMA-', '')), byArea.map((x) => x.raw_24h), byArea.map((x) => x.unique_incidents_24h), 'Complaints received', 'Distinct problems', 'count');
}

function complaintTable(rows, empty) {
  return table([
    { label: 'Time (UTC)', render: (x) => fmt.short(x.ts) },
    { label: 'Complaint', render: (x) => `${idTag(x.report_id)}<div class="tiny muted">${esc(CHANNEL_TEXT[x.channel] || x.channel)}</div>` },
    { label: 'What they wrote', render: (x) => `<div class="bn">${esc(x.text)}</div><div class="tiny dim">cleaned: ${esc(x.normalized)}</div>` },
    { label: 'Language', render: (x) => `${esc(LANG_TEXT[x.language_provided] || x.language_provided)} → <b>${esc(LANG_TEXT[x.language_detected] || x.language_detected)}</b>${x.language_label_ok ? '' : '<div class="tiny">label fixed</div>'}` },
    { label: 'Problem', render: (x) => `${esc(PROBLEM_TEXT[x.category] || x.category)}${(x.notes || []).map((n) => `<div class="tiny muted">${esc(n)}</div>`).join('')}` },
    { label: 'Place → area', render: (x) => `${esc((x.landmarks || []).join(', ') || x.landmark_field || '—')}<div>${x.dma_id ? idTag(x.dma_id) : '<span class="tag red">no area</span>'} <span class="tiny muted">${esc((x.dma_method || '').replace(/_/g, ' '))} ${fmt.num(x.dma_confidence, 2)}</span></div>${(x.mapping_flags || []).map((f) => `<div class="tiny redtext">${esc(f)}</div>`).join('')}` },
    { label: 'Repeat?', render: (x) => (x.dup_status === 'primary' ? 'first report' : x.dup_status === 'explicit_duplicate' ? `marked repeat of ${esc(x.dup_link?.of || '')}` : `found repeat of ${esc(x.dup_link?.of || '')}<div class="tiny muted">${esc((x.dup_link?.method || '').replace(/_/g, ' '))} ${fmt.num(x.dup_link?.score, 2)}</div>`) },
    { label: 'Problem no.', render: (x) => esc(x.incident_id || '') },
  ], rows, { empty });
}

function repeatsHtml(incidents) {
  const list = incidents.slice().sort((a, b) => b.n_reports - a.n_reports);
  if (!list.length) return '<div class="empty">No complaints</div>';
  return list.map((i) => {
    const members = Object.fromEntries((i.members || []).map((m) => [m.report_id, m]));
    return `<div class="cluster">
      <div class="cluster-head"><b>${esc(i.incident_id)}</b>${idTag(i.dma_id || 'no area')}
        <span>${i.n_reports} complaint(s) → 1 problem</span><span class="muted">${i.distinct_wordings} different wording(s)</span>
        <span>${esc(PROBLEM_TEXT[i.main_category] || i.category_label)} near ${esc(i.landmark || 'unknown place')}</span>
        <span class="muted">${fmt.short(i.first_ts)} → ${fmt.short(i.last_ts)} (${i.duration_min} min)</span>
        <span class="muted">via ${Object.entries(i.channels).map(([k, v]) => `${esc(CHANNEL_TEXT[k] || k)} ×${v}`).join(', ')}</span>
        <span class="small">counts as ${fmt.num(i.effective_independent_reports, 1)} independent voices · weight ${fmt.num(i.strength, 2)}</span></div>
      <div class="cluster-body">
        <div class="tiny muted" style="margin-top:6px">${i.explicit_duplicates} marked as repeats by the sender · ${i.similarity_duplicates} found by us. Each block below is one wording; near-identical reposts sit together.</div>
        ${(i.wording_groups || []).map((g) => `<div class="wording">${g.map((rid) => {
      const m = members[rid] || {};
      const how = m.dup_status === 'primary' ? 'first report' : m.dup_status === 'explicit_duplicate' ? `marked repeat → ${esc(m.dup_link?.of)}` : `found repeat → ${esc(m.dup_link?.of)} (${esc((m.dup_link?.method || '').replace(/_/g, ' '))}, ${fmt.num(m.dup_link?.score, 2)})`;
      return `<div class="flex wrap small" style="padding:3px 0">${idTag(rid)}<span class="bn">${esc(m.text || '')}</span>
            <span class="chip">${esc(CHANNEL_TEXT[m.channel] || m.channel || '')}</span><span class="chip">${esc(LANG_TEXT[m.language_detected] || '')}</span><span class="muted">${how}</span></div>`;
    }).join('')}</div>`).join('')}
      </div></div>`;
  }).join('');
}

// ------------------------------------------------------------------ 09 Why this rank
export async function why(el, param) {
  const q = await api.get('/api/v1/queue');
  const items = q.items || [];
  const id = param || items[0]?.dma_id;
  el.innerHTML = `
    ${pageHead('Why this rank', 'Every ranking broken into its parts: what each check found, how the evidence adds up, which special rules applied, what we would do next, and what is left to people.')}
    <div class="toolbar"><span class="small muted">Area</span><select class="input" id="why-sel" style="max-width:460px">
      ${items.map((i) => `<option value="${esc(i.dma_id)}" ${i.dma_id === id ? 'selected' : ''}>#${i.rank} ${esc(i.dma_id)} – ${esc(i.headline)}</option>`).join('')}
    </select>${items.find((i) => i.dma_id === id)?.case_id ? `<a class="btn" href="#/cases/${esc(items.find((i) => i.dma_id === id).case_id)}">Open case</a>` : ''}</div>
    <div id="why-body"><div class="loading">Loading</div></div>`;
  $('#why-sel', el).addEventListener('change', (e) => { location.hash = `#/why/${e.target.value}`; });
  if (!id) return;
  const data = await api.get(`/api/v1/explain/${encodeURIComponent(id)}`);
  $('#why-body', el).innerHTML = renderWhy(data);
  drawWaterfalls(el);
}
