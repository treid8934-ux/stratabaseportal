// push: phone notifications, for anyone who turns them on.
//
//   { type: "status", endpoint? }        → the hub's public key; is this device on for me?
//   { type: "subscribe", sub }           → turn this device on for the logged-in person
//   { type: "unsubscribe", endpoint }    → turn this device off
//   { type: "new_job", work_order_id, recipients? }  (staff) → tell the trade
//       recipients: "main" (the trade's main contact) and/or member ids. Left out = everyone.
//   { type: "job_update", work_order_id, event }     (trade) → tell the office
//       event: "accepted" or "completed", checked against the job itself.
//
// Wording and who gets it always come from the database, never the browser.
import { createClient } from "jsr:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const env = (k: string) => (Deno.env.get(k) ?? "").trim();
const SITE = () => env("SITE_URL").replace(/\/+$/, "") || "https://stratabaseportal.vercel.app";

type Device = { endpoint: string; p256dh: string; auth: string };

// Only the real Apple / Google / Mozilla / Microsoft notification services.
export function allowedEndpoint(endpoint: unknown) {
  try {
    const u = new URL(String(endpoint));
    return u.protocol === "https:" && !u.port &&
      /^(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com)$/.test(u.hostname);
  } catch { return false; }
}

// deno-lint-ignore no-explicit-any
async function keys(service: any) {
  const read = async () => (await service.from("push_keys").select("public_key, private_key").eq("id", 1).maybeSingle()).data;
  let k = await read();
  if (!k) {
    const made = webpush.generateVAPIDKeys();
    // If two people get here at once, the first one wins and both use it.
    await service.from("push_keys").upsert({ id: 1, public_key: made.publicKey, private_key: made.privateKey }, { onConflict: "id", ignoreDuplicates: true });
    k = await read();
  }
  if (!k) throw new Error("Notifications aren't set up yet.");
  return k as { public_key: string; private_key: string };
}

/** Send one notification. Returns the push service's HTTP status. */
export async function sendOne(d: Device, k: { public_key: string; private_key: string }, payload: unknown) {
  const r = webpush.generateRequestDetails(
    { endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } }, JSON.stringify(payload),
    { TTL: 86400, urgency: "high", vapidDetails: { subject: SITE(), publicKey: k.public_key, privateKey: k.private_key } },
  );
  const headers = { ...r.headers } as Record<string, string>;
  delete headers["Content-Length"];
  const res = await fetch(r.endpoint, { method: "POST", headers, body: new Uint8Array(r.body), signal: AbortSignal.timeout(8000), redirect: "error" });
  await res.body?.cancel();
  return res.status;
}

// deno-lint-ignore no-explicit-any
async function notify(service: any, memberIds: string[], payload: { title: string; body: string; url: string; tag: string }) {
  if (!memberIds.length) return 0;
  const { data: devices } = await service.from("push_devices").select("endpoint, p256dh, auth").in("member_id", memberIds);
  if (!devices?.length) return 0;
  const k = await keys(service);
  let sent = 0;
  const dead: string[] = [];
  await Promise.all(devices.map(async (d: Device) => {
    try {
      const status = await sendOne(d, k, payload);
      if (status === 404 || status === 410) dead.push(d.endpoint);   // app removed or turned off on the phone
      else if (status >= 200 && status < 300) sent++;
      else console.error("push refused", new URL(d.endpoint).hostname, status);
    } catch (err) { console.error("push failed", new URL(d.endpoint).hostname, err); }
  }));
  if (dead.length) await service.from("push_devices").delete().in("endpoint", dead);
  return sent;
}

async function handle(req: Request) {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Not allowed" }, 405);
  try {
    const service = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false, autoRefreshToken: false } });
    const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: who } = await service.auth.getUser(jwt);
    const email = who?.user?.email?.toLowerCase();
    if (!email) return json({ error: "Please log in again." }, 401);
    const { data: me } = await service.from("members").select("*").eq("email", email).eq("active", true).maybeSingle();
    if (!me) return json({ error: "Not allowed" }, 403);
    const isAdmin = me.role === "owner" || me.role === "staff";
    const body = await req.json().catch(() => ({}));

    if (body.type === "status") {
      const k = await keys(service);
      let on = false;
      if (body.endpoint) {
        const { data: d } = await service.from("push_devices").select("endpoint").eq("endpoint", String(body.endpoint)).eq("member_id", me.id).maybeSingle();
        on = !!d;
      }
      return json({ key: k.public_key, on });
    }

    if (body.type === "subscribe") {
      const s = body.sub ?? {};
      if (!allowedEndpoint(s.endpoint) || typeof s.keys?.p256dh !== "string" || typeof s.keys?.auth !== "string" || s.endpoint.length > 2000) {
        return json({ error: "Couldn't turn on notifications on this device." }, 400);
      }
      // A main admin viewing as someone else must not get that person's notifications.
      const sessionId = JSON.parse(atob(jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).session_id;
      const { data: imp } = sessionId
        ? await service.from("impersonations").select("id").eq("session_id", sessionId).is("ended_at", null).limit(1)
        : { data: null };
      if (imp?.length) return json({ error: "Go back to your own account to turn on notifications." }, 403);
      const { error } = await service.from("push_devices").upsert({ endpoint: s.endpoint, member_id: me.id, p256dh: s.keys.p256dh, auth: s.keys.auth }, { onConflict: "endpoint" });
      if (error) throw error;
      return json({ ok: true });
    }

    if (body.type === "unsubscribe") {
      const { error } = await service.from("push_devices").delete().eq("endpoint", String(body.endpoint ?? "")).eq("member_id", me.id);
      if (error) throw error;
      return json({ ok: true });
    }

    if (body.type === "new_job" || body.type === "job_update") {
      const { data: w } = await service.from("work_orders")
        .select("*, properties(name,suburb), trades(business_name,email,active)").eq("id", body.work_order_id).maybeSingle();
      if (!w || !(isAdmin || (me.role === "trade" && me.trade_id === w.trade_id && w.trades?.active))) return json({ error: "Job not found." }, 404);
      const place = [w.properties?.name, w.properties?.suburb].filter(Boolean).join(", ");
      const base = { url: `/#/w/${w.id}`, tag: `job-${w.id}` };

      if (body.type === "new_job") {
        if (!isAdmin) return json({ error: "Only staff can do that." }, 403);
        if (!w.trades?.active) return json({ sent: 0 });
        const { data: people } = await service.from("members").select("id, email").eq("trade_id", w.trade_id).eq("role", "trade").eq("active", true);
        const main = (w.trades?.email || "").toLowerCase();
        const ids = (people ?? [])
          .filter((p: { id: string; email: string }) => !Array.isArray(body.recipients) || body.recipients.includes(p.id) || (body.recipients.includes("main") && p.email === main))
          .map((p: { id: string }) => p.id);
        const due = w.due_date ? new Date(`${w.due_date}T00:00:00Z`).toLocaleDateString("en-AU", { day: "numeric", month: "short", timeZone: "UTC" }) : "";
        return json({ sent: await notify(service, ids, { ...base, title: `${w.priority === "urgent" ? "URGENT job" : "New job"}: ${w.title}`, body: [place, due && `Due ${due}`].filter(Boolean).join(" · ") }) });
      }

      // The office hears about it only when a trade really has just done it.
      const at = body.event === "completed" ? w.completed_at : body.event === "accepted" ? w.accepted_at : null;
      if (isAdmin || w.status !== body.event || !at || Date.now() - new Date(at).getTime() > 5 * 60_000) return json({ sent: 0 });
      const { data: office } = await service.from("members").select("id").in("role", ["owner", "staff"]).eq("active", true);
      return json({ sent: await notify(service, (office ?? []).map((m: { id: string }) => m.id), {
        ...base, title: `Job ${body.event}: ${w.title}`, body: [w.trades?.business_name, place].filter(Boolean).join(" · "),
      }) });
    }
    return json({ error: "Unknown request." }, 400);
  } catch (err) {
    console.error("push function failed", err);
    return json({ error: "Notifications aren't working just now. Please try again." }, 500);
  }
}
Deno.serve(handle);
