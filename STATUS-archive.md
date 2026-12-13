# STATUS archive — finished work

*Moved out of `STATUS.md` on 2026-11-14 so sessions reading it don't pay for
history. Read-only record; current state lives in `STATUS.md`, the full
story in `git log`.*

## Undercover topics, no-repeat deal, scores (2026-11-13) — pushed to main

`games/undercover/words.js`: 754 pairs in 14 topics × easy/hard; WORDS screen
(topics multi-select + EASY/MIXED/HARD, saved per device); deal avoids pairs
already dealt on this phone (`ctx.storage` "seen"); topic shown on reveal;
running scores (civ 1 / undercover 3 / blank 4), saved per device, with RESET SCORES. sw.js v32
precaches words.js. test-undercover + test-bots green. Preview gif re-recorded (preview.mjs now
serves over http so framed games load, and exits explicitly).

## Themes, search, contributors, PR-only pins (2026-11-13) — live (9f3c0bd)

Built and green (every `just test` suite + accounts + social): lib/theme.css
+ theme.js (Paper default from lokeshmohanty.github.io, Neon; fonts
self-hosted; frames follow; check-colours lint), two-choice game pages
(PLAY WITH BOTS / PLAY WITH FRIENDS, code only for friends), portal search
(author: type: tag: players: from:), lib/nav.js (GitHub + Add your game top
left, tabs), contribute.html (CONTRIBUTING.md rendered), contributors.html
(contributor.json), registry-bump.yml (pins move only by PR; trusted owners
auto-merged). arcade-games branch `themes`: palette + contributor.json.
Published 2026-11-13: games main 9f3c0bd (site deployed, checked live in
both themes), arcade-games main 4ae4d37. The site still pins arcade-games
efabb70 (old colours).
Then (branch `propose`, not pushed): Lokesh dropped the bump workflow — PRs
are the contributor's; `just propose` / the site's Propose form and Check
for updates open GitHub's page filled in; merge → deploy.yml. Cards: PLAY
WITH BOTS / PLAY WITH FRIENDS on hover or tap, no PLAY NOW.
Live 2026-11-13 (a6fb6bf): propose + cards, verified on a phone.
Then (branch `submissions`): submission.yml + submission-report.yml check and
label every PR touching registry/ (rules in check-submission.mjs, tested;
the full check passed on a trial bump of arcade-games to 4ae4d37 and refused
it from another author). platform-check.yml is the old registry-check.
Next: Lokesh opens the arcade-games pin PR himself (edit link from `just
propose lokeshmohanty/arcade-games`) — the first live run of the check.

## Phases 1–6 (2026-11-13) — merged, site and Worker deployed (b35232de)

Built and green locally: stats/favourites/recents + portal from catalogs
(Phase 1); accounts, ranked matches, leaderboards, hourly GitHub snapshot,
feedback, friends + presence + invites, groups (worker/api/, D1, UserLive;
lib/account*.js, profile.html, leaderboard.html) — docs/accounts.md.
test-worker converted to frames: it caught that sandboxed games lost
`secrets.keep` across a reload (no sessionStorage in the frame) — **live on
main since b597fb6**; fixed here (NeonArcade.sessionStore via the bridge).
Green 2026-11-13: every `just test` suite + test-accounts (100) + test-social
+ test-worker. arcade-games: branch `platform-2` (titles, reportResult),
registry pinned to its local commit — push + re-pin before merging.
Setup done 2026-11-13: D1 `arcade` (APAC), all secrets, OAuth apps, GitHub
App, Worker deployed; live API/redirects/room server verified.
Identities live 2026-11-13 (main 16c0777, D1 migration 0002 applied, Worker
ff2ca98d): one account connects Google + GitHub; GitHub sign-in is the GitHub
App (client Iv23…); its user token kept AES-GCM encrypted; feedback requires
GitHub and posts as the player's own comment. The one live Google account was
copied into `identities`. Old OAuth app secrets (GITHUB_CLIENT_ID/SECRET)
still set — delete them and the OAuth app (GitHub sign-in now verified).
Seen live 2026-11-13: GitHub connected to the Google account, and feedback
posted as the player's own comment (undercover thread, author lokeshmohanty).
Still to see live: a ranked game between two real accounts, the first
`stats` snapshot commit; real-phone check (sandbox wake lock / audio /
fullscreen; dev kit from Safari).

## Platform rework (2026-11-13) — merged to main on Lokesh's confirmation

Plan: `~/.claude/plans/1-a-b-2-generic-whistle.md`; design: docs/sdk.md;
author workflow: CONTRIBUTING.md. All games framed: four in `games/<id>/`,
five from `lokeshmohanty/arcade-games` (pushed, main 24eeffe) via
`registry/lokeshmohanty/arcade-games.json`. Onitama removed everywhere
(Lokesh: "leave onitama out" — a recreation of a published game); a local
branch `backup/import-with-onitama` in ../arcade-games keeps the old import.
Dev kit, example game, `validate-game`, PR check, deploy fetch step built.
Green 2026-11-13: full `just test` incl. devkit; validate-game on all games.
Next: portal cards from the catalogs; then Phases 1–6 (stats → accounts → …).
Not yet: test-worker (wrangler) still drives games in-page — needs the
frame rewrite test-party got; real-phone check of wake lock / audio /
fullscreen in the sandbox; dev kit from Safari / Chrome LNA prompt.

## Leaving and presence (2026-11-12) — committed (e55a33c…c6a9856)

Every exit asks (in-page `<dialog>`, not `confirm()`), back/swipe-back trapped,
`beforeunload` with others present, toasts for join/leave/lost/back/crown —
docs/index.md "When the host goes", lib/README.md lobby.js table. sw.js v13.
Green: test-party, test-bots, test-room, test-worker (wrangler dev), codec,
hub, worker-do, pwa, scan. test-plumbing has 2 failures that come from the
*other* in-flight net.js work (offer resend), not this — HEAD + this change
passes. test-pair/test-nat/test-live helpers moved to the dialog, not run.
Not yet tried on a real phone (iOS swipe-back, Android back gesture).

Audit backlog (2026-11-12), owner to pick — highest first:
- [x] Party: way back from a running game — PARTY pill → party screen over
      the game, BACK TO GAME / END GAME (2026-11-12, test-party).
- [x] Host leaves mid-game → the game *ends* with a notice (new host clears it
      after 1.5 s; game page ends the session with a way on). Not resumed:
      games still keep state on the starting host (2026-11-12, test-party,
      test-bots).
- [x] Game pages are party shortcuts (Lokesh, 2026-11-13): `connect4.html`
      etc. redirect to `party.html?game=<id>&fresh=1`, a quick start (PLAY A
      BOT / INVITE A FRIEND / START GAME) then an ordinary party — code, rejoin,
      PARTY, END GAME, turn banner. `mountLobby` / `mountGamePage` /
      `goJoinCode` removed. test-worker 13, test-bots (ported, kept off the
      deployed server), test-room (scripts/room-harness.html). Preview gifs
      re-recorded through the party shell (b99b69f).
- [x] A crown change hands the running game over (`takeOver()` per game,
      `rounds.adopt()`); the old host's seat is held; hidden-info games resume
      at a clean point; Battleship still ends (Lokesh, 2026-11-13; test-worker
      14, test-party).
- [x] Returner after reload re-synced: party shell's mounted notice →
      host's `onPeerJoin(id, {back})`; draw & guess replays the canvas and
      re-announces its clock (2026-11-12, test-worker 10).
- [x] Reload keeps secrets: `secrets.keep/kept` (sessionStorage), restored
      only against the published digest; battleship re-sends the missed
      volley (2026-11-12, test-worker 10). Not covered: a reload that outlasts
      a call's 4 s opening window (Liar's Dice) or the 4 s open phase (Neon
      Bid) still misses that opening.
- [x] Turn games on a RECONNECTING seat: banner "Waiting for X — reconnecting
      (0:30)", then the host decides WAIT / SKIP TURN / END GAME (Lokesh: host
      decides, 30 s). `NeonArcade.turnWait`, in Connect 4, Onitama, Liar's Dice.
      Onitama: a side that leaves loses (2026-11-13, test-worker 11).
- [x] Wake lock while a game runs (`NeonArcade.keepAwake`); `away` published
      on the member record when the page is hidden (roster AWAY, turn banner
      "switched away"); Tug of War / Neon Survival pause for everyone while
      the host is out of the app, "Resuming in 3" on return
      (`NeonArcade.hostPause`) (2026-11-13, test-party). Wake lock not tried on
      a real phone; headless Chrome grants it.
- [x] Bots stay when the crown moves (`_vacateCrown` no longer drops them; the
      new host plays them next game) (2026-11-13, test-plumbing, test-party).
- [x] Moving on from a held seat (portal START A PARTY, code link, invite)
      releases it first (`busy` → "open in another tab"); a code link to your
      own party reconnects; a release is announced `released:true` and the mesh
      drops the seat at once; `online` redials at once; offline strip
      (2026-11-13, test-worker 12, test-room). Worker deployed 2026-11-13
      (version 5b7a8599): test-live all passing, and a raw probe saw
      `released:true` from production.
- NAT lab scenario 11 is **flaky run alone** (`--only=11`): "cone host
  reload: full mesh back (the carrier pair too) in < 6s" takes ~15.5 s in
  most isolated runs, on the committed code too (3/5) — passes inside the
  full lab. The full run of 2026-11-13 failed once on "…on the first try, no
  swap" with `pair: null` (stats unread; the reload took 0.3 s). Neither
  touches the new release/online paths (instrumented). Not investigated.
- [x] Perf: party `render()` skipped while hidden behind a game (drawn on
      PARTY / game end), keeps a name being typed, QR encoded once; invites
      withdrawn on CANCEL / replace / close (`invite.withdraw()`); Link queue
      capped at 8 MB past the channel buffer — the link is dropped and the
      pair relay (2026-11-13, test-party). Game pages' lobby invites not
      changed.

## Neon Bid (2026-11-12) — shipped in 25c76f2

New game per `docs/neon-bid.md`: `games/neon-bid.js` + `neon-bid.html`,
party/portal/sw.js (VERSION v12) wired, `scripts/test-neon-bid.mjs` in
`test-rules`, a full-table section in `test-bots.mjs`, preview gif recorded
(`just preview neon-bid`, 480px profile). Not yet played by a person on a
phone; bot strength vs humans unmeasured (it wins 100% vs both baselines).

## Current focus (2026-11-11) — multiplayer fix pass

Review of net/party/lobby/room-join + worker, then fixes (uncommitted until
Lokesh reviews). Headlines:

- **TURN removed** (Metered fetch in the worker; Lokesh: join by code "if
  possible without turn, remove it"). Code join = SDP over the room server,
  then plain STUN — identical NAT behaviour to scan/paste.
- Host could never reconnect after reload (hub named the rejoiner as its own
  offerer); a second guest reload never got an offer; code joins could hang
  with no error. `joinRoom` now resolves on first open link or rejects
  `no-answer` (~30s; also waits for a host). Verified against real `wrangler dev`, not deployed CF.
- Claim release on deliberate leave; per-IP rate limit (was one shared
  bucket); hub rebuilt after hibernation; reachability probe is `GET /ping`
  on the routing Worker (was a WS `ping` to one hot room object).
- Review fixes (2026-11-11): `release` op so START A NEW PARTY never knocks
  a live tab off its seat (`busy` → "open in another tab", nothing started);
  `?rs=` honoured only for a loopback server (else storage `neon.rs`) —
  a link-chosen server could swap DTLS fingerprints; no owed leave after a
  final redial failure; the offer backstop drops a set-aside glare offer.
- net.js: `party.term` reconciles two hosts; leave() broadcasts `__gone`,
  clears suspect timers, closes late links; relayed offers time out; public
  `room.heir()`; `claimHost`/`getPeers` removed; 3s `disconnected` grace
  (re-crown after a closed host tab ~11s, was ~8s — set
  `DISCONNECT_GRACE_MS` to 0 to revert).
- party/lobby: leave buttons really leave, RETRY on network errors, QR for
  the party code, invite/reply panel + helpers deduplicated into lobby.js.
- **NAT lab** (`just test-nat`, docs/network-testing.md): namespace NAT routers
  + real Chrome + real `wrangler dev`, 8 scenarios green. Found and fixed: a
  no-path join said "nobody answered" at 30s (now `no-route` at ~15s); network
  switch healed only after 40s+ with two hosts; a blackout just longer than
  the link's patience never healed (isolated member now re-announces to the
  room server; glare rule); hostNewGame dropped `?rs=` (since moot: the lab
  sets `neon.rs` in storage, and NEW PARTY carries no query).

Open:

- [x] Brute-forcing different codes: per-IP `IpGate` Durable Object, charged
      before every host/join (2026-11-11; tested in test-worker-do and under
      wrangler dev in test-worker).
- [x] `full` is its own relayed message (`{t:"full", to}`), not `sdp:"full"`.
- [x] Leaves are acknowledged before navigation (`roomSettled()`); a reload
      with a token reconnects (RETRY) even when the server is unreachable.
- [x] Review follow-ups (2026-11-11): valid claims never charged (LAN/CGNAT
      parties were getting `blocked` for good); gate errors fail closed;
      IPv6 limited by /64; same-token tabs no longer fight (4409 → the
      displaced tab stands down, "open in another tab"); a leave mid-redial
      is owed and paid; `?stun=` removed (storage-only `neon.stun`); glare +
      failed offer answers the set-aside offer.
- [x] Hibernation/eviction on real Cloudflare (2026-11-11, a
      `wrangler deploy --temporary` preview deployment, `just test-live`):
      eviction proven by instance id; relay, close notice, held claim, guest
      and host reload rejoin, and the 15-min alarm all held. Flows (join,
      reloads, RETRY, two tabs/4409/busy, leave, full at 8) and the IpGate
      on real CF-Connecting-IP green too.
- [x] Timing oracle: measured live (101 live 543 ms vs never-used 727 ms
      median, 93% one-shot) → every upgrade now spends a refundable *dial*
      at IpGate, 429 past 20 unrefunded/5 min (live-verified: 20 probes,
      then 429). Latency gap remains; its price is now a guess's.
- [x] **Permanent deploy** (2026-11-12): https://neon-arcade-room.lokeshmohanty.workers.dev
      (`preview_urls = false`), wired into `roomServerUrl`. Live suite
      green there over IPv4 and IPv6 (flows; hib post-idle; gate run
      alone). IPv4 is *not* challenged on this account.
- [ ] **Room-server gaps closed (2026-11-12, uncommitted, NOT deployed):**
      owed leave is a `release` (retried on `busy`, ≤ 6 s nav hold); dial
      budget = guess budget (10), a host's dial is never refunded (it was a
      free scan), dial gate fails closed (503). Cost: a shared address with 10
      unrefunded dials 429s its members' re-dials for ≤ 5 min — see
      docs/room-server.md Honest gaps. Needs deploy, then `just test-live`
      oracle/gate (budget 10) — VERIFY.
- [ ] **Shared-address cost removed (2026-11-12, uncommitted, NOT
      deployed):** member passes (HMAC of `code.id.exp`, issued with every
      seat, presented on every re-dial's URL, verified by the routing Worker
      before IpGate → uncharged) and server-drawn host codes (`/room/new`,
      create-if-free reservation, no dial/guess, capped HOST_ROOMS = 30 /
      5 min / address). Budgets stay equal (10). A shared address now loses
      only *newcomers'* joins after 10 typos. sw.js → v11. Before deploy:
      `openssl rand -base64 32 | wrangler secret put ROOM_PASS_KEY` in
      worker/ (orchestrator; worker/README.md). After deploy: `just
      test-live` (flows, hib), then `--only=gate` alone (asserts a pass
      re-dial from the exhausted address) and `--only=oracle` alone —
      VERIFY. Installed PWAs need the new room-join.js before the old
      client's `{t:"host",code}` stops working: the deploy removes
      client-chosen hosting, so old cached clients fall back to the classic
      flow until they update.
- [ ] **Review fixes on the above (2026-11-12, uncommitted, NOT
      deployed):** one ask per socket (`bound`) + atomic dial refund
      (pipelined joins refunded once each); `/room/new` reservations lapse
      after 15 s (`reservedAt`, alarm, never re-clocked on wake); hosting
      also capped per IPv6 /48 (120 / 5 min); canonical-base64url passes
      only, member ids ≤ 64 (`bad-id`); a 429 is now a Worker-accepted
      socket saying `blocked` ("Too many attempts", not "Could not reach").
      After deploy: test-live `redraw` on a *debug* deploy (`--var
      ROOM_DEBUG:1 --var ROOM_TEST_FORCE_REDRAW:1`), and `gate`/`oracle`
      read `blocked` — VERIFY (docs/room-server.md Honest gaps).
- [ ] **One-direction NATs (2026-11-12, uncommitted, NOT deployed):** the
      two-machine test (Airtel CGNAT ↔ bhaskara) connected only when the
      Airtel side offered; guest reloads failed 15/16. Cause verified: the
      isolated host's re-announce closed its socket 1 s before re-dialling,
      and the returning guest landing in that gap was named offerer. Fixes:
      `rejoinServer` dials first (the hub's 4409 replaces the retired
      socket); a pair whose first ICE try fails is retried once with the
      roles swapped (room server and mesh relay; retry flag; no hub
      change). NAT lab `portdep` profile + scenario 10 (reproduced the
      failure before the fix). Cost: unconnectable code joins now report
      no-route at the 30 s deadline (was ~15 s); a wrong-direction pair
      takes ~15 s longer (now every Airtel-*host* reload). After deploy:
      `just test-pair --runs=3` — VERIFY guest reload ok, host reload
      ~20 s. Review fixes (same day, uncommitted): a leftover unanswered
      invite no longer mutes the swap/no-route (`_trying` counts only
      links with a peer; glue `dropInvites` on glare loss, backstop,
      `connected:false`); only the marked retry (`r.` code prefix,
      `isRetrySignal`) skips glare; a rejoinServer replacement keeps the
      guards of answered offers only (drops the unanswered invites); the join deadline waits SWAP_WAIT_MS once for a swap
      under way (worst case 38 s). test-room 6e11–6e14.
      Regression fixed (same day): dialling first left NAT lab scenario 5
      ("blackout outlasting the link by 5s") failing ~half the runs — an
      `offering` notice delivered on the socket being replaced made the
      blacked-out member offer with host-only candidates; answered, it
      muted the peer's offer and failed for good. Such notices are now
      deferred until the replacing dial lands (room-join `owed`); heals
      2.3 s after the network returns. test-room 6e15; trap in
      memory/cross-network.md.
      Open watchdog (same day, uncommitted): a direct link not open 20 s
      after both descriptions (`OPEN_TIMEOUT_MS`) is failed like ICE
      `failed` — an answering link stuck in `connecting` no longer blocks
      the swap/verdict. test-room 6e16; NAT lab 1 run green (5, 6, 10).
      Regression fixed (same day): it also armed the *manual* answerer, so
      a scan/paste reply carried back after 20 s found the guest closed
      (no-route). The answerer now arms only on `answerInvite(code,
      { watch: true })` (room-join alone); a link whose ICE is up gets one
      more period before failing. test-room 6e17, 6e18.
- [ ] **Hard-NAT glare preference + honest manual replies (2026-11-12,
      uncommitted, NOT deployed):** net.js `classifyNat` (two STUN ports,
      one socket; `room.natHard`), offers marked `h.`; glare: a hard offer
      beats a plain one, else lower id; a hard member offered to with
      nothing in flight offers back. NAT lab: `cone` soft, `portdep` hard
      (second STUN port 3479); scenario 10 every reload, both directions,
      < 6 s on the carrier's own offer (15.4 s swaps with it off).
      Manual flow: reply screen says "right away"; a pre-open no-route says
      too late / no direct path + MAKE A NEW REPLY. VERIFY on the real pair
      after deploy (`just test-pair`, both `--remote-hosts` ways): Airtel
      must read hard, bhaskara soft, reloads ~2 s. Mesh relay still swaps.
      Review fixes (same day): a set-aside offer is answered if ours goes
      unanswered for `GLARE_FALLBACK_MS` (6 s) — tabs still on a5a679d
      cannot read `h.`/`r.` and never answer — and the backstop answers a
      held one instead of dropping it (test-room 6e20, 6e8); the NAT is
      re-classified on isolation and `online`/connection `change`, cached
      per STUN set (6e21); Firefox foundation grouping marked VERIFY.
      classifyNat decides per address family: bhaskara (soft IPv4, dead
      Tailscale IPv6 timing out 701) read `null`, now `false` in ~2 s
      (`NAT_SOFT_SETTLE_MS`); stubbed-stream test in test-room.
- [x] **Firefox + two-carrier verification (2026-11-12, against d6c7f18
      as deployed; test/docs changes uncommitted):**
      Firefox groups srflx foundations by base like Chrome —
      `classifyNat()` `true` on Airtel, `false` on bhaskara; its
      `icecandidateerror.address` is `null` (harmless). `just test-pair`
      on production, new `--browser=firefox` / `--remote-browser=firefox`:
      7/7 runs (Firefox↔Chrome both ways ×2, Firefox↔Firefox, Chrome
      control both ways) passed every phase on Airtel's offer, no swap.
      NAT lab scenario 11 (both `portdep`; + a cone third): direct on the
      first try, 0.3 s, also over the mesh relay.
- [ ] **Returning host republishes (2026-11-12, lib/net.js, uncommitted,
      NOT deployed):** found by lab 11 — in a three-member party a host
      reload left a member who had concluded the host gone unlinked with
      its own crown, for good (3/3). `_applyParty` now commits a record
      that newly names us host. test-room 6e22. Sibling (same day): a
      member back from a reload was offered to over the relay before
      anyone had relinked it — offer lost, seat held RECONNECTING, never
      re-meshed. `__alive` on link open, same-envelope resend on it, and a
      fresh offer once after an unanswered expiry. test-room 6e23.
      `just test`, `just test-worker` green; `just test-nat` green but
      for scenario 7 (classic invite textarea never appears — fails the
      same with HEAD's net.js; the tree also carries someone else's
      uncommitted lobby.js/party.js/styles.css work, suspected, VERIFY).
      Needs the owner's review + deploy, then `just test-pair` on
      production (and a three-device party, VERIFY).
- [ ] Real cross-network *success* (two different public addresses, real
      phones/carriers) untested: `just test-nat-live` (slirp4netns) works,
      but from one public IP behind a non-hairpinning CGNAT every pair is an
      explicit no-route — see docs/network-testing.md live mode.

## Previous focus (2026-10-18)

The room server shipped. A Cloudflare Worker + Durable Object (`worker/`) now
handles rendezvous: join by six-digit code, rejoin after reload (TURN was
served alongside until 2026-11-11). All game data still flows peer-to-peer; the room
server sees only SDP offers/answers. Progressive enhancement throughout —
when it is unreachable, the classic scan/paste flow is offered unchanged.

Shipped this session:

- `worker/hub.js` — pure room-hub logic (codes, claims, TTLs, rate limits),
  imported by `worker/index.js`'s Durable Object shell.
- `lib/room-join.js` — client glue: `hostRoom`, `joinRoom`, rejoin tokens,
  reachability probe, `makeMockRoomServer` for tests.
- `lib/net.js` — `reconnectGraceMs`, `onLeave` hook, `serverPeerState`
  advisory, `_vacateCrown` extraction, `rs`-flag support.
- `lib/party.js` — joinCodeFlow, reconnectFlow, party-code display in the
  roster.
- `lib/lobby.js` — joinCodeFlow with `#c=` hash routing.
- `scripts/test-hub.mjs` + `scripts/test-room.mjs` — hub rules tested without
  a deploy; client tested against the in-page mock with real WebRTC.

Two bugs the room tests caught and fixed:

- `from` was undefined in the mock's offer/answer relay (the guest's answer
  went nowhere). Fixed by reverse-looking-up the sender's ws.
- `rs` was never set on members, so `_confirmGone`/`serverPeerState` never
  held a seat for the reconnect grace. Fixed in the wire's `onPeerJoin`.

One design decision recorded in the multiplayer skill memory: **the mesh is
authoritative**; the room server's peer-state notices are advisory and are
outranked by any live link.

Remaining for deploy (see `worker/README.md`):

- [x] Deployed 2026-11-11: `https://neon-arcade-room.lokeshmohanty.workers.dev`, wired into
      `lib/room-join.js`'s `NeonArcade.roomServerUrl` (it held a dead
      placeholder, `games-party.workers.dev`, before). (A self-hosted server is set per browser with
      `localStorage["neon.rs"]`; `?rs=` is honoured only for loopback.)

## Previous focus (2026-08-27)

Plumbing first, then a deep game, then a casual one — in that order, mobile
first throughout.

Shipped this session:

**Plumbing.**
- `lib/secrets.js` — sealed private channels and commit-reveal. The problem it
  solves is specific: an addressed `send({ target })` is relayed through another
  *player's* browser whenever a pair cannot connect directly, which with no TURN
  server is routine. Keys are ECDH on the party record (it already replicates to
  late joiners), payloads are AES-GCM with the channel, sender and recipient
  authenticated. Commitments hash a **canonical** serialisation, because
  `JSON.stringify` key order is not stable across a round trip.
- `lib/rounds.js` — the round/phase clock Draw & Guess had written by hand, plus
  the two things it lacked: a `collect` phase that ends when everyone has
  submitted (simultaneous turns, which suit this transport better than anything
  else), and `botSubmit` so a collecting phase is not held open by a seat with
  no browser behind it. Durations on the wire, never timestamps.
- `lib/ui.js` — the stage/HUD/overlay chrome four games had each rebuilt.
  Factory functions over plain DOM. `setHud` updates text nodes in place.
- `room.setMeta()` in `net.js`, refusing the fields the party record owns.
- `scripts/test-plumbing.mjs` (31 checks) drives **real `Room` routing over a
  fake transport**, which is the only way to read the wire and prove the relay
  carries ciphertext.

**Onitama** (`games/onitama.js`, `onitama.html`) — the deep one. Rules and the
alpha-beta search live *outside* `mount`, as `NeonArcade.onitamaRules`, so
`scripts/test-onitama.mjs` plays whole games with no document. Iterative
deepening under a 500ms budget. Beats random play 20/20.

**Light Cycles** (`games/light-cycles.js`, `light-cycles.html`) — the casual
one. Grid on a fixed tick, so eight players cost a few dozen bytes per tick and
peers accumulate the trail from head positions. Bot scores **territory**
(Voronoi), not just open space. Beats a never-crash rider 30/30.

**SolidJS was re-weighed and re-rejected** (asked again 2026-08-27). Reactive
surface is ~20% of the code; JSX needs a compiler emitting ESM, which browsers
refuse over `file://`. `lib/ui.js` is the counter-offer from the 2026-08-10
analysis, finally built.

**Battleship** (`games/battleship.js`, `battleship.html`) — the game the
plumbing existed for, built next because two of the three top Next actions said
nothing used it yet. Nobody holds anybody's fleet, not even the host: you commit
to yours, answer hit-or-miss for your own board, and open the commitment at the
end. **Verifying the digest is not enough** — it proves only *when* the fleet was
fixed, so the reveal also replays every answer against it, and refuses a
revealed fleet that is not legal. `test-battleship.mjs` tests the audit by
breaking it four ways. Both players fire in the same round (`rounds.js` with
`collect: true`) rather than taking turns, which is the shape that suits this
transport: nobody waits on a turn order.

**Liar's Dice** (`games/liars-dice.js`) — and a correction. It was meant to be
the sealed channel's first user: host deals five dice to each player, privately.
**That build is wrong.** `secrets.channel()` seals against the *peers relaying*
a message, never against the sender — a host that deals is a host that has read
every cup, and the host is a player. So it does what Battleship does: each
player rolls their own dice and commits before a bid. The generalisation:
commit-reveal is the answer whenever players can generate their own secret; the
sealed channel only earns its place with a **shared deck** dealt without
replacement, which is still unbuilt.

**Draw & Guess moved onto `lib/rounds.js`** — the game the scheduler was
generalised *from*, which is what makes it the proof. A `phase` string, a chain
of `setTimeout`s and a re-check in every callback became one declaration; the
re-check is gone because a disposed scheduler fires nothing. `timeLeft` stopped
being broadcast — each peer counts down from the duration the host sent, and
`test-party.mjs` asserts three peers agree to within a second.

`rounds.next()` was added for both: a phase that ends on a game event rather
than a clock (a called bluff; everyone guessing right).

**Oh Hell removed** (2026-08-27, at Lokesh's call). It was the sealed channel's
only user and it worked, but sealing cannot protect a hand from the *dealer* —
the host deals and the host is a player — and no commitment fixes that, because
the host chooses the shuffle it would commit to. Mental poker is the honest fix
and is not built. So `secrets.channel()` is back to having **no user**, which
the docs now say plainly rather than leaving the module looking load-bearing.

**Undercover** (`games/undercover.js`) — and with it a new category: games
played **on one device**, passed round a table. `local: true` in the
registration is the whole of it. `checkRoster` stops enforcing seats (a local
game's players are names typed into one phone, not rows in the party record) and
`lib/lobby.js` offers a plain START instead of INVITE / PLAY A BOT.

This is the answer to the cost the whole project is organised around: a
handshake is paid once per person, and for six people at one table that is five
handshakes to play a game nobody needed a second screen for.

Two traps found building it, both of which read as a sulky game rather than a
bug:
- **A table must survive one wrong vote** (`n >= 2*others + 2`). Five players
  with one undercover *and* a blank does not — three against two, over on the
  first wrong guess, before anybody had spoken twice.
- **No word may appear in two word-pairs**, or a returning player can rule out
  the other half. The test caught "Violin" in two.

**The portal was rebuilt for phones.** It showed *one card at a time*: a 300px
minimum column at 80% width is one column at 390px, and a 200px image plus a
heading plus a paragraph plus a button is taller than the screen. Now two
columns, artwork on a ratio, blurb dropped below 560px, and the header halved —
**four whole cards from the top of the page**, asserted in `test-pwa.mjs`.

Along the way: `.game-card p` outranks a bare `.game-meta`, so every rule
written for the meta line had been silently ignored since it was added. Scoped
now, and the test checks the computed size rather than trusting the stylesheet.

**Filter chips** on `data-tags`, one at a time: alone · duel · party ·
one-phone · strategy · quick. A new game should be given whichever apply.

All eleven suites pass (457 checks): codec, party, scan, pwa, bots, plumbing,
onitama, light-cycles, battleship, liars-dice, undercover.

## Neon Bid fixes (2026-11-14): pushed to main, sw.js v38

Found by a playthrough at a person's pace, 2 to 8 seats, in all three themes:
1. **Lots thrown away in every game against bots.** The open-phase fallback
   timer was armed after the host's and bots' openings had already settled the
   lot, so 4 s later it settled the next lot mid-bidding as everybody passing.
   Screen and game then ran a lot apart: bids landed on the wrong gems, and
   bots were flagged "never opened their bid". Timer now armed first and tied
   to its lot; `settle` only settles the clock's lot while bids open.
2. **Tie deadlock at 6–8 seats.** Bots on 100 credits all bid exactly 100, so
   every lot tied and was discarded from about lot 4 on (100% of 7–8 seat
   games). Bot bids are now capped a random 0–30% below the balance. 93–95%
   of lots sell at every size; strength vs baselines unchanged (~100%).
3. Seat colours = gem colours since the theme commit (a3bdbb5): seats are now
   a ring in their colour with an initial. Lokesh picked this 2026-11-14.
4. The "Cyan" gem is drawn blue under Paper: now named "Blue" under Paper,
   "Cyan" under Neon, switching live. Lokesh picked this 2026-11-14.
5. The game frame's `<title>` was "Cyan": now "Neon Bid".
Tests: test-bots now bids at a person's pace and checks each sealed bid against
the lot it settled (fails on the old code); test-neon-bid checks 2–8 seats for
stalls (fails on the old bot). test-neon-bid and test-bots are green.
sw.js v38 shipped with this; the Tug of War removal (session games-99, shared
tree, uncommitted) also bumped to v38 and must take v39.

## Platform features round on `platform-features`, NOT merged (2026-11-15)

Phase 4 merged and live (a59d8c4); PR #4 merged (web-games on v2).
This round (15bda63 + groundwork b39ae41): SDK v1 dropped; SINGLE PLAYER /
MULTI-PLAYER (SAME DEVICE for party); home sections (favourites, popular,
categories); Collections page + contributor/collection favourites; RULES.md
on first open + "?"; richer game-over card; offline single player for every
game; solo runs ranked with server-issued runs, Sudoku verified on the
server; Neon Survival per-player scores; docs/contributor-prompt.md and
docs/suggestions.md. Reviewed adversarially, fixed; `just test` + worker/
social/accounts green. **Awaiting Lokesh:** (1) merge; (2) worker: from
worker/, `wrangler d1 migrations apply arcade --remote` then `wrangler
deploy` (solo runs, favourites ids); VERIFY the Cloudflare plan (Sudoku
generation can exceed the free plan's 10 ms); (3) push web-games-v2
platform-v2 (33334bc: RULES.md + seeded Sudoku) and move the pin by PR.

## Platform v2 refactor — Phases 1–3 merged and live (c40dd19, 2026-11-14); Phase 4 done on `platform-spa`, NOT merged (2026-11-15)

Phase 4 (docs/spa.md): the shell is one page — Solid + Vite + TypeScript,
pnpm (Lokesh's choice). Query-routed views (the hash carries invites), the
party mounted once in a persistent layer (BACK TO GAME), old pages as
redirect stubs, scripts/assemble.mjs builds dist/ and generates sw.js
(derived precache list, VERSION over its bytes). Deploy/CI build with pnpm.
Perf: portal cold FCP 0.44 s, bots to frame 2.05 s, shell JS 194 KB decoded
(was 426). Reviewed adversarially, fixed. `just test` green; worker/social/
accounts green against v2 community. **Awaiting Lokesh's confirmation to
merge Phase 4.** PR #4 (web-games pin → its v2 commit 2997566) is open,
checks green, for Lokesh to merge; then delete sdk/v1 (his call: drop once
the pin moves). Not done: party/lobby screens stay vanilla inside the layer.

### Earlier (Phases 1–3)

Lokesh asked for a fast, slick platform and a language-neutral game contract.
Plan of record: `~/.claude/plans/ethereal-honking-beaver.md`; decisions in
the multiplayer skill's `gaming-platform-vision` memory. Phases: perf → SDK v2
protocol (+WASM) → managed state + adapters + port all 10 games, drop v1 →
Solid + Vite single-page shell. Worktree `../games-platform-v2`.
Phase 1 (docs/perf.md, `just perf`): cold PLAY WITH BOTS 4.9 s + tap → 2.2 s,
no tap; warm 1.8 s → 0.29 s; cold portal 5.7 MB / 30 s → 471 KB / 2.6 s; FCP
unchanged. Code served from one versioned snapshot; VERSION is now a content
hash (`just sw-version`, checked by `just test`). Full `just test` green.
Not met: party.html JS ≤ 300 KB (403 KB, now 426 KB with sdk-host.js) —
needs Phase 4's bundling.
Phase 2 (docs/sdk-v2.md): the contract is `sdk/v2/protocol.json`, messages
over a MessagePort; `lib/sdk-host.js` answers them; the clock, turn-wait,
host pause and sealing are shell services; WASM allowed (CSP
'wasm-unsafe-eval', module bytes in `init`); bindings for TS/Rust/Go/Python
(`just bindings`); examples in JS and Rust; `just test-protocol` (3 peers,
every message schema-checked). Cap 10 MB; WebRTC is a static validate-game
failure. Reviewer pass done, findings fixed. Re-measure caught a Phase 1
gif-fallback blow-up (fixed). Next: Phase 3 (managed state, adapters, port
the 10 games, drop v1).
Phase 3 (docs/sdk-v2.md): managed state (lib/sdk-managed.js, `just
test-managed`), reviewed adversarially and fixed (epochs, the heir's copy,
leaves, views, banner); adapters + conformance in all 7 lanes (`just
test-conformance`); web apps on v2 (Locale upgraded at mount). **All nine
games on v2**: connect4, neon-survival-mp (managed + tick), neon-bid,
undercover here; battleship, draw-guess, liars-dice, light-cycles, sudoku
in `../web-games-v2` branch platform-v2 at 2997566 (not pushed; from
the pinned a1eeebf; Bubble Rush is another session's branch, left alone).
Full `just test` green with `NEON_PIN_OVERRIDE=lokeshmohanty/web-games=
2997566…` (v2 community) — the registry pin itself is unchanged.
Landing order: merge + deploy platform-v2 → web-games PR moves the pin
(`just propose`) → only then delete sdk/v1 (validate-game warns on sdk 1
meanwhile). **Lokesh to decide: merging Phases 1–3, the v1 window, and
whether to start Phase 4 (Solid + Vite SPA, a build step; npm or pnpm?).**
Known: the Neon Survival preview clip ends early (recorder steering);
Pyodide's cache is per deploy (re-downloaded after each deploy).
**Awaiting Lokesh's confirmation before merging either phase to main.**

## Moved out of STATUS.md on 2026-11-15

*Verbatim, as they stood in STATUS.md on branch `cleanup-v1` (the Platform v2
block as updated on main by b8909c6). The Tug of War block was the owner's
inbox item, processed 2026-11-15: its Bubble Rush note is superseded — Bubble
Rush is being ported to SDK v2 on web-games `bubble-rush-v2`.*

### Tug of War retired (2026-11-14)

Lokesh chose "remove only": dropped from registry/lokeshmohanty/web-games.json
(the pin stays a1eeebf, the published commit); its gif, recorder scenario, bots
and party tests and doc mentions are gone; `tug-of-war.html` redirects to the
portal (an invite hash goes to the party); sw.js v39. Started by the ended
session games-99, finished by games-e1.
**Pending, not shipped:** Bubble Rush, games-99's replacement game, is commit
0d0c40b on the local `bubble-rush` branch of ../web-games, unpushed and
unreviewed. Shipping it = review + play it, push that repo, then re-pin here
with "bubble-rush" in the games list.

### Platform v2 + features + Neon Fission — all merged and live (2026-11-15)

main 2955872, deployed. SDK v2 (docs/sdk-v2.md), one-page Solid shell
(docs/spa.md), features round (home sections, collections, RULES.md, richer
end card, offline single player, server-issued solo runs, Sudoku verified on
the server), the worker on the free plan (f3282c2), the arcade-games repo
renamed lokeshmohanty/web-games and re-pinned at 63360fd (PR #5), and Neon
Fission (games/neon-fission: chain reaction, bots, same-device PLAYER seats,
multi-device; reviewed, two fixes in 1d19659).
Worker deployed 2026-11-15 from 3510c58 (migration 0003 applied remotely,
version b112bde4): solo runs and Sudoku verification are live.
**Known leftovers:** the local clones are still ../arcade-games and
../arcade-games-v2 (the Sudoku cross-check in test-accounts skips until they
are ../web-games-v2); adapters' result types lack title/details/names; the
end card shows no rating change; the Neon Survival preview ends early;
Neon Fission is untested on a real phone and at 8 seats in a browser; a
pass-the-phone game counts as a game against bots in the owner's stats.

### New app mark, "linked players" (2026-11-14): pushed to main, deployed

Lokesh picked option A from https://claude.ai/artifact/MctQN4fSg3imRQTeYPGooc:
two joysticks joined by a cable, in Paper's dark-mode colours (slate tile #111419).
assets/icon.svg redrawn; PNGs rebuilt; manifest background/theme #111419;
portal h1 is now a lockup (`h1.brand`, inline glyph on theme tokens: follows
Paper light/dark and Neon). make-icons reads the backing colour from the tile.
Fixed along the way: the SVG favicon had been invalid XML since 2026-08-16
(`--` in its comment), so no browser drew it. test-pwa now parses it. sw.js v37.
test-pwa, test-theme, test-portal green; header checked at 390x844 and 1280x800
in all three themes. 3dced5f fast-forwarded to main; Pages deploy green; live
site serves the new icon.svg (image/svg+xml), h1.brand and sw.js v37.

### Web apps run unchanged; CI on Node 24 (2026-11-14) — pushed to main, deployed

14eeec2: an existing site + Python server joins without a rewrite (docs/platform.md
"Web apps", CONTRIBUTING "Already have a web app?"). Manifest `app` +
`kind: "shared"` (seatless, no bots/results); the arcade builds the site in a
no-secrets container (`scripts/app-build.mjs`; deploy.yml's read-only
`build-community` job); the ASGI/WSGI server runs in Pyodide 314.0.7 on the
host (`lib/py-server.js`, `sdk/arcade_server.py`, runtime vendored by
`just pyodide` into git-ignored `sdk/pyodide/`; both under sdk/v1/ until
2026-11-15); `sdk/v2/web-shim.js` forwards fetch/XHR, shares the address, serves images and `window.open`.
Own colours warn, not fail. sw.js v36. test-webapp + full suite green.
Live: the deploy serves the runtime; **the container build has not yet run on
Actions** — no app is in the registry yet.
Locale (rajarshi99/locale-chess): his PR #1 (branch `arcade`: game.json + MIT
LICENSE) is open; after he merges, he proposes his own registry pin — its
submission check is the first real container build.
ac106f3: actions bumped to Node 24 (checkout/setup-node/upload-artifact v7,
download-artifact v8, configure-pages v6, upload-pages-artifact v5).
f557928: every job pinned to `ubuntu-24.04`. Deploys now run warning-free.
Build caching per pinned commit (NEON_APP_CACHE, actions/cache in deploy,
platform-check, submission; docs/platform.md "Web apps"): Locale cold 42 s → 0.2 s
reused locally, output byte-identical; tooling change rebuilds, removed pin
drops its entry. Follow-up: start-up time on a real phone.

### In-game FEEDBACK / FAVOURITE (2026-11-14) — pushed to main

The ☆ and 💬 left the portal cards (lib/portal.js, index.html). Inside a game,
party.html's top right now holds 💬 FEEDBACK, ☆ FAVOURITE and PARTY
(`.top-actions`, lib/party.js + styles.css), across from ← All games; on a
phone (<560px) the two are icons only. The ★ FAVOURITES filter on the portal
stays. sw.js v35. test-party, test-social, test-portal, test-pwa green.

### Leaderboard UI; Undercover starts easy (2026-11-14) — pushed to main

leaderboard.html + lib/leaderboard.js: game cards (with what each ranks by),
podium for the top 3, avatar rows, win %, skeleton while loading, a sticky
"you" bar (sign-in ask when signed out). worker/api/lb.js: boards carry `me`
(rank past the top 100, or `need`/`hidden`); global takes `&me=1`, uncached.
test-accounts + test-social green; past-100 rank checked against a JS sort.
Worker deployed 2026-11-14 (version 2dd27a0a): `&me=1` live — 401 without a
token, public board still `max-age=60`.
Undercover: a new phone starts on the 9 everyday topics (`simple: true` in
words.js) at EASY; EVERYDAY button on WORDS; names, undercovers and blank are
saved per device like the words (`players`). test-undercover + test-bots green.

## Moved from STATUS.md "Now" (2026-12-04) — all merged

As written at the time (2026-11-18..30); the branches named here are merged
(PRs #14–#32, #35, and the quick-start, signed-party, web-push and
phone-shell merges). Deploy steps still to verify are listed in STATUS.md.

**Branch `contributor-cards` (2026-11-26, local):** what PR #30 had — it was
merged into `registry-branch`, not main — plus contributor cards in the
registry. `sdk/propose-pin.yml`: the contributor's own workflow that
opens/moves their registry PR on every push (Lokesh chose it over an arcade
bot; labels keep their `submission: …` names, plus `submission: card`);
tested against a fake gh only — **VERIFY** with a real token on a real repo.
Every pin's owner has a card, `registry/<owner>/main.json`, with a `"name"`
(registry only; a repo's contributor.json is no longer read; `main` is a
reserved repo name). The arcade's own card moved there from the root
`contributor.json`.

**Locale (rajarshi99/locale-chess): live since 2026-11-30.** The first
outside contributor's game and the first web app in the registry. Pinned to
its `arcade-v2` branch at `807fd6c` (game.json with tags + LICENSE), card in
`registry/rajarshi99/main.json` (PR #31). Making it ready took PR #33: `tags`
became required (Locale's card was blank) and test-portal stopped assuming
every game is lokeshmohanty's. The repo had to go public first: CI fetches
the tarball anonymously.
Seats (rajarshi99/locale-chess PR #2, merged into `arcade-v2` as `73692eb`):
either side could move both colours; now each device holds its colour's
token and the server refuses out-of-turn moves. Tested with two phones in a
local arcade party. PR #35 moves the pin from `807fd6c` to `73692eb`.

**Branch `top-tabs` (2026-11-26, PR open, not merged):** the nav row is
My Games · All Games · Community (Lokesh: "keep them separate tabs"); the
portal has no sub-tab row, Community keeps Collections · Contributors.
Same addresses; index.html's first frame lights the top tab now.

**Branch `randomness` (2026-11-25, both repos, pushed, not merged):** the
variety Lokesh picked on 2026-11-24 (docs/index.md "Variety, from the seed").
Here: Connect 4's seeded pick among near-best columns; Neon Survival's run
from the seed and a wave event every 20 s with a banner; Neon Fission's
**Voids** and Neon Bid's **Hot colour** options (setup before friends' first
game only, "Next game · CHANGE" at the end); Tic Tac Toe's equal squares
picked from the seed in all seven lanes (test-conformance still identical).
web-games `randomness` (PR #3): Light Cycles' spawn shuffle and **Obstacles**
option, Liar's Dice per-bot slack — merged (web-games 2177097), and this
branch moves `registry/lokeshmohanty/web-games.json` to it, so test-taps'
Light Cycles setup checks run. main merged in with records and standings
(2026-11-25): records' one overlap, neon-fission.js `result()`, keeps both
the voids in the Grid detail and records' `facts`/`seatFacts`. To land:
merge this PR.

**Branch `drop-boards` (2026-11-26, PR open, not merged):** migration
0009 drops the dead tables `ratings`, `runs`, `bot_wins` (Lokesh
approved); the export and account deletion no longer touch them. The empty
`ratings: []` / `botWins: []` on profiles and `/api/me/matches` stay, as
constants, for shells cached before 2026-11-25. **To land:** merge, then
apply 0009 remotely (from `worker/`: `wrangler d1 migrations apply arcade
--remote`) **before** `just deploy-worker` — it refuses while a migration
is pending — and deploy straight after: the deployed Worker's export and
deletion answer 500 between the two (docs/accounts.md "0009").

**Branch `standings` (2026-11-25, merged as PR #22):** no boards
(Lokesh, memory `casual-not-competitive`): leaderboards, friends'/group
boards, boards against bots, Elo ratings, solo runs, Sudoku's server check
and bot-win checks removed; `/api/lb/…` and `/api/run/start` answer 410;
`./?page=leaderboard` and `leaderboard.html` land on the profile.
Head-to-head instead, read from `match_players` (profile `vs`, `/api/me/
matches` `rivals`, the end card's "You 5–3 Asha"); the manifest's
`leaderboard` field is retired (Connect 4 etc. now count). Party standings
unchanged; groups stay a member list (Lokesh). Migration 0008 adds
`match_players.team` (a team leaver is no teammate's win); 0007 and 0008
applied remotely and the Worker deployed (2026-11-25).

**Branch `records` (2026-11-24, merged; community sides merged):**
personal records and achievements (Lokesh, 2026-11-21) — game.json
`achievements`/`records`, data-only conditions on the result
(lib/achievements.js, shared by the device, manifest.mjs and the Worker);
lib/records.js on the device, synced to D1 `records` (migration 0007, applied
2026-11-25) and shown to friends only; 🏆 Records in the top band (PARTY screen mid-game), the
profile's trophies, a friend's 🏆 TROPHIES in the party. Declared here for
Connect 4, Neon Fission, Neon Bid, Neon Survival; web-games branch
`achievements` (8 games, with the `facts`/`seatFacts` they read) and
card-games (Glowdown, Guess What, 29): both merged, pins at web-games
7782b67 and card-games 606480f. Review fixes (2026-11-24): owner
per account on a shared device, completion facts gate skill achievements,
per-game refusals, optimistic writes, 29's Comeback, Tic Tac Toe (JS). To land: merge
this PR; migrate 0007 first, then `just deploy-worker` (docs/accounts.md
"Migrations").

**Player colours (2026-11-24, landed by PR here; web-games 69c7587 and
card-games 0d10c1f pinned):** players pick their own colour (Lokesh,
2026-11-21: "every game with colours"): the picker under YOU and on the quick
table, `neon.color` per device, the host's record settles `color` (pickers
beat non-pickers, the first picker keeps it, bots fill the gaps), games hear
it as `color` / view `colors` (docs/index.md "Player colours", docs/sdk-v2.md
"Seat colours"), and no seat differs by colour alone.

**Branch `card-games` (2026-11-24, pushed, not merged):** a new
community repo, lokeshmohanty/card-games (../card-games; main pushed at
7ef5aa2): Glowdown (an original shedding
game with house rules), Guess What (a picture clue party game, every phone or
one phone) and 29. Each asks its settings only before the first match
(Lokesh, 2026-11-23, as Ludo): PLAY AGAIN keeps them, the end says "Next
game: … · CHANGE" (host only), a one-tap start uses the host device's last
settings. Here: their test-taps and test-bots blocks (skipping only while
the registry does not list them, `registryLists`), preview scenarios
(`soloTable`). Glowdown's deck was redesigned as our own on 2026-11-24
(the review found UNO's card set under a new name). This branch carries the
pin, `registry/lokeshmohanty/card-games.json` (7ef5aa2, all three games), and
worker/api/games.js from `just games-table`; it lands by PR. test-portal's
Contributors and Collections checks expect card-games once the catalog has
it. The card games' rules still play a bot's own follow-up moves in its
apply, for shells cached before platform-fixes re-asked such bots.

**Branch `ludo` (2026-11-23, both repos, pushed, not merged):** Ludo in
web-games (`ludo`, 4- and 6-player boards, free-for-all or teams), and here
its test-taps, test-bots and preview blocks, `make-preview.sh --gif`,
and `EXTRA_KINDS` for its `teams` results. Until the pin has Ludo its blocks skip,
saying so. To land: merge web-games, move `registry/lokeshmohanty/web-games.json`
(commit and `ludo`), run `just games-table`. Found on the way: lib/sdk-managed.js
`botMove` never asks again a bot still on turn after its own move (its entry
is deleted only after `refresh` tried to reschedule), so Ludo's bot plays its
whole turn in one move; and validate-game's browser check skips the play
check ("needs people") for every game since quick-start (its SINGLE PLAYER
lookup). Both fixed on main since (platform-fixes). Review fixes (2026-11-23): test-taps holds
players sharing a star (a crafted turn, both boards) to 7px tokens, none
over another, counts clear of them, see-through pushed rings; Lokesh's
calls — a free-for-all ends once only bots race, and the setup only the
first time (PLAY AGAIN and a card's tap at the same table go straight in;
a different table, CHANGE PLAYERS to another count, brings it) — are in the
rules and in test-bots. CHANGE PLAYERS back to the same count goes straight
in too: the game cannot tell it from a card's tap (no signal in `init`).
Re-review (2026-11-23): a crowded safe square's tokens stand clear of every
other token and the yards (test-taps checks every drawn token, six on a
star too); "Next game: … · CHANGE" at the end (Lokesh) — on the game's end
screen, reached by SEE THE BOARD, since the shell's card takes no game
content. main merged in, with platform-fixes (both findings above) and
PR #15 (Five in a Row, Snakes & Ladders, `registryLists`).

**Branch `new-games` (2026-11-22, both repos, pushed, not merged):** Five in
a Row and Snakes & Ladders in web-games (`new-games`), and here test-taps,
test-bots and preview scenarios for them, Tic Tac Toe's portal preview
(`assets/tic-tac-toe-js.*`), `make-preview.sh --gif` for web-games cards,
and NEON_PIN_OVERRIDE building a branch's unlisted game folders. To land:
merge web-games, then move `registry/lokeshmohanty/web-games.json`
(commit and both games) in this branch's PR and run `just games-table`.
Until the pin has them their test-taps and test-bots blocks skip, saying
so (`communityHas`), so main stays green. Snakes & Ladders plays on for
places (Lokesh, 2026-11-23). Not pushed yet (GitHub unreachable
2026-11-23). Ludo is still to build (brief from Lokesh, 2026-11-21).

**Branch `quick-start` (2026-11-22, pushed, not merged):** one tap on a game
starts it against bots, PLAY WITH FRIENDS (end card and PARTY, "Bottom,
between rounds" — no bar, boards keep their size), CHANGE PLAYERS, a first
visit's name, My Games and genre pages as grids, "Search games".

**main f41a01e is live** (Pages deploy gated on tests; worker version
7846f9ec deployed 2026-11-18, D1 migrations through 0005 applied remotely).
Everything from the 2026-11-15..18 round is merged: SDK v1 removal and
docs/platform.md, Bubble Rush on v2 (and its tap fix: a tap is judged on the
frame on screen), solo and vs-bots boards, friends/groups/invites, ratings
(pairwise Elo, leaving = loss) and optional boards (none for Tic Tac Toe,
Connect 4, Undercover, Draw & Guess — web-games pin fa18304, PR #11), fonts
after mount, CI-gated deploys, the stuck-party fix, the split-party election
(docs: `.agents/skills/multiplayer/memory/split-party.md`), the quick table
before SINGLE PLAYER, last-move markers, and the flaky-test fixes
(test-accounts pins the server clock with `X-Test-Now`, tests only).

**In review: signed party messages** (branch `signed-party`, not merged;
2026-11-18/19). Ids are key hashes (per tab, IndexedDB), every sender is
proven (link hello or signature), crowns need proof, old clients refused.
docs/index.md "Who said it"; memory `signed-messages.md`. Waits for
Lokesh's review before merge; the open residuals are in Honest gaps.

**Queued (approved by Lokesh, not started):**
- **Web Push** — built on branch `web-push` (2026-11-18..21, pushed, not
  merged or deployed): opt-in per device, party invites only; the review's
  abuse and reliability findings fixed 2026-11-21 (news-only notifications,
  titles by game id, hidden/frozen pages, canonical endpoints, key
  rotation, expired sessions). Deploy needs
  Lokesh's one-time steps (VAPID keys as secrets, migration 0006, then the
  Worker): docs/accounts.md "Deploying invites by notification". Unproven
  until then: real FCM/autopush/Apple delivery and a real notification tap
  (`.agents/skills/pwa/memory/push-testing.md`), and the Worker's CPU on
  Cloudflare itself (`wrangler tail`).
- **Worker** — edge caching of leaderboard GETs; free-plan usage limits;
  D1 backups; worker deploy from CI (Lokesh adds `CLOUDFLARE_API_TOKEN`);
  join-failure counting.
- **Settings** (sound/vibration) and an accessibility pass.
- **Phone fixes** from the Android pass. The shell's are done on branch
  `phone-shell` (2026-11-19, not merged; docs/index.md "The second Android
  pass"): JOIN WITH A CODE's dialog, one-tap cards, Firefox top bars and
  frame theme, tap targets and text sizes. Left, in the games: Connect 4's
  canvas is blurry (DPR); Neon Fission toasts pile up; Neon Survival's thumb
  offset; Connect 4 bot long task. iOS remains unverified.

**In review: game rules** (branch `game-rules` here and in web-games,
2026-11-21/22, pushed, not merged; the web-games pin moves by PR). Bubble
Rush judges a tap on the tapping phone and the host takes its word (both
phones keep a pop of one bubble); turn-based games take turns to start:
`first` in managed `init` (docs/sdk-v2.md "Who starts"), used by Connect 4,
Neon Fission, Draw & Guess, every Tic Tac Toe lane, and Liar's Dice by hand.

**Bubble Rush asks every round** (Lokesh, 2026-11-18): no default mode; the
host picks FREE-FOR-ALL or TEAMS before START (web-games `ask-mode`, its pin
to move by PR).

**Waiting on others:** nothing for Locale (live 2026-11-30, see above). Still
unverified: sdk/propose-pin.yml against real GitHub with a classic PAT.

## Moved from STATUS.md "Now" (2026-12-13) — 2026-12-07 to 2026-12-09, all merged

### Now (2026-12-09)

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

### Now (2026-12-08)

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

### Now (2026-12-07)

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
