# STATUS — volatile state

*Update in place; keep short; absolute dates. History lives in git log.*
*Not loaded by default — `AGENTS.md` points here on demand. Keep it that way:
if this file grows past ~10KB, move finished sections to `STATUS-archive.md`
rather than making every session pay for it.*

# TODO(user added)

*Updates/tasks/queries added by the owner; process only when he says, then
act → record → clear the item. This is the single inbox — do not create a
separate `TODO.md`.*

(empty — the 2026-12-31 retention queue was all built; see "Now (2026-12-31)")

## Now (2027-01-02)

**Party seats, host hold, Daily Puzzles, Bingo 1–25, Ludo board (arcade PR from
`integration-0102`; web-games #37 #38).**
- Party roster has no TEAM A/B/WATCHING: members are ONLINE/PERSON/BOT; a game
  pick seats everyone (watchers only past seats.max, host's PLAY/WATCH list);
  PLAY AGAIN seats mid-game joiners (`ctx.seatNewcomers`).
- Host switching apps keeps the crown: held up to 2 min while `away`, given
  back if it moved (not during a game, not after a leave), TAKE OVER for
  guests after 30 s; a real tab close (pagehide) keeps today's fast succession.
  VERIFY on real phones: iOS Safari pagehide on app switch; a closed tab
  delivering away:false.
- All Games opens with Daily Puzzles (games tagged `daily`).
- Bingo Night: 1–25 · Take turns default preset + Caller · 75-ball; preview
  re-recorded. Ludo: ≤4 players default to the 4-player board.
- Local-only failures on main too: test-party "a name being typed survives a
  roster change"; test-home-screen welcome-back "not again on the next visit"
  is flaky (memory playwright-traps).

## Now (2027-01-01)

**Results & daily streak audit (branch `results-daily`, arcade PR).** Fixes:
a swept abandon no longer erases a played day; reload + host ending no longer
leaves a phantom loss; a guest whose link returns after the end gets the
result; a lone competitive result is "played" (end card GAME OVER, not YOU
WIN); LEAVE PARTY + rejoin counts once; head-to-head `started` survives a
reload; flame re-read at midnight; Seven Days follows the flame. Features:
streak on the account (signed in; the account wins on sign-in, literally) and
"Tell me when a daily is ready" (end-card question per game, push 09:00–11:59
local). Migration `0012_daily_push` (accounts.daily, push_subs.ping_*);
`GET/PUT /api/me/daily`, `PUT /api/push/daily`, cron `sendDailyReady` (runs
after the snapshot: the Free plan's 50 queries/subrequests per invocation).
Shipped 2027-01-01 (arcade #100; 0012 applied, Worker deployed). Unproven by tests: a
real push at 09:xx; the question on the real Sudoku card (test-endcard fakes
it). "Duplicate tab" fixed (pagehide marks a page gone; a copy is not a reload). Protocol games offering rematches
in one run must send `match` (docs/sdk-v2.md).

## Now (2026-12-31)

**Streaks, bot levels, retention (arcade #99; card-games #17; web-games #31–#34).**
- Stats: solved/failed + solve streak for puzzles/coop (results carry `solved`),
  day streaks (decay on read; arcade-wide one with ❄ freezes), leaving a live
  match = loss/fail (per-page marker, reversible after sleep), display fixes.
- Bots: Easy/Medium/Hard everywhere with bots (`"botLevels": true`,
  `opts.botLevel`, default Medium, remembered per game; bots named by level).
  29 bot rewritten (card memory, trump play, sampled search); Five in a Row
  Hard threat search; Connect 4 Hard iterative deepening.
- Retention: public daily + all-time boards for the five solo dailies
  (DAILY tab on Leaderboards; opt-out in profile), share button, personal
  bests, nearest achievement, rival bots, Try Hard?/Easy? offer, CONTINUE tile,
  welcome-back sheet, opt-in streak reminder (Worker cron), Pixel Logic
  gallery, Guess the Word word book + themed weeks (daily unchanged), ghosts,
  Zen/Sprint, mastery ladders.
- **Waiting on Lokesh: Worker deploy** — `wrangler d1 migrations apply arcade
  --remote` (0010_solo_boards, 0011_streak_reminder), then `just
  deploy-worker`; optional `BOARDS_ADMIN_KEY` secret to hide board entries.
  Until then board results queue on the device; new stats fields stay local.
- Local test-taps/test-inputs/test-bots failures on main were Chrome 159
  (frame viewport ÷ DPR); use Chrome 148 (memory playwright-traps).
- Open: a daily abandoned with no result can't reach the boards (needs games
  to announce dailyDate at start); previews not re-recorded yet.

## Now (2026-12-30)

**Undercover: FIND BY: QUESTIONS.** A second way to find the undercover,
set on the setup: one player asks another; whoever answers asks the next
(anyone still in but the one who just asked them), for 1/2/3/5 minutes
(2 by default), then GO TO VOTE (it lights up and buzzes at time; never
automatic). The phone tracks who holds the question and the chain; the clock
now survives a reload in both modes. Local test-taps and test-inputs fail
on main as well (other games; Undercover's input run times out at its
first wait), while CI is green — not looked into.

## Now (2026-12-18)

**florr.io sign-in (#92).** Sign in with Discord cannot work framed
(docs/external-games.md "Signing in to a framed site"): Sign in ↗ opens
florr.io on its own site; with a passkey added there, Sign in with Passkey
works in the frame (checked on Lokesh's phone). **Fixed (fresh-refresh PR): an online refresh of the installed app is the
live deploy** — version.json checked on each navigation (docs/spa.md).

## Now (2026-12-13)

**Guess the Word and Stack Up Turns (web-games #28 + #29, previews #30; pin c2135af).**
Five Letters is now **Guess the Word** to players (id and folder stay
`five-letters`): a physical keyboard keeps typing after PLAY AGAIN and the
rules (the game focuses its own frame), a guess that arrives just after its
row timed out keeps its word for the next row, plus Firefox's ring, ENTER at
larger text and the setup on short phones. The shell now gives any game's
frame the keys back when a sheet closes, on PLAY AGAIN, after a pass cover
and when a match starts (`NeonArcade.focusGame`, docs/inputs.md); checked in
test-inputs for Guess the Word and Tile Trail. Stack Up gained **Turns** (one
board, a swipe each round the table, the default with bots or friends; on
one phone too), game lengths 1/3/5/10 minutes or no limit, and RESUME for a
game played alone. Worker deployed by Lokesh 2026-12-13 (Guess the Word's
new title in worker/api/games.js TITLES); Stack Up needed no Worker change.

**Bingo Night, Pixel Logic and Guess the Word (then Five Letters) joined (web-games #27; pin
72b9efc).** Bingo Night: 75-ball bingo, the caller on the host's tick;
Pixel Logic: a nonogram race on one seeded picture; Guess the Word: a
same-word race, the word kept on the host. test-taps exempts Pixel Logic's
cells (20px and up, two taps under 44px) and Guess the Word's keys (33/37px).
Worker deployed by Lokesh 2026-12-13 for `lokeshmohanty/bingo-night`,
`pixel-logic` and `five-letters` (with the four earlier games).
web-games #26: Stack Up, Pairs and Tile Trail returned "coop" when a friend
left during the setup (the Worker refuses coop for them); now ffa.
The neon theme's call-to-action text (`--on-accent-2`) is black: white on
magenta read 3.14:1, black 6.70:1; check-colours now holds every theme's
text-on-fill and ink pairs to 4.5:1.

## Now (2026-12-12)

**Pairs and Tile Trail joined (web-games #23–#25; pin dfa7a30).** Pairs: a
memory game on one board, turn by turn (people on one phone too); Tile
Trail: a tile-matching race on one deal. Both met test-taps' floors as
they came. Worker deploy for `lokeshmohanty/pairs` and
`lokeshmohanty/tile-trail` (head-to-head): done by Lokesh 2026-12-13.
#24: Defuse's refit no longer throws a Large field's view back to its
corner (CI's webkit test-inputs hit it; test-inputs now checks a refit).
#25: in Pairs a card of the last miss turned again at once no longer
refuses the next card for 4 s (test-inputs checks it, timer held back).

**Stack Up and Defuse joined (web-games #20, #21, #22; pin ca00e0e).** Two
races, each alone or against friends and bots on the same seed/field.
Lokesh's calls on the phone floors (test-taps): Defuse's plates under 44px
take two taps (the first marks, the second acts); Stack Up's end steps the
board aside when its numbers would read under 12px. test-taps' audits take
`scrolled` (phoneFloors: a panned scroll box's clipped targets are not
measured). Worker deploy for `lokeshmohanty/stack-up` and
`lokeshmohanty/defuse` (worker/api/games.js, head-to-head): done by Lokesh
2026-12-13.
Real-phone feel of the two-tap and the hold: VERIFY.

## Now (2026-12-11)

**Every input method has a test; Neon Bid's ruler; WebKit and Firefox
lanes (branch `inputs`).** Lokesh, 2026-12-11. The ruler jumped back to its
old value on release in Firefox (the panel was rebuilt inside the ruler's
pointerup; fixed). His report was from Android Chrome, which was **not
reproduced**: VERIFY on his phone. The inventory is docs/inputs.md, the
checks are `just test-inputs` (shard 5), and the lanes are `just test-engine
webkit|firefox` (CI jobs `webkit` and `firefox`; test-inputs and test-taps).
test-portal and test-pwa are not in the lanes yet: docs/development.md
"Engines" says why.
**Error reports, recovery screen, away status (branch `resilience`).**
Lokesh, 2026-12-11. Reports: POST /api/errors into D1 `kv` (ring of 500,
30 days; no migration), `just errors` to read, Settings "Send error
reports" (per device, on). Boot watch + one-time self-heal: docs/spa.md
"When the app does not start". Away: docs/accounts.md "Away"
(`presence.online = 2`). Worker deployed (Lokesh, by 2026-12-13): reports
and away are live.

**Installed app blank after the 2026-12-10/11 deploys: fixed (branch
`pwafix`).** The old worker's prune deleted the new snapshot mid-install, so
the new worker ran with none (blank offline, Android Chrome). sw.js pins its
own snapshot while installing and checks it is whole; test-pwa now upgrades
from origin/main's worker. pwa memory `upgrade-from-previous-release.md`.
Neon Bid's slider on Android is a separate report, not explained by this.

**Recent Changes: filters, kinds, Today/Yesterday; a "New: …" note on
changed games in My Games (branch `changes-feed`).** Lokesh, 2026-12-11.
Details: docs/index.md "Recent Changes" (entry format incl. `kind` and
`**bold**`; `&about=` filters; seen bookkeeping in lib/changes.js). The
note's setting is per device (no settings sync exists).

**My Games: ADD A GAME, ★ on External Games, shortcuts; External Games
as a collection (branch `shortcuts`).** Lokesh, 2026-12-11. Details:
docs/accounts.md "Favourites and shortcuts", docs/external-games.md.
**Needs a Worker deploy** (Lokesh deploys): `ext:<id>` and
`collection:external` favourites, and `GET/PUT /api/me/shortcuts` (kept in
`kv`, no migration). Until then those stay on the device.

## Now (2026-12-10)

**Shared pre-game page, rules on it, Neon Bid masked gems and readers'
hold; host options; turn timer (branch `pregame`, merged: PR #62).** Lokesh, 2026-12-09/10. Every member sees
the host's pre-game page live, read-only ("<host> is setting up the
game"); a pick from the party's game list now opens it too (it used to
start the game at once); the rules are on it instead of popping up at
start. Neon Bid: future gems are plain squares and are drawn only as
their lot opens; lot 1 of a run waits (3 min cap) for first-time
readers. Host options (manifest `options`, docs/sdk-v2.md "Options") for
Connect 4, Tic Tac Toe (JS), Neon Fission, Neon Survival, Neon Bid;
Undercover's timer is on its own setup. Turn timer (`"turnTimer": true`)
for Connect 4, Tic Tac Toe (JS), Neon Fission; web-games and card-games
need `"turnTimer": true` in their game.json (their `skip`s exist).
VERIFY with Lokesh: list picks keep the roster's teams (the card's table
rule is not applied); Ludo / Draw & Guess guest wording ("The host is
picking the words") is in web-games, untouched here.

## Open from earlier

**Every branch the 2026-11-18..30 entries described is merged** (PRs #14–#32,
#35, and the quick-start, signed-party, web-push and phone-shell merges);
those entries moved to `STATUS-archive.md` on 2026-12-04. Their one-time
deploy steps, checked 2026-12-05 against Cloudflare: every D1 migration is
applied remotely (through 0009); the Worker was last deployed 2026-12-01
08:37 UTC, after the last change to `worker/` (live `/api/lb/…` answers 410);
`VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY` are set and `GET /api/push` serves the
key. Web Push end to end is verified (tested by Lokesh, 2026-12-19). Still
**VERIFY**, and it needs Lokesh:
- `sdk/propose-pin.yml` against real GitHub with a classic PAT.

**Queued (approved by Lokesh, not started):**
- **Worker** — free-plan usage limits; D1 backups; worker deploy from CI
  (Lokesh adds `CLOUDFLARE_API_TOKEN`); join-failure counting.
- **Settings** (sound/vibration) and an accessibility pass.

## Archive

Finished work is in `STATUS-archive.md`. Durable gaps (untested 8-player
cap, bot strength, Draw & Guess's addressed word, `secrets.channel()` with no
user, iOS) are in docs/index.md "Honest gaps", not here.

## Next actions

- [ ] **2027-02-15: remove the dev kit's transition copy.** `scripts/assemble.mjs`
      publishes `sdk/dev-server.mjs` at the old address `sdk/v1/dev-server.mjs`
      (SDK v1 removed 2026-11-15, branch `cleanup-v1`; docs/platform.md "The dev
      kit"). Then drop its copy step, the check in `scripts/test-devkit.mjs`,
      and the notes in docs/platform.md, docs/spa.md, docs/sdk-v2.md,
      docs/development.md and the Justfile, and update web-games' README
      dev-kit curl line to `sdk/dev-server.mjs`.
- [ ] **More one-device party games.** `local: true` makes them cheap now, and
      the category is the one the arcade was missing. Candidates, roughly in
      order of how different they are from Undercover: a **hot-potato word
      game** (a letter combo and a timer that goes off when it likes — frantic
      rather than deductive), **charades/fishbowl** (teams, a timer, words
      everyone types in first), and a **werewolf narrator** (deal roles by
      passing, then the phone runs night and day).
- [ ] `lib/rounds.js` (the `timer.*` service, Neon Bid's clock) does not
      survive host succession; managed games are handed over (docs/sdk-v2.md
      "Handover"), this clock is not.
- [ ] There is no bot-difficulty concept (Neon Bid's bot wins every
      measured game); if one is wanted, decide it once for every game (Bubble Rush's bots are being
      softened now).
