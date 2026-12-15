-- JoshTracker 4.2: email on the profile card. Run once in the Supabase SQL Editor. Safe to run again.
-- Each phone saves its own email here when the app opens, so the other person can see it on the profile card.
alter table profiles add column if not exists email text;
