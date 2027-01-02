#!/usr/bin/env node
/**
 * test-pwa.mjs — is the arcade actually installable, and does it actually work
 * with the network gone?
 *
 *   node scripts/test-pwa.mjs
 *
 * "Installable" is not a matter of opinion: a browser will refuse unless the
 * manifest parses, names the app, points `start_url` somewhere inside its own
 * scope, asks for a standalone display, offers a large enough icon, and a
 * service worker with a fetch handler is controlling the page. Each of those is
 * checked here against a real Chrome rather than by reading the JSON back to
 * ourselves.
 *
 * Offline is checked the only way that means anything: cut the network and load
 * the pages.
 *
 * Service workers need a secure context, so the repo is served over
 * http://localhost (which counts) rather than opened from file://.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, globSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PORT_OFFSET, SITE_DIR, gameFrame, spawnServer } from "./serve.mjs";
import { engineSkip, launchEngine, loadPlaywright } from "./playwright.mjs";

// NEON_PORT_OFFSET moves it, as every suite's (scripts/serve.mjs), so two runs
// on one machine do not share a server.
const PORT = 8732 + PORT_OFFSET;
const BASE = `http://127.0.0.1:${PORT}`;

function chromePath() {
	const found = [
		process.env.CHROME,
		"/run/current-system/sw/bin/google-chrome-stable",
		"/run/current-system/sw/bin/chromium",
		join(homedir(), ".nix-profile", "bin", "google-chrome-stable"),
	]
		.filter(Boolean)
		.find((p) => existsSync(p));
	if (!found) {
		console.error("error: no system Chrome found; set CHROME=/path/to/chrome");
		process.exit(1);
	}
	return found;
}

let failures = 0;
const check = (label, ok, detail = "") => {
	console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${ok || !detail ? "" : ` — ${detail}`}`);
	if (!ok) failures++;
};

const pw = loadPlaywright();
const { chromium } = pw;

// A copy of the site, served, so a test can stage a new deploy by changing
// real files in it — exactly what a deploy does — without touching the repo.
// (Faking responses through Playwright's routing did not reach the install of
// a worker that update() brings in.)
const SITE = mkdtempSync(join(tmpdir(), "pwa-site-"));
// The built site (dist/, docs/spa.md) — what is deployed.
cpSync(SITE_DIR, SITE, { recursive: true, filter: (src) => !/[\\/](\.git|node_modules|\.wrangler)$/.test(src) });
process.on("exit", () => rmSync(SITE, { recursive: true, force: true }));
const server = await spawnServer("python3", ["-u", "-m", "http.server", String(PORT), "--bind", "127.0.0.1"], { cwd: SITE }, /Serving HTTP on/);
const cleanup = () => {
	try {
		server.kill();
		rmSync(SITE, { recursive: true, force: true });
	} catch {}
};
process.on("exit", cleanup);

// The whole suite is the service worker's (offline, updates, install), and
// Playwright drives service workers in Chromium only (its docs: "Service
// workers are only supported on Chromium-based browsers"; WebKit's page went
// away and Firefox's offline loads failed with NS_ERROR_OFFLINE, 2026-12-11).
if (engineSkip(["webkit", "firefox"], "test-pwa", "Playwright supports service workers in Chromium only")) process.exit(0);
const browser = await launchEngine(pw);
// A phone, because that is where an installed app earns its keep.
const ctx = await browser.newContext({
	viewport: { width: 390, height: 844 },
	deviceScaleFactor: 3,
});
// The deployed site's strategy (sw.js "Why a snapshot"), not loopback's
// network-first development mode.
// (try: init scripts run in the sandboxed game frames too, which have no storage.)
await ctx.addInitScript(() => {
	try {
		localStorage.setItem("neon.sw", "snapshot");
	} catch {}
});
const page = await ctx.newPage();

// ------------------------------------------------------------- the manifest

console.log("\npwa: the manifest");

await page.goto(`${BASE}/index.html`);

const linked = await page.getAttribute('link[rel="manifest"]', "href");
check("every page links a manifest", !!linked, "no <link rel=manifest>");

const manifestUrl = new URL(linked, `${BASE}/index.html`).href;
const manifest = await page.evaluate(async (url) => {
	const res = await fetch(url);
	return { status: res.status, type: res.headers.get("content-type"), body: await res.text() };
}, manifestUrl);
check("the manifest is served", manifest.status === 200, `HTTP ${manifest.status}`);

let m = null;
try {
	m = JSON.parse(manifest.body);
} catch (err) {
	check("the manifest is valid JSON", false, err.message);
}

if (m) {
	check("it names the app", !!m.name, "no name");
	check("it has a short_name for the home screen", !!m.short_name, "no short_name");
	check("it asks for a standalone window", m.display === "standalone", `display: ${m.display}`);
	check("it sets a background and theme colour", !!m.background_color && !!m.theme_color);

	// start_url must resolve inside scope, or the browser refuses to install.
	const scope = new URL(m.scope ?? "./", manifestUrl).href;
	const start = new URL(m.start_url, manifestUrl).href;
	check("start_url sits inside scope", start.startsWith(scope), `${start} vs ${scope}`);

	const png = (m.icons ?? []).filter((i) => i.type === "image/png");
	const sizeOf = (i) => Math.max(...String(i.sizes).split(/\s+/).map((s) => parseInt(s, 10) || 0));
	check(
		"there is an icon of at least 192px",
		png.some((i) => sizeOf(i) >= 192),
		"no 192px+ PNG icon",
	);
	check(
		"there is an icon of at least 512px",
		png.some((i) => sizeOf(i) >= 512),
		"no 512px+ PNG icon",
	);
	check(
		"there is a maskable icon for Android launchers",
		png.some((i) => String(i.purpose ?? "").split(/\s+/).includes("maskable")),
		"no maskable icon",
	);

	// Every icon has to actually be there. A 404 here is the classic reason an
	// install prompt never appears, and nothing in the page reports it.
	const results = await page.evaluate(async (urls) => {
		const out = [];
		for (const u of urls) {
			try {
				const r = await fetch(u);
				out.push([u, r.status, r.headers.get("content-type")]);
			} catch (e) {
				out.push([u, 0, String(e)]);
			}
		}
		return out;
	}, (m.icons ?? []).map((i) => new URL(i.src, manifestUrl).href));
	const broken = results.filter(([, status]) => status !== 200);
	check(
		`all ${results.length} manifest icons resolve`,
		broken.length === 0,
		broken.map(([u, s]) => `${u} -> ${s}`).join(", "),
	);
}

// The apple-touch-icon is how iOS gets an icon at all; it ignores the manifest.
{
	const href = await page.getAttribute('link[rel="apple-touch-icon"]', "href");
	check("an apple-touch-icon is declared", !!href, "iOS would use a screenshot");
	if (href) {
		const status = await page.evaluate(
			(u) => fetch(u).then((r) => r.status).catch(() => 0),
			new URL(href, `${BASE}/index.html`).href,
		);
		check("the apple-touch-icon resolves", status === 200, `HTTP ${status}`);
	}
}

// The favicon is loaded as a standalone SVG, which means strict XML: one "--"
// in its header comment and the browser refuses the file. make-icons.mjs pastes
// it into HTML, which forgives that, so the PNGs looked fine for three months
// while every tab showed no icon at all.
{
	const href = await page.getAttribute('link[rel="icon"]', "href");
	const error = await page.evaluate(
		(u) =>
			fetch(u)
				.then((r) => r.text())
				.then((s) => {
					const doc = new DOMParser().parseFromString(s, "image/svg+xml");
					return doc.querySelector("parsererror")?.textContent.slice(0, 160) ?? null;
				})
				.catch((e) => String(e)),
		new URL(href, `${BASE}/index.html`).href,
	);
	check("the favicon parses as XML, so a browser will draw it", !error, error ?? "");
}

// Every page, not just the portal — an installed app can be opened at any of
// them, and a page without the manifest link drops out of the installed app
// into a browser tab.
console.log("\npwa: every page is part of the app");
for (const p of [
	"./?party",
	"./?page=profile",
	"./?page=collections",
	"./?page=contributors",
	"./?page=contribute",
	"./?game=connect4&fresh=1",
	"./?game=lokeshmohanty%2Fsudoku&fresh=1",
	"./?game=lokeshmohanty%2Fdraw-guess&fresh=1",
	"./?game=neon-survival-mp&fresh=1",
]) {
	// One page (docs/spa.md): every view is the shell, so what is checked is
	// the view once the shell's code (pwa.js among it, bundled) has run.
	await page.goto(`${BASE}/${p}`);
	await page.waitForFunction(() => !!window.NeonArcade?.isInstalled, null, { timeout: 15_000 }).catch(() => {});
	const has = await page.evaluate(() => ({
		manifest: !!document.querySelector('link[rel="manifest"]'),
		theme: !!document.querySelector('meta[name="theme-color"]'),
		icon: !!document.querySelector('link[rel="icon"]'),
		pwa: typeof window.NeonArcade?.isInstalled === "function",
	}));
	check(`${p} carries the manifest, theme colour, icon and pwa.js`,
		has.manifest && has.theme && has.icon && has.pwa,
		JSON.stringify(has));
}

// ------------------------------------------------------------- the portal
//
// The portal is `start_url`, so it is the first thing an installed app shows.
// It is also the page that carries the install slot, and the one most often
// rebuilt — since 2026-11-15 the home screen is sections (favourites, popular,
// the categories; lib/portal.js) — so its layout is asserted rather than
// eyeballed. What is in each section is test-portal.mjs's.

console.log("\npwa: the portal at 390x844");
await page.goto(`${BASE}/index.html`);
await page.waitForSelector(".portal-section .game-card");
await page.evaluate(() => window.NeonArcade.catalogs); // the community games drawn too

const portal = await page.evaluate(() => {
	const doc = document.documentElement;
	const cards = [...document.querySelectorAll(".portal-section .game-card")];
	const slot = document.querySelector("[data-install-slot]");
	const banner = document.querySelector(".party-banner");
	return {
		scroll: doc.scrollWidth,
		client: doc.clientWidth,
		games: [...new Set(cards.map((c) => c.dataset.game))],
		links: cards.flatMap((c) => [...c.querySelectorAll("a.card-play")].map((a) => a.getAttribute("href"))),
		title: document.querySelector("h1")?.textContent.trim(),
		// The slot must reserve its own room: it is filled after layout, and a
		// bar that appears from nowhere would shove the first row of cards down.
		slotInFlow: !!slot && getComputedStyle(slot).position === "static",
		bannerAboveGrid:
			!!banner &&
			banner.getBoundingClientRect().bottom <=
				document.querySelector("[data-sections]").getBoundingClientRect().top + 1,
	};
});
check(
	"the portal does not scroll sideways at 390px",
	portal.scroll <= portal.client,
	`scrollWidth ${portal.scroll} > clientWidth ${portal.client}`,
);
check("it is called Arcade Games", /arcade games/i.test(portal.title ?? ""), portal.title);

// Counted against the registry rather than against a number written here.
// A game added to `games/` and to the catalog but never given a portal card is
// a game nobody outside the party screen can find, and a hard-coded 4 turns
// that into a test that has to be edited every time rather than one that
// catches it.
// (Kept whole for "every game offline in single player", below.)
const catalog = await (async () => {
	const probe = await ctx.newPage();
	await probe.goto(`${BASE}/?party`);
	await probe.waitForFunction(() => window.NeonArcade?.listGames, null, { timeout: 20_000 });
	// The listed games, then the unlisted ones (the SDK's other examples):
	// playable by their address, on no list.
	const games = await probe.evaluate(() =>
		[...window.NeonArcade.listGames(), ...(window.NeonArcade.UNLISTED ?? []).map((u) => window.NeonArcade.getGame(u.id))].map((g) => ({ id: g.id, name: g.name, bots: !!g.bots, local: !!g.local, runtime: g.runtime ?? null, listed: g.listed !== false, community: !!g.community, seats: g.seats })),
	);
	await probe.close();
	return games;
})();
const registered = catalog.filter((g) => g.listed).map((g) => g.id);

// --------------------------------------------------------- the portal, small
//
// Nine games do not fit a phone, and until 2026-08-27 the portal did not try:
// a 300px minimum column at 80% width is one column on a 390px screen, and a
// 200px image plus a heading plus a paragraph plus a button is taller than the
// viewport. You arrived at one card. Since 2026-12-08 New Games and Popular
// Games are compact grids, three across, and both fit the first screen.

const grid = await page.evaluate(() => {
	// How many cards a screenful actually holds, from the top of the page —
	// header, banner, search and all. Scrolling to the cards first would
	// flatter the answer.
	window.scrollTo(0, 0);
	const cards = [...document.querySelectorAll(".portal-section:not([hidden]) .game-card")];
	const vh = window.innerHeight;
	const vw = window.innerWidth;
	const whole = cards.filter((c) => {
		const r = c.getBoundingClientRect();
		return r.top >= 0 && r.bottom <= vh && r.left >= 0 && r.right <= vw;
	});
	const row = document.querySelector(".portal-section:not([hidden]) .section-row");
	const inRow = [...row.children].map((c) => c.getBoundingClientRect());
	return {
		visible: whole.length,
		rowWhole: inRow.filter((r) => r.left >= 0 && r.right <= vw).length,
		rowPeeks: inRow.some((r) => r.left < vw && r.right > vw),
		rowCount: inRow.length,
		rowCols: new Set(inRow.map((r) => Math.round(r.left))).size,
		gridTop: Math.round(row.getBoundingClientRect().top),
		tagged: cards.every((c) => (c.dataset.tags || "").trim().length > 0),
		noBlurb: !document.querySelector(".game-card .game-desc"),
		metaSize: parseFloat(getComputedStyle(document.querySelector(".game-card .game-meta")).fontSize),
		// A full-size card's: New and Popular Games' compact ones let it wrap (2026-12-08).
		metaLines: (() => {
			const m = document.querySelector('[data-section="rest"] .game-card .game-meta') ?? document.querySelector(".game-card .game-meta");
			return Math.round(m.getBoundingClientRect().height / parseFloat(getComputedStyle(m).fontSize));
		})(),
	};
});
// All Games' first section, New Games, is three compact cards across on a phone (2026-12-08).
// A week with more than three new games wraps onto a second row (four on 2026-12-12).
check("New Games on a phone: three across, every card whole", grid.rowWhole === grid.rowCount && grid.rowCols === Math.min(3, grid.rowCount) && !grid.rowPeeks, JSON.stringify(grid));
check("four cards fit on screen without scrolling", grid.visible >= 4, `${grid.visible} visible, the first row starts at ${grid.gridTop}px`);
check("the header does not eat the screen", grid.gridTop < 400, `${grid.gridTop}px above the first game`);
check("no description on a card (it is on the game's table, 2026-12-07)", grid.noBlurb, "a card still renders its description");
// `.game-card p` outranks a bare `.game-meta`, so every rule written for the
// meta line was silently ignored until it was scoped. The tell was the line
// wrapping in two.
check("the meta line is styled by its own rule, not the paragraph's: 12px, the least a card says (2026-11-15)",
	grid.metaSize === 12, `${grid.metaSize}px — .game-card p is winning again`);
check("and fits on one line", grid.metaLines <= 1, `${grid.metaLines} lines`);
check("every card carries its tags", grid.tagged);

// A search: one grid of results, two columns, in place of the sections.
const searched = await page.evaluate(() => {
	const box = document.querySelector("[data-search]");
	const type = (q) => {
		box.value = q;
		box.dispatchEvent(new Event("input"));
	};
	type("strategy");
	const g = document.querySelector(".games-grid");
	const out = {
		columns: getComputedStyle(g).gridTemplateColumns.split(" ").length,
		names: [...g.querySelectorAll(".game-card:not([hidden]) h3")].map((h) => h.textContent.trim()),
		sectionsHidden: document.querySelector("[data-sections]").hidden,
		sideways: document.documentElement.scrollWidth > innerWidth,
	};
	type("");
	out.back = !document.querySelector("[data-sections]").hidden && g.hidden;
	return out;
});
check("a search shows one grid, two columns, in place of the sections",
	searched.columns === 2 && searched.sectionsHidden && !searched.sideways, JSON.stringify(searched));
check("…narrowed to what matches", searched.names.length > 0 && searched.names.length < registered.length, searched.names.join(", "));
check("…and an empty search brings the sections back", searched.back);

check(
	"the home screen has a card for every registered game",
	registered.every((id) => portal.games.includes(id)),
	`missing: ${registered.filter((id) => !portal.games.includes(id)).join(", ")}`,
);
check(
	"every card's play link is the shell's own address (./?game=…), no old page",
	portal.links.length > 0 && portal.links.every((l) => l.startsWith("./?") && !/\.html/.test(l)),
	portal.links.join(" "),
);
check("the install slot sits in the flow, not over the cards", portal.slotInFlow);
check("the party banner sits above the games", portal.bannerAboveGrid);

// --------------------------------------------------------- the service worker

console.log("\npwa: the service worker");

await page.goto(`${BASE}/index.html`);
const controlled = await page
	.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 20_000 })
	.then(() => true)
	.catch(() => false);
check("a service worker takes control of the page", controlled);

const state = await page.evaluate(async () => {
	const reg = await navigator.serviceWorker.getRegistration();
	return {
		scope: reg?.scope ?? null,
		active: reg?.active?.state ?? null,
		script: reg?.active?.scriptURL ?? null,
	};
});
check("it is active", state.active === "activated", `state: ${state.active}`);
check(
	"its scope covers the whole site",
	state.scope === `${BASE}/`,
	`scope: ${state.scope}`,
);

// Chrome will not offer to install without a fetch handler, so this is not a
// stylistic point — it is the difference between installable and not.
const servesFromWorker = await page.evaluate(async () => {
	const res = await fetch("lib/styles.css", { cache: "no-store" });
	// A response the worker produced is not marked, so check the other way
	// round: the page is controlled and the request succeeded.
	return res.ok && navigator.serviceWorker.controller !== null;
});
check("requests go through the worker", servesFromWorker);

// ------------------------------------------------------------------- offline

console.log("\npwa: with the network gone");

// Wait for the install-time precache to hold every shell file before pulling
// the plug — a fixed pause was too short on a cold first run, once the shell
// grew past 40 files (framed games, the SDK).
{
	const sw = readFileSync(join(SITE, "sw.js"), "utf8"); // as built (scripts/assemble.mjs)
	const version = sw.match(/const VERSION = "([^"]+)"/)[1];
	const shell = [...sw.match(/const SHELL = \[([\s\S]*?)\];/)[1].matchAll(/"(\.\/[^"]*)"/g)].length;
	// Polled from here: page.waitForFunction resolves at once on an async
	// predicate (its Promise is truthy — Playwright 1.62), so this check had
	// been passing without waiting.
	let full = false;
	for (const end = Date.now() + 30_000; Date.now() < end && !full; ) {
		full = await page.evaluate(async ([v, n]) => (await (await caches.open(v)).keys()).length >= n, [version, shell]);
		if (!full) await new Promise((r) => setTimeout(r, 250));
	}
	check(`the precache holds all ${shell} shell files before going offline`, full);
}
// Aborting every request is a truer "no network" than setOffline, which does
// not reach the fetches the service worker itself makes — and those are the
// ones being tested here.
// Every URL refused is kept: the single-player runs below must never ask the
// room server (lib/party.js skips it for SINGLE PLAYER).
const refused = [];
const disconnect = (route) => {
	refused.push(route.request().url());
	return route.abort("internetdisconnected");
};
await ctx.route("**/*", disconnect);
await ctx.setOffline(true);

// The marker is the screen the page is supposed to build for itself, not just
// the empty container it builds into — `.lobby` is absolutely positioned, so
// `#lobby` has no height whether this works or not.
for (const [p, marker, expect, what] of [
	["index.html", "h1", /arcade games/i, "the portal"],
	["./", "h1", /arcade games/i, "the portal at ./ (start_url)"],
	["./?party", ".lobby", /party/i, "the party screen"],
	["./?game=neon-survival-mp&fresh=1", ".lobby", /neon survival/i, "Neon Survival"],
	["./?game=connect4&fresh=1", ".lobby", /connect 4/i, "Connect 4"],
]) {
	let ok = false;
	let detail = "";
	try {
		await page.goto(`${BASE}/${p}`, { waitUntil: "domcontentloaded" });
		const el = await page.waitForSelector(marker, { timeout: 8000 });
		const text = await el.textContent();
		ok = !expect || expect.test(text);
		if (!ok) detail = `no ${expect} in "${text.trim().slice(0, 50)}"`;
	} catch (err) {
		detail = err.message.split("\n")[0];
	}
	check(`${what} loads offline`, ok, detail);
}

// The boot watch (index.html) must leave a normal offline start alone: no
// recovery screen past its 8 s, no self-heal, the snapshot kept.
{
	const sw = readFileSync(join(SITE, "sw.js"), "utf8");
	const version = sw.match(/const VERSION = "([^"]+)"/)[1];
	let r = null;
	try {
		await page.goto(`${BASE}/index.html`, { waitUntil: "domcontentloaded" });
		await page.waitForSelector("main h1", { timeout: 8000 });
		await page.waitForTimeout(9500);
		r = await page.evaluate(async (v) => ({ screen: !!document.querySelector(".boot-fail"), heal: localStorage.getItem("neon.heal"), kept: await caches.has(v), worker: !!navigator.serviceWorker.controller }), version);
	} catch (err) {
		r = { error: err.message.split("\n")[0] };
	}
	check("a normal offline start is left alone: no recovery screen after 9.5 s, no self-heal, the snapshot and the worker kept", r && !r.error && !r.screen && !r.heal && r.kept && r.worker, JSON.stringify(r));
}

// A party with no code (offline: no room server) is joined by the classic
// invite, so INVITE A FRIEND is at the top, on the first screen, not under
// the games list (Lokesh, 2026-12-08: ADD PLAYER was ~3,200px down).
for (const [w, h] of [
	[390, 844],
	[354, 696],
]) {
	const was = page.viewportSize();
	await page.setViewportSize({ width: w, height: h });
	let r = null;
	try {
		await page.goto(`${BASE}/?party&fresh=1`, { waitUntil: "domcontentloaded" });
		await page.locator(".party-invite-top").waitFor({ timeout: 15_000 });
		r = await page.evaluate(() => {
			const b = document.querySelector(".party-invite-top").getBoundingClientRect();
			const hint = document.querySelector(".party-no-code .share-hint");
			return { top: Math.round(b.top), bottom: Math.round(b.bottom), h: Math.round(b.height), vh: innerHeight, hint: hint?.textContent ?? "", px: parseFloat(getComputedStyle(hint).fontSize), add: [...document.querySelectorAll("button")].some((x) => x.textContent === "ADD PLAYER"), code: !!document.querySelector(".party-code-digits") };
		});
	} catch (err) {
		r = { error: err.message.split("\n")[0] };
	}
	check(`the party offline at ${w}x${h}: INVITE A FRIEND on the first screen, a line saying why, ADD PLAYER kept`, !r.error && r.top >= 0 && r.bottom <= r.vh && r.h >= 44 && r.px >= 12 && /invite by QR/.test(r.hint) && r.add && !r.code, JSON.stringify(r));
	await page.setViewportSize(was);
}

// A framed game is fetched and inlined by the shell (lib/bridge.js), through
// the worker: offline it must still come up and play, not just list itself.
{
	let detail = "";
	const played = await (async () => {
		await page.goto(`${BASE}/?game=connect4&fresh=1`, { waitUntil: "domcontentloaded" });
		await page.locator("button", { hasText: "SINGLE PLAYER" }).first().click({ timeout: 8000 });
		await page.locator("button", { hasText: "START GAME" }).first().click({ timeout: 8000 });
		const frame = await gameFrame(page, 10_000);
		return frame.waitForFunction(() => window.__game.handle.debug().started, null, { timeout: 8000 }).then(() => true);
	})().catch((err) => {
		detail = err.message.split("\n")[0];
		return false;
	});
	check("a framed game (Connect 4) starts offline", played, detail);
}

// Loading is not the same as working: the scripts have to be there too.
const libsOffline = await page.evaluate(() => ({
	net: typeof window.NeonArcade?.createHost === "function",
	qr: typeof window.NeonArcade?.qrCanvas === "function",
	games: (window.NeonArcade?.games?.() ?? []).length,
}));
check(
	"the shared library is there offline, with the games registered",
	libsOffline.net && libsOffline.qr,
	JSON.stringify(libsOffline),
);

// A page nobody has ever visited, with no network: the worker should hand back
// the portal rather than Chrome's dinosaur.
{
	const res = await page.goto(`${BASE}/does-not-exist.html`, { waitUntil: "domcontentloaded" });
	const title = await page.title().catch(() => "");
	check(
		"an unknown page offline falls back to the portal",
		!!res && /arcade|portal/i.test(title),
		`got: ${title || "nothing"}`,
	);
}

// --------------------------------------- every game offline in single player
//
// Lokesh, 2026-11-15: "Games, when played singleplayer/with bots should work
// offline." So for every game in the catalog — first-party, community and the
// SDK's examples — after that one online visit: open it from the portal with
// SINGLE PLAYER, with no network at all, and it mounts and plays. Played,
// not just drawn: a move and the bot's answer, ticks of a real-time game, a
// one-phone game started. Each game's own driver is below (PLAY); a game
// with none fails here, so a new game gets one.
//
// A Python game (`runtime: "python"`) is the one exception, by design:
// Pyodide is ~13 MB, so it is not in the install precache (sw.js isAsset) —
// it downloads the first time a Python game is opened online, and stays on
// the device from then on, across deploys. Offline before that, the shell
// says so plainly. Both halves are checked.

console.log("\npwa: every game offline in single player");
{
	const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
	const debug = (G) => G.evaluate(() => window.__game.handle.debug()).catch(() => null);
	/** Poll the game's debug view until `pred` (which may act) says done; the last view, or null. */
	const until = async (G, pred, ms = 20_000) => {
		for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) {
			const d = await debug(G);
			if (d && (await pred(d))) return d;
		}
		return null;
	};
	/** Click the first button in the game whose text matches. */
	const press = (G, re) => G.evaluate((src) => [...document.querySelectorAll("button")].find((b) => new RegExp(src).test(b.textContent) && !b.disabled)?.click(), re.source);
	/** A turn game: move when it is ours, until both we and the bot have marks down. */
	const turns = async (G, { cells, move }) => {
		let actedAt = -1;
		return until(G, async (v) => {
			const all = cells(v);
			if (!all || !v.you) return false;
			if (all.includes(v.you) && all.some((m) => m && m !== v.you)) return true;
			const marks = all.filter(Boolean).length;
			if (v.winner == null && v.turn === v.you && marks !== actedAt) {
				actedAt = marks;
				await G.evaluate((a) => window.arcade.act(a), move(v));
			}
			return false;
		});
	};
	const ticTacToe = (G) => turns(G, { cells: (v) => v.board, move: (v) => ({ i: v.board.indexOf(0) }) });
	const PLAY = {
		connect4: (G) => turns(G, { cells: (v) => v.started && v.board.flat(), move: (v) => ({ col: v.board[0].findIndex((m) => !m) }) }),
		"neon-bid": async (G) => {
			if (!(await until(G, (d) => d.phase === "bid" && d.submitted.length > 0))) return null; // the bot sealed its bid
			await G.evaluate(() => document.querySelector(".nb-go")?.click());
			return until(G, (d) => d.results.length > 0); // and the lot was opened
		},
		"neon-fission": async (G) => {
			// The table was set before START (the shell's quick table): a move and the bot's answer.
			if (!(await until(G, (d) => d.match != null))) return null;
			let acted = -1;
			return until(G, async (v) => {
				if (v.moves >= 2 && v.last && v.last.seat !== v.you) return true; // the bot answered
				if (v.canPlay && v.moves !== acted) {
					acted = v.moves;
					await G.evaluate((cell) => window.arcade.act({ cell }), v.owner.indexOf(-1));
				}
				return false;
			});
		},
		"neon-survival-mp": async (G) => {
			const first = await until(G, (d) => d.active && d.simMs != null);
			return first && until(G, (d) => d.simMs > first.simMs + 500); // the run ticks
		},
		undercover: (G) => until(G, (d) => !!d.phase), // one phone: it starts
		"lokeshmohanty/bubble-rush": async (G) => {
			// START, then the round ticks and a tap on a bubble scores (the host
			// judges where it landed). Alone from the portal: no bots to watch.
			const on = await until(G, async (d) => {
				if (d.phase === "setup") await press(G, /^START$/);
				return d.phase === "play";
			});
			return (
				on &&
				until(G, async (d) => {
					if ((d.scores[d.you] ?? 0) > 0) return true;
					const b = d.bubbles.find((b) => b.k !== "x" && b.y > 0.1 && b.y < 0.9);
					if (b && !d.stunned) await G.evaluate((tap) => window.arcade.act({ tap }), { x: b.x, y: b.y, t: Math.round(d.t) });
					return false;
				})
			);
		},
		"lokeshmohanty/sudoku": async (G) => {
			const d = await until(G, async (d) => {
				if (d.phase === "pick") await press(G, /NEW PUZZLE/);
				return d.phase === "play" && d.selected >= 0;
			});
			if (!d) return null;
			await G.evaluate((key) => dispatchEvent(new KeyboardEvent("keydown", { key })), String(d.solution[d.selected]));
			return until(G, (d) => Object.values(d.progress).some((right) => right > 0)); // the host counted it
		},
		"lokeshmohanty/stack-up": async (G) => {
			// NEW RACE (alone, or a race) or NEW GAME (turns, the host first), then a swipe (its key)
			// the way the stacks can slide: the host counts the move.
			const d = await until(G, async (d) => {
				if (d.phase === "setup") await press(G, /^NEW (RACE|GAME)$/);
				return d.phase === "play" && d.board;
			});
			if (!d) return null;
			const self = await G.evaluate(() => window.arcade.party.self);
			await G.evaluate(() => {
				const d = window.__game.handle.debug();
				const dir = window.stackUpRules.DIRS.find((dir) => window.stackUpRules.slide(d.board, d.size, dir).moved);
				dispatchEvent(new KeyboardEvent("keydown", { key: { left: "ArrowLeft", right: "ArrowRight", up: "ArrowUp", down: "ArrowDown" }[dir] }));
			});
			return until(G, (d) => (d.progress[self]?.moves ?? 0) > 0);
		},
		"lokeshmohanty/pairs": async (G) => {
			// DEAL, then on this phone's turn a card turned: the host counts it (the card count moves).
			const d = await until(G, async (d) => {
				if (d.phase === "setup") await press(G, /^DEAL$/);
				return d.phase === "play";
			});
			if (!d) return null;
			// On this phone's turn: a card turned, and the host's count of cards moves past it.
			let after = null;
			return until(G, async (d) => {
				if (after != null) return d.n > after;
				if (d.turn === d.you && !d.missOnShow && d.up == null) {
					after = d.n;
					await G.evaluate(() => document.querySelector(".pa-card:not([aria-disabled='true'])")?.click());
				}
				return false;
			}, 40_000);
		},
		"lokeshmohanty/tile-trail": async (G) => {
			// NEW DEAL, then the pair the bots' plan takes, tapped: the host counts it cleared.
			const d = await until(G, async (d) => {
				if (d.phase === "setup") await press(G, /^NEW DEAL$/);
				return d.phase === "play" && d.board;
			});
			if (!d) return null;
			const self = await G.evaluate(() => window.arcade.party.self);
			await G.evaluate(() => {
				const d = window.__game.handle.debug();
				const R = window.tileTrailRules;
				const m = R.plan(R.geometry(d.deal.layout), Uint8Array.from(d.board.present, Number), d.board.faces, Math.random, 2);
				const at = { pointerId: 9, pointerType: "touch", isPrimary: true, bubbles: true, cancelable: true };
				for (const i of m ?? []) {
					const c = document.querySelector(`.tt-board .tl[data-i="${i}"]`);
					c.dispatchEvent(new PointerEvent("pointerdown", at));
					c.dispatchEvent(new PointerEvent("pointerup", at));
				}
			});
			return until(G, (d) => (d.progress[self] ?? 0) > 0);
		},
		"lokeshmohanty/bingo-night": async (G) => {
			// The default game, 1–25 · Take turns: START THE GAME, the card written (a tap, then FILL REST) and READY,
			// then a number of ours called on our turn and a called number struck by hand: the host counts the calls.
			let wrote = false;
			return until(G, async (d) => {
				if (d.phase === "setup") await press(G, /^START THE GAME$/);
				else if (d.phase === "arrange") {
					if (!d.card.some(Boolean)) await G.evaluate(() => document.querySelector(".tn-cell.empty")?.click());
					else if (!d.card.every(Boolean)) await press(G, /^FILL REST$/);
					else if (!wrote) ((wrote = true), await press(G, /^READY$/));
				} else if (d.phase === "call") {
					const struck = d.turns.strikes;
					const i = d.card.findIndex((n, k) => struck[k] !== "1" && d.called.includes(n));
					await G.evaluate((i) => (i >= 0 ? document.querySelectorAll(".tn-cell")[i] : document.querySelector(".tn-cell.can"))?.click(), i);
					return d.called.length > 1 && struck.includes("1");
				}
				return false;
			}, 90_000);
		},
		"lokeshmohanty/pixel-logic": async (G) => {
			// NEW PUZZLE, then a cell of the picture filled (two taps under 44px): the host counts it right.
			const d = await until(G, async (d) => {
				if (d.phase === "setup") await press(G, /^NEW PUZZLE$/);
				return d.phase === "play" && d.board;
			});
			if (!d) return null;
			const self = await G.evaluate(() => window.arcade.party.self);
			await G.evaluate(() => {
				const d = window.__game.handle.debug();
				const i = [...d.puzzle.pic].findIndex((v, j) => v === "1" && d.puzzle.given?.[j] !== "1" && d.board.marks[j] !== "1");
				const c = document.querySelector(`.pl-cell[data-i="${i}"]`);
				const b = c.getBoundingClientRect();
				const at = { pointerId: 9, pointerType: "touch", isPrimary: true, bubbles: true, cancelable: true, clientX: b.left + b.width / 2, clientY: b.top + b.height / 2 };
				for (let t = 0; t < (d.twoTap ? 2 : 1); t++) {
					c.dispatchEvent(new PointerEvent("pointerdown", at));
					document.querySelector(".pl-scroll").dispatchEvent(new PointerEvent("pointerup", at));
				}
			});
			return until(G, (d) => (d.progress[self] ?? 0) > 0);
		},
		"lokeshmohanty/five-letters": async (G) => {
			// A NEW WORD, then a guess typed on the keys and ENTER: the host marks it.
			const d = await until(G, async (d) => {
				if (d.phase === "setup") await press(G, /^A NEW WORD$/);
				return d.phase === "play";
			});
			if (!d) return null;
			await G.evaluate(() => {
				for (const k of [..."crane", "enter"]) document.querySelector(`.fl-k[data-key="${k}"]`).click();
			});
			return until(G, (d) => d.rows[0]?.w === "crane" && d.rows[0].m != null);
		},
		"lokeshmohanty/defuse": async (G) => {
			// NEW FIELD, then a tap on a panel the solver proves safe: the host counts it cleared.
			const d = await until(G, async (d) => {
				if (d.phase === "setup") await press(G, /^NEW FIELD$/);
				return d.phase === "play" && d.board;
			});
			if (!d) return null;
			const self = await G.evaluate(() => window.arcade.party.self);
			const was = d.progress[self] ?? 0;
			await G.evaluate(() => {
				const d = window.__game.handle.debug();
				const R = window.defuseRules;
				const f = R.fieldFrom(d.field);
				const open = [...d.board.open].map(Number);
				const known = [...d.board.tags].map(Number);
				// As the game's bot: charges proven first, until a safe panel is.
				let r = R.deduce(f, open, known);
				while (!r.safe.length && r.mines.length) {
					for (const k of r.mines) known[k] = 1;
					r = R.deduce(f, open, known);
				}
				const i = r.safe[0];
				const c = document.querySelector(`.c[data-i="${i}"]`);
				const at = { pointerId: 9, pointerType: "touch", isPrimary: true, bubbles: true, cancelable: true };
				// Twice on plates under 44px: the first tap marks, the second probes.
				for (let t = 0; t < (d.twoTap ? 2 : 1); t++) {
					c.dispatchEvent(new PointerEvent("pointerdown", at));
					c.dispatchEvent(new PointerEvent("pointerup", at));
				}
			});
			return until(G, (d) => (d.progress[self] ?? 0) > was);
		},
	};
	const driver = (id) => PLAY[id] ?? (id.startsWith("tic-tac-toe-") ? ticTacToe : null);

	// What a game asked for and did not get: a same-origin miss (a file the
	// precache lacks), not preview media (never handled offline; the poster
	// stands in) and not other hosts (the accounts API, which is optional).
	let missed = [];
	const SAME = new URL(BASE).origin;
	const media = (u) => /\.(?:gif|webm|mp4)(?:$|\?)/i.test(u);
	page.on("response", (r) => {
		if (r.status() >= 400 && r.url().startsWith(SAME) && !media(r.url())) missed.push(`${r.status()} ${r.url().slice(SAME.length)}`);
	});
	page.on("requestfailed", (r) => {
		if (r.url().startsWith(SAME) && !media(r.url())) missed.push(`failed ${r.url().slice(SAME.length)}`);
	});
	let errors = [];
	page.on("pageerror", (err) => errors.push(err.message));

	/**
	 * A game whose seats leave a choice opens on the quick table (lib/party.js
	 * tableBlock): offline too, with its stepper, bots only (no friends link
	 * without a network). Checked, then START GAME, one tap.
	 */
	const tables = [];
	const opened = [];
	const passTableOffline = async (id) => {
		opened.push(id);
		await page.waitForSelector(".game-frame:not([hidden]), .quick-table", { timeout: 15_000 });
		if (!(await page.locator(".quick-table").count())) return;
		const t = await page.evaluate(() => ({
			n: Number(document.querySelector(".quick-n")?.textContent),
			steps: [...document.querySelectorAll(".quick-step")].length,
			friends: !!document.querySelector(".quick-table .party-switch") || !!document.querySelector('.quick-table [data-qt$="-online"]'),
			online: navigator.onLine,
			members: window.__party.room.getMembers().length,
		}));
		tables.push(id);
		// − and + only where the seats leave a choice (fixed seats show the
		// count, 2026-12-06); offline, no friends link and no ONLINE seat.
		const g = catalog.find((x) => x.id === id);
		const steps = g && g.seats.max > g.seats.min ? 2 : 0;
		check(`${id}: ${t.online ? "online" : "offline"}, its table shows (Players ${t.n}${steps ? ", − and +" : ""})${t.online ? "" : ", bots only — no friends link, no ONLINE seat"}`, t.steps === steps && t.n === t.members && (t.online || !t.friends), JSON.stringify(t));
		await page.locator(".quick-table .quick-go button").click({ timeout: 8000 });
	};
	/** From the portal, offline: the card's SINGLE PLAYER. Null when the card has none. */
	const openSolo = async (id) => {
		// An unlisted game has no card: its SINGLE PLAYER address, as the
		// "Add your game" guide links it.
		if (catalog.find((g) => g.id === id)?.listed === false) {
			await page.goto(`${BASE}/?game=${id}&fresh=1&mode=bots`, { waitUntil: "domcontentloaded" });
			await passTableOffline(id);
			await page.waitForSelector(".game-frame", { timeout: 15_000 });
			return gameFrame(page, 20_000);
		}
		// All Games by its address: after the first game, ./ opens on My Games.
		await page.goto(`${BASE}/index.html?page=games&tab=all`, { waitUntil: "domcontentloaded" });
		const card = page.locator(`.game-card[data-game="${id}"]`).first();
		await card.waitFor({ timeout: 10_000 });
		const solo = card.locator(".card-play.is-bots");
		if (!(await solo.count())) return null;
		await card.hover();
		await solo.click();
		await passTableOffline(id);
		await page.waitForSelector(".game-frame", { timeout: 15_000 });
		return gameFrame(page, 20_000);
	};

	const portalCards = await (async () => {
		await page.goto(`${BASE}/index.html?page=games&tab=all`, { waitUntil: "domcontentloaded" });
		await page.waitForSelector(".game-card", { timeout: 10_000 }).catch(() => {});
		return page.evaluate(() => [...new Set([...document.querySelectorAll(".game-card")].map((c) => c.dataset.game))]);
	})();
	const listed = catalog.filter((g) => g.listed);
	check(`offline, the portal lists all ${listed.length} listed games (community too), and no unlisted example`, portalCards.length === listed.length && listed.every((g) => portalCards.includes(g.id)), `${portalCards.length}: ${listed.map((g) => g.id).filter((id) => !portalCards.includes(id)).join(", ")} missing`);

	const vendored = existsSync(join(SITE, "sdk", "pyodide", "pyodide.asm.wasm"));
	const python = [];
	for (const g of catalog) {
		missed = [];
		errors = [];
		const roomBefore = refused.filter((u) => /\/ping(?:$|\?)/.test(u)).length;
		const started = Date.now();
		let detail = "";
		let G = null;
		try {
			G = await openSolo(g.id);
		} catch (err) {
			detail = err.message.split("\n")[0];
		}
		if (!G && !detail) {
			// No SINGLE PLAYER on the card: only a people-only game may lack one.
			check(`${g.name}: no single player to test (people only)`, !g.bots && !g.local, "a game with bots or one device has no SINGLE PLAYER button");
			continue;
		}
		const mountMs = Date.now() - started;
		if (g.runtime === "python") {
			python.push(g);
			if (!vendored) {
				check(`${g.name}: skipped — Pyodide is not vendored in this build (just pyodide)`, true);
				continue;
			}
			// Never opened online: the runtime is not on this device. Said plainly.
			const ask = page.locator("dialog.neon-ask[open]");
			const said = await ask.waitFor({ timeout: 15_000 }).then(() => ask.textContent(), () => "");
			check(`${g.name}: offline before its first online play, the shell says Python needs one`, /python/i.test(said) && /online/i.test(said), said || "no message");
			await page.locator('dialog.neon-ask[open] [data-ask="yes"]').click().catch(() => {});
			continue;
		}
		const play = driver(g.id);
		let played = null;
		// A community game's pin moves by a registry-only pull request, which
		// cannot add a driver here (check-submission refuses other files) — and
		// a failure here blocks every deploy. So without one it must mount
		// offline and say ready (the SDK's `ready`); its play is not driven,
		// and the missing driver is an info line. Ours must have a driver.
		const readyOnly = G && !play && g.community;
		if (readyOnly) {
			const ready = await page.waitForSelector('.game-frame[data-ready="1"]', { timeout: 20_000 }).then(() => true, () => false);
			if (ready) played = "ready";
			else detail = "it never said ready (the SDK's `ready`)";
			console.log(`  info ${g.name}: no driver in test-pwa.mjs PLAY — checked that it mounts offline and says ready, not that it plays`);
		} else if (G && !play) detail = "no driver in test-pwa.mjs PLAY: add one";
		else if (G) played = await play(G).catch((err) => ((detail = err.message.split("\n")[0]), null));
		if (G && !played && !detail) detail = `stuck at ${JSON.stringify(await debug(G)).slice(0, 160)}`;
		check(`${g.name}: opens from the portal offline in SINGLE PLAYER and ${readyOnly ? "says ready" : "plays"} (mounted in ${(mountMs / 1000).toFixed(1)} s)`, !!played, detail);
		check(`${g.name}: …with every file it asked for on the device`, missed.length === 0, [...new Set(missed)].join(", "));
		check(`${g.name}: …without asking the room server`, refused.filter((u) => /\/ping(?:$|\?)/.test(u)).length === roomBefore);
		if (errors.length) check(`${g.name}: …with no page errors`, false, errors.join(" | ").slice(0, 200));
	}

	// A card's SINGLE PLAYER opens the game's table (Lokesh, 2026-12-06),
	// offline too: every game with bots, fixed seats included; a one-device
	// game starts at once.
	{
		const want = opened.filter((id) => { const g = catalog.find((x) => x.id === id); return g && !g.local && g.bots; });
		check(`offline, every SINGLE PLAYER of a game with bots showed its table (${want.length})`, want.length > 0 && JSON.stringify([...new Set(tables)].sort()) === JSON.stringify([...new Set(want)].sort()), `shown: ${tables.join(", ")}; want: ${want.join(", ")}`);
	}

	// PLAY SOMETHING (lib/portal.js quickPick), offline: the SINGLE PLAYER of
	// the popular game it picks, so it plays with the network cut like the card.
	{
		missed = [];
		errors = [];
		const roomBefore = refused.filter((u) => /\/ping(?:$|\?)/.test(u)).length;
		await page.goto(`${BASE}/index.html?page=games&tab=all`, { waitUntil: "domcontentloaded" });
		const quick = page.locator('[data-section="popular"] [data-quick]');
		const id = await quick.getAttribute("data-game", { timeout: 10_000 }).catch(() => null);
		const g = catalog.find((x) => x.id === id);
		let played = null;
		let detail = "";
		try {
			await quick.click();
			await page.waitForSelector(".game-frame", { timeout: 15_000 });
			played = await driver(id)(await gameFrame(page, 20_000));
		} catch (err) {
			detail = err.message.split("\n")[0];
		}
		// Single player: you and the game's bots only (Neon Survival seats none).
		const how = await page
			.evaluate(() => {
				const room = window.__party?.room;
				return { game: window.__party?.game, alone: !!room && room.getMembers().every((m) => m.id === room.selfId || m.id.startsWith("bot_")), table: !!document.querySelector(".quick-table") };
			})
			.catch(() => ({}));
		check(`PLAY SOMETHING offline: ${g?.name ?? id} in single player (you and its bots only), and it plays — no quick table on the way`, !!g && g.runtime !== "python" && (g.bots || g.local) && how.game === id && how.alone && !how.table && !!played, detail || JSON.stringify(how));
		check("…with every file it asked for on the device, and no room server", missed.length === 0 && refused.filter((u) => /\/ping(?:$|\?)/.test(u)).length === roomBefore, [...new Set(missed)].join(", "));
		if (errors.length) check("…with no page errors", false, errors.join(" | ").slice(0, 200));
	}

	// The Python half: one online play brings Pyodide; offline it plays after.
	for (const g of vendored ? python : []) {
		await ctx.unroute("**/*", disconnect);
		await ctx.setOffline(false);
		let G = await openSolo(g.id).catch(() => null);
		const online = G && (await until(G, (v) => Array.isArray(v.board), 90_000));
		check(`${g.name}: played once online (Pyodide downloads on first use)`, !!online);
		await ctx.route("**/*", disconnect);
		await ctx.setOffline(true);
		missed = [];
		G = await openSolo(g.id).catch(() => null);
		const played = G && (await ticTacToe(G));
		check(`${g.name}: …then plays offline`, !!played, G ? JSON.stringify(await debug(G)) : "did not mount");
		check(`${g.name}: …with every file it asked for on the device`, missed.length === 0, [...new Set(missed)].join(", "));
	}
	// Leave the page as the update checks below expect it: on the portal.
	await page.goto(`${BASE}/index.html`, { waitUntil: "domcontentloaded" });
}

await ctx.unroute("**/*", disconnect);
await ctx.setOffline(false);

// ------------------------------------------------- freshness while online
//
// The whole reason code is fetched network-first: an edit must reach a player
// who already has the old version cached, on the very next load. A cache-first
// worker would serve the stale copy instead, and nothing would say so.

console.log("\npwa: an update reaches a player who already has the old copy");
{
	const swFile = join(SITE, "sw.js");
	const swText = readFileSync(swFile, "utf8");
	const oldVersion = swText.match(/const VERSION = "([^"]+)"/)[1];
	const text = (path) => page.evaluate(async (p) => (await (await fetch(p)).text()).trim(), path);
	const keys = () => page.evaluate(() => caches.keys());
	const settle = async (ok, ms = 30_000) => {
		for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 300))) if (await ok()) return true;
		return false;
	};
	const update = () => page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.update().catch(() => {}));
	// A deploy publishes sw.js and version.json together (scripts/assemble.mjs).
	const publish = (version) => {
		writeFileSync(swFile, swText.replace(oldVersion, version));
		writeFileSync(join(SITE, "version.json"), JSON.stringify({ version }) + "\n");
	};
	const before = await text("lib/games.js");

	// A deploy that cannot be fetched whole (a file gone mid-deploy) must not
	// replace the snapshot this player has.
	const broken = oldVersion + "-broken";
	// A built chunk of a view the page has not opened yet (one the deploy
	// really ships: lib/ copies of bundled code are leftovers nothing loads).
	const chunk = globSync("app/Contribute-*.js", { cwd: SITE })[0];
	if (!chunk) throw new Error("no app/Contribute-*.js in the built site");
	const markdown = join(SITE, chunk);
	const markdownText = readFileSync(markdown, "utf8");
	rmSync(markdown);
	publish(broken);
	await update();
	await settle(async () => !(await page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())?.installing)), 15_000);
	const afterBroken = await keys();
	check("a deploy that cannot be fetched whole does not install", !afterBroken.includes(broken) && afterBroken.includes(oldVersion), afterBroken.join());
	// Withdraw the broken deploy before mending it. Chrome retries a failed
	// update on its own a second or so later (a fetch event's soft update):
	// with the file back and the broken sw.js still served, that retry
	// installed it, and swallowed the deploy below (2026-11-15, 2 runs in 4).
	publish(oldVersion);
	await new Promise((r) => setTimeout(r, 2000));
	await settle(async () => !(await page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())?.installing)), 15_000);
	writeFileSync(markdown, markdownText);

	writeFileSync(join(SITE, "lib", "games.js"), "// redeployed\n");
	check("one file changed alone is not mixed into the deploy the page runs (the snapshot holds)", (await text("lib/games.js")) === before);

	// Pyodide's cache from before it moved (sdk/v1/pyodide/ → sdk/pyodide/,
	// 2026-11-15): assemble.mjs hashes the path into RUNTIME's name, so the
	// old cache is not this worker's, and the next prune drops it.
	const runtimeName = swText.match(/const RUNTIME = "([^"]+)"/)[1];
	const pyDir = join(SITE, "sdk", "pyodide");
	if (existsSync(join(pyDir, "pyodide.asm.wasm"))) {
		const oldHash = createHash("sha256");
		for (const f of readdirSync(pyDir).sort()) oldHash.update(`\0${f}\0`).update(readFileSync(join(pyDir, f)));
		const oldRuntime = `arcade-pyodide-${oldHash.digest("hex").slice(0, 12)}`;
		check("the Python runtime's cache is renamed by the move (its path is in the hash)", runtimeName !== oldRuntime && /^arcade-pyodide-[0-9a-f]{12}$/.test(runtimeName), `${runtimeName} vs ${oldRuntime}`);
		await page.evaluate(async (n) => (await caches.open(n)).put("sdk/v1/pyodide/pyodide.asm.wasm", new Response("old")), oldRuntime);
	}
	const staleRuntime = (await keys()).find((k) => k.startsWith("arcade-pyodide-") && k !== runtimeName);

	// A real deploy changes sw.js too (scripts/assemble.mjs rehashes VERSION).
	const newVersion = oldVersion + "-next";
	publish(newVersion);
	await update();
	let st = null;
	const installed = await settle(async () => {
		st = await page.evaluate(async () => {
			const reg = await navigator.serviceWorker.getRegistration();
			return { installing: !!reg?.installing, waiting: !!reg?.waiting, active: reg?.active?.scriptURL, keys: await caches.keys() };
		});
		return !st.installing && !st.waiting && st.keys.includes(newVersion);
	});
	check("a new deploy installs as a whole new snapshot", installed, JSON.stringify(st));
	check("…while the open page keeps the deploy it was loaded from", (await text("lib/games.js")) === before && (await keys()).includes(oldVersion));
	await page.reload({ waitUntil: "domcontentloaded" });
	check("…and the next page load is the new deploy", (await text("lib/games.js")) === "// redeployed");
	// Pruned on a navigation once no open page uses it and its pins are past
	// their grace (sw.js PIN_GRACE_MS, 10 s).
	await new Promise((r) => setTimeout(r, 11_000));
	await page.reload({ waitUntil: "domcontentloaded" });
	const dropped = await settle(async () => !(await keys()).includes(oldVersion), 10_000);
	check("…after which the old snapshot is dropped", dropped, (await keys()).join());
	// Pyodide, cached by the Python game played above, is in a cache of its
	// own (sw.js RUNTIME) that a deploy leaving it alone does not prune.
	if (existsSync(join(SITE, "sdk", "pyodide", "pyodide.asm.wasm")))
		check("…while the Python runtime played once stays on the device", await page.evaluate(async () => !!(await caches.match("sdk/pyodide/pyodide.asm.wasm"))), (await keys()).join());
	if (staleRuntime) check("…and the cache from Pyodide's old address (sdk/v1/pyodide/) is dropped", !(await keys()).includes(staleRuntime), (await keys()).join());

	// UPDATE (the party's answer to "this page is an older version than the
	// party's", lib/pwa.js updateApp): one tap lands on the new deploy. A
	// plain reload is served the old snapshot until the new worker has
	// installed, so a player told to reload could meet the same refusal.
	const thirdVersion = oldVersion + "-third";
	writeFileSync(join(SITE, "lib", "games.js"), "// redeployed again\n");
	publish(thirdVersion);
	check("(before UPDATE the page still runs the deploy it loaded)", (await text("lib/games.js")) === "// redeployed");
	const reloaded = page.waitForEvent("load", { timeout: 60_000 }).then(() => true, () => false);
	await page.evaluate(() => void NeonArcade.updateApp());
	check("UPDATE reloads the page…", await reloaded);
	check("…into the new deploy, in one go", (await text("lib/games.js")) === "// redeployed again", await text("lib/games.js"));
}

// ------------------------------------------- a refresh is always the live deploy
//
// Lokesh, 2026-12-13: "even refreshing doesn't update the app … I don't ever
// want the app to be outdated". A reload used to be served the worker's own
// snapshot until the new deploy's ~850 files had installed in the background.
// Now each navigation asks version.json which deploy is live (sw.js "A
// refresh is always the live deploy"): behind it, the page and everything it
// loads later come from the network; the same, or no answer (offline, too
// slow), the snapshot. Here the new deploy's install is held back on purpose
// (one precached file never arrives until released), so nothing below can
// pass by waiting for the new worker.

console.log("\npwa: a refresh is always the live deploy");
{
	const swFile = join(SITE, "sw.js");
	const built = readFileSync(join(SITE_DIR, "sw.js"), "utf8");
	const baseVersion = built.match(/^const VERSION = "([^"]+)"/m)[1];
	// Its own context, installed from the build as it is: the checks above
	// leave the shared one several deploys deep, and a reload there was seen
	// reinstalling the worker whole (2026-12-18), which says nothing about
	// this.
	for (const f of ["sw.js", "version.json", "lib/games.js"]) cpSync(join(SITE_DIR, f), join(SITE, f));
	const current = baseVersion;
	const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3 });
	await ctx.addInitScript(() => {
		try {
			localStorage.setItem("neon.sw", "snapshot");
		} catch {}
	});
	const page = await ctx.newPage();
	await page.goto(`${BASE}/index.html`);
	const live = `${baseVersion}-live`;
	const text = (path) => page.evaluate(async (p) => (await (await fetch(p)).text()).trim(), path);
	const reg = () =>
		page.evaluate(async () => {
			const r = await navigator.serviceWorker.getRegistration();
			return { installing: !!r?.installing, waiting: !!r?.waiting, active: r?.active?.scriptURL ?? null, keys: await caches.keys() };
		});
	const settle = async (ok, ms = 30_000) => {
		for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 300))) if (await ok()) return true;
		return false;
	};
	await settle(async () => {
		const r = await reg();
		return !r.installing && !r.waiting && r.keys.includes(current) && (await page.evaluate(() => !!navigator.serviceWorker.controller));
	}, 120_000);
	const deployed = await text("lib/games.js");

	// Every same-origin request that reached the network, the worker's own included.
	let seen = [];
	const watch = (route) => {
		const u = new URL(route.request().url());
		if (u.origin === BASE) seen.push(u.pathname + u.search);
		return route.continue();
	};
	await ctx.route("**/*", watch);

	// (b) the same VERSION live: the snapshot, nothing asked of the network
	// but version.json (and the browser's own update check of sw.js). Preview
	// videos are the page's own business: sw.js never handles media.
	seen = [];
	await page.reload({ waitUntil: "load" });
	await page.waitForSelector(".game-card", { timeout: 15_000 }).catch(() => {});
	const asked = seen.filter((p) => !/\/(version\.json|sw\.js(\?.*)?)$/.test(p) && !/\.(?:webm|mp4)$/.test(p));
	check("the same deploy live: a reload is the snapshot, the network asked only version.json", seen.some((p) => p.endsWith("/version.json")) && asked.length === 0 && (await text("lib/games.js")) === deployed, `asked: ${asked.slice(0, 8).join(", ")}${seen.length ? "" : " (nothing seen)"}`);

	// The next deploy, published: the page's own HTML, lib/games.js, a game
	// frame and a file loaded on demand all change. Its install is held on
	// one precached file, so the old worker stays in charge throughout.
	let release;
	const held = new Promise((r) => (release = r));
	const hold = async (route) => {
		await held;
		await route.continue().catch(() => {});
	};
	await ctx.route("**/assets/placeholder.svg", hold);
	const originals = {};
	const change = (f, edit) => {
		const file = join(SITE, f);
		originals[f] ??= readFileSync(file, "utf8");
		writeFileSync(file, edit(readFileSync(file, "utf8")));
	};
	change("index.html", (t) => t.replace("</head>", `<meta name="neon-deploy" content="live"></head>`));
	change("lib/games.js", () => "// the live deploy\n");
	change("lib/qr-decode.js", (t) => `${t}\n;window.__neonDeploy = "live";\n`);
	change("frames/connect4.html", (t) => `${t}\n<!--neon-deploy live-->`);
	writeFileSync(swFile, built.replace(baseVersion, live));
	writeFileSync(join(SITE, "version.json"), JSON.stringify({ version: live }) + "\n");
	const htmlMark = () => page.evaluate(() => document.querySelector('meta[name="neon-deploy"]')?.content ?? null);

	// The page already open keeps its deploy, its later frames too.
	check("(the page open before the deploy keeps its snapshot: its game frame is the old one)", !(await text("frames/connect4.html")).includes("neon-deploy"));

	// (c) offline: the snapshot, as before. (Route abort: setOffline does not
	// reach the worker's own fetches.)
	const cut = (route) => route.abort("internetdisconnected");
	await ctx.route("**/*", cut);
	let ok = await page.reload({ waitUntil: "domcontentloaded" }).then(() => true, (e) => e.message.split("\n")[0]);
	const offlineCards = ok === true && (await page.waitForSelector(".game-card", { timeout: 15_000 }).then(() => true, () => "no .game-card"));
	check("offline with a newer deploy out: the snapshot opens, whole", offlineCards === true && (await htmlMark()) === null && (await text("lib/games.js")) === deployed, String(offlineCards === true ? await text("lib/games.js") : offlineCards));
	await ctx.unroute("**/*", cut);

	// (d) version.json too slow (a captive portal, one bar of signal): the
	// snapshot after sw.js LIVE_CHECK_MS (3 s), not a page that never opens.
	const slow = async (route) => {
		await new Promise((r) => setTimeout(r, 6000));
		await route.continue().catch(() => {});
	};
	await ctx.route("**/version.json", slow);
	const t0 = Date.now();
	ok = await page.reload({ waitUntil: "domcontentloaded" }).then(() => true, (e) => e.message.split("\n")[0]);
	const waited = Date.now() - t0;
	const slowCards = ok === true && (await page.waitForSelector(".game-card", { timeout: 15_000 }).then(() => true, () => "no .game-card"));
	check(`version.json not answering: the snapshot after the check's limit (${(waited / 1000).toFixed(1)} s)`, slowCards === true && waited >= 2500 && waited < 6000 && (await htmlMark()) === null && (await text("lib/games.js")) === deployed, String(slowCards));
	await ctx.unroute("**/version.json", slow);

	// (a) the next reload, the new worker still installing: the live deploy,
	// the page and everything it loads later.
	const mid = await reg();
	await page.reload({ waitUntil: "load" });
	await page.waitForSelector(".game-card", { timeout: 15_000 }).catch(() => {});
	const during = await reg();
	check("(the new deploy is still installing, held back on one file)", mid.installing || during.installing, JSON.stringify(during));
	check("a newer deploy out: the very next reload is it — the page itself…", (await htmlMark()) === "live");
	check("…its code (lib/games.js)", (await text("lib/games.js")) === "// the live deploy", await text("lib/games.js"));
	const frame = await text("frames/connect4.html");
	check("…a game frame it builds later (frames/<id>.html, as lib/bridge.js fetches it)", frame.includes("<!--neon-deploy live-->") && frame.startsWith("<!doctype html><!--neon-frame "));
	const qr = await page.evaluate(async () => {
		try {
			await NeonArcade.load("qr-decode");
			return window.__neonDeploy ?? "old";
		} catch (e) {
			return String(e.message);
		}
	});
	check("…and a library loaded on first use (qr-decode through lib/load.js)", qr === "live", qr);
	const oldCopy = await page.evaluate(async (v) => {
		const hit = await caches.match("lib/games.js", { cacheName: v });
		return hit ? (await hit.text()).trim() : null;
	}, current);
	check("…none of it stored under the old snapshot", oldCopy === deployed, String(oldCopy));

	// Released: the new worker installs, takes over, and the page it did not
	// load reads the new snapshot (the same deploy) for what it loads next.
	release();
	const took = await settle(async () => {
		const r = await reg();
		return !r.installing && !r.waiting && r.keys.includes(live) && /sw\.js/.test(r.active ?? "");
	}, 60_000);
	await ctx.unroute("**/assets/placeholder.svg", hold);
	check("once installed, the new worker takes over", took, JSON.stringify(await reg()));
	seen = [];
	check("…and the page it found open still reads the live deploy (from its snapshot now)", (await text("lib/games.js")) === "// the live deploy" && !seen.some((p) => p.endsWith("/lib/games.js")), seen.join(", "));
	seen = [];
	await page.reload({ waitUntil: "load" });
	await page.waitForSelector(".game-card", { timeout: 15_000 }).catch(() => {});
	const asked2 = seen.filter((p) => !/\/(version\.json|sw\.js(\?.*)?)$/.test(p) && !/\.(?:webm|mp4)$/.test(p));
	check("…and the next reload is its snapshot again: only version.json asked", (await htmlMark()) === "live" && asked2.length === 0, asked2.slice(0, 8).join(", "));
	await ctx.unroute("**/*", watch);

	for (const [f, t] of Object.entries(originals)) writeFileSync(join(SITE, f), t);
	await ctx.close();
}

// ------------------------------- an installed app upgrades from the release before
//
// The players with the most to lose from a deploy are the ones who already have
// the app: their phone runs the previous release's worker, and that code — not
// this checkout's — is what meets the new deploy. On 2026-12-11 that meeting
// broke installed apps: the old worker prunes on every navigation, so opening
// the app while the new snapshot was still downloading deleted it half-built,
// the install carried on into the deleted cache, and the new worker took over
// with no snapshot at all. Online it limped along on the network; offline (or
// on a bad link) the app opened to a blank page. Each check above upgrades a
// worker to itself, and installs too fast to be caught mid-way, so it passed.
//
// So: the previous release's sw.js (git, below) filled with this build's list,
// installed; then this build deployed over it, one of its files held back
// for a few seconds so the install is still running when the app is opened
// again; then the new snapshot must be whole, and open offline.
// The previous release: origin/main, or the commit before it when this is main
// (test.yml fetches both). NEON_UPGRADE_FROM names another.

console.log("\npwa: an installed app upgrades from the release before");
{
	const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
	const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
	let from = process.env.NEON_UPGRADE_FROM ?? null;
	let template = null;
	try {
		if (!from) from = git("rev-parse", "HEAD") === git("rev-parse", "origin/main") ? "origin/main^" : "origin/main";
		template = git("show", `${from}:sw.js`);
	} catch {}
	if (!template) {
		// Not to be skipped where it guards the deploy.
		check("the previous release's sw.js is in git (origin/main)", !process.env.CI, `no ${from}:sw.js`);
		console.log(`  info no ${from}:sw.js here — upgrading from this checkout's own worker instead`);
		template = readFileSync(join(ROOT, "sw.js"), "utf8");
		from = "this checkout";
	}
	const built = readFileSync(join(SITE_DIR, "sw.js"), "utf8"); // this build's, as assemble wrote it
	const version = built.match(/^const VERSION = "([^"]+)"/m)[1];
	const prevVersion = `${version}-previous`;
	const shellBlock = built.match(/const SHELL = \[[\s\S]*?\];/)[0];
	const shellCount = [...shellBlock.matchAll(/"(\.\/[^"]*)"/g)].length;
	// What assemble.mjs does to the template, with the previous release's code.
	const previous = template
		.replace(/^const VERSION = "[^"]*";.*$/m, `const VERSION = "${prevVersion}";`)
		.replace(/^const RUNTIME = "[^"]*";.*$/m, built.match(/^const RUNTIME = "[^"]*";.*$/m)[0])
		.replace(/const SHELL = \[[\s\S]*?\];/, shellBlock);
	// The update check above left its own deploy in the copy: back to the build.
	for (const f of ["sw.js", "version.json", "index.html", "lib/games.js", "lib/qr-decode.js", "frames/connect4.html"]) cpSync(join(SITE_DIR, f), join(SITE, f));
	writeFileSync(join(SITE, "sw.js"), previous);
	writeFileSync(join(SITE, "version.json"), JSON.stringify({ version: prevVersion }) + "\n");

	const up = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3 });
	await up.addInitScript(() => {
		try {
			localStorage.setItem("neon.sw", "snapshot");
			localStorage.setItem("neon.rs", "http://127.0.0.1:9");
		} catch {}
	});
	const app = await up.newPage();
	const reg = () =>
		app.evaluate(async () => {
			const r = await navigator.serviceWorker.getRegistration();
			const keys = await caches.keys();
			const sizes = {};
			for (const k of keys) sizes[k] = (await (await caches.open(k)).keys()).length;
			return { installing: !!r?.installing, waiting: !!r?.waiting, controlled: !!navigator.serviceWorker.controller, sizes };
		});
	const until = async (ok, ms) => {
		for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 250))) if (ok(await reg().catch(() => null) ?? {})) return true;
		return false;
	};
	await app.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
	check(`the previous release (${from}) installs and controls the app`, await until((s) => s.controlled && s.sizes?.[prevVersion] >= shellCount && !s.installing, 60_000), JSON.stringify(await reg().catch(() => null)));
	// Whole: the build's list and the community games' (importScripts).
	const whole = (await reg()).sizes[prevVersion];

	// The new deploy, with one precached file slow to arrive: its install is
	// still running when the app is opened again, as on a phone's data.
	writeFileSync(join(SITE, "sw.js"), built);
	cpSync(join(SITE_DIR, "version.json"), join(SITE, "version.json"));
	await up.route("**/assets/placeholder.svg", async (route) => {
		await new Promise((r) => setTimeout(r, 4000));
		await route.continue().catch(() => {});
	});
	await app.reload({ waitUntil: "domcontentloaded" }); // the browser's update check
	const caught = await until((s) => s.installing, 15_000);
	check("(the new deploy is installing when the app is opened again)", caught);
	await app.reload({ waitUntil: "domcontentloaded" }); // the old worker prunes here
	await until((s) => !s.installing && !s.waiting && s.sizes?.[version] != null, 60_000);
	await up.unroute("**/assets/placeholder.svg");
	let st = await reg();
	if (!st.sizes[version]) {
		// An install that found its snapshot gone fails and is retried on the
		// next update check: refused is fine, hollow is not.
		await app.reload({ waitUntil: "domcontentloaded" });
		await until((s) => !s.installing && !s.waiting && s.sizes?.[version] >= whole, 60_000);
		st = await reg();
	}
	check(`the new snapshot installs whole (${whole} files), not hollowed by the old worker's prune`, st.sizes[version] >= whole, JSON.stringify(st.sizes));

	// Opened with no network: the portal the app's code draws, not a blank page.
	await up.route("**/*", (route) => route.abort("internetdisconnected"));
	let detail = "";
	const opened = await app
		.goto(`${BASE}/`, { waitUntil: "domcontentloaded" })
		.then((res) => res?.ok() || ((detail = `status ${res?.status()}`), false))
		.catch((err) => ((detail = err.message.split("\n")[0]), false));
	const drawn = opened && (await app.waitForSelector(".game-card", { timeout: 10_000 }).then(() => true, () => ((detail = "no .game-card"), false)));
	check("…and the upgraded app opens offline to its game cards", drawn, detail);
	await up.close();
	writeFileSync(join(SITE, "sw.js"), built);
}

// ------------------------------------------------- the app does not start
//
// index.html's boot watch: a bundle that will not load, throws as it starts,
// or never renders shows a plain screen with RELOAD instead of a blank or
// dead page; online it heals once first (the worker and the arcade's
// snapshots go, one reload) and never loops; each incident is reported to
// our own server — here a stand-in that keeps what it is sent.
console.log("\npwa: when the app does not start");
{
	const { createServer } = await import("node:http");
	const reports = [];
	const sink = createServer((req, res) => {
		let b = "";
		req.on("data", (d) => (b += d));
		req.on("end", () => {
			if (req.method === "POST" && req.url === "/api/errors") {
				try {
					reports.push(JSON.parse(b));
				} catch {}
			}
			res.writeHead(200, { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json" });
			res.end("{}");
		});
	});
	await new Promise((r) => sink.listen(0, "127.0.0.1", r));
	const RS = `http://127.0.0.1:${sink.address().port}`;
	const html = readFileSync(join(SITE, "index.html"), "utf8");
	const main = html.match(/<script type="module"[^>]*src="\.\/(app\/[^"]+\.js)"/)?.[1];
	if (!main) throw new Error("no module script in the built index.html");
	const isMain = (u) => new URL(u).pathname.endsWith("/" + main);
	const settle = async (ok, ms) => {
		for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) if (await ok()) return true;
		return false;
	};
	/** A phone with the deployed strategy, reporting to the stand-in; `heal`: when it last healed. */
	const fresh = async ({ heal = null, ...opts } = {}) => {
		const c = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, ...opts });
		await c.addInitScript(
			([rs, heal]) => {
				try {
					localStorage.setItem("neon.sw", "snapshot");
					localStorage.setItem("neon.rs", rs);
					if (heal && !sessionStorage.getItem("t.healSet")) {
						localStorage.setItem("neon.heal", String(Date.now()));
						sessionStorage.setItem("t.healSet", "1");
					}
				} catch {}
			},
			[RS, heal],
		);
		const p = await c.newPage();
		const navs = { n: 0 };
		p.on("framenavigated", (f) => f === p.mainFrame() && navs.n++);
		return { c, p, navs };
	};
	const screen = (p) =>
		p.evaluate(() => {
			const box = document.querySelector(".boot-fail");
			if (!box) return null;
			const b = box.getBoundingClientRect();
			const btn = box.querySelector("button")?.getBoundingClientRect();
			return { text: box.querySelector("p")?.textContent, button: box.querySelector("button")?.textContent ?? null, full: b.width === innerWidth && b.height === innerHeight, btnH: btn ? Math.round(btn.height) : 0, bg: getComputedStyle(box).backgroundColor, ink: getComputedStyle(box).color, sideways: document.documentElement.scrollWidth > innerWidth };
		});

	// 1. An installed app whose snapshot lost the bundle, and the network 404s it.
	{
		const { c, p, navs } = await fresh();
		await p.goto(`${BASE}/index.html`);
		await p.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 20_000 }).catch(() => {});
		const version = readFileSync(join(SITE, "sw.js"), "utf8").match(/const VERSION = "([^"]+)"/)[1];
		await settle(() => p.evaluate(async (v) => (await caches.has(v)) && (await (await caches.open(v)).keys()).length > 100, version), 30_000);
		await p.evaluate(async ([v, m]) => (await caches.open(v)).delete(new URL(m, location.href).href), [version, main]);
		const gone = (u) => isMain(u.href);
		await c.route(gone, (r) => r.fulfill({ status: 404, body: "gone" }));
		reports.length = 0;
		navs.n = 0;
		await p.goto(`${BASE}/?page=games&tab=all&q=secret-word#token=abcdefghijklmnopqrstuvwxyz0123456789`).catch(() => {});
		const shown = await settle(async () => (await screen(p).catch(() => null))?.button === "RELOAD", 25_000);
		await p.waitForTimeout(4000); // a loop would reload again by now
		const s = await screen(p);
		check("a bundle that will not load: the recovery screen, with RELOAD, over the whole phone", shown && s?.text === "Something went wrong loading the arcade." && s.full && s.btnH >= 44 && !s.sideways, JSON.stringify(s));
		check("…after healing once (one reload), and no loop", navs.n === 2, `navigations: ${navs.n}`);
		const left = await p.evaluate(async () => ({ caches: (await caches.keys()).filter((k) => /^arcade-/.test(k)), workers: (await navigator.serviceWorker.getRegistrations()).length }));
		check("…the heal took the worker and the arcade's snapshots", left.caches.length === 0 && left.workers === 0, JSON.stringify(left));
		const boot = reports.filter((r) => r.kind === "boot" && r.fatal);
		const said = JSON.stringify(reports);
		check("…reported: the heal, then the failure after it, with the page kind, the build, the browser and the worker", boot.length === 2 && boot[0].healing === true && boot[1].healing === false && boot[0].page === "games" && boot[0].build === main.split("/").pop().replace(/\.js$/, "") && boot[0].sw === version && /^Chrome \d+ \w+/.test(boot[0].ua) && boot[0].online === true, said.slice(0, 600));
		check("…and nothing of the address but its page kind (no query, no token)", !/secret-word|abcdefghij|tab=all/.test(said), said.slice(0, 600));
		for (const scheme of ["light", "dark"]) {
			await p.emulateMedia({ colorScheme: scheme });
			let t = null;
			let body = null;
			// Read once the switch has settled (a theme change may ease the colours).
			await settle(async () => {
				t = await screen(p);
				body = await p.evaluate(() => getComputedStyle(document.body).backgroundColor);
				return t?.bg === body;
			}, 3000);
			check(`…in the ${scheme} theme it is the page's own background and ink`, t && t.bg === body && t.bg !== "rgba(0, 0, 0, 0)" && t.ink !== t.bg, JSON.stringify({ t, body }));
		}
		await c.unroute(gone);
		await p.locator(".boot-fail button").click();
		// The app's own nav (lib/nav.js), not the static first frame's.
		const back = await p.locator("[data-nav] .site-tab.is-on").waitFor({ timeout: 20_000 }).then(() => true, () => false);
		check("RELOAD, the bundle back: the arcade starts, the screen gone", back && !(await p.locator(".boot-fail").count()));
		// Settings: "Send error reports", on unless turned off, per device.
		await p.locator(".site-menu-btn").click();
		await p.locator(".site-menu .acct-theme").click();
		const on = p.locator('[data-setting="errors-on"]');
		const wasOn = await on.getAttribute("aria-pressed", { timeout: 10_000 }).catch(() => null);
		await p.locator('[data-setting="errors-off"]').click();
		const n = reports.length;
		await p.evaluate(() => NeonArcade.reportError("error", new Error("after turning reports off")));
		await p.waitForTimeout(1000);
		const fits = await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
		check("Settings has \"Send error reports\", on by default; Off sends nothing more", wasOn === "true" && (await p.evaluate(() => localStorage.getItem("neon.errors"))) === "0" && reports.length === n && fits, JSON.stringify({ wasOn, n, now: reports.length, fits }));
		await c.close();
	}

	// 2. A bundle that throws as it starts: no worker in the way.
	{
		const { c, p, navs } = await fresh({ serviceWorkers: "block" });
		await c.route((u) => isMain(u.href), (r) => r.fulfill({ status: 200, contentType: "text/javascript", body: 'throw new Error("boom on boot");' }));
		reports.length = 0;
		await p.goto(`${BASE}/index.html`).catch(() => {});
		const shown = await settle(async () => (await screen(p).catch(() => null))?.button === "RELOAD", 25_000);
		await p.waitForTimeout(3000);
		check("a bundle that throws as it starts: the recovery screen, after one heal, no loop", shown && navs.n === 2, `navigations: ${navs.n}`);
		check("…and the error itself is reported", reports.some((r) => r.kind === "error" && /boom on boot/.test(r.message)) && reports.some((r) => r.kind === "boot" && /threw/.test(r.message)), JSON.stringify(reports).slice(0, 600));
		await c.close();
	}

	// 3. A bundle that runs and never starts the app: the watch's 8 s. Healed
	// a minute ago, so no heal now: the screen at once, no reload.
	{
		const { c, p, navs } = await fresh({ serviceWorkers: "block", heal: true });
		await c.route((u) => isMain(u.href), (r) => r.fulfill({ status: 200, contentType: "text/javascript", body: "export {};" }));
		reports.length = 0;
		const t0 = Date.now();
		await p.goto(`${BASE}/index.html`);
		const shown = await settle(async () => (await screen(p).catch(() => null))?.button === "RELOAD", 15_000);
		const after = Date.now() - t0;
		check("an app that never starts: the screen after the watch's 8 s, not before", shown && after >= 7500 && navs.n === 1, `after ${after} ms, navigations: ${navs.n}`);
		check("…reported as not started, not healed (healed lately)", reports.some((r) => r.kind === "boot" && /did not start/.test(r.message) && r.healing === false), JSON.stringify(reports).slice(0, 400));
		await c.close();
	}
	sink.close();
}

await browser.close();

// ------------------------------------------------- what Chrome itself thinks
//
// Everything above is this script's opinion of the rules. This is the browser's,
// and the two are not the same thing: the manifest once listed the SVG icon
// alongside the PNGs, passed every check written here, and was refused by Chrome
// anyway — an icon with `sizes: "any"` gets selected as *the* install icon and
// then rejected, taking the perfectly good PNGs next to it down with it. Nothing
// visible said so. Ask the browser.

console.log("\npwa: Chrome's own verdict");
{
	// A persistent profile, because "in-incognito" is itself a blocker and every
	// throwaway Playwright context is incognito.
	const profile = mkdtempSync(join(tmpdir(), "pwa-profile-"));
	const ctx2 = await chromium.launchPersistentContext(profile, {
		executablePath: chromePath(),
		args: ["--no-sandbox"],
		headless: true,
	});
	const p2 = ctx2.pages()[0] ?? (await ctx2.newPage());
	await p2.goto(`${BASE}/index.html`);
	const controlled = await p2
		.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 20_000 })
		.then(() => true, () => false);
	const cdp = await ctx2.newCDPSession(p2);

	const manifestVerdict = await cdp.send("Page.getAppManifest");
	check(
		"Chrome parses the manifest without complaint",
		(manifestVerdict.errors ?? []).length === 0,
		JSON.stringify(manifestVerdict.errors),
	);

	// Chrome's verdict follows its own fetches (the manifest, its icons, the
	// worker's fetch handler): asked until it has nothing against, for 20 s,
	// instead of once after a fixed 2.5 s. An error that stays is reported.
	let { installabilityErrors } = await cdp.send("Page.getInstallabilityErrors");
	for (const end = Date.now() + 20_000; installabilityErrors.length && Date.now() < end; ) {
		await p2.waitForTimeout(250);
		({ installabilityErrors } = await cdp.send("Page.getInstallabilityErrors"));
	}
	if (!controlled) console.log("  note: the page was not controlled by the service worker within 20 s");
	check(
		"Chrome finds nothing standing in the way of installing",
		installabilityErrors.length === 0,
		installabilityErrors
			.map((e) => e.errorId + (e.errorArguments?.length ? ` (${JSON.stringify(e.errorArguments)})` : ""))
			.join(", "),
	);
	await ctx2.close();
}

cleanup();
console.log(failures ? `\n${failures} failure(s)` : "\nall pwa checks passed");
process.exit(failures ? 1 : 0);
