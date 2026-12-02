import { sb, q, emailStatus, callFunction } from '../supabase.js';
import { loginStatusMap, loginBadge, showInviteLink } from '../invites.js';
import { startViewAs } from '../viewas.js';
import { jobsPanel } from './workorders.js';
import { openVisitEdit } from '../visits.js';
import {
  esc, field, toast, showError, busy, confirmBox, modal, fmtDate, fmtDateTime, fmtTime, fmtDur, money,
  jobFigures, insuranceBadge, codeDue, daysUntil, timeAgo, multiline,
} from '../ui.js';
import { INSURANCE_WARNING_DAYS, ACCESS_WARNING_DAYS } from '../config.js';

// ---------- dashboard ----------
export async function renderDashboard(el, ctx) {
  const draw = async () => {
    const [open, trades, props, access, notes] = await Promise.all([
      q(sb.from('jobs').select('*, trades(business_name), properties(id,name,suburb)').is('done_at', null).order('created_at', { ascending: false })),
      q(sb.from('trades').select('id,business_name,insurance_expiry,active').eq('active', true)),
      q(sb.from('properties').select('id,name,suburb,code_changed_at').eq('archived', false)),
      q(sb.from('access').select('expires_at, trades(business_name), properties(id,name)').not('expires_at', 'is', null)),
      q(sb.from('job_notes').select('id,body,author_name,created_at,property_id,properties(name)').order('created_at', { ascending: false }).limit(6)),
    ]);
    const onSite = open.filter((j) => j.on_site_at), enRoute = open.filter((j) => !j.on_site_at);
    const insurance = trades.filter((t) => !t.insurance_expiry || daysUntil(t.insurance_expiry) <= INSURANCE_WARNING_DAYS)
      .sort((a, b) => (a.insurance_expiry || '').localeCompare(b.insurance_expiry || ''));
    const codes = props.filter((p) => codeDue(p.code_changed_at, ctx.settings.code_reminder_months));
    const ending = access.filter((a) => { const d = daysUntil(a.expires_at); return d >= 0 && d <= ACCESS_WARNING_DAYS; });

    const jobLine = (j) => `<li><a href="#/p/${j.properties?.id}"><b>${esc(j.trades?.business_name || '—')}</b> at ${esc(j.properties?.name || '—')}</a>
      <span class="muted">${j.on_site_at ? `since ${fmtTime(j.on_site_at)} (${fmtDur(Date.now() - new Date(j.on_site_at))})` : `left ${fmtTime(j.en_route_at)}`}</span></li>`;

    el.innerHTML = `
      <div class="page-head"><h1>Dashboard</h1></div>
      <section class="card" id="dashJobs"></section>
      <div class="stats">
        <div class="stat"><b>${onSite.length}</b><span>On site now</span></div>
        <div class="stat"><b>${enRoute.length}</b><span>En route</span></div>
        <div class="stat ${insurance.length ? 'warn' : ''}"><b>${insurance.length}</b><span>Insurance to check</span></div>
        <div class="stat ${codes.length ? 'warn' : ''}"><b>${codes.length}</b><span>Codes due for change</span></div>
      </div>
      <div class="prop-grid">
        <div class="col">
          <section class="card"><h2><span class="live-dot"></span>On site now</h2>
            ${onSite.length ? `<ul class="plain">${onSite.map(jobLine).join('')}</ul>` : '<p class="muted">Nobody on site right now.</p>'}
            ${enRoute.length ? `<h3>En route</h3><ul class="plain">${enRoute.map(jobLine).join('')}</ul>` : ''}
          </section>
          <section class="card"><h2>Insurance</h2>
            ${insurance.length ? `<ul class="plain">${insurance.map((t) => `<li><a href="#/t/${t.id}">${esc(t.business_name)}</a> ${insuranceBadge(t.insurance_expiry, INSURANCE_WARNING_DAYS)}</li>`).join('')}</ul>`
              : '<p class="muted">All active trades are insured for the next ' + INSURANCE_WARNING_DAYS + ' days.</p>'}
          </section>
          ${ending.length ? `<section class="card"><h2>Access ending soon</h2><ul class="plain">${ending.map((a) => `<li><a href="#/p/${a.properties?.id}">${esc(a.properties?.name || '')}</a> — ${esc(a.trades?.business_name || '')} <span class="badge warn">ends ${fmtDate(a.expires_at)}</span></li>`).join('')}</ul></section>` : ''}
        </div>
        <div class="col">
          <section class="card"><h2>Key safe codes due for change</h2>
            <p class="hint">Not changed in ${ctx.settings.code_reminder_months} months. <a href="#/team">Change this</a>.</p>
            ${codes.length ? `<ul class="plain scroll-list">${codes.map((p) => `<li><a href="#/p/${p.id}">${esc(p.name)}</a> <span class="muted">${p.code_changed_at ? 'last ' + fmtDate(p.code_changed_at) : 'never changed'}</span></li>`).join('')}</ul>`
              : '<p class="muted">All codes are up to date.</p>'}
          </section>
          <section class="card"><h2>Latest notes</h2>
            ${notes.length ? notes.map((n) => `<article class="note small"><header><a href="#/p/${n.property_id}">${esc(n.properties?.name || '')}</a><span class="muted">${esc(n.author_name || '')} · ${timeAgo(n.created_at)}</span></header><p>${multiline(n.body.length > 220 ? n.body.slice(0, 220) + '…' : n.body)}</p></article>`).join('')
              : '<p class="muted">No notes yet.</p>'}
          </section>
        </div>
      </div>`;
  };
  const drawAll = async () => { await draw(); await jobsPanel(el.querySelector('#dashJobs'), ctx, { openOnly: true, title: 'Open jobs', emptyText: 'No open jobs right now.' }); };
  await drawAll();
  const onLive = (e) => { if (['jobs', 'notes', 'workorders'].includes(e.detail)) drawAll().catch(() => {}); };
  window.addEventListener('hub:live', onLive);
  const tick = setInterval(() => drawAll().catch(() => {}), 60000);
  ctx.onLeave(() => { window.removeEventListener('hub:live', onLive); clearInterval(tick); });
}

// ---------- jobs (admins: everyone; trades: their own) ----------
export async function renderJobs(el, ctx, { embedded = false } = {}) {
  const month = new Date(); month.setDate(1);
  const state = { from: month.toISOString().slice(0, 10), to: '', trade: '', search: '' };
  const trades = ctx.isAdmin ? await q(sb.from('trades').select('id,business_name').order('business_name')) : [];

  el.innerHTML = `
    ${embedded ? '<p class="hint">Every visit logged with Heading there / I\'m on site / Finished, on a job or a property.</p>' : `<div class="page-head"><div><h1>${ctx.isAdmin ? 'Trade time log' : 'My time log'}</h1></div></div>`}
    <div class="toolbar wrap">
      <label class="small-label">From <input type="date" id="from" value="${state.from}"></label>
      <label class="small-label">To <input type="date" id="to"></label>
      ${ctx.isAdmin ? `<select id="trade"><option value="">All trades</option>${trades.map((t) => `<option value="${t.id}">${esc(t.business_name)}</option>`).join('')}</select>` : ''}
      <input type="search" id="search" placeholder="Property or job…">
    </div>
    <div id="out"><div class="loading">Loading…</div></div>`;
  const out = el.querySelector('#out');

  const draw = async () => {
    let query = sb.from('jobs').select('*, trades(business_name), properties(id,name,suburb), work_orders(id,title)').order('created_at', { ascending: false }).limit(500);
    if (state.from) query = query.gte('created_at', new Date(state.from + 'T00:00:00').toISOString());
    if (state.to) query = query.lte('created_at', new Date(state.to + 'T23:59:59').toISOString());
    if (state.trade) query = query.eq('trade_id', state.trade);
    let jobs = await q(query);
    const w = state.search.toLowerCase();
    if (w) jobs = jobs.filter((j) => `${j.properties?.name} ${j.properties?.suburb} ${j.work_orders?.title || ''}`.toLowerCase().includes(w));
    let tTravel = 0, tSite = 0, tCost = 0;
    const rows = jobs.map((j) => {
      const f = jobFigures(j);
      tTravel += f.travel || 0; tSite += f.site || 0; tCost += f.cost || 0;
      return `<tr>
        <td><a href="#/p/${j.properties?.id}">${esc(j.properties?.name || '—')}</a>${j.work_orders ? `<div><a class="small-link" href="#/w/${j.work_orders.id}">Job: ${esc(j.work_orders.title)}</a></div>` : ''}</td>
        ${ctx.isAdmin ? `<td>${esc(j.trades?.business_name || '—')}${j.acting_admin ? ` <span class="badge warn" title="Logged by an admin using View as">by ${esc(j.acting_admin)}</span>` : ''}</td>` : ''}
        <td>${fmtDate(j.en_route_at || j.on_site_at || j.created_at)}</td>
        <td>${fmtTime(j.en_route_at)}</td><td>${fmtTime(j.on_site_at)}</td><td>${j.done_at ? fmtTime(j.done_at) : `<span class="badge ok">${f.status}</span>`}</td>
        <td class="num">${fmtDur(f.travel)}</td><td class="num">${fmtDur(f.site)}</td>
        ${ctx.isAdmin ? `<td class="num">${money(f.cost)}</td><td><button class="btn small ghost" data-edit="${j.id}">Edit</button></td>` : ''}
      </tr>`;
    });
    out.innerHTML = jobs.length ? `
      <div class="stats small">
        <div class="stat"><b>${jobs.length}</b><span>Visits</span></div>
        <div class="stat"><b>${fmtDur(tTravel)}</b><span>Travel</span></div>
        <div class="stat"><b>${fmtDur(tSite)}</b><span>On site</span></div>
        ${ctx.isAdmin ? `<div class="stat"><b>${money(tCost)}</b><span>Est. cost</span></div>` : ''}
      </div>
      <div class="table-wrap"><table class="tbl"><thead><tr>
        <th>Property</th>${ctx.isAdmin ? '<th>Trade</th>' : ''}<th>Date</th><th>Left</th><th>Arrived</th><th>Finished</th>
        <th class="num">Travel</th><th class="num">On site</th>${ctx.isAdmin ? '<th class="num">Est. cost</th><th></th>' : ''}
      </tr></thead><tbody>${rows.join('')}</tbody></table></div>
      ${ctx.isAdmin ? '<p class="hint">Estimated cost = (travel + on-site time) × the trade\'s hourly rate when the job started. Use it to check their invoice.</p>' : ''}`
      : '<div class="empty-state small">No visits in this period.</div>';
    out.querySelectorAll('[data-edit]').forEach((b) => b.onclick = () => openVisitEdit(jobs.find((x) => x.id === b.dataset.edit), () => draw().catch(showError)));
  };
  const bind = (id, key) => el.querySelector(id)?.addEventListener(id === '#search' ? 'input' : 'change', (e) => { state[key] = e.target.value; draw().catch(showError); });
  bind('#from', 'from'); bind('#to', 'to'); bind('#trade', 'trade'); bind('#search', 'search');
  await draw();
  const onLive = (e) => { if (e.detail === 'jobs') draw().catch(() => {}); };
  window.addEventListener('hub:live', onLive);
  ctx.onLeave(() => window.removeEventListener('hub:live', onLive));
}

// ---------- audit log ----------
export async function renderAudit(el) {
  const [props, trades] = await Promise.all([
    q(sb.from('properties').select('id,name').order('name')),
    q(sb.from('trades').select('id,business_name').order('business_name')),
  ]);
  el.innerHTML = `
    <div class="page-head"><div><h1>Audit log</h1><p class="sub">Key safe codes revealed or changed, jobs created, edited, completed or deleted, timers run for trades, visit times changed, and View as sessions.</p></div></div>
    <div class="toolbar wrap">
      <select id="kind"><option value="">Everything</option><option value="code">Key safe codes</option><option value="job">Jobs</option><option value="time">Timers &amp; visit times</option><option value="viewas">View as</option></select>
      <select id="prop"><option value="">All properties</option>${props.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select>
      <select id="trade"><option value="">All trades</option><option value="staff">No trade involved</option>${trades.map((t) => `<option value="${t.id}">${esc(t.business_name)}</option>`).join('')}</select>
    </div>
    <div id="out"><div class="loading">Loading…</div></div>`;
  const out = el.querySelector('#out');
  const draw = async () => {
    let query = sb.from('audit_log').select('*, properties(id,name), trades(business_name)').order('created_at', { ascending: false }).limit(500);
    const pv = el.querySelector('#prop').value, tv = el.querySelector('#trade').value;
    if (pv) query = query.eq('property_id', pv);
    if (tv === 'staff') query = query.is('trade_id', null); else if (tv) query = query.eq('trade_id', tv);
    const kind = el.querySelector('#kind').value;
    if (kind === 'code') query = query.ilike('action', '%key safe code%');
    if (kind === 'job') query = query.ilike('action', '%job%').not('action', 'ilike', '%timer%').not('action', 'ilike', '%visit%').not('action', 'ilike', '%on site%');
    if (kind === 'time') query = query.or('action.ilike.%timer%,action.ilike.%visit%,action.ilike.%on site%');
    if (kind === 'viewas') query = query.ilike('action', '%viewing as%');
    const rows = await q(query);
    out.innerHTML = rows.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Trade</th><th>Property</th></tr></thead><tbody>
      ${rows.map((r) => `<tr><td class="nowrap">${fmtDateTime(r.created_at)}</td><td>${esc(r.member_name || r.member_email)}</td><td>${esc(r.action)}</td><td>${esc(r.trades?.business_name || '—')}</td>
        <td>${r.properties ? `<a href="#/p/${r.properties.id}">${esc(r.properties.name)}</a>` : '—'}</td></tr>`).join('')}
      </tbody></table></div>${rows.length === 500 ? '<p class="muted">Showing the latest 500. Filter to see older entries.</p>' : ''}`
      : '<div class="empty-state small">Nothing logged yet.</div>';
  };
  el.querySelector('#prop').onchange = () => draw().catch(showError);
  el.querySelector('#trade').onchange = () => draw().catch(showError);
  el.querySelector('#kind').onchange = () => draw().catch(showError);
  await draw();
}

// ---------- team (staff list; owner adds/removes staff) + settings ----------
export async function renderTeam(el, ctx) {
  const [staff, status] = await Promise.all([
    q(sb.from('members').select('*').in('role', ['owner', 'staff']).order('role').order('created_at')),
    loginStatusMap(),
  ]);
  const label = { owner: 'Main admin', staff: 'Staff' };
  el.innerHTML = `
    <div class="page-head"><h1>Team</h1>${ctx.isOwner ? '<button class="btn primary" id="add">+ Add staff</button>' : ''}</div>
    <section class="card">
      <p class="hint">${ctx.isOwner ? 'Staff can manage properties, trades and access. Only a main admin can add or remove staff.' : 'Only the main admin can add or remove staff.'}</p>
      ${staff.map((m) => `<div class="login-row">
        <div><b>${esc(m.full_name || m.email)}</b> <span class="badge ${m.role === 'owner' ? 'ok' : 'muted'}">${label[m.role]}</span>
          <div class="muted">${esc(m.email)}</div>${loginBadge(m, status[m.id])}</div>
        ${ctx.isOwner && m.email !== ctx.me.email ? `<div class="login-acts">
          ${m.active ? `<button class="btn small" data-viewas="${m.id}">👁 View as</button>` : ''}
          <button class="btn small" data-link="${m.id}" ${m.active ? '' : 'disabled'}>${status[m.id]?.pin_set ? 'New link' : 'Personal link'}</button>
          ${status[m.id]?.pin_set ? `<button class="btn small ghost" data-reset="${m.id}">Reset PIN</button>` : ''}
          <button class="btn small ghost" data-role="${m.id}" data-to="${m.role === 'owner' ? 'staff' : 'owner'}">${m.role === 'owner' ? 'Make staff' : 'Make main admin'}</button>
          <button class="btn small ghost" data-toggle="${m.id}" data-on="${m.active}">${m.active ? 'Switch off' : 'Switch on'}</button>
          <button class="icon-btn" data-remove="${m.id}" aria-label="Remove">🗑</button></div>` : ''}
      </div>`).join('')}
    </section>
    <section class="card" id="mailCard"><h2>Hub email</h2><p class="muted">Checking…</p></section>
    <section class="card form"><h2>Settings</h2>
      <form id="settings" class="inline-form">
        ${field('Flag key safe codes not changed in (months)', 'months', ctx.settings.code_reminder_months, { type: 'number' })}
        <button class="btn">Save</button>
      </form>
    </section>`;

  drawMailCard(el.querySelector('#mailCard'), ctx);
  el.querySelector('#add')?.addEventListener('click', () => {
    const m = modal({ title: 'Add staff', body: `<form id="sf">
      ${field('Email', 'email', '', { type: 'email', required: true })}
      ${field('Name', 'full_name', '')}
      ${field('Role', 'role', 'staff', { options: [['staff', 'Staff'], ['owner', 'Main admin']] })}
      <p class="hint">Next you'll get their personal link to send them.</p>
      <div class="actions"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn primary">Add</button></div></form>` });
    m.el.querySelector('#sf').onsubmit = async (e) => {
      e.preventDefault(); const f = e.target; const btn = f.querySelector('.primary'); busy(btn, true);
      const email = f.email.value.trim().toLowerCase();
      try {
        const member = await q(sb.from('members').insert({ email, full_name: f.full_name.value.trim() || null, role: f.role.value }).select('*').single());
        m.close(); toast('Added');
        await showInviteLink(member); ctx.refresh();
      } catch (err) { busy(btn, false); if (/duplicate key/i.test(err.message)) toast('That email already has a login.', 'error'); else showError(err); }
    };
  });
  const byId = Object.fromEntries(staff.map((m) => [m.id, m]));
  el.querySelectorAll('[data-link]').forEach((b) => b.onclick = async () => { await showInviteLink(byId[b.dataset.link]); ctx.refresh(); });
  el.querySelectorAll('[data-reset]').forEach((b) => b.onclick = async () => {
    if (!(await confirmBox('Reset this PIN? Their current PIN stops working straight away and you get a new link to send them.', { yes: 'Reset PIN', danger: true }))) return;
    await showInviteLink(byId[b.dataset.reset], { reset: true }); ctx.refresh();
  });
  el.querySelectorAll('[data-viewas]').forEach((b) => b.onclick = async () => {
    busy(b, true, 'Switching…');
    try { await startViewAs(byId[b.dataset.viewas], ctx.me); } catch (err) { showError(err); busy(b, false); }
  });
  el.querySelectorAll('[data-role]').forEach((b) => b.onclick = async () => {
    try { await q(sb.from('members').update({ role: b.dataset.to }).eq('id', b.dataset.role)); toast('Role updated'); ctx.refresh(); } catch (err) { showError(err); }
  });
  el.querySelectorAll('[data-toggle]').forEach((b) => b.onclick = async () => {
    const on = b.dataset.on !== 'true';
    try { await q(sb.from('members').update({ active: on }).eq('id', b.dataset.toggle)); ctx.refresh(); } catch (err) { showError(err); }
  });
  el.querySelectorAll('[data-remove]').forEach((b) => b.onclick = async () => {
    if (!(await confirmBox('Remove this staff member? They lose access straight away.', { yes: 'Remove', danger: true }))) return;
    try { await q(sb.from('members').delete().eq('id', b.dataset.remove)); toast('Removed'); ctx.refresh(); } catch (err) { showError(err); }
  });
  el.querySelector('#settings').onsubmit = async (e) => {
    e.preventDefault();
    const months = Math.max(1, Math.round(Number(e.target.months.value) || 6));
    try { await q(sb.from('app_settings').update({ code_reminder_months: months }).eq('id', 1)); ctx.settings.code_reminder_months = months; toast('Saved'); }
    catch (err) { showError(err); }
  };
}

// ---------- all accounts (main admin only) ----------
export async function renderAccounts(el, ctx) {
  if (!ctx.isOwner) { el.innerHTML = '<div class="empty-state"><h2>Main admins only</h2></div>'; return; }
  const [members, trades, status] = await Promise.all([
    q(sb.from('members').select('*').order('created_at')),
    q(sb.from('trades').select('id,business_name')),
    loginStatusMap(),
  ]);
  const tradeName = Object.fromEntries(trades.map((t) => [t.id, t.business_name]));
  const roleLabel = { owner: 'Main admin', staff: 'Staff', trade: 'Trade' };
  const order = { owner: 0, staff: 1, trade: 2 };
  members.sort((a, b) => order[a.role] - order[b.role] || (a.full_name || a.email).localeCompare(b.full_name || b.email));
  const byId = Object.fromEntries(members.map((m) => [m.id, m]));

  el.innerHTML = `
    <div class="page-head"><div><h1>Accounts</h1><p class="sub">Every login — admins, staff and trades. Use 👁 View as to see and do exactly what they can.</p></div>
      <a class="btn" href="#/team">+ Add staff</a></div>
    <div class="toolbar wrap">
      <input type="search" id="search" placeholder="Search name, email or business…">
      <select id="role"><option value="">Everyone</option><option value="owner">Main admins</option><option value="staff">Staff</option><option value="trade">Trades</option></select>
    </div>
    <section class="card"><div id="list"></div></section>
    <section class="card"><h2>Recent "View as" sessions</h2><div id="sessions" class="loading">Loading…</div></section>`;

  const list = el.querySelector('#list');
  const draw = () => {
    const w = el.querySelector('#search').value.toLowerCase();
    const r = el.querySelector('#role').value;
    const rows = members.filter((m) => (!r || m.role === r) &&
      [m.full_name, m.email, tradeName[m.trade_id]].join(' ').toLowerCase().includes(w));
    list.innerHTML = rows.length ? rows.map((m) => {
      const me = m.email === ctx.me.email;
      return `<div class="login-row">
        <div><b>${esc(m.full_name || m.email)}</b> <span class="badge ${m.role === 'trade' ? 'muted' : 'ok'}">${roleLabel[m.role]}</span>
          ${m.trade_id ? `<a href="#/t/${m.trade_id}" class="muted">${esc(tradeName[m.trade_id] || '')}</a>` : ''}${me ? ' <span class="badge muted">You</span>' : ''}
          <div class="muted">${esc(m.email)}</div>${loginBadge(m, status[m.id])}</div>
        ${me ? '' : `<div class="login-acts">
          ${m.active ? `<button class="btn small primary" data-viewas="${m.id}">👁 View as</button>` : ''}
          <button class="btn small" data-link="${m.id}" ${m.active ? '' : 'disabled'}>${status[m.id]?.pin_set ? 'New link' : 'Personal link'}</button>
          ${status[m.id]?.pin_set ? `<button class="btn small ghost" data-reset="${m.id}">Reset PIN</button>` : ''}
          <button class="btn small ghost" data-edit="${m.id}">Edit</button>
          <button class="btn small ghost" data-toggle="${m.id}" data-on="${m.active}">${m.active ? 'Switch off' : 'Switch on'}</button>
        </div>`}
      </div>`;
    }).join('') : '<p class="muted">No matches.</p>';

    list.querySelectorAll('[data-viewas]').forEach((b) => b.onclick = async () => {
      busy(b, true, 'Switching…');
      try { await startViewAs(byId[b.dataset.viewas], ctx.me); } catch (err) { showError(err); busy(b, false); }
    });
    list.querySelectorAll('[data-link]').forEach((b) => b.onclick = async () => { await showInviteLink(byId[b.dataset.link]); ctx.refresh(); });
    list.querySelectorAll('[data-reset]').forEach((b) => b.onclick = async () => {
      if (!(await confirmBox('Reset this PIN? Their current PIN stops working straight away and you get a new link to send them.', { yes: 'Reset PIN', danger: true }))) return;
      await showInviteLink(byId[b.dataset.reset], { reset: true }); ctx.refresh();
    });
    list.querySelectorAll('[data-toggle]').forEach((b) => b.onclick = async () => {
      const on = b.dataset.on !== 'true';
      try { await q(sb.from('members').update({ active: on }).eq('id', b.dataset.toggle)); toast(on ? 'Switched on' : 'Switched off — they lose access now'); ctx.refresh(); }
      catch (err) { showError(err); }
    });
    list.querySelectorAll('[data-edit]').forEach((b) => b.onclick = () => editAccount(ctx, byId[b.dataset.edit]));
  };
  el.querySelector('#search').addEventListener('input', draw);
  el.querySelector('#role').addEventListener('change', draw);
  draw();

  // Recent view-as sessions (who looked at whose account, and when).
  try {
    const sessions = await q(sb.from('impersonations').select('admin_name,admin_email,target_email,started_at,ended_at').order('started_at', { ascending: false }).limit(20));
    el.querySelector('#sessions').className = '';
    el.querySelector('#sessions').innerHTML = sessions.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>Admin</th><th>Viewed as</th><th>Started</th><th>Ended</th></tr></thead><tbody>
      ${sessions.map((s) => `<tr><td>${esc(s.admin_name || s.admin_email)}</td><td>${esc(s.target_email)}</td><td>${fmtDateTime(s.started_at)}</td><td>${s.ended_at ? fmtDateTime(s.ended_at) : '<span class="badge ok">Open</span>'}</td></tr>`).join('')}
      </tbody></table></div>` : '<p class="muted">None yet.</p>';
  } catch { el.querySelector('#sessions').textContent = ''; }
}

function editAccount(ctx, m) {
  const roles = m.role === 'trade' ? null : [['staff', 'Staff'], ['owner', 'Main admin']];
  const md = modal({ title: `Edit ${m.full_name || m.email}`, body: `<form id="ef">
    ${field('Name', 'full_name', m.full_name || '')}
    ${field('Email (their username)', 'email', m.email, { type: 'email', required: true, hint: 'Changing this changes what they log in with. Their PIN stays the same.' })}
    ${roles ? field('Role', 'role', m.role, { options: roles }) : ''}
    <div class="actions"><button type="button" class="btn danger ghost" id="delAcc">Remove login</button><button class="btn primary">Save</button></div></form>` });
  md.el.querySelector('#ef').onsubmit = async (e) => {
    e.preventDefault(); const f = e.target; const btn = f.querySelector('.primary'); busy(btn, true);
    const v = { full_name: f.full_name.value.trim() || null, email: f.email.value.trim().toLowerCase() };
    if (roles) v.role = f.role.value;
    try { await q(sb.from('members').update(v).eq('id', m.id)); md.close(); toast('Saved'); ctx.refresh(); }
    catch (err) { busy(btn, false); if (/duplicate key/i.test(err.message)) toast('That email is already used by another login.', 'error'); else showError(err); }
  };
  md.el.querySelector('#delAcc').onclick = async () => {
    if (!(await confirmBox(`Remove ${m.full_name || m.email}'s login? They lose access straight away. (A trade business and its history stay.)`, { yes: 'Remove', danger: true }))) return;
    try { await q(sb.from('members').delete().eq('id', m.id)); md.close(); toast('Login removed'); ctx.refresh(); }
    catch (err) { showError(err); }
  };
}

// ---------- hub email (Team page) ----------
async function drawMailCard(card, ctx) {
  if (!card) return;
  // Coming back from the Microsoft sign-in.
  const result = new URLSearchParams(location.hash.split('?')[1] || '').get('email');
  if (result) {
    const msg = {
      connected: ['Hub email connected ✅', ''], wrong_account: ['That wasn’t trades@stratabase.au, so nothing was connected. Try again and sign in as trades@stratabase.au.', 'error'],
      cancelled: ['Connection cancelled.', ''], expired: ['That took too long. Please try again.', 'error'], error: ['Microsoft sign-in didn’t work. Please try again.', 'error'],
    }[result] || ['', ''];
    if (msg[0]) toast(msg[0], msg[1]);
    history.replaceState(null, '', '#/team');
  }
  const st = await emailStatus();
  const owner = ctx.isOwner;
  let html = '<h2>Hub email</h2>';
  if (st.configured) {
    html += `<p>✅ Personal links and new jobs are emailed automatically from <b>${esc(st.from)}</b>. Copies are in its Sent Items, and replies go to its inbox.</p>
      <p class="hint">The hub can only send as this one account.${st.connectedAt ? ` Connected ${fmtDate(st.connectedAt)}.` : ''}</p>
      ${owner ? '<div class="actions left"><button class="btn small" id="mailConnect">Reconnect</button><button class="btn small ghost danger-text" id="mailOff">Disconnect</button></div>' : ''}`;
  } else if (st.appReady) {
    html += `<p>Almost there: Microsoft has approved the hub. Now connect the sending account.</p>
      ${owner ? `<p class="hint">Tap the button and sign in as <b>${esc(st.from)}</b>. If Microsoft shows your own account, choose <b>Use another account</b>.</p>
      <div class="actions left"><button class="btn primary" id="mailConnect">Connect ${esc(st.from)}</button></div>` : '<p class="hint">Ask a main admin to connect it.</p>'}`;
  } else {
    html += `<p>Not connected yet, so links and job messages are copied and sent by hand.</p>
      <p class="hint">A Microsoft 365 admin needs to register the hub first (see "Hub email" in the README). Then the Microsoft details go into Supabase.</p>`;
  }
  card.innerHTML = html;
  card.querySelector('#mailConnect')?.addEventListener('click', async (e) => {
    busy(e.currentTarget, true, 'Opening Microsoft…');
    try { const r = await callFunction('send-email', { type: 'connect_url' }); location.href = r.url; }
    catch (err) { busy(e.currentTarget, false); showError(err); }
  });
  card.querySelector('#mailOff')?.addEventListener('click', async () => {
    if (!(await confirmBox('Disconnect hub email? Links and job messages will go back to copy-and-paste until it’s reconnected.', { yes: 'Disconnect', danger: true }))) return;
    try { await callFunction('send-email', { type: 'disconnect' }); toast('Hub email disconnected'); location.reload(); }
    catch (err) { showError(err); }
  });
}
