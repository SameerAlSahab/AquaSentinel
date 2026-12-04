// App shell: navigation, router, top bar, degraded-mode banners, polling.
import { api, identity, esc, $, $$, toast, openModal, closeModal, modalOpen, errorText, closeDrawer } from './ui.js';
import { ensureChart, destroyCharts } from './charts.js';
import * as command from './views/command.js';
import * as intel from './views/intel.js';
import * as ops from './views/ops.js';
import * as platform from './views/platform.js';

const ROUTES = [
  { group: 'Command' },
  { id: 'dashboard', label: 'Executive Dashboard', ico: '◧', view: command.dashboard },
  { id: 'risk', label: 'Live Risk Overview', ico: '◉', view: command.risk },
  { id: 'queue', label: 'Investigation Queue', ico: '☰', view: command.queue },
  { id: 'map', label: 'DMA Map', ico: '⌖', view: command.map },
  { group: 'Intelligence' },
  { id: 'dmas', label: 'DMA Monitoring', ico: '▤', view: intel.dmas },
  { id: 'leaks', label: 'Leak Detection', ico: '◭', view: intel.leaks },
  { id: 'nrw', label: 'NRW Analytics', ico: '◔', view: intel.nrw },
  { id: 'pressure', label: 'Pressure Monitoring', ico: '◎', view: intel.pressure },
  { id: 'reports', label: 'Citizen Complaints', ico: '✉', view: intel.reports },
  { id: 'duplicates', label: 'Duplicate Detection', ico: '⧉', view: intel.duplicates },
  { id: 'explain', label: 'AI Explanation Panel', ico: '✦', view: intel.explain },
  { group: 'Operations' },
  { id: 'cases', label: 'Case Management', ico: '▣', view: ops.cases },
  { id: 'assign', label: 'Case Assignment', ico: '⇄', view: ops.assign },
  { id: 'crews', label: 'Crew Management', ico: '⚒', view: ops.crews },
  { id: 'audit', label: 'Audit History', ico: '≣', view: ops.audit },
  { group: 'Platform' },
  { id: 'ingest', label: 'Data Ingestion', ico: '⇩', view: platform.ingest },
  { id: 'health', label: 'System Health', ico: '♥', view: platform.health },
  { id: 'scenarios', label: 'Scenario Control', ico: '▶', view: platform.scenarios },
];
const byId = Object.fromEntries(ROUTES.filter((r) => r.id).map((r) => [r.id, r]));

const state = { meta: null, runId: null, route: null, param: null, rendering: false };

function renderNav() {
  $('#nav').innerHTML = ROUTES.map((r) => (r.group
    ? `<div class="nav-group">${esc(r.group)}</div>`
    : `<a href="#/${r.id}" data-route="${r.id}"><span class="ico">${r.ico}</span><span>${esc(r.label)}</span><span class="count" data-count="${r.id}" hidden></span></a>`)).join('');
}

function parseHash() {
  const h = (location.hash || '#/dashboard').replace(/^#\/?/, '');
  const [id, ...rest] = h.split('/');
  return { id: byId[id] ? id : 'dashboard', param: rest.length ? decodeURIComponent(rest.join('/')) : null };
}

export async function render() {
  const { id, param } = parseHash();
  state.route = id;
  state.param = param;
  const route = byId[id];
  $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === id));
  $('#page-title').textContent = route.label;
  destroyCharts();
  const el = $('#content');
  if (!state.rendering) el.innerHTML = '<div class="loading">Loading…</div>';
  state.rendering = true;
  try {
    await route.view(el, param, { meta: state.meta, rerender: render, refreshMeta });
  } catch (err) {
    el.innerHTML = `<div class="card"><h3>Could not load this view</h3><div class="caveat">${esc(errorText(err))}</div>
      <div class="small dim" style="margin-top:8px">If the database is unavailable the platform serves the cached snapshot; some views need the database.</div></div>`;
  } finally {
    state.rendering = false;
  }
}

function setPill(sel, cls, text) {
  const p = $(sel);
  p.className = `pill ${cls}`;
  p.querySelector('span:last-child').textContent = text;
}

function renderBanners(m) {
  const out = [];
  if (m.snapshot_stale) out.push(`<div class="banner critical">⛔ <b>Database unavailable</b> – read-only mode, serving the cached snapshot generated ${esc(m.generated_at || '')}. Case actions and ingest are disabled until it recovers.</div>`);
  if (m.mode === 'fallback') out.push('<div class="banner critical">⛔ <b>Fusion layer unavailable</b> – transparent fallback ranker active; every item requires manual review. No auto-dispatch.</div>');
  if (m.global_ingest_status && m.global_ingest_status !== 'ok') {
    const d = (m.degraded_dmas || []).join(', ') || 'none';
    out.push(`<div class="banner degraded">◌ <b>Ingest ${esc(m.global_ingest_status)}</b> – per-DMA degraded mode for: ${esc(d)}. Last-known readings and original timestamps retained; confidence lowered; no high-certainty claims on stale data.</div>`);
  } else if ((m.degraded_dmas || []).length) {
    out.push(`<div class="banner degraded">◌ <b>Degraded data</b> for ${esc(m.degraded_dmas.join(', '))} – confidence lowered for these DMAs.</div>`);
  }
  const down = Object.entries(m.roles || {}).filter(([, v]) => v && v.status === 'down').map(([k]) => k);
  if (down.length) out.push(`<div class="banner warning">⚠ <b>Role(s) unavailable:</b> ${esc(down.join(', '))} – fusing the remaining roles; gaps are shown on every affected item.</div>`);
  const activeFaults = Object.entries(m.faults || {}).filter(([, v]) => v).map(([k]) => k);
  if (activeFaults.length) out.push(`<div class="banner info">🧪 Fault injection active: <b>${esc(activeFaults.join(', '))}</b> (System Health → Resilience).</div>`);
  $('#banners').innerHTML = out.join('');
}

async function refreshMeta() {
  try {
    const m = await api.get('/api/v1/meta');
    state.meta = m;
    $('#clock-utc').textContent = (m.data_clock || '—').replace('T', ' ');
    $('#clock-local').textContent = (m.data_clock_local || '—').replace(' BST', '');
    setPill('#pill-ingest', m.global_ingest_status === 'ok' ? '' : 'warn', `ingest: ${m.global_ingest_status}`);
    setPill('#pill-mode', m.snapshot_stale || m.mode === 'fallback' ? 'bad' : '', m.snapshot_stale ? 'DB: read-only' : `fusion: ${m.mode}`);
    renderBanners(m);
    const s = m.summary || {};
    const setCount = (id, n) => { const c = document.querySelector(`[data-count="${id}"]`); if (!c) return; c.hidden = !n; c.textContent = n; };
    setCount('queue', s.active_items);
    setCount('pressure', s.degraded_dmas);
    const changed = state.runId && m.run_id !== state.runId;
    state.runId = m.run_id;
    return changed;
  } catch (err) {
    setPill('#pill-mode', 'bad', 'API unreachable');
    return false;
  }
}

function userIsBusy() {
  const a = document.activeElement;
  return modalOpen() || (a && ['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName));
}

async function poll() {
  const changed = await refreshMeta();
  if (changed && !userIsBusy() && !state.rendering) {
    state.rendering = true;
    try { await render(); } finally { state.rendering = false; }
  }
}

function openSettings() {
  const m = openModal(`<h2>Operator identity</h2>
    <div class="small dim" style="margin-bottom:12px">Recorded as the actor on every case action and audit entry. Use synthetic names only.</div>
    <div class="field"><label>Name</label><input class="input" id="set-actor" value="${esc(identity.actor)}"></div>
    <div class="field"><label>Role</label><select class="input" id="set-role">
      ${['coordinator', 'crew_lead', 'nrw_analyst', 'supervisor'].map((r) => `<option ${r === identity.role ? 'selected' : ''}>${r}</option>`).join('')}
    </select></div>
    <div class="field"><label>Admin token (only if the server sets ADMIN_TOKEN)</label><input class="input" id="set-token" type="password" value="${esc(identity.token)}"></div>
    <div class="flex"><button class="btn primary" id="set-save">Save</button><button class="btn" data-close>Cancel</button></div>`);
  $('#set-save', m).addEventListener('click', () => {
    identity.actor = $('#set-actor', m).value.trim() || 'operator';
    identity.role = $('#set-role', m).value;
    identity.token = $('#set-token', m).value.trim();
    closeModal();
    toast(`Acting as ${identity.actor} (${identity.role})`, 'ok');
  });
}

async function boot() {
  renderNav();
  $('#modal-back').addEventListener('click', closeModal);
  $('#drawer-back').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeModal(); closeDrawer(); } });
  $('#btn-settings').addEventListener('click', openSettings);
  $('#btn-refresh').addEventListener('click', async () => {
    try {
      const r = await api.post('/api/v1/fusion/run');
      toast(`Fusion re-run ${r.run_id} · ${r.duration_ms} ms · mode ${r.mode}`, 'ok');
      await refreshMeta();
      await render();
    } catch (err) { toast(errorText(err), 'error'); }
  });
  window.addEventListener('hashchange', render);
  await ensureChart();
  await refreshMeta();
  await render();
  setInterval(poll, 10000);
}

boot();
