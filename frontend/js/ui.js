// Shared UI helpers and components (string templates + small DOM utilities).
import { api, identity, ApiError } from './api.js';

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export const fmt = {
  num: (v, d = 1) => (v === null || v === undefined || Number.isNaN(v) ? '—' : Number(v).toFixed(d)),
  int: (v) => (v === null || v === undefined ? '—' : Math.round(v).toLocaleString('en-US')),
  pct: (v, d = 0) => (v === null || v === undefined ? '—' : `${(v * 100).toFixed(d)}%`),
  spct: (v, d = 1) => (v === null || v === undefined ? '—' : `${v >= 0 ? '+' : ''}${(v * 100).toFixed(d)}%`),
  ts: (s) => (s ? s.replace('T', ' ').replace('Z', 'Z') : '—'),
  short: (s) => (s ? s.slice(5, 16).replace('T', ' ') : '—'),
  local: (s) => {
    if (!s) return '—';
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) return s;
    const t = new Date(d.getTime() + 6 * 3600 * 1000);
    return t.toISOString().slice(0, 16).replace('T', ' ') + ' BST';
  },
};

export const LANES = {
  investigate: { label: 'Investigate', color: 'var(--lane-investigate)', icon: '▲' },
  multi_cause: { label: 'Multi-cause', color: 'var(--lane-multi_cause)', icon: '◆' },
  degraded: { label: 'Degraded – verify', color: 'var(--lane-degraded)', icon: '◌' },
  verify_reports: { label: 'Verification-first', color: 'var(--lane-verify_reports)', icon: '?' },
  artifact: { label: 'Data artifact', color: 'var(--lane-artifact)', icon: '≋' },
  watch: { label: 'Watch', color: 'var(--lane-watch)', icon: '◔' },
  monitor: { label: 'Monitor', color: 'var(--lane-monitor)', icon: '·' },
};

export function laneBadge(lane, label) {
  const l = LANES[lane] || { label: lane || '—', color: 'var(--text-3)', icon: '·' };
  return `<span class="badge lane" title="${esc(label || l.label)}"><span class="sw" style="background:${l.color}"></span>${esc(l.icon)} ${esc(label || l.label)}</span>`;
}

export function confBadge(conf, band) {
  const cls = band === 'High' ? 'good' : band === 'Medium' ? 'warning' : 'critical';
  const icon = band === 'High' ? '●' : band === 'Medium' ? '◐' : '○';
  return `<span class="badge ${cls}">${icon} ${esc(band || '—')} ${conf !== undefined && conf !== null ? fmt.pct(conf) : ''}</span>`;
}

export function reviewBadge(flag) {
  return flag ? '<span class="badge serious">⚑ Review required</span>' : '<span class="badge outline">no review flag</span>';
}

export function feedBadge(status) {
  const map = { live: ['good', '● live'], stale: ['degraded', '◌ stale'], offline: ['critical', '✕ offline'], no_coverage: ['neutral', '– no sensor'], unknown: ['neutral', '?'] };
  const [cls, txt] = map[status] || ['neutral', status || '—'];
  return `<span class="badge ${cls}">${esc(txt)}</span>`;
}

export function statusBadge(status) {
  const map = { detected: 'info', assigned: 'warning', acknowledged: 'warning', investigating: 'serious', escalated: 'critical', resolved: 'good', dismissed: 'neutral', ok: 'good', partial: 'warning', rejected: 'critical', empty: 'neutral', up: 'good', down: 'critical' };
  return `<span class="badge ${map[status] || 'neutral'}">${esc(status || '—')}</span>`;
}

export function meter(value, cls = '') {
  const v = Math.max(0, Math.min(1, Number(value) || 0));
  return `<div class="meter ${cls}"><span style="width:${(v * 100).toFixed(0)}%"></span></div>`;
}

export function kpi(label, value, note = '', tone = '') {
  return `<div class="card kpi ${tone ? 'tone-' + tone : ''}"><span class="label">${esc(label)}</span><span class="value">${value}</span><span class="note">${note}</span></div>`;
}

export function table(columns, rows, opts = {}) {
  if (!rows || !rows.length) return `<div class="empty">${esc(opts.empty || 'No data')}</div>`;
  const head = columns.map((c) => `<th class="${c.align === 'right' ? 'num' : ''}" ${c.width ? `style="width:${c.width}"` : ''}>${esc(c.label)}</th>`).join('');
  const body = rows.map((r, i) => {
    const attrs = opts.rowAttrs ? opts.rowAttrs(r, i) : '';
    const cells = columns.map((c) => `<td class="${c.align === 'right' ? 'num' : ''} ${c.cls || ''}">${c.render ? c.render(r, i) : esc(r[c.key])}</td>`).join('');
    return `<tr ${attrs}>${cells}</tr>`;
  }).join('');
  return `<div class="table-wrap"><table class="t"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

export function signalTrio(rs) {
  if (!rs) return '';
  const cell = (key, name) => {
    const s = rs[key];
    if (!s) return '';
    return `<div class="signal ${s.available ? '' : 'off'}" title="${esc(name)}: score ${fmt.num(s.score, 2)}, reliability ${fmt.num(s.reliability, 2)}, log-odds contribution ${fmt.num(s.contribution, 2)}">
      <div class="dim tiny">${esc(name)}</div><div class="n">${s.available ? fmt.num(s.score, 2) : 'down'}</div>${meter(s.score)}
      <div class="tiny dim">rel ${s.available ? fmt.num(s.reliability, 2) : '—'}</div></div>`;
  };
  return `<div class="signal-trio">${cell('temporal', 'Temporal')}${cell('hydraulic', 'Hydraulic')}${cell('reports', 'Reports')}</div>`;
}

export function factorBars(factors) {
  if (!factors || !factors.length) return '';
  const max = Math.max(...factors.map((f) => f.weight * 100), 1);
  return factors.map((f) => `<div class="factor-row" title="value ${fmt.num(f.value, 3)} × weight ${f.weight}">
      <span>${esc(f.label)}</span>
      <span class="bar"><span style="width:${(100 * f.contribution / max).toFixed(0)}%"></span></span>
      <span class="right mono">${fmt.num(f.contribution, 1)}</span></div>`).join('');
}

export function evidenceList(items) {
  if (!items || !items.length) return '<div class="dim">No evidence recorded.</div>';
  return `<ul class="evidence-list">${items.map((e) => `<li><span class="role">${esc(e.role)}</span><span>${esc(e.text)}${e.source ? `<span class="src">${esc(e.source)}</span>` : ''}</span></li>`).join('')}</ul>`;
}

export function policyList(policies) {
  if (!policies || !policies.length) return '<div class="dim">No fusion policy fired.</div>';
  return policies.map((p) => `<div class="policy ${esc(p.kind)}"><div class="flex between"><b>${esc(p.name)}</b><span class="pid">${esc(p.id)} · ${esc(p.kind)}</span></div><div class="small">${esc(p.detail)}</div><div class="tiny dim">Effect: ${esc(p.effect)}</div></div>`).join('');
}

export function caveatList(caveats) {
  if (!caveats || !caveats.length) return '<div class="dim small">No caveats.</div>';
  return caveats.map((c) => `<div class="caveat">${esc(c)}</div>`).join('');
}

// ---------------------------------------------------------------- toast / modal / drawer
export function toast(msg, kind = '') {
  const box = $('#toasts');
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), kind === 'error' ? 7000 : 4000);
}

export function openModal(html) {
  const m = $('#modal');
  m.innerHTML = `<button class="btn sm ghost close" data-close>✕</button>${html}`;
  m.classList.add('open');
  $('#modal-back').classList.add('open');
  $$('[data-close]', m).forEach((b) => b.addEventListener('click', closeModal));
  return m;
}
export function closeModal() { $('#modal').classList.remove('open'); $('#modal-back').classList.remove('open'); }
export function modalOpen() { return $('#modal').classList.contains('open') || $('#drawer').classList.contains('open'); }

export function errorText(err) {
  if (err instanceof ApiError) return err.status ? `${err.status}: ${err.message}` : err.message;
  return String(err && err.message ? err.message : err);
}

// ---------------------------------------------------------------- explanation renderer (shared)
export function renderExplanation(data, { full = true } = {}) {
  const it = data.item;
  const exp = data.explanation || {};
  const t = data.temporal || {};
  const h = data.hydraulic || {};
  const r = data.reports || {};
  const wf = (it.waterfall || []).filter((w) => w.role !== 'result');
  return `
    <div class="flex wrap" style="margin-bottom:10px">
      <span class="tag">${esc(it.dma_id)}</span><b>${esc(it.dma_name || '')}</b>
      ${laneBadge(it.lane, it.lane_label)} ${confBadge(it.confidence, it.confidence_band)} ${reviewBadge(it.review_required)}
      ${it.degraded ? '<span class="badge degraded">◌ degraded data</span>' : ''}
    </div>
    <div class="grid g2">
      <div class="col">
        <div class="card-en">${esc(exp.card_en || '')}</div>
        <div class="alert-bn bn" lang="bn">${esc(exp.alert_bn || '')}</div>
        <div class="tiny dim">${esc(exp.generated_by || '')}</div>
      </div>
      <div class="col">
        <div class="card"><h3>Ranking factors <span class="right mono">${fmt.num(it.priority_score, 1)} / 100 · rank #${it.rank}</span></h3>
          ${factorBars(it.factors)}
          ${it.lane_multiplier && it.lane_multiplier !== 1 ? `<div class="tiny dim">Lane multiplier ×${it.lane_multiplier} applied (base ${fmt.num(it.priority_base, 1)})</div>` : ''}
        </div>
        <div class="card"><h3>Role signals (independent)</h3>${signalTrio(it.role_signals)}
          <div class="sep"></div>
          <div class="small">Fused physical-loss probability <b>${fmt.pct(it.physical_loss_probability)}</b> · service disruption <b>${fmt.num(it.service_disruption, 2)}</b> · impact <b>${fmt.num(it.impact_score, 2)}</b></div>
        </div>
      </div>
    </div>
    ${full ? `
    <div class="grid g2" style="margin-top:14px">
      <div class="card"><h3>Evidence fusion (log-odds contributions)</h3>
        <div class="chart-box short"><canvas data-waterfall='${esc(JSON.stringify(wf))}'></canvas></div>
        ${table([{ label: 'Step', render: (w) => esc(w.label) }, { label: 'Δ log-odds', align: 'right', render: (w) => `<span class="mono">${fmt.num(w.value, 2)}</span>` }, { label: 'Note', render: (w) => `<span class="dim small">${esc(w.note || '')}</span>` }], wf)}
      </div>
      <div class="card"><h3>Fusion policies & conflicts</h3>${policyList(it.policies)}</div>
    </div>
    <div class="grid g2" style="margin-top:14px">
      <div class="card"><h3>Evidence (inspectable, with source)</h3>${evidenceList(it.evidence)}</div>
      <div class="col">
        <div class="card"><h3>Recommended next step</h3><div class="hl">${esc(it.recommended_action)}</div>
          <div class="small dim" style="margin-top:6px">${esc(it.allocation_note || '')}</div>
          ${it.suggested_crew ? `<div class="small" style="margin-top:6px">Suggested crew: <b>${esc(it.suggested_crew.crew_id)}</b> ${esc(it.suggested_crew.crew_name)} (${esc(it.suggested_crew.crew_type)})</div>` : ''}
        </div>
        <div class="card"><h3>Alternatives considered</h3>${(it.alternatives || []).length ? it.alternatives.map((a) => `<div class="small" style="margin-bottom:6px"><b>${esc(a.action)}</b><br><span class="dim">Not chosen: ${esc(a.why_not)}</span></div>`).join('') : '<div class="dim small">—</div>'}</div>
        <div class="card"><h3>Humans still decide</h3>${(it.human_decisions || []).map((d) => `<div class="small">• ${esc(d)}</div>`).join('') || '<div class="dim small">—</div>'}</div>
        <div class="card"><h3>Caveats & uncertainty</h3>${caveatList(it.caveats)}
          ${it.review_reasons && it.review_reasons.length ? `<div class="sep"></div><div class="small"><b>Review reasons:</b> ${it.review_reasons.map(esc).join('; ')}</div>` : ''}</div>
      </div>
    </div>
    <div class="tiny dim" style="margin-top:10px">Policy ${esc(data.policy_version)} · data clock ${esc(data.data_clock)} · temporal pattern: ${esc(t.pattern_label || '—')} · feed: ${esc((h.feed || {}).status || '—')} · reports 24h: ${esc(r.raw_24h ?? 0)}</div>` : ''}
  `;
}

export async function openExplainDrawer(dmaId, afterRender) {
  const d = $('#drawer');
  d.innerHTML = '<div class="loading">Loading explanation…</div>';
  d.classList.add('open');
  $('#drawer-back').classList.add('open');
  try {
    const data = await api.get(`/api/v1/explain/${encodeURIComponent(dmaId)}`);
    d.innerHTML = `<button class="btn sm ghost close" id="drawer-close">✕</button>
      <h2>AI Explanation · ${esc(dmaId)} <span class="dim small">rank #${data.rank}</span></h2>
      <div class="flex wrap" style="margin-bottom:10px">
        <a class="btn sm" href="#/explain/${encodeURIComponent(dmaId)}" data-drawer-link>Open full panel</a>
        <a class="btn sm" href="#/dmas/${encodeURIComponent(dmaId)}" data-drawer-link>DMA monitoring</a>
        ${data.item.case_id ? `<a class="btn sm primary" href="#/cases/${encodeURIComponent(data.item.case_id)}" data-drawer-link>Case ${esc(data.item.case_id)}</a>` : ''}
      </div>
      ${renderExplanation(data, { full: true })}`;
    $('#drawer-close').addEventListener('click', closeDrawer);
    $$('[data-drawer-link]', d).forEach((a) => a.addEventListener('click', closeDrawer));
    if (afterRender) afterRender(d);
  } catch (err) {
    d.innerHTML = `<button class="btn sm ghost close" id="drawer-close">✕</button><div class="empty">${esc(errorText(err))}</div>`;
    $('#drawer-close').addEventListener('click', closeDrawer);
  }
}
export function closeDrawer() { $('#drawer').classList.remove('open'); $('#drawer-back').classList.remove('open'); }

export { api, identity };
