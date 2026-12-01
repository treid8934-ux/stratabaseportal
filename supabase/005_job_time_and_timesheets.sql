-- =====================================================================
-- Stratabase Trades Hub — job-specific trade time + staff timesheets
-- (run after 004)
-- =====================================================================

-- ---------- 1. Trade visits can belong to a job ----------
alter table public.jobs add column work_order_id uuid references public.work_orders(id) on delete set null;
create index on public.jobs (work_order_id);

drop function if exists public.job_step(uuid, text);

-- Trade time steps: 'en_route', 'on_site', 'done', 'cancel'.
-- Pass p_work_order to log the visit against one of their jobs.
create or replace function public.job_step(p_property uuid, p_step text, p_work_order uuid default null) returns jobs
language plpgsql security definer set search_path = public as $$
declare m members; j jobs; r numeric; a text := public.acting_admin(); w work_orders;
begin
  select * into m from members where email = public.current_email() and active and role = 'trade';
  if not found then raise exception 'Not allowed'; end if;

  if p_work_order is not null then
    select * into w from work_orders where id = p_work_order;
    if not found or w.trade_id <> m.trade_id then raise exception 'Not allowed'; end if;
    if w.status not in ('open','accepted') and p_step <> 'done' then raise exception 'This job is already %.', w.status; end if;
    p_property := w.property_id;
  end if;
  if not public.has_access(p_property) then raise exception 'Not allowed'; end if;

  select * into j from jobs
  where trade_id = m.trade_id and property_id = p_property and done_at is null
    and work_order_id is not distinct from p_work_order
  order by created_at desc limit 1;
  select hourly_rate into r from trades where id = m.trade_id;

  if p_step in ('en_route','on_site') and p_work_order is not null and w.status = 'open' then
    update work_orders set status = 'accepted', accepted_at = now() where id = p_work_order;
  end if;

  if p_step = 'en_route' then
    if j.id is null then
      insert into jobs (property_id, trade_id, member_email, en_route_at, hourly_rate, acting_admin, work_order_id)
      values (p_property, m.trade_id, m.email, now(), r, a, p_work_order) returning * into j;
    end if;
  elsif p_step = 'on_site' then
    if j.id is null then
      insert into jobs (property_id, trade_id, member_email, on_site_at, hourly_rate, acting_admin, work_order_id)
      values (p_property, m.trade_id, m.email, now(), r, a, p_work_order) returning * into j;
    else
      update jobs set on_site_at = coalesce(on_site_at, now()), acting_admin = coalesce(acting_admin, a)
      where id = j.id returning * into j;
    end if;
  elsif p_step = 'done' then
    if j.id is null then raise exception 'No visit in progress'; end if;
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

revoke execute on function public.job_step(uuid, text, uuid) from public, anon;
grant execute on function public.job_step(uuid, text, uuid) to authenticated;

-- ---------- 2. Staff timesheets ----------
-- One row per block of time. A running timer has ended_at null
-- (running_since set while it's ticking, null while paused).
create table public.staff_time (
  id             uuid primary key default gen_random_uuid(),
  member_email   text not null,
  member_name    text,
  property_id    uuid references public.properties(id) on delete set null,
  work_order_id  uuid references public.work_orders(id) on delete set null,
  task           text,              -- e.g. "Admin", "AGM prep" when not a property
  note           text,              -- what they did
  started_at     timestamptz not null default now(),
  ended_at       timestamptz,
  accumulated_ms bigint not null default 0,
  running_since  timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index on public.staff_time (member_email, started_at desc);
create unique index staff_time_one_running on public.staff_time (member_email) where ended_at is null;

create or replace function public.staff_time_owner() returns trigger
language plpgsql security definer set search_path = public as $$
declare m members;
begin
  select * into m from members where email = public.current_email() and active;
  new.member_email := m.email;
  new.member_name  := coalesce(m.full_name, m.email);
  return new;
end $$;
create trigger staff_time_owner before insert on public.staff_time
  for each row execute function public.staff_time_owner();
create trigger staff_time_touch before update on public.staff_time
  for each row execute function public.touch_updated_at();

alter table public.staff_time enable row level security;
-- Staff see and manage their own time. Main admins see and manage everyone's.
create policy st_read on public.staff_time for select to authenticated
  using (public.is_admin() and (member_email = public.current_email() or public.is_owner()));
create policy st_insert on public.staff_time for insert to authenticated
  with check (public.is_admin() and member_email = public.current_email());
create policy st_update on public.staff_time for update to authenticated
  using (public.is_admin() and (member_email = public.current_email() or public.is_owner()))
  with check (public.is_admin() and (member_email = public.current_email() or public.is_owner()));
create policy st_delete on public.staff_time for delete to authenticated
  using (public.is_admin() and (member_email = public.current_email() or public.is_owner()));

revoke all on public.staff_time from anon;
grant select, insert, update, delete on public.staff_time to authenticated;
grant all on public.staff_time to service_role;
revoke execute on function public.staff_time_owner() from public, anon, authenticated;
