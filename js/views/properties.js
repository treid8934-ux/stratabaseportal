import { sb, q } from '../supabase.js';
import { esc, field, formValues, toast, showError, busy, codeDue, daysUntil, fmtDate, confirmBox } from '../ui.js';
import { ACCESS_WARNING_DAYS } from '../config.js';
import { downloadTemplate, pickImportFile } from './import.js';
import { jobsPanel } from './workorders.js';

// ---------- list (admins: all properties; trades: only theirs) ----------
export async function renderPropertyList(el, ctx) {
  const props = await q(sb.from('properties')
    .select('id,name,address,suburb,postcode,code_changed_at,archived')
    .order('name'));

  // Access rows: admins see counts per property; trades see their own expiry dates.
  const access = await q(sb.from('access').select('property_id,trade_id,expires_at'));
  const now = Date.now();
  const live = access.filter((a) => !a.expires_at || new Date(a.expires_at) > now);
  const countBy = {}; const expiryBy = {};
  for (const a of live) {
    countBy[a.property_id] = (countBy[a.property_id] || 0) + 1;
    if (a.expires_at) expiryBy[a.property_id] = a.expires_at;
  }

  // Trades: refresh the list the moment a time-limited access runs out.
  if (!ctx.isAdmin) {
    const next = live.filter((a) => a.expires_at).map((a) => new Date(a.expires_at) - now).sort((a, b) => a - b)[0];
    if (next && next < 86400000) { const t = setTimeout(ctx.refresh, next + 1000); ctx.onLeave(() => clearTimeout(t)); }
  }

  let showArchived = false;
  el.innerHTML = `
    <div class="page-head">
      <h1>${ctx.isAdmin ? 'Properties' : 'My properties'}</h1>
      ${ctx.isAdmin ? `<div class="head-actions">
        <details class="menu" id="importMenu"><summary class="btn">Import ▾</summary>
          <div class="menu-pop">
            <button type="button" id="mTpl">⬇ Download template</button>
            <button type="button" id="mUpload">⬆ Upload file</button>
            <a href="#/import">Paste or review an import</a>
          </div></details>
        <a class="btn primary" href="#/properties/new">+ Add property</a></div>` : ''}
    </div>
    <div class="toolbar wrap">
      <input type="search" id="search" placeholder="Search address, suburb or name…" autocomplete="off">
      ${ctx.isAdmin ? '<label class="check"><input type="checkbox" id="arch"> Show archived</label>' : ''}
    </div>
    <div id="list" class="prop-list"></div>`;
  if (!ctx.isAdmin) {
    // Trades: jobs to do sit at the top of their home screen.
    const wo = document.createElement('section'); wo.className = 'card'; wo.id = 'woCard';
    el.querySelector('.page-head').after(wo);
    const drawWo = () => jobsPanel(wo, ctx, { tradeId: ctx.me.trade_id, openOnly: true, title: 'Jobs to do', emptyText: 'Nothing to do right now. New jobs from the office will show up here.' });
    drawWo();
    const onWo = (e) => { if (e.detail === 'workorders') drawWo(); };
    window.addEventListener('hub:live', onWo);
    ctx.onLeave(() => window.removeEventListener('hub:live', onWo));
  }

  const list = el.querySelector('#list');
  const draw = () => {
    const words = el.querySelector('#search').value.toLowerCase().split(/\s+/).filter(Boolean);
    const rows = props.filter((p) => (showArchived || !p.archived) &&
      words.every((w) => [p.name, p.address, p.suburb, p.postcode].join(' ').toLowerCase().includes(w)));
    if (!props.length) {
      list.innerHTML = ctx.isAdmin
        ? '<div class="empty-state"><h2>No properties yet</h2><p>Add one, or import your list from a spreadsheet.</p></div>'
        : '<div class="empty-state"><h2>No properties yet</h2><p>When the office gives you access to a property it will show up here straight away.</p></div>';
      return;
    }
    if (!rows.length) { list.innerHTML = '<div class="empty-state small">No matches.</div>'; return; }
    list.innerHTML = rows.map((p) => {
      const badges = [];
      if (ctx.isAdmin) {
        if (p.archived) badges.push('<span class="badge muted">Archived</span>');
        if (codeDue(p.code_changed_at, ctx.settings.code_reminder_months)) badges.push('<span class="badge warn">Code change due</span>');
        badges.push(`<span class="badge muted">${countBy[p.id] || 0} trade${countBy[p.id] === 1 ? '' : 's'}</span>`);
      } else if (expiryBy[p.id]) {
        const d = daysUntil(expiryBy[p.id]);
        badges.push(`<span class="badge ${d <= ACCESS_WARNING_DAYS ? 'warn' : 'muted'}">Access until ${fmtDate(expiryBy[p.id])}</span>`);
      }
      return `<a class="prop-row" href="#/p/${p.id}">
        <div><div class="prop-name">${esc(p.name)}</div><div class="prop-addr">${esc([p.address, p.suburb, p.postcode].filter(Boolean).join(', '))}</div></div>
        <div class="prop-badges">${badges.join('')}</div></a>`;
    }).join('');
  };
  el.querySelector('#search').addEventListener('input', draw);
  const menu = el.querySelector('#importMenu');
  if (menu) {
    el.querySelector('#mTpl').onclick = () => { menu.open = false; downloadTemplate(); };
    el.querySelector('#mUpload').onclick = () => { menu.open = false; pickImportFile(ctx); };
    const close = (e) => { if (!menu.contains(e.target)) menu.open = false; };
    document.addEventListener('click', close);
    ctx.onLeave(() => document.removeEventListener('click', close));
  }
  el.querySelector('#arch')?.addEventListener('change', (e) => { showArchived = e.target.checked; draw(); });
  draw();
}

// ---------- add / edit (admins) ----------
export async function renderPropertyEdit(el, ctx, id) {
  const p = id ? await q(sb.from('properties').select('*').eq('id', id).single()) : {};
  el.innerHTML = `
    <div class="page-head"><h1>${id ? 'Edit property' : 'Add property'}</h1>
      <a class="btn ghost" href="${id ? `#/p/${id}` : '#/properties'}">Cancel</a></div>
    <form id="f" class="card form">
      <h3>Property</h3>
      <div class="grid2">
        ${field('Name', 'name', p.name, { required: true, hint: 'e.g. "Harbour View" or the plan number' })}
        ${field('Street address', 'address', p.address, { required: true })}
        ${field('Suburb', 'suburb', p.suburb)}
        ${field('Postcode', 'postcode', p.postcode)}
      </div>
      <h3>Key safe</h3>
      ${field('Key safe location', 'key_safe_location', p.key_safe_location, { textarea: true, rows: 2, placeholder: 'e.g. Left of the bin room door, behind the downpipe' })}
      ${id ? '<p class="hint">To change the code, open the property and tap <b>Change code</b>. Every change is logged.</p>'
           : field('Key safe code / PIN', 'key_safe_code', '', { hint: 'Stored separately and only shown when someone taps Reveal.' })}
      <h3>Strata manager</h3>
      <div class="grid3">
        ${field('Name', 'strata_manager_name', p.strata_manager_name)}
        ${field('Phone', 'strata_manager_phone', p.strata_manager_phone, { type: 'tel' })}
        ${field('Email', 'strata_manager_email', p.strata_manager_email, { type: 'email' })}
      </div>
      <h3>Site information</h3>
      ${field('Emergency and crucial info', 'emergency_info', p.emergency_info, { textarea: true, placeholder: 'Water shut-off, power board, gas meter, alarm…' })}
      ${field('Site rules', 'site_rules', p.site_rules, { textarea: true, placeholder: 'Parking, quiet hours, lift bookings…' })}
      ${field('General notes', 'general_notes', p.general_notes, { textarea: true, placeholder: 'Committee chair contact, bin night, who looks after what…' })}
      ${field('Past issues / history', 'history', p.history, { textarea: true, rows: 4 })}
      ${id ? `<label class="check"><input type="checkbox" name="archived" ${p.archived ? 'checked' : ''}> Archived (hidden from trades)</label>` : ''}
      <div class="actions">
        ${id ? '<button type="button" class="btn danger ghost" id="del">Delete property</button>' : ''}
        <button class="btn primary" type="submit">${id ? 'Save changes' : 'Add property'}</button>
      </div>
    </form>`;

  const form = el.querySelector('#f');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = form.querySelector('[type=submit]');
    const v = formValues(form);
    const code = v.key_safe_code; delete v.key_safe_code;
    v.archived = !!form.querySelector('[name=archived]')?.checked;
    busy(btn, true);
    try {
      let pid = id;
      if (id) await q(sb.from('properties').update(v).eq('id', id));
      else pid = (await q(sb.from('properties').insert(v).select('id').single())).id;
      if (code) await q(sb.rpc('set_code', { p_property: pid, p_code: code }));
      toast('Saved');
      ctx.go(`p/${pid}`);
    } catch (err) { showError(err); busy(btn, false); }
  };

  el.querySelector('#del')?.addEventListener('click', async () => {
    if (!(await confirmBox(`Delete ${p.name}? This removes its notes, photos records, jobs and access. Consider archiving instead.`, { yes: 'Delete', danger: true }))) return;
    try {
      await q(sb.from('properties').delete().eq('id', id));
      toast('Property deleted');
      ctx.go('properties');
    } catch (err) { showError(err); }
  });
}
