# The shell is one page (Solid + Vite)

*Built 2026-11-15 on branch `platform-spa` (Phase 4 of the platform plan).
Lokesh chose pnpm.*

## Why

Until Phase 4 every view was its own HTML page. Moving between them
(portal → party → profile) reloaded the page, which dropped
the party's WebRTC connections. The framework re-measure of 2026-11-14
found that the shell's DOM-from-state code had grown to 35–40% of it (the
`webdev` skill's memory `solidjs-vs-vanilla`). And Phase 1 had found the
party page running 426 KB of unminified JavaScript, against a 300 KB
target.

Now there is one document. The views are Solid components, the shell's
libraries are bundled, minified and split, and the party lives outside the
router, so moving around the arcade never drops it.

## How the address names a view

GitHub Pages has no rewrites, and the hash already carries invites (`#i=`,
`#c=`, `#a=`). So views are named in the query, on index.html
(`src/router.ts`):

| Address | View |
|---|---|
| `./` | the portal, on the tab the router picks (below) |
| `./?page=games&tab=mine`, `./?page=games&tab=all` (with `&q=…`, a search; `&tags=party,cards`, the tag chips on; `&sort=az`, the grids' order; `&genre=<id>`, a genre's page) | the portal's tabs, My Games and All Games |
| `./?page=profile` (or `contribute`, `contributors`, `collections`, `changes`) | that view; its own query parameters ride along. `./?page=leaderboard` (gone 2026-11-25) is replaced by `./?page=leaderboards` (since 2026-12-11; the profile before), keeping a `group=`, as it is entered (`legacyAddress`); `leaderboard.html` does the same |
| `./?page=external&id=<id>` (and `&join=<link>`, a party's lobby) | another site's game, framed over the whole screen (docs/external-games.md) |
| `./?game=connect4`, `?mode`, `?fresh`, `?dev`, `?party`, or an invite or code hash (`./?party#i=…`) | the party |

These are the only addresses. The old pages (`party.html`,
`connect4.html`, …) were redirect stubs into them until
2026-11-15, when they were deleted (Lokesh's decision): every link in the
shell, the manifest's `start_url` (`./`) and shortcut (`./?party`), and the
dev kit's printed links use the addresses above. **Every `party.html` link
now 404s**, which Lokesh accepted on 2026-11-15. That covers:

- invites, codes and bookmarks made on an old page (`party.html#i=…`);
- invites, party codes and friend JOIN links made *after* the deploy by a
  phone still running the previous version, until it reloads — an installed
  app's first session after a deploy runs the old snapshot;
- an old installed app's "Party" shortcut;
- a dev kit downloaded before the deploy, which prints `party.html?dev=`
  links.

A phone whose service worker is older than the shell (2026-11-14's snapshot)
may show the old portal for a new invite once, until its worker updates.

### The portal's tabs

*Lokesh, 2026-11-15: "All favourites land under My Games".* The portal is
two tabs of the nav row: **My Games** (Recently played and ★ Favourites:
games, contributors, collections) and **All Games** (the search, Daily
Puzzles (2027-01-02), New Games, Popular Games with PLAY SOMETHING, and All Games; 2026-12-08). They were a Games tab's sub-tabs until
2026-11-26 (Lokesh: "keep them separate tabs"); the addresses did not
change. lib/portal.js draws only the sections of the tab showing.

- **The default.** `./` opens on My Games when this device has any
  favourite or any recently played game (localStorage `neon.favs`,
  `neon.recent`), else on All Games; a portal address with `?q=` and no
  tab opens on All Games. The rule is one function,
  `NeonArcade.homeTab()`, defined by an inline script in index.html's head:
  it runs before the first paint, and localStorage is synchronous, so the
  static first frame (below) already lights the right tab.
- **The address always names it.** `src/router.ts` `portalAddress` gives any
  portal address without a tab one (`page=games&tab=…`) as it is
  entered: on load and on Back (replaceState), and in `navigate()`. So a star
  never moves you to the other tab, a tab link is a history entry, and Back
  returns to the tab you left. The tabs link `./?page=games&tab=mine` /
  `tab=all`; `./` lands on whichever the rule picks.
- **The static first frame** (index.html `#app .boot`) draws the nav row as
  lib/nav.js will: the four tabs, the chosen one lit by `html[data-home]`
  (lib/styles.css), Leaderboards short (a trophy) on a narrow row by the
  same container query the drawn row uses, and ☰ at the right end; no
  sub-tab row on either. ☰ is always drawn and always last, so on a wide
  window the ⚙ and profile chip lib/nav.js adds appear to its left and
  nothing already painted moves (the alternative, drawing ⚙ and the chip
  statically, cannot know who is signed in or what folds without the
  script). Its height is therefore the drawn row's, and test-portal
  compares the two at 390x844 and 1280x800 (with the app's code blocked,
  then loaded): same tab boxes, ☰ in the same place, same lit tab, the
  title unmoved. **Change nav.js's tabs and that markup together.**
- **A genre's page** (2026-11-21) is the same view at
  `./?page=games&tab=all&genre=<id>`, reached by a category's SEE ALL (a
  link, so a history entry: Back returns to All Games). lib/portal.js draws
  only that section, as a grid, and the view's ← All Games link
  (`[data-genre-back]`); the router needs nothing new, since the address
  already names its tab.
- **PLAY SOMETHING** (Popular's heading; on My Games, Recently played's
  heading, else ★ Favourites', and the empty state) is the SINGLE PLAYER
  address, plus `start=pick` (the size of the game's remembered quick table
  at once, every other seat a bot, never shown: docs/index.md "The party
  API"), of a game from the five most played that one person can play now
  (bots, or one-device and playable alone), never a people-only or Python
  game. Picked at random once per visit and kept for the visit, even when
  late play counts reorder the pool; saved as the last pick (`neon.quick`)
  once it is on screen, and the next visit never offers it again. Being the
  card's own address, it plays offline after one visit (test-pwa).

Every same-origin link to the shell (`./` or `index.html`, with any query
and hash), including those in the shell's vanilla code, is caught by one
click handler and becomes an in-app navigation (`navigate()`,
`history.pushState`). party.js and net.js always leave a party word in the
address when they rewrite it, so Back and Forward find the party again.

## The party layer

`#party-layer` in index.html holds lib/party.js's screen and the game's
stage.
- **Mounting.** It is mounted once, the first time the address names the
  party (`NeonArcade.mountParty`), and never re-rendered.
- **Other views** only hide it. The room, the connections and the running
  game carry on, and a fixed **BACK TO GAME** (or **BACK TO PARTY**) pill
  returns to it.
- **Leaving.** In the shell, "← Games" moves to the portal, and the
  party screen's **LEAVE PARTY** is the way out (lib/lobby.js asks first,
  as before).
- **Back.** The guard entry is pushed only on the party view. Back from the
  party to an earlier view of the arcade keeps the party: src/router.ts
  counts the arcade's entries in `history.state.arcadeDepth`, and
  lib/lobby.js goes on silently when one lies behind. Only Back that would
  leave the arcade asks.
- **A new party while one is mounted** (START A PARTY, a card's PLAY,
  Recently played, JOIN WITH A CODE, an invite): `mountParty` runs once per
  page, so the router's guard (App) asks the leave question when the old
  party is live, then does a full load of the new address.
- **Share links** (invite, code, QR) are built on `./?party` with the
  query, minus `page=` (`NeonArcade.shareBase`), so a link made while the
  host looks at another view still opens the party.
- **A view's chunk gone after a deploy** (hashed names): the view's
  ErrorBoundary reloads once, or shows RELOAD when a party is live. The
  service worker pins every page it takes over, a first visit included, so
  this is rare.
- **Viewport.** It is fixed (no zoom) only while the party view shows.
- **One tap opens the table** (2026-12-06; it started the game at once from
  2026-11-21): a portal card, its SINGLE PLAYER and a Recently played chip
  are all `./?game=<id>&fresh=1&mode=bots` — the remembered table with no
  room server, so it works offline; START GAME plays it (PLAY SOMETHING:
  `start=pick`, bots only, at once). A reload of the table is the table.
  While a game plays alone the address adds `start=1` (or keeps `pick`), so
  a reload mid-game is a fresh bots game;
  once friends are wanted party.js drops `start` with `fresh` and `mode`
  (`syncAddress`).
- **PLAY WITH FRIENDS** is no fixed chrome: it is a button at the bottom of
  the end card and of the shell's start screens, and on the party screen
  pulled up over a game (PARTY), so the game's frame keeps the whole
  screen. It ends the bots game and shows the party lobby for that game.
- **SINGLE PLAYER's quick table** (2026-11-17) is part of this screen, not
  a view of its own: Players − n + and the seats before START GAME, with no
  room server. It shows from CHANGE PLAYERS (the end card, or the party
  screen over a game) and from `./?game=<id>&fresh=1&mode=bots` without
  `start`; the lobby for a game sets its seats with ADD BOT and REMOVE BOT. The design is
  docs/index.md "The party API".
- **A game's description** is on its own screens, not its portal card
  (2026-12-07): under the game's name on the table, the friends lobby for
  it and a one-device game's START (party.js `showAbout`), three lines and
  then MORE. The card keeps the name, the preview, the players and its
  tags; the portal's search still reads the description.
- **The portal's filter is in its address** (2026-12-08): `q`, `tags` and
  `sort`, written in place by lib/portal.js (`writeFilter`, replaceState:
  no history entry per keystroke or chip), so Back to the page, a reload
  and a shared link find the same filter; `show` reads them again when the
  router brings the address back. The party screen's game list keeps its
  own (not in the address: the party's address is the party's), the sort on
  the device (`neon.party.sort`).
- **A first visit's name** (`src/NamePrompt.tsx`) is an in-page dialog on
  document.body, opened by the portal's view once per device, like JOIN
  WITH A CODE's (`src/JoinCode.tsx`). docs/index.md "First visit: a name".

## The build

`pnpm build` (`just build`) runs three steps:

1. `tsc --noEmit`: the views are TypeScript.
2. `vite build`: index.html → `dist/index.html` + `dist/app/*`.
   `src/main.tsx` imports the shell's libraries (`lib/*.js`, still
   framework-free, still on `window.NeonArcade`) in the order the old pages
   loaded them, and each view is its own chunk. `lib/theme.js`,
   `theme.css` and `styles.css` stay raw files (`vite-ignore`): they paint
   the saved theme before anything else, and the game frames inline the
   same files. The community catalog is generated at deploy, so it is
   loaded at run time.
3. `scripts/assemble.mjs`:
   - It copies what is served as-is beside the build: lib/ (for the
     frames and the lazily loaded scripts), the frame runtimes in sdk/ (not
     its examples, adapters or bindings), games/, assets/, registry/,
     community/, the manifest, and CONTRIBUTING.md. It also publishes the
     dev kit's transition copy at `sdk/v1/dev-server.mjs` (until 2027-02-15,
     docs/platform.md).
   - It prebuilds every registered game's frame into `frames/<id>.html`
     (`scripts/prebuild-frames.mjs`: lib/bridge.js's own
     `buildFrameTemplate`, run in headless Chrome over dist/; docs/sdk-v2.md).
     So the build needs Playwright (found by `scripts/playwright.mjs`, as
     every browser script does) and a Chrome (`CHROME=`, a system one, or a
     GitHub runner's `/usr/bin/google-chrome`); without them it warns and the
     shell builds frames at tap time, and with `CI` set it fails instead.
     About 1.5 s for 17 games.
   - It writes `dist/sw.js` from `sw.js`. The precache list is the
     template's own entries (icons, fonts) plus everything derived: every
     built chunk, page, lib/ script and stylesheet, frame runtime, prebuilt
     frame, preview poster (`assets/*.webp`), and every file a game folder ships (RULES.md,
     a wasm module, images; not preview gifs or videos). So every game in
     the catalog plays offline in single player after one online visit, and
     `scripts/test-pwa.mjs` opens each from the portal with the network cut
     and plays it. The one exception is a Python game: Pyodide (~13 MB) is
     cached on first use, in a cache of its own that deploys do not prune
     (`RUNTIME`, named by a hash of `sdk/pyodide/`'s path, file names and
     bytes, so moving the folder renames the cache and the old one is
     pruned; it was `sdk/v1/pyodide/` until 2026-11-15), so a Python game
     needs one online play first; offline before that, the shell says so.
   - VERSION is a hash of exactly those bytes, with the community files.
     A deploy is therefore a new VERSION exactly when the offline copy
     changed, and a forgotten file is no longer possible. This replaces
     `sw-version.mjs` and `check-precache`.
   - **An installed app meets the next deploy with the previous release's
     worker**, not this one. The install holds a pin on its own snapshot
     while it fills it, because the worker in charge prunes every unpinned
     snapshot on each navigation: before 2026-12-11 opening the app during
     an install deleted the new snapshot half-built, and the installed app
     took over with none (blank offline). test-pwa "an installed app
     upgrades from the release before" installs origin/main's `sw.js` (on
     main, the commit before), deploys this build over it mid-install, and
     asserts the new snapshot is whole and opens offline.
   - **A refresh online is always the live deploy (2026-12-18).** The
     build writes `dist/version.json` (`{ version }`, not precached) beside
     `dist/sw.js`. Each navigation first asks it (`no-store`, 3 s limit,
     sw.js `LIVE_CHECK_MS`): the same VERSION opens the snapshot; another
     one means a newer deploy is out while this worker is still behind
     (its ~850-file successor downloading), so the page and everything it
     loads later come from the network, pinned `net:<live>`, never stored
     under the old snapshot, and the new worker is asked to install at
     once. No answer (offline, too slow) opens the snapshot as before.
     Lokesh, 2026-12-13: "I don't ever want the app to be outdated"; seen
     again on his phone 2026-12-18 (several online refreshes of the old
     app). test-pwa "a refresh is always the live deploy".

Sizes:

| What | Before | Now |
|---|---|---|
| The shell's code on the party path | 426 KB decoded, unminified, in ~17 files | about 139 KB, 48 KB gzipped, in one bundle |

**Deploy.** deploy.yml runs every suite (test.yml, in parallel shards:
docs/development.md). test.yml's build job fetches the community games, runs
`pnpm install --frozen-lockfile` and `pnpm build`, and keeps `dist/` as the
`site` artifact: the shards test it and the deploy uploads it as it is. platform-check
and submission build the same way before validate-game. Playwright is a
pinned dev dependency (driver only; CI uses the runner's Chrome).

**Local.** `just run` is Vite's dev server on 127.0.0.1:8000. `just test`
builds first, and the browser suites serve `dist/` (scripts/serve.mjs).
`NEON_SERVE_SRC=1` serves the repo instead, and `NEON_DIST=dist-x` builds
and serves another folder, for parallel runs.

## When the app does not start

*Lokesh, 2026-12-11: a fallback screen instead of white, a one-time
self-heal, and a report.* index.html's first script (inline: it must run
when the app's own code never arrives) watches the start. src/main.tsx
calls `NeonArcade.booted()` right after the first render. Before that:

- the bundle (or a module it imports) **will not load** — a script's
  `error` event, e.g. a 404 from a hollow snapshot — or **throws as it
  runs** (an `error` from a file under `app/`): failed at once;
- or nothing rendered **8 s** after the head ran. While the bundle is
  still downloading online the watch waits up to 20 s (a slow link is not
  a failure), and a hidden page's clock starts again when it is shown.

A failed start puts `.boot-fail` (lib/styles.css: the whole screen, the
theme's tokens) over the page: "Something went wrong loading the
arcade." and RELOAD. **Online**, and if this device has not healed in the
last 30 minutes (localStorage `neon.heal`), it first heals: the report
goes (a beacon), every service worker registration is unregistered, the
`arcade-*` caches are deleted (not `arcade-pyodide-*`), and the page
reloads from the network — "Fixing it…" meanwhile. A second failure
within the 30 minutes shows RELOAD and stops: it can never loop. RELOAD
(and App.tsx's chunk-failure RELOAD) is `NeonArcade.recover()`, the same
heal, by hand. **Offline** nothing is deleted — the snapshot is all there
is — and the screen only shows if the start really failed. A start after a
heal reports "started after a self-heal". Every incident is reported
(docs/accounts.md "Error reports").

Tests that hold the app's code back on purpose (test-portal's first
paint) set `NeonArcade.bootWatch = false` in an init script. test-pwa
"when the app does not start" covers a bundle that 404s (from an
installed app's snapshot), one that throws, one that never renders, and
the normal offline start being left alone.

## Writing a view

A view is `src/views/<Name>.tsx` (a Solid component, root `.view-<name>`) and
`src/views/<name>.css`. Converted 2026-11-15: portal, leaderboard, profile,
contribute, contributors; collections is new (no old page: the nav links
`./?page=collections`).
- **Its library keeps the logic.** The page's library stays vanilla and
  exposes `mount(root) → cleanup`; the view calls it in `onMount` and
  `onCleanup`. A view mounts many times now, so every listener, observer
  and late answer is undone or ignored after cleanup.
- **Scope the CSS with `:where(.view-<name>)`** (portal and contribute do;
  profile, leaderboard and contributors use a plain `.view-<name>` prefix,
  which works for them). `:where()` adds no specificity, so the old rules
  weigh against lib/styles.css exactly as they did on their own page. A plain `.view-x a` prefix outranked
  `.neon-btn--accent` and turned button text the colour of its background.
- **The site nav** is lib/nav.js, drawn into `nav[data-nav]` in `onMount`.
  It is one row on phone and desktop: at the left the tabs My Games · All
  Games · Community · Leaderboards (the portal sets `data-page="mine|all"`;
  My Games and All Games were a Games tab's sub-tabs until 2026-11-26;
  Leaderboards, 2026-12-11, is your groups' boards — `./?page=leaderboards`,
  lib/leaderboards.js — and shows as a trophy on a narrow row, its name kept
  for screen readers, by a container query in em). At the right: ⚙
  Settings (the theme, sound and vibration) and the profile chip (avatar
  and name, or Sign in), then ☰, which always holds Add your game,
  Feedback & Suggestions (`./?page=feedback`, lib/feedback-page.js) and the
  source on GitHub. **Priority+** (2026-12-11): lib/nav.js `fit` measures
  the row (a ResizeObserver on the row and each tab, no breakpoints) and,
  while the tabs do not fit beside them, folds ⚙ and then the chip into ☰,
  where they show as entries; so a phone (390 wide) has everything in ☰ as
  before, and 1280 has both out. The friend-request count rides with the
  chip: on it, or on ☰ and the chip's entry once it is folded. Only Community has sub-tabs,
  Collections · Contributors, opening on Collections; that row sits under
  the tab row, every sub-tab 44px tall, and the portal has none. The three
  tabs tighten on a narrow row or a large text size (lib/styles.css, a
  container query in em) and stay whole down to 300px at 100% text; past
  that the strip scrolls, a fade marking the side that hides a tab and the
  lit tab centred (lib/nav.js `edges`, `reveal`). Each tab is a link in a
  `role="listitem"` span, so it is still announced as a link. The row's height is reserved
  in CSS, and on the portal the static first frame draws it, so nothing
  jumps when it's drawn. This replaced a bar of buttons above the tabs that
  crowded a phone (2026-11-15).
- **Room for the pill:** a live party's BACK TO GAME pill gets room at the
  bottom from one rule in lib/styles.css. The party's own top band
  (`.top-band`: ← Games, ?, feedback, favourite, PARTY) hides on every
  other view.
- **Query parameters** ride alongside `page=` (`?page=profile&u=…`). A view
  that rewrites them uses `history.replaceState`, keeping `page`.

## What stays framework-free, and why

- **The games** stay framework-free in their sandboxed frames: the SDK is a
  message protocol (docs/sdk-v2.md), not a JavaScript API.
- **The shell's libraries** stay vanilla modules: lib/net.js, room-join,
  party, lobby, bridge, sdk-host, sdk-managed, secrets, rounds, qr,
  qr-decode, stats, account, catalog, theme.
- **The party and lobby screens** (lib/party.js and lib/lobby.js, about
  2,000 lines, the most heavily tested UI here) are still vanilla, mounted
  into the persistent layer. Converting them is the last step of the
  Solid migration, left for after this phase lands.
