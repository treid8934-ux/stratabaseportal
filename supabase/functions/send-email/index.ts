// send-email: sends hub emails as ONE Microsoft 365 account (trades@stratabase.au)
// using DELEGATED permission: the hub can only act as the account that signed in
// to approve it, and ms-callback refuses any account other than MAIL_FROM.
//
//   { type: "status" }                          → connected? from which address?
//   { type: "connect_url" }   (main admin)      → Microsoft sign-in link to connect trades@
//   { type: "disconnect" }    (main admin)      → forget the connection
//   { type: "invite", member_id, reset?, origin } → email someone their personal PIN link
//   { type: "job", work_order_id, recipients?, origin } → email a trade about a job
//       recipients: "main" (the trade's main contact) and/or member ids. Left out = everyone.
//
// Only staff / main admins can call it; recipients always come from the database.
//
// Secrets (Supabase → Edge Functions → Secrets):
//   MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET  – from the Microsoft app registration
//   MAIL_FROM (optional, default trades@stratabase.au), SITE_URL (optional)
import { createClient } from "jsr:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const env = (k: string) => (Deno.env.get(k) ?? "").trim();
const BUSINESS = "Stratabase";
const APP = "Trades Hub";
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

const MAIL_FROM = () => (env("MAIL_FROM") || "trades@stratabase.au").toLowerCase();
const REDIRECT = () => `${env("SUPABASE_URL")}/functions/v1/ms-callback`;
function appReady() {
  return !!(env("MS_TENANT_ID") && env("MS_CLIENT_ID") && env("MS_CLIENT_SECRET"));
}

// Links in emails always point at the real site.
function siteUrl(origin?: string) {
  const fixed = env("SITE_URL").replace(/\/+$/, "");
  if (fixed) return fixed;
  if (origin && /^https:\/\/[a-z0-9.-]+\.vercel\.app$/i.test(origin)) return origin;
  return "https://stratabaseportal.vercel.app";
}

// Swap the stored sign-in token for a fresh access token (Microsoft rotates it each time).
// deno-lint-ignore no-explicit-any
async function graphToken(service: any) {
  const { data: conn } = await service.from("mail_connection").select("*").eq("id", 1).maybeSingle();
  if (!conn) throw new Error("Hub email isn't connected. A main admin needs to connect trades@ on the Team page.");
  const res = await fetch(`https://login.microsoftonline.com/${env("MS_TENANT_ID")}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env("MS_CLIENT_ID"),
      client_secret: env("MS_CLIENT_SECRET"),
      grant_type: "refresh_token",
      refresh_token: conn.refresh_token,
      scope: "offline_access Mail.Send User.Read",
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) {
    throw new Error(`Microsoft sign-in for ${conn.account} has expired or been revoked. A main admin needs to reconnect it on the Team page. (${body.error || res.status})`);
  }
  await service.from("mail_connection").update({
    refresh_token: body.refresh_token || conn.refresh_token, last_used_at: new Date().toISOString(),
  }).eq("id", 1);
  return body.access_token as string;
}

// deno-lint-ignore no-explicit-any
async function sendMail(service: any, to: string[], subject: string, html: string) {
  const token = await graphToken(service);
  // /me = the connected account (trades@). Delegated permission can't send as anyone else.
  const res = await fetch("https://graph.microsoft.com/v1.0/me/sendMail", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      message: {
        subject,
        body: { contentType: "HTML", content: html },
        toRecipients: to.map((address) => ({ emailAddress: { address } })),
      },
      saveToSentItems: true,
    }),
  });
  if (res.status !== 202) {
    const b = await res.json().catch(() => ({}));
    throw new Error(`Microsoft refused to send: ${b?.error?.message || res.status}`);
  }
}

// A simple branded email: heading, paragraphs, one big button.
function layout(title: string, paras: string[], button?: { label: string; url: string }, foot = "") {
  return `<!doctype html><html><body style="margin:0;background:#f4f3ef;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1b1f1d">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f3ef;padding:24px 12px"><tr><td align="center">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:12px;overflow:hidden;border:1px solid #e1dfd8">
    <tr><td style="background:#16302b;color:#fff;padding:16px 24px;font-size:16px"><b>${BUSINESS}</b> ${APP}</td></tr>
    <tr><td style="padding:24px">
      <h1 style="font-size:20px;margin:0 0 14px">${esc(title)}</h1>
      ${paras.map((p) => `<p style="font-size:16px;line-height:1.5;margin:0 0 12px">${p}</p>`).join("")}
      ${button ? `<p style="margin:22px 0"><a href="${esc(button.url)}" style="background:#1f6f56;color:#fff;text-decoration:none;padding:13px 22px;border-radius:10px;font-weight:600;font-size:16px;display:inline-block">${esc(button.label)}</a></p>
      <p style="font-size:13px;color:#66706b;margin:0 0 12px">Or copy this link: <br><span style="word-break:break-all">${esc(button.url)}</span></p>` : ""}
      ${foot ? `<p style="font-size:13px;color:#66706b;margin:18px 0 0">${foot}</p>` : ""}
    </td></tr></table>
  </td></tr></table></body></html>`;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Not allowed" }, 405);

  try {
    const url = env("SUPABASE_URL");
    const service = createClient(url, env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false, autoRefreshToken: false } });
    const authHeader = req.headers.get("Authorization") ?? "";
    const jwt = authHeader.replace(/^Bearer\s+/i, "");
    const { data: who } = await service.auth.getUser(jwt);
    const email = who?.user?.email?.toLowerCase();
    if (!email) return json({ error: "Please log in again." }, 401);
    const { data: me } = await service.from("members").select("*").eq("email", email).eq("active", true).maybeSingle();
    if (!me || !["owner", "staff"].includes(me.role)) return json({ error: "Only staff can send hub emails." }, 403);

    // Acts as the caller, so the database rules apply (e.g. who can make links for whom).
    const asCaller = createClient(url, env("SUPABASE_ANON_KEY"), {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const body = await req.json().catch(() => ({}));
    const { data: conn } = await service.from("mail_connection").select("account, connected_at, last_used_at").eq("id", 1).maybeSingle();

    if (body.type === "status") {
      return json({ configured: appReady() && !!conn, appReady: appReady(), connected: !!conn, from: conn?.account || MAIL_FROM(), connectedAt: conn?.connected_at || null });
    }
    if (body.type === "connect_url" || body.type === "disconnect") {
      if (me.role !== "owner") return json({ error: "Only a main admin can connect or disconnect hub email." }, 403);
      if (body.type === "disconnect") {
        await service.from("mail_connection").delete().eq("id", 1);
        await service.from("audit_log").insert({ member_email: me.email, member_name: me.full_name || me.email, action: "Disconnected hub email" });
        return json({ ok: true });
      }
      if (!appReady()) return json({ error: "The Microsoft app details haven't been added to Supabase yet." }, 400);
      const state = crypto.randomUUID() + crypto.randomUUID();
      await service.from("mail_oauth_state").delete().lt("created_at", new Date(Date.now() - 3600_000).toISOString());
      await service.from("mail_oauth_state").insert({ state, admin_email: me.email });
      const q = new URLSearchParams({
        client_id: env("MS_CLIENT_ID"), response_type: "code", redirect_uri: REDIRECT(), response_mode: "query",
        scope: "offline_access Mail.Send User.Read", state, login_hint: MAIL_FROM(), prompt: "select_account",
      });
      return json({ url: `https://login.microsoftonline.com/${env("MS_TENANT_ID")}/oauth2/v2.0/authorize?${q}` });
    }
    if (!appReady() || !conn) return json({ configured: false, error: "Hub email isn't connected yet." }, 200);

    const site = siteUrl(body.origin);
    const audit = (action: string, extra: Record<string, unknown> = {}) =>
      service.from("audit_log").insert({ member_email: me.email, member_name: me.full_name || me.email, action, ...extra });

    // ---------- personal PIN link ----------
    if (body.type === "invite") {
      const { data: member } = await asCaller.from("members").select("*").eq("id", body.member_id).maybeSingle();
      if (!member || !member.active) return json({ error: "That login doesn't exist or is switched off." }, 404);
      const { data: token, error: tokErr } = await asCaller.rpc("create_invite", { p_member: member.id, p_reset: !!body.reset });
      if (tokErr || !token) return json({ error: tokErr?.message?.includes("Not allowed") ? "You don't have permission to send this person a link." : "Couldn't create the link." }, 403);

      const link = `${site}/#/setup?t=${token}`;
      const first = (member.full_name || "").split(" ")[0] || "there";
      const subject = body.reset ? `Reset your ${BUSINESS} ${APP} PIN` : `Your ${BUSINESS} ${APP} login`;
      const html = layout(body.reset ? "Set a new PIN" : `Welcome to the ${BUSINESS} ${APP}`, [
        `Hi ${esc(first)},`,
        body.reset
          ? `Here's a link to choose a new 4 or 6 digit PIN. Your old PIN no longer works.`
          : `Here's your personal link. Open it on your phone and choose a 4 or 6 digit PIN.`,
        `After that, log in at <a href="${esc(site)}">${esc(site.replace(/^https:\/\//, ""))}</a> with your email (<b>${esc(member.email)}</b>) and your PIN. You'll stay logged in on that device.`,
        `Tip: on an iPhone, tap Share → Add to Home Screen so it opens like an app.`,
      ], { label: body.reset ? "Choose a new PIN" : "Set my PIN", url: link },
        "This link only works once and expires in 14 days. Please don't forward it.");
      await sendMail(service, [member.email], subject, html);
      await audit(`${body.reset ? "Emailed PIN reset link" : "Emailed personal link"} to ${member.full_name || member.email}`, { trade_id: member.trade_id });
      return json({ sent: true, to: [member.email], from: conn.account, link });
    }

    // ---------- job for a trade ----------
    if (body.type === "job") {
      const { data: w } = await asCaller.from("work_orders")
        .select("*, properties(id,name,address,suburb,postcode), trades(id,business_name,contact_name,email)")
        .eq("id", body.work_order_id).maybeSingle();
      if (!w) return json({ error: "Job not found." }, 404);
      const { data: logins } = await service.from("members").select("id, email, full_name").eq("trade_id", w.trade_id).eq("active", true);
      const everyone = [
        ...(w.trades?.email ? [{ key: "main", email: w.trades.email.toLowerCase(), name: w.trades.contact_name || "" }] : []),
        ...(logins ?? []).map((m: { id: string; email: string; full_name: string | null }) => ({ key: m.id, email: m.email, name: m.full_name || "" })),
      ];
      const chosen = (Array.isArray(body.recipients) ? everyone.filter((c) => body.recipients.includes(c.key)) : everyone)
        .filter((c, i, all) => all.findIndex((x) => x.email === c.email) === i);
      const to = chosen.map((c) => c.email);
      if (!to.length) return json({ error: `No email address for the people you chose at ${w.trades?.business_name || "this trade"}.` }, 400);

      const p = w.properties ?? {};
      const addr = [p.address, p.suburb, p.postcode].filter(Boolean).join(", ");
      const due = w.due_date ? new Date(`${w.due_date}T00:00:00`).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "";
      const names = chosen.map((c) => c.name.split(" ")[0]).filter(Boolean);
      const first = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0] || "there";
      const link = `${site}/#/w/${w.id}`;
      const { count: photoCount } = await service.from("work_order_photos")
        .select("id", { count: "exact", head: true }).eq("work_order_id", w.id);
      const subject = `${w.priority === "urgent" ? "URGENT: " : ""}New job — ${w.title} (${p.name || ""})`;
      const html = layout(`${w.priority === "urgent" ? "Urgent job: " : "New job: "}${w.title}`, [
        `Hi ${esc(first)},`,
        `${BUSINESS} has a new job for you.`,
        `<b>${esc(w.title)}</b><br>${esc(p.name || "")}<br>${esc(addr)}${due ? `<br>Due: ${esc(due)}` : ""}`,
        ...(w.description ? [esc(w.description).replace(/\n/g, "<br>")] : []),
        ...(photoCount ? [`📷 The office has attached ${photoCount} photo${photoCount === 1 ? "" : "s"} — have a look in the hub before you head out.`] : []),
        `Key safe details, directions and the job timer are in the hub. Please mark the job complete there when you're done.`,
      ], { label: "Open the job", url: link }, `Sent by ${esc(me.full_name || BUSINESS)} via the ${BUSINESS} ${APP}.`);
      await sendMail(service, to, subject, html);
      await audit(`Emailed job to ${w.trades?.business_name || "trade"} (${chosen.map((c) => c.name || c.email).join(", ")}): ${w.title}`, { property_id: w.property_id, trade_id: w.trade_id });
      return json({ sent: true, to, from: conn.account });
    }

    return json({ error: "Unknown email type." }, 400);
  } catch (err) {
    console.error("send-email failed", err);
    return json({ error: err instanceof Error ? err.message : "Couldn't send the email." }, 502);
  }
});
