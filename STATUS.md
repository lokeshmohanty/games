# STATUS — volatile state

*Update in place; keep short; absolute dates. History lives in git log.*
*Not loaded by default — `AGENTS.md` points here on demand. Keep it that way:
if this file grows past ~10KB, move finished sections to `STATUS-archive.md`
rather than making every session pay for it.*

# TODO(user added)

*Updates/tasks/queries added by the owner; process only when he says, then
act → record → clear the item. This is the single inbox — do not create a
separate `TODO.md`.*

(empty — the Tug of War item was processed 2026-11-15; its block is in
`STATUS-archive.md`)

## Now (2026-12-12)

**Pairs and Tile Trail joined (web-games #23–#25; pin dfa7a30).** Pairs: a
memory game on one board, turn by turn (people on one phone too); Tile
Trail: a tile-matching race on one deal. Both met test-taps' floors as
they came. **Needs a Worker deploy** (Lokesh: `just deploy-worker`) for
`lokeshmohanty/pairs` and `lokeshmohanty/tile-trail` (head-to-head).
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
measured). **Needs a Worker deploy** (Lokesh: `just deploy-worker`) so the
Worker knows `lokeshmohanty/stack-up` and `lokeshmohanty/defuse`
(worker/api/games.js): until then their head-to-head isn't kept.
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
(`presence.online = 2`). **Needs a Worker deploy** (Lokesh): until then
reports 404 harmlessly and nobody shows as away.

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
hold; host options; turn timer (branch `pregame`, worktree
../games-pregame, not pushed).** Lokesh, 2026-12-09/10. Every member sees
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

## Now (2026-12-09)

**Joins that hang when changing parties (branch `fix-join-stuck`, not
pushed).** Lokesh: "some times joining a party gets stuck … primarily in
mobile phones (especially when changing parties)". Cause reproduced: a
party link opened in a new tab beside the old party's tab ended on "open in
another tab" with only a way back into the OLD party. Fixed (JOIN PARTY
<code> HERE; the old tab leaves or, frozen, is hung up on), plus RETRY on a
first code join nobody answered, UPDATE for an older build, a JOINING screen
while an old seat is released, and a bounded IndexedDB open. Details and
verdicts: docs/room-server.md "A link to ANOTHER party offers that party";
test-worker 16. iOS IndexedDB hang: VERIFY on a real iPhone.

## Now (2026-12-08)

**People on one phone in more games (2026-12-08, branch `same-device`, not
pushed; web-games `same-device` too).** Lokesh: "in all games where possible
allow same device player (bot/person/online)". Manifest `"sameDevice"` now
takes `"open"` / `"private"` besides `true`: the platform plays the PERSON
seats of a managed turn-based game (the host's phone acts for its seat on
turn and is sent that seat's view, `view.seat` / `view.shared`), and
`"private"` adds the pass-the-phone cover; any game may ask for the cover
(`cover` request, `arcade.cover`). Flagged: Connect 4, all seven Tic Tac
Toe lanes, Five in a Row, Ludo, Snakes & Ladders (`"open"`), Neon Bid
(`true`, Layer 1: each local person bids behind the cover). Card games
(29, Bridge, Rummy) come later, on `"private"` or the cover. PERSON and
ONLINE still never share a table (tidyPeople) — **VERIFY with Lokesh**
whether mixing them is wanted. The web-games pin moves after its PR merges.
Suites: `just test-same-device` (new), test-managed's pass-game section.

## Now (2026-12-07)

**Four games removed (2026-12-07, branch `remove-games`, not merged).**
Lokesh: "remove the games: Liar's dice, glowdown, battleship, light cycles"
("delete entirely"). web-games `remove-games` and card-games
`remove-glowdown` delete them; here the registry lists drop them, the
Worker's table is regenerated, and every suite, script and current doc that
named them is retargeted (Neon Bid for commit and reveal, Neon Survival for
a ticking game reloaded, Tic Tac Toe for SKIP TURN, Neon Bid at its setup
for a game that cannot be carried on). The registry pins move after the
game-repo PRs merge. Same branch: a game's description moves from its
portal card to its table, lobby and START screen.

**3D dice: live since 2026-12-04.** Ludo and Snakes & Ladders
roll a CSS 3D cube (lokeshmohanty/web-games#5, merged as `5e22b94`; pin moved
by PR #42). The die is written once in web-games `shared/die.js`; the arcade
ships only game folders, so `node shared/sync.mjs` copies it into each game
and `--check` fails on drift (first in the README's test command). Landing
takes `ROLL_MS` 800 (was 360/420); Snakes & Ladders' `BOT_PACE_MS` 900 → 1280,
and it no longer rolls while a move still plays (as Ludo). Previews
re-recorded. PR #43: preview.mjs drives framed games through `gameScope`
(a framed game had been recording a stalled table). Merging needed
reruns of unrelated flaky checks (listed in the CI memory) — both main deploys
were skipped until a rerun.

**Phone fixes in the games (2026-12-05, branch `phone-games`).** Connect 4's
DPR canvas and sliced bot were already done (`e584831`); it now also redraws
on a resolution change with no resize. Neon Fission: a tap is ignored while
this phone's move is in flight, stale refusals are not toasted, and a game
frame's toasts share one slot (`NeonArcade.toast(text, kind, slot)`, shell-wide;
docs/sdk-v2.md). Neon Survival: the canvas border sat inside the drawing
(ship moved ~1% short of the finger) and a finger held between runs threw
the ship — both fixed. Checked in emulation only; a real Android pass and
iOS remain **VERIFY**.

**Feel real (2026-12-06/07; deployed 2026-12-07: games #48 and #49,
web-games #6 and #7, card-games #3 and #4; previews re-recorded).** Lokesh: "make all interactions feel real … as real as
possible"; plus Bridge and Rummy. games `feel-real`: the sound and vibration
settings, SDK `settings`, Connect 4's disc, Neon Fission/Bid/Survival and
Undercover, the pins. web-games: thrown die, Ludo token carry, Sudoku,
Five in a Row, sounds. card-games: the shared drag layer, 29, Guess What,
and the new Bridge and Rummy.
docs/feel-real.md has what was built and what is open (VERIFY on a real
phone: sound and vibration only counted, touch emulated).

**Game table before every game (2026-12-06, PR #47, deployed 2026-12-07).** A card's tap
opens the game's table instead of starting a bots game: player count
(fixed-seat games show it), each seat BOT / PERSON (same-device games) /
ONLINE (code + INVITE A FRIEND on the table; a joining friend takes the
seat), prefilled from `neon.table`. PLAY SOMETHING and reload mid-game stay
instant. Docs: docs/index.md "The quick table".

**Every branch the 2026-11-18..30 entries described is merged** (PRs #14–#32,
#35, and the quick-start, signed-party, web-push and phone-shell merges);
those entries moved to `STATUS-archive.md` on 2026-12-04. Their one-time
deploy steps, checked 2026-12-05 against Cloudflare: every D1 migration is
applied remotely (through 0009); the Worker was last deployed 2026-12-01
08:37 UTC, after the last change to `worker/` (live `/api/lb/…` answers 410);
`VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY` are set and `GET /api/push` serves the
key. Still **VERIFY**, and they need Lokesh:
- Web Push end to end: a real FCM/autopush/Apple delivery and a tap on the
  notification (`.agents/skills/pwa/memory/push-testing.md`).
- `sdk/propose-pin.yml` against real GitHub with a classic PAT.

**Queued (approved by Lokesh, not started):**
- **Worker** — free-plan usage limits; D1 backups; worker deploy from CI
  (Lokesh adds `CLOUDFLARE_API_TOKEN`); join-failure counting.
- **Settings** (sound/vibration) and an accessibility pass.

**Known leftovers:** the local clones are still ../arcade-games and
../arcade-games-v2 (the Sudoku cross-check in test-accounts skips until they
are ../web-games-v2); adapters' result types lack title/details/names; the
Neon Survival preview ends early; Neon Fission is untested at 8 seats in a
browser; a pass-the-phone game counts as a game against bots in the owner's
stats.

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
