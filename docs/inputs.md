# Every way to play: the input inventory

*Started 2026-12-11, after Lokesh's report that Neon Bid's ruler had stopped
working. Every suite tapped BID with `.click()` or `arcade.act()`, so no suite
moved the ruler. This page lists each game's core actions and every way a
player can do each one, with the check that covers it. If you add a way to
play, add a line here and a check in `scripts/test-inputs.mjs`, or name the
suite that already drives it.*

## How the checks touch the game

`just test-inputs` (`scripts/test-inputs.mjs`) uses Playwright's phone
descriptors:
- **Chrome:** "Pixel 7" (Android Chrome's UA, touch, DPR 2.625) at 390x844.
- **WebKit:** "iPhone 15".
- **Firefox:** a 390x844 touch screen. Firefox does not accept `isMobile`.

How each kind of input is driven:
- **Taps** are `page.touchscreen.tap`, which is a real touch in every engine.
- **Drags, holds and flicks in Chrome** are CDP `Input.dispatchTouchEvent`,
  with a finger's radius. This goes through the browser's own input
  pipeline, including touch-action and a range input's own touch handling.
- **Drags, holds and flicks in WebKit and Firefox** use the mouse
  (`page.mouse`), because Playwright has no touch drag outside Chromium. The
  suite prints this at the start of the run.

Each check reads the game's `debug()` state, so it confirms that the action
*happened*: a bid of the right size, a disc in the right column, a card gone
from the hand. A control that merely received an event does not count.

Each game's coverage, in the tables below:
- **inputs:** a check in `test-inputs` drives it, by touch.
- **inputs (all engines):** the same check also runs in the WebKit and
  Firefox lanes.
- **test-bots / test-taps / test-same-device (mouse):** real input, but by
  mouse.
- **(click):** `el.click()` in the frame. This is not real input.
- **none:** not covered. The reason follows.

## The keyboard after the shell's buttons

The shell's own buttons over a game ("?" and the other sheets' openers,
PLAY AGAIN on the end card, TAP WHEN READY on a pass-the-phone cover) keep
the focus once pressed with a mouse, and a closed sheet hands the focus back
to its opener. Until 2026-12-13 a player at a keyboard then typed into the
shell: Guess the Word's letters went nowhere and Enter pressed "?" again.
Now the shell gives the game frame the focus (`NeonArcade.focusGame`,
lib/sdk-host.js) when a sheet closes, on PLAY AGAIN, after the cover's tap,
and when a match's frame starts. It does not when the keys belong to
something else: a sheet still open, the end card or a cover over the frame,
the frame hidden behind the party screen, or a text field with the focus.
A guest's frame takes it at a rematch only if the guest's focus was on the
end card. Checked in `test-inputs` for Guess the Word and Tile Trail (the
rules sheet opened and closed with the mouse, then PLAY AGAIN with the
mouse); Tile Trail takes no focus of its own, so it checks the shell alone.

## The arcade's own games

### Neon Bid

The bid can be set five ways and sealed two ways. Every check runs in all
engines.

| Action | Method | Check |
|---|---|---|
| Set the bid | Drag the ruler's knob | inputs: from 0 to the 60 mark gives 58–62 |
| | Drag that starts on the ruler's track | inputs: it jumps to the touch, then follows the finger |
| | Tap along the ruler | inputs |
| | −/+ | inputs: each tap changes the bid by one |
| | Quick numbers 0 / 5 / 10 / 25 | inputs |
| | Tap a chip stack | inputs: adds one chip of that value |
| | Drag a chip from its stack into the envelope | inputs |
| | Pull a chip down out of the envelope | inputs: the top chip goes back |
| Seal | BID (PASS at 0) | inputs: **the ruler's value is what gets sealed** |
| | Flick the envelope up | inputs |
| | Drag the envelope up slowly, past its mark | inputs |

### Connect 4

| Action | Method | Check |
|---|---|---|
| Drop a disc | Tap a column | inputs; test-bots (mouse) |
| | Hold the disc, carry it to another column, let go | inputs |

### Neon Fission

| Action | Method | Check |
|---|---|---|
| Add an orb | Tap a cell | inputs; test-bots (mouse) |
| Skip a chain | Tap during the chain | none: it needs a chain in flight at the moment of the tap |

### Tic Tac Toe (all seven lanes draw the same nine buttons)

| Action | Method | Check |
|---|---|---|
| Mark a square | Tap | inputs (the JS lane); test-same-device (mouse, the JS and C lanes) |

### Neon Survival

| Action | Method | Check |
|---|---|---|
| Steer | Drag a finger anywhere | test-bots (CDP touch, Chrome only). Its touch *events* cannot come from a mouse, so this has no WebKit or Firefox lane. |
| | Point with the mouse | inputs (all engines) |

### Undercover (one phone, passed round)

Every check runs in all engines.

| Action | Method | Check |
|---|---|---|
| See your word | Hold the card to peek; it hides when let go | inputs |
| | Tap the card, then HIDE & PASS ON | inputs |
| Pick who goes out | Drag the OUT token onto a name | inputs |
| | Tap a name | inputs |
| Confirm | VOTE OUT | inputs |
| Setup | Type the names | test-bots (`fill`) |

## The pinned community games (web-games, card-games)

The checks run against the registry's pins in `community/`. A game the pin
does not have yet is skipped, and the skip says so.

### Ludo

| Action | Method | Check |
|---|---|---|
| Roll | Flick the die | inputs. Under reduced motion it cannot be flicked, so it is tapped instead. |
| | Tap the die | inputs; test-taps (click) |
| | R / Space / Enter | none (keyboard) |
| Move a token | Drag it onto its square | inputs |
| | Tap its ring | inputs; test-taps (click) |
| | Keys 1–9 | none (keyboard) |

### Snakes & Ladders

| Action | Method | Check |
|---|---|---|
| Roll | Flick the die | inputs |
| | Tap the die | inputs; test-taps (click) |
| | R / Space / Enter | none (keyboard) |

### Sudoku

| Action | Method | Check |
|---|---|---|
| Write a digit | Tap a cell, then tap a digit | inputs |
| | Drag a digit onto a cell | inputs. Under a finger the digit rides above it, so the check drops it where the game lights the cell. |
| Notes, erase | NOTES / ERASE buttons | test-taps (mouse, NOTES); ERASE none |
| Keyboard | 1–9, Backspace, N, arrows | none |

### Five in a Row

| Action | Method | Check |
|---|---|---|
| Place | Tap a cell (tap again to confirm when zoomed out) | inputs; test-taps (dispatched events) |
| | Hold still to pick a stone up, then let go | inputs |
| Look around | One-finger pan | test-bots (dispatched events) |
| | Pinch, wheel | none |
| | Zoom buttons | test-taps (mouse) |
| Keyboard | Arrows, Enter, +/−, 0 | test-bots (dispatched Enter) |

### Stack Up

Every check runs in all engines. Each one checks that the board after is the
rules' slide that way, plus the one new chip.

| Action | Method | Check |
|---|---|---|
| Slide the stacks | Swipe across the board | inputs |
| | Tap near an edge (they slide toward it) | inputs |
| | Arrows | inputs |
| | WASD | inputs |
| Setup | Option buttons (mode, board, length, target), NEW GAME / NEW RACE, TODAY'S CHIPS / TODAY'S RACE | inputs (RACE, then NEW RACE); test-taps (click) |
| Turns | Only the player on turn slides; a slide that moves nothing keeps the turn | test-taps (a full table, RESUME); same-device |

### Defuse

The checks play a Large field, the size that is panned and zoomed. They run
in all engines except where marked. Plates under 44px take two taps (Lokesh,
2026-12-12): the first marks the plate (lifted and ringed), a tap on another
plate moves the mark, and a second tap on the marked plate acts. At 44px or
more one tap acts. Holds, right clicks and the keys act at once.

| Action | Method | Check |
|---|---|---|
| Probe | Tap a shut plate twice (under 44px) | inputs: the first marks and probes nothing, another tap moves the mark, the second probes |
| | Tap a shut plate once (44px or more) | inputs (zoomed in with +) |
| Tag | Hold a shut plate | inputs |
| | Right click | inputs |
| | Tap PROBE / TAG, then tap a plate (twice under 44px) | inputs (the switch both ways; the first tap only marks) |
| Open round a number | Tap a number whose charges are all tagged (twice under 44px) | inputs |
| Keyboard | Arrows move the cursor; Enter probes; F / T tags (or opens round a number); M switches; + / − / 0 zoom | inputs (arrows, Enter, T, M, +, 0) |
| Look around | One-finger pan | inputs: it pans, and probes and tags nothing |
| | Pinch | inputs (Chrome only: Playwright has no multi-touch in WebKit or Firefox) |
| | − / + buttons | inputs |
| | Ctrl + wheel | inputs (not WebKit: Playwright has no wheel in mobile WebKit) |
| Setup | Size, what a hit costs, TODAY'S FIELD / NEW FIELD | inputs (Large, NEW FIELD); test-taps (click) |

### Pairs

The checks play alone, so every turn is yours. They run in all engines.

| Action | Method | Check |
|---|---|---|
| Turn a card | Tap it | inputs |
| | Push across it as you let go (it turns the way you pushed) | inputs (the turn; the direction is not read) |
| | Arrow keys onto the board and along it, then Enter or Space | inputs (an arrow with nothing focused, the arrows, Enter, Space) |
| | A card of the last miss turned again at once, then another | inputs (the turn-down's timer held back: both turn) |
| People on one phone | PERSON on a seat at the quick table | test-same-device (offered) |
| Setup | Board, cards, bots, DEAL | inputs (DEAL); test-taps (click) |

### Tile Trail

The checks play alone. They run in all engines.

| Action | Method | Check |
|---|---|---|
| Take a pair | Tap a free tile, then its twin | inputs |
| | Drag a free tile onto its twin | inputs (held while it moves) |
| | Enter on a tile, the arrows to its twin, Enter or Space | inputs |
| Put a tile down | Tap it again | inputs |
| | Escape | inputs |
| | Let a drag go anywhere but its twin (it springs back) | inputs |
| Change the tile held | Tap another free tile | inputs |
| Move the cursor | Arrow keys (free tiles only) | inputs; also after the rules sheet and after PLAY AGAIN, both with the mouse (inputs) |
| Shuffle | SHUFFLE | inputs |
| | S | inputs (once the board rearms after the first) |
| Setup | Layout, shuffles, TODAY'S DEAL / NEW DEAL | inputs (NEW DEAL); test-taps (click) |

### Bingo Night

The checks play alone, with fast calls. They run in all engines.

| Action | Method | Check |
|---|---|---|
| Daub a number | Tap a called number on your card | inputs |
| | Tap one not called yet (refused, the cell nudges) | inputs (nothing daubed) |
| | Arrow keys onto the card and along it, then Enter or Space | inputs (an arrow with nothing focused, the arrows, Enter, Space) |
| Call BINGO | BINGO! | inputs (with a line made: the call is good) |
| | B | inputs (without the pattern: a false call, a foul and a wait) |
| See every ball called | ALL CALLS, closed by CLOSE | inputs |
| | C, closed by Escape | inputs |
| Setup | Speed, pattern, DEAL THE CARDS | inputs (fast, DEAL THE CARDS); test-taps (click) |

### Pixel Logic

The checks play 10×10 alone, which fits a 390px phone at cells under 44px.
They run in all engines except where marked. Like Defuse, cells under 44px
take two taps: the first marks the cell (its row and column lit), a tap on
another moves the mark, and a second tap on the marked cell acts. Drags,
holds, right clicks and the keys act at once.

| Action | Method | Check |
|---|---|---|
| Fill (or cross, with CROSS on) | Tap a cell twice (under 44px) | inputs: the first marks and fills nothing, another tap moves the mark, the second fills |
| | Tap a cell once (44px or more) | inputs (zoomed in with Zoom in) |
| | Drag along a row or column (the first cell sets what the run becomes) | inputs (a run of empty picture cells) |
| Cross | Hold a cell | inputs |
| | Right click | inputs |
| | FILL / CROSS, then tap (twice under 44px) | inputs (the switch both ways) |
| Cancel a stroke | Let go off the sheet | inputs (nothing put down) |
| | Bring it back to its first cell | inputs (nothing put down) |
| Keyboard | Arrows move the cursor; Enter or Space put the tool's mark; F fills; X crosses; M switches; + / − / 0 zoom | inputs (arrows, Enter, Space, F, X, M, +, −) |
| Look around | One-finger pan begun on the clues | inputs: it pans, and puts nothing down |
| | Pinch | inputs (Chrome only: Playwright has no multi-touch in WebKit or Firefox) |
| | Zoom in / Zoom out buttons (shown once zoomed past the fit) | inputs |
| | Ctrl + wheel | inputs (not WebKit: Playwright has no wheel in mobile WebKit) |
| Setup | Size, mistakes, TODAY'S PUZZLE / NEW PUZZLE | inputs (10×10, NEW PUZZLE); test-taps (click) |

### Guess the Word

The game's id and folder are still `five-letters` (renamed 2026-12-13).

The checks play alone. They run in all engines.

| Action | Method | Check |
|---|---|---|
| Type a letter | The on-screen keys | inputs |
| | The phone's or computer's keyboard (after a tap on the board gives the game the keys) | inputs |
| Take a letter back | ⌫ | inputs |
| | Backspace | inputs |
| Send the guess | ENTER | inputs (it comes back marked, a row) |
| | Enter | inputs; Enter on a focused key is that key's and sends nothing (inputs) |
| Keep typing after the shell's buttons | The keyboard after "?" then GOT IT, and after PLAY AGAIN, with the mouse | inputs (Enter sends the guess; the rules stay shut) |
| Setup | Hints, timer, bots, TODAY'S WORD / A NEW WORD | inputs (A NEW WORD); test-taps (click) |

### Bubble Rush

| Action | Method | Check |
|---|---|---|
| Pop | Tap a bubble | test-bots (`touchscreen.tap` and mouse) |
| Setup | Mode and START buttons; Space/Enter | test-bots, test-taps (mouse); Enter test-bots |

### Draw & Guess (two phones, no bots)

| Action | Method | Check |
|---|---|---|
| Draw | Drag a finger on the board | inputs |
| Fill | FILL, then a tap on the board | inputs |
| Undo | UNDO (or Ctrl+Z) | inputs (the button) |
| Ink, size, eraser, clear | Tool buttons | none |
| Pick a word | Tap a choice | test-taps (click) |
| Guess | Type, then SEND or Enter | test-taps (`fill` + mouse) |

### Twenty-nine

| Action | Method | Check |
|---|---|---|
| Play a card | Drag it onto the trick | inputs |
| | Tap it | inputs; test-taps (click) |
| Bid, trump, show trump | Buttons, or tap a card for the trump | test-taps (click) |
| Arrange, sort, last trick | Drag within the hand; SORT; tap the trick | none |

### Bridge

| Action | Method | Check |
|---|---|---|
| Play a card | Drag it onto the trick | inputs |
| | Tap it | inputs; test-same-device (click) |
| Play from dummy | Tap or drag a dummy card | test-same-device (click); drag none |
| Bid | A level, then a strain; pass / double | test-same-device (`arcade.act` / click) |
| Arrange, sort, last trick | | none |

### Rummy

| Action | Method | Check |
|---|---|---|
| Draw | Drag from the stock into the hand | inputs |
| | Tap the stock (or the pile) | inputs (the stock); test-same-device (click) |
| Discard | Drag a card onto the pile | inputs |
| | Pick a card, then DISCARD | inputs; test-same-device (click) |
| Arrange | Drag within or between groups; ◀ ▶ NEW GROUP; SORT; arrows | none |
| Declare, drop | Drag onto the finish; DECLARE; DROP twice | none |

### Guess What

| Action | Method | Check |
|---|---|---|
| Clue | Type, then SEND or Enter | test-taps (dispatched input + click) |
| Guess | Tap a tile | test-bots, test-taps (click) |

### rajarshi99/locale-chess

The pinned game is a React bundle. A square is chosen by tapping it, and it
has no gestures and no `debug()` hook. Its moves go to a server at a fixed
`localhost:8000`, so it cannot be played here. It is not covered.

## What the checks found (2026-12-11)

**Neon Bid's ruler jumped back on release.**
- **What went wrong:** a drag or tap set the bid, but letting go put the bid
  back to its value before the slide. The game rebuilt its panel inside the
  ruler's `pointerup`, which removed the ruler before the browser had
  finished the drag. Firefox finishes a range drag on `touchend`, which comes
  after `pointerup`. For a range input removed mid-drag, Firefox cancels the
  drag, restores the old value and fires `input` on the detached ruler. That
  `input` set the bid back.
- **Fix:** the panel is rebuilt after the gesture (`setTimeout`), and a
  detached ruler's `input` is ignored.
- **Not reproduced:** the original report was from Android Chrome, and this
  was not reproduced in Chrome, whether emulated, real CDP touch, or without
  site isolation. VERIFY on the phone.

**Chrome ignores a tap made right after a drag.** Under CDP touch, a tap
within about a second of a drag's release fires no `click` (this hit
Undercover, Rummy and Draw & Guess). It behaves like the tap that only stops
a fling. The suite waits 1.2 s after a drag before its next tap. VERIFY
whether a real phone does the same.
