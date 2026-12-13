#!/usr/bin/env node
/**
 * test-same-device.mjs — people beside you, on your phone.
 *
 *   node scripts/test-same-device.mjs
 *
 * Lokesh, 2026-12-08: "in all games where possible allow same device player
 * (bot/person/online)". At SINGLE PLAYER's quick table a bot seat can be a
 * PERSON: someone beside you, who plays that seat on your phone (manifest
 * "sameDevice", docs/sdk-v2.md "People on the host's phone"). What has to
 * hold, game by game:
 *
 *   - the table offers PERSON for every game that takes one, and only those;
 *     the roster's hint names them;
 *   - both people play on the one phone, each as their own seat, beside a
 *     bot where there is room (Connect 4, every Tic Tac Toe, Neon Bid, Five
 *     in a Row, Snakes & Ladders, Ludo), and the game names whose turn it is;
 *   - a hidden-information game (Neon Bid's sealed bids) puts up the pass
 *     cover between two people, every lot, never for a bot, and the next
 *     person's envelope starts empty;
 *   - the cover's taps are 44px and its text 12px at 390x844 and 354x696;
 *   - the card games (29, Bridge, Rummy) pass the phone behind the cover too:
 *     after each tap the hand on screen is the new holder's alone, 29's
 *     hidden trump stays the bidder's, a person beside you can declare at
 *     Bridge and play the dummy, and Rummy's draw and discard are one turn.
 *
 * Screenshots (390x844) go to $NEON_SHOTS when it is set.
 */
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { serve, gameScope, readyToClick, phoneFloors, communityHas, registryLists } from "./serve.mjs";
import { loadPlaywright } from "./playwright.mjs";

const SITE = await serve(8735);
const url = SITE.url;
const TIMEOUT = 30_000;
const SHOTS = process.env.NEON_SHOTS || null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

function chromePath() {
	const found = [process.env.CHROME, "/run/current-system/sw/bin/google-chrome-stable", "/run/current-system/sw/bin/chromium", join(homedir(), ".nix-profile", "bin", "google-chrome-stable")]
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
	console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${ok || !detail ? "" : ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
	if (!ok) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (p, name) => SHOTS && p.screenshot({ path: join(SHOTS, name) });

const { chromium } = loadPlaywright();
const browser = await chromium.launch({ executablePath: chromePath(), args: ["--no-sandbox"] });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
await ctx.addInitScript(() => {
	try {
		localStorage.setItem("neon.rs", "http://127.0.0.1:9");
	} catch {}
	// The host opens a run's first match (lib/sdk-managed.js nextFirst).
	window.NeonArcade = window.NeonArcade || {};
	window.NeonArcade.firstDraw = () => 0;
});
const page = await ctx.newPage();
page.on("pageerror", (err) => check(`no page error`, false, err.message));

/** A community game the registry's pin may not have yet: skips, saying so. */
const pinned = (id) => {
	if (communityHas(`lokeshmohanty/${id}`)) return true;
	if (registryLists(`lokeshmohanty/${id}`)) return check(`lokeshmohanty/${id} is listed in the registry but missing from community/catalog.js`, false), false;
	console.log(`  skip lokeshmohanty/${id} is not in community/catalog.js`);
	return false;
};

const tableCount = (p) => p.locator(".quick-table .quick-n").textContent({ timeout: TIMEOUT }).then(Number);
async function setPlayers(p, n) {
	for (let k = 0; k < 20; k++) {
		const now = await tableCount(p);
		if (now === n) return;
		await p.locator(`.quick-table [data-qt="${now < n ? "plus" : "minus"}"]`).click();
		await p.waitForFunction((was) => Number(document.querySelector(".quick-table .quick-n")?.textContent) !== was, now, { timeout: TIMEOUT });
	}
	throw new Error(`the quick table would not seat ${n}`);
}
const pressed = (p, q) => p.waitForFunction((q) => document.querySelector(q)?.getAttribute("aria-pressed") === "true", q, { timeout: TIMEOUT });

/** The quick table for game `id`, `n` seated (fixed seats: n as it is): the seats in `people` PERSON, the rest bots. */
async function table(p, id, n, people) {
	await p.goto(url(`?game=${encodeURIComponent(id)}&fresh=1`));
	const solo = p.locator("button", { hasText: "SINGLE PLAYER" }).first();
	await Promise.race([solo.waitFor({ timeout: TIMEOUT }), p.locator(".quick-table").waitFor({ timeout: TIMEOUT })]);
	if (!(await p.locator(".quick-table").count())) await solo.click();
	await p.locator(".quick-table").waitFor({ timeout: TIMEOUT });
	if (n && !(await p.locator(".quick-stepper.is-fixed").count())) await setPlayers(p, n);
	const seats = await p.locator(".quick-seat").count();
	for (let i = 1; i < seats; i++) {
		const q = `.quick-table [data-qt="seat${i}-${people.includes(i) ? "person" : "bot"}"]`;
		const want = p.locator(q);
		if (!(await want.count())) throw new Error(`${id}: no ${q} at the table`);
		if ((await want.getAttribute("aria-pressed")) !== "true") await want.click();
		await pressed(p, q);
	}
	return p.evaluate(() => [...document.querySelectorAll(".quick-seat")].map((li) => ({ who: li.querySelector(".quick-who")?.textContent, seg: [...li.querySelectorAll(".quick-seg-btn")].map((b) => b.textContent).join() })));
}
/** START GAME on the table, then the game frame. */
async function start(p) {
	await p.locator(".quick-table button", { hasText: "START GAME" }).first().click();
	await p.waitForFunction(() => window.__game?.handle, null, { timeout: TIMEOUT });
	const F = await gameScope(p, TIMEOUT);
	await F.waitForFunction(() => window.__game?.handle?.debug?.() != null, null, { timeout: TIMEOUT });
	await readyToClick(p);
	return F;
}
const debug = (F) => F.evaluate(() => window.__game.handle.debug());
/** What the shell's party knows: the seats, in order, and which are people here. */
const members = (p) => p.evaluate(() => window.__party.room.getMembers().map((m) => ({ id: m.id, local: m.local === true })));

try {
	// --------------------------------------------------------- the choice
	console.log("\nsame device: PERSON is offered for every game that takes one, and only those");
	const flagged = await page.goto(url("index.html")).then(() =>
		page.evaluate(async () => {
			await NeonArcade.catalogs;
			return NeonArcade.listGames().filter((g) => g.sameDevice).map((g) => [g.id, g.sameDevice]);
		}),
	);
	const ids = flagged.map(([id]) => id);
	const want = ["connect4", "neon-bid", "neon-fission", "tic-tac-toe-js"];
	const community = ["five-in-a-row", "ludo", "snakes-and-ladders", "pairs", "stack-up"].filter((g) => communityHas(`lokeshmohanty/${g}`)).map((g) => `lokeshmohanty/${g}`);
	check("the listed games that take people here: Connect 4, Neon Bid, Neon Fission, Tic Tac Toe, Five in a Row, Ludo, Snakes & Ladders, Pairs, Stack Up (as pinned)", [...want, ...community].every((g) => ids.includes(g)) && !ids.some((g) => /sudoku|survival|bubble|draw-guess/.test(g)), flagged);
	for (const id of [...want, ...community]) {
		await page.goto(url(`?game=${encodeURIComponent(id)}&fresh=1`));
		await page.locator("button", { hasText: "SINGLE PLAYER" }).first().click({ timeout: TIMEOUT });
		await page.locator(".quick-table").waitFor({ timeout: TIMEOUT });
		// A game that can be played alone (Pairs) opens its table at one seat: add the second.
		if (Number(await page.locator(".quick-table .quick-n").textContent()) < 2) {
			await page.locator('.quick-table [data-qt="plus"]').click();
			await page.locator('.quick-table [data-qt="seat1-person"]').waitFor({ timeout: TIMEOUT }).catch(() => {});
		}
		const seg = await page.locator('.quick-table [data-qt="seat1-person"]').count();
		const label = await page.evaluate((id) => NeonArcade.playLabels(NeonArcade.getGame(id)).solo, id);
		check(`${id}: the table offers PERSON for seat 2; the card says SINGLE PLAYER / SAME DEVICE`, seg === 1 && label === "SINGLE PLAYER / SAME DEVICE", { seg, label });
	}
	for (const id of ["neon-survival-mp", ...(communityHas("lokeshmohanty/sudoku") ? ["lokeshmohanty/sudoku"] : [])]) {
		await page.goto(url(`?game=${encodeURIComponent(id)}&fresh=1`));
		await page.locator("button", { hasText: "SINGLE PLAYER" }).first().click({ timeout: TIMEOUT });
		await page.locator(".quick-table").waitFor({ timeout: TIMEOUT }).catch(() => {});
		await sleep(300);
		check(`${id}: no PERSON at its table (it does not take people here)`, (await page.locator('.quick-table [data-qt$="-person"]').count()) === 0);
	}
	// ---------------------------------------------------------- connect 4
	console.log("\nsame device: Connect 4, you and a person beside you");
	{
		const seats = await table(page, "connect4", null, [1]);
		check("the table: you, and Player 2 as a PERSON (BOT / PERSON / ONLINE)", seats.length === 2 && seats[1].who === "Player 2" && seats[1].seg.includes("PERSON"), seats);
		await shot(page, "setup-connect4-person.png");
		const F = await start(page);
		const [me, two] = await members(page);
		const huds = new Set();
		const by = [];
		for (let k = 0; k < 8; k++) {
			const v = await F.waitForFunction(() => {
				const d = window.__game.handle.debug();
				return d.winner === null && d.you && d.you === d.turn && d;
			}, null, { timeout: TIMEOUT }).then((h) => h.jsonValue(), () => null);
			if (!v) break;
			huds.add(await F.locator("#hud").textContent());
			by.push(v.turn === 1 ? v.red : v.yellow);
			// Columns apart, so nobody wins in eight.
			await F.evaluate((col) => window.arcade.act({ col }), [0, 1, 2, 4, 5, 6, 0, 1][k]);
			await F.waitForFunction((n) => window.__game.handle.debug().moves > n, v.moves, { timeout: TIMEOUT });
		}
		const d = await debug(F);
		check("eight discs on one phone, the two sides in turn: you, then the person beside you", d.moves === 8 && by.filter((id) => id === me.id).length === 4 && by.filter((id) => id === two.id).length === 4, { moves: d.moves, by });
		check("…their seat is the bot seat the table marked, and no bot played it", two.local === true && d.yellow === two.id);
		check("…the status names the side to move, by name: \"… 'S TURN\"", [...huds].some((h) => /PLAYER 2'S TURN/.test(h)) && [...huds].every((h) => /'S TURN/.test(h)), [...huds]);
		// END GAME, back to the party screen: the roster's PERSON, and its hint (lib/party.js).
		await page.locator(".party-pill").click();
		await page.locator("button", { hasText: "END GAME" }).first().click();
		await page.locator('dialog.neon-ask[open] [data-ask="yes"]').click();
		await page.waitForFunction(() => !window.__party.game, null, { timeout: TIMEOUT });
		const hint = await page.locator(".party-person-hint").textContent({ timeout: TIMEOUT }).catch(() => "");
		const titles = await page.evaluate((ids) => ids.map((id) => NeonArcade.CATALOG?.find((g) => g.id === id)?.title ?? NeonArcade.getGame(id)?.name), ids);
		check("the roster's hint names every game that takes people here, and says the rest play it as a bot", hint.startsWith("PERSON: someone beside you plays that seat on this phone, in ") && titles.every((t) => hint.includes(t)) && hint.endsWith("Other games play it as a bot."), { hint, titles });
	}

	// -------------------------------------------------------- tic tac toe
	for (const lane of ["tic-tac-toe-js", "tic-tac-toe-c"]) {
		console.log(`\nsame device: Tic Tac Toe (${lane}), you and a person beside you`);
		await table(page, lane, null, [1]);
		const F = await start(page);
		const [me, two] = await members(page);
		const marks = [];
		for (const i of [0, 1, 3, 2, 6]) {
			const v = await F.waitForFunction(() => {
				const d = window.arcade.view;
				return d && d.winner === null && d.you && d.you === d.turn && d;
			}, null, { timeout: TIMEOUT }).then((h) => h.jsonValue(), () => null);
			if (!v) break;
			const hud = await F.locator("#hud").textContent();
			marks.push({ by: v.turn === 1 ? v.x : v.o, hud });
			await F.locator("#ttt button").nth(i).click();
			await F.waitForFunction((n) => window.arcade.view.board.filter(Boolean).length > n, v.board.filter(Boolean).length, { timeout: TIMEOUT });
		}
		const v = await F.evaluate(() => window.arcade.view);
		check(`${lane}: five squares tapped on one phone, X and O by their own seats, X's column wins`, marks.length === 5 && marks.map((m) => m.by).join() === [me.id, two.id, me.id, two.id, me.id].join() && v.winner === 1, { marks, winner: v.winner });
		check(`${lane}: …the status names the mover, never "YOUR TURN"`, marks.every((m) => /'S TURN$/.test(m.hud)) && marks.some((m) => m.hud === "PLAYER 2'S TURN"), marks.map((m) => m.hud));
		const end = await page.locator(".managed-over h2").textContent({ timeout: TIMEOUT }).catch(() => null);
		check(`${lane}: …and the end card names the winner, not YOU WIN`, !!end && end.endsWith("WINS") && end !== "YOU WIN", end);
	}

	// ------------------------------------------------------------ neon bid
	console.log("\nsame device: Neon Bid, you, a person beside you and a bot: the pass cover between your bids");
	{
		await table(page, "neon-bid", 3, [1]);
		const F = await start(page);
		const [me, two, bot] = await members(page);
		await F.waitForFunction(() => window.__game.handle.debug().phase === "bid", null, { timeout: TIMEOUT });
		const covers = [];
		const lots = [];
		for (let lot = 0; lot < 3; lot++) {
			await F.waitForFunction((lot) => {
				const d = window.__game.handle.debug();
				return d.phase === "bid" && d.round === lot && !d.committed;
			}, lot, { timeout: TIMEOUT });
			const first = await debug(F);
			// Whoever holds the phone bids first: a chip, then BID.
			const bidOf = (who) => (who === me.id ? 5 : 10);
			const one = first.actor;
			await F.locator(".nb-chips button", { hasText: String(bidOf(one)) }).first().click();
			await F.locator(".nb-go").click();
			const cover = page.locator(".pass-cover");
			// No cover (seen once on CI, 2026-12-13, lot 2; never locally): say what the game held.
			await cover.waitFor({ timeout: TIMEOUT }).catch(async (e) => {
				const d = await debug(F).catch(() => null);
				const ui = await F.evaluate(() => ({ go: document.querySelector(".nb-go")?.outerHTML, sel: document.querySelector(".nb-chips .sel")?.textContent ?? null })).catch(() => null);
				throw new Error(`lot ${lot + 1}: no pass cover after ${one === me.id ? "your" : "Player 2's"} bid — ${JSON.stringify({ phase: d?.phase, round: d?.round, actor: d?.actor, passing: d?.passing, committed: d?.committed, myBid: d?.myBid, draft: d?.draft, ui })}; ${e.message.split("\n")[0]}`);
			});
			const under = await debug(F);
			const said = (await cover.textContent()).replace(/\s+/g, " ");
			covers.push(said);
			if (lot === 0) {
				await shot(page, "neon-bid-cover.png");
				const geo = await page.evaluate(() => {
					const c = document.querySelector(".pass-cover").getBoundingClientRect();
					const f = document.querySelector(".game-frame").getBoundingClientRect();
					return c.left <= f.left && c.top <= f.top && c.right >= f.right && c.bottom >= f.bottom && getComputedStyle(document.querySelector(".pass-cover")).backgroundColor;
				});
				check("after your bid: \"Pass to Player 2\", TAP WHEN READY, opaque over the whole game", said.includes("Pass to Player 2") && said.includes("TAP WHEN READY") && geo && !/transparent|, 0\)$/.test(geo), { said, geo });
				check("…while it is up, the phone is still yours (your sealed bid under it) and waits for Player 2", under.actor === me.id && under.passing === two.id && under.myBid === 5, { actor: under.actor, passing: under.passing, myBid: under.myBid });
				for (const [w, h] of [
					[390, 844],
					[354, 696],
				]) {
					await page.setViewportSize({ width: w, height: h });
					await sleep(150);
					const fl = await phoneFloors(page, ".pass-cover", { hit: true });
					check(`${w}x${h}: the cover's taps 44px (box and hit area), its text 12px`, !fl.taps.length && !fl.text.length && fl.measured.taps >= 1, fl);
				}
				await page.setViewportSize({ width: 390, height: 844 });
			}
			await cover.click();
			const next = await F.waitForFunction((one) => {
				const d = window.__game.handle.debug();
				return d.actor !== one && d;
			}, one, { timeout: TIMEOUT }).then((h) => h.jsonValue());
			const panel = await F.evaluate(() => document.querySelector(".nb-env output")?.textContent);
			check(`lot ${lot + 1}: a tap hands it over: the next person's own envelope, empty — not the last bid`, next.actor !== one && [me.id, two.id].includes(next.actor) && next.draft === 0 && !next.committed && panel === "0", { actor: next.actor, draft: next.draft, panel });
			const hud = await F.evaluate(() => document.querySelector("#hud")?.textContent ?? "");
			check(`lot ${lot + 1}: …the status says whose bid it is`, hud.includes(next.actor === two.id ? "Player 2's bid" : "'s bid"), hud);
			await F.locator(".nb-chips button", { hasText: String(bidOf(next.actor)) }).first().click();
			await F.locator(".nb-go").click();
			// The lot settles with three bids: the bot's sealed by the host as ever.
			await F.waitForFunction((lot) => window.__game.handle.debug().results.length > lot, lot, { timeout: 60_000 });
			const d = await debug(F);
			lots.push(d.results[lot]);
			check(`lot ${lot + 1}: …the lot settles on all three bids (you 5, Player 2 10, the bot's), no cover for the bot`, d.results[lot]?.bids?.[me.id] === 5 && d.results[lot].bids[two.id] === 10 && bot.id in d.results[lot].bids && (await page.locator(".pass-cover").count()) === 0, d.results[lot]);
		}
		check("every lot, one cover between the two people, each by name", covers.length === 3 && covers.every((c) => /Pass to (Player 2|.+)TAP WHEN READY/.test(c)), covers);
	}

	// ------------------------------------------- the web-games board games
	/**
	 * Play `turns` turns of a community game on one phone with you and a
	 * person (and bots): `act(F, v)` plays the seat on turn through the game's
	 * own controls; the view's `you` says whose hands it is in.
	 */
	async function onePhone(id, n, people, turns, act, ready = (v) => v.myTurn && !v.busy && !v.tumbling, shotName = null) {
		await table(page, `lokeshmohanty/${id}`, n, people);
		const F = await start(page);
		await page.emulateMedia({ reducedMotion: "reduce" });
		const all = await members(page);
		const who = [];
		const hud = new Set();
		const end = Date.now() + 150_000;
		while (who.length < turns && Date.now() < end) {
			const v = await debug(F);
			if (v.over || (v.winner !== null && v.winner !== undefined)) break;
			if (ready(v)) {
				who.push(v.you);
				hud.add(await F.evaluate(() => document.querySelector("[role=status]")?.textContent ?? ""));
				if (shotName && who.length === 2) await shot(page, shotName);
				await act(F, v);
				await sleep(400);
			} else await sleep(150);
		}
		await page.emulateMedia({ reducedMotion: null });
		const seen = new Set(who);
		const want = [0, ...people];
		check(`${id}: ${who.length} turns on one phone, by you and every person beside you (seats ${want.join(", ")}), bots between`, who.length >= turns && want.every((s) => seen.has(s)) && [...seen].every((s) => want.includes(s)), { who, people });
		const marked = all.map((m, i) => m.local === people.includes(i));
		check(`${id}: …the people's seats are the ones the table marked`, marked.every(Boolean), all);
		return { F, hud: [...hud] };
	}

	if (pinned("five-in-a-row")) {
		console.log("\nsame device: Five in a Row, you, a person and a bot");
		const careless = (d) => d.legal.reduce((a, b) => (Math.hypot(b[0] - d.cam.x, b[1] - d.cam.y) < Math.hypot(a[0] - d.cam.x, a[1] - d.cam.y) ? b : a));
		await onePhone("five-in-a-row", 3, [1], 6, (F, v) =>
			F.evaluate((c) => {
				const d = window.__game.handle.debug();
				const cv = document.querySelector(".fr-board canvas");
				const r = cv.getBoundingClientRect();
				const at = { clientX: r.left + d.box.w / 2 + (c[0] - d.cam.x) * d.cam.z, clientY: r.top + d.box.h / 2 + (c[1] - d.cam.y) * d.cam.z, pointerId: 3, pointerType: "touch", isPrimary: true, bubbles: true };
				cv.dispatchEvent(new PointerEvent("pointerdown", at));
				cv.dispatchEvent(new PointerEvent("pointerup", at));
			}, careless(v)),
			(v) => v.myTurn && !v.pending && v.legal?.length,
		);
	}
	if (pinned("snakes-and-ladders")) {
		console.log("\nsame device: Snakes & Ladders, you, two people and a bot");
		await onePhone("snakes-and-ladders", 4, [1, 3], 8, (F) => F.evaluate(() => document.querySelector(".sl-die:not(:disabled)")?.click()));
	}
	if (pinned("ludo")) {
		console.log("\nsame device: Ludo, you, a person and a bot: roll, then a token");
		const { hud } = await onePhone(
			"ludo",
			3,
			[1],
			6,
			async (F) => {
				await F.evaluate(() => document.querySelector(".lu-die:not(:disabled)")?.click());
				// A token to pick, if the roll gave one: the first ring.
				for (let k = 0; k < 20; k++) {
					await sleep(150);
					const d = await debug(F);
					if (d.targets?.length && !d.picking) {
						await F.evaluate(() => document.querySelector(".lu-pick")?.click());
						break;
					}
					if (!d.myTurn || d.stage !== "move") break;
				}
			},
			(v) => v.myTurn && v.stage === "roll" && !v.tumbling && !v.busy,
			"ludo-same-device-turn.png",
		);
		check("ludo: …the status names whose roll it is, never \"YOUR ROLL\"", hud.length && hud.every((h) => !/YOUR ROLL/.test(h)), hud);
	}

	if (pinned("stack-up")) {
		// People sharing a phone can only take turns: one board, swiped in turn (Lokesh, 2026-12-13).
		console.log("\nsame device: Stack Up, you, a person and a bot: turns on one board");
		await table(page, "lokeshmohanty/stack-up", 3, [1]);
		const F = await start(page);
		await F.waitForFunction(() => window.__game.handle.debug().phase === "setup", null, { timeout: TIMEOUT });
		check("stack-up: two people on one phone, no race to pick", (await F.evaluate(() => document.querySelectorAll('.st-opt[aria-label="Mode"]').length)) === 0);
		await F.evaluate(() => document.querySelector('.st-go [data-start="new"]').click());
		await page.emulateMedia({ reducedMotion: "reduce" });
		const who = [];
		const hud = new Set();
		for (const end = Date.now() + 90_000; who.length < 6 && Date.now() < end; ) {
			const v = await debug(F);
			if (v.phase === "over") break;
			if (v.myTurn && !v.busy) {
				who.push(v.players.indexOf(v.you));
				hud.add(await F.evaluate(() => document.querySelector("[role=status]")?.textContent ?? ""));
				await F.evaluate(() => {
					const d = window.__game.handle.debug();
					const dir = window.stackUpRules.DIRS.find((dir) => window.stackUpRules.slide(d.board, d.size, dir).moved);
					dispatchEvent(new KeyboardEvent("keydown", { key: { left: "ArrowLeft", right: "ArrowRight", up: "ArrowUp", down: "ArrowDown" }[dir] }));
				});
				await sleep(300);
			} else await sleep(150);
		}
		await page.emulateMedia({ reducedMotion: null });
		check(`stack-up: ${who.length} turns on one phone, by you and the person beside you (seats 0, 1), the bot between`, who.length >= 6 && who.includes(0) && who.includes(1) && who.every((s) => s === 0 || s === 1), who);
		check("stack-up: …the status names whose turn it is, never \"Your turn\"", hud.size > 0 && [...hud].every((h) => !/Your turn/.test(h)), [...hud]);
	}

	// ------------------------------------------------- the card games
	/**
	 * 29, Bridge and Rummy (lokeshmohanty/card-games, "sameDevice": "private"):
	 * you and a person beside you, bots in the other seats, on one phone. The
	 * platform's cover goes up each time the phone passes between the two;
	 * after the tap the frame holds the next person's view, and no card of the
	 * last person's hand may be left in it. `act(F, v)` plays the seat on turn
	 * through the game's own controls (or arcade.act); `extra(F, before, after)`
	 * runs after each pass for the game's own checks. Stops after `passes`.
	 */
	async function cardsOnePhone(id, n, person, passes, act, { extra = null, shotName = null, onTurn = null } = {}) {
		await table(page, `lokeshmohanty/${id}`, n, [person]);
		const F = await start(page);
		await page.emulateMedia({ reducedMotion: "reduce" });
		const all = await members(page);
		const turns = [];
		const covers = [];
		const leaks = [];
		const status = new Set();
		const handSel = ".tn-hand [data-card], .br-hand-cards [data-card], .br-hand [data-card], .rm-hand [data-card]";
		const end = Date.now() + 180_000;
		while (covers.length < passes && Date.now() < end) {
			if (await page.locator(".pass-cover").count()) {
				const was = await debug(F);
				const said = (await page.locator(".pass-cover").textContent()).replace(/\s+/g, " ");
				if (!covers.length && shotName) await shot(page, `${shotName}-cover.png`);
				await page.locator(".pass-cover").click();
				await F.waitForFunction((s) => window.__game.handle.debug().seat !== s, was.seat, { timeout: TIMEOUT }).catch(() => {});
				await page.locator(".pass-cover").waitFor({ state: "detached", timeout: TIMEOUT }).catch(() => {});
				await sleep(300);
				const now = await debug(F);
				const dom = await F.evaluate((q) => [...document.querySelectorAll(q)].map((e) => Number(e.dataset.card)), handSel);
				const left = was.cards.filter((c) => dom.includes(c) && !now.cards.includes(c));
				if (left.length) leaks.push({ from: was.you, to: now.you, left });
				covers.push({ said, from: was.you, to: now.you, mine: dom.length > 0 && dom.every((c) => now.cards.includes(c) || c === -1) });
				if (extra) await extra(F, was, now);
				continue;
			}
			const v = await debug(F);
			if (v.myTurn ?? v.myMove) {
				turns.push(v.you);
				status.add(await F.evaluate(() => document.querySelector("[role=status]")?.textContent ?? ""));
				if (onTurn) await onTurn(F, v, turns.length);
				await act(F, v);
				await sleep(350);
			} else await sleep(150);
		}
		await page.emulateMedia({ reducedMotion: null });
		const d = await debug(F);
		const seen = new Set(turns);
		check(`${id}: ${turns.length} turns on one phone, by you and Player ${person + 1} (bots between)`, seen.has(0) && seen.has(person) && [...seen].every((s) => s === 0 || s === person), { turns });
		check(`${id}: …the person's seat is the one the table marked, not counted a bot by the game`, all[person]?.local === true && d.bots[person] === false && d.shared?.length === 2, { local: all[person], bots: d.bots, shared: d.shared });
		check(`${id}: …the cover between them each time the phone passed (${covers.length}), naming who to pass to`, covers.length >= passes && covers.every((c) => /Pass to .+TAP WHEN READY/.test(c.said) && c.from !== c.to), covers);
		check(`${id}: …after each tap, the hand on screen is the new holder's own`, covers.every((c) => c.mine), covers);
		check(`${id}: …and no card of the last person's hand is left in it`, leaks.length === 0, leaks);
		check(`${id}: …the status names the seat acting, never "YOUR …"`, status.size > 0 && [...status].every((t) => !/YOUR (TURN|BID|CALL|CARD)/.test(t)), [...status]);
		return { F, d, covers };
	}

	if (pinned("twenty-nine")) {
		console.log("\nsame device: 29, you and a person beside you (partners), two bots: the cover, and the hidden trump");
		const secrets = [];
		await cardsOnePhone(
			"twenty-nine",
			4,
			2,
			5,
			(F, v) =>
				v.phase === "bid"
					? F.evaluate((m) => document.querySelector(m ? ".tn-bids .tn-btn" : ".tn-bids .tn-btn:last-child")?.click(), v.mustBid)
					: v.phase === "trump"
						? F.evaluate(() => document.querySelector(".tn-card")?.click())
						: F.evaluate((c) => document.querySelector(`.tn-card[data-card="${c}"]`)?.click(), v.legal[0]),
			{
				shotName: "twenty-nine",
				// The bidder's trump is theirs alone: passed to anyone else here, the badge is face down.
				extra: async (F, was, now) => {
					if (now.phase !== "play" || now.revealed || now.bidder < 0) return;
					const badge = await F.evaluate(() => document.querySelector(".tn-trump")?.dataset.trump ?? null);
					secrets.push({ to: now.you, bidder: now.bidder, badge, aside: now.aside });
				},
			},
		);
		const others = secrets.filter((x) => x.to !== x.bidder);
		check("29: …the trump stays the bidder's: passed to another person here, the badge is face down and no card laid aside is shown", others.every((x) => x.badge === "hidden" && (x.aside === null || x.aside === -1)), secrets);
	}

	if (pinned("bridge")) {
		console.log("\nsame device: Bridge, you and a person beside you (East), two bots: the cover, a local declarer playing the dummy");
		let bid = false;
		const dummyTurns = [];
		const afterPass = [];
		await cardsOnePhone(
			"bridge",
			4,
			1,
			6,
			async (F, v) => {
				if (v.phase === "auction") {
					// The person beside you declares: 7NT on their first call, everyone else passes.
					if (v.you === 1 && !bid) {
						bid = true;
						return F.evaluate(() => window.arcade.act({ bid: { level: 7, strain: "nt" } }));
					}
					return F.evaluate(() => document.querySelector('.br-btn[data-call="pass"]')?.click());
				}
				if (v.phase === "play") return F.evaluate((c) => document.querySelector(`.br-card[data-card="${c}"]`)?.click(), v.legal[0]);
			},
			{
				shotName: "bridge",
				onTurn: async (F, v) => {
					if (v.phase === "play" && v.playFrom === v.dummy && v.dummy !== v.you) {
						dummyTurns.push({ you: v.you, declarer: v.declarer, shown: await F.evaluate(() => !document.querySelector(".br-dummy").hidden) });
						if (dummyTurns.length === 1) await shot(page, "bridge-local-declarer-dummy.png");
					}
				},
				extra: async (F, was, now) => {
					if (now.phase !== "play" || !Array.isArray(now.dummyCards)) return;
					const row = await F.evaluate(() => [...document.querySelectorAll(".br-dummy [data-card]")].map((e) => Number(e.dataset.card)));
					afterPass.push({ to: now.you, declarer: now.declarer, dummyRow: row.length && row.every((c) => now.dummyCards.includes(c)), declarerHidden: now.you === now.declarer || !was.cards.some((c) => row.includes(c)) });
				},
			},
		);
		check("Bridge: the person beside you declared, and played the dummy from their own view (the dummy row on screen)", dummyTurns.length > 0 && dummyTurns.every((t) => t.you === 1 && t.declarer === 1 && t.shown), dummyTurns);
		check("Bridge: …passed back to you in the play, the dummy is face up for you too, the declarer's own hand not", afterPass.length > 0 && afterPass.every((x) => x.dummyRow && x.declarerHidden), afterPass);
	}

	if (pinned("rummy")) {
		console.log("\nsame device: Rummy, you, a person beside you and a bot: draw and discard, the cover between you");
		const draws = [];
		await cardsOnePhone(
			"rummy",
			3,
			1,
			4,
			async (F, v) => {
				if (!v.drawn) {
					await F.evaluate(() => document.querySelector("#rm-stock").click());
					const after = await F.waitForFunction((n) => {
						const d = window.__game.handle.debug();
						return d.drawn && d.cards.length > n && d;
					}, v.cards.length, { timeout: TIMEOUT }).then((h) => h.jsonValue(), () => null);
					draws.push({ you: v.you, kept: after?.you === v.you && after?.turn === v.you, cover: await page.locator(".pass-cover").count() });
					if (draws.length === 2) await shot(page, "rummy-local-draw.png");
					return;
				}
				const c = v.cards.at(-1);
				await F.evaluate((c) => document.querySelector(`.rm-card[data-card="${c}"]`)?.click(), c);
				await F.evaluate(() => [...document.querySelectorAll(".rm-btn")].find((b) => b.textContent === "DISCARD")?.click());
			},
			{ shotName: "rummy" },
		);
		check("Rummy: each person's draw stays theirs to discard: no cover, no bot move between their draw and their discard", draws.some((x) => x.you === 1) && draws.every((x) => x.kept && x.cover === 0), draws);
	}
} catch (err) {
	check("the run completes", false, err.stack?.split("\n").slice(0, 4).join(" ") ?? String(err));
} finally {
	await browser.close();
	SITE.stop();
}
console.log(failures ? `\n${failures} same-device check(s) failed` : "\nall same-device checks passed");
process.exit(failures ? 1 : 0);
