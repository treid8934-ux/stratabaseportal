-- =====================================================================
-- Stratabase Trades Hub — hub email connection (run after 008)
-- The hub sends as ONE Microsoft 365 account (trades@stratabase.au) using
-- delegated permission. Its sign-in token is kept here, locked away:
-- no policies, so only the server functions can read it.
-- =====================================================================
create table public.mail_connection (
  id            int primary key default 1 check (id = 1),
  account       text not null,
  refresh_token text not null,
  connected_at  timestamptz not null default now(),
  connected_by  text,
  last_used_at  timestamptz
);
alter table public.mail_connection enable row level security;
revoke all on public.mail_connection from anon, authenticated;
grant all on public.mail_connection to service_role;

-- One-time "state" values for the Microsoft sign-in (stops forged callbacks).
create table public.mail_oauth_state (
  state       text primary key,
  admin_email text not null,
  created_at  timestamptz not null default now()
);
alter table public.mail_oauth_state enable row level security;
revoke all on public.mail_oauth_state from anon, authenticated;
grant all on public.mail_oauth_state to service_role;
