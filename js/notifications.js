// Phone notifications: each person can turn them on or off for the device they're using.
// Trades hear about new jobs; the office hears when a job is accepted or completed.
import { callFunction } from './supabase.js';
import { esc, modal, toast, showError, busy } from './ui.js';
import { viewingAs } from './viewas.js';

const HIDE_KEY = 'sbh-notify-prompt-hidden';
const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const keyBytes = (s) => Uint8Array.from(atob((s + '='.repeat((4 - (s.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

let state = { mode: 'loading', key: null, sub: null };   // on | off | blocked | ios | unsupported | error
const setState = (s) => { state = { ...state, ...s }; window.dispatchEvent(new CustomEvent('hub:notify')); };
const what = (ctx) => (ctx.isAdmin ? 'when a trade accepts or completes a job' : 'when the office sends you a new job');

export async function initNotifications() {
  if (viewingAs()) return;   // never sign an admin's phone up as someone else
  if (!supported()) return setState({ mode: isIOS() && !standalone() ? 'ios' : 'unsupported' });
  try {
    await navigator.serviceWorker.register('/sw.js');
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    const s = await callFunction('push', { type: 'status', endpoint: sub?.endpoint });
    setState({ key: s.key, sub, mode: Notification.permission === 'denied' ? 'blocked' : sub && s.on && Notification.permission === 'granted' ? 'on' : 'off' });
  } catch (e) { console.error(e); setState({ mode: 'error' }); }
}

async function turnOn() {
  // Ask first, straight from the tap: iPhones ignore the request otherwise.
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') {
    setState({ mode: perm === 'denied' ? 'blocked' : 'off' });
    throw new Error("Notifications weren't allowed.");
  }
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(state.key) });
  await callFunction('push', { type: 'subscribe', sub: sub.toJSON() });
  setState({ sub, mode: 'on' });
  toast('Notifications are on');
}

async function turnOff() {
  const { sub } = state;
  if (sub) {
    await callFunction('push', { type: 'unsubscribe', endpoint: sub.endpoint });
    await sub.unsubscribe().catch(() => {});
  }
  setState({ sub: null, mode: 'off' });
}

/** Signing out also stops this device's notifications. Never blocks the sign-out. */
export async function stopOnSignOut() {
  if (state.mode !== 'on') return;
  await Promise.race([turnOff().catch(() => state.sub?.unsubscribe().catch(() => {})), new Promise((r) => setTimeout(r, 4000))]);
}

/** Tell people about a job. A notification problem never gets in the way of the job itself. */
export function notifyJob(body) { callFunction('push', body).catch((e) => console.error('notify', e)); }

// ---------- bell in the top bar ----------
export function mountBell(btn, ctx) {
  const draw = () => {
    const on = state.mode === 'on';
    btn.textContent = on ? '🔔' : '🔕';
    btn.setAttribute('aria-label', `Notifications (${on ? 'on' : 'off'})`);
    btn.title = `Notifications are ${on ? 'on' : 'off'}`;
  };
  window.addEventListener('hub:notify', draw); draw();
  btn.onclick = () => openSettings(ctx);
}

function openSettings(ctx) {
  const m = modal({ title: 'Notifications', body: '<div id="nb"></div>' });
  const box = m.el.querySelector('#nb');
  const draw = () => {
    if (!m.el.isConnected) { window.removeEventListener('hub:notify', draw); return; }
    const text = {
      loading: 'Checking…',
      on: `<b>On for this device.</b> You'll get one ${what(ctx)}.`,
      off: `Get a notification on this device ${what(ctx)}.`,
      blocked: 'Notifications are blocked for the hub on this device. Allow them in your phone or browser settings, then open the hub again.',
      ios: `To get a notification ${what(ctx)}, add the hub to your Home Screen first: open it in Safari, tap <b>Share</b>, then <b>Add to Home Screen</b>. Open it from there and tap the bell again.`,
      unsupported: "This browser can't show notifications.",
      error: "Couldn't check notifications just now. Check your signal and try again.",
    }[state.mode];
    box.innerHTML = `<p>${text}</p>
      ${state.mode === 'on' || state.mode === 'off' ? '<p class="hint">This only changes the device you\'re using now.</p>' : ''}
      <div class="actions">${state.mode === 'on' ? '<button class="btn" data-off>Turn off</button>' : ''}
        ${state.mode === 'off' ? '<button class="btn primary" data-on>Turn on notifications</button>' : ''}
        ${state.mode === 'error' ? '<button class="btn" data-retry>Try again</button>' : ''}</div>`;
    const run = (sel, fn) => { const b = box.querySelector(sel); if (b) b.onclick = async () => { busy(b, true); try { await fn(); } catch (e) { busy(b, false); showError(e); } }; };
    run('[data-on]', turnOn);
    run('[data-off]', async () => { await turnOff(); toast('Notifications are off'); });
    run('[data-retry]', initNotifications);
  };
  window.addEventListener('hub:notify', draw); draw();
}

// ---------- one-off offer on the home screen ----------
export function mountPrompt(main, ctx) {
  const hidden = () => { try { return !!localStorage.getItem(HIDE_KEY); } catch { return false; } };
  const draw = () => {
    main.parentElement?.querySelector('#notifyPrompt')?.remove();
    if (!['off', 'ios'].includes(state.mode) || hidden() || !/^#?\/?$/.test(location.hash)) return;
    const el = document.createElement('section');
    el.id = 'notifyPrompt'; el.className = 'notify-prompt';
    el.innerHTML = `<span>🔔 Want a notification ${esc(what(ctx))}?</span>
      <div><button class="btn small primary" data-yes>${state.mode === 'ios' ? 'Show me how' : 'Turn on'}</button><button class="btn small ghost" data-no>No thanks</button></div>`;
    el.querySelector('[data-yes]').onclick = async (e) => {
      if (state.mode === 'ios') return openSettings(ctx);
      const b = e.currentTarget; busy(b, true);
      try { await turnOn(); } catch (err) { busy(b, false); showError(err); }
    };
    el.querySelector('[data-no]').onclick = () => {
      try { localStorage.setItem(HIDE_KEY, '1'); } catch {}
      el.remove(); toast('No worries. Tap the bell up top if you change your mind.');
    };
    main.before(el);
  };
  window.addEventListener('hub:notify', draw);
  window.addEventListener('hashchange', draw);
  draw();
}
