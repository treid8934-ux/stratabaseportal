// pin-login: checks email + PIN, then hands back a one-time token the
// browser swaps for a normal Supabase session. No emails are sent.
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
    const { email, pin } = await req.json();
    const e = String(email ?? "").trim().toLowerCase();
    const p = String(pin ?? "").trim();
    if (!e || !/^(\d{4}|\d{6})$/.test(p)) return json({ error: "Enter your email and your 4 or 6 digit PIN." }, 400);

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: check, error: checkErr } = await admin.rpc("check_pin", { p_email: e, p_pin: p });
    if (checkErr) throw checkErr;
    if (!check?.ok) {
      if (check?.locked_until) {
        return json({ error: "Too many wrong tries. This login is locked for now.", locked_until: check.locked_until }, 429);
      }
      return json({ error: "Email or PIN is incorrect." }, 401);
    }

    // Make sure there's a sign-in account for this email (first login only).
    const { error: createErr } = await admin.auth.admin.createUser({ email: e, email_confirm: true });
    if (createErr && !/already|registered|exists/i.test(createErr.message)) throw createErr;

    // A one-time token for this browser. generateLink does NOT send an email.
    const { data: link, error: linkErr } = await admin.auth.admin.generateLink({ type: "magiclink", email: e });
    if (linkErr) throw linkErr;

    return json({ token_hash: link.properties.hashed_token });
  } catch (err) {
    console.error("pin-login failed", err);
    return json({ error: "Couldn't log in just now. Please try again." }, 500);
  }
});
