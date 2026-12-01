-- =====================================================================
-- Strata Base Trades Hub — Supabase setup script
-- Run this ONCE in Supabase: SQL Editor → New query → paste → Run.
--
-- BEFORE YOU RUN IT: scroll to the bottom ("STEP 7 — first users") and
-- put in your dad's real email address (and Charlie's).
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- STEP 1 — tables
-- ---------------------------------------------------------------------

-- Trade businesses (plumber, electrician, ...). Admin-only directory.
create table public.trades (
  id               uuid primary key default gen_random_uuid(),
  business_name    text not null,
  contact_name     text,
  phone            text,
  email            text,
  website          text,
  trade_type       text,
  licence_number   text,
  insurance_expiry date,
  hourly_rate      numeric(10,2),
  admin_notes      text,
  active           boolean not null default true,
  created_at       timestamptz not null default now()
);

-- Everyone who can log in: owner (main admin), staff, or a trade login.
create table public.members (
  id         uuid primary key default gen_random_uuid(),
  email      text not null unique check (email = lower(email)),
  full_name  text,
  role       text not null check (role in ('owner','staff','trade')),
  trade_id   uuid references public.trades(id) on delete cascade,
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  check ((role = 'trade') = (trade_id is not null))
);

-- Properties (the "file note"). The key safe code is NOT stored here.
create table public.properties (
  id                    uuid primary key default gen_random_uuid(),
  name                  text not null,
  address               text not null,
  suburb                text,
  postcode              text,
  key_safe_location     text,
  strata_manager_name   text,
  strata_manager_phone  text,
  strata_manager_email  text,
  site_rules            text,
  emergency_info        text,
  general_notes         text,
  history               text,
  code_changed_at       timestamptz,
  archived              boolean not null default false,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

-- Key safe codes live in their own locked table. Nobody can read it
-- directly — only through reveal_code(), which logs every view.
create table public.property_secrets (
  property_id   uuid primary key references public.properties(id) on delete cascade,
  key_safe_code text,
  updated_at    timestamptz not null default now(),
  updated_by    text
);

-- Which trade can get into which property (optionally until a date).
create table public.access (
  id          uuid primary key default gen_random_uuid(),
  trade_id    uuid not null references public.trades(id) on delete cascade,
  property_id uuid not null references public.properties(id) on delete cascade,
  expires_at  timestamptz,
  granted_by  text,
  created_at  timestamptz not null default now(),
  unique (trade_id, property_id)
);

-- Photos of where the key safe is (uploaded by admins).
create table public.property_photos (
  id          uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  path        text not null,
  caption     text,
  created_at  timestamptz not null default now()
);

-- Notes added after a visit (by trades or admins).
create table public.job_notes (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null references public.properties(id) on delete cascade,
  trade_id     uuid references public.trades(id) on delete set null,
  author_email text,
  author_name  text,
  body         text not null,
  created_at   timestamptz not null default now()
);

create table public.job_note_photos (
  id          uuid primary key default gen_random_uuid(),
  note_id     uuid not null references public.job_notes(id) on delete cascade,
  property_id uuid not null references public.properties(id) on delete cascade,
  kind        text not null check (kind in ('before','after')),
  path        text not null,
  created_at  timestamptz not null default now()
);

-- Jobs: en route → on site → done, with the trade's rate at the time.
create table public.jobs (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null references public.properties(id) on delete cascade,
  trade_id     uuid not null references public.trades(id) on delete cascade,
  member_email text,
  en_route_at  timestamptz,
  on_site_at   timestamptz,
  done_at      timestamptz,
  hourly_rate  numeric(10,2),
  created_at   timestamptz not null default now()
);

-- Who revealed or changed a key safe code, and when.
create table public.audit_log (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid references public.properties(id) on delete set null,
  trade_id     uuid references public.trades(id) on delete set null,
  member_email text,
  member_name  text,
  action       text not null,
  created_at   timestamptz not null default now()
);

-- Single row of app settings.
create table public.app_settings (
  id                   int primary key default 1 check (id = 1),
  code_reminder_months int not null default 6
);
insert into public.app_settings (id) values (1);

create index on public.access (property_id);
create index on public.job_notes (property_id, created_at desc);
create index on public.jobs (property_id, created_at desc);
create index on public.jobs (trade_id, created_at desc);
create index on public.audit_log (created_at desc);

-- ---------------------------------------------------------------------
-- STEP 2 — helper functions (who is logged in, and what can they do)
-- ---------------------------------------------------------------------

create or replace function public.current_email() returns text
language sql stable set search_path = public as $$
  select lower(coalesce(auth.jwt() ->> 'email', ''))
$$;

create or replace function public.my_role() returns text
language sql stable security definer set search_path = public as $$
  select role from members where email = public.current_email() and active
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.my_role() in ('owner','staff'), false)
$$;

create or replace function public.is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.my_role() = 'owner', false)
$$;

create or replace function public.my_trade_id() returns uuid
language sql stable security definer set search_path = public as $$
  select m.trade_id from members m join trades t on t.id = m.trade_id
  where m.email = public.current_email() and m.active and m.role = 'trade' and t.active
$$;

-- True if the logged-in trade currently has (unexpired) access.
create or replace function public.has_access(p_property uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from access a join properties p on p.id = a.property_id
    where a.property_id = p_property
      and a.trade_id = public.my_trade_id()
      and not p.archived
      and (a.expires_at is null or a.expires_at > now())
  )
$$;

-- Same, for storage paths ("<property id>/...").
create or replace function public.has_access_text(p_folder text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from properties where id::text = p_folder and public.has_access(id))
$$;

-- Lets the login screen check an email is set up before sending a link.
create or replace function public.is_invited(p_email text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from members where email = lower(trim(p_email)) and active)
$$;

-- ---------------------------------------------------------------------
-- STEP 3 — actions that need extra protection
-- ---------------------------------------------------------------------

-- Reveal a key safe code. Logs every reveal (trades and admins).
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
  values (p_property, m.trade_id, m.email, m.full_name, 'Revealed key safe code');
  return coalesce(v, '');
end $$;

-- Change a key safe code (admins only).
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
  values (p_property, m.email, m.full_name, 'Changed key safe code');
end $$;

-- Trade job steps: 'en_route', 'on_site', 'done', 'cancel'.
create or replace function public.job_step(p_property uuid, p_step text) returns jobs
language plpgsql security definer set search_path = public as $$
declare m members; j jobs; r numeric;
begin
  select * into m from members where email = public.current_email() and active and role = 'trade';
  if not found or not public.has_access(p_property) then raise exception 'Not allowed'; end if;

  select * into j from jobs
  where trade_id = m.trade_id and property_id = p_property and done_at is null
  order by created_at desc limit 1;
  select hourly_rate into r from trades where id = m.trade_id;

  if p_step = 'en_route' then
    if j.id is null then
      insert into jobs (property_id, trade_id, member_email, en_route_at, hourly_rate)
      values (p_property, m.trade_id, m.email, now(), r) returning * into j;
    end if;
  elsif p_step = 'on_site' then
    if j.id is null then
      insert into jobs (property_id, trade_id, member_email, on_site_at, hourly_rate)
      values (p_property, m.trade_id, m.email, now(), r) returning * into j;
    else
      update jobs set on_site_at = coalesce(on_site_at, now()) where id = j.id returning * into j;
    end if;
  elsif p_step = 'done' then
    if j.id is null then raise exception 'No job in progress'; end if;
    update jobs set on_site_at = coalesce(on_site_at, now()), done_at = now()
    where id = j.id returning * into j;
  elsif p_step = 'cancel' then
    if j.id is not null then delete from jobs where id = j.id; end if;
    return null;
  else
    raise exception 'Unknown step';
  end if;
  return j;
end $$;

-- Fill in who wrote a job note (can't be faked by the app).
create or replace function public.job_note_author() returns trigger
language plpgsql security definer set search_path = public as $$
declare m members;
begin
  select * into m from members where email = public.current_email() and active;
  new.author_email := m.email;
  new.author_name  := coalesce(m.full_name, m.email);
  new.trade_id     := m.trade_id;
  new.created_at   := now();
  return new;
end $$;
create trigger job_notes_author before insert on public.job_notes
  for each row execute function public.job_note_author();

create or replace function public.touch_updated_at() returns trigger
language plpgsql set search_path = public as $$ begin new.updated_at := now(); return new; end $$;
create trigger properties_touch before update on public.properties
  for each row execute function public.touch_updated_at();

-- Only the app's own server-side functions may run these.
revoke execute on function public.reveal_code(uuid) from public, anon;
revoke execute on function public.set_code(uuid, text) from public, anon;
revoke execute on function public.job_step(uuid, text) from public, anon;
grant execute on function public.reveal_code(uuid) to authenticated;
grant execute on function public.set_code(uuid, text) to authenticated;
grant execute on function public.job_step(uuid, text) to authenticated;
grant execute on function public.is_invited(text) to anon, authenticated;

-- Helper functions are only for signed-in users (used inside the rules).
revoke execute on function public.my_role() from public, anon;
revoke execute on function public.is_admin() from public, anon;
revoke execute on function public.is_owner() from public, anon;
revoke execute on function public.my_trade_id() from public, anon;
revoke execute on function public.has_access(uuid) from public, anon;
revoke execute on function public.has_access_text(text) from public, anon;
revoke execute on function public.job_note_author() from public, anon, authenticated;
grant execute on function public.my_role(), public.is_admin(), public.is_owner(), public.my_trade_id() to authenticated;
grant execute on function public.has_access(uuid), public.has_access_text(text) to authenticated;

-- ---------------------------------------------------------------------
-- STEP 4 — Row Level Security (the real lock on every table)
-- ---------------------------------------------------------------------

alter table public.trades           enable row level security;
alter table public.members          enable row level security;
alter table public.properties       enable row level security;
alter table public.property_secrets enable row level security;  -- no policies: nobody reads it directly
alter table public.access           enable row level security;
alter table public.property_photos  enable row level security;
alter table public.job_notes        enable row level security;
alter table public.job_note_photos  enable row level security;
alter table public.jobs             enable row level security;
alter table public.audit_log        enable row level security;
alter table public.app_settings     enable row level security;

-- trades: admins only (trades never see the directory)
create policy trades_admin on public.trades for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- members: admins see everyone, people see their own row.
-- Owner manages anyone; staff can only add/change/remove TRADE logins.
create policy members_read on public.members for select to authenticated
  using (public.is_admin() or email = public.current_email());
create policy members_insert on public.members for insert to authenticated
  with check (public.is_owner() or (public.is_admin() and role = 'trade'));
create policy members_update on public.members for update to authenticated
  using (public.is_owner() or (public.is_admin() and role = 'trade'))
  with check (public.is_owner() or (public.is_admin() and role = 'trade'));
create policy members_delete on public.members for delete to authenticated
  using (public.is_owner() or (public.is_admin() and role = 'trade'));

-- properties: admins everything; trades read only what they're given
create policy properties_read on public.properties for select to authenticated
  using (public.is_admin() or public.has_access(id));
create policy properties_write on public.properties for insert to authenticated
  with check (public.is_admin());
create policy properties_update on public.properties for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy properties_delete on public.properties for delete to authenticated
  using (public.is_admin());

-- access: admins manage; a trade can see its own grants
create policy access_read on public.access for select to authenticated
  using (public.is_admin() or trade_id = public.my_trade_id());
create policy access_insert on public.access for insert to authenticated
  with check (public.is_admin());
create policy access_update on public.access for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy access_delete on public.access for delete to authenticated
  using (public.is_admin());

-- key safe photos: admins manage; trades with access can view
create policy pphotos_read on public.property_photos for select to authenticated
  using (public.is_admin() or public.has_access(property_id));
create policy pphotos_insert on public.property_photos for insert to authenticated
  with check (public.is_admin());
create policy pphotos_delete on public.property_photos for delete to authenticated
  using (public.is_admin());

-- job notes: anyone with access reads and adds; only admins delete
create policy notes_read on public.job_notes for select to authenticated
  using (public.is_admin() or public.has_access(property_id));
create policy notes_insert on public.job_notes for insert to authenticated
  with check (public.is_admin() or public.has_access(property_id));
create policy notes_delete on public.job_notes for delete to authenticated
  using (public.is_admin());

create policy notephotos_read on public.job_note_photos for select to authenticated
  using (public.is_admin() or public.has_access(property_id));
create policy notephotos_insert on public.job_note_photos for insert to authenticated
  with check (
    public.is_admin() or (
      public.has_access(property_id) and exists (
        select 1 from public.job_notes n
        where n.id = note_id and n.property_id = job_note_photos.property_id
          and n.author_email = public.current_email()
      )
    )
  );
create policy notephotos_delete on public.job_note_photos for delete to authenticated
  using (public.is_admin());

-- jobs: trades see their own (changes only via job_step); admins everything
create policy jobs_read on public.jobs for select to authenticated
  using (public.is_admin() or trade_id = public.my_trade_id());
create policy jobs_update on public.jobs for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy jobs_delete on public.jobs for delete to authenticated
  using (public.is_admin());

-- audit log: admins read; written only by reveal_code / set_code
create policy audit_read on public.audit_log for select to authenticated
  using (public.is_admin());

-- settings: any logged-in member reads; admins change
create policy settings_read on public.app_settings for select to authenticated
  using (public.my_role() is not null);
create policy settings_update on public.app_settings for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- ---------------------------------------------------------------------
-- STEP 5 — photo storage (private buckets)
-- Paths are "<property id>/<file>" so access can be checked per property.
-- ---------------------------------------------------------------------

insert into storage.buckets (id, name, public)
values ('property-photos', 'property-photos', false),
       ('job-photos', 'job-photos', false)
on conflict (id) do nothing;

create policy "property photos read" on storage.objects for select to authenticated
  using (bucket_id = 'property-photos'
         and (public.is_admin() or public.has_access_text((storage.foldername(name))[1])));
create policy "property photos add" on storage.objects for insert to authenticated
  with check (bucket_id = 'property-photos' and public.is_admin());
create policy "property photos remove" on storage.objects for delete to authenticated
  using (bucket_id = 'property-photos' and public.is_admin());

create policy "job photos read" on storage.objects for select to authenticated
  using (bucket_id = 'job-photos'
         and (public.is_admin() or public.has_access_text((storage.foldername(name))[1])));
create policy "job photos add" on storage.objects for insert to authenticated
  with check (bucket_id = 'job-photos'
              and (public.is_admin() or public.has_access_text((storage.foldername(name))[1])));
create policy "job photos remove" on storage.objects for delete to authenticated
  using (bucket_id = 'job-photos' and public.is_admin());

-- ---------------------------------------------------------------------
-- STEP 6 — live updates (access changes apply instantly)
-- ---------------------------------------------------------------------

alter publication supabase_realtime add table public.access, public.jobs, public.job_notes;

-- ---------------------------------------------------------------------
-- STEP 7 — first users. CHANGE THESE EMAILS before running.
-- ---------------------------------------------------------------------

insert into public.members (email, full_name, role) values
  (lower('DADS-EMAIL@example.com'),    'Dad',     'owner'),
  (lower('CHARLIES-EMAIL@example.com'),'Charlie', 'staff');

-- ---------------------------------------------------------------------
-- STEP 8 — table permissions (newer Supabase projects don't grant these
-- by default). Row Level Security above still decides which rows.
-- ---------------------------------------------------------------------
revoke all on all tables in schema public from anon;
revoke all on public.property_secrets from anon, authenticated;
revoke truncate, references, trigger on all tables in schema public from authenticated;
grant select, insert, update, delete on
  public.trades, public.members, public.properties, public.access, public.property_photos,
  public.job_notes, public.job_note_photos, public.jobs
to authenticated;
grant select on public.audit_log to authenticated;
grant select, update on public.app_settings to authenticated;
grant all on all tables in schema public to service_role;
