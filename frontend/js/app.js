// App shell: numbered menu, router, top bar, banners, theme switch, polling.
import {
  api, identity, esc, $, $$, toast, openModal, closeModal, modalOpen, errorText, closeDrawer, getTheme, setTheme, CHECK_NAME,
} from './ui.js';
import { ensureChart, destroyCharts } from './charts.js';
import * as today from './views/command.js';
import * as investigate from './views/intel.js';
import * as work from './views/ops.js';
import * as system from './views/platform.js';

const MENU = [
  { group: 'Today' },
  { id: 'overview', label: 'Overview', view: today.overview },
  { id: 'queue', label: 'Priority queue', view: today.queue, count: 'active_items' },
  { id: 'map', label: 'Map', view: today.map },
  { group: 'Investigate' },
  { id: 'areas', label: 'Areas (DMAs)', view: investigate.areas },
  { id: 'leaks', label: 'Leak signals', view: investigate.leaks },
  { id: 'balance', label: 'Water balance', view: investigate.balance },
  { id: 'pressure', label: 'Pressure', view: investigate.pressure, count: 'degraded_dmas' },
  { id: 'complaints', label: 'Complaints', view: investigate.complaints },
  { id: 'why', label: 'Why this rank', view: investigate.why },
  { group: 'Work' },
  { id: 'cases', label: 'Cases', view: work.cases },
  { id: 'crews', label: 'Crews', view: work.crews },
  { id: 'audit', label: 'Audit log', view: work.audit },
  { group: 'System' },
  { id: 'intake', label: 'Data intake', view: system.intake },
  { id: 'health', label: 'System health', view: system.health },
  { id: 'tests', label: 'Test scenarios', view: system.tests },
];
const PAGES = MENU.filter((m) => m.id);
const byId = Object.fromEntries(PAGES.map((m) => [m.id, m]));
// old links keep working
const ALIASES = {
  dashboard: ['overview'], risk: ['overview', 'tiles'], dmas: ['areas'], nrw: ['balance'], reports: ['complaints'],
  duplicates: ['complaints', 'repeats'], explain: ['why'], assign: ['cases', 'waiting'], ingest: ['intake'], scenarios: ['tests'],
};

const state = { meta: null, runId: null, rendering: false };

function renderMenu() {
  let n = 0;
  $('#nav').innerHTML = MENU.map((m) => {
    if (m.group) return `<div class="nav-group">${esc(m.group)}</div>`;
    n += 1;
    return `<a href="#/${m.id}" data-route="${m.id}"><span class="no">${String(n).padStart(2, '0')}</span><span>${esc(m.label)}</span><span class="count" data-count="${m.id}"></span></a>`;
  }).join('');
}

function parseHash() {
  const parts = (location.hash || '#/overview').replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  let [id, ...rest] = parts.length ? parts : ['overview'];
  if (ALIASES[id]) {
    const [target, tab] = ALIASES[id];
    id = target;
    if (tab && !rest.length) rest = [tab];
  }
  return { id: byId[id] ? id : 'overview', param: rest.length ? rest.join('/') : null };
}

export async function render() {
  const { id, param } = parseHash();
  const page = byId[id];
  $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === id));
  $('#page-title').textContent = page.label;
  document.title = `${page.label} – AquaSentinel`;
  destroyCharts();
  const el = $('#content');
  if (!state.rendering) el.innerHTML = '<div class="loading">Loading</div>';
  state.rendering = true;
  try {
    await page.view(el, param, { meta: state.meta, rerender: render, refreshMeta });
  } catch (err) {
    el.innerHTML = `<div class="card"><h3>This page could not load</h3><div class="error-box">${esc(errorText(err))}</div>
      <div class="small muted" style="margin-top:8px">If the database is down, pages that read cases or uploads wait for it. The queue, map and "Why this rank" keep working from the last saved picture.</div></div>`;
  } finally {
    state.rendering = false;
  }
}

function renderBanners(m) {
  const out = [];
  if (m.snapshot_stale) {
    out.push(`<div class="banner critical">!! <b>Database is down.</b> You are looking at the last saved picture (${esc(m.generated_at || '')}). Cases and uploads are paused until it is back.</div>`);
  }
  if (m.mode === 'fallback') {
    out.push('<div class="banner critical">!! <b>The main ranking is not running.</b> A simple backup ranking is in use. Treat every item as needing a person to review it.</div>');
  }
  const late = (m.degraded_dmas || []).join(', ');
  if (m.global_ingest_status && m.global_ingest_status !== 'ok') {
    out.push(`<div class="banner stale">◌ <b>Some data is late</b> (${esc(late || 'see Pressure')}). We keep the last good readings with their original times, lower our confidence, and ask a person to check before acting.</div>`);
  } else if (late) {
    out.push(`<div class="banner stale">◌ <b>Stale or estimated data</b> for ${esc(late)}. Confidence is lowered for these areas.</div>`);
  }
  const down = Object.entries(m.roles || {}).filter(([, v]) => v && v.status === 'down').map(([k]) => CHECK_NAME[k] || k);
  if (down.length) {
    out.push(`<div class="banner warning"><b>Not running:</b> ${esc(down.join(', '))}. The ranking uses the other checks, and every affected item says what is missing.</div>`);
  }
  const tests = Object.entries(m.faults || {}).filter(([, v]) => v).map(([k]) => k);
  if (tests.length) out.push(`<div class="banner info">Test switches on: ${esc(tests.join(', '))} — turn them off in <a href="#/health">System health</a>.</div>`);
  $('#banners').innerHTML = out.join('');
}

async function refreshMeta() {
  try {
    const m = await api.get('/api/v1/meta');
    state.meta = m;
    $('#clock-utc').textContent = m.data_clock ? `${m.data_clock.replace('T', ' ')}` : '—';
    $('#clock-local').textContent = (m.data_clock_local || '—').replace(' BST', '');
    const data = $('#pill-data');
    data.textContent = `■ data: ${m.global_ingest_status === 'ok' ? 'ok' : 'late'}`;
    data.className = `pill ${m.global_ingest_status === 'ok' ? '' : 'warn'}`;
    const rank = $('#pill-rank');
    rank.textContent = `■ ranking: ${m.snapshot_stale ? 'read-only' : m.mode === 'fallback' ? 'backup' : 'normal'}`;
    rank.className = `pill ${m.snapshot_stale || m.mode === 'fallback' ? 'bad' : ''}`;
    renderBanners(m);
    const s = m.summary || {};
    PAGES.filter((p) => p.count).forEach((p) => {
      const c = document.querySelector(`[data-count="${p.id}"]`);
      if (c) c.textContent = s[p.count] ? `[${s[p.count]}]` : '';
    });
    const changed = state.runId && m.run_id !== state.runId;
    state.runId = m.run_id;
    return changed;
  } catch {
    const rank = $('#pill-rank');
    rank.textContent = '■ server: unreachable';
    rank.className = 'pill bad';
    return false;
  }
}

function busy() {
  const a = document.activeElement;
  return modalOpen() || (a && ['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName));
}

async function poll() {
  const changed = await refreshMeta();
  if (changed && !busy() && !state.rendering) {
    state.rendering = true;
    try { await render(); } finally { state.rendering = false; }
  }
}

function themeButton() { $('#btn-theme').textContent = getTheme() === 'dark' ? 'Light' : 'Dark'; }

function openMe() {
  const m = openModal(`<h2>Who is using this screen</h2>
    <div class="small muted" style="margin-bottom:12px">Your name and role are written into the audit log with every action you take. Use made-up names in demos.</div>
    <div class="field"><label>Name</label><input class="input" id="me-name" value="${esc(identity.actor)}"></div>
    <div class="field"><label>Role</label><select class="input" id="me-role">
      ${[['coordinator', 'Coordinator (ranks and assigns)'], ['crew_lead', 'Crew lead (accepts and works the job)'], ['nrw_analyst', 'NRW analyst (checks data problems)'], ['supervisor', 'Supervisor (handles escalations)']]
    .map(([v, t]) => `<option value="${v}" ${v === identity.role ? 'selected' : ''}>${esc(t)}</option>`).join('')}
    </select></div>
    <div class="field"><label>Admin token (only if the server was started with ADMIN_TOKEN)</label><input class="input" id="me-token" type="password" value="${esc(identity.token)}"></div>
    <div class="flex"><button class="btn primary" id="me-save">Save</button><button class="btn" data-close>Cancel</button></div>`);
  $('#me-save', m).addEventListener('click', () => {
    identity.actor = $('#me-name', m).value.trim() || 'operator';
    identity.role = $('#me-role', m).value;
    identity.token = $('#me-token', m).value.trim();
    closeModal();
    toast(`Working as ${identity.actor} (${identity.role.replace(/_/g, ' ')})`);
  });
}

async function boot() {
  renderMenu();
  themeButton();
  $('#modal-back').addEventListener('click', closeModal);
  $('#drawer-back').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeModal(); closeDrawer(); } });
  $('#btn-me').addEventListener('click', openMe);
  $('#btn-theme').addEventListener('click', () => {
    setTheme(getTheme() === 'dark' ? 'light' : 'dark');
    themeButton();
    render();
  });
  $('#btn-refresh').addEventListener('click', async () => {
    try {
      const r = await api.post('/api/v1/fusion/run');
      toast(`Recalculated in ${r.duration_ms} ms`);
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
