-- JoshTracker 4.0: Arc's flights, hold hands, water competition, voice notes.
-- Run once in the Supabase SQL Editor. Safe to run again.

-- ================= 1. Arc's flights =================
-- Whose flight: 'josh' (from his calendar, or added by hand) or 'arc' (added by hand)
alter table flights add column if not exists traveler text not null default 'josh';
alter table flights drop constraint if exists flights_traveler_check;
alter table flights add constraint flights_traveler_check check (traveler in ('josh', 'arc'));

-- One row per flight per person (you could be on the same flight)
do $$
declare r record;
begin
  -- remove the old "one row per flight number and date" rule
  for r in select conname from pg_constraint
           where conrelid = 'public.flights'::regclass and contype = 'u' loop
    execute format('alter table public.flights drop constraint %I', r.conname);
  end loop;
  for r in select indexname from pg_indexes
           where schemaname = 'public' and tablename = 'flights'
             and indexdef ilike 'create unique index%' and indexname not like '%pkey'
             and indexname <> 'flights_trip_key' loop
    execute format('drop index public.%I', r.indexname);
  end loop;
end $$;
create unique index if not exists flights_trip_key on flights ("flightNumber", date, traveler);

-- Mom (family) only sees Josh's flights
drop policy if exists "Family: Josh's flights only" on flights;
create policy "Family: Josh's flights only" on flights as restrictive for select to authenticated
  using (coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'family' or traveler = 'josh');

-- ================= 2. Hold hands =================
create table if not exists hand_holds (
  id bigint generated always as identity primary key,
  from_id uuid not null references auth.users (id) on delete cascade,
  from_name text,
  created_at timestamptz default now(),
  grabbed_at timestamptz,            -- when the other person grabbed it
  grabbed_by uuid,
  live_seconds int default 0          -- how long you held live (both pressing)
);
alter table hand_holds enable row level security;
-- Reading only; the send-kiss function writes them
drop policy if exists "Hands: read" on hand_holds;
create policy "Hands: read" on hand_holds for select to authenticated using (true);
drop policy if exists "No family: hand_holds" on hand_holds;
create policy "No family: hand_holds" on hand_holds as restrictive for all to authenticated
  using (coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'family');

-- ================= 3. Water =================
create table if not exists water_logs (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  sender_name text,
  oz numeric(6, 1) not null check (oz > 0 and oz <= 128),
  created_at timestamptz default now()
);
alter table water_logs enable row level security;
drop policy if exists "Water: read" on water_logs;
create policy "Water: read" on water_logs for select to authenticated using (true);
drop policy if exists "Water: add own" on water_logs;
create policy "Water: add own" on water_logs for insert to authenticated with check (user_id = auth.uid());
drop policy if exists "Water: remove own" on water_logs;
create policy "Water: remove own" on water_logs for delete to authenticated using (user_id = auth.uid());
drop policy if exists "No family: water_logs" on water_logs;
create policy "No family: water_logs" on water_logs as restrictive for all to authenticated
  using (coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'family');

-- Bottle size for the big button (oz)
alter table profiles add column if not exists bottle_oz numeric(5, 1);

-- ================= 4. Voice notes =================
create table if not exists voice_notes (
  id bigint generated always as identity primary key,
  sender_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  sender_name text,
  path text not null,
  seconds int,
  created_at timestamptz default now(),
  listened_at timestamptz
);
alter table voice_notes enable row level security;
drop policy if exists "Voice: read" on voice_notes;
create policy "Voice: read" on voice_notes for select to authenticated using (true);
drop policy if exists "Voice: send own" on voice_notes;
create policy "Voice: send own" on voice_notes for insert to authenticated with check (sender_id = auth.uid());
drop policy if exists "Voice: mark listened" on voice_notes;
create policy "Voice: mark listened" on voice_notes for update to authenticated using (sender_id <> auth.uid());
drop policy if exists "Voice: delete own" on voice_notes;
create policy "Voice: delete own" on voice_notes for delete to authenticated using (sender_id = auth.uid());
drop policy if exists "No family: voice_notes" on voice_notes;
create policy "No family: voice_notes" on voice_notes as restrictive for all to authenticated
  using (coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'family');

-- A voice memo on a postcard
alter table postcards add column if not exists voice_path text;
alter table postcards add column if not exists voice_seconds int;

-- Private folder for the recordings (each person uploads into their own folder "<id>/...")
insert into storage.buckets (id, name, public, file_size_limit)
values ('voice', 'voice', false, 10485760)
on conflict (id) do nothing;
drop policy if exists "Voice: read files" on storage.objects;
create policy "Voice: read files" on storage.objects for select to authenticated
  using (bucket_id = 'voice' and coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'family');
drop policy if exists "Voice: upload own" on storage.objects;
create policy "Voice: upload own" on storage.objects for insert to authenticated
  with check (bucket_id = 'voice' and (storage.foldername(name))[1] = auth.uid()::text
              and coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'family');

-- ================= 5. Live updates =================
do $$
declare t text;
begin
  foreach t in array array['hand_holds', 'water_logs', 'voice_notes'] loop
    if not exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
