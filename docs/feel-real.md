# Feel real

*Asked by Lokesh, 2026-12-06: "make all interactions feel real using drag and
drop mechanism. Similarly I want all games to feel as real as possible, you
can plan for that." He chose every step of the plan, shipped as one PR per
repository (lokeshmohanty/games `feel-real`, web-games `dice-throw`,
card-games `card-drag`). Built 2026-12-06/07; what is still open is in §4.*

## The rules every change follows

- **A gesture, not a form.** Move a thing the way you would at a table: pick
  it up, drag it, flick it, shake it, let go. The result goes where you let
  go.
- **Never the same twice.** Paths, spins, scatter and timing come from the
  gesture plus a little randomness, so repeats don't look canned
  ("the throw animation should feel different everytime").
- **The rules stay the host's.** A gesture only shapes how a move looks; the
  host still decides what happens (the die's number, a card's legality).
  No game's protocol gained a message for it; others see a throw of its own,
  not yours (Lokesh: "Random for others").
- **Tap and keyboard always work.** Every drag has a tap and a key path.
  `prefers-reduced-motion` turns the flying and gliding off, never the game.
- **Phone first.** 44 px targets, nothing under the thumb that a drag needs to
  see, `touch-action: none` only on what is dragged, and checked at 390×844
  and 354×696 with assertions. The tap audits measure a screen at rest
  (scripts/serve.mjs `phoneSizes` waits for finite animations: a card still
  being dealt is not where it will be tapped).
- **Feedback you can hear and feel.** Synthesised sound (no audio files) and
  short vibrations, both following one remembered switch (§2).

## 1. Shared building blocks

| Block | Where | What it gives |
|---|---|---|
| Thrown die | web-games `shared/die.js` | flick to throw across the board: spin follows the direction of travel, hops, edge bounces, rests on the host's roll, glides home; a tap, a key or another player's roll throws on a path of its own; rattle and clack, a 🔊 toggle that changes the arcade's setting (Ludo, Snakes & Ladders) |
| Feel synth | web-games `shared/feel.js` | place, tap, splash, boom, pop, crash, win, each a little different every time (Sudoku, Five in a Row, Bubble Rush, Draw & Guess, Stack Up, Defuse, Pairs, Tile Trail, Bingo Night, Pixel Logic, Guess the Word) |
| Card drag | card-games `shared/cards.js` | pick a card up (lifted copy, tilt, shadow), slide the hand apart to reorder, drop on a target (trick, pile, finish) or spring back, drag from the stock or pile into the hand at the spot let go, groups for melds (29, Bridge, Rummy) |
| Card motion | card-games `shared/cards.js` | `cardDrag.arrive` (another player's card flies in from their seat, a drawn card from the deck, turning face up), `deal`, `sweep` (a trick to its taker) |
| Feel kit | the shell and SDK v2 | §2 |

Each repository's shared file is copied into its games by `shared/sync.mjs`,
and `--check` is part of its test command (the arcade ships only game
folders).

## 2. The feel kit (the one platform change)

A frame can make sound but cannot remember a mute; the shell can.

- Settings (the menu's sheet, renamed from Theme, and the profile) hold
  `sound` and `haptics`, on unless turned off: localStorage `neon.settings`,
  lib/theme.js `NeonArcade.settings`.
- SDK v2 `init` carries `settings: { sound, haptics }`; `settings.set` follows
  a change; a game asks for one with `settings.change` (its own 🔊), which the
  page takes only as those two booleans. The runtime keeps `arcade.settings`
  and adds `arcade.setSettings(patch)` and `arcade.haptic(ms)`.
  docs/sdk-v2.md "Sound and vibration"; sdk/v2/protocol.json; test-protocol's
  fixture changes its own and sees it announced back.
- `haptic` (already a service) is now skipped when vibration is off. It goes
  through the page because a cross-origin frame may not vibrate. iPhones do
  not support web vibration at all.

## 3. Game by game (all built)

| Game | What it does now |
|---|---|
| **Ludo** | the flicked die; a token is carried off its ring to the square the roll allows (ringed while held), or springs back |
| **Snakes & Ladders** | the flicked die |
| **29** | drag to rearrange and onto the trick; dealt from the dealer's seat, other players' cards fly in, a taken trick is swept to its taker |
| **Bridge** (new) | the same, and the declarer drags from the dummy too |
| **Rummy** (new) | drag to arrange into melds (a + zone starts a group), drag from the stock or pile into the hand, onto the pile to discard, onto FINISH to declare |
| **Guess What** | the nine pictures dealt like cards, turning face up; the answer turned over at the reveal |
| **Connect 4** | a disc waits above the board; press and drag it along the top, let go and it drops, with a knock and a buzz |
| **Five in a Row** | hold still 250 ms to pick a stone up (a moving press still pans the board at once), aim, let go to place |
| **Sudoku** | drag a digit onto a cell; it writes itself in |
| **Stack Up** (new, 2026-12-12) | the stacks slide at the speed of the swipe; two the same height land on each other with a sound and a buzz that grow with the stack, and a tall stack pops |
| **Pairs** (new, 2026-12-12) | a card turns in 3D about the way it was pushed (a tap turns it a way of its own); a pair lands with a sound and a pop, and buzzes the phone that found it |
| **Tile Trail** (new, 2026-12-12) | a free tile dragged tilts with the finger and springs back when let go off its twin; a shuffle splashes and buzzes; a cleared board wins with a sound |
| **Bingo Night** (new, 2026-12-13) | each ball rolls in with a bell in its column's pitch; a daub is a soft ink splat in your seat colour, never the same twice, landing where the finger did and bigger the longer the press; an uncalled number shakes and stays clean; a false BINGO shakes the button and buzzes |
| **Pixel Logic** (new, 2026-12-13) | a filled cell is a square of ink stamped on a little askew, a cross a pencil mark; a drag shows its run and length before it goes down; a run lands with a sound and a buzz that grow with its length; a mistake under +10 s crashes |
| **Guess the Word** (new 2026-12-13 as Five Letters) | a letter is set in its row a little askew; ENTER turns each block over in turn, each a little differently, with a sound for each mark (an inked block in its place, a ringed one elsewhere); a guess not taken shakes its row and buzzes; the word found hops block by block as three notes rise |
| **Defuse** (new, 2026-12-12) | hold a plate and it sinks and fills until it is tagged; a probe pops the plates open, a hit booms and buzzes; pan and pinch on the Large field |
| **Neon Fission** | sparks from each burst (at most 160 in the air), a pop per wave rising in pitch, a buzz per wave for the mover |
| **Neon Bid** | chips (1, 5, 10, 25, in your colour) dragged into the envelope and back out, the slider and −/+ moving the same chips; the envelope flicked up is sealed and slides to the table, where the others' arrive from their seats; the gem turns on a lit pedestal; the envelopes open one by one with a tear, counting up and spilling chips, the winner's last after a drum roll, then the gem flies to the winner, who pays visibly; faceted gems, a cut per colour |
| **Neon Survival**, **Bubble Rush** | a crash, a downed ship, a pop, a gem and a win are heard and felt |
| **Undercover** | hold the card and its edge lifts over your word (in the page only while held); drag the OUT token onto a player to vote |
| **Tic Tac Toe** (SDK examples) | left alone: the SDK's reference, kept simple on purpose |

## 4. Still open

- **VERIFY on a real phone:** none of the sound or vibration has been heard
  or felt, only counted; touch was emulated (real multi-touch only in Five in
  a Row's check); no iOS pass.
- Not done from the first plan: Snakes & Ladders' climb and slide sounds, a
  captured Ludo token's knock-back,
  Draw & Guess's pencil sound.
- Neon Bid's seat panel shows the winner's credits while the envelopes are
  still opening (older behaviour, now more visible).
- Previews for Bridge and Rummy (game-previews) before their registry entry
  ships.
