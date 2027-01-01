// sw.js — the service worker that makes the arcade installable and playable
// offline.
//
// It lives at the repo root so its scope covers the whole site. This file is
// the template: scripts/assemble.mjs writes dist/sw.js from it, with the
// precache list and VERSION filled in. Registered by lib/pwa.js, which does
// nothing without a secure context.
//
// ## Why a snapshot (2026-11-14; was network-first since 2026-08-15)
//
// The pages here are a set of files that have to agree with each other —
// `party.js` calls into `net.js`, games register against `games.js` — so
// serving one file from an old deploy beside another from a new one breaks the
// app silently. Network-first prevented that by always asking the network, at
// the price of a round trip per file and a 3 s wait for any file on a bad link
// (docs/perf.md).
//
// Code is now served from **the precached snapshot of its VERSION**: written in
// one go at install, read as-is afterwards, never refreshed file by file (a
// per-file background refresh is exactly what would mix two deploys). So a
// page opens from the phone's own storage, and is always one coherent deploy.
// What is not in the snapshot comes from the network and is kept.
//
// What makes a deploy arrive: VERSION is a hash of every precached file
// (scripts/assemble.mjs, at build time, with the community games). A new deploy therefore means a new sw.js, which
// the browser finds on its own update check and installs beside the old
// snapshot — all of it, or not at all. The next page load is the new deploy,
// whole; a page already open stays on the snapshot it was loaded from until it
// closes ("a page keeps its deploy", below).
//
// ## A refresh is always the live deploy (2026-12-13)
//
// Waiting for that install is what kept an installed app outdated: the new
// snapshot is ~850 files, downloaded in the background, and until it was
// whole every refresh was the old app ("even refreshing doesn't update the
// app", Lokesh). So each navigation first asks the server which deploy is
// live (version.json, written beside dist/sw.js by scripts/assemble.mjs,
// never cached), with a LIVE_CHECK_MS limit:
//
//   - the same VERSION: this snapshot, as before;
//   - another VERSION: a newer deploy is out and this worker is behind, so
//     this page is served whole from the network, pinned `net:<live>`, and
//     the new worker is asked to install meanwhile ("net: pages", below);
//   - no answer in time (offline, a captive portal, a bad link): this
//     snapshot, exactly as before.
//
// Still one coherent deploy per page: a page is either a snapshot's or the
// network's, never some of each.
//
// Assets (icons, fonts, posters, a community game's gif) are cache-first, and are not
// re-downloaded behind each hit: they change with a deploy, so with VERSION.
//
// On a loopback address (`just run`) code stays network-first, so an edited
// file shows on reload without rehashing anything. The tests that exercise the
// real strategy register with `?snapshot` (lib/pwa.js reads localStorage
// "neon.sw" = "snapshot").

// A hash of SHELL's files and this one — written by scripts/assemble.mjs,
// never by hand.
const VERSION = "arcade-dev"; // dist/sw.js: a hash of what it precaches (scripts/assemble.mjs)
// The Python runtime's own cache (isAsset): named by a hash of sdk/pyodide/,
// so it outlives deploys that leave Pyodide alone and goes when it changes.
const RUNTIME = "arcade-pyodide-dev"; // dist/sw.js: scripts/assemble.mjs
// Network-first for code, for development (see above).
const DEV = ["localhost", "127.0.0.1", "[::1]"].includes(self.location.hostname) && !new URL(self.location.href).searchParams.has("snapshot");

// The shell: everything needed to open any page and start a game with no
// network at all. Preview videos and an outside repo's preview gif are
// deliberately absent: not a thing to pull down on mobile data before anybody
// has asked for them. The ~5 KB posters are in (scripts/assemble.mjs).
const SHELL = [
	// What scripts/assemble.mjs cannot derive. It adds, at build time, every
	// built chunk (app/), page, lib/ script and stylesheet, game file and frame
	// runtime, then writes the result into dist/sw.js with its VERSION.
	"./",
	"./CONTRIBUTING.md",
	"./manifest.webmanifest",
	"./assets/icon.svg",
	// The three faces (lib/theme.css): ~150 KB, worth it for an offline app
	// that would otherwise fall back to system fonts with no network.
	"./assets/fonts/space-grotesk.woff2",
	"./assets/fonts/nunito.woff2",
	"./assets/fonts/nunito-italic.woff2",
	"./assets/fonts/cascadia-code.woff2",
	// Stands in for a preview that will not load (a card with no poster).
	"./assets/placeholder.svg",
	"./assets/icon-192.png",
	"./assets/icon-512.png",
	"./assets/icon-maskable-512.png",
	"./assets/apple-touch-icon.png",
];

// Outside repos' games (registry/), fetched at deploy with their file list.
// Absent in a checkout that has not run `just community`: the shell alone.
try {
	importScripts("./community/precache.js");
} catch {
	self.COMMUNITY_SHELL = [];
}
SHELL.push(...(self.COMMUNITY_SHELL ?? []));


// Development only (DEV): how long to wait for the network before falling back
// to the cached copy.
const NETWORK_TIMEOUT_MS = 3000;

// How long a navigation waits for version.json before it opens this snapshot
// anyway. The check is one tiny request per page load (navigations only, not
// per file), answered in well under a second on any working link; a link that
// cannot answer in 3 s could not have loaded the app from the network either,
// and the snapshot is what it should get. The price: on such a link (a
// captive portal, one bar of signal) opening the app waits up to this long
// before the snapshot shows. Offline costs nothing: the fetch fails at once.
const LIVE_CHECK_MS = 3000;

self.addEventListener("install", (event) => {
	event.waitUntil(
		(async () => {
			// The worker still in charge prunes on every navigation and keeps
			// only pinned snapshots (prune, below). Unpinned, this cache was
			// deleted half-built when the app was opened or reloaded while it
			// filled, and the install went on into the deleted cache: this
			// worker took over with no snapshot at all, the network its only
			// source — an installed app that opened to a blank page offline
			// (2026-12-11). So the install holds a pin on its own snapshot,
			// renewed well inside PIN_GRACE_MS: a pin every deployed worker's
			// prune already keeps, the older releases' too.
			const holding = `install-${VERSION}`;
			await pin(holding);
			const hold = setInterval(() => pin(holding), PIN_GRACE_MS / 4);
			const cache = await caches.open(VERSION);
			// All or nothing: a snapshot missing files must never activate — it
			// would replace a whole one, leave holes offline, and refill them
			// from whatever the network hands back. A failed install keeps the
			// old worker, and the browser tries again on its next update check.
			// (A file listed but absent fails scripts/assemble.mjs, so a 404
			// here is a network problem, not a stale list.)
			//
			// `no-cache`, not `reload`: the browser revalidates what its HTTP cache
			// holds (ETag / Last-Modified), so the files the first page just loaded
			// cost a 304 rather than their whole bodies again. Still fresh from the
			// server: a 304 is the server's word that the copy is current.
			//
			// fetch + put rather than cache.add: the same request, but through the
			// worker's own fetch, which test-pwa can intercept to fake a deploy.
			try {
				await Promise.all(
					SHELL.map(async (url) => {
						const res = await fetch(new Request(url, { cache: "no-cache" }));
						if (!res.ok) throw new Error(`${url}: ${res.status}`);
						await cache.put(url, res);
					}),
				);
				// …and still there, whole, under its name: a cache deleted
				// meanwhile takes every put above without a word.
				const have = new Set((await (await caches.open(VERSION)).keys()).map((r) => r.url));
				const lost = SHELL.filter((url) => !have.has(new URL(url, self.location.href).href));
				if (lost.length) throw new Error(`the snapshot lost ${lost.length} of ${SHELL.length} files while installing`);
			} catch (err) {
				await caches.delete(VERSION);
				// Said to the open pages, which report it (lib/errors.js).
				await tell({ t: "neon-sw-error", message: String(err?.message ?? err) });
				throw err;
			} finally {
				// The pin itself goes with the other stale pins (prune).
				clearInterval(hold);
			}
			// Take over as soon as this version is ready. Pages already open stay
			// on the snapshot they were loaded from (pinned, below), so taking
			// over mixes nothing.
			await self.skipWaiting();
		})(),
	);
});

self.addEventListener("activate", (event) => {
	event.waitUntil(
		(async () => {
			await prune();
			// The pages this worker is about to claim that no worker pinned —
			// a first visit, which loaded from the network, i.e. this deploy —
			// are this snapshot's from now on. Unpinned, the next deploy pruned
			// the snapshot their lazy chunks come from (review, 2026-11-15).
			const pins = await caches.open(PINS);
			for (const c of await self.clients.matchAll({ type: "window", includeUncontrolled: true })) {
				if (!(await pins.match(pinKey(c.id)))) await pin(c.id);
			}
			await self.clients.claim();
		})(),
	);
});

/** A message to every open arcade page. */
async function tell(msg) {
	try {
		for (const c of await self.clients.matchAll({ type: "window", includeUncontrolled: true })) c.postMessage(msg);
	} catch {}
}

// A page asks which snapshot this is, for an error report (index.html).
self.addEventListener("message", (event) => {
	if (event.data?.t === "neon-sw-version") event.ports?.[0]?.postMessage({ version: VERSION });
});

// ------------------------------------------------- a page keeps its deploy
//
// A page loaded from one snapshot keeps reading that snapshot until it
// closes, even after a newer worker takes over: the files it fetches later —
// qr-decode.js on a first scan (lib/load.js), a game frame's files
// (lib/bridge.js) — must agree with the files it already runs. Each
// navigation records which VERSION served it; the record lives in a cache of
// its own, because a worker's memory does not survive it being stopped.

const PINS = "arcade-pins";
// How long a fresh pin outlives a page not yet among the clients. Pruned early,
// a page would only read the current snapshot for what it loads later.
const PIN_GRACE_MS = 10_000;
const pinKey = (clientId) => `./__pin/${clientId}`;

async function pin(clientId, version = VERSION) {
	if (!clientId) return;
	try {
		await (await caches.open(PINS)).put(pinKey(clientId), new Response(`${version} ${Date.now()}`));
	} catch {}
}

/** What a page was loaded from: a VERSION, `net:<VERSION>`, or null (unpinned). */
async function pinOf(clientId) {
	if (!clientId) return null;
	try {
		const hit = await (await caches.open(PINS)).match(pinKey(clientId));
		return (hit && (await hit.text()).split(" ")[0]) || null;
	} catch {
		return null;
	}
}

/** A snapshot by name, without creating it (caches.open would). */
const inSnapshot = (name, request) => caches.match(request, { cacheName: name });

/**
 * Drop every snapshot no open page was loaded from, and the pins of pages that
 * have gone. Run when this worker activates and after each navigation. A pin
 * younger than PIN_GRACE_MS is kept whether or not its page shows up yet: the
 * page a navigation is loading is not among the clients until it commits.
 */
async function prune() {
	const open = new Set((await self.clients.matchAll({ includeUncontrolled: true })).map((c) => c.id));
	const pins = await caches.open(PINS);
	const keep = new Set([VERSION, PINS, RUNTIME]);
	for (const req of await pins.keys()) {
		const id = new URL(req.url).pathname.split("/__pin/")[1];
		const [version, at] = (await (await pins.match(req)).text()).split(" ");
		// A net: page keeps its live deploy's snapshot (being installed, or
		// installed by now): what it falls back on offline. Never the
		// snapshot this worker served before, which it does not run.
		if (open.has(id) || Date.now() - Number(at) < PIN_GRACE_MS) keep.add(version.replace(/^net:/, ""));
		else await pins.delete(req);
	}
	await Promise.all((await caches.keys()).filter((n) => !keep.has(n)).map((n) => caches.delete(n)));
}

/**
 * Assets are big and stable; code is small and must agree with its siblings.
 *
 * The Python runtime (sdk/pyodide/: ~13 MB for a Python game's core, more
 * for a web app's server, lib/py-server.js) is not in the precache: few
 * players open a Python game, and 13 MB is not a thing to pull down on mobile
 * data at install for everybody. It is cached the first time it is used —
 * a Python game picked online (lib/sdk-host.js prefetchWasm) — in a cache of
 * its own (RUNTIME), which a deploy does not prune: a Python game played once
 * online then plays offline for good. Offline before that, lib/sdk-host.js
 * says so (docs/sdk-v2.md, "Python").
 */
function isAsset(url) {
	return /\/assets\/|\/sdk\/pyodide\/|\.(?:png|jpg|jpeg|gif|svg|webp|ico|woff2?)$/i.test(url.pathname);
}
const isRuntime = (url) => /\/sdk\/pyodide\//.test(new URL(url).pathname);

/** Put a copy in the cache, ignoring the failures that are none of our business. */
async function store(request, response) {
	if (!response || !response.ok || response.type === "opaque") return response;
	try {
		const cache = await caches.open(isRuntime(request.url) ? RUNTIME : VERSION);
		await cache.put(request, response.clone());
	} catch {
		// Quota, or a response that cannot be cached. Not worth failing a page over.
	}
	return response;
}

/**
 * Cache first; the network only for what is not cached, which is then kept.
 * No refresh behind a hit: every portal visit used to download every preview
 * again. A changed asset arrives with the next VERSION's cache.
 */
async function cacheFirst(request) {
	const hit = await caches.match(request, { ignoreSearch: false });
	if (hit) return hit;
	const res = await fetch(request)
		.then((r) => store(request, r))
		.catch(() => null);
	if (res) return res;
	return new Response("", { status: 504, statusText: "Offline and not cached" });
}

/**
 * Which deploy is live: version.json's VERSION, or null when the server does
 * not say within LIVE_CHECK_MS (offline, a captive portal's page, a bad link).
 * `no-store`: neither the browser's HTTP cache nor this worker may answer for
 * the server. (The worker's own fetch does not pass through its fetch event.)
 */
async function liveVersion() {
	const abort = new AbortController();
	const timer = setTimeout(() => abort.abort(), LIVE_CHECK_MS);
	try {
		const res = await fetch(new URL("version.json", self.registration.scope), { cache: "no-store", credentials: "same-origin", signal: abort.signal });
		if (!res.ok) return null;
		const { version } = await res.json();
		return typeof version === "string" && /^arcade-/.test(version) ? version : null;
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Code, from this VERSION's snapshot. Not in it (a file outside SHELL): the
 * network, kept for offline. A navigation with a query (./?game=…) is the
 * precached page — the query only steers its script.
 *
 * A navigation asks first whether this VERSION is still the live deploy
 * ("A refresh is always the live deploy", above); when it is not, the page is
 * the network's (netPage).
 */
async function snapshot(request, event) {
	const navigating = request.mode === "navigate";
	if (navigating) {
		const live = await liveVersion();
		if (live && live !== VERSION) {
			const res = await netPage(request, event, live);
			if (res) return res;
		}
		// This page is this VERSION's from now on; older snapshots may go.
		event.waitUntil(pin(event.resultingClientId).then(prune).catch(() => {}));
	} else {
		const pinned = await pinOf(event.clientId);
		if (pinned?.startsWith("net:")) return netFile(request, pinned.slice(4));
		if (pinned && pinned !== VERSION) {
			const old = await inSnapshot(pinned, request);
			if (old) return old;
		}
	}
	const cache = await caches.open(VERSION);
	const hit = (await cache.match(request)) ?? (navigating ? await cache.match(request, { ignoreSearch: true }) : null);
	if (hit) return hit;
	// Not in the snapshot. `no-cache`: an HTTP-cached copy from an older deploy
	// must not be kept under this VERSION. (A navigation's mode forbids
	// re-making the request; pages are all in SHELL anyway.)
	const res = await fetch(navigating ? request : new Request(request, { cache: "no-cache" }))
		.then((r) => store(request, r))
		.catch(() => null);
	if (res) return res;
	if (request.mode === "navigate") {
		const portal = await cache.match("./index.html");
		if (portal) return portal;
	}
	return new Response("", { status: 504, statusText: "Offline" });
}

// ------------------------------------------------- net: pages
//
// A page opened while a newer deploy is live and this worker is still behind
// (its successor installing in the background, ~850 files) is served from
// the network, whole: the page itself, and everything it loads later — its
// chunks, lib/, a game frame (lib/bridge.js fetches frames/<id>.html and the
// runtime from the page, then inlines them into a sandboxed srcdoc frame,
// whose own requests do not reach this worker), qr-decode.js on a first scan
// (lib/load.js). Its pin is `net:<live VERSION>`, so the later files follow
// the page, not this worker's snapshot. Nothing fetched for it is stored:
// this worker's cache is the old deploy's, and the live deploy's snapshot is
// the new worker's to fill. A newer worker that takes over meanwhile serves
// the page's files from that very snapshot (same deploy, works offline).

/**
 * The page itself from the network, or null to open the snapshot instead
 * (no answer, or a server error). `no-cache`: an HTTP-cached copy may be the
 * old deploy's. A navigate-mode Request cannot be re-made with another cache
 * mode, so it is built from the URL; `redirect: "manual"` hands a redirect
 * back to the browser, which follows it as a new navigation (a followed one
 * would be refused as the answer to a navigation).
 */
async function netPage(request, event, live) {
	let res = null;
	try {
		res = await fetch(request.url, { cache: "no-cache", credentials: "same-origin", redirect: "manual" });
	} catch {}
	if (!res || (!res.ok && res.type !== "opaqueredirect")) return null;
	// Before the page has the answer, so its first request already finds it.
	await pin(event.resultingClientId, `net:${live}`);
	// The new worker: install now, not on the browser's next check.
	event.waitUntil(
		self.registration
			.update()
			.catch(() => {})
			.then(prune)
			.catch(() => {}),
	);
	return res;
}

/**
 * A later file of a net: page: from the live deploy's snapshot when one of
 * its workers has it (the same deploy; offline too), else the network
 * (`no-cache`, not stored). With neither — the network gone mid-page and the
 * live snapshot not yet there — the file from this worker's snapshot, the
 * older deploy's, as a last resort: for this one request, never stored, so
 * nothing outlives the page. A 504 would fail the load for certain (a game
 * that will not open, a scan that never starts); an older copy of a lib/
 * file or a game frame usually still works, and a content-hashed app/ chunk
 * of the new deploy is not in the old snapshot at all, so it fails either way.
 */
async function netFile(request, live) {
	const same = await inSnapshot(live, request);
	if (same) return same;
	const res = await fetch(new Request(request, { cache: "no-cache" })).catch(() => null);
	if (res) return res;
	const old = await inSnapshot(VERSION, request);
	return old ?? new Response("", { status: 504, statusText: "Offline" });
}

/** Development: network first, with the cache as a timeout escape and an offline copy. */
async function networkFirst(request) {
	const fetching = fetch(request)
		.then((res) => store(request, res))
		.catch(() => null);

	// Don't leave somebody looking at a blank page while a bad connection
	// decides. If the cache has an answer, show it once the network has had a
	// fair chance; the request above carries on regardless.
	const timed = new Promise((resolve) => setTimeout(() => resolve(null), NETWORK_TIMEOUT_MS));
	const quick = await Promise.race([fetching, timed]);
	if (quick) return quick;

	const hit = await caches.match(request);
	if (hit) return hit;

	const res = await fetching;
	if (res) return res;

	// A page we have seen, but not with this query: ./?game=… is the
	// precached shell, and the query only steers its script. Whether the
	// exact URL was cached on an earlier visit is luck (test-pwa caught it).
	if (request.mode === "navigate") {
		const page = await caches.match(request, { ignoreSearch: true });
		if (page) return page;
	}

	// A page we have never seen, with no network. The portal is the one thing
	// worth offering instead — everything reachable from it is already cached.
	if (request.mode === "navigate") {
		const portal = await caches.match("./index.html");
		if (portal) return portal;
	}
	return new Response("", { status: 504, statusText: "Offline" });
}

self.addEventListener("fetch", (event) => {
	const { request } = event;
	if (request.method !== "GET") return;

	const url = new URL(request.url);
	// Only our own files. There is nothing else to serve: the one piece of
	// outside contact this project makes is STUN, which is not HTTP at all.
	if (url.origin !== self.location.origin) return;
	// Range requests are the browser asking for a slice of a file; a cached
	// whole-file response is the wrong answer to that question.
	if (request.headers.has("range")) return;
	// Preview videos too (scripts/preview-media.mjs), even when a first request
	// carries no Range: Safari refuses a whole-file answer to a media request.
	// Offline, a card shows its cached poster instead.
	if (/\.(?:webm|mp4)$/i.test(url.pathname)) return;

	event.respondWith(isAsset(url) ? cacheFirst(request) : DEV ? networkFirst(request) : snapshot(request, event));
});

// ------------------------------------------------- invites, pushed
//
// Opt-in per device (lib/push.js): an invite a friend sent while no arcade
// page of ours was open arrives here, encrypted end to end from the room
// server (worker/api/push.js). Every push shows a notification — Chrome
// requires that of a subscription made with userVisibleOnly — even one whose
// payload cannot be read. A party invite: tapping it focuses an open arcade
// page and has it show the invite (JOIN / NOT NOW, lib/account.js), or opens
// one at `./?invite=<sender>`, which shows the invites waiting on the server.
// A group invitation (`t: "group"`, 2026-12-11): tapping it focuses an open
// page and has it show that invitation (ACCEPT / DECLINE, lib/account-ui.js),
// or opens the profile, whose Friends list has it at the top.

const said = (x, max) => (typeof x === "string" && x.trim() ? x.trim().slice(0, max) : "");

self.addEventListener("push", (event) => {
	let msg = {};
	try {
		msg = event.data?.json() ?? {};
	} catch {}
	if (msg.t === "streak") {
		// "Remind me before my streak ends" (lib/push.js reminder): no friend, no
		// party. Tapping it opens the arcade (openInvite, with no sender).
		const n = Number.isInteger(msg.streak) && msg.streak > 0 ? Math.min(msg.streak, 100_000) : 0;
		event.waitUntil(
			self.registration.showNotification(n > 1 ? `Your ${n}-day streak ends tonight` : "Your streak ends tonight", {
				body: "Play any game today to keep it going.",
				tag: "streak",
				icon: "./assets/icon-192.png",
				data: { t: "streak" },
			}),
		);
		return;
	}
	if (msg.t === "daily") {
		// "Today's <game> is ready" (lib/daily-ping.js): one notification for all
		// the opted-in games not played yet. One game: tapping it opens that game
		// (./?game=<id>); several: the arcade.
		const ids = (Array.isArray(msg.games) ? msg.games : []).filter((g) => typeof g === "string" && /^[a-z0-9-]+\/[a-z0-9-]{1,40}$|^[a-z0-9-]{1,40}$/.test(g)).slice(0, 8);
		const titles = (Array.isArray(msg.titles) ? msg.titles : []).map((t) => said(t, 40));
		const first = titles[0] || ids[0] || "daily";
		const more = ids.length - 1;
		const title = ids.length <= 1 ? `Today's ${first} is ready` : more === 1 ? `Today's ${first} and ${titles[1] || ids[1]} are ready` : `Today's ${first} and ${more} more are ready`;
		event.waitUntil(
			self.registration.showNotification(title, {
				body: "A new puzzle is waiting. Tap to play.",
				// One a day, whatever was sent: a newer one replaces it.
				tag: "daily",
				icon: "./assets/icon-192.png",
				data: { t: "daily", game: ids.length === 1 ? ids[0] : null },
			}),
		);
		return;
	}
	const from = typeof msg.from?.id === "string" ? msg.from.id : null;
	const name = said(msg.from?.name, 40) || "A friend";
	const group = msg.t === "group" && typeof msg.group?.id === "string" ? msg.group.id : null;
	if (group) {
		const gname = said(msg.group.name, 40);
		event.waitUntil(
			self.registration.showNotification(`${name} invited you to ${gname || "a group"}`, {
				body: "Tap to answer.",
				// One notification per group: a newer invitation to it replaces it.
				tag: `group:${group}`,
				renotify: true,
				icon: "./assets/icon-192.png",
				data: { t: "group", group },
			}),
		);
		return;
	}
	const game = said(msg.game, 60);
	event.waitUntil(
		self.registration.showNotification(`${name} invited you to a party`, {
			body: game || "Tap to see the invite.",
			// One notification per friend: a newer invite replaces theirs.
			tag: `invite:${from ?? "unknown"}`,
			renotify: true,
			icon: "./assets/icon-192.png",
			data: { t: "invite", from },
		}),
	);
});

self.addEventListener("notificationclick", (event) => {
	event.notification.close();
	event.waitUntil(openInvite(event.notification.data ?? {}));
});

/** Focus an arcade page and have it show the invite; open one if none is. */
async function openInvite(data) {
	if (data.t === "daily") return openDaily(typeof data.game === "string" ? data.game : null);
	const group = data.t === "group" && typeof data.group === "string" ? data.group : null;
	const from = typeof data.from === "string" ? data.from : null;
	const path = group ? "./?page=profile" : `./${from ? `?invite=${encodeURIComponent(from)}` : ""}`;
	const url = new URL(path, self.registration.scope).href;
	const pages = (await self.clients.matchAll({ type: "window", includeUncontrolled: true })).filter(
		(c) => c.frameType !== "nested" && c.url.startsWith(self.registration.scope),
	);
	const page = pages.find((c) => c.focused) ?? pages[0];
	if (page) {
		page.postMessage(group ? { t: "neon-group-invite", group } : { t: "neon-invite", from });
		try {
			await page.focus();
		} catch {}
		return;
	}
	await self.clients.openWindow(url);
}

/** A "ready" notification's tap: that game's page (or the arcade) in a window that is open, else a new one. */
async function openDaily(game) {
	const url = new URL(game ? `./?game=${encodeURIComponent(game)}` : "./", self.registration.scope).href;
	const pages = (await self.clients.matchAll({ type: "window", includeUncontrolled: true })).filter(
		(c) => c.frameType !== "nested" && c.url.startsWith(self.registration.scope),
	);
	const page = pages.find((c) => c.focused) ?? pages[0];
	if (page) {
		try {
			await page.focus();
			if (game) await page.navigate(url);
			return;
		} catch {}
	}
	await self.clients.openWindow(url);
}
