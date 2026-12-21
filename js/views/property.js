import { sb, q, signedUrls, uploadPhoto, removePhotos } from '../supabase.js';
import {
  esc, multiline, toast, showError, busy, modal, confirmBox, gallery, fmtDate, fmtDateTime, fmtTime,
  fmtDur, money, jobFigures, codeDue, daysUntil, timeAgo, mapsEmbed, mapsDirections, fullAddress,
} from '../ui.js';
import { ACCESS_WARNING_DAYS } from '../config.js';
import { jobsPanel } from './workorders.js';

// The property "file note": everything a trade needs on site.
export async function renderProperty(el, ctx, { id }) {
  const p = await q(sb.from('properties').select('*').eq('id', id).maybeSingle());
  if (!p) {
    el.innerHTML = `<div class="empty-state"><h2>No access</h2><p>You don't have access to this property any more. Contact the office if you need it.</p><a class="btn" href="#/">Back to my properties</a></div>`;
    return;
  }

  const [photos, notes] = await Promise.all([
    q(sb.from('property_photos').select('*').eq('property_id', id).order('created_at')),
    q(sb.from('job_notes').select('*, job_note_photos(*)').eq('property_id', id).order('created_at', { ascending: false }).limit(50)),
  ]);
  const notePhotos = notes.flatMap((n) => n.job_note_photos || []);
  const [pUrls, nUrls] = await Promise.all([
    signedUrls('property-photos', photos.map((x) => x.path)),
    signedUrls('job-photos', notePhotos.map((x) => x.path)),
  ]);
  const addr = fullAddress(p);
  const due = codeDue(p.code_changed_at, ctx.settings.code_reminder_months);

  el.innerHTML = `
    <div class="page-head">
      <div><a class="back" href="#/${ctx.isAdmin ? 'properties' : ''}">← ${ctx.isAdmin ? 'Properties' : 'My properties'}</a>
        <h1>${esc(p.name)}</h1><p class="sub">${esc(addr)}</p></div>
      ${ctx.isAdmin ? `<div class="head-actions"><a class="btn" href="#/p/${p.id}/edit">Edit details</a></div>` : ''}
    </div>

    <section class="card" id="woCard"></section>
    ${ctx.isAdmin ? '' : `<section class="card job-card" id="jobCard"></section>`}

    <div class="prop-grid">
      <div class="col">
        <section class="card keysafe">
          <h2>Key safe</h2>
          <p class="ks-loc">${p.key_safe_location ? multiline(p.key_safe_location) : '<span class="muted">No location recorded.</span>'}</p>
          <div class="code-box">
            <span class="code" id="code" aria-live="polite">••••</span>
            <button class="btn primary" id="reveal">Reveal code</button>
          </div>
          <p class="hint">Each reveal is recorded.</p>
          ${ctx.isAdmin ? `<div class="ks-admin">
              <span class="${due ? 'badge warn' : 'badge muted'}">Code last changed ${p.code_changed_at ? fmtDate(p.code_changed_at) : 'never'}${due ? ' — change due' : ''}</span>
              <button class="btn small" id="changeCode">Change code</button></div>` : ''}
          <div id="ksPhotos">${gallery(photos, pUrls, { deletable: ctx.isAdmin })}</div>
          ${ctx.isAdmin ? `<label class="btn small upload">+ Add key safe photos<input type="file" accept="image/*" multiple id="addKsPhoto" hidden></label>` : ''}
        </section>

        ${p.emergency_info ? `<section class="card emergency"><h2>Emergency and crucial info</h2><p>${multiline(p.emergency_info)}</p></section>` : ''}

        <section class="card map-card">
          <iframe title="Map of ${esc(p.name)}" src="${esc(mapsEmbed(addr))}" loading="lazy" referrerpolicy="no-referrer-when-downgrade"></iframe>
          <a class="btn block" href="${esc(mapsDirections(addr))}" target="_blank" rel="noopener">Directions in Google Maps</a>
        </section>
      </div>

      <div class="col">
        ${(p.strata_manager_name || p.strata_manager_phone || p.strata_manager_email) ? `
        <section class="card"><h2>Strata manager</h2>
          <p><b>${esc(p.strata_manager_name || '')}</b></p>
          ${p.strata_manager_phone ? `<p><a href="tel:${esc(p.strata_manager_phone.replace(/\s/g, ''))}">${esc(p.strata_manager_phone)}</a></p>` : ''}
          ${p.strata_manager_email ? `<p><a href="mailto:${esc(p.strata_manager_email)}">${esc(p.strata_manager_email)}</a></p>` : ''}
        </section>` : ''}
        ${p.site_rules ? `<section class="card"><h2>Site rules</h2><p>${multiline(p.site_rules)}</p></section>` : ''}
        ${p.general_notes ? `<section class="card"><h2>General notes</h2><p>${multiline(p.general_notes)}</p></section>` : ''}
        ${p.history ? `<section class="card"><h2>Past issues</h2><p>${multiline(p.history)}</p></section>` : ''}
      </div>
    </div>

    ${ctx.isAdmin ? '<section class="card" id="accessCard"><h2>Trade access</h2><div class="loading">Loading…</div></section>' : ''}
    ${ctx.isAdmin ? '<section class="card" id="jobsCard"><h2>Jobs at this property</h2><div class="loading">Loading…</div></section>' : ''}

    <section class="card" id="notesCard">
      <div class="card-head"><h2>Job notes</h2><button class="btn primary small" id="addNote">+ Add note</button></div>
      <div id="notes">${notesHtml(notes, nUrls, ctx)}</div>
    </section>`;

  // --- reveal code (logged) ---
  let hideTimer;
  el.querySelector('#reveal').onclick = async (e) => {
    const btn = e.currentTarget; const codeEl = el.querySelector('#code');
    if (codeEl.dataset.shown) { codeEl.textContent = '••••'; delete codeEl.dataset.shown; btn.textContent = 'Reveal code'; return; }
    busy(btn, true, 'Revealing…');
    try {
      const code = await q(sb.rpc('reveal_code', { p_property: id }));
      codeEl.textContent = code || 'No code set';
      codeEl.dataset.shown = '1';
      busy(btn, false); btn.textContent = 'Hide';
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => { codeEl.textContent = '••••'; delete codeEl.dataset.shown; btn.textContent = 'Reveal code'; }, 60000);
    } catch (err) { busy(btn, false); showError(err); }
  };
  ctx.onLeave(() => clearTimeout(hideTimer));

  // --- admin: change code ---
  el.querySelector('#changeCode')?.addEventListener('click', () => {
    const m = modal({ title: 'Change key safe code', body: `
      <form id="cc"><label class="field"><span>New code / PIN</span><input name="code" required autocomplete="off"></label>
      <p class="hint">Trades with access will see the new code next time they tap Reveal.</p>
      <div class="actions"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn primary">Save code</button></div></form>` });
    m.el.querySelector('#cc').onsubmit = async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector('.primary'); busy(btn, true);
      try { await q(sb.rpc('set_code', { p_property: id, p_code: e.target.code.value })); m.close(); toast('Code updated'); ctx.refresh(); }
      catch (err) { busy(btn, false); showError(err); }
    };
  });

  // --- admin: key safe photos ---
  el.querySelector('#addKsPhoto')?.addEventListener('change', async (e) => {
    const files = [...e.target.files]; if (!files.length) return;
    toast(`Uploading ${files.length} photo${files.length > 1 ? 's' : ''}…`);
    try {
      for (const f of files) {
        const path = await uploadPhoto('property-photos', id, f);
        await q(sb.from('property_photos').insert({ property_id: id, path }));
      }
      toast('Photos added'); ctx.refresh();
    } catch (err) { showError(err); }
  });
  el.querySelector('#ksPhotos').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-del-photo]'); if (!b) return;
    e.preventDefault();
    if (!(await confirmBox('Delete this photo?', { yes: 'Delete', danger: true }))) return;
    const ph = photos.find((x) => x.id === b.dataset.delPhoto);
    try { await q(sb.from('property_photos').delete().eq('id', ph.id)); await removePhotos('property-photos', [ph.path]); ctx.refresh(); }
    catch (err) { showError(err); }
  });

  // --- notes ---
  el.querySelector('#addNote').onclick = () => openNoteForm(ctx, id);
  el.querySelector('#notes').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-del-note]'); if (!b) return;
    if (!(await confirmBox('Delete this note and its photos?', { yes: 'Delete', danger: true }))) return;
    const n = notes.find((x) => x.id === b.dataset.delNote);
    try {
      await q(sb.from('job_notes').delete().eq('id', n.id));
      await removePhotos('job-photos', (n.job_note_photos || []).map((x) => x.path));
      toast('Note deleted'); ctx.refresh();
    } catch (err) { showError(err); }
  });

  // --- job requests at this property ---
  const drawWo = () => jobsPanel(el.querySelector('#woCard'), ctx, { propertyId: id, title: ctx.isAdmin ? 'Jobs at this property' : 'Your jobs here', emptyText: ctx.isAdmin ? 'No jobs sent for this property yet.' : 'No jobs for you here right now.' });
  drawWo();
  const onWo = (e) => { if (e.detail === 'workorders') drawWo(); };
  window.addEventListener('hub:live', onWo);
  ctx.onLeave(() => window.removeEventListener('hub:live', onWo));

  // --- trade: en route / on site / done ---
  if (!ctx.isAdmin) {
    visitCard(el.querySelector('#jobCard'), ctx, {
      propertyId: id,
      intro: 'Visit not linked to a job?',
      onFinished: () => { toast('Visit logged — thanks! Add a note about what you did.'); openNoteForm(ctx, id); },
    });
  }

  // --- admin: access + jobs ---
  if (ctx.isAdmin) {
    drawAccess(el.querySelector('#accessCard'), ctx, id);
    drawPropertyJobs(el.querySelector('#jobsCard'), id);
    const onLive = (e) => { if (e.detail === 'jobs') drawPropertyJobs(el.querySelector('#jobsCard'), id); };
    window.addEventListener('hub:live', onLive);
    ctx.onLeave(() => window.removeEventListener('hub:live', onLive));
  }
}

function notesHtml(notes, urls, ctx) {
  if (!notes.length) return '<p class="muted">No notes yet. Add one after a visit so the next person knows what was done.</p>';
  return notes.map((n) => {
    const ph = n.job_note_photos || [];
    const before = ph.filter((x) => x.kind === 'before'), after = ph.filter((x) => x.kind === 'after');
    return `<article class="note">
      <header><b>${esc(n.author_name || n.author_email || 'Unknown')}</b><span class="muted" title="${esc(fmtDateTime(n.created_at))}">${esc(timeAgo(n.created_at))}</span>
        ${ctx.isAdmin ? `<button class="icon-btn" data-del-note="${n.id}" aria-label="Delete note">🗑</button>` : ''}</header>
      <p>${multiline(n.body)}</p>
      ${before.length ? `<div class="ph-label">Before</div>${gallery(before, urls, { label: () => '' })}` : ''}
      ${after.length ? `<div class="ph-label">After</div>${gallery(after, urls, { label: () => '' })}` : ''}
    </article>`;
  }).join('');
}

function openNoteForm(ctx, propertyId) {
  const m = modal({ title: 'Add a job note', body: `
    <form id="nf">
      <label class="field"><span>What was done / found</span><textarea name="body" rows="5" required placeholder="e.g. Replaced kitchen mixer in unit 4. Shut-off valve is stiff — recommend replacing."></textarea></label>
      <div class="grid2">
        <label class="field"><span>Before photos</span><input type="file" name="before" accept="image/*" multiple></label>
        <label class="field"><span>After photos</span><input type="file" name="after" accept="image/*" multiple></label>
      </div>
      <div class="actions"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn primary">Save note</button></div>
    </form>` });
  m.el.querySelector('#nf').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target; const btn = f.querySelector('.primary');
    busy(btn, true);
    try {
      const note = await q(sb.from('job_notes').insert({ property_id: propertyId, body: f.body.value.trim() }).select('id').single());
      for (const kind of ['before', 'after']) {
        for (const file of f[kind].files) {
          btn.textContent = 'Uploading photos…';
          const path = await uploadPhoto('job-photos', `${propertyId}/${note.id}`, file);
          await q(sb.from('job_note_photos').insert({ note_id: note.id, property_id: propertyId, kind, path }));
        }
      }
      m.close(); toast('Note saved'); ctx.refresh();
    } catch (err) { busy(btn, false); showError(err); }
  };
}

/**
 * The Heading there → On site → Finished tracker. Used on property pages
 * (general visits) and on each job (visits logged against that job).
 * onFinished(visit) runs after "Finished".
 */
export async function visitCard(card, ctx, { propertyId = null, workOrderId = null, intro = '', onStarted = null, onFinished = null }) {
  if (!card) return;
  let query = sb.from('jobs').select('*').is('done_at', null).order('created_at', { ascending: false }).limit(1);
  if (!ctx.isAdmin) query = query.eq('trade_id', ctx.me.trade_id);
  query = workOrderId ? query.eq('work_order_id', workOrderId) : query.eq('property_id', propertyId).is('work_order_id', null);
  let visit = null;
  try { visit = await q(query.maybeSingle()); } catch {}
  let tick = null;
  const draw = () => {
    clearInterval(tick);
    let html;
    if (!visit) {
      html = `<div class="job-state"><b>${intro || 'Starting work here?'}</b><span class="muted">Tap when you head off, when you arrive and when you finish.</span></div>
        <div class="job-btns"><button class="btn" data-s="en_route">🚐 Heading there</button><button class="btn primary" data-s="on_site">📍 I'm on site</button></div>`;
    } else if (!visit.on_site_at) {
      html = `<div class="job-state"><b>🚐 On the way</b><span class="muted">Left at ${fmtTime(visit.en_route_at)} · <span data-el></span></span></div>
        <div class="job-btns"><button class="btn primary" data-s="on_site">📍 I've arrived</button><button class="btn ghost small" data-s="cancel">Cancel</button></div>`;
    } else {
      html = `<div class="job-state"><b class="live-dot">On site</b><span class="muted">Arrived ${fmtTime(visit.on_site_at)}${visit.en_route_at ? ` · travel ${fmtDur(new Date(visit.on_site_at) - new Date(visit.en_route_at))}` : ''} · <span data-el></span> on site</span></div>
        <div class="job-btns"><button class="btn primary" data-s="done">✅ Finished</button></div>`;
    }
    card.innerHTML = html;
    const el = card.querySelector('[data-el]');
    if (el) {
      const from = new Date(visit.on_site_at || visit.en_route_at);
      const upd = () => { el.textContent = fmtDur(Date.now() - from); };
      upd(); tick = setInterval(upd, 30000);
    }
    card.querySelectorAll('[data-s]').forEach((b) => { b.onclick = step(b.dataset.s); });
  };
  const step = (s) => async (e) => {
    const btn = e.currentTarget; busy(btn, true, '…');
    try {
      // Admins run a job's timer on the trade's behalf.
      const v = ctx.isAdmin && workOrderId
        ? await q(sb.rpc('admin_visit_step', { p_work_order: workOrderId, p_step: s }))
        : await q(sb.rpc('job_step', { p_property: propertyId, p_step: s, p_work_order: workOrderId }));
      visit = s === 'done' || s === 'cancel' ? null : v;
      draw();
      if ((s === 'en_route' || s === 'on_site') && onStarted) onStarted();
      if (s === 'done' && onFinished) onFinished(v);
    } catch (err) { busy(btn, false); showError(err); }
  };
  ctx.onLeave(() => clearInterval(tick));
  draw();
}

async function drawAccess(card, ctx, propertyId) {
  const [trades, access] = await Promise.all([
    q(sb.from('trades').select('id,business_name,trade_type,active').order('business_name')),
    q(sb.from('access').select('*').eq('property_id', propertyId)),
  ]);
  const by = Object.fromEntries(access.map((a) => [a.trade_id, a]));
  const active = trades.filter((t) => t.active || by[t.id]);
  card.innerHTML = `<h2>Trade access</h2>
    <p class="hint">Tick a trade to give access. Changes apply straight away. Add an end date for temporary access.</p>
    ${active.length ? `<div class="access-list">${active.map((t) => {
      const a = by[t.id];
      const expired = a?.expires_at && new Date(a.expires_at) < new Date();
      const d = a?.expires_at ? daysUntil(a.expires_at) : null;
      return `<div class="access-row ${a && !expired ? 'on' : ''}">
        <label class="check"><input type="checkbox" data-trade="${t.id}" ${a ? 'checked' : ''}>
          <span><b>${esc(t.business_name)}</b> <span class="muted">${esc(t.trade_type || '')}</span></span></label>
        <div class="access-exp">
          ${a ? `<label class="small-label">Until <input type="date" data-exp="${t.id}" value="${a.expires_at ? a.expires_at.slice(0, 10) : ''}"></label>` : ''}
          ${expired ? '<span class="badge danger">Expired</span>' : d != null && d <= ACCESS_WARNING_DAYS ? `<span class="badge warn">${d}d left</span>` : ''}
        </div></div>`;
    }).join('')}</div>` : '<p class="muted">No trades yet. <a href="#/trades/new">Add a trade</a>.</p>'}`;

  card.querySelectorAll('[data-trade]').forEach((cb) => {
    cb.onchange = async () => {
      const tid = cb.dataset.trade;
      try {
        if (cb.checked) await q(sb.from('access').insert({ trade_id: tid, property_id: propertyId, granted_by: ctx.me.email }));
        else await q(sb.from('access').delete().eq('trade_id', tid).eq('property_id', propertyId));
        toast(cb.checked ? 'Access given' : 'Access removed');
      } catch (err) { showError(err); }
      drawAccess(card, ctx, propertyId);
    };
  });
  card.querySelectorAll('[data-exp]').forEach((inp) => {
    inp.onchange = async () => {
      // End of the chosen day, local time.
      const v = inp.value ? new Date(`${inp.value}T23:59:59`).toISOString() : null;
      try {
        await q(sb.from('access').update({ expires_at: v }).eq('trade_id', inp.dataset.exp).eq('property_id', propertyId));
        toast(v ? `Access ends ${fmtDate(v)}` : 'No end date');
      } catch (err) { showError(err); }
      drawAccess(card, ctx, propertyId);
    };
  });
}

async function drawPropertyJobs(card, propertyId) {
  if (!card) return;
  const jobs = await q(sb.from('jobs').select('*, trades(business_name)').eq('property_id', propertyId).order('created_at', { ascending: false }).limit(20));
  card.innerHTML = `<h2>Jobs at this property</h2>${jobs.length ? `<div class="table-wrap"><table class="tbl">
    <thead><tr><th>Trade</th><th>Date</th><th>Status</th><th class="num">Travel</th><th class="num">On site</th><th class="num">Est. cost</th></tr></thead>
    <tbody>${jobs.map((j) => { const f = jobFigures(j); return `<tr>
      <td>${esc(j.trades?.business_name || '—')}</td><td>${fmtDate(j.en_route_at || j.on_site_at || j.created_at)}</td>
      <td><span class="badge ${f.status === 'Done' ? 'muted' : 'ok'}">${f.status}</span></td>
      <td class="num">${fmtDur(f.travel)}</td><td class="num">${fmtDur(f.site)}</td><td class="num">${money(f.cost)}</td></tr>`; }).join('')}</tbody></table></div>`
    : '<p class="muted">No jobs completed yet.</p>'}`;
}
