// Personal links: admins make a one-time link for each person, copy it and
// send it from their own email. The person opens it and chooses a PIN.
import { sb, q, callFunction, emailStatus } from './supabase.js';
import { esc, modal, toast, showError, fmtDate, timeAgo } from './ui.js';
import { BUSINESS_NAME, APP_NAME } from './config.js';

/** { memberId: {pin_set, invite_expires_at, last_login_at, locked_until} } */
export async function loginStatusMap() {
  try {
    const rows = await q(sb.rpc('member_login_status'));
    return Object.fromEntries(rows.map((r) => [r.member_id, r]));
  } catch { return {}; }
}

/** Small badge describing where someone is up to. */
export function loginBadge(member, s) {
  if (!member.active) return '<span class="badge muted">Switched off</span>';
  const now = new Date();
  if (s?.locked_until && new Date(s.locked_until) > now) return '<span class="badge danger">Locked — too many wrong PINs</span>';
  if (s?.pin_set) return `<span class="badge ok">PIN set${s.last_login_at ? ` · last in ${esc(timeAgo(s.last_login_at))}` : ''}</span>`;
  if (s?.invite_expires_at && new Date(s.invite_expires_at) > now) return `<span class="badge warn">Link sent — not used yet (expires ${esc(fmtDate(s.invite_expires_at))})</span>`;
  return '<span class="badge muted">No link yet</span>';
}

/**
 * Send someone their personal link. If hub email is connected it's emailed
 * straight to them; otherwise (or if sending fails) show it ready to copy.
 * reset=true wipes their old PIN.
 */
export async function showInviteLink(member, { reset = false } = {}) {
  const status = await emailStatus();
  if (status.configured) {
    toast(`Emailing ${member.email}…`);
    try {
      const r = await callFunction('send-email', { type: 'invite', member_id: member.id, reset, origin: location.origin });
      if (r.sent) {
        const m = modal({ title: reset ? 'New PIN link emailed' : 'Personal link emailed', body: `
          <p>✅ Sent to <b>${esc(member.email)}</b> from <b>${esc(r.from)}</b>.</p>
          <p class="hint">${reset ? 'Their old PIN no longer works. ' : ''}The link works once and expires in 14 days. If it doesn't arrive, ask them to check junk mail, or copy the link and send it another way.</p>
          <details class="cols"><summary>Copy the link instead</summary><input id="invUrl" readonly value="${esc(r.link)}" style="margin-top:8px"></details>
          <div class="actions"><button class="btn primary" data-close>Done</button></div>` });
        m.el.querySelector('#invUrl').onclick = (e) => e.target.select();
        return;
      }
    } catch (e) {
      toast(`Email didn't send (${e.message}). Here's the link to send yourself.`, 'error');
    }
  }
  let token;
  try { token = await q(sb.rpc('create_invite', { p_member: member.id, p_reset: reset })); }
  catch (e) { showError(e); return; }

  const url = `${location.origin}/#/setup?t=${token}`;
  const first = (member.full_name || '').split(' ')[0] || 'there';
  const subject = `Your ${BUSINESS_NAME} ${APP_NAME} login`;
  const message =
`Hi ${first},

Here's your personal link for the ${BUSINESS_NAME} ${APP_NAME}:
${url}

Open it on your phone and choose a 4 or 6 digit PIN. After that, log in at ${location.origin} with your email (${member.email}) and your PIN. You'll stay logged in on that device.

Tip: on an iPhone, tap Share → Add to Home Screen so it opens like an app.

This link only works once and expires in 14 days, so please don't forward it.

${BUSINESS_NAME}`;

  const m = modal({
    title: reset ? `New PIN link for ${member.full_name || member.email}` : `Personal link for ${member.full_name || member.email}`,
    wide: true,
    body: `
      <p class="hint">${reset ? 'Their old PIN no longer works. ' : ''}Copy this and send it to <b>${esc(member.email)}</b> from your own email or text. It works once and expires in 14 days.</p>
      <label class="field"><span>Link</span><input id="invUrl" readonly value="${esc(url)}"></label>
      <label class="field"><span>Ready-to-send message</span><textarea id="invMsg" rows="11" readonly>${esc(message)}</textarea></label>
      <div class="actions">
        <a class="btn ghost" href="mailto:${encodeURIComponent(member.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(message)}">Open in email app</a>
        <button class="btn" id="copyUrl">Copy link</button>
        <button class="btn primary" id="copyMsg">Copy message</button>
      </div>`,
  });
  const copy = async (text, el, label) => {
    try { await navigator.clipboard.writeText(text); toast(`${label} copied`); }
    catch { el.focus(); el.select(); toast('Press and hold (or Ctrl+C) to copy'); }
  };
  m.el.querySelector('#copyUrl').onclick = () => copy(url, m.el.querySelector('#invUrl'), 'Link');
  m.el.querySelector('#copyMsg').onclick = () => copy(message, m.el.querySelector('#invMsg'), 'Message');
}
