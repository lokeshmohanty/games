#!/usr/bin/env node
/**
 * test-worker.mjs — the real room server, under `wrangler dev`, with real
 * browsers.
 *
 *   node scripts/test-worker.mjs        (or: just test-worker)
 *
 * test-room.mjs drives the client against an in-page mock, which is one
 * page's private server: two pages can never meet through it. This suite
 * starts worker/ under `wrangler dev` itself and points separate browser
 * contexts at it, so everything that needs two browsers *and* a server —
 * a code link into a live party, a rejoin nobody answers, a leave racing
 * the navigation that follows it — runs end to end:
 *
 *   1. guessing different codes from one IP is blocked (IpGate), and a
 *      second IP is not;
 *   2. NEW PARTY and GAMES really release the seat before navigating;
 *   3. the reconnect screen after a rejoin nobody answered: RETRY and
 *      START A NEW PARTY both work;
 *   4. a `#c=` link opened in a tab with a live party asks first;
 *   5. a classic-invite join drops an old party's rejoin token;
 *   6. a reconnect with the room server unreachable keeps the token and
 *      offers RETRY, which works once the server is back;
 *   7. a second tab with the same rejoin token takes the seat once — the
 *      first stands down and says so, rather than the two trading it.
 *   8. a leave owed mid-redial is a `release`: it never takes the seat
 *      from another tab holding it live (it used to join, and 4409 it).
 *   9. a party behind one shared address (a LAN party, a carrier's CGNAT)
 *      whose address has spent every dial on typos still reloads into its
 *      seats — members re-dial on their passes — and that address still
 *      hosts party after party (`/room/new`, capped only at HOST_ROOMS).
 *  10. a guest who reloads mid-game comes back to the same game — the
 *      position, the canvas, and its own sealed bid, so the audit at the
 *      end does not call it a cheat (Neon Bid, Neon Survival, Draw & Guess).
 *  11. a turn game whose player to move lost connection says so, then
 *      the host decides (WAIT / SKIP TURN / END GAME).
 *  12. moving on (the portal's START A PARTY, a code link) hands the old
 *      seat back — unless another tab holds it live — a code link to your
 *      own party reconnects the seat, and going offline says so.
 *  13. a game page opens a party (code, quick start, START GAME), and a
 *      reload mid-game rejoins it; another game page moves on.
 *  14. the host goes mid-game: in each game the heir carries it on from
 *      what everyone was sent (a game that cannot ends with a word).
 *  15. a page in Chrome's back/forward cache never strands its seat: the
 *      SINGLE PLAYER after it starts at once, the seat is given back, and
 *      Back into the cached page starts over (bfcache on, as on a phone).
 *  16. a link to another party opened in a new tab beside the old party's
 *      (live, or frozen): JOIN HERE leaves the old one and joins the new;
 *      START A PARTY in a new tab: START HERE leaves it and hosts one.
 *
 * Wrangler comes from $WRANGLER (a command line), else `wrangler` on PATH,
 * else `nix shell nixpkgs#wrangler` (npx wrangler cannot link workerd on
 * NixOS). If it cannot start, the suite says so and exits 0 — it is not in
 * the default `just test`, for exactly that dependency.
 *
 * Every node-side probe sends its own CF-Connecting-IP, which `wrangler dev`
 * passes through, so probes never share a rate-limit bucket with each other
 * or with the browsers. State is persisted to a fresh temp dir per run, and
 * the member-pass key is a fresh random `--var ROOM_PASS_KEY` per run (a
 * worker/.dev.vars, if there is one, is overridden by it).
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { gameFrame, passTable, readyToClick, serve } from "./serve.mjs";
import { loadPlaywright } from "./playwright.mjs";

const ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), "..");
// Served, not file://: framed games are fetched and inlined by the shell.
const SITE = await serve(8738);
const PARTY = SITE.url("?party");
// The games that come from lokeshmohanty/web-games (registry/) carry
// their owner in their id.
const COMMUNITY = ["draw-guess", "sudoku"];
const gid = (g) => (COMMUNITY.includes(g) ? `lokeshmohanty/${g}` : g);
/** The page's game frame, once its game is up (scripts/serve.mjs). */
const inGame = (page) => gameFrame(page, TIMEOUT);
/**
 * Draw & Guess's first game opens on the host's word-set picker (START), and
 * each round on the drawer's three words: press whichever is on `pages`,
 * until somebody draws (or `ms` pass).
 */
async function dgToDrawing(pages, ms = TIMEOUT) {
	for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) {
		for (const p of pages) {
			const f = await frameNow(p);
			if (!f) continue;
			if ((await f.evaluate(() => window.__game.handle?.debug?.()?.phase).catch(() => null)) === "drawing") return true;
			await f.evaluate(() => (document.querySelector(".dg-choice") ?? [...document.querySelectorAll(".dg-start")].find((b) => b.checkVisibility?.() ?? !!b.offsetParent))?.click()).catch(() => {});
		}
	}
	return false;
}
/** The page's game frame right now, or null — for polling. */
async function frameNow(page) {
	for (const f of page.frames()) {
		if (f === page.mainFrame()) continue;
		try {
			if (await f.evaluate(() => !!window.__game?.handle)) return f;
		} catch {}
	}
	return null;
}
/** The running game's debug() on `page`, or null. */
async function gameDebug(page) {
	const f = await frameNow(page);
	return f ? f.evaluate(() => window.__game.handle?.debug?.() ?? null).catch(() => null) : null;
}
/** `game` is the party's game on `page`, and up in its frame. */
const gameMounted = (page, game) =>
	page
		.waitForFunction((id) => window.__party?.game === id, gid(game), { timeout: TIMEOUT })
		.then(() => inGame(page))
		.then((f) => f.waitForFunction(() => !!window.__game.handle, null, { timeout: TIMEOUT }))
		.then(() => true, () => false);
/**
 * Press a button in a game frame. Not a mouse click: a sandboxed frame is its
 * own process, and on a background page a raw click lands on the <iframe>.
 */
const tap = (locator) => locator.evaluate((b) => b.click());
/**
 * Past a game's setup on friends' first match (Neon Fission and Neon Bid ask
 * their options then; Lokesh, 2026-11-24): the host STARTs on
 * the defaults. A game, or a pinned version of one, with no setup: nothing.
 */
async function pastSetup(page, ...others) {
	const F = await inGame(page);
	// Decided as soon as the game says where it is, so a game with no setup
	// loses no time (a race left alone ends in seconds).
	const phase = await F.waitForFunction(() => {
		const d = window.__game?.handle?.debug?.();
		if (!d || (d.match === null && !("phase" in d))) return null; // no view yet
		if (!("phase" in d)) return "none"; // no setup in this version
		return d.phase == null || d.phase === "waiting" ? null : d.phase;
	}, null, { timeout: 15_000 }).then((h) => h.jsonValue(), () => null);
	if (phase !== "setup") return;
	const start = F.locator(".nf-start, .nb-start").first();
	await start.waitFor({ timeout: TIMEOUT });
	await tap(start);
	// Started on every phone named (an heir's copy too) before anything else happens.
	for (const p of [page, ...others]) await (await inGame(p)).waitForFunction(() => window.__game.handle.debug().phase !== "setup", null, { timeout: TIMEOUT });
}
const TIMEOUT = 40_000;
// room-join's JOIN_ANSWER_MS (30s) plus the reconnect's own dial and margin.
const NO_ANSWER_WAIT = 50_000;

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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------ the server

/** A port nothing is listening on, so a second run never collides. */
const freePort = () =>
	new Promise((done, fail) => {
		const srv = createServer();
		srv.on("error", fail);
		srv.listen(0, "127.0.0.1", () => {
			const { port } = srv.address();
			srv.close(() => done(port));
		});
	});

function onPath(bin) {
	return (process.env.PATH ?? "").split(":").some((d) => d && existsSync(join(d, bin)));
}

/** Start `wrangler dev`; resolves { base, stop } or null when it cannot. */
async function startWrangler() {
	const port = await freePort();
	const inspector = await freePort();
	const state = mkdtempSync(join(tmpdir(), "neon-room-"));
	const args = [
		"dev",
		"--port", String(port),
		"--ip", "127.0.0.1",
		"--inspector-port", String(inspector),
		"--persist-to", state,
		"--var", `ROOM_PASS_KEY:${randomBytes(32).toString("base64url")}`,
	];
	const [cmd, ...pre] = process.env.WRANGLER
		? process.env.WRANGLER.split(/\s+/)
		: onPath("wrangler")
			? ["wrangler"]
			: ["nix", "shell", "nixpkgs#wrangler", "-c", "wrangler"];
	let log = "";
	let exited = false;
	const child = spawn(cmd, [...pre, ...args], {
		cwd: join(ROOT, "worker"),
		detached: true, // its own process group: nix → wrangler → workerd all go together
		stdio: ["ignore", "pipe", "pipe"],
		env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" },
	});
	child.stdout.on("data", (d) => (log += d));
	child.stderr.on("data", (d) => (log += d));
	child.on("error", (err) => ((exited = true), (log += String(err))));
	child.on("exit", () => (exited = true));
	const stop = () => {
		try {
			process.kill(-child.pid, "SIGTERM");
		} catch {}
		rmSync(state, { recursive: true, force: true });
	};
	const base = `http://127.0.0.1:${port}`;
	// nix may have to fetch wrangler the first time; after that it is seconds.
	const deadline = Date.now() + 180_000;
	while (Date.now() < deadline && !exited) {
		try {
			if ((await fetch(base + "/not-a-room")).status === 404) return { base, stop };
		} catch {}
		await sleep(500);
	}
	stop();
	console.log(`skip: wrangler dev did not start (${cmd} ${pre.join(" ")}).`);
	console.log(log.split("\n").slice(-15).join("\n"));
	return null;
}

const server = await startWrangler();
if (!server) process.exit(0);
const WS = server.base.replace(/^http/, "ws");
console.log(`room server: ${server.base}`);

/**
 * One exchange with the server from node, as `ip`: send `msg` to room
 * `code`, resolve the first reply (or "closed"/"error"), then hang up.
 */
let probeIp = 0;
const freshIp = () => `10.9.${Math.floor(++probeIp / 250)}.${probeIp % 250}`;
function call(code, msg, ip = freshIp()) {
	return new Promise((done) => {
		const ws = new WebSocket(`${WS}/room/${code}`, { headers: { "CF-Connecting-IP": ip } });
		const timer = setTimeout(() => done({ t: "timeout" }), 8000);
		ws.onopen = () => ws.send(JSON.stringify({ code, ...msg }));
		ws.onmessage = (e) => {
			clearTimeout(timer);
			done(JSON.parse(e.data));
			ws.close();
		};
		ws.onerror = () => {
			clearTimeout(timer);
			done({ t: "error", reason: "socket" });
		};
	});
}
/**
 * Host a room from node as `ip`: `/room/new`, then `host`. Resolves the
 * reply (`{t:"room", code, pass, exp}`), or an error, then hangs up — the
 * claim outlives the socket.
 */
function hostCall(ip = freshIp(), id = "h" + Math.random().toString(36).slice(2, 8)) {
	return new Promise((done) => {
		const ws = new WebSocket(`${WS}/room/new`, { headers: { "CF-Connecting-IP": ip } });
		const timer = setTimeout(() => done({ t: "timeout" }), 8000);
		ws.onopen = () => ws.send(JSON.stringify({ t: "host", id, secret: "s" + id }));
		ws.onmessage = (e) => {
			clearTimeout(timer);
			done({ ...JSON.parse(e.data), id });
			ws.close();
		};
		ws.onerror = () => {
			clearTimeout(timer);
			done({ t: "error", reason: "socket" });
		};
	});
}
/**
 * Does `code` still hold a claim for `id`? A join as `id` with a secret
 * nobody has answers id-taken if the claim is held, "joined" if the seat
 * is free, no-room if the room is gone with it.
 */
const claimOf = async (code, id) => (await call(code, { t: "join", id, secret: "probe-" + Math.random() })).reason ?? "free";
/**
 * What an upgrade to room `code` as `ip` got: 101 when a room took the
 * socket, 429 when the routing Worker refused it past the dial budget.
 * A refusal is a socket too — the Worker accepts it itself, says
 * `{t:"error", reason:"blocked"}` and hangs up 4429 (worker/index.js
 * `refusal`), since a browser never sees an HTTP status. So: open, send
 * a `leave` (a room answers an unbound socket's leave by closing it 1000,
 * charging and binding nothing), and read which came back.
 */
const upgradeStatus = (code, ip, query = "") =>
	new Promise((done) => {
		const ws = new WebSocket(`${WS}/room/${code}${query}`, { headers: { "CF-Connecting-IP": ip } });
		let said = null;
		const timer = setTimeout(() => (ws.close(), done("timeout")), 8000);
		ws.onopen = () => ws.send(JSON.stringify({ t: "leave" }));
		ws.onmessage = (e) => (said ??= JSON.parse(e.data));
		ws.onclose = (e) => {
			clearTimeout(timer);
			if (said?.reason === "blocked" && e.code === 4429) done(429);
			else if (!said && e.code === 1000) done(101);
			else done(`${e.code} ${JSON.stringify(said)}`);
		};
		ws.onerror = () => {};
	});

// ------------------------------------------------------------ the browsers

const { chromium } = loadPlaywright();
const browser = await chromium.launch({
	executablePath: chromePath(),
	args: ["--no-sandbox", "--autoplay-policy=no-user-gesture-required"],
});

/**
 * A fresh browser context — its own localStorage, so its own rejoin token
 * — with every page in it pointed at the local server. Set by init script
 * rather than `?rs=`, because NEW PARTY navigates to `./?fresh=1`
 * and would drop the query, and land on the deployed server.
 */
// Each person is its own address to the server (wrangler dev passes
// CF-Connecting-IP through), as people mostly are — except in section 9,
// which puts a whole party behind one (`ip`).
let personIp = 0;
async function person(tag, ip = `10.77.0.${++personIp}`) {
	const context = await browser.newContext({
		viewport: { width: 390, height: 844 },
		extraHTTPHeaders: { "CF-Connecting-IP": ip },
	});
	// The extra header makes the cross-origin GET /ping non-simple, so the
	// browser sends a CORS preflight the worker does not answer; with a
	// route installed, Playwright fulfils preflights itself.
	await context.route("**/ping", (route) => route.continue());
	await context.addInitScript((rs) => {
		try {
			localStorage.setItem("neon.rs", rs);
		} catch {}
		// Who opens rotates and a run's first match draws at random
		// (lib/sdk-managed.js nextFirst): these checks expect the first seat to
		// open, so the draw is pinned (tests only; test-managed tests the rule).
		window.NeonArcade = window.NeonArcade || {};
		window.NeonArcade.firstDraw = () => 0;
	}, server.base);
	const page = await context.newPage();
	page.on("pageerror", (err) => {
		console.log(`  FAIL page error on ${tag}: ${err.message}`);
		failures++;
	});
	// What the page said, for a failure's details (dump).
	page.__tag = tag;
	page.__log = [];
	page.on("console", (m) => {
		page.__log.push(`${((performance.now() / 1000) | 0)}s ${m.type()}: ${m.text().slice(0, 240)}`);
		if (page.__log.length > 60) page.__log.shift();
	});
	return page;
}

/** A page's room and recent console, printed when a join fails (CI has no other window). */
async function dump(page) {
	const state = await page
		.evaluate(() => {
			const r = window.__party?.room;
			return {
				status: document.querySelector(".lobby-status")?.textContent ?? null,
				sub: document.querySelector(".lobby-sub")?.textContent ?? null,
				token: localStorage.getItem("neon.room"),
				room: r && { self: r.selfId, host: r.hostId(), closed: r.closed, links: r.directPeers(), pending: [...r.pending.keys()], refusals: r.refusals, members: r.getMembers().map((m) => m.id) },
			};
		})
		.catch((err) => String(err));
	console.log(`    [${page.__tag}] ${JSON.stringify(state)}`);
	for (const line of page.__log.slice(-25)) console.log(`    [${page.__tag}] ${line}`);
}

const token = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("neon.room") || "null"));
const members = (page) => page.locator(".party-member").count();

/** Wait until `page`'s roster shows `n` members. */
async function waitForMembers(page, n) {
	try {
		await page
			.locator(".party-member")
			.nth(n - 1)
			.waitFor({ timeout: TIMEOUT });
		return true;
	} catch {
		return false;
	}
}

/**
 * Host a party through the room server; resolves its token. `?fresh=1`,
 * as NEW PARTY uses, so a token left by an earlier step is not reconnected.
 */
async function host(page) {
	await page.goto(PARTY + "&fresh=1");
	await page.locator(".party-code-digits").waitFor({ timeout: TIMEOUT });
	return token(page);
}

/** Join `code` by link, as a newcomer would. */
async function joinByCode(page, code) {
	await page.goto("about:blank");
	await page.goto(`${PARTY}#c=${code}`);
	return waitForMembers(page, 2);
}

/** The next in-page question's text (NeonArcade.ask), answered with `accept`; "(no dialog)" if none. */
const nextDialog = async (page, accept) => {
	const dlg = page.locator("dialog.neon-ask[open]");
	const shown = await dlg
		.waitFor({ timeout: 5000 })
		.then(() => true)
		.catch(() => false);
	if (!shown) return "(no dialog)";
	const text = (await dlg.locator("p").textContent()) ?? "";
	await dlg.locator(`[data-ask="${accept ? "yes" : "no"}"]`).click();
	return text;
};

/**
 * Make `page` deaf to the room server's "offer to them" duty: its offers
 * are dropped on the way out. A party that is alive and well but answers
 * nobody — the one way to get a rejoin's no-answer while the party still
 * exists to RETRY into.
 */
const muteOffers = (page, muted) =>
	page.evaluate((m) => {
		if (!window.__muteInstalled) {
			window.__muteInstalled = true;
			const send = WebSocket.prototype.send;
			WebSocket.prototype.send = function (data) {
				if (window.__muted && typeof data === "string" && /"t":"(offer|answer)"/.test(data)) return;
				return send.call(this, data);
			};
		}
		window.__muted = m;
	}, muted);

/** Is `page` in a party with a host and a link? */
const inParty = (page) =>
	page.evaluate(() => {
		const r = window.__party?.room;
		return !!r && !r.closed && r.hostId() !== null && r.directPeers().length > 0;
	});
async function waitInParty(page, ms = TIMEOUT) {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (await inParty(page)) return true;
		await sleep(250);
	}
	return false;
}

try {
	// ------------------------------------------------- 1. the guess limit
	console.log("\nworker: guessing different codes is limited per IP");
	{
		const guesser = "10.66.0.1";
		const answers = [];
		for (let i = 0; i < 10; i++) answers.push((await call(String(710000 + i), { t: "join", id: "x", secret: "y" }, guesser)).reason);
		check("ten different codes: no-room each", answers.every((r) => r === "no-room"), answers.join());
		// Every wrong guess also spent its upgrade's dial, and the two
		// budgets are equal (worker/hub.js DIAL_FAILS), so the eleventh is
		// refused at the upgrade, before any room object is touched.
		const eleventh = await upgradeStatus("710010", guesser);
		check("the eleventh code, a different room again, is refused (429)", eleventh === 429, String(eleventh));
		// Refused means refused for a live code too.
		const live = await hostCall("10.66.0.9");
		check("(a live room to find)", live.t === "room", JSON.stringify(live));
		const found = await upgradeStatus(live.code, guesser);
		check("the guesser cannot reach even the right code", found === 429, String(found));
		const other = await call("710011", { t: "join", id: "x", secret: "y" }, "10.66.0.2");
		check("a second IP is unaffected", other.reason === "no-room", JSON.stringify(other));
		const friend = await call(live.code, { t: "join", id: "f", secret: "f" }, "10.66.0.3");
		check("and joins the live room", friend.t === "joined", JSON.stringify(friend));
		// The probe is plain HTTP, answered by the routing Worker: no room
		// object, no gate, so it can never be limited.
		const probe = await fetch(`${WS.replace(/^ws/, "http")}/ping`, { headers: { "CF-Connecting-IP": guesser } });
		check("the reachability probe is never limited", probe.status === 204, String(probe.status));
		check("and is readable cross-origin", probe.headers.get("access-control-allow-origin") === "*");
	}

	// ----------------------------------- 2. a leave lands before navigating
	console.log("\nworker: NEW PARTY and GAMES release the seat before navigating");
	{
		// Over loopback the unwaited leave has not been seen to get lost
		// (the second half measures it); over a real network an unload can
		// still beat the frame out, and nothing local can emulate that —
		// DevTools latency delays the handshake, not frames. So the
		// assertion is the guarantee: the page does not go until the
		// server's close has acknowledged the leave.
		const ROUNDS = 4;
		let released = 0;
		let racedLost = 0;
		let page;
		for (let round = 0; round < ROUNDS * 2; round++) {
			// A person per half, so each half starts from a clean page.
			if (round % ROUNDS === 0) page = await person("leaver" + round);
			const portal = round % 2 === 1;
			const raced = round >= ROUNDS; // second half: without the wait
			const t = await host(page);
			if (raced) {
				// What the code did before roomSettled existed: close the
				// socket right after the leave and navigate at once. Measured,
				// not asserted — it shows what the wait is for.
				await page.evaluate(() => {
					NeonArcade.roomSettled = async () => {};
					const send = WebSocket.prototype.send;
					WebSocket.prototype.send = function (data) {
						send.call(this, data);
						if (String(data).includes('"t":"leave"')) this.close();
					};
				});
			}
			const dialog = nextDialog(page, true);
			await page.locator(portal ? "a.neon-btn" : "button.neon-btn", { hasText: portal ? /^GAMES$/ : /^NEW PARTY$/ }).first().click();
			await dialog;
			// NEW PARTY lands on the very URL it left (./?fresh=1), so
			// its arrival is the new party's code, not the URL.
			if (portal) await page.waitForURL((u) => u.pathname === "/" && /^(\?page=games&tab=(mine|all))?$/.test(u.search), { timeout: TIMEOUT });
			else await page.waitForFunction((old) => {
				const digits = document.querySelector(".party-code-digits")?.textContent?.trim();
				return digits && digits !== old;
			}, t.code, { timeout: TIMEOUT });
			// The claim of a one-member room: released means the room is gone.
			const verdict = await claimOf(t.code, t.id);
			if (!raced && verdict === "no-room") released++;
			if (raced && verdict !== "no-room") racedLost++;
			if (!raced && verdict !== "no-room") console.log(`    (round ${round}: ${portal ? "GAMES" : "NEW PARTY"} left the room ${verdict})`);
		}
		check(`every leave reached the server before the page went (${released}/${ROUNDS})`, released === ROUNDS);
		console.log(`  ·    without the wait, ${racedLost}/${ROUNDS} leaves were lost`);
	}

	// ------------------------------- 3. the reconnect screen, both buttons
	console.log("\nworker: a rejoin nobody answers — RETRY and START A NEW PARTY");
	const a = await person("a");
	const b = await person("b");
	const ta = await host(a);
	const bJoined = await joinByCode(b, ta.code);
	check("b joins a's party by code", bJoined);
	if (!bJoined) for (const pg of [a, b]) await dump(pg);
	const tb = await token(b);
	{
		await muteOffers(a, true);
		await b.reload();
		const retry = b.locator("button", { hasText: /^RETRY$/ });
		let shown = true;
		try {
			await retry.waitFor({ timeout: NO_ANSWER_WAIT });
		} catch {
			shown = false;
		}
		check("the reconnect screen offers RETRY", shown);
		check("and START A NEW PARTY", (await b.locator("button", { hasText: "START A NEW PARTY" }).count()) === 1);
		check("and says the party may have ended", /may have ended/.test(await b.locator(".lobby-sub").textContent()));
		check("the token is kept for RETRY", (await token(b))?.id === tb.id);
		check("so is the claim on the server", (await claimOf(ta.code, tb.id)) === "id-taken");

		await muteOffers(a, false);
		await retry.click();
		check("RETRY reconnects once the party answers", await waitInParty(b, NO_ANSWER_WAIT));
		check("into the same seat", (await b.evaluate(() => window.__party.room.selfId)) === tb.id);
		check("both see two members", (await waitForMembers(a, 2)) && (await waitForMembers(b, 2)));

		// Again, and this time give up on the party.
		await muteOffers(a, true);
		await b.reload();
		const fresh = b.locator("button", { hasText: "START A NEW PARTY" });
		await b.locator("button", { hasText: /^RETRY$/ }).waitFor({ timeout: NO_ANSWER_WAIT });
		await fresh.click();
		await b.locator(".party-code-digits").waitFor({ timeout: TIMEOUT });
		const tb2 = await token(b);
		check("START A NEW PARTY hosts a new party", !!tb2 && tb2.code !== ta.code, JSON.stringify(tb2));
		check("and gave the old seat back", (await claimOf(ta.code, tb.id)) === "free");
		await muteOffers(a, false);

		// A first join by code nobody answers (a phone that slept through
		// the 30 s does the same): RETRY too, not only typing the code again.
		await muteOffers(b, true);
		const n = await person("n");
		await n.goto(`${PARTY}#c=${tb2.code}`);
		const again = n.locator("button", { hasText: /^RETRY$/ });
		const offered = await again.waitFor({ timeout: NO_ANSWER_WAIT }).then(() => true, () => false);
		check("a first code join nobody answers offers RETRY", offered, await n.locator(".lobby-status").first().textContent().catch(() => ""));
		check("…and START A NEW PARTY", (await n.locator("button", { hasText: "START A NEW PARTY" }).count()) === 1);
		await muteOffers(b, false);
		if (offered) await again.click();
		check("…and RETRY joins once the party answers", offered && (await waitInParty(n, NO_ANSWER_WAIT)));
		await n.context().close();
	}

	// ------------------------------------- 4. a code link into a live party
	console.log("\nworker: a #c= link into a tab with a live party asks first");
	const c = await person("c");
	const tc = await host(c);
	{
		const before = await a.evaluate(() => window.__party.room.selfId);
		let dialog = nextDialog(a, false);
		await a.evaluate((code) => (location.hash = "#c=" + code), tc.code);
		const asked = await dialog;
		check("it asks before switching", /join the other one/.test(asked), asked);
		await sleep(500);
		check("declined: still in the old party", await a.evaluate(() => !window.__party.room.closed));
		check("and the link is cleared", await a.evaluate(() => !location.hash.includes("c=")));
		check("the token still names the old party", (await token(a))?.code === ta.code);

		dialog = nextDialog(a, true);
		await a.evaluate((code) => (location.hash = "#c=" + code), tc.code);
		await dialog;
		await a.waitForEvent("load", { timeout: TIMEOUT }).catch(() => {});
		check("accepted: joined the other party", await waitInParty(a, NO_ANSWER_WAIT));
		// As a member of that party, with this tab's own id: since signed party
		// messages an id is the tab's key (Lokesh, 2026-11-18: per tab
		// session), so it carries over, while the seat is new — the token
		// below names the new party and the old seat is given back.
		const now = await a.evaluate(() => ({ id: window.__party.room.selfId, host: window.__party.room.hostId() }));
		check("as a member of the other party, with this tab's own id", now.id === before && now.host === tc.id, JSON.stringify({ ...now, before, host2: tc.id }));
		check("its token names the new party", (await token(a))?.code === tc.code);
		check("the old party's seat was given back", (await claimOf(ta.code, ta.id)) !== "id-taken");
		check("the other host sees two members", await waitForMembers(c, 2));
	}

	// --------------------------- 5. a classic invite drops an old token
	console.log("\nworker: a classic-invite join clears an old party's rejoin token");
	{
		const d = await person("d");
		check("d joins c's party by code", await joinByCode(d, tc.code));
		check("d holds a token for it", (await token(d))?.code === tc.code);
		// A classic invite from a party with no room server behind it.
		const e = await person("e");
		await e.goto(`${PARTY}&rs=http://127.0.0.1:1`);
		await e.locator(".party-member").first().waitFor({ timeout: TIMEOUT });
		await e.locator("button", { hasText: "ADD PLAYER" }).first().click();
		const inviteBox = e.locator("textarea.share-code").first();
		await inviteBox.waitFor({ timeout: TIMEOUT });
		const link = await inviteBox.inputValue();
		await d.goto("about:blank");
		await d.goto(link);
		const replyBox = d.locator("textarea.share-code").first();
		await replyBox.waitFor({ timeout: TIMEOUT });
		check("before the link opens, the old token is still there", (await token(d))?.code === tc.code);
		await e.locator("textarea.share-code").last().fill(await replyBox.inputValue());
		await e.locator("button.neon-btn", { hasText: /^CONNECT$/ }).first().click();
		check("d is in e's party", await waitForMembers(d, 2));
		check("and the old party's token is gone", (await token(d)) === null);
		await e.context().close();
		await d.context().close();
	}

	// --------------------------- 6. a reconnect with the server unreachable
	console.log("\nworker: a reconnect with the room server unreachable");
	{
		const f = await person("f");
		check("f joins c's party by code", await joinByCode(f, tc.code));
		const tf = await token(f);
		let blocked = true;
		await f.routeWebSocket(/\/room\//, (ws) => {
			if (blocked) ws.close();
			else ws.connectToServer();
		});
		await f.reload();
		const retry = f.locator("button", { hasText: /^RETRY$/ });
		let shown = true;
		try {
			await retry.waitFor({ timeout: TIMEOUT });
		} catch {
			shown = false;
		}
		check("it offers RETRY (not a silent new party)", shown);
		check("says the server could not be reached", /reach the room server/i.test(await f.locator(".lobby-status").textContent()));
		check("the token is kept", (await token(f))?.id === tf.id);
		check("no new party was hosted", (await f.locator(".party-code-digits").count()) === 0);
		blocked = false;
		await retry.click();
		check("RETRY reconnects once the server is back", await waitInParty(f, NO_ANSWER_WAIT));
		check("into the same seat", (await f.evaluate(() => window.__party.room.selfId)) === tf.id);
	}

	// ------------------------------ 7. two tabs holding the same token
	console.log("\nworker: a second tab with the same rejoin token");
	{
		// Same context, so the same localStorage and the same token — a
		// second tab, or the installed app beside a tab. Each bind used to
		// hang up the other's socket (4409), which redialled at once: the
		// tabs traded the seat every second, forever.
		const f = await person("f2-host");
		const tf = await host(f);
		const g1 = await person("g1");
		check("g joins f's party by code", await joinByCode(g1, tf.code));
		const tg = await token(g1);
		await g1.evaluate(() => {
			const W = WebSocket;
			window.__dials = 0;
			window.WebSocket = class extends W {
				constructor(...args) {
					super(...args);
					window.__dials++;
				}
			};
		});
		const g2 = await g1.context().newPage();
		g2.on("pageerror", (err) => {
			console.log(`  FAIL page error on g2: ${err.message}`);
			failures++;
		});
		await g2.goto(PARTY);
		check("the second tab reconnects into the seat", await waitInParty(g2, NO_ANSWER_WAIT));
		check("as the same member", (await g2.evaluate(() => window.__party.room.selfId)) === tg.id);
		const told = await g1
			.locator(".lobby-status", { hasText: /open in another tab/i })
			.waitFor({ timeout: TIMEOUT })
			.then(() => true)
			.catch(() => false);
		check("the first tab says the party is open in another tab", told);
		check("and offers USE IT HERE", (await g1.locator("button", { hasText: "USE IT HERE" }).count()) === 1);
		check("its room is closed", await g1.evaluate(() => window.__party.room.closed));
		await sleep(6000);
		check("the first tab never re-dials", (await g1.evaluate(() => window.__dials)) === 0);
		check("the second is still in the party", await inParty(g2));
		check("the host counts two members, not three", (await members(f)) === 2);
		check("the claim is still held", (await claimOf(tf.code, tg.id)) === "id-taken");
		// A stale tab giving the shared token's claim back must not take
		// the seat from the tab that holds it live (it used to: the release
		// joined with the claim, which hung the live tab up with 4409).
		const busy = await g1.evaluate(() => NeonArcade.releaseRejoin());
		check("releasing the token from the stale tab answers busy", busy === "busy", String(busy));
		await sleep(1500);
		check("the live tab is still in the party", await inParty(g2));
		check("and still holds the token", (await token(g2))?.id === tg.id);

		// And back: the button reconnects this tab, and the other stands down.
		await g1.locator("button", { hasText: "USE IT HERE" }).click();
		check("USE IT HERE reconnects the first tab", await waitInParty(g1, NO_ANSWER_WAIT));
		const swapped = await g2
			.locator(".lobby-status", { hasText: /open in another tab/i })
			.waitFor({ timeout: TIMEOUT })
			.then(() => true)
			.catch(() => false);
		check("and the second tab now stands down", swapped);
		check("the host still counts two", (await members(f)) === 2);
		await g1.context().close();
		await f.context().close();
	}

	// -------------------- 8. a leave owed mid-redial, another tab live
	console.log("\nworker: a leave owed mid-redial never takes another tab's live seat");
	{
		// Found 2026-11-12: the owed leave dialled `join` with the claim
		// and then `leave` — the join hung up a second tab that had taken
		// the seat meanwhile (4409), and the leave gave its seat away. It
		// is a `release` now, which never binds.
		const f = await person("f3-host");
		const tf = await host(f);
		const h1 = await person("h1");
		// Every socket and peer connection h1 makes is tracked, and
		// `__offline` makes the next socket impossible — so h1's redials
		// fail and stay only scheduled.
		await h1.context().addInitScript(() => {
			const W = WebSocket;
			const P = RTCPeerConnection;
			window.__sockets = [];
			window.__pcs = [];
			window.__sent = [];
			window.RTCPeerConnection = class extends P {
				constructor(...args) {
					super(...args);
					window.__pcs.push(this);
				}
			};
			window.WebSocket = class extends W {
				constructor(...args) {
					if (window.__offline) throw new Error("offline");
					super(...args);
					window.__sockets.push(this);
				}
				send(data) {
					window.__sent.push(JSON.parse(data).t);
					return super.send(data);
				}
			};
		});
		check("h joins f's party by code", await joinByCode(h1, tf.code));
		const th = await token(h1);
		// h1's network goes: the signalling socket drops, and so do its
		// links (so the party offers to whoever comes back as this member).
		await h1.evaluate(() => {
			window.__offline = true;
			window.__sockets.at(-1).close();
			for (const pc of window.__pcs) pc.close();
		});
		await sleep(1500); // a redial or two, failed; the next is scheduled
		const h2 = await h1.context().newPage();
		h2.on("pageerror", (err) => {
			console.log(`  FAIL page error on h2: ${err.message}`);
			failures++;
		});
		await h2.goto(PARTY);
		check("a second tab reconnects into the seat", await waitInParty(h2, NO_ANSWER_WAIT));
		check("as the same member", (await h2.evaluate(() => window.__party.room.selfId)) === th.id);
		// h1 leaves while its redial is scheduled: back online for the
		// release only — it is dialled synchronously, before any redial
		// timer could fire.
		const left = await h1.evaluate(async () => {
			window.__sent.length = 0;
			window.__offline = false;
			const started = Date.now();
			window.__party.room.leave();
			await NeonArcade.roomSettled();
			const ms = Date.now() - started;
			await new Promise((r) => setTimeout(r, 500));
			return { ms, sent: [...window.__sent] };
		});
		const releases = left.sent.filter((t) => t === "release").length;
		check("the owed leave never joins", !left.sent.includes("join"), left.sent.join());
		check("it asks to release, busy each time, four times", releases === 4, left.sent.join());
		check("and holds navigation 6 s at most", left.ms <= 6500, String(left.ms));
		const knocked = await h2.locator(".lobby-status", { hasText: /open in another tab/i }).count();
		check("the live tab was never displaced", knocked === 0);
		check("and is still in the party", await inParty(h2));
		check("the claim is still held", (await claimOf(tf.code, th.id)) === "id-taken");
		await h1.context().close();
		await f.context().close();
	}

	// ------------------- 9. a shared address: typos cost newcomers only
	console.log("\nworker: a party behind one address, its dials spent, keeps its seats");
	{
		// Equal budgets (DIAL_FAILS = JOIN_FAILS) used to cost a shared
		// address everything: ten typos and every upgrade from it was 429 —
		// members' re-dials too, so a reload landed on RETRY — and its 11th
		// party fell back to the classic flow. Members now re-dial on their
		// passes and hosting is /room/new, so only newcomers pay.
		const lan = "100.64.42.1";
		const host1 = await person("lan-host", lan);
		const guest1 = await person("lan-guest", lan);
		const th = await host(host1);
		check("a host behind the shared address", /^\d{6}$/.test(th?.code ?? ""), JSON.stringify(th));
		check("its token carries a pass", !!th?.pass && th.exp > Date.now(), JSON.stringify(th));
		check("a guest behind the same address joins by code", await joinByCode(guest1, th.code));
		const tg = await token(guest1);
		check("and holds a pass too", !!tg?.pass, JSON.stringify(tg));
		// Ten typos from somebody else at the party: the address's dials
		// (and guesses) are spent.
		const typos = [];
		for (let i = 0; i < 10; i++) typos.push((await call(String(720000 + i), { t: "join", id: "x", secret: "y" }, lan)).reason);
		check("ten typos from the address: no-room each", typos.every((r) => r === "no-room"), typos.join());
		check("a newcomer from it is now refused (429)", (await upgradeStatus(th.code, lan)) === 429);
		const passQuery = "?" + new URLSearchParams({ id: tg.id, exp: tg.exp, pass: tg.pass });
		check("a member's upgrade on its pass is not", (await upgradeStatus(th.code, lan, passQuery)) === 101);
		const forged = "?" + new URLSearchParams({ id: tg.id, exp: tg.exp, pass: "A".repeat(43) });
		check("a forged pass is refused like anything unproven", (await upgradeStatus(th.code, lan, forged)) === 429);

		// The guest reloads, then the host does: both back in their seats.
		await guest1.reload();
		check("the guest's reload rejoins its seat", await waitInParty(guest1, NO_ANSWER_WAIT));
		check("as the same member", (await guest1.evaluate(() => window.__party.room.selfId)) === tg.id);
		check("no RETRY screen", (await guest1.locator("button", { hasText: /^RETRY$/ }).count()) === 0);
		await host1.reload();
		check("the host's reload rejoins too", await waitInParty(host1, NO_ANSWER_WAIT));
		check("as the same member", (await host1.evaluate(() => window.__party.room.selfId)) === th.id);
		check("both see two members", (await waitForMembers(host1, 2)) && (await waitForMembers(guest1, 2)));
		check("and the newcomer is still refused", (await upgradeStatus(th.code, lan)) === 429);
		// And a newcomer's *browser* is told why. A plain 429 reached it as
		// a dead socket — "Could not reach the room server" — until the
		// Worker began accepting refused upgrades to say `blocked`.
		const newcomer = await person("lan-newcomer", lan);
		await newcomer.goto(`${PARTY}#c=${th.code}`);
		const toldWhy = await newcomer
			.locator(".lobby-status", { hasText: /too many attempts/i })
			.waitFor({ timeout: TIMEOUT })
			.then(() => true, () => false);
		check("a newcomer's browser says too many attempts, not unreachable", toldWhy, await newcomer.locator(".lobby-status").first().textContent().catch(() => "?"));
		await newcomer.context().close();

		// The exhausted address still hosts: a browser, by the room server
		// (not the classic fallback)...
		const host2 = await person("lan-host2", lan);
		const t2 = await host(host2);
		check("a new party from the address gets a room-server code", /^\d{6}$/.test(t2?.code ?? "") && t2.code !== th.code, JSON.stringify(t2));
		// ...and party after party from node, well past ten.
		const hosted = [];
		for (let i = 0; i < 12; i++) hosted.push(await hostCall(lan));
		check("twelve more parties from the address all open", hosted.every((r) => r.t === "room"), hosted.map((r) => r.t + (r.reason ? ":" + r.reason : "")).join());
		const codes = new Set([th.code, t2.code, ...hosted.map((r) => r.code)]);
		check("every code server-drawn and different", codes.size === 14 && [...codes].every((c) => /^\d{6}$/.test(c)));
		await guest1.context().close();
		await host1.context().close();
		await host2.context().close();

		// Hosting has its own cap: HOST_ROOMS (30) per address per window.
		const busy = "100.64.43.1";
		const made = [];
		for (let i = 0; i < 30; i++) made.push((await hostCall(busy)).t);
		check("thirty parties from one address open", made.every((t) => t === "room"), made.join());
		const more = await hostCall(busy);
		check("the thirty-first is refused at the upgrade: blocked", more.t === "error" && more.reason === "blocked", JSON.stringify(more));
		check("and that address still joins", (await call([...codes][0], { t: "join", id: "late", secret: "l" }, busy)).t === "joined");
	}

	// ------------------------- 10. a reload mid-game comes back to the game
	// A reload keeps the seat, but net.js says nothing to the game about a
	// held seat coming back, and the page forgets everything it held. The
	// party shell's mounted notice makes the host's game re-send its state,
	// and secrets.keep brings back what the guest committed to — or the
	// audit at the end reads an honest player as a cheat.
	console.log("\nworker: a guest who reloads mid-game comes back to the same game");
	{
		const h = await person("rg-host");
		const g = await person("rg-guest");
		const t = await host(h);
		check("(the guest joins by code)", await joinByCode(g, t.code));
		const ids = await h.evaluate(() => {
			const r = window.__party.room;
			return { host: r.selfId, guest: r.getMembers().find((m) => m.id !== r.selfId).id };
		});
		const mountedOn = gameMounted;
		const dbg = gameDebug;
		/** Poll `test(hostDebug, guestDebug)` until it holds; the last pair either way. */
		async function until(test, ms = 15_000) {
			const end = Date.now() + ms;
			let last;
			while (Date.now() < end) {
				last = await Promise.all([dbg(h), dbg(g)]); // read together: the host moves on between reads
				if (last[0] && last[1] && test(...last)) return { ok: true, last };
				await sleep(150);
			}
			return { ok: false, last };
		}
		const show = (r) => JSON.stringify(r.last).slice(0, 400);
		async function play(game, teams = { host: "A", guest: "B" }) {
			await h.evaluate(({ id, teams, ids }) => {
				const r = window.__party.room;
				r.setTeam(ids.host, teams.host);
				r.setTeam(ids.guest, teams.guest);
				r.setGame(id);
			}, { id: gid(game), teams, ids });
			return (await mountedOn(h, game)) && (await mountedOn(g, game));
		}
		async function reloadGuest(label, game) {
			await g.reload();
			check(`${label}: the reload rejoins the party`, await waitInParty(g));
			check(`${label}: and mounts the game again`, await mountedOn(g, game));
		}
		const stop = async () => {
			await h.evaluate(() => window.__party.room.setGame(null));
			await sleep(400);
		};

		let r;
		// Neon bid: the guest seals a bid, reloads, and the lot settles after.
		check("neon bid: both mount it", await play("neon-bid"));
		await pastSetup(h, g);
		r = await until((a, b) => a.phase === "bid" && b.phase === "bid");
		check("neon bid: the first lot is open", r.ok, show(r));
		await tap((await inGame(g)).locator(".nb-chips button", { hasText: /^5$/ }));
		await tap((await inGame(g)).locator(".nb-go"));
		r = await until((a) => a.submitted.includes(ids.guest));
		check("neon bid: the guest's bid is sealed", r.ok, show(r));
		await reloadGuest("neon bid", "neon-bid");
		r = await until((a, b) => b.committed && b.myBid === 5);
		check("neon bid: the guest has its sealed bid back", r.ok, show(r));
		await tap((await inGame(h)).locator(".nb-go"));
		r = await until((a) => a.results.length === 1);
		check("neon bid: the lot settles", r.ok, show(r));
		const lot = r.last?.[0].results[0];
		check("neon bid: the guest's bid was opened and counted, not a cheat", r.ok && !lot.problems?.[ids.guest], JSON.stringify(lot));
		await stop();

		// Neon survival, a managed game that ticks: mid-run, the guest comes
		// back to the same match, its own ship and the swarm under way.
		check("neon survival: both mount it", await play("neon-survival-mp", { host: "A", guest: "A" }));
		r = await until((a) => a.active && a.enemies > 0, 20_000);
		check("neon survival: the swarm is coming", r.ok, show(r));
		const match = r.last?.[0].match;
		await reloadGuest("neon survival", "neon-survival-mp");
		r = await until((a, b) => b.match === match && a.match === match && b.you != null && b.enemies > 0 && b.alive === a.alive);
		check("neon survival: the guest is back in the same run, with its ship and the swarm", r.ok, show(r));
		await stop();

		// Draw & guess: lines on the canvas, then whoever is not drawing reloads.
		check("draw & guess: both mount it", await play("draw-guess"));
		await dgToDrawing([h, g]);
		r = await until((a) => a.phase === "drawing" && !!a.drawerId, 20_000);
		check("draw & guess: somebody is drawing", r.ok, show(r));
		const drawer = r.last?.[0].drawerId === ids.host ? h : g;
		await readyToClick(drawer);
		const box = await (await inGame(drawer)).locator("canvas").first().boundingBox();
		await drawer.mouse.move(box.x + 30, box.y + 30);
		await drawer.mouse.down();
		for (let i = 1; i <= 12; i++) {
			await drawer.mouse.move(box.x + 30 + i * 12, box.y + 30 + i * 6);
			await sleep(40);
		}
		await drawer.mouse.up();
		r = await until((a, b) => a.strokes > 5 && b.strokes === a.strokes);
		check("draw & guess: the lines reach both", r.ok, show(r));
		const strokes = r.last?.[0].strokes;
		await reloadGuest("draw & guess", "draw-guess");
		r = await until((a, b) => b.phase === a.phase && b.drawerId === a.drawerId && b.strokes === strokes);
		check("draw & guess: the guest is back in the round with the picture so far", r.ok, show(r));
		if (r.last?.[0].drawerId === ids.guest) check("draw & guess: and, drawing, knows the word", r.last[1].word === r.last[0].word, show(r));
		await stop();

		await g.context().close();
		await h.context().close();
	}
	// ------------------ 11. a turn game waiting on a player who lost connection
	// The seat is held RECONNECTING for minutes; the game says who it waits
	// for, and after the wait (3 s here, 30 s for real) the host decides:
	// WAIT, SKIP TURN or END GAME.
	console.log("\nworker: a turn game waits on a lost player, then the host decides");
	{
		const h = await person("tw-host");
		const a = await person("tw-guest");
		const w = await person("tw-watch");
		for (const p of [h, a, w]) {
			await p.addInitScript(() => {
				window.NeonArcade = window.NeonArcade || {};
				window.NeonArcade.turnWaitMs = 3000;
			});
		}
		const t = await host(h);
		check("(guest and watcher join by code)", (await joinByCode(a, t.code)) && (await joinByCode(w, t.code)) && (await waitForMembers(h, 3)));
		const selfId = (p) => p.evaluate(() => window.__party.room.selfId);
		const ids = { host: await selfId(h), guest: await selfId(a), watch: await selfId(w) };
		const setUp = (game, teams) =>
			h.evaluate(({ game, teams }) => {
				const r = window.__party.room;
				for (const [id, team] of Object.entries(teams)) r.setTeam(id, team);
				r.setGame(game);
			}, { game: gid(game), teams });
		const mountedOn = gameMounted;
		const dbg = gameDebug;
		// The turn-wait banner is a shell service since SDK v2 (lib/sdk-host.js):
		// it is on the party page, over the game frame.
		const bar = async (page) => page.locator(".turn-wait:not([hidden])");
		const barText = async (page, re) => {
			try {
				await (await bar(page)).locator("p", { hasText: re }).waitFor({ timeout: 15_000 });
				return true;
			} catch {
				return false;
			}
		};
		const drop = async (col) => {
			await readyToClick(h);
			const box = await (await inGame(h)).locator("#board").boundingBox();
			await h.mouse.click(box.x + (box.width / 7) * (col + 0.5), box.y + box.height / 2);
		};
		const turnIs = async (n) => (await inGame(h)).waitForFunction((n) => window.__game.handle.debug().turn === n, n, { timeout: TIMEOUT }).then(() => true, () => false);

		await setUp("connect4", { [ids.host]: "A", [ids.guest]: "B", [ids.watch]: "spectator" });
		check("connect 4: all three mount it", (await mountedOn(h, "connect4")) && (await mountedOn(a, "connect4")) && (await mountedOn(w, "connect4")));
		await drop(3);
		check("connect 4: the host moves, the guest is to play", await turnIs(2));
		await a.close();
		// Both at once: the countdown is only three seconds long here. A closed
		// tab is hidden first, so it may read "switched away" before the seat
		// is marked RECONNECTING.
		const counting = await Promise.all([h, w].map((p) => barText(p, /Waiting for .+ (reconnecting|switched away) \(0:0\d\)/)));
		check("connect 4: the host is told who it waits for, with a countdown", counting[0]);
		check("connect 4: and so is everyone else", counting[1]);
		check("connect 4: after the wait the host decides", await barText(h, /hasn't come back\.$/));
		const buttons = await h.locator(".turn-wait button").allTextContents();
		check("connect 4: WAIT, SKIP TURN, END GAME", buttons.join() === "WAIT,SKIP TURN,END GAME", buttons.join());
		check("connect 4: the others are told the host decides", await barText(w, /hasn't come back — .+ decides\./));
		const fit = await h.evaluate(() => {
			const r = document.querySelector(".turn-wait").getBoundingClientRect();
			const btns = [...document.querySelectorAll(".turn-wait button")].map((b) => b.getBoundingClientRect().height);
			return { left: r.left, right: r.right, bottom: r.bottom, minBtn: Math.min(...btns), doc: document.documentElement.scrollWidth };
		});
		check("connect 4: the banner fits the phone, buttons clear 44px", fit.left >= 0 && fit.right <= 390 && fit.bottom <= 844 && fit.minBtn >= 44 && fit.doc <= 390, JSON.stringify(fit));
		await tap(h.locator(".turn-wait button", { hasText: "WAIT" }));
		const again = await Promise.all([h, w].map((p) => barText(p, /(reconnecting|switched away) \(0:0\d\)/)));
		check("connect 4: WAIT starts the countdown again", again[0]);
		check("connect 4: for everyone", again[1]);
		await barText(h, /hasn't come back\.$/);
		await tap(h.locator(".turn-wait button", { hasText: "SKIP TURN" }));
		check("connect 4: SKIP TURN gives the move back", await turnIs(1));
		check("connect 4: and the banner goes", await (await bar(h)).waitFor({ state: "detached", timeout: 3000 }).then(() => true, async () => h.locator(".turn-wait").isHidden()));
		await drop(4);
		check("connect 4: waiting on the guest again", (await turnIs(2)) && (await barText(h, /hasn't come back\.$/)));
		await tap(h.locator(".turn-wait button", { hasText: "END GAME" }));
		const asked = await nextDialog(h, true);
		check("connect 4: END GAME asks first", /End the game for everyone/.test(asked), asked);
		const ended = await Promise.all([h, w].map((p) => p.waitForFunction(() => window.__party.game === null, null, { timeout: TIMEOUT }).then(() => true, () => false)));
		check("connect 4: and everyone is back on the party screen", ended.every(Boolean));

		// SKIP TURN in the other turn game, against the seat still held.
		const skipOnce = async (label) => {
			check(`${label}: the host is asked about the lost player`, await barText(h, /hasn't come back\.$/));
			// The banner is the shell's (SDK v2), on the page.
			await tap(h.locator(".turn-wait button", { hasText: "SKIP TURN" }));
		};
		let d;
		await setUp("tic-tac-toe-js", { [ids.host]: "A", [ids.guest]: "B", [ids.watch]: "spectator" });
		check("tic tac toe: the host mounts it", await mountedOn(h, "tic-tac-toe-js"));
		await (await inGame(h)).waitForFunction(() => window.__game.handle.debug()?.turn != null, null, { timeout: TIMEOUT });
		d = await dbg(h);
		const mark = d.x === ids.host ? 1 : 2; // the host's mark: X 1, O 2
		if (d.turn === mark) {
			await tap((await inGame(h)).locator("#ttt button").nth(4));
			await (await inGame(h)).waitForFunction((m) => window.__game.handle.debug().turn !== m, mark, { timeout: TIMEOUT });
		}
		await skipOnce("tic tac toe");
		const back = await (await inGame(h))
			.waitForFunction((m) => window.__game.handle.debug().turn === m, mark, { timeout: TIMEOUT })
			.then(() => true, () => false);
		check("tic tac toe: SKIP TURN passes the move on", back);
		await h.evaluate(() => window.__party.room.setGame(null));

		for (const p of [h, w]) await p.context().close();
		await a.context().close().catch(() => {});
	}
	// ----------- 12. moving on from a party, and losing the network
	// The portal's START A PARTY and a code link used to start over without
	// handing back the seat this browser still held: the old party kept it
	// RECONNECTING for the grace, and the new token overwrote one another
	// tab might be using live.
	console.log("\nworker: moving on gives the old seat back; offline says so");
	{
		const h = await person("mv-host");
		const g = await person("mv-guest");
		const t = await host(h);
		check("(the guest joins by code)", await joinByCode(g, t.code));
		const gId = await g.evaluate(() => window.__party.room.selfId);
		await g.goto(PARTY + "&fresh=1"); // the portal's START A PARTY
		const dropped = await h
			.waitForFunction((id) => !window.__party.room.getMember(id), gId, { timeout: 10_000 })
			.then(() => true, () => false);
		check("START A PARTY from the portal hands the old seat back at once", dropped);
		const t2 = await g.locator(".party-code-digits").waitFor({ timeout: TIMEOUT }).then(() => token(g), () => null);
		check("…and hosts a new party", !!t2?.code && t2.code !== t.code, JSON.stringify(t2));

		// A code link to the party you already sit in is a way back to that seat.
		const k = await person("mv-keep");
		check("(another guest joins by code)", await joinByCode(k, t.code));
		const kId = await k.evaluate(() => window.__party.room.selfId);
		await k.goto("about:blank");
		await k.goto(`${PARTY}#c=${t.code}`);
		check("a code link to your own party reconnects the same seat", (await waitInParty(k)) && (await k.evaluate(() => window.__party.room.selfId)) === kId);
		check("…with no second copy of you in it", await h.waitForFunction(() => window.__party.room.getMembers().length === 2, null, { timeout: TIMEOUT }).then(() => true, () => false));

		// Another tab of the same browser holds that seat live: a new party here
		// would steal its token, so this tab says where the party is instead.
		const tab2 = await k.context().newPage();
		await tab2.goto(PARTY + "&fresh=1");
		const told = await tab2.locator(".lobby-status", { hasText: /open in another tab/i }).first().waitFor({ timeout: TIMEOUT }).then(() => true, () => false);
		check("START A PARTY in a second tab does not take the first tab's seat", told && (await inParty(k)));
		await tab2.close();

		// No network.
		await k.context().setOffline(true);
		check("offline: the party says so", await k.locator(".neon-offline").waitFor({ timeout: 5000 }).then(() => true, () => false));
		const fits = await k.evaluate(() => {
			const r = document.querySelector(".neon-offline").getBoundingClientRect();
			return r.left >= 0 && r.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth;
		});
		check("…on one strip that fits the phone", fits);
		await k.context().setOffline(false);
		const back = await k.locator(".neon-offline").waitFor({ state: "detached", timeout: 5000 }).then(() => true, () => false);
		check("…and that it is back online", back && (await k.locator(".neon-toast", { hasText: "Back online." }).count()) === 1);
		for (const p of [h, g, k]) await p.context().close();
	}
	// --------------------------- 13. a game's address opens a party
	// ./?game=<id> (a portal card's link) opens the party with that game
	// picked: a code, a quick start, and a reload that rejoins.
	console.log("\nworker: a game's address opens a party: code, quick start, reload rejoins");
	{
		const PAGES = SITE.url("");
		const h = await person("gp-host");
		const g = await person("gp-guest");
		await h.goto(PAGES + "?game=connect4&fresh=1");
		await h.locator("button", { hasText: "MULTI-PLAYER" }).click({ timeout: TIMEOUT });
		const quick = await h.locator(".party-code-digits").waitFor({ timeout: TIMEOUT }).then(() => true, () => false);
		const head = await h.evaluate(() => ({
			title: document.querySelector(".lobby-title")?.textContent,
			buttons: [...document.querySelectorAll("#party button")].map((b) => b.textContent),
			url: location.pathname.split("/").pop() + location.search,
		}));
		check("./?game=connect4 opens a party with a code, Connect 4 up front", quick && head.title === "CONNECT 4" && head.buttons.includes("INVITE A FRIEND") && head.buttons.includes("ADD BOT"), JSON.stringify(head));
		// One page (docs/spa.md): the party is the shell at ./?game=…
		check("…and leaves no `fresh` in the URL to break a reload", head.url === "?game=connect4", head.url);
		const t = await token(h);
		check("(the friend joins by its code)", await joinByCode(g, t.code));
		await h.locator("button", { hasText: "INVITE A FRIEND" }).first().waitFor({ timeout: TIMEOUT });
		await h.locator("button", { hasText: "START GAME" }).first().click();
		const mounted = (p) => gameMounted(p, "connect4");
		check("START GAME seats them and starts Connect 4 for both", (await mounted(h)) && (await mounted(g)));
		const d13 = await gameDebug(h);
		const seats = { red: d13?.red, yellow: d13?.yellow, me: await h.evaluate(() => window.__party.room.selfId) };
		const gId = await g.evaluate(() => window.__party.room.selfId);
		check("…host red, friend yellow", seats.red === seats.me && seats.yellow === gId, JSON.stringify(seats));
		await g.reload();
		check("the friend's reload rejoins the party", await waitInParty(g));
		check("…and the game, in the same seat", (await mounted(g)) && (await gameDebug(g))?.yellow === gId);

		// A fresh visit to another game's address moves on: the old seat goes at once.
		await g.goto(PAGES + "?game=lokeshmohanty%2Fsudoku&fresh=1");
		const gone = await h.waitForFunction((id) => !window.__party.room.getMember(id), gId, { timeout: 10_000 }).then(() => true, () => false);
		check("opening another game's address gives the old seat back", gone);
		const title = await g.locator(".lobby-title", { hasText: "SUDOKU" }).first().waitFor({ timeout: TIMEOUT }).then(() => true, () => false);
		check("…and opens a new party for that game", title);
		for (const p of [h, g]) await p.context().close();
	}
	// ----------------- 14. the host goes mid-game: the heir carries it on
	// Every game keeps its state on the host, and each was sent to everyone.
	// When the host's tab closes, the heir takes the game over from that —
	// the old host's seat held like any lost player's — or, for a game with
	// nothing to carry on from (Neon Bid still at its setup), ends it with a word.
	console.log("\nworker: the host goes mid-game and the heir carries it on");
	{
		const dbgOf = gameDebug;
		const mountedOn = gameMounted;
		async function trio(game, teamsOf) {
			const [h, a, b] = [await person(`ho-${game}-h`), await person(`ho-${game}-a`), await person(`ho-${game}-b`)];
			for (const p of [h, a, b]) {
				await p.addInitScript(() => {
					window.NeonArcade = window.NeonArcade || {};
					window.NeonArcade.turnWaitMs = 3000;
					// Who opens rotates and the first match draws at random
					// (lib/sdk-managed.js nextFirst): pin it to the first seat,
					// the host, whom these handover checks expect to open.
					window.NeonArcade.firstDraw = () => 0;
				});
			}
			const t = await host(h);
			const joined = (await joinByCode(a, t.code)) && (await joinByCode(b, t.code)) && (await waitForMembers(h, 3));
			const id = (p) => p.evaluate(() => window.__party.room.selfId);
			const ids = { h: await id(h), a: await id(a), b: await id(b) };
			await h.evaluate(({ game, teams }) => {
				const r = window.__party.room;
				for (const [m, team] of Object.entries(teams)) r.setTeam(m, team);
				r.setGame(game);
			}, { game: gid(game), teams: teamsOf(ids) });
			const up = joined && (await mountedOn(h, game)) && (await mountedOn(a, game)) && (await mountedOn(b, game));
			return { h, a, b, ids, up };
		}
		const goes = async (t, game, label) => {
			const kept = toastWait(t.a, /You are the host now — .+ goes on\./);
			const told = toastWait(t.b, /carries .+ on\./);
			await t.h.close();
			check(`${label}: the heir takes it over, and says so`, await kept);
			check(`${label}: …and the others are told`, await told);
			check(`${label}: …still playing it`, (await t.b.evaluate(() => window.__party.game)) === gid(game) && (await t.a.evaluate(() => window.__party.room.isHost())));
		};
		const done = async (t) => {
			for (const p of [t.a, t.b]) await p.context().close();
			await t.h.context().close().catch(() => {});
		};
		function toastWait(p, re) {
			return p.locator(".neon-toast", { hasText: re }).first().waitFor({ timeout: 20_000 }).then(() => true, () => false);
		}
		const oneVsOne = (ids) => ({ [ids.h]: "A", [ids.a]: "B", [ids.b]: "spectator" });
		const everyone = (ids) => ({ [ids.h]: "A", [ids.a]: "A", [ids.b]: "A" });

		// Connect 4: the host moves, goes; the heir answers and the board holds.
		let t = await trio("connect4", oneVsOne);
		check("connect 4: (three in, the game up)", t.up);
		await readyToClick(t.h);
		const box = await (await inGame(t.h)).locator("#board").boundingBox();
		await t.h.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
		await (await inGame(t.a)).waitForFunction(() => window.__game.handle.debug().turn === 2, null, { timeout: TIMEOUT });
		await goes(t, "connect4", "connect 4");
		await readyToClick(t.a);
		const abox = await (await inGame(t.a)).locator("#board").boundingBox();
		await t.a.mouse.click(abox.x + abox.width / 3, abox.y + abox.height / 2);
		const both = await (await inGame(t.b))
			.waitForFunction(() => window.__game.handle.debug().board.flat().filter(Boolean).length === 2, null, { timeout: TIMEOUT })
			.then(() => true, () => false);
		check("connect 4: the heir's move lands on top of the host's", both);
		check("connect 4: …and the departed host's turn waits for them, as for anyone lost", await t.a.locator(".turn-wait:not([hidden])").first().waitFor({ timeout: 15_000 }) /* the shell's banner, on the page (SDK v2) */.then(() => true, () => false));
		await done(t);

		// Neon survival: the swarm keeps coming.
		t = await trio("neon-survival-mp", everyone);
		check("neon survival: (three in, the game up)", t.up);
		await goes(t, "neon-survival-mp", "neon survival");
		// After the heir's 3-2-1 (the old host was out of the app, as a closed
		// tab is), the swarm spawns and moves again for everyone. The swarm
		// is held still while the shell pauses for the handover, and the
		// toasts above can come before that pause ends — on a slower runner a
		// fixed one-second sample fell inside it (2026-11-15) — so this waits
		// for the swarm to change, up to 20 s. One change could be a frozen
		// swarm replaced once (a respawn, a restore); moving means it changes
		// again, within about a second, from where it was after the first.
		const nsFrame = await inGame(t.b);
		const swarm = () => nsFrame.evaluate(() => JSON.stringify(window.enemies?.map((e) => [Math.round(e.x), Math.round(e.y)]) ?? []));
		const changesFrom = (was, timeout) =>
			nsFrame
				.waitForFunction(
					(was) => {
						const now = JSON.stringify(window.enemies?.map((e) => [Math.round(e.x), Math.round(e.y)]) ?? []);
						return now !== "[]" && now !== was;
					},
					was,
					{ timeout, polling: 50 },
				)
				.then(() => true, () => false);
		await nsFrame.waitForFunction(() => (window.enemies?.length ?? 0) > 0, null, { timeout: 15_000 }).catch(() => {});
		const e0 = await swarm();
		const resumed = e0 !== "[]" && (await changesFrom(e0, 20_000));
		const e1 = await swarm();
		const moving = resumed && (await changesFrom(e1, 1_500));
		const e2 = await swarm();
		check("neon survival: the swarm still comes, and moves, for the others", moving, `${e0.slice(0, 40)} / ${e1.slice(0, 40)} / ${e2.slice(0, 40)}`);
		await done(t);

		// Draw & guess: the clock goes on under the heir.
		t = await trio("draw-guess", everyone);
		check("draw & guess: (three in, the game up)", t.up);
		await dgToDrawing([t.h, t.a, t.b]); // past the host's word sets and the first word
		await (await inGame(t.b)).waitForFunction(() => ["choosing", "drawing"].includes(window.__game.handle.debug().phase), null, { timeout: TIMEOUT });
		await goes(t, "draw-guess", "draw & guess");
		const drawing = await (await inGame(t.a))
			.waitForFunction(() => {
				const d = window.__game.handle.debug();
				return d.phase === "drawing" && !!d.word;
			}, null, { timeout: 20_000 })
			.then(() => true, () => false);
		check("draw & guess: the heir runs a round it knows the word of", drawing);
		await done(t);

		// Neon bid: the lot under way opens again; nothing settled is lost.
		t = await trio("neon-bid", everyone);
		check("neon bid: (three in, the game up)", t.up);
		await pastSetup(t.h, t.a, t.b);
		await (await inGame(t.b)).waitForFunction(() => window.__game.handle.debug().phase === "bid", null, { timeout: TIMEOUT });
		await tap((await inGame(t.b)).locator(".nb-go"));
		await goes(t, "neon-bid", "neon bid");
		const reopened = await (await inGame(t.b))
			.waitForFunction(() => {
				const d = window.__game.handle.debug();
				return d.phase === "bid" && d.lot === 0 && !d.committed && d.players.every((p) => p.credits === 100);
			}, null, { timeout: 20_000 })
			.then(() => true, () => false);
		check("neon bid: the first lot is open again, bids unsealed, credits whole", reopened, JSON.stringify(await dbgOf(t.b)).slice(0, 200));
		await done(t);

		// Neon bid still at its setup: the options lived on the host and no
		// lot is under way (its takeOver answers false), so the game ends with a word.
		t = await trio("neon-bid", everyone);
		check("neon bid at its setup: (three in, the game up)", t.up);
		await (await inGame(t.b)).waitForFunction(() => window.__game.handle.debug().phase === "setup", null, { timeout: TIMEOUT });
		// "The host changed…" while the old host's seat is held, "…left" once not.
		const ended = toastWait(t.b, /so the game ended/);
		await t.h.close();
		check("neon bid at its setup: cannot be carried on, so it ends and says so", await ended);
		check("neon bid at its setup: …everyone back on the party screen", await t.b.waitForFunction(() => window.__party.game === null, null, { timeout: TIMEOUT }).then(() => true, () => false));
		await done(t);
	}
	// ------- 15. a page in the back/forward cache never strands its seat
	// Found on a phone (2026-11-15): after a reload, every SINGLE PLAYER said
	// "This party is open in another tab" for ten minutes. The reload's page,
	// reconnecting its seat, was left by a plain navigation (the shell does
	// one when no party is live, src/App.tsx) and went into Chrome's
	// back/forward cache with its room socket still open; the server called
	// the seat busy, and every release took that for another tab until the
	// cache let the page go (its lifetime: 10 minutes). Playwright turns the
	// cache off, so this browser turns it back on, as a phone has it.
	console.log("\nworker: the back/forward cache never strands a seat");
	{
		const bfBrowser = await chromium.launch({
			executablePath: chromePath(),
			ignoreDefaultArgs: ["--disable-back-forward-cache"],
			args: ["--no-sandbox", "--autoplay-policy=no-user-gesture-required"],
		});
		try {
			const ctx = await bfBrowser.newContext({
				viewport: { width: 390, height: 844 },
				extraHTTPHeaders: { "CF-Connecting-IP": `10.77.0.${++personIp}` },
			});
			await ctx.route("**/ping", (route) => route.continue());
			await ctx.addInitScript((rs) => {
				try {
					localStorage.setItem("neon.rs", rs);
				} catch {}
				addEventListener("pageshow", (e) => e.persisted && sessionStorage.setItem("bf.restored", "1"));
			}, server.base);
			const p = await ctx.newPage();
			p.on("pageerror", (err) => {
				console.log(`  FAIL page error on bf: ${err.message}`);
				failures++;
			});
			const said = () => p.evaluate(() => document.querySelector(".lobby-status")?.textContent ?? "");
			const t = await host(p); // a party with a code (a bots game's party gets one the same way)
			await p.reload();
			await p.locator(".lobby-sub", { hasText: "Reconnecting" }).waitFor({ timeout: TIMEOUT });
			await sleep(2000); // its join has bound the seat; alone, nobody answers it for 30 s
			await p.evaluate((u) => location.assign(u), SITE.url("?game=neon-survival-mp&fresh=1&mode=bots"));
			await passTable(p, 15_000).catch(() => {}); // its quick table: START GAME
			const solo = await p.waitForFunction(() => window.__party?.game === "neon-survival-mp", null, { timeout: 15_000 }).then(() => true, () => false);
			check("SINGLE PLAYER after leaving that page starts the bots game", solo && !/another tab/i.test(await said()), await said());
			let seat = "id-taken";
			for (const end = Date.now() + 15_000; seat === "id-taken" && Date.now() < end; ) {
				await sleep(500);
				seat = await claimOf(t.code, t.id);
			}
			check("…and the old seat is given back, not held by the cached page", seat === "no-room", seat);
			check("…with no token left for it", (await token(p))?.code !== t.code, JSON.stringify(await token(p)));

			// Back into the cached page: it was really cached, and it does not
			// come back claiming a seat this browser has given up.
			await p.goBack({ waitUntil: "commit" });
			await p.waitForLoadState("load").catch(() => {});
			const restored = await p.waitForFunction(() => sessionStorage.getItem("bf.restored") === "1", null, { timeout: 10_000 }).then(() => true, () => false);
			check("(Back restores the page from the back/forward cache)", restored);
			const back = await p.locator(".party-code-digits, .lobby-sub").first().waitFor({ timeout: TIMEOUT }).then(() => true, () => false);
			check("…and it starts over rather than say it is open in another tab", back && !/another tab/i.test(await said()), await said());

			// The cache's own part: a page going into it hangs up its room
			// socket, so the server never calls the seat busy at all.
			const t2 = await host(p);
			await p.reload();
			await p.locator(".lobby-sub", { hasText: "Reconnecting" }).waitFor({ timeout: TIMEOUT });
			await sleep(2000);
			await p.evaluate(() => sessionStorage.removeItem("bf.restored"));
			await p.evaluate((u) => location.assign(u), SITE.url("manifest.webmanifest"));
			await p.waitForURL(/manifest\.webmanifest$/, { timeout: TIMEOUT }).catch(() => {});
			// The hang-up (pagehide) and the hub's close take a moment: asked
			// until released, for 10 s (a seat the cached page held would stay
			// busy for the cache's whole 10 minutes). A busy answer binds nothing.
			const t3 = Date.now();
			let freed = await call(t2.code, { t: "release", id: t2.id, secret: t2.secret });
			while (freed.t !== "released" && Date.now() - t3 < 10_000) {
				await sleep(250);
				freed = await call(t2.code, { t: "release", id: t2.id, secret: t2.secret });
			}
			check("a page going into the cache hangs up: its seat is not busy", freed.t === "released", JSON.stringify({ ...freed, ms: Date.now() - t3 }));
			// …and it really was in the cache, not unloaded (an unload closes
			// the socket anyway, and would prove nothing).
			await p.goBack({ waitUntil: "commit" });
			await p.waitForLoadState("load").catch(() => {});
			check("(that page was in the back/forward cache: Back restores it)", await p.waitForFunction(() => sessionStorage.getItem("bf.restored") === "1", null, { timeout: 10_000 }).then(() => true, () => false));
			await ctx.close();
		} finally {
			await bfBrowser.close().catch(() => {});
		}
	}

	// ---- 16. a link to another party, opened in a new tab beside the old one
	// Found on a phone (2026-12-09): "joining a party gets stuck … when
	// changing parties". A party's link from a chat app opens in a new tab
	// while the old party's tab is still open (in the background, maybe
	// frozen); the new tab's boot found the token's seat live there and said
	// "This party is open in another tab", whose only button took the player
	// back into the OLD party. Now the party the link names is offered: JOIN
	// HERE asks, the old tab leaves (or, frozen, is hung up on), and the join
	// goes ahead — every step bounded.
	console.log("\nworker: a link to another party in a new tab joins it");
	for (const frozen of [false, true]) {
		const hA = await person("16hA");
		const hB = await person("16hB");
		const g = await person(frozen ? "16g-frozen" : "16g");
		const tA = await host(hA);
		const tB = await host(hB);
		const inA = await joinByCode(g, tA.code);
		check(`(the old tab is in party A${frozen ? ", then frozen" : ""})`, inA);
		const oldId = (await token(g))?.id;
		const g2 = await g.context().newPage();
		g2.on("pageerror", (err) => {
			console.log(`  FAIL page error on 16g2: ${err.message}`);
			failures++;
		});
		// A frozen background tab: its lock held, its socket bound, nothing
		// it is sent handled until it wakes (a busy loop stands in for the
		// freeze, which headless Chrome will not do to a page on demand).
		if (frozen) {
			g.evaluate(() => {
				const end = Date.now() + 12_000;
				while (Date.now() < end);
			}).catch(() => {});
			await sleep(300);
		}
		const t0 = Date.now();
		await g2.goto(`${PARTY}#c=${tB.code}`);
		const offer = g2.locator("[data-move-join]");
		const shown = await offer.waitFor({ timeout: 15_000 }).then(() => true, () => false);
		check("the new tab offers to join the party its link names", shown && /JOIN PARTY \d{6} HERE/.test(await offer.textContent()), await g2.locator(".lobby-sub").first().textContent().catch(() => ""));
		check("…and names the old party as the one open in the other tab", (await g2.locator(".lobby-sub").first().textContent()).includes(tA.code));
		if (shown) {
			const ask = nextDialog(g2, true);
			await offer.click();
			check("…asking before it leaves that party", /Leave party \d{6}.*join party \d{6}/.test(await ask), "");
		}
		const joined = await waitInParty(g2, 30_000);
		const ms = Date.now() - t0;
		check(`…and joins party B${frozen ? " (the frozen tab is hung up on)" : ""}`, joined && (await g2.evaluate(() => window.__party.code)) === tB.code, `${ms} ms`);
		check("…in a bounded time", ms < 30_000, `${ms} ms`);
		check("the host of B sees the newcomer", await waitForMembers(hB, 2));
		let seat = "id-taken";
		for (const end = Date.now() + 15_000; seat === "id-taken" && Date.now() < end; ) {
			seat = await claimOf(tA.code, oldId);
			if (seat === "id-taken") await sleep(500);
		}
		check("the old party's seat is given back", seat !== "id-taken", seat);
		if (frozen) await sleep(12_000); // it wakes
		const said = await g.evaluate(() => document.querySelector(".lobby-sub")?.textContent ?? "").catch(() => "");
		check("the old tab says where the player went", /joined another party in another tab/i.test(said), said);
		check("…and the token names party B", (await g2.evaluate(() => NeonArcade.rejoinToken()?.code)) === tB.code, JSON.stringify(await token(g2)));
		check("the host of A sees the guest gone", await hA.waitForFunction(() => window.__party.room.getMembers().length === 1, null, { timeout: 20_000 }).then(() => true, () => false));
		for (const pg of [hA, hB, g]) await pg.context().close();
	}

	// START A PARTY in a new tab beside the old party's offered only the
	// blocking "open in another tab" (Lokesh, 2026-12-10): START A PARTY
	// HERE makes the move JOIN HERE makes, into a new party of its own.
	console.log("\nworker: START A PARTY in a new tab starts one there");
	{
		const hA = await person("16sA");
		const g = await person("16s");
		const tA = await host(hA);
		check("(the old tab is in party A)", await joinByCode(g, tA.code));
		const oldId = (await token(g))?.id;
		const g2 = await g.context().newPage();
		g2.on("pageerror", (err) => {
			console.log(`  FAIL page error on 16s2: ${err.message}`);
			failures++;
		});
		await g2.goto(PARTY + "&fresh=1"); // the portal's START A PARTY
		const offer = g2.locator("[data-move-start]");
		const shown = await offer.waitFor({ timeout: 15_000 }).then(() => true, () => false);
		check("the new tab offers START A PARTY HERE", shown && (await offer.textContent()) === "START A PARTY HERE", await g2.locator(".lobby-sub").first().textContent().catch(() => ""));
		check("…naming the old party as the one open in the other tab", (await g2.locator(".lobby-sub").first().textContent()).includes(tA.code));
		const fits = await g2.evaluate(() =>
			[...document.querySelectorAll(".lobby-row button")].every((b) => {
				const r = b.getBoundingClientRect();
				return r.left >= 0 && r.right <= innerWidth && r.height >= 44;
			}) && document.documentElement.scrollWidth <= innerWidth,
		);
		check("…its buttons fit a 390 px phone, each a 44 px tap", fits);
		if (shown) {
			const ask = nextDialog(g2, true);
			await offer.click();
			check("…asking before it leaves that party", /Leave party \d{6}.*start a new party here/.test(await ask), "");
		}
		const t2 = await g2.locator(".party-code-digits").waitFor({ timeout: 30_000 }).then(() => token(g2), () => null);
		check("…and hosts a new party", !!t2?.code && t2.code !== tA.code, JSON.stringify(t2));
		check("…without a reload in between", !(await g2.evaluate(() => location.search.includes("fresh"))));
		let seat = "id-taken";
		for (const end = Date.now() + 15_000; seat === "id-taken" && Date.now() < end; ) {
			seat = await claimOf(tA.code, oldId);
			if (seat === "id-taken") await sleep(500);
		}
		check("the old party's seat is given back", seat !== "id-taken", seat);
		const said = await g.evaluate(() => document.querySelector(".lobby-sub")?.textContent ?? "").catch(() => "");
		check("the old tab says the player moved on", /another party in another tab/i.test(said), said);
		check("the host of A sees the guest gone", await hA.waitForFunction(() => window.__party.room.getMembers().length === 1, null, { timeout: 20_000 }).then(() => true, () => false));
		for (const pg of [hA, g]) await pg.context().close();
	}
} catch (err) {
	console.log(`  FAIL ${err.stack ?? err}`);
	failures++;
} finally {
	await browser.close().catch(() => {});
	server.stop();
}

console.log(failures ? `\n${failures} failing` : "\nall passing");
process.exit(failures ? 1 : 0);
