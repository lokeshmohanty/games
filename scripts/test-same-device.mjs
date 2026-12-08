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
 *   - the cover's taps are 44px and its text 12px at 390x844 and 354x696.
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
	const community = ["five-in-a-row", "ludo", "snakes-and-ladders"].filter((g) => communityHas(`lokeshmohanty/${g}`)).map((g) => `lokeshmohanty/${g}`);
	check("the listed games that take people here: Connect 4, Neon Bid, Neon Fission, Tic Tac Toe, Five in a Row, Ludo, Snakes & Ladders (as pinned)", [...want, ...community].every((g) => ids.includes(g)) && !ids.some((g) => /sudoku|survival|bubble|draw-guess/.test(g)), flagged);
	for (const id of [...want, ...community]) {
		await page.goto(url(`?game=${encodeURIComponent(id)}&fresh=1`));
		await page.locator("button", { hasText: "SINGLE PLAYER" }).first().click({ timeout: TIMEOUT });
		await page.locator(".quick-table").waitFor({ timeout: TIMEOUT });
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
			await cover.waitFor({ timeout: TIMEOUT });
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
} catch (err) {
	check("the run completes", false, err.stack?.split("\n").slice(0, 4).join(" ") ?? String(err));
} finally {
	await browser.close();
	SITE.stop();
}
console.log(failures ? `\n${failures} same-device check(s) failed` : "\nall same-device checks passed");
process.exit(failures ? 1 : 0);
