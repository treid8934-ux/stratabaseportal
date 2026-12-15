-- =====================================================================
-- Stratabase Trades Hub — mobile number for each person (run after 010)
-- Lets admins text or email a job to one person at a trade, or everyone.
-- Existing members policies already cover who can read and change it.
-- =====================================================================
alter table public.members add column if not exists phone text;
