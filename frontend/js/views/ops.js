// Operations views: Case Management (+ detail & actions), Case Assignment board, Crew Management, Audit History.
import {
  api, identity, esc, $, $$, fmt, kpi, table, laneBadge, confBadge, reviewBadge, statusBadge, evidenceList,
  caveatList, toast, openModal, closeModal, errorText, meter,
} from '../ui.js';
import { pageHead, bindExplain } from './command.js';

const STAGES = ['Detect', 'Explain', 'Prioritize', 'Assign', 'Acknowledge', 'Investigate', 'Resolve / Escalate'];

function stepper(stage, status) {
  return `<div class="stepper">${STAGES.map((s, i) => `<div class="step ${i < stage ? 'done' : ''} ${i === stage ? 'current' : ''}">${esc(s)}${i === 6 && (status === 'escalated' || status === 'dismissed') ? `<br><span class="tiny">(${esc(status)})</span>` : ''}</div>`).join('')}</div>`;
}

async function doAction(caseId, payload) {
  const body = { actor: identity.actor, actor_role: identity.role, ...payload };
  return api.post(`/api/v1/cases/${encodeURIComponent(caseId)}/actions`, body);
}

// ------------------------------------------------------------------- assign modal (shared)
export async function openAssignModal(caseId, onDone) {
  const [c, crewData] = await Promise.all([api.get(`/api/v1/cases/${encodeURIComponent(caseId)}`), api.get('/api/v1/crews')]);
  const crews = crewData.crews || [];
  const suggested = c.queue_item?.suggested_crew?.crew_id;
  const m = openModal(`<h2>Assign ${esc(caseId)} · ${esc(c.dma_id)}</h2>
    <div class="small" style="margin-bottom:10px">${laneBadge(c.lane)} ${confBadge(c.confidence, c.confidence >= 0.75 ? 'High' : c.confidence >= 0.5 ? 'Medium' : 'Low')} ${reviewBadge(c.review_required)}</div>
    <div class="small hl" style="margin-bottom:10px">${esc(c.recommended_action || '')}</div>
    <div class="field"><label>Crew (capacity shown; suggestion pre-selected)</label><select class="input" id="as-crew">
      ${crews.map((cr) => `<option value="${esc(cr.crew_id)}" ${cr.crew_id === suggested ? 'selected' : ''}>${esc(cr.crew_id)} · ${esc(cr.crew_name)} · ${esc(cr.crew_type)} · ${esc(cr.status)} · ${cr.remaining_capacity}/${cr.max_jobs_per_shift} free${cr.crew_id === suggested ? ' · ★ suggested' : ''}</option>`).join('')}
    </select></div>
    <div class="field"><label>Case owner</label><input class="input" id="as-owner" value="${esc(c.owner || identity.actor)}"></div>
    ${c.review_required ? `<label class="check"><input type="checkbox" id="as-reviewed"> <span>I have reviewed the evidence and caveats. This item is flagged <b>review_required</b> (${esc((c.last_snapshot?.review_reasons || []).join('; '))}). The platform does not auto-dispatch.</span></label>` : ''}
    <label class="check" style="margin-top:8px;background:transparent;border-color:var(--border)"><input type="checkbox" id="as-override"> <span>Override crew status / capacity (requires a note; audited)</span></label>
    <div class="field" style="margin-top:10px"><label>Note</label><textarea class="input" id="as-note" placeholder="e.g. verify before excavation"></textarea></div>
    <div class="flex"><button class="btn primary" id="as-go">Assign crew</button><button class="btn" data-close>Cancel</button></div>
    <div class="small caveat" id="as-err" hidden></div>`);
  $('#as-go', m).addEventListener('click', async () => {
    try {
      await doAction(caseId, {
        action: 'assign', crew_id: $('#as-crew', m).value, owner: $('#as-owner', m).value,
        reviewed_evidence: $('#as-reviewed', m) ? $('#as-reviewed', m).checked : false,
        override_capacity: $('#as-override', m).checked, note: $('#as-note', m).value,
      });
      closeModal();
      toast(`${caseId} assigned`, 'ok');
      if (onDone) onDone();
    } catch (err) {
      const e = $('#as-err', m);
      e.hidden = false;
      e.textContent = errorText(err);
    }
  });
}

// ------------------------------------------------------------------- Case Management
export async function cases(el, param, ctx) {
  if (param) return caseDetail(el, param, ctx);
  let filter = 'open';
  const draw = async () => {
    const d = await api.get(`/api/v1/cases${filter === 'all' ? '' : `?status=${filter}`}`);
    $('#c-table', el).innerHTML = table([
      { label: 'Case', render: (c) => `<a href="#/cases/${esc(c.case_id)}"><span class="tag">${esc(c.case_id)}</span></a>` },
      { label: 'DMA', render: (c) => `<span class="tag">${esc(c.dma_id)}</span>` },
      { label: 'Status', render: (c) => statusBadge(c.status) },
      { label: 'Pattern', render: (c) => `<span class="small">${esc(c.headline || c.last_snapshot?.headline || '')}</span>` },
      { label: 'Lane', render: (c) => laneBadge(c.lane) },
      { label: 'Rank', align: 'right', render: (c) => `#${c.current_rank ?? c.priority_rank ?? '—'}` },
      { label: 'Priority', align: 'right', render: (c) => fmt.num(c.priority_score, 1) },
      { label: 'Confidence', render: (c) => `${fmt.pct(c.confidence)} ${c.review_required ? '<span class="badge serious">⚑</span>' : ''}` },
      { label: 'Owner', render: (c) => esc(c.owner || '— unassigned') },
      { label: 'Crew', render: (c) => (c.assigned_crew ? `<span class="tag">${esc(c.assigned_crew)}</span>` : c.suggested_crew ? `<span class="dim small">suggested ${esc(c.suggested_crew.crew_id)}</span>` : '—') },
      { label: 'Next step', render: (c) => `<span class="small dim">${esc(c.next_step)}</span>` },
      { label: 'Updated', render: (c) => `<span class="mono tiny">${fmt.short(c.updated_at)}</span>` },
    ], d.items, { empty: 'No cases for this filter', rowAttrs: (c) => `class="clickable" data-go="${esc(c.case_id)}"` });
    $$('[data-go]', el).forEach((tr) => tr.addEventListener('click', (e) => { if (e.target.tagName !== 'A') location.hash = `#/cases/${tr.dataset.go}`; }));
  };
  el.innerHTML = `
    ${pageHead('Case Management', 'Detect → Explain → Prioritize → Assign → Acknowledge → Investigate → Resolve / Escalate. Every transition is persisted with actor, role and timestamp.', '<a class="btn" href="#/assign">Assignment board</a><a class="btn" href="#/audit">Audit history</a>')}
    <div class="toolbar"><div class="seg" id="c-filter"><button data-f="open" class="on">Open</button><button data-f="closed">Closed</button><button data-f="all">All</button></div></div>
    <div class="card flush" id="c-table"><div class="loading">Loading…</div></div>`;
  $$('#c-filter button', el).forEach((b) => b.addEventListener('click', () => {
    filter = b.dataset.f;
    $$('#c-filter button', el).forEach((x) => x.classList.toggle('on', x === b));
    draw();
  }));
  await draw();
}

async function caseDetail(el, caseId, ctx) {
  const c = await api.get(`/api/v1/cases/${encodeURIComponent(caseId)}`);
  const q = c.queue_item || {};
  const allowed = c.allowed_actions || [];
  const btn = (action, label, cls = '') => (allowed.includes(action) ? `<button class="btn ${cls}" data-act="${action}">${label}</button>` : '');
  const audit = [...(c.audit || []), ...(c.work_order_audit || [])].sort((a, b) => a.id - b.id);
  el.innerHTML = `
    ${pageHead(`${c.case_id} · ${c.dma_id}`, `Owner <b>${esc(c.owner || 'unassigned')}</b> · crew <b>${esc(c.assigned_crew || '—')}</b> · created ${esc(c.created_at)} · data clock ${esc(c.data_clock)}`,
    `<a class="btn" href="#/cases">← Cases</a><button class="btn" data-explain="${esc(c.dma_id)}">Explain</button><a class="btn" href="#/dmas/${esc(c.dma_id)}">DMA</a>`)}
    <div class="flex wrap" style="margin-bottom:4px">${statusBadge(c.status)} ${laneBadge(c.lane)} ${confBadge(c.confidence, c.confidence >= 0.75 ? 'High' : c.confidence >= 0.5 ? 'Medium' : 'Low')} ${reviewBadge(c.review_required)}
      <span class="small dim">rank #${q.rank ?? c.priority_rank} · priority ${fmt.num(q.priority_score ?? c.priority_score, 1)}</span></div>
    ${stepper(c.workflow_stage, c.status)}
    <div class="grid g3">
      <div class="col span2">
        <div class="card"><h3>Recommended next action</h3><div class="hl">${esc(c.recommended_action || '')}</div>
          <div class="small dim" style="margin-top:6px">Workflow: ${esc(c.next_step)}</div>
          ${q.suggested_crew ? `<div class="small" style="margin-top:6px">Allocator suggestion: <b>${esc(q.suggested_crew.crew_id)}</b> ${esc(q.suggested_crew.crew_name)} – ${esc(q.allocation_note || '')}</div>` : q.allocation_note ? `<div class="small dim" style="margin-top:6px">${esc(q.allocation_note)}</div>` : ''}
          ${c.resolution ? `<div class="sep"></div><div class="small"><b>Resolution:</b> ${esc(c.resolution.code)} – ${esc(c.resolution.note || '')} <span class="dim">(${esc(c.resolution.source || c.resolution.resolved_by || c.resolution.dismissed_by || '')})</span></div>` : ''}
        </div>
        <div class="card"><h3>Evidence at last refresh</h3>${evidenceList(c.evidence)}</div>
        <div class="card"><h3>Caveats</h3>${caveatList(q.caveats)}</div>
        <div class="card flush"><h3>Linked work orders</h3>${table([
    { label: 'WO', render: (w) => `<span class="tag">${esc(w.wo_id)}</span>` }, { label: 'Type', key: 'type' }, { label: 'Status', render: (w) => statusBadge(w.status) },
    { label: 'Assignee role', render: (w) => esc(w.assignee_role || '—') }, { label: 'Closed', render: (w) => `<span class="mono small">${esc(w.closed_at || '')}</span>` },
    { label: 'Resolution', render: (w) => `${esc(w.resolution_code || '')}<div class="tiny dim">${esc(w.notes || '')}</div>` },
  ], c.work_orders, { empty: 'No linked work orders' })}</div>
      </div>
      <div class="col">
        <div class="card"><h3>Actions <span class="right small dim">as ${esc(identity.actor)} (${esc(identity.role)})</span></h3>
          <div class="flex wrap">
            ${btn('assign', c.status === 'assigned' ? 'Reassign crew…' : 'Assign crew…', 'primary')}
            ${btn('acknowledge', 'Acknowledge (crew lead)')}
            ${btn('start', 'Start investigation')}
            ${btn('resolve', 'Resolve…', 'primary')}
            ${btn('escalate', 'Escalate…', 'danger')}
            ${btn('dismiss', 'Dismiss as false positive…')}
            ${btn('reopen', 'Reopen')}
            ${btn('take_ownership', 'Take ownership')}
            ${btn('note', 'Add note…')}
          </div>
          <div class="tiny dim" style="margin-top:8px">No action is taken automatically: assignments, acknowledgements and closures are human actions recorded in the audit log.</div>
        </div>
        <div class="card"><h3>Audit history <span class="right"><a class="small" href="/api/v1/audit/export.csv">export CSV</a></span></h3>
          <ul class="timeline">${audit.map((a) => `<li class="${(a.actor || '').startsWith('system') || (a.actor || '').startsWith('wo-sync') ? 'system' : ''}">
            <div class="when">${esc(a.at)} · data ${esc(a.data_clock || '')}</div>
            <div class="what"><b>${esc(a.action)}</b> ${a.from_status || a.to_status ? `<span class="dim">${esc(a.from_status || '∅')} → ${esc(a.to_status || '')}</span>` : ''} <span class="tag">${esc(a.entity_type)}</span></div>
            <div class="small">${esc(a.actor)}${a.actor_role ? ` <span class="dim">(${esc(a.actor_role)})</span>` : ''}${a.note ? ` – ${esc(a.note)}` : ''}</div>
            ${a.details && a.details.override ? '<div class="tiny hl">capacity override</div>' : ''}
          </li>`).join('')}</ul>
        </div>
      </div>
    </div>`;
  bindExplain(el);
  const reload = () => ctx.rerender();
  $$('[data-act]', el).forEach((b) => b.addEventListener('click', async () => {
    const act = b.dataset.act;
    if (act === 'assign') return openAssignModal(caseId, reload);
    if (['acknowledge', 'start', 'reopen', 'take_ownership'].includes(act)) {
      try { await doAction(caseId, { action: act, owner: act === 'take_ownership' ? identity.actor : undefined }); toast(`${act} recorded`, 'ok'); reload(); } catch (err) { toast(errorText(err), 'error'); }
      return;
    }
    const needsCode = act === 'resolve' || act === 'dismiss';
    const m = openModal(`<h2>${esc(act.replace('_', ' '))} · ${esc(caseId)}</h2>
      ${needsCode ? `<div class="field"><label>Resolution code</label><select class="input" id="ac-code">${(c.resolution_codes || []).map((r) => `<option ${act === 'dismiss' && r === 'no_leak_found' ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></div>` : ''}
      <div class="field"><label>Note ${act === 'resolve' ? '(recommended)' : '(required)'}</label><textarea class="input" id="ac-note" placeholder="${act === 'dismiss' ? 'Document why this is a false positive (e.g. billing batch confirmed)' : act === 'escalate' ? 'Reason / who it is escalated to' : ''}"></textarea></div>
      ${act === 'escalate' ? '<div class="field"><label>Escalate to</label><input class="input" id="ac-to" value="zone supervisor"></div>' : ''}
      <div class="flex"><button class="btn primary" id="ac-go">Confirm</button><button class="btn" data-close>Cancel</button></div><div class="caveat small" id="ac-err" hidden></div>`);
    $('#ac-go', m).addEventListener('click', async () => {
      try {
        await doAction(caseId, { action: act, note: $('#ac-note', m).value, resolution_code: needsCode ? $('#ac-code', m).value : undefined, escalate_to: $('#ac-to', m) ? $('#ac-to', m).value : undefined });
        closeModal();
        toast(`${act} recorded`, 'ok');
        reload();
      } catch (err) { const e = $('#ac-err', m); e.hidden = false; e.textContent = errorText(err); }
    });
  }));
}

// ------------------------------------------------------------------- Case Assignment board
export async function assign(el, param, ctx) {
  const [cs, cr] = await Promise.all([api.get('/api/v1/cases?status=open'), api.get('/api/v1/crews')]);
  const waiting = (cs.items || []).filter((c) => ['detected', 'escalated'].includes(c.status));
  const active = (cs.items || []).filter((c) => !['detected', 'escalated'].includes(c.status));
  el.innerHTML = `
    ${pageHead('Case Assignment', `Constraint-aware suggestions (Hungarian assignment over crew capacity slots, method: ${esc(cr.allocation?.method || '—')}) – the coordinator confirms every dispatch.`)}
    <div class="grid g3">
      <div class="card span2 flush"><h3>Awaiting assignment (${waiting.length})</h3>${table([
    { label: 'Rank', render: (c) => `<b>#${c.current_rank ?? c.priority_rank}</b>` },
    { label: 'Case', render: (c) => `<a href="#/cases/${esc(c.case_id)}"><span class="tag">${esc(c.case_id)}</span></a> <span class="tag">${esc(c.dma_id)}</span>` },
    { label: 'Pattern / lane', render: (c) => `<div class="small">${esc(c.headline || '')}</div>${laneBadge(c.lane)}` },
    { label: 'Confidence', render: (c) => `${fmt.pct(c.confidence)} ${c.review_required ? '<span class="badge serious">⚑ review</span>' : ''}` },
    { label: 'Suggested crew', render: (c) => (c.suggested_crew ? `<b>${esc(c.suggested_crew.crew_id)}</b><div class="tiny dim">${esc(c.suggested_crew.crew_type)}</div>` : '<span class="dim small">no compatible capacity</span>') },
    { label: '', render: (c) => `<button class="btn sm primary" data-assign="${esc(c.case_id)}">Assign…</button>` },
  ], waiting, { empty: 'Nothing waiting – all open cases are assigned' })}</div>
      <div class="col">${(cr.crews || []).map((c) => `<div class="card">
        <div class="flex between"><b>${esc(c.crew_id)}</b><span class="badge ${c.status === 'available' ? 'good' : c.status === 'busy' ? 'warning' : 'neutral'}">${esc(c.status)}</span></div>
        <div class="small">${esc(c.crew_name)} · ${esc(c.crew_type)}</div>
        <div class="small dim">${esc(c.status)} · ${c.remaining_capacity}/${c.max_jobs_per_shift} slots free · ${c.in_shift ? 'in shift' : 'outside shift window'}</div>
        ${meter(c.max_jobs_per_shift ? (c.max_jobs_per_shift - c.remaining_capacity) / c.max_jobs_per_shift : 0)}
        ${c.active_jobs.length ? `<div class="tiny">Active: ${c.active_jobs.map(esc).join(', ')}</div>` : ''}
        ${c.suggested_jobs.length ? `<div class="tiny hl">Suggested: ${c.suggested_jobs.map(esc).join(', ')}</div>` : ''}
      </div>`).join('')}</div>
    </div>
    <div class="card flush" style="margin-top:14px"><h3>In progress (${active.length})</h3>${table([
    { label: 'Case', render: (c) => `<a href="#/cases/${esc(c.case_id)}"><span class="tag">${esc(c.case_id)}</span></a>` }, { label: 'DMA', key: 'dma_id' },
    { label: 'Status', render: (c) => statusBadge(c.status) }, { label: 'Crew', key: 'assigned_crew' }, { label: 'Owner', key: 'owner' }, { label: 'Next step', render: (c) => `<span class="small dim">${esc(c.next_step)}</span>` },
  ], active, { empty: 'No cases in progress' })}</div>`;
  $$('[data-assign]', el).forEach((b) => b.addEventListener('click', () => openAssignModal(b.dataset.assign, () => ctx.rerender())));
}

// ------------------------------------------------------------------- Crew Management
export async function crews(el) {
  const d = await api.get('/api/v1/crews');
  const crewsList = d.crews || [];
  el.innerHTML = `
    ${pageHead('Crew Management', 'Roster snapshot from crews.csv (shift times UTC; local = UTC+6). Capacity = max_jobs_per_shift − active assignments. Excavation crews are never suggested before verification.')}
    <div class="grid g4">
      ${kpi('Crews', crewsList.length, 'on roster')}
      ${kpi('Dispatchable', crewsList.filter((c) => c.dispatchable).length, 'available with free capacity', 'good')}
      ${kpi('Free slots', crewsList.reduce((a, c) => a + c.remaining_capacity, 0), 'jobs this shift')}
      ${kpi('Action items', d.suggestions.length, `${d.suggestions.filter((s) => s.suggested_crew).length} with a crew suggestion`, 'warning')}
    </div>
    <div class="card flush" style="margin-top:14px"><h3>Roster</h3>${table([
    { label: 'Crew', render: (c) => `<b>${esc(c.crew_id)}</b><div class="tiny dim">${esc(c.crew_name)}</div>` },
    { label: 'Type', key: 'crew_type' }, { label: 'Role', key: 'assignee_role' },
    { label: 'Status', render: (c) => `<span class="badge ${c.status === 'available' ? 'good' : c.status === 'busy' ? 'warning' : 'neutral'}">${esc(c.status)}</span>` },
    { label: 'Shift (UTC)', render: (c) => `<span class="mono small">${fmt.short(c.shift_start)} → ${fmt.short(c.shift_end)}</span><div class="tiny dim">${esc(c.shift)} · local ${fmt.local(c.shift_start)}</div>` },
    { label: 'In shift', render: (c) => (c.in_shift ? '<span class="badge good">yes</span>' : '<span class="badge outline">no</span>') },
    { label: 'Capacity', render: (c) => `${c.remaining_capacity}/${c.max_jobs_per_shift} free${meter(c.max_jobs_per_shift ? (c.max_jobs_per_shift - c.remaining_capacity) / c.max_jobs_per_shift : 0)}` },
    { label: 'Zone', key: 'base_zone_code' },
    { label: 'Active / suggested', render: (c) => `${c.active_jobs.map((j) => `<a href="#/cases/${esc(j)}">${esc(j)}</a>`).join(', ') || '—'}<div class="tiny hl">${c.suggested_jobs.join(', ')}</div>` },
    { label: 'Notes', render: (c) => `<span class="small dim">${c.notes.map(esc).join('; ')}</span>` },
  ], crewsList)}</div>
    <div class="card flush" style="margin-top:14px"><h3>Allocation for action items</h3>${table([
    { label: 'Rank', render: (s) => `<b>#${s.rank}</b>` }, { label: 'DMA', key: 'dma_id' }, { label: 'Lane', render: (s) => laneBadge(s.lane) },
    { label: 'Priority', align: 'right', render: (s) => fmt.num(s.priority_score, 1) },
    { label: 'Needs', render: (s) => `<span class="small">${esc((s.action_crew_types || []).join(', ') || '—')}</span>` },
    { label: 'Suggested crew', render: (s) => (s.suggested_crew ? `<b>${esc(s.suggested_crew.crew_id)}</b> (${esc(s.suggested_crew.crew_type)}, compat ${s.suggested_crew.compatibility})` : '—') },
    { label: 'Note', render: (s) => `<span class="small dim">${esc(s.allocation_note || '')}</span>` },
    { label: 'Case', render: (s) => (s.case_id ? `<a href="#/cases/${esc(s.case_id)}">${esc(s.case_id)}</a> ${statusBadge(s.case_status)}` : '—') },
  ], d.suggestions, { empty: 'No action items' })}</div>`;
}

// ------------------------------------------------------------------- Audit History
export async function audit(el) {
  let entity = '';
  let epoch = 'current';
  let search = '';
  el.innerHTML = `
    ${pageHead('Audit History', 'Append-only log of every case transition, work-order merge, scenario replay and baseline reset (kept across resets; filter by epoch).', '<a class="btn" href="/api/v1/audit/export.csv">Export CSV</a>')}
    <div class="toolbar">
      <div class="seg" id="a-ent"><button data-v="" class="on">All</button><button data-v="case">Cases</button><button data-v="work_order">Work orders</button><button data-v="system">System</button></div>
      <div class="seg" id="a-ep"><button data-v="current" class="on">Current epoch</button><button data-v="all">All epochs</button></div>
      <input class="input" id="a-q" placeholder="Filter text…" style="max-width:260px">
    </div>
    <div class="card flush" id="a-table"><div class="loading">Loading…</div></div>`;
  const draw = async () => {
    const d = await api.get(`/api/v1/audit?epoch=${epoch}${entity ? `&entity_type=${entity}` : ''}&limit=1000`);
    const rows = (d.items || []).filter((a) => !search || JSON.stringify(a).toLowerCase().includes(search));
    $('#a-table', el).innerHTML = table([
      { label: 'At (UTC)', render: (a) => `<span class="mono small">${esc(a.at)}</span><div class="tiny dim">epoch ${a.epoch}</div>` },
      { label: 'Data clock', render: (a) => `<span class="mono tiny">${esc(a.data_clock || '')}</span>` },
      { label: 'Entity', render: (a) => `<span class="tag">${esc(a.entity_type)}</span> ${a.entity_type === 'case' ? `<a href="#/cases/${esc(a.entity_id)}">${esc(a.entity_id)}</a>` : esc(a.entity_id)}` },
      { label: 'Action', render: (a) => `<b>${esc(a.action)}</b>` },
      { label: 'Transition', render: (a) => (a.from_status || a.to_status ? `<span class="small">${esc(a.from_status || '∅')} → ${esc(a.to_status || '')}</span>` : '') },
      { label: 'Actor', render: (a) => `${esc(a.actor)}<div class="tiny dim">${esc(a.actor_role || '')}</div>` },
      { label: 'Note', render: (a) => `<span class="small">${esc(a.note || '')}</span>` },
    ], rows, { empty: 'No audit entries' });
  };
  const seg = (id, setter) => $$(`#${id} button`, el).forEach((b) => b.addEventListener('click', () => {
    setter(b.dataset.v);
    $$(`#${id} button`, el).forEach((x) => x.classList.toggle('on', x === b));
    draw();
  }));
  seg('a-ent', (v) => { entity = v; });
  seg('a-ep', (v) => { epoch = v; });
  $('#a-q', el).addEventListener('input', (e) => { search = e.target.value.toLowerCase(); draw(); });
  await draw();
}
