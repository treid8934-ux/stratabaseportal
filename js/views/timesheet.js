// Staff timesheet: a timer for the day's work (a property, a job, or another
// task), stop it with a note, and each day becomes a timesheet.
// Main admins can also look at (and fix) anyone's timesheet.
import { sb, q } from '../supabase.js';
import { esc, multiline, toast, showError, busy, modal, confirmBox, fmtTime, fmtDur } from '../ui.js';
import { BUSINESS_NAME } from '../config.js';

const SELECT = '*, properties(id,name,suburb), work_orders(id,title)';
const pad = (n) => String(n).padStart(2, '0');
const dayKey = (d) => { const x = new Date(d); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`; };
const startOfDay = (k) => new Date(`${k}T00:00:00`);
const elapsed = (r) => Number(r.accumulated_ms || 0) + (r.running_since ? Date.now() - new Date(r.running_since) : 0);
const clock = (ms) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 3600)}:${pad(Math.floor(s % 3600 / 60))}:${pad(s % 60)}`; };
const label = (r) => r.properties?.name || r.task || 'Other';
const hhmm = (ms) => { const m = Math.round(ms / 60000); return `${Math.floor(m / 60)}:${pad(m % 60)}`; };
const longDay = (k) => startOfDay(k).toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const shortDay = (k) => startOfDay(k).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' });
const mondayOf = (k) => { const d = startOfDay(k); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return dayKey(d); };
const addDays = (k, n) => { const d = startOfDay(k); d.setDate(d.getDate() + n); return dayKey(d); };
const weekLabel = (mon) => `${shortDay(mon)} – ${shortDay(addDays(mon, 6))} ${startOfDay(addDays(mon, 6)).getFullYear()}`;

export async function renderTimesheet(el, ctx) {
  const today = dayKey(new Date());
  const state = { day: today, who: ctx.me.email, view: 'day' };
  const [props, staff] = await Promise.all([
    q(sb.from('properties').select('id,name,suburb,address').eq('archived', false).order('name')),
    ctx.isOwner ? q(sb.from('members').select('email,full_name').in('role', ['owner', 'staff']).eq('active', true).order('full_name')) : [],
  ]);

  el.innerHTML = `
    <div class="page-head"><div><h1>Timesheet</h1><p class="sub">Time your work through the day. Each day becomes your timesheet.</p></div>
      ${ctx.isOwner && staff.length > 1 ? `<label class="small-label">Viewing <select id="who">${staff.map((m) => `<option value="${esc(m.email)}" ${m.email === ctx.me.email ? 'selected' : ''}>${esc(m.full_name || m.email)}${m.email === ctx.me.email ? ' (me)' : ''}</option>`).join('')}</select></label>` : ''}</div>
    <section class="card timer-card" id="timer"></section>
    <section class="card">
      <div class="ts-bar">
        <div class="seg" id="viewSeg"><button data-view="day" class="on">Day</button><button data-view="week">Week</button></div>
        <div class="ts-jump"><button class="btn small ghost" id="goToday">Today</button><button class="btn small ghost" id="goLastWeek">Last week</button>
          <label class="small-label">Go to <input type="date" id="jump" max="${today}" value="${today}"></label></div>
      </div>
      <div class="datebar"><button class="icon-btn" id="prev" aria-label="Previous">‹</button><b id="dayLabel"></b><button class="icon-btn" id="next" aria-label="Next">›</button></div>
      <div id="day"></div>
    </section>`;

  let running = null; let tick = null; let dayRows = []; let weekRows = [];
  ctx.onLeave(() => clearInterval(tick));

  // ---------- the timer ----------
  const loadRunning = async () => {
    running = await q(sb.from('staff_time').select(SELECT).eq('member_email', ctx.me.email).is('ended_at', null).maybeSingle());
    drawTimer();
  };

  const drawTimer = () => {
    clearInterval(tick);
    const card = el.querySelector('#timer');
    card.onclick = null;
    if (running) {
      card.innerHTML = `
        <div class="timer-run ${running.running_since ? '' : 'paused'}">
          <span class="badge ${running.running_since ? 'ok' : 'warn'}">${running.running_since ? 'Running' : 'Paused'}</span>
          <div class="timer-what">${esc(label(running))}${running.work_orders ? `<div class="muted">Job: ${esc(running.work_orders.title)}</div>` : ''}</div>
          <div class="timer-clock" id="clk">${clock(elapsed(running))}</div>
          <div class="muted">Started ${fmtTime(running.started_at)}</div>
        </div>
        <div class="job-btns">
          <button class="btn" id="pause">${running.running_since ? '⏸ Pause' : '▶ Resume'}</button>
          <button class="btn primary" id="stop">■ Stop</button>
          <button class="btn ghost small" id="discard">Discard</button>
        </div>`;
      tick = setInterval(() => { const c = el.querySelector('#clk'); if (c) c.textContent = clock(elapsed(running)); }, 1000);
      card.querySelector('#pause').onclick = async (e) => {
        busy(e.currentTarget, true, '…');
        const upd = running.running_since
          ? { accumulated_ms: elapsed(running), running_since: null }
          : { running_since: new Date().toISOString() };
        try { await q(sb.from('staff_time').update(upd).eq('id', running.id)); await loadRunning(); } catch (err) { showError(err); busy(e.currentTarget, false); }
      };
      card.querySelector('#stop').onclick = () => openStop();
      card.querySelector('#discard').onclick = async () => {
        if (!(await confirmBox('Discard this timer? The time won’t be saved.', { yes: 'Discard', danger: true }))) return;
        try { await q(sb.from('staff_time').delete().eq('id', running.id)); running = null; drawTimer(); } catch (err) { showError(err); }
      };
      return;
    }
    // Not running: pick what to work on.
    const recent = [...new Map(dayRows.filter((r) => r.property_id && r.member_email === ctx.me.email).map((r) => [r.property_id, r])).values()].slice(0, 5);
    card.innerHTML = `
      <h2>Start a timer</h2>
      <input type="search" id="pick" placeholder="Search properties…" autocomplete="off">
      <div id="pickList" class="pick-list"></div>
      ${recent.length ? `<div class="chips">${recent.map((r) => `<button class="chip" data-start-prop="${r.property_id}">${esc(label(r))}</button>`).join('')}</div>` : ''}
      <div class="other-row"><input id="other" placeholder="…or another task, e.g. Admin, AGM prep, Phone calls"><button class="btn" id="startOther">Start</button></div>`;
    const list = card.querySelector('#pickList');
    const drawPick = () => {
      const words = card.querySelector('#pick').value.toLowerCase().split(/\s+/).filter(Boolean);
      if (!words.length) { list.innerHTML = ''; return; }
      const hits = props.filter((p) => words.every((w) => `${p.name} ${p.suburb || ''} ${p.address || ''}`.toLowerCase().includes(w))).slice(0, 8);
      list.innerHTML = hits.length ? hits.map((p) => `<button class="pick-row" data-start-prop="${p.id}"><b>${esc(p.name)}</b><span class="muted">${esc([p.address, p.suburb].filter(Boolean).join(', '))}</span><span class="go">Start ▸</span></button>`).join('')
        : '<p class="muted">No property matches. Use "another task" below instead.</p>';
    };
    card.querySelector('#pick').addEventListener('input', drawPick);
    card.onclick = (e) => { const b = e.target.closest('[data-start-prop]'); if (b) chooseJob(b.dataset.startProp); };
    card.querySelector('#startOther').onclick = () => {
      const t = card.querySelector('#other').value.trim();
      if (!t) { card.querySelector('#other').focus(); return; }
      start({ task: t });
    };
    card.querySelector('#other').addEventListener('keydown', (e) => { if (e.key === 'Enter') card.querySelector('#startOther').click(); });
  };

  // If the property has open jobs, ask whether this time is for one of them.
  const chooseJob = async (propertyId) => {
    let jobs = [];
    try { jobs = await q(sb.from('work_orders').select('id,title').eq('property_id', propertyId).in('status', ['open', 'accepted']).order('created_at')); } catch {}
    if (!jobs.length) return start({ property_id: propertyId });
    const p = props.find((x) => x.id === propertyId);
    const m = modal({ title: `Timing ${p?.name || 'property'}`, body: `<p>Is this for one of the open jobs here?</p>
      <div class="pick-list">${jobs.map((j) => `<button class="pick-row" data-wo="${j.id}"><b>${esc(j.title)}</b><span class="go">Start ▸</span></button>`).join('')}
      <button class="pick-row" data-wo=""><b>General work on this property</b><span class="go">Start ▸</span></button></div>` });
    m.el.querySelectorAll('[data-wo]').forEach((b) => b.onclick = () => { m.close(); start({ property_id: propertyId, work_order_id: b.dataset.wo || null }); });
  };

  const start = async (row) => {
    try {
      await q(sb.from('staff_time').insert({ ...row, started_at: new Date().toISOString(), running_since: new Date().toISOString() }));
      toast('Timer started');
      await loadRunning();
    } catch (err) {
      if (/staff_time_one_running|duplicate/i.test(err.message)) { toast('You already have a timer running.', 'error'); loadRunning(); }
      else showError(err);
    }
  };

  const openStop = () => {
    const ms = elapsed(running);
    const m = modal({ title: 'What did you do?', body: `<form id="sf">
      <p class="muted">${esc(label(running))}${running.work_orders ? ` · ${esc(running.work_orders.title)}` : ''} · ${fmtDur(ms)}</p>
      <label class="field"><span>Note</span><textarea name="note" rows="4" placeholder="e.g. Prepared AGM notice, called plumber about unit 4 leak"></textarea></label>
      <label class="field"><span>Minutes</span><input name="mins" type="number" inputmode="numeric" min="1" value="${Math.max(1, Math.round(ms / 60000))}"></label>
      <div class="actions"><button type="button" class="btn ghost" data-close>Keep timing</button><button class="btn primary">Save</button></div></form>` });
    setTimeout(() => m.el.querySelector('[name=note]').focus(), 60);
    m.el.querySelector('#sf').onsubmit = async (e) => {
      e.preventDefault(); const f = e.target; const b = f.querySelector('.primary'); busy(b, true);
      const mins = Math.max(1, Math.round(Number(f.mins.value) || 1));
      try {
        await q(sb.from('staff_time').update({
          ended_at: new Date().toISOString(),
          accumulated_ms: mins * 60000, running_since: null, note: f.note.value.trim() || null,
        }).eq('id', running.id));
        m.close(); toast(`Saved · ${fmtDur(mins * 60000)}`);
        running = null; state.day = today; await loadDay(); drawTimer();
      } catch (err) { busy(b, false); showError(err); }
    };
  };

  // ---------- the day ----------
  const loadDay = async () => {
    el.querySelectorAll('#viewSeg [data-view]').forEach((b) => b.classList.toggle('on', b.dataset.view === state.view));
    el.querySelector('#jump').value = state.day;
    if (state.view === 'week') {
      const mon = mondayOf(state.day);
      weekRows = await q(sb.from('staff_time').select(SELECT).eq('member_email', state.who).not('ended_at', 'is', null)
        .gte('started_at', startOfDay(mon).toISOString()).lt('started_at', startOfDay(addDays(mon, 7)).toISOString()).order('started_at'));
      drawWeek(mon);
      return;
    }
    const from = startOfDay(state.day); const to = startOfDay(addDays(state.day, 1));
    dayRows = await q(sb.from('staff_time').select(SELECT).eq('member_email', state.who)
      .gte('started_at', from.toISOString()).lt('started_at', to.toISOString()).order('started_at'));
    drawDay();
  };

  // ---------- the week ----------
  const drawWeek = (mon) => {
    const thisMon = mondayOf(today);
    el.querySelector('#dayLabel').textContent = mon === thisMon ? `This week · ${weekLabel(mon)}` : mon === addDays(thisMon, -7) ? `Last week · ${weekLabel(mon)}` : `Week of ${weekLabel(mon)}`;
    el.querySelector('#next').disabled = mon >= thisMon;
    const total = weekRows.reduce((s, r) => s + Number(r.accumulated_ms || 0), 0);
    const days = Array.from({ length: 7 }, (_, i) => addDays(mon, i)).map((k) => {
      const rows = weekRows.filter((r) => dayKey(r.started_at) === k);
      return { k, rows, ms: rows.reduce((s, r) => s + Number(r.accumulated_ms || 0), 0) };
    });
    const by = {};
    weekRows.forEach((r) => { const k = label(r); by[k] = (by[k] || 0) + Number(r.accumulated_ms || 0); });
    const groups = Object.entries(by).sort((a, b) => b[1] - a[1]);
    el.querySelector('#day').innerHTML = `
      <div class="stats small">
        <div class="stat"><b>${hhmm(total)}</b><span>Hours</span></div>
        <div class="stat"><b>${days.filter((d) => d.rows.length).length}</b><span>Days worked</span></div>
        <div class="stat"><b>${weekRows.length}</b><span>Entries</span></div>
      </div>
      <h3>By day</h3>
      <div class="week-days">${days.map((d) => `
        <button class="week-day ${d.k > today ? 'future' : ''}" data-open-day="${d.k}" ${d.k > today ? 'disabled' : ''}>
          <span>${esc(shortDay(d.k))}${d.k === today ? ' <span class="badge ok">Today</span>' : ''}</span>
          <span class="muted small">${d.rows.length ? `${d.rows.length} entr${d.rows.length === 1 ? 'y' : 'ies'}` : '—'}</span>
          <b>${d.ms ? hhmm(d.ms) : '0:00'}</b><span class="go">›</span>
        </button>`).join('')}</div>
      ${groups.length ? `<h3>By property / task</h3><ul class="plain totals">${groups.map(([k, v]) => `<li><span>${esc(k)}</span><b>${fmtDur(v)}</b></li>`).join('')}</ul>` : '<p class="muted">Nothing logged this week.</p>'}
      <div class="actions left">
        <button class="btn" id="copyWeek" ${weekRows.length ? '' : 'disabled'}>Copy week summary</button>
        <button class="btn" id="csvWeek">Download week (CSV)</button>
      </div>`;
    el.querySelectorAll('[data-open-day]').forEach((b) => b.onclick = () => { state.view = 'day'; state.day = b.dataset.openDay; loadDay().catch(showError); });
    el.querySelector('#copyWeek').onclick = () => copyWeek(mon, days, total, groups);
    el.querySelector('#csvWeek').onclick = () => downloadWeek();
  };

  const whoName = () => state.who === ctx.me.email ? (ctx.me.full_name || ctx.me.email) : (staff.find((m) => m.email === state.who)?.full_name || state.who);

  const copyWeek = async (mon, days, total, groups) => {
    let t = `${BUSINESS_NAME} timesheet — ${whoName()}\nWeek of ${weekLabel(mon)}\nTotal: ${fmtDur(total)} (${hhmm(total)} hrs)\n\nBy day\n`;
    days.forEach((d) => { if (d.rows.length) t += `  ${shortDay(d.k)}: ${hhmm(d.ms)} hrs\n`; });
    t += `\nBy property / task\n`;
    groups.forEach(([k, v]) => { t += `  ${k}: ${fmtDur(v)}\n`; });
    days.forEach((d) => {
      if (!d.rows.length) return;
      t += `\n${longDay(d.k)}\n`;
      d.rows.forEach((r) => { t += `  • ${fmtTime(r.started_at)} ${label(r)} ${fmtDur(Number(r.accumulated_ms))}${r.work_orders ? ` [${r.work_orders.title}]` : ''}${r.note ? `: ${r.note.replace(/\n+/g, ' ')}` : ''}\n`; });
    });
    try { await navigator.clipboard.writeText(t); toast('Week summary copied'); }
    catch {
      const m = modal({ title: 'Week summary', body: `<textarea rows="14" readonly style="font-size:13px">${esc(t)}</textarea>` });
      m.el.querySelector('textarea').select();
    }
  };

  const drawDay = () => {
    el.querySelector('#dayLabel').textContent = state.day === today ? 'Today' : longDay(state.day);
    el.querySelector('#next').disabled = state.day >= today;
    const done = dayRows.filter((r) => r.ended_at);
    const total = done.reduce((s, r) => s + Number(r.accumulated_ms || 0), 0);
    const by = {};
    done.forEach((r) => { const k = label(r); by[k] = (by[k] || 0) + Number(r.accumulated_ms || 0); });
    const groups = Object.entries(by).sort((a, b) => b[1] - a[1]);
    const mine = state.who === ctx.me.email;
    el.querySelector('#day').innerHTML = `
      <div class="stats small">
        <div class="stat"><b>${hhmm(total)}</b><span>Hours</span></div>
        <div class="stat"><b>${done.length}</b><span>Entries</span></div>
        <div class="stat"><b>${groups.length}</b><span>Properties / tasks</span></div>
      </div>
      ${groups.length ? `<h3>By property / task</h3><ul class="plain totals">${groups.map(([k, v]) => `<li><span>${esc(k)}</span><b>${fmtDur(v)}</b></li>`).join('')}</ul>` : ''}
      <h3>Entries</h3>
      ${done.length ? `<div class="entries">${done.map((r) => `
        <div class="entry">
          <div class="entry-top"><b>${esc(label(r))}</b><span class="muted">${fmtTime(r.started_at)}–${fmtTime(r.ended_at)} · ${fmtDur(Number(r.accumulated_ms))}</span></div>
          ${r.work_orders ? `<div class="muted small">Job: ${esc(r.work_orders.title)}</div>` : ''}
          <div class="${r.note ? '' : 'muted'}">${r.note ? multiline(r.note) : 'No note'}</div>
          <div class="entry-acts"><button class="btn small ghost" data-edit="${r.id}">Edit</button><button class="btn small ghost danger-text" data-del="${r.id}">Delete</button></div>
        </div>`).join('')}</div>` : `<p class="muted">Nothing logged${state.day === today ? ' yet today' : ''}.</p>`}
      <div class="actions left">
        <button class="btn" id="copyDay" ${done.length ? '' : 'disabled'}>Copy day summary</button>
        <button class="btn" id="csvWeek">Download week (CSV)</button>
        ${mine ? '<button class="btn ghost" id="addManual">+ Add time manually</button>' : ''}
      </div>`;
    el.querySelectorAll('[data-edit]').forEach((b) => b.onclick = () => openEdit(dayRows.find((r) => r.id === b.dataset.edit)));
    el.querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => {
      const r = dayRows.find((x) => x.id === b.dataset.del);
      if (!(await confirmBox(`Delete ${label(r)} — ${fmtDur(Number(r.accumulated_ms))}?`, { yes: 'Delete', danger: true }))) return;
      try { await q(sb.from('staff_time').delete().eq('id', r.id)); toast('Entry deleted'); loadDay(); } catch (err) { showError(err); }
    });
    el.querySelector('#copyDay').onclick = () => copySummary(done, total, groups);
    el.querySelector('#csvWeek').onclick = () => downloadWeek();
    el.querySelector('#addManual')?.addEventListener('click', () => openEdit(null));
    if (!running && mine) drawTimer(); // refresh "recent" chips
  };

  const copySummary = async (done, total, groups) => {
    const who = whoName();
    let t = `${BUSINESS_NAME} timesheet — ${who}\n${longDay(state.day)}\nTotal: ${fmtDur(total)} (${hhmm(total)} hrs) across ${done.length} entr${done.length === 1 ? 'y' : 'ies'}\n`;
    for (const [k] of groups) {
      const items = done.filter((r) => label(r) === k);
      t += `\n${k} — ${fmtDur(items.reduce((s, r) => s + Number(r.accumulated_ms), 0))}\n`;
      items.forEach((r) => { t += `  • ${fmtTime(r.started_at)} ${fmtDur(Number(r.accumulated_ms))}${r.work_orders ? ` [${r.work_orders.title}]` : ''}${r.note ? `: ${r.note.replace(/\n+/g, ' ')}` : ''}\n`; });
    }
    try { await navigator.clipboard.writeText(t); toast('Day summary copied'); }
    catch {
      const m = modal({ title: 'Day summary', body: `<textarea rows="14" readonly style="font-size:13px">${esc(t)}</textarea>` });
      m.el.querySelector('textarea').select();
    }
  };

  const downloadWeek = async () => {
    const d = startOfDay(state.day); const monday = new Date(d); monday.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    const end = new Date(monday.getTime() + 7 * 864e5);
    try {
      const rows = await q(sb.from('staff_time').select(SELECT).eq('member_email', state.who).not('ended_at', 'is', null)
        .gte('started_at', monday.toISOString()).lt('started_at', end.toISOString()).order('started_at'));
      const c = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const lines = ['Date,Start,Person,Property / task,Job,Minutes,Hours,Note', ...rows.map((r) => [
        dayKey(r.started_at), fmtTime(r.started_at), c(r.member_name), c(label(r)), c(r.work_orders?.title || ''),
        Math.round(Number(r.accumulated_ms) / 60000), (Number(r.accumulated_ms) / 3600000).toFixed(2), c(r.note || ''),
      ].join(','))];
      const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
      a.download = `timesheet-${(rows[0]?.member_name || 'staff').replace(/\W+/g, '-').toLowerCase()}-week-of-${dayKey(monday)}.csv`;
      document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    } catch (err) { showError(err); }
  };

  // Edit an entry, or add one by hand (row = null).
  const openEdit = (row) => {
    const isNew = !row;
    const r = row || { started_at: `${state.day}T09:00:00`, accumulated_ms: 30 * 60000 };
    const st = new Date(r.started_at);
    const m = modal({ title: isNew ? 'Add time' : 'Edit entry', body: `<form id="ef">
      <label class="field"><span>Property</span><select name="property_id"><option value="">— Not a property (use task below) —</option>
        ${props.map((p) => `<option value="${p.id}" ${p.id === r.property_id ? 'selected' : ''}>${esc(p.name)}${p.suburb ? ` — ${esc(p.suburb)}` : ''}</option>`).join('')}</select></label>
      <label class="field"><span>Task (if not a property)</span><input name="task" value="${esc(r.task || '')}" placeholder="e.g. Admin, AGM prep"></label>
      <div class="grid2">
        <label class="field"><span>Start</span><input name="start" type="time" value="${pad(st.getHours())}:${pad(st.getMinutes())}"></label>
        <label class="field"><span>Minutes</span><input name="mins" type="number" inputmode="numeric" min="1" value="${Math.max(1, Math.round(Number(r.accumulated_ms) / 60000))}"></label>
      </div>
      <label class="field"><span>Note</span><textarea name="note" rows="3">${esc(r.note || '')}</textarea></label>
      <div class="actions">${isNew ? '' : '<button type="button" class="btn danger ghost" id="del">Delete</button>'}<button class="btn primary">Save</button></div></form>` });
    m.el.querySelector('#ef').onsubmit = async (e) => {
      e.preventDefault(); const f = e.target; const b = f.querySelector('.primary');
      if (!f.property_id.value && !f.task.value.trim()) { toast('Pick a property or type a task.', 'error'); return; }
      busy(b, true);
      const [hh, mm] = (f.start.value || '09:00').split(':').map(Number);
      const s = startOfDay(dayKey(r.started_at)); s.setHours(hh, mm, 0, 0);
      const mins = Math.max(1, Math.round(Number(f.mins.value) || 1));
      const v = {
        property_id: f.property_id.value || null, task: f.property_id.value ? null : f.task.value.trim(),
        started_at: s.toISOString(), ended_at: new Date(s.getTime() + mins * 60000).toISOString(),
        accumulated_ms: mins * 60000, running_since: null, note: f.note.value.trim() || null,
      };
      if (v.property_id !== (row?.property_id || null)) v.work_order_id = null;
      try {
        if (isNew) await q(sb.from('staff_time').insert(v)); else await q(sb.from('staff_time').update(v).eq('id', row.id));
        m.close(); toast('Saved'); loadDay();
      } catch (err) { busy(b, false); showError(err); }
    };
    m.el.querySelector('#del')?.addEventListener('click', async () => {
      if (!(await confirmBox('Delete this entry?', { yes: 'Delete', danger: true }))) return;
      try { await q(sb.from('staff_time').delete().eq('id', row.id)); m.close(); toast('Deleted'); loadDay(); } catch (err) { showError(err); }
    });
  };

  const go = (k) => { state.day = k > today ? today : k; loadDay().catch(showError); };
  const shift = (n) => go(addDays(state.day, state.view === 'week' ? n * 7 : n));
  el.querySelectorAll('#viewSeg [data-view]').forEach((b) => b.onclick = () => { state.view = b.dataset.view; loadDay().catch(showError); });
  el.querySelector('#goToday').onclick = () => { state.view = 'day'; go(today); };
  el.querySelector('#goLastWeek').onclick = () => { state.view = 'week'; go(addDays(mondayOf(today), -7)); };
  el.querySelector('#jump').addEventListener('change', (e) => { if (e.target.value) go(e.target.value); });
  el.querySelector('#prev').onclick = () => shift(-1);
  el.querySelector('#next').onclick = () => shift(1);
  el.querySelector('#who')?.addEventListener('change', (e) => { state.who = e.target.value; loadDay().catch(showError); });

  await loadDay();
  await loadRunning();
}
