// Job requests: an admin sends a job to a trade; it stays open until the
// trade marks it complete. (Table: work_orders.)
import { sb, q, uploadPhoto, signedUrls, removePhotos, callFunction, emailStatus } from '../supabase.js';
import {
  esc, multiline, field, toast, showError, busy, modal, confirmBox, gallery,
  fmtDate, fmtDateTime, fmtDur, timeAgo, daysUntil, jobFigures, fullAddress,
} from '../ui.js';
import { BUSINESS_NAME, APP_NAME } from '../config.js';
import { contactsFor, recipientPicker, pickedKeys, firstNames, smsLink } from '../recipients.js';
import { visitCard } from './property.js';
import { openVisitEdit } from '../visits.js';
import { renderJobs } from './admin.js';
import { notifyJob } from '../notifications.js';

const STATUS = { open: ['New', 'warn'], accepted: ['Accepted', 'ok'], completed: ['Completed', 'muted'], cancelled: ['Cancelled', 'muted'] };
const isOpen = (w) => w.status === 'open' || w.status === 'accepted';
const overdue = (w) => isOpen(w) && w.due_date && daysUntil(w.due_date + 'T23:59:59') < 0;

export function statusBadges(w) {
  const [label, cls] = STATUS[w.status] || [w.status, 'muted'];
  let out = `<span class="badge ${cls}">${label}</span>`;
  if (w.priority === 'urgent' && isOpen(w)) out += ' <span class="badge danger">Urgent</span>';
  if (overdue(w)) out += ` <span class="badge danger">Overdue — due ${esc(fmtDate(w.due_date))}</span>`;
  else if (isOpen(w) && w.due_date) out += ` <span class="badge muted">Due ${esc(fmtDate(w.due_date))}</span>`;
  return out;
}

// Open jobs first (urgent, then soonest due), then the rest newest first.
function sortJobs(list) {
  const rank = (w) => (isOpen(w) ? 0 : 1);
  return list.sort((a, b) => rank(a) - rank(b)
    || (isOpen(a) ? ((b.priority === 'urgent') - (a.priority === 'urgent')) || String(a.due_date || '9999').localeCompare(String(b.due_date || '9999')) : 0)
    || String(b.completed_at || b.created_at).localeCompare(String(a.completed_at || a.created_at)));
}

const SELECT = '*, properties(id,name,address,suburb,postcode), trades(id,business_name,contact_name,phone,email)';

function jobRow(w, ctx, { showProperty = true, showTrade = true } = {}) {
  const bits = [];
  if (showProperty) bits.push(esc(w.properties?.name || 'Property'));
  if (showTrade && ctx.isAdmin) bits.push(esc(w.trades?.business_name || ''));
  bits.push(w.status === 'completed' ? `done ${esc(timeAgo(w.completed_at))}` : `sent ${esc(timeAgo(w.created_at))}`);
  return `<a class="wo-row ${w.priority === 'urgent' && isOpen(w) ? 'urgent' : ''}" href="#/w/${w.id}">
    <div class="wo-main"><b>${esc(w.title)}</b><div class="muted">${bits.filter(Boolean).join(' · ')}</div></div>
    <div class="wo-badges">${statusBadges(w)}</div></a>`;
}

// ---------- small panel used on the trade's home, property pages, trade profiles, dashboard ----------
export async function jobsPanel(card, ctx, { propertyId = null, tradeId = null, openOnly = false, title = 'Jobs', newButton = true, emptyText = 'No jobs.' } = {}) {
  if (!card) return;
  let query = sb.from('work_orders').select(SELECT).order('created_at', { ascending: false }).limit(50);
  if (propertyId) query = query.eq('property_id', propertyId);
  if (tradeId) query = query.eq('trade_id', tradeId);
  if (openOnly) query = query.in('status', ['open', 'accepted']);
  let list = [];
  try { list = sortJobs(await q(query)); } catch (e) { card.innerHTML = ''; return; }
  const open = list.filter(isOpen);
  const shown = openOnly ? open : list.slice(0, 8);
  card.innerHTML = `<div class="card-head"><h2>${esc(title)}${open.length ? ` <span class="badge warn">${open.length} open</span>` : ''}</h2>
      ${ctx.isAdmin && newButton ? '<button class="btn primary small" data-newjob>+ New job</button>' : ''}</div>
    ${shown.length ? `<div class="wo-list">${shown.map((w) => jobRow(w, ctx, { showProperty: !propertyId, showTrade: !tradeId })).join('')}</div>`
      : `<p class="muted">${esc(emptyText)}</p>`}
    ${!openOnly && list.length > shown.length ? `<a class="small-link" href="#/jobs">See all jobs</a>` : ''}`;
  card.querySelector('[data-newjob]')?.addEventListener('click', () => openNewJob(ctx, { propertyId, tradeId }));
}

// ---------- Jobs page ----------
export async function renderWorkOrders(el, ctx, { tab = 'open' } = {}) {
  const state = { status: tab, trade: '', search: '' };
  const trades = ctx.isAdmin ? await q(sb.from('trades').select('id,business_name').order('business_name')) : [];
  el.innerHTML = `
    <div class="page-head"><div><h1>Jobs</h1><p class="sub">${ctx.isAdmin ? 'Jobs sent to trades. They stay open until the trade marks them complete.' : 'Jobs the office has sent you. Tap one for details, then mark it complete when done.'}</p></div>
      ${ctx.isAdmin ? '<button class="btn primary" id="newJob">+ New job</button>' : ''}</div>
    <div class="toolbar wrap">
      <div class="seg" id="seg">
        ${[['open', 'Open'], ['completed', 'Completed'], ['all', 'All'], ['time', 'Time log']].map(([k, l]) => `<button data-s="${k}" class="${k === tab ? 'on' : ''}">${l}</button>`).join('')}
      </div>
      <span id="woFilters" class="toolbar-inline">${ctx.isAdmin ? `<select id="trade"><option value="">All trades</option>${trades.map((t) => `<option value="${t.id}">${esc(t.business_name)}</option>`).join('')}</select>` : ''}
      <input type="search" id="search" placeholder="Search job or property…"></span>
    </div>
    <div id="out"><div class="loading">Loading…</div></div>`;
  const out = el.querySelector('#out');
  let all = [];
  const load = async () => { all = sortJobs(await q(sb.from('work_orders').select(SELECT).order('created_at', { ascending: false }).limit(1000))); if (state.status !== 'time') draw(); };
  const draw = () => {
    el.querySelector('#woFilters').hidden = state.status === 'time';
    if (state.status === 'time') {
      // Time log lives here too: every visit (travel + on site), on a job or a property.
      if (!out.dataset.time) { out.dataset.time = '1'; renderJobs(out, ctx, { embedded: true }).catch(showError); }
      return;
    }
    delete out.dataset.time;
    const w = state.search.toLowerCase();
    const rows = all.filter((j) => (state.status === 'all' || (state.status === 'open' ? isOpen(j) : j.status === state.status))
      && (!state.trade || j.trade_id === state.trade)
      && `${j.title} ${j.description || ''} ${j.properties?.name} ${j.properties?.address} ${j.properties?.suburb}`.toLowerCase().includes(w));
    const openCount = all.filter(isOpen).length, overdueCount = all.filter(overdue).length;
    out.innerHTML = `${state.status === 'open' && all.length ? `<div class="stats small">
        <div class="stat"><b>${openCount}</b><span>Open</span></div>
        <div class="stat ${overdueCount ? 'warn' : ''}"><b>${overdueCount}</b><span>Overdue</span></div>
        <div class="stat"><b>${all.filter((j) => j.status === 'completed' && Date.now() - new Date(j.completed_at) < 7 * 864e5).length}</b><span>Done this week</span></div></div>` : ''}
      ${rows.length ? `<div class="wo-list card flush">${rows.map((j) => jobRow(j, ctx)).join('')}</div>`
        : `<div class="empty-state small">${state.status === 'open' ? 'No open jobs. 🎉' : 'Nothing here.'}</div>`}`;
  };
  el.querySelectorAll('#seg button').forEach((b) => b.onclick = () => {
    el.querySelectorAll('#seg button').forEach((x) => x.classList.toggle('on', x === b)); state.status = b.dataset.s; draw();
  });
  el.querySelector('#trade')?.addEventListener('change', (e) => { state.trade = e.target.value; draw(); });
  el.querySelector('#search').addEventListener('input', (e) => { state.search = e.target.value; draw(); });
  el.querySelector('#newJob')?.addEventListener('click', () => openNewJob(ctx, {}));
  if (state.status === 'time') draw();
  await load();
  const onLive = (e) => { if (e.detail === 'workorders') load().catch(() => {}); };
  window.addEventListener('hub:live', onLive);
  ctx.onLeave(() => window.removeEventListener('hub:live', onLive));
}

// ---------- one job ----------
export async function renderWorkOrder(el, ctx, { id }) {
  const w = await q(sb.from('work_orders').select(SELECT).eq('id', id).maybeSingle());
  if (!w) { el.innerHTML = '<div class="empty-state"><h2>Job not found</h2><p>It may have been deleted, or it was sent to someone else.</p><a class="btn" href="#/jobs">Back to jobs</a></div>'; return; }

  // Completion photos live on the note created when the job was completed.
  let photos = [], urls = {};
  if (w.completion_note_id) {
    try {
      photos = await q(sb.from('job_note_photos').select('*').eq('note_id', w.completion_note_id));
      urls = await signedUrls('job-photos', photos.map((p) => p.path));
    } catch {}
  }
  // Photos attached when the job was created (or added later by the office).
  let briefPhotos = [], briefUrls = {};
  try {
    briefPhotos = await q(sb.from('work_order_photos').select('*').eq('work_order_id', w.id).order('created_at'));
    briefUrls = await signedUrls('job-photos', briefPhotos.map((x) => x.path));
  } catch {}
  // Time logged against this job (each visit: travel + on site).
  let timeHtml = '<p class="muted">No time logged against this job yet.</p>';
  let visits = [];
  try {
    visits = await q(sb.from('jobs').select('*, properties(name), trades(business_name), work_orders(title)').eq('work_order_id', w.id).order('created_at'));
    if (visits.length) {
      let t = 0, st = 0, c = 0;
      const rows = visits.map((v) => {
        const f = jobFigures(v); t += f.travel || 0; st += f.site || 0; c += f.cost || 0;
        return `<tr><td>${esc(fmtDate(v.en_route_at || v.on_site_at))}${v.acting_admin ? ` <span class="badge muted">by ${esc(v.acting_admin)}</span>` : ''}</td><td class="num">${fmtDur(f.travel)}</td><td class="num">${f.status === 'Done' ? fmtDur(f.site) : `<span class="badge ok">${f.status}</span>`}</td>${ctx.isAdmin ? `<td class="num">${aud(f.cost)}</td><td><button class="btn small ghost" data-visit="${v.id}">Edit</button></td>` : ''}</tr>`;
      });
      timeHtml = `<div class="table-wrap"><table class="tbl"><thead><tr><th>Visit</th><th class="num">Travel</th><th class="num">On site</th>${ctx.isAdmin ? '<th class="num">Est. cost</th><th></th>' : ''}</tr></thead>
        <tbody>${rows.join('')}</tbody>
        <tfoot><tr><th>Total (${visits.length})</th><th class="num">${fmtDur(t)}</th><th class="num">${fmtDur(st)}</th>${ctx.isAdmin ? `<th class="num">${aud(c)}</th><th></th>` : ''}</tr></tfoot></table></div>`;
    }
  } catch {}

  const p = w.properties || {};
  el.innerHTML = `
    <div class="page-head"><div><a class="back" href="#/jobs">← Jobs</a><h1>${esc(w.title)}</h1>
      <p class="sub">${statusBadges(w)}</p></div>
      <div class="head-actions" id="acts"></div></div>
    ${isOpen(w) ? '<section class="card job-card" id="visitCard"></section>' : ''}
    <div class="prop-grid">
      <div class="col">
        <section class="card">
          <h2>Details</h2>
          ${w.description ? `<p>${multiline(w.description)}</p>` : '<p class="muted">No extra details.</p>'}
          ${briefPhotos.length ? `<div class="ph-label">📷 Photos from the office</div>
            ${gallery(briefPhotos, briefUrls, { deletable: ctx.isAdmin, label: () => '' })}` : ''}
          ${ctx.isAdmin && w.status !== 'cancelled' ? `<button class="btn small" id="addBrief">📷 ${briefPhotos.length ? 'Add more photos' : 'Add photos for the trade'}</button>` : ''}
          <dl class="dl">
            <dt>Property</dt><dd><a href="#/p/${p.id}">${esc(p.name || '')}</a><div class="muted">${esc(fullAddress(p))}</div></dd>
            ${ctx.isAdmin ? `<dt>Trade</dt><dd><a href="#/t/${w.trades?.id}">${esc(w.trades?.business_name || '')}</a></dd>` : ''}
            <dt>Priority</dt><dd>${w.priority === 'urgent' ? '<span class="badge danger">Urgent</span>' : 'Normal'}</dd>
            <dt>Due</dt><dd>${w.due_date ? esc(fmtDate(w.due_date)) : '—'}</dd>
            <dt>Sent</dt><dd>${esc(fmtDateTime(w.created_at))}${w.created_by_name ? ` by ${esc(w.created_by_name)}` : ''}</dd>
            ${w.accepted_at ? `<dt>Accepted</dt><dd>${esc(fmtDateTime(w.accepted_at))}</dd>` : ''}
          </dl>
        </section>
        <section class="card"><h2>Time on this job</h2>${timeHtml}</section>
      </div>
      <div class="col">
        ${w.status === 'completed' ? `<section class="card done-card"><h2>✅ Completed</h2>
          <p>${esc(fmtDateTime(w.completed_at))}${w.completed_by_name ? ` by ${esc(w.completed_by_name)}` : ''}</p>
          ${w.completion_note ? `<p>${multiline(w.completion_note)}</p>` : ''}
          ${photos.some((x) => x.kind === 'before') ? `<div class="ph-label">Before</div>${gallery(photos.filter((x) => x.kind === 'before'), urls, { label: () => '' })}` : ''}
          ${photos.some((x) => x.kind === 'after') ? `<div class="ph-label">After</div>${gallery(photos.filter((x) => x.kind === 'after'), urls, { label: () => '' })}` : ''}
          ${!photos.length ? '<p class="muted">No photos yet.</p>' : ''}
          ${w.completion_note_id ? '<button class="btn small" id="addPhotos">📷 Add photos</button>' : ''}</section>` : ''}
        ${w.status === 'cancelled' ? '<section class="card"><h2>Cancelled</h2><p class="muted">This job was cancelled by the office.</p></section>' : ''}
        <section class="card"><a class="btn block" href="#/p/${p.id}">Open property — key safe, map & notes</a></section>
      </div>
    </div>`;

  const acts = el.querySelector('#acts');
  const btn = (label, cls, fn) => { const b = document.createElement('button'); b.className = `btn ${cls}`; b.textContent = label; b.onclick = fn; acts.appendChild(b); };
  const act = async (action, msg) => {
    try { await q(sb.rpc('work_order_action', { p_id: id, p_action: action })); if (action === 'accept' && !ctx.isAdmin) notifyJob({ type: 'job_update', work_order_id: id, event: 'accepted' }); toast(msg); ctx.refresh(); } catch (e) { showError(e); }
  };
  if (isOpen(w)) {
    if (w.status === 'open' && !ctx.isAdmin) btn('Accept job', '', () => act('accept', 'Accepted — the office can see you’re on it'));
    btn('✅ Mark complete', 'primary', () => openComplete(ctx, w));
  }
  if (ctx.isAdmin) {
    // Change status to anything.
    const menu = document.createElement('details'); menu.className = 'menu';
    menu.innerHTML = `<summary class="btn">Status: ${STATUS[w.status][0]} ▾</summary><div class="menu-pop">
      ${[['open', 'New'], ['accepted', 'Accepted'], ['completed', 'Completed'], ['cancelled', 'Cancelled']]
        .map(([k, l]) => `<button type="button" data-status="${k}" ${k === w.status ? 'disabled' : ''}>${k === w.status ? '✓ ' : ''}${l}</button>`).join('')}</div>`;
    acts.appendChild(menu);
    menu.querySelectorAll('[data-status]').forEach((b) => b.onclick = async () => {
      menu.open = false;
      const to = b.dataset.status;
      try {
        if (to === 'completed') return openComplete(ctx, w);
        if (to === 'cancelled') {
          if (!(await confirmBox('Cancel this job? The trade will see it as cancelled.', { yes: 'Cancel job', danger: true }))) return;
          await q(sb.rpc('work_order_action', { p_id: id, p_action: 'cancel' }));
        } else {
          if (!isOpen(w) || to === 'open') await q(sb.rpc('work_order_action', { p_id: id, p_action: 'reopen' }));
          if (to === 'accepted') await q(sb.rpc('work_order_action', { p_id: id, p_action: 'accept' }));
        }
        toast(`Status changed to ${STATUS[to][0]}`); ctx.refresh();
      } catch (e) { showError(e); }
    });
    if (isOpen(w)) btn('Message trade', '', () => showJobMessage(w));
    btn('Edit', 'ghost', () => openNewJob(ctx, { edit: w }));
    btn('Delete', 'danger ghost', () => deleteJob(ctx, w, visits));
  }
  el.querySelector('#addPhotos')?.addEventListener('click', () => openAddPhotos(ctx, w));
  el.querySelector('#addBrief')?.addEventListener('click', () => openAddBriefPhotos(ctx, w));
  el.querySelectorAll('[data-del-photo]').forEach((b) => b.onclick = async (e) => {
    e.preventDefault();
    const ph = briefPhotos.find((x) => x.id === b.dataset.delPhoto);
    if (!ph || !(await confirmBox('Delete this photo? The trade will no longer see it.', { yes: 'Delete photo', danger: true }))) return;
    try {
      await q(sb.from('work_order_photos').delete().eq('id', ph.id));
      removePhotos('job-photos', [ph.path]).catch(() => {});
      toast('Photo deleted'); ctx.refresh();
    } catch (err) { showError(err); }
  });
  el.querySelectorAll('[data-visit]').forEach((b) => b.onclick = () => openVisitEdit(visits.find((v) => v.id === b.dataset.visit), () => ctx.refresh()));

  // Log travel / on-site time against this job. Admins can run it for the trade.
  if (isOpen(w)) {
    let startedTold = false;
    visitCard(el.querySelector('#visitCard'), ctx, {
      workOrderId: w.id,
      intro: ctx.isAdmin ? `Log time for ${esc(w.trades?.business_name || 'the trade')}?` : 'Working on this job?',
      onStarted: () => {
        // Starting the timer accepts a new job, so the office hears about it (once).
        if (ctx.isAdmin || w.status !== 'open' || startedTold) return;
        startedTold = true;
        notifyJob({ type: 'job_update', work_order_id: w.id, event: 'accepted' });
      },
      onFinished: () => {
        const m = modal({ title: 'Visit finished', body: `<p>Is <b>${esc(w.title)}</b> all done, or do you need to come back?</p>
          <div class="actions"><button class="btn" data-back>Coming back later</button><button class="btn primary" data-done>✅ Job complete</button></div>` });
        m.el.querySelector('[data-back]').onclick = () => { m.close(); toast('Visit logged. The job stays open.'); ctx.refresh(); };
        m.el.querySelector('[data-done]').onclick = () => { m.close(); openComplete(ctx, w); };
      },
    });
  }
  const onLive = (e) => { if (e.detail === 'workorders') ctx.refresh(); };
  window.addEventListener('hub:live', onLive);
  ctx.onLeave(() => window.removeEventListener('hub:live', onLive));
}

// Delete a job. If time was logged against it, ask whether to delete that too.
async function deleteJob(ctx, w, visits) {
  const run = async (withTime) => {
    try {
      let paths = [];
      try { paths = (await q(sb.from('work_order_photos').select('path').eq('work_order_id', w.id))).map((x) => x.path); } catch {}
      const n = await q(sb.rpc('delete_work_order', { p_id: w.id, p_delete_time: withTime }));
      removePhotos('job-photos', paths).catch(() => {});
      toast(withTime && n ? `Job and ${n} visit${n === 1 ? '' : 's'} deleted` : 'Job deleted');
      ctx.go('jobs');
    } catch (e) { showError(e); }
  };
  if (!visits.length) {
    if (await confirmBox(`Delete "${w.title}"? Its completion note stays on the property's notes.`, { yes: 'Delete job', danger: true })) run(false);
    return;
  }
  let travel = 0, site = 0;
  visits.forEach((v) => { const f = jobFigures(v); travel += f.travel || 0; site += f.site || 0; });
  const m = modal({ title: 'Delete job', body: `
    <p>Delete <b>${esc(w.title)}</b>${w.status === 'completed' ? ' (completed)' : ''}?</p>
    <p>There ${visits.length === 1 ? 'is <b>1 visit</b>' : `are <b>${visits.length} visits</b>`} of time logged against it
      (travel ${fmtDur(travel)}, on site ${fmtDur(site)}). Do you want to delete that time as well?</p>
    <p class="hint">If you keep it, the time stays in the time log as visits to the property without a job. Either way, the audit log records the deletion.</p>
    <div class="actions">
      <button class="btn ghost" data-close>Cancel</button>
      <button class="btn" data-keep>Delete job, keep the time</button>
      <button class="btn danger" data-both>Delete job and its time</button>
    </div>` });
  m.el.querySelector('[data-keep]').onclick = () => { m.close(); run(false); };
  m.el.querySelector('[data-both]').onclick = () => { m.close(); run(true); };
}

const aud = (n) => (n == null ? '—' : Number(n).toLocaleString('en-AU', { style: 'currency', currency: 'AUD' }));

// ---------- mark complete (note + after photos) ----------
function openComplete(ctx, w) {
  const m = modal({ title: `Complete: ${w.title}`, body: `
    <form id="cf">
      <label class="field"><span>What did you do?</span><textarea name="note" rows="4" placeholder="e.g. Replaced washer and tested — no more leak."></textarea></label>
      ${photoPickers()}
      <p class="hint">The note and photos also go on the property's job notes so the next person can see them.</p>
      <div class="actions"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn primary">Mark complete</button></div>
    </form>` });
  m.el.querySelector('#cf').onsubmit = async (e) => {
    e.preventDefault(); const f = e.target; const b = f.querySelector('.primary'); busy(b, true);
    try {
      const noteId = await q(sb.rpc('work_order_action', { p_id: w.id, p_action: 'complete', p_note: f.note.value }));
      if (!ctx.isAdmin) notifyJob({ type: 'job_update', work_order_id: w.id, event: 'completed' });
      await uploadJobPhotos(w, noteId, f, b);
      m.close(); toast('Job complete — thanks!'); ctx.refresh();
    } catch (err) { busy(b, false); showError(err); }
  };
}

// Before / after photo pickers, with a count of what's been chosen.
function photoPickers() {
  return `<div class="grid2 photo-pick">
    <label class="field"><span>📷 After photos</span><input type="file" name="after" accept="image/*" multiple><small data-count="after">Show the finished work</small></label>
    <label class="field"><span>📷 Before photos (optional)</span><input type="file" name="before" accept="image/*" multiple><small data-count="before">If you took any</small></label>
  </div>`;
}
document.addEventListener('change', (e) => {
  const inp = e.target;
  if (!inp.closest?.('.photo-pick') || inp.type !== 'file') return;
  const n = inp.files.length;
  const out = inp.parentElement.querySelector('[data-count]');
  if (out) out.textContent = n ? `${n} photo${n === 1 ? '' : 's'} chosen` : (inp.name === 'after' ? 'Show the finished work' : 'If you took any');
});

async function uploadJobPhotos(w, noteId, form, btn) {
  const files = [...form.after.files].map((f) => ['after', f]).concat([...form.before.files].map((f) => ['before', f]));
  let i = 0;
  for (const [kind, file] of files) {
    i++; btn.textContent = `Uploading photo ${i} of ${files.length}…`;
    const path = await uploadPhoto('job-photos', `${w.property_id}/${noteId}`, file);
    await q(sb.from('job_note_photos').insert({ note_id: noteId, property_id: w.property_id, kind, path }));
  }
  return files.length;
}

// Add more photos to a completed job.
function openAddPhotos(ctx, w) {
  const m = modal({ title: `Photos for: ${w.title}`, body: `<form id="pf">
    ${photoPickers()}
    <div class="actions"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn primary">Upload</button></div></form>` });
  m.el.querySelector('#pf').onsubmit = async (e) => {
    e.preventDefault(); const f = e.target; const b = f.querySelector('.primary');
    if (!f.after.files.length && !f.before.files.length) { toast('Choose at least one photo.', 'error'); return; }
    busy(b, true);
    try { const n = await uploadJobPhotos(w, w.completion_note_id, f, b); m.close(); toast(`${n} photo${n === 1 ? '' : 's'} added`); ctx.refresh(); }
    catch (err) { busy(b, false); showError(err); }
  };
}

// ---------- photos the office attaches to a job (for the trade to see first) ----------
function briefPicker(label = '📷 Photos for the trade (optional)') {
  return `<div class="brief-pick"><label class="field"><span>${label}</span>
    <input type="file" name="brief" accept="image/*" multiple>
    <small data-brief-count>e.g. the damage, the leak, where the meter or shut-off is</small></label>
    <div class="gallery brief-preview" data-brief-preview></div></div>`;
}
document.addEventListener('change', (e) => {
  const inp = e.target;
  if (!inp.closest?.('.brief-pick') || inp.type !== 'file') return;
  const wrap = inp.closest('.brief-pick');
  const n = inp.files.length;
  wrap.querySelector('[data-brief-count]').textContent = n ? `${n} photo${n === 1 ? '' : 's'} chosen` : 'e.g. the damage, the leak, where the meter or shut-off is';
  const prev = wrap.querySelector('[data-brief-preview]');
  prev.querySelectorAll('img').forEach((i) => URL.revokeObjectURL(i.src));
  prev.innerHTML = [...inp.files].slice(0, 12).map((f) => `<figure class="thumb"><img src="${URL.createObjectURL(f)}" alt=""></figure>`).join('');
});

async function uploadBriefPhotos(w, files, btn) {
  let i = 0;
  for (const file of files) {
    i++; if (btn) btn.textContent = `Uploading photo ${i} of ${files.length}…`;
    const path = await uploadPhoto('job-photos', `${w.property_id}/job-${w.id}`, file);
    await q(sb.from('work_order_photos').insert({ work_order_id: w.id, property_id: w.property_id, path }));
  }
  return files.length;
}

function openAddBriefPhotos(ctx, w) {
  const m = modal({ title: `Photos for: ${w.title}`, body: `<form id="bf">
    ${briefPicker('📷 Photos for the trade')}
    <p class="hint">The trade sees these on the job before they head out.</p>
    <div class="actions"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn primary">Upload</button></div></form>` });
  m.el.querySelector('#bf').onsubmit = async (e) => {
    e.preventDefault(); const f = e.target; const b = f.querySelector('.primary');
    const files = [...f.brief.files];
    if (!files.length) { toast('Choose at least one photo.', 'error'); return; }
    busy(b, true);
    try { const n = await uploadBriefPhotos(w, files, b); m.close(); toast(`${n} photo${n === 1 ? '' : 's'} added`); ctx.refresh(); }
    catch (err) { busy(b, false); showError(err); }
  };
}

// ---------- new / edit job (admins) ----------
export async function openNewJob(ctx, { propertyId = null, tradeId = null, edit = null } = {}) {
  const mail = await emailStatus();
  const [props, trades, people] = await Promise.all([
    q(sb.from('properties').select('id,name,suburb').eq('archived', false).order('name')),
    q(sb.from('trades').select('id,business_name,trade_type,contact_name,phone,email').eq('active', true).order('business_name')),
    edit ? [] : q(sb.from('members').select('id,trade_id,full_name,email,phone,active').eq('role', 'trade').order('created_at')),
  ]);
  const v = edit || { property_id: propertyId, trade_id: tradeId, priority: 'normal' };
  const m = modal({ title: edit ? 'Edit job' : 'New job', wide: true, body: `
    <form id="jf">
      ${field('What needs doing', 'title', v.title || '', { required: true, placeholder: 'e.g. Fix leaking tap in unit 4' })}
      ${field('Details', 'description', v.description || '', { textarea: true, rows: 4, placeholder: 'Anything they need to know: unit number, contact, what was reported…' })}
      <div class="grid2">
        ${field('Property', 'property_id', v.property_id || '', { options: [['', 'Choose a property…'], ...props.map((p) => [p.id, `${p.name}${p.suburb ? ` — ${p.suburb}` : ''}`])] })}
        ${field('Trade', 'trade_id', v.trade_id || '', { options: [['', 'Choose a trade…'], ...trades.map((t) => [t.id, `${t.business_name}${t.trade_type ? ` (${t.trade_type})` : ''}`])] })}
        ${field('Priority', 'priority', v.priority, { options: [['normal', 'Normal'], ['urgent', 'Urgent']] })}
        ${field('Due date (optional)', 'due_date', v.due_date || '', { type: 'date' })}
      </div>
      ${edit ? '' : '<div id="sendTo"></div>'}
      ${edit ? '' : briefPicker()}
      ${edit ? '' : '<label class="check"><input type="checkbox" name="grant" checked> Give this trade access to the property if they don\'t have it</label>'}
      ${edit ? '' : mail.configured ? `<label class="check"><input type="checkbox" name="email" checked> Email them now (from ${esc(mail.from)})</label>` : ''}
      <div class="actions"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn primary">${edit ? 'Save' : 'Create job'}</button></div>
    </form>` });
  // Who at the chosen trade gets it: one person, or everyone.
  const tradeSel = m.el.querySelector('[name=trade_id]');
  const contacts = () => { const t = trades.find((x) => x.id === tradeSel.value); return t ? contactsFor(t, people) : []; };
  const drawSendTo = () => { m.el.querySelector('#sendTo').innerHTML = tradeSel.value ? recipientPicker(contacts()) : ''; };
  if (!edit) { tradeSel.addEventListener('change', drawSendTo); drawSendTo(); }
  m.el.querySelector('#jf').onsubmit = async (e) => {
    e.preventDefault(); const f = e.target; const b = f.querySelector('.primary');
    if (!f.property_id.value || !f.trade_id.value) { toast('Choose a property and a trade.', 'error'); return; }
    const sendTo = pickedKeys(f);
    if (!edit && contacts().length && !sendTo.length) { toast('Tick at least one person to send it to.', 'error'); return; }
    const noEmail = contacts().filter((c) => sendTo.includes(c.key) && !c.email);
    busy(b, true);
    const row = {
      title: f.title.value.trim(), description: f.description.value.trim() || null,
      property_id: f.property_id.value, trade_id: f.trade_id.value,
      priority: f.priority.value, due_date: f.due_date.value || null,
    };
    try {
      if (edit) {
        await q(sb.from('work_orders').update(row).eq('id', edit.id));
        m.close(); toast('Saved'); ctx.refresh(); return;
      }
      const job = await q(sb.from('work_orders').insert(row).select(SELECT).single());
      if (f.grant.checked) {
        const has = await q(sb.from('access').select('id,expires_at').eq('trade_id', row.trade_id).eq('property_id', row.property_id).maybeSingle());
        if (!has) await q(sb.from('access').insert({ trade_id: row.trade_id, property_id: row.property_id, granted_by: ctx.me.email }));
        else if (has.expires_at && new Date(has.expires_at) < new Date()) await q(sb.from('access').update({ expires_at: null }).eq('id', has.id));
      }
      // Photos go up before the email, so the trade sees them when they open the job.
      const files = [...(f.brief?.files || [])];
      if (files.length) {
        try { await uploadBriefPhotos(job, files, b); }
        catch (err) { toast(`Job created, but a photo didn't upload: ${err.message}. Add it from the job page.`, 'error'); }
      }
      notifyJob({ type: 'new_job', work_order_id: job.id, recipients: contacts().length ? sendTo : undefined });
      m.close(); toast(`Job created${files.length ? ` with ${files.length} photo${files.length === 1 ? '' : 's'}` : ''} — it’s in their app now`);
      if (f.email?.checked) {
        try { const r = await callFunction('send-email', { type: 'job', work_order_id: job.id, recipients: sendTo, origin: location.origin }); toast(`Emailed ${r.to.join(', ')}`); if (noEmail.length) showJobMessage(job, noEmail.map((c) => c.key)); }
        catch (err) { toast(`Job created, but the email didn't send: ${err.message}`, 'error'); showJobMessage(job, sendTo); }
      } else {
        showJobMessage(job, sendTo);
      }
      ctx.refresh();
    } catch (err) { busy(b, false); showError(err); }
  };
}

// ---------- message to send the trade ----------
// keys = who starts ticked (null = everyone at the trade).
export async function showJobMessage(w, keys = null) {
  const p = w.properties || {}, t = w.trades || {};
  const [mail, people] = await Promise.all([
    emailStatus(),
    q(sb.from('members').select('id,trade_id,full_name,email,phone,active').eq('trade_id', w.trade_id).order('created_at')).catch(() => []),
  ]);
  const contacts = contactsFor(t, people);
  const url = `${location.origin}/#/w/${w.id}`;
  const subject = `${w.priority === 'urgent' ? 'URGENT: ' : ''}New job — ${w.title} (${p.name || ''})`;
  const message = (to) =>
`Hi ${firstNames(to)},

${w.priority === 'urgent' ? 'URGENT — ' : ''}${BUSINESS_NAME} has a new job for you:

${w.title}
${p.name || ''}, ${fullAddress(p)}${w.due_date ? `\nDue: ${fmtDate(w.due_date)}` : ''}${w.description ? `\n\n${w.description}` : ''}

Details, key safe and directions are in the ${BUSINESS_NAME} ${APP_NAME}:
${url}

Please mark it complete in the app when you're done.

${BUSINESS_NAME}`;
  const m = modal({ title: 'Let the trade know', wide: true, body: `
    <p class="hint">The job is already in their app. ${mail.configured ? 'Choose who to email from the hub, or text them.' : 'Choose who to tell, then text or email them.'}</p>
    ${recipientPicker(contacts, keys)}
    <label class="field"><span>Message</span><textarea id="jm" rows="12" readonly></textarea></label>
    <div class="actions" id="jmActs"></div>` });
  const acts = m.el.querySelector('#jmActs');
  const draw = () => {
    const on = pickedKeys(m.el);
    const to = contacts.filter((c) => on.includes(c.key));
    const emails = [...new Set(to.map((c) => c.email).filter(Boolean))];
    const msg = message(to);
    m.el.querySelector('#jm').value = msg;
    const everyone = emails.length > 1 ? (emails.length === 2 ? 'both' : `all ${emails.length}`) : '';
    // Texts go one at a time, so each person gets their own (no group chat).
    acts.innerHTML = `
      ${mail.configured && emails.length ? `<button class="btn primary" id="sendJm">📧 Email ${everyone || 'it'} from ${esc(mail.from)}</button>` : ''}
      ${to.filter((c) => c.phone).map((c) => `<a class="btn ghost" href="${esc(smsLink(c.phone, message([c])))}">Text ${esc(c.name)}</a>`).join('')}
      ${emails.length ? `<a class="btn ghost" href="mailto:${emails.map(encodeURIComponent).join(',')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(msg)}">Email${everyone ? ` ${everyone}` : ''}</a>` : ''}
      <button class="btn ${mail.configured && emails.length ? '' : 'primary'}" id="copyJm">Copy message</button>`;
    acts.querySelector('#sendJm')?.addEventListener('click', async (e) => {
      const b = e.currentTarget; busy(b, true, 'Sending…');
      try { const r = await callFunction('send-email', { type: 'job', work_order_id: w.id, recipients: on, origin: location.origin }); m.close(); toast(`Emailed ${r.to.join(', ')}`); }
      catch (err) { busy(b, false); showError(err); }
    });
    acts.querySelector('#copyJm').onclick = async () => {
      try { await navigator.clipboard.writeText(msg); toast('Message copied'); }
      catch { const ta = m.el.querySelector('#jm'); ta.focus(); ta.select(); toast('Press and hold to copy'); }
    };
  };
  m.el.querySelectorAll('[name=send_to]').forEach((i) => i.addEventListener('change', draw));
  draw();
}
