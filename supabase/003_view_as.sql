-- =====================================================================
-- Strata Base Trades Hub — "View as" for main admins (run after 002)
-- A main admin can switch into any account to see and act as them.
-- Everything done while viewing as someone is recorded as
-- "<person> (by <admin>)" so the audit trail stays honest.
-- =====================================================================

create table public.impersonations (
  id           uuid primary key default gen_random_uuid(),
  admin_email  text not null,
  admin_name   text,
  target_email text not null,
  ticket       text unique,     -- one-time, claimed right after switching
  session_id   text unique,     -- the switched-into login session
  started_at   timestamptz not null default now(),
  ended_at     timestamptz
);
alter table public.impersonations enable row level security;
revoke all on public.impersonations from anon, authenticated;
grant all on public.impersonations to service_role;
grant select on public.impersonations to authenticated;
create policy impersonations_read on public.impersonations for select to authenticated
  using (public.is_owner());

alter table public.jobs add column acting_admin text;

-- Name of the admin behind this session, if it's a "view as" session.
create or replace function public.acting_admin() returns text
language sql stable security definer set search_path = public as $$
  select coalesce(admin_name, admin_email) from impersonations
  where session_id is not null and session_id = auth.jwt() ->> 'session_id' and ended_at is null
  limit 1
$$;

-- Called by the browser straight after switching, to tag this session.
create or replace function public.claim_impersonation(p_ticket text) returns void
language plpgsql security definer set search_path = public as $$
begin
  update impersonations
     set session_id = auth.jwt() ->> 'session_id', ticket = null
   where ticket = p_ticket and target_email = public.current_email()
     and session_id is null and started_at > now() - interval '5 minutes';
  if not found then raise exception 'Not allowed'; end if;
end $$;

-- Called when the admin goes back to their own account.
create or replace function public.end_impersonation() returns void
language plpgsql security definer set search_path = public as $$
declare i impersonations;
begin
  update impersonations set ended_at = now()
   where session_id = auth.jwt() ->> 'session_id' and ended_at is null
  returning * into i;
  if found then
    insert into audit_log (member_email, member_name, action)
    values (i.admin_email, i.admin_name, 'Stopped viewing as ' || i.target_email);
  end if;
end $$;

-- Name to record: "Pete" normally, "Pete (by Tom)" while viewing as.
create or replace function public.actor_name(m members) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(m.full_name, m.email) ||
         coalesce(' (by ' || public.acting_admin() || ')', '')
$$;

create or replace function public.reveal_code(p_property uuid) returns text
language plpgsql security definer set search_path = public as $$
declare m members; v text;
begin
  select * into m from members where email = public.current_email() and active;
  if not found then raise exception 'Not allowed'; end if;
  if not (m.role in ('owner','staff') or public.has_access(p_property)) then
    raise exception 'Not allowed';
  end if;
  select key_safe_code into v from property_secrets where property_id = p_property;
  insert into audit_log (property_id, trade_id, member_email, member_name, action)
  values (p_property, m.trade_id, m.email, public.actor_name(m), 'Revealed key safe code');
  return coalesce(v, '');
end $$;

create or replace function public.set_code(p_property uuid, p_code text) returns void
language plpgsql security definer set search_path = public as $$
declare m members;
begin
  select * into m from members where email = public.current_email() and active and role in ('owner','staff');
  if not found then raise exception 'Not allowed'; end if;
  insert into property_secrets (property_id, key_safe_code, updated_at, updated_by)
  values (p_property, nullif(trim(p_code), ''), now(), m.email)
  on conflict (property_id) do update
    set key_safe_code = excluded.key_safe_code, updated_at = now(), updated_by = m.email;
  update properties set code_changed_at = now() where id = p_property;
  insert into audit_log (property_id, member_email, member_name, action)
  values (p_property, m.email, public.actor_name(m), 'Changed key safe code');
end $$;

create or replace function public.job_note_author() returns trigger
language plpgsql security definer set search_path = public as $$
declare m members;
begin
  select * into m from members where email = public.current_email() and active;
  new.author_email := m.email;
  new.author_name  := public.actor_name(m);
  new.trade_id     := m.trade_id;
  new.created_at   := now();
  return new;
end $$;

create or replace function public.job_step(p_property uuid, p_step text) returns jobs
language plpgsql security definer set search_path = public as $$
declare m members; j jobs; r numeric; a text := public.acting_admin();
begin
  select * into m from members where email = public.current_email() and active and role = 'trade';
  if not found or not public.has_access(p_property) then raise exception 'Not allowed'; end if;

  select * into j from jobs
  where trade_id = m.trade_id and property_id = p_property and done_at is null
  order by created_at desc limit 1;
  select hourly_rate into r from trades where id = m.trade_id;

  if p_step = 'en_route' then
    if j.id is null then
      insert into jobs (property_id, trade_id, member_email, en_route_at, hourly_rate, acting_admin)
      values (p_property, m.trade_id, m.email, now(), r, a) returning * into j;
    end if;
  elsif p_step = 'on_site' then
    if j.id is null then
      insert into jobs (property_id, trade_id, member_email, on_site_at, hourly_rate, acting_admin)
      values (p_property, m.trade_id, m.email, now(), r, a) returning * into j;
    else
      update jobs set on_site_at = coalesce(on_site_at, now()), acting_admin = coalesce(acting_admin, a)
      where id = j.id returning * into j;
    end if;
  elsif p_step = 'done' then
    if j.id is null then raise exception 'No job in progress'; end if;
    update jobs set on_site_at = coalesce(on_site_at, now()), done_at = now(), acting_admin = coalesce(acting_admin, a)
    where id = j.id returning * into j;
  elsif p_step = 'cancel' then
    if j.id is not null then delete from jobs where id = j.id; end if;
    return null;
  else
    raise exception 'Unknown step';
  end if;
  return j;
end $$;

revoke execute on function public.acting_admin() from public, anon;
revoke execute on function public.claim_impersonation(text) from public, anon;
revoke execute on function public.end_impersonation() from public, anon;
revoke execute on function public.actor_name(members) from public, anon, authenticated;
revoke execute on function public.job_note_author() from public, anon, authenticated;
grant execute on function public.acting_admin() to authenticated;
grant execute on function public.claim_impersonation(text) to authenticated;
grant execute on function public.end_impersonation() to authenticated;
