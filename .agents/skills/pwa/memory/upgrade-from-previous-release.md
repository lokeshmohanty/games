# An installed app upgrades with the *previous* release's worker (2026-12-11)

Lokesh, 2026-12-11: "the installed app isn't working after this update" —
Android, Chrome, the installed app opened to a **blank white screen**. A
fresh visit to the live site was fine. Every check in test-pwa passed.

## Root cause

`prune()` (sw.js) deletes every cache that is not this worker's VERSION,
PINS, RUNTIME, or a pinned snapshot, and runs **after every navigation**.
The old worker is still in charge while the new one installs, so opening or
reloading the app during an install deleted the new snapshot half-built.
`cache.put` into a deleted cache does not fail (the Cache object is
orphaned), so the install "succeeded", skipWaiting'd, and the new worker
took over with **no snapshot at all**: online every file came from the
network (and a later deploy mixed in); offline or on a bad link a
navigation got sw.js's empty 504, which Chrome shows as a blank page.
Each later deploy could hollow again. Twelve deploys in two days
(2026-12-10/11) made the race near certain on a phone, where the ~790-file
install takes long enough to reopen the app in.

Evidence (scratch repro, b2bef18 → e109c09 → de100ac on one origin, a
persistent Chrome profile): the new cache had 8 or 14 entries instead of
~790; offline the start URL failed with ERR_HTTP_RESPONSE_CODE_FAILURE
(blank). Online a page from the hollow snapshot hit 404s on renamed
chunks: "The arcade was updated while this page was open."

## Fix

- The install pins its own snapshot (`./__pin/install-<VERSION>`), renewed
  every PIN_GRACE_MS/4. **Every** deployed prune keeps a pin younger than
  the grace, so it protects against old workers already on phones, not
  only future ones. Do not change the pin format or PIN_GRACE_MS semantics
  without keeping that true for the release before.
- The install then checks its cache still holds every SHELL entry under
  its name, and fails (retried on the next update check) if not. A
  refused install leaves the old, whole snapshot; a hollow one never
  activates.

## The standing check

test-pwa "an installed app upgrades from the release before": installs the
previous release's sw.js (`git show origin/main:sw.js`, or `origin/main^`
on main; `NEON_UPGRADE_FROM` overrides) filled with this build's list,
deploys this build over it with `assets/placeholder.svg` held 4 s (so the
install is still running), reloads mid-install, and asserts the new
snapshot is as large as the old and the app opens offline to its cards.
test.yml fetches two commits of main for it. In CI a missing previous
release fails rather than skips. The offline check alone does not catch
this (a hollow cache refilled while online still holds the portal); the
size check does.

**Why the old checks missed it:** they upgrade a worker to itself, and the
install finishes before the next navigation. Upgrade bugs live in the
interplay of *two* releases' code, at a time a phone makes slow.

If a phone is still broken after this fix deploys: its hollow worker is
still in charge until the fixed one installs whole. Opening the app once
online and waiting a minute is enough. Otherwise ask for
chrome://serviceworker-internals and chrome://inspect → Application →
Cache storage (entry counts per `arcade-*` cache).
