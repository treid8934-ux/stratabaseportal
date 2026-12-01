// "View as": a main admin switches into someone else's account, sees exactly
// what they see, and can act as them. The admin's own login is kept on this
// device so "Back to my account" needs no PIN.
import { sb, q } from './supabase.js';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

const KEY = 'sbh-view-as-return';

/** The saved admin login while viewing as someone, or null. */
export function viewingAs() {
  try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; }
}

export async function startViewAs(member, me) {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) throw new Error('Please log in again.');

  const res = await fetch(`${SUPABASE_URL}/functions/v1/view-as`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${session.access_token}` },
    body: JSON.stringify({ member_id: member.id }),
  });
  let body = {};
  try { body = await res.json(); } catch {}
  if (!res.ok || !body.token_hash) throw new Error(body.error || 'Couldn’t switch accounts.');

  // Keep the admin's own login so we can switch straight back.
  localStorage.setItem(KEY, JSON.stringify({
    access_token: session.access_token,
    refresh_token: session.refresh_token,
    admin_name: me.full_name || me.email,
    target_name: member.full_name || member.email,
  }));
  try {
    await q(sb.auth.verifyOtp({ token_hash: body.token_hash, type: 'email' }));
    await q(sb.rpc('claim_impersonation', { p_ticket: body.ticket }));
  } catch (e) {
    await backToMyAccount();
    throw e;
  }
  location.replace('/#/');
  location.reload();
}

export async function backToMyAccount() {
  const saved = viewingAs();
  try { await sb.rpc('end_impersonation'); } catch {}
  // "local" ends only this switched-in session; the person's own devices stay logged in.
  await sb.auth.signOut({ scope: 'local' }).catch(() => {});
  localStorage.removeItem(KEY);
  if (saved?.refresh_token) {
    await sb.auth.setSession({ access_token: saved.access_token, refresh_token: saved.refresh_token }).catch(() => {});
  }
  location.replace('/#/');
  location.reload();
}
