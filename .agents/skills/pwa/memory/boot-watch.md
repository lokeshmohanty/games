# The boot watch: recover instead of a blank screen (2026-12-11)

Lokesh approved, 2026-12-11, after the blank installed app
([[upgrade-from-previous-release]]): if the app fails to start, show a plain
screen with RELOAD instead of white, heal once, and report it to our own
Worker (no third-party service). docs/spa.md "When the app does not start"
is the contract; docs/accounts.md "Error reports" the reporting side.

## Decisions

- **Inline in index.html's head**, not a lib/ file: the failures it is for
  are the app's code not arriving (a hollow snapshot's 404, a renamed
  chunk) or throwing; anything loaded beside the bundle can fail the same
  way. It paints nothing, so first paint is untouched (test-portal).
- **Failed** = a script/module under `app/` fails to load or throws while
  `booted()` has not run, or 8 s without a render. A bundle still
  downloading online gets up to 20 s (slow is not broken); a hidden page
  restarts the clock when shown.
- **Heal** = unregister every worker registration, delete `arcade-*`
  caches except `arcade-pyodide-*` (13 MB, unrelated), reload. Online only;
  at most once in 30 min (`localStorage neon.heal` timestamp; sessionStorage
  alone would not survive a closed tab). Offline never deletes: an offline
  phone's snapshot is everything it has.
- After the heal's reload the worker is gone, so that load comes from the
  network; lib/pwa.js registers a new worker once the app runs.
- A loopback page only reports to a loopback server, so the dozens of test
  suites that never set `neon.rs` cannot write to the deployed Worker.

## Traps met

- test-portal's first-paint step aborts `/app/*.js` on purpose: without
  `NeonArcade.bootWatch = false` it healed and reloaded under the sample.
- Playwright `context.unroute(fn)` needs the same function object as
  `route`; a fresh arrow leaves the route in place.
- Reading the screen's colours right after `emulateMedia` can catch the
  page mid-transition: poll until body and screen agree.
