#!/usr/bin/env node
/**
 * test-inputs.mjs — every way a player can do each core action, done the way
 * a thumb does it, and the action checked to have happened.
 *
 *   node scripts/test-inputs.mjs [game…]          (a game's id: only those)
 *   NEON_BROWSER=webkit|firefox node scripts/test-inputs.mjs
 *
 * Lokesh, 2026-12-11: "In Neon Bid there are 3 ways to set your bid (coins,
 * +/-, ruler); the ruler is not working right now, it was working before."
 * Every suite tapped BID with `.click()` or `arcade.act()`; none moved the
 * ruler, so nothing would have said so. The inventory of methods, and which
 * check covers each, is docs/inputs.md: a method added to a game gets a line
 * there and a check here (or in the suite that already drives it).
 *
 * The phone is Playwright's own descriptor: "Pixel 7" (Android Chrome's UA,
 * a touch screen, DPR 2.625) in the system Chrome, "iPhone 15" in WebKit,
 * and in Firefox (which takes no `isMobile`) a 390x844 touch screen. Taps are
 * `page.touchscreen.tap`, a real touch on every engine. Drags, holds and
 * flicks are real touches in Chrome (CDP `Input.dispatchTouchEvent`, as the
 * browser feeds a finger in, with a finger's size); Playwright has no touch
 * drag for WebKit or Firefox, so there they are the mouse (`page.mouse`),
 * which still goes through the browser's own hit test and pointer events —
 * said once per run, not silently.
 */
import { communityHas, gameScope, readyToClick, registryLists, serve, settled } from "./serve.mjs";
import { ENGINE, engineSkip, launchEngine, launchFirefox, loadPlaywright } from "./playwright.mjs";

const TIMEOUT = 30_000;
const ONLY = process.argv.slice(2);
const want = (id) => !ONLY.length || ONLY.includes(id);

let failures = 0;
const check = (label, ok, detail = "") => {
	console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${!ok && detail !== "" ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
	if (!ok) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const pw = loadPlaywright();
const site = await serve(8752);

/** The phone each engine plays (see the header). */
const DEVICE = {
	chromium: { ...pw.devices["Pixel 7"], viewport: { width: 390, height: 844 } },
	webkit: { ...pw.devices["iPhone 15"] },
	firefox: { viewport: { width: 390, height: 844 }, hasTouch: true, deviceScaleFactor: 3 },
};
async function launch() {
	if (ENGINE === "firefox") {
		const browser = await launchFirefox(pw);
		return browser && { browser, device: DEVICE.firefox };
	}
	return { browser: await launchEngine(pw, { args: ["--no-sandbox", "--autoplay-policy=no-user-gesture-required"] }), device: DEVICE[ENGINE] };
}
const launched = await launch();
if (!launched) {
	// launchFirefox said why (and fails instead under NEON_FIREFOX=1).
	site.stop();
	process.exit(0);
}
const { browser, device } = launched;
console.log(`test-inputs: ${ENGINE}, ${device.isMobile ? "a phone" : "a touch screen"} ${device.viewport.width}x${device.viewport.height}`);
if (ENGINE !== "chromium") console.log("  (drags, holds and flicks are the mouse here: Playwright has no touch drag outside Chromium)");

/** A phone that never reaches the deployed room server. */
async function phone() {
	const ctx = await browser.newContext({ ...device });
	await ctx.addInitScript(() => {
		try {
			localStorage.setItem("neon.rs", "http://127.0.0.1:9");
		} catch {}
	});
	const page = await ctx.newPage();
	page.on("pageerror", (err) => check(`no page error (${err.message})`, false));
	return page;
}

/**
 * A finger on `page`. Points are the page's (a framed element's
 * `boundingBox()` is already in them). `tap` is a real touch everywhere;
 * `drag` goes from a point through `path` (points, or a function of
 * 0..1) in `steps` moves `ms` apart, after `hold` ms down.
 */
async function finger(page) {
	const cdp = ENGINE === "chromium" ? await page.context().newCDPSession(page) : null;
	const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1, radiusX: 11, radiusY: 13, force: 0.5 }] });
	const f = {
		touch: !!cdp,
		// In Chrome a tap within about a second of a drag's release gives no
		// click: it only ends what the drag began, as a tap on a fling does
		// (seen under CDP touch, 2026-12-11; on a phone: VERIFY). A person's
		// next tap comes later; so does this one.
		dragEnd: 0,
		async tap(x, y) {
			const wait = f.dragEnd + 1200 - Date.now();
			if (cdp && wait > 0) await sleep(wait);
			await page.touchscreen.tap(x, y);
		},
		async down(x, y) {
			if (cdp) return touch("touchStart", x, y);
			await page.mouse.move(x, y);
			await page.mouse.down();
		},
		move: (x, y) => (cdp ? touch("touchMove", x, y) : page.mouse.move(x, y)),
		async up() {
			await (cdp ? touch("touchEnd") : page.mouse.up());
			f.dragEnd = Date.now();
		},
		async drag([x0, y0], [x1, y1], { steps = 12, ms = 16, hold = 0 } = {}) {
			await f.down(x0, y0);
			if (hold) await sleep(hold);
			for (let i = 1; i <= steps; i++) {
				await f.move(x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps);
				await sleep(ms);
			}
			await f.up();
		},
		async hold([x, y], ms) {
			await f.down(x, y);
			await sleep(ms);
			await f.up();
		},
	};
	return f;
}
/** The middle of `sel` in frame F (the nth match), in the page's points; and its box. */
async function spot(F, sel, nth = 0) {
	const loc = F.locator(sel).nth(nth);
	// A panel rebuilt between the wait and the measure (Neon Bid's, as a lot
	// opens) gives a null box: measure the new one.
	const until = Date.now() + TIMEOUT;
	for (;;) {
		await loc.waitFor({ state: "visible", timeout: Math.max(1, until - Date.now()) });
		const b = await loc.boundingBox();
		if (b) return { x: b.x + b.width / 2, y: b.y + b.height / 2, box: b };
		if (Date.now() > until) throw new Error(`${sel}: no box`);
		await sleep(50);
	}
}
/**
 * `spot`, once the element is at rest (playwright-traps: a dealt or flying
 * card is not where it will be; on CI a card still settling took a tap
 * meant for its neighbour): the same box twice, 150 ms apart.
 */
async function stillSpot(F, sel, nth = 0) {
	let at = await spot(F, sel, nth);
	for (let k = 0; k < 15; k++) {
		await sleep(150);
		const again = await spot(F, sel, nth);
		const still = Math.abs(again.x - at.x) < 0.5 && Math.abs(again.y - at.y) < 0.5;
		at = again;
		if (still) break;
	}
	return at;
}
const debug = (F) => F.evaluate(() => window.__game.handle.debug());
const until = (F, fn, arg, timeout = TIMEOUT) => F.waitForFunction(fn, arg, { timeout });

/** The game with bots from its SINGLE PLAYER address, `players` seated at the quick table (all bots but you). */
async function solo(page, id, players) {
	await page.goto(site.url(`?game=${id}&fresh=1&mode=bots`));
	const which = await (
		await page.waitForFunction(() => {
			const go = document.querySelector(".quick-table .quick-go button");
			return go && go.getClientRects().length ? "table" : window.__party?.game ? "game" : null;
		}, null, { timeout: TIMEOUT })
	).jsonValue();
	if (which === "table" && players) {
		const count = () => page.locator(".quick-table .quick-n").textContent().then(Number);
		for (let k = 0; k < 10 && (await count()) !== players; k++) {
			const now = await count();
			if (!(await page.locator(`.quick-table [data-qt="${now < players ? "plus" : "minus"}"]`).count())) break; // a fixed table
			await page.locator(`.quick-table [data-qt="${now < players ? "plus" : "minus"}"]`).click();
			await page.waitForFunction((was) => Number(document.querySelector(".quick-table .quick-n")?.textContent) !== was, now, { timeout: TIMEOUT });
		}
	}
	if (which === "table") await page.locator(".quick-table .quick-go button").click();
	await page.waitForFunction(() => window.__game?.handle, null, { timeout: TIMEOUT });
	const F = await gameScope(page, TIMEOUT);
	await until(F, () => window.__game?.handle?.debug?.() != null);
	await readyToClick(page);
	return F;
}

/** Run one game's checks; a throw is one failure with what it was doing, and the next game goes on. */
async function game(id, title, fn) {
	if (!want(id)) return;
	console.log(`\n${title}`);
	const page = await phone();
	const t0 = Date.now();
	try {
		await fn(page);
	} catch (err) {
		check(`${id}: ${err.message.split("\n")[0]}`, false);
	}
	await page.context().close();
	console.log(`  (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
}

// ------------------------------------------------------------------ neon bid
//
// The bid has five ways in (RULES.md "Controls"): drag a credit chip from its
// stack into the envelope (or tap the stack), pull one back out, the ruler
// (a range input: drag its knob, or tap along it), −/+ by one, and the quick
// numbers (0, 5, 10, 25). Two ways to seal it: BID (PASS at 0), or drag/flick
// the envelope up. Each is checked to change the bid by what it should, and
// the ruler's value to be the bid that is sealed — the report was about it.
await game("neon-bid", "inputs: Neon Bid, every way to set and seal a bid", async (page) => {
	const F = await solo(page, "neon-bid", 2);
	const f = await finger(page);
	const bidOpen = (lot) => until(F, (lot) => {
		const d = window.__game.handle.debug();
		return d.phase === "bid" && d.round === lot && !d.committed && !d.readHold && !d.sliding && !d.holding;
	}, lot, 90_000);
	const draft = async () => {
		const d = await debug(F);
		const ui = await F.evaluate(() => ({ out: Number(document.querySelector(".nb-env output")?.textContent), ruler: Number(document.querySelector(".nb-slide")?.value) }));
		return { draft: d.draft, chips: d.chips.reduce((a, b) => a + b, 0), ...ui };
	};
	/** The draft once it is `n` everywhere: the game's, the chips in the envelope, its number and the ruler. */
	const shows = (n) => settled(draft, (v) => v.draft === n && v.chips === n && v.out === n && v.ruler === n, 3000);
	const agree = (v) => v.draft === v.chips && v.draft === v.out && v.draft === v.ruler;
	/** Where value `v` sits on the ruler (the knob's middle), in page points. */
	const rulerAt = async (v) => {
		const { box } = await spot(F, ".nb-slide");
		const max = Number(await F.locator(".nb-slide").getAttribute("max"));
		const knob = 44; // .nb-slide's thumb (neon-bid.css)
		return [box.x + knob / 2 + (v / max) * (box.width - knob), box.y + box.height / 2];
	};

	// Lot 1: the ruler first.
	await bidOpen(0);
	await readyToClick(page);
	let v = await draft();
	check("lot 1 opens on a bid of 0 everywhere (the game, the envelope, the ruler)", v.draft === 0 && agree(v), v);
	const credits = Number(await F.locator(".nb-slide").getAttribute("max"));
	// A drag from the knob, as slow as a careful thumb.
	await f.drag(await rulerAt(0), await rulerAt(60), { steps: 20, ms: 30 });
	v = await settled(draft, (v) => v.draft > 0);
	check(`the ruler: a drag of its knob from 0 to the 60 mark sets the bid there (58–62 of ${credits})`, v.draft >= 58 && v.draft <= 62 && agree(v), v);
	// A drag that starts on the track away from the knob (it jumps there, then follows).
	await f.drag(await rulerAt(80), await rulerAt(30), { steps: 10 });
	v = await settled(draft, (v) => v.draft < 58);
	check("the ruler: a drag begun on the track, away from the knob, sets the bid where it ends (28–32)", v.draft >= 28 && v.draft <= 32 && agree(v), v);
	// A tap on the track.
	const [tx, ty] = await rulerAt(20);
	await f.tap(tx, ty);
	v = await settled(draft, (v) => v.draft < 28);
	check("the ruler: a tap along it sets the bid there (18–22)", v.draft >= 18 && v.draft <= 22 && agree(v), v);
	const fromRuler = v.draft;

	// −/+ by one.
	const plus = await spot(F, '.nb-step button[aria-label="bid one more"]');
	await f.tap(plus.x, plus.y);
	await shows(fromRuler + 1);
	await f.tap(plus.x, plus.y);
	v = await shows(fromRuler + 2);
	check("+: each tap one more", v.draft === fromRuler + 2 && agree(v), v);
	const minus = await spot(F, '.nb-step button[aria-label="bid one less"]');
	await f.tap(minus.x, minus.y);
	v = await shows(fromRuler + 1);
	check("−: a tap one less", v.draft === fromRuler + 1 && agree(v), v);

	// The quick numbers.
	const ten = await spot(F, '.nb-chips button[aria-label="bid 10"]');
	await f.tap(ten.x, ten.y);
	v = await shows(10);
	check("a quick number: 10 sets the bid to 10", v.draft === 10 && agree(v), v);

	// The chips: tap a stack, drag one in, pull one out.
	const five = await spot(F, '.nb-stack[data-v="5"]');
	await f.tap(five.x, five.y);
	v = await shows(15);
	check("a chip stack: a tap puts one 5 in (10 → 15)", v.draft === 15 && agree(v), v);
	const one = await spot(F, '.nb-stack[data-v="1"]');
	const env = await spot(F, ".nb-env");
	await f.drag([one.x, one.y], [env.x, env.y], { steps: 14 });
	v = await shows(16);
	check("a chip dragged from its stack into the envelope: one more 1 (15 → 16)", v.draft === 16 && agree(v), v);
	await f.drag([env.x, env.y], [env.x, env.y + env.box.height + 70], { steps: 12 });
	v = await shows(15);
	check("a chip pulled down out of the envelope: its top chip back (16 → 15)", v.draft === 15 && agree(v), v);

	// The ruler again, then BID: the ruler's value is what is sealed.
	await f.drag(await rulerAt(15), await rulerAt(42), { steps: 12 });
	v = await settled(draft, (v) => v.draft > 30);
	const ruled = v.ruler;
	const go = await spot(F, ".nb-go");
	const label = await F.locator(".nb-go").textContent();
	await f.tap(go.x, go.y);
	const sealed = await settled(() => debug(F), (d) => d.committed, 10_000);
	check(`BID (it said "${label}"): the bid sealed is the ruler's (${ruled})`, sealed.committed && sealed.myBid === ruled && label === `BID ${ruled}`, { committed: sealed.committed, myBid: sealed.myBid, ruled, label });

	// Lot 2: chips, then the envelope flicked up to the table.
	await bidOpen(1);
	await readyToClick(page);
	const zero = await spot(F, '.nb-chips button[aria-label="pass"]');
	await f.tap(zero.x, zero.y);
	await shows(0);
	const fiveB = await spot(F, '.nb-stack[data-v="5"]');
	await f.tap(fiveB.x, fiveB.y);
	await f.tap(fiveB.x, fiveB.y);
	v = await shows(10);
	check("lot 2: two taps on the 5s make 10", v.draft === 10 && agree(v), v);
	const env2 = await spot(F, ".nb-env");
	await f.drag([env2.x, env2.y], [env2.x, env2.y - 120], { steps: 6, ms: 8 });
	const flicked = await settled(() => debug(F), (d) => d.committed, 10_000);
	check("the envelope flicked up: sealed and sent, with the 10 in it", flicked.committed && flicked.myBid === 10, { committed: flicked.committed, myBid: flicked.myBid });

	// Lot 3: a slow drag of the envelope up, high enough (no flick).
	await bidOpen(2);
	await readyToClick(page);
	const one3 = await spot(F, '.nb-stack[data-v="1"]');
	await f.tap(zero.x, zero.y);
	await shows(0);
	await f.tap(one3.x, one3.y);
	await shows(1);
	const env3 = await spot(F, ".nb-env");
	await f.drag([env3.x, env3.y], [env3.x, env3.y - 90], { steps: 30, ms: 40 });
	const lifted = await settled(() => debug(F), (d) => d.committed, 10_000);
	check("the envelope dragged slowly up past its mark: sealed with the 1 in it", lifted.committed && lifted.myBid === 1, { committed: lifted.committed, myBid: lifted.myBid });
});

// ------------------------------------------------------------ connect 4
// Tap a column; or hold the disc (it comes up over the column under the
// finger), carry it along the top, and let go over another.
await game("connect4", "inputs: Connect 4, a tap on a column and a disc carried to another", async (page) => {
	const F = await solo(page, "connect4", 2);
	const f = await finger(page);
	const mine = (d, col) => d.board.filter((row) => row[col] === d.you).length;
	const myTurn = () => until(F, () => {
		const d = window.__game.handle.debug();
		return d.started && d.winner === null && d.you && d.turn === d.you;
	});
	const colX = async (col) => {
		const { box } = await spot(F, "#board");
		const cols = (await debug(F)).board[0].length;
		return [box.x + (box.width / cols) * (col + 0.5), box.y + box.height / 2];
	};
	await myTurn();
	let d = await debug(F);
	const before3 = mine(d, 3);
	await f.tap(...(await colX(3)));
	d = await settled(() => debug(F), (d) => mine(d, 3) > before3);
	check("a tap on column 4 drops your disc there", mine(d, 3) === before3 + 1, { board: d.board });
	await myTurn();
	d = await debug(F);
	const before5 = mine(d, 5);
	const [x0, y] = await colX(0);
	const [x5] = await colX(5);
	await f.drag([x0, y], [x5, y], { steps: 15, ms: 25 });
	d = await settled(() => debug(F), (d) => mine(d, 5) > before5);
	check("a disc held over column 1, carried to column 6 and let go, drops in column 6", mine(d, 5) === before5 + 1, { board: d.board });
});

// ---------------------------------------------------------- neon fission
await game("neon-fission", "inputs: Neon Fission, a tap on a cell", async (page) => {
	const F = await solo(page, "neon-fission", 2);
	const f = await finger(page);
	await until(F, () => window.__game.handle.debug().canPlay && !window.__game.handle.debug().animating);
	const d = await debug(F);
	const i = [0, d.cols - 1, d.cols * (d.rows - 1), d.cols * d.rows - 1].find((i) => d.owner[i] === -1 && !d.voids?.includes(i));
	const { box } = await spot(F, "#board");
	await f.tap(box.x + ((i % d.cols) + 0.5) * d.cell, box.y + (Math.floor(i / d.cols) + 0.5) * d.cell);
	const after = await settled(() => debug(F), (v) => v.owner[i] === d.turn);
	check("a tap on an empty corner puts your orb there", after.owner[i] === d.turn && after.moves > d.moves, { cell: i, owner: after.owner[i], you: d.turn });
});

// ------------------------------------------------------ tic tac toe (js)
// The seven Tic Tac Toe lanes draw the same nine buttons; one stands for all.
await game("tic-tac-toe-js", "inputs: Tic Tac Toe, a tap on a square", async (page) => {
	const F = await solo(page, "tic-tac-toe-js", 2);
	const f = await finger(page);
	await until(F, () => {
		const v = window.arcade.view;
		return v && v.winner === null && v.you && v.turn === v.you;
	});
	const i = (await F.evaluate(() => window.arcade.view)).board.findIndex((m) => !m);
	const sq = await spot(F, "#ttt button", i);
	await f.tap(sq.x, sq.y);
	const v = await settled(() => F.evaluate(() => window.arcade.view), (v) => !!v.board[i]);
	check("a tap on an empty square marks it yours", v.board[i] === v.you, { board: v.board, you: v.you, i });
});

// ---------------------------------------------------------- neon survival
// A finger dragged anywhere (touch events) is test-bots' (CDP touch, every
// rule of it). Here: the mouse, which points — the ship goes where it is.
await game("neon-survival-mp", "inputs: Neon Survival, the mouse points the ship", async (page) => {
	await page.goto(site.url("?game=neon-survival-mp&fresh=1&mode=bots"));
	await page.locator(".quick-table button", { hasText: "START GAME" }).click({ timeout: TIMEOUT });
	await page.waitForFunction(() => window.__game?.handle, null, { timeout: TIMEOUT });
	const F = await gameScope(page, TIMEOUT);
	await until(F, () => window.gameActive);
	await F.evaluate(() => {
		s.enemies.length = 0;
		spawnEnemy = () => {};
	});
	await readyToClick(page);
	const box = await F.locator("#gameCanvas").boundingBox();
	const k = await F.evaluate(() => W / document.getElementById("gameCanvas").clientWidth);
	const [px, py] = [box.x + box.width * 0.3, box.y + box.height * 0.7];
	await page.mouse.move(px - 20, py - 20);
	await page.mouse.move(px, py, { steps: 4 });
	const want = { x: (px - box.x - 2) * k, y: (py - box.y - 2) * k };
	const ship = await settled(() => F.evaluate(() => ({ x: player.x, y: player.y })), (s) => Math.hypot(s.x - want.x, s.y - want.y) < 8, 4000);
	check("the mouse moved over the arena: the ship goes to the pointer", Math.hypot(ship.x - want.x, ship.y - want.y) < 8, { ship, want });
});

// ------------------------------------------------------------ undercover
// One phone passed round: hold the card to peek (or tap it to turn it
// over), then the OUT token dragged onto a name or a name tapped, VOTE OUT.
await game("undercover", "inputs: Undercover, the card held and tapped, the OUT token dragged and a name tapped", async (page) => {
	await page.goto(site.url("?game=undercover&fresh=1"));
	await page.waitForFunction(() => window.__game?.handle, null, { timeout: TIMEOUT });
	const F = await gameScope(page, TIMEOUT);
	await readyToClick(page);
	const f = await finger(page);
	const tapText = async (re) => {
		const b = F.locator("button", { hasText: re }).first();
		await b.waitFor({ timeout: TIMEOUT });
		const r = await b.boundingBox();
		await f.tap(r.x + r.width / 2, r.y + r.height / 2);
	};
	// Names are typed (test-bots types them); three is the smallest table.
	const names = F.locator(".uc-name input");
	for (let k = 0; k < (await names.count()); k++) await names.nth(k).fill(["Ana", "Bo", "Cy", "Di", "Ed", "Fi"][k]);
	await tapText(/^DEAL/);
	await until(F, () => window.__game.handle.debug().phase === "pass");
	const n = (await debug(F)).players.length;
	for (let k = 0; k < n; k++) {
		const card = await spot(F, ".uc-card");
		if (k === 0) {
			await f.down(card.x, card.y);
			const seen = await settled(() => debug(F), (d) => d.peeking, 2000);
			await f.up();
			const after = await settled(() => debug(F), (d) => !d.peeking, 2000);
			check("the card held: the word shows while it is held, and goes when let go (not turned over)", seen.peeking && seen.onScreen !== null && !after.peeking && !after.revealed, { held: seen.peeking, onScreen: seen.onScreen, revealed: after.revealed });
			await tapText(/^DONE · (PASS ON|START)$/);
		} else {
			await f.tap(card.x, card.y);
			const d = await settled(() => debug(F), (d) => d.revealed, 2000);
			if (k === 1) check("the card tapped: turned over, the word on screen", d.revealed && d.onScreen !== null, { revealed: d.revealed, onScreen: d.onScreen });
			await tapText(/^HIDE & (PASS ON|START)$/);
		}
		await settled(() => debug(F), (d) => !d.revealed && !d.peeking, 2000);
	}
	await until(F, () => window.__game.handle.debug().phase === "describe");
	for (let k = 0; k < n && (await debug(F)).phase === "describe"; k++) await tapText(/^(NEXT|GO TO VOTE)$/);
	await until(F, () => window.__game.handle.debug().phase === "vote");
	const token = await spot(F, ".uc-token");
	const row = await spot(F, ".uc-row.pick", 1);
	const name = await F.locator(".uc-row.pick").nth(1).getAttribute("data-player");
	await f.drag([token.x, token.y], [row.x, row.y], { steps: 16, ms: 20 });
	const vote1 = F.locator("button", { hasText: `VOTE OUT ${name}` });
	check(`the OUT token dragged onto ${name}: VOTE OUT ${name} offered`, await vote1.waitFor({ timeout: 3000 }).then(() => true, () => false));
	const first = await spot(F, ".uc-row.pick", 0);
	const name0 = await F.locator(".uc-row.pick").nth(0).getAttribute("data-player");
	await f.tap(first.x, first.y);
	const vote0 = F.locator("button", { hasText: `VOTE OUT ${name0}` });
	check(`a tap on ${name0} picks them instead`, await vote0.waitFor({ timeout: 3000 }).then(() => true, () => false), await F.evaluate(() => [...document.querySelectorAll(".uc-actions button")].map((b) => b.textContent)));
	await tapText(new RegExp(`^VOTE OUT ${name0}$`));
	const d = await settled(() => debug(F), (d) => d.players.find((p) => p.name === name0)?.out);
	check(`VOTE OUT: ${name0} is out`, !!d.players.find((p) => p.name === name0)?.out, d.phase);
});

// ------------------------------------------------ the pinned community games
//
// lokeshmohanty/web-games and lokeshmohanty/card-games at the registry's pins
// (community/, fetched by `just community`). A game the pin does not have yet
// is skipped, saying so (as test-taps does).
const C = (id) => `lokeshmohanty%2F${id}`;
async function community(id, title, fn) {
	if (!want(id)) return;
	if (!communityHas(`lokeshmohanty/${id}`)) {
		if (registryLists(`lokeshmohanty/${id}`)) check(`${id}: listed in registry/ but not in community/catalog.js (run just community)`, false);
		else console.log(`\n  skip lokeshmohanty/${id}: not pinned yet`);
		return;
	}
	await game(id, title, fn);
}
/** Poll `read` every 25 ms for up to `ms`: whether `ok` was ever seen (a state that passes quickly, like a die in the air). */
async function seen(read, ok, ms = 3000) {
	for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) if (ok(await read())) return true;
	return false;
}

// Ludo: the die flicked (thrown) or tapped; a token tapped (its ring) or
// dragged to the square it goes to. Bots wait out a die in the air.
await community("ludo", "inputs: Ludo, the die flicked and tapped, a token dragged and tapped", async (page) => {
	const F = await solo(page, C("ludo"), 2);
	const f = await finger(page);
	const rollable = () => until(F, () => {
		const d = window.__game.handle.debug();
		return d.myTurn && d.stage === "roll" && !d.tumbling && !d.busy;
	}, null, 90_000);
	const die = async () => spot(F, ".lu-die");
	await rollable();
	let dd = await die();
	let rolls = (await debug(F)).moves;
	await f.drag([dd.x, dd.y], [dd.x + 30, dd.y - 160], { steps: 6, ms: 10 });
	check("the die flicked: it is thrown (in the air, then a roll)", await seen(() => debug(F), (d) => d.tumbling || d.moves !== rolls || !d.myTurn || d.stage !== "roll"));
	// Then taps, and tokens: roll by tap until a token can move, then tap or
	// drag it. A choice of tokens comes on a 6 (one move alone plays itself),
	// so the rest runs without the animations, as test-taps' does (only the
	// flick needs them: under reduced motion the die is tapped).
	await page.emulateMedia({ reducedMotion: "reduce" });
	let tapped = false;
	let dragged = false;
	let ringTapped = false;
	for (const end = Date.now() + 120_000; Date.now() < end && !(tapped && dragged && ringTapped); ) {
		const d = await debug(F);
		if (d.myTurn && d.stage === "roll" && !d.tumbling && !d.busy) {
			dd = await die();
			rolls = d.moves;
			await f.tap(dd.x, dd.y);
			if (!tapped) {
				tapped = await seen(() => debug(F), (v) => v.tumbling || v.moves !== rolls || v.stage !== "roll");
				check("the die tapped: rolled", tapped);
			}
		} else if (d.myTurn && d.stage === "move" && d.targets.length && !d.picking && !d.busy) {
			const t = d.targets[0];
			const ring = await spot(F, `.lu-pick[data-owner="${t.owner}"][data-token="${t.token}"]`);
			if (!dragged) {
				await f.down(ring.x, ring.y);
				for (let k = 1; k <= 4; k++) (await f.move(ring.x + k * 5, ring.y - k * 5), await sleep(16));
				const dest = await F.locator(".lu-dest").boundingBox().catch(() => null);
				if (dest) {
					const [x, y] = [dest.x + dest.width / 2, dest.y + dest.height / 2];
					for (let k = 1; k <= 8; k++) (await f.move(ring.x + 20 + ((x - ring.x - 20) * k) / 8, ring.y - 20 + ((y - ring.y + 20) * k) / 8), await sleep(16));
				}
				await f.up();
				dragged = await seen(() => debug(F), (v) => v.picking || v.stage !== "move" || !v.myTurn);
				check("a token dragged to the square it goes to: moved", !!dest && dragged, { dest });
				dragged = true;
			} else if (!ringTapped) {
				await f.tap(ring.x, ring.y);
				ringTapped = await seen(() => debug(F), (v) => v.picking || v.stage !== "move" || !v.myTurn);
				check("a token's ring tapped: moved", ringTapped);
				ringTapped = true;
			}
		}
		await sleep(150);
	}
	check("ludo: the die tapped and a token both dragged and tapped within 2 minutes", tapped && dragged && ringTapped, { tapped, dragged, ringTapped });
});

// Snakes & Ladders: the die flicked, or tapped.
await community("snakes-and-ladders", "inputs: Snakes & Ladders, the die flicked and tapped", async (page) => {
	const F = await solo(page, C("snakes-and-ladders"), 2);
	const f = await finger(page);
	for (const how of ["flicked", "tapped"]) {
		await until(F, () => {
			const d = window.__game.handle.debug();
			return d.myTurn && !d.tumbling && !d.busy;
		}, null, 60_000);
		const dd = await spot(F, ".sl-die");
		const before = (await debug(F)).moves;
		if (how === "flicked") await f.drag([dd.x, dd.y], [dd.x - 40, dd.y - 160], { steps: 6, ms: 10 });
		else await f.tap(dd.x, dd.y);
		check(`the die ${how}: rolled`, await seen(() => debug(F), (d) => d.tumbling || d.moves !== before || !d.myTurn));
		await until(F, () => !window.__game.handle.debug().myTurn || window.__game.handle.debug().moves != null, null, 60_000);
		await until(F, () => !window.__game.handle.debug().busy && !window.__game.handle.debug().tumbling, null, 60_000);
	}
});

// Sudoku: a cell tapped, then a digit tapped; or a digit dragged onto a cell.
await community("sudoku", "inputs: Sudoku, a cell then a digit tapped, a digit dragged onto a cell", async (page) => {
	const F = await solo(page, C("sudoku"), 2);
	const f = await finger(page);
	await until(F, () => window.__game.handle.debug().phase === "pick");
	const go = await spot(F, "button:has-text('NEW PUZZLE')");
	await f.tap(go.x, go.y);
	await until(F, () => window.__game.handle.debug().phase === "play");
	const empties = (d) => [...d.entries].map((c, i) => (c === "0" || c === "." ? i : -1)).filter((i) => i >= 0 && (d.puzzle[i] === "0" || d.puzzle[i] === "."));
	let d = await debug(F);
	const [a, b] = empties(d);
	const ca = await spot(F, ".su-grid .su-cell", a);
	await f.tap(ca.x, ca.y);
	d = await settled(() => debug(F), (v) => v.selected === a);
	check("a tap on an empty cell selects it", d.selected === a, { selected: d.selected, a });
	const digit = Number(d.solution[a]);
	const pad = await spot(F, `.su-pad button[data-digit="${digit}"]`);
	await f.tap(pad.x, pad.y);
	d = await settled(() => debug(F), (v) => v.entries[a] === String(digit));
	check(`…then a tap on ${digit}: written there`, d.entries[a] === String(digit), { entry: d.entries[a] });
	// The drag: the digit rides above a finger (none above a mouse), so the
	// cell it drops in is the one the game lights (.drop), read before letting go.
	const cb = await spot(F, ".su-grid .su-cell", b);
	const digitB = Number(d.solution[b]);
	const padB = await spot(F, `.su-pad button[data-digit="${digitB}"]`);
	const lift = f.touch ? cb.box.height * 1.1 : 0;
	await f.down(padB.x, padB.y);
	for (let k = 1; k <= 14; k++) (await f.move(padB.x + ((cb.x - padB.x) * k) / 14, padB.y + ((cb.y + lift - padB.y) * k) / 14), await sleep(16));
	const drop = await F.evaluate(() => [...document.querySelectorAll(".su-grid .su-cell")].findIndex((c) => c.classList.contains("drop")));
	await f.up();
	d = await settled(() => debug(F), (v) => drop >= 0 && v.entries[drop] === String(digitB));
	check(`${digitB} dragged from the pad onto a cell: written in the cell it was over`, drop >= 0 && d.entries[drop] === String(digitB), { drop, b, entry: d.entries[drop] });
});

// Five in a Row: a cell tapped (twice when zoomed out); or a press held
// still to pick a stone up, then let go.
await community("five-in-a-row", "inputs: Five in a Row, a tap and a held stone", async (page) => {
	const F = await solo(page, C("five-in-a-row"), 2);
	const f = await finger(page);
	const at = async (cell) => {
		const d = await debug(F);
		const { box } = await spot(F, ".fr-board canvas");
		return [box.x + d.box.w / 2 + (cell[0] - d.cam.x) * d.cam.z, box.y + d.box.h / 2 + (cell[1] - d.cam.y) * d.cam.z];
	};
	const near = (d) => d.legal.reduce((a, b) => (Math.hypot(b[0] - d.cam.x, b[1] - d.cam.y) < Math.hypot(a[0] - d.cam.x, a[1] - d.cam.y) ? b : a));
	for (const how of ["tapped", "held"]) {
		await until(F, () => window.__game.handle.debug().myTurn, null, 60_000);
		const d = await debug(F);
		const cell = near(d);
		const [x, y] = await at(cell);
		if (how === "tapped") {
			await f.tap(x, y);
			if (d.cam.z < 32) (await sleep(150), await f.tap(x, y));
		} else {
			await f.down(x, y);
			const aimed = await seen(() => debug(F), (v) => !!v.aim, 1500);
			await f.up();
			check("a press held still on your turn picks a stone up (aim)", aimed);
		}
		const v = await settled(() => debug(F), (v) => v.marks.length > d.marks.length);
		check(`a cell ${how}: your mark goes there`, v.marks.length > d.marks.length && v.marks.some((m) => m[0] === cell[0] && m[1] === cell[1]), { cell, marks: v.marks.slice(-2) });
	}
});

// The card games share one drag layer (card-games shared/): a card dragged
// onto the table plays it, and a press that does not move is the tap. The
// steps that are not the action under test (bids, the trump) are pressed in
// the frame, as test-taps does.
const press = (F, sel) => F.evaluate((sel) => document.querySelector(sel)?.click(), sel);
/** Play your turns in `id` until `plays` (a list of "drag" | "tap") are done: `step(d)` presses everything that is not a play; `card(d)` is the card to play and `table` its target. */
async function playCards(page, F, { hand, table, step, card, gone, plays }) {
	const f = await finger(page);
	const done = [];
	for (const end = Date.now() + 150_000; Date.now() < end && done.length < plays.length; await sleep(150)) {
		const d = await debug(F);
		const c = card(d);
		if (c == null) {
			await step(d);
			continue;
		}
		const how = plays[done.length];
		const from = await stillSpot(F, `${hand}[data-card="${c}"]`);
		if (how === "drag") {
			const to = await spot(F, table);
			await f.drag([from.x, from.y], [to.x, to.y], { steps: 14, ms: 20 });
		} else await f.tap(from.x, from.y);
		const ok = await settled(() => debug(F), (v) => gone(v, c), 5000).then((v) => gone(v, c));
		check(`a card ${how === "drag" ? "dragged onto the table" : "tapped"}: played (${c})`, ok);
		done.push(how);
	}
	check(`${plays.join(" and ")}: both played within the time`, done.length === plays.length, done);
}

await community("twenty-nine", "inputs: Twenty-nine, a card dragged to the trick and a card tapped", async (page) => {
	const F = await solo(page, C("twenty-nine"), 4);
	await until(F, () => window.__game.handle.debug().phase != null && window.__game.handle.debug().phase !== "setup");
	await playCards(page, F, {
		hand: ".tn-hand .tn-card",
		table: ".tn-trick",
		card: (d) => (d.myTurn && d.phase === "play" && !d.canReveal && d.legal?.length ? d.legal[0] : null),
		async step(d) {
			if (d.phase === "hand-over") await press(F, ".tn-bar .tn-btn");
			else if (!d.myTurn) return;
			else if (d.phase === "bid") await press(F, d.mustBid ? ".tn-bids .tn-btn" : ".tn-bids .tn-btn:last-child");
			else if (d.phase === "trump") await press(F, ".tn-card:not(:disabled)");
			else if (d.canReveal) await press(F, ".tn-bar .tn-btn");
		},
		gone: (v, c) => !v.cards.includes(c),
		plays: ["drag", "tap"],
	});
});

await community("bridge", "inputs: Bridge, a card dragged to the trick and a card tapped", async (page) => {
	const F = await solo(page, C("bridge"), 4);
	await until(F, () => window.__game.handle.debug().phase != null && window.__game.handle.debug().phase !== "setup");
	await playCards(page, F, {
		hand: ".br-cards .br-card",
		table: ".br-trick",
		// Your own hand's turn (as declarer, the dummy's is played from its row: not this).
		card: (d) => (d.myMove && d.phase === "play" && d.actor === d.you && d.legal?.length && d.cards.includes(d.legal[0]) ? d.legal[0] : null),
		async step(d) {
			if (d.phase === "auction" && d.actor === d.you) await press(F, '.br-btn[data-call="pass"]');
			else if (d.myMove && d.legal?.length) await press(F, `.br-card[data-card="${d.legal[0]}"]`); // the dummy's
			else await press(F, ".br-btn.go");
		},
		gone: (v, c) => !v.cards.includes(c),
		plays: ["drag", "tap"],
	});
});

// Rummy: draw by dragging from the stock into your hand, or a tap on it;
// discard by dragging a card onto the pile, or picking it and DISCARD.
await community("rummy", "inputs: Rummy, draw and discard by drag and by tap", async (page) => {
	const F = await solo(page, C("rummy"), 2);
	const f = await finger(page);
	const turn = () => until(F, () => {
		const d = window.__game.handle.debug();
		return d.myTurn && !d.drawn && !d.busy;
	}, null, 90_000);
	for (const how of ["drag", "tap"]) {
		await turn();
		let d = await debug(F);
		const stock = await spot(F, "#rm-stock");
		if (how === "drag") {
			const hand = await spot(F, ".rm-hand");
			await f.drag([stock.x, stock.y], [hand.x, hand.y], { steps: 14, ms: 20 });
		} else await f.tap(stock.x, stock.y);
		const drew = await settled(() => debug(F), (v) => v.drawn && v.cards.length > d.cards.length, 8000);
		check(`the stock ${how === "drag" ? "dragged into your hand" : "tapped"}: a card drawn`, drew.drawn && drew.cards.length === d.cards.length + 1, { drawn: drew.drawn, n: drew.cards.length });
		d = drew;
		const c = d.cards.at(-1);
		const card = await stillSpot(F, `.rm-card[data-card="${c}"]`);
		if (how === "drag") {
			const pile = await spot(F, "#rm-pile");
			await f.drag([card.x, card.y], [pile.x, pile.y], { steps: 14, ms: 20 });
		} else {
			await f.tap(card.x, card.y);
			const picked = (await settled(() => debug(F), (v) => v.picked === c, 3000)).picked;
			check(`a tap on the card drawn picks it (${c})`, picked === c, { picked });
			const b = F.locator(".rm-btn", { hasText: /^DISCARD$/ });
			const r = await b.boundingBox();
			await f.tap(r.x + r.width / 2, r.y + r.height / 2);
		}
		const after = await settled(() => debug(F), (v) => !v.cards.includes(c), 8000);
		check(`a card ${how === "drag" ? "dragged onto the pile" : "picked, then DISCARD tapped"}: discarded`, !after.cards.includes(c), { c, top: after.top });
	}
});

// Draw & Guess needs two people (no bots): two phones by invite; the drawer
// draws a stroke with a finger, fills, and undoes.
await community("draw-guess", "inputs: Draw & Guess, a stroke drawn, a fill, an undo", async (host) => {
	if (engineSkip(["webkit"], "draw-guess: two phones joined by invite (WebRTC between two pages)", "flaky in Playwright's WebKit on CI: every invite timed out on one run (2026-12-11) and passed on the run before")) return;
	const guest = await host.context().newPage();
	await host.goto(site.url(`?game=${C("draw-guess")}&fresh=1`));
	await host.locator("button", { hasText: "MULTI-PLAYER" }).first().click();
	await host.locator("button", { hasText: "INVITE A FRIEND" }).first().click();
	const invite = host.locator("textarea.share-code").first();
	await invite.waitFor({ timeout: TIMEOUT });
	await guest.goto(await invite.inputValue());
	const reply = guest.locator("textarea.share-code").first();
	await reply.waitFor({ timeout: TIMEOUT });
	await host.locator("textarea.share-code").last().fill(await reply.inputValue());
	await host.locator("button.neon-btn", { hasText: /^CONNECT$/ }).first().click();
	await guest.locator(".party-member").nth(1).waitFor({ timeout: TIMEOUT });
	await host.bringToFront();
	await host.locator("button", { hasText: "START GAME" }).first().click();
	await host.waitForFunction(() => window.__game?.handle, null, { timeout: TIMEOUT });
	await guest.waitForFunction(() => window.__game?.handle, null, { timeout: TIMEOUT });
	const H = await gameScope(host, TIMEOUT);
	const U = await gameScope(guest, TIMEOUT);
	const past = (F) => F.evaluate(() => (document.querySelector(".dg-choice") ?? [...document.querySelectorAll(".dg-start")].find((b) => b.checkVisibility?.() ?? !!b.offsetParent))?.click());
	for (const end = Date.now() + TIMEOUT; Date.now() < end; await sleep(200)) {
		if ((await debug(H)).phase === "drawing" && (await debug(U)).phase === "drawing") break;
		await past(H);
		await past(U);
	}
	const drawerIsHost = (await H.evaluate(() => window.arcade.self?.() ?? window.arcade.id)) === (await debug(H)).drawerId || (await H.evaluate(() => !!document.querySelector("#tools:not([hidden]) .tool")));
	const [page, F] = drawerIsHost ? [host, H] : [guest, U];
	await page.bringToFront();
	await readyToClick(page);
	const f = await finger(page);
	const { box } = await spot(F, "#board");
	const before = (await debug(F)).strokes;
	await f.drag([box.x + box.width * 0.2, box.y + box.height * 0.3], [box.x + box.width * 0.8, box.y + box.height * 0.6], { steps: 20, ms: 16 });
	let d = await settled(() => debug(F), (v) => v.strokes > before);
	check("a finger drawn across the board: a stroke", d.strokes > before && d.ops.includes("stroke"), { strokes: d.strokes, ops: d.ops });
	const tool = async (sel) => {
		const t = await spot(F, sel);
		await f.tap(t.x, t.y);
	};
	await tool('#tools .tool[data-tool="fill"]');
	await f.tap(box.x + box.width * 0.1, box.y + box.height * 0.9);
	d = await settled(() => debug(F), (v) => v.ops.includes("fill"));
	check("fill, then a tap on the board: filled", d.ops.includes("fill"), d.ops);
	const n = d.ops.length;
	await tool('#tools .tool[data-tool="undo"]');
	d = await settled(() => debug(F), (v) => v.ops.length < n);
	check("undo: the last thing drawn is gone", d.ops.length === n - 1, d.ops);
});

console.log(failures ? `\n${failures} check(s) FAILED` : "\nall inputs checks passed");
await browser.close();
site.stop();
process.exit(failures ? 1 : 0);
