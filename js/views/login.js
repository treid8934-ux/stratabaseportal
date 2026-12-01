import { sb, q } from '../supabase.js';
import { esc, busy, fmtDateTime } from '../ui.js';
import { BUSINESS_NAME, APP_NAME, SUPABASE_URL, SUPABASE_ANON_KEY } from '../config.js';

/** Check email + PIN with the pin-login server function, then start the session. */
export async function pinLogin(email, pin) {
  let res;
  try {
    res = await fetch(`${SUPABASE_URL}/functions/v1/pin-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}` },
      body: JSON.stringify({ email: email.trim().toLowerCase(), pin: pin.trim() }),
    });
  } catch {
    throw new Error('No connection. Check your signal and try again.');
  }
  let body = {};
  try { body = await res.json(); } catch {}
  if (!res.ok || !body.token_hash) {
    let msg = body.error || 'Couldn’t log in. Please try again.';
    if (body.locked_until) msg += ` Try again after ${fmtDateTime(body.locked_until)}, or ask the office for a new link.`;
    throw new Error(msg);
  }
  await q(sb.auth.verifyOtp({ token_hash: body.token_hash, type: 'email' }));
}

const head = () => `<img class="login-logo" src="/icons/favicon.svg" alt=""><h1>${esc(BUSINESS_NAME)} ${esc(APP_NAME)}</h1>`;

const pinInput = (name, label, autocomplete) =>
  `<label class="field"><span>${label}</span><input name="${name}" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="${autocomplete}" required class="code-input"></label>`;

// ---------- log in: email + PIN ----------
export function renderLogin(app) {
  app.innerHTML = `<div class="login-wrap"><div class="card login-card">
    ${head()}
    <form id="loginForm">
      <label class="field"><span>Email</span><input name="email" type="email" autocomplete="username" inputmode="email" required></label>
      ${pinInput('pin', 'PIN', 'current-password')}
      <button class="btn primary block" type="submit">Log in</button>
    </form>
    <p class="msg" id="msg" role="alert"></p>
    <p class="hint">Forgot your PIN, or haven't set one? Ask the ${esc(BUSINESS_NAME)} office to send you a new personal link.</p>
  </div></div>`;
  const msg = app.querySelector('#msg');
  app.querySelector('#loginForm').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target; const btn = f.querySelector('button');
    msg.textContent = '';
    busy(btn, true, 'Logging in…');
    try {
      await pinLogin(f.email.value, f.pin.value);
      // app.js picks up the new session and loads the hub.
    } catch (err) {
      msg.textContent = err.message;
      f.pin.value = '';
      busy(btn, false);
    }
  };
}

// ---------- personal link: choose a PIN ----------
export async function renderSetup(app, token) {
  app.innerHTML = `<div class="login-wrap"><div class="card login-card">${head()}<p class="muted">Checking your link…</p></div></div>`;
  let info = null;
  try { info = (await q(sb.rpc('invite_info', { p_token: token })))[0] || null; } catch {}
  const card = app.querySelector('.login-card');

  if (!info) {
    card.innerHTML = `${head()}
      <p>This link has expired or has already been used.</p>
      <p>If you've already set your PIN, just log in. Otherwise ask the ${esc(BUSINESS_NAME)} office for a new link.</p>
      <a class="btn primary block" href="/">Go to log in</a>`;
    return;
  }

  card.innerHTML = `${head()}
    <p>Hi ${esc(info.full_name || '')}, choose a <b>4 or 6 digit PIN</b>. From now on you'll log in with:</p>
    <p class="login-as"><b>${esc(info.email)}</b> and your PIN</p>
    <form id="pinForm">
      <input type="email" name="username" value="${esc(info.email)}" autocomplete="username" hidden>
      ${pinInput('pin', 'New PIN', 'new-password')}
      ${pinInput('pin2', 'Type it again', 'new-password')}
      <button class="btn primary block" type="submit">Save PIN and log in</button>
    </form>
    <p class="msg" id="msg" role="alert"></p>
    <p class="hint">Don't use a PIN that's easy to guess, like 1234 or your birthday. 6 digits is safer.</p>`;

  const msg = card.querySelector('#msg');
  card.querySelector('#pinForm').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target; const btn = f.querySelector('button');
    const pin = f.pin.value.trim();
    msg.textContent = '';
    if (!/^(\d{4}|\d{6})$/.test(pin)) { msg.textContent = 'Your PIN must be 4 or 6 numbers.'; return; }
    if (pin !== f.pin2.value.trim()) { msg.textContent = "The two PINs don't match."; return; }
    if (/^(\d)\1+$/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin)) {
      msg.textContent = 'That PIN is too easy to guess. Pick another.'; return;
    }
    busy(btn, true, 'Saving…');
    try {
      const email = await q(sb.rpc('set_pin', { p_token: token, p_pin: pin }));
      await sb.auth.signOut({ scope: 'local' }).catch(() => {}); // in case someone else was logged in on this device
      localStorage.removeItem('sbh-view-as-return');
      await pinLogin(email, pin);
      location.replace('/#/');
      location.reload();
    } catch (err) {
      msg.textContent = err.message || 'Something went wrong. Try again.';
      busy(btn, false);
    }
  };
}
