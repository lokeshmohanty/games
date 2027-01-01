-- worker/migrations/0012_daily_push.sql — the arcade-wide day streak on the
-- account, and "Today's <game> is ready" notifications (2026-12-31 owner
-- decisions; docs/accounts.md "Daily streak on the account" and "Daily-ready
-- notifications"). Additive only (a Worker from before it never reads these
-- columns): apply it before deploying the Worker that does.
--
-- accounts.daily: the streak lib/stats.js keeps in neon.daily, as JSON
-- { cur, best, last, freezes, froze? } (`last` is the LOCAL day last played,
-- days since 1970-01-01, as lib/stats.js dayOf). The device's `ack` is not
-- kept. NULL: none yet. PUT /api/me/daily keeps the one with the later
-- `last` (worker/api/daily.js). It goes with the account (a column).
ALTER TABLE accounts ADD COLUMN daily TEXT;

-- On the device's push row (0006), like the streak reminder's (0011): what
-- the page tells the server with PUT /api/push/daily. NULL tz: off.
ALTER TABLE push_subs ADD COLUMN ping_tz TEXT;     -- IANA time zone: the local 09:00 is this device's
ALTER TABLE push_subs ADD COLUMN ping_games TEXT;  -- JSON ["sudoku", ...]: the daily games this device asked to hear about
ALTER TABLE push_subs ADD COLUMN ping_played TEXT; -- JSON { game: "YYYY-MM-DD" }: the daily date last played, as the page knows it (covers a result whose board submit is still queued)
ALTER TABLE push_subs ADD COLUMN ping_sent INTEGER; -- the local day a "ready" notification was last sent for
ALTER TABLE push_subs ADD COLUMN ping_at INTEGER;   -- when (ms) it was last sent: never twice within 20 h, whatever the zone says (travel)
ALTER TABLE push_subs ADD COLUMN ping_try INTEGER;  -- when (ms) a send was last tried, sent or not: a failing device goes to the back of the queue
