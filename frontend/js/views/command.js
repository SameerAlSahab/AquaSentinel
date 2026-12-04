// Command views: Executive Dashboard, Live Risk Overview, Investigation Queue, DMA Map.
import {
  api, esc, $, $$, fmt, kpi, table, laneBadge, confBadge, reviewBadge, feedBadge, statusBadge, signalTrio,
  factorBars, evidenceList, caveatList, openExplainDrawer, LANES, meter,
} from '../ui.js';
import { priorityBars, riskMatrix, ensureLeaflet, LANE_COLORS, waterfallChart } from '../charts.js';

export function pageHead(title, sub, actions = '') {
  return `<div class="page-head"><div><h1>${esc(title)}</h1><div class="sub">${sub}</div></div><div class="actions">${actions}</div></div>`;
}

export function laneLegend() {
  return `<div class="legend">${Object.entries(LANES).map(([k, v]) => `<span><i style="background:${v.color}"></i>${esc(v.label)}</span>`).join('')}</div>`;
}

export function bindExplain(root) {
  $$('[data-explain]', root).forEach((b) => b.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    openExplainDrawer(b.dataset.explain, (d) => renderWaterfalls(d));
  }));
}

export function renderWaterfalls(root) {
  $$('canvas[data-waterfall]', root).forEach((c) => {
    try { waterfallChart(c, JSON.parse(c.dataset.waterfall)); } catch { /* ignore */ }
  });
}

// ------------------------------------------------------------------- Executive Dashboard
export async function dashboard(el) {
  const o = await api.get('/api/v1/overview');
  const k = o.kpis || {};
  const caseTxt = Object.entries(o.case_counts || {}).map(([s, n]) => `${n} ${s}`).join(' · ') || 'none';
  const roles = Object.entries(o.roles || {});
  el.innerHTML = `
    ${pageHead('Executive Dashboard', `Data clock <span class="mono">${esc(o.data_clock)}</span> · ${esc(o.data_clock_local)} · fusion mode <b>${esc(o.mode)}</b>`,
    '<a class="btn primary" href="#/queue">Open investigation queue</a><a class="btn" href="#/scenarios">Scenario control</a>')}
    <div class="grid g6">
      ${kpi('Action items', k.active_items ?? '—', 'queue items in an action lane', 'critical')}
      ${kpi('Review required', k.review_required ?? '—', 'need human sign-off', 'warning')}
      ${kpi('Degraded DMAs', k.degraded_dmas ?? '—', 'stale / offline / estimated data', 'degraded')}
      ${kpi('Open cases', k.open_cases ?? '—', esc(caseTxt))}
      ${kpi('Crew slots free', k.crew_slots_free ?? '—', `${k.crews_dispatchable ?? 0} crew(s) dispatchable now`, (k.crew_slots_free || 0) > 0 ? 'good' : 'critical')}
      ${kpi('Suspected excess NRW', `${fmt.num(k.est_excess_nrw_kl_day, 0)}<span class="small dim"> kL/day</span>`, 'band mid-points, suspected-loss DMAs')}
    </div>
    <div class="grid g3" style="margin-top:14px">
      <div class="card span2 flush"><h3>Top priorities <span class="right"><a href="#/queue">full queue →</a></span></h3>
        ${table([
    { label: '#', render: (q) => `<b>${q.rank}</b>` },
    { label: 'DMA', render: (q) => `<span class="tag">${esc(q.dma_id)}</span><div class="tiny dim">${esc(q.dma_name)}</div>` },
    { label: 'Pattern', render: (q) => `<div class="small">${esc(q.headline)}</div>` },
    { label: 'Lane', render: (q) => laneBadge(q.lane) },
    { label: 'Priority', align: 'right', render: (q) => `<b>${fmt.num(q.priority_score, 1)}</b>` },
    { label: 'Confidence', render: (q) => confBadge(q.confidence, q.confidence_band) },
    { label: 'Review', render: (q) => (q.review_required ? '<span class="badge serious">⚑ yes</span>' : '<span class="dim small">no</span>') },
    { label: '', render: (q) => `<button class="btn sm" data-explain="${esc(q.dma_id)}">Explain</button>` },
  ], o.top_queue || [])}
      </div>
      <div class="card"><h3>Priority by DMA</h3><div class="chart-box tall"><canvas id="c-prio"></canvas></div>${laneLegend()}</div>
    </div>
    <div class="grid g2" style="margin-top:14px">
      <div class="card"><h3>Operator alert – rank #1 (English / বাংলা)</h3>
        ${o.top_alert ? `<div class="card-en">${esc(o.top_alert.card_en)}</div><div class="alert-bn bn" lang="bn" style="margin-top:10px">${esc(o.top_alert.alert_bn)}</div>` : '<div class="empty">No items</div>'}
      </div>
      <div class="card"><h3>Fusion policy alerts <span class="right dim small">conflicts · degradation · review</span></h3>
        ${(o.alerts || []).length ? (o.alerts || []).map((a) => `<div class="policy ${esc(a.kind)}"><div class="flex between"><b>${esc(a.dma_id)} · ${esc(a.name)}</b><span class="pid">${esc(a.policy)} · rank #${a.rank}</span></div><div class="small">${esc(a.detail)}</div></div>`).join('') : '<div class="empty">No conflicts or degradations – all signals consistent.</div>'}
      </div>
    </div>
    <div class="grid g3" style="margin-top:14px">
      <div class="card"><h3>Intelligence roles</h3>
        ${table([{ label: 'Role', render: ([n]) => esc(n) }, { label: 'Status', render: ([, v]) => statusBadge(v.status) }, { label: 'Detail', render: ([, v]) => `<span class="small dim">${esc(v.error || (v.duration_ms !== undefined ? v.duration_ms + ' ms' : ''))}</span>` }], roles)}
      </div>
      <div class="card"><h3>Citizen reports (24 h)</h3>
        <div class="grid g2">${kpi('Raw reports', k.reports_24h_raw ?? 0, 'as received')}${kpi('Unique incidents', k.reports_24h_unique ?? 0, 'after deduplication')}</div>
        <div class="small dim" style="margin-top:8px">${k.language_label_mismatches ?? 0} language-label mismatch(es) corrected by script analysis · ${k.ingest_rejections ?? '—'} ingest rejection(s) logged</div>
      </div>
      <div class="card"><h3>Responsible design</h3>
        <div class="small">Decision support only: the platform <b>never</b> dispatches crews, changes billing, controls valves or issues theft/illegal-use verdicts. Every dispatch is a human action recorded in the audit log. Wording: <i>suspected loss</i>, <i>needs verification</i>, <i>unusual pattern</i>.</div>
      </div>
    </div>`;
  priorityBars($('#c-prio', el), (o.risk_by_dma || []).slice().sort((a, b) => b.priority_score - a.priority_score));
  bindExplain(el);
}

// ------------------------------------------------------------------- Live Risk Overview
export async function risk(el) {
  const [q, o] = await Promise.all([api.get('/api/v1/queue'), api.get('/api/v1/overview')]);
  const items = q.items || [];
  el.innerHTML = `
    ${pageHead('Live Risk Overview', `${items.length} DMAs · each tile = one DMA, coloured by decision lane, with the three independent role signals`)}
    <div class="grid g4">
      ${items.map((it) => `<div class="dma-tile" style="border-top-color:${LANE_COLORS[it.lane] || '#5b6b82'}" data-explain="${esc(it.dma_id)}">
        <div class="top"><span class="id">${esc(it.dma_id)}</span>${it.degraded ? '<span class="badge degraded">◌</span>' : ''}<span class="prio">${fmt.num(it.priority_score, 0)}</span></div>
        <div class="small dim">${esc(it.dma_name)} · rank #${it.rank}</div>
        <div class="small hl">${esc(it.headline)}</div>
        <div class="flex wrap">${laneBadge(it.lane)} ${confBadge(it.confidence, it.confidence_band)}</div>
        ${signalTrio(it.role_signals)}
        <div class="flex between small"><span>p(loss) <b>${fmt.pct(it.physical_loss_probability)}</b></span><span>feed ${feedBadge(it.feed_status)}</span></div>
        ${it.review_required ? '<span class="badge serious">⚑ Review required</span>' : ''}
      </div>`).join('')}
    </div>
    <div class="grid g2" style="margin-top:14px">
      <div class="card"><h3>Risk matrix – likelihood vs impact</h3><div class="chart-box tall"><canvas id="c-matrix"></canvas></div>${laneLegend()}</div>
      <div class="card flush"><h3>Signals by DMA</h3>
        ${table([
    { label: 'DMA', render: (r) => `<span class="tag">${esc(r.dma_id)}</span>` },
    { label: 'p(loss)', align: 'right', render: (r) => fmt.pct(r.physical_loss_probability) },
    { label: 'Service disr.', align: 'right', render: (r) => fmt.num(r.service_disruption, 2) },
    { label: 'Impact', align: 'right', render: (r) => fmt.num(r.impact_score, 2) },
    { label: 'Confidence', render: (r) => confBadge(r.confidence, r.confidence >= 0.75 ? 'High' : r.confidence >= 0.5 ? 'Medium' : 'Low') },
    { label: 'Lane', render: (r) => laneBadge(r.lane) },
  ], o.risk_by_dma || [])}
      </div>
    </div>`;
  riskMatrix($('#c-matrix', el), o.risk_by_dma || []);
  bindExplain(el);
}

// ------------------------------------------------------------------- Investigation Queue
export async function queue(el, param, ctx) {
  const data = await api.get('/api/v1/queue');
  let filter = 'all';
  const open = new Set();
  const draw = () => {
    let items = data.items || [];
    if (filter === 'action') items = items.filter((i) => i.is_action);
    if (filter === 'review') items = items.filter((i) => i.review_required);
    if (filter === 'degraded') items = items.filter((i) => i.degraded);
    const rows = items.map((it) => {
      const main = `<tr class="clickable" data-toggle="${esc(it.dma_id)}">
        <td><b style="font-size:16px">${it.rank}</b></td>
        <td><span class="tag">${esc(it.dma_id)}</span><div class="tiny dim">${esc(it.dma_name)}</div></td>
        <td style="max-width:260px"><div class="small hl">${esc(it.headline)}</div><div class="tiny dim">${esc(it.pattern_label)}</div></td>
        <td>${laneBadge(it.lane)}</td>
        <td class="num"><b>${fmt.num(it.priority_score, 1)}</b>${meter(it.priority_score / 100)}</td>
        <td style="min-width:200px">${signalTrio(it.role_signals)}</td>
        <td>${confBadge(it.confidence, it.confidence_band)}<div style="margin-top:4px">${it.review_required ? '<span class="badge serious">⚑ review</span>' : ''}${it.degraded ? ' <span class="badge degraded">◌ degraded</span>' : ''}</div></td>
        <td class="small" style="max-width:240px">${it.suggested_crew ? `<b>${esc(it.suggested_crew.crew_id)}</b> ${esc(it.suggested_crew.crew_type)}<br>` : ''}<span class="dim">${esc(it.allocation_note || '—')}</span></td>
        <td class="nowrap">${it.case_id ? `<a class="btn sm" href="#/cases/${esc(it.case_id)}">${esc(it.case_id)}</a><div class="tiny dim">${esc(it.case_status)}</div>` : '<span class="dim small">—</span>'}</td>
        <td class="nowrap"><button class="btn sm primary" data-explain="${esc(it.dma_id)}">Explain</button></td></tr>`;
      const detail = open.has(it.dma_id) ? `<tr><td></td><td colspan="9">
        <div class="grid g3">
          <div class="card"><h3>Ranking factors <span class="right mono">${fmt.num(it.priority_score, 1)}</span></h3>${factorBars(it.factors)}
            ${it.lane_multiplier !== 1 ? `<div class="tiny dim">Lane multiplier ×${it.lane_multiplier} (base ${fmt.num(it.priority_base, 1)})</div>` : ''}</div>
          <div class="card"><h3>Key evidence</h3>${evidenceList((it.evidence || []).slice(0, 6))}</div>
          <div class="card"><h3>Next step & caveats</h3><div class="hl small">${esc(it.recommended_action)}</div><div class="sep"></div>${caveatList(it.caveats)}
            ${it.review_reasons?.length ? `<div class="small" style="margin-top:6px"><b>Review:</b> ${it.review_reasons.map(esc).join('; ')}</div>` : ''}</div>
        </div></td></tr>` : '';
      return main + detail;
    }).join('');
    $('#q-body', el).innerHTML = rows || '<tr><td colspan="10"><div class="empty">No items for this filter</div></td></tr>';
    $$('[data-toggle]', el).forEach((tr) => tr.addEventListener('click', () => {
      const id = tr.dataset.toggle;
      if (open.has(id)) open.delete(id); else open.add(id);
      draw();
    }));
    bindExplain(el);
  };
  el.innerHTML = `
    ${pageHead('Prioritized Investigation Queue', `Run <span class="mono">${esc(data.run_id)}</span> · policy ${esc(data.policy_version)} · model ${esc(data.model_version)} · mode <b>${esc(data.mode)}</b> · click a row for ranking factors`,
    '<a class="btn" href="#/assign">Assignment board</a>')}
    <div class="toolbar"><div class="seg" id="q-filter">
      <button data-f="all" class="on">All DMAs</button><button data-f="action">Action lanes</button><button data-f="review">Review required</button><button data-f="degraded">Degraded</button>
    </div><span class="small dim">Ranking = 40% fused loss likelihood + 15% service disruption + 25% impact + 10% SLA urgency + 10% NRW volume (× lane multiplier). Crew suggestions are never auto-dispatched.</span></div>
    <div class="card flush"><div class="table-wrap"><table class="t"><thead><tr>
      <th>#</th><th>DMA</th><th>Pattern</th><th>Lane</th><th class="num">Priority</th><th>Role signals (T / H / R)</th><th>Confidence</th><th>Suggested crew</th><th>Case</th><th></th>
    </tr></thead><tbody id="q-body"></tbody></table></div></div>
    ${laneLegend()}`;
  $$('#q-filter button', el).forEach((b) => b.addEventListener('click', () => {
    filter = b.dataset.f;
    $$('#q-filter button', el).forEach((x) => x.classList.toggle('on', x === b));
    draw();
  }));
  draw();
}

// ------------------------------------------------------------------- DMA Map
export async function map(el) {
  const [m, hasLeaflet] = await Promise.all([api.get('/api/v1/map'), ensureLeaflet()]);
  const feats = m.boundaries.features || [];
  el.innerHTML = `
    ${pageHead('Interactive DMA Map', 'Polygons coloured by decision lane · dashed = generated approximate boundary (only 2 of 8 polygons were supplied) · ● critical sites · ◦ citizen reports')}
    <div class="grid" style="grid-template-columns: minmax(0,1fr) 300px">
      <div id="map"></div>
      <div class="col">
        <div class="card"><h3>DMAs by rank</h3>
          ${feats.slice().sort((a, b) => (a.properties.rank || 99) - (b.properties.rank || 99)).map((f) => `
            <div class="flex between small" style="padding:5px 0;border-bottom:1px dashed var(--border)">
              <a href="#" data-focus="${esc(f.properties.dma_id)}"><b>#${f.properties.rank ?? '—'}</b> ${esc(f.properties.dma_id)}</a>
              <span>${laneBadge(f.properties.lane)}</span></div>`).join('')}
        </div>
        <div class="card"><h3>Legend</h3>${laneLegend()}
          <div class="small dim" style="margin-top:8px">Dashed outline = generated boundary (labelled origin=generated). Purple hatched badge = degraded pressure feed.</div></div>
      </div>
    </div>`;
  if (!hasLeaflet) {
    renderSvgFallback($('#map', el), m);
    return;
  }
  const L = window.L;
  const lmap = L.map($('#map', el), { zoomControl: true }).setView([23.78, 90.39], 12);
  L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
    maxZoom: 18, attribution: '&copy; OpenStreetMap contributors &copy; CARTO',
  }).addTo(lmap);
  const layers = {};
  const geo = L.geoJSON(m.boundaries, {
    style: (f) => ({
      color: LANE_COLORS[f.properties.lane] || '#5b6b82', weight: 2,
      fillColor: LANE_COLORS[f.properties.lane] || '#5b6b82', fillOpacity: f.properties.origin === 'generated' ? 0.12 : 0.28,
      dashArray: f.properties.origin === 'generated' ? '6 5' : null,
    }),
    onEachFeature: (f, layer) => {
      const p = f.properties;
      layers[p.dma_id] = layer;
      layer.bindTooltip(`#${p.rank ?? '—'} ${p.dma_id.replace('DMA-', '')}`, { permanent: true, direction: 'center', className: 'map-label' });
      layer.bindPopup(`<b>${esc(p.dma_id)}</b> – ${esc(p.name)}<br>
        <span class="small">${esc(p.headline || '')}</span><br>
        Rank #${p.rank ?? '—'} · priority ${fmt.num(p.priority_score, 1)}<br>
        ${laneBadge(p.lane)} ${confBadge(p.confidence, p.confidence_band)}<br>
        Feed: ${feedBadge(p.feed_status)} ${p.review_required ? '<span class="badge serious">⚑ review</span>' : ''}<br>
        <span class="tiny dim">boundary: ${esc(p.origin)}</span><br>
        <button class="btn sm primary" data-explain="${esc(p.dma_id)}" style="margin-top:6px">Explain</button>
        ${p.case_id ? `<a class="btn sm" href="#/cases/${esc(p.case_id)}" style="margin-top:6px">${esc(p.case_id)}</a>` : ''}`);
    },
  }).addTo(lmap);
  (m.sites || []).forEach((s) => {
    L.circleMarker([s.lat, s.lon], { radius: 6, color: '#ffffff', weight: 2, fillColor: '#dc3c3d', fillOpacity: 0.9 })
      .bindTooltip(`${s.site_type}: ${s.name}`).addTo(lmap);
  });
  (m.reports || []).filter((r) => r.lat !== null && r.lat !== undefined).forEach((r) => {
    L.circleMarker([r.lat, r.lon], { radius: 4, color: '#fbb315', weight: 1.5, fillOpacity: 0.2 })
      .bindTooltip(`${r.report_id} · ${r.category} · ${r.dup_status || ''}`).addTo(lmap);
  });
  try { lmap.fitBounds(geo.getBounds(), { padding: [30, 30] }); } catch { /* ignore */ }
  lmap.on('popupopen', (e) => bindExplain(e.popup.getElement()));
  $$('[data-focus]', el).forEach((a) => a.addEventListener('click', (e) => {
    e.preventDefault();
    const layer = layers[a.dataset.focus];
    if (layer) { lmap.fitBounds(layer.getBounds(), { maxZoom: 15 }); layer.openPopup(); }
  }));
  setTimeout(() => lmap.invalidateSize(), 50);
}

function renderSvgFallback(box, m) {
  const feats = m.boundaries.features || [];
  const pts = feats.flatMap((f) => f.geometry.coordinates[0]);
  const lons = pts.map((p) => p[0]);
  const lats = pts.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...lons), Math.max(...lons), Math.min(...lats), Math.max(...lats)];
  const W = 900; const H = 600; const pad = 40;
  const sx = (x) => pad + ((x - x0) / (x1 - x0 || 1)) * (W - 2 * pad);
  const sy = (y) => H - pad - ((y - y0) / (y1 - y0 || 1)) * (H - 2 * pad);
  const polys = feats.map((f) => {
    const ring = f.geometry.coordinates[0].map((p) => `${sx(p[0]).toFixed(1)},${sy(p[1]).toFixed(1)}`).join(' ');
    const c = LANE_COLORS[f.properties.lane] || '#5b6b82';
    const cx = sx(f.geometry.coordinates[0].reduce((a, p) => a + p[0], 0) / f.geometry.coordinates[0].length);
    const cy = sy(f.geometry.coordinates[0].reduce((a, p) => a + p[1], 0) / f.geometry.coordinates[0].length);
    return `<polygon points="${ring}" fill="${c}" fill-opacity="0.3" stroke="${c}" stroke-width="2" ${f.properties.origin === 'generated' ? 'stroke-dasharray="6 5"' : ''}/>
      <text x="${cx}" y="${cy}" fill="#e8eef7" font-size="12" text-anchor="middle">#${f.properties.rank ?? ''} ${esc(f.properties.dma_id.replace('DMA-', ''))}</text>`;
  }).join('');
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="100%" role="img" aria-label="Schematic DMA map">${polys}
    <text x="10" y="20" fill="#9aabc3" font-size="12">Schematic map (map library offline) – positions approximate</text></svg>`;
}
