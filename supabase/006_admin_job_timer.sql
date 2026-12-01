-- =====================================================================
-- Stratabase Trades Hub — admins can run a job's timer for the trade
-- (run after 005). The visit is logged against the job's trade and
-- marked with the admin's name in acting_admin.
-- =====================================================================

create or replace function public.admin_visit_step(p_work_order uuid, p_step text) returns jobs
language plpgsql security definer set search_path = public as $$
declare m members; w work_orders; j jobs; r numeric;
begin
  select * into m from members where email = public.current_email() and active and role in ('owner','staff');
  if not found then raise exception 'Not allowed'; end if;
  select * into w from work_orders where id = p_work_order;
  if not found then raise exception 'Not found'; end if;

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
    return null;
  else
    raise exception 'Unknown step';
  end if;
  return j;
end $$;

revoke execute on function public.admin_visit_step(uuid, text) from public, anon;
grant execute on function public.admin_visit_step(uuid, text) to authenticated;
