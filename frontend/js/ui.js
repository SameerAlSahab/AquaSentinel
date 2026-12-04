// Shared helpers, plain-English labels and small components.
import { api, identity, ApiError } from './api.js';

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

// ------------------------------------------------------------------ theme
export function getTheme() { return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'; }
export function setTheme(t) {
  document.documentElement.dataset.theme = t;
  try { window.localStorage.setItem('aqs_theme', t); } catch { /* storage blocked: keep for this visit */ }
}
export function cssVar(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }

// ------------------------------------------------------------------ formatting
export const fmt = {
  num: (v, d = 1) => (v === null || v === undefined || Number.isNaN(Number(v)) ? '—' : Number(v).toFixed(d)),
  int: (v) => (v === null || v === undefined ? '—' : Math.round(v).toLocaleString('en-US')),
  pct: (v, d = 0) => (v === null || v === undefined ? '—' : `${(v * 100).toFixed(d)}%`),
  spct: (v, d = 1) => (v === null || v === undefined ? '—' : `${v >= 0 ? '+' : ''}${(v * 100).toFixed(d)}%`),
  ts: (s) => (s ? s.replace('T', ' ') : '—'),
  short: (s) => (s ? s.slice(5, 16).replace('T', ' ') : '—'),
  dhaka: (s) => {
    if (!s) return '—';
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) return s;
    return new Date(d.getTime() + 6 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' ');
  },
};

// ------------------------------------------------------------------ plain-English labels
export const GROUPS = {
  investigate: { label: 'Investigate', sym: '▲', v: '--g-investigate', help: 'Strong sign of a real leak. Send a listening (acoustic) crew to confirm before any digging.' },
  multi_cause: { label: 'Several causes', sym: '■', v: '--g-multi', help: 'More than one thing is happening, e.g. hot-weather demand and a leak at the same time.' },
  verify_reports: { label: 'Verify reports first', sym: '?', v: '--g-verify', help: 'People are complaining but the meters look normal. Call back and take a pressure reading before sending a repair crew.' },
  degraded: { label: 'Stale data, check', sym: '◌', v: '--g-stale', help: 'A sensor is late or offline. We use the last good reading and trust it less. Check the data first.' },
  artifact: { label: 'Likely a data error', sym: '≈', v: '--g-artifact', help: 'Looks like a billing or meter-data problem, not water leaving the pipes. Desk check only.' },
  watch: { label: 'Watch', sym: '○', v: '--g-watch', help: 'Something moved a little. Look again at the next data update.' },
  monitor: { label: 'Routine', sym: '·', v: '--g-routine', help: 'Nothing unusual.' },
};
export const CHECK_NAME = { temporal: 'Flow trend', hydraulic: 'Pressure', reports: 'Complaints', impact: 'Impact', model: 'Learned model', fusion: 'Main ranking', prior: 'Starting point', result: 'Result' };
export const FACTOR_LABEL = {
  physical_loss_likelihood: 'Chance of a real leak',
  service_disruption: 'Service trouble (complaints, low pressure)',
  impact: 'Who is affected (sites, people, volume)',
  urgency: 'Work-order deadline',
  nrw_volume: 'How much water is being lost',
  night_flow_uplift: 'Night flow above normal',
  reports_24h: 'Complaints in the last 24 h',
  critical_site: 'Hospital, clinic or school in the area',
};
export const RULE_TITLE = {
  P1: 'Complaints, but the meters look normal',
  P2: 'Meters point to a leak, nobody has complained',
  P3: 'Flow says leak, pressure says fine',
  P4: 'Looks like a billing batch, not a leak',
  P5: 'Demand went up, loss did not',
  P6: 'Two things at once: demand and loss',
  P7: 'Some data is late or estimated',
  P8: 'One of the checks is not running',
  P9: 'Learned model is off, rules only',
  P10: 'Big impact, but not sure enough',
  P11: 'Backup ranking in use',
  P12: 'Recently repaired',
  P13: 'Service trouble without a leak pattern',
};
export const RULE_KIND = { conflict: 'signals disagree', degradation: 'data or system problem', review: 'needs a person', info: 'note', policy: 'note' };
export const CASE_STATUS = {
  detected: 'new', assigned: 'crew assigned', acknowledged: 'crew accepted', investigating: 'on site',
  escalated: 'escalated', resolved: 'closed', dismissed: 'closed – not real',
};
export const ACTION_TEXT = {
  detected: 'Case opened by the system', assign: 'Crew assigned', acknowledge: 'Crew accepted the job',
  start: 'Work started on site', resolve: 'Case closed', escalate: 'Escalated', dismiss: 'Closed as not a real problem',
  reopen: 'Case reopened', note: 'Note added', take_ownership: 'Owner changed', reprioritized: 'Rank changed',
  resolved_via_work_order: 'Closed from the work order', wo_update_merged: 'Work order updated',
  baseline_loaded: 'Data reloaded from the pack', scenario_applied: 'Test scenario played',
};
export const RESOLUTION_TEXT = {
  leak_repaired: 'Leak repaired', no_leak_found: 'No leak found', billing_artifact_confirmed: 'Billing error confirmed',
  demand_surge_confirmed: 'Demand surge confirmed', supply_interruption: 'Supply interruption', duplicate_reports: 'Repeat complaints',
  sensor_fault: 'Sensor fault', referred_to_other_team: 'Handed to another team', other: 'Other',
};
export const PROBLEM_TEXT = {
  leak_visible: 'Visible leak', no_water: 'No water', low_pressure: 'Low pressure', supply_unclear: 'Supply problem (unclear)',
  water_quality: 'Dirty water', waterlogging: 'Waterlogging', other: 'Other',
};
export const LANG_TEXT = { bn: 'Bangla', en: 'English', banglish: 'Banglish', mixed: 'mixed', unknown: 'unknown' };
export const CHANNEL_TEXT = { social: 'social media', app: 'app', call_center: 'call centre', ward_booth: 'ward booth' };

// ------------------------------------------------------------------ badges
export function groupBadge(lane) {
  const g = GROUPS[lane] || { label: lane || '—', sym: '·', v: '--dim', help: '' };
  return `<span class="tag" title="${esc(g.help)}"><i class="sw" style="background:var(${g.v})"></i>${esc(g.sym)} ${esc(g.label)}</span>`;
}
export function patternBadge(pattern, label) {
  const cls = { physical_leak: 'red', leak_and_surge: 'inv', billing_artifact: 'hatch', demand_surge: 'dim', watch: '', normal: 'dim', insufficient: 'dim' }[pattern] ?? '';
  return `<span class="tag ${cls}">${esc(label || pattern || '—')}</span>`;
}
export function confBadge(conf) {
  if (conf === null || conf === undefined) return '<span class="tag dim">—</span>';
  const band = conf >= 0.75 ? 'High' : conf >= 0.5 ? 'Medium' : 'Low';
  const glyph = band === 'High' ? '█' : band === 'Medium' ? '▒' : '░';
  return `<span class="tag" title="How sure the system is about this ranking">${glyph} ${band} ${fmt.pct(conf)}</span>`;
}
export function reviewMark(flag) { return flag ? '<span class="yes">yes</span>' : '<span class="no">no</span>'; }
export function feedBadge(status) {
  const map = { live: '● live', stale: '◌ late', offline: '× offline', no_coverage: '– no sensor', unknown: '?' };
  const cls = status === 'offline' ? 'red' : status === 'stale' ? 'hatch' : status === 'live' ? '' : 'dim';
  return `<span class="tag ${cls}">${esc(map[status] || status || '—')}</span>`;
}
export function caseStatus(status) {
  const cls = { escalated: 'red', resolved: 'dim', dismissed: 'dim', detected: 'inv' }[status] ?? '';
  return `<span class="tag ${cls}">${esc(CASE_STATUS[status] || status || '—')}</span>`;
}
export function batchStatus(status) {
  const cls = { rejected: 'red', partial: 'hatch', ok: '', empty: 'dim' }[status] ?? '';
  const txt = { ok: 'ok', partial: 'some refused', rejected: 'refused', empty: 'empty' }[status] || status;
  return `<span class="tag ${cls}">${esc(txt)}</span>`;
}
export const idTag = (v) => `<span class="id">${esc(v)}</span>`;

export function meter(value) {
  const v = Math.max(0, Math.min(1, Number(value) || 0));
  return `<div class="meter"><span style="width:${(v * 100).toFixed(0)}%"></span></div>`;
}
export function kpi(label, value, note = '', alert = false) {
  return `<div class="card kpi ${alert ? 'alert' : ''}"><span class="label">${esc(label)}</span><span class="value">${value}</span><span class="note">${note}</span></div>`;
}
export function pageHead(title, sub = '', actions = '') {
  return `<div class="page-head"><div><h1>${esc(title)}</h1>${sub ? `<div class="sub">${sub}</div>` : ''}</div>${actions ? `<div class="actions">${actions}</div>` : ''}</div>`;
}
export function tabs(items, current) {
  return `<nav class="tabs">${items.map((t) => `<a href="${t.href}" class="${t.id === current ? 'on' : ''}">${esc(t.label)}${t.count !== undefined ? ` <span class="count">[${t.count}]</span>` : ''}</a>`).join('')}</nav>`;
}
export function groupLegend() {
  return `<div class="legend">${Object.values(GROUPS).map((g) => `<span title="${esc(g.help)}"><i style="background:var(${g.v})"></i>${esc(g.sym)} ${esc(g.label)}</span>`).join('')}</div>`;
}

export function table(columns, rows, opts = {}) {
  if (!rows || !rows.length) return `<div class="empty">${esc(opts.empty || 'Nothing to show')}</div>`;
  const head = columns.map((c) => `<th class="${c.align === 'right' ? 'num' : ''}">${esc(c.label)}</th>`).join('');
  const body = rows.map((r, i) => {
    const attrs = opts.rowAttrs ? opts.rowAttrs(r, i) : '';
    return `<tr ${attrs}>${columns.map((c) => `<td class="${c.align === 'right' ? 'num' : ''} ${c.cls || ''}">${c.render ? c.render(r, i) : esc(r[c.key])}</td>`).join('')}</tr>`;
  }).join('');
  return `<div class="table-wrap"><table class="t"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

export function checksCells(rs) {
  if (!rs || !Object.keys(rs).length) return '<span class="dim small">—</span>';
  const cell = (key) => {
    const s = rs[key];
    if (!s) return '';
    return `<div class="check-cell ${s.available ? '' : 'off'}" title="${esc(CHECK_NAME[key])}: signal ${fmt.num(s.score, 2)}, trust ${fmt.num(s.reliability, 2)}">
      <div>${esc(CHECK_NAME[key])}</div><div class="n">${s.available ? fmt.num(s.score, 2) : 'off'}</div>${meter(s.available ? s.score : 0)}</div>`;
  };
  return `<div class="checks">${cell('temporal')}${cell('hydraulic')}${cell('reports')}</div>`;
}

export function factorBars(factors) {
  if (!factors || !factors.length) return '';
  const max = Math.max(...factors.map((f) => f.weight * 100), 1);
  return factors.map((f) => `<div class="factor-row" title="value ${fmt.num(f.value, 3)} × weight ${Math.round(f.weight * 100)}%">
      <span>${esc(FACTOR_LABEL[f.key] || f.label)} <span class="dim">(${Math.round(f.weight * 100)}%)</span></span>
      <span class="bar"><span style="width:${Math.max(0, (100 * f.contribution) / max).toFixed(0)}%"></span></span>
      <span class="right">${fmt.num(f.contribution, 1)}</span></div>`).join('');
}

export function evidenceList(items) {
  if (!items || !items.length) return '<div class="dim small">Nothing recorded.</div>';
  return `<ul class="evidence">${items.map((e) => `<li><span class="who">${esc(CHECK_NAME[e.role] || e.role)}</span><span>${esc(e.text)}${e.source ? `<span class="src">from ${esc(e.source)}</span>` : ''}</span></li>`).join('')}</ul>`;
}

export function rulesList(policies) {
  if (!policies || !policies.length) return '<div class="dim small">No special rule applied. All checks agree.</div>';
  return policies.map((p) => `<div class="rule ${esc(p.kind)}"><div class="flex between"><b>${esc(RULE_TITLE[p.id] || p.name)}</b><span class="rid">${esc(p.id)} · ${esc(RULE_KIND[p.kind] || p.kind)}</span></div>
    <div class="small">${esc(p.detail)}</div><div class="tiny muted">What it changes: ${esc(p.effect)}</div></div>`).join('');
}

export function cautionList(caveats) {
  if (!caveats || !caveats.length) return '<div class="dim small">No cautions.</div>';
  return caveats.map((c) => `<div class="caution">${esc(c)}</div>`).join('');
}

// ------------------------------------------------------------------ toast / modal / drawer
export function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), kind === 'error' ? 7000 : 3500);
}
export function openModal(html) {
  const m = $('#modal');
  m.innerHTML = `<button class="btn sm close" data-close>close ×</button>${html}`;
  m.classList.add('open');
  $('#modal-back').classList.add('open');
  $$('[data-close]', m).forEach((b) => b.addEventListener('click', closeModal));
  return m;
}
export function closeModal() { $('#modal').classList.remove('open'); $('#modal-back').classList.remove('open'); }
export function modalOpen() { return $('#modal').classList.contains('open') || $('#drawer').classList.contains('open'); }
export function closeDrawer() { $('#drawer').classList.remove('open'); $('#drawer-back').classList.remove('open'); }

export function errorText(err) {
  if (err instanceof ApiError) return err.status ? `${err.message} (HTTP ${err.status})` : err.message;
  return String(err && err.message ? err.message : err);
}

// ------------------------------------------------------------------ "why this rank" (shared by drawer and page)
export function renderWhy(data) {
  const it = data.item;
  const exp = data.explanation || {};
  const rs = it.role_signals || {};
  const steps = (it.waterfall || []).filter((w) => w.role !== 'result').map((w) => {
    if (w.role === 'prior') return { ...w, label: 'Starting point: about 5 in 100 areas have a leak on any day' };
    const s = rs[w.role] || {};
    return { ...w, label: `${CHECK_NAME[w.role] || w.role}: signal ${fmt.num(s.score, 2)}, trust ${fmt.num(s.reliability, 2)}` };
  });
  const cautions = [...(it.caveats || []), ...(it.review_reasons || []).map((r) => `Needs a person: ${r}`)];
  return `
    <div class="flex wrap" style="margin-bottom:12px">
      ${idTag(it.dma_id)} <b>${esc(it.dma_name || '')}</b> ${groupBadge(it.lane)} ${confBadge(it.confidence)}
      <span class="small">review: ${reviewMark(it.review_required)}</span>
      ${it.degraded ? '<span class="tag hatch">◌ stale data</span>' : ''}
      <span class="small muted">rank #${it.rank} · priority ${fmt.num(it.priority_score, 1)}</span>
    </div>
    <div class="grid g2">
      <div class="col">
        <div class="card"><h3>In plain words</h3><div class="plain-card">${esc(exp.card_en || '')}</div></div>
        <div class="card"><h3>বাংলায় (for the field team)</h3><div class="bn-card bn" lang="bn">${esc(exp.alert_bn || '')}</div>
          <div class="tiny dim" style="margin-top:6px">Written from stored readings only. No AI text generation, no invented numbers.</div></div>
      </div>
      <div class="col">
        <div class="card"><h3>How the score is built <span class="right">${fmt.num(it.priority_score, 1)} / 100</span></h3>${factorBars(it.factors)}
          ${it.lane_multiplier && it.lane_multiplier !== 1 ? `<div class="tiny muted" style="margin-top:6px">Group adjustment ×${it.lane_multiplier} (score before: ${fmt.num(it.priority_base, 1)})</div>` : ''}</div>
        <div class="card"><h3>What each check says</h3>${checksCells(rs)}
          <div class="small" style="margin-top:10px">Chance of a real leak <b>${fmt.pct(it.physical_loss_probability)}</b> · service trouble <b>${fmt.num(it.service_disruption, 2)}</b> · impact <b>${fmt.num(it.impact_score, 2)}</b></div></div>
      </div>
    </div>
    <div class="grid g2 mt">
      <div class="card"><h3>How the evidence adds up</h3>
        <div class="chart-box short"><canvas data-waterfall='${esc(JSON.stringify(steps))}'></canvas></div>
        ${table([{ label: 'Step', render: (w) => esc(w.label) }, { label: 'Moves the odds', align: 'right', render: (w) => fmt.num(w.value, 2) }, { label: 'Note', render: (w) => `<span class="muted small">${esc(w.note || '')}</span>` }], steps)}
        <div class="tiny dim" style="margin-top:6px">Positive numbers push towards "real leak", negative numbers push away. Untrusted data moves the odds less.</div></div>
      <div class="card"><h3>Special rules that applied</h3>${rulesList(it.policies)}</div>
    </div>
    <div class="grid g2 mt">
      <div class="card"><h3>Evidence (with where it came from)</h3>${evidenceList(it.evidence)}</div>
      <div class="col">
        <div class="card"><h3>Next step</h3><div class="strong">${esc(it.recommended_action)}</div>
          ${it.suggested_crew ? `<div class="small" style="margin-top:6px">Suggested crew: ${idTag(it.suggested_crew.crew_id)} ${esc(it.suggested_crew.crew_name)} (${esc(it.suggested_crew.crew_type.replace(/_/g, ' '))})</div>` : ''}
          <div class="small muted" style="margin-top:6px">${esc(it.allocation_note || '')}</div></div>
        <div class="card"><h3>Other options we considered</h3>${(it.alternatives || []).length ? it.alternatives.map((a) => `<div class="small" style="margin-bottom:6px"><b>${esc(a.action)}</b><br><span class="muted">Not now: ${esc(a.why_not)}</span></div>`).join('') : '<div class="dim small">—</div>'}</div>
        <div class="card"><h3>Left to people</h3>${(it.human_decisions || []).map((d) => `<div class="small">– ${esc(d)}</div>`).join('') || '<div class="dim small">Nothing to decide right now.</div>'}</div>
        <div class="card"><h3>Cautions</h3>${cautionList(cautions)}</div>
      </div>
    </div>
    <div class="tiny dim" style="margin-top:10px">Ranking rules ${esc(data.policy_version)} · data time ${esc(data.data_clock)}</div>`;
}

export async function openWhyDrawer(dmaId, afterRender) {
  const d = $('#drawer');
  d.innerHTML = '<div class="loading">Loading</div>';
  d.classList.add('open');
  $('#drawer-back').classList.add('open');
  try {
    const data = await api.get(`/api/v1/explain/${encodeURIComponent(dmaId)}`);
    d.innerHTML = `<button class="btn sm close" id="drawer-close">close ×</button>
      <h2>Why ${esc(dmaId)} is #${data.rank}</h2>
      <div class="flex wrap" style="margin-bottom:12px">
        <a class="btn sm" href="#/why/${encodeURIComponent(dmaId)}" data-dl>Open as a page</a>
        <a class="btn sm" href="#/areas/${encodeURIComponent(dmaId)}" data-dl>Area details</a>
        ${data.item.case_id ? `<a class="btn sm primary" href="#/cases/${encodeURIComponent(data.item.case_id)}" data-dl>Open ${esc(data.item.case_id)}</a>` : ''}
      </div>
      ${renderWhy(data)}`;
    $('#drawer-close').addEventListener('click', closeDrawer);
    $$('[data-dl]', d).forEach((a) => a.addEventListener('click', closeDrawer));
    if (afterRender) afterRender(d);
  } catch (err) {
    d.innerHTML = `<button class="btn sm close" id="drawer-close">close ×</button><div class="error-box">${esc(errorText(err))}</div>`;
    $('#drawer-close').addEventListener('click', closeDrawer);
  }
}

export { api, identity };
