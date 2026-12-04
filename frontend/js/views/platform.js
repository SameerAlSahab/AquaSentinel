// Platform views: Data Ingestion Monitoring, System Health (observability + resilience), Scenario Control.
import { api, esc, $, $$, fmt, kpi, table, statusBadge, laneBadge, toast, errorText } from '../ui.js';
import { pageHead } from './command.js';

// ------------------------------------------------------------------- Data Ingestion
export async function ingest(el, param, ctx) {
  const [sum, batches, rej] = await Promise.all([
    api.get('/api/v1/ingest/summary'), api.get('/api/v1/ingest/batches?limit=300'), api.get('/api/v1/ingest/rejections?limit=300'),
  ]);
  const origins = Object.fromEntries((sum.metrics_by_origin || []).map((r) => [r.origin, r.n]));
  el.innerHTML = `
    ${pageHead('Data Ingestion Monitoring', `Schema-validated CSV/JSON ingest against Data_Pack/schemas · invalid rows rejected and logged · originals never modified · global ingest status <b>${esc(sum.global_ingest_status)}</b>`,
    '<button class="btn" id="btn-invalid">Run invalid-ingest test</button>')}
    <div class="grid g6">
      ${kpi('Original metric rows', origins.original ?? 0, 'from samples/dma_metrics.csv')}
      ${kpi('Generated rows', origins.generated ?? 0, 'labelled origin=generated', 'warning')}
      ${kpi('Scenario rows', Object.entries(origins).filter(([k]) => k.startsWith('scenario')).reduce((a, [, v]) => a + v, 0), 'replayed overlays')}
      ${kpi('Batches', (batches.items || []).length, 'this epoch')}
      ${kpi('Rejected rows', (rej.items || []).length, 'logged with reasons', 'critical')}
      ${kpi('Flag overlays', sum.table_counts?.metric_flag_overlays ?? 0, 'flags applied, values retained')}
    </div>
    <div class="grid g3" style="margin-top:14px">
      <div class="card span2 flush"><h3>Ingest batches</h3>${table([
    { label: 'Batch', render: (b) => `<span class="mono tiny">${esc(b.batch_id)}</span>` },
    { label: 'Entity', render: (b) => `<span class="tag">${esc(b.entity)}</span>` },
    { label: 'Source', render: (b) => `<span class="small">${esc(b.source)}</span>` },
    { label: 'Origin', render: (b) => `<span class="badge ${b.origin === 'generated' ? 'warning' : b.origin?.startsWith('scenario') ? 'info' : 'outline'}">${esc(b.origin)}</span>` },
    { label: 'Rows', align: 'right', key: 'rows_total' }, { label: 'OK', align: 'right', key: 'accepted' },
    { label: 'Rejected', align: 'right', render: (b) => (b.rejected ? `<b style="color:#ff9d9d">${b.rejected}</b>` : '0') },
    { label: 'Dup', align: 'right', key: 'duplicates' }, { label: 'Warn', align: 'right', key: 'warnings' },
    { label: 'Status', render: (b) => statusBadge(b.status) },
  ], batches.items)}</div>
      <div class="col">
        <div class="card"><h3>Upload a file</h3>
          <div class="field"><label>Entity (schema)</label><select class="input" id="up-entity">${(sum.entities || []).map((e) => `<option>${esc(e)}</option>`).join('')}</select></div>
          <div class="field"><label>CSV file</label><input class="input" type="file" id="up-file" accept=".csv,text/csv"></div>
          <div class="field"><label>Origin label</label><input class="input" id="up-origin" value="upload"></div>
          <button class="btn primary" id="up-go">Validate & ingest</button>
          <div class="small" id="up-res" style="margin-top:8px"></div>
        </div>
        <div class="card flush"><h3>Rows per table</h3>${table([{ label: 'Table', render: ([k]) => `<span class="tag">${esc(k)}</span>` }, { label: 'Rows', align: 'right', render: ([, v]) => v }], Object.entries(sum.table_counts || {}))}</div>
      </div>
    </div>
    <div class="card flush" style="margin-top:14px"><h3>Rejected rows (reasons logged; free text redacted)</h3>${table([
    { label: 'Batch', render: (r) => `<span class="mono tiny">${esc(r.batch_id)}</span>` },
    { label: 'Entity', render: (r) => `<span class="tag">${esc(r.entity)}</span>` }, { label: 'Source', key: 'source' },
    { label: 'Row', align: 'right', key: 'row_number' },
    { label: 'Reasons', render: (r) => (r.reasons || []).map((x) => `<div class="small" style="color:#ffc2c2">✕ ${esc(x)}</div>`).join('') },
    { label: 'Raw (redacted)', render: (r) => `<span class="mono tiny">${esc(JSON.stringify(r.raw))}</span>` },
  ], rej.items, { empty: 'No rejections yet – run the invalid-ingest test' })}</div>
    <div class="card flush" style="margin-top:14px"><h3>Metric rows by DMA and origin (history extension)</h3>${table([
    { label: 'DMA', key: 'dma_id' }, { label: 'Origin', render: (r) => `<span class="badge ${r.origin === 'generated' ? 'warning' : 'outline'}">${esc(r.origin)}</span>` },
    { label: 'Rows', align: 'right', key: 'n' }, { label: 'First', render: (r) => `<span class="mono small">${fmt.short(r.first_ts)}</span>` }, { label: 'Last', render: (r) => `<span class="mono small">${fmt.short(r.last_ts)}</span>` },
  ], sum.metrics_by_dma)}</div>`;
  $('#btn-invalid', el).addEventListener('click', async () => {
    try {
      const r = await api.post('/api/v1/scenarios/invalid/apply');
      const s = r.steps[0];
      toast(`invalid_ingest.csv: ${s.rejected} rejected, ${s.accepted} accepted`, s.accepted ? 'error' : 'ok');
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
      $('#up-res', el).innerHTML = `${statusBadge(r.status)} ${r.accepted} accepted · ${r.rejected} rejected · ${r.duplicates} duplicates`;
      toast('Ingest complete – fusion re-run', 'ok');
      setTimeout(() => ctx.rerender(), 800);
    } catch (err) { $('#up-res', el).innerHTML = `<span class="caveat">${esc(errorText(err))}</span>`; }
  });
}

// ------------------------------------------------------------------- System Health
export async function health(el, param, ctx) {
  const h = await api.get('/api/v1/system/health');
  const logs = await api.get('/api/v1/system/logs?limit=120');
  const roles = Object.entries(h.roles || {});
  const runs = h.fusion?.runs || [];
  el.innerHTML = `
    ${pageHead('System Health & Resilience', `Database <b>${esc(h.database)}</b> · fusion mode <b>${esc(h.mode)}</b> · snapshot ${h.snapshot_stale ? '<b style="color:#ff9d9d">STALE (cached)</b>' : 'fresh'}`,
    '<a class="btn" href="/metrics" target="_blank">Prometheus /metrics</a><a class="btn" href="/ready" target="_blank">/ready</a><a class="btn" href="/docs" target="_blank">API docs</a>')}
    <div class="grid g6">
      ${roles.map(([k, v]) => kpi(k, v.status === 'up' ? '● up' : '✕ down', esc(v.error || (v.duration_ms !== undefined ? `${v.duration_ms} ms` : '')), v.status === 'up' ? 'good' : 'critical')).join('')}
    </div>
    <div class="grid g2" style="margin-top:14px">
      <div class="card"><h3>Resilience – fault injection</h3>
        <div class="small dim" style="margin-bottom:10px">Toggle a failure and watch the platform degrade safely: remaining roles are fused and the gap is surfaced, the model falls back to rules, the fusion layer falls back to a transparent ranker, or the UI goes read-only on a cached snapshot.</div>
        ${Object.entries(h.fault_descriptions || {}).map(([k, desc]) => `<div class="flex between" style="padding:7px 0;border-bottom:1px dashed var(--border)">
          <div><b class="mono small">${esc(k)}</b><div class="small dim">${esc(desc)}</div></div>
          <label class="switch"><input type="checkbox" data-fault="${esc(k)}" ${h.faults?.[k] ? 'checked' : ''}><span class="slider"></span></label></div>`).join('')}
        <button class="btn" id="faults-off" style="margin-top:10px">All faults off</button>
      </div>
      <div class="card flush"><h3>Fusion runs</h3>${table([
    { label: 'Run', render: (r) => `<span class="mono tiny">${esc(r.run_id)}</span>` }, { label: 'Trigger', key: 'trigger' },
    { label: 'Mode', render: (r) => (r.mode === 'normal' ? '<span class="badge good">normal</span>' : '<span class="badge critical">fallback</span>') },
    { label: 'ms', align: 'right', key: 'duration_ms' }, { label: 'Data clock', render: (r) => `<span class="mono tiny">${esc(r.data_clock)}</span>` },
    { label: 'Active', align: 'right', key: 'active_items' }, { label: 'Review', align: 'right', key: 'review_required' }, { label: 'Degraded', align: 'right', key: 'degraded_dmas' },
  ], runs, { empty: 'No runs recorded in this process yet' })}</div>
    </div>
    <div class="grid g2" style="margin-top:14px">
      <div class="card flush"><h3>API latency (in-process, last 2,000 requests per route)</h3>${table([
    { label: 'Route', render: (r) => `<span class="mono small">${esc(r.route)}</span>` }, { label: 'Count', align: 'right', key: 'count' },
    { label: 'p50 ms', align: 'right', key: 'p50_ms' }, { label: 'p95 ms', align: 'right', key: 'p95_ms' }, { label: 'p99 ms', align: 'right', key: 'p99_ms' },
    { label: 'max ms', align: 'right', key: 'max_ms' }, { label: '5xx', align: 'right', key: 'errors_5xx' },
  ], h.latency, { empty: 'No traffic yet' })}</div>
      <div class="card"><h3>Model card & versions</h3><div class="kv">
        <span class="k">Model</span><span>${esc(h.model_card?.algorithm || '')} · ${h.model_card?.available ? 'available' : 'unavailable'}</span>
        <span class="k">Synthetic accuracy</span><span>${fmt.pct(h.model_card?.synthetic_holdout_accuracy, 1)} (train ${esc(h.model_card?.train_seconds)} s)</span>
        ${Object.entries(h.versions || {}).map(([k, v]) => `<span class="k">${esc(k)}</span><span class="mono small">${esc(v)}</span>`).join('')}
        <span class="k">Data clock</span><span class="mono small">${esc(h.data_clock)}</span>
        <span class="k">Ingest status</span><span>${esc(h.global_ingest_status)}</span></div></div>
    </div>
    <div class="card" style="margin-top:14px"><h3>Structured event log (PII-redacted) <span class="right"><select class="input" id="log-prefix" style="width:200px;padding:4px 8px">
      ${['', 'fusion', 'ingest', 'audit', 'role', 'scenario', 'fault', 'case', 'db', 'model'].map((p) => `<option value="${p}">${p || 'all events'}</option>`).join('')}</select></span></h3>
      <pre class="log" id="log-box">${esc((logs.items || []).map((e) => JSON.stringify(e)).join('\n'))}</pre></div>`;
  $$('[data-fault]', el).forEach((cb) => cb.addEventListener('change', async () => {
    try {
      await api.post('/api/v1/system/faults', { fault: cb.dataset.fault, enabled: cb.checked });
      toast(`${cb.dataset.fault} ${cb.checked ? 'ON' : 'off'}`, cb.checked ? 'error' : 'ok');
      await ctx.refreshMeta();
      ctx.rerender();
    } catch (err) { toast(errorText(err), 'error'); cb.checked = !cb.checked; }
  }));
  $('#faults-off', el).addEventListener('click', async () => {
    try { await api.post('/api/v1/system/faults', { fault: 'all_off' }); toast('All faults cleared', 'ok'); await ctx.refreshMeta(); ctx.rerender(); } catch (err) { toast(errorText(err), 'error'); }
  });
  $('#log-prefix', el).addEventListener('change', async (e) => {
    const r = await api.get(`/api/v1/system/logs?limit=200${e.target.value ? `&prefix=${e.target.value}` : ''}`);
    $('#log-box', el).textContent = (r.items || []).map((x) => JSON.stringify(x)).join('\n');
  });
}

// ------------------------------------------------------------------- Scenario Control
function diffTable(before, after) {
  const b = Object.fromEntries((before || []).map((x) => [x.dma_id, x]));
  return table([
    { label: 'Rank', render: (a) => `<b>#${a.rank}</b>${b[a.dma_id] && b[a.dma_id].rank !== a.rank ? `<span class="tiny dim"> (was #${b[a.dma_id].rank})</span>` : ''}` },
    { label: 'DMA', render: (a) => `<span class="tag">${esc(a.dma_id)}</span>` },
    { label: 'Headline', render: (a) => `<span class="small">${esc(a.headline)}</span>` },
    { label: 'Lane', render: (a) => `${laneBadge(a.lane)}${b[a.dma_id] && b[a.dma_id].lane !== a.lane ? `<div class="tiny dim">was ${esc(b[a.dma_id].lane)}</div>` : ''}` },
    { label: 'Priority', align: 'right', render: (a) => `${fmt.num(a.priority_score, 1)}${b[a.dma_id] ? `<div class="tiny dim">was ${fmt.num(b[a.dma_id].priority_score, 1)}</div>` : ''}` },
    { label: 'Confidence', align: 'right', render: (a) => `${fmt.pct(a.confidence)}${b[a.dma_id] ? `<div class="tiny dim">was ${fmt.pct(b[a.dma_id].confidence)}</div>` : ''}` },
    { label: 'Review', render: (a) => (a.review_required ? '<span class="badge serious">⚑</span>' : '') },
  ], after);
}

export async function scenarios(el, param, ctx) {
  const d = await api.get('/api/v1/scenarios');
  el.innerHTML = `
    ${pageHead('Scenario Control', `Replay Data_Pack/scenarios through the same ingest → roles → fusion pipeline · data clock <span class="mono">${esc(d.data_clock)}</span> · ingest ${esc(d.global_ingest_status)}`,
    '<button class="btn danger" id="sc-reset">Reset to baseline</button><button class="btn primary" id="sc-bc">Replay B + C on one baseline</button>')}
    <div class="grid g3">
      ${(d.items || []).map((s) => `<div class="card">
        <div class="flex between"><b>${esc(s.id.length === 1 ? 'Scenario ' + s.id : s.id)}</b>${s.applied ? '<span class="badge good">applied</span>' : '<span class="badge outline">not applied</span>'}</div>
        <div class="hl" style="margin:6px 0">${esc(s.title)}</div>
        <div class="small dim">${esc(s.expected)}</div>
        <div class="tiny dim mono" style="margin-top:6px">${esc((s.files || []).join(', '))}</div>
        <button class="btn sm ${['B', 'C'].includes(s.id) ? 'primary' : ''}" data-apply="${esc(s.id)}" style="margin-top:10px">Apply ${esc(s.id)}</button>
      </div>`).join('')}
    </div>
    <div class="card" style="margin-top:14px"><h3>Result</h3><div id="sc-result" class="dim small">Apply a scenario to see the before/after ranking.</div></div>
    <div class="card" style="margin-top:14px"><h3>CLI equivalent</h3><pre class="log">python scripts/cli.py reset
python scripts/cli.py apply B          # or C, A, D, E, holdout, invalid
python scripts/cli.py replay B C       # reset + B and C on the same baseline
python scripts/cli.py queue
python scripts/cli.py explain DMA-DHN-003</pre></div>`;
  const show = (r, title) => {
    $('#sc-result', el).innerHTML = `<div class="hl" style="margin-bottom:6px">${esc(title)}</div>
      ${r.expected ? `<div class="small dim" style="margin-bottom:8px">Expected: ${esc(r.expected)}</div>` : ''}
      ${(r.steps || []).length ? `<div class="small" style="margin-bottom:8px">${r.steps.map((s) => `${esc(s.entity || 'step')}: ${s.accepted ?? '—'} accepted, ${s.rejected ?? 0} rejected, ${s.duplicates ?? 0} duplicates (${esc(s.status || '')})`).join('<br>')}</div>` : ''}
      <div class="small dim">Data clock now <span class="mono">${esc(r.data_clock)}</span></div>
      ${diffTable(r.before, r.after)}`;
  };
  const run = async (fn, title) => {
    $('#sc-result', el).innerHTML = '<div class="loading">Running…</div>';
    try {
      const r = await fn();
      await ctx.refreshMeta();
      show(r, title);
      toast(title, 'ok');
      $$('[data-apply]', el).forEach((b) => { if ((r.applied || [r.scenario]).includes(b.dataset.apply)) b.closest('.card').querySelector('.badge').outerHTML = '<span class="badge good">applied</span>'; });
    } catch (err) {
      $('#sc-result', el).innerHTML = `<div class="caveat">${esc(errorText(err))}</div>`;
    }
  };
  $$('[data-apply]', el).forEach((b) => b.addEventListener('click', () => run(() => api.post(`/api/v1/scenarios/${encodeURIComponent(b.dataset.apply)}/apply`), `Scenario ${b.dataset.apply} applied`)));
  $('#sc-reset', el).addEventListener('click', () => run(async () => { const r = await api.post('/api/v1/scenarios/reset'); return { ...r, steps: [] }; }, 'Baseline reloaded (new epoch)'));
  $('#sc-bc', el).addEventListener('click', () => run(() => api.post('/api/v1/scenarios/replay', { ids: ['B', 'C'], reset: true }), 'Reset + B + C replayed on one baseline'));
}
