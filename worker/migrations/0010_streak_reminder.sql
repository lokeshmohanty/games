-- worker/migrations/0010_streak_reminder.sql — "Remind me before my streak
-- ends" (2026-12-31; docs/accounts.md "Streak reminders"). Opt-in per device,
-- off by default, on top of the device's push subscription (0006).
--
-- Additive only (a Worker from before it never reads these columns): apply it
-- before deploying the Worker that does (docs/accounts.md "Migrations").
--
-- What the page tells the server, on turning it on and whenever its day
-- streak changes or the page opens (PUT /api/push/reminder): the device's
-- IANA time zone, the local day it last played (a day number, as
-- lib/stats.js dayOf: days since 1970-01-01 of the LOCAL date) and the
-- streak that day ended on. The cron (hourly, worker/api/push.js
-- sendStreakReminders) sends one notification, at most once a local day, in
-- the local evening (18:00-21:59), to a device whose streak is alive (it
-- last played yesterday, or the day before with a freeze held) and that has not played today. NULL tz: off.
ALTER TABLE push_subs ADD COLUMN remind_tz TEXT;
ALTER TABLE push_subs ADD COLUMN remind_day INTEGER;    -- the local day last played
ALTER TABLE push_subs ADD COLUMN remind_streak INTEGER; -- the streak it ended on
ALTER TABLE push_subs ADD COLUMN remind_freezes INTEGER; -- streak freezes held: with one, a streak last played two days ago is still worth a reminder
ALTER TABLE push_subs ADD COLUMN remind_sent INTEGER;   -- the local day a reminder was last sent for
