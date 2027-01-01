# The platform: how a game is hosted, checked and listed

What the arcade does around a game: the sandbox it runs in, the manifest it
declares, the theme and the result it shares, the rules it must follow, and
how an outside repository's games are registered, checked and built. The
messages a game exchanges with the shell are [sdk-v2.md](sdk-v2.md); the
author's steps are [CONTRIBUTING.md](../CONTRIBUTING.md).

*This page replaced the SDK v1 guide (`sdk.md`) on 2026-11-15, when v1 was removed:
every game and web app now says `"sdk": 2`.*

## The sandbox, and why

The arcade is a platform: other people write games, keep them in their own
public GitHub repository, and the platform gives them everything that is not
the game — connections, the party, bots' seats, host handover, accounts,
stats and head-to-head records.

Their code must not be able to touch any of that. So every game — ours
included — runs in

```html
<iframe sandbox="allow-scripts" srcdoc="…">
```

with **no `allow-same-origin`**: the frame's origin is opaque (`null`), its
`localStorage` throws `SecurityError`, and it cannot reach the party page's
DOM. It talks to the party only through `sdk/v2/runtime.js` (or an adapter
that speaks the same messages), over a `MessageChannel`, and
`lib/sdk-host.js` answers on the shell's side. `lib/bridge.js` builds the
frame.

**No `allow-forms` either: a `<form>` never submits in a game.** No submit
event fires, by a submit button or by Enter, so a game that sends from a
form's `submit` handler sends nothing. Listen for the button's `click` and
the field's `keydown` Enter instead. (Guess What's typed clues never reached
the table until card-games fixed this, 2026-12-10.)

**Why `srcdoc`, and one bundle per script** (spikes, 2026-11-13, headless
Chrome):

- **Isolation:** a sandboxed frame's origin is `null`; `localStorage` →
  `SecurityError`.
- **Latency:** a `MessageChannel` round trip with a 64-item state: p50 0.1 ms,
  p95 0.2 ms over 500 trips. Not a constraint. (Phone: not measured.)
- **Offline:** a `src=` sandboxed frame is *not* served by the service
  worker. A `srcdoc` frame whose scripts the shell inlines works offline.
  `blob:` script URLs made by the shell do *not* load in the opaque frame.
  Hence inlining, hence rule 1 below.
- **Not yet checked on a real phone:** wake lock, fullscreen and audio
  autoplay inside the sandbox (the shell already holds the wake lock).

## How a game is laid out

```
games/connect4/
  game.json        the manifest (below)
  index.html       the entry page: the game's own <script>/<link> tags only
  connect4.js      the game
  RULES.md         its rules, shown by the shell (optional)
```

The entry page does **not** include the SDK: the shell inlines
`sdk/v2/runtime.js`, `lib/theme.css` and `lib/styles.css` ahead of the
game's own scripts and stylesheets.

### `game.json`

| Field | Rule |
|---|---|
| `sdk` | `2` — required. `1` is refused since 2026-11-15, with a message saying to set `"sdk": 2` |
| `id` | 2–32 of `a-z 0-9 -`, starting with a letter or digit; community ids are shown as `<owner>/<id>` |
| `name`, `blurb` | ≤ 40 / ≤ 140 characters |
| `title`, `description` | optional, the portal card's; `description` ≤ 300 characters |
| `entry` | an `.html` path inside the game folder |
| `kind` | `duel` · `ffa` · `teams` · `coop` · `local` (what a result means) · `shared` (a web app: no seats, bots or results; goes with `app`, and only with it) |
| `app` | an existing web app and its server, run unchanged — see "Web apps" below |
| `shape` | `teams` · `coop` · `free` (how the party reads teams) |
| `seats` | `{ min, max }`, 1 ≤ min ≤ max ≤ 16 |
| `players` | `{ min, max }`: the people at the table, for a `local` game |
| `bots` | `true`/`false`: can the host fill seats with bots |
| `botLevels` | `true`: the pre-game page offers the platform's bot level, Easy / Medium (default) / Hard, one for every bot; the game reads `opts.botLevel` (managed) or `options.botLevel` (protocol) and treats missing or unknown as `"medium"`. Refused with `"bots": false` or `kind` `shared` ([sdk-v2.md](sdk-v2.md) "The bot level") |
| `sameDevice` | a bot seat may be a person on the host's phone — SINGLE PLAYER's quick table offers BOT / PERSON per seat, the card says SINGLE PLAYER / SAME DEVICE, and the seat is marked `local` and named "Player <n>" ([sdk-v2.md](sdk-v2.md) "People on the host's phone"). `true`: the game plays those seats itself (Neon Fission, Guess What, managed; Neon Bid, Layer 1). `"open"`: the platform plays them in a managed turn-based game — the host's phone acts for its seat on turn and shows that seat's view (Connect 4, every Tic Tac Toe, Five in a Row, Ludo, Snakes & Ladders; 2026-12-08). `"private"`: the same, with the pass-the-phone cover between people (for hidden information). The validator needs bots and refuses kind `local` or `shared`; `"open"` and `"private"` need `"state": "managed"` and no `tick` |
| `kind` (results) | a game reports results of its manifest `kind`; the room server's table (`scripts/build-games-table.mjs` `EXTRA_KINDS`) lists the few that report more — Bubble Rush and Ludo (`ffa`) also report `teams` from their teams modes — all on the game's one board. A later manifest field, `"kinds"`, would replace that table |
| `colors` | `false`: the game colours no players, so the party and the quick table offer no colour picker for it (Undercover, Tic Tac Toe, Draw & Guess, Sudoku). Left out, the game has the eight player colours. A `shared` web app never has them (and may not say `true`) |
| `leaderboard` | retired 2026-11-25 (no boards): still accepted as `true`/`false`, read by nothing (docs/accounts.md "No boards") |
| `achievements`, `records` | optional: what a player can earn and keep in this game, as conditions on its end-of-game result — see "Achievements and records" below (at most 24 and 8; refused on a `shared` web app) |
| `tags`, `categories`, `preview` | `tags` (required, 1–8 words of a-z, 0-9, -: every portal card shows them) and portal filters; sections (`arcade` · `party` · `strategy` · `puzzle` · `examples`); the preview: a gif, or a `.webp` poster; a `.webm`/`.mp4`/`.webp` of the same name beside it is played/shown instead (scripts/catalog-lib.mjs) |
| `license` | an OSI licence that allows redistribution (the list is in `scripts/manifest.mjs`) |
| `author`, `repo` | GitHub user, `https://github.com/…` |

SDK v2 adds `runtime`, `wasm`, `state`, `tick`, `viewRate`, `opts` and
`rules`: [sdk-v2.md](sdk-v2.md), "The manifest".

`scripts/manifest.mjs` is the one validator, shared by the catalog build,
`validate-game` and the PR checks. `scripts/build-catalog.mjs` gathers every
first-party manifest into `lib/catalog.js` (`just catalog`, checked by
`--check`).

## Colours and type: the theme

Players choose a theme (Paper — the default, following the system's light or
dark — or Neon). A game never names a colour: CSS uses the tokens from
`lib/theme.css`, which the shell inlines into the frame (`--bg`, `--surface`,
`--surface-2`, `--ink`, `--ink-2`, `--ink-3`, `--rule`,
`--accent`/`--on-accent`, `--accent-2`/`--on-accent-2`, `--good`, `--warn`,
`--danger`, `--glow`, players `--p1`…`--p8`). A canvas, a WASM renderer or
Python reads the same colours as values from `init.theme`, and redraws on
`theme.set` ([sdk-v2.md](sdk-v2.md), "The theme, as values"). A colour that
travels between players is sent as an index (a seat, a pen), so each peer
draws it in its own theme. Type: `--font-display`, `--font-body`,
`--font-mono`.

**Player colours** (Lokesh, 2026-11-21: "every game with colours"). Each
player picks their own colour, once, in the party or at the quick table, and
it is remembered on the device. The platform tells a game each seat's colour
as an index into `--p1`…`--p8` (`color` on the roster's members and managed
`init` seats, `colors` on every managed `view`), never two alike; the
theme's names for them are `init.theme.playerNames`. A game that draws its
seats in colours should use it (sdk/v2/runtime.js `arcade.seatColors(ids)`
does the work) and give each seat a shape or mark as well, since picked
colours may be close, or alike under colour blindness: a seat must never
differ by colour alone. A game that ignores it keeps working: its seats go in seat
order, as before. How the party settles who has which, and how each game
honours it: [index.md](index.md), "Player colours"; the protocol:
[sdk-v2.md](sdk-v2.md), "Seat colours".

First-party games follow this strictly (`just check-colours` fails on a
literal colour unless its line says `theme-exempt`). An outside game may keep
its own colours (Lokesh, 2026-11-14: "allow his own hard-coded colours"):
`validate-game` warns, and `fetch-community.mjs` marks its published
manifest `ownColours: true`.

## Results

A game says how a match ended, for stats and head-to-head: the protocol's
`result {r}` message, sent on **every peer** (each one saw it), or a managed
game's `result()` ([sdk-v2.md](sdk-v2.md), "Managed state"). The platform
counts it once per run, `match` and ranking (`lib/stats.js`).

```js
arcade.result({
  kind: "duel",            // "duel" | "ffa" | "teams" | "coop" | "local"
  match: 3,                // which match of this run: count up on a rematch
  ranking: [["a"], ["b"]], // places; ranking[0] won; a slot of several = tie/team
  scores: { a: 12, b: 7 }, // optional
  solved: true,            // optional, co-op / solo: did the player(s) solve it?
});
```

A draw is everyone in one slot; co-op is one slot (with scores);
`local` (one phone) counts as played. Leave out seats that emptied.

**`solved`** (optional boolean, 2026-12-31) says whether a puzzle or co-op
match was solved. It is read for a `coop` result, and for a result where the
player is alone (nobody else, or only bot seats) whatever its `kind`; a
competitive result ignores it. `true` is **solved**, `false` is **failed**;
absent, the result is only **played** (older games), which touches neither
streak. The platform passes it through unchanged (sdk/v2/runtime.js,
lib/sdk-host.js, lib/sdk-managed.js `decided`) and lib/stats.js reads it.

What a result becomes on the player's device (lib/stats.js):

| Result | Counted as | Streak |
|---|---|---|
| duel, ffa, teams | won / lost / drawn | win streak (best kept) |
| duel, ffa, teams with nobody else anywhere in the ranking (the others left and the game played on alone), no `solved` | played | neither |
| coop, or alone with `solved` | solved / failed | solved in a row (`solveStreak`, best `bestSolve`) |
| coop with no `solved`, local | played | neither |
| a live match left | lost (competitive) or failed (solo / co-op), `abandoned` too | ends the win or solved streak |

Every counted result, abandons included, also counts the day: per game
(`dayStreak`, `bestDays`) and across games (`neon.daily`), consecutive local
days. A run of days **reads 0 once a day is missed**, on read, not only on the
next write (`NeonArcade.stats.dayStreak`, `.daily`). The per-bot win rate
(`byBots`) counts competitive results only. A game that offers rematches within one run must number its results with `match`: without it, a rematch with an identical ranking is the same report sent again and counts once (and the server keys a match by game, run and `match`).

**Leaving a match** (2026-12-31). A match going live (a managed game's
`start`, an unmanaged game's start; not the pre-game page, not the gap after a
result) writes this page's marker in `neon.pending`, `{ [page]: { gameId, run,
match, kind, bots, people, solo, me, at } }` (`page`: a random token per page
load; renewed every 30 s). Only a game that has **reported a result before**
(its record's `played` beyond `abandoned`) is marked: a game that never sends
one would cost a phantom loss on every leave; a new game's first match is not
tracked. A result for that run and match clears it (a late result for match N
leaves N+1's). LEAVE PARTY (`leaveParty`) or the host ending or switching the
game counts it left at once, this page's marker only, locally only (never
`onResult`, so the server's own leave count is not doubled), with the same
`seen` guard as a result. What it counts follows `outcome()`: a game whose
results carry a boolean `solved` (its record's `puzzle`), played alone, with
co-op seats or against bots only, **fails** (`failed`, ends the solved-in-a-row);
the same without `solved` only **plays** and **abandons**; anything with
people, or a competitive game, is a **loss** (counted against its bots or
people as a played loss would be). A guest whose host ended the game, a closed
party or a lost connection is not counted. A closed tab or a crash is found
later: another page's marker not renewed for 3 hours is counted left by the
sweep, which waits for the party to rejoin (`sweepLater`, or at once when the
party closes) and is **reversible**: `neon.swept` keeps what it changed, and a
real result for that run and match takes it back before it counts itself (a
phone that slept and rejoined its match ends with a win, not a win and a
loss). The restore never touches `neon.daily`: a swept abandon counted only a
day the player was really there (its last beat), and a played day stands. A swept abandon fires no achievements. An
abandon by choice (LEAVE PARTY) is final: the result of that run and match
re-sent after rejoining does not count again (quit = loss). A "played" leave
(co-op without `solved`) counts nothing on the platform (`records.count` is not
called). Forgetting or abandoning a match also drops the dead page's marker of
the same game, run and match (a quick reload), so the sweep never counts a
phantom loss. "Dead" is this tab's page before a reload (`neon.page` in
sessionStorage, trusted only when that page said it went: `neon.page.left`,
written on pagehide) or a marker whose beat stopped over 60 s ago. "Duplicate
tab" and window.open copy sessionStorage while the first page lives on, so
the copy never takes over or drops the first tab's marker (test-stats). The same run going live again (a
reload resuming it, an heir) takes the old page's marker over: not an abandon.
A game that runs its own matches marks only its first match (the platform
cannot see the next begin). `neon.daily` is the arcade-wide streak, kept on the device while signed out and
on the account while signed in (it also holds the streak freezes, below); a clock moved
back never moves a day streak's `last` backwards.

Two optional fields carry what the game's achievements and records read
(below): `facts`, the match's (`{ level: "hard", daily: true }`), and
`seatFacts`, each player's own (`{ "<id>": { mistakes: 0, notes: 3 } }`).
Each is at most 16 keys of `a-z A-Z 0-9 _` (starting with a lower-case
letter), each value text of at most 40 characters, a finite number, true,
false or null; anything else is dropped. (The shell's solo boards read two
more facts, raw, that conditions never see: a solo daily's `facts.dailyDate`
("YYYY-MM-DD", local) and `facts.board`, the player's own fields — `solved`
or `cleared`, `ms` and the game's count — docs/accounts.md "Solo boards".)
A result may also say how long the
match took in `ms`; a managed game's comes from the host's clock without
asking.

### The end card's extras

Retention items on a managed game's end card (lib/sdk-managed.js `retain`,
`shareResult`; lib/history.js, lib/retention.js). All of it is this device's
own memory, nothing is sent anywhere, and nothing ranks you against other
people (casual, not competitive).

- **SHARE.** `navigator.share` when the browser has it, else the text is
  copied with a "Copied" toast. The text is spoiler-free: the game's title,
  how it went ("Solved in 1:23", "Won", "Lost"), a streak line ("🔥 4 in a
  row", else "📅 3 days in a row" when there is one), the game's own
  optional `share` block (result field `share: string`, sdk-v2.md), and the
  link `<arcade>?game=<id>`. No tracking parameters. `share` and the title are
  cleaned by an **allowlist** (`cleanShare`, `cleanTitle`): letters, numbers,
  punctuation, symbols, emoji (a joiner or selector only inside an emoji
  sequence) and plain spaces stay; every control, format (zero-width, bidi,
  soft hyphen, tag, separator) and private-use character goes, and so does any
  word that looks like a link or an address (something, then `.` `:` `/` or
  `@`, then something), unless it is only a number, time or score (3:21, 4/6,
  12.5). At most 8 lines and 400 characters.
- **Against your history.** After a solo or puzzle result (solved, failed or
  played, not a one-phone game), up to two lines from the last 50 results in
  the game and its options (`neon.history`, keyed by the game plus a short stable hash of its
  non-bot options, so a 5x5 time is never set beside a 9x9; the bots' level is
  not one; `{ game: [[ms, solved 1/0/null, score]…] }`):
  "Your best time", "Faster than your last 10", "3rd best of 41" (times
  compare among solves only; a failed attempt's score is no score to beat), "Your best score". A first result says nothing.
  The guess histogram is the game's to show, later.
- **Closest achievement.** The one unearned achievement of the game that is
  at least half done: "2 more to go for Sharp Eye", "1 more in a row for Hat
  Trick". From the game's declared rules and its records state; nothing when
  none is close. (The platform's cross-game achievements are not offered.)
- **Rival bots.** Bots-only tables only, never with people (a person on the
  host's phone counts as a person). In a game with `"botLevels": true` the
  host names the bot seats from the level at the start of every match (and so
  again after CHANGE PLAYERS or a level offer taken): `room.renameBot`, so the
  roster, the board and the end card say the same name. Easy PIP, DOT, BEAN,
  MOSS; Medium NOVA, VEGA, ECHO, JUNO; Hard REX, TITAN, BLAZE, ORION (a fifth
  is "PIP 2"). A game without `botLevels` keeps the party's bot names
  (lib/net.js `BOT_NAMES`). The record against each bot, by its name, is kept
  per game in `neon.rivals` (`{ game: { NAME: [you, them] } }`, wins and
  losses; a draw or a shared slot counts for neither). After a competitive
  match the card shows the bot at the table you have played most: "Nova leads
  7–5", "You lead Rex 3–1".
- **Try another level.** In a bots-only match of a game with `"botLevels":
  true`: after 3 wins in a row at Easy or Medium the card offers the next
  level up ("TRY HARD?", from Easy "TRY MEDIUM?"); after 3 losses in a row at
  Medium or Hard, one step down ("TRY EASY?"). Streaks are kept per game in
  `neon.adapt`; a draw, a competitive result against people, a match left
  (seen as the record's `abandoned` going up, at the next result) or a level
  changed on the pre-game page ends it, and an offer is made once for a streak. Tapping sets `botLevel` in
  `neon.options` (as the pre-game page would) and starts the rematch at once
  at that level: the one rematch that follows a choice. Only the host sees
  it (a bots-only table has no one else).

Unmanaged games draw their own end screen (the platform has no card for
them), so none of this appears there.

## The home screen's retention (Lokesh, 2026-12-31)

Casual, local, no service. All of it is the device's localStorage, read when
the home screen draws (`src/views/HomeTop.tsx`, `lib/portal.js`).

**Day streak.** The arcade-wide run (`NeonArcade.stats.daily()`) shows under
the title as "🔥 6 days", and each game's card shows its own ("🔥 3 days" in
its "You:" line). Nothing is shown at 0; a run reads 0 on read once it has
lapsed.

**Streak freezes** (arcade-wide streak only; a game's own stays strict).
`neon.daily` = `{ cur, best, last, freezes, froze?, ack? }`. One freeze is
earned each time the run reaches a multiple of 7 (7, 14, 21...), at most 2
held (`FREEZE_EVERY`, `FREEZE_MAX`). A freeze is spent **by the first counted
result after exactly one missed day** (`last` = today - 2): the run goes on
(+1 for today; the missed day adds nothing) and `froze` is set. Two missed
days reset to 1, the freezes kept. **Decay on read agrees with the write**
(`dailyNow`): with a freeze held, a run last played two days ago still reads
alive (`saving: true`), at three days it reads 0. The home screen shows
"❄ 1" beside the flame while one is held, and says "A freeze kept your
streak" once (`froze`, then `ackFreeze()` sets `ack`; a later use clears
`ack`). `neon.daily` is the device's while signed out and **the account's
while signed in** (2026-12-31; accounts.md "Daily streak on the account"): it
is not part of the records merge (`mergeIn` leaves it be) but syncs through
its own endpoint (`GET/PUT /api/me/daily`, lib/records.js `syncDaily`), so the
account's devices share the run and its freezes. The home screen reads the
flame again at the next local midnight and when the tab becomes visible, and
says the freeze note only to a visible page. Pure: `nextDaily`, `dailyNow`;
tests in `scripts/test-stats.mjs`, `scripts/test-records.mjs`.

**Daily-ready question.** After a daily game's result (`facts.dailyDate` of
today, a game of worker/api/boards.js GAMES), the end card asks "Notify me
when tomorrow's <Game> is ready?": YES / NO / DON'T ASK AGAIN, per game
(lib/daily-ping.js; accounts.md "Daily-ready notifications"). Settings has a
switch for each daily game.

**Reminder.** Optional, in Settings; the client and Worker are in
docs/accounts.md "Streak reminders".

**CONTINUE tile.** Above the party banner, "Continue Sudoku · 3 min ago",
✕ to dismiss (until that game is saved again). Only where resuming really
works (`lib/home.js` `RESUMABLE`): a sandboxed game's state is only its own
store (`neon.g.<id>`), so the shell offers a game only if it keeps a
resumable save there and shows its own CONTINUE / RESUME for it:
`lokeshmohanty/sudoku` (`store.current`, one-player table) and
`lokeshmohanty/stack-up` (`store.resume`, alone). The tile opens the game's
usual solo table; the game's own CONTINUE / RESUME is one tap more (a frame
cannot be told to resume from outside), and the tile says so ("Then tap
CONTINUE in the game"). It goes when the store shows the game finished (a
Sudoku `current` whose `entries` equal its `solution`, or null; Stack Up's
`resume` null or not in play), also when another tab changes it. The time is `neon.home.saved`, which
`lib/sdk-host.js` stamps on each `store.set` of a resumable key (Stack Up's
own `at` is used). Not offered: a managed game's match in progress (the
snapshot is in memory, for the heir's handover only: a reload deals a fresh
bots game), and a `neon.pending` marker (it exists to count a left match as a
loss, not to resume it). To make another game eligible, add it to
`RESUMABLE` once its pre-game page offers a resume of that save.

**Welcome back.** `neon.visit` holds the last visit. It is stamped (on load,
and when the page is hidden) only by a **plain home visit**: a deep link
(an invite, a game's address) after a long absence does not use it up. After 7 or more days away (`welcomeDue`; a first
visit is not away) a plain visit opens **one** sheet (`src/WhatsNew.tsx`,
`sheetPlan`): "Welcome back!", the games with a daily (sudoku, five-letters,
pixel-logic, tile-trail, defuse) as links, your best day streak, and the top
3 changes (the unseen ones, else those dated since the visit). It is the
What's new sheet with that heading, so the two never stack; What's new alone
is as before. Same dismissal: everything is marked seen.

Tests: `scripts/test-home.mjs` (continue eligibility, welcome trigger, one
sheet), `scripts/test-home-screen.mjs` (390x844 layout: the flame and freeze,
the tile, the sheet, the Settings row; taps >= 44px, no sideways scroll).

## Achievements and records

*Built 2026-11-24 (branch `records`). Lokesh, 2026-11-21: "a personal record
table and achievements so that single player games are also fun and feel
rewarding" — for every game you can play alone (puzzles, and every game
against bots).*

A game declares them in game.json, as **data**: conditions on its
end-of-game result. The platform checks them on each player's own device
after every result it counts (lib/records.js, on lib/stats.js's count),
keeps them, syncs them to the account when signed in, and shows unlocks.
So any game, in any language, adds its own without code: it only reports
the facts its conditions read. The rules are one file, `lib/achievements.js`,
which the device, the manifest check (`scripts/manifest.mjs`: catalog
build, `validate-game`, the PR check) and the Worker all run.

```json
"records": [
  { "id": "time", "title": "Best time", "of": "facts.ms", "best": "min", "by": "facts.level",
    "when": { "facts.solved": true }, "format": "time" },
  { "id": "solved", "title": "Puzzles solved", "best": "count", "when": { "facts.solved": true } }
],
"achievements": [
  { "id": "clean-sheet", "title": "Clean Sheet", "description": "Solve a puzzle without one wrong digit.",
    "glyph": "✨", "when": { "facts.solved": true, "facts.mistakes": 0 } },
  { "id": "speed-easy", "title": "Speedrun: Easy", "glyph": "⚡",
    "when": { "facts.solved": true, "facts.level": "easy", "facts.ms": { "<": 180000 } } },
  { "id": "daily-7", "title": "7-Day Streak", "when": { "facts.solved": true, "facts.daily": true }, "days": 7 }
]
```

**What a condition reads** — the result as one player sees it
(`contextOf` in lib/achievements.js):

| Field | |
|---|---|
| `outcome` | `"won"`, `"lost"`, `"drawn"`, `"solved"`, `"failed"` or `"played"` (co-op without `solved`, one phone), as lib/stats.js reads it |
| `won` | true when `outcome` is `"won"`. A game alone with one seat in an `ffa` result counts as won (Bubble Rush alone): require `"seats": { ">=": 2 }` for a win over someone |
| `place` | 1 for first; null for a one-phone game |
| `kind` | the result's kind |
| `seats`, `bots`, `people`, `alone`, `vsBots` | everyone in the ranking (you included); bot opponents (people on this phone, named in the result's `names`, are people); other people; nobody else; at least one bot and no other person |
| `score` | `scores[you]` |
| `ms` | how long the match took: the host's clock for a managed game, else the result's `ms`, else this device's time from the game's start or last result (at most 90 minutes) |
| `match` | which match of the run, from 0 |
| `streak` | this game's win streak after this result |
| `solveStreak` | this game's solved-in-a-row after this result |
| `facts.<name>` | your `seatFacts` entry, else the match's `facts` |

**A condition** is an object of fields, all of which must hold. A field's
value is either a value it must equal (`"facts.level": "easy"`; null
matches a fact the result does not have), or an object of operators, all of
which must hold: `=`, `!=`, `<`, `<=`, `>`, `>=` (numbers only: a missing
or non-number value never passes), `in` (a list of 1–16 values), `exists`
(true/false). At most 8 fields. No `when` matches every counted result.

**An achievement** is `id` (1–32 of `a-z 0-9 -`), `title` (≤ 32),
`description` (≤ 100), `glyph` (≤ 8 characters: an emoji or a symbol;
🏆 when absent), `when`, and at most one of:

| | unlocks when |
|---|---|
| (none) | one result meets `when` |
| `"count": n` | n results have met it (2 ≤ n ≤ 100000) |
| `"streak": n` | n results in a row of this game have met it (any other result of the game starts again) |
| `"days": n` | results met it on n calendar days in a row (the device's local day) |
| `"distinct": { "of": <field>, "count": n }` | results that met it had n different values of the field (Every Level) |
| `"total": { "of": <field>, "atLeast": x }` | the field's values over results that met it add up to x |

An unlocked achievement stays unlocked, with its time. Progress towards one
is kept and shown ("37 / 100").

**A record** is `id`, `title`, `best` — `min`, `max` or `sum` of the field
`of`, or `count` (results that met `when`), or `days` (the current and the
longest run of days with one) — and optionally `by` (a field: one value per
group, e.g. per level; at most 16 groups), `when`, `format` (`number`, or
`time` for milliseconds shown as m:ss) and `unit` (≤ 8 characters).
A record that gains `by` after players have bests keeps each old best
under no group; `ungrouped` (min or max only, ≤ 40 characters) names the
group it belongs to, and the platform moves it there, keeping the better of
the two (Bubble Rush: `"by": "facts.round"`, `"ungrouped": "60 s round"`,
since every round was 60 s until the length was an option). Without it the
old best shows as the record's title alone. A group shows as the `by`
value with its first letter capitalised, so a game reports a value that
reads on its own ("60 s round", "easy").

**Refused** (as sentences naming the field, like every manifest problem):
an unknown field or operator, a nested path, a comparison with text, an
`in` that is not a list, more than one of the aggregates, an unknown key in
an achievement or record, an id used twice, more than 24 achievements or 8
records. The language has no expressions, no functions and no paths
outside the table: nothing in it can run.

**The platform's own**, with no declaration: every game's panel shows
played, won (and the rate), the best win streak, the wins against each
number of bots and the time played (lib/stats.js); and across games,
**Regular** (10 games), **Veteran** (100), **Seven Days** (a game on 7 days
in a row; a day a streak freeze bridged counts, as it does for the flame:
`stepPlatform` raises the run to the flame's `cur`, never lowers it) and **Explorer** (every listed game you can play alone — bots or
one seat, whatever its section, so Tic Tac Toe (JS) counts; the SDK
example's other language lanes are unlisted and do not — played once).

**A win because the others left** is still a win (stats, First Win, the
streaks), but it shows no skill: a game whose leaves end it reports
whether the win was played out, and its skill achievements and min/max
records require that fact — otherwise a forfeit at move three would set a
"fewest" record no real game could beat. Connect 4 `four`, Neon Fission
`finished`, Five in a Row `line >= 5`, Snakes & Ladders `home`, Ludo
`finished` (review,
2026-11-24; test-records checks every such game.json against a flattering
forfeit — the pinned community ones in CI's build job, after the fetch,
with `NEON_REQUIRE_COMMUNITY=1`).

**Where it shows:**
- a notice (toast) when something unlocks or a record is beaten, over
  whatever is on screen, the end card included — never a dialog;
- **🏆 Records** in the party's top band while no game runs, and **🏆 YOUR
  RECORDS** on the PARTY screen during one (a phone's band has no room for
  a sixth button then: ← GAMES would lose its word), for the game in hand: its records,
  the platform's rows and its achievements, each with a shape and a word for
  its state (✓ in a filled disc, UNLOCKED · date; 🔒 in a dashed ring,
  LOCKED · progress), never a colour alone;
- the profile's **Trophies and records**: the platform's achievements, then
  each game played with its trophies counted; a game opens its panel;
- for friends only, the same on your profile, and **🏆 TROPHIES** beside a
  friend in the party (docs/accounts.md "Records and achievements"). There
  is no ranking: memory casual-not-competitive.

The device's word is taken (UX > performance >>> anti-cheat): nothing
checks a fact against the game, and nothing ranks by them.

**Which games declare them** (2026-11-24): Connect 4, Neon Fission, Neon
Bid, Neon Survival and Tic Tac Toe (JS, the platform's fields only: it is
the conformance reference, so its result stays the same in every language)
here; in lokeshmohanty/web-games Sudoku, Bubble Rush, Five in a Row,
Snakes & Ladders, Ludo, Stack Up, Defuse, Pairs and Tile Trail (2026-12-12), Bingo Night, Pixel Logic and Guess the Word (2026-12-13); in lokeshmohanty/card-games Guess What, 29,
Bridge and Rummy. Undercover and Draw & Guess cannot be played alone.
Each game.json is the list; their results' `facts`/`seatFacts` are in each
game's `result`.

## The rules a game must follow

1. **One bundle per `<script>`.** The shell inlines each script; nothing may
   `import` another file at runtime (no code-splitting, no dynamic import).
   Plain scripts need nothing; bundlers: inline dynamic imports / single-file
   output. *Why:* only inlined scripts run in an opaque-origin frame offline
   (the spikes above).
2. **No network.** The frame's CSP is `default-src 'none'` with inline
   script/style and `data:`/`blob:` media: no fetch, no WebSocket, no CDN.
   Files come from the game folder through the protocol's `asset`; a WASM
   module comes in `init`.
3. **Scripts and stylesheets only from the game's own folder.**
4. **Host-authoritative**, and bots run on the host. A managed game
   (`"state": "managed"`) has the platform do this for it.

## Outside repos: the registry

One file per **repository** — a repo may hold several games:

```json
// registry/<owner>/<repo>.json
{
  "repo": "https://github.com/<owner>/<repo>",
  "commit": "<full 40-character sha>",
  "games": ["draw-guess", "sudoku"]
}
```

**`"branch"` (optional, 2026-11-26).** Games that live on a branch rather
than the default one — Lokesh, about locale-chess's `arcade-v2`: "I want it
to go from this branch itself and not from the main branch". The pin is
still a commit; the branch says which head `just propose`, the Add your game
form and Check for updates follow (lib/propose.js `branchOf`, from the
catalog's `CONTRIBUTORS[].branches`), and the submission check requires the
commit to be on it. `owner/name@branch` (or a `…/tree/<branch>` address)
names it for a new repo. A game at the repository's root is listed as `"."`.

**Every entry names its contributor, in the registry** (Lokesh,
2026-11-26: "ensure that every registry item is linked to a contributor";
then "there is no need to maintain separate contributor.json, instead it can
be inside registry/<contributor>/main.json"). Each owner folder holds their
card, `registry/<owner>/main.json` (`CARD` in fetch-community.mjs), with a
`"name"` (`validateContributor(…, { registered: true })`); `contributorEntry`
throws for a pin without one, so the fetch and the submission check fail.
A game repo's own `contributor.json` is no longer read (registry only).
`main` is the one repo name the registry cannot take: check-submission says
so for a pin-shaped main.json, and the workflow refuses a repo called main.
The submission check also checks a changed card (owner rule as for pins); a
pull request changing only cards is labelled `submission: card`. For an owner
with no card, propose and the Add your game form offer it first (its own
pull request: GitHub fills one new file per page), and `sdk/propose-pin.yml`
writes it into the same pull request — both from the owner's GitHub profile
(`cardFrom`). The arcade's own card is `registry/lokeshmohanty/main.json`
(was the root `contributor.json`), read by build-catalog.mjs too.

`just community` (`scripts/fetch-community.mjs`) unpacks exactly that commit
— GitHub's tarball, or `git archive` from a clone at `../<repo>` that has the
commit (`NEON_LOCAL_REPOS=owner/repo=path` names another) — and copies only
the listed folders, minus `test-*.mjs`, into `community/<owner>/<repo>/`
(git-ignored). It refuses a bad pin, a missing `game.json`, an invalid
manifest, a duplicate id or a game over 10 MB. A web app's site is built
(below); nothing else is built or run. It writes `community/catalog.js` (the
shell loads it after `lib/catalog.js`) and `community/precache.js` (sw.js
`importScripts` it; gifs left out).

Community ids are `<owner>/<id>` — `lokeshmohanty/sudoku` — in party
state and URLs (`./?game=lokeshmohanty%2Fsudoku`).

**`lokeshmohanty/web-games`** holds the games its registry entry lists
(Onitama left out 2026-11-13: a recreation of a published game), registered
exactly like an outsider's repo. `just test`
runs `community` first; the browser suites play those games through it.

## Pins move by the contributor's pull request

Lokesh (2026-11-13): the pull request is the contributor's to open — "add a
button/command to open the create PR page (pre-filled)" — and "once merged,
it should auto deploy" (deploy.yml runs on every push to main). No workflow
of the arcade's opens or merges pins.

**The contributor's own workflow** (Lokesh, 2026-11-26: propose should
happen by itself, from the contributor's side). `sdk/propose-pin.yml`,
published at `…/games/sdk/propose-pin.yml`, goes in the contributor's repo:
on a push to their games' branch it forks the arcade (once), resets the
fork's `arcade-pin/<repo>` onto the arcade's main, writes
`registry/<owner>/<repo>.json` there (the pin's games kept; a new repo gets
every folder with a game.json; `"branch"` when not the default branch) and
opens the pull request, or leaves the open one to follow the new push. Their
token (`ARCADE_TOKEN`, a classic PAT with `public_repo`), plain shell, no
third-party action. The pull request is still theirs, so the submission
check, labels and the owner rule apply unchanged. **VERIFY:** a fine-grained
token reportedly cannot open a pull request in another owner's repo (GitHub
community discussion 106661; peter-evans/create-pull-request 1791), hence
the classic token — not yet tried against GitHub itself; `just
test-propose-pin` plays the API. `just propose owner/repo` (`scripts/propose.mjs`) and
the browser twin `lib/propose.js` (the Add your game view's form,
Contributors' "Check for updates") ask the GitHub API for the repo's head: a
new repo gets GitHub's `/new/main?filename=registry/<owner>/<repo>.json&value=…`
page filled in (head commit, every folder with a game.json); a pinned repo
that moved gets its pin's edit page and the commit to paste (GitHub cannot
pre-fill an edit). The pins' commits ride in the catalog
(`CONTRIBUTORS[].pins`).

**Checking a submission** (Lokesh, 2026-11-13). `submission.yml` runs on
every `pull_request` touching `registry/` (GitHub's path filter is what picks
contributor PRs out; a label added by a workflow could not trigger another
run): read-only token, no secrets. `scripts/check-submission.mjs` judges it —
only `registry/<owner>/<repo>.json` changes; the author's own owner folder
unless their `author_association` is OWNER/MEMBER/COLLABORATOR; a valid
entry; the commit exists (GitHub API), an update is `ahead` of the old
pin, and an entry with a `branch` has its commit on it — then fetches and runs `validate-game` on every listed game, writing
`result.json` + `summary.md` as an artifact. `submission-report.yml`
(`workflow_run`, write access, never checks out PR code) reads that artifact
as data, confirms the PR's head is the judged commit, and sets labels
`game-submission`, `submission: new|update|removal|mixed`, `checks passed` /
`changes needed`, and keeps one result comment current. The rules are tested
without network by `scripts/test-submission.mjs` (`just test-submission`),
which also checks that a manifest saying `"sdk": 1` is refused.

`platform-check.yml` checks changes to the platform itself: on every pull
request touching `games/`, `sdk/`, `lib/` or the checking scripts it
re-validates every game — no secrets, read-only, safe for forks.
`deploy.yml` runs every suite first (`test.yml`, docs/development.md "CI runs
the suites in parallel"), whose build job runs `fetch-community.mjs` and
builds the site; that tested build is what is deployed. `test.yml` also runs
on game submissions from forks, so a new pin's result in the suites shows
before the merge.

## The dev kit

`./?dev=http://127.0.0.1:PORT/<folder>/&game=dev%2F<id>&fresh=1` loads the
game whose `game.json` is in that folder into the real party, as `dev/<id>`
(lib/bridge.js `NeonArcade.devGame`; the party waits for it before
mounting). Only loopback hosts — the `?rs=` rule (`NeonArcade.onLoopback`,
room-join.js); anything else is refused with a toast. Invite links keep the
query, so a second tab joins with the same dev game.

`sdk/dev-server.mjs` is what authors run (CONTRIBUTING.md, step 2, fetches it
from `https://www.lokeshmohanty.in/games/sdk/dev-server.mjs`): no
dependencies, serves a folder on 127.0.0.1 with
`Access-Control-Allow-Origin: *`, `Access-Control-Allow-Private-Network:
true` and `no-store`, refuses paths outside the folder, and prints a link per
`game.json` found (`NEON_PLATFORM` picks another arcade, e.g. `just run`'s).
**VERIFY:** Safari and Chrome's Local Network Access prompt against the live
https site — tested only arcade-on-127.0.0.1 so far (`just test-devkit`).

**The old address, until 2027-02-15.** The dev kit used to live at
`sdk/v1/dev-server.mjs`, and authors may still fetch it from there. The
build (`scripts/assemble.mjs`) publishes a copy of `sdk/dev-server.mjs` at
`dist/sdk/v1/dev-server.mjs`; the source tree has no `sdk/v1/`.
`just test-devkit` checks the copy is served and identical. **Remove the
copy on 2027-02-15** (STATUS.md, Next actions).

`sdk/v2/examples/tic-tac-toe/` (unlisted) is the dev kit's simplest test
game; the listed `tic-tac-toe-*` examples are the templates, one per
language (CONTRIBUTING.md).

## Checking a game

`just validate-game <folder>…` (`scripts/validate-game.mjs`; `--static`
skips the browser): manifest; entry page exists; scripts/stylesheets inside
the folder and present; no runtime code loading (import, `import()`,
`importScripts`, `new Worker("…")`) and no network (fetch, XHR, WebSocket,
EventSource) — **warnings since 2026-11-14** (compiler glue carries such
paths; the frame's CSP is what holds, and a CSP violation fails the browser
check); `RTCPeerConnection`/`RTCDataChannel` fail outright (WebRTC is outside
CSP); no remote URLs; ≤ 10 MB; then, through the dev kit, mounted with bots
at 390×844 with no page/console error, no CSP violation and no sideways
scroll, and a v2 game must say `ready`. sdk-v2.md, "The rules a game must
follow (v2)", has the reasoning.

The browser check starts a game as a tap on its card does (lib/portal.js
`tapLink`, `?game=<id>&fresh=1&mode=bots&start=1`): against bots at once,
at the smallest table. A one-device game starts by itself; a shared one
alone with the friends' controls. Only a game for people alone (`"bots":
false`, such as Draw & Guess) is skipped, as "needs people". From the
quick-start merge (2026-11-22) to 2026-11-23 it looked for SINGLE PLAYER on
the party screen at once, before that is drawn, so every game was skipped
unplayed, the registry's PR check included; `just test-devkit` now fails if
a game that allows bots is not played.

## Web apps: an existing site and its server, unchanged

**Why.** Lokesh, 2026-11-14, about a friend's React + FastAPI chess variant
(rajarshi99/locale-chess): "I don't want people to have to do significant
changes to their code to be able to use my platform. My platform is supposed
to be plug-n-play." So the platform absorbs the gap: a manifest with `app`
(`scripts/manifest.mjs` `validateApp`) and `kind: "shared"` is a web app,
built and run as it is. The author adds `game.json` (with `"sdk": 2`) and a
licence (CONTRIBUTING.md, "Already have a web app?").

**Build** (`scripts/app-build.mjs`, called by `fetch-community.mjs`).
`app.build.run` runs in `app.build.dir` inside a throwaway
`node:22-bookworm-slim` container: no env, no tokens, caps dropped, only the
tarball checkout mounted (`--userns=keep-id` under rootless Podman). For a
deploy that happens in `test.yml`'s build job, which has `contents: read`
only (or, on the emergency path that skips the tests, `deploy.yml`'s
`build-community` job, likewise). The Pages job downloads the result, so
author code never runs beside a deploy token.

A pinned commit always builds the same, so each build is kept
(`NEON_APP_CACHE=dir`, set in all three workflows and restored with
`actions/cache`). An entry's key hashes the owner, repo, commit, game path
and the build tooling (`app-build.mjs`, `py-deps.py`,
`sdk/pyodide/pyodide-lock.json`), so a new pin or new tooling builds again
and nothing else does; entries no pin uses are dropped at the end of a run.
A pull request reads main's entries, but what it builds is saved where only
that pull request sees it. Locally, without the variable, every run builds.
The published folder:

```
web/            the built site (app.build.out, or app.web); every script's
                location/history rewritten to __neon.location/__neon.history
                by esbuild --define (parses, runs nothing)
server/         the Python source (no dotfiles, caches, >512 KB files)
server/wheels/  pure-Python wheels of what it imports that Pyodide lacks
game.json       entry web/<page>; app { web, server { kind, target, path,
                files, deps, wheels, stubs } }; ownColours
```

`scripts/py-deps.py` walks the server's `pyproject.toml` /
`requirements.txt` by name (no version solving): in the vendored Pyodide
lock → `deps`; else the newest pure wheel (`pip download --only-binary
--platform any`, so no package code runs) → `wheels`; else, and every
package needing it → `stubs`. Runners (uvicorn, gunicorn…) are skipped.
Size: 10 MB for web/ + server/ (a game's limit), 5 MB apart for the wheels
(`fetch-community.mjs` `MAX_GAME_BYTES`, `MAX_WHEEL_BYTES`).

**The app's frame** (`lib/bridge.js` `buildFrameDoc` with `app`):
`sdk/v2/runtime.js` (no arcade styles), then `window.arcadeWebApp = { id,
address }`, then `sdk/v2/web-shim.js`, then the app. Root-absolute paths
(`/assets/x.js`) resolve to `web/`; icons and preloads are dropped; the
app's CSS `url()`s are inlined. The shim speaks three protocol messages
(`asset`, `http`, `address`; sdk-v2.md, "The manifest") and:

- `fetch`/`XMLHttpRequest`: a same-address GET that is a file of `web/` is
  served from it (`asset`); everything else — any origin — is an `http`
  request to the app's server;
- `__neon.location`/`__neon.history`: a virtual address on
  `https://app.invalid`. `pushState`/`replaceState` send `address`;
  `location.href = …`/`assign`/`reload` send it with `reload`.
  `History.prototype` is pointed at it too, for inline scripts the build
  did not rewrite;
- `<img>/<source>/<video>/<audio>` `src` and SVG `href`: a path is caught in
  `setAttribute`/the `src` setter — before the browser starts a load the CSP
  would block (a console error, which validate-game fails) — and swapped
  for a blob: URL; markup inserted as HTML is caught by a MutationObserver;
- `window.open` of a file in `web/` shows it in an overlay frame
  (`sandbox=""`, no scripts).

**The server** (`lib/py-server.js`, host only): a hidden
`sandbox="allow-scripts"` frame, CSP `default-src 'none'; script-src
'unsafe-inline' 'wasm-unsafe-eval'`. Pyodide's two ES modules are inlined
with their exports turned into globals (`createPyodideModule` is a
`loadPyodide` option, so the loader imports nothing); its `fetch` asks the
shell for each file (runtime from `sdk/pyodide/`, wheels from the game's
`server/wheels/`). `sdk/arcade_server.py` installs a stub importer
(missing names are classes: `X | None` and subclassing work, calling raises),
replaces `anyio.to_thread.run_sync` (Pyodide has no threads; Starlette runs
plain `def` endpoints through it), imports the app — stubbing and retrying
any installed package that fails to import — and answers each request as
one ASGI call (or a WSGI call). Requests wait until it is up; 20 s timeout.

**Routing** (`NeonArcade.mountApp`): the host's frame calls the server
directly; a guest's goes `p$http` → host → `p$httpr`, bodies base64, 1 MB
cap each way. Addressed messages can be relayed through other phones in
plaintext (memory: addressed-is-not-private) — fine for a shared screen,
not for hidden information. The address is the host's: the host sends
`p$addr` to everyone and a phone whose address differs remounts its frame
there; a guest's own navigation moves only its own screen, and a `p$addr`
from anyone but the host is ignored (2026-11-20). A phone the crown passes
to sends its address at once, so the party follows it rather than keeping
the last host's. A late guest asks the host (`p$addrq`). A crown change ends the game: the server's memory left with the
host.

**Runtime** (`scripts/vendor-pyodide.mjs`, `just pyodide`): Pyodide
314.0.7 from npm (tarball sha512 pinned) plus the wheels of FastAPI and NumPy
and their dependencies from Pyodide's CDN (each checked against the lock's
sha256), into `sdk/pyodide/` (git-ignored, ~18 MB; it was `sdk/v1/pyodide/`
until 2026-11-15) with a lock trimmed to them. Fetched at deploy and in the
check workflows; never by a phone from anywhere but this site. A Python game
(`runtime: "python"`) uses the same runtime. `sw.js` does not precache it; it
is cached on first use in a cache of its own (`RUNTIME`, named by a hash of
its path, names and bytes, so it survives deploys that leave it alone and is
dropped when it moves or changes; docs/spa.md).

**Spikes (2026-11-14, headless Chrome):** Pyodide boots in an opaque
`srcdoc` frame (≈1.7 s core, 0.3 s FastAPI's packages, 1.3 s importing the
app — desktop; phone not measured); a JS `fetch` out of it is refused; FastAPI
with the thread patch and a stubbed `supabase` answered locale-chess's
`/state`, `/new-game`, `/click`. `pushState` to `about:srcdoc?game=X` is a
SecurityError by spec and `location` cannot be redefined — hence the
build-time rewrite.

**Dev kit:** `sdk/dev-server.mjs` serves a source-form app in its published
layout (game.json synthesized, `web/` = your build output, `server/` = your
server folder, scripts rewritten through `npx esbuild`); packages Pyodide
lacks are stubs there.

**Tests:** `just test-webapp` — `scripts/fixtures/webapp/` (plain JS +
FastAPI importing `psycopg2`) with two peers: server on the host only,
both phones answered, shared address, a guest's click seen by the host's
poll, images, the rules overlay, no network from JS or Python, the game
ends when the host leaves.

**Limits:** Python state is lost on host handover; no WebSocket or
server-sent events; a server that needs threads, subprocesses or a real
database does not run; versions of non-Pyodide wheels are not solved.
