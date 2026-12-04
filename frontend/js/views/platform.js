// SYSTEM: Data intake, System health, Test scenarios.
import { api, esc, $, $$, fmt, kpi, table, pageHead, groupBadge, batchStatus, toast, errorText, idTag, CHECK_NAME } from '../ui.js';

const ENTITY_TEXT = {
  dma_master: 'Area list', dma_metrics: 'Daily meter readings', citizen_reports: 'Citizen complaints', work_orders: 'Work orders',
  pressure_events: 'Pressure events', critical_sites: 'Hospitals, clinics, schools', crews: 'Crew roster', landmark_gazetteer: 'Landmark names',
  dma_boundaries: 'Area boundaries', pressure_feed_status: 'Sensor status file', work_order_update: 'Work-order update',
  landmarks: 'Landmark names', sensor_status: 'Sensor status', metric_flag_overlays: 'Late-data flags',
  'pressure_feed_status.sensors': 'Sensor status file', 'pressure_feed_status.dma_metric_overlay': 'Sensor status file',
};
const ORIGIN_TEXT = (o) => (o === 'original' ? 'from the pack' : o === 'generated' ? 'generated' : (o || '').startsWith('scenario') ? `test ${o.split(':')[1] || ''}` : o);

// ------------------------------------------------------------------ 13 Data intake
export async function intake(el, param, ctx) {
  const [sum, batches, rej] = await Promise.all([
    api.get('/api/v1/ingest/summary'), api.get('/api/v1/ingest/batches?limit=300'), api.get('/api/v1/ingest/rejections?limit=300'),
  ]);
  const origins = Object.fromEntries((sum.metrics_by_origin || []).map((r) => [r.origin, r.n]));
  const scenarioRows = Object.entries(origins).filter(([k]) => k.startsWith('scenario') || k === 'holdout').reduce((a, [, v]) => a + v, 0);
  el.innerHTML = `
    ${pageHead('Data intake', `Every file is checked against the official schemas before it is stored. Bad rows are refused with a reason. Original rows are never edited, and generated history is always labelled. Feeds: <b>${sum.global_ingest_status === 'ok' ? 'on time' : 'some late'}</b>.`,
    '<button class="btn" id="btn-bad">Test with bad data</button>')}
    <div class="grid g6">
      ${kpi('Original readings', origins.original ?? 0, 'from the data pack')}
      ${kpi('Generated history', origins.generated ?? 0, '28 days per area, labelled')}
      ${kpi('Test-scenario rows', scenarioRows, 'added by test scenarios')}
      ${kpi('Files received', (batches.items || []).length, 'since the last reload')}
      ${kpi('Rows refused', (rej.items || []).length, 'each with a reason', (rej.items || []).length > 0)}
      ${kpi('Late-data flags', sum.table_counts?.metric_flag_overlays ?? 0, 'readings kept, marked late')}
    </div>
    <div class="grid wide-left mt">
      <div class="card flush"><h3>Files received</h3>${table([
    { label: 'When', render: (b) => fmt.short(b.started_at) },
    { label: 'What', render: (b) => esc(ENTITY_TEXT[b.entity] || b.entity) },
    { label: 'File', render: (b) => `<span class="small">${esc(b.source)}</span>` },
    { label: 'Source', render: (b) => `<span class="tag ${b.origin === 'generated' ? 'hatch' : ''}">${esc(ORIGIN_TEXT(b.origin))}</span>` },
    { label: 'Rows', align: 'right', key: 'rows_total' }, { label: 'Kept', align: 'right', key: 'accepted' },
    { label: 'Refused', align: 'right', render: (b) => (b.rejected ? `<b class="redtext">${b.rejected}</b>` : '0') },
    { label: 'Repeats', align: 'right', key: 'duplicates' },
    { label: 'Result', render: (b) => batchStatus(b.status) },
  ], batches.items)}</div>
      <div class="col">
        <div class="card"><h3>Upload a file</h3>
          <div class="field"><label>What is in the file</label><select class="input" id="up-entity">${(sum.entities || []).map((e) => `<option value="${esc(e)}" ${e === 'dma_metrics' ? 'selected' : ''}>${esc(ENTITY_TEXT[e] || e)}</option>`).join('')}</select></div>
          <div class="field"><label>CSV file</label><input class="input" type="file" id="up-file" accept=".csv,text/csv"></div>
          <div class="field"><label>Label for these rows</label><input class="input" id="up-origin" value="upload"></div>
          <button class="btn primary" id="up-go">Check and store</button>
          <div class="small" id="up-res" style="margin-top:8px"></div>
        </div>
        <div class="card flush"><h3>Rows per table</h3>${table([{ label: 'Table', render: ([k]) => esc(ENTITY_TEXT[k] || k) }, { label: 'Rows', align: 'right', render: ([, v]) => v }], Object.entries(sum.table_counts || {}))}</div>
      </div>
    </div>
    <div class="card flush mt"><h3>Rows refused and why</h3>${table([
    { label: 'File', render: (r) => esc(r.source) }, { label: 'Row', align: 'right', key: 'row_number' },
    { label: 'What', render: (r) => esc(ENTITY_TEXT[r.entity] || r.entity) },
    { label: 'Why it was refused', render: (r) => (r.reasons || []).map((x) => `<div class="small">× ${esc(x)}</div>`).join('') },
    { label: 'The row (free text hidden)', render: (r) => `<span class="tiny muted">${esc(JSON.stringify(r.raw))}</span>` },
  ], rej.items, { empty: 'No rows refused yet. Press "Test with bad data" to try the bad-data file.' })}</div>
    <div class="card flush mt"><h3>Readings per area and where they came from</h3>${table([
    { label: 'Area', render: (r) => idTag(r.dma_id) }, { label: 'Source', render: (r) => `<span class="tag ${r.origin === 'generated' ? 'hatch' : ''}">${esc(ORIGIN_TEXT(r.origin))}</span>` },
    { label: 'Rows', align: 'right', key: 'n' }, { label: 'First', render: (r) => fmt.short(r.first_ts) }, { label: 'Last', render: (r) => fmt.short(r.last_ts) },
  ], sum.metrics_by_dma)}</div>`;
  $('#btn-bad', el).addEventListener('click', async () => {
    try {
      const r = await api.post('/api/v1/scenarios/invalid/apply');
      const s = r.steps[0];
      toast(`Bad-data file: ${s.rejected} of ${s.rows_total} rows refused, ${s.accepted} kept`, s.accepted ? 'error' : '');
      ctx.rerender();
    } catch (err) { toast(errorText(err), 'error'); }
  });
  $('#up-go', el).addEventListener('click', async () => {
    const f = $('#up-file', el).files[0];
    if (!f) { toast('Choose a CSV file first', 'error'); return; }
    const fd = new FormData();
    fd.append('file', f);
    try {
      const r = await api.upload(`/api/v1/ingest/${encodeURIComponent($('#up-entity', el).value)}?origin=${encodeURIComponent($('#up-origin', el).value)}`, fd);
      $('#up-res', el).innerHTML = `${batchStatus(r.status)} ${r.accepted} kept · ${r.rejected} refused · ${r.duplicates} repeats`;
      toast('File stored and ranking recalculated');
      setTimeout(() => ctx.rerender(), 900);
    } catch (err) { $('#up-res', el).innerHTML = `<div class="error-box">${esc(errorText(err))}</div>`; }
  });
}

// ------------------------------------------------------------------ 14 System health
const FAULT_TEXT = {
  temporal_down: ['Turn off the flow-trend check', 'Ranking carries on with pressure and complaints; every item says the flow check is missing.'],
  hydraulic_down: ['Turn off the pressure check', 'Ranking carries on without pressure; confidence is capped and items need review.'],
  reports_down: ['Turn off the complaints check', 'Ranking carries on without complaints; the gap is shown on each item.'],
  model_down: ['Turn off the learned model', 'The flow check falls back to plain rules; items need review.'],
  fusion_down: ['Turn off the main ranking', 'A simple backup ranking takes over; every item needs review.'],
  db_down: ['Cut the database', 'Screens show the last saved picture, read-only; case actions and uploads are refused.'],
};

export async function health(el, param, ctx) {
  const [h, logs] = await Promise.all([api.get('/api/v1/system/health'), api.get('/api/v1/system/logs?limit=120')]);
  const runs = h.fusion?.runs || [];
  el.innerHTML = `
    ${pageHead('System health', `Database: <b>${h.database === 'ok' ? 'ok' : esc(h.database)}</b> · ranking: <b>${h.mode === 'fallback' ? 'backup' : 'normal'}</b> · picture on screen: <b>${h.snapshot_stale ? 'last saved (stale)' : 'live'}</b>`,
    '<a class="btn" href="/metrics" target="_blank">/metrics</a><a class="btn" href="/ready" target="_blank">/ready</a><a class="btn" href="/docs" target="_blank">API docs</a>')}
    <div class="card flush"><h3>Checks</h3>${table([
    { label: 'Check', render: ([k]) => esc(CHECK_NAME[k] || k) },
    { label: 'State', render: ([, v]) => (v.status === 'up' ? 'running' : '<span class="redtext">not running</span>') },
    { label: 'Last run', render: ([, v]) => `<span class="small muted">${esc(v.error || (v.duration_ms !== undefined ? `${v.duration_ms} ms` : ''))}</span>` },
  ], Object.entries(h.roles || {}))}</div>
    <div class="grid g2 mt">
      <div class="card"><h3>Break something on purpose</h3>
        <div class="small muted" style="margin-bottom:8px">For the resilience demo. Switch one off and watch the banners and the queue. Switch it back when done.</div>
        ${Object.keys(h.fault_descriptions || {}).map((k) => `<div class="flex between" style="padding:7px 0;border-bottom:1px dashed var(--line-2)">
          <div><b>${esc((FAULT_TEXT[k] || [k])[0])}</b><div class="small muted">${esc((FAULT_TEXT[k] || [null, h.fault_descriptions[k]])[1])}</div></div>
          <label class="switch" title="${esc(k)}"><input type="checkbox" data-fault="${esc(k)}" ${h.faults?.[k] ? 'checked' : ''}><span class="slider"></span></label></div>`).join('')}
        <button class="btn" id="faults-off" style="margin-top:10px">Switch everything back on</button>
      </div>
      <div class="card flush"><h3>Recent ranking runs</h3>${table([
    { label: 'When', render: (r) => fmt.short(r.at) }, { label: 'Why', render: (r) => esc(r.trigger) },
    { label: 'Mode', render: (r) => (r.mode === 'normal' ? 'normal' : '<span class="redtext">backup</span>') },
    { label: 'ms', align: 'right', key: 'duration_ms' }, { label: 'Action', align: 'right', key: 'active_items' },
    { label: 'Review', align: 'right', key: 'review_required' }, { label: 'Stale', align: 'right', key: 'degraded_dmas' },
  ], runs, { empty: 'No runs yet since the server started' })}</div>
    </div>
    <div class="grid g2 mt">
      <div class="card flush"><h3>Response times (last 2,000 calls per address)</h3>${table([
    { label: 'Address', render: (r) => `<span class="small">${esc(r.route)}</span>` }, { label: 'Calls', align: 'right', key: 'count' },
    { label: 'Typical ms', align: 'right', key: 'p50_ms' }, { label: 'Slow 5% ms', align: 'right', key: 'p95_ms' },
    { label: 'Slowest ms', align: 'right', key: 'max_ms' }, { label: 'Errors', align: 'right', key: 'errors_5xx' },
  ], h.latency, { empty: 'No traffic yet' })}</div>
      <div class="card"><h3>Versions and the model</h3><div class="kv">
        <span class="k">Learned model</span><span>${esc(h.model_card?.algorithm || '')} · ${h.model_card?.available ? 'running' : 'off'}</span>
        <span class="k">Held-out accuracy</span><span>${fmt.pct(h.model_card?.synthetic_holdout_accuracy, 1)} (trained in ${esc(h.model_card?.train_seconds)} s)</span>
        ${Object.entries(h.versions || {}).map(([k, v]) => `<span class="k">${esc(k)}</span><span>${esc(v)}</span>`).join('')}
        <span class="k">Data time</span><span>${esc(h.data_clock)}</span></div></div>
    </div>
    <div class="card mt"><h3>Event log (personal details hidden) <span class="right"><select class="input" id="log-filter" style="width:190px;padding:2px 6px">
      ${[['', 'everything'], ['fusion', 'ranking'], ['ingest', 'data intake'], ['audit', 'audit'], ['role', 'checks'], ['scenario', 'test scenarios'], ['fault', 'switches'], ['case', 'cases'], ['db', 'database'], ['model', 'model']]
    .map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></span></h3>
      <pre class="log" id="log-box">${esc((logs.items || []).map((e) => JSON.stringify(e)).join('\n'))}</pre></div>`;
  $$('[data-fault]', el).forEach((cb) => cb.addEventListener('change', async () => {
    try {
      await api.post('/api/v1/system/faults', { fault: cb.dataset.fault, enabled: cb.checked });
      toast(`${(FAULT_TEXT[cb.dataset.fault] || [cb.dataset.fault])[0]}: ${cb.checked ? 'ON' : 'back to normal'}`, cb.checked ? 'error' : '');
      await ctx.refreshMeta();
      ctx.rerender();
    } catch (err) { toast(errorText(err), 'error'); cb.checked = !cb.checked; }
  }));
  $('#faults-off', el).addEventListener('click', async () => {
    try { await api.post('/api/v1/system/faults', { fault: 'all_off' }); toast('Everything is back on'); await ctx.refreshMeta(); ctx.rerender(); } catch (err) { toast(errorText(err), 'error'); }
  });
  $('#log-filter', el).addEventListener('change', async (e) => {
    const r = await api.get(`/api/v1/system/logs?limit=200${e.target.value ? `&prefix=${e.target.value}` : ''}`);
    $('#log-box', el).textContent = (r.items || []).map((x) => JSON.stringify(x)).join('\n');
  });
}

// ------------------------------------------------------------------ 15 Test scenarios
const SCENARIO_TEXT = {
  A: ['Billing spike', 'Jatrabari (JTR-002): billed water jumps but water in stays flat. Should be called a likely data error – desk check, no crew.'],
  B: ['Complaint flood', '10 complaints about Dhanmondi 27 (DHN-003) in 18 minutes while the meters stay normal. Should merge into one problem, go to "Verify reports first", need review, and not be called a leak.'],
  C: ['Late pressure data', 'GUL-014 sensor late since 14:32, MDP-007 offline, DHN-003 fine. Should keep the last readings with their original times, mark the areas "Stale data, check", lower confidence and show the late-data banner.'],
  D: ['Heat plus a leak', 'Mirpur-10 (MDP-007) uses more water in the heat while its leak continues. Should show "Several causes" and estimate loss from the water balance only.'],
  E: ['Repair finished', 'Work order WO-8831 is closed as repaired. The linked case should close with full history, the owner kept, and GUL-014 should drop down the queue.'],
  holdout: ['Hidden leak check', 'BRD-005 gets a night-flow jump, UTT-011 stays normal. Afterwards press "Check against known cases" on Leak signals.'],
  invalid: ['Bad data', 'Six broken rows (negative number, bad time, unknown area, unknown flag, text instead of a number, missing area). All six should be refused with a reason.'],
};

function beforeAfter(before, after) {
  const b = Object.fromEntries((before || []).map((x) => [x.dma_id, x]));
  return table([
    { label: 'Rank', render: (a) => `#${a.rank}${b[a.dma_id] && b[a.dma_id].rank !== a.rank ? ` <span class="tiny muted">(was #${b[a.dma_id].rank})</span>` : ''}` },
    { label: 'Area', render: (a) => idTag(a.dma_id) },
    { label: 'What we see', render: (a) => `<span class="small">${esc(a.headline)}</span>` },
    { label: 'Group', render: (a) => `${groupBadge(a.lane)}${b[a.dma_id] && b[a.dma_id].lane !== a.lane ? `<div class="tiny muted">was ${esc(b[a.dma_id].lane.replace(/_/g, ' '))}</div>` : ''}` },
    { label: 'Priority', align: 'right', render: (a) => `${fmt.num(a.priority_score, 1)}${b[a.dma_id] ? `<div class="tiny muted">was ${fmt.num(b[a.dma_id].priority_score, 1)}</div>` : ''}` },
    { label: 'Confidence', align: 'right', render: (a) => `${fmt.pct(a.confidence)}${b[a.dma_id] ? `<div class="tiny muted">was ${fmt.pct(b[a.dma_id].confidence)}</div>` : ''}` },
    { label: 'Review', render: (a) => (a.review_required ? '<span class="yes">yes</span>' : '<span class="no">no</span>') },
  ], after);
}

export async function tests(el, param, ctx) {
  const d = await api.get('/api/v1/scenarios');
  el.innerHTML = `
    ${pageHead('Test scenarios', `Play the organisers' test files through the same pipeline as real data. Data time now: <b>${esc(d.data_clock)}</b>. Use "Start over" between tests.`,
    '<button class="btn danger" id="sc-reset">Start over (reload data)</button><button class="btn primary" id="sc-bc">Play B and C together</button>')}
    <div class="grid g3">
      ${(d.items || []).map((s) => {
    const [title, what] = SCENARIO_TEXT[s.id] || [s.title, s.expected];
    return `<div class="card">
        <div class="flex between"><b>${s.id.length === 1 ? `Scenario ${esc(s.id)}` : esc(s.id)}: ${esc(title)}</b><span class="tag ${s.applied ? 'inv' : 'dim'}" data-state="${esc(s.id)}">${s.applied ? 'played' : 'not played'}</span></div>
        <div class="small" style="margin:8px 0">${esc(what)}</div>
        <div class="tiny dim">${esc((s.files || []).join(', '))}</div>
        <button class="btn sm ${['B', 'C'].includes(s.id) ? 'primary' : ''}" data-play="${esc(s.id)}" style="margin-top:10px">Play ${esc(s.id)}</button>
      </div>`;
  }).join('')}
    </div>
    <div class="card mt"><h3>Result</h3><div id="sc-result" class="small muted">Play a scenario to see the queue before and after.</div></div>
    <div class="card mt"><h3>Same thing from the terminal</h3><pre class="log">python scripts/cli.py reset             # start over
python scripts/cli.py apply B           # or A, C, D, E, holdout, invalid
python scripts/cli.py replay B C        # start over, then B and C together
python scripts/cli.py queue             # ranked list
python scripts/cli.py explain DMA-DHN-003</pre></div>`;
  const show = (r, title) => {
    $('#sc-result', el).innerHTML = `<div class="strong" style="margin-bottom:6px">${esc(title)}</div>
      ${(r.steps || []).length ? `<div class="small" style="margin-bottom:8px">${r.steps.map((s) => `${esc(ENTITY_TEXT[s.entity] || s.entity || 'step')}: ${s.accepted ?? '—'} kept, ${s.rejected ?? 0} refused, ${s.duplicates ?? 0} repeats`).join('<br>')}</div>` : ''}
      <div class="small muted" style="margin-bottom:8px">Data time now ${esc(r.data_clock)}</div>
      ${beforeAfter(r.before, r.after)}`;
  };
  const run = async (fn, title) => {
    $('#sc-result', el).innerHTML = '<div class="loading">Running</div>';
    try {
      const r = await fn();
      await ctx.refreshMeta();
      show(r, title);
      toast(title);
      const played = r.applied || (r.scenario ? [r.scenario] : []);
      $$('[data-state]', el).forEach((t) => {
        const on = played.includes(t.dataset.state) || (r.scenario && t.classList.contains('inv') && !r.reset);
        t.textContent = on ? 'played' : 'not played';
        t.className = `tag ${on ? 'inv' : 'dim'}`;
      });
    } catch (err) {
      $('#sc-result', el).innerHTML = `<div class="error-box">${esc(errorText(err))}</div>`;
    }
  };
  $$('[data-play]', el).forEach((b) => b.addEventListener('click', () => run(() => api.post(`/api/v1/scenarios/${encodeURIComponent(b.dataset.play)}/apply`), `Scenario ${b.dataset.play} played`)));
  $('#sc-reset', el).addEventListener('click', () => run(async () => ({ ...(await api.post('/api/v1/scenarios/reset')), steps: [], applied: [] }), 'Started over: data reloaded from the pack'));
  $('#sc-bc', el).addEventListener('click', () => run(() => api.post('/api/v1/scenarios/replay', { ids: ['B', 'C'], reset: true }), 'Started over, then played B and C together'));
}
