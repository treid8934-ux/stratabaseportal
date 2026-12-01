-- =====================================================================
-- Stratabase Trades Hub — Job requests (run after 003)
-- An admin creates a job for a trade at a property. It shows in the trade's
-- app straight away and stays open until they mark it complete.
-- =====================================================================

create table public.work_orders (
  id                 uuid primary key default gen_random_uuid(),
  property_id        uuid not null references public.properties(id) on delete cascade,
  trade_id           uuid not null references public.trades(id) on delete cascade,
  title              text not null,
  description        text,
  priority           text not null default 'normal' check (priority in ('normal','urgent')),
  due_date           date,
  status             text not null default 'open' check (status in ('open','accepted','completed','cancelled')),
  created_by_email   text,
  created_by_name    text,
  created_at         timestamptz not null default now(),
  accepted_at        timestamptz,
  completed_at       timestamptz,
  completed_by_name  text,
  completion_note    text,
  completion_note_id uuid references public.job_notes(id) on delete set null,
  updated_at         timestamptz not null default now()
);
create index on public.work_orders (trade_id, status);
create index on public.work_orders (property_id, created_at desc);

-- Who created it (can't be faked by the app).
create or replace function public.work_order_creator() returns trigger
language plpgsql security definer set search_path = public as $$
declare m members;
begin
  select * into m from members where email = public.current_email() and active;
  new.created_by_email := m.email;
  new.created_by_name  := public.actor_name(m);
  new.created_at := now(); new.updated_at := now();
  new.status := 'open'; new.accepted_at := null; new.completed_at := null;
  return new;
end $$;
create trigger work_orders_creator before insert on public.work_orders
  for each row execute function public.work_order_creator();
create trigger work_orders_touch before update on public.work_orders
  for each row execute function public.touch_updated_at();

alter table public.work_orders enable row level security;
-- Admins: everything. Trades: read their own; changes only through work_order_action().
create policy wo_read on public.work_orders for select to authenticated
  using (public.is_admin() or trade_id = public.my_trade_id());
create policy wo_insert on public.work_orders for insert to authenticated
  with check (public.is_admin());
create policy wo_update on public.work_orders for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy wo_delete on public.work_orders for delete to authenticated
  using (public.is_admin());

revoke all on public.work_orders from anon;
grant select, insert, update, delete on public.work_orders to authenticated;
grant all on public.work_orders to service_role;

-- Accept / complete (trade or admin), reopen / cancel (admin).
-- Completing also adds the note to the property's job notes, and returns
-- that note's id so photos can be attached to it.
create or replace function public.work_order_action(p_id uuid, p_action text, p_note text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare m members; w work_orders; note_id uuid; body text;
begin
  select * into m from members where email = public.current_email() and active;
  if not found then raise exception 'Not allowed'; end if;
  select * into w from work_orders where id = p_id for update;
  if not found then raise exception 'Not found'; end if;
  if not (m.role in ('owner','staff') or (m.trade_id = w.trade_id and public.my_trade_id() = w.trade_id)) then
    raise exception 'Not allowed';
  end if;

  if p_action = 'accept' then
    if w.status <> 'open' then raise exception 'This job has already been %.', w.status; end if;
    update work_orders set status = 'accepted', accepted_at = now() where id = p_id;

  elsif p_action = 'complete' then
    if w.status not in ('open','accepted') then raise exception 'This job is already %.', w.status; end if;
    body := '✅ Completed job: ' || w.title || coalesce(E'\n' || nullif(trim(p_note), ''), '');
    insert into job_notes (property_id, body) values (w.property_id, body) returning id into note_id;
    update work_orders set status = 'completed', completed_at = now(),
           accepted_at = coalesce(accepted_at, now()),
           completed_by_name = public.actor_name(m),
           completion_note = nullif(trim(p_note), ''), completion_note_id = note_id
     where id = p_id;
    return note_id;

  elsif p_action in ('reopen','cancel') then
    if m.role not in ('owner','staff') then raise exception 'Not allowed'; end if;
    update work_orders set status = case when p_action = 'reopen' then 'open' else 'cancelled' end,
           completed_at = null, completed_by_name = null
     where id = p_id;
  else
    raise exception 'Unknown action';
  end if;
  return null;
end $$;

revoke execute on function public.work_order_action(uuid, text, text) from public, anon;
grant execute on function public.work_order_action(uuid, text, text) to authenticated;
revoke execute on function public.work_order_creator() from public, anon, authenticated;

alter publication supabase_realtime add table public.work_orders;
