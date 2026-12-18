# External Games

*Built 2026-12-10 (Lokesh: "Other games in iframe… also optimized for
mobile. List these at the bottom of All Games as 'External Games'").*

Other sites' multiplayer browser games, listed at the bottom of the portal's
All Games tab. They are not the arcade's games: no registry pin, no catalog
entry, no Worker games table, no records, no play counts, no New or Popular.
A search or a tag chip shows only the arcade's own games (the External Games
section hides with the others while one is on) — except `from:external`,
which lists exactly them.

Since 2026-12-11 (Lokesh) they can be **favourites** and they are a
**collection**:

- **☆ / ★** on each card (beside its link, at its top right, 44px) and in
  the player's pill stars the site as `ext:<id>` (lib/stats.js
  `favId.external`): it lands in My Games' ★ Favourites as its own card,
  opening the same way (the player, or a new tab for a `tab` site), and
  syncs with the account like any favourite (docs/accounts.md "Favourites
  and shortcuts"). My Games' **ADD A GAME** lists them under "On other
  sites", found by name, beside the arcade's games.
- **Community › Collections** has one more card, last (it has no plays):
  External Games — "7 games · on other sites" (the count from
  src/external.json), the sites' emoji for posters, a few names, ★
  (`collection:external`), and SEE ITS GAMES → All Games searched
  `from:external` (lib/game-filter.js: only External Games are from
  there, and no game is). No GitHub link and no plays: nobody counts plays
  on other sites. The 🔍 search finds it by a site's name or "other sites".

## Where it lives

| File | Role |
|---|---|
| `src/external.json` | The list: `id`, `title`, `url`, `mode` (`"frame"` or `"tab"`), `orientation` (`"landscape"` or `"any"`), `emoji`, a one-line `blurb`, an optional `note`; a framed site whose sign-in works only on its own site has `signin` (what it signs in with) and, if it also takes passkeys, `passkey: true` (below); a site a party can play together also has `join` and `joinUrl` (below). `NeonArcade.EXTERNAL` (src/main.tsx). |
| `scripts/check-external.mjs` | Checks the list (`just check-external`, part of `just test-static`). |
| `lib/portal.js` | The section (`SECTIONS`, id `external`, after All Games) and its cards (`extCard`): an emoji, the name, the domain, the blurb, the note, EXTERNAL SITE, and ☆ beside the link. No preview or poster of the site's art. Starred ones in My Games' favourites; `from:external` in the search. |
| `lib/collections.js` | Their card on Community › Collections (`extCard`). |
| `lib/my-games.js` | My Games' ADD A GAME: the sites, beside the games. |
| `src/views/External.tsx`, `src/views/external.css`, `lib/external.js` | The player, `./?page=external&id=<id>`. |
| `lib/party.js` | A party playing one together: the lobby link panel (below). |
| `scripts/test-external.mjs` | `just test-external` (CI shard 2). |

## Framed or a new tab, per site

Lokesh chose to frame every site that allows it, on every device ("frame
all, show all"), even the ones that are poor on a phone; those carry a
short note on their card. Tested in a real browser on 2026-12-10:

| Site | Mode | What was found |
|---|---|---|
| florr.io | frame | No `X-Frame-Options` or `frame-ancestors`; renders framed, no frame-busting. Landscape only on a phone. Sign in with Discord cannot work framed (2026-12-18, below); `signin: "Discord"`, `passkey: true`. |
| wormate.io | frame | Frames fine. Landscape only on a phone. |
| evoworld.io | frame | Frames fine. Landscape only on a phone. |
| deadshot.io | frame | Frames fine. A mouse-and-keyboard shooter; on a phone in landscape it shows a Google Play wall. Card note: best on a computer. |
| shellshock.io | frame | Frames fine. Sends iPhone browsers to a dead `/mobile/` page. Card note: best on a computer. |
| openfront.io | tab | Its CSP `frame-ancestors` allows only its own portals: it cannot be framed here. A link out (`target=_blank rel="noopener noreferrer"`). |
| skribbl.io | tab | Frames, but its Terms forbid showing it publicly in another page; Lokesh chose a link out. |

The sites show their own ads; the arcade does nothing about that.

## The player

`./?page=external&id=<id>` (a framed site only; an id not on the list, or a
`tab` site, says it is not here, with a way back).

- **The frame** fills the screen: the visual viewport's height (a phone's
  address bar comes and goes), clear of the notch and home bar
  (`viewport-fit=cover` on this view only, safe-area padding). The page
  under it never scrolls, and the arcade's own chrome is not drawn: no site
  nav, no BACK TO GAME pill. The viewport is not zoomable here, as on the party.
- **Sandbox**: `allow-scripts allow-same-origin allow-popups
  allow-popups-to-escape-sandbox allow-forms allow-pointer-lock`;
  `allow="fullscreen; autoplay; gamepad; clipboard-write"` (and the passkey
  leave for a `passkey` site, below). Not
  `allow-orientation-lock` or `allow-top-navigation`: nothing needed them.
- **The control pill** (top left): ← Arcade (All Games), ☆ (the site in
  My Games, `ext:<id>`; ★ once it is), ⛶ Full screen
  (the stage, then `screen.orientation.lock("landscape")` where the browser
  allows it; refusals are ignored; hidden where full screen is not
  available, as on an iPhone), UI: Fit / 1:1, and Open on site ↗. Every
  button 44px or more. On a touch screen it folds to its ☰ handle after 6 s.
- **UI: Fit** draws the site 960 px wide and scales it down to the screen
  (`transform: scale()`), so a desktop-shaped UI fits a phone. It is the
  default for the `landscape` sites on a screen narrower than 960 px, and
  the toggle shows only on such a screen. 1:1 is the site at the screen's
  own width.
- **Turn your phone sideways**: a `landscape` site held upright on a touch
  screen says so in a strip at the bottom, never blocking; OK puts it away.
  A site with a `note` shows the note there on a touch screen.
- **Offline**: nothing of these sites is precached. Offline, the player
  says the game needs the internet (no dead frame) and loads it when the
  browser comes back online.

## Signing in to a framed site

*Lokesh, 2026-12-18: florr.io's Discord sign-in did not work in the
installed app; he chose "Frame + sign-in link", and asked for the phone fit
when signed in.* Found in florr.io's client (2026-12-18): Sign in with
Discord is a whole-page redirect (PKCE: `cp6_oauth2_state`/`cp6_oauth2_pkce`
in localStorage, to `discord.com/api/oauth2/authorize`, back to
`https://florr.io/?oauth2=discord`, the token kept in localStorage). Framed,
the redirect lands on Discord, which refuses every frame
(`X-Frame-Options: DENY`, `frame-ancestors 'none'`); and a framed site's
storage is partitioned by the page around it, so a sign-in finished on
florr.io itself is never seen by the frame. This is the same in a browser
tab and in the installed app. The arcade cannot sign anyone in to florr.io:
its accounts are its own (no single sign-on from arcade accounts, and no
Discord sign-in on the arcade; Lokesh agreed 2026-12-18).

What the player does for a site with `signin`:

- **Sign in ↗** in the pill: the site on its own, in a new tab (an installed
  app: the browser), where its sign-in works and the site keeps it.
- The strip at the bottom says so once (after the sideways word on a phone
  held upright), with SIGN IN ↗ and OK; either puts it away for good on
  this device (`neon.ext.signin`, the ids).
- **`passkey: true`**: the frame also gets `publickey-credentials-get;
  publickey-credentials-create` (no allowlist: the site's own origin only).
  florr.io's page sends no Permissions-Policy (checked 2026-12-18), so its
  Sign in with Passkey can run in the frame. The way to play signed in with
  UI: Fit and full screen: sign in with Discord once on florr.io itself, add
  a passkey there (its account menu), then Sign in with Passkey in the
  arcade; the frame's own storage keeps the sign-in from then on.
  Checked 2026-12-18 on Lokesh's Android phone (OnePlus, Chrome, the
  installed app, the live site): Sign in with Passkey in the frame brings up
  the phone's passkey sheet for florr.io. Served over plain http (a local
  build) it is refused instead: "WebAuthn is not supported on sites with TLS
  certificate errors". The rest of the walk (a real passkey, then a reload
  still signed in) is Lokesh's own account.

## Playing one together in a party

*Lokesh, 2026-12-10.* A site whose entry declares lobby links can be picked
in a party like a game (today OpenFront):

```json
"join": "^https://openfront\\.io/#join=[A-Za-z0-9_-]{1,64}$",
"joinUrl": "https://openfront.io/#join={id}"
```

- The party's game list has it under **On other sites**. The host's pick
  shows a panel instead of the pre-game page: OPEN OPENFRONT ↗ to make a
  lobby there, and a field "Paste the OpenFront invite link" (OpenFront's
  "Copy invite link" gives `https://openfront.io/#join=<lobby>`; a bare
  lobby id is accepted and built into that address). SHARE LINK puts it on
  the host's own record (`external`: `{ id, link }`, net.js `setMeta`); a
  new one (UPDATE LINK) replaces it for everyone.
- Every member then sees **JOIN <HOST>'S LOBBY ↗**: exactly that link, in a
  new tab (for a framed site, the arcade's player at `&join=<link>`, which
  checks it again). BACK TO GAMES (the host's) returns everyone to the
  party's game list.
- **Strict**: only a link the site's `join` pattern takes, on the site's own
  https host, is ever sent or opened (`NeonArcade.joinLink`); the host is
  told when a paste is refused, and a guest checks what arrives again, so a
  forged record shows no button. `check-external` holds every `join` to
  `^https://<its own host>/…$`.
- No seats, bots, same-device people, options (the turn timer), records or
  START: the game is played on the other site.
- The panel is the host's: when the crown passes, the new host has none up,
  and everyone is back at the game list.

## Adding a site

1. Test it in a real browser first: does it send `X-Frame-Options` or a CSP
   `frame-ancestors` that excludes us? Does it bust out of a frame? Do its
   Terms allow being shown in another page? How does it behave on a phone,
   upright and sideways? Record what you found in the table above, with the date.
2. Add an entry to `src/external.json`: `"frame"` only when all of the above
   allow it, else `"tab"`; `"landscape"` for a site that only works
   sideways on a phone; a `note` (60 characters at most) for anything a
   player should know before tapping. `join` / `joinUrl` only for a site
   whose lobbies are joined by a link.
3. `just check-external`, then `just build` and `just test-external`. The
   test stubs every listed domain (`page.route`): it never loads a real site.
