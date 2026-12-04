// TODAY: Overview (summary + area tiles), Priority queue, Map.
import {
  api, esc, $, $$, fmt, kpi, table, pageHead, tabs, groupBadge, groupLegend, confBadge, reviewMark, feedBadge,
  checksCells, factorBars, evidenceList, cautionList, openWhyDrawer, idTag, GROUPS, CHECK_NAME, RULE_TITLE, getTheme,
} from '../ui.js';
import { priorityBars, riskMatrix, ensureLeaflet, colors, waterfallChart } from '../charts.js';
import { attachBasemap, savedChoice, pickerOptions } from '../tiles.js';

export function bindWhy(root) {
  $$('[data-why]', root).forEach((b) => b.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    openWhyDrawer(b.dataset.why, (d) => drawWaterfalls(d));
  }));
}
export function drawWaterfalls(root) {
  $$('canvas[data-waterfall]', root).forEach((c) => {
    try { waterfallChart(c, JSON.parse(c.dataset.waterfall)); } catch { /* ignore */ }
  });
}
const whyBtn = (id) => `<button class="btn sm" data-why="${esc(id)}">Why</button>`;
const areaCell = (q) => `${idTag(q.dma_id)}<div class="tiny muted">${esc(q.dma_name || '')}</div>`;

// ------------------------------------------------------------------ 01 Overview
export async function overview(el, param) {
  const tab = param === 'tiles' ? 'tiles' : 'summary';
  const o = await api.get('/api/v1/overview');
  const head = pageHead('Overview',
    `Data as of <b>${esc(o.data_clock)}</b> (${esc(o.data_clock_local)}). Ranking mode: ${esc(o.mode)}.`,
    '<a class="btn primary" href="#/queue">Open priority queue</a><a class="btn" href="#/tests">Test scenarios</a>');
  const t = tabs([{ id: 'summary', label: 'Summary', href: '#/overview' }, { id: 'tiles', label: 'Area tiles', href: '#/overview/tiles' }], tab);
  if (tab === 'tiles') return overviewTiles(el, head + t, o);

  const k = o.kpis || {};
  const cases = Object.entries(o.case_counts || {}).map(([s, n]) => `${n} ${s === 'detected' ? 'new' : s}`).join(', ') || 'none';
  const checks = Object.entries(o.roles || {});
  el.innerHTML = `${head}${t}
    <div class="grid g6">
      ${kpi('Needs action', k.active_items ?? '—', 'areas in an action group', (k.active_items || 0) > 0)}
      ${kpi('Needs review', k.review_required ?? '—', 'a person must sign off')}
      ${kpi('Stale-data areas', k.degraded_dmas ?? '—', 'stale, offline or estimated')}
      ${kpi('Open cases', k.open_cases ?? '—', esc(cases))}
      ${kpi('Free crew slots', k.crew_slots_free ?? '—', `${k.crews_dispatchable ?? 0} crew(s) can go now`)}
      ${kpi('Suspected extra loss', `${fmt.num(k.est_excess_nrw_kl_day, 0)} <small>kL/day</small>`, 'mid-point of the estimate')}
    </div>
    <div class="grid wide-left mt">
      <div class="card flush"><h3>Top of the queue <span class="right"><a href="#/queue">see all</a></span></h3>
        ${table([
    { label: '#', render: (q) => q.rank },
    { label: 'Area', render: areaCell },
    { label: 'What we see', render: (q) => esc(q.headline) },
    { label: 'Group', render: (q) => groupBadge(q.lane) },
    { label: 'Priority', align: 'right', render: (q) => fmt.num(q.priority_score, 1) },
    { label: 'Confidence', render: (q) => confBadge(q.confidence) },
    { label: 'Review', render: (q) => reviewMark(q.review_required) },
    { label: '', render: (q) => whyBtn(q.dma_id) },
  ], o.top_queue || [])}
      </div>
      <div class="card"><h3>Priority by area</h3><div class="chart-box tall"><canvas id="c-prio"></canvas></div>${groupLegend()}</div>
    </div>
    <div class="grid g2 mt">
      <div class="card"><h3>Alert for the #1 area (English / বাংলা)</h3>
        ${o.top_alert ? `<div class="plain-card">${esc(o.top_alert.card_en)}</div><div class="bn-card bn" lang="bn" style="margin-top:10px">${esc(o.top_alert.alert_bn)}</div>` : '<div class="empty">No areas loaded</div>'}
      </div>
      <div class="card"><h3>Conflicts and data problems</h3>
        ${(o.alerts || []).length ? o.alerts.map((a) => `<div class="rule ${esc(a.kind)}"><div class="flex between"><b>${esc(a.dma_id)} · ${esc(RULE_TITLE[a.policy] || a.name)}</b><span class="rid">${esc(a.policy)} · rank #${a.rank}</span></div><div class="small">${esc(a.detail)}</div></div>`).join('')
    : '<div class="empty">None. All checks agree and every feed is on time.</div>'}
      </div>
    </div>
    <div class="grid g3 mt">
      <div class="card flush"><h3>Checks running</h3>${table([
    { label: 'Check', render: ([n]) => esc(CHECK_NAME[n] || n) },
    { label: 'State', render: ([, v]) => (v.status === 'up' ? 'running' : '<span class="redtext">not running</span>') },
    { label: 'Detail', render: ([, v]) => `<span class="small muted">${esc(v.error || (v.duration_ms !== undefined ? `${v.duration_ms} ms` : ''))}</span>` },
  ], checks)}</div>
      <div class="card"><h3>Complaints in the last 24 h</h3>
        <div class="kv"><span class="k">Received</span><span>${k.reports_24h_raw ?? 0}</span>
        <span class="k">Distinct problems</span><span>${k.reports_24h_unique ?? 0} (repeats merged)</span>
        <span class="k">Language labels fixed</span><span>${k.language_label_mismatches ?? 0}</span>
        <span class="k">Bad rows refused</span><span>${k.ingest_rejections ?? '—'}</span></div>
        <div class="small muted" style="margin-top:10px"><a href="#/complaints">Open complaints</a></div>
      </div>
      <div class="card"><h3>What this tool will not do</h3>
        <div class="small">It suggests; people decide. It never sends a crew on its own, never changes a bill, never closes a valve and never accuses anyone of stealing water. Every action by a person is written to the <a href="#/audit">audit log</a>.</div>
      </div>
    </div>`;
  priorityBars($('#c-prio', el), (o.risk_by_dma || []).slice().sort((a, b) => b.priority_score - a.priority_score));
  bindWhy(el);
}

async function overviewTiles(el, head, o) {
  const rows = (o.risk_by_dma || []).slice().sort((a, b) => a.rank - b.rank);
  const q = await api.get('/api/v1/queue');
  const items = q.items || [];
  const tilesHtml = items.map((it) => `
      <div class="tile ${it.lane === 'investigate' ? 'act-red' : it.is_action ? 'act' : ''}" data-why="${esc(it.dma_id)}" title="Click for the reasons">
        <div class="top"><b>${esc(it.dma_id)}</b><span class="prio">${fmt.num(it.priority_score, 0)}</span></div>
        <div class="tiny muted">${esc(it.dma_name)} · rank #${it.rank}</div>
        <div class="small">${esc(it.headline)}</div>
        <div class="flex wrap">${groupBadge(it.lane)} ${confBadge(it.confidence)}</div>
        ${checksCells(it.role_signals)}
        <div class="flex between small"><span>leak chance <b>${fmt.pct(it.physical_loss_probability)}</b></span><span>${feedBadge(it.feed_status)}</span></div>
        <div class="small">review: ${reviewMark(it.review_required)}</div>
      </div>`).join('');
  el.innerHTML = `${head}
    <div class="grid g4" id="tiles">${tilesHtml}</div>
    <div class="grid g2 mt">
      <div class="card"><h3>How likely vs how much it matters</h3><div class="chart-box tall"><canvas id="c-matrix"></canvas></div>
        <div class="chart-note">Top right = likely and important. Red squares are in the "Investigate" group.</div></div>
      <div class="card flush"><h3>Signals by area</h3>${table([
    { label: 'Area', render: (r) => idTag(r.dma_id) },
    { label: 'Leak chance', align: 'right', render: (r) => fmt.pct(r.physical_loss_probability) },
    { label: 'Service trouble', align: 'right', render: (r) => fmt.num(r.service_disruption, 2) },
    { label: 'Impact', align: 'right', render: (r) => fmt.num(r.impact_score, 2) },
    { label: 'Confidence', render: (r) => confBadge(r.confidence) },
    { label: 'Group', render: (r) => groupBadge(r.lane) },
  ], rows)}</div>
    </div>`;
  riskMatrix($('#c-matrix', el), rows);
  bindWhy(el);
}

// ------------------------------------------------------------------ 02 Priority queue
export async function queue(el) {
  const data = await api.get('/api/v1/queue');
  let filter = 'all';
  const open = new Set();
  const draw = () => {
    let items = data.items || [];
    if (filter === 'action') items = items.filter((i) => i.is_action);
    if (filter === 'review') items = items.filter((i) => i.review_required);
    if (filter === 'stale') items = items.filter((i) => i.degraded);
    $('#q-body', el).innerHTML = items.map((it) => {
      const row = `<tr class="clickable ${open.has(it.dma_id) ? 'selected' : ''}" data-toggle="${esc(it.dma_id)}">
        <td><b>${it.rank}</b></td>
        <td>${areaCell(it)}</td>
        <td style="max-width:250px"><div>${esc(it.headline)}</div><div class="tiny muted">${esc(it.pattern_label)}</div></td>
        <td>${groupBadge(it.lane)}</td>
        <td class="num"><b>${fmt.num(it.priority_score, 1)}</b>${meter100(it.priority_score)}</td>
        <td style="min-width:210px">${checksCells(it.role_signals)}</td>
        <td>${confBadge(it.confidence)}<div class="small" style="margin-top:4px">review: ${reviewMark(it.review_required)}${it.degraded ? ' <span class="tag hatch">◌ stale</span>' : ''}</div></td>
        <td class="small" style="max-width:230px">${it.suggested_crew ? `${idTag(it.suggested_crew.crew_id)} ${esc(it.suggested_crew.crew_type.replace(/_/g, ' '))}<br>` : ''}<span class="muted">${esc(it.allocation_note || '—')}</span></td>
        <td class="nowrap">${it.case_id ? `<a href="#/cases/${esc(it.case_id)}">${esc(it.case_id)}</a>` : '<span class="dim">—</span>'}</td>
        <td>${whyBtn(it.dma_id)}</td></tr>`;
      const detail = open.has(it.dma_id) ? `<tr class="detail"><td></td><td colspan="9">
        <div class="grid g3">
          <div class="card"><h3>How the score is built <span class="right">${fmt.num(it.priority_score, 1)}</span></h3>${factorBars(it.factors)}</div>
          <div class="card"><h3>Main evidence</h3>${evidenceList((it.evidence || []).slice(0, 6))}</div>
          <div class="card"><h3>Next step</h3><div class="strong small">${esc(it.recommended_action)}</div><div class="sep"></div>${cautionList(it.caveats)}</div>
        </div></td></tr>` : '';
      return row + detail;
    }).join('') || '<tr><td colspan="10"><div class="empty">No areas match this filter</div></td></tr>';
    $$('[data-toggle]', el).forEach((tr) => tr.addEventListener('click', () => {
      const id = tr.dataset.toggle;
      if (open.has(id)) open.delete(id); else open.add(id);
      draw();
    }));
    bindWhy(el);
  };
  const n = (f) => (data.items || []).filter(f).length;
  el.innerHTML = `
    ${pageHead('Priority queue', `Every area, ranked by how likely a real loss is and how much it matters. Click a row to see the parts of the score. Data time ${esc(data.data_clock)}.`,
    '<a class="btn" href="#/cases/waiting">Assign crews</a>')}
    <div class="toolbar"><div class="seg" id="q-filter">
      <button data-f="all" class="on">All areas [${n(() => true)}]</button><button data-f="action">Needs action [${n((i) => i.is_action)}]</button>
      <button data-f="review">Needs review [${n((i) => i.review_required)}]</button><button data-f="stale">Stale data [${n((i) => i.degraded)}]</button>
    </div></div>
    <div class="card flush"><div class="table-wrap"><table class="t"><thead><tr>
      <th>#</th><th>Area</th><th>What we see</th><th>Group</th><th class="num">Priority</th><th>Checks (signal 0–1)</th><th>Confidence</th><th>Crew suggestion</th><th>Case</th><th></th>
    </tr></thead><tbody id="q-body"></tbody></table></div></div>
    <div class="help" style="margin-top:10px">Score = 40% chance of a real leak + 15% service trouble + 25% impact + 10% work-order deadline + 10% water lost, then adjusted by group.
      Crew suggestions are suggestions only; a person assigns every crew.</div>
    ${groupLegend()}`;
  $$('#q-filter button', el).forEach((b) => b.addEventListener('click', () => {
    filter = b.dataset.f;
    $$('#q-filter button', el).forEach((x) => x.classList.toggle('on', x === b));
    draw();
  }));
  draw();
}
const meter100 = (v) => `<div class="meter"><span style="width:${Math.max(0, Math.min(100, Number(v) || 0)).toFixed(0)}%"></span></div>`;

// ------------------------------------------------------------------ 03 Map
const DASH = { investigate: null, multi_cause: null, verify_reports: '6 4', degraded: '2 4', artifact: '1 5', watch: '8 6', monitor: '8 6' };

export async function map(el) {
  const [m, hasLeaflet] = await Promise.all([api.get('/api/v1/map'), ensureLeaflet()]);
  const feats = m.boundaries.features || [];
  el.innerHTML = `
    ${pageHead('Map', 'Each area is drawn in its group colour. A dashed grey outline means we drew a rough boundary ourselves (only 2 of 8 were supplied). Filled squares are hospitals, clinics and schools; small circles are complaints that came with a location. The background map switches to another free source by itself if one is blocked; you can also pick one under Map tiles.')}
    <div class="grid" style="grid-template-columns:minmax(0,1fr) 280px">
      <div>
        <div class="map-bar">
          <span id="map-status" class="small muted">${hasLeaflet ? 'Loading map tiles…' : 'The map library did not load, so this is a plain sketch.'}</span>
          ${hasLeaflet ? `<label class="small flex">Map tiles <select class="input" id="map-tiles">${pickerOptions(savedChoice())}</select></label>` : ''}
        </div>
        <div id="map"></div>
      </div>
      <div class="col">
        <div class="card flush"><h3>Areas by rank</h3>${table([
    { label: '#', render: (f) => f.properties.rank ?? '—' },
    { label: 'Area', render: (f) => `<a href="#" data-focus="${esc(f.properties.dma_id)}">${esc(f.properties.dma_id.replace('DMA-', ''))}</a>` },
    { label: 'Group', render: (f) => esc((GROUPS[f.properties.lane] || {}).sym || '') + ' ' + esc((GROUPS[f.properties.lane] || {}).label || '') },
  ], feats.slice().sort((a, b) => (a.properties.rank || 99) - (b.properties.rank || 99)))}</div>
        <div class="card"><h3>Key</h3>${groupLegend()}<div class="small muted" style="margin-top:8px">Solid outline = boundary supplied by the utility. Dashed = drawn by us (labelled "generated").</div></div>
      </div>
    </div>`;
  if (!hasLeaflet) { schematic($('#map', el), m); return; }
  const L = window.L;
  const c = colors();
  const lmap = L.map($('#map', el), { maxZoom: 19 }).setView([23.78, 90.39], 12);
  // Background tiles: free providers, no API key, switches by itself when one is blocked.
  const basemap = attachBasemap(L, lmap, {
    dark: getTheme() === 'dark',
    status: (text) => { const s = $('#map-status', el); if (s) s.textContent = text; },
  });
  basemap.set(savedChoice());
  $('#map-tiles', el).addEventListener('change', (e) => { basemap.choose(e.target.value); e.target.blur(); });
  const layers = {};
  const geo = L.geoJSON(m.boundaries, {
    style: (f) => {
      const p = f.properties;
      const color = c.group[p.lane] && p.lane !== 'monitor' ? c.group[p.lane] : c.muted;
      return { color: p.origin === 'generated' ? c.muted : color, weight: p.lane === 'investigate' ? 3 : 2, fillColor: color,
        fillOpacity: p.lane === 'monitor' ? 0.05 : 0.18, dashArray: p.origin === 'generated' ? '6 5' : DASH[p.lane] };
    },
    onEachFeature: (f, layer) => {
      const p = f.properties;
      const g = GROUPS[p.lane] || {};
      layers[p.dma_id] = layer;
      layer.bindTooltip(`${g.sym || ''} #${p.rank ?? '—'} ${p.dma_id.replace('DMA-', '')}`, { permanent: true, direction: 'center', className: 'map-label' });
      layer.bindPopup(`<b>${esc(p.dma_id)}</b><br>${esc(p.name)}<br><br>${esc(p.headline || '')}<br>
        rank #${p.rank ?? '—'} · priority ${fmt.num(p.priority_score, 1)}<br>${groupBadge(p.lane)} ${confBadge(p.confidence)}<br>
        pressure sensor: ${feedBadge(p.feed_status)} · review: ${reviewMark(p.review_required)}<br>
        <span class="tiny muted">boundary: ${p.origin === 'generated' ? 'drawn by us' : 'supplied'}</span><br><br>
        <button class="btn sm primary" data-why="${esc(p.dma_id)}">Why</button>
        <a class="btn sm" href="#/areas/${esc(p.dma_id)}">Area page</a>`);
    },
  }).addTo(lmap);
  (m.sites || []).forEach((s) => {
    L.marker([s.lat, s.lon], { icon: L.divIcon({ className: '', html: `<div style="width:10px;height:10px;background:${c.fg};border:2px solid ${c.bg}"></div>`, iconSize: [10, 10] }) })
      .bindTooltip(`${s.site_type}: ${s.name}`).addTo(lmap);
  });
  (m.reports || []).filter((r) => r.lat !== null && r.lat !== undefined).forEach((r) => {
    L.circleMarker([r.lat, r.lon], { radius: 4, color: c.fg, weight: 1, fillOpacity: 0 })
      .bindTooltip(`${r.report_id} · ${r.category} · ${r.dup_status || ''}`).addTo(lmap);
  });
  try { lmap.fitBounds(geo.getBounds(), { padding: [30, 30] }); } catch { /* ignore */ }
  lmap.on('popupopen', (e) => bindWhy(e.popup.getElement()));
  $$('[data-focus]', el).forEach((a) => a.addEventListener('click', (e) => {
    e.preventDefault();
    const layer = layers[a.dataset.focus];
    if (layer) { lmap.fitBounds(layer.getBounds(), { maxZoom: 15 }); layer.openPopup(); }
  }));
  setTimeout(() => lmap.invalidateSize(), 60);
}

function schematic(box, m) {
  const c = colors();
  const feats = m.boundaries.features || [];
  const pts = feats.flatMap((f) => f.geometry.coordinates[0]);
  if (!pts.length) { box.innerHTML = '<div class="empty">No boundaries</div>'; return; }
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const W = 900; const H = 600; const pad = 40;
  const sx = (x) => pad + ((x - x0) / (x1 - x0 || 1)) * (W - 2 * pad);
  const sy = (y) => H - pad - ((y - y0) / (y1 - y0 || 1)) * (H - 2 * pad);
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="100%" role="img" aria-label="Schematic map of the areas">
    ${feats.map((f) => {
    const ring = f.geometry.coordinates[0];
    const col = c.group[f.properties.lane] || c.muted;
    const cx = sx(ring.reduce((a, p) => a + p[0], 0) / ring.length);
    const cy = sy(ring.reduce((a, p) => a + p[1], 0) / ring.length);
    return `<polygon points="${ring.map((p) => `${sx(p[0]).toFixed(1)},${sy(p[1]).toFixed(1)}`).join(' ')}" fill="${col}" fill-opacity="0.15" stroke="${f.properties.origin === 'generated' ? c.muted : col}" stroke-width="2" ${f.properties.origin === 'generated' ? 'stroke-dasharray="6 5"' : ''}/>
      <text x="${cx}" y="${cy}" fill="${c.fg}" font-size="12" text-anchor="middle">#${f.properties.rank ?? ''} ${esc(f.properties.dma_id.replace('DMA-', ''))}</text>`;
  }).join('')}
    <text x="10" y="20" fill="${c.muted}" font-size="12">Rough sketch of the areas (map library not available).</text></svg>`;
}
