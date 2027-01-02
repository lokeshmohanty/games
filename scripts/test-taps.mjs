#!/usr/bin/env node
/**
 * test-taps.mjs — inside the community games, every tap target clears 44px
 * and every text 12px, on two phones, in every phase a player sees.
 *
 *   node scripts/test-taps.mjs [floors|game…] (NEON_TAPS_VERBOSE=1: counts on passing lines too;
 *                                          NEON_TAPS_SHOTS=dir: a screenshot of every step)
 *
 * A real-device pass on Lokesh's Android phone (2026-11-18: 354x696 CSS px at
 * DPR 3.5) found tap targets under 44px and text under 12px inside games —
 * which no suite caught, because each checked the few controls it knew of.
 * This plays each of lokeshmohanty/web-games' games and
 * lokeshmohanty/card-games' three (registry pins, or NEON_PIN_OVERRIDE)
 * through its setup, play and end, and at each step holds
 * the whole game frame to scripts/serve.mjs `phoneSizes` — at 390x844 and at
 * that phone's 354x696 — with `phoneFloors`' `hit: true`: every visible,
 * enabled, uncovered target, its box and its hit area, and every text; plus
 * text drawn on a canvas (`canvasText` here) and, where a screen could run
 * off the phone, its parts on screen. No sideways scroll, and no target under
 * the shell's top band (52px).
 *
 * Exemptions are listed per game with the reason, and printed: a Sudoku cell
 * is a ninth of a 330px board on that phone, and the reason it is still
 * usable (select, then a larger number pad) is the exemption's text.
 */
import { join } from "node:path";
import { communityHas, registryLists, gameScope, phoneFloors, phoneSizes, readyToClick, serve, settled } from "./serve.mjs";
import { ENGINE, engineSkip, launchEngine, loadPlaywright } from "./playwright.mjs";

const TIMEOUT = 30_000;
const VERBOSE = !!process.env.NEON_TAPS_VERBOSE;
const SHOTS = process.env.NEON_TAPS_SHOTS;
const BAND = 52; // the shell's top band over a game frame (portal link, game buttons)

let failures = 0;
const check = (label, ok, detail = "") => {
	console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${detail !== "" && (!ok || VERBOSE) ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
	if (!ok) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * What a game may hold below the floors, on how narrow a window (`upTo`),
 * and why. Matched by selector inside the game's frame; one that let an
 * element through is printed once per run.
 */
const EXEMPT = {
	sudoku: [
		{
			sel: ".su-cell",
			tap: 35,
			upTo: 374,
			why: "a 9 x 9 board: 9 cells of 44px need 396px, so on a 354px phone a cell is 36px (35px for the last row). A tap only selects it — highlighting its row, column, box and digit, so a miss shows and costs a second tap — and the digit goes in from the pad, keys 48px tall",
		},
		{ sel: ".su-cell", tap: 39, upTo: 399, why: "the same board on a 390px phone: 40px cells (39px for the last row); from a 400px window they are 40px and more" },
		{ sel: ".su-notes", text: 11, upTo: 374, why: "pencil notes are a 3 x 3 grid inside one cell: a third of a 36px cell holds an 11px digit (12px from 390); the digits placed are 21px" },
	],
	"bubble-rush": [],
	"stack-up": [],
	pairs: [],
	"tile-trail": [],
	"bingo-night": [
		{ sel: ".tn-mgrid span", text: 11, why: "the end shows every player's card as a 5 x 5 of small numbers (11.5px) to read the lines on; read-only, nothing on it is tapped (the player's own card is the full size above)" },
	],
	"pixel-logic": [
		{
			sel: ".pl-cell",
			tap: 20,
			why: "a puzzle's cells: 10x10 fits a phone at 24-28px, 15x15 is panned and zoomed (20-64px). Under 44px a tap only marks a cell (its row and column lit) and a second tap on it acts; a drag or a hold shows what it will do (the run and its length) before it goes down, and letting go off the sheet, or back on the first cell, cancels it — so a mis-aim costs a second try, not a wrong cell or a +10 s lock",
		},
	],
	"five-letters": [
		{
			sel: ".fl-k",
			tap: 33,
			upTo: 374,
			why: "an on-screen keyboard, QWERTY, ten keys a row: on a 354px phone a key's tap area is 33px wide (51px tall; each key takes half the gap around it, so a tap between keys is one of them). A key only types a letter into the row (⌫ takes it back) and nothing is sent until ENTER, so a mis-tap costs a ⌫, never a guess",
		},
		{ sel: ".fl-k", tap: 37, upTo: 399, why: "the same keyboard on a 390px phone: 37px wide, 60px tall; ENTER and ⌫ are wider" },
	],
	defuse: [
		{
			sel: ".c",
			tap: 32,
			why: "a field of plates: Small fits 9 across at 39px on a 390px phone (35px on 354), Large and the end's look back at 32px. Under 44px a plate takes two taps (the first marks it, lifted and ringed, a tap elsewhere moves the mark), so a miss costs a second tap, never a hit; Large zooms to 64px (Lokesh, 2026-12-12)",
		},
	],
	"draw-guess": [],
	"five-in-a-row": [],
	"snakes-and-ladders": [],
	ludo: [],
	"twenty-nine": [],
	"guess-what": [],
	"neon-fission": [],
	"neon-bid": [],
};

const pw = loadPlaywright();
const site = await serve(8749);
const browser = await launchEngine(pw, { args: ["--no-sandbox", "--autoplay-policy=no-user-gesture-required"] });

// The platform's own games are addressed by their bare id; a community game by owner/id.
const PLATFORM = new Set(["neon-fission", "neon-bid"]);
const gameParam = (id) => (PLATFORM.has(id) ? id : `lokeshmohanty%2F${id}`);

/** A touch phone (DPR 3.5, as the one of the pass) that never reaches the deployed room server; phoneSizes sizes it. */
async function phone() {
	const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3.5 });
	await ctx.addInitScript(() => {
		try {
			localStorage.setItem("neon.rs", "http://127.0.0.1:9");
		} catch {}
	});
	return ctx;
}
function watch(page) {
	page.on("pageerror", (err) => check(`no page error (${err.message})`, false));
	return page;
}

/**
 * The game with bots, from its SINGLE PLAYER address, `players` seated at
 * the quick table; the seats in `people` (a same-device game) played by
 * people on this phone.
 */
async function solo(page, id, players, people = []) {
	await page.goto(site.url(`?game=${gameParam(id)}&fresh=1&mode=bots`));
	const which = await (
		await page.waitForFunction(() => {
			const go = document.querySelector(".quick-table .quick-go button");
			return go && go.getClientRects().length ? "table" : window.__party?.game ? "game" : null;
		}, null, { timeout: TIMEOUT })
	).jsonValue();
	if (which === "table") {
		const count = () => page.locator(".quick-table .quick-n").textContent().then(Number);
		for (let k = 0; k < 10 && (await count()) !== players; k++) {
			const now = await count();
			await page.locator(`.quick-table [data-qt="${now < players ? "plus" : "minus"}"]`).click();
			await page.waitForFunction((was) => Number(document.querySelector(".quick-table .quick-n")?.textContent) !== was, now, { timeout: TIMEOUT });
		}
		for (let i = 1; i < players; i++) {
			const q = `.quick-table [data-qt="seat${i}-${people.includes(i) ? "person" : "bot"}"]`;
			if (!(await page.locator(q).count())) continue; // not a same-device game: bots only
			if ((await page.locator(q).getAttribute("aria-pressed")) !== "true") await page.locator(q).click();
			await page.waitForFunction((q) => document.querySelector(q)?.getAttribute("aria-pressed") === "true", q, { timeout: TIMEOUT });
		}
		await page.locator(".quick-table .quick-go button").click();
	}
	await page.waitForFunction(() => window.__game?.handle, null, { timeout: TIMEOUT });
	const G = await gameScope(page, TIMEOUT);
	await readyToClick(page);
	return G;
}
/** Press a button inside the game's frame, as the suites do (a screenshot can stop page clicks reaching a frame). */
const press = (G, sel) => G.evaluate((sel) => document.querySelector(sel).click(), sel);

/** Keep `value` in a community game's storage on this phone (what the game reads in `init.storage`), before it opens. */
async function keepOnPhone(page, id, value) {
	if (!page.url().startsWith(site.base)) await page.goto(site.url("./"));
	await page.evaluate(([k, v]) => localStorage.setItem(k, JSON.stringify(v)), [`neon.g.lokeshmohanty/${id}`, value]);
}

/**
 * A card game's first game among friends: two phones in a party by invite
 * (and bots, where the game needs more seats), START GAME; the settings
 * screen on the host's phone and the guest's, held to the floors. Its own
 * context, closed after: the solo play goes on in `page`.
 */
async function friendsSetup(page, id, { min }) {
	if (engineSkip(["webkit"], `${id}: ${"two phones joined by invite (WebRTC between two pages)"}`, "flaky in Playwright's WebKit on CI: every invite timed out on one run (2026-12-11) and passed on the run before")) return;
	const ctx = await phone();
	const host = watch(await ctx.newPage());
	const guest = watch(await ctx.newPage());
	try {
		await host.goto(site.url(`?game=${gameParam(id)}&fresh=1`));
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
		const start = host.locator("button", { hasText: "START GAME" }).first();
		for (let k = 0; k < 4 && (await start.isDisabled().catch(() => false)); k++) await host.locator("button", { hasText: "ADD BOT" }).first().click();
		await start.click();
		await host.waitForFunction(() => window.__game?.handle, null, { timeout: TIMEOUT });
		await guest.waitForFunction(() => window.__game?.handle, null, { timeout: TIMEOUT });
		const H = await gameScope(host, TIMEOUT);
		const U = await gameScope(guest, TIMEOUT);
		await until(H, () => window.__game.handle.debug().phase === "setup");
		await until(U, () => window.__game.handle.debug().phase === "setup");
		check(`${id} · two people, a first game: the settings screen`, true);
		await readyToClick(host);
		await audit(host, H, id, "the settings, friends' first game (host)", { min });
		await guest.bringToFront();
		await readyToClick(guest);
		await audit(guest, U, id, "the settings, friends' first game (guest, the host picks)", { min: 0 });
	} catch (err) {
		check(`${id} · friends' first game: the settings screen`, false, err.message.split("\n")[0]);
	}
	await ctx.close();
}

/**
 * The end of a card game: SEE THE BOARD tucks the shell's card away, and the
 * host's phone says what PLAY AGAIN starts, "Next game: … · CHANGE" (Lokesh,
 * 2026-11-23, as Ludo). CHANGE opens the choices, all above the tucked card;
 * a pick, then DONE, and the line says so.
 */
async function nextGameLine(page, G, id, { line, change, picks, says, min, pick, after, scrolled = null }) {
	await page.locator(".managed-over button", { hasText: "SEE THE BOARD" }).first().click({ timeout: TIMEOUT });
	await until(G, (sel) => !!document.querySelector(`${sel}:not([hidden])`), line);
	const text = () => G.evaluate((sel) => document.querySelector(sel).textContent, line);
	check(`${id} · the end: the next game is this one's (${says.slice(11)}), with CHANGE`, (await text()).startsWith(says), await text());
	await audit(page, G, id, "the end, the next game line", { min: 1, scrolled });
	await press(G, change);
	await until(G, (sel) => !!document.querySelector(sel), picks);
	const aboveCard = async () => {
		const card = await page.locator(".managed-over > div").first().boundingBox();
		const frame = await page.locator("iframe.game-frame, iframe").first().boundingBox();
		const bottom = await G.evaluate((sel) => Math.max(...[...document.querySelectorAll(`${sel} button`)].map((b) => b.getBoundingClientRect().bottom)), line);
		return card && frame && frame.y + bottom <= card.y ? null : { cardTop: card?.y, controlsBottom: frame && frame.y + bottom };
	};
	await audit(page, G, id, "choosing the next game", { min, scrolled, extra: aboveCard });
	await press(G, pick);
	await press(G, change);
	await until(G, (sel) => !document.querySelector(sel), picks);
	check(`${id} · CHANGE, a pick, DONE: the line says so`, (await text()).startsWith(after), await text());
}

const debug = (G) => G.evaluate(() => window.__game.handle.debug());
/** The elements matching `sel`, on show: how many, and whether all are on screen below the band. */
function onScreen(G, sel) {
	return G.evaluate(([sel, band]) => {
		const boxes = [...document.querySelectorAll(sel)].filter((n) => n.getClientRects().length).map((n) => n.getBoundingClientRect());
		const top = Math.min(...boxes.map((b) => b.top));
		const bottom = Math.max(...boxes.map((b) => b.bottom));
		return { n: boxes.length, top: Math.round(top), bottom: Math.round(bottom), h: innerHeight, ok: boxes.length > 0 && top >= band && bottom <= innerHeight };
	}, [sel, BAND]);
}
const until = (G, fn, arg, timeout = TIMEOUT) => G.waitForFunction(fn, arg, { timeout });

/**
 * Text drawn on canvases in the next `ms`, at its size on screen in CSS px:
 * the font's px x the context's scale x the canvas's CSS size / its pixel
 * size. A canvas game repaints every frame, so a short window sees what shows.
 */
function canvasText(F, ms = 600) {
	return F.evaluate(async (ms) => {
		const P = CanvasRenderingContext2D.prototype;
		const seen = new Map();
		const wrap = (orig) =>
			function (str, ...rest) {
				const px = parseFloat(/(\d+(?:\.\d+)?)px/.exec(this.font)?.[1] ?? "10");
				const m = this.getTransform();
				const c = this.canvas;
				const size = Math.round(px * Math.hypot(m.b, m.d) * (c.clientHeight && c.height ? c.clientHeight / c.height : 1) * 10) / 10;
				if (String(str).trim()) seen.set(`${str}@${size}`, [String(str).slice(0, 24), size]);
				return orig.call(this, str, ...rest);
			};
		const [fill, stroke] = [P.fillText, P.strokeText];
		P.fillText = wrap(fill);
		P.strokeText = wrap(stroke);
		await new Promise((r) => setTimeout(r, ms));
		[P.fillText, P.strokeText] = [fill, stroke];
		return [...seen.values()];
	}, ms);
}

/**
 * Hold the frame to the floors at both phone sizes (serve.mjs phoneSizes).
 * `min`: the fewest live targets for this to be the step meant (0 only where
 * the frame has none: a canvas field, the shell's end card). `under`: what
 * this step covers on purpose (an end overlay over the board); any other
 * covered target fails. `scrolled`: a scroll box whose content pans; a target it
 * clips is not measured (phoneFloors). `canvas`: canvas text too. `fit: [sel, n]`: the n
 * elements matching sel all on screen, below the band. `extra(w, h)`:
 * anything else, as phoneSizes'.
 */
async function audit(page, F, game, step, { canvas = false, min, under = null, scrolled = null, fit = null, extra = null } = {}) {
	if (min == null) throw new Error(`${game} · ${step}: say how many targets it has (min)`);
	const allowed = await phoneSizes(page, F, `${game} · ${step}`, check, {
		timeout: TIMEOUT,
		hit: true,
		exempt: EXEMPT[game] ?? [],
		band: BAND,
		under,
		scrolled,
		min,
		extra: async (w, h) => {
			if (SHOTS) await page.screenshot({ path: join(SHOTS, `${game}-${w}x${h}-${step.replace(/\W+/g, "-")}.png`) });
			const out = {};
			const drawn = canvas ? (await canvasText(F)).filter(([, px]) => px < 12) : [];
			if (drawn.length) out.canvas = drawn;
			if (fit) {
				const on = await onScreen(F, fit[0]);
				if (!on.ok || on.n !== fit[1]) out.fit = { sel: fit[0], want: fit[1], ...on };
			}
			const more = extra ? await extra(w, h) : null;
			if (more) out.more = more;
			return Object.keys(out).length ? out : null;
		},
	});
	for (const [sel, why] of allowed) exemptions.add(`${game} ${sel}: ${why}`);
}
const exemptions = new Set();

/**
 * Ludo, a crafted turn (reviews, 2026-11-23): on `board`, every player on
 * the star 8 squares (6 on the 6-player board) on from this phone's start —
 * this phone and the next seat with stacks of two, the others one each —
 * and this phone's two other tokens just behind it, its roll a 2. Every
 * token on the star at least 7px across; no token drawn over another
 * anywhere on the board (a crowded square's ring spilling onto the next
 * square, or a yard, counts), and no stack's count over another token; the
 * rings, pushed apart, see-through, the stack's ring showing its count; then
 * the floors at both sizes.
 */
async function ludoSharedStar(page, G, board, fit, who = "four players") {
	await G.evaluate((board) => {
		const R = window.ludoRules;
		const s = rules.snapshot();
		const geo = R.geometry(board);
		const n = s.seats.length;
		const me = window.__game.handle.debug().you;
		Object.assign(s, { board, mode: "ffa", arms: [...R.ARMS[board][n]] });
		const star = geo.stars[s.arms[me]];
		const at = (j) => (star - s.arms[j] * geo.STEP + 2 * geo.T) % geo.T;
		s.tokens = s.seats.map(() => [-1, -1, -1, -1]);
		s.tokens[me] = [at(me), at(me), at(me) - 2, at(me) - 1];
		s.seats.forEach((_, j) => {
			if (j === me) return;
			s.tokens[j][0] = at(j);
			if (j === (me + 1) % n) s.tokens[j][1] = at(j);
		});
		let seed = 1;
		while (R.rng(seed).int(1, 6) !== 2) seed++;
		Object.assign(s, { dice: seed, turn: me, stage: "roll", roll: 0, sixes: 0, done: [], over: false });
		rules.restore({ snapshot: s });
		arcade.act({ roll: true });
	}, board);
	await until(G, (b) => {
		const d = window.__game.handle.debug();
		return d.board === b && d.stage === "move" && d.targets.length === 3 && !d.busy;
	}, board);
	/** The tokens on the star, as drawn now: what falls short, or null. */
	const shared = () =>
		G.evaluate(() => {
			const d = window.__game.handle.debug();
			const bySquare = new Map();
			for (const t of d.drawn) bySquare.set(t.square, [...(bySquare.get(t.square) ?? []), t]);
			const star = [...bySquare.values()].find((g) => g.length === d.seats.length);
			if (!star) return { star: "no square with every seat on it", drawn: d.drawn };
			const bad = [];
			for (const a of star) {
				if (a.r < 7) bad.push(`seat ${a.seat} drawn ${a.r.toFixed(1)}px across the radius`);
				if (a.count > 1 && a.marks.length !== a.count) bad.push(`seat ${a.seat}: ${a.marks.length} notches for ${a.count}`);
			}
			// Every token drawn, yards included, against every other: across squares too.
			const name = (t) => `seat ${t.seat}${t.square ? ` (${t.square === star[0].square ? "the star" : t.square})` : ""}`;
			d.drawn.forEach((a, i) => {
				d.drawn.forEach((b, j) => {
					if (i === j) return;
					const gap = Math.hypot(a.x - b.x, a.y - b.y) - a.r - b.r;
					if (i < j && gap < -0.05) bad.push(`${name(a)} and ${name(b)} overlap by ${(-gap).toFixed(1)}px`);
					for (const [mx, my] of a.marks) if (Math.hypot(mx - b.x, my - b.y) < b.r + 1) bad.push(`${name(a)}'s count is over ${name(b)}`);
				});
			});
			const rings = [...document.querySelectorAll(".lu-pick")];
			// What a ring holds (its count, a token's mark when pushed far off) covers no token.
			const box = document.querySelector(".lu-board").getBoundingClientRect();
			for (const el of document.querySelectorAll(".lu-pick b, .lu-pick svg")) {
				const b = el.getBoundingClientRect();
				const [x, y, rad] = [b.left + b.width / 2 - box.left, b.top + b.height / 2 - box.top, Math.max(b.width, b.height) / 2];
				for (const tk of d.drawn) if (Math.hypot(x - tk.x, y - tk.y) < tk.r + rad - 1) bad.push(`a ring's ${el.tagName === "B" ? "count" : "mark"} covers ${name(tk)}`);
			}
			const stack = rings.find((r) => r.dataset.stack === "2");
			if (!stack || stack.querySelector("b")?.textContent !== "2") bad.push("the stack's ring does not show 2");
			for (const r of rings.filter((r) => r.classList.contains("away"))) {
				const a = Number(/rgba?\([^)]*?,\s*([\d.]+)\)$/.exec(getComputedStyle(r).backgroundColor)?.[1] ?? 1);
				if (getComputedStyle(r).backgroundColor !== "rgba(0, 0, 0, 0)" && a > 0.35) bad.push(`a pushed-apart ring is not see-through (${getComputedStyle(r).backgroundColor})`);
			}
			if (!rings.some((r) => r.classList.contains("away"))) bad.push("no ring was pushed apart (the crafted rings should crowd)");
			return bad.length ? { bad, star } : null;
		});
	await audit(page, G, "ludo", `${who} sharing a star, ${board}-player board`, { min: 3, canvas: true, fit, extra: shared });
}

// ------------------------------------------------------------------ games

const GAMES = {
	/**
	 * The platform's own games with a setup option (Lokesh, 2026-11-24): the
	 * setup among friends; one person straight in; Neon Fission's end, "Next
	 * game: plain grid · CHANGE", VOIDS, and PLAY AGAIN on a grid with voids.
	 * (Neon Bid's end and NEW GAME with a hot colour: scripts/test-bots.mjs.)
	 */
	async "neon-fission"(page) {
		await friendsSetup(page, "neon-fission", { min: 3 });
		const G = await solo(page, "neon-fission", 2);
		await until(G, () => window.__game.handle.debug().phase === "play");
		check("neon-fission · one person with a bot: no setup, straight in on a plain grid", (await debug(G)).voids.length === 0);
		// A known game to its last move (as scripts/test-managed.mjs 5): ours ends it.
		const GAME = [53, 28, 48, 44, 0, 15, 5, 31, 11, 22, 24, 52, 23, 50, 23, 33, 23, 1, 18, 42, 30, 37, 3, 31, 6, 25, 0, 44, 0, 45, 29, 46, 29, 37, 41, 51, 12, 33, 30, 10, 30, 44, 31, 27, 48, 39, 48, 46, 36, 20, 24, 51, 22, 20, 22, 29, 23, 24, 18, 23, 17, 27, 23, 43, 27, 15, 22, 4, 21, 45, 5, 44, 24];
		await G.evaluate((game) => {
			s.g = R.newGame(2);
			for (const c of game.slice(0, -1)) R.play(s.g, c);
			window.arcade.act({ cell: game.at(-1), n: s.g.moves });
		}, GAME);
		await page.locator(".managed-over").first().waitFor({ timeout: TIMEOUT });
		await nextGameLine(page, G, "neon-fission", { line: ".nf-next", change: ".nf-next-change", picks: ".nf-next button[data-voids]", says: "Next game: plain grid", min: 3, pick: '.nf-next button[data-voids="true"]', after: "Next game: voids" });
		await page.locator(".managed-over button", { hasText: "PLAY AGAIN" }).first().click({ timeout: TIMEOUT });
		await until(G, () => window.__game.handle.debug().match === 2);
		const d = await debug(G);
		check("neon-fission · PLAY AGAIN: straight in, with voids on the grid", d.phase === "play" && d.voids.length >= 2, { phase: d.phase, voids: d.voids });
		await readyToClick(page);
		await audit(page, G, "neon-fission", "a grid with voids", { min: 0, canvas: true, fit: ["#board", 1] });
	},
	async "neon-bid"(page) {
		await friendsSetup(page, "neon-bid", { min: 3 });
	},

	/** Pick a puzzle, the grid and pad (with notes, racing a bot), solved. */
	async sudoku(page) {
		const G = await solo(page, "sudoku", 2);
		await until(G, () => window.__game.handle.debug().phase === "pick");
		await audit(page, G, "sudoku", "pick a puzzle", { min: 6 });
		await G.locator("button", { hasText: "NEW PUZZLE" }).click();
		await until(G, () => {
			const d = window.__game.handle.debug();
			return d.phase === "play" && d.selected >= 0;
		});
		await audit(page, G, "sudoku", "the race", { min: 81 });
		// A row with no digit in it is as tall as the rest. A random puzzle may
		// deal a row with no givens, and the rows were sized by their digits:
		// that row shrank to 13px of a 40px board (CI, 2026-11-23, now and
		// then). Emptied here, so the check does not wait on the dealer.
		const rows = await G.evaluate(() => {
			const cells = [...document.querySelectorAll(".su-cell")];
			const row = cells.slice(36, 45);
			const kept = row.map((c) => c.innerHTML);
			for (const c of row) c.textContent = "";
			const h = Array.from({ length: 9 }, (_, r) => Math.round(cells[r * 9].getBoundingClientRect().height * 10) / 10);
			row.forEach((c, k) => (c.innerHTML = kept[k]));
			return h;
		});
		check("sudoku · a row with no digit in it is as tall as the rest", Math.max(...rows) - Math.min(...rows) <= 1.5, rows);
		// Pencil notes in the selected cell.
		await G.locator(".su-pad button", { hasText: "NOTES" }).click();
		for (const d of ["1", "5", "9"]) await G.locator(".su-pad button", { hasText: new RegExp(`^${d}$`) }).click();
		await until(G, () => !!document.querySelector(".su-notes"));
		await audit(page, G, "sudoku", "pencil notes", { min: 81 });
		await G.locator(".su-pad button", { hasText: "NOTES" }).click();
		// Solve it, cell by cell, as a thumb would: the cell, then its digit.
		await G.evaluate(() => {
			const d = window.__game.handle.debug();
			const cells = document.querySelectorAll(".su-cell");
			const pad = [...document.querySelectorAll(".su-pad button")];
			for (let i = 0; i < 81; i++) {
				if (d.puzzle[i] !== "0" && d.puzzle[i] !== ".") continue;
				cells[i].dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
				pad[Number(d.solution[i]) - 1].click();
			}
		});
		await until(G, () => window.__game.handle.debug().phase === "over");
		// The end: the frame's overlay over the board (the shell's end card has PLAY AGAIN).
		await audit(page, G, "sudoku", "solved", { min: 0, under: ".su-grid, .su-pad" });
	},

	/**
	 * The host's setup the first time (RACE and NO LIMIT picked), the race,
	 * swiped at random until this board has no space left for new chips (the
	 * bots then hurry to the end), the end and its next-game line (with the
	 * mode). Then Turns at a full table (you and seven bots): every score on
	 * the strip, the board; a reload mid-game offers RESUME, and it resumes.
	 */
	async "stack-up"(page) {
		const G = await solo(page, "stack-up", 2);
		await until(G, () => window.__game.handle.debug().phase === "setup");
		await audit(page, G, "stack-up", "set up the game", { min: 16 });
		await press(G, '.st-opt button[data-value="race"]');
		await until(G, () => window.__game.handle.debug().mode === "race");
		await press(G, '.st-opt button[data-value="none"]');
		await until(G, () => window.__game.handle.debug().length === "none");
		await press(G, '.st-go [data-start="new"]');
		await until(G, () => {
			const d = window.__game.handle.debug();
			return d.phase === "play" && !!d.board;
		});
		await readyToClick(page);
		await audit(page, G, "stack-up", "the race", { min: 0, fit: [".st-board", 1] });
		// The keys, at random: a 4 x 4 board fills up in a few hundred swipes.
		await G.evaluate(async () => {
			const keys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];
			for (let k = 0; k < 3000 && !window.__game.handle.debug().stuck; k++) {
				dispatchEvent(new KeyboardEvent("keydown", { key: keys[Math.floor(Math.random() * 4)] }));
				if (k % 20 === 19) await new Promise((r) => setTimeout(r, 0));
			}
		});
		check("stack-up · swiped until no space is left for new chips", (await debug(G)).stuck === true);
		await until(G, () => window.__game.handle.debug().phase === "over", null, 60_000);
		await page.locator(".managed-over").first().waitFor({ timeout: TIMEOUT });
		// The end steps the board aside where its numbers would read under 12px
		// (Lokesh, 2026-12-12: 8px at 354x696); the standings stay.
		const endBoard = async (w, h) => {
			const e = await G.evaluate(() => {
				const b = document.querySelector(".st-board");
				const shown = !!b && !b.hidden && b.getClientRects().length > 0;
				const sizes = shown ? [...b.querySelectorAll(".st-face span")].map((n) => parseFloat(getComputedStyle(n).fontSize)) : [];
				const end = document.querySelector(".st-end");
				return { shown, least: sizes.length ? Math.min(...sizes) : null, standings: !!end && !end.hidden && end.getClientRects().length > 0 };
			});
			endBoards.push(`${w}x${h}: ${e.shown ? `board shown, numbers ${e.least}px` : "board stepped aside"}`);
			return (e.shown && !(e.least >= 12)) || !e.standings ? e : null;
		};
		const endBoards = [];
		await audit(page, G, "stack-up", "the end", { min: 0, under: ".st-board", extra: endBoard });
		check("stack-up · the end at 354x696 and 390x844: the board's numbers 12px or the board stepped aside, the standings on show", endBoards.length === 2, endBoards);
		console.log(`    (${endBoards.join("; ")})`);
		await nextGameLine(page, G, "stack-up", { line: ".st-next", change: ".st-next-change", picks: ".st-next .st-opt", says: "Next game: Race · 4 × 4 · no limit · ", min: 17, pick: '.st-next button[data-value="11"]', after: "Next game: Race · 4 × 4 · no limit · stack of 11" });

		// Turns at a full table: set up before, so straight in.
		await keepOnPhone(page, "stack-up", { settings: { size: 4, length: "3", target: 9, mode: "turns" } });
		const T = await solo(page, "stack-up", 8);
		await until(T, () => {
			const d = window.__game.handle.debug();
			return d.phase === "play" && d.how === "turns" && !!d.board;
		});
		await readyToClick(page);
		const strip = async () => {
			const s = await onScreen(T, ".st-race .st-racer");
			const rows = await T.evaluate(() => new Set([...document.querySelectorAll(".st-race .st-racer")].map((r) => Math.round(r.getBoundingClientRect().top))).size);
			const lit = await T.evaluate(() => [...document.querySelectorAll(".st-race .st-racer.on")].map((r) => r.dataset.id));
			const turn = (await debug(T)).turn;
			return s.ok && s.n === 8 && rows === 2 && lit.length === 1 && lit[0] === turn ? null : { ...s, rows, lit, turn };
		};
		await audit(page, T, "stack-up", "turns, eight players", { min: 0, fit: [".st-board", 1], extra: strip });
		// A reload mid-game, played alone with bots: RESUME, and the same board.
		await until(T, () => window.__game.handle.debug().myTurn, null, 20_000);
		await T.evaluate(() => {
			const d = window.__game.handle.debug();
			const dir = window.stackUpRules.DIRS.find((dir) => window.stackUpRules.slide(d.board, d.size, dir).moved);
			dispatchEvent(new KeyboardEvent("keydown", { key: { left: "ArrowLeft", right: "ArrowRight", up: "ArrowUp", down: "ArrowDown" }[dir] }));
		});
		await until(T, () => window.__game.handle.debug().myTurn, null, 30_000);
		await new Promise((r) => setTimeout(r, 800));
		const was = await debug(T);
		await page.reload();
		await page.waitForFunction(() => window.__game?.handle, null, { timeout: TIMEOUT });
		const R = await gameScope(page, TIMEOUT);
		await until(R, () => window.__game?.handle?.debug?.()?.phase === "resume");
		await readyToClick(page);
		await audit(page, R, "stack-up", "RESUME, after a reload", { min: 2 });
		await press(R, '[data-resume="yes"]');
		await until(R, () => window.__game.handle.debug().phase === "play" && !!window.__game.handle.debug().board);
		const now = await debug(R);
		check("stack-up · RESUME: the same board and swipes, the same turn", JSON.stringify(now.board) === JSON.stringify(was.board) && now.n === was.n && now.myTurn, { n: [now.n, was.n] });
	},

	/**
	 * The host's setup the first time, a Small field, cleared plate by plate
	 * (the solver's safe ones, as a finger's pointer events), the end and its
	 * next-game line (Large picked); PLAY AGAIN on a Large field, zoomed.
	 */
	async defuse(page) {
		const G = await solo(page, "defuse", 2);
		await until(G, () => window.__game.handle.debug().phase === "setup");
		await audit(page, G, "defuse", "set up the field", { min: 7 });
		await press(G, '.df-setup button[data-start="new"]');
		await until(G, () => {
			const d = window.__game.handle.debug();
			return d.phase === "play" && !!d.board;
		});
		await readyToClick(page);
		await audit(page, G, "defuse", "the field", { min: 1, scrolled: ".df-scroll", fit: [".df-bay, .df-mode", 2] });
		await G.evaluate(async () => {
			const R = window.defuseRules;
			for (let k = 0; k < 400; k++) {
				const d = window.__game.handle.debug();
				if (d.phase !== "play" || d.board.done) return;
				const f = R.fieldFrom(d.field);
				const open = [...d.board.open].map(Number);
				const known = [...d.board.tags].map((t, i) => Number(t) || Number(d.board.blown[i]));
				const r = R.deduce(f, open, known);
				for (const i of r.mines) known[i] = 1;
				const i = r.safe[0] ?? f.mines.findIndex((m, i) => !m && !open[i]);
				const c = document.querySelector(`.c[data-i="${i}"]`);
				const at = { pointerId: 9, pointerType: "touch", isPrimary: true, bubbles: true, cancelable: true };
				// Twice: under 44px the first tap marks the plate and the second probes it.
				for (let t = 0; t < (window.__game.handle.debug().twoTap ? 2 : 1); t++) {
					c.dispatchEvent(new PointerEvent("pointerdown", at));
					c.dispatchEvent(new PointerEvent("pointerup", at));
				}
				await new Promise((r) => setTimeout(r, 20));
			}
		});
		await until(G, () => window.__game.handle.debug().phase === "over", null, 60_000);
		await page.locator(".managed-over").first().waitFor({ timeout: TIMEOUT });
		await audit(page, G, "defuse", "cleared", { min: 0, under: ".df-bay, .df-tools", scrolled: ".df-scroll" });
		await nextGameLine(page, G, "defuse", { line: ".df-next", change: ".df-next-change", picks: ".df-next .df-opt", says: "Next game: Small · new field · +15 s", min: 8, pick: '.df-next button[data-size="large"]', after: "Next game: Large", scrolled: ".df-scroll" });
		await page.locator(".managed-over button", { hasText: "PLAY AGAIN" }).first().click({ timeout: TIMEOUT });
		await until(G, () => {
			const d = window.__game.handle.debug();
			return d.match === 2 && d.phase === "play" && d.size === "large" && !!d.board;
		});
		await readyToClick(page);
		await audit(page, G, "defuse", "a Large field, zoomed in", { min: 3, scrolled: ".df-scroll", fit: [".df-bay, .df-mode, .df-zoom", 3] });
	},

	/**
	 * The host's setup the first time, the board on your turn, played to the
	 * end with a memory of every face shown (cards pressed in the frame), the
	 * end with the board stepped aside or readable above the tucked card, and
	 * its next-game line.
	 */
	async pairs(page) {
		const G = await solo(page, "pairs", 2);
		await until(G, () => window.__game.handle.debug().phase === "setup");
		await audit(page, G, "pairs", "set up the game", { min: 7 });
		await press(G, ".pa-go button");
		await until(G, () => {
			const d = window.__game.handle.debug();
			return d.phase === "play" && d.turn === d.you && !d.missOnShow;
		}, null, 60_000);
		await readyToClick(page);
		// The cards still face down: a pair a bot matched before your turn has left the board.
		const down = await G.evaluate(() => window.__game.handle.debug().cards.filter((c) => !c).length);
		await audit(page, G, "pairs", "the board on your turn", { min: down, fit: [".pa-board", 1] });
		await G.evaluate(async () => {
			const seen = new Map();
			const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
			for (const end = Date.now() + 240_000; Date.now() < end; await sleep(120)) {
				const d = window.__game.handle.debug();
				if (d.phase === "over") return;
				d.cards.forEach((c, i) => c && seen.set(i, c.v));
				if (d.miss) d.miss.cards.forEach((i, k) => seen.set(i, d.miss.values[k]));
				if (d.phase !== "play" || d.turn !== d.you || d.missOnShow) continue;
				const free = d.cards.map((c, i) => (c ? -1 : i)).filter((i) => i >= 0 && i !== d.up);
				let i;
				if (d.up != null) i = free.find((k) => seen.get(k) === d.cards[d.up].v) ?? free.find((k) => !seen.has(k)) ?? free[0];
				else {
					for (const a of free) for (const b of free) if (i == null && a !== b && seen.has(a) && seen.get(a) === seen.get(b)) i = a;
					i ??= free.find((k) => !seen.has(k)) ?? free[0];
				}
				document.querySelector(`.pa-card[data-i="${i}"]`).click();
				await sleep(350);
			}
		});
		await until(G, () => window.__game.handle.debug().phase === "over", null, 60_000);
		await page.locator(".managed-over").first().waitFor({ timeout: TIMEOUT });
		await audit(page, G, "pairs", "the end", { min: 0, under: ".pa-board" });
		await nextGameLine(page, G, "pairs", { line: ".pa-next", change: ".pa-next-change", picks: ".pa-next .pa-opt", says: "Next game: 4×4 · animals", min: 7, pick: '.pa-next button[data-value="6x6"]', after: "Next game: 6×6 · animals" });
	},

	/**
	 * The host's setup the first time, the deal, cleared pair by pair (the
	 * bots' own plan, as a finger's pointer events), the end and its
	 * next-game line; PLAY AGAIN straight in.
	 */
	async "tile-trail"(page) {
		const G = await solo(page, "tile-trail", 2);
		await until(G, () => window.__game.handle.debug().phase === "setup");
		await audit(page, G, "tile-trail", "set up the deal", { min: 6 });
		await press(G, '.tt-setup button[data-start="new"]');
		await until(G, () => {
			const d = window.__game.handle.debug();
			return d.phase === "play" && !!d.board;
		});
		await readyToClick(page);
		await audit(page, G, "tile-trail", "the deal", { min: 2, fit: [".tt-board, .tt-shuffle", 2] });
		await G.evaluate(async () => {
			const R = window.tileTrailRules;
			const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
			const tap = (i) => {
				const c = document.querySelector(`.tt-board .tl[data-i="${i}"]`);
				const at = { pointerId: 9, pointerType: "touch", isPrimary: true, bubbles: true, cancelable: true, clientX: 0, clientY: 0 };
				c.dispatchEvent(new PointerEvent("pointerdown", at));
				c.dispatchEvent(new PointerEvent("pointerup", at));
			};
			for (let k = 0; k < 400; k++) {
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
		await until(G, () => window.__game.handle.debug().phase === "over", null, 120_000);
		await page.locator(".managed-over").first().waitFor({ timeout: TIMEOUT });
		await audit(page, G, "tile-trail", "cleared", { min: 0, under: ".tt-bay" });
		await nextGameLine(page, G, "tile-trail", { line: ".tt-next", change: ".tt-next-change", picks: ".tt-next .tt-opt", says: "Next game: Pond · new deal · 3 shuffles", min: 6, pick: '.tt-next button[data-shuffles="99"]', after: "Next game: Pond · new deal · any shuffles" });
		await page.locator(".managed-over button", { hasText: "PLAY AGAIN" }).first().click({ timeout: TIMEOUT });
		await until(G, () => {
			const d = window.__game.handle.debug();
			return d.match === 2 && d.phase === "play" && !!d.board;
		});
		check("tile-trail · PLAY AGAIN: straight in, on the next game's choices", (await debug(G)).shuffles === 99, { shuffles: (await debug(G)).shuffles });
	},

	/**
	 * The host's setup the first time (the default preset, 1–25 · Take turns,
	 * target one line to keep it short), the empty card to write on by taps,
	 * FILL REST and READY, the call screen (every call listed, WINNERS), played
	 * through by taps (a number of ours called on our turn, called numbers
	 * struck, BINGO at the target), the end and its next-game line; PLAY AGAIN
	 * straight in.
	 */
	async "bingo-night"(page) {
		const G = await solo(page, "bingo-night", 3);
		await until(G, () => window.__game.handle.debug().phase === "setup");
		await audit(page, G, "bingo-night", "set up the game", { min: 10 });
		check("bingo-night · the default game is 1–25 · Take turns", (await debug(G)).preset === "turns");
		await press(G, '.bn-setup button[data-target="1"]');
		await until(G, () => window.__game.handle.debug().choices.turns.target === 1);
		await press(G, ".bn-deal");
		await until(G, () => !!document.querySelector(".tn-cell.empty"));
		await readyToClick(page);
		// Write 1, 2, 3 by taps, then the rest by FILL REST, then READY.
		for (let k = 1; k <= 3; k++) {
			await press(G, `.tn-cell.empty`);
			await until(G, (k) => window.__game.handle.debug().card.filter(Boolean).length === k, k);
		}
		await audit(page, G, "bingo-night", "arranging the card", { min: 26, fit: [".tn-cell", 25] });
		await G.evaluate(() => [...document.querySelectorAll(".tn-tools button")].find((b) => b.textContent.includes("FILL REST")).click());
		await until(G, () => window.__game.handle.debug().card.every(Boolean));
		await press(G, ".tn-bingo");
		await until(G, () => window.__game.handle.debug().phase === "call");
		await until(G, () => window.__game.handle.debug().called.length > 0);
		await audit(page, G, "bingo-night", "the call screen", { min: 26, fit: [".tn-cell", 25] });
		await G.evaluate(async () => {
			const T = window.bingoNightTurns;
			const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
			for (const end = Date.now() + 240_000; Date.now() < end; await sleep(150)) {
				const d = window.__game.handle.debug();
				if (d.phase !== "call") return;
				const cells = [...document.querySelectorAll(".tn-cell")];
				const struck = d.turns.strikes;
				const i = d.card.findIndex((n, k) => struck[k] !== "1" && d.called.includes(n));
				if (i >= 0) {
					cells[i].click();
					continue;
				}
				const mine = cells.find((c) => c.classList.contains("can"));
				if (mine) {
					mine.click();
					continue;
				}
				const lines = T.struckLines(d.card, (k) => struck[k] === "1");
				const goal = d.choices.turns.target;
				if (lines >= goal && !d.turns.buttonOff) document.querySelector(".tn-bingo").click();
			}
		});
		await until(G, () => window.__game.handle.debug().phase === "over", null, 60_000);
		await page.locator(".managed-over").first().waitFor({ timeout: TIMEOUT });
		await audit(page, G, "bingo-night", "the end", { min: 0, under: ".tn-bay, .tn-go, .tn-head" });
		await nextGameLine(page, G, "bingo-night", { line: ".bn-next", change: ".bn-next-change", picks: ".bn-next .bn-opt", says: "Next game: 1–25 · First line", min: 10, pick: '.bn-next button[data-target="3"]', after: "Next game: 1–25 · 3 lines" });
		await page.locator(".managed-over button", { hasText: "PLAY AGAIN" }).first().click({ timeout: TIMEOUT });
		await until(G, () => {
			const d = window.__game.handle.debug();
			return d.match === 2 && d.phase === "arrange" && !!d.card;
		});
		check("bingo-night · PLAY AGAIN: straight in, on the next game's choices", (await debug(G)).choices.turns.target === 3, { choices: (await debug(G)).choices });
	},

	/**
	 * The host's setup the first time, a 10×10 sheet (two taps under 44px),
	 * filled run by run (the picture's own, as a finger's pointer events), the
	 * end and its next-game line; PLAY AGAIN straight in on a 15×15, panned.
	 */
	async "pixel-logic"(page) {
		const G = await solo(page, "pixel-logic", 2);
		await until(G, () => window.__game.handle.debug().phase === "setup");
		await audit(page, G, "pixel-logic", "set up the puzzle", { min: 7 });
		await press(G, '.pl-setup button[data-size="10"]');
		await until(G, () => window.__game.handle.debug().size === 10);
		await press(G, '.pl-setup button[data-start="new"]');
		await until(G, () => {
			const d = window.__game.handle.debug();
			return d.phase === "play" && !!d.board;
		});
		await readyToClick(page);
		await audit(page, G, "pixel-logic", "the sheet", { min: 60, scrolled: ".pl-scroll" });
		await G.evaluate(async () => {
			const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
			const at = { pointerId: 9, pointerType: "touch", isPrimary: true, bubbles: true, cancelable: true };
			for (let k = 0; k < 400; k++) {
				const d = window.__game.handle.debug();
				if (d.phase !== "play" || d.board.done) return;
				if (d.board.lockedMs) {
					await sleep(250);
					continue;
				}
				const { n, pic, given } = d.puzzle;
				const i = [...pic].findIndex((v, j) => v === "1" && d.board.marks[j] !== "1" && given?.[j] !== "1");
				if (i < 0) return;
				const b = document.querySelector(`.pl-cell[data-i="${i}"]`).getBoundingClientRect();
				const where = { ...at, clientX: b.left + b.width / 2, clientY: b.top + b.height / 2 };
				// Twice where the cells take two taps: the first marks the cell, the second fills it.
				for (let t = 0; t < (d.twoTap ? 2 : 1); t++) {
					document.querySelector(`.pl-cell[data-i="${i}"]`).dispatchEvent(new PointerEvent("pointerdown", where));
					document.querySelector(".pl-scroll").dispatchEvent(new PointerEvent("pointerup", where));
				}
				await sleep(20);
				if (n > 10) document.querySelector(`.pl-cell[data-i="${i}"]`).scrollIntoView({ block: "center", inline: "center" });
			}
		});
		await until(G, () => window.__game.handle.debug().board?.done, null, 60_000);
		await until(G, () => window.__game.handle.debug().phase === "over", null, 120_000);
		await page.locator(".managed-over").first().waitFor({ timeout: TIMEOUT });
		await audit(page, G, "pixel-logic", "solved", { min: 0, under: ".pl-bay, .pl-tools", scrolled: ".pl-scroll" });
		await nextGameLine(page, G, "pixel-logic", { line: ".pl-next", change: ".pl-next-change", picks: ".pl-next .pl-opt", says: "Next game: 10×10 · new puzzle", min: 7, pick: '.pl-next button[data-size="15"]', after: "Next game: 15×15", scrolled: ".pl-scroll" });
		await page.locator(".managed-over button", { hasText: "PLAY AGAIN" }).first().click({ timeout: TIMEOUT });
		await until(G, () => {
			const d = window.__game.handle.debug();
			return d.match === 2 && d.phase === "play" && d.size === 15 && !!d.board;
		});
		await readyToClick(page);
		await audit(page, G, "pixel-logic", "a 15×15 sheet, panned", { min: 3, scrolled: ".pl-scroll" });
	},

	/**
	 * The host's setup the first time, the board and its keyboard, guesses
	 * typed on the keys (the host's own word, read in the frame, on the
	 * third), the end and its next-game line; PLAY AGAIN straight in.
	 */
	async "five-letters"(page) {
		const G = await solo(page, "five-letters", 2);
		await until(G, () => window.__game.handle.debug().phase === "setup");
		await audit(page, G, "five-letters", "set up the game", { min: 7 });
		await press(G, '.fl-setup button[data-start="new"]');
		await until(G, () => window.__game.handle.debug().phase === "play");
		await readyToClick(page);
		await audit(page, G, "five-letters", "the board and its keys", { min: 28, fit: [".fl-board, .fl-keys", 2] });
		await G.evaluate(async () => {
			const R = window.fiveLettersRules;
			const word = R.ANSWERS[rules.snapshot().answer];
			const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
			const type = async (w) => {
				for (const k of [...w, "enter"]) document.querySelector(`.fl-k[data-key="${k}"]`).click();
				for (let t = 0; t < 100; t++) {
					const d = window.__game.handle.debug();
					if (!d.sent && d.turning < 0) return;
					await sleep(80);
				}
			};
			const wrong = R.ALLOWED_LIST.filter((g) => g !== word && R.marksOf(g, word).includes("2") && R.marksOf(g, word).includes("1"));
			await type(wrong[0]);
			await type(wrong[1] ?? wrong[0]);
			await type(word);
		});
		await until(G, () => window.__game.handle.debug().done);
		await until(G, () => window.__game.handle.debug().phase === "over", null, 120_000);
		await page.locator(".managed-over").first().waitFor({ timeout: TIMEOUT });
		await audit(page, G, "five-letters", "the end", { min: 0, under: ".fl-board, .fl-keys" });
		await nextGameLine(page, G, "five-letters", { line: ".fl-next", change: ".fl-next-change", picks: ".fl-next .fl-opt", says: "Next game: a new word · any word", min: 7, pick: '.fl-next button[data-strict="true"]', after: "Next game: a new word · use your hints" });
		await page.locator(".managed-over button", { hasText: "PLAY AGAIN" }).first().click({ timeout: TIMEOUT });
		await until(G, () => {
			const d = window.__game.handle.debug();
			return d.match === 2 && d.phase === "play";
		});
		check("five-letters · PLAY AGAIN: straight in, on the next game's choices", (await debug(G)).strict === true, { strict: (await debug(G)).strict });
	},

	/** The mode pick, the round (canvas), the end. */
	async "bubble-rush"(page) {
		const G = await solo(page, "bubble-rush", 2);
		await until(G, () => window.__game.handle.debug().phase === "setup");
		await audit(page, G, "bubble-rush", "picking a mode", { min: 2 });
		await G.locator('.br-setup button[data-mode="ffa"]').click();
		await until(G, () => window.__game.handle.debug().mode === "ffa");
		await audit(page, G, "bubble-rush", "a mode picked", { min: 3 });
		await G.locator(".br-setup .br-start").click();
		await until(G, () => window.__game.handle.debug().phase !== "setup");
		if ((await debug(G)).phase === "count") await audit(page, G, "bubble-rush", "the countdown", { min: 0, canvas: true });
		await until(G, () => window.__game.handle.debug().phase === "play");
		await audit(page, G, "bubble-rush", "popping", { min: 0, canvas: true }); // the field is the target: a canvas
		await until(G, () => window.__game.handle.debug().phase === "over", null, 90_000);
		await audit(page, G, "bubble-rush", "the round over", { min: 0, canvas: true });
	},

	/** Your turn on an empty board; a game under way, zoomed in and out (a ghost waiting for its second tap); the end. */
	async "five-in-a-row"(page) {
		const G = await solo(page, "five-in-a-row", 2);
		const view = () => debug(G);
		/** A tap on cell (x, y) of the board, as a finger's pointer events at its spot. */
		const tap = (x, y) =>
			G.evaluate(([x, y]) => {
				const d = window.__game.handle.debug();
				const c = document.querySelector(".fr-board canvas");
				const r = c.getBoundingClientRect();
				const at = { clientX: r.left + d.box.w / 2 + (x - d.cam.x) * d.cam.z, clientY: r.top + d.box.h / 2 + (y - d.cam.y) * d.cam.z, pointerId: 7, pointerType: "touch", isPrimary: true, bubbles: true };
				c.dispatchEvent(new PointerEvent("pointerdown", at));
				c.dispatchEvent(new PointerEvent("pointerup", at));
			}, [x, y]);
		/** The legal cell nearest the middle of the view: a careless player's move. */
		const careless = (d) => d.legal.reduce((a, b) => (Math.hypot(b[0] - d.cam.x, b[1] - d.cam.y) < Math.hypot(a[0] - d.cam.x, a[1] - d.cam.y) ? b : a));
		await until(G, () => window.__game.handle.debug().myTurn);
		await audit(page, G, "five-in-a-row", "your turn", { min: 3, fit: [".fr-board, .fr-tools button", 4] });
		let zoomed = false;
		const end = Date.now() + 180_000;
		for (let d = await view(); d.winner === null && Date.now() < end; d = await view()) {
			if (!d.myTurn) {
				await sleep(150);
				continue;
			}
			if (!zoomed && d.marks.length >= 4) {
				zoomed = true;
				await audit(page, G, "five-in-a-row", "a game under way", { min: 3, fit: [".fr-board, .fr-tools button", 4] });
				// Zoomed far out a first tap only shows the mark; the second places it.
				for (let i = 0; i < 3; i++) await G.locator(".fr-tools button").first().click();
				const z = await view();
				const [x, y] = careless(z);
				await tap(x, y);
				await until(G, () => !!window.__game.handle.debug().pending);
				const ghost = await view();
				check("five-in-a-row · zoomed out (cells under 32px), a first tap leaves a ghost and places nothing", ghost.cam.z < 32 && ghost.marks.length === z.marks.length && ghost.pending?.join() === `${x},${y}`, { z: ghost.cam.z, pending: ghost.pending });
				await audit(page, G, "five-in-a-row", "zoomed out, a ghost waiting", { min: 3 });
				await tap(x, y);
				await until(G, (n) => window.__game.handle.debug().marks.length > n, z.marks.length);
				for (let i = 0; i < 3; i++) await G.locator(".fr-tools button").nth(1).click();
				continue;
			}
			const [x, y] = careless(d);
			await tap(x, y);
			await until(G, (n) => window.__game.handle.debug().marks.length > n || window.__game.handle.debug().winner !== null, d.marks.length);
		}
		const last = await view();
		check("five-in-a-row reached its end", last.winner !== null, { winner: last.winner, marks: last.marks.length });
		await audit(page, G, "five-in-a-row", "the end", { min: 3 });
	},

	/** Your roll, a move playing, the end. */
	async "snakes-and-ladders"(page) {
		const G = await solo(page, "snakes-and-ladders", 2);
		const fit = [".sl-status, .sl-players, .sl-board, .sl-die", 4];
		await until(G, () => {
			const d = window.__game.handle.debug();
			return d.myTurn && !d.busy;
		});
		await audit(page, G, "snakes-and-ladders", "your roll", { min: 1, canvas: true, fit });
		await G.evaluate(() => document.querySelector(".sl-die").click());
		await until(G, () => window.__game.handle.debug().busy);
		await audit(page, G, "snakes-and-ladders", "a move playing", { min: 0, canvas: true, fit });
		const end = Date.now() + 300_000;
		for (let d = await debug(G); !d.over && Date.now() < end; d = await debug(G)) {
			if (d.myTurn && !d.tumbling) await G.evaluate(() => document.querySelector(".sl-die:not(:disabled)")?.click());
			await sleep(250);
		}
		const last = await debug(G);
		check("snakes-and-ladders reached its end", last.over, { home: last.home, rolls: last.rolls });
		await until(G, () => !window.__game.handle.debug().busy);
		await audit(page, G, "snakes-and-ladders", "the end", { min: 0, canvas: true, fit });
	},

	/**
	 * A card's tap goes straight into play on the 4-player board: your roll,
	 * a move playing, a choice of tokens (its rings), played to the end. Then
	 * CHANGE PLAYERS to four, which brings the setup (both boards), and on the
	 * 6-player board your roll and players sharing a star — stacks among them
	 * and pushed-apart rings — then the same on the 4-player board.
	 */
	async ludo(page) {
		let G = await solo(page, "ludo", 2);
		const fit = [".lu-status, .lu-players, .lu-board, .lu-bar", 4];
		/** Roll and pick (the first ring) as a thumb would, until `done(debug)`. */
		const drive = async (done, ms) => {
			const end = Date.now() + ms;
			for (let d = await debug(G); !done(d) && Date.now() < end; d = await debug(G)) {
				if (d.myTurn && d.stage === "roll" && !d.tumbling && !d.busy) await G.evaluate(() => document.querySelector(".lu-die:not(:disabled)")?.click());
				else if (d.targets.length && !d.picking) await G.evaluate(() => document.querySelector(".lu-pick")?.click());
				await sleep(150);
			}
			return debug(G);
		};
		const choice = (d) => d.myTurn && d.stage === "move" && !d.busy && d.targets.length >= 2;
		await until(G, () => window.__game.handle.debug().phase);
		let d = await debug(G);
		check("ludo · a card's tap on a fresh phone: straight into play, the 4-player board, no setup", d.phase === "play" && d.board === 4 && d.mode === "ffa", { phase: d.phase, board: d.board });
		await drive((d) => d.myTurn && d.stage === "roll" && !d.busy, 60_000);
		await audit(page, G, "ludo", "your roll, 4-player board", { min: 1, canvas: true, fit });
		await G.evaluate(() => document.querySelector(".lu-die").click());
		await until(G, () => window.__game.handle.debug().busy);
		await audit(page, G, "ludo", "a move playing", { min: 0, canvas: true, fit });
		d = await drive(choice, 180_000);
		check("ludo · a choice of tokens came up on the 4-player board", choice(d), { targets: d.targets, tokens: d.tokens });
		if (choice(d)) await audit(page, G, "ludo", "a choice of tokens, 4-player board", { min: 2, canvas: true, fit });
		// The rest of the game without the animations (bots wait for none).
		await page.emulateMedia({ reducedMotion: "reduce" });
		d = await drive((d) => d.over, 300_000);
		check("ludo reached its end", d.over, { done: d.done, tokens: d.tokens });
		await until(G, () => !window.__game.handle.debug().busy);
		await audit(page, G, "ludo", "the end", { min: 0, canvas: true, fit });
		// SEE THE BOARD: the game's end screen, "Next game: … · CHANGE" (Lokesh, 2026-11-23).
		await page.locator(".managed-over button", { hasText: "SEE THE BOARD" }).first().click({ timeout: TIMEOUT });
		await until(G, () => !!document.querySelector(".lu-next:not([hidden]) .lu-next-change"));
		const line = () => G.evaluate(() => document.querySelector(".lu-next").textContent);
		check("ludo · the end: the next game is this one (4-player board, free-for-all), with CHANGE", (await line()).startsWith("Next game: 4-player board, free-for-all"), await line());
		await audit(page, G, "ludo", "the end, the next game line", { min: 1, canvas: true });
		await G.locator(".lu-next-change").click();
		await until(G, () => !!document.querySelector(".lu-next button[data-board]"));
		// Two players: both boards, free-for-all only (teams need every seat), and DONE —
		// all above the shell's end card, tucked to the bottom (a thumb reaches them).
		const aboveCard = async () => {
			const card = await page.locator(".managed-over > div").first().boundingBox();
			const frame = await page.locator("iframe.game-frame, iframe").first().boundingBox();
			const bottom = await G.evaluate(() => Math.max(...[...document.querySelectorAll(".lu-next button")].map((b) => b.getBoundingClientRect().bottom)));
			return card && frame && frame.y + bottom <= card.y ? null : { cardTop: card?.y, controlsBottom: frame && frame.y + bottom };
		};
		await audit(page, G, "ludo", "choosing the next game", { min: 4, extra: aboveCard });
		check("ludo · the next game's teams are not on offer to two", await G.locator('.lu-next button[data-mode="pairs"]').isDisabled());
		await G.locator('.lu-next button[data-board="6"]').click();
		await G.locator(".lu-next-change").click();
		await until(G, () => !document.querySelector(".lu-next button[data-board]"));
		check("ludo · CHANGE, the 6-player board, DONE: the line says so", (await line()).startsWith("Next game: 6-player board, free-for-all"), await line());
		// CHANGE PLAYERS: four at the table, a different table, so the setup.
		await page.locator(".managed-over .managed-seats").first().click({ timeout: TIMEOUT });
		await page.locator(".quick-table .quick-go button").waitFor({ timeout: TIMEOUT });
		for (let k = 0; k < 10 && Number(await page.locator(".quick-table .quick-n").textContent()) !== 4; k++) {
			await page.locator('.quick-table [data-qt="plus"]').click();
			await sleep(150);
		}
		await page.locator(".quick-table .quick-go button").click();
		await page.waitForFunction(() => window.__game?.handle, null, { timeout: TIMEOUT });
		G = await gameScope(page, TIMEOUT);
		await until(G, () => window.__game.handle.debug().seats?.length === 4);
		await readyToClick(page);
		await page.emulateMedia({ reducedMotion: null });
		d = await debug(G);
		check("ludo · CHANGE PLAYERS to four: the setup, the board picked for next game still picked", d.phase === "setup" && d.board === 6, { phase: d.phase, board: d.board });
		// Four players on the 4-player board: both boards, free-for-all and 2 v 2, START.
		await G.locator('.lu-setup button[data-board="4"]').click();
		await until(G, () => window.__game.handle.debug().board === 4);
		await audit(page, G, "ludo", "setting up", { min: 5 });
		await G.locator('.lu-setup button[data-board="6"]').click();
		await until(G, () => window.__game.handle.debug().board === 6);
		await audit(page, G, "ludo", "setting up, 6-player board", { min: 4 });
		await G.locator(".lu-start").click();
		await until(G, () => window.__game.handle.debug().phase === "play");
		await drive((d) => d.myTurn && d.stage === "roll" && !d.busy, 60_000);
		await audit(page, G, "ludo", "your roll, 6-player board", { min: 1, canvas: true, fit });
		await page.emulateMedia({ reducedMotion: "reduce" });
		for (const board of [6, 4]) await ludoSharedStar(page, G, board, fit);
		// Six on one star: a fresh phone, six at the table, straight in on the 6-player board.
		const six = await phone();
		const P6 = watch(await six.newPage());
		try {
			const G6 = await solo(P6, "ludo", 6);
			await until(G6, () => window.__game.handle.debug().phase === "play" && window.__game.handle.debug().seats.length === 6);
			await P6.emulateMedia({ reducedMotion: "reduce" });
			await ludoSharedStar(P6, G6, 6, fit, "six players");
		} finally {
			await six.close();
		}
	},

	/** Two phones and bots (friends' first game): the rules; one with bots: straight in on the rules kept on the phone, your bid, the trump pick, asking for the trump, your turn, the end, the next game's rules. */
	async "twenty-nine"(page) {
		await friendsSetup(page, "twenty-nine", { host: ".tn-opt, .tn-goal, .tn-btn.go", min: 5 });
		// The rules a one-tap start uses: kept on the phone (one hand to win, to keep this short).
		await keepOnPhone(page, "twenty-nine", { house: { pair: true, goal: 1 } });
		const G = await solo(page, "twenty-nine", 4);
		await until(G, () => window.__game.handle.debug().phase != null && window.__game.handle.debug().phase !== "setup");
		const first = await debug(G);
		check("twenty-nine · one person with bots: no setup, straight into the bidding, on the rules kept on the phone", first.phase === "bid" && first.house.goal === 1, { phase: first.phase, house: first.house });
		const seen = new Set();
		const fit = [".tn-status, .tn-table, .tn-hand", 3];
		const end = Date.now() + 240_000;
		for (let d = await debug(G); d.phase !== "over" && Date.now() < end; d = await debug(G)) {
			if (d.phase === "hand-over") {
				await press(G, ".tn-bar .tn-btn");
				await sleep(300);
				continue;
			}
			if (!d.myTurn) {
				await sleep(150);
				continue;
			}
			const step = d.phase === "play" && d.canReveal ? "asking for the trump" : d.phase === "bid" ? "your bid" : d.phase === "trump" ? "the trump pick" : "your turn";
			if (!seen.has(step)) {
				seen.add(step);
				await audit(page, G, "twenty-nine", step, { min: step === "your bid" ? 2 : 1, fit });
			}
			if (d.phase === "bid") await press(G, d.mustBid || !seen.has("bid once") ? ".tn-bids .tn-btn" : ".tn-bids .tn-btn:last-child");
			else if (d.phase === "trump") await press(G, ".tn-card:not(:disabled)");
			else if (d.canReveal) await press(G, ".tn-bar .tn-btn");
			else await press(G, `.tn-card[data-card="${d.legal[0]}"]`);
			seen.add("bid once");
			await until(G, (n) => window.__game.handle.debug().log.at(-1)?.n !== n, d.log.at(-1)?.n).catch(() => {});
		}
		const last = await debug(G);
		check("twenty-nine reached its end", last.phase === "over", { score: last.score });
		check("twenty-nine: bid, played and saw your own turn", seen.has("your bid") && seen.has("your turn"), [...seen]);
		await audit(page, G, "twenty-nine", "the end", { min: 0 });
		await nextGameLine(page, G, "twenty-nine", { line: ".tn-next", change: ".tn-next-change", picks: ".tn-next .tn-goal", says: "Next game: first to 1 hand, pair rule on", min: 5, pick: '.tn-next .tn-goal[data-goal="3"]', after: "Next game: first to 3 hands, pair rule on" });
	},

	/** Two phones (friends' first game): the options. Every phone, with bots: a clue-giver's screen, the guesser's nine, the answer, the next game's options. One phone: look away, the picture, the tally. */
	async "guess-what"(page) {
		await friendsSetup(page, "guess-what", { host: ".gw-opt, .gw-btn.go", min: 13 });
		await keepOnPhone(page, "guess-what", { opts: { cats: ["animals", "food", "things", "play", "travel", "nature"], secs: 30, turns: 1 } });
		let G = await solo(page, "guess-what", 3);
		await until(G, () => window.__game.handle.debug().phase != null && window.__game.handle.debug().phase !== "setup");
		const first = await debug(G);
		check("guess-what · one person with bots: no setup, straight into the first round, on the options kept on the phone", first.phase === "ready" && first.opts.secs === 30 && first.opts.turns === 1, { phase: first.phase, opts: first.opts });
		const seen = new Set();
		const end = Date.now() + 240_000;
		for (let d = await debug(G); d.phase !== "over" && Date.now() < end; d = await debug(G)) {
			const step = d.phase === "guess" ? (d.iGuess ? "guessing: the nine" : "giving clues") : d.phase === "reveal" ? "the answer" : null;
			if (step && !seen.has(step)) {
				seen.add(step);
				await audit(page, G, "guess-what", step, { min: step === "the answer" ? 0 : 2 });
			}
			// Read and act in one step in the frame: `d` is from before the
			// audit, and the round can end (a bot's right guess, the clock)
			// between a read and a tap — a pick or SEND on a screen gone
			// (CI, 2026-12-10). Up to card-games 683b636 a typed clue never
			// landed (a <form> in the sandbox; card-games #15), so it was
			// sent again on every pass, each one such a race.
			await G.evaluate(() => {
				const d = window.__game.handle.debug();
				if (d.phase !== "guess") return;
				if (d.iGuess && d.clues.length) {
					const k = d.choices.findIndex((_, i) => !d.struck.includes(i));
					document.querySelector(`.gw-tile[data-pick="${k}"]`).click();
				} else if (!d.iGuess && !d.clues.some((c) => c.by === d.you)) {
					const input = document.querySelector(".gw-say input");
					input.value = "look closely";
					input.dispatchEvent(new Event("input", { bubbles: true }));
					document.querySelector(".gw-say button").click();
				}
			});
			await sleep(400);
		}
		check("guess-what (every phone) reached its end", (await debug(G)).phase === "over");
		check("guess-what: gave clues, guessed and saw the answer", seen.size === 3, [...seen]);
		await nextGameLine(page, G, "guess-what", { line: ".gw-next", change: ".gw-next-change", picks: ".gw-next button[data-cat]", says: "Next game: every category · 30 s · 1 turn each", min: 11, pick: '.gw-next button[data-cat="food"]', after: "Next game: Animals, Things" });
		// One phone: two people at this phone with the host, straight to the first turn.
		G = await solo(page, "guess-what", 3, [1, 2]);
		await until(G, () => window.__game.handle.debug().mode === "one");
		const one = new Set();
		for (let d = await debug(G); d.phase !== "over" && Date.now() < end + 200_000; d = await debug(G)) {
			const step = { ready: "one phone: look away", talk: "one phone: the picture", tally: "one phone: the tally" }[d.phase];
			if (step && !one.has(step)) {
				one.add(step);
				await audit(page, G, "guess-what", step, { min: 1 });
			}
			// As above: the talk and the tally run out on their own, so the
			// screen is read again where the tap lands.
			await G.evaluate(() => ["ready", "talk", "tally"].includes(window.__game.handle.debug().phase) && document.querySelector(".gw-main .gw-btn.go").click());
			await sleep(d.phase === "talk" ? 2500 : 400);
		}
		check("guess-what (one phone) reached its end", (await debug(G)).phase === "over" && one.size === 3, [...one]);
	},

	/** Two people (no bots): drawing and guessing, the reveal, game over — both phones. */
	async "draw-guess"(host) {
		if (engineSkip(["webkit"], "draw-guess: two phones joined by invite (WebRTC between two pages)", "flaky in Playwright's WebKit on CI: every invite timed out on one run (2026-12-11) and passed on the run before")) return;
		const guest = watch(await host.context().newPage());
		await host.goto(site.url("?game=lokeshmohanty%2Fdraw-guess&fresh=1"));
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
		const both = [
			[host, H, "host"],
			[guest, U, "guest"],
		];
		// The first game opens on the host's word-set picker (START), then the
		// drawer picks one of three words (or the 12 s pass).
		const dgPast = (F) => F.evaluate(() => (document.querySelector(".dg-choice") ?? [...document.querySelectorAll(".dg-start")].find((b) => b.checkVisibility?.() ?? !!b.offsetParent))?.click());
		for (const end = Date.now() + TIMEOUT; Date.now() < end; await sleep(200)) {
			if ((await debug(H)).phase === "drawing" && (await debug(U)).phase === "drawing") break;
			await dgPast(H);
			await dgPast(U);
		}
		await until(H, () => window.__game.handle.debug().phase === "drawing");
		await until(U, () => window.__game.handle.debug().phase === "drawing");
		const drawerIsHost = (await debug(H)).drawerId === (await H.evaluate(() => window.arcade.party.self));
		for (const [pg, F, who] of both) {
			await readyToClick(pg);
			const drawer = (who === "host") === drawerIsHost;
			// The drawer's board, tools and chat all on screen, the board a real size.
			const boardH = () => F.evaluate(() => Math.round(document.getElementById("board").getBoundingClientRect().height));
			await audit(pg, F, "draw-guess", `${drawer ? "drawing" : "guessing"} (${who})`, {
				min: drawer ? 10 : 2, // the drawer's toolbar (inks, sizes, eraser, fill, undo, CLEAR); a guesser's field and SEND
				fit: ["#board, #tools, #chat-area", 3],
				extra: async () => ((await boardH()) >= 180 ? null : { boardH: await boardH() }),
			});
		}
		// Every round, the guesser guesses right; the reveal once, then on to the end.
		let revealed = false;
		const end = Date.now() + 120_000;
		while (Date.now() < end) {
			const d = await debug(H);
			if (d.phase === "gameover") break;
			if (d.phase === "reveal" && !revealed) {
				revealed = true;
				for (const [pg, F, who] of both) await audit(pg, F, "draw-guess", `the reveal (${who})`, { min: 0 }); // the word and the scoreboard: nothing to press
			}
			if (d.phase === "choosing") {
				await dgPast(H);
				await dgPast(U);
			}
			if (d.phase === "drawing") {
				const self = await H.evaluate(() => window.arcade.party.self);
				const [pg, F] = d.drawerId === self ? [guest, U] : [host, H];
				await pg.bringToFront();
				// The round may end between the look and the tap (the right guess
				// just went in): then the field is disabled, and the next look sees it.
				const input = F.locator("#chat-input");
				if (await input.isEnabled()) {
					await input.fill(d.word, { timeout: 2000 }).catch(() => {});
					await F.locator("#chat-send").click({ timeout: 2000 }).catch(() => {});
				}
			}
			await sleep(300);
		}
		await settled(() => debug(U), (d) => d.phase === "gameover");
		for (const [pg, F, who] of both) {
			await readyToClick(pg);
			// The scores' overlay over the board; the guest's HOST A NEW GAME on it.
			await audit(pg, F, "draw-guess", `game over (${who})`, { min: who === "guest" ? 1 : 0, under: "#tools, #chat-area" });
		}
		await guest.close();
	},
};

/**
 * phoneFloors itself, on pages made to trip it: each case is a way the
 * measure once let something through (review of 2026-11-20).
 */
async function floorsItself() {
	console.log("\ntaps: phoneFloors measures what a thumb meets");
	const ctx = await browser.newContext({ viewport: { width: 354, height: 696 } });
	const pg = await ctx.newPage();
	const at = async (html, opts, w = 354) => {
		await pg.setViewportSize({ width: w, height: 696 });
		await pg.setContent(`<!doctype html><body style="margin:0;padding-top:80px">${html}<p>words</p></body>`);
		return phoneFloors(pg, "body", { hit: true, band: 52, ...opts });
	};
	const names = (f) => f.taps.map((t) => `${t[0]}:${t[6]}`).join(" | ");
	let f = await at(`<div style="cursor:pointer;padding:20px"><button style="width:20px;height:20px">x</button></div>`);
	check("a small button inside a cursor:pointer block is still measured (not folded into it)", /^BUTTON:under 44px$/.test(names(f)), f);
	f = await at(`<button disabled style="cursor:pointer;padding:10px"><a href="#" style="display:inline-block;width:10px;height:10px">a</a></button>`);
	check("an enabled link inside a disabled pointer button is measured", /^A:under 44px$/.test(names(f)), f);
	f = await at(`<div style="cursor:pointer;width:60px;height:60px"><span style="cursor:pointer;display:block;width:10px;height:10px"></span></div>`);
	check("…but a pointer-only element inside another is that one's tap", !f.taps.length && f.measured.taps === 1, f);
	const overlay = `<div class="board"><button style="width:60px;height:60px">x</button></div><div style="position:fixed;inset:0"></div>`;
	f = await at(overlay);
	check("a target under an overlay falls short (covered)", /^BUTTON:covered by DIV$/.test(names(f)), f);
	f = await at(overlay, { under: ".board" });
	check("…unless the step covers it on purpose (under), and then it is counted", !f.taps.length && f.covered === 1, f);
	f = await at(`<p style="font-size:11.96px">tiny</p>`);
	const g = await phoneFloors(pg, "body");
	check("11.96px text is under 12px, in both modes", f.text.length === 1 && g.text.length === 1, { hit: f.text, plain: g.text });
	const ex = [{ sel: ".grid", tap: 28, upTo: 374, why: "narrow only" }];
	f = await at(`<div class="grid"><button style="width:30px;height:30px">x</button></div>`, { exempt: ex });
	check("an exemption holds on a window up to its width, and says so", !f.taps.length && f.allowed.length === 1, f);
	f = await at(`<div class="grid"><button style="width:30px;height:30px">x</button></div>`, { exempt: ex }, 390);
	check("…and not on a wider one", f.taps.length === 1 && !f.allowed.length, f);
	f = await at(`<div class="grid"><button style="width:50px;height:50px">x</button></div>`, { exempt: ex });
	check("…and is not listed when the element met the floor anyway", !f.taps.length && !f.allowed.length, f);
	await ctx.close();
}

// Games a web-games branch adds before the registry's pin has them: with the
// pin's build they are not in community/catalog.js, and their blocks skip
// (said, not silent) so main stays green until the pin moves.
const AWAITING_PIN = new Set(["five-in-a-row", "snakes-and-ladders", "ludo", "twenty-nine", "guess-what"]);

const only = process.argv.slice(2);
try {
	if (!only.length || only.includes("floors")) await floorsItself();
	for (const [id, run] of Object.entries(GAMES)) {
		if (only.length && !only.includes(id)) continue;
		console.log(`\ntaps: ${id}`);
		if (AWAITING_PIN.has(id) && !communityHas(`lokeshmohanty/${id}`)) {
			if (registryLists(`lokeshmohanty/${id}`)) {
				check(`lokeshmohanty/${id} is listed in the registry but missing from community/catalog.js`, false);
				continue;
			}
			console.log(`  skip lokeshmohanty/${id} is not in community/catalog.js (the registry's pin has not moved to it yet)`);
			continue;
		}
		const ctx = await phone();
		const page = watch(await ctx.newPage());
		try {
			await run(page);
		} catch (err) {
			check(`${id} played through`, false, err.message.split("\n")[0]);
		}
		await ctx.close();
	}
	if (exemptions.size) {
		console.log("\ntaps: allowed below the floors, and why");
		for (const e of exemptions) console.log(`  - ${e}`);
	}
} finally {
	await browser.close();
	site.stop();
}

console.log(failures ? `\n${failures} check(s) FAILED` : "\nall tap-target checks passed");
process.exit(failures ? 1 : 0);
