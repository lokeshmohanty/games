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

## Now (2026-12-18)

**florr.io sign-in (#92).** Sign in with Discord cannot work framed
(docs/external-games.md "Signing in to a framed site"): Sign in ↗ opens
florr.io on its own site; with a passkey added there, Sign in with Passkey
works in the frame (checked on Lokesh's phone). **Open: the installed app
is still outdated on refresh.** On 2026-12-18 the phone's app kept serving
the old snapshot over several online refreshes until the new worker had
downloaded all ~850 files (a few minutes); sw.js `snapshot()` has no version
check on navigation, against the 2026-12-13 rule (memory
never-outdated-on-refresh). Not fixed yet: waiting on Lokesh.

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
game played alone. **Needs a Worker deploy** (Lokesh: `just deploy-worker`)
for Guess the Word's new title in worker/api/games.js TITLES; Stack Up needs
no Worker change.

**Bingo Night, Pixel Logic and Guess the Word (then Five Letters) joined (web-games #27; pin
72b9efc).** Bingo Night: 75-ball bingo, the caller on the host's tick;
Pixel Logic: a nonogram race on one seeded picture; Guess the Word: a
same-word race, the word kept on the host. test-taps exempts Pixel Logic's
cells (20px and up, two taps under 44px) and Guess the Word's keys (33/37px).
**Needs a Worker deploy** (Lokesh: `just deploy-worker`) once this pin and
games-table are merged, for `lokeshmohanty/bingo-night`, `pixel-logic` and
`five-letters` only (the four earlier games were deployed 2026-12-13).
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

## Open from earlier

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
