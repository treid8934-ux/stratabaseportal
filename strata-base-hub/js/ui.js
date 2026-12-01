// Small shared helpers: escaping, formatting, toasts, dialogs, photos, CSV.

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Escape, then keep line breaks. */
export const multiline = (s) => esc(s).replace(/\n/g, '<br>');

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const DAY = 86400000;

export function fmtDate(d) {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
}
export function fmtTime(d) {
  if (!d) return '—';
  return new Date(d).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' });
}
export function fmtDateTime(d) {
  if (!d) return '—';
  return new Date(d).toLocaleString('en-AU', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}
export function fmtDur(ms) {
  if (ms == null || ms < 0) return '—';
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}
export function money(n) {
  if (n == null || isNaN(n)) return '—';
  return Number(n).toLocaleString('en-AU', { style: 'currency', currency: 'AUD' });
}
export function daysUntil(d) {
  if (!d) return null;
  const end = new Date(d); const now = new Date();
  return Math.ceil((end - now) / DAY);
}
export function timeAgo(d) {
  const s = (Date.now() - new Date(d)) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return fmtDate(d);
}

/** Travel time, on-site time and estimated cost for a job. */
export function jobFigures(j) {
  const t = (a) => (a ? new Date(a).getTime() : null);
  const enRoute = t(j.en_route_at), onSite = t(j.on_site_at), done = t(j.done_at);
  const travel = enRoute && onSite ? onSite - enRoute : null;
  const site = onSite && done ? done - onSite : null;
  const billable = (travel || 0) + (site || 0);
  const cost = j.hourly_rate != null && done ? (billable / 3600000) * Number(j.hourly_rate) : null;
  let status = 'Done';
  if (!done) status = onSite ? 'On site' : 'En route';
  return { travel, site, cost, status };
}

/** Insurance badge HTML for a trade. */
export function insuranceBadge(expiry, warnDays) {
  if (!expiry) return '<span class="badge muted">No insurance date</span>';
  const d = daysUntil(expiry);
  if (d < 0) return `<span class="badge danger">Insurance expired ${fmtDate(expiry)}</span>`;
  if (d <= warnDays) return `<span class="badge warn">Insurance expires in ${d} day${d === 1 ? '' : 's'}</span>`;
  return `<span class="badge ok">Insured to ${fmtDate(expiry)}</span>`;
}

export function codeDue(changedAt, months) {
  if (!changedAt) return true;
  const due = new Date(changedAt);
  due.setMonth(due.getMonth() + Number(months || 6));
  return due < new Date();
}

// ---------- toasts ----------
export function toast(msg, type = '') {
  const box = document.getElementById('toasts');
  const t = document.createElement('div');
  t.className = `toast ${type}`;
  t.textContent = msg;
  box.appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, type === 'error' ? 5000 : 2600);
}

export function errorText(e) {
  const m = e?.message || String(e);
  if (/Not allowed|row-level security|permission/i.test(m)) return "You don't have permission to do that.";
  if (/Failed to fetch|NetworkError/i.test(m)) return 'No connection. Check your signal and try again.';
  return m;
}
export const showError = (e) => toast(errorText(e), 'error');

// ---------- dialogs ----------
/** Open a dialog. `body` is trusted HTML you built with esc(). Returns { el, close }. */
export function modal({ title, body, wide = false }) {
  const wrap = document.createElement('div');
  wrap.className = 'modal-bg';
  wrap.innerHTML = `<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="modal-head"><h2>${esc(title)}</h2><button class="icon-btn" data-close aria-label="Close">✕</button></div>
      <div class="modal-body">${body}</div></div>`;
  document.body.appendChild(wrap);
  document.body.classList.add('no-scroll');
  const close = () => { wrap.remove(); if (!document.querySelector('.modal-bg')) document.body.classList.remove('no-scroll'); };
  wrap.addEventListener('click', (e) => { if (e.target === wrap || e.target.closest('[data-close]')) close(); });
  const first = wrap.querySelector('input, textarea, select');
  if (first) setTimeout(() => first.focus(), 50);
  return { el: wrap, close };
}

export function confirmBox(message, { yes = 'Yes', danger = false } = {}) {
  return new Promise((resolve) => {
    const m = modal({
      title: 'Please confirm',
      body: `<p>${esc(message)}</p><div class="actions">
        <button class="btn ghost" data-no>Cancel</button>
        <button class="btn ${danger ? 'danger' : 'primary'}" data-yes>${esc(yes)}</button></div>`,
    });
    m.el.querySelector('[data-no]').onclick = () => { m.close(); resolve(false); };
    m.el.querySelector('[data-yes]').onclick = () => { m.close(); resolve(true); };
    m.el.addEventListener('click', (e) => { if (e.target === m.el || e.target.closest('[data-close]')) resolve(false); });
  });
}

// ---------- forms ----------
/** A labelled form field. */
export function field(label, name, value = '', opts = {}) {
  const { type = 'text', textarea = false, hint = '', required = false, rows = 3, placeholder = '', options = null } = opts;
  const id = `f-${name}`;
  let input;
  if (options) {
    input = `<select id="${id}" name="${name}">${options.map(([v, l]) =>
      `<option value="${esc(v)}" ${String(v) === String(value ?? '') ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  } else if (textarea) {
    input = `<textarea id="${id}" name="${name}" rows="${rows}" placeholder="${esc(placeholder)}">${esc(value)}</textarea>`;
  } else {
    input = `<input id="${id}" name="${name}" type="${type}" value="${esc(value)}" placeholder="${esc(placeholder)}" ${required ? 'required' : ''} ${type === 'number' ? 'step="0.01" min="0"' : ''}>`;
  }
  return `<label class="field" for="${id}"><span>${esc(label)}${required ? ' *' : ''}</span>${input}${hint ? `<small>${esc(hint)}</small>` : ''}</label>`;
}

/** Form values as an object; empty strings become null. */
export function formValues(form) {
  const out = {};
  for (const [k, v] of new FormData(form).entries()) {
    if (v instanceof File) continue;
    const s = String(v).trim();
    out[k] = s === '' ? null : s;
  }
  return out;
}

export function busy(btn, on, text) {
  if (!btn) return;
  if (on) { btn.dataset.label = btn.textContent; btn.textContent = text || 'Saving…'; btn.disabled = true; }
  else { btn.textContent = btn.dataset.label || btn.textContent; btn.disabled = false; }
}

// ---------- photos ----------
/** Resize a photo to max 1600px and re-encode as JPEG (keeps uploads quick on site). */
export async function compressImage(file, max = 1600, quality = 0.8) {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise((res) => c.toBlob((b) => res(b || file), 'image/jpeg', quality));
  } catch {
    return file;
  }
}

/** Gallery of photos; clicking opens full size. urls: { path: signedUrl } */
export function gallery(items, urls, { deletable = false, label = (p) => p.caption || '' } = {}) {
  if (!items.length) return '';
  return `<div class="gallery">${items.map((p) => {
    const u = urls[p.path];
    if (!u) return '';
    return `<figure class="thumb">
      <a href="${esc(u)}" target="_blank" rel="noopener"><img src="${esc(u)}" alt="${esc(label(p) || 'Photo')}" loading="lazy"></a>
      ${label(p) ? `<figcaption>${esc(label(p))}</figcaption>` : ''}
      ${deletable ? `<button class="thumb-del" data-del-photo="${esc(p.id)}" aria-label="Delete photo">✕</button>` : ''}
    </figure>`;
  }).join('')}</div>`;
}

// ---------- CSV ----------
/** Parse CSV text (handles quotes, commas and line breaks in quotes). Returns array of row objects keyed by header. */
export function parseCSV(text) {
  const rows = []; let row = []; let cur = ''; let inQ = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQ) {
      if (c === '"' && s[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') inQ = false;
      else cur += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cur); rows.push(row); row = []; cur = '';
    } else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  const clean = rows.filter((r) => r.some((v) => v.trim() !== ''));
  if (!clean.length) return [];
  const head = clean[0].map((h) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''));
  return clean.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}

export function mapsEmbed(address) {
  return `https://maps.google.com/maps?q=${encodeURIComponent(address)}&z=16&output=embed`;
}
export function mapsDirections(address) {
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}`;
}
export function fullAddress(p) {
  return [p.address, p.suburb, p.postcode].filter(Boolean).join(', ');
}
