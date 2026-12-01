-- =====================================================================
-- Strata Base Trades Hub — PIN login (run after setup.sql)
-- Personal link → person sets a 4 or 6 digit PIN → email + PIN to log in.
-- No emails are sent by Supabase.
-- =====================================================================

-- Login secrets live in their own locked table (no policies: nobody can
-- read it through the API; only the functions below touch it).
create table public.member_credentials (
  member_id         uuid primary key references public.members(id) on delete cascade,
  pin_hash          text,           -- bcrypt hash, never the PIN itself
  pin_set_at        timestamptz,
  invite_token_hash text unique,    -- sha256 of the personal link token
  invite_expires_at timestamptz,
  failed_attempts   int not null default 0,
  locked_until      timestamptz,
  last_login_at     timestamptz
);
alter table public.member_credentials enable row level security;
revoke all on public.member_credentials from anon, authenticated;

-- Admin makes a personal link. Owner: anyone. Staff: trade logins only.
-- p_reset = true also wipes the old PIN (forgotten or compromised PIN).
create or replace function public.create_invite(p_member uuid, p_reset boolean default false)
returns text language plpgsql security definer set search_path = public, extensions as $$
declare t members; tok text;
begin
  select * into t from members where id = p_member;
  if not found then raise exception 'Not found'; end if;
  if not (public.is_owner() or (public.is_admin() and t.role = 'trade')) then
    raise exception 'Not allowed';
  end if;
  tok := encode(gen_random_bytes(24), 'hex');
  insert into member_credentials (member_id, invite_token_hash, invite_expires_at)
  values (p_member, encode(digest(tok, 'sha256'), 'hex'), now() + interval '14 days')
  on conflict (member_id) do update
    set invite_token_hash = excluded.invite_token_hash,
        invite_expires_at = excluded.invite_expires_at,
        pin_hash   = case when p_reset then null else member_credentials.pin_hash end,
        pin_set_at = case when p_reset then null else member_credentials.pin_set_at end;
  return tok;
end $$;

-- The set-PIN page looks up who the link is for.
create or replace function public.invite_info(p_token text)
returns table (email text, full_name text, has_pin boolean)
language sql stable security definer set search_path = public, extensions as $$
  select m.email, m.full_name, c.pin_hash is not null
  from member_credentials c join members m on m.id = c.member_id
  where c.invite_token_hash = encode(digest(p_token, 'sha256'), 'hex')
    and c.invite_expires_at > now() and m.active
$$;

-- The person chooses their PIN. The link stops working once used.
create or replace function public.set_pin(p_token text, p_pin text)
returns text language plpgsql security definer set search_path = public, extensions as $$
declare c member_credentials; m members;
begin
  if p_pin !~ '^([0-9]{4}|[0-9]{6})$' then raise exception 'Your PIN must be 4 or 6 numbers.'; end if;
  select * into c from member_credentials
  where invite_token_hash = encode(digest(p_token, 'sha256'), 'hex') and invite_expires_at > now();
  if not found then raise exception 'This link has expired or has already been used. Ask the office for a new one.'; end if;
  select * into m from members where id = c.member_id and active;
  if not found then raise exception 'This login has been switched off. Contact the office.'; end if;
  update member_credentials
     set pin_hash = crypt(p_pin, gen_salt('bf', 10)), pin_set_at = now(),
         invite_token_hash = null, invite_expires_at = null,
         failed_attempts = 0, locked_until = null
   where member_id = c.member_id;
  return m.email;
end $$;

-- Checks email + PIN. Called only by the pin-login server function.
-- Every 5 wrong tries locks the login: 15 min, then 30, 60 … up to 24 h.
create or replace function public.check_pin(p_email text, p_pin text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare m members; c member_credentials; mins int;
begin
  select * into m from members where email = lower(trim(p_email)) and active;
  if not found then return jsonb_build_object('ok', false); end if;
  select * into c from member_credentials where member_id = m.id for update;
  if not found or c.pin_hash is null then return jsonb_build_object('ok', false); end if;
  if c.locked_until is not null and c.locked_until > now() then
    return jsonb_build_object('ok', false, 'locked_until', c.locked_until);
  end if;
  if c.pin_hash = crypt(p_pin, c.pin_hash) then
    update member_credentials set failed_attempts = 0, locked_until = null, last_login_at = now()
     where member_id = m.id;
    return jsonb_build_object('ok', true, 'email', m.email);
  end if;
  c.failed_attempts := c.failed_attempts + 1;
  if c.failed_attempts % 5 = 0 then
    mins := least(15 * (2 ^ least(c.failed_attempts / 5 - 1, 7))::int, 1440);
    update member_credentials set failed_attempts = c.failed_attempts,
           locked_until = now() + make_interval(mins => mins)
     where member_id = m.id;
    return jsonb_build_object('ok', false, 'locked_until', now() + make_interval(mins => mins));
  end if;
  update member_credentials set failed_attempts = c.failed_attempts where member_id = m.id;
  return jsonb_build_object('ok', false);
end $$;

-- Admin screens show whether each person has set a PIN, etc.
create or replace function public.member_login_status()
returns table (member_id uuid, pin_set boolean, invite_expires_at timestamptz, last_login_at timestamptz, locked_until timestamptz)
language sql stable security definer set search_path = public as $$
  select c.member_id, c.pin_hash is not null, c.invite_expires_at, c.last_login_at, c.locked_until
  from member_credentials c where public.is_admin()
$$;

revoke execute on function public.create_invite(uuid, boolean) from public, anon;
revoke execute on function public.invite_info(text) from public;
revoke execute on function public.set_pin(text, text) from public;
revoke execute on function public.check_pin(text, text) from public, anon, authenticated;
revoke execute on function public.member_login_status() from public, anon;
grant execute on function public.create_invite(uuid, boolean) to authenticated;
grant execute on function public.invite_info(text) to anon, authenticated;
grant execute on function public.set_pin(text, text) to anon, authenticated;
grant execute on function public.check_pin(text, text) to service_role;
grant execute on function public.member_login_status() to authenticated;

-- The old "is this email set up?" check is no longer needed.
drop function if exists public.is_invited(text);

revoke all on public.member_credentials from anon, authenticated;
grant all on public.member_credentials to service_role;
