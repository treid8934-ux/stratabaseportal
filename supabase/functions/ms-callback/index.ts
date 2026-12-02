// ms-callback: Microsoft sends the browser here after someone signs in to
// connect hub email. It only accepts the trades@ account (MAIL_FROM); any other
// account is refused and nothing is saved. Deploy with Verify JWT OFF
// (Microsoft's redirect can't carry a Supabase login).
import { createClient } from "jsr:@supabase/supabase-js@2";

const env = (k: string) => (Deno.env.get(k) ?? "").trim();
const MAIL_FROM = () => (env("MAIL_FROM") || "trades@stratabase.au").toLowerCase();
const SITE = () => (env("SITE_URL") || "https://stratabaseportal.vercel.app").replace(/\/+$/, "");
const back = (result: string) => Response.redirect(`${SITE()}/#/team?email=${encodeURIComponent(result)}`, 302);

Deno.serve(async (req: Request) => {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state") ?? "";
  if (url.searchParams.get("error")) return back(url.searchParams.get("error") === "access_denied" ? "cancelled" : "error");
  if (!code || !state) return back("error");

  const service = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    // The state must be one we just made (15 minutes), and it's single use.
    const { data: st } = await service.from("mail_oauth_state").select("*").eq("state", state).maybeSingle();
    await service.from("mail_oauth_state").delete().eq("state", state);
    if (!st || Date.now() - new Date(st.created_at).getTime() > 15 * 60_000) return back("expired");

    const tokRes = await fetch(`https://login.microsoftonline.com/${env("MS_TENANT_ID")}/oauth2/v2.0/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: env("MS_CLIENT_ID"), client_secret: env("MS_CLIENT_SECRET"),
        grant_type: "authorization_code", code, redirect_uri: `${env("SUPABASE_URL")}/functions/v1/ms-callback`,
        scope: "offline_access Mail.Send User.Read",
      }),
    });
    const tok = await tokRes.json().catch(() => ({}));
    if (!tokRes.ok || !tok.access_token || !tok.refresh_token) { console.error("token exchange", tok); return back("error"); }

    // Who signed in? Only the trades@ account is allowed.
    const meRes = await fetch("https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName", {
      headers: { Authorization: `Bearer ${tok.access_token}` },
    });
    const me = await meRes.json().catch(() => ({}));
    const account = String(me.mail || me.userPrincipalName || "").toLowerCase();
    if (account !== MAIL_FROM()) {
      await service.from("audit_log").insert({ member_email: st.admin_email, member_name: st.admin_email, action: `Hub email connection refused: signed in as ${account || "unknown"}, not ${MAIL_FROM()}` });
      return back("wrong_account");
    }

    await service.from("mail_connection").upsert({
      id: 1, account, refresh_token: tok.refresh_token, connected_at: new Date().toISOString(), connected_by: st.admin_email, last_used_at: null,
    });
    const { data: admin } = await service.from("members").select("full_name,email").eq("email", st.admin_email).maybeSingle();
    await service.from("audit_log").insert({ member_email: st.admin_email, member_name: admin?.full_name || st.admin_email, action: `Connected hub email: ${account}` });
    return back("connected");
  } catch (err) {
    console.error("ms-callback failed", err);
    return back("error");
  }
});
