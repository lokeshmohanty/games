---
name: multiplayer
description: Use when working on the serverless P2P layer — the invite/reply handshake, the QR encoder or decoder, the SCAN REPLY camera scanner, the mesh and relayed signalling, the party/lobby connection UI, the room server (lib/room-join.js and worker/), ICE and STUN behaviour, or when a connection or a scan "isn't working". Covers lib/net.js, lib/qr.js, lib/qr-decode.js, lib/lobby.js, lib/party.js, lib/secrets.js and lib/room-join.js.
---

# Multiplayer (P2P core)

Two browsers cannot find each other on their own. The **players** carry the
handshake instead: one side mints an invite, the other sends one code back, and
every connection after the first is negotiated over the links that already
exist. STUN is the only outside contact.

**Update (2026-10):** a room server now exists as an optional layer — a
Cloudflare Worker + Durable Object that handles the rendezvous (join by
six-digit code, rejoin after reload). It is *not* a relay: all game data still
flows peer-to-peer over WebRTC data channels. See
[[room-server]] and `docs/room-server.md` for the design.

## Read these first, do not re-derive them

- [`lib/README.md`](../../../lib/README.md) — every lib/ file in a line.
- [`docs/index.md`](../../../docs/index.md) — how a handshake is paid once per
  person, `scanQr` and **Connectivity** (relaying, STUN, `classifyNat`, no
  TURN) under Connecting players; parties and succession; **The party API**
  (the room controller, `mountParty` and its `?game=` quick start — what a
  game's link `./?game=<id>` opens — and lib/lobby.js); and the **Honest
  gaps** section, which is the authoritative list of what is *not* verified.

Neither file is a summary of the code — they record decisions the code cannot
tell you. Read them before changing anything here.

## Verify with the real tests, not by reasoning

```sh
node scripts/test-codec.mjs    # signalling codec round-trip, no browser
node scripts/test-hub.mjs      # room hub: codes, claims, TTLs — pure logic
node scripts/test-worker-do.mjs # the DO shell through a hand-made eviction
                               # (fake state), and the per-IP gate
node scripts/test-room.mjs     # join by code, reconnect, fallback
node scripts/test-worker.mjs   # the real worker under wrangler dev + real
                               # browsers (just test-worker; not in just test)
scripts/test-nat.sh            # across real (namespaced) NATs: symmetric,
                               # network switch, netem, blocked room server
                               # (just test-nat; nix shell + unshare, not in
                               # just test) — docs/network-testing.md
just test-live <url>           # a DEPLOYED worker on real Cloudflare: flows,
                               # hibernation (needs --var ROOM_DEBUG:1),
                               # alarm, IpGate, timing oracle (test-live.mjs)
just test-nat-live <url>       # the NAT lab in front of the real internet
                               # (slirp4netns) — docs/network-testing.md
node scripts/test-party.mjs    # three real browser peers: recruiting, teams,
                               # game switching, host succession
node scripts/test-scan.mjs     # SCAN REPLY against a fake camera
node scripts/test-bots.mjs     # every game playable by one person, and no peer
                               # opening a connection to a bot
node scripts/test-plumbing.mjs # sealed private channels, commit-reveal and the
                               # round clock, over real routing and a fake
                               # transport (no browser)
```

The browser suites serve the built site (`dist/`, scripts/serve.mjs) over
`http://127.0.0.1`: the one-page shell does not run from `file://`, and
`test-scan.mjs` and `test-pwa.mjs` need a **secure context**, which
`http://<lan-ip>` is not. Run them with `NEON_DIST=dist-<name>` and
`NEON_PORT_OFFSET` beside another run.

## Rules that hold across this subsystem

- **Never shorten a code by dropping candidates**, except the ICE-TCP
  `tcptype active` placeholder. `.local` mDNS candidates look useless and are
  the only path two browsers have on a LAN with no route to STUN.
- **Never trade scan resolution for speed.** See [[reply-code-scanning]].
- **A failure must surface as an explicit error, never as an indefinite wait.**
  The no-TURN trade-off means some networks genuinely cannot connect; the player
  is told which case they hit.
- Changing the handshake breaks `scripts/preview.mjs` too — it drives the same
  UI. See [[../../game-previews/memory/p2p-handshake]].
- **An addressed message is not a private one.** `send(data, { target })` is
  relayed *in plaintext through another player's browser* whenever the pair has
  no direct link — which the no-TURN trade-off makes routine, not rare. Anything
  secret goes through `lib/secrets.js`. See [[addressed-is-not-private]].
- **A digest alone does not make a game honest.** It proves when the secret was
  fixed, not that the player answered truthfully about it. Replay every answer
  against the revealed secret too. See [[unrefereed-honesty]].
- **Every sender is proven (2026-11-18).** A member's id is its key's hash;
  a message counts only over its sender's own link or signed by it. A room
  needs `{ identity: await NeonArcade.identity() }`. See [[signed-messages]].
- **A bot is a party member, not a mode.** Anything that walks the roster or
  routes a message has to know a `bot_` id has no connection behind it and never
  will. See [[bots-as-members]] for the four places in `net.js` that get this
  wrong if you forget.

## Memory

- `memory/reply-code-scanning.md` — why SCAN REPLY broke twice, the two traps
  that caused it, and the only test shape that catches them.
- `memory/bots-as-members.md` — why bots are roster members rather than a game
  mode, and the routing that must exclude them.
- `memory/addressed-is-not-private.md` — why targeted sends leak to relaying
  players, the two separate problems hidden information has, and the test shape
  that proves the seal rather than assuming it.
- `memory/unrefereed-honesty.md` — how a game with no trustworthy referee is
  made honest: commit, answer for your own board, reveal, and audit **both** the
  digest and every answer. Verifying the digest alone is the half-fix.
- `memory/cross-network.md` — what the NAT lab found: the no-route verdict,
  why an isolated member re-announces to the room server (dialling before it
  hangs up), the glare rule, the one-direction NAT and the role swap that
  answers it, NAT self-classification (a hard NAT's offer stands), the
  manual reply's ~15 s window, and the lab's own conntrack and IPv6 traps.
- `memory/leaving-and-presence.md` — Lokesh's rules for leaving a party (every
  exit asks in an in-page dialog, never `confirm()`; everyone is told by toast;
  a stalled turn waits 30 s, then the host decides; a host that switches apps
  keeps the crown for 2 min (TAKE OVER after 30 s), and a crown that moved is handed back),
  and the back-button guard's browser traps (gesture-gated history entries,
  popstate on fragment links, Playwright skipping `beforeunload`).
- `memory/handover.md` — how a running game survives its host leaving: the
  per-game `takeOver`, `rounds.adopt` and its epoch, and what each game loses.
- `memory/signed-messages.md` — Lokesh's 2026-11-18 decisions for signed
  party messages (id = key hash, per tab; sign control + relayable; refuse
  old clients) and the traps: hello ordering, kept envelopes, the newcomer's
  vote, replays, crown proofs.
- `memory/split-party.md` — Lokesh's "heir side only" and "skip hidden +
  quorum" rules for a party that splits as its host leaves (who is named, who
  may crown, who is lost, how a lost side rejoins), and the re-dial traps.
- `memory/game-pages-are-party-shortcuts.md` — why a game's link is the party
  (`./?game=`; the old pages were deleted 2026-11-15), the quick start, and
  keeping tests off production.
- `memory/reload-mid-game.md` — how a returner gets the running game back
  (the party shell's mounted notice, `secrets.keep/kept` checked against the
  published digest), and why net.js's own re-announce cannot be relied on.
- `memory/ghost-seats.md` — why the server's `busy` is not "open in another
  tab": Chrome's back/forward cache keeps a page's socket open up to 10 min;
  the seat's Web Lock decides, and a cached page hangs up on `pagehide`.
- `memory/room-server.md` — the room server's invariants (mesh is
  authoritative, room server is advisory), the progressive-enhancement rule,
  and the traps that caught two test failures.
- `memory/frame-csp-gaps.md` — WebRTC and self-navigation escape the game frame's CSP; why validate-game still fails RTCPeerConnection statically.
- `memory/gaming-platform-vision.md` — the 2026-11-14 refactor directive and
  its decisions (two-layer SDK v2, managed state, WASM, Solid SPA, phase order).
- `memory/web-apps.md` — web apps run unchanged (manifest `app`): what a
  srcdoc frame refuses (pushState, path-named images), how Pyodide loads in
  one, and the two Playwright traps (rAF polling, background clicks).
