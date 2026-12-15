import { sb, q } from '../supabase.js';
import { loginStatusMap, loginBadge, showInviteLink } from '../invites.js';
import { startViewAs } from '../viewas.js';
import { jobsPanel } from './workorders.js';
import {
  esc, multiline, field, formValues, toast, showError, busy, confirmBox, modal, insuranceBadge,
  fmtDate, fmtDur, money, jobFigures, timeAgo, daysUntil,
} from '../ui.js';
import { INSURANCE_WARNING_DAYS } from '../config.js';

const TRADE_TYPES = ['Builder', 'Caretaker', 'Carpenter', 'Cleaner', 'Electrician', 'Fire services', 'Gardener', 'Handyman', 'Locksmith', 'Painter', 'Pest control', 'Plumber', 'Roofer'];
const OTHER = '__other';

// ---------- directory (admins only) ----------
export async function renderTradeList(el, ctx) {
  const [trades, access] = await Promise.all([
    q(sb.from('trades').select('*').order('business_name')),
    q(sb.from('access').select('trade_id,expires_at')),
  ]);
  const now = new Date();
  const count = {};
  access.filter((a) => !a.expires_at || new Date(a.expires_at) > now).forEach((a) => { count[a.trade_id] = (count[a.trade_id] || 0) + 1; });

  el.innerHTML = `
    <div class="page-head"><h1>Trades</h1><a class="btn primary" href="#/trades/new">+ Add trade</a></div>
    <div class="toolbar"><input type="search" id="search" placeholder="Search trades…"></div>
    <div class="trade-grid" id="grid"></div>`;
  const grid = el.querySelector('#grid');
  const draw = () => {
    const w = el.querySelector('#search').value.toLowerCase();
    const rows = trades.filter((t) => [t.business_name, t.contact_name, t.trade_type].join(' ').toLowerCase().includes(w));
    grid.innerHTML = rows.length ? rows.map((t) => `
      <a class="card trade-card ${t.active ? '' : 'inactive'}" href="#/t/${t.id}">
        <div class="tc-top"><b>${esc(t.business_name)}</b>${t.active ? '' : '<span class="badge muted">Inactive</span>'}</div>
        <div class="muted">${esc([t.trade_type, t.contact_name].filter(Boolean).join(' · '))}</div>
        <div class="tc-badges">${insuranceBadge(t.insurance_expiry, INSURANCE_WARNING_DAYS)}
          <span class="badge muted">${count[t.id] || 0} propert${count[t.id] === 1 ? 'y' : 'ies'}</span></div>
      </a>`).join('')
      : `<div class="empty-state"><h2>${trades.length ? 'No matches' : 'No trades yet'}</h2>${trades.length ? '' : '<p>Add your first trade to start giving out access.</p>'}</div>`;
  };
  el.querySelector('#search').addEventListener('input', draw);
  draw();
}

// ---------- profile ----------
export async function renderTradeProfile(el, ctx, { id }) {
  const [t, logins, access, jobs, notes, status] = await Promise.all([
    q(sb.from('trades').select('*').eq('id', id).single()),
    q(sb.from('members').select('*').eq('trade_id', id).order('created_at')),
    q(sb.from('access').select('*, properties(id,name,address,suburb)').eq('trade_id', id)),
    q(sb.from('jobs').select('*, properties(name)').eq('trade_id', id).order('created_at', { ascending: false }).limit(15)),
    q(sb.from('job_notes').select('id,body,created_at,property_id,properties(name)').eq('trade_id', id).order('created_at', { ascending: false }).limit(10)),
    loginStatusMap(),
  ]);
  const now = new Date();

  el.innerHTML = `
    <div class="page-head">
      <div><a class="back" href="#/trades">← Trades</a><h1>${esc(t.business_name)}</h1>
        <p class="sub">${esc([t.trade_type, t.contact_name].filter(Boolean).join(' · '))}</p></div>
      <div class="head-actions"><a class="btn" href="#/t/${id}/edit">Edit</a></div>
    </div>
    <div class="prop-grid">
      <div class="col">
        <section class="card"><h2>Details</h2>
          <dl class="dl">
            <dt>Phone</dt><dd>${t.phone ? `<a href="tel:${esc(t.phone.replace(/\s/g, ''))}">${esc(t.phone)}</a>` : '—'}</dd>
            <dt>Email</dt><dd>${t.email ? `<a href="mailto:${esc(t.email)}">${esc(t.email)}</a>` : '—'}</dd>
            <dt>Website</dt><dd>${t.website ? `<a href="${esc(/^https?:\/\//.test(t.website) ? t.website : 'https://' + t.website)}" target="_blank" rel="noopener">${esc(t.website)}</a>` : '—'}</dd>
            <dt>Licence no.</dt><dd>${esc(t.licence_number || '—')}</dd>
            <dt>Insurance</dt><dd>${insuranceBadge(t.insurance_expiry, INSURANCE_WARNING_DAYS)}</dd>
            <dt>Hourly rate</dt><dd>${t.hourly_rate != null ? money(t.hourly_rate) : '—'}</dd>
            <dt>Status</dt><dd>${t.active ? 'Active' : '<span class="badge muted">Inactive — no access to any property</span>'}</dd>
          </dl>
        </section>
        <section class="card"><div class="card-head"><h2>People & logins</h2><button class="btn small" id="addLogin">+ Add person</button></div>
          <p class="hint">Everyone at this business. When you send a job you can choose who gets it. Send each person their personal link; they choose a PIN and log in with email + PIN. They only see properties ticked below.</p>
          ${logins.length ? logins.map((m) => ({ ...m, phone: m.phone || (m.email === (t.email || '').toLowerCase() ? t.phone : '') })).map((m) => `<div class="login-row">
            <div><b>${esc(m.full_name || m.email)}</b><div class="muted">${m.phone ? `<a href="tel:${esc(m.phone.replace(/\s/g, ''))}">${esc(m.phone)}</a>` : 'No mobile yet'}</div><div class="muted"><a href="mailto:${esc(m.email)}">${esc(m.email)}</a></div>${loginBadge(m, status[m.id])}</div>
            <div class="login-acts">
              <button class="btn small" data-editperson="${m.id}">Edit</button>
              ${ctx.isOwner && m.active ? `<button class="btn small" data-viewas="${m.id}">👁 View as</button>` : ''}
              <button class="btn small" data-link="${m.id}" ${m.active ? '' : 'disabled'}>${status[m.id]?.pin_set ? 'New link' : 'Personal link'}</button>
              ${status[m.id]?.pin_set ? `<button class="btn small ghost" data-reset="${m.id}" ${m.active ? '' : 'disabled'}>Reset PIN</button>` : ''}
              <button class="btn small ghost" data-toggle="${m.id}" data-on="${m.active}">${m.active ? 'Switch off' : 'Switch on'}</button>
              <button class="icon-btn" data-remove="${m.id}" aria-label="Remove login">🗑</button></div></div>`).join('')
            : '<p class="muted">No one yet — add a person so they can see their properties.</p>'}
        </section>
        <section class="card private"><h2>Private admin notes</h2><p class="hint">Only staff see this.</p>
          <p>${t.admin_notes ? multiline(t.admin_notes) : '<span class="muted">Nothing yet.</span>'}</p></section>
      </div>
      <div class="col">
        <section class="card" id="woCard"></section>
        <section class="card" id="accessCard"><h2>Property access</h2><div class="loading">Loading…</div></section>
        <section class="card"><h2>Recent time logged</h2>
          ${jobs.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>Property</th><th>Date</th><th class="num">Time</th><th class="num">Est. cost</th></tr></thead><tbody>
            ${jobs.map((j) => { const f = jobFigures(j); return `<tr><td>${esc(j.properties?.name || '—')}</td><td>${fmtDate(j.en_route_at || j.on_site_at)}</td>
              <td class="num">${f.status === 'Done' ? fmtDur((f.travel || 0) + (f.site || 0)) : `<span class="badge ok">${f.status}</span>`}</td><td class="num">${money(f.cost)}</td></tr>`; }).join('')}
          </tbody></table></div>` : '<p class="muted">No jobs yet.</p>'}
        </section>
        <section class="card"><h2>Recent notes</h2>
          ${notes.length ? notes.map((n) => `<article class="note small"><header><a href="#/p/${n.property_id}">${esc(n.properties?.name || 'Property')}</a><span class="muted">${timeAgo(n.created_at)}</span></header><p>${multiline(n.body)}</p></article>`).join('')
            : '<p class="muted">No notes yet.</p>'}
        </section>
      </div>
    </div>`;

  el.querySelector('#addLogin').onclick = () => openPerson(ctx, t);
  drawTradeAccess(el.querySelector('#accessCard'), ctx, t);
  jobsPanel(el.querySelector('#woCard'), ctx, { tradeId: id, title: 'Jobs', emptyText: 'No jobs sent to this trade yet.' });
  const byId = Object.fromEntries(logins.map((m) => [m.id, m]));
  el.querySelectorAll('[data-editperson]').forEach((b) => b.onclick = () => openPerson(ctx, t, byId[b.dataset.editperson]));
  el.querySelectorAll('[data-link]').forEach((b) => b.onclick = async () => { await showInviteLink(byId[b.dataset.link]); ctx.refresh(); });
  el.querySelectorAll('[data-viewas]').forEach((b) => b.onclick = async () => {
    busy(b, true, 'Switching…');
    try { await startViewAs(byId[b.dataset.viewas], ctx.me); } catch (err) { showError(err); busy(b, false); }
  });
  el.querySelectorAll('[data-reset]').forEach((b) => b.onclick = async () => {
    if (!(await confirmBox('Reset this PIN? Their current PIN stops working straight away and you get a new link to send them.', { yes: 'Reset PIN', danger: true }))) return;
    await showInviteLink(byId[b.dataset.reset], { reset: true }); ctx.refresh();
  });
  el.querySelectorAll('[data-toggle]').forEach((b) => b.onclick = async () => {
    const on = b.dataset.on !== 'true';
    try { await q(sb.from('members').update({ active: on }).eq('id', b.dataset.toggle)); toast(on ? 'Login switched on' : 'Login switched off — they lose access now'); ctx.refresh(); }
    catch (err) { showError(err); }
  });
  el.querySelectorAll('[data-remove]').forEach((b) => b.onclick = async () => {
    if (!(await confirmBox('Remove this login? They will lose access straight away.', { yes: 'Remove', danger: true }))) return;
    try { await q(sb.from('members').delete().eq('id', b.dataset.remove)); toast('Login removed'); ctx.refresh(); }
    catch (err) { showError(err); }
  });
}

// Add someone to a trade, or change their name, mobile or email.
function openPerson(ctx, trade, person = null) {
  const m = modal({ title: person ? `Edit ${person.full_name || person.email}` : `Add a person to ${trade.business_name}`, body: `
    <form id="lf">
      ${field('Name', 'full_name', person?.full_name, { required: true, placeholder: 'e.g. Pete' })}
      ${field('Mobile', 'phone', person?.phone, { type: 'tel', placeholder: 'e.g. 0400 000 000' })}
      ${field('Email', 'email', person?.email, { type: 'email', required: true, hint: person ? 'They log in with this email. If you change it, they log in with the new one and the same PIN.' : 'They also log in with this email.' })}
      ${person ? '' : '<p class="hint">Next you\'ll get their personal link to send them.</p>'}
      <div class="actions"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn primary">${person ? 'Save' : 'Add person'}</button></div>
    </form>` });
  m.el.querySelector('#lf').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target; const btn = f.querySelector('.primary'); busy(btn, true);
    const v = formValues(f);
    v.email = v.email.toLowerCase();
    try {
      if (person) {
        await q(sb.from('members').update(v).eq('id', person.id).select('id').single());
        m.close(); toast('Saved'); ctx.refresh(); return;
      }
      const member = await q(sb.from('members').insert({ ...v, role: 'trade', trade_id: trade.id }).select('*').single());
      m.close(); toast(`Added ${v.full_name || v.email}`);
      await showInviteLink(member); ctx.refresh();
    } catch (err) {
      busy(btn, false);
      if (/duplicate key/i.test(err.message)) toast('That email already has a login.', 'error'); else showError(err);
    }
  };
}

// ---------- add / edit ----------
export async function renderTradeEdit(el, ctx, id) {
  const t = id ? await q(sb.from('trades').select('*').eq('id', id).single()) : { active: true };
  el.innerHTML = `
    <div class="page-head"><h1>${id ? 'Edit trade' : 'Add trade'}</h1><a class="btn ghost" href="${id ? `#/t/${id}` : '#/trades'}">Cancel</a></div>
    <form id="f" class="card form">
      <div class="grid2">
        ${field('Business name', 'business_name', t.business_name, { required: true })}
        ${(() => {
          const custom = t.trade_type && !TRADE_TYPES.includes(t.trade_type);
          return `${field('Trade type', 'trade_type', custom ? OTHER : (t.trade_type || ''), { options: [['', 'Choose…'], ...TRADE_TYPES.map((x) => [x, x]), [OTHER, 'Other — type your own…']] })}
          <label class="field" id="otherTypeWrap" ${custom ? '' : 'hidden'}><span>Your trade type</span><input name="trade_type_other" id="f-trade_type_other" value="${esc(custom ? t.trade_type : '')}" placeholder="e.g. Glazier, Arborist, Lift technician"></label>`;
        })()}
        ${field('Contact name', 'contact_name', t.contact_name)}
        ${field('Phone', 'phone', t.phone, { type: 'tel' })}
        ${field('Business email', 'email', t.email, { type: 'email' })}
        ${field('Website', 'website', t.website)}
        ${field('Licence number', 'licence_number', t.licence_number)}
        ${field('Insurance expiry', 'insurance_expiry', t.insurance_expiry, { type: 'date', hint: `You'll get a warning ${INSURANCE_WARNING_DAYS} days before it lapses.` })}
        ${field('Hourly rate (AUD, ex GST)', 'hourly_rate', t.hourly_rate, { type: 'number', hint: 'Used to estimate job costs.' })}
      </div>
      ${field('Private admin notes', 'admin_notes', t.admin_notes, { textarea: true, rows: 4, hint: 'Never shown to trades.' })}
      ${id ? '' : `<h3>First login</h3>${field('Login email', 'login_email', '', { type: 'email', hint: "The person who will use the app. After saving you'll get their personal link to send. You can add more logins later." })}`}
      <label class="check"><input type="checkbox" name="active" ${t.active ? 'checked' : ''}> Active (untick to block all their access)</label>
      <div class="actions">
        ${id ? '<button type="button" class="btn danger ghost" id="del">Delete trade</button>' : ''}
        <button class="btn primary" type="submit">${id ? 'Save changes' : 'Add trade'}</button>
      </div>
    </form>`;

  const form = el.querySelector('#f');
  const typeSel = form.querySelector('[name=trade_type]');
  typeSel.addEventListener('change', () => {
    const other = typeSel.value === OTHER;
    form.querySelector('#otherTypeWrap').hidden = !other;
    if (other) form.querySelector('#f-trade_type_other').focus();
  });
  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = form.querySelector('[type=submit]'); busy(btn, true);
    const v = formValues(form);
    const loginEmail = v.login_email?.toLowerCase();
    delete v.login_email;
    if (v.trade_type === OTHER) v.trade_type = v.trade_type_other || null;
    delete v.trade_type_other;
    if (form.querySelector('[name=trade_type]').value === OTHER && !v.trade_type) { busy(btn, false); toast('Type the trade type, or pick one from the list.', 'error'); return; }
    v.active = form.querySelector('[name=active]').checked;
    if (v.hourly_rate != null) v.hourly_rate = Number(v.hourly_rate);
    try {
      let tid = id;
      if (id) await q(sb.from('trades').update(v).eq('id', id));
      else tid = (await q(sb.from('trades').insert(v).select('id').single())).id;
      if (loginEmail) {
        const member = await q(sb.from('members').insert({ email: loginEmail, full_name: v.contact_name, role: 'trade', trade_id: tid }).select('*').single());
        toast('Saved');
        ctx.go(`t/${tid}`);
        await showInviteLink(member);
        return;
      }
      toast('Saved');
      ctx.go(`t/${tid}`);
    } catch (err) {
      busy(btn, false);
      if (/duplicate key/i.test(err.message)) toast('That login email is already in use.', 'error'); else showError(err);
    }
  };
  el.querySelector('#del')?.addEventListener('click', async () => {
    if (!(await confirmBox(`Delete ${t.business_name}? Their logins and property access are removed. Past jobs are deleted too — consider untick "Active" instead.`, { yes: 'Delete', danger: true }))) return;
    try { await q(sb.from('trades').delete().eq('id', id)); toast('Trade deleted'); ctx.go('trades'); }
    catch (err) { showError(err); }
  });
}

// ---------- tick which properties this trade can get into ----------
async function drawTradeAccess(card, ctx, trade, state = { search: '', onlyTicked: false }) {
  const [props, access] = await Promise.all([
    q(sb.from('properties').select('id,name,address,suburb').eq('archived', false).order('name')),
    q(sb.from('access').select('*').eq('trade_id', trade.id)),
  ]);
  const by = Object.fromEntries(access.map((a) => [a.property_id, a]));
  const now = new Date();
  const liveCount = access.filter((a) => !a.expires_at || new Date(a.expires_at) > now).length;

  card.innerHTML = `<div class="card-head"><h2>Property access (${liveCount})</h2></div>
    <p class="hint">Tick the properties ${esc(trade.business_name)} can get into. Changes apply straight away. Add an end date for temporary access.${trade.active ? '' : ' <b>This trade is inactive, so they can’t see any of these right now.</b>'}</p>
    <div class="toolbar wrap">
      <input type="search" id="accSearch" placeholder="Search properties…" value="${esc(state.search)}">
      <label class="check"><input type="checkbox" id="accOnly" ${state.onlyTicked ? 'checked' : ''}> Ticked only</label>
    </div>
    <div class="access-bulk"><button class="btn small ghost" id="tickShown">Tick all shown</button><button class="btn small ghost" id="untickShown">Untick all shown</button></div>
    <div class="access-list scroll-list tall" id="accList"></div>`;

  const list = card.querySelector('#accList');
  const shown = () => {
    const words = state.search.toLowerCase().split(/\s+/).filter(Boolean);
    return props
      .filter((p) => (!state.onlyTicked || by[p.id]) && words.every((w) => `${p.name} ${p.address} ${p.suburb || ''}`.toLowerCase().includes(w)))
      .sort((a, b) => (by[b.id] ? 1 : 0) - (by[a.id] ? 1 : 0) || a.name.localeCompare(b.name));
  };
  const draw = () => {
    const rows = shown();
    if (!props.length) { list.innerHTML = '<p class="muted">No properties yet. <a href="#/properties">Add or import properties</a>.</p>'; return; }
    list.innerHTML = rows.length ? rows.map((p) => {
      const a = by[p.id];
      const expired = a?.expires_at && new Date(a.expires_at) < now;
      const d = a?.expires_at ? daysUntil(a.expires_at) : null;
      return `<div class="access-row ${a && !expired ? 'on' : ''}">
        <label class="check"><input type="checkbox" data-prop="${p.id}" ${a ? 'checked' : ''}>
          <span><b>${esc(p.name)}</b> <span class="muted">${esc([p.address, p.suburb].filter(Boolean).join(', '))}</span></span></label>
        <div class="access-exp">
          ${a ? `<label class="small-label">Until <input type="date" data-exp="${p.id}" value="${a.expires_at ? a.expires_at.slice(0, 10) : ''}"></label>` : ''}
          ${expired ? '<span class="badge danger">Expired</span>' : d != null && d <= 7 ? `<span class="badge warn">${d}d left</span>` : ''}
          <a class="small-link" href="#/p/${p.id}">Open</a>
        </div></div>`;
    }).join('') : '<p class="muted">No matches.</p>';

    list.querySelectorAll('[data-prop]').forEach((cb) => cb.onchange = async () => {
      const pid = cb.dataset.prop;
      try {
        if (cb.checked) await q(sb.from('access').insert({ trade_id: trade.id, property_id: pid, granted_by: ctx.me.email }));
        else await q(sb.from('access').delete().eq('trade_id', trade.id).eq('property_id', pid));
        toast(cb.checked ? 'Access given' : 'Access removed');
      } catch (err) { showError(err); }
      drawTradeAccess(card, ctx, trade, state);
    });
    list.querySelectorAll('[data-exp]').forEach((inp) => inp.onchange = async () => {
      const v = inp.value ? new Date(`${inp.value}T23:59:59`).toISOString() : null;
      try {
        await q(sb.from('access').update({ expires_at: v }).eq('trade_id', trade.id).eq('property_id', inp.dataset.exp));
        toast(v ? `Access ends ${fmtDate(v)}` : 'No end date');
      } catch (err) { showError(err); }
      drawTradeAccess(card, ctx, trade, state);
    });
  };
  card.querySelector('#accSearch').addEventListener('input', (e) => { state.search = e.target.value; draw(); });
  card.querySelector('#accOnly').addEventListener('change', (e) => { state.onlyTicked = e.target.checked; draw(); });
  const bulk = async (on) => {
    const rows = shown().filter((p) => (on ? !by[p.id] : by[p.id]));
    if (!rows.length) return;
    if (!(await confirmBox(`${on ? 'Give' : 'Remove'} access to ${rows.length} propert${rows.length === 1 ? 'y' : 'ies'} for ${trade.business_name}?`, { yes: on ? 'Give access' : 'Remove access', danger: !on }))) return;
    try {
      if (on) await q(sb.from('access').insert(rows.map((p) => ({ trade_id: trade.id, property_id: p.id, granted_by: ctx.me.email }))));
      else await q(sb.from('access').delete().eq('trade_id', trade.id).in('property_id', rows.map((p) => p.id)));
      toast(`${on ? 'Gave' : 'Removed'} access to ${rows.length}`);
    } catch (err) { showError(err); }
    drawTradeAccess(card, ctx, trade, state);
  };
  card.querySelector('#tickShown').onclick = () => bulk(true);
  card.querySelector('#untickShown').onclick = () => bulk(false);
  draw();
}
