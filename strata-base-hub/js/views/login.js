import { sb, q, sendLoginEmail } from '../supabase.js';
import { esc, errorText, busy } from '../ui.js';
import { BUSINESS_NAME, APP_NAME } from '../config.js';

export function renderLogin(app) {
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const prefill = params.get('email') || '';
  app.innerHTML = `<div class="login-wrap"><div class="card login-card">
    <img class="login-logo" src="/icons/favicon.svg" alt="">
    <h1>${esc(BUSINESS_NAME)} ${esc(APP_NAME)}</h1>
    <div id="step1">
      <p>Enter your email and we'll send you a login link and a 6-digit code. No password needed.</p>
      <form id="emailForm">
        <label class="field"><span>Email</span><input name="email" type="email" autocomplete="email" inputmode="email" required value="${esc(prefill)}"></label>
        <button class="btn primary block" type="submit">Email me a login</button>
      </form>
    </div>
    <div id="step2" hidden>
      <p>Check <b id="sentTo"></b>. Tap the link in the email, or type the 6-digit code here:</p>
      <form id="codeForm">
        <label class="field"><span>Code</span><input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="10" pattern="[0-9]*" required class="code-input"></label>
        <button class="btn primary block" type="submit">Log in</button>
      </form>
      <button class="btn ghost block" id="back">Use a different email</button>
    </div>
    <p class="msg" id="msg" role="alert"></p>
  </div></div>`;

  const msg = app.querySelector('#msg');
  let email = '';

  app.querySelector('#emailForm').onsubmit = async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button');
    email = e.target.email.value.trim().toLowerCase();
    msg.textContent = '';
    busy(btn, true, 'Sending…');
    try {
      const invited = await q(sb.rpc('is_invited', { p_email: email }));
      if (!invited) { msg.textContent = `That email isn't set up yet. Ask the ${BUSINESS_NAME} office to add you.`; return; }
      await sendLoginEmail(email);
      app.querySelector('#sentTo').textContent = email;
      app.querySelector('#step1').hidden = true;
      app.querySelector('#step2').hidden = false;
      app.querySelector('[name=code]').focus();
    } catch (err) {
      msg.textContent = /rate limit|only request this/i.test(err.message)
        ? 'Too many emails just now. Wait a minute and try again.'
        : errorText(err);
    } finally { busy(btn, false); }
  };

  app.querySelector('#codeForm').onsubmit = async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button');
    msg.textContent = '';
    busy(btn, true, 'Checking…');
    try {
      await q(sb.auth.verifyOtp({ email, token: e.target.code.value.trim(), type: 'email' }));
      // app.js picks up the new session and loads the hub.
    } catch (err) {
      msg.textContent = 'That code didn’t work. Check it, or send a new email.';
      busy(btn, false);
    }
  };

  app.querySelector('#back').onclick = () => {
    app.querySelector('#step1').hidden = false;
    app.querySelector('#step2').hidden = true;
    msg.textContent = '';
  };
}
