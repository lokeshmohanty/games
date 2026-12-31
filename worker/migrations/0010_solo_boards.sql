-- worker/migrations/0010_solo_boards.sql — public boards for single-player
-- games (Lokesh, 2026-12-31; docs/accounts.md "Solo boards"). Additive.
--
-- `solo_daily`: a player's FIRST attempt of a game's daily, one row per
-- (player, game, day, variant) — a variant is the level/size/layout the daily
-- was played on, since each has its own puzzle. `solo_best`: the best solved
-- run per (player, game, variant) for the all-time board. A row is the
-- player's own device's word (memory casual-not-competitive); the Worker
-- only refuses impossible values (worker/api/boards.js).
--
-- `hidden` is the owner's switch (POST /api/admin/boards/hide); a player's
-- own opt-out is `accounts.hide_boards`, applied when a board is read, so
-- turning it off again brings their rows back.

ALTER TABLE accounts ADD COLUMN hide_boards INTEGER NOT NULL DEFAULT 0;

CREATE TABLE solo_daily (
	account TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
	game TEXT NOT NULL,
	day TEXT NOT NULL,                 -- "YYYY-MM-DD", the player's local date
	variant TEXT NOT NULL DEFAULT '',  -- level / size / layout; '' when the game has none
	solved INTEGER NOT NULL,           -- 1 / 0
	score INTEGER NOT NULL,            -- mistakes, guesses, slips, hits or shuffles: fewer is better
	ms INTEGER,                        -- the time; null for an unsolved run that has none
	at INTEGER NOT NULL,               -- when it was played (ms, clamped); the earliest wins
	hidden INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY (account, game, day, variant)
);
CREATE INDEX solo_daily_board ON solo_daily (game, day, variant);

CREATE TABLE solo_best (
	account TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
	game TEXT NOT NULL,
	variant TEXT NOT NULL DEFAULT '',
	score INTEGER NOT NULL,
	ms INTEGER NOT NULL,
	day TEXT NOT NULL,                 -- the daily it was set on
	at INTEGER NOT NULL,
	hidden INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY (account, game, variant)
);
CREATE INDEX solo_best_board ON solo_best (game, variant);
