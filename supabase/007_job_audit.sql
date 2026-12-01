-- =====================================================================
-- Stratabase Trades Hub — audit trail for jobs and time (run after 006)
-- Logged in the database so nothing can skip it:
--   jobs created / edited / status changed / deleted,
--   admins running a trade's timer, admins editing or deleting visits.
-- =====================================================================

-- Write one audit entry as whoever is logged in.
create or replace function public.audit(p_action text, p_property uuid default null, p_trade uuid default null)
returns void language plpgsql security definer set search_path = public as $$
declare m members;
begin
  select * into m from members where email = public.current_email() and active;
  insert into audit_log (property_id, trade_id, member_email, member_name, action)
  values (p_property, p_trade, coalesce(m.email, 'system'),
          case when m.id is null then 'System' else public.actor_name(m) end, p_action);
end $$;

create or replace function public.audit_skipped() returns boolean
language sql stable as $$ select coalesce(current_setting('hub.skip_audit', true), '') = 'on' $$;

create or replace function public.trade_name(p_trade uuid) returns text
language sql stable security definer set search_path = public as $$
  select business_name from trades where id = p_trade
$$;

-- ---------- jobs (work orders) ----------
create or replace function public.work_orders_audit() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.audit_skipped() then return null; end if;
  if tg_op = 'INSERT' then
    perform public.audit('Created job: ' || new.title || ' → ' || coalesce(public.trade_name(new.trade_id), 'trade'), new.property_id, new.trade_id);
  elsif tg_op = 'UPDATE' then
    if new.status is distinct from old.status then
      perform public.audit(case new.status
          when 'accepted' then 'Job accepted: '
          when 'completed' then 'Job completed: '
          when 'cancelled' then 'Job cancelled: '
          else 'Job reopened: ' end || new.title, new.property_id, new.trade_id);
    elsif (new.title, new.description, new.priority, new.due_date, new.trade_id, new.property_id)
          is distinct from (old.title, old.description, old.priority, old.due_date, old.trade_id, old.property_id) then
      perform public.audit('Edited job: ' || new.title ||
        case when new.trade_id is distinct from old.trade_id then ' (now → ' || coalesce(public.trade_name(new.trade_id), 'trade') || ')' else '' end,
        new.property_id, new.trade_id);
    end if;
  elsif tg_op = 'DELETE' then
    perform public.audit('Deleted job: ' || old.title, old.property_id, old.trade_id);
  end if;
  return null;
end $$;
create trigger work_orders_audit after insert or update or delete on public.work_orders
  for each row execute function public.work_orders_audit();

-- ---------- visits edited / deleted by admins ----------
create or replace function public.visits_audit() returns trigger
language plpgsql security definer set search_path = public as $$
declare t text; w text;
begin
  if public.audit_skipped() or not public.is_admin() then return null; end if;
  t := coalesce(public.trade_name(coalesce(new.trade_id, old.trade_id)), 'trade');
  select ': ' || title into w from work_orders where id = coalesce(new.work_order_id, old.work_order_id);
  if tg_op = 'UPDATE' then
    if (new.en_route_at, new.on_site_at, new.done_at, new.hourly_rate) is distinct from (old.en_route_at, old.on_site_at, old.done_at, old.hourly_rate) then
      perform public.audit('Edited visit times for ' || t || coalesce(w, ''), new.property_id, new.trade_id);
    end if;
  elsif tg_op = 'DELETE' then
    perform public.audit('Deleted visit for ' || t || coalesce(w, ''), old.property_id, old.trade_id);
  end if;
  return null;
end $$;
create trigger visits_audit after update or delete on public.jobs
  for each row execute function public.visits_audit();

-- ---------- admin running a trade's timer: log each step ----------
create or replace function public.admin_visit_step(p_work_order uuid, p_step text) returns jobs
language plpgsql security definer set search_path = public as $$
declare m members; w work_orders; j jobs; r numeric; tn text;
begin
  select * into m from members where email = public.current_email() and active and role in ('owner','staff');
  if not found then raise exception 'Not allowed'; end if;
  select * into w from work_orders where id = p_work_order;
  if not found then raise exception 'Not found'; end if;
  tn := coalesce(public.trade_name(w.trade_id), 'trade');
  perform set_config('hub.skip_audit', 'on', true);   -- one clear entry below instead of row-level noise

  select * into j from jobs
  where trade_id = w.trade_id and work_order_id = w.id and done_at is null
  order by created_at desc limit 1;
  select hourly_rate into r from trades where id = w.trade_id;

  if p_step in ('en_route','on_site') and w.status = 'open' then
    update work_orders set status = 'accepted', accepted_at = now() where id = w.id;
  end if;

  if p_step = 'en_route' then
    if j.id is null then
      insert into jobs (property_id, trade_id, member_email, en_route_at, hourly_rate, acting_admin, work_order_id)
      values (w.property_id, w.trade_id, m.email, now(), r, coalesce(m.full_name, m.email), w.id) returning * into j;
    end if;
  elsif p_step = 'on_site' then
    if j.id is null then
      insert into jobs (property_id, trade_id, member_email, on_site_at, hourly_rate, acting_admin, work_order_id)
      values (w.property_id, w.trade_id, m.email, now(), r, coalesce(m.full_name, m.email), w.id) returning * into j;
    else
      update jobs set on_site_at = coalesce(on_site_at, now()) where id = j.id returning * into j;
    end if;
  elsif p_step = 'done' then
    if j.id is null then raise exception 'No visit in progress'; end if;
    update jobs set on_site_at = coalesce(on_site_at, now()), done_at = now() where id = j.id returning * into j;
  elsif p_step = 'cancel' then
    if j.id is not null then delete from jobs where id = j.id; end if;
  else
    raise exception 'Unknown step';
  end if;

  perform set_config('hub.skip_audit', 'off', true);
  perform public.audit(case p_step
      when 'en_route' then 'Started timer for ' || tn || ' (heading there): '
      when 'on_site'  then 'Marked ' || tn || ' on site: '
      when 'done'     then 'Finished timer for ' || tn || ': '
      else 'Cancelled timer for ' || tn || ': ' end || w.title, w.property_id, w.trade_id);
  if p_step = 'cancel' then return null; end if;
  return j;
end $$;

-- ---------- delete a job, optionally with its time ----------
create or replace function public.delete_work_order(p_id uuid, p_delete_time boolean default false) returns int
language plpgsql security definer set search_path = public as $$
declare m members; w work_orders; n int := 0;
begin
  select * into m from members where email = public.current_email() and active and role in ('owner','staff');
  if not found then raise exception 'Not allowed'; end if;
  select * into w from work_orders where id = p_id;
  if not found then raise exception 'Not found'; end if;

  perform set_config('hub.skip_audit', 'on', true);
  if p_delete_time then
    delete from jobs where work_order_id = p_id;
    get diagnostics n = row_count;
  end if;
  delete from work_orders where id = p_id;
  perform set_config('hub.skip_audit', 'off', true);

  perform public.audit('Deleted job: ' || w.title ||
    case when p_delete_time and n > 0 then ' — and its time (' || n || ' visit' || case when n = 1 then '' else 's' end || ')'
         when not p_delete_time then ' — time kept'
         else '' end,
    w.property_id, w.trade_id);
  return n;
end $$;

revoke execute on function public.audit(text, uuid, uuid) from public, anon, authenticated;
revoke execute on function public.trade_name(uuid) from public, anon;
revoke execute on function public.work_orders_audit() from public, anon, authenticated;
revoke execute on function public.visits_audit() from public, anon, authenticated;
revoke execute on function public.delete_work_order(uuid, boolean) from public, anon;
grant execute on function public.delete_work_order(uuid, boolean) to authenticated;
grant execute on function public.trade_name(uuid) to authenticated;
