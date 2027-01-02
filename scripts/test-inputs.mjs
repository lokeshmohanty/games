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
	// Two choices of token take two 6s: in 2 minutes (about 20 rolls of yours)
	// one run in eight saw fewer (CI, 2026-12-13); 4 minutes, under one in a
	// hundred. The loop ends as soon as both are done.
	for (const end = Date.now() + 240_000; Date.now() < end && !(tapped && dragged && ringTapped); ) {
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
	check("ludo: the die tapped and a token both dragged and tapped within 4 minutes", tapped && dragged && ringTapped, { tapped, dragged, ringTapped });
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

// Stack Up: a swipe across the board, a tap near an edge (the stacks slide
// toward it), and the keys (arrows, WASD). Each is checked to slide the
// board the way it should: the board after is the rules' slide that way plus
// the one new chip.
await community("stack-up", "inputs: Stack Up, a swipe, a tap by an edge, arrows and WASD", async (page) => {
	const F = await solo(page, C("stack-up"), 2);
	const f = await finger(page);
	await until(F, () => window.__game.handle.debug().phase === "setup");
	// A race (a board of this phone's own): with a bot at the table the default is turns.
	const race = await spot(F, '.st-opt button[data-value="race"]');
	await f.tap(race.x, race.y);
	await until(F, () => window.__game.handle.debug().mode === "race");
	const go = await spot(F, '.st-go [data-start="new"]');
	await f.tap(go.x, go.y);
	await until(F, () => {
		const d = window.__game.handle.debug();
		return d.phase === "play" && !!d.board;
	});
	/** The ways the stacks can slide now, and what each gives (the rules' own slide). */
	const slides = () =>
		F.evaluate(() => {
			const d = window.__game.handle.debug();
			const R = window.stackUpRules;
			return { moves: d.moves, by: Object.fromEntries(R.DIRS.map((dir) => [dir, R.slide(d.board, d.size, dir)]).filter(([, s]) => s.moved).map(([dir, s]) => [dir, s.board])) };
		});
	const KEYS = { left: ["ArrowLeft", "a"], right: ["ArrowRight", "d"], up: ["ArrowUp", "w"], down: ["ArrowDown", "s"] };
	const ways = ["swiped", "tapped by its edge", "an arrow key", "a WASD key"];
	for (const [k, how] of ways.entries()) {
		const now = await slides();
		const dirs = Object.keys(now.by);
		const dir = dirs[k % dirs.length];
		const { box } = await stillSpot(F, ".st-board");
		const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
		const [dx, dy] = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }[dir];
		if (how === "swiped") await f.drag([cx - dx * 50, cy - dy * 50], [cx + dx * 70, cy + dy * 70], { steps: 8, ms: 16 });
		else if (how === "tapped by its edge") await f.tap(cx + dx * (box.width / 2 - 16), cy + dy * (box.height / 2 - 16));
		else {
			await F.locator(".st-board").focus();
			await page.keyboard.press(KEYS[dir][how === "an arrow key" ? 0 : 1]);
		}
		const d = await settled(() => debug(F), (v) => v.moves > now.moves);
		const want = now.by[dir];
		const changed = d.board.map((h, i) => (h !== want[i] ? i : -1)).filter((i) => i >= 0);
		check(`${how} ${dir}: the stacks slide ${dir} (and one chip lands)`, d.moves === now.moves + 1 && changed.length === 1 && want[changed[0]] === 0, { dir, moves: [now.moves, d.moves], changed });
	}
});

// Defuse, on a Large field (the one panned and zoomed): plates under 44px
// take two taps (the first marks, a tap elsewhere moves the mark, the second
// probes), and one tap once zoomed to 44px; a plate held (tagged),
// right-clicked (tagged), tapped twice in TAG mode (tagged); a number tapped
// with its charges tagged (opened round); the keys; a one-finger pan, a
// pinch, the − / + buttons and ctrl + the wheel. The plates are picked from
// the field itself (the check knows where the charges are).
await community("defuse", "inputs: Defuse, two taps under 44px, probe, tag (hold, right click, TAG), a number opened round, keys, pan, pinch and zoom", async (page) => {
	const F = await solo(page, C("defuse"), 2);
	const f = await finger(page);
	await until(F, () => window.__game.handle.debug().phase === "setup");
	const large = await spot(F, '.df-setup button[data-size="large"]');
	await f.tap(large.x, large.y);
	await until(F, () => window.__game.handle.debug().size === "large");
	const go = await spot(F, ".df-setup button[data-start='new']");
	await f.tap(go.x, go.y);
	await until(F, () => {
		const d = window.__game.handle.debug();
		return d.phase === "play" && !!d.board;
	});
	/**
	 * The plates round an open number with shut neighbours, nearest the view's
	 * middle: `n` the number, `mines` its charges, `safe` its shut safe ones.
	 */
	const around = () =>
		F.evaluate(() => {
			const d = window.__game.handle.debug();
			const f = window.defuseRules.fieldFrom(d.field);
			const s = document.querySelector(".df-scroll").getBoundingClientRect();
			const mid = (i) => {
				const b = document.querySelector(`.c[data-i="${i}"]`).getBoundingClientRect();
				return Math.hypot(b.left + b.width / 2 - (s.left + s.width / 2), b.top + b.height / 2 - (s.top + s.height / 2));
			};
			const out = [];
			for (let i = 0; i < f.N; i++) {
				if (d.board.open[i] !== "1" || !f.counts[i]) continue;
				const shut = f.nb[i].filter((k) => d.board.open[k] !== "1" && d.board.blown[k] !== "1");
				const mines = shut.filter((k) => f.mines[k]);
				const safe = shut.filter((k) => !f.mines[k]);
				if (safe.length && mines.length) out.push({ n: i, mines, safe, untagged: mines.filter((k) => d.board.tags[k] !== "1"), far: mid(i) });
			}
			return out.sort((a, b) => a.far - b.far);
		});
	const plate = async (i) => {
		await F.evaluate((i) => document.querySelector(`.c[data-i="${i}"]`).scrollIntoView({ block: "center", inline: "center" }), i);
		return stillSpot(F, `.c[data-i="${i}"]`);
	};
	const at = (i, what) => settled(() => debug(F), (v) => v.board[what][i] === "1", 3000).then((v) => v.board[what][i] === "1");

	// Plates under 44px (Large fits at 32px) take two taps (Lokesh,
	// 2026-12-12): the first marks the plate, a tap on another moves the
	// mark, and a second tap on the marked plate probes it.
	const marked = (i) => settled(() => debug(F), (v) => v.mark === i, 2000).then((v) => v.mark === i);
	/** For a failure's detail: what is under page point (x, y) in the frame, and the field's state. */
	const under = async (x, y) => {
		const fr = await page.locator("iframe.game-frame").first().boundingBox();
		const at = await F.evaluate(([x, y]) => {
			const n = document.elementFromPoint(x, y);
			return n ? `${n.tagName}.${String(n.className).slice(0, 30)}${n.dataset?.i ? `#${n.dataset.i}` : ""}` : null;
		}, [x - (fr?.x ?? 0), y - (fr?.y ?? 0)]);
		const v = await debug(F);
		return { at, tap: [Math.round(x), Math.round(y)], frame: fr && [Math.round(fr.x), Math.round(fr.y)], phase: v.phase, mode: v.mode, mark: v.mark, cs: v.cs, locked: v.board?.lockedMs, done: v.board?.done, out: v.board?.out };
	};
	const twice = async (i) => {
		const q = await plate(i);
		await f.tap(q.x, q.y);
		await marked(i);
		await f.tap(q.x, q.y);
	};
	let [g] = await around();
	check("Large fits at under 44px plates: two taps", (await debug(F)).twoTap === true, { cs: (await debug(F)).cs });
	let p = await plate(g.safe[0]);
	await f.tap(p.x, p.y);
	let d = await debug(F);
	check("a first tap on a shut plate marks it and probes nothing", (await marked(g.safe[0])) && d.board.open[g.safe[0]] !== "1", { cell: g.safe[0], open: (await debug(F)).board.open[g.safe[0]], ...(await under(p.x, p.y)) });
	check("…the marked plate shows it (ringed)", await F.evaluate((i) => document.querySelector(`.c[data-i="${i}"]`).classList.contains("mark"), g.safe[0]));
	const other = g.safe[1] ?? g.mines[0];
	p = await plate(other);
	await f.tap(p.x, p.y);
	d = await debug(F);
	check("…a tap on another plate moves the mark there", (await marked(other)) && d.board.open[g.safe[0]] !== "1" && d.board.open[other] !== "1", { mark: d.mark, other });
	p = await plate(g.safe[0]);
	await f.tap(p.x, p.y);
	await marked(g.safe[0]);
	await f.tap(p.x, p.y);
	check("…a second tap on the marked plate probes it (it opens)", await at(g.safe[0], "open"), { cell: g.safe[0] });
	check("…and the mark is gone", (await settled(() => debug(F), (v) => v.mark === -1, 2000)).mark === -1);

	// Three ways to tag a charge: a hold, a right click, two taps in TAG mode.
	const charges = [...new Set((await around()).flatMap((a) => a.untagged))];
	p = await plate(charges[0]);
	await f.hold([p.x, p.y], 650);
	check("a hold on a shut plate: tagged at once", await at(charges[0], "tags"), { cell: charges[0], ...(await under(p.x, p.y)) });
	p = await plate(charges[1]);
	await page.mouse.click(p.x, p.y, { button: "right" });
	check("a right click on a shut plate: tagged at once", await at(charges[1], "tags"), { cell: charges[1] });
	const mode = await spot(F, ".df-mode");
	await f.tap(mode.x, mode.y);
	check("the PROBE / TAG switch tapped: TAG", (await settled(() => debug(F), (v) => v.mode === "tag")).mode === "tag", await under(mode.x, mode.y));
	p = await plate(charges[2]);
	await f.tap(p.x, p.y);
	check("…then a first tap marks a shut plate, tagging nothing", (await marked(charges[2])) && (await debug(F)).board.tags[charges[2]] !== "1");
	await f.tap(p.x, p.y);
	check("…and a second tags it, not probed", await at(charges[2], "tags"), { cell: charges[2], open: (await debug(F)).board.open[charges[2]] });
	const back = await spot(F, ".df-mode");
	await f.tap(back.x, back.y);
	check("…and the switch tapped again: PROBE", (await settled(() => debug(F), (v) => v.mode === "probe")).mode === "probe");

	// A number with all its charges tagged, tapped (twice): the plates round it open.
	g = (await around())[0];
	for (const k of g.untagged) {
		p = await plate(k);
		await f.hold([p.x, p.y], 650);
		await at(k, "tags");
	}
	await twice(g.n);
	const round = await settled(() => debug(F), (v) => g.safe.every((k) => v.board.open[k] === "1"), 3000);
	check(`a number tapped twice with its ${g.mines.length} charge(s) tagged: the ${g.safe.length} plate(s) round it open`, g.safe.every((k) => round.board.open[k] === "1"), { n: g.n, safe: g.safe });

	// The keys: arrows move the cursor, Enter probes, T tags, M switches, + zooms.
	g = (await around())[0];
	const walk = async (to) => {
		const d = await debug(F);
		const cols = d.field.cols;
		const [r0, c0, r1, c1] = [Math.floor(d.cur / cols), d.cur % cols, Math.floor(to / cols), to % cols];
		for (let k = 0; k < Math.abs(r1 - r0); k++) await page.keyboard.press(r1 > r0 ? "ArrowDown" : "ArrowUp");
		for (let k = 0; k < Math.abs(c1 - c0); k++) await page.keyboard.press(c1 > c0 ? "ArrowRight" : "ArrowLeft");
		return (await settled(() => debug(F), (v) => v.cur === to, 2000)).cur === to;
	};
	check("the arrow keys move the cursor to a plate", await walk(g.safe[0]), { to: g.safe[0], cur: (await debug(F)).cur });
	await page.keyboard.press("Enter");
	check("…Enter probes it", await at(g.safe[0], "open"));
	const charge = g.untagged[0] ?? (await around()).flatMap((a) => a.untagged)[0];
	await walk(charge);
	await page.keyboard.press("t");
	check("…T tags a charge", await at(charge, "tags"), { cell: charge });
	await page.keyboard.press("m");
	check("…M switches to TAG", (await settled(() => debug(F), (v) => v.mode === "tag")).mode === "tag");
	await page.keyboard.press("m");
	await settled(() => debug(F), (v) => v.mode === "probe");
	let cs = (await debug(F)).cs;
	await page.keyboard.press("+");
	check("…+ zooms in", (await settled(() => debug(F), (v) => v.cs > cs)).cs > cs, { before: cs });
	await page.keyboard.press("0");
	check("…0 fits the field again", (await settled(() => debug(F), (v) => v.cs <= cs)).cs <= cs);

	// A one-finger drag pans the field and probes nothing.
	const scroll = () => F.evaluate(() => { const s = document.querySelector(".df-scroll"); return { x: s.scrollLeft, y: s.scrollTop, mx: s.scrollWidth - s.clientWidth, my: s.scrollHeight - s.clientHeight }; });
	await F.evaluate(() => { const s = document.querySelector(".df-scroll"); s.scrollTo((s.scrollWidth - s.clientWidth) / 2, (s.scrollHeight - s.clientHeight) / 2); });
	const s0 = await scroll();
	const before = (await debug(F)).board;
	const { box } = await spot(F, ".df-scroll");
	const [mx, my] = [box.x + box.width / 2, box.y + box.height / 2];
	await f.drag([mx + 50, my + 60], [mx - 30, my - 40], { steps: 10, ms: 16 });
	const s1 = await scroll();
	const after = (await debug(F)).board;
	check("a one-finger drag on the field pans it", s0.mx > 0 && s0.my > 0 && s1.x > s0.x + 30 && s1.y > s0.y + 40, { s0, s1 });
	check("…and probes and tags nothing", after.open === before.open && after.tags === before.tags);
	// A refit (here the phone's height changing, as a browser's bars come and
	// go) keeps the view where it was: it threw the field back to its corner
	// before 2026-12-12, so a plate just scrolled to moved from under the finger.
	const mid = () => F.evaluate(() => { const s = document.querySelector(".df-scroll"); const cs = window.__game.handle.debug().cs; return { x: (s.scrollLeft + s.clientWidth / 2) / cs, y: (s.scrollTop + s.clientHeight / 2) / cs }; });
	const vp = page.viewportSize();
	const m0 = await mid();
	await page.setViewportSize({ width: vp.width, height: vp.height - 60 });
	await sleep(400);
	await page.setViewportSize(vp);
	await sleep(400);
	const m1 = await mid();
	check("a refit (the phone's height changing) keeps the field's view where it was", Math.abs(m1.x - m0.x) < 1 && Math.abs(m1.y - m0.y) < 1, { m0, m1 });

	// A pinch zooms (two fingers: Chrome's CDP touch only).
	if (!engineSkip(["webkit", "firefox"], "defuse: a two-finger pinch", "Playwright has no multi-touch outside Chromium (CDP); the − / + buttons and ctrl+wheel stand in")) {
		cs = (await debug(F)).cs;
		const cdp = await page.context().newCDPSession(page);
		const two = (type, d) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: mx - d, y: my, id: 1, radiusX: 11, radiusY: 13 }, { x: mx + d, y: my, id: 2, radiusX: 11, radiusY: 13 }] });
		await two("touchStart", 40);
		for (let d = 44; d <= 120; d += 8) (await two("touchMove", d), await sleep(16));
		await two("touchEnd");
		f.dragEnd = Date.now();
		check("two fingers spread on the field: it zooms in", (await settled(() => debug(F), (v) => v.cs > cs, 3000)).cs > cs, { before: cs, after: (await debug(F)).cs });
	}

	// The − / + buttons.
	cs = (await debug(F)).cs;
	const minus = await spot(F, ".df-zoom button:first-child");
	await f.tap(minus.x, minus.y);
	const smaller = (await settled(() => debug(F), (v) => v.cs < cs)).cs;
	check("− tapped: zoomed out", smaller < cs, { before: cs, after: smaller });
	const plus = await spot(F, ".df-zoom button:last-child");
	await f.tap(plus.x, plus.y);
	check("+ tapped: zoomed in", (await settled(() => debug(F), (v) => v.cs > smaller)).cs > smaller, { before: smaller });
	// Zoomed in to 44px plates or more, one tap probes again.
	for (let k = 0; k < 6 && (await debug(F)).twoTap; k++) {
		const z = await spot(F, ".df-zoom button:last-child");
		await f.tap(z.x, z.y);
		await sleep(150);
	}
	g = (await around())[0];
	check("zoomed in to 44px plates or more: one tap is enough again", (await debug(F)).twoTap === false, { cs: (await debug(F)).cs });
	p = await plate(g.safe[0]);
	await f.tap(p.x, p.y);
	check("…a single tap on a shut plate probes it", await at(g.safe[0], "open"), { cell: g.safe[0], cs: (await debug(F)).cs });

	// Ctrl and the wheel (a desktop's pinch): zooms out, and a plain wheel does not zoom.
	if (engineSkip(["webkit"], "defuse: ctrl + the wheel", "Playwright: \"Mouse wheel is not supported in mobile WebKit\" (an iPhone has no wheel)")) return;
	cs = (await debug(F)).cs;
	await page.mouse.move(mx, my);
	await page.mouse.wheel(0, 120);
	await sleep(300);
	const plain = (await debug(F)).cs;
	await page.keyboard.down("Control");
	await page.mouse.wheel(0, 60);
	await page.keyboard.up("Control");
	const wheeled = (await settled(() => debug(F), (v) => v.cs < cs)).cs;
	check("ctrl + the wheel: zooms; the wheel alone does not", plain === cs && wheeled < cs, { before: cs, plain, wheeled });
});

// Pairs, alone (every turn is yours): a card tapped, a card pushed across
// as it is let go, and the keys (the arrows onto the board and along it,
// Enter and Space). Each is checked to have turned the card.
await community("pairs", "inputs: Pairs, a card tapped, a card pushed, the arrows, Enter and Space", async (page) => {
	const F = await solo(page, C("pairs"), 1);
	const f = await finger(page);
	await until(F, () => window.__game.handle.debug().phase === "setup");
	const deal = await spot(F, ".pa-go button");
	await f.tap(deal.x, deal.y);
	await until(F, () => window.__game.handle.debug().phase === "play");
	/** A card that can be turned now (none up, or a second beside the one up), once no miss is on show. */
	const ready = async () => {
		const d = await settled(() => debug(F), (v) => v.phase === "play" && v.turn === v.you && !v.missOnShow, 10_000);
		const free = d.cards.map((c, i) => (c ? -1 : i)).filter((i) => i >= 0 && i !== d.up);
		return { d, i: free[0] };
	};
	const turned = (i, n) => settled(() => debug(F), (v) => v.n > n, 3000).then((v) => v.n > n && (v.shown[i] != null || v.cards[i] != null || v.miss?.cards.includes(i)));
	let { d, i } = await ready();
	let c = await stillSpot(F, `.pa-card[data-i="${i}"]`);
	await f.tap(c.x, c.y);
	check("a tap on a card turns it", await turned(i, d.n), { i });
	({ d, i } = await ready());
	c = await stillSpot(F, `.pa-card[data-i="${i}"]`);
	await f.drag([c.x - 24, c.y], [c.x + 24, c.y], { steps: 6, ms: 16 });
	check("a card pushed across as it is let go turns", await turned(i, d.n), { i });
	// The keys: with nothing on the board focused, an arrow puts focus on it; the arrows move it; Enter and Space turn.
	({ d } = await ready());
	await F.evaluate(() => document.activeElement?.blur?.());
	await page.keyboard.press("ArrowRight");
	const onBoard = await settled(() => F.evaluate(() => document.activeElement?.closest?.(".pa-card")?.dataset.i ?? null), (v) => v != null, 2000);
	check("an arrow key with nothing focused puts focus on the board", onBoard != null, { onBoard });
	for (const key of ["Enter", " "]) {
		({ d } = await ready());
		const free = d.cards.map((x, k) => (x ? -1 : k)).filter((k) => k >= 0 && k !== d.up);
		let at = Number(await F.evaluate(() => document.activeElement?.closest?.(".pa-card")?.dataset.i ?? -1));
		for (let k = 0; k < 20 && !free.includes(at); k++) {
			await page.keyboard.press("ArrowRight");
			at = Number(await F.evaluate(() => document.activeElement?.closest?.(".pa-card")?.dataset.i ?? -1));
		}
		check(`…the arrows move it along to a card face down (${at})`, free.includes(at), { at });
		// The key goes to the card the arrows reached: focused again just before (a WebKit
		// run once lost the Space between reading the focus and pressing, 1 in 8 locally).
		await F.locator(`.pa-card[data-i="${at}"]`).focus();
		await page.keyboard.press(key);
		const ok = await settled(() => debug(F), (v) => v.n > d.n, 5000).then((v) => v.n > d.n);
		const v = await debug(F);
		check(`…${key === " " ? "Space" : "Enter"} turns the focused card`, ok && (v.shown[at] != null || v.cards[at] != null || !!v.miss?.cards.includes(at)), { at, n: [d.n, v.n], up: v.up, missOnShow: v.missOnShow, focus: await F.evaluate(() => document.activeElement?.className ?? null), game: await F.evaluate((i) => { try { return { pending: [...pending.keys()], canTurn: canTurn(i), myTurn: myTurn(), showing: showing(), viewUp: view.up, cardsUp: view.cards.map((c, k) => (c ? k : -1)).filter((k) => k >= 0) }; } catch (e) { return String(e); } }, at) });
	}
});

// Pairs: a card of the last miss turned again before its back is drawn (the
// turn-down runs on a timer a moment after the show ends; held back here, as
// a busy phone can be late), then a second card: both turn. Before
// 2026-12-12 the first stayed pending 4 s and the second was refused.
await community("pairs", "inputs: Pairs, a card of the last miss turned again at once, then another", async (page) => {
	const F = await solo(page, C("pairs"), 1);
	const f = await finger(page);
	await until(F, () => window.__game.handle.debug().phase === "setup");
	const deal = await spot(F, ".pa-go button");
	await f.tap(deal.x, deal.y);
	await until(F, () => window.__game.handle.debug().phase === "play");
	const turnCard = async (i) => {
		const n = (await debug(F)).n;
		await F.evaluate((i) => document.querySelector(`.pa-card[data-i="${i}"]`).click(), i);
		return settled(() => debug(F), (v) => v.n > n, 3000).then((v) => v.n > n);
	};
	const freeCards = (d) => d.cards.map((c, i) => (c ? -1 : i)).filter((i) => i >= 0 && i !== d.up);
	// Turn pairs of cards until one is a miss.
	let miss = null;
	for (let k = 0; k < 8 && !miss; k++) {
		let d = await settled(() => debug(F), (v) => !v.missOnShow && v.up == null, 5000);
		const [a, b] = freeCards(d);
		await turnCard(a);
		await turnCard(b);
		d = await settled(() => debug(F), (v) => v.missOnShow || v.cards[b] != null, 3000);
		if (d.missOnShow) miss = d.miss.cards;
	}
	check("a miss to work with", !!miss, { miss });
	if (!miss) return;
	await F.evaluate(() => clearTimeout(missTimer)); // the turn-down's timer, late
	await settled(() => debug(F), (v) => !v.missOnShow, 5000);
	check("…its first card turned again before its back is drawn: turns", await turnCard(miss[0]), { card: miss[0] });
	const next = freeCards(await debug(F)).find((i) => i !== miss[0]);
	check("…and the next card turns too (not held by a turn already answered)", await turnCard(next), { next, ...(await F.evaluate(() => ({ pending: [...pending.keys()] }))) });
});

// Tile Trail, alone: a pair taken by two taps; a tap that picks up, a tap
// again that puts down, a tap on another that picks that one instead; a
// tile dragged onto its twin (taken) and let go elsewhere (springs back);
// the keys (arrows, Enter on a tile and its twin, Escape, S); SHUFFLE.
await community("tile-trail", "inputs: Tile Trail, taps, a drag onto the twin and off it, the keys, SHUFFLE", async (page) => {
	const F = await solo(page, C("tile-trail"), 1);
	const f = await finger(page);
	await until(F, () => window.__game.handle.debug().phase === "setup");
	const go = await spot(F, '.tt-setup button[data-start="new"]');
	await f.tap(go.x, go.y);
	await until(F, () => {
		const d = window.__game.handle.debug();
		return d.phase === "play" && !!d.board;
	});
	/** The open pairs now, from the rules; and the free tiles. */
	const open = () =>
		F.evaluate(() => {
			const d = window.__game.handle.debug();
			const R = window.tileTrailRules;
			const g = R.geometry(d.deal.layout);
			const p = Uint8Array.from(d.board.present, Number);
			return { pairs: R.matches(g, p, d.board.faces), free: R.freeTiles ? R.freeTiles(g, p) : g.t.map((_, i) => i).filter((i) => p[i] && R.isFree(g, p, i)) };
		});
	const tile = (i) => stillSpot(F, `.tt-board .tl[data-i="${i}"]`);
	const taken = (n) => settled(() => debug(F), (v) => v.board.cleared > n, 3000).then((v) => v.board.cleared > n);
	const sel = (want) => settled(() => debug(F), (v) => v.sel === want, 2000).then((v) => v.sel);

	let o = await open();
	let [a, b] = o.pairs[0];
	let ta = await tile(a);
	await f.tap(ta.x, ta.y);
	check("a tap on a free tile picks it up", (await sel(a)) === a, { a });
	await f.tap(ta.x, ta.y);
	check("…a tap on it again puts it down", (await sel(-1)) === -1);
	// Not a twin of a either: a face can be on more than two tiles, and a tap on any twin takes a pair.
	const twins = new Set(o.pairs.filter((q) => q.includes(a)).flat());
	const other = o.free.find((k) => k !== a && !twins.has(k));
	await f.tap(ta.x, ta.y);
	await sel(a);
	if (other != null) {
		const tb = await tile(other);
		await f.tap(tb.x, tb.y);
		check("…a tap on another free tile (not its twin) picks that one instead", (await sel(other)) === other, { other });
		await f.tap(ta.x, ta.y);
		await sel(a);
	}
	let n = (await debug(F)).board.cleared;
	const twin = await tile(b);
	await f.tap(twin.x, twin.y);
	check("…and a tap on its twin takes the pair", await taken(n), { pair: [a, b] });

	// A drag onto its twin takes the pair; let go elsewhere it springs back.
	o = await open();
	[a, b] = o.pairs[0];
	ta = await tile(a);
	n = (await debug(F)).board.cleared;
	const { box: bay } = await spot(F, ".tt-board");
	const [ex, ey] = [bay.x + 4, bay.y + bay.height - 4];
	await f.down(ta.x, ta.y);
	for (let k = 1; k <= 10; k++) (await f.move(ta.x + ((ex - ta.x) * k) / 10, ta.y + ((ey - ta.y) * k) / 10), await sleep(16));
	const held = (await debug(F)).sel;
	await f.up();
	const back = await settled(() => debug(F), (v) => v.sel === -1, 2000);
	check("a tile dragged is held (picked up) while it moves", held === a, { held, a });
	check("…let go off its twin it springs back: nothing taken, nothing held", back.board.cleared === n && back.sel === -1, { sel: back.sel });
	await sleep(400);
	ta = await tile(a);
	const tb = await tile(b);
	await f.drag([ta.x, ta.y], [tb.x, tb.y], { steps: 12, ms: 16 });
	check("a tile dragged onto its twin takes the pair", await taken(n), { pair: [a, b] });

	// The keys: arrows walk the free tiles, Enter picks up and takes, Escape puts down.
	await F.locator(".tt-board").focus().catch(() => {});
	await page.keyboard.press("ArrowRight");
	const cur0 = (await debug(F)).cur;
	await page.keyboard.press("ArrowRight");
	const cur1 = (await settled(() => debug(F), (v) => v.cur !== cur0, 2000)).cur;
	o = await open();
	check("the arrow keys move between free tiles", cur1 !== cur0 && o.free.includes(cur1), { cur0, cur1 });
	await page.keyboard.press("Enter");
	check("…Enter picks up the tile under the cursor", (await sel(cur1)) === cur1, { cur1 });
	await page.keyboard.press("Escape");
	check("…Escape puts it down", (await sel(-1)) === -1);
	// Enter on a tile, then the arrows to its twin, Enter takes the pair.
	const pair = o.pairs.find((p) => p.includes(cur1)) ?? o.pairs[0];
	const walkTo = async (i) => {
		for (let k = 0; k < 40 && (await debug(F)).cur !== i; k++) await page.keyboard.press("ArrowRight");
		return (await debug(F)).cur === i;
	};
	n = (await debug(F)).board.cleared;
	const reached = (await walkTo(pair[0])) && (await page.keyboard.press("Enter"), (await sel(pair[0])) === pair[0]) && (await walkTo(pair[1]));
	await page.keyboard.press(" ");
	check("…Enter on a tile, the arrows to its twin, Space: the pair taken", reached && (await taken(n)), { pair, reached });

	// SHUFFLE (the button), then S once the board is rearmed.
	let used = (await debug(F)).board.used;
	const sh = await spot(F, ".tt-shuffle");
	await f.tap(sh.x, sh.y);
	check("SHUFFLE tapped: the tiles left are dealt again", (await settled(() => debug(F), (v) => v.board.used > used, 3000)).board.used > used);
	await settled(() => debug(F), (v) => v.board.lockedMs === 0, 25_000, 250);
	used = (await debug(F)).board.used;
	await F.locator(".tt-board").focus().catch(() => {});
	await page.keyboard.press("s");
	check("…S shuffles too", (await settled(() => debug(F), (v) => v.board.used > used, 3000)).board.used > used, { used });
});

// Bingo Night, the default 1–25 · Take turns, two bots, the target one line:
// a number written by tap and by the arrows with Enter, U undoing it, FILL REST
// and READY by tap; on our turn a number called by the arrows and Enter; a
// called number struck by tap and by Space, one not called refused; the winners
// board by W, Escape and its bar; BINGO by B (a false call: a foul and a wait)
// and by the button once a line is struck.
await community("bingo-night", "inputs: Bingo Night (1–25), writing and calling by tap and by keys, strikes, the winners board, BINGO by B and by the button", async (page) => {
	const F = await solo(page, C("bingo-night"), 3);
	const f = await finger(page);
	const tap = async (sel) => {
		const p = await stillSpot(F, sel);
		await f.tap(p.x, p.y);
	};
	const cell = (i) => `.tn-cell[data-i="${i}"]`;
	await until(F, () => window.__game.handle.debug().phase === "setup");
	await tap('.bn-setup button[data-target="1"]');
	await until(F, () => window.__game.handle.debug().choices.turns.target === 1);
	await tap(".bn-deal");
	await until(F, () => {
		const d = window.__game.handle.debug();
		return d.phase === "arrange" && !!d.card;
	});
	const focused = () => F.evaluate(() => Number(document.activeElement?.closest?.(".tn-cell")?.dataset.i ?? -1));
	const walk = async (to) => {
		const at = await focused();
		const [r0, c0, r1, c1] = [Math.floor(at / 5), at % 5, Math.floor(to / 5), to % 5];
		for (let k = 0; k < Math.abs(r1 - r0); k++) await page.keyboard.press(r1 > r0 ? "ArrowDown" : "ArrowUp");
		for (let k = 0; k < Math.abs(c1 - c0); k++) await page.keyboard.press(c1 > c0 ? "ArrowRight" : "ArrowLeft");
		return (await settled(focused, (v) => v === to, 2000)) === to;
	};
	const filled = async () => (await debug(F)).card.filter(Boolean).length;

	// Arranging: a tap writes 1; the arrows and Enter write 2, U takes it back.
	await tap(cell(0));
	check("a tap on an empty cell writes 1", (await settled(() => debug(F), (v) => v.card[0] === 1, 3000)).card[0] === 1);
	await F.evaluate(() => document.activeElement?.blur?.());
	await page.keyboard.press("ArrowRight");
	check("an arrow key with nothing focused puts focus on the card", (await settled(focused, (v) => v >= 0, 2000)) >= 0);
	check("…the arrows move it to an empty cell (12)", await walk(12), { at: await focused() });
	await page.keyboard.press("Enter");
	check("…Enter writes 2 there", (await settled(() => debug(F), (v) => v.card[12] === 2, 3000)).card[12] === 2);
	await page.keyboard.press("u");
	check("U takes the last number back", (await settled(() => debug(F), (v) => v.card[12] === 0, 3000)).card[12] === 0 && (await filled()) === 1, { filled: await filled() });
	await tap(".tn-tools button:nth-child(3)");
	check("FILL REST tapped: the card is full", (await settled(() => debug(F), (v) => v.card.every(Boolean), 3000)).card.every(Boolean));
	await tap(".tn-bingo");
	await until(F, () => window.__game.handle.debug().phase === "call");

	// Calling: on our turn the arrows reach a number of ours and Enter calls it.
	const myTurn = () => F.evaluate(() => !!document.querySelector(".tn-who .turn.mine"));
	const untilMine = async () => {
		for (const end = Date.now() + 120_000; Date.now() < end; await sleep(200)) if ((await myTurn()) && (await F.evaluate(() => !!document.querySelector(".tn-cell.can")))) return true;
		return false;
	};
	check("our turn comes: numbers of ours to call are marked", await untilMine());
	const can = await F.evaluate(() => Number(document.querySelector(".tn-cell.can").dataset.i));
	const calledBefore = (await debug(F)).called.length;
	await F.evaluate(() => document.activeElement?.blur?.());
	await page.keyboard.press("ArrowRight");
	check(`…the arrows move to a number to call (${can})`, await walk(can), { at: await focused() });
	await page.keyboard.press("Enter");
	const called = await settled(() => debug(F), (v) => v.called.length > calledBefore, 4000);
	check("…Enter calls it", called.called.length > calledBefore && called.called.includes(called.card[can]), { called: called.called, n: called.card[can] });
	check("…our own call is struck for us", called.turns.strikes[can] === "1", { strikes: called.turns.strikes });

	// BINGO by B with no line struck: a false call (a foul) and a wait, early, so the wait is over by the time a line is made.
	const lineMade = () => F.evaluate(() => {
		const d = window.__game.handle.debug();
		return window.bingoNightTurns.struckLines(d.card, (k) => d.turns.strikes[k] === "1") >= d.choices.turns.target;
	});
	if (!(await lineMade())) {
		const you = (await debug(F)).you;
		const fouls = (await debug(F)).fouls[you] ?? 0;
		await page.keyboard.press("b");
		const v = await settled(() => debug(F), (v) => (v.fouls[you] ?? 0) > fouls, 5000);
		check("B calls BINGO: without the line a false call (a foul, and a wait)", (v.fouls[you] ?? 0) > fouls && v.turns.lockedHere, { fouls: v.fouls, locked: v.turns.lockedHere, button: v.turns.button });
	} else check("B: the line was made before a false call could be tried", false);
	// Striking: the bot's call, struck by tap; the next by Space. A number not called is refused.
	const cells = async () => {
		const d = await debug(F);
		const c = new Set(d.called);
		const all = d.card.map((_, i) => i);
		return { d, todo: all.filter((i) => c.has(d.card[i]) && d.turns.strikes[i] !== "1"), not: all.filter((i) => !c.has(d.card[i])) };
	};
	const next = async () => {
		for (const end = Date.now() + 120_000; ; await sleep(250)) {
			const c = await cells();
			if (c.todo.length || Date.now() > end) return c;
		}
	};
	const struck = (i) => settled(() => debug(F), (v) => v.turns.strikes[i] === "1", 3000).then((v) => v.turns.strikes[i] === "1");
	let c = await next();
	let i = c.todo[0];
	await tap(cell(i));
	check("a tap on a called number strikes it", await struck(i), { i, n: c.d.card[i] });
	c = await cells();
	if (!(await myTurn())) {
		const j = c.not[0];
		const n = c.d.called.length;
		await tap(cell(j));
		await sleep(400);
		const after = await debug(F);
		check("…a tap on a number not called (not our turn) strikes and calls nothing", after.turns.strikes[j] !== "1" && after.called.length === n, { j, strikes: after.turns.strikes });
	} else console.log("  info a tap on a number not called: skipped, it was our turn again");
	c = await next();
	i = c.todo[0];
	check(`…the arrows move to the next called number (${i})`, await walk(i), { i, at: await focused() });
	await page.keyboard.press(" ");
	check("…Space strikes it", await struck(i), { i });

	// The winners board: W and Escape, the bar and its close.
	const sheet = (want) => settled(() => debug(F), (v) => v.turns.sheetOpen === want, 2000).then((v) => v.turns.sheetOpen === want);
	await page.keyboard.press("w");
	check("W opens the winners board", await sheet(true));
	await page.keyboard.press("Escape");
	check("…Escape closes it", await sheet(false));
	await tap(".tn-wins");
	check("the WINNERS bar tapped: it opens", await sheet(true));
	await tap(".tn-sheet button.neon-btn");
	check("…its button closes it", await sheet(false));

	// Played on (cells pressed in the frame) until a line is struck; then the button.
	await F.evaluate(async () => {
		const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
		for (const end = Date.now() + 240_000; Date.now() < end; await sleep(200)) {
			const d = window.__game.handle.debug();
			if (d.phase !== "call") return;
			const cs = [...document.querySelectorAll(".tn-cell")];
			const k = d.card.findIndex((n, j) => d.turns.strikes[j] !== "1" && d.called.includes(n));
			if (k >= 0) cs[k].click();
			else {
				// Our calls go to the line nearest done, so the line comes in few calls.
				const have = new Set(d.called);
				const need = (l) => l.filter((j) => !have.has(d.card[j])).length;
				const line = window.bingoNightRules.LINES.filter((l) => need(l)).sort((x, y) => need(x) - need(y))[0];
				const pick = line?.find((j) => !have.has(d.card[j]));
				const can = cs.find((x) => x.classList.contains("can") && Number(x.dataset.i) === pick) ?? cs.find((x) => x.classList.contains("can"));
				can?.click();
			}
			const now = window.__game.handle.debug();
			if (window.bingoNightTurns.struckLines(now.card, (j) => now.turns.strikes[j] === "1") >= now.choices.turns.target) return;
		}
	});
	await until(F, () => !window.__game.handle.debug().turns.buttonOff && !window.__game.handle.debug().turns.lockedHere, null, 15_000);
	await tap(".tn-bingo");
	const won = await settled(() => debug(F), (v) => v.claimed[v.you] != null || v.winners.includes(v.you), 8000);
	check("BINGO! tapped with the line struck: the call is good", won.claimed[won.you] != null || won.winners.includes(won.you), { button: won.turns?.button, phase: won.phase, called: won.called.length });
});

// Pixel Logic, alone on 10×10 (cells under 44px at 390px: two taps): two
// taps that mark then fill, a drag along a run, a hold and a right click
// that cross, the FILL / CROSS switch, strokes cancelled (let go off the
// sheet, or brought back to their first cell), the keys, and the zoom (+ / −,
// the keys, a pan from the clues, a pinch, ctrl + the wheel).
await community("pixel-logic", "inputs: Pixel Logic, two taps, a drag along a run, hold and right click, FILL / CROSS, cancelled strokes, keys, zoom", async (page) => {
	const F = await solo(page, C("pixel-logic"), 1);
	const f = await finger(page);
	await until(F, () => window.__game.handle.debug().phase === "setup");
	const ten = await spot(F, '.pl-setup button[data-size="10"]');
	await f.tap(ten.x, ten.y);
	await until(F, () => String(window.__game.handle.debug().size) === "10");
	const go = await spot(F, '.pl-setup button[data-start="new"]');
	await f.tap(go.x, go.y);
	await until(F, () => {
		const d = window.__game.handle.debug();
		return d.phase === "play" && !!d.board;
	});
	const d0 = await debug(F);
	const { n, pic, given } = d0.puzzle;
	const fixed = (i) => !!given && given[i] !== ".";
	const marks = async () => (await debug(F)).board.marks;
	/** The empty cells now: in the picture (`on`) and not (`off`). */
	const empty = async () => {
		const m = await marks();
		const all = [...Array(n * n).keys()].filter((i) => m[i] === "0" && !fixed(i));
		return { m, on: all.filter((i) => pic[i] === "1"), off: all.filter((i) => pic[i] !== "1") };
	};
	const cell = async (i) => {
		await F.evaluate((i) => document.querySelector(`.pl-cell[data-i="${i}"]`).scrollIntoView({ block: "center", inline: "center" }), i);
		return stillSpot(F, `.pl-cell[data-i="${i}"]`);
	};
	const is = (i, v) => settled(marks, (m) => m[i] === v, 3000).then((m) => m[i] === v);
	const marked = (i) => settled(() => debug(F), (v) => v.mark === i, 2000).then((v) => v.mark === i);
	const twice = async (i) => {
		const q = await cell(i);
		await f.tap(q.x, q.y);
		await marked(i);
		await f.tap(q.x, q.y);
	};

	check("10×10 at 390px: cells under 44px, two taps", d0.twoTap === true, { cs: d0.cs });
	let e = await empty();
	const [a, b] = e.on;
	let p = await cell(a);
	await f.tap(p.x, p.y);
	check("a first tap on a cell marks it and fills nothing", (await marked(a)) && (await marks())[a] === "0", { a });
	p = await cell(b);
	await f.tap(p.x, p.y);
	check("…a tap on another cell moves the mark there", (await marked(b)) && (await marks())[a] === "0" && (await marks())[b] === "0", { b });
	await twice(a);
	check("…and a second tap on the marked cell fills it", await is(a, "1"), { a });

	// A drag along a run of empty picture cells in a row fills it all.
	e = await empty();
	let run = [];
	for (let r = 0; r < n; r++) {
		for (let c0 = 0; c0 < n; c0++) {
			let c1 = c0;
			while (c1 < n && e.on.includes(r * n + c1)) c1++;
			if (c1 - c0 > run.length) run = [...Array(c1 - c0).keys()].map((k) => r * n + c0 + k);
		}
	}
	const [r0, r1] = [await cell(run[0]), await cell(run.at(-1))];
	await f.drag([r0.x, r0.y], [r1.x, r1.y], { steps: 12, ms: 20 });
	check(`a drag along a run of ${run.length} empty cells fills them all`, run.length > 1 && (await settled(marks, (m) => run.every((i) => m[i] === "1"), 3000).then((m) => run.every((i) => m[i] === "1"))), { run });

	// Crosses: a hold, a right click.
	e = await empty();
	p = await cell(e.off[0]);
	await f.hold([p.x, p.y], 650);
	check("a hold on an empty cell crosses it", await is(e.off[0], "2"), { i: e.off[0] });
	p = await cell(e.off[1]);
	await page.mouse.click(p.x, p.y, { button: "right" });
	check("a right click on an empty cell crosses it", await is(e.off[1], "2"), { i: e.off[1] });

	// The FILL / CROSS switch.
	const sw = await spot(F, ".pl-tool");
	await f.tap(sw.x, sw.y);
	const crossing = await settled(() => debug(F), (v) => v.tool === "cross", 2000);
	check("FILL / CROSS tapped: CROSS", crossing.tool === "cross" && (await F.locator(".pl-tool").getAttribute("aria-checked")) === "true");
	await twice(e.off[2]);
	check("…then two taps on a cell cross it", await is(e.off[2], "2"), { i: e.off[2] });
	const sw2 = await spot(F, ".pl-tool");
	await f.tap(sw2.x, sw2.y);
	check("…and tapped again: FILL", (await settled(() => debug(F), (v) => v.tool === "fill", 2000)).tool === "fill");

	// Strokes cancelled: let go off the sheet, or brought back to the first cell.
	e = await empty();
	let before = e.m;
	p = await cell(e.on[0]);
	const sheet = (await spot(F, ".pl-scroll")).box;
	await f.drag([p.x, p.y], [p.x, sheet.y + sheet.height + 24], { steps: 12, ms: 20 });
	check("a stroke let go off the sheet puts nothing down", (await sleep(300), await marks()) === before, { from: e.on[0] });
	const q = await cell(e.on[0] % n < n - 2 ? e.on[0] + 2 : e.on[0] - 2);
	await f.down(p.x, p.y);
	for (let k = 1; k <= 8; k++) (await f.move(p.x + ((q.x - p.x) * k) / 8, p.y), await sleep(20));
	for (let k = 7; k >= 0; k--) (await f.move(p.x + ((q.x - p.x) * k) / 8, p.y), await sleep(20));
	await f.up();
	check("…nor one brought back to its first cell", (await sleep(300), await marks()) === before, { from: e.on[0] });

	// The keys: the arrows move the cursor, Enter / Space put the tool's mark, F fills, X crosses, M switches.
	await F.evaluate(() => document.activeElement?.blur?.());
	const walk = async (to) => {
		let cur = (await debug(F)).cur;
		if (cur < 0) {
			await page.keyboard.press("ArrowRight");
			cur = (await settled(() => debug(F), (v) => v.cur >= 0, 2000)).cur;
		}
		const [y0, x0, y1, x1] = [Math.floor(cur / n), cur % n, Math.floor(to / n), to % n];
		for (let k = 0; k < Math.abs(y1 - y0); k++) await page.keyboard.press(y1 > y0 ? "ArrowDown" : "ArrowUp");
		for (let k = 0; k < Math.abs(x1 - x0); k++) await page.keyboard.press(x1 > x0 ? "ArrowRight" : "ArrowLeft");
		return (await settled(() => debug(F), (v) => v.cur === to, 2000)).cur === to;
	};
	e = await empty();
	check("the arrow keys move the cursor to a cell", await walk(e.on[0]), { to: e.on[0], cur: (await debug(F)).cur });
	await page.keyboard.press("Enter");
	check("…Enter puts the tool's mark (fill)", await is(e.on[0], "1"));
	await walk(e.on[1]);
	await page.keyboard.press(" ");
	check("…Space too", await is(e.on[1], "1"));
	await walk(e.on[2]);
	await page.keyboard.press("f");
	check("…F fills", await is(e.on[2], "1"));
	await walk(e.off[0]);
	await page.keyboard.press("x");
	check("…X crosses", await is(e.off[0], "2"));
	await page.keyboard.press("m");
	check("…M switches to CROSS", (await settled(() => debug(F), (v) => v.tool === "cross", 2000)).tool === "cross");
	await page.keyboard.press("m");
	await settled(() => debug(F), (v) => v.tool === "fill", 2000);

	// Zoom: + and − (keys and buttons), 0 to fit.
	let cs = (await debug(F)).cs;
	await page.keyboard.press("+");
	await page.keyboard.press("+");
	const bigger = (await settled(() => debug(F), (v) => v.cs > cs)).cs;
	check("…+ zooms in (and shows − / +)", bigger > cs && (await F.locator(".pl-zoom").isVisible()), { before: cs, after: bigger });
	await page.keyboard.press("-");
	const less = (await settled(() => debug(F), (v) => v.cs < bigger)).cs;
	check("…− zooms out", less < bigger, { before: bigger, after: less });
	// The buttons show while zoomed in past the fit: in first, then out.
	const plus = await spot(F, '.pl-zoom button[aria-label="Zoom in"]');
	await f.tap(plus.x, plus.y);
	const larger = (await settled(() => debug(F), (v) => v.cs > less)).cs;
	check("Zoom in tapped: zoomed in", larger > less, { before: less, after: larger });
	const minus = await spot(F, '.pl-zoom button[aria-label="Zoom out"]');
	await f.tap(minus.x, minus.y);
	const smaller = (await settled(() => debug(F), (v) => v.cs < larger)).cs;
	check("Zoom out tapped: zoomed out", smaller < larger, { before: larger, after: smaller });
	for (let k = 0; k < 8 && (await debug(F)).twoTap; k++) {
		const z = await spot(F, '.pl-zoom button[aria-label="Zoom in"]');
		await f.tap(z.x, z.y);
		await sleep(150);
	}
	check("…zoomed in to 44px cells or more, one tap is enough again", (await debug(F)).twoTap === false, { cs: (await debug(F)).cs });
	e = await empty();
	p = await cell(e.on[0]);
	await f.tap(p.x, p.y);
	check("…a single tap on a cell fills it", await is(e.on[0], "1"), { i: e.on[0], cs: (await debug(F)).cs });

	// Zoomed in, a drag that starts on the clues pans the sheet and puts nothing down.
	const scroll = () => F.evaluate(() => { const s = document.querySelector(".pl-scroll"); return { x: s.scrollLeft, y: s.scrollTop, mx: s.scrollWidth - s.clientWidth, my: s.scrollHeight - s.clientHeight }; });
	await F.evaluate(() => { const s = document.querySelector(".pl-scroll"); s.scrollTo((s.scrollWidth - s.clientWidth) / 2, (s.scrollHeight - s.clientHeight) / 2); });
	const s0 = await scroll();
	before = await marks();
	const clue = await spot(F, ".pl-scroll");
	const corner = (await spot(F, ".pl-corner")).box;
	// The column clues: above the cells, right of the corner.
	const [cx, cy] = [corner.x + corner.width + 40, corner.y + corner.height / 2];
	await f.drag([cx + 40, cy], [cx - 20, cy], { steps: 10, ms: 16 });
	const s1 = await scroll();
	check("a drag begun on the clues pans the sheet", s0.mx > 0 && Math.abs(s1.x - s0.x) > 20, { s0, s1 });
	check("…and puts nothing down", (await marks()) === before);
	await page.keyboard.press("0");
	cs = (await debug(F)).cs;

	// A pinch zooms (two fingers: Chrome's CDP touch only).
	const [mx, my] = [clue.x, clue.y];
	if (!engineSkip(["webkit", "firefox"], "pixel-logic: a two-finger pinch", "Playwright has no multi-touch outside Chromium (CDP); the − / + buttons, the keys and ctrl+wheel stand in")) {
		cs = (await settled(() => debug(F), (v) => v.twoTap, 2000)).cs;
		const cdp = await page.context().newCDPSession(page);
		const two = (type, d) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: mx - d, y: my, id: 1, radiusX: 11, radiusY: 13 }, { x: mx + d, y: my, id: 2, radiusX: 11, radiusY: 13 }] });
		before = await marks();
		await two("touchStart", 30);
		for (let d = 34; d <= 110; d += 8) (await two("touchMove", d), await sleep(16));
		await two("touchEnd");
		f.dragEnd = Date.now();
		check("two fingers spread on the sheet: it zooms in", (await settled(() => debug(F), (v) => v.cs > cs, 3000)).cs > cs, { before: cs, after: (await debug(F)).cs });
		check("…and puts nothing down", (await marks()) === before);
		await page.keyboard.press("0");
	}

	// Ctrl and the wheel (a desktop's pinch): zooms, and a plain wheel does not.
	if (engineSkip(["webkit"], "pixel-logic: ctrl + the wheel", "Playwright: \"Mouse wheel is not supported in mobile WebKit\" (an iPhone has no wheel)")) return;
	cs = (await settled(() => debug(F), (v) => v.twoTap, 2000)).cs;
	await page.mouse.move(mx, my);
	await page.mouse.wheel(0, 120);
	await sleep(300);
	const plain = (await debug(F)).cs;
	await page.keyboard.down("Control");
	await page.mouse.wheel(0, -60);
	await page.keyboard.up("Control");
	const wheeled = (await settled(() => debug(F), (v) => v.cs > cs)).cs;
	check("ctrl + the wheel: zooms; the wheel alone does not", plain === cs && wheeled > cs, { before: cs, plain, wheeled });
});

// Guess the Word (id five-letters), alone: a guess typed on the on-screen keys (⌫ takes a
// letter back) and sent with ENTER; another on the phone's own keyboard
// (letters, Backspace, Enter) once a tap on the board has the frame's
// focus; Enter on a focused key is that key's, never the row's.
await community("five-letters", "inputs: Guess the Word, the on-screen keys, ⌫ and ENTER, the physical keyboard", async (page) => {
	const F = await solo(page, C("five-letters"), 1);
	const f = await finger(page);
	await until(F, () => window.__game.handle.debug().phase === "setup");
	const go = await spot(F, '.fl-setup button[data-start="new"]');
	await f.tap(go.x, go.y);
	await until(F, () => window.__game.handle.debug().phase === "play");
	// Two words that are not the word (only the test reads it: no view carries it).
	const [g1, g2] = await F.evaluate(() => {
		const w = window.fiveLettersRules.ANSWERS[rules.snapshot().answer];
		return window.fiveLettersRules.ALLOWED_LIST.filter((g) => g !== w && new Set(g).size === 5).slice(0, 2);
	});
	const key = async (k) => {
		const p = await spot(F, `.fl-k[data-key="${k}"]`);
		await f.tap(p.x, p.y);
	};
	const typed = (s) => settled(() => debug(F), (v) => v.typed === s, 2000).then((v) => v.typed);
	const rows = (k) => settled(() => debug(F), (v) => v.rows.length >= k && !v.sent && v.turning < 0, 6000);
	for (const ch of g1) await key(ch);
	check(`the on-screen keys type the letters (${g1.toUpperCase()})`, (await typed(g1)) === g1, { typed: (await debug(F)).typed });
	await key("back");
	check("…⌫ takes the last one back", (await typed(g1.slice(0, 4))) === g1.slice(0, 4));
	await key(g1[4]);
	await typed(g1);
	await key("enter");
	let v = await rows(1);
	check("…ENTER sends the guess: it comes back marked, a row", v.rows[0]?.w === g1 && /^[012]{5}$/.test(v.rows[0]?.m ?? ""), { rows: v.rows });

	// The phone's own keyboard: a tap on the board gives the frame the keys.
	const board = await spot(F, ".fl-board");
	await f.tap(board.x, board.y);
	for (const ch of g2) await page.keyboard.press(ch);
	check(`the keyboard's letters type (${g2.toUpperCase()})`, (await typed(g2)) === g2, { typed: (await debug(F)).typed });
	await page.keyboard.press("Backspace");
	check("…Backspace takes the last one back", (await typed(g2.slice(0, 4))) === g2.slice(0, 4));
	await page.keyboard.press(g2[4]);
	await typed(g2);
	await F.evaluate(() => document.querySelector('.fl-k[data-key="q"]').focus());
	await page.keyboard.press("Enter");
	await sleep(400);
	v = await debug(F);
	check("…Enter on a focused key is that key's, never the row's: nothing sent", v.sent === null && v.rows.length === 1 && v.typed === g2, { typed: v.typed, sent: v.sent, rows: v.rows.length });
	// Only a script focuses a key (tabIndex -1, and a press takes no focus); WebKit
	// keeps a button's focus through a tap on the board, so the test lets it go.
	await F.evaluate(() => document.activeElement?.blur?.());
	await f.tap(board.x, board.y);
	await page.keyboard.press("Enter");
	v = await rows(2);
	check("…and Enter sends it", v.rows[1]?.w === g2, { rows: v.rows });
});

// The keyboard after the shell's own buttons (Lokesh, 2026-12-13: Guess the
// Word's keyboard died once the shell held the focus). The rules sheet opened
// with "?" and closed with GOT IT, and PLAY AGAIN on the end card, all with the
// mouse, as at a desk: each time the next keys reach the game, never the
// button that had the focus ("?" opened the rules again on Enter). The shell
// gives the game frame the focus back (lib/sdk-host.js focusGame).
/** "?" then GOT IT, with the mouse; resolves once the sheet is gone. */
async function rulesByMouse(page) {
	await page.locator(".top-rules").click({ timeout: TIMEOUT });
	await page.locator("dialog.rules-sheet[open] .rules-ok").click({ timeout: TIMEOUT });
	// Gone from the page: its `close` has been heard (lib/rules.js removes it then).
	await page.waitForFunction(() => !document.querySelector("dialog.rules-sheet"), null, { timeout: TIMEOUT });
}
/** PLAY AGAIN on the shell's end card, with the mouse (the button exactly: never PLAY WITH FRIENDS). */
async function playAgainByMouse(page) {
	await page.locator(".managed-over button", { hasText: /^PLAY AGAIN$/ }).click({ timeout: TIMEOUT });
}
const rulesShown = (page) => page.evaluate(() => !!document.querySelector("dialog.rules-sheet[open]"));

await community("five-letters", "inputs: Guess the Word, the keyboard after the rules sheet and after PLAY AGAIN", async (page) => {
	const F = await solo(page, C("five-letters"), 1);
	const f = await finger(page);
	await until(F, () => window.__game.handle.debug().phase === "setup");
	const go = await spot(F, '.fl-setup button[data-start="new"]');
	await f.tap(go.x, go.y);
	await until(F, () => window.__game.handle.debug().phase === "play");
	/** The word, and a word that is not it (only the test reads the word: no view carries it). */
	const words = () =>
		F.evaluate(() => {
			const R = window.fiveLettersRules;
			const word = R.ANSWERS[rules.snapshot().answer];
			return { word, other: R.ALLOWED_LIST.find((g) => g !== word && new Set(g).size === 5) };
		});
	const typed = (s) => settled(() => debug(F), (v) => v.typed === s, 2000).then((v) => v.typed);
	const rows = (k) => settled(() => debug(F), (v) => v.rows.length >= k && !v.sent && v.turning < 0, 6000);
	const type = async (w) => {
		for (const ch of w) await page.keyboard.press(ch);
	};

	await rulesByMouse(page);
	let { word, other } = await words();
	await type(other);
	check(`after the rules sheet (?, GOT IT, the mouse): the keyboard types (${other.toUpperCase()})`, (await typed(other)) === other, { typed: (await debug(F)).typed, focus: await page.evaluate(() => document.activeElement?.className) });
	await page.keyboard.press("Enter");
	let v = await rows(1);
	check("…and Enter sends the guess, never the rules again", v.rows[0]?.w === other && !(await rulesShown(page)), { rows: v.rows, rules: await rulesShown(page) });

	await type(word);
	await page.keyboard.press("Enter");
	await until(F, () => window.__game.handle.debug().phase === "over", null, 60_000);
	await playAgainByMouse(page);
	await until(F, () => {
		const d = window.__game.handle.debug();
		return d.match === 2 && d.phase === "play";
	});
	({ other } = await words());
	await type(other);
	check(`after PLAY AGAIN (the mouse): the keyboard types (${other.toUpperCase()})`, (await typed(other)) === other, { typed: (await debug(F)).typed, focus: await page.evaluate(() => document.activeElement?.className) });
});

// Another keyboard game, one that takes no focus of its own: the shell alone
// must give Tile Trail its arrow keys back after the rules sheet and after
// PLAY AGAIN (its board cleared in the frame, by its bots' own plan).
await community("tile-trail", "inputs: Tile Trail, the arrow keys after the rules sheet and after PLAY AGAIN", async (page) => {
	const F = await solo(page, C("tile-trail"), 1);
	const f = await finger(page);
	await until(F, () => window.__game.handle.debug().phase === "setup");
	const go = await spot(F, '.tt-setup button[data-start="new"]');
	await f.tap(go.x, go.y);
	await until(F, () => {
		const d = window.__game.handle.debug();
		return d.phase === "play" && !!d.board;
	});
	/** Two ArrowRights: the cursor moved (the first may only put it on a free tile). */
	const arrows = async (label) => {
		const before = (await debug(F)).cur;
		await page.keyboard.press("ArrowRight");
		await page.keyboard.press("ArrowRight");
		const d = await settled(() => debug(F), (v) => v.cur !== before, 2000);
		check(label, d.cur !== before, { before, cur: d.cur, focus: await page.evaluate(() => document.activeElement?.className) });
	};
	await arrows("the arrow keys move the cursor (the frame has the keys after a tap)");
	await rulesByMouse(page);
	await arrows("after the rules sheet (?, GOT IT, the mouse): the arrow keys still move it");
	await page.keyboard.press("Enter");
	await sleep(300);
	check("…and Enter is the game's, never the rules again", !(await rulesShown(page)));

	await F.evaluate(async () => {
		const R = window.tileTrailRules;
		const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
		const tap = (i) => {
			const c = document.querySelector(`.tt-board .tl[data-i="${i}"]`);
			const at = { pointerId: 9, pointerType: "touch", isPrimary: true, bubbles: true, cancelable: true, clientX: 0, clientY: 0 };
			c.dispatchEvent(new PointerEvent("pointerdown", at));
			c.dispatchEvent(new PointerEvent("pointerup", at));
		};
		for (let k = 0; k < 600; k++) {
			const d = window.__game.handle.debug();
			if (d.phase !== "play" || !d.board || d.board.done || d.board.stuck) return;
			if (d.board.lockedMs) {
				await sleep(250);
				continue;
			}
			const m = R.plan(R.geometry(d.deal.layout), Uint8Array.from(d.board.present, Number), d.board.faces, Math.random, 2);
			if (m) (tap(m[0]), tap(m[1]));
			else document.querySelector(".tt-shuffle").click();
			await sleep(60);
		}
	});
	await until(F, () => window.__game.handle.debug().phase === "over", null, 120_000);
	await playAgainByMouse(page);
	await until(F, () => {
		const d = window.__game.handle.debug();
		return d.match === 2 && d.phase === "play" && !!d.board;
	});
	await arrows("after PLAY AGAIN (the mouse): the arrow keys move the cursor");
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
		// You declare: a bid of 7 in a strain your partner has not named, nothing
		// overcalls it. Passing every time left the contract to the bots, and as
		// dummy your hand was never yours to play: a whole deal of bots' cards
		// ran past the time (CI, 2026-12-13, Firefox and WebKit).
		async step(d) {
			if (d.phase === "auction" && d.actor === d.you) {
				const named = new Set(d.auction.filter((x) => x.call === "bid" && x.seat === (d.you + 2) % 4).map((x) => x.strain));
				const strain = d.auction.some((x) => x.call === "bid" && x.seat === d.you) ? null : ["nt", "spades", "hearts", "diamonds", "clubs"].find((s) => !named.has(s) && !d.auction.some((x) => x.call === "bid" && x.level === 7 && ["clubs", "diamonds", "hearts", "spades", "nt"].indexOf(x.strain) >= ["clubs", "diamonds", "hearts", "spades", "nt"].indexOf(s)));
				if (strain) {
					await press(F, '.br-lv[data-level="7"]');
					await press(F, `.br-st[data-strain="${strain}"]`);
				} else await press(F, '.br-btn[data-call="pass"]');
			}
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
