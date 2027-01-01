# The game SDK v2: a protocol, so a game can be written in any language

*Built 2026-11-14 (Phase 2 of the platform plan); managed state, the
adapters and the ports of every game followed (Phase 3). SDK v1 was removed
on 2026-11-15: every game and web app says `"sdk": 2`. What the platform
does around a game — the sandbox, the manifest's base fields, the theme,
results, the registry and the checks — is [platform.md](platform.md).*

## What changed, and why

Lokesh asked (2026-11-14) for contributing a game to be **independent of the
language it is written in**, "with minor modifications", through an API "not
in the traditional sense, rather the way that would suit it".

v1's contract was a JavaScript object: `registerGame({ mount(ctx) })`, plus
helpers (`makeSecrets`, `makeRounds`, `turnWait`, `hostPause`) that ran as
JavaScript *inside* the frame. A game in Rust or Python had to reimplement
them, or carry a JavaScript layer that did.

v2's contract is **the messages themselves**. The frame and the party shell
talk over one `MessagePort`; every message is listed in
[`sdk/v2/protocol.json`](../sdk/v2/protocol.json) (JSON Schema 2020-12). A
game is anything that can read and write those messages, whatever it is
written in. Every helper a game used to carry is now a **shell service**: the
game sends a message and hears the result. The clock, the turn-wait banner,
the host pause and sealing all run in the shell, against the real party.

The sandbox has not changed (platform.md, "The sandbox, and why"): the frame is still
`sandbox="allow-scripts"` with an opaque origin and a CSP that allows no
network. What changed is only what crosses the port.

Two layers (decided 2026-11-14):

| Layer | What the game writes | Status |
|---|---|---|
| 1. The protocol | Messages: channels to other phones, plus services. Host-authoritative, as before. | **built** |
| 2. Managed state | `init / apply / tick / view / turn / bot / result / snapshot / restore`; the platform does sync, bots, rejoin and host handover | **built** (Phase 3) |

## A game, end to end

```
game folder/
  game.json        { "sdk": 2, … }  (+ "runtime": "wasm", "wasm": "pkg/x_bg.wasm")
  index.html       names its own scripts and stylesheets, nothing else
  …
```

1. The shell builds the frame (lib/bridge.js `buildFrameDoc`). It inlines
   `sdk/v2/runtime.js`, the arcade's `lib/theme.css` and `lib/styles.css`,
   then the game's page with its scripts and stylesheets. `<html>` carries
   `data-theme`, `data-mode` (what shows: `light` or `dark`, never the
   player's `system`, which no theme block matches) and `data-runtime`. This is two steps
   (2026-11-15): `buildFrameTemplate` does everything that is the same for
   every player (the game's page, scripts and stylesheets inlined, the CSP,
   slots for the runtime's files, the fonts as `neon-font:` marks), and
   `finishFrameDoc` adds the session's part with string work only: the
   runtime's files and the fonts from the copies the page holds, the theme on
   `<html>`, a web app's address. The deploy runs the first step for every
   game the catalogs register (`scripts/prebuild-frames.mjs`, from
   `scripts/assemble.mjs`, in headless Chrome) into `frames/<id>.html`,
   precached; the shell fetches that one file and finishes it. A dev-kit game
   (`?dev=`), or a site served from source, has none and is built at tap
   time, by the same function: test-bots checks that every prebuilt frame
   equals the one the shell would build.

   **Fonts after mount** (2026-11-16, Lokesh's choice). A face already on
   the phone (in this page, or in the service worker's cache: every visit
   after the first) is inlined as before, so a warm frame opens in its own
   fonts with no swap. On a first cold visit the faces still downloading are
   left out (a 150 KB wait on a slow link, docs/perf.md), the frame opens in
   the fallback fonts, and once they arrive the shell posts
   `{ t: "neon:fonts", css }` to the frame's window: their @font-face rules
   with data: URLs. sdk/v2/runtime.js appends them, loads every face, then
   emits `theme.set` again with the same values, so a game that paints text
   on a canvas on `theme.set` repaints in the real fonts (DOM text swaps by
   itself, `font-display: swap`). The frame still fetches nothing.
2. The shell posts `{ t: "neon:port" }` to the frame's window, with a
   `MessagePort` attached. This and `neon:fonts` (below) are the only
   messages not on the port; both are the runtime's business, not a game's.
3. The frame says `hello`. The shell answers with `init`: the party, the
   seats, the theme as values, the game's saved storage, the services it
   offers (`features`) and, for a WASM game, the module's bytes.
4. From then on both sides send messages. The game says `ready` once it has
   drawn its first screen.

Every message is `{ v: 2, t: "<type>", … }`. A request carries `id` (unique
per sender), and its answer is `{ t: "reply", re: <id>, ok, … }`, with `err`
when `ok` is false. **Unknown `t` is ignored on both sides**, so a newer
shell works with an older game and the reverse.

### The JavaScript end: `sdk/v2/runtime.js`

```js
await arcade.init                       // the init message
arcade.party                            // { self, host, members }, kept current
arcade.seatColors(ids)                  // each seat's colour, an index into theme.players ("Seat colours")
arcade.on("roster", (m) => …)           // any message type → off()
arcade.send("toast", { text: "hi" })    // fire and forget
const r = await arcade.request("asset", { path: "level1.json", as: "text" })
arcade.answer("takeOver", () => true)   // the shell's own requests

// One-liners over the same wire:
const moves = arcade.channel("move", (d, from) => …)  // listen + send
moves.send({ i: 4 }, arcade.party.host)
moves.emitAs(botId, { i: 2 })
arcade.isHost(); arcade.ready(); arcade.result(r); arcade.toast(text)
arcade.debug = () => state              // tests read it as __game.handle.debug()
```

The runtime also applies `theme.set` to `<html>`, so a DOM game's CSS
variables follow the page without code.

## Managed state (Layer 2)

*Built 2026-11-14 (Phase 3): `lib/sdk-managed.js`, `arcade.managed()` in the
runtime, the example `sdk/v2/examples/tic-tac-toe-js`, and
`just test-managed`.*

With `"state": "managed"` in game.json, a game writes **rules and a draw
function**, and the platform does everything else that every v1 game wrote
by hand:
- host authority, with views for each phone;
- bots, the turn-wait banner and results;
- the end card with PLAY AGAIN;
- rejoining, and carrying on under the heir when the host leaves.

```js
arcade.managed({
  init({ seats, opts, seed, match, first }) { … },   // seats: [{ id, name, team, bot, local?, color? }] — local: below; color: "Seat colours"; first: "Who starts"
  apply({ action, by }) { … },                // return nothing to allow; a string to refuse (the reason)
  view({ seat }) { return … },                // what this seat may see; seat null = a spectator
  turn() { return [ids…] },                   // whose move it is: drives bots and the turn-wait banner
  bot({ seat }) { return action },            // a bot's move (null: none)
  result() { return null | { kind, ranking, scores?, solved?, title?, details?, share?, names?, facts?, seatFacts? } },   // platform.md "Results"; title, details, names: the end card's (below); facts, seatFacts: what achievements read (platform.md "Achievements and records")
  snapshot() { return state },                // for the heir
  restore({ snapshot }) { … },
  skip({ seat }) { … return true },           // optional: the host chose SKIP TURN
  tick({ inputs, dt }) { … },                 // with manifest "tick": a fixed step
});
arcade.on("view", ({ state, colors }) => draw(state));  // every phone, on change only; colors: "Seat colours"
button.onclick = () => arcade.act({ i: 4 });    // your move; a refusal comes back as "rejected"
arcade.idle?.();                                // optional: this view is shown (its animation is over)
```

How it runs:

- **Every phone's frame holds the rules; only the host's are live.** A
  guest's `act` goes to the host shell (`v:m$act`), which calls
  `apply({ action, by })`. On success it calls `turn`, `result` and `view`
  for every phone, all in **one `rules` request**, and sends each phone its
  view, only when that view changed. A refusal goes back to that phone as
  `rejected { reason }`.
- **Bots.** After every change the host asks `turn()`. A bot on turn moves
  after a 0.6–1.1 s pause, through `bot({ seat })` and then `apply`.
  - **A bot that thinks long** may return a promise of its action (the
    runtime awaits every rule; 2026-11-19). The platform's queue holds every
    other rules call until it settles, so the state cannot change under the
    search, and a call has 5 s (`CALL_TIMEOUT_MS` in lib/sdk-managed.js).
    Search in slices that yield to the event loop rather than in one go: a
    task over 50 ms freezes the frame, and on a phone the shell with it.
    Connect 4 is the example (`sliced`: a generator search continued over
    MessageChannel messages, docs/perf.md "Phone pass"). A ticking game's
    `bot()` runs every tick and should stay quick. The adapters' `dispatch`
    is synchronous, so a compiled game's bot answers in one call.
  - **A `bot` call the game does not answer in 5 s** is asked once more
    after another pause, through the same queue (`BOT_RETRIES`; before
    2026-11-19 the game stalled on the bot's turn). The first call's late
    answer is dropped. The queue itself moves on after a timeout, so the
    retry can reach the frame while the first call is still running there.
  - **A bot still on turn after its own move** (an extra roll on a 6, a
    turn of several steps) moves again, after another pause (2026-11-23;
    before, it was never asked again and the game stalled, so Ludo made a
    bot's action its whole turn). Only a move `apply` took leads to the
    next: a bot that answers `null`, or whose move is refused, is not asked
    again until something else changes, so a game that keeps naming a bot
    with no move is not polled in a loop. A bot whose moves are accepted is
    asked for as long as `turn()` names it: Sudoku's racing bots poll so.
    scripts/fixtures/double-turn is the test (`just test-managed`).
- **People on the host's phone** (2026-11-17; the platform's part and the
  cover 2026-12-08, Lokesh: "in all games where possible allow same device
  player"). At SINGLE PLAYER's quick table one person can make a bot seat a
  PERSON, someone beside them (docs/index.md "The party API"). It stays a
  bot id, marked `local: true` on its party record, and every game that
  hears of it (a managed `init` seat, the frame's `arcade.party` members)
  hears it named as the table names it, "Player <n>" by its place in the
  party. Manifest `"sameDevice"` says who plays it:
  - **`"open"` or `"private"`** (managed, turn-based): **the platform
    does.** No bot moves for it and no banner waits on it; the host's phone
    acts for whichever of its seats is on turn (its own player's or a
    person's), so `apply` gets that seat in `by`, and the frame is sent
    **that seat's view**. With several of them on turn at once (a sealed
    choice), the one holding the phone goes first, then the next. The view
    message then carries `seat` (whose view it is) and `shared` (every seat
    this phone plays); the runtime keeps them as `arcade.seat` and
    `arcade.shared`, so the draw can say "Player 2's turn" rather than
    "your turn" (`arcade.shared.length > 1`). An open game (`"open"`) gets
    a short notice of whose turn it is, in that seat's colour, when the
    phone changes hands (`.pass-turn`); a game with private information
    (`"private"`) gets the **pass-the-phone cover** instead: opaque over the
    game, "Pass to <name>", TAP WHEN READY, and the next seat's view only
    after the tap (`.pass-cover`, lib/sdk-managed.js `NeonArcade.passCover`).
    The result's `names` and the end card name those seats; a win on a
    shared phone is "<name> WINS", never "YOU WIN". Nothing else in the
    rules changes: Connect 4, every lane's Tic Tac Toe, Five in a Row, Ludo
    and Snakes & Ladders only flag it and name the seat on turn. The card
    games (29, Bridge, Rummy in lokeshmohanty/card-games) are `"private"`:
    each person's hand shows only behind the cover; a game that keeps a
    `bots` list must not count a `local` seat in it, or its own "a bot left
    on turn moves on" finishes a person's turn for them (Rummy's discard
    after a draw); and nothing animates from the last person's hand when the
    view's `you` changes.
  - **`true`**: **the game does**, as before 2026-12-08: a managed game
    reports the person's id in `turn()` on that seat's turn and accepts
    their `apply` for it (Neon Fission, Guess What); a Layer 1 game reads
    `local` on its party's members and plays the seat on the host's phone
    (Neon Bid: each local person bids in turn behind the cover). Such a game
    may ask for the cover itself: `await arcade.cover(name, { color })` (the
    `cover` request; true once they tap, false if dropped) and
    `arcade.uncover()`. With more than one person seated, treat the seat
    as a bot.
  - PERSON and ONLINE seats still never share a table (lib/party.js
    tidyPeople): with a friend on another phone the marked seats go back to
    the bots. The validator (scripts/manifest.mjs) takes `true` for any
    game with bots, and `"open"` / `"private"` only for a managed game
    without `tick`. Tested by `just test-managed` (scripts/fixtures/pass-game)
    and `just test-same-device` (each game, on one phone).
- **Waiting.** When exactly one person is on turn and they have switched
  apps, are reconnecting, or have left, the shell's turn-wait banner shows.
  SKIP TURN calls `skip`; a game without `skip` says it cannot.
- **Results.** `result()` is checked after every change. It is reported once
  on every phone (with `match`), and the shell draws the end card. PLAY
  AGAIN calls `init` again with `match + 1`.
- **`match`** counts the matches of one mount: 0 for the first, then one
  more on each PLAY AGAIN. It survives a handover: the heir's copy carries
  it (`m`), so the heir's PLAY AGAIN goes on from it. A fresh mount (the game
  picked again from the party) starts at 0.
- **Who starts** (Lokesh, 2026-11-21: "in turn based games or similar games,
  alternate the starting player"). `init` carries `first`, a seated id: the
  seat that moves first, for any game where who starts matters.
  - A run's first match draws it at random; each PLAY AGAIN gives the next
    seat in `seats` (party order), wrapping round, so over the rematches
    every seat opens in turn (`NeonArcade.nextFirst` in lib/sdk-managed.js).
  - A last opener who has left is followed by whoever took their place: the
    seat that was next.
  - It survives a handover: the heir's copy carries who opened the match
    (`f`, `fi` beside `m`), so the heir's PLAY AGAIN goes on round the table
    rather than drawing again.
  - Use it, and a game gets the rule for free: make `first`'s seat the one on
    turn when the match begins. Keep sides and colours as they were (Connect
    4's red is still Team A; only the opening move changes hands).
  - Ignore it where nobody moves first (simultaneous play: Bubble Rush,
    a Sudoku race, Neon Survival, Neon Bid's sealed bids).
  - It is absent from an older shell, and with nobody seated: fall back to
    the game's old opener (seat 0, X, red).
  - A **protocol** (Layer 1) game runs its own matches, so it follows the
    same rule itself: the host draws the first opener, then takes the next
    seat each new game, and puts the opener in the state it broadcasts, so an
    heir carries it on. None here needs it today (Neon Bid's bids are
    simultaneous).
  - In the adapters: TypeScript `Start.first` (null without), Go
    `Setup.First` ("" without), C `setup->first` (NULL without), Python
    `__init__(self, seats, opts, seed, match, first=None)` (passed only to an
    `__init__` that takes it, so an older game still starts), and Rust's
    `Game::set_first(&mut self, first: &str)`, called right after `init`
    when there is one (a provided method that ignores it, so a Rust game
    written before still compiles).
  - Who uses it: Connect 4, Neon Fission, Draw & Guess (the first drawer;
    the rotation goes on from them) and every
    lane's Tic Tac Toe. Undercover already shuffles its speaking order every
    hand and every round, so it is left as it is.
  - Tested by `scripts/test-who-starts.mjs` (each game's rules over three
    rematches and a mid-series handover), `just test-managed` 1b (the
    platform, real browsers, three seats, the host leaving mid-series) and
    `just test-conformance` (every lane: O opens when named, X without it).
- **Seat colours** (Lokesh, 2026-11-21: "every game with colours"). Each
  player picks their own colour for the game in hand, at the quick table or
  on the party screen once a game is chosen, remembered on the device per
  game (2026-12-01); the host's record settles who has which (the first to
  pick keeps it; docs/index.md "Player colours"). A game that colours no
  players says `"colors": false` in its manifest and gets no picker. A game hears
  each seat's colour as an **index into `theme.players`** (`--p1`…`--p8`),
  never a colour, so every phone draws it in its own theme:
  - `color` on each managed `init` seat, and on each member of
    `arcade.party` (`init.party`, `roster`) for any game, Layer 1 too;
  - `colors: { id: index }` on **every** `view`, read from that phone's copy
    of the party, and a view sent again when only the colours changed, so a
    pick made mid-game reaches the frame without the game keeping colours in
    its state. Draw from the latest, not from `init`;
  - `theme.playerNames`: the theme's names for the eight ("Blue", or "Cyan"
    under Neon), for a game that says a colour in words.

  `arcade.seatColors(ids)` (sdk/v2/runtime.js) turns seat ids, in seat
  order, into indices: each player's own, no two alike, and the seat's own
  place (or the next free one) where the shell sent none — an older shell,
  an id the party does not know. So a game honours picks with one line in
  its view handler and falls back to the old seat order by itself:

  ```js
  let cols = [];
  arcade.on("view", ({ state }) => {
    cols = arcade.seatColors?.(state.seats) ?? [];   // ?.: a cached older shell has no seatColors
    draw(state);
  });
  const colourOf = (seat) => arcade.theme.players[cols[seat] ?? seat % 8];
  ```

  - **Backward compatible.** A game that ignores all this keeps working, its
    seats in seat order as before; an older shell sends none of it.
  - **Never colour alone.** Two seats always get different colours, but
    picked colours may be close, or the same under colour blindness (the
    review of 2026-11-24 measured some pairs 1.4–4.2 apart in OKLab ×100
    under simulation). Give each seat a shape, mark or pattern too (Five in
    a Row's ring, cross, triangle, diamond; Neon Fission's orb shapes;
    Connect 4's solid and hollow discs; Neon Survival's ship shapes).
  - **Two fixed sides** (Connect 4's red and yellow): the sides stay the
    rules' names; each side's discs are drawn in its player's colour, with
    a mark of their own, and with nobody picking that is still red and
    yellow (the first two).
  - A **team** colour (Bubble Rush's TEAMS, in the accents) is the game's
    own; seat colours are for seats.
  - Every game here honours it (docs/index.md "Player colours", "Each
    game"). In the adapters' typed seats it is not modelled yet: read it
    from the JSON (`init` and `view` carry it whatever the language).
- **The end card waits for the last move's animation** (2026-11-15: a
  winning chain in Neon Fission was covered by the card before the loser
  saw a cell flip). A game that animates its moves calls `arcade.idle()`
  whenever it has finished showing the latest view: at once when there is
  nothing to animate, at the end of an animation, and when a tap skips one.
  - Each `view` carries `seq`, rising by one per view on that frame, and
    `idle {seq}` echoes the newest one shown (the runtime fills it in).
  - Once a frame has sent `idle`, the shell holds the end card after the
    final move until the frame is idle on the newest view it was sent, or
    for at most 6 s (`HOLD_MS` in lib/sdk-managed.js). Every phone waits
    for its own frame, at its own pace. A frame that goes quiet (crashed,
    a bug) still gets its card after 6 s.
  - Only the card waits: the result is reported, counted and sent to the
    heir at once, as before.
  - A game that never calls `idle` gets its card at once, as before.
  - Call it as `arcade.idle?.()`. A phone may still run a cached shell from
    before 2026-11-15, whose runtime has no `idle`, and a community game
    must not throw there.
  - A takeover keeps the hold: the heir's card waits for its own frame.
  - Under `prefers-reduced-motion` a game should not animate, so it says
    `idle` at once and the card is not held.
- **Alone and against bots: nothing goes to a server** (since 2026-11-25:
  no boards, no server-issued runs, docs/accounts.md "No boards"). `seed`
  is always local. A `proof` in a result is accepted and ignored. Bot seats
  that are really people on this phone are still named in the result's
  `names` (below), for the device's own stats.
- **The end card** (Lokesh, 2026-11-15: everything, with the extra
  information behind a toggle so the screen stays simple). Always shown:
  - the title: `title` (≤ 40 characters) if the result has one, else YOU
    WIN / X WINS / DRAW / GAME OVER (co-op);
  - the ranking: place (a tie or a team shares one; co-op has none), the
    seat's colour (its player's, "Seat colours"), name, and score when
    `scores` has one; this phone's row is marked;
  - PLAY AGAIN on the host (others read who can start one), and SEE THE
    BOARD, which tucks the card away to look at the final board.

  Behind DETAILS (closed at first; open or closed is remembered on the
  device, localStorage `neon.overDetails`):
  - **Series:** the match number, how long it took (the host times it
    from `init` and sends it with the result; an heir keeps the clock),
    and the matches won since this game was mounted on this phone (only
    players who have won one are listed; draws counted; co-op has none);
  - **Your stats:** this device's record for the game (lib/stats.js:
    played, won, streak and best, against bots and people, best score).
    the head-to-head line under the ranking ("You 5–3 Asha", lib/account.js
    endCard) is the server's answer, shown once it counts;
  - **The game's own details:** an optional `details` in the result,
    `[{ label, value }]`, at most 8 rows of short strings or numbers
    (label ≤ 32 characters, value ≤ 40; anything else is dropped), drawn
    as a small table. Connect 4 gives moves played and the winning line;
    Neon Survival the time survived and each player's gems and time.
  - **Your own share block:** an optional `share`, a string, the game's
    spoiler-free picture of the result for the card's SHARE button (Guess
    the Word's coloured squares, never the word). It goes inside the shared
    text, between the streak line and the link, after the platform cleans it by
    an allowlist (letters, numbers, punctuation, symbols, emoji; links and
    addresses removed; at most 8 lines and 400 characters).
    Without one, SHARE sends the title, the result, the time and the streak.
    docs/platform.md "The end card's extras".
  - **Names for bot seats:** an optional `names`, `{ id: name }`, renames
    bot seats on the card (≤ 24 characters; a real member's name is never
    replaced). For people sharing the host's phone, which the platform
    sees as bot seats: Neon Fission's "Player 3". The game still does not
    rank (it has bot seats).

  ```js
  result() {
    return { kind: "duel", ranking, details: [{ label: "Moves played", value: 23 }, { label: "Winning line", value: "c1 d2 e3 f4" }] };
  }
  ```
- **Handover.** After every change the host sends `snapshot()` to the heir
  (net.js `heir()`, the longest-present member), at most once a second when
  ticking. When the crown moves, the heir's shell calls `restore` on its
  own frame and carries on. This replaces every game's hand-written
  `takeOver`. The heir can read the whole state (the trusted-host decision).
- **Rejoin.** A phone that (re)mounts is sent its view at once.
- **Ticking** (manifest `"tick": 1–60`, `"viewRate"` ≤ tick, default 15):
  - The host steps `tick({ inputs, dt })` at a fixed rate, with each seat's
    latest `arcade.input(i)` and each bot's `bot()` as its input.
  - Views go out at `viewRate`; interpolating between them is the game's
    job.
  - While the host's tab is hidden, everyone is paused (`paused`).
  - One tick is one round trip: tick, turn, result and the due views are
    batched together.
- **Determinism is not required:** the host is authoritative.
- **Races, fixed after the review of 2026-11-14:**
  - **Epochs.** Every start (match, rematch, takeover) begins a new epoch,
    and anything still in flight from an older one is dropped. A refresh
    across PLAY AGAIN no longer ends the new match.
  - **Acts carry their match.** A tap meant for the last game is refused,
    not applied to the new one. A guest's acts are capped at 30 a second.
  - **The heir's copy.** It is sent the moment a result lands, and an heir
    keeps a result it already heard. On a takeover, only leaves heard after
    the copy are replayed, and never for someone who came back.
  - **Views are re-sent on every roster change.** A link that drops and
    returns without a reload fires no join, so a view sent into the outage
    would otherwise be lost.
  - **Late joiners** get the end card too, and so does a guest whose link
    dropped and came back without a join: the host sends a decided match's
    result again on a roster change (`decided` ignores a repeat).
  - **Ticking inputs** are pruned to the seated players, and cleared on a
    rematch.
  - **The turn-wait banner** shows on every phone; only the host has its
    buttons. SKIP waits for a takeover still settling, and checks `turn()`
    before calling `skip`.
  - **Binary** in acts, inputs, views and snapshots crosses as `{ $bin }`,
    like channel messages.

A managed game may still use Layer 1 channels for ephemeral streams (a
drawing's strokes), and Layer 1 services.

**The HTML/CSS lane.** A managed game can be markup plus its rules, with no
rendering code:

| Attribute | Effect |
|---|---|
| `data-arcade-text="board.3"` | shows that path of the view |
| `data-arcade-show="mine"` | shows the element while the path is truthy |
| `data-arcade-class="o:isO"` | toggles a class |
| `data-arcade-attr="data-mark:board.3"` | sets an attribute (only `data-*`, `aria-*`, `value`, `title`, `alt`, `disabled`, `hidden`, `checked`, `role`, `tabindex`: a view may carry player text, and `href`/`src` could be a `javascript:` URL) |
| `data-arcade-act='{"i":4}'` | on a button: sends that action |

The runtime applies them on every `view`.

**Conformance.** The JS example's rules are the reference: every language's
tic-tac-toe must give the same views and results for the same moves
(`scripts/test-conformance.mjs`).

## The catalogue

The schema is the authority; this table is the map.

| Group | Frame → shell | Shell → frame |
|---|---|---|
| Lifecycle | `hello {sdk, runtime, features}` · `ready` | `init` · `unmount` · `takeOver` (request) |
| Party | `meta {patch}` | `roster {party}` on change only (each member's `color`) · `join {who}` · `leave {who}` |
| Channels | `listen {ch}` · `send {ch, d, to?}` · `emitAs {bot, ch, d, to?}` | `msg {ch, d, from}` |
| Storage | `store.set {key, value}` · `session.set {key, value}` | (in `init`: `storage`, `session`) |
| Files | `asset {path, as?}` → `{bytes, type}` or `{text, type}` | |
| Outcome | `result {r}` · `end` · `hostNew` | |
| Screen | `toast {text, kind}` · `ask {text, ok, cancel}` → `{yes}` · `haptic {ms}` · `settings.change {settings}` | `theme.set {theme}` · `settings.set {settings}` (in `init`: `settings`) |
| Clock | `timer.open {name, rounds, phases, bots}` · `timer.do {name, op, …}` | `timer {name, ev, info, entries?, bot?}` |
| Waiting | `wait.turn {who}` · `wait.pause {on}` | `wait {ev: "skip", who}` · `paused {on}` |
| Secrets | `seal.listen {ch}` · `seal.send {ch, to, d}` → ok · `commit {value}` → `{digest, nonce}` · `verify {…}` → `{valid}` | `sealed {ch, d, from, to?}` |
| Managed (Layer 2) | `act {a}` · `input {i}` · `idle {seq}` | `rules {calls}` (request) → `{out}` · `view {state, seq, colors}` · `rejected {a, reason}` |
| Runtimes | `runtime.file {path}` → `{bytes, type}` (Pyodide, for `runtime: "python"`) | |

A game's `toast`s show one at a time: its newest replaces its last on screen
(the shell's notices about the party are separate).

**Sound and vibration** (2026-12-06, docs/feel-real.md §2). The player's
switches live on the page (Settings in the menu, and the profile:
localStorage `neon.settings`), because a frame has no storage. `init`
carries `settings: { sound, haptics }` and `settings.set` follows a change;
the runtime keeps them as `arcade.settings`. A game that makes sound plays it
only while `sound` is on. A game's own switch (die.js's 🔊) sends
`settings.change` (`arcade.setSettings({ sound })`): the page takes only
those two booleans, remembers them and announces the change to every frame.
A change that changes nothing (the switch is already so) is not announced.
Another tab's change on the same device arrives as `settings.set` too; the
tab takes it without writing it back (writing back bounced stale values
between tabs until one stuck, 2026-12-11; test-theme "two tabs").
`haptic` buzzes only while `haptics` is on (`arcade.haptic(ms)` does not even
send it otherwise) — through the page, since a cross-origin frame may not
vibrate. An older shell sends no `settings`: treat both as on.

What the services do, briefly. The long explanations are in the files they
come from, which the shell now runs:

- **Channels.** A channel is wired as `g:<name>`, so a
  game cannot speak on the party's own channels. Messages for a channel the
  frame has not opened yet are held (up to 500) and delivered on `listen`.
  `to` addresses one player, but **addressed is not private**: the message
  may be relayed through another phone. Use `seal.send` for secrets.
- **`timer.*`** is lib/rounds.js. Every peer opens the same clock and the
  host's runs it. Phases may `collect`: a collecting phase ends early once
  every seated player has submitted, and the host hears `collect` with each
  player's entry. With `bots: true`, a bot seat's turn arrives at the host
  as `ev: "bot"`, which the host answers with `timer.do` `submitFor`. Times
  travel as durations, never as timestamps.
- **`wait.turn`** is the turn-wait banner (lib/games.js `turnWait`). Say
  whose move it is. While that player is reconnecting or has switched apps,
  the **shell** shows everyone who the game is waiting for and for how long.
  After 30 s the host may WAIT, SKIP TURN or END GAME. SKIP arrives as
  `wait {ev: "skip", who}`; apply the game's own rule for a missed turn.
- **`wait.pause`** is lib/games.js `hostPause`, for real-time games. While
  the host's tab is hidden, every phone gets `paused {on: true}`. When the
  host comes back there is a 3-2-1 countdown, then `paused {on: false}`.
- **`seal.*`, `commit`, `verify`** are lib/secrets.js. Sealed messages carry
  JSON only, never binary: the cipher runs over canonical JSON. `seal.send` encrypts
  end to end (AES-GCM, with keys from ECDH published on the party record), so
  a relaying phone cannot read it. A message to a bot stays on the host and
  arrives back as `sealed` with `to` set to the bot. Every phone in a sealed
  game must `seal.listen`, which also publishes its key. `commit` returns a
  digest to publish now, and the value and nonce are revealed later. The
  host is still trusted with what it referees (the trusted-host decision,
  2026-11-14).
- **`asset`** reads a file from the game's folder (never outside it) as
  bytes or text. A frame cannot load a `blob:` URL that the shell made, so to
  get a URL, make one in the frame from the bytes.
- **`result`** is the outcome (platform.md, "Results"). Every peer may
  send it, and it counts once (per run, `match` and ranking). A game that offers rematches in one run **must** number its results with `match`, or an identical-ranking rematch counts once. A co-op or solo game adds `solved: true` or
  `false` so the platform can count solves and fails; it is passed through
  unchanged.
  **`facts.dailyDate`** marks a result as a *daily* puzzle: `"YYYY-MM-DD"`, the
  player's **local** date of the puzzle. Besides `facts.board` (the solo boards,
  accounts.md "Solo boards"), the shell reads it raw for the end card's "Notify
  me when tomorrow's <Game> is ready?" (lib/daily-ping.js, accounts.md
  "Daily-ready notifications"), which is asked only when it is today's date
  and the game is one with a daily board (`sudoku`, `five-letters`,
  `pixel-logic`, `tile-trail`, `defuse`). It is a fact like any other (text of
  at most 40 characters, see platform.md "Results"): a game sets it on a result
  of its daily and on no other.

### The theme, as values

`init.theme` and `theme.set.theme` are `{ name, mode, dark, tokens, players,
playerNames, fonts }`:

- `tokens` holds each colour token as `rgba(r, g, b, a)`, camelCased (bg,
  surface, ink, accent, accent2, good, warn, danger, …).
- `players` holds the eight player colours (`--p1`…`--p8`). A seat's is
  `players[color]`, its player's pick ("Seat colours"); with no `color`
  (an older shell), seats went in this order.
- `playerNames` holds their names in this theme, in the same order.

These are values, not CSS, so a canvas, a WASM renderer or Python can use
them directly. DOM games also have the CSS variables (`var(--accent)`).
Colours from the theme are still the rule, and a literal colour is still only
a warning (platform.md, "Colours and type: the theme").

### Binary

An `ArrayBuffer` (or typed array) may sit anywhere in a channel message's
`d`:

- **Frame → shell:** it is structured-cloned.
- **Between phones:** the shell encodes it as `{ "$bin": "<base64>" }`, and
  decodes it on arrival.
- **Into the frame:** it is transferred.

A game sees an `ArrayBuffer` at both ends. (A native binary DataChannel frame
waits until a measured game needs one.)

### Limits

| Limit | Value |
|---|---|
| Messages from a frame | 1000 a second; more are dropped, with a warning |
| One message: channel, `meta`, a submission, a sealed message | 256 KB as sent (binary counted as base64); over it, or not JSON, it is dropped with a console warning |
| Open clocks / sealed channels | 16 / 32 per game |
| Channel name | ≤ 64 characters |
| `store` | 64 KB of JSON per game per device |
| One `session` value | 32 KB |
| A game folder | 10 MB (was 5 MB) |

## WebAssembly

The frame's CSP now includes `'wasm-unsafe-eval'`. WebAssembly may compile,
but the frame still cannot fetch, so the shell fetches the module:

```json
{ "sdk": 2, "runtime": "wasm", "wasm": "pkg/tic_tac_toe_bg.wasm", … }
```

The shell starts fetching the module as soon as the game is picked
(`prefetchFrame`, alongside the frame build) and sends the bytes in
`init.wasm`, a fresh copy on each mount. Toolchains fit like this:

- **wasm-bindgen** with `--target no-modules`, then
  `wasm_bindgen.initSync({ module: arcade.wasm })` (adapters/rust).
- **Emscripten** with `-sMODULARIZE`, the bytes given as `wasmBinary`
  (adapters/c). Emscripten 6.0.9's loader works inlined in a srcdoc frame
  without a patch.
- **TinyGo** with `-scheduler=none`: `wasm_exec.js`, then
  `WebAssembly.instantiate(arcade.wasm, go.importObject)` (adapters/go).

Engines are welcome up to the 10 MB cap. Godot and Unity are out (decided
2026-11-14).

## Adapters: the same game in every language

*Built 2026-11-14 (Phase 3).* Every language other than JavaScript reaches
managed state through one function:

- **Input:** `dispatch(json)` takes one `rulesCall`, e.g.
  `{"fn":"apply","action":{"i":4},"by":"pX"}`.
- **Output:** it returns that call's `rulesOut`, `{"v": …}` or `{"err": "…"}`.
- **Wiring it up:** the page calls `arcade.managedJson(dispatch)` once the
  language is up.
- **The adapter's part:** making the rules idiomatic, so an author never
  touches JSON or the protocol.

Each lane ships Tic Tac Toe as a managed game in
`sdk/v2/examples/tic-tac-toe-<lane>`. `just test-conformance` drives each
one's real sandboxed frame through one 29-step scripted match: refusals and
their reasons, bot moves, snapshot → restore, skip, the result, a rematch
that O opens (`first`, "Who starts") and one with no `first` (X opens). Every
answer must equal the JavaScript reference's.

| Lane | Adapter | The author writes | Ships (gzip) |
|---|---|---|---|
| JavaScript | runtime.js `arcade.managed` | an object of rules | 1.5 KB |
| HTML/CSS | runtime.js `data-arcade-*` | markup, CSS, and the rules object | 1.6 KB |
| TypeScript + Solid | `adapters/ts`: `defineGame<State, Action, View>`, `createView` | typed rules (`apply` gets an `Untrusted<Action>`) and a Solid view | 5.7 KB (mostly Solid) |
| Rust | `adapters/rust`: crate `arcade`, `trait Game` with associated serde types, `arcade::export!(G)` | `impl Game` | 43 KB wasm + 2 KB glue |
| Python | `adapters/python`: `arcade.Game`, `arcade.run(cls)`, a boot script | a class | 7 KB, plus the platform's Pyodide (12.8 MB, outside the cap) |
| C/C++ | `adapters/c`: header-only `arcade.h` (bounded JSON reader and writer), `ARCADE_GAME(.init = …, …)` | a struct of rule functions | 6.4 KB wasm + 2 KB loader and glue |
| Go (TinyGo) | `adapters/go`: `Game` interface (+ `Skipper`, `Ticker`), `arcade.Run(new, restore)`, its own small JSON codec | an implementation of `Game` | 65 KB wasm + 5 KB glue |

Each adapter's README has the minimal game and how to build it. Built
output is committed, because CI never builds contributor code. Builds go
through `nix shell` (Rust 1.99 with wasm-bindgen-cli 0.2.129; Node 24 for
the TypeScript lane, whose npm files live only in its example folder).

Lane notes:
- **Rust.** wasm-bindgen's `no-modules` output runs
  `new URL(document.currentScript.src, location.href)`. Inlined into a
  srcdoc frame, `src` is `""` and the base is `about:srcdoc`, so it throws
  at load. `adapters/rust/build.sh` patches that condition, and stops if the
  generated line ever changes or if the wasm-bindgen CLI and crate versions
  differ.
- **Python.** Boot time is 2 s in the harness and 5 s in the real party,
  cold. The game's frame boots Pyodide from files the shell hands it
  (`runtime.file`) and loads only the core: no packages, no network. Every
  phone boots it, because every phone's frame holds the rules for a
  takeover. **Offline:** the core (~13 MB) is not in the install precache;
  it downloads when a Python game is first picked online and then stays on
  the device across deploys (sw.js `RUNTIME`). Opened offline before that,
  the shell refuses `runtime.file` and tells the player, in a dialog, to
  play it once online (lib/sdk-host.js).
- **C/C++.** `dispatch`'s answer belongs to the header until the next call.
  Its JSON parser is strict (RFC 8259) and refuses nesting deeper than 64.
  It was fuzzed under ASan and UBSan with 4,058 malformed calls, and gave
  the same answers as the JS reference natively too. `arcade_fail` works only
  from the file holding `ARCADE_GAME`.
- **Go.** TinyGo with `-scheduler=none`, and no `encoding/json`, `fmt` or
  `syscall/js`. Those cost about 1 MB, 125 KB and double the module
  respectively. JSON crosses through linear memory (`arcade-go.js`, 20
  lines). TinyGo cannot recover a panic in wasm: a panicking rule becomes
  that call's `err`, but the Go side may not be sound afterwards.
  `go test` in `adapters/go` covers the codec against encoding/json.
- **TypeScript.** The protocol types are imported type-only from
  `sdk/v2/bindings/protocol.ts`, so nothing of them ships. The build is
  Vite in library mode, as a single classic IIFE script.

Learned from the first Rust example (Layer 1), and done since:
- `arcade.on("*")` delivers every message.
- `arcade.wasm` holds the module bytes outside `init`.
- A catch-all game sends its own `reply`.
- One `dispatch` shape for every language.

## Bindings

`scripts/gen-bindings.mjs` turns protocol.json into types for TypeScript,
Rust (serde), Go and Python, in `sdk/v2/bindings/`. Run `just bindings`
after changing the schema. `just check-bindings`, which is part of
`just test`, fails if the bindings are stale. C has no common JSON library,
so its adapter carries a small JSON reader and writer instead (adapters/c).

Why JSON Schema: the wire is JSON, and every target language has validators
and code generators for it. Not chosen:

- **WIT / the component model:** browsers cannot load components without a
  `jco` transpile step.
- **A custom IDL:** we would own its code generator forever.

## The manifest

These fields add to the base `game.json` (platform.md, "`game.json`"):

| Field | |
|---|---|
| `"sdk": 2` | required for every game and web app |
| `"runtime"` | `"js"` (default), `"wasm"`, or `"python"` (the platform's Pyodide; adapters/python) |
| `"state"` | `"managed"`: the platform runs the rules (Layer 2) |
| `"tick"`, `"viewRate"` | managed and real-time: steps and views per second |
| `"wasm"` | with `runtime: "wasm"` only: the module's path inside the folder |
| `"rules"` | a Markdown file in the folder (`"RULES.md"`): the rules, shown by the shell on the game's pre-game page and behind "?" (below) |
| `"leaderboard"` | retired 2026-11-25: accepted, read by nothing (no boards; platform.md "`game.json`") |
| `"options"` | the host's choices on the pre-game page, today's rule each one's default (below, "Options") |
| `"turnTimer"` | `true`: a managed game with turns (no `tick`) offers the platform's turn timer (below, "The turn timer") |
| `"botLevels"` | `true`: the platform's bot level (Easy / Medium / Hard) is offered on the pre-game page; read it as `opts.botLevel` (below, "The bot level") |
| `"achievements"`, `"records"` | what a player earns and keeps in this game, as data-only conditions on the result (a base field, platform.md "Achievements and records"); the result carries what they read in `facts` and `seatFacts` |

**Rules** (Lokesh, 2026-11-15: "the first time the user opens it, a
screen with the game rules (with examples) … and a '?' button so that the
player can see this anytime"; 2026-12-10: moved to the pre-game page).
`lib/rules.js` draws the file, with `lib/markdown.js`.
- **Where.** On the game's pre-game page (lib/party.js `rulesBlock`; the
  host's table or lobby, and every other member's read-only copy of it,
  docs/index.md "The shared pre-game page"), folded under RULES, **open** on
  a device that has not read them (localStorage `neon.rules.<id>`, set when
  they are closed there or in the sheet); and in a sheet over the game
  whenever **?** in the party's top buttons is pressed. They no longer pop
  up as a game starts. Someone still reading them on the page at START
  reads on: the sheet opens over the game for them. A game without `rules`
  has no **?** and no rules on its page.
- **Who is reading: `rulesOpen`** (2026-12-10). While a person has the
  rules of the game in hand open (on the pre-game page, or the sheet), the
  shell sets `rulesOpen: true` on their party record, so it is on their
  member in `arcade.party` / `roster` for every game. A game may read it
  and wait — Neon Bid's first lot waits for the people at the table still
  reading on their first look, at most 3 minutes (docs/neon-bid.md) — but
  never write it (lib/sdk-host.js `SHELL_META`, like `pregame`, the
  host's pre-game page). Nothing else pauses: a game that does not read it
  keeps running underneath, for the others and for this phone.
- **Offline.** The shell fetches the file from the game's folder, so the
  service worker serves it: `scripts/assemble.mjs` precaches every
  first-party game's rules (and fails the build when one is missing), and a
  community game's comes with its folder (`community/precache.js`).
- **Under automation** (`navigator.webdriver`) the pre-game page keeps them
  folded, so the suites that drive games are not stopped by them.
  localStorage `neon.rules` = `"on"` opens them as for a person, `"off"`
  never does. `just test-rules-screen` tests it at 390×844 in every theme,
  offline too.
- **Content.** CONTRIBUTING.md, "How to play: RULES.md".

**Options** (Lokesh, 2026-12-10: "host settings for the arcade's own
games … today's rule stays the default"). A game lists them in its
manifest; the shell draws them on the game's pre-game page (docs/index.md
"The shared pre-game page"), where the host picks and everyone else sees
the picks live, disabled. No UI of the game's own.

```json
"options": [
  { "id": "board", "label": "Board", "default": "7x6",
    "choices": [{ "value": "7x6", "label": "7×6" }, { "value": "8x7", "label": "8×7" }, { "value": "9x7", "label": "9×7" }] },
  { "id": "connect", "label": "To win", "default": 4, "when": { "board": ["8x7", "9x7"] },
    "choices": [{ "value": 4, "label": "FOUR" }, { "value": 5, "label": "FIVE" }] }
]
```

- At most six; each 2–4 choices, a value (text or a number) and a label of
  at most 12 characters (scripts/manifest.mjs `validateOptions`). `when`
  offers an option only while another has one of the listed values;
  otherwise it is its default.
- **What the game gets.** Every option, filled (a pick that is no longer a
  choice, or not offered, is its default; lib/games.js `fillOptions`): a
  managed game in `init`'s `opts` (with the manifest's fixed `opts`), every
  game in the `init` message's `options` (`arcade.init`). The same on every
  phone, for every match of the mount: PLAY AGAIN keeps them. An older
  shell sends none: use the defaults.
- **Where they live.** The host's device remembers them per game
  (localStorage `neon.options`); the pre-game page publishes them
  (`pregame.options`), and START puts them on the host's record as
  `gameOptions` (`{ game, values }`), which each phone's shell reads as the
  game mounts (lib/sdk-host.js `NeonArcade.mountOptions`). A frame cannot
  write either (`SHELL_META`).
- **The arcade's own** (2026-12-10): Connect 4 — board 7×6 / 8×7 / 9×7, and
  on the bigger two four or five in a row; Tic Tac Toe (the JS lane only:
  the other six are conformance examples of the default, and the default's
  view is unchanged) — 3×3 three in a row / 4×4 four; Neon Fission —
  board by player count / always small (6×9) / always large (8×12); Neon
  Survival — one hit / three lives, normal / fast; Neon Bid — the winner
  pays the second-highest bid / their own, 100 / 60 / 150 credits, a tie
  for the top bid loses the gem / goes to whoever sealed first, every bid
  shown after a lot / only the winner's (docs/neon-bid.md). Undercover,
  played on one phone, keeps its options on its own setup screen (its
  discussion timer: off / 60 s / 90 s). `just test-rules`
  (scripts/test-options.mjs, test-neon-bid.mjs) plays every non-default.

**The bot level** (2026-12-31). A game that says `"botLevels": true` gets
one more platform option on its pre-game page, after the manifest's own and
the turn timer: **Bots** Easy / Medium (the default) / Hard, id `botLevel`
(lib/games.js `NeonArcade.BOT_LEVEL`). One level for every bot at the table.
- **What the game gets:** `"easy" | "medium" | "hard"`: a managed game as
  `opts.botLevel` in `init`, a protocol game as `options.botLevel` in the
  `init` message. Missing or unknown (an older shell, a stale value) means
  `"medium"`: read it with that fallback, and keep it in the game's state so
  a reload keeps the level.
- **Where it is set:** only on the pre-game page, before the first match
  (the host picks, everyone else sees it read-only); PLAY AGAIN keeps it.
  Remembered per game on the host's device in `neon.options`, like any
  option: pick Hard once and Hard is preselected next time. The picker is
  shown for every opted-in game, whether or not a seat is a bot yet.
- **Manifest:** `"botLevels"` is a boolean (scripts/manifest.mjs); `true`
  is refused for `"bots": false` and `"kind": "shared"`. The id `botLevel`
  is reserved, like `turnTimer`.
- **The arcade's own** (all four with bots): Connect 4 (search depth and
  blunders), Neon Fission (noise, candidates, a reply check), Neon Bid
  (valuation noise and tightness), Neon Survival (danger radius, speed cap,
  reaction time). `just test-rules` has each play hard against easy.

**The turn timer** (Lokesh, 2026-12-10: "add timers (optional) to turn
based games"). A managed game with turns (no `tick`) that says
`"turnTimer": true` gets one more option on its pre-game page, the
platform's own: **Turn timer** OFF (the default) / 15 S / 30 S / 60 S
(`opts.turnTimer`, seconds). lib/sdk-managed.js runs it; the game does
nothing.
- **Who is timed:** the one person on turn — on their own phone, or a
  PERSON seat on the host's (`turn()` naming one seat). Bots are not
  timed; nor is a turn that names several seats at once.
- **What resets it:** only an accepted move by the seat on turn (a roll,
  a move, a bid…: the holder's own `act`). It is held while the
  pass-the-phone cover is up (until TAP WHEN READY) and while the game is
  paused.
- **The count:** `⏱ 12` in the shell's top band (`.turn-clock`, 44px, red
  in its last five seconds; named "Ana: 12 seconds left"), on every phone:
  no per-game UI, nothing over the game's controls.
- **At zero:** the holder's phone says "Time's up — play now" (a toast, and
  a gentle buzz if vibration is on); every phone gets the time-up bar (the
  turn-wait banner's place, `.turn-vote`): the *other* people at the table
  (not bots; people sharing the host's phone vote on it, as one) get SKIP
  TURN, "n of m needed". When a majority of them have voted (a lone other
  person is a majority) the host skips the turn: the game's `skip`, or —
  a game that has none, or answers false — the bot's move for them (a card
  game must play a card). The holder can still play until then; their move
  ends the vote.
- **On the wire:** the host keeps the clock and sends `m$clock`
  (`{ seat, left, up, n, votes, need, voters }`) to every phone; a vote is
  `m$vote` (`{ n }`) to the host, which counts only phones among `voters`
  and only for the turn `n`.
- First-party games that declare it: Connect 4, Tic Tac Toe (JS), Neon
  Fission. In web-games and card-games (Five in a Row, Ludo, Snakes &
  Ladders, 29, Bridge, Rummy) it needs `"turnTimer": true` in each
  game.json; every one implements `skip` already.

**A game's own setup, as a guest sees it** (2026-12-10). A setup drawn in
the frame (Neon Bid's hot colour, Neon Fission's voids; in web-games Ludo's
board and mode, Draw & Guess's word sets) is on every phone already; on a
phone that is not the host's (`arcade.isHost()` false, the host's name from
`arcade.party.host`) it shows the same choices, live and disabled, under
"<host> is setting up the game", and START disabled. No new protocol: the
host id was always there.

**Web apps** (`app`, `kind: "shared"`; platform.md, "Web apps") run on v2,
and since 2026-11-15 their manifest must say `"sdk": 2` like any game's (an
`"sdk": 1` app was upgraded as it mounted until then). The frame gets `sdk/v2/runtime.js` and `sdk/v2/web-shim.js`, which speaks three
protocol messages:
- `asset`, for the app's own files, from `app.web`;
- `http`, a request answered by the app's server on the host's phone (body
  in base64);
- `address`, the party's shared address.

## The rules a game must follow (v2)

1. **One bundle per `<script>`**, as before: the shell inlines each one.
2. **No network.** The CSP forbids it. Files come from `asset`, and a WASM
   module comes in `init`.
3. **Scripts and stylesheets only from the game's own folder.**
4. **Host-authoritative**, and bots run on the host. Layer 2 will do this
   for you.

`validate-game` changed with v2. Two static checks became **warnings**: code
that looks as if it loads more code (`import`, `new Worker`) or uses the
network (`fetch`, `WebSocket`). Compiler glue (wasm-bindgen, Emscripten)
carries such paths and never takes them. For these, the browser check
decides: the game runs under the frame's real CSP, and **any CSP violation
fails it**. A WASM game's module must exist and start with `\0asm`.

**What the CSP does not hold, so stays a static failure.** `RTCPeerConnection`
and `RTCDataChannel` are rejected outright.
- **Why:** WebRTC is outside CSP. The review of 2026-11-14 had a sandboxed
  frame under the bridge's exact CSP gather candidates from a public STUN
  server.
- **Known gap:** a frame may also navigate itself (`location =
  …`), which CSP does not stop either. Its URL could carry data out. The
  static check and review are what stand between a game and that.

## Testing

- **`just test-protocol`** (`scripts/test-protocol.mjs`): three real
  browsers form a party by invites, add a bot, and play
  `scripts/fixtures/protocol-game`. The fixture uses every service once. The
  test also switches the theme, hides the turn player's tab and presses
  SKIP TURN on the host's page, and hides the host's tab.
  - Every message that crossed a frame (189 in a run) is validated against
    protocol.json.
  - The fixture's own report says each service worked.
  - Every message type must have been exercised, except `join`, `leave` and
    `hostNew`, which need a player to come and go.
  - The test watches through `NeonArcade.sdkTrace(direction, message)`.
- **`just test-devkit`** plays the examples (the unlisted `tic-tac-toe` and
  the managed JavaScript, Rust, HTML/CSS, TypeScript, Go and C ones) against
  a bot to the end, through the dev kit, at 390×844. It checks that a frame
  has none of the shell's globals in it (only the protocol), that a `?dev=`
  off this machine is refused, and that the dev kit's old address
  (`sdk/v1/dev-server.mjs`, until 2027-02-15) serves the same file.

## What is deliberately not here yet

- **The roster event.** The shell still compares the party every 250 ms,
  because away and reconnecting change without a roster event. It only
  *sends* on a change. A net.js event replaces the poll in Phase 4.
