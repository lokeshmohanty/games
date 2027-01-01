// scripts/test-protocol.mjs — SDK v2's wire, checked against its schema.
//
// sdk/v2/protocol.json is the contract every language's game is written to,
// so the shell must say exactly what it promises and nothing else. Three real
// browser peers form a party (invites, no room server), add a bot, and play
// scripts/fixtures/protocol-game — a fixture that uses every service once —
// loaded through the dev kit. Every message that crosses a frame, in both
// directions, is recorded through `NeonArcade.sdkTrace` and validated against
// the schema; the fixture's own report says each service did what it should.
// It also checks that the catalogue was covered: a message type the shell
// never sent or answered is listed.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SCHEMA, deref, validate } from "./protocol-check.mjs";
import { PORT_OFFSET, gameFrame, pickGame, serve, spawnServer } from "./serve.mjs";
import { loadPlaywright } from "./playwright.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TIMEOUT = 40_000;
const DEV_PORT = 5190 + PORT_OFFSET;
// Not reached by this run: join/leave need a peer to come and go mid-game,
// hostNew leaves the party. test-party covers those paths in the shell.
// runtime.file: only a Python game asks (test-conformance's Python example).
// http, address: a web app's (test-webapp).
// cover: only a game with manifest "sameDevice" may ask (test-managed 4c,
// scripts/fixtures/pass-game, checks it against the schema).
const NOT_EXERCISED = new Set(["join", "leave", "hostNew", "runtime.file", "http", "address", "cover"]);
// Layer 2 (managed state) has its own run: scripts/test-managed.mjs.
const LAYER2 = new Set(["act", "input", "idle", "rules", "view", "rejected"]);
// What each peer's fixture must report, named here so a step whose event
// never comes fails instead of going missing from the report.
const EVERYONE = ["init", "theme", "theme.set", "roster", "ready", "channels+bin+emitAs", "meta", "fire-and-forget", "settings", "asset", "asset outside the folder is refused", "commit+verify", "timer", "paused", "done"];
const EXPECTED = {
	host: [...EVERYONE, "ask", "seal.send", "sealed (to a bot, on the host)", "timer collect", "wait skip"],
	p2: [...EVERYONE, "sealed", "takeOver"],
	p3: [...EVERYONE, "sealed"],
};

let failures = 0;
const check = (label, ok, detail = "") => {
	console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${!ok && detail ? ` — ${detail}` : ""}`);
	if (!ok) failures++;
};

// -- the browsers ---------------------------------------------------------------

function chromePath() {
	const found = [
		process.env.CHROME,
		"/run/current-system/sw/bin/google-chrome-stable",
		"/run/current-system/sw/bin/chromium",
		join(homedir(), ".nix-profile", "bin", "google-chrome-stable"),
	]
		.filter(Boolean)
		.find((p) => existsSync(p));
	if (!found) throw new Error("no system Chrome found; set CHROME=/path/to/chrome");
	return found;
}

const site = await serve(8737);
const dev = await spawnServer("node", [join(ROOT, "sdk/dev-server.mjs"), join(ROOT, "scripts/fixtures"), String(DEV_PORT)], { env: { ...process.env, NEON_PLATFORM: site.base } }, /^serving /m);
const devBase = `http://127.0.0.1:${DEV_PORT}/protocol-game/`;

const { chromium } = loadPlaywright();
const browser = await chromium.launch({ executablePath: chromePath(), args: ["--no-sandbox"] });
// Every message across a frame, JSON-safe (an ArrayBuffer becomes its size).
const trace = () => {
	window.__sdk = [];
	window.NeonArcade = window.NeonArcade || {};
	NeonArcade.turnWaitMs = 500; // the shell's turn-wait banner, 30 s for real
	NeonArcade.sdkTrace = (dir, m) => {
		const safe = JSON.parse(JSON.stringify(m, (_k, v) => (v instanceof ArrayBuffer ? { $buffer: v.byteLength } : v)));
		window.__sdk.push([dir, safe]);
	};
};
const pages = [];
for (const tag of ["host", "p2", "p3"]) {
	// A context each: three phones, so three storages. In one context the
	// peers shared localStorage, and one peer's settings.change reached the
	// others through `storage` — their own change of the same switch was
	// then no change, never announced ("settings", CI 2026-12-09/11).
	const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
	await context.addInitScript(trace);
	const page = await context.newPage();
	page.on("pageerror", (err) => check(`no page error on ${tag}`, false, err.message));
	page.on("console", (msg) => /Content Security Policy|Refused to/.test(msg.text()) && check(`no CSP violation on ${tag}`, false, msg.text()));
	pages.push(page);
}
const [host, p2, p3] = pages;
const withDev = (url) => {
	const u = new URL(url);
	u.searchParams.set("dev", devBase);
	return u.href;
};

/** Pretend a tab went to the background (or came back): what a phone does on switching apps. */
const setHidden = (page, hidden) =>
	page.evaluate((hidden) => {
		Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
		Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
		document.dispatchEvent(new Event("visibilitychange"));
	}, hidden);

async function invite(inviter, joiner) {
	await inviter.locator("button", { hasText: "ADD PLAYER" }).first().click();
	const box = inviter.locator("textarea.share-code").first();
	await box.waitFor({ timeout: TIMEOUT });
	await joiner.goto(withDev(await box.inputValue()));
	const replyBox = joiner.locator("textarea.share-code").first();
	await replyBox.waitFor({ timeout: TIMEOUT });
	await inviter.locator("textarea.share-code").last().fill(await replyBox.inputValue());
	await inviter.locator("button.neon-btn", { hasText: /^CONNECT$/ }).first().click();
	await joiner.locator(".party-member").first().waitFor({ timeout: TIMEOUT });
}

try {
	console.log("\nprotocol: a party of three and a bot");
	const q = new URLSearchParams({ dev: devBase, fresh: "1", rs: "http://127.0.0.1:1" });
	await host.goto(`${site.base}/?${q}`);
	await host.locator(".party-member").first().waitFor({ timeout: TIMEOUT });
	await invite(host, p2);
	await invite(host, p3);
	await host.locator(".party-member").nth(2).waitFor({ timeout: TIMEOUT });
	await host.locator("button", { hasText: "ADD BOT" }).first().click({ timeout: TIMEOUT });
	await host.locator(".party-member").nth(3).waitFor({ timeout: TIMEOUT });
	// Everyone seated (a free game: any side), so the clock waits for all four.
	await host.evaluate(() => {
		const r = window.__party.room;
		for (const m of r.getMembers()) r.setTeam(m.id, "A");
	});
	await pickGame(host, host.locator(".party-game", { hasText: "PROTOCOL CHECK" }), TIMEOUT);
	const frames = await Promise.all(pages.map((p) => gameFrame(p, TIMEOUT)));
	check("the fixture mounts on all three", frames.length === 3);

	// The host asks a question; the shell's dialog answers it.
	const asked = frames[0].evaluate(() => window.fixtureAsk());
	await host.locator("dialog.neon-ask[open] [data-ask='yes']").click({ timeout: TIMEOUT });
	await asked;

	// The shell's own news: the theme changes; a player whose turn it is hides
	// their tab and the host skips them; the host hides theirs, which pauses all.
	// On every phone: a theme is each device's own (since a context each).
	await Promise.all(pages.map((p) => p.evaluate(() => NeonArcade.theme.set({ theme: "neon" }))));
	const turnOf = await frames[0].evaluate(() => window.arcade.party.members.map((m) => m.id).filter((id) => !id.startsWith("bot_") && id !== window.arcade.party.self).sort()[0]);
	const waiting = pages[await Promise.all(pages.map((p) => p.evaluate(() => window.__party.room.selfId))).then((ids) => ids.indexOf(turnOf))];
	await setHidden(waiting, true);
	// On the party page, not in the frame: the banner is a shell service now.
	const skip = host.locator(".turn-wait:not([hidden]) button", { hasText: "SKIP TURN" });
	const shown = await skip.waitFor({ timeout: TIMEOUT }).then(() => true, () => false);
	const onTop = shown && (await skip.evaluate((b) => {
		const r = b.getBoundingClientRect();
		return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === b;
	}));
	check("the shell draws the turn-wait banner, over the game frame", onTop, shown ? "covered by something" : "no banner");
	if (shown) await skip.click();
	await setHidden(waiting, false);
	await setHidden(host, true);
	await new Promise((r) => setTimeout(r, 1500));
	await setHidden(host, false);

	const report = async (f) => f.evaluate(() => window.arcade.debug());
	const end = Date.now() + 60_000;
	let reports = await Promise.all(frames.map(report));
	while (!reports.every((r) => r.steps.done) && Date.now() < end) {
		await new Promise((r) => setTimeout(r, 500));
		reports = await Promise.all(frames.map(report));
	}
	// The shell's own request, as when the crown moves: p2's frame carries on.
	const kept = await p2.evaluate(() => window.__party.handle.takeOver());
	check("takeOver reaches the frame and its answer comes back", kept === true);
	reports = await Promise.all(frames.map(report));

	console.log("\nprotocol: every service, as each peer saw it");
	const who = ["host", "p2", "p3"];
	for (const name of [...new Set(Object.values(EXPECTED).flat())]) {
		const bad = reports
			.map((r, i) => [who[i], r.steps[name]])
			.filter(([w, v]) => EXPECTED[w].includes(name) && v !== true)
			.map(([w, v]) => `${w}: ${v === undefined ? "never reported" : v}`);
		check(name, !bad.length, bad.join("; "));
	}
	const extra = reports.flatMap((r, i) => Object.keys(r.steps).filter((k) => !EXPECTED[who[i]].includes(k)).map((k) => `${who[i]}: ${k}`));
	check("…and no step the test does not know about", !extra.length, extra.join(", "));

	// Back to the lobby: the host's `end`, then everyone's `unmount`.
	// Seen once on a loaded GitHub runner (2026-11-16): the host's frame had
	// been detached by here. party.js remounts a host's game as a guest's
	// when the crown moved off it for longer than CROWN_SETTLE_MS (a link
	// blip under load); this says what the host believed then, and takes
	// the frame that is there now, so the run still checks its messages.
	let endFrame = frames[0];
	if (endFrame.isDetached()) {
		const state = await host.evaluate(() => ({ self: window.__party.room.selfId, host: window.__party.room.hostId(), game: window.__party.game }));
		console.log(`  info the host's game frame was remounted before the end: ${JSON.stringify(state)}`);
		endFrame = await gameFrame(host, TIMEOUT);
	}
	// `end` unmounts the very frame this call runs in, and on a loaded
	// machine the unmount beats the call's own answer back to Playwright
	// ("Frame was detached", CI run 44143511384; locally under CPU load every
	// time, the crown never having moved). That error is the end working:
	// what it did is checked on the page, and `end` itself in the trace below.
	await endFrame.evaluate(() => window.fixtureEnd()).catch((err) => {
		if (!/detached/i.test(err.message)) throw err;
	});
	const ended = await host.locator(".game-frame").waitFor({ state: "detached", timeout: TIMEOUT }).then(() => true, () => false);
	check("the host's end takes the game down", ended && (await host.evaluate(() => window.__party.game)) === null);
	const counted = await host.evaluate(() => Object.values(JSON.parse(localStorage.getItem("neon.stats") ?? "{}")).reduce((n, g) => n + (g.played | 0), 0));
	check("a game that sends no `match` and ends twice the same way is counted twice (a rematch is not swallowed)", counted >= 2, counted);

	console.log("\nprotocol: every message against sdk/v2/protocol.json");
	const traced = (await Promise.all(pages.map((p) => p.evaluate(() => window.__sdk)))).flat();
	const toShell = SCHEMA.$defs.toShell;
	const toFrame = SCHEMA.$defs.toFrame;
	const wrong = [];
	for (const [dir, m] of traced) {
		const problems = validate(m, dir === "toShell" ? toShell : toFrame);
		if (problems.length) wrong.push(`${dir} ${m.t}: ${problems.slice(0, 2).join("; ")}`);
	}
	check(`all ${traced.length} messages conform`, !wrong.length, [...new Set(wrong)].slice(0, 6).join(" | "));

	const seen = { toShell: new Set(), toFrame: new Set() };
	for (const [dir, m] of traced) seen[dir].add(m.t);
	for (const dir of ["toShell", "toFrame"]) {
		const types = SCHEMA.$defs[dir].oneOf.map((r) => deref(r.$ref).properties.t.const);
		const missing = types.filter((t) => !seen[dir].has(t) && !NOT_EXERCISED.has(t) && !LAYER2.has(t));
		check(`every ${dir === "toShell" ? "frame → shell" : "shell → frame"} message was exercised`, !missing.length, `never seen: ${missing.join(", ")}`);
		const unknown = [...seen[dir]].filter((t) => !types.includes(t));
		check(`…and nothing outside the catalogue (${dir})`, !unknown.length, unknown.join(", "));
	}
} catch (err) {
	check("the run completes", false, err.stack?.split("\n").slice(0, 3).join(" ") ?? String(err));
} finally {
	await browser.close();
	dev.kill();
	site.stop();
}
console.log(failures ? `\n${failures} protocol check(s) failed` : "\nall protocol checks passed");
process.exit(failures ? 1 : 0);
