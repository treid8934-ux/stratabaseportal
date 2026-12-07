-- =====================================================================
-- Stratabase Trades Hub — photos on a job when it's created (run after 009)
-- The person creating a job can attach photos (the leak, the damage, where
-- the meter is…) so the trade sees them before heading out.
-- Files go in the private job-photos bucket under "<property id>/job-<job id>/",
-- so the existing storage rules (admins, or trades with access to that
-- property) already cover who can view them.
-- =====================================================================

create table public.work_order_photos (
  id            uuid primary key default gen_random_uuid(),
  work_order_id uuid not null references public.work_orders(id) on delete cascade,
  property_id   uuid not null references public.properties(id) on delete cascade,
  path          text not null,
  added_by_name text,
  created_at    timestamptz not null default now()
);
create index on public.work_order_photos (work_order_id);

-- Who added it (can't be faked by the app).
create or replace function public.work_order_photo_stamp() returns trigger
language plpgsql security definer set search_path = public as $$
declare m members;
begin
  select * into m from members where email = public.current_email() and active;
  new.added_by_name := public.actor_name(m);
  new.created_at := now();
  return new;
end $$;
create trigger work_order_photos_stamp before insert on public.work_order_photos
  for each row execute function public.work_order_photo_stamp();
revoke execute on function public.work_order_photo_stamp() from public, anon, authenticated;

alter table public.work_order_photos enable row level security;

-- Admins see all; a trade sees the photos on jobs sent to them.
create policy wophotos_read on public.work_order_photos for select to authenticated
  using (
    public.is_admin() or exists (
      select 1 from public.work_orders w
      where w.id = work_order_id and w.trade_id = public.my_trade_id()
    )
  );
-- Only admins/staff add them, and the property must match the job's.
create policy wophotos_insert on public.work_order_photos for insert to authenticated
  with check (
    public.is_admin() and exists (
      select 1 from public.work_orders w
      where w.id = work_order_id and w.property_id = work_order_photos.property_id
    )
  );
create policy wophotos_delete on public.work_order_photos for delete to authenticated
  using (public.is_admin());

revoke all on public.work_order_photos from anon;
grant select, insert, delete on public.work_order_photos to authenticated;
grant all on public.work_order_photos to service_role;
