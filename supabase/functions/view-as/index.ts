// view-as: lets a MAIN ADMIN switch into another account.
// Checks the caller is an active main admin, records the switch, and returns
// a one-time token for the target account plus a ticket that tags the new
// session so everything done in it is recorded as "<person> (by <admin>)".
import { createClient } from "jsr:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Not allowed" }, 405);

  try {
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // Who is asking?
    const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: who } = await admin.auth.getUser(jwt);
    const callerEmail = who?.user?.email?.toLowerCase();
    if (!callerEmail) return json({ error: "Please log in again." }, 401);

    const { data: me } = await admin.from("members").select("*").eq("email", callerEmail).eq("active", true).maybeSingle();
    if (!me || me.role !== "owner") return json({ error: "Only a main admin can view as someone else." }, 403);

    // Who do they want to be?
    const { member_id } = await req.json();
    const { data: target } = await admin.from("members").select("*").eq("id", member_id).eq("active", true).maybeSingle();
    if (!target) return json({ error: "That account doesn't exist or is switched off." }, 404);
    if (target.email === me.email) return json({ error: "That's your own account." }, 400);

    const { error: createErr } = await admin.auth.admin.createUser({ email: target.email, email_confirm: true });
    if (createErr && !/already|registered|exists/i.test(createErr.message)) throw createErr;

    // One-time token for the target account. generateLink does NOT send an email.
    const { data: link, error: linkErr } = await admin.auth.admin.generateLink({ type: "magiclink", email: target.email });
    if (linkErr) throw linkErr;

    const ticket = crypto.randomUUID() + crypto.randomUUID();
    const adminName = me.full_name || me.email;
    const { error: impErr } = await admin.from("impersonations").insert({
      admin_email: me.email, admin_name: adminName, target_email: target.email, ticket,
    });
    if (impErr) throw impErr;
    await admin.from("audit_log").insert({
      member_email: me.email, member_name: adminName, action: `Started viewing as ${target.full_name || target.email}`,
    });

    return json({ token_hash: link.properties.hashed_token, ticket });
  } catch (err) {
    console.error("view-as failed", err);
    return json({ error: "Couldn't switch accounts just now. Please try again." }, 500);
  }
});
