# Neon Bid — design

*Decided 2026-11-12 with Lokesh. An original sealed-bid auction; 2–8 seats,
bots fill any of them. Mobile first.*

## Where the code is (SDK v2, 2026-11-14)

On branch `platform-v2` the game is an SDK v2 game ([sdk-v2.md](sdk-v2.md)),
**Layer 1**: it speaks the protocol itself rather than handing its rules to
the platform.
- `games/neon-bid/rules.js`: the rules as pure functions (lots, paying,
  scoring, the audit, the bot), exposed as `globalThis.neonBidRules`.
  `scripts/test-neon-bid.mjs` loads this file alone.
- `games/neon-bid/neon-bid.js`: the screen and the wire.
- `games/neon-bid/neon-bid.css`: the look, unchanged from v1.

**Why not managed state.** A managed game's rules run on the host, so every
bid would reach the host as it was placed, and the host is a player. Here
the host only ever holds digests until the bidding has closed.

| v1 (in the frame) | v2 (a shell service) |
|---|---|
| `makeSecrets().commit` / `verify` | the `commit` / `verify` requests, answered by the bidder's own shell |
| `secrets.keep` / `kept` (a reload) | `init.session` + `session.set` |
| `makeRounds` + `botSubmit` | `timer.open` / `timer.do`; a bot's turn arrives as a `timer` `bot` event, answered with `submitFor` |
| `room.makeAction("nbState" / "nbOpen")` | `arcade.channel("nbState" / "nbOpen")` |
| `takeOver()` | `arcade.answer("takeOver", …)` |
| `ctx.reportResult` | `arcade.result`, on every phone |

Openings go to the host on an ordinary channel, as in v1. They are sent only
once every commitment is in, so a phone that relays one learns nothing it
could still use. The game keeps its own end table and NEW GAME button: the
shell's end card is for managed games only.

One workaround: a `timer.do` that reaches the shell before `timer.open` has
loaded lib/rounds.js is dropped. So the host repeats `start` every 0.5 s until
the first phase comes back. `start` does nothing to a running clock.

## The game in one paragraph

Twelve glowing gems — four colours, three of each — are auctioned one at a
time. Every player has **100 credits for the whole game** (no income). Each
round everyone bids in secret at the same time; the bids are revealed
together. The **highest bid wins the gem and pays the second-highest bid**
(a lone bidder pays the reserve, 1). A **tie for highest refunds**: nobody
wins, nobody pays, and that gem is discarded. Bidding 0 is a pass. After the
twelfth lot, gems score and the most points wins.

## Scoring

| Gems of one colour | Points |
|---|---|
| 1 | 1 |
| 2 | 3 |
| 3 | 6 |

Plus **4 points** for owning at least one gem of every colour. Ties on points
break by credits left; still tied → shared win.

**Hot colour** (an option, 2026-11-24): the host may turn it on before the
first game (the setup shows only for friends' first game, and a guest sees
it read-only, live, under "<host> is setting up the game"; NEW GAME keeps it;
"Next game: … · CHANGE" at the end). One colour is drawn at the deal and
published at once; that colour's set
scores 1 more (`HOT_BONUS`: 2/4/7). The bot counts it in its valuation, and
the "worth to you" line says `hot +1` for a first gem of it; the end table
underlines its column. A hot game can score a point more than a plain one,
and a player's best score (the records) counts both alike: accepted, the
game is casual (review, 2026-11-25). START waits for two seats
(`startProblem`), so a guest leaving during the setup cannot leave the host
a one-seat auction.

**The host's options** (Lokesh, 2026-12-10; the platform's "Options",
docs/sdk-v2.md, on the shared pre-game page), today's rule each default,
in rules.js `rulesOf` and the game's `rules`:
- **Winner pays** the second-highest bid / **their own** (first price). The
  bot shades its bid under first price by (n-1)/n for n bidders, at least a
  half (`botBid`), so it does not overpay.
- **Credits** 100 / 60 / 150; the bot already spends by credits per lot.
- **Top bids tie:** no winner / **the earlier sealer wins**, "earlier"
  being the order the round clock took the commitments (the `collect`
  entries, in arrival order: `applyLot(game, bids, sealed)`). A bot seals
  1–6 s into the phase under this option (`sealForBot`), or bots, sealing
  the instant bidding opens, would win every tie.
- **After a lot:** every bid shown / **only the winner's**: the result
  keeps no other bid (`hidden: true`), so no state sent has them; the
  other envelopes stay sealed at the reveal.
`test-neon-bid` checks each, and the bots under first price and both budgets.

## Why these rules

- **Second price** rewards bidding what a gem is really worth to you, and
  still leaves room to bluff: overbidding is cheap when nobody else wants it,
  ruinous when someone does.
- **One budget, no refill** makes credits scarce, so late lots stay tense
  despite second-price discounts.
- **Escalating sets plus the rainbow bonus** pull in two directions — focus a
  colour or spread — and make a gem worth different amounts to different
  players, which is what makes an auction interesting.
- **Ties refund** keeps it gentle for casual players; the gem is lost to
  everyone, which is its own small sting.

## Fairness on this transport

- **The gems to come are masked** (Lokesh, 2026-12-10; until then the
  whole order was public from the deal). The row keeps its twelve slots:
  past and current gems in their colours, every future one a plain square
  (`.nb-mask`: no colour, no cut, no hot mark, the size of a gem's slot,
  theme tokens `--surface-2` and `--rule`). No future gem is anywhere to
  leak: the host draws each lot's gem from those left (rules.js `drawLot`,
  `drawColour`, `pool`) as its bidding opens (`revealLot`), so `order` in
  every state sent holds only the lots drawn. The bots' bids for the next
  lot are decided while the last is on show, from a gem the host draws then
  and keeps off the wire (`upcoming`, `gemFor`). What is left — three of
  each colour, less those shown — is public, and is what the bot values the
  rest of the game by (`botBid`'s mean over the pool). An heir draws from
  the pool too. The hot colour's slots are marked only as they come up: a
  mark on a future slot would name its colour, the hot colour being known.
- **The first lot waits for its first readers** (Lokesh, 2026-12-10). In
  the first game of a run (`matchNo === 1`), before lot 1's clock starts,
  the host waits while any person at the table (not a bot, nor a PERSON
  seat) has the rules open — their roster's `rulesOpen` (docs/sdk-v2.md
  "Rules") — showing everyone "Waiting for <names> to finish reading the
  rules" (`readersDone`, published as `held`). One who closes them is done
  for good; opening ? later holds nobody. At most 3 minutes
  (`READ_CAP_MS`), so one player away cannot stall the table.
- **Bids are commit-reveal** (`lib/secrets.js`): each player commits to
  `hash(bid, salt)` during the collect phase and reveals after everyone has
  committed. A bid cannot change after seeing anyone else's. The host
  verifies every reveal against its commitment and against the bidder's
  remaining credits; a bad reveal forfeits that player's bid (counted as 0).
  See [[unrefereed-honesty]] in the multiplayer skill memory.
- **Simultaneous turns** on the shell's clock (`timer.*`, lib/rounds.js) with
  `collect: true`: the round ends when everyone has committed (bots answer
  the clock's `bot` event with `submitFor`), with a timer as a backstop; an
  absent player's bid is 0.
- **The host settles only the lot on screen.** The lot being settled is always
  the round clock's lot, and only while its bids are opening. Until
  2026-11-14 the fallback timer for missing openings was armed *after* the
  host's and bots' openings. Those openings had already settled the lot
  synchronously, so the timer fired 4 s later into the next lot's bidding and
  settled it as "everybody passed". From then on the screen was one lot behind
  the game, so bids were applied to the wrong gems and bots were flagged as
  "never opened their bid". This happened in every game played against bots.
  `test-bots` now bids at a person's pace and checks every sealed bid against
  the lot it settled.

## Bots

Host-side, through the same path as a person's bid. A bot values the
current gem by the marginal points it would add to its own hand (set step +
rainbow progress) and what it would deny the current leader, scales by
credits left per remaining lot, and bids that value plus a little noise. It
must beat a random bidder clearly (rules test).

**A bot never bids its whole balance.** Its bid is capped a random 0–30%
below what it holds. At 6–8 seats the valuation runs past the balance; the bots
still on 100 credits then all bid exactly 100, tie for highest, and the tie
throws the gem away. That repeated every lot from about lot 4, in every 7–8
seat game, until the 2026-11-14 fix. `test-neon-bid` now checks every table
size from 2 to 8: most lots sell and no game stalls on ties.

## People on one phone (2026-12-08)

`"sameDevice": true`: at SINGLE PLAYER's quick table a bot seat can be a
PERSON, someone beside the host (its member carries `local`, named "Player
<n>"). The host's phone bids for each of them in turn, the one holding it
first; after each bid, if someone here has still to bid, the shell's
pass-the-phone cover goes up ("Pass to Player 2 — TAP WHEN READY",
`arcade.cover`), and only after the tap does the panel show the next
person's credits and an empty envelope — never the bid before. Their bids
are committed on the host's phone as a bot's are (`submitFor`, opened with
the bots'), and no bot bids for them. The next lot starts with whoever holds
the phone. On a shared phone nobody is "You": the HUD says whose bid it is
and the banners name the winner. `debug()` has `actor`, `here` and
`passing`; `just test-same-device` plays it.

## Screens (390×844 first)

- **Top:** the row of twelve slots, a plain square for each gem not yet up (current one raised and pulsing; won gems
  show the winner's mark, the lot on show only once its reveal has ended;
  discarded ones dim). A player's mark is a ring in
  their seat colour around their initial (two letters where initials clash).
  It is never a filled dot, because the seat colours and the gem colours are
  the same theme tokens (`--p1…--p8` and `--p2…--p5`), and a dot read as a gem.
- **Each colour is a cut of its own** (2026-12-07, Lokesh: "more realistic,
  visually appealing gems"): Cyan/Blue a round brilliant, Magenta a kite,
  Lime an emerald cut, Amber a trillion, so a gem reads by its shape as well
  as its colour. SVG (neon-bid.js `gemSvg`): facets lit from the top left,
  each a lighter or darker mix of the gem's own token, a table, a streak of
  light and a glint. The seats' and the end table's small signs take the
  same outlines.
- **Gem names follow the theme.** `--p3` is cyan under Neon and blue under
  Paper, so that gem is "Cyan" under Neon and "Blue" under Paper. It is renamed
  live when the theme is switched.
- **Seats:** two lines each (name and credits; gems by colour and points),
  so eight fit at 354×696 with the chips below.
- **Middle, the table:** the current gem turning slowly on a lit pedestal,
  with what it's worth to *you* right now ("+3 points: completes a pair").
  Under it a place at the table for each seat: while bidding, a sealed
  envelope (the seat's colour, its initial) arrives in a place from that
  player's seat as they seal, and yours from your hand.
- **Bottom:** your envelope, the bid written on it and its chips piled at its
  foot, between −/+; your credits as four stacks of chips in your colour (1,
  5, 10, 25; a stack you cannot afford is dimmed); a credit slider; quick
  chips (0, 5, 10, 25); and a big BID button. (2026-12-07, Lokesh: "make the
  bid feel more real and interactive".)
  - **Chips:** drag one up from a stack into the envelope (a tap on the stack
    does the same), or pull one down out of the envelope and it goes back.
    The envelope's count is the chips in it. The slider, −/+ and the quick
    chips set the same pile, laid in the fewest chips, so every path agrees.
    Each chip clinks; a buzz as it lands.
  - **Sending it:** drag the envelope up and let go high, or flick it up, and
    it is sealed (the flap folds down) and slides to your place at the table;
    a short lift springs back. BID does both in one tap and turns into
    "waiting for 3 more…". The last to seal sends the phase on at once, so the
    table stays up and the reveal waits about 0.9 s for the envelope to land.
  - While a finger holds a chip, the envelope or the slider, the panel is
    not rebuilt (the clock ticks every second); after a key or tap rebuilds
    it, the focus stays on the same control, so the slider's arrow keys go on
    working. On a phone under 720px tall the quick chips and BID share a row.
- **Reveal:** the envelopes open one at a time, the smallest bid first (at
  most 260 ms apart), each a little askew: a paper tear, the bid counting up
  from 0 and its chips spilling out. Before the last (the winner's) a 0.7 s
  drum roll while it shivers; then it opens, the banner (who won, the price
  paid) comes up, and the gem leaves its pedestal for the winner's seat,
  whose credits count down by the price as chips float off it. Until then
  the seats and the gem row show the lot as it was before (the seat panel
  used to show the winner's new credits while the envelopes were still
  opening). The show phase is 3.8 s (3.2 s before) to hold all this: about
  3 s for eight seats. A buzz when yours wins. Under reduced motion they are
  all open at once and nothing flies; the gem does not turn.
- **End:** a score table with each player's gems by colour.

## Out of scope (v1)

Effect lots (steal, freeze), income rounds, variable lot counts, a
spectator-only view beyond the existing spectator handling.
