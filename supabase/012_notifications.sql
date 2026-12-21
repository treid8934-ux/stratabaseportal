-- =====================================================================
-- Stratabase Trades Hub — phone notifications (run after 011)
-- Locked away: no policies, so only the "push" server function can read
-- or change these.
-- =====================================================================
-- The hub's own notification keys. The push function makes them on first use.
create table public.push_keys (
  id          int primary key default 1 check (id = 1),
  public_key  text not null,
  private_key text not null,
  created_at  timestamptz not null default now()
);
alter table public.push_keys enable row level security;
revoke all on public.push_keys from anon, authenticated;
grant all on public.push_keys to service_role;

-- One row per phone or computer that has notifications turned on.
create table public.push_devices (
  endpoint   text primary key,
  member_id  uuid not null references public.members(id) on delete cascade,
  p256dh     text not null,
  auth       text not null,
  created_at timestamptz not null default now()
);
create index push_devices_member on public.push_devices (member_id);
alter table public.push_devices enable row level security;
revoke all on public.push_devices from anon, authenticated;
grant all on public.push_devices to service_role;
