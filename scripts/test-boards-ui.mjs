// scripts/test-boards-ui.mjs — the public solo boards in a browser at
// 390x844 (docs/accounts.md "Solo boards"): Leaderboards' Daily tab with no
// horizontal overflow, readable rows, tap targets of 44 px, the player's own
// row marked even when it is past the top 20, the day / level / all-time
// controls, a signed-out reader, and a solo daily's result going from the
// page's onResult to the server — queued while the server is out of reach.
//
// The Worker is a stand-in here (page.route answers /api/boards and /api/me
// the way worker/api/boards.js does; its rules are scripts/test-boards.mjs,
// the real thing under wrangler is scripts/test-accounts.mjs): this suite is
// about the page. No wrangler needed.

import { existsSync } from "node:fs";
import { serve } from "./serve.mjs";
import { loadPlaywright } from "./playwright.mjs";

const TIMEOUT = 30_000;
let failures = 0;
const check = (label, ok, detail = "") => {
	console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${!ok && detail !== "" ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
	if (!ok) failures++;
};
const chrome = [process.env.CHROME, "/run/current-system/sw/bin/google-chrome-stable", "/run/current-system/sw/bin/chromium", "/usr/bin/google-chrome"].filter(Boolean).find(existsSync);
const pw = loadPlaywright();
const site = await serve(8741);
const browser = await pw.chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] });
const RS = "http://127.0.0.1:9";
const page = (q) => `${site.url("index.html")}?rs=${encodeURIComponent(RS)}&${q}`;

const GAMES = [
	{ id: "sudoku", score: "mistakes", unit: ["mistake", "mistakes"], variants: ["easy", "medium", "hard", "expert"] },
	{ id: "five-letters", score: "guesses", unit: ["guess", "guesses"], variants: [] },
	{ id: "pixel-logic", score: "slips", unit: ["slip", "slips"], variants: ["5", "10", "15"] },
	{ id: "tile-trail", score: "shuffled", unit: ["shuffle", "shuffles"], variants: ["pond", "lantern", "hills"] },
	{ id: "defuse", score: "hits", unit: ["hit", "hits"], variants: ["small", "medium", "large"] },
];
const ME = { id: "you", name: "You Yourself", avatar: null, provider: "test", identities: [], hidePublic: false, hideBoards: false, appearOffline: false, friendCode: "ABCD-EFGH" };
const rowsOf = (n, from = 1) => Array.from({ length: n }, (_, i) => ({ rank: from + i, id: `p${from + i}`, name: i === 3 ? "A_very_long_name_x24chars" : `Player ${from + i}`, solved: true, score: i % 3, ms: 61_000 + i * 7000 }));

/** A phone with the stand-in server: `served` is what it answers, `seen` what it was asked. */
async function phone({ signedIn, board, size = [390, 844] }) {
	const ctx = await browser.newContext({ viewport: { width: size[0], height: size[1] } });
	const p = await ctx.newPage();
	const seen = { boards: [], submits: [] };
	const down = { on: false };
	p.on("pageerror", (e) => check(`no page error (${e.message})`, false));
	await p.addInitScript((tok) => {
		if (tok) localStorage.setItem("neon.token", tok);
	}, signedIn ? "test-token" : null);
	// Avatars: one real picture, one that fails.
	const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
	await p.route("https://avatars.test/**", (r) => (r.request().url().endsWith("ok.png") ? r.fulfill({ status: 200, contentType: "image/png", body: PNG }) : r.fulfill({ status: 404, body: "no" })));
	await p.route(`${RS}/**`, async (r) => {
		const url = new URL(r.request().url());
		const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Authorization, Content-Type", "Content-Type": "application/json" };
		if (r.request().method() === "OPTIONS") return r.fulfill({ status: 204, headers });
		const send = (status, body) => r.fulfill({ status, headers, body: JSON.stringify(body) });
		if (url.pathname === "/api/boards/submit") {
			seen.submits.push({ body: JSON.parse(r.request().postData()), ok: !down.on });
			return down.on ? r.abort("connectionrefused") : send(200, { daily: true, best: true, listed: true });
		}
		if (url.pathname === "/api/boards") return send(200, { games: GAMES });
		const m = url.pathname.match(/^\/api\/boards\/([^/]+)\/(daily|best)$/);
		if (m) {
			seen.boards.push({ game: m[1], kind: m[2], ...Object.fromEntries(url.searchParams), signed: r.request().headers()["authorization"] ? true : false });
			return send(200, { game: m[1], kind: m[2], date: url.searchParams.get("date"), variant: url.searchParams.get("variant") ?? "", variants: [], ...board(m[1], m[2], url) });
		}
		if (url.pathname === "/api/me" && signedIn) return send(200, ME);
		if (url.pathname === "/api/me") return send(401, { error: "sign in first" });
		return send(200, { groups: [], friends: [], matches: [], rivals: [], invites: [], requests: [], recent: [], favs: [], shortcuts: [], games: {} });
	});
	return { ctx, p, seen, down };
}
const noSideScroll = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const height = async (loc) => (await loc.boundingBox())?.height ?? 0;

try {
	console.log("\nboards-ui: signed out, a full board");
	{
		const { ctx, p, seen } = await phone({ signedIn: false, board: () => ({ rows: rowsOf(20), total: 31, you: null, listed: null }) });
		await p.goto(page("page=leaderboards"));
		await p.locator("[data-board-rows] .board-row").first().waitFor({ timeout: TIMEOUT });
		check("with no group in the address Leaderboards opens on Daily", (await p.locator('[data-tab="daily"]').getAttribute("aria-pressed")) === "true");
		check("the first paint leaves the address alone (only a change of yours writes it)", new URL(p.url()).search.replace(/&?rs=[^&]*/, "") === "?page=leaderboards" || [...new URL(p.url()).searchParams.keys()].join() === "rs,page" || [...new URL(p.url()).searchParams.keys()].sort().join() === "page,rs", p.url());
		check("signed out, the board is read with no sign-in", seen.boards.length === 1 && seen.boards[0].signed === false && seen.boards[0].kind === "daily", seen.boards);
		check("it asks for today's board (the first level of the first game)", seen.boards[0].game === "sudoku" && seen.boards[0].variant === "easy" && /^\d{4}-\d{2}-\d{2}$/.test(seen.boards[0].date), seen.boards[0]);
		check("20 rows and the head says how many play", (await p.locator("[data-board-rows] .board-row").count()) === 20 && (await p.locator("[data-section=solo] h3").textContent()).startsWith("Sudoku · Easy · daily") && (await p.locator("[data-section=solo]").textContent()).includes("31 players"));
		check("no row of your own, and a nudge to sign in", (await p.locator(".board-row.is-you").count()) === 0 && (await p.locator("[data-board-note]").textContent()).includes("Sign in to be listed"));
		check("the page fits the phone", await noSideScroll(p));
		check("every row fits (the 25-character name wraps) and reads at 14 px or more", await p.evaluate(() => [...document.querySelectorAll(".board-row")].every((r) => r.scrollWidth <= r.clientWidth + 1 && parseFloat(getComputedStyle(r).fontSize) >= 14)));
		check("a row is a score and a time: '1:01 · 0 mistakes'", (await p.locator(".board-row").first().textContent()).includes("1:01 · 0 mistakes"));
		const tall = await p.evaluate(() => [...document.querySelectorAll(".board-row")].every((r) => r.getBoundingClientRect().height >= 44));
		check("rows are at least 44 px tall", tall);
		const targets = await p.evaluate(() => [...document.querySelectorAll(".view-leaderboards [data-tab], .view-leaderboards [data-board-kind], .view-leaderboards select")].map((e) => [e.dataset.tab ?? e.dataset.boardKind ?? e.getAttribute("aria-label"), Math.round(e.getBoundingClientRect().height), Math.round(e.getBoundingClientRect().width)]));
		check("every control (tabs, DAILY / ALL-TIME, game, day, level) is at least 44 px", targets.length >= 7 && targets.every(([, h, w]) => h >= 44 && w >= 44), targets);

		console.log("\nboards-ui: the controls");
		await p.locator("[data-board-kind=best]").click();
		await p.waitForFunction(() => document.querySelector("[data-section=solo] h3")?.textContent.includes("all-time"));
		check("ALL-TIME asks for the best board and drops the day", seen.boards.at(-1).kind === "best" && seen.boards.at(-1).date === undefined && (await p.locator("[data-board-day]").count()) === 0, seen.boards.at(-1));
		check("…and says so in the address (a link can be shared)", p.url().includes("board=best") && p.url().includes("tab=daily"), p.url());
		await p.locator("[data-board-kind=daily]").click();
		await p.locator("[data-board-day]").selectOption({ index: 1 });
		await p.waitForFunction((n) => document.querySelector("[data-section=solo] h3") && true, 0);
		await p.waitForTimeout(200);
		const week = await p.locator("[data-board-day] option").allTextContents();
		check("the day picker is today and six days before", week.length === 7 && week[0].startsWith("Today") && week[1].startsWith("Yesterday"), week);
		check("picking yesterday asks for that date", seen.boards.at(-1).date !== seen.boards[0].date && seen.boards.at(-1).kind === "daily", seen.boards.at(-1));
		await p.locator("[data-board-game]").selectOption("five-letters");
		await p.waitForFunction(() => document.querySelector("[data-section=solo] h3")?.textContent.startsWith("Guess the Word"));
		check("Guess the Word has no level picker and its board is the game's own", (await p.locator("[data-board-variant]").count()) === 0 && seen.boards.at(-1).game === "five-letters" && seen.boards.at(-1).variant === undefined, seen.boards.at(-1));
		await p.locator("[data-board-game]").selectOption("pixel-logic");
		await p.waitForFunction(() => document.querySelector("[data-section=solo] h3")?.textContent.startsWith("Pixel Logic"));
		check("Pixel Logic's levels read 5×5, 10×10, 15×15", (await p.locator("[data-board-variant] option").allTextContents()).join() === "5×5,10×10,15×15");
		check("still fits the phone", await noSideScroll(p));
		await p.locator("[data-tab=groups]").click();
		await p.waitForTimeout(200);
		check("GROUPS is the old page: signed out, a sign-in", (await p.locator("[data-section=signin]").count()) === 1 && p.url().includes("tab=groups"));
		await ctx.close();
	}

	console.log("\nboards-ui: signed in, your row past the top 20");
	{
		const you = { rank: 22, id: "you", name: "You Yourself", solved: true, score: 2, ms: 260_000 };
		const { ctx, p, seen } = await phone({ signedIn: true, board: () => ({ rows: rowsOf(20), total: 31, you, listed: true }) });
		await p.goto(page("page=leaderboards&tab=daily&game=sudoku"));
		await p.locator(".board-row.is-you").waitFor({ timeout: TIMEOUT });
		check("the board is asked for with the session", seen.boards[0].signed === true);
		const mine = p.locator(".board-row.is-you");
		check("your row is shown once, marked, with your true rank, after a gap", (await mine.count()) === 1 && (await mine.textContent()).startsWith("22You Yourself (you)") && (await p.locator(".board-gap").count()) === 1, await mine.textContent());
		const box = await mine.boundingBox();
		check("it is the last thing in the list, below the 20th row", box.y > (await p.locator("[data-board-rows] .board-row").last().boundingBox()).y);
		check("…and is in colour, not as the others", await p.evaluate(() => getComputedStyle(document.querySelector(".board-row.is-you .grow")).fontWeight >= 600 || getComputedStyle(document.querySelector(".board-row.is-you .grow")).fontWeight === "bold"));
		await mine.scrollIntoViewIfNeeded();
		check("it can be scrolled to and is 44 px tall", (await height(mine)) >= 44 && (await mine.isVisible()));
		check("the page fits the phone", await noSideScroll(p));
		check("the note counts your first attempt", (await p.locator("[data-board-note]").textContent()).includes("first attempt"));
		await ctx.close();
	}
	{
		const inside = { rank: 3, id: "you", name: "You Yourself", solved: true, score: 0, ms: 75_000 };
		const { ctx, p } = await phone({ signedIn: true, board: () => ({ rows: rowsOf(20).map((r) => (r.rank === 3 ? inside : r)), total: 20, you: inside, listed: true }) });
		await p.goto(page("page=leaderboards&tab=daily"));
		await p.locator(".board-row").first().waitFor({ timeout: TIMEOUT });
		await p.waitForFunction(() => NeonArcade.account?.me?.id === "you", null, { timeout: TIMEOUT });
		await p.locator("[data-board-kind=best]").click();
		await p.locator("[data-board-kind=daily]").click();
		await p.locator(".board-row.is-you").waitFor({ timeout: TIMEOUT });
		check("inside the top 20 your row is marked in the list, once, with no gap", (await p.locator(".board-row.is-you").count()) === 1 && (await p.locator(".board-gap").count()) === 0 && (await p.locator(".board-row.is-you .board-rank").textContent()) === "3");
		await ctx.close();
	}
	{
		const { ctx, p } = await phone({ signedIn: true, board: () => ({ rows: rowsOf(3), total: 3, you: null, listed: false }) });
		await p.goto(page("page=leaderboards&tab=daily"));
		await p.locator("[data-board-note]").waitFor({ timeout: TIMEOUT });
		check("opted out: the page says you are not listed, and where to change it", (await p.locator("[data-board-note]").textContent()).includes("not listed"));
		await ctx.close();
	}

	for (const size of [[390, 844], [354, 696]]) {
		console.log(`\nboards-ui: names, profiles and avatars at ${size.join("x")}`);
		const L = "A_very_long_name_x24chars";
		const rows = [
			{ rank: 1, id: "3f2aQQ1", name: "Alex", avatar: "https://avatars.test/ok.png", solved: true, score: 0, ms: 61_000 },
			{ rank: 2, id: "9c11RR2", name: "  ALEX ", avatar: "https://avatars.test/bad.png", solved: true, score: 1, ms: 71_000 },
			{ rank: 3, id: "bea0SS3", name: "Bea", avatar: null, solved: true, score: 0, ms: 75_000 },
			{ rank: 4, id: "you", name: L, avatar: null, solved: true, score: 0, ms: 80_000 },
			{ rank: 5, id: "lon5TT4", name: L, avatar: "https://avatars.test/ok.png", solved: false, score: 3, ms: null },
		];
		const { ctx, p } = await phone({ signedIn: true, size, board: () => ({ rows, total: 5, you: rows[3], listed: true }) });
		await p.goto(page("page=leaderboards&tab=daily&game=sudoku"));
		await p.locator(".board-row").first().waitFor({ timeout: TIMEOUT });
		await p.waitForFunction(() => NeonArcade.account?.me?.id === "you", null, { timeout: TIMEOUT });
		await p.locator("[data-board-kind=best]").click();
		await p.locator("[data-board-kind=daily]").click();
		await p.locator(".board-row.is-you").waitFor({ timeout: TIMEOUT });
		await p.waitForTimeout(400);
		const info = await p.evaluate(() => [...document.querySelectorAll("[data-board-rows] .board-row")].map((r) => ({
			tag: r.tagName, href: r.getAttribute("href"), id: r.dataset.player, label: r.getAttribute("aria-label"), text: r.textContent,
			tagText: r.querySelector(".bn-tag")?.textContent ?? null, you: !!r.querySelector(".bn-you"),
			h: r.getBoundingClientRect().height, right: r.querySelector(".n:last-child").getBoundingClientRect().right,
			resultShown: r.querySelector(".n:last-child").getBoundingClientRect().left >= 0,
			font: parseFloat(getComputedStyle(r).fontSize), tagFont: r.querySelector(".bn-tag") ? parseFloat(getComputedStyle(r.querySelector(".bn-tag")).fontSize) : 99,
			name: (() => { const n = r.querySelector(".bn-name"); return { clipped: n.scrollWidth > n.clientWidth, w: n.clientWidth }; })(),
			av: (() => { const a = r.querySelector(".bn-av"); const i = a.querySelector("img"); const b = a.getBoundingClientRect(); return { w: b.width, h: b.height, img: !!i, loaded: !!i && i.complete && i.naturalWidth > 0, lazy: i?.loading, dec: i?.decoding, ref: i?.referrerPolicy, initial: a.dataset.initial, shown: getComputedStyle(a, "::after").content }; })(),
		})));
		const by = (id) => info.find((x) => x.id === id);
		check("every row is a link (<a>) to that player's public profile", info.length === 5 && info.every((x) => x.tag === "A" && x.href === `./?page=profile&u=${x.id}`), info.map((x) => [x.tag, x.href]));
		check("a tag only on the clash: both Alexes (names compared trimmed, case-folded) get #<first 4 of the id>", by("3f2aQQ1").tagText === " · #3F2A" && by("9c11RR2").tagText === " · #9C11", [by("3f2aQQ1").tagText, by("9c11RR2").tagText]);
		check("the unique name Bea shows clean", by("bea0SS3").tagText === null);
		check("your row says (you) and, as it clashes with the long name, gets a tag too; so does the other", by("you").you && by("you").tagText === " · #YOU" && by("lon5TT4").tagText === " · #LON5", [by("you").tagText, by("lon5TT4").tagText]);
		check("each row is named for a screen reader: player, tag, (you), place, result", by("3f2aQQ1").label === "Alex #3F2A, place 1, 1:01 · 0 mistakes. Open profile" && by("you").label.includes("(you), place 4") && by("lon5TT4").label.includes("not solved"), [by("3f2aQQ1").label, by("you").label, by("lon5TT4").label]);
		check("a row is at least 44 px tall and text is at least 12 px", info.every((x) => x.h >= 44 && x.font >= 12 && x.tagFont >= 12), info.map((x) => [x.h, x.font, x.tagFont]));
		check("the page does not scroll sideways, and every result stays on screen", (await noSideScroll(p)) && info.every((x) => x.right <= size[0] && x.resultShown), info.map((x) => x.right));
		check("a long name ellipsizes while its tag and the result stay", by("you").name.clipped && by("lon5TT4").name.clipped && by("lon5TT4").tagText !== null && by("lon5TT4").right <= size[0], [by("you").name, by("lon5TT4").name]);
		check("avatars are a fixed 32 px box on every row, picture or not", info.every((x) => x.av.w === 32 && x.av.h === 32), info.map((x) => [x.av.w, x.av.h]));
		check("a picture loads lazily, async, with no referrer", by("3f2aQQ1").av.loaded && by("3f2aQQ1").av.lazy === "lazy" && by("3f2aQQ1").av.dec === "async" && by("3f2aQQ1").av.ref === "no-referrer", by("3f2aQQ1").av);
		check("a picture that fails is dropped (no broken icon): the initial circle shows instead", !by("9c11RR2").av.img && by("9c11RR2").av.initial === "A" && by("9c11RR2").av.shown.includes("A"), by("9c11RR2").av);
		check("no avatar: the initial circle, with no image at all", !by("bea0SS3").av.img && by("bea0SS3").av.initial === "B" && by("bea0SS3").av.shown.includes("B"), by("bea0SS3").av);
		const first = p.locator("[data-board-rows] a.board-row").first();
		await p.evaluate(() => document.activeElement?.blur());
		let tabbed = false;
		for (let i = 0; i < 40 && !tabbed; i++) {
			await p.keyboard.press("Tab");
			tabbed = await first.evaluate((e) => e === document.activeElement);
		}
		check("Tab reaches a row, and it shows a focus ring", tabbed && (await first.evaluate((e) => getComputedStyle(e).outlineStyle !== "none")));
		await p.locator('[data-board-rows] a.board-row[data-player="bea0SS3"]').click();
		await p.waitForFunction(() => location.search.includes("page=profile") && location.search.includes("u=bea0SS3"), null, { timeout: TIMEOUT });
		check("tapping a row opens that player's profile (?page=profile&u=<id>)", new URL(p.url()).searchParams.get("u") === "bea0SS3", p.url());
		await p.goBack();
		await p.locator('[data-board-rows] a.board-row[data-player="you"]').waitFor({ timeout: TIMEOUT });
		await p.locator('[data-board-rows] a.board-row[data-player="you"]').click();
		await p.waitForFunction(() => location.search.includes("u=you"), null, { timeout: TIMEOUT });
		check("your own row opens your own profile too", new URL(p.url()).searchParams.get("u") === "you", p.url());
		await ctx.close();
	}

	console.log("\nboards-ui: a board with no clash shows clean names");
	{
		const { ctx, p } = await phone({ signedIn: false, board: () => ({ rows: rowsOf(6), total: 6, you: null, listed: null }) });
		await p.goto(page("page=leaderboards"));
		await p.locator(".board-row").first().waitFor({ timeout: TIMEOUT });
		check("no tag on any row when no two names match", (await p.locator(".bn-tag").count()) === 0 && (await p.locator("a.board-row").count()) === 6);
		await ctx.close();
	}

	console.log("\nboards-ui: a group's board (lib/group-board.js) — same names, links and avatars");
	for (const size of [[390, 844], [354, 696]]) {
		const { ctx, p } = await phone({ signedIn: true, size, board: () => ({ rows: [], total: 0, you: null, listed: true }) });
		const mk = (id, name, avatar, wins, played) => ({ id, name, avatar, wins, played });
		const players = [mk("you", "You Yourself", "https://avatars.test/ok.png", 3, 4), mk("sam1AAA", "Sam", null, 2, 4), mk("sam1BBB", "sam", "https://avatars.test/bad.png", 1, 4), mk("uni0Q", "Uma the Extraordinarily Long-Named", null, 0, 4)];
		await p.route(`${RS}/api/groups/g1/board`, (r) => r.fulfill({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Authorization, Content-Type" }, body: JSON.stringify({ games: [{ game: "connect4", last: Date.now(), players }], records: [] }) }));
		await p.goto(page("page=leaderboards&tab=daily"));
		await p.waitForFunction(() => NeonArcade.account?.me?.id === "you" && NeonArcade.groupBoard, null, { timeout: TIMEOUT });
		await p.evaluate(() => document.querySelector(".view-leaderboards").append(NeonArcade.groupBoard.board("/api/groups/g1", "you")));
		await p.locator('[data-section="board"] .board-row').first().waitFor({ timeout: TIMEOUT });
		await p.waitForTimeout(300);
		const g = await p.evaluate(() => [...document.querySelectorAll('[data-section="board"] .board-row')].map((r) => ({
			tag: r.tagName, href: r.getAttribute("href"), id: r.dataset.player, t: r.querySelector(".bn-tag")?.textContent ?? null, you: !!r.querySelector(".bn-you"),
			h: r.getBoundingClientRect().height, right: r.lastElementChild.getBoundingClientRect().right, av: r.querySelector(".bn-av").getBoundingClientRect().width,
			img: !!r.querySelector(".bn-av img"), label: r.getAttribute("aria-label"),
		})));
		const by = (id) => g.find((x) => x.id === id);
		check(`${size.join("x")}: group rows are links to each member's profile`, g.length === 4 && g.every((x) => x.tag === "A" && x.href === `./?page=profile&u=${x.id}`), g.map((x) => x.href));
		check("…the two Sams (case differs) are tagged, You and Uma stay clean; you still say (you)", by("sam1AAA").t === " · #SAM1A" && by("sam1BBB").t === " · #SAM1B", g.map((x) => x.t));
		check("…tags are told apart (lengthened past the shared prefix)", by("sam1AAA").t !== by("sam1BBB").t && by("you").t === null && by("uni0Q").t === null && by("you").you);
		check("…44 px rows, a 32 px avatar each, the picture only where it loads, results on screen, no sideways scroll", g.every((x) => x.h >= 44 && x.av === 32 && x.right <= size[0]) && by("you").img && !by("sam1BBB").img && !by("sam1AAA").img && (await noSideScroll(p)), g);
		check("…and each is named for a screen reader", by("you").label.startsWith("You Yourself (you), place 1, 3 / 4"), by("you").label);
		await ctx.close();
	}

	console.log("\nboards-ui: the setting");
	{
		const { ctx, p } = await phone({ signedIn: true, board: () => ({ rows: [], total: 0, you: null, listed: true }) });
		await p.goto(page("page=profile"));
		await p.locator("input[data-setting=hideBoards]").waitFor({ timeout: TIMEOUT });
		check("Settings has 'Keep me off the public boards'", (await p.locator("label.toggle", { hasText: "Keep me off the public boards" }).count()) === 1);
		const label = p.locator("label.toggle", { hasText: "Keep me off the public boards" });
		check("its row is a 44 px tap target", (await height(label)) >= 44, await height(label));
		check("the page fits the phone", await noSideScroll(p));
		await ctx.close();
	}

	console.log("\nboards-ui: a result goes to the board, or waits");
	{
		const { ctx, p, seen, down } = await phone({ signedIn: true, board: () => ({ rows: [], total: 0, you: null, listed: true }) });
		await p.goto(page("page=leaderboards"));
		await p.waitForFunction(() => NeonArcade.account?.me?.id === "you", null, { timeout: TIMEOUT });
		const result = (extra = {}) => ({ kind: "coop", solved: true, ranking: [["me"]], facts: { level: "easy", daily: true, dailyDate: "2026-12-31", board: { solved: true, ms: 95_000, mistakes: 1 } }, ...extra });
		const play = (r, game = "lokeshmohanty/sudoku") => p.evaluate(([g, r]) => NeonArcade.onResult({ game: g, run: "r" + Math.random(), result: r, how: "solved", room: null }), [game, r]);
		await play(result());
		await p.waitForFunction(() => true);
		await p.waitForTimeout(300);
		check("a solo daily is sent as the page's own account, with the game's own fields", seen.submits.length === 1 && seen.submits[0].body.game === "lokeshmohanty/sudoku" && seen.submits[0].body.variant === "easy" && seen.submits[0].body.board.ms === 95_000, seen.submits);
		await play(result({ facts: { daily: false } }));
		await play(result({ ranking: [["me"], ["bot_1"]] }), "lokeshmohanty/sudoku");
		await p.waitForTimeout(300);
		check("a practice game, or one with a bot, is not", seen.submits.length === 1, seen.submits.length);
		down.on = true;
		await play(result({ facts: { level: "hard", daily: true, dailyDate: "2026-12-31", board: { solved: false, mistakes: 3 } } }));
		await p.waitForTimeout(300);
		const queued = await p.evaluate(() => JSON.parse(localStorage.getItem("neon.boardq") ?? "[]"));
		check("with the server out of reach the result is queued in storage", queued.length === 1 && queued[0].variant === "hard" && queued[0].account === "you", queued);
		down.on = false;
		await p.evaluate(() => dispatchEvent(new Event("online")));
		await p.waitForTimeout(400);
		check("back online it is sent, and the queue is empty", seen.submits.filter((s) => s.ok).length === 2 && (await p.evaluate(() => localStorage.getItem("neon.boardq"))) === null, seen.submits);
		await ctx.close();
	}
} finally {
	await browser.close();
	site.stop();
}
console.log(failures ? `\n${failures} FAILED` : "\nall boards-ui checks passed");
process.exit(failures ? 1 : 0);
