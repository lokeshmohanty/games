---
name: leaving-and-presence
description: How leaving a party is confirmed and announced (lobby.js guardParty/leaveParty/presence) — Lokesh's decisions and the browser traps behind the back-button guard.
metadata:
  type: feedback
---

**Lokesh (2026-11-12):** "All actions leading to the host/guest leaving the party
need confirmation… Any host/guest leaving should alert all other party members."
Choices he made when asked:

- **Browser exits:** trap back/swipe-back with an in-page question, plus the
  native `beforeunload` prompt on tab close/reload while in a party. Going ahead
  with a close/reload is *not* a leave — the seat stays held (reload is how a
  seat is kept).
- **Confirm UI:** an in-page `<dialog>` (`NeonArcade.ask`), never `confirm()`.
  **Why:** `confirm()` freezes the page's JS, so a host's game loop and the
  mesh relaying stall for everyone while it is up.
- **Alerts:** non-blocking toasts plus roster state, never a blocking modal
  per leave.

How to apply: any new way off a page (link, button, navigation) must go through
`NeonArcade.leaveParty()` or carry `data-leaves`; any new roster callback in a
shell must feed `presence.sync/left`. A game page with only bots is never asked;
the party shell asks even a lone host (`askAlone`).

Traps found building it:

- Chrome **skips history entries pushed without a user gesture** when going
  back, so the guard entry is pushed on the first `pointerdown`/`keydown`, not
  on load.
- `popstate` also fires on **fragment navigation** (`#i=`/`#a=`/`#c=` links
  opened into the tab) — the guard must ignore those; the shells' `hashchange`
  handlers own them.
- `clearHash()` must keep `history.state` (it used to pass `null`), or it wipes
  the guard entry's marker.
- Playwright's `page.reload()`/`goto()` **bypass** `beforeunload`, so the reload
  tests are unaffected; to test the prompt itself use
  `page.close({ runBeforeUnload: true })` and expect a `beforeunload` dialog.
- `onPeerLeave` fires after the member is already out of the roster —
  `nameOf(id)` returns "Player". net.js now passes `{ name, reason }`.

Related: [[bots-as-members]], [[room-server]].

**Stalled turns (Lokesh, 2026-11-13):** a turn game whose player to move is
RECONNECTING shows a countdown banner, then **the host decides** (WAIT /
SKIP TURN / END GAME) after **30 s** — he chose this over a bot taking the
seat. `NeonArcade.turnWait` (games.js); test-worker 11. Test traps: a
member's team survives across games, so a closed guest still on team B takes
the next game's B seat; with the 3 s test wait, check every page's countdown
at once or it has already run out.

**Leaving the app (Lokesh, 2026-11-13):** wake lock while a game runs; a
hidden page publishes `away` (roster AWAY + turn banner, no toasts); host-
simulated games pause for all with "Paused — X left the app" and resume after
a 3-2-1 (`NeonArcade.hostPause`). Traps: games.js is loaded by the Node rules
tests — any top-level `document` use must be optional; a closed tab is hidden
before it is RECONNECTING, so the banner may say "switched away" first; the
roster under a running game is attached but not visible (Playwright waits
default to visible); `hostPause`'s draw must record the edge before starting
the countdown, which draws again (it recursed forever once).

**The host switching apps keeps the crown (Lokesh, 2027-01-02, "hold + give
back"):** "the host was being changed spuriously between party members even
when the host was online." A host's phone going to WhatsApp, a call or the lock
screen drops its links; with two people nobody vouches, so the ~5.5 s grace
moved the crown, and a higher term then beat the live host when it came back.
Now: a lost link to an `away` crown holder holds the crown up to
`AWAY_CROWN_HOLD_MS` (2 min, net.js `_confirmGone`; `awayCrownHoldMs` option
for tests), and a crown that moved by election from an `away` holder is handed back
(`_watchGiveBack`, the ordinary `transferHost`) once the old holder is present
and not away. **Why:** a phone switching apps is not a departure, and the
party should not change hands over it. Traps: only a crown won by election is
watched (`ousted`), never a MAKE HOST; a goodbye (`left`) is never undone; a holder that was not `away` (a healed
partition, test-plumbing S/R) is never handed the crown back; the
hold reads `away` from our own copy of the record, so a mark that never reached
a member is not held; a closed tab is AWAY first, so lobby.js takes `away` back on a
non-persisted `pagehide` (VERIFY on iOS Safari) to keep it from holding the crown. The hand-back waits while a game is set and is cancelled by the old
holder's leave or removal; lobby.js's `unloading` flag clears when the page is
visible again. Tests: test-plumbing "the host's phone switches apps".

**TAKE OVER after 30 s (Lokesh, 2027-01-02):** the 2-minute hold stays, but 30 s
after a held host's link was lost a guest sees TAKE OVER (party screen and the
host-pause card) and can end the hold on their own phone (`takeOver()`, ordinary
succession, `__v` with `ov` for room-server parties). **Why:** a host that is
really gone should not cost everyone two minutes, but nobody's phone should move
the crown on a blip. The crown taken is still handed back if the holder was away.
