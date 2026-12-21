import { sb, q } from './supabase.js';
import { esc, showError } from './ui.js';
import { BUSINESS_NAME, APP_NAME, SUPABASE_URL } from './config.js';
import { renderLogin, renderSetup } from './views/login.js';
import { renderPropertyList, renderPropertyEdit } from './views/properties.js';
import { renderProperty } from './views/property.js';
import { renderImport } from './views/import.js';
import { renderTradeList, renderTradeProfile, renderTradeEdit } from './views/trades.js';
import { renderDashboard, renderJobs, renderAudit, renderTeam, renderAccounts } from './views/admin.js';
import { viewingAs, backToMyAccount } from './viewas.js';
import { renderWorkOrders, renderWorkOrder } from './views/workorders.js';
import { renderTimesheet } from './views/timesheet.js';
import { initNotifications, mountBell, mountPrompt, stopOnSignOut } from './notifications.js';

const app = document.getElementById('app');
let ctx = null;          // { user, me, isAdmin, isOwner, settings }
let starting = false;
let cleanup = [];        // run when leaving a view (e.g. stop live updates)
let realtime = null;

// ---------- routes ----------
// Each route: [pattern, view function, nav key]. ":id" captures a value.
const ADMIN_ROUTES = [
  ['', renderDashboard, 'dash'],
  ['properties', renderPropertyList, 'props'],
  ['properties/new', (el, c) => renderPropertyEdit(el, c, null), 'props'],
  ['import', renderImport, 'props'],
  ['p/:id', renderProperty, 'props'],
  ['p/:id/edit', (el, c, p) => renderPropertyEdit(el, c, p.id), 'props'],
  ['trades', renderTradeList, 'trades'],
  ['trades/new', (el, c) => renderTradeEdit(el, c, null), 'trades'],
  ['t/:id', renderTradeProfile, 'trades'],
  ['t/:id/edit', (el, c, p) => renderTradeEdit(el, c, p.id), 'trades'],
  ['jobs', renderWorkOrders, 'jobs'],
  ['w/:id', renderWorkOrder, 'jobs'],
  ['timelog', (el, c) => renderWorkOrders(el, c, { tab: 'time' }), 'jobs'],
  ['timesheet', renderTimesheet, 'sheet'],
  ['audit', renderAudit, 'audit'],
  ['team', renderTeam, 'team'],
  ['accounts', renderAccounts, 'accounts'],
];
const TRADE_ROUTES = [
  ['', renderPropertyList, 'props'],
  ['p/:id', renderProperty, 'props'],
  ['jobs', renderWorkOrders, 'jobs'],
  ['w/:id', renderWorkOrder, 'jobs'],
  ['timelog', (el, c) => renderWorkOrders(el, c, { tab: 'time' }), 'jobs'],
];

const ADMIN_NAV = [
  ['dash', '', 'Dashboard'], ['props', 'properties', 'Properties'], ['trades', 'trades', 'Trades'],
  ['jobs', 'jobs', 'Jobs'], ['sheet', 'timesheet', 'My timesheet'], ['audit', 'audit', 'Audit log'], ['team', 'team', 'Team'],
];
const TRADE_NAV = [['props', '', 'My properties'], ['jobs', 'jobs', 'Jobs']];

function match(pattern, path) {
  const a = pattern.split('/').filter(Boolean), b = path.split('/').filter(Boolean);
  if (a.length !== b.length) return null;
  const params = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith(':')) params[a[i].slice(1)] = decodeURIComponent(b[i]);
    else if (a[i] !== b[i]) return null;
  }
  return params;
}

export function go(path) { location.hash = '#/' + path.replace(/^\//, ''); }

async function route() {
  if (!ctx) return;
  const hash = location.hash;
  if (/access_token|error_description/.test(hash)) return; // login link still being processed
  const path = hash.replace(/^#\/?/, '').split('?')[0];
  cleanup.forEach((fn) => { try { fn(); } catch {} });
  cleanup = [];

  const routes = ctx.isAdmin ? ADMIN_ROUTES : TRADE_ROUTES;
  let found = null;
  for (const [pattern, view, nav] of routes) {
    const params = match(pattern, path);
    if (params) { found = { view, nav, params }; break; }
  }
  const main = document.getElementById('main');
  if (!found) { main.innerHTML = '<div class="empty-state"><h2>Page not found</h2><a href="#/">Go home</a></div>'; return; }

  document.querySelectorAll('.nav a').forEach((a) => a.classList.toggle('active', a.dataset.nav === found.nav));
  main.innerHTML = '<div class="loading">Loading…</div>';
  window.scrollTo(0, 0);
  try {
    await found.view(main, { ...ctx, onLeave: (fn) => cleanup.push(fn), refresh: route }, found.params);
  } catch (e) {
    console.error(e);
    main.innerHTML = `<div class="empty-state"><h2>Something went wrong</h2><p>${esc(e.message || e)}</p><button class="btn" onclick="location.reload()">Try again</button></div>`;
  }
}

// ---------- shell ----------
function renderShell() {
  const nav = ctx.isAdmin ? [...ADMIN_NAV, ...(ctx.isOwner ? [['accounts', 'accounts', 'Accounts']] : [])] : TRADE_NAV;
  const va = viewingAs();
  const roleLabel = { owner: 'Main admin', staff: 'Staff', trade: 'Trade' }[ctx.me.role];
  app.innerHTML = `
    ${va ? `<div class="viewas-bar" role="status"><span>👁 You're viewing as <b>${esc(ctx.me.full_name || ctx.me.email)}</b> (${roleLabel}). Anything you do is recorded as "${esc(ctx.me.full_name || ctx.me.email)} (by ${esc(va.admin_name)})".</span>
      <button class="btn small" id="backToMe">Back to my account</button></div>` : ''}
    <header class="topbar">
      <a class="brand" href="#/"><img src="/icons/favicon.svg" alt=""><span><b>${esc(BUSINESS_NAME)}</b> ${esc(APP_NAME)}</span></a>
      <div class="who"><span class="who-name">${esc(ctx.me.full_name || ctx.me.email)}</span><span class="badge muted">${roleLabel}</span>
        ${va ? '' : '<button class="btn ghost small bell" id="bell"></button><button class="btn ghost small" id="signOut">Sign out</button>'}</div>
    </header>
    <div class="layout ${ctx.isAdmin ? 'admin' : 'trade'}">
      <nav class="nav">${nav.map(([key, path, label]) => `<a href="#/${path}" data-nav="${key}">${esc(label)}</a>`).join('')}</nav>
      <div class="main-col"><main id="main"></main></div>
    </div>`;
  document.getElementById('signOut')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    await stopOnSignOut();
    // "local" = only this device; their other devices stay logged in.
    await sb.auth.signOut({ scope: 'local' }); location.hash = ''; location.reload();
  });
  if (!va) { mountBell(document.getElementById('bell'), ctx); mountPrompt(document.getElementById('main'), ctx); }
  document.getElementById('backToMe')?.addEventListener('click', (e) => { e.target.disabled = true; e.target.textContent = 'Switching…'; backToMyAccount(); });
}

function notMember(email) {
  app.innerHTML = `<div class="login-wrap"><div class="card login-card">
    <h1>Not set up yet</h1>
    <p><b>${esc(email)}</b> isn't on the ${esc(BUSINESS_NAME)} list, or has been switched off.</p>
    <p>Ask the ${esc(BUSINESS_NAME)} office if you think this is a mistake.</p>
    <button class="btn" id="out">Log out</button></div></div>`;
  document.getElementById('out').onclick = async () => {
    if (viewingAs()) return backToMyAccount();
    await sb.auth.signOut({ scope: 'local' }); location.reload();
  };
}

// ---------- live updates ----------
function startRealtime() {
  if (realtime) sb.removeChannel(realtime);
  const ch = sb.channel('hub');
  if (ctx.isAdmin) {
    ch.on('postgres_changes', { event: '*', schema: 'public', table: 'jobs' }, () => onLive('jobs'));
    ch.on('postgres_changes', { event: '*', schema: 'public', table: 'access' }, () => onLive('access'));
    ch.on('postgres_changes', { event: '*', schema: 'public', table: 'work_orders' }, () => onLive('workorders'));
  } else if (ctx.me.trade_id) {
    ch.on('postgres_changes', { event: '*', schema: 'public', table: 'work_orders', filter: `trade_id=eq.${ctx.me.trade_id}` }, () => onLive('workorders'));
    // Access given or removed → the trade's list updates instantly.
    ch.on('postgres_changes', { event: '*', schema: 'public', table: 'access', filter: `trade_id=eq.${ctx.me.trade_id}` }, () => onLive('access'));
  }
  ch.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'job_notes' }, () => onLive('notes'));
  realtime = ch.subscribe();
}

let liveTimer = null;
function onLive(kind) {
  // Views can listen for this to refresh themselves.
  window.dispatchEvent(new CustomEvent('hub:live', { detail: kind }));
  if (!ctx.isAdmin && kind === 'access') {
    clearTimeout(liveTimer);
    liveTimer = setTimeout(route, 300);
  }
}

// ---------- start-up ----------
async function start(session) {
  if (starting || ctx) return;
  starting = true;
  try {
    const user = session.user;
    const email = (user.email || '').toLowerCase();
    const me = await q(sb.from('members').select('*').eq('email', email).eq('active', true).maybeSingle());
    if (!me) { notMember(email); return; }
    const settings = await q(sb.from('app_settings').select('*').eq('id', 1).maybeSingle()) || { code_reminder_months: 6 };
    ctx = { user, me, isAdmin: me.role !== 'trade', isOwner: me.role === 'owner', settings, go };
    if (/access_token/.test(location.hash)) history.replaceState(null, '', location.pathname + '#/');
    renderShell();
    startRealtime();
    initNotifications();
    window.addEventListener('hashchange', route);
    route();
  } catch (e) {
    showError(e);
    app.innerHTML = `<div class="login-wrap"><div class="card login-card"><h1>Can't connect</h1><p>${esc(e.message || e)}</p><button class="btn" onclick="location.reload()">Try again</button></div></div>`;
  } finally {
    starting = false;
  }
}

async function boot() {
  if (SUPABASE_URL.includes('YOUR-PROJECT')) {
    app.innerHTML = `<div class="login-wrap"><div class="card login-card"><h1>Almost there</h1><p>Add your Supabase URL and key to <code>js/config.js</code> (see README step 3).</p></div></div>`;
    return;
  }
  // Personal link: "#/setup?t=..." → choose a PIN (works even if someone is logged in on this device).
  const setup = location.hash.match(/^#\/setup\?t=([a-f0-9]+)/i);
  if (setup) { renderSetup(app, setup[1]); return; }

  sb.auth.onAuthStateChange((event, session) => {
    if (session && !ctx && (event === 'SIGNED_IN' || event === 'INITIAL_SESSION')) start(session);
    if (event === 'SIGNED_OUT') { ctx = null; renderLogin(app); }
  });
  const { data: { session } } = await sb.auth.getSession();
  if (session) start(session);
  else renderLogin(app);
}

// Keep drop-down menus on screen (flip to the left edge when they'd overflow).
document.addEventListener('toggle', (e) => {
  const d = e.target;
  if (!d.classList?.contains('menu') || !d.open) return;
  const pop = d.querySelector('.menu-pop'); if (!pop) return;
  pop.style.left = '0'; pop.style.right = 'auto';
  if (pop.getBoundingClientRect().right > window.innerWidth - 8) { pop.style.left = 'auto'; pop.style.right = '0'; }
}, true);

boot();
