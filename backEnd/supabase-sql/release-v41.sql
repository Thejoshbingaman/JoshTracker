-- JoshTracker 4.1: timeout and arm colors. Run once in the Supabase SQL Editor. Safe to run again.

-- 1. Arm color for holding hands (each person picks their own)
alter table profiles add column if not exists arm_color text;

-- 2. Timeouts (Arc puts Josh in timeout; the send-kiss function writes them)
create table if not exists timeouts (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,   -- who is in timeout (Josh)
  set_by uuid references auth.users (id) on delete set null,          -- who put him there (Arc)
  minutes int not null,
  reason text,
  started_at timestamptz default now(),
  ends_at timestamptz not null,
  ended_at timestamptz,               -- set when she lets him out early (or a new timeout replaces it)
  end_notified boolean not null default false,
  beg_count int not null default 0,
  last_beg_at timestamptz
);
alter table timeouts enable row level security;
drop policy if exists "Timeouts: read" on timeouts;
create policy "Timeouts: read" on timeouts for select to authenticated using (true);
drop policy if exists "No family: timeouts" on timeouts;
create policy "No family: timeouts" on timeouts as restrictive for all to authenticated
  using (coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'family');

-- 3. While in timeout: no postcards, likes, comments, or voice notes (kisses and hugs still work)
create or replace function public.in_timeout(uid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from timeouts where user_id = uid and ended_at is null and ends_at > now());
$$;
drop policy if exists "Timeout: no postcards" on postcards;
create policy "Timeout: no postcards" on postcards as restrictive for insert to authenticated with check (not public.in_timeout(auth.uid()));
drop policy if exists "Timeout: no likes" on postcard_likes;
create policy "Timeout: no likes" on postcard_likes as restrictive for insert to authenticated with check (not public.in_timeout(auth.uid()));
drop policy if exists "Timeout: no comments" on postcard_comments;
create policy "Timeout: no comments" on postcard_comments as restrictive for insert to authenticated with check (not public.in_timeout(auth.uid()));
drop policy if exists "Timeout: no voice notes" on voice_notes;
create policy "Timeout: no voice notes" on voice_notes as restrictive for insert to authenticated with check (not public.in_timeout(auth.uid()));

-- 4. Live updates
do $$
begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'timeouts') then
    alter publication supabase_realtime add table public.timeouts;
  end if;
end $$;
