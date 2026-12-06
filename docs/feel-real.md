# Feel real: a plan

*Asked by Lokesh, 2026-12-06: "make all interactions feel real using drag and
drop mechanism. Similarly I want all games to feel as real as possible, you
can plan for that." A proposal: nothing here is built yet except what §1
marks as done.*

## The rules every change follows

- **A gesture, not a form.** Move a thing the way you would at a table: pick
  it up, drag it, flick it, shake it, let go. The result goes where you let
  go.
- **Never the same twice.** Paths, spins, scatter and timing come from the
  gesture plus a little randomness, so repeats don't look canned
  ("the throw animation should feel different everytime").
- **The rules stay the host's.** A gesture only shapes how a move looks; the
  host still decides what happens (the die's number, a card's legality).
  Nothing here adds a message to a game's protocol unless it says so.
- **Tap and keyboard always work.** Every drag has a tap and a key path.
  `prefers-reduced-motion` turns the flying and gliding off, never the game.
- **Phone first.** 44 px targets, nothing under the thumb that a drag needs to
  see, `touch-action: none` only on what is dragged, and checked at 390×844
  and 354×696 with assertions.
- **Feedback you can hear and feel.** Synthesised sound (no audio files) and
  short vibrations, both with a switch that is remembered (§2).

## 1. Shared building blocks

| Block | Where | What it gives | State |
|---|---|---|---|
| Thrown die | web-games `shared/die.js` | flick to throw across the board (spin follows the direction of travel, hops, edge bounces, rests on the host's roll, glides home); tap/key throws on a path of its own; rattle and clack sounds, 🔊 toggle | **built** (branch `dice-throw`, Ludo and Snakes & Ladders) |
| Dice cup | web-games `liars-dice` | hold to shake (harder and louder the longer and harder you shake), release to roll your own dice, scattered landing; rolls itself after 6 s | **built** (branch `dice-throw`) |
| Card drag | card-games `shared/cards.js` | pick a card up (lifted copy, tilt, shadow), slide the hand apart to reorder, drop on a target (trick, discard) or spring back, drag from the stock or discard into the hand, groups for melds | **built** (branch `card-drag`, in 29); Bridge and Rummy will use it |
| Card motion | card-games `shared/cards.js` | deal (cards fly from the deck to each seat), a 3D flip on reveal, the trick swept to its winner, a fan that lifts the card under the finger | proposed |
| Feel kit | arcade SDK + shell | `sound` and `haptics` settings in the shell's Settings (the queued item), passed to every game frame at `init` and on change, so a game's sound and vibration follow one remembered switch; a tiny shared synth (tap, place, slide, clack, flip, whoosh, win) | proposed: frames have no storage, so today's 🔊 toggle resets each visit |

## 2. The feel kit (the one platform change)

Today a frame can make sound but cannot remember a mute. The shell can. So:

- Settings (already queued: "sound/vibration") holds `sound: on|off` and
  `haptics: on|off`, in the shell's storage.
- SDK v2 `init` carries `settings: { sound, haptics }`; a `settings.set`
  message follows a change. Documented in `docs/sdk-v2.md`, tested in
  test-protocol.
- die.js, cards.js and any game read it; the in-game 🔊 toggles become a
  shortcut that asks the shell to change the setting.
- Vibration: `navigator.vibrate` (Android; iPhones don't support it on the web).
  Patterns are short: 8 ms for a pick-up, 15 ms for a drop, 30 ms for a hit.

## 3. Game by game

| Game | Today | Proposed |
|---|---|---|
| **Ludo** | flicked die (built) | drag your token along its path: it snaps to the square the roll allows, or springs back; a captured token is knocked back with a bounce |
| **Snakes & Ladders** | flicked die (built) | the token climbs a ladder hand over hand and slides down a snake (already animated: add sound) |
| **Liar's Dice** | shaken cup (built) | every cup lifts together at a call, with a clatter; set the bid by sliding the count |
| **29**, **Bridge**, **Rummy** | card drag (29 built) | card motion (deal, flip, sweep); Rummy: drag to draw, group into melds, declare by dropping on the finish slot |
| **Glowdown** | tap a card | card drag onto the pile, drag to draw; the pile is a messy stack, each card landing at its own angle |
| **Connect 4** | tap a column | hold a disc above the board, drag it along the top, let go: it drops with gravity, bounces and clacks |
| **Five in a Row** | tap to place | a stone follows the finger as you aim and lands with a click when you let go (the board's own drag-to-look stays on two fingers or an empty-board drag) |
| **Battleship** | tap to place ships | drag each ship onto the grid, a second finger or a tap turns it; shots splash or burst, with sound and a buzz on a hit |
| **Sudoku** | tap a cell, tap a digit | drag a digit from the pad onto a cell (tap stays); the digit writes itself in |
| **Neon Fission** | tap a cell; **built** (branch `feel-real`): sparks from each burst (at most 160 in the air), a pop per wave rising in pitch, a buzz per wave for the mover | a chain reaction with particles, sound and a buzz per wave |
| **Neon Bid** | **built** (branch `feel-real`): a credit slider fills your envelope (clink, tick), BID seals it; the envelopes open one by one, smallest first, the winner's last; −/+ and chips kept | slide credits into your sealed envelope; the envelopes open one by one |
| **Neon Survival**, **Light Cycles**, **Bubble Rush** | already gestural; Neon Survival **built** (branch `feel-real`): your crash (sound, long buzz), another ship down (thud, tick), gems caught (chime) | a buzz on a hit or crash, and sound |
| **Undercover** | **built** (branch `feel-real`): hold the card and its edge lifts over your word, released it hides (the word is in the page only while held); a tap still turns it over; the OUT token dragged onto a player picks them, a tap still does, VOTE OUT still confirms | press and hold the card to peek at it, like lifting a card's corner; vote by dragging your token onto a player |
| **Guess What** | tap a picture | the nine pictures dealt like cards, flipped over on the reveal |
| **Draw & Guess** | drawing | already physical; a soft pencil sound while drawing |
| **Tic Tac Toe** (SDK examples) | tap | left alone: they are the SDK's reference, kept simple on purpose |

## 4. Order of work

1. **Now (in progress):** the die and cup (web-games `dice-throw`), the card
   drag in 29 (card-games `card-drag`), Bridge and Rummy (rules by two agents,
   then their pages on `cards.js`).
2. **The feel kit** (§2): Settings for sound and haptics, the SDK `settings`
   field, die.js and cards.js reading it.
3. **Card motion** in `cards.js`, then Glowdown on it.
4. **Board drags:** Connect 4's disc, Ludo's token, Battleship's ships,
   Sudoku's digits, Five in a Row's stone.
5. **Polish:** Neon Fission and the action games' sound and haptics, Neon
   Bid's envelope, Undercover's peek and vote, Guess What's deal and flip.

Each step is a branch and a PR per repository, with the registry pin moved
after the game repository's PR merges, as usual.
