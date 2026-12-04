// WORK: Cases (open / waiting for a crew / closed / all + case page), Crews, Audit log.
import {
  api, identity, esc, $, $$, fmt, kpi, table, pageHead, tabs, groupBadge, confBadge, reviewMark, caseStatus,
  evidenceList, cautionList, toast, openModal, closeModal, errorText, meter, idTag, ACTION_TEXT, RESOLUTION_TEXT, CASE_STATUS,
} from '../ui.js';
import { bindWhy } from './command.js';

const STEPS = ['Found', 'Explained', 'Ranked', 'Crew assigned', 'Crew accepted', 'On site', 'Closed'];
const ENTITY = { case: 'Case', work_order: 'Work order', system: 'System' };

function steps(stage, status) {
  return `<div class="steps">${STEPS.map((s, i) => {
    let label = s;
    if (i === 5 && status === 'escalated') label = 'Escalated';
    if (i === 6 && status === 'dismissed') label = 'Closed – not real';
    const cls = i < stage ? 'done' : i === stage ? 'now' : '';
    return `<div class="${cls}">${esc(label)}</div>`;
  }).join('')}</div>`;
}

async function act(caseId, payload) {
  return api.post(`/api/v1/cases/${encodeURIComponent(caseId)}/actions`, { actor: identity.actor, actor_role: identity.role, ...payload });
}

// ------------------------------------------------------------------ assign dialog (shared)
export async function openAssign(caseId, onDone) {
  const [c, crewData] = await Promise.all([api.get(`/api/v1/cases/${encodeURIComponent(caseId)}`), api.get('/api/v1/crews')]);
  const suggested = c.queue_item?.suggested_crew?.crew_id;
  const reasons = (c.last_snapshot?.review_reasons || []).join('; ');
  const m = openModal(`<h2>Assign a crew · ${esc(caseId)} · ${esc(c.dma_id)}</h2>
    <div class="flex wrap" style="margin-bottom:10px">${groupBadge(c.lane)} ${confBadge(c.confidence)} <span class="small">review: ${reviewMark(c.review_required)}</span></div>
    <div class="small strong" style="margin-bottom:12px">${esc(c.recommended_action || '')}</div>
    <div class="field"><label>Crew</label><select class="input" id="as-crew">
      ${(crewData.crews || []).map((cr) => `<option value="${esc(cr.crew_id)}" ${cr.crew_id === suggested ? 'selected' : ''}>${esc(cr.crew_id)} · ${esc(cr.crew_type.replace(/_/g, ' '))} · ${esc(cr.status.replace(/_/g, ' '))} · ${cr.remaining_capacity}/${cr.max_jobs_per_shift} free${cr.crew_id === suggested ? ' · suggested' : ''}</option>`).join('')}
    </select></div>
    <div class="field"><label>Case owner</label><input class="input" id="as-owner" value="${esc(c.owner || identity.actor)}"></div>
    ${c.review_required ? `<label class="confirm"><input type="checkbox" id="as-reviewed"><span>I have read the evidence and cautions. This case needs a person to sign off${reasons ? ` because: ${esc(reasons)}` : ''}. The system never sends a crew by itself.</span></label>` : ''}
    <label class="confirm soft"><input type="checkbox" id="as-override"><span>The crew is busy or full – assign anyway. Needs a note; it goes in the audit log.</span></label>
    <div class="field" style="margin-top:8px"><label>Note</label><textarea class="input" id="as-note" placeholder="e.g. listen for the leak first, no digging yet"></textarea></div>
    <div class="flex"><button class="btn primary" id="as-go">Assign crew</button><button class="btn" data-close>Cancel</button></div>
    <div class="error-box" id="as-err" hidden></div>`);
  $('#as-go', m).addEventListener('click', async () => {
    try {
      await act(caseId, {
        action: 'assign', crew_id: $('#as-crew', m).value, owner: $('#as-owner', m).value,
        reviewed_evidence: $('#as-reviewed', m) ? $('#as-reviewed', m).checked : false,
        override_capacity: $('#as-override', m).checked, note: $('#as-note', m).value,
      });
      closeModal();
      toast(`${caseId}: crew assigned`);
      if (onDone) onDone();
    } catch (err) {
      const e = $('#as-err', m);
      e.hidden = false;
      e.textContent = errorText(err);
    }
  });
}

// ------------------------------------------------------------------ 10 Cases
export async function cases(el, param, ctx) {
  if (param && param.startsWith('CASE-')) return casePage(el, param, ctx);
  const tab = ['waiting', 'closed', 'all'].includes(param) ? param : 'open';
  const all = await api.get('/api/v1/cases');
  const items = all.items || [];
  const open = items.filter((c) => !['resolved', 'dismissed'].includes(c.status));
  const waiting = open.filter((c) => ['detected', 'escalated'].includes(c.status));
  const closed = items.filter((c) => ['resolved', 'dismissed'].includes(c.status));
  const head = `${pageHead('Cases', 'One case per area that needs action. A case moves through: found → explained → ranked → crew assigned → crew accepted → on site → closed (or escalated). Every step is saved with who did it and when.',
    '<a class="btn" href="#/audit">Audit log</a>')}
    ${tabs([
    { id: 'open', label: 'Open', href: '#/cases', count: open.length },
    { id: 'waiting', label: 'Waiting for a crew', href: '#/cases/waiting', count: waiting.length },
    { id: 'closed', label: 'Closed', href: '#/cases/closed', count: closed.length },
    { id: 'all', label: 'All', href: '#/cases/all', count: items.length },
  ], tab)}`;
  if (tab === 'waiting') return waitingBoard(el, head, waiting, open, ctx);
  const rows = tab === 'closed' ? closed : tab === 'all' ? items : open;
  el.innerHTML = `${head}<div class="card flush">${table([
    { label: 'Case', render: (c) => `<a href="#/cases/${esc(c.case_id)}">${esc(c.case_id)}</a>` },
    { label: 'Area', render: (c) => idTag(c.dma_id) },
    { label: 'Status', render: (c) => caseStatus(c.status) },
    { label: 'What we see', render: (c) => `<span class="small">${esc(c.headline || c.last_snapshot?.headline || '')}</span>` },
    { label: 'Group', render: (c) => groupBadge(c.lane) },
    { label: 'Rank', align: 'right', render: (c) => `#${c.current_rank ?? c.priority_rank ?? '—'}` },
    { label: 'Priority', align: 'right', render: (c) => fmt.num(c.priority_score, 1) },
    { label: 'Confidence', render: (c) => `${fmt.pct(c.confidence)} <span class="small">review: ${reviewMark(c.review_required)}</span>` },
    { label: 'Owner', render: (c) => esc(c.owner || 'nobody yet') },
    { label: 'Crew', render: (c) => (c.assigned_crew ? idTag(c.assigned_crew) : c.suggested_crew ? `<span class="muted small">suggested ${esc(c.suggested_crew.crew_id)}</span>` : '—') },
    { label: 'Next', render: (c) => `<span class="small muted">${esc(c.next_step)}</span>` },
    { label: 'Updated', render: (c) => fmt.short(c.updated_at) },
  ], rows, { empty: 'No cases here', rowAttrs: (c) => `class="clickable" data-go="${esc(c.case_id)}"` })}</div>`;
  $$('[data-go]', el).forEach((tr) => tr.addEventListener('click', (e) => { if (e.target.tagName !== 'A') location.hash = `#/cases/${tr.dataset.go}`; }));
}

async function waitingBoard(el, head, waiting, open, ctx) {
  const crewData = await api.get('/api/v1/crews');
  const busy = open.filter((c) => !['detected', 'escalated'].includes(c.status));
  el.innerHTML = `${head}
    <div class="help" style="margin-bottom:12px">Suggestions match each case to a crew of the right type with free slots, best cases first (method: ${esc(crewData.allocation?.method || '—')}). You still choose and confirm every crew.</div>
    <div class="grid wide-left">
      <div class="card flush"><h3>Waiting for a crew</h3>${table([
    { label: 'Rank', render: (c) => `#${c.current_rank ?? c.priority_rank}` },
    { label: 'Case', render: (c) => `<a href="#/cases/${esc(c.case_id)}">${esc(c.case_id)}</a><div class="tiny muted">${esc(c.dma_id)}</div>` },
    { label: 'What we see', render: (c) => `<div class="small">${esc(c.headline || '')}</div>${groupBadge(c.lane)}` },
    { label: 'Confidence', render: (c) => `${fmt.pct(c.confidence)}<div class="small">review: ${reviewMark(c.review_required)}</div>` },
    { label: 'Suggested', render: (c) => (c.suggested_crew ? `${idTag(c.suggested_crew.crew_id)}<div class="tiny muted">${esc(c.suggested_crew.crew_type.replace(/_/g, ' '))}</div>` : '<span class="muted small">no free crew of the right type</span>') },
    { label: '', render: (c) => `<button class="btn sm primary" data-assign="${esc(c.case_id)}">Assign</button>` },
  ], waiting, { empty: 'Nothing waiting. Every open case has a crew.' })}</div>
      <div class="col">${(crewData.crews || []).map((c) => `<div class="card">
        <div class="flex between"><b>${esc(c.crew_id)}</b><span class="tag ${c.dispatchable ? 'inv' : 'dim'}">${esc(c.status.replace(/_/g, ' '))}</span></div>
        <div class="small">${esc(c.crew_name)} · ${esc(c.crew_type.replace(/_/g, ' '))}</div>
        <div class="small muted">${c.remaining_capacity}/${c.max_jobs_per_shift} slots free · ${c.in_shift ? 'on shift now' : 'outside shift hours'}</div>
        ${meter(c.max_jobs_per_shift ? (c.max_jobs_per_shift - c.remaining_capacity) / c.max_jobs_per_shift : 0)}
        ${c.active_jobs.length ? `<div class="tiny" style="margin-top:6px">Working on: ${c.active_jobs.map(esc).join(', ')}</div>` : ''}
        ${c.suggested_jobs.length ? `<div class="tiny muted">Suggested for: ${c.suggested_jobs.map(esc).join(', ')}</div>` : ''}
      </div>`).join('')}</div>
    </div>
    <div class="card flush mt"><h3>With a crew</h3>${table([
    { label: 'Case', render: (c) => `<a href="#/cases/${esc(c.case_id)}">${esc(c.case_id)}</a>` }, { label: 'Area', render: (c) => idTag(c.dma_id) },
    { label: 'Status', render: (c) => caseStatus(c.status) }, { label: 'Crew', render: (c) => idTag(c.assigned_crew || '—') },
    { label: 'Owner', render: (c) => esc(c.owner || '') }, { label: 'Next', render: (c) => `<span class="small muted">${esc(c.next_step)}</span>` },
  ], busy, { empty: 'No case has a crew yet' })}</div>`;
  $$('[data-assign]', el).forEach((b) => b.addEventListener('click', () => openAssign(b.dataset.assign, () => ctx.rerender())));
}

async function casePage(el, caseId, ctx) {
  const c = await api.get(`/api/v1/cases/${encodeURIComponent(caseId)}`);
  const q = c.queue_item || {};
  const allowed = c.allowed_actions || [];
  const btn = (action, label, cls = '') => (allowed.includes(action) ? `<button class="btn ${cls}" data-act="${action}">${label}</button>` : '');
  const history = [...(c.audit || []), ...(c.work_order_audit || [])].sort((a, b) => a.id - b.id);
  el.innerHTML = `
    ${pageHead(`${c.case_id}: ${c.dma_id}`, `Owner <b>${esc(c.owner || 'nobody yet')}</b> · crew <b>${esc(c.assigned_crew || 'none')}</b> · opened ${esc(fmt.ts(c.created_at))} · data time ${esc(c.data_clock)}`,
    `<a class="btn" href="#/cases">All cases</a><button class="btn" data-why="${esc(c.dma_id)}">Why this rank</button><a class="btn" href="#/areas/${esc(c.dma_id)}">Area</a>`)}
    <div class="flex wrap">${caseStatus(c.status)} ${groupBadge(c.lane)} ${confBadge(c.confidence)} <span class="small">review: ${reviewMark(c.review_required)}</span>
      <span class="small muted">rank #${q.rank ?? c.priority_rank} / priority ${fmt.num(q.priority_score ?? c.priority_score, 1)}</span></div>
    ${steps(c.workflow_stage, c.status)}
    <div class="grid wide-left">
      <div class="col">
        <div class="card"><h3>What to do next</h3><div class="strong">${esc(c.recommended_action || '')}</div>
          <div class="small muted" style="margin-top:6px">Who acts: ${esc(c.next_step)}</div>
          ${q.suggested_crew ? `<div class="small" style="margin-top:6px">Suggested crew: ${idTag(q.suggested_crew.crew_id)} ${esc(q.suggested_crew.crew_name)}. ${esc(q.allocation_note || '')}</div>` : q.allocation_note ? `<div class="small muted" style="margin-top:6px">${esc(q.allocation_note)}</div>` : ''}
          ${c.resolution ? `<div class="sep"></div><div class="small"><b>Outcome:</b> ${esc(RESOLUTION_TEXT[c.resolution.code] || c.resolution.code)}${c.resolution.note ? ` – ${esc(c.resolution.note)}` : ''} <span class="muted">(${esc(c.resolution.source || c.resolution.resolved_by || c.resolution.dismissed_by || '')})</span></div>` : ''}
        </div>
        <div class="card"><h3>Evidence when last updated</h3>${evidenceList(c.evidence)}</div>
        <div class="card"><h3>Cautions</h3>${cautionList(q.caveats)}</div>
        <div class="card flush"><h3>Linked work orders</h3>${table([
    { label: 'Work order', render: (w) => idTag(w.wo_id) }, { label: 'Type', render: (w) => esc((w.type || '').replace(/_/g, ' ')) },
    { label: 'Status', key: 'status' }, { label: 'Owner role', render: (w) => esc(w.assignee_role || 'not assigned') },
    { label: 'Closed', render: (w) => esc(w.closed_at || '') }, { label: 'Result', render: (w) => `${esc((w.resolution_code || '').replace(/_/g, ' '))}<div class="tiny muted">${esc(w.notes || '')}</div>` },
  ], c.work_orders, { empty: 'No linked work orders' })}</div>
      </div>
      <div class="col">
        <div class="card"><h3>Actions <span class="right small">as ${esc(identity.actor)} (${esc(identity.role.replace(/_/g, ' '))})</span></h3>
          <div class="flex wrap">
            ${btn('assign', c.status === 'assigned' ? 'Change crew' : 'Assign a crew', 'primary')}
            ${btn('acknowledge', 'Crew accepts')}
            ${btn('start', 'Start on site')}
            ${btn('resolve', 'Close case', 'primary')}
            ${btn('escalate', 'Escalate', 'danger')}
            ${btn('dismiss', 'Not a real problem')}
            ${btn('reopen', 'Reopen')}
            ${btn('take_ownership', 'Make me the owner')}
            ${btn('note', 'Add a note')}
          </div>
          <div class="tiny muted" style="margin-top:8px">Only the steps allowed right now are shown. Nothing happens automatically.</div>
        </div>
        <div class="card"><h3>History <span class="right"><a class="small" href="/api/v1/audit/export.csv">export CSV</a></span></h3>
          <ul class="timeline">${history.map((a) => `<li class="${/^(system|wo-sync)/.test(a.actor || '') ? 'sys' : ''}">
            <div class="when">${esc(fmt.ts(a.at))} · data ${esc(a.data_clock || '')}</div>
            <div><b>${esc(ACTION_TEXT[a.action] || a.action)}</b>${a.entity_type !== 'case' ? ` <span class="tiny muted">(${esc(ENTITY[a.entity_type] || a.entity_type)} ${esc(a.entity_id)})</span>` : ''}</div>
            ${a.from_status || a.to_status ? `<div class="small muted">${esc(CASE_STATUS[a.from_status] || a.from_status || 'start')} → ${esc(CASE_STATUS[a.to_status] || a.to_status || '')}</div>` : ''}
            <div class="small">by ${esc(a.actor)}${a.actor_role ? ` (${esc(a.actor_role.replace(/_/g, ' '))})` : ''}${a.note ? ` – ${esc(a.note)}` : ''}</div>
            ${a.details && a.details.override ? '<div class="tiny redtext">assigned to a busy/full crew (override)</div>' : ''}
            ${a.details && a.details.reviewed_evidence ? '<div class="tiny muted">evidence reviewed before assigning</div>' : ''}
          </li>`).join('')}</ul>
        </div>
      </div>
    </div>`;
  bindWhy(el);
  const reload = () => ctx.rerender();
  $$('[data-act]', el).forEach((b) => b.addEventListener('click', async () => {
    const action = b.dataset.act;
    if (action === 'assign') { openAssign(caseId, reload); return; }
    if (['acknowledge', 'start', 'reopen', 'take_ownership'].includes(action)) {
      try {
        await act(caseId, { action, owner: action === 'take_ownership' ? identity.actor : undefined });
        toast(`${caseId}: ${ACTION_TEXT[action] || action}`);
        reload();
      } catch (err) { toast(errorText(err), 'error'); }
      return;
    }
    const needsCode = action === 'resolve' || action === 'dismiss';
    const title = { resolve: 'Close case', dismiss: 'Close as not a real problem', escalate: 'Escalate', note: 'Add a note' }[action];
    const hint = { resolve: 'What was found and done (optional)', dismiss: 'Why this is not a real problem, e.g. billing batch confirmed with the billing team (required)', escalate: 'Why, and what you need (required)', note: 'Your note (required)' }[action];
    const m = openModal(`<h2>${esc(title)} · ${esc(caseId)}</h2>
      ${needsCode ? `<div class="field"><label>How did it end?</label><select class="input" id="ac-code">${(c.resolution_codes || []).map((r) => `<option value="${esc(r)}" ${action === 'dismiss' && r === 'no_leak_found' ? 'selected' : ''}>${esc(RESOLUTION_TEXT[r] || r)}</option>`).join('')}</select></div>` : ''}
      ${action === 'escalate' ? '<div class="field"><label>Escalate to</label><input class="input" id="ac-to" value="zone supervisor"></div>' : ''}
      <div class="field"><label>Note</label><textarea class="input" id="ac-note" placeholder="${esc(hint)}"></textarea></div>
      <div class="flex"><button class="btn primary" id="ac-go">Confirm</button><button class="btn" data-close>Cancel</button></div>
      <div class="error-box" id="ac-err" hidden></div>`);
    $('#ac-go', m).addEventListener('click', async () => {
      try {
        await act(caseId, { action, note: $('#ac-note', m).value, resolution_code: needsCode ? $('#ac-code', m).value : undefined, escalate_to: $('#ac-to', m) ? $('#ac-to', m).value : undefined });
        closeModal();
        toast(`${caseId}: ${ACTION_TEXT[action] || action}`);
        reload();
      } catch (err) { const e = $('#ac-err', m); e.hidden = false; e.textContent = errorText(err); }
    });
  }));
}

// ------------------------------------------------------------------ 11 Crews
export async function crews(el) {
  const d = await api.get('/api/v1/crews');
  const list = d.crews || [];
  el.innerHTML = `
    ${pageHead('Crews', 'Who can go out right now. Shift times are UTC with Dhaka time underneath. Free slots = jobs allowed per shift minus jobs the crew already has. Digging crews are never suggested before a leak is confirmed.')}
    <div class="grid g4">
      ${kpi('Crews', list.length, 'on the roster')}
      ${kpi('Can go now', list.filter((c) => c.dispatchable).length, 'available with a free slot')}
      ${kpi('Free slots', list.reduce((a, c) => a + c.remaining_capacity, 0), 'jobs this shift')}
      ${kpi('Areas waiting', d.suggestions.filter((s) => !s.case_status || ['detected', 'escalated'].includes(s.case_status)).length, `${d.suggestions.filter((s) => s.suggested_crew).length} have a suggested crew`)}
    </div>
    <div class="card flush mt"><h3>Roster</h3>${table([
    { label: 'Crew', render: (c) => `<b>${esc(c.crew_id)}</b><div class="tiny muted">${esc(c.crew_name)}</div>` },
    { label: 'Type', render: (c) => esc(c.crew_type.replace(/_/g, ' ')) },
    { label: 'Status', render: (c) => `<span class="tag ${c.dispatchable ? 'inv' : c.status === 'busy' ? '' : 'dim'}">${esc(c.status.replace(/_/g, ' '))}</span>` },
    { label: 'Shift (UTC)', render: (c) => `${fmt.short(c.shift_start)} → ${fmt.short(c.shift_end)}<div class="tiny muted">${esc(c.shift)} · Dhaka ${fmt.dhaka(c.shift_start).slice(11)} → ${fmt.dhaka(c.shift_end).slice(11)}</div>` },
    { label: 'On shift', render: (c) => (c.in_shift ? 'yes' : '<span class="muted">no</span>') },
    { label: 'Free slots', render: (c) => `${c.remaining_capacity}/${c.max_jobs_per_shift}${meter(c.max_jobs_per_shift ? (c.max_jobs_per_shift - c.remaining_capacity) / c.max_jobs_per_shift : 0)}` },
    { label: 'Zone', key: 'base_zone_code' },
    { label: 'Working on / suggested', render: (c) => `${c.active_jobs.map((j) => `<a href="#/cases/${esc(j)}">${esc(j)}</a>`).join(', ') || '—'}<div class="tiny muted">${c.suggested_jobs.join(', ')}</div>` },
    { label: 'Notes', render: (c) => `<span class="small muted">${c.notes.map(esc).join('; ')}</span>` },
  ], list)}</div>
    <div class="card flush mt"><h3>Who should go where</h3>${table([
    { label: 'Rank', render: (s) => `#${s.rank}` }, { label: 'Area', render: (s) => idTag(s.dma_id) }, { label: 'Group', render: (s) => groupBadge(s.lane) },
    { label: 'Priority', align: 'right', render: (s) => fmt.num(s.priority_score, 1) },
    { label: 'Needs', render: (s) => `<span class="small">${esc((s.action_crew_types || []).map((x) => x.replace(/_/g, ' ')).join(' or ') || '—')}</span>` },
    { label: 'Suggested crew', render: (s) => (s.suggested_crew ? `${idTag(s.suggested_crew.crew_id)} ${esc(s.suggested_crew.crew_type.replace(/_/g, ' '))}` : '—') },
    { label: 'Note', render: (s) => `<span class="small muted">${esc(s.allocation_note || '')}</span>` },
    { label: 'Case', render: (s) => (s.case_id ? `<a href="#/cases/${esc(s.case_id)}">${esc(s.case_id)}</a> ${caseStatus(s.case_status)}` : '—') },
  ], d.suggestions, { empty: 'No area needs a crew right now' })}</div>`;
}

// ------------------------------------------------------------------ 12 Audit log
export async function audit(el) {
  let entity = '';
  let epoch = 'current';
  let search = '';
  el.innerHTML = `
    ${pageHead('Audit log', 'Everything people and the system did: case steps, work-order updates, data reloads and test scenarios. Nothing is ever deleted, not even by "Start over".',
    '<a class="btn" href="/api/v1/audit/export.csv">Export CSV</a>')}
    <div class="toolbar">
      <div class="seg" id="a-ent"><button data-v="" class="on">Everything</button><button data-v="case">Cases</button><button data-v="work_order">Work orders</button><button data-v="system">System</button></div>
      <div class="seg" id="a-ep"><button data-v="current" class="on">Since last data reload</button><button data-v="all">All time</button></div>
      <input class="input" id="a-q" placeholder="Search…" style="max-width:240px">
    </div>
    <div class="card flush" id="a-table"><div class="loading">Loading</div></div>`;
  const draw = async () => {
    const d = await api.get(`/api/v1/audit?epoch=${epoch}${entity ? `&entity_type=${entity}` : ''}&limit=1000`);
    const rows = (d.items || []).filter((a) => !search || JSON.stringify(a).toLowerCase().includes(search));
    $('#a-table', el).innerHTML = table([
      { label: 'When (UTC)', render: (a) => `${esc(fmt.ts(a.at))}<div class="tiny muted">data ${esc(a.data_clock || '—')}</div>` },
      { label: 'What', render: (a) => `<b>${esc(ACTION_TEXT[a.action] || a.action)}</b>` },
      { label: 'On', render: (a) => `${esc(ENTITY[a.entity_type] || a.entity_type)} ${a.entity_type === 'case' ? `<a href="#/cases/${esc(a.entity_id)}">${esc(a.entity_id)}</a>` : esc(a.entity_id)}` },
      { label: 'Change', render: (a) => (a.from_status || a.to_status ? `<span class="small">${esc(CASE_STATUS[a.from_status] || a.from_status || 'start')} → ${esc(CASE_STATUS[a.to_status] || a.to_status || '')}</span>` : '') },
      { label: 'Who', render: (a) => `${esc(a.actor)}<div class="tiny muted">${esc((a.actor_role || '').replace(/_/g, ' '))}</div>` },
      { label: 'Note', render: (a) => `<span class="small">${esc(a.note || '')}</span>` },
    ], rows, { empty: 'No entries' });
  };
  const seg = (id, set) => $$(`#${id} button`, el).forEach((b) => b.addEventListener('click', () => {
    set(b.dataset.v);
    $$(`#${id} button`, el).forEach((x) => x.classList.toggle('on', x === b));
    draw();
  }));
  seg('a-ent', (v) => { entity = v; });
  seg('a-ep', (v) => { epoch = v; });
  $('#a-q', el).addEventListener('input', (e) => { search = e.target.value.toLowerCase(); draw(); });
  await draw();
}
