-- JoshTracker 4.3: whose flight it is, remembered. Run once in the Supabase SQL Editor. Safe to run again.
-- Set when someone taps "Arc's flight, not mine" (or the other way) in the app. The calendar sync then never changes it back.
alter table flights add column if not exists traveler_locked boolean not null default false;
