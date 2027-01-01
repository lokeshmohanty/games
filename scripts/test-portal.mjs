// scripts/test-portal.mjs — the home screen's tabs (My Games · All
// Games), sections, PLAY SOMETHING and search, the bar and tabs on every page,
// the Contributors and Collections pages and the add-your-game guide, at
// 390x844 (and Lokesh's phone, 354x696).

import { readFileSync } from "node:fs";
import { PHONE_SIZES, communityHas, passTable, phoneFloors, serve, settled } from "./serve.mjs";
import { portalFilter } from "./check-game-filter.mjs";
import { ENGINE, engineSkip, launchEngine, launchFirefox, loadPlaywright } from "./playwright.mjs";

const TIMEOUT = 20_000;
let failures = 0;
const check = (label, ok, detail = "") => {
	console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${!ok && detail !== "" ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
	if (!ok) failures++;
};
const pw = loadPlaywright();
/**
 * A page error fails the run. WebKit also reports a cross-origin fetch that
 * failed ("… due to access control checks") as one, though the page caught
 * it (lib/account.js's stats summary, when GitHub is out of reach): said,
 * not failed, there.
 */
const pageErr = (e) => {
	if (ENGINE === "webkit" && /due to access control checks\.?$/.test(e.message)) return console.log(`  note webkit: a failed cross-origin fetch the page caught (${e.message.slice(0, 90)})`);
	check(`no page error (${e.message})`, false);
};
const site = await serve(8740);
const browser = await launchEngine(pw);
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
const p = await ctx.newPage();
p.on("pageerror", pageErr);
// The search's results: one grid in place of the home screen's sections.
// All Games, by its address: once a game is played, ./ opens on My Games.
const ALL = "index.html?page=games&tab=all";
const shown = () => p.evaluate(() => [...document.querySelectorAll(".games-grid:not([hidden]) .game-card:not([hidden]) h3")].map((h) => h.textContent));

try {
	console.log("\nportal: the home screen");
	// The play counts, played here (the server's /api/stats/summary).
	const HOME_PLAYS = { "lokeshmohanty/sudoku": 50, undercover: 40, connect4: 30 };
	const summary = (route) =>
		route.fulfill({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: JSON.stringify({ games: Object.fromEntries(Object.entries(HOME_PLAYS).map(([g, played]) => [g, { played }])) }) });
	await p.route("**/api/stats/summary", summary);
	await p.goto(site.url("index.html"));
	await p.waitForSelector(".game-card:visible");
	await p.evaluate(() => NeonArcade.catalogs); // the community games drawn too
	const home = () =>
		p.evaluate(() => ({
			order: [...document.querySelectorAll("[data-section]:not([hidden])")].map((s) => s.dataset.section),
			titles: [...document.querySelectorAll("[data-section]:not([hidden]) .section-title")].map((h) => h.textContent),
			rows: Object.fromEntries([...document.querySelectorAll("[data-section]")].map((s) => [s.dataset.section, [...s.querySelectorAll(".section-row .game-card")].map((c) => c.dataset.game)])),
			catalog: NeonArcade.CATALOG.map((g) => ({ id: g.id, cats: g.categories ?? [], min: g.seats.min, daily: (g.tags ?? []).includes("daily") })),
		}));
	await p.waitForFunction(() => document.querySelector('[data-section="popular"] .game-card')?.dataset.game === "undercover", null, { timeout: TIMEOUT }).catch(() => {});
	let h = await home();
	const innerWidthOf = (pg) => pg.viewportSize()?.width ?? 0;
	check("a first visit opens on All Games, and the address says so", new URL(p.url()).searchParams.get("page") === "games" && new URL(p.url()).searchParams.get("tab") === "all", p.url());
	// All Games (Lokesh, 2026-12-08): New Games, Popular Games, then the rest;
	// Daily Puzzles above them all (2027-01-02), every game tagged "daily".
	// …then External Games, other sites' (2026-12-10; scripts/test-external.mjs).
	check("All Games: Daily Puzzles, New Games, Popular Games, All Games and External Games, in order (no favourites there)", h.order.join() === "daily,new,popular,rest,external", h.order);
	check("…titled Daily Puzzles, New Games, Popular Games, All Games, External Games", h.titles.join() === "Daily Puzzles,New Games,Popular Games,All Games,External Games", h.titles);
	const dailyWant = h.catalog.filter((g) => g.daily).map((g) => g.id);
	check("Daily Puzzles: every game with a daily (its \"daily\" tag), and only those", dailyWant.length >= 5 && h.rows.daily.length === dailyWant.length && dailyWant.every((id) => h.rows.daily.includes(id)), { got: h.rows.daily, want: dailyWant });
	check("…most played first (Sudoku)", h.rows.daily[0] === "lokeshmohanty/sudoku", h.rows.daily);
	const ttt = await p.evaluate(() => ({ listed: NeonArcade.CATALOG.filter((g) => g.path?.startsWith("sdk/v2/examples/")).map((g) => [g.id, g.title, g.categories.join()]), unlisted: (NeonArcade.UNLISTED ?? []).map((g) => g.id), cards: [...document.querySelectorAll(".game-card")].map((c) => c.dataset.game).filter((id) => id.startsWith("tic-tac-toe")) }));
	check("one Tic Tac Toe listed; the other six examples on no list", ttt.listed.length === 1 && ttt.listed[0].join() === "tic-tac-toe-js,Tic Tac Toe,strategy" && ttt.unlisted.length === 6 && new Set(ttt.cards).size === 1 && ttt.cards[0] === "tic-tac-toe-js", ttt);
	// New Games from the page's own dates (registry/released.json): this week's, else the three newest.
	const released = await p.evaluate(() => NeonArcade.RELEASED);
	const newWant = (() => {
		const dated = h.catalog.filter((g) => released[g.id] && !g.daily).sort((a, b) => released[b.id].localeCompare(released[a.id]));
		const since = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
		const week = dated.filter((g) => released[g.id] >= since);
		return (week.length >= 3 ? week : dated.slice(0, 3)).map((g) => g.id);
	})();
	check("every listed game has the day it joined (registry/released.json)", h.catalog.every((g) => /^\d{4}-\d{2}-\d{2}$/.test(released[g.id] ?? "")), h.catalog.filter((g) => !released[g.id]).map((g) => g.id));
	check("New Games: the last week's, else the three newest, newest first", h.rows.new.join() === newWant.join(), { got: h.rows.new, want: newWant });
	check("Popular Games: six", h.rows.popular.length === 6, h.rows.popular);
	const nonExamples = h.catalog.filter((g) => !g.daily).map((g) => g.id).filter((id) => !newWant.includes(id));
	check("…the most played of the rest first, then the catalog's order (dailies are above)", h.rows.popular.join() === ["undercover", "connect4", ...nonExamples.filter((id) => !["undercover", "connect4"].includes(id))].slice(0, 6).join(), h.rows.popular);
	const shownIds = [...h.rows.daily, ...h.rows.new, ...h.rows.popular, ...h.rows.rest];
	check("All Games: every other game — each listed game shown exactly once", shownIds.length === h.catalog.length && new Set(shownIds).size === h.catalog.length && h.catalog.every((g) => shownIds.includes(g.id)), { shown: shownIds.length, catalog: h.catalog.length });
	const uncategorised = await p.evaluate(() => {
		const c4 = NeonArcade.CATALOG.find((g) => g.id === "connect4");
		NeonArcade.CATALOG.push({ ...c4, id: "no-category", title: "No Category", categories: [] });
		NeonArcade.portal.draw();
		const row = [...document.querySelectorAll('[data-section="rest"] .game-card')].map((c) => c.dataset.game);
		NeonArcade.CATALOG.pop();
		NeonArcade.portal.draw();
		return { row };
	});
	check("a game no category takes is still under All Games", uncategorised.row.includes("no-category"), uncategorised);
	const rows = await p.evaluate(() => {
		const tops = [...document.querySelectorAll('[data-section="popular"] .game-card')].map((c) => Math.round(c.getBoundingClientRect().top));
		return {
			sideways: document.documentElement.scrollWidth > innerWidth,
			scrolls: [...document.querySelectorAll(".portal-section:not([hidden]) .section-row")].some(({ scrollWidth, clientWidth }) => scrollWidth > clientWidth + 1),
			inside: [...document.querySelectorAll(".portal-section")].every((s) => s.getBoundingClientRect().right <= innerWidth && s.getBoundingClientRect().left >= 0),
			cards: [...document.querySelectorAll(".game-card")].every((c) => c.dataset.tags.trim().length > 0),
			popularRows: [...new Set(tops)].length,
			small: [...document.querySelectorAll('[data-section="popular"] .game-card *')].filter((n) => [...n.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim()) && n.getClientRects().length && parseFloat(getComputedStyle(n).fontSize) < 12).length,
		};
	});
	check("on a phone Popular Games' six are two rows of three, text 12px or more", innerWidthOf(p) > 560 || (rows.popularRows === 2 && rows.small === 0), rows);
	check("…every section a grid that scrolls down, and the page never sideways", !rows.scrolls && !rows.sideways && rows.inside, rows);
	// Wider, Popular Games is still two rows, as many games as fit (Lokesh,
	// 2026-12-13), and All Games gives up the difference.
	const fill = () =>
		p.evaluate(() => {
			const row = document.querySelector('[data-section="popular"] .section-row');
			const tops = [...row.querySelectorAll(".game-card")].map((c) => Math.round(c.getBoundingClientRect().top));
			return { cols: getComputedStyle(row).gridTemplateColumns.split(" ").length, cards: tops.length, rows: new Set(tops).size };
		});
	for (const width of [1280, 900, 390]) {
		await p.setViewportSize({ width, height: 844 });
		await p.waitForFunction(() => {
			const row = document.querySelector('[data-section="popular"] .section-row');
			return row.childElementCount === 2 * getComputedStyle(row).gridTemplateColumns.split(" ").length;
		}, null, { timeout: TIMEOUT }).catch(() => {});
		const f = await fill();
		const w = await home();
		const ids = [...w.rows.daily, ...w.rows.new, ...w.rows.popular, ...w.rows.rest];
		check(`at ${width}px Popular Games fills two rows of ${f.cols}, and every game is still shown once`, f.cards === 2 * f.cols && f.rows === 2 && ids.length === w.catalog.length && new Set(ids).size === ids.length, f);
	}
	// Only what is on screen plays: a card per game per section is dozens.
	// 1.5 s for any off-screen clip to start (it must not), then until the
	// on-screen ones have.
	await p.waitForTimeout(1500);
	const playing = await settled(
		() =>
			p.evaluate(() =>
				[...document.querySelectorAll("video.card-preview")].map((v) => {
					const r = v.getBoundingClientRect();
					const seen = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)) * Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
					return { playing: !v.paused, half: r.width * r.height > 0 && seen / (r.width * r.height) >= 0.45 };
				}),
			),
		(vs) => vs.some((v) => v.playing),
	);
	check("only the cards on screen play their previews", playing.filter((v) => v.playing).length > 0 && playing.every((v) => !v.playing || v.half), { videos: playing.length, playing: playing.filter((v) => v.playing).length });
	// New and Popular Games' compact cards put nine on the first screen (2026-12-08).
	check("…the rest wait", playing.filter((v) => !v.playing).length >= 5, playing.filter((v) => !v.playing).length);
	// Counts kept on this device: with the server gone, Popular paints the same.
	await p.unroute("**/api/stats/summary");
	await p.route("**/api/stats/summary", (route) => route.abort());
	await p.route("**/summary.json", (route) => route.abort());
	await p.reload();
	await p.waitForSelector('[data-section="popular"] .game-card');
	check("the counts are kept: with no server, Popular paints the same", (await home()).rows.popular.join() === h.rows.popular.join(), (await home()).rows.popular);
	// …and a first visit with no counts at all: the catalog's order.
	await p.evaluate(() => localStorage.removeItem("neon.plays"));
	await p.reload();
	await p.waitForSelector('[data-section="popular"] .game-card');
	await p.evaluate(() => NeonArcade.catalogs);
	check("no counts at all (offline, first visit): the catalog's first six after New Games'", (await home()).rows.popular.join() === nonExamples.slice(0, 6).join(), (await home()).rows.popular);
	await p.unroute("**/api/stats/summary");
	await p.unroute("**/summary.json");
	// Favourites: games starred (lib/stats.js), in the order starred; a starred
	// contributor or collection is a search for its games.
	await p.evaluate(() => localStorage.setItem("neon.favs", JSON.stringify(["lokeshmohanty/sudoku", "connect4", "gone-game", "contributor:lokeshmohanty", "collection:lokeshmohanty/web-games"])));
	await p.goto(site.url("index.html"));
	await p.waitForSelector('[data-section="favs"]:not([hidden]) .game-card');
	h = await home();
	check("with favourites, ./ opens on My Games: ★ Favourites, and no All Games section", h.order.join() === "favs" && new URL(p.url()).searchParams.get("tab") === "mine", { order: h.order, url: p.url() });
	check("…All Games' cards are not drawn behind it", (await p.locator('[data-section]:not([data-section="favs"]) .game-card').count()) === 0 && (await p.locator(".search").isHidden()));
	check("…the games starred, in that order (a game no longer listed left out)", h.rows.favs.join() === "lokeshmohanty/sudoku,connect4", h.rows.favs);
	const more = await p.locator('[data-section="favs"] .fav-more-item').allTextContents();
	check("…and the contributors and collections starred", more.join() === "lokeshmohanty,lokeshmohanty/web-games", more);
	await p.locator('[data-section="favs"] .fav-more-item', { hasText: "lokeshmohanty/web-games" }).click();
	await p.waitForFunction(() => new URLSearchParams(location.search).get("tab") === "all", null, { timeout: TIMEOUT });
	check("…a tap lists that collection's games, as a search on All Games", (await p.locator("[data-search]").inputValue()) === "from:lokeshmohanty/web-games" && (await shown()).length > 0 && (await shown()).every((t) => !t.startsWith("Tic Tac")), await shown());
	await p.goBack();
	await p.waitForSelector('[data-section="favs"]:not([hidden]) .game-card');
	check("…and Back returns to My Games", new URL(p.url()).searchParams.get("tab") === "mine" && (await p.locator(".search").isHidden()), p.url());
	await p.evaluate(() => localStorage.removeItem("neon.favs"));
	check("Recently played stays above the sections", await p.evaluate(() => !!(document.querySelector("[data-recent]").compareDocumentPosition(document.querySelector("[data-sections]")) & Node.DOCUMENT_POSITION_FOLLOWING)));

	console.log("\nportal: search");
	await p.goto(site.url("index.html"));
	await p.waitForSelector(".game-card:visible");
	const all = await p.evaluate(async () => (await NeonArcade.catalogs, NeonArcade.CATALOG.length));
	const search = async (q) => {
		await p.locator("[data-search]").fill(q);
		return shown();
	};
	const sectionsShown = () => p.evaluate(() => !document.querySelector("[data-sections]").hidden && document.querySelector(".games-grid").hidden);
	check("no search: the sections, and no result grid", await sectionsShown());
	check("a word finds a game by name", (await search("swarm")).join() === "Neon Survival", await search("swarm"));
	check("…in one grid, in place of the sections and Recently played", await p.evaluate(() => document.querySelector("[data-sections]").hidden && document.querySelector("[data-recent]").hidden && !document.querySelector(".games-grid").hidden));
	check("…or by its description", (await search("impostor")).includes("Undercover"));
	check("type:duel — the head-to-head games, Tic Tac Toe among them", (await search("type:duel")).includes("Connect 4") && (await search("type:duel")).includes("Tic Tac Toe") && !(await search("type:duel")).includes("Undercover"));
	check("tag:quick", (await search("tag:quick")).length > 0 && (await search("tag:quick")).length < all);
	// Other contributors' games are in the catalog too (Locale, 2026-11-30).
	const mine = await p.evaluate(() => NeonArcade.CATALOG.filter((g) => g.author === "lokeshmohanty").length);
	check("author:lokeshmohanty — exactly their games", mine > 0 && (await search("author:lokeshmohanty")).length === mine, { mine, all });
	check("players:10 — only what seats ten", (await search("players:10")).join() === "Undercover", await search("players:10"));
	check("from:arcade / from:community split the list", (await search("from:arcade")).length + (await search("from:community")).length === all);
	check("terms combine", (await search("type:duel players:2 connect")).join() === "Connect 4", await search("type:duel players:2 connect"));
	check("each game once in the results", new Set(await search("tag:quick")).size === (await search("tag:quick")).length);
	check("an unknown field matches nothing, and says so", (await search("colour:red")).length === 0 && (await p.locator(".filter-empty:not([hidden])").textContent()).includes("colour:red"));
	await search("type:duel");
	check("the search is in the address, to share", new URL(p.url()).searchParams.get("q") === "type:duel");
	await search("");
	check("an empty search brings the sections back", (await sectionsShown()) && !new URL(p.url()).searchParams.has("q") && (await p.locator(".filter-empty").isHidden()));
	await p.goto(site.url("index.html?q=" + encodeURIComponent("tag:strategy")));
	await p.waitForSelector(".game-card:visible");
	check("…and a link with ?q= opens searched", (await p.locator("[data-search]").inputValue()) === "tag:strategy" && (await shown()).length > 0 && (await shown()).length < all);

	console.log("\nportal: one page (src/views/Portal.tsx)");
	// JOIN WITH A CODE (src/JoinCode.tsx): an in-page dialog, never
	// prompt() (Lokesh's phone, 2026-11-15: no number keypad, a wrong code
	// popped another native dialog). The room server is the page's own mock
	// (?mockroom=1): a code nobody holds is refused as the real one would.
	for (const [w, h] of [
		[390, 844],
		[354, 696],
	]) {
		const jc = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true });
		await jc.route("**/api/stats/summary", (r) => r.abort());
		const jp = await jc.newPage();
		let native = 0;
		jp.on("dialog", (d) => (native++, d.dismiss().catch(() => {})));
		jp.on("pageerror", pageErr);
		await jp.goto(site.url("index.html?mockroom=1"));
		await jp.locator(".join-code-btn").waitFor({ timeout: TIMEOUT });
		await jp.evaluate(() => (window.__samePage = true));
		const dlg = jp.locator("dialog.join-code[open]");
		const field = jp.locator("#join-code-field");
		const view = () => jp.evaluate(() => document.body.dataset.view);
		await jp.locator(".join-code-btn").tap();
		await dlg.waitFor({ timeout: TIMEOUT });
		const look = await jp.evaluate(() => {
			const d = document.querySelector("dialog.join-code");
			const f = document.querySelector("#join-code-field");
			const r = d.getBoundingClientRect();
			return { modal: d.matches(":modal"), focus: document.activeElement === f, inputmode: f.inputMode, auto: f.getAttribute("autocomplete"), inside: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight, label: f.labels?.[0]?.textContent ?? "" };
		});
		const at = `${w}x${h}`;
		check(`${at}: JOIN WITH A CODE opens an in-page dialog (modal, on screen), the field focused, a number keypad (inputmode numeric, one-time-code)`, look.modal && look.focus && look.inputmode === "numeric" && look.auto === "one-time-code" && look.inside && /six-digit/.test(look.label), look);
		const floors = await phoneFloors(jp, "dialog.join-code");
		check(`${at}: …every button 44px, every line 12px`, floors.measured.taps >= 4 && !floors.taps.length && !floors.text.length, floors);
		// A press begun in the field and let go past the dialog's edge is not
		// a tap outside (review, 2026-11-19: it closed the dialog).
		const fb = await field.boundingBox();
		await jp.mouse.move(fb.x + fb.width / 2, fb.y + fb.height / 2);
		await jp.mouse.down();
		await jp.mouse.move(4, 4, { steps: 4 });
		await jp.mouse.up();
		check(`${at}: …a press in the field let go outside it leaves it open`, (await dlg.count()) === 1);
		await jp.keyboard.press("Escape");
		const esc = await settled(() => jp.evaluate(() => ({ open: !!document.querySelector("dialog.join-code"), back: document.activeElement === document.querySelector(".join-code-btn") })), (x) => !x.open, 3000);
		check(`${at}: Escape closes it, focus back on JOIN WITH A CODE`, !esc.open && esc.back && (await view()) === "portal", esc);
		if (w !== 390) {
			check(`${at}: no native dialog at all`, native === 0, native);
			await jc.close();
			continue;
		}
		await jp.locator(".join-code-btn").tap();
		await jp.locator("dialog.join-code button", { hasText: "CANCEL" }).tap();
		check("CANCEL closes it", await settled(() => jp.locator("dialog.join-code").count(), (n) => n === 0, 3000).then((n) => n === 0));
		await jp.locator(".join-code-btn").tap();
		await field.pressSequentially("12");
		await jp.keyboard.press("Enter");
		const short = await jp.evaluate(() => ({ open: !!document.querySelector("dialog.join-code[open]"), error: document.querySelector(".join-code-error").textContent, invalid: document.querySelector("#join-code-field").getAttribute("aria-invalid") }));
		check("too few digits: said under the field, the dialog stays, nothing navigates", short.open && /six digits/.test(short.error) && short.invalid === "true" && (await view()) === "portal", short);
		await field.fill("");
		await jp.keyboard.insertText("Code: 12-34-56 7");
		check("a pasted code keeps its six digits (\"Code: 12-34-56 7\" → 123456)", (await field.inputValue()) === "123456", await field.inputValue());
		await jp.keyboard.press("Enter");
		const refused = await settled(
			() => jp.evaluate(() => ({ open: !!document.querySelector("dialog.join-code[open]"), error: document.querySelector(".join-code-error")?.textContent ?? "", focus: document.activeElement?.id, view: document.body.dataset.view })),
			(x) => !!x.error,
			TIMEOUT,
		);
		check("a code nobody holds (expired): the reason under the field, the dialog still open, the field ready for another", refused.open && /no longer meeting|expired/.test(refused.error) && refused.focus === "join-code-field", refused);
		// A party that is meeting, hosted on the page's own mock server: its
		// code is tried in place (the party's joinCode), with no page load.
		const code = await jp.evaluate(async () => {
			const made = await NeonArcade.hostRoom({ name: "Host" });
			window.__host = made;
			localStorage.removeItem("neon.room"); // the host's seat is not ours
			return made.code;
		});
		await field.fill(code);
		await jp.keyboard.press("Enter");
		const joined = await settled(
			() => jp.evaluate(() => ({ open: !!document.querySelector("dialog.join-code"), members: window.__party?.room?.getMembers?.().length ?? 0, view: document.body.dataset.view, same: !!window.__samePage })),
			(x) => !x.open && x.members === 2,
			TIMEOUT,
		);
		check("…then a live code: joined, the dialog gone, the party on screen, in the same page", !joined.open && joined.members === 2 && joined.view === "party" && joined.same && !new URL(jp.url()).hash, { ...joined, url: jp.url() });
		await jc.close();
		// CANCEL after a refused code leaves the party screen for the portal.
		const kc = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true });
		await kc.route("**/api/stats/summary", (r) => r.abort());
		const kp = await kc.newPage();
		kp.on("dialog", (d) => (native++, d.dismiss().catch(() => {})));
		await kp.goto(site.url("index.html?mockroom=1"));
		await kp.locator(".join-code-btn").tap();
		await kp.locator("#join-code-field").fill("654321");
		await kp.keyboard.press("Enter");
		await kp.waitForFunction(() => !!document.querySelector(".join-code-error")?.textContent, null, { timeout: TIMEOUT });
		await kp.locator("dialog.join-code button", { hasText: "CANCEL" }).tap();
		const home = await settled(() => kp.evaluate(() => document.body.dataset.view), (v) => v === "portal", 5000);
		check("CANCEL after a refused code goes back to the portal", home === "portal", { home, url: kp.url() });
		// …and the dialog opened again from there, with a live code: joined,
		// the party on screen (not joined out of sight behind the portal).
		const live = await kp.evaluate(async () => {
			window.__samePage = true;
			const made = await NeonArcade.hostRoom({ name: "Host" });
			localStorage.removeItem("neon.room");
			return made.code;
		});
		await kp.locator(".join-code-btn").tap();
		await kp.locator("#join-code-field").fill(live);
		await kp.keyboard.press("Enter");
		const again = await settled(
			() => kp.evaluate(() => ({ open: !!document.querySelector("dialog.join-code"), members: window.__party?.room?.getMembers?.().length ?? 0, view: document.body.dataset.view, same: !!window.__samePage })),
			(x) => !x.open && x.members === 2 && x.view === "party",
			TIMEOUT,
		);
		check("…opened again there, a live code joins with the party on screen, in the same page", !again.open && again.members === 2 && again.view === "party" && again.same, again);
		check("no native dialog at all (prompt, alert)", native === 0, native);
		await kc.close();

		/** A page on the mock room server whose joins take `ms` longer, as on a slow phone. */
		const slowPhone = async (ms) => {
			const sc = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true });
			await sc.route("**/api/stats/summary", (r) => r.abort());
			const sp = await sc.newPage();
			sp.on("pageerror", pageErr);
			await sp.goto(site.url("index.html?mockroom=1"));
			await sp.locator(".join-code-btn").waitFor({ timeout: TIMEOUT });
			await sp.evaluate((ms) => {
				window.__samePage = true;
				const real = NeonArcade.joinRoom;
				NeonArcade.joinRoom = (...a) => new Promise((r) => setTimeout(r, ms)).then(() => real(...a));
			}, ms);
			return { sc, sp };
		};
		const hostHere = (pg) =>
			pg.evaluate(async () => {
				const made = await NeonArcade.hostRoom({ name: "Host" });
				localStorage.removeItem("neon.room"); // the host's seat is not ours
				return made.code;
			});
		const state = (pg) => pg.evaluate(() => ({ dialog: !!document.querySelector("dialog.join-code"), members: window.__party?.room?.getMembers?.().length ?? 0, view: document.body.dataset.view, same: !!window.__samePage, search: location.search }));

		// A refused code, then a live one, then CANCEL while it is still
		// JOINING… (review, 2026-11-19): the refusal before must not send
		// us back to the portal, with the join finishing out of sight.
		{
			const { sc, sp } = await slowPhone(2500);
			await sp.locator(".join-code-btn").tap();
			await sp.locator("#join-code-field").fill("654321");
			await sp.keyboard.press("Enter");
			await sp.waitForFunction(() => !!document.querySelector(".join-code-error")?.textContent, null, { timeout: TIMEOUT });
			const live = await hostHere(sp);
			await sp.locator("#join-code-field").fill(live);
			await sp.keyboard.press("Enter");
			await sp.locator("dialog.join-code button", { hasText: "JOINING" }).waitFor({ timeout: TIMEOUT });
			await sp.locator("dialog.join-code button", { hasText: "CANCEL" }).tap();
			await sp.waitForTimeout(300);
			const during = await state(sp);
			const after = await settled(() => state(sp), (x) => x.members === 2, TIMEOUT);
			check("a refused code, a live one, CANCEL while JOINING…: the party screen stays and shows the join", !during.dialog && during.view === "party" && after.view === "party" && after.members === 2 && after.same && !after.search.includes("page="), { during, after });
			await sc.close();
		}
		// Back to the portal while a code join is still meeting the party:
		// joined, the portal's address stays the portal's (clearHash only
		// on the party's own address).
		{
			const { sc, sp } = await slowPhone(2500);
			const live = await hostHere(sp);
			await sp.evaluate((c) => NeonArcade.navigate(`./?party#c=${c}`), live);
			await sp.waitForFunction(() => document.body.dataset.view === "party", null, { timeout: TIMEOUT });
			await sp.evaluate(() => history.back());
			await sp.waitForFunction(() => document.body.dataset.view === "portal", null, { timeout: TIMEOUT });
			const after = await settled(() => state(sp), (x) => x.members === 2, TIMEOUT);
			await sp.waitForTimeout(200);
			const url = new URL(sp.url());
			check("Back during a code join: joined, and the portal's address is not rewritten into a party's", after.members === 2 && !url.searchParams.has("party") && url.searchParams.get("tab") === "all", { after, url: url.href });
			await sc.close();
		}
		// The party will not take the code in place: one history entry, the
		// code's own (review, 2026-11-19: ./?party was pushed first, so Back
		// from the new page landed on a party, not the portal).
		{
			const { sc, sp } = await slowPhone(0);
			await sp.locator(".join-code-btn").tap();
			await sp.locator("#join-code-field").fill("654321");
			await sp.keyboard.press("Enter");
			await sp.waitForFunction(() => !!document.querySelector(".join-code-error")?.textContent, null, { timeout: TIMEOUT });
			await sp.locator("dialog.join-code button", { hasText: "CANCEL" }).tap();
			await sp.waitForFunction(() => document.body.dataset.view === "portal", null, { timeout: TIMEOUT });
			await sp.evaluate(() => {
				window.__party.canJoinCode = () => false;
				window.__party.joinCode = () => false;
			});
			await sp.locator(".join-code-btn").tap();
			await sp.locator("#join-code-field").fill("111111");
			await Promise.all([sp.waitForEvent("load", { timeout: TIMEOUT }), sp.keyboard.press("Enter")]);
			await sp.waitForFunction(() => document.body.dataset.view === "party", null, { timeout: TIMEOUT });
			await sp.goBack({ waitUntil: "load" }).catch(() => {});
			const back = await settled(() => sp.evaluate(() => document.body?.dataset.view), (v) => !!v, TIMEOUT);
			check("…a code the party will not take in place: one entry, so Back is the portal", back === "portal", { back, url: sp.url() });
			await sc.close();
		}
		// The code of a party that has ended for you (removed by its host),
		// typed with that party still mounted (re-review, 2026-11-19: the
		// guard took it for the party you are in, no join ran, and the
		// dialog waited on JOINING… for ever). A dead room server for the
		// fresh page the join loads, not the deployed one.
		{
			const sc = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true });
			await sc.addInitScript(() => localStorage.setItem("neon.rs", "http://127.0.0.1:9"));
			await sc.route("**/api/stats/summary", (r) => r.abort());
			const sp = await sc.newPage();
			await sp.goto(site.url("index.html?mockroom=1"));
			await sp.locator(".join-code-btn").waitFor({ timeout: TIMEOUT });
			const x = await sp.evaluate(async () => {
				const made = await NeonArcade.hostRoom({ name: "Host" });
				window.__hostMade = made;
				localStorage.removeItem("neon.room");
				return made.code;
			});
			await sp.locator(".join-code-btn").tap();
			await sp.locator("#join-code-field").fill(x);
			await sp.keyboard.press("Enter");
			const joined = await settled(() => state(sp), (s) => s.members === 2 && !s.dialog, TIMEOUT);
			await sp.evaluate(() => window.__hostMade.room.removeMember(window.__party.room.selfId));
			const removed = await sp
				.waitForFunction(() => /You were removed from the party/.test(document.querySelector("#party .lobby-sub")?.textContent ?? ""), null, { timeout: TIMEOUT })
				.then(() => true, () => false);
			await sp.locator("a.portal-link").click();
			await sp.waitForFunction(() => document.body.dataset.view === "portal", null, { timeout: TIMEOUT });
			await sp.locator(".join-code-btn").tap();
			await sp.locator("#join-code-field").fill(x);
			await sp.keyboard.press("Enter");
			const stuck = () => sp.evaluate(() => !!document.querySelector("dialog.join-code button[type=submit]:disabled")).catch(() => false);
			await sp.waitForTimeout(6000);
			const after = { stuck: await stuck(), url: sp.url(), view: await sp.evaluate(() => document.body.dataset.view).catch(() => null), asked: await sp.locator("dialog.neon-ask[open]").count().catch(() => 0) };
			check("an ended party's code (you were removed), typed again: a join runs, and the dialog is never left on JOINING…", joined.members === 2 && removed && !after.stuck && !after.asked && after.view === "party", { joined, removed, ...after });
			await sc.close();
		}
		// The code of the party you are in (review, 2026-11-19: it asked
		// "Leave this party for another?"): shown, never asked.
		{
			const sc = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true });
			await sc.route("**/api/stats/summary", (r) => r.abort());
			const sp = await sc.newPage();
			await sp.goto(site.url("?party&mockroom=1"));
			const digits = await sp.locator(".party-code-digits").textContent({ timeout: TIMEOUT });
			const mine = digits.replace(/\D/g, "");
			const me = await sp.evaluate(() => ((window.__samePage = true), window.__party.room.selfId));
			await sp.locator("a.portal-link").click();
			await sp.waitForFunction(() => document.body.dataset.view === "portal", null, { timeout: TIMEOUT });
			await sp.locator(".join-code-btn").tap();
			await sp.locator("#join-code-field").fill(mine);
			await sp.keyboard.press("Enter");
			await sp.waitForTimeout(800);
			const after = await sp.evaluate(() => ({ asked: !!document.querySelector("dialog.neon-ask[open]"), view: document.body.dataset.view, same: !!window.__samePage, id: window.__party?.room?.selfId }));
			check("the code of the party you are in: back to it, not asked to leave it", /^\d{6}$/.test(mine) && !after.asked && after.view === "party" && after.same && after.id === me, { mine, ...after, me });
			await sc.close();
		}
	}
	await p.goto(site.url("index.html"));
	await p.waitForSelector(".game-card:visible");
	await p.evaluate(() => (window.__samePage = true));
	await p.locator(".party-banner a.play-btn").click();
	await p.waitForFunction(() => window.__party?.room, null, { timeout: TIMEOUT });
	check("START A PARTY hosts one, in the page", await p.evaluate(() => window.__samePage && document.body.dataset.view === "party"), p.url());
	await p.evaluate(() => history.back());
	await p.waitForSelector(".view-portal .game-card");
	await p.locator(".back-to-game").waitFor({ timeout: TIMEOUT });
	check("back on the portal, the sections are drawn anew", (await p.locator('.view-portal [data-section="popular"]:not([hidden]) .game-card').count()) >= 3);
	await p.locator("[data-search]").fill("swarm");
	check("…and the search works again", (await shown()).join() === "Neon Survival", await shown());
	await p.locator("[data-search]").fill("");
	const clear = await p.evaluate(() => {
		scrollTo(0, document.documentElement.scrollHeight);
		const last = Math.max(...[...document.querySelectorAll(".game-card")].map((c) => c.getBoundingClientRect().bottom));
		return { last: Math.round(last), pill: Math.round(document.querySelector(".back-to-game").getBoundingClientRect().top) };
	});
	check("…and BACK TO PARTY never sits over the last cards", clear.last <= clear.pill, clear);
	// With that party still mounted behind the portal, a card's PLAY is a NEW
	// party: a fresh page (the review of 2026-11-15 found it either reloaded
	// past the leave question or showed the old party instead).
	await p.evaluate(() => scrollTo(0, 0));
	const oldRoom = await p.evaluate(() => window.__party.room.selfId);
	const c4 = p.locator('.game-card[data-game="connect4"]').first();
	await c4.hover();
	await c4.locator(".card-play", { hasText: "SINGLE PLAYER" }).click();
	// The host of a party is asked first (the party ends): yes.
	const yes = p.locator('dialog.neon-ask[open] [data-ask="yes"]');
	const askedFirst = await yes.waitFor({ timeout: 5000 }).then(() => true, () => false);
	if (askedFirst) await yes.click();
	check("…the leave question comes first", askedFirst);
	await passTable(p, TIMEOUT); // the game's table (2026-12-06): START GAME
	await p.waitForSelector(".game-frame", { timeout: TIMEOUT });
	const fresh = await p.evaluate(() => ({ same: !!window.__samePage, game: window.__party?.game, id: window.__party?.room?.selfId }));
	check("a card's PLAY over a mounted party starts a new one (a fresh page), into that game", !fresh.same && fresh.game === "connect4", fresh);
	check("…not the old party shown again", fresh.id !== undefined && fresh.game === "connect4" && oldRoom !== undefined);

	console.log("\nportal: a card's two ways to play");
	await p.goto(site.url(ALL));
	await p.waitForSelector(".game-card:visible");
	const cardInfo = await p.evaluate(() =>
		Object.fromEntries(
			[...document.querySelectorAll(".game-card")].map((c) => [c.dataset.game, [...c.querySelectorAll(".card-play")].map((a) => a.textContent)]),
		),
	);
	check("no PLAY NOW on any card", (await p.locator(".game-card .play-btn").count()) === 0);
	// The card is the name, the preview and who plays (Lokesh, 2026-12-07);
	// the description is on the game's table (lib/party.js showAbout).
	const anatomy = await p.evaluate(() => {
		const cards = [...document.querySelectorAll(".game-card")];
		return {
			cards: cards.length,
			described: cards.filter((c) => c.querySelector(".game-desc")).map((c) => c.dataset.game),
			unnamed: cards.filter((c) => !c.querySelector(".card-open")?.textContent).map((c) => c.dataset.game),
			noPlayers: cards.filter((c) => !/players?/i.test(c.querySelector(".game-meta")?.textContent ?? "")).map((c) => c.dataset.game),
			untagged: cards.filter((c) => !(c.dataset.tags || "").trim()).map((c) => c.dataset.game),
			noPreview: cards.filter((c) => !c.querySelector(".card-preview")).map((c) => c.dataset.game),
		};
	});
	check("every card: its name, its preview, its players and its tags — no description", anatomy.cards > 0 && !anatomy.described.length && !anatomy.unnamed.length && !anatomy.noPlayers.length && !anatomy.untagged.length && !anatomy.noPreview.length, anatomy);
	check("a bots game offers SINGLE PLAYER and MULTI-PLAYER", cardInfo["neon-survival-mp"]?.join() === "SINGLE PLAYER,MULTI-PLAYER", cardInfo["neon-survival-mp"]);
	// Since 2026-12-08 Connect 4's other seat may be someone beside you ("sameDevice": "open").
	check("…one whose bot seats can be people here: SINGLE PLAYER / SAME DEVICE and MULTI-PLAYER", cardInfo.connect4?.join() === "SINGLE PLAYER / SAME DEVICE,MULTI-PLAYER", cardInfo.connect4);
	check("…a people-only game only MULTI-PLAYER", cardInfo["lokeshmohanty/draw-guess"]?.join() === "MULTI-PLAYER", cardInfo["lokeshmohanty/draw-guess"]);
	check("…a one-device (party) game: SINGLE PLAYER / SAME DEVICE", cardInfo.undercover?.join() === "SINGLE PLAYER / SAME DEVICE", cardInfo.undercover);
	const c4card = p.locator('.game-card[data-game="connect4"]').first();
	const visible = () => c4card.locator(".card-actions").evaluate((a) => getComputedStyle(a).opacity === "1");
	check("hidden until wanted", !(await visible()));
	await c4card.hover();
	check("a mouse hovering shows them", await settled(visible, Boolean, 3000)); // an opacity transition
	await p.mouse.move(1, 1);
	await p.keyboard.press("Tab");
	await c4card.locator(".card-open").focus({ timeout: 5000 }).catch(() => {});
	check("…and so does keyboard focus", await settled(visible, Boolean, 3000));
	await c4card.locator(".card-play", { hasText: "SINGLE PLAYER" }).click();
	// Its table first (2026-12-06), then START GAME.
	check("SINGLE PLAYER opens the game's table", await passTable(p, TIMEOUT));
	await p.waitForSelector(".game-frame", { timeout: TIMEOUT });
	check("…START GAME goes into the game, bots seated: no two-button choice", (await p.locator(".party-choice").count()) === 0 && (await p.evaluate(() => window.__party.room.getMembers().some((m) => m.id.startsWith("bot_")))));
	check("…without waiting on the room server: no party code yet", await p.evaluate(() => !document.querySelector(".party-code-digits")));
	check("…and the address keeps mode=bots while it plays alone, so a reload is a fresh bots game", new URL(p.url()).searchParams.get("mode") === "bots", p.url());
	await p.goto(site.url(ALL));
	await p.waitForSelector(".game-card:visible");
	await p.locator('.game-card[data-game="connect4"]').first().hover();
	await p.locator('.game-card[data-game="connect4"]').first().locator(".card-play", { hasText: "MULTI-PLAYER" }).click();
	await p.locator("button", { hasText: "INVITE A FRIEND" }).first().waitFor({ timeout: TIMEOUT });
	check("MULTI-PLAYER lands on the friends view (invite, and the code when there is a server)", (await p.locator(".party-choice").count()) === 0);
	// One tap (or click) on a card starts the game against bots (Lokesh,
	// 2026-11-21; on 2026-11-18 it became one tap: on a phone the first tap
	// only showed the buttons). The buttons stay a mouse's on hover; a phone
	// long-presses.
	/** A long press on a touch screen: the browser's contextmenu. */
	const longPress = (loc) => loc.dispatchEvent("contextmenu");
	// A tap opens the game's table (Lokesh, 2026-12-06: "the game page
	// should open where the user can select the number of players"), at
	// the tap's address (mode=bots, no start); its START GAME runs the game
	// against bots, and while it plays alone the address says start=1
	// (party.js syncAddress: a reload is a fresh bots game).
	const quickStart = async (pg, id) => {
		const table = await pg.locator(".quick-table .quick-go button").waitFor({ timeout: TIMEOUT }).then(() => true, () => false);
		const at = new URL(pg.url()).searchParams;
		if (!table || at.get("game") !== id || at.get("mode") !== "bots" || at.has("start")) return false;
		await pg.locator(".quick-table .quick-go button").click();
		await pg.waitForFunction((id) => window.__party?.game === id, id, { timeout: TIMEOUT }).catch(() => {});
		const q = new URL(pg.url()).searchParams;
		return q.get("game") === id && q.get("mode") === "bots" && q.get("start") === "1" && (await pg.evaluate((id) => window.__party?.game === id && window.__party.room.getMembers().some((m) => m.id.startsWith("bot_")), id));
	};
	for (const [w, h] of [
		[390, 844],
		[354, 696],
	]) {
		const at = `${w}x${h}`;
		const touch = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true });
		// No counts from the deployed worker or the snapshot: their late arrival
		// reorders Popular (tested on its own, below).
		await touch.route("**/api/stats/summary", (r) => r.abort());
		await touch.route("**/summary.json", (r) => r.abort());
		const tp = await touch.newPage();
		await tp.goto(site.url(ALL));
		await tp.waitForSelector(".game-card:visible");
		await tp.evaluate(() => (window.__samePage = true));
		const tcard = tp.locator('[data-section="popular"] .game-card[data-game="connect4"]');
		await tcard.locator("h3").tap();
		await tp.waitForFunction(() => document.body.dataset.view === "party", null, { timeout: TIMEOUT }).catch(() => {});
		const went = { url: tp.url(), same: await tp.evaluate(() => !!window.__samePage) };
		check(`${at}: one tap on a card opens its table (./?game=connect4&fresh=1&mode=bots), in the page; START GAME runs it against bots`, (await quickStart(tp, "connect4")) && went.same, went);
		check(`${at}: …no two-button choice on the way, and the game is up`, await tp.evaluate(() => !document.querySelector(".party-choice") && !!document.querySelector(".game-frame")));
		await tp.goto(site.url(ALL));
		await tp.waitForSelector(".game-card:visible");
		const isOpen = () => tcard.evaluate((c) => c.classList.contains("is-open"));
		await longPress(tcard);
		const fits = await settled(
			() => tcard.locator(".card-play").evaluateAll((as) => as.map((a) => getComputedStyle(a.parentElement).opacity === "1" && a.getBoundingClientRect()).map((r) => r && { h: Math.round(r.height), right: Math.round(r.right) })),
			(f) => f.every(Boolean),
			3000,
		); // a 0.15 s fade
		check(`${at}: a long press shows a card's two buttons, 44px tall, inside the phone, without leaving the page`, (await isOpen()) && fits.length === 2 && fits.every((f) => f && f.h >= 44 && f.right <= w) && new URL(tp.url()).searchParams.get("tab") === "all", { fits, url: tp.url() });
		await tcard.locator(".card-play", { hasText: "SINGLE PLAYER" }).tap();
		await passTable(tp, TIMEOUT).catch(() => {});
		await tp.waitForFunction(() => !!window.__party?.game, null, { timeout: TIMEOUT }).catch(() => {});
		check(`${at}: …and its SINGLE PLAYER still plays against the bots`, await tp.evaluate(() => window.__party?.game === "connect4" && window.__party.room.getMembers().some((m) => m.id.startsWith("bot_"))), tp.url());
		await tp.goto(site.url(ALL));
		await tp.waitForSelector(".game-card:visible");
		await longPress(tcard);
		// A full-size card (All Games' grid): Popular's compact ones are all
		// buttons when open, with no corner off them. On screen first: a
		// scroll closes an open card.
		const bid = tp.locator('[data-section="rest"] .game-card').first();
		await bid.scrollIntoViewIfNeeded();
		await longPress(bid);
		check(`${at}: …a long press on another card closes the first`, !(await isOpen()));
		await bid.tap({ position: { x: 6, y: 6 } }); // its corner: not one of its buttons
		check(`${at}: …a tap off the buttons of an open card closes it, and stays`, !(await bid.evaluate((c) => c.classList.contains("is-open"))) && new URL(tp.url()).searchParams.get("tab") === "all", tp.url());
		// A swipe up the page, starting on a card: the page scrolls, and no
		// game opens. Real touch events (CDP), as a finger sends them. (All
		// Games' sections are grids that scroll with the page, 2026-12-08.)
		if (!engineSkip(["webkit", "firefox"], `${at}: a swipe up the page that starts on a card`, "a real touch drag is CDP, Chromium only")) {
			await tp.evaluate(() => scrollTo(0, 0));
			const box = await tcard.boundingBox();
			const cdp = await touch.newCDPSession(tp);
			const x = box.x + box.width / 2;
			let y = Math.min(box.y + box.height - 10, h - 20);
			await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
			for (let i = 0; i < 10; i++) {
				y -= 18;
				await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y }] });
				await tp.waitForTimeout(16);
			}
			await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
			await tp.waitForTimeout(600);
			const swiped = { y: await tp.evaluate(() => scrollY), url: tp.url(), view: await tp.evaluate(() => document.body.dataset.view) };
			check(`${at}: a swipe that starts on a card scrolls the page and opens nothing`, swiped.y > 0 && swiped.view === "portal" && new URL(swiped.url).searchParams.get("tab") === "all", swiped);
		}
		// The same for a click that ends a scroll: the page moved under the
		// pointer between its down and its click (a slow swipe a browser
		// still reports as a click).
		const dragged = await tp.evaluate(() => {
			scrollTo(0, 0);
			const c = document.querySelector('[data-section="popular"] .game-card[data-game="connect4"]');
			const at = c.getBoundingClientRect();
			const opt = { bubbles: true, clientX: at.left + 20, clientY: at.top + 20, pointerType: "touch" };
			c.dispatchEvent(new PointerEvent("pointerdown", opt));
			const from = scrollY;
			scrollBy(0, 120);
			const moved = scrollY - from;
			c.dispatchEvent(new MouseEvent("click", { ...opt, detail: 1, clientX: at.left + 22 }) /* a tap's click: detail 1 */);
			c.dispatchEvent(new PointerEvent("pointerup", opt));
			return { moved, view: document.body.dataset.view };
		});
		await tp.waitForTimeout(300);
		check(`${at}: …and a click that ends a scroll of the page opens nothing`, dragged.moved > 0 && dragged.view === "portal" && (await tp.evaluate(() => document.body.dataset.view)) === "portal", { dragged, url: tp.url() });
		await touch.close();
	}
	// A mouse: a click on the card (off its buttons) does the same, and a
	// drag across it does not.
	await p.goto(site.url(ALL));
	await p.waitForSelector(".game-card:visible");
	const mcard = p.locator('[data-section="popular"] .game-card[data-game="connect4"]');
	const mb = await mcard.boundingBox();
	await p.mouse.move(mb.x + mb.width - 8, mb.y + 8);
	await p.mouse.down();
	await p.mouse.move(mb.x + 8, mb.y + 40, { steps: 6 });
	await p.mouse.up();
	await p.waitForTimeout(300);
	check("a mouse drag across a card opens nothing", (await p.evaluate(() => document.body.dataset.view)) === "portal", p.url());
	await mcard.click({ position: { x: 6, y: 6 } });
	await p.waitForFunction(() => document.body.dataset.view === "party", null, { timeout: TIMEOUT }).catch(() => {});
	check("a mouse click on a card, off its buttons, starts the game against bots", await quickStart(p, "connect4"), p.url());
	await p.goto(site.url(ALL));
	await p.waitForSelector(".game-card:visible");
	// The card's title is its button, named by the game (review,
	// 2026-11-19: the card was a div with a tabindex and no role or name,
	// and Space did nothing).
	const named = p.locator('[data-section="popular"] .game-card[data-game="connect4"]').getByRole("button", { name: "Connect 4", exact: true });
	check("a card's title is a button named by its game", (await named.count()) === 1);
	await named.focus({ timeout: 5000 }).catch(() => {});
	await p.keyboard.press("Enter");
	await p.waitForFunction(() => document.body.dataset.view === "party", null, { timeout: TIMEOUT }).catch(() => {});
	check("…Enter on it starts the game against bots", await quickStart(p, "connect4"), p.url());
	await p.goto(site.url(ALL));
	await p.waitForSelector(".game-card:visible");
	await named.focus({ timeout: 5000 }).catch(() => {});
	await p.keyboard.press(" ");
	await p.waitForFunction(() => document.body.dataset.view === "party", null, { timeout: TIMEOUT }).catch(() => {});
	check("…and so does Space", await quickStart(p, "connect4"), p.url());
	// A click with no pointer behind it (element.click(), assistive tech)
	// always counts, whatever a pointer did before; a pointercancel (a
	// scroll took the gesture) forgets the press.
	for (const [what, mode] of [
		["element.click() after a stray press elsewhere on the card", "click"],
		["a click after a press a scroll cancelled", "cancelled"],
	]) {
		await p.goto(site.url(ALL));
		await p.waitForSelector(".game-card:visible");
		await p.evaluate((mode) => {
			const c = document.querySelector('[data-section="popular"] .game-card[data-game="connect4"]');
			c.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 300, clientY: 300 }));
			if (mode === "click") return c.click();
			c.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true }));
			c.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1, clientX: 12, clientY: 12 }));
		}, mode);
		await p.waitForFunction(() => document.body.dataset.view === "party", null, { timeout: 5000 }).catch(() => {});
		check(`…${what} opens the game`, await quickStart(p, "connect4"), p.url());
	}
	// A press held on a row is let go wherever it ends: a mouse released
	// outside the row (the flag stuck, and the row never redrew again).
	await p.goto(site.url(ALL));
	await p.waitForSelector(".game-card:visible");
	const prow = p.locator('[data-section="popular"] .section-row');
	const pb = await prow.boundingBox();
	await p.mouse.move(pb.x + 30, pb.y + 30);
	await p.mouse.down();
	await p.mouse.move(pb.x + 30, Math.max(2, pb.y - 120), { steps: 4 });
	await p.mouse.up();
	check("a press on a row released outside it lets the row go", (await prow.evaluate((r) => r.dataset.pressed ?? null)) === null);
	// A slow device: the play counts land after a card was long-pressed open.
	// The row is not replaced under the finger (it closed the card, or slid
	// another game beneath it); it is redrawn once the card closes. A tablet's
	// width: on a phone Popular's cards are compact, all buttons when open,
	// with no corner to tap off them.
	{
		const slow = await browser.newContext({ viewport: { width: 900, height: 900 }, hasTouch: true, isMobile: true });
		let release;
		const held = new Promise((r) => (release = r));
		await slow.route("**/api/stats/summary", async (route) => {
			await held;
			await summary(route).catch(() => {});
		});
		await slow.route("**/summary.json", (r) => r.abort());
		const sp = await slow.newPage();
		sp.on("pageerror", pageErr);
		await sp.goto(site.url(ALL));
		await sp.locator('[data-section="popular"] .game-card').first().waitFor({ timeout: TIMEOUT });
		const row = sp.locator('[data-section="popular"] .section-row');
		const before = await row.evaluate((r) => {
			const c = r.querySelector('.game-card[data-game="neon-bid"]');
			c.__tapped = true;
			return { ids: r.dataset.ids, x: r.scrollLeft };
		});
		const bid = sp.locator('[data-section="popular"] .game-card[data-game="neon-bid"]');
		await bid.dispatchEvent("contextmenu"); // a long press
		release();
		await sp.waitForFunction(() => !!localStorage.getItem("neon.plays"), null, { timeout: TIMEOUT });
		await sp.waitForTimeout(400);
		const during = await row.evaluate((r) => ({ ids: r.dataset.ids, x: r.scrollLeft, open: r.querySelector(".game-card.is-open")?.dataset.game ?? null, same: !!r.querySelector('.game-card[data-game="neon-bid"]').__tapped }));
		check("a card long-pressed open stays open when the play counts land late (same card, same row)", during.open === "neon-bid" && during.same && during.ids === before.ids && during.x === before.x, { before, during });
		await bid.tap({ position: { x: 6, y: 6 } }); // its corner: not one of its two buttons
		await sp.waitForFunction(() => document.querySelector('[data-section="popular"] .game-card')?.dataset.game === "undercover", null, { timeout: TIMEOUT }).catch(() => {});
		const after = await row.evaluate((r) => ({ ids: r.dataset.ids, x: r.scrollLeft, pending: r.dataset.pending ?? null }));
		check("…closed, the row takes the new order (most played first)", after.ids.startsWith("undercover connect4") && !after.pending, { before, after });
		await slow.close();
	}

	console.log("\nportal: the tabs and the menu on every page");
	// One row: My Games · All Games · Community, and ☰ (Lokesh, 2026-11-15:
	// the buttons above the tabs crowded a phone; 2026-11-26: My Games and
	// All Games "separate tabs"). Only Community has sub-tabs.
	// A device with nothing of its own: ./ is All Games.
	await p.evaluate(() => localStorage.removeItem("neon.recent"));
	const SUBS = { Community: "Collections,Contributors,Recent Changes" };
	for (const [page, tab, sub] of [
		["index.html", "All Games", null],
		["./?page=games&tab=mine", "My Games", null],
		["./?page=games&tab=all", "All Games", null],
		["./?page=contributors", "Community", "Contributors"],
		["./?page=collections", "Community", "Collections"],
		["./?page=changes", "Community", "Recent Changes"],
		["./?page=leaderboards", "Leaderboards", null],
		["./?page=contribute", null, null],
		["./?page=profile", null, null],
		["./?page=feedback", null, null],
	]) {
		await p.goto(site.url(page));
		await p.locator("[data-nav] .site-menu-list").waitFor({ state: "attached", timeout: TIMEOUT }); // nav.js's row, not the static first frame's
		const read = () =>
			p.evaluate(() => {
				const box = (s) => document.querySelector(s)?.getBoundingClientRect();
				const list = document.querySelector(".site-menu-list");
				return {
					tabs: [...document.querySelectorAll(".site-tab")].map((t) => t.textContent),
					on: document.querySelector(".site-tab.is-on")?.textContent ?? null,
					subs: [...document.querySelectorAll(".site-subtab")].map((t) => t.textContent),
					subOn: document.querySelector(".site-subtab.is-on")?.textContent ?? null,
					subH: Math.min(...[...document.querySelectorAll(".site-subtab")].map((t) => t.getBoundingClientRect().height)),
					oneRow: new Set([...document.querySelectorAll(".site-tab, .site-menu-btn")].map((n) => Math.round(n.getBoundingClientRect().bottom / 10))).size <= 2 && box(".site-menu-btn").top < box(".site-tab").bottom,
					btn: { w: Math.round(box(".site-menu-btn").width), h: Math.round(box(".site-menu-btn").height), right: Math.round(box(".site-menu-btn").right) },
					open: !list.hidden,
					expanded: document.querySelector(".site-menu-btn").getAttribute("aria-expanded"),
					items: [...list.querySelectorAll(".site-menu-item:not([hidden])")].map((i) => ({ text: i.textContent.trim(), href: i.getAttribute("href"), h: Math.round(i.getBoundingClientRect().height), on: i.classList.contains("is-on") })),
					out: [...document.querySelectorAll("[data-nav] .site-end > :not(.site-menu)")].filter((n) => n.getClientRects().length).length,
					listBox: list.hidden ? null : { left: Math.round(box(".site-menu-list").left), right: Math.round(box(".site-menu-list").right) },
					sideways: document.documentElement.scrollWidth > innerWidth,
					// Links stay links: each inside a listitem, none a listitem itself.
					roles: [...document.querySelectorAll("[data-nav] .site-tab, [data-nav] .site-subtab")].every((a) => !a.hasAttribute("role") && a.parentElement.getAttribute("role") === "listitem" && a.parentElement.parentElement.getAttribute("role") === "list"),
				};
			});
		let nav = await read();
		check(`${page}: tabs My Games · All Games · Community · Leaderboards${tab ? `, on ${tab}` : ""}`, nav.tabs.join() === "My Games,All Games,Community,Leaderboards" && nav.on === tab, nav);
		check(`${page}: ${sub ? `${tab}'s tabs ${SUBS[tab].replace(",", " · ")}, on ${sub}, 44px tall` : "no sub-tabs"}`, sub ? nav.subs.join() === SUBS[tab] && nav.subOn === sub && nav.subH >= 44 : nav.subs.length === 0, nav);
		check(`${page}: every tab a link inside a listitem`, nav.roles, nav);
		check(`${page}: tabs and ☰ in one row, ☰ 44px at the right, closed`, nav.oneRow && nav.btn.w >= 44 && nav.btn.h >= 44 && nav.btn.right > 340 && !nav.open && nav.expanded === "false", nav);
		await p.locator(".site-menu-btn").click();
		nav = await read();
		const texts = nav.items.map((i) => i.text);
		// A phone: everything is in ☰, nothing beside it (lib/nav.js fit).
		check(`${page}: ☰ lists Add your game, Settings, account, Feedback & Suggestions and GitHub, 44px each, inside the phone; nothing else at the right`, nav.open && nav.expanded === "true" && nav.out === 0 && texts.length === 5 && texts[0] === "Add your game" && texts[1] === "Settings" && /^(Sign in|Profile|.+)$/.test(texts[2]) && texts[3] === "Feedback & Suggestions" && texts.at(-1) === "Source on GitHub" && nav.items[0].href === "./?page=contribute" && nav.items[3].href === "./?page=feedback" && nav.items.at(-1).href === "https://github.com/lokeshmohanty/games" && nav.items.every((i) => i.h >= 44) && nav.listBox.left >= 0 && nav.listBox.right <= 390, nav);
		const lit = { "./?page=contribute": "Add your game", "./?page=feedback": "Feedback & Suggestions" }[page] ?? null;
		check(`${page}: ☰ lights ${lit ?? "no entry"}`, nav.items.filter((i) => i.on).map((i) => i.text).join() === (lit ?? ""), nav.items);
		check(`${page}: fits the phone`, !nav.sideways);
		await p.keyboard.press("Escape");
		check(`${page}: Esc closes it, focus back on ☰`, await p.evaluate(() => document.querySelector(".site-menu-list").hidden && document.activeElement === document.querySelector(".site-menu-btn")));
	}

	// Recent Changes (Lokesh, 2026-12-08): newest first, by day; a dot on
	// Community and on its tab while something is newer than this device
	// saw, gone once the page is opened. A first visit has nothing new.
	{
		const dots = () => p.evaluate(() => [...document.querySelectorAll("[data-nav] .site-dot")].map((d) => d.parentElement.dataset.tab).join());
		await p.evaluate(() => localStorage.removeItem("neon.changes.seen"));
		await p.goto(site.url("./?page=collections"));
		await p.locator("[data-nav] .site-tab").first().waitFor({ timeout: TIMEOUT });
		check("Recent Changes: a first visit shows no dot (nothing is new to it)", (await dots()) === "", await dots());
		await p.evaluate(() => localStorage.setItem("neon.changes.seen", "2000-01-01"));
		await p.goto(site.url("./?page=collections"));
		await p.locator("[data-nav] .site-tab").first().waitFor({ timeout: TIMEOUT });
		check("…something newer than last seen: a dot on Community and on Recent Changes", (await dots()) === "community,changes", await dots());
		await p.goto(site.url("./?page=changes"));
		await p.locator(".changes-day li").first().waitFor({ timeout: TIMEOUT });
		await p.evaluate(() => NeonArcade.catalogs);
		const ch = await p.evaluate(() => ({
			days: [...document.querySelectorAll(".changes-day h2")].map((h) => h.textContent),
			items: document.querySelectorAll(".changes-day li").length,
			links: [...document.querySelectorAll(".changes-game")].map((a) => ({ href: a.getAttribute("href"), h: Math.round(a.getBoundingClientRect().height) })),
			small: [...document.querySelectorAll(".view-changes *")].filter((n) => [...n.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim()) && parseFloat(getComputedStyle(n).fontSize) < 12).length,
			sideways: document.documentElement.scrollWidth > innerWidth,
		}));
		check("…the page lists every entry by day, newest first, each game a link to its table (an External Game to its own)", ch.items >= 10 && ch.days.length >= 3 && ch.links.length > 0 && ch.links.every((l) => (l.href.startsWith("./?game=") || l.href.startsWith("./?page=external&id=") || l.href.startsWith("https://")) && l.h >= 44), ch);
		check("…text 12px or more, no sideways scroll", ch.small === 0 && !ch.sideways, ch);
		check("…and opening it clears the dot", (await dots()) === "", await dots());
		await p.goto(site.url("./?page=collections"));
		await p.locator("[data-nav] .site-tab").first().waitFor({ timeout: TIMEOUT });
		check("…and it stays gone", (await dots()) === "", await dots());
	}

	// Recent Changes at a glance, its filter and My Games' notes (Lokesh,
	// 2026-12-11): Today / Yesterday / dates; each entry its subject and
	// kind; **bold** as text, never HTML; &about= narrows (Arcade, My Games,
	// a game, a collection, a maker) and survives a reload; a starred game
	// with an unseen entry has a "New: …" note on its card until seen, and
	// none when Settings turns it off.
	{
		const cc = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
		await cc.addInitScript(() => localStorage.setItem("neon.rs", "http://127.0.0.1:9"));
		await cc.route("**/api/stats/summary", (r) => r.abort());
		const cp = await cc.newPage();
		cp.on("pageerror", pageErr);
		const SEEN_DAY = "2026-12-09";
		await cp.goto(site.url("./?page=contribute"));
		await cp.evaluate((d) => {
			localStorage.setItem("neon.changes.seen", d);
			localStorage.removeItem("neon.changes.seenAbout");
			localStorage.setItem("neon.favs", "[]");
			localStorage.setItem("neon.recent", "[]");
			localStorage.setItem("neon.changes.popup", "0"); // What's new would cover My Games' notes (its own block below)
		}, SEEN_DAY);
		const open = async (q) => {
			await cp.goto(site.url(`./?page=changes${q}`));
			await cp.locator(".changes-filter").waitFor({ timeout: TIMEOUT });
			await cp.evaluate(() => NeonArcade.catalogs);
			await cp.waitForTimeout(100);
		};
		const page = () =>
			cp.evaluate(() => ({
				games: [...document.querySelectorAll(".changes-item")].map((li) => li.dataset.game),
				days: [...document.querySelectorAll(".changes-day h2")].map((h) => h.textContent),
				about: new URL(location.href).searchParams.get("about"),
				pressed: [...document.querySelectorAll(".changes-filter .filter-chip[aria-pressed=true]")].map((b) => b.dataset.about).join(),
				pick: document.querySelector(".changes-pick")?.value ?? null,
				clear: !!document.querySelector(".changes-filter .filter-clear"),
				sideways: document.documentElement.scrollWidth > innerWidth,
			}));
		// Labels, as a pure function on a fixed day…
		const labels = await cp.evaluate(() => {
			const now = new Date(2026, 11, 11, 9, 30);
			return ["2026-12-11", "2026-12-10", "2026-12-08"].map((d) => NeonArcade.changes.dayLabel(d, now));
		});
		check("Recent Changes: a day is Today, Yesterday, else its date", labels[0] === "Today" && labels[1] === "Yesterday" && /2026/.test(labels[2]) && /8/.test(labels[2]), labels);
		await open("");
		const glance = await cp.evaluate(() => {
			const C = NeonArcade.changes;
			const KIND = { new: "New", improved: "Improved", fixed: "Fixed" };
			const items = [...document.querySelectorAll(".changes-item")];
			const list = C.list();
			return {
				days: [...document.querySelectorAll(".changes-day h2")].map((h) => h.textContent),
				want: [...new Set(list.map((c) => c.date))].map((d) => C.dayLabel(d)),
				count: items.length,
				entries: list.length,
				kinds: items.every((li, i) => !list[i].kind || li.querySelector(".changes-kind")?.textContent === KIND[list[i].kind]),
				withKind: document.querySelectorAll(".changes-kind").length,
				kindsKnown: [...document.querySelectorAll(".changes-kind")].every((k) => ["new", "improved", "fixed"].includes(k.dataset.kind)),
				subjects: items.every((li) => li.querySelector(".changes-head > .changes-game, .changes-head > .changes-arcade")),
				thumbs: items.filter((li) => li.dataset.game).every((li) => li.querySelector(".changes-game .changes-thumb")),
				fresh: items.map((li, i) => [li.classList.contains("is-new"), list[i].date > "2026-12-09"]).every(([a, b]) => a === b),
				freshLabel: document.querySelectorAll(".changes-item.is-new .changes-new").length === document.querySelectorAll(".changes-item.is-new").length,
				strong: document.querySelectorAll(".changes-text strong").length,
				stray: document.querySelectorAll(".changes-text *:not(strong)").length,
				noMarks: ![...document.querySelectorAll(".changes-text")].some((p) => p.textContent.includes("**")),
				small: [...document.querySelectorAll(".view-changes *")].filter((n) => [...n.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim()) && n.getClientRects().length && parseFloat(getComputedStyle(n).fontSize) < 12).length,
				sideways: document.documentElement.scrollWidth > innerWidth,
				taps: [...document.querySelectorAll(".changes-game, .changes-filter button, .changes-pick")].filter((n) => n.getClientRects().length).every((n) => n.getBoundingClientRect().height >= 44),
			};
		});
		check("…the days labelled so, newest first", glance.days.join("|") === glance.want.join("|"), { days: glance.days.slice(0, 4), want: glance.want.slice(0, 4) });
		check("…every entry shown, each with its subject (a game's thumbnail and name, or Arcade)", glance.count === glance.entries && glance.subjects && glance.thumbs, glance);
		check("…each kind tagged New, Improved or Fixed (every entry has one)", glance.kinds && glance.kindsKnown && glance.withKind === glance.entries, glance);
		check("…what was new to this device marked, and only that", glance.fresh && glance.freshLabel, glance);
		check("…**bold** drawn as <strong>, no marks left, nothing else made of the text", glance.strong > 0 && glance.stray === 0 && glance.noMarks, glance);
		check("…12px text or more, 44px taps, no sideways scroll at 390x844", glance.small === 0 && glance.taps && !glance.sideways, glance);
		const inject = await cp.evaluate(() => {
			const C = NeonArcade.changes;
			const box = document.createElement("p");
			box.append(...C.textNodes('<img src=x onerror="window.__pwned=1"> **<b>bold</b>** and <script>window.__pwned=1</script>'));
			document.body.append(box);
			const out = { elements: [...box.querySelectorAll("*")].map((n) => n.tagName), strong: box.querySelector("strong")?.textContent, text: box.textContent, segs: C.segments("a **b** c").map((s) => `${s.bold ? "B" : "-"}${s.text}`).join("|") };
			box.remove();
			return out;
		});
		await cp.waitForTimeout(100);
		check("…emphasis can't inject HTML: tags stay text, only <strong> is made", inject.elements.join() === "STRONG" && inject.strong === "<b>bold</b>" && inject.text.includes("<img") && inject.segs === "-a |Bb|- c" && !(await cp.evaluate(() => window.__pwned)), inject);

		// The filter: each narrows to what it is about (worked out here from the
		// catalog, not by lib/changes.js), is in the address, and survives a reload.
		const want = (about) =>
			cp.evaluate((about) => {
				const cat = new Map([...(NeonArcade.CATALOG ?? []), ...(NeonArcade.UNLISTED ?? [])].map((g) => [g.id, g]));
				const repo = (id) => (id.startsWith("ext:") ? "external" : String(cat.get(id)?.repo ?? "").replace(/^https:\/\/github\.com\//, ""));
				const my = new Set(JSON.parse(localStorage.getItem("neon.favs") ?? "[]"));
				const [type, value] = about === "platform" || about === "mine" ? [about, null] : [about.slice(0, about.indexOf(":")), about.slice(about.indexOf(":") + 1)];
				return NeonArcade.CHANGES.filter((c) =>
					type === "platform" ? c.game === null : type === "mine" ? my.has(c.game) : type === "game" ? c.game === value : type === "collection" ? !!c.game && repo(c.game) === value : !!c.game && !c.game.startsWith("ext:") && cat.get(c.game)?.author === value,
				).map((c) => c.game ?? "");
			}, about);
		await cp.evaluate(() => localStorage.setItem("neon.favs", JSON.stringify(["lokeshmohanty/guess-what", "neon-bid"])));
		const total = glance.entries;
		for (const about of ["platform", "mine", "game:lokeshmohanty/ludo", "collection:lokeshmohanty/games", "collection:external", "collection:lokeshmohanty/card-games", "collection:rajarshi99/locale-chess", "by:rajarshi99", "by:lokeshmohanty"]) {
			const w = await want(about);
			await open(`&about=${encodeURIComponent(about)}`);
			let got = await page();
			const chipOrPick = about === "platform" || about === "mine" ? got.pressed === about && got.pick === "" : got.pick === about && got.pressed === "";
			check(`filter ${about}: only its ${w.length} entries (of ${total}), the control showing it, CLEAR offered`, w.length > 0 && w.length < total && got.games.join() === w.join() && chipOrPick && got.clear && !got.sideways, { got: got.games.length, want: w.length, pressed: got.pressed, pick: got.pick });
			await cp.reload();
			await cp.locator(".changes-filter").waitFor({ timeout: TIMEOUT });
			await cp.evaluate(() => NeonArcade.catalogs);
			await cp.waitForTimeout(100);
			got = await page();
			check(`filter ${about}: …the same after a reload (the address keeps it)`, got.about === about && got.games.join() === w.join(), { about: got.about, got: got.games.length });
		}
		// By hand: a chip, the select, CLEAR.
		await open("");
		await cp.locator('.changes-filter .filter-chip[data-about="platform"]').click();
		let got = await page();
		check("tapping Arcade narrows to the arcade's own entries and puts about=platform in the address", got.about === "platform" && got.games.every((g) => g === "") && got.games.length > 0, got.about);
		await cp.locator(".changes-pick").selectOption("game:neon-bid");
		got = await page();
		check("…picking a game in the select takes its place (about=game:neon-bid)", got.about === "game:neon-bid" && got.pressed === "" && got.games.length > 0 && got.games.every((g) => g === "neon-bid"), got);
		await cp.locator(".changes-filter .filter-clear").click();
		got = await page();
		check("…CLEAR shows everything again, the address without about", got.about === null && got.games.length === total && !got.clear, got.about);
		const links = await cp.evaluate(() => [...document.querySelectorAll(".changes-game")].map((a) => a.getAttribute("href")));
		check("…each game's name a link to it", links.length > 0 && links.every((h) => h.startsWith("./?game=") || h.startsWith("./?page=external&id=") || /^https:\/\//.test(h)), links.slice(0, 3));

		// News links on Collections and Contributors.
		await cp.goto(site.url("./?page=collections"));
		await cp.locator(".collection").first().waitFor({ timeout: TIMEOUT });
		await cp.evaluate(() => NeonArcade.catalogs);
		const colNews = await cp.evaluate(() => [...document.querySelectorAll(".collection [data-news]")].map((a) => a.getAttribute("href")));
		check("Collections: NEWS links to Recent Changes about a collection", colNews.includes("./?page=changes&about=collection%3Alokeshmohanty%2Fgames") && colNews.includes("./?page=changes&about=collection%3Aexternal"), colNews);
		await cp.goto(site.url("./?page=contributors"));
		await cp.locator(".person").first().waitFor({ timeout: TIMEOUT });
		const byNews = await cp.evaluate(() => [...document.querySelectorAll(".person [data-news]")].map((a) => a.getAttribute("href")));
		check("Contributors: NEWS links to Recent Changes about their games", byNews.includes("./?page=changes&about=by%3Alokeshmohanty"), byNews);

		// My Games: the note on a starred game with an unseen entry.
		const fav = "lokeshmohanty/guess-what";
		const notes = () =>
			cp.evaluate(() => ({
				notes: [...document.querySelectorAll('[data-section="favs"] .card-news')].map((n) => ({ game: n.closest(".game-card, .ext-item")?.dataset.game ?? n.closest(".ext-item")?.dataset.extItem, text: n.textContent, href: n.getAttribute("href"), h: Math.round(n.getBoundingClientRect().height), fs: parseFloat(getComputedStyle(n).fontSize) })),
				dot: [...document.querySelectorAll("[data-nav] .site-dot")].map((d) => d.parentElement.dataset.tab).join(),
				sideways: document.documentElement.scrollWidth > innerWidth,
			}));
		const mine = async () => {
			await cp.goto(site.url("./?page=games&tab=mine"));
			await cp.locator('[data-section="favs"] .game-card').first().waitFor({ timeout: TIMEOUT });
			await cp.evaluate(() => NeonArcade.catalogs);
			await cp.waitForTimeout(150);
			return notes();
		};
		await cp.evaluate((d) => {
			localStorage.setItem("neon.changes.seen", d);
			localStorage.removeItem("neon.changes.seenAbout");
			localStorage.setItem("neon.favs", JSON.stringify(["lokeshmohanty/guess-what", "neon-bid", "connect4", "ext:openfront"]));
			localStorage.removeItem("neon.changes.notify");
		}, SEEN_DAY);
		const newest = await cp.evaluate((id) => NeonArcade.changes.plain(NeonArcade.CHANGES.find((c) => c.game === id).text), fav);
		let n = await mine();
		const gw = n.notes.find((x) => x.game === fav);
		check("My Games: a starred game with an unseen entry says New: and its words on its card, a link to its news", !!gw && gw.text === `New: ${newest}` && gw.href === `./?page=changes&about=${encodeURIComponent(`game:${fav}`)}` && gw.h >= 44 && gw.fs >= 12, n);
		check("…an External Game in My Games too (ext:openfront)", n.notes.some((x) => x.game === "openfront"), n.notes.map((x) => x.game));
		const noted = await cp.evaluate((d) => [...new Set(NeonArcade.CHANGES.filter((c) => c.date > d && JSON.parse(localStorage.getItem("neon.favs")).includes(c.game)).map((c) => c.game.replace(/^ext:/, "")))].sort().join(), SEEN_DAY);
		check("…a note on each starred game with something unseen, and on no other", n.notes.map((x) => x.game).sort().join() === noted, { notes: n.notes.map((x) => x.game), noted });
		check("…the dot on Community too, and no sideways scroll", n.dot === "community" && !n.sideways, n);
		if (process.env.NEON_SHOTS) await cp.screenshot({ path: `${process.env.NEON_SHOTS}/mygames-note.png` });
		await cp.locator(`[data-section="favs"] .game-card[data-game="${fav}"] .card-news`).click();
		await cp.waitForURL(/page=changes/, { timeout: TIMEOUT });
		await cp.locator(".changes-item").first().waitFor({ timeout: TIMEOUT });
		got = await page();
		check("…tapping it opens Recent Changes about that game", got.about === `game:${fav}` && got.games.length > 0 && got.games.every((g) => g === fav), got);
		n = await mine();
		check("…and back on My Games its note is gone (seen), the others' stay, and so does the dot", !n.notes.some((x) => x.game === fav) && n.notes.some((x) => x.game === "neon-bid") && n.dot === "community", n);
		// Shown on Recent Changes (everything): every note goes.
		await open("");
		n = await mine();
		check("…once Recent Changes has shown everything, no note and no dot", n.notes.length === 0 && n.dot === "", n);
		// The setting: on by default, Off in Settings takes the notes away.
		await cp.evaluate((d) => {
			localStorage.setItem("neon.changes.seen", d);
			localStorage.removeItem("neon.changes.seenAbout");
		}, SEEN_DAY);
		n = await mine();
		check("Settings: on by default (notes shown)", n.notes.length > 0, n.notes.length);
		await cp.locator(".site-menu-btn").click();
		await cp.locator(".site-menu-item.acct-theme").click();
		const sw = cp.locator('dialog.neon-sheet [data-setting="changes-off"]');
		await sw.waitFor({ timeout: TIMEOUT });
		const label = await cp.locator("dialog.neon-sheet").textContent();
		await sw.click();
		await cp.keyboard.press("Escape");
		n = await notes();
		check("…“Tell me about changes to My Games” Off takes the notes away at once", label.includes("Tell me about changes to My Games") && n.notes.length === 0, n.notes.length);
		n = await mine();
		check("…and they stay away (kept on this device), while the dot still says something is new", n.notes.length === 0 && n.dot === "community" && (await cp.evaluate(() => localStorage.getItem("neon.changes.notify"))) === "0", n);
		await cc.close();
	}

	// What's new (Lokesh, 2026-12-11): opening the arcade with Recent
	// Changes this device has not seen shows them in a sheet, My Games'
	// first, at most six and "+N more"; never to a first-time visitor, never
	// over a game, a party or Recent Changes itself, never with the setting
	// off. GOT IT (or SEE ALL, which opens Recent Changes) and it is seen.
	{
		console.log("\nportal: What's new");
		const wc = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
		await wc.addInitScript(() => localStorage.setItem("neon.rs", "http://127.0.0.1:9"));
		await wc.route("**/api/stats/summary", (r) => r.abort());
		const wp = await wc.newPage();
		wp.on("pageerror", (e) => check(`no page error (${e.message})`, false));
		const SEEN_DAY = "2026-12-09";
		const FAV = "neon-bid"; // has entries after SEEN_DAY
		const SHOTS = process.env.NEON_SHOTS; // a folder for screenshots, if set
		const sheet = "dialog.whatsnew-sheet[open]";
		/** Load `q`, the app drawn and the catalogs in; then a moment for the sheet's chunk. */
		const visit = async (q) => {
			await wp.goto(site.url(q));
			await wp.waitForFunction(() => window.NeonArcade?.catalogs, null, { timeout: TIMEOUT });
			await wp.evaluate(() => NeonArcade.catalogs);
			await wp.waitForTimeout(600);
		};
		const unseeAll = () =>
			wp.evaluate(
				([d, fav]) => {
					localStorage.setItem("neon.changes.seen", d);
					localStorage.removeItem("neon.changes.seenAbout");
					localStorage.setItem("neon.favs", JSON.stringify([fav]));
					localStorage.removeItem("neon.changes.popup");
				},
				[SEEN_DAY, FAV],
			);
		const latest = () => wp.evaluate(() => [localStorage.getItem("neon.changes.seen"), NeonArcade.CHANGES[0].date]);

		await visit("./?page=games&tab=all");
		let [seen, top] = await latest();
		check("What's new: a first visit never gets it (everything so far counts as seen)", (await wp.locator(sheet).count()) === 0 && seen === top, { seen, top });

		await unseeAll();
		await visit("./?page=games&tab=all");
		await wp.locator(sheet).waitFor({ timeout: TIMEOUT });
		const s1 = await wp.evaluate((fav) => {
			const d = document.querySelector("dialog.whatsnew-sheet");
			const want = NeonArcade.changes.unseen();
			const items = [...d.querySelectorAll(".whatsnew-list .changes-item")];
			const games = items.map((li) => li.dataset.game || null);
			const mineN = want.filter((c) => c.game === fav).length;
			const r = d.getBoundingClientRect();
			return {
				want: want.length,
				games,
				order: games.every((g, i) => g === (want[i].game ?? null)),
				mineFirst: mineN > 0 && games.slice(0, Math.min(mineN, 6)).every((g) => g === fav),
				more: d.querySelector(".whatsnew-more")?.textContent ?? null,
				title: document.getElementById(d.getAttribute("aria-labelledby"))?.textContent,
				modal: d.matches(":modal"),
				focus: d.contains(document.activeElement) ? document.activeElement.dataset.whatsnew : null,
				subjects: items.every((li) => li.querySelector(".changes-head > .changes-game, .changes-head > .changes-arcade")),
				kinds: items.filter((li) => li.dataset.kind).every((li) => li.querySelector(".changes-kind")),
				noMarks: !items.some((li) => li.querySelector(".changes-text").textContent.includes("**")),
				taps: [...d.querySelectorAll("button, a")].filter((n) => n.getClientRects().length).map((n) => Math.round(n.getBoundingClientRect().height)),
				foot: [...d.querySelectorAll(".whatsnew-foot button")].map((b) => b.getBoundingClientRect().bottom <= innerHeight),
				inside: r.left >= 0 && r.right <= innerWidth,
				sideways: document.documentElement.scrollWidth > innerWidth || d.scrollWidth > d.clientWidth,
				small: [...d.querySelectorAll("*")].filter((n) => [...n.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim()) && n.getClientRects().length && parseFloat(getComputedStyle(n).fontSize) < 12).length,
			};
		}, FAV);
		check("…a returning visitor with unseen changes gets it on opening the arcade: titled, modal, the focus on GOT IT", s1.want > 0 && s1.title === "What's new" && s1.modal && s1.focus === "ok", s1);
		check("…the changes about My Games first, then the rest, at most six, and +N more", s1.order && s1.mineFirst && s1.games.length === Math.min(6, s1.want) && (s1.want > 6 ? s1.more === `+${s1.want - 6} more` : s1.more === null), s1);
		check("…drawn as on Recent Changes: subject, kind, bold as text", s1.subjects && s1.kinds && s1.noMarks, s1);
		check("…inside the phone, no sideways scroll, text 12px or more, every tap 44px, the buttons in view", s1.inside && !s1.sideways && s1.small === 0 && s1.taps.every((h) => h >= 44) && s1.foot.length === 2 && s1.foot.every(Boolean), s1);
		for (const mode of ["dark", "light"]) {
			await wp.evaluate((m) => NeonArcade.theme.set({ mode: m }), mode);
			if (SHOTS) await wp.screenshot({ path: `${SHOTS}/whatsnew-${mode}.png` });
		}
		await wp.locator('[data-whatsnew="ok"]').click();
		await wp.locator("dialog.whatsnew-sheet").waitFor({ state: "detached", timeout: TIMEOUT }); // "close" is a task after close()
		[seen, top] = await latest();
		const dot = await wp.evaluate(() => document.querySelectorAll("[data-nav] .site-dot").length);
		check("…GOT IT closes it and marks everything seen (no dot)", (await wp.locator("dialog.whatsnew-sheet").count()) === 0 && seen === top && dot === 0, { seen, top, dot });
		await visit("./?page=games&tab=all");
		check("…and it does not come back on reload", (await wp.locator(sheet).count()) === 0);

		await unseeAll();
		await visit("./?page=collections");
		await wp.locator(sheet).waitFor({ timeout: TIMEOUT });
		await wp.keyboard.press("Escape");
		await wp.locator("dialog.whatsnew-sheet").waitFor({ state: "detached", timeout: TIMEOUT });
		[seen, top] = await latest();
		check("…on Collections too; Esc closes it, seen as well", (await wp.locator("dialog.whatsnew-sheet").count()) === 0 && seen === top, { seen, top });

		await unseeAll();
		await visit("./?page=leaderboards");
		await wp.locator(sheet).waitFor({ timeout: TIMEOUT });
		await wp.locator('[data-whatsnew="all"]').click();
		await wp.waitForURL(/page=changes/, { timeout: TIMEOUT });
		await wp.locator(".changes-item").first().waitFor({ timeout: TIMEOUT });
		const all = await wp.evaluate(() => ({ dialog: !!document.querySelector("dialog.whatsnew-sheet"), fresh: document.querySelectorAll(".changes-item.is-new").length }));
		[seen, top] = await latest();
		check("…SEE ALL opens Recent Changes, the unseen marked New to you there, and seen", !all.dialog && all.fresh > 0 && seen === top, { ...all, seen, top });

		// Never over a game, a party or Recent Changes itself: it waits for a plain visit.
		for (const q of ["./?game=connect4", "./?party", "./?page=changes", "./?page=games&tab=all&q=ludo"]) {
			await unseeAll();
			await visit(q);
			const n = await wp.locator(sheet).count();
			check(`…not on ${q}`, n === 0, n);
		}
		await unseeAll();
		await visit("./?page=games&tab=mine");
		check("…and on the next plain visit, it shows", (await wp.locator(sheet).count()) === 1);
		await wp.locator('[data-whatsnew="ok"]').click();

		// The setting: on by default; Off in Settings, kept on this device, and it never shows.
		await unseeAll();
		await visit("./?page=changes"); // no sheet here to cover Settings
		await wp.evaluate((d) => localStorage.setItem("neon.changes.seen", d), SEEN_DAY);
		await wp.locator(".site-menu-btn").click();
		await wp.locator(".site-menu-item.acct-theme").click();
		const off = wp.locator('dialog.neon-sheet [data-setting="whatsnew-off"]');
		await off.waitFor({ timeout: TIMEOUT });
		const row = await wp.evaluate(() => {
			const d = document.querySelector("dialog.neon-sheet");
			const rows = [...d.querySelectorAll(".settings-picker .theme-row")].map((r) => r.getAttribute("aria-label"));
			const on = d.querySelector('[data-setting="whatsnew-on"]');
			return { rows, on: on.getAttribute("aria-pressed"), h: Math.round(on.getBoundingClientRect().height) };
		});
		const at = row.rows.indexOf("Tell me about changes to My Games");
		check("Settings: “Show what's new when I open the arcade”, On by default, next to the My Games one", at >= 0 && row.rows[at + 1] === "Show what's new when I open the arcade" && row.on === "true" && row.h >= 44, row);
		if (SHOTS) await wp.screenshot({ path: `${SHOTS}/whatsnew-setting.png` });
		await off.click();
		await wp.keyboard.press("Escape");
		const stored = await wp.evaluate(() => localStorage.getItem("neon.changes.popup"));
		await visit("./?page=games&tab=all");
		const n = await wp.locator(sheet).count();
		const still = await wp.evaluate(() => NeonArcade.changes.unseen().length);
		check("…Off is kept on this device, and the sheet never shows (though changes are unseen)", stored === "0" && n === 0 && still > 0, { stored, n, still });
		await wc.close();
	}

	// Collections and Contributors: a search behind a 🔍 (Lokesh, 2026-12-08:
	// "a small search button clicking which displays the search bar").
	for (const [page, card, word] of [["collections", ".collection", "ludo"], ["contributors", ".person", "ludo"]]) {
		await p.goto(site.url(`./?page=${page}`));
		await p.locator(`${card}`).first().waitFor({ timeout: TIMEOUT });
		await p.evaluate(() => NeonArcade.catalogs);
		const all = await p.locator(card).count();
		const btn = await p.locator(".find-open").boundingBox();
		check(`${page}: a 🔍 44px beside the heading; no search box until it is pressed`, btn && btn.width >= 44 && btn.height >= 44 && (await p.locator(".find-bar").isHidden()), btn);
		await p.locator(".find-open").click();
		check(`${page}: …pressed, the box shows with the focus in it`, (await p.locator(".find-bar").isVisible()) && (await p.evaluate(() => document.activeElement?.classList.contains("find-input"))));
		await p.keyboard.type(word);
		const shown = await p.locator(`${card}:not([hidden])`).count();
		check(`${page}: …typing keeps only what matches (a game's name finds its ${page === "collections" ? "collection" : "contributor"}), and the address keeps it`, shown >= 1 && shown <= all && new URL(p.url()).searchParams.get("q") === word, { shown, all, url: p.url() });
		await p.locator(".find-input").fill("zzzz-nothing");
		check(`${page}: …nothing matching says so`, (await p.locator(".find-none:not([hidden])").count()) === 1 && (await p.locator(`${card}:not([hidden])`).count()) === 0);
		await p.keyboard.press("Escape");
		check(`${page}: …Esc clears and closes it: everything again, the address without q`, (await p.locator(".find-bar").isHidden()) && (await p.locator(`${card}:not([hidden])`).count()) === all && !new URL(p.url()).searchParams.has("q"));
		await p.goto(site.url(`./?page=${page}&q=${word}`));
		await p.locator(`${card}`).first().waitFor({ state: "attached", timeout: TIMEOUT });
		await p.evaluate(() => NeonArcade.catalogs);
		check(`${page}: …and a link with q opens it searched`, (await p.locator(".find-bar").isVisible()) && (await p.locator(".find-input").inputValue()) === word && (await p.locator(`${card}:not([hidden])`).count()) >= 1);
	}
	await p.goto(site.url(ALL));
	await p.locator("[data-nav] .site-menu-list").waitFor({ state: "attached", timeout: TIMEOUT }); // not the static first frame's ☰
	await p.locator("[data-nav] .site-menu-btn").click();
	await p.mouse.click(200, 600);
	check("a tap outside closes the menu", await p.evaluate(() => document.querySelector(".site-menu-list")?.hidden === true));
	await p.waitForTimeout(300);
	check("…and does nothing else: the game card under it stays shut", (await p.evaluate(() => document.body.dataset.view)) === "portal", p.url());
	await p.locator("[data-nav] .site-menu-btn").click();
	await p.locator("[data-nav] .site-tab", { hasText: "Community" }).click();
	await p.waitForTimeout(300);
	check("…nor a link it lands on (Community)", (await p.evaluate(() => document.body.dataset.view)) === "portal" && new URL(p.url()).searchParams.get("page") !== "collections", p.url());

	console.log("\nportal: the row as the window narrows (⚙ and you fold into ☰ one by one)");
	// Lokesh, 2026-12-11: Settings and your chip come out of ☰ when there is
	// room, Settings folding first; Add your game, Feedback & Suggestions and
	// GitHub stay in ☰. One window, resized, so lib/nav.js's ResizeObserver
	// refolds it; signed out and signed in (a stubbed server on 127.0.0.1:9,
	// never production), with a friend request waiting.
	{
		const SHOTS = process.env.NEON_SHOTS ?? null;
		const SIZES = [[1280, 800], [768, 1024], [640, 800], [390, 844], [1280, 800]];
		// What shows beside ☰ at each width (measured with the self-hosted fonts).
		const WANT = { out: { 1280: "settings,signin", 768: "settings,signin", 640: "signin", 390: "" }, in: { 1280: "settings,me", 768: "settings,me", 640: "me", 390: "" } };
		for (const who of ["out", "in"]) {
			const wc = await browser.newContext({ viewport: { width: 1280, height: 800 } });
			await wc.addInitScript((signed) => {
				localStorage.setItem("neon.rs", "http://127.0.0.1:9");
				if (signed) localStorage.setItem("neon.token", "test-token");
			}, who === "in");
			await wc.route("http://127.0.0.1:9/**", (r) => {
				const path = new URL(r.request().url()).pathname;
				const body = path === "/api/me" ? { id: "acct-ana", name: "Ana Lima", friendCode: "ABCDEFGH" } : path === "/api/friends" ? { friends: [], incoming: [{ id: "acct-kit", name: "Kit" }], outgoing: [], blocked: [] } : null;
				return r.fulfill({ status: body ? 200 : 404, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: JSON.stringify(body ?? { error: "not here" }) });
			});
			await wc.route("**/api/stats/summary", (r) => r.abort());
			const wp = await wc.newPage();
			wp.on("pageerror", pageErr);
			await wp.goto(site.url(ALL));
			await wp.locator("[data-nav] .site-menu-list").waitFor({ state: "attached", timeout: TIMEOUT });
			if (who === "in") {
				await wp.locator("[data-nav] .site-chip .site-menu-name", { hasText: "Ana Lima" }).waitFor({ state: "attached", timeout: TIMEOUT });
				await wp.waitForFunction(() => document.querySelector("[data-nav] .site-badge"), null, { timeout: TIMEOUT });
			}
			await wp.evaluate(() => document.fonts.ready);
			for (const [w, h] of SIZES) {
				await wp.setViewportSize({ width: w, height: h });
				await wp.waitForTimeout(250);
				const R = await wp.evaluate(() => {
					const r = (n) => n.getBoundingClientRect();
					const shown = (n) => n.getClientRects().length > 0;
					const row = document.querySelector("[data-nav] .site-row");
					const tabs = row.querySelector(".site-tabs");
					const menuBtn = row.querySelector(".site-menu-btn");
					const outs = [...row.querySelectorAll(".site-end > [data-fold]")].filter(shown);
					const name = (n) => (n.classList.contains("site-settings") ? "settings" : n.classList.contains("acct-signin") ? "signin" : "me");
					const inMenu = [...row.querySelectorAll(".site-menu-item")].filter((n) => !n.hidden).map((n) => n.textContent.trim());
					const right = [...outs, menuBtn].map(r);
					const tabBoxes = [...tabs.querySelectorAll(".site-tab")].map(r);
					const focusables = [...row.querySelectorAll(".site-tab, .site-end > [data-fold], .site-menu-btn")].filter(shown).map(r);
					const meOut = row.querySelector(".site-end > .acct-me");
					const meIn = row.querySelector(".site-menu-item.acct-me");
					return {
						out: outs.map(name).join(),
						inMenu,
						sideways: document.documentElement.scrollWidth > innerWidth,
						// One row: every tab whole, nothing over anything, all on one line.
						tabsWhole: tabs.scrollWidth <= tabs.clientWidth + 1 && !tabs.classList.contains("fade-end"),
						apart: right.every((b, i) => i === 0 || right[i - 1].right <= b.left + 0.5) && (right[0]?.left ?? 0) >= r(tabs).right - 0.5 && tabBoxes.at(-1).right <= r(tabs).right + 0.5,
						oneLine: right.every((b) => b.top < tabBoxes[0].bottom && b.bottom > tabBoxes[0].top) && tabBoxes.every((b) => Math.abs(b.top - tabBoxes[0].top) < 1),
						inside: right.every((b) => b.right <= innerWidth - 15),
						taps: right.every((b) => b.height >= 44 && b.width >= 44),
						// Focus goes left to right: the order on screen is the order in the page.
						ltr: focusables.every((b, i) => i === 0 || focusables[i - 1].left < b.left),
						trophy: getComputedStyle(tabs.querySelector('[data-tab="leaderboards"] svg')).display !== "none",
						settingsLabel: row.querySelector(".site-settings")?.getAttribute("aria-label"),
						badge: { chip: meOut && shown(meOut) ? (meOut.querySelector(".site-badge")?.textContent ?? null) : null, menu: menuBtn.querySelector(".site-badge")?.textContent ?? null, entry: meIn && !meIn.hidden ? (meIn.querySelector(".site-badge")?.textContent ?? null) : null, label: menuBtn.getAttribute("aria-label") },
					};
				});
				const want = WANT[who][w];
				const at = `${w}x${h} signed ${who}`;
				check(`${at}: ${want ? want.replace(",", " and ") : "nothing"} beside ☰${w === 640 ? " (Settings folded first)" : ""}`, R.out === want, R);
				const folded = { settings: "Settings", signin: "Sign in", me: "Ana Lima" };
				const wantMenu = ["Add your game", ...["settings", who === "in" ? "me" : "signin"].filter((k) => !want.split(",").includes(k)).map((k) => folded[k]), "Feedback & Suggestions", "Source on GitHub"];
				check(`${at}: ☰ holds Add your game, Feedback & Suggestions, GitHub and only what is folded`, R.inMenu.map((t) => t.replace(/\d+$/, "")).join() === wantMenu.join(), R.inMenu);
				check(`${at}: one row, every tab whole, nothing overlapping, inside the gutter, no sideways scroll`, !R.sideways && R.tabsWhole && R.apart && R.oneLine && R.inside, R);
				check(`${at}: 44px targets, focus order left to right, Leaderboards ${w <= 390 ? "a trophy" : "in words"}`, R.taps && R.ltr && R.trophy === (w <= 390), R);
				if (want.includes("settings")) check(`${at}: ⚙ is labelled Settings`, R.settingsLabel === "Settings", R.settingsLabel);
				if (who === "in") {
					const chipOut = want.includes("me");
					check(`${at}: the friend-request count on ${chipOut ? "your chip, not ☰" : "☰ and your entry in it"}`, chipOut ? R.badge.chip === "1" && R.badge.menu === null && R.badge.label === "Menu" : R.badge.chip === null && R.badge.menu === "1" && R.badge.entry === "1" && R.badge.label === "Menu, 1 friend request", R.badge);
				}
				if (SHOTS) await wp.screenshot({ path: `${SHOTS}/row-${who}-${w}.png` });
			}
			// The row's own buttons do what their ☰ entries do.
			await wp.setViewportSize({ width: 1280, height: 800 });
			await wp.waitForTimeout(250);
			await wp.locator("[data-nav] .site-end > .site-settings").click();
			check(`signed ${who}: ⚙ opens the Settings sheet`, await wp.locator("dialog.neon-sheet h2", { hasText: "Settings" }).isVisible({ timeout: TIMEOUT }).catch(() => false));
			await wp.keyboard.press("Escape");
			if (who === "out") {
				await wp.locator("[data-nav] .site-end > .acct-signin").click();
				check("signed out: Sign in, in the row, opens the sign-in choice", await wp.locator("dialog.neon-sheet").isVisible({ timeout: TIMEOUT }).catch(() => false));
				await wp.keyboard.press("Escape");
			} else {
				await wp.locator("[data-nav] .site-end > .acct-me").click();
				await wp.waitForFunction(() => document.body.dataset.view === "profile" && document.querySelector('[data-nav][data-page="profile"] .site-end > .acct-me'), null, { timeout: TIMEOUT }).catch(() => {});
				const lit = await wp.evaluate(() => ({ view: document.body.dataset.view, on: document.querySelector("[data-nav] .site-end > .acct-me")?.classList.contains("is-on") }));
				check("signed in: your chip opens your profile, and is lit there", lit.view === "profile" && lit.on === true, lit);
			}
			// ☰ keeps its keys at any width: Esc closes it, focus back on it.
			await wp.locator("[data-nav] .site-menu-btn").click();
			const first = await wp.evaluate(() => document.activeElement?.textContent.trim());
			await wp.keyboard.press("Escape");
			check(`signed ${who}, 1280: ☰ opens on its first entry (Add your game), Esc closes it, focus back on ☰`, first === "Add your game" && (await wp.evaluate(() => document.querySelector("[data-nav] .site-menu-list").hidden && document.activeElement === document.querySelector("[data-nav] .site-menu-btn"))), first);
			await wc.close();
		}
	}

	console.log("\nportal: Leaderboards signed out, and Feedback & Suggestions");
	{
		await p.goto(site.url("./?page=leaderboards&tab=groups"));
		const why = p.locator('.view-leaderboards [data-section="signin"]');
		await why.waitFor({ timeout: TIMEOUT });
		await why.locator("button", { hasText: "SIGN IN" }).click();
		check("Leaderboards signed out: says what it is and offers SIGN IN (the sign-in choice)", (await p.locator("dialog.neon-sheet").isVisible()) && /group/i.test(await why.textContent()) && !(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth)));
		await p.keyboard.press("Escape");

		// The link: pure, so every case is checked here (lib/feedback-page.js).
		await p.goto(site.url("./?page=feedback&game=connect4"));
		await p.locator("[data-go]").waitFor({ timeout: TIMEOUT });
		const L = await p.evaluate(() => {
			const f = NeonArcade.feedbackLink;
			const read = (x) => {
				const u = new URL(x.url);
				return { ...x, path: u.pathname, q: Object.fromEntries(u.searchParams) };
			};
			const own = NeonArcade.CATALOG.find((g) => g.id === "connect4");
			const ludo = { id: "lokeshmohanty/ludo", title: "Ludo", repo: "https://github.com/lokeshmohanty/web-games" };
			const rummy = { id: "lokeshmohanty/rummy", title: "Rummy", repo: "https://github.com/lokeshmohanty/card-games" };
			const odd = "A & B? #1 = 100% ünï 😀 +";
			return {
				platformBug: read(f({ kind: "bug", title: "It froze", body: "Tapped twice.", env: ["Device / browser: X"] })),
				platformIdea: read(f({ kind: "idea", title: "Dark mode", body: "Please." })),
				own: read(f({ game: own, kind: "idea", title: "More colours", body: "" })),
				webIdea: read(f({ game: ludo, kind: "idea", title: "Faster dice", body: "b" })),
				cardBug: read(f({ game: rummy, kind: "bug", title: "Card vanished", body: "c", env: ["About: Rummy"] })),
				odd: read(f({ kind: "bug", title: odd, body: odd })),
				oddRaw: f({ kind: "bug", title: odd, body: odd }).url,
				long: (() => {
					const x = f({ kind: "bug", title: "Long", body: "😀ab".repeat(4000), env: ["Device / browser: X"] });
					let whole = true;
					try {
						decodeURIComponent(x.url);
					} catch {
						whole = false;
					}
					return { ...read(x), len: x.url.length, whole };
				})(),
			};
		});
		check("Feedback link: the arcade, something broken → an issue on lokeshmohanty/games labelled bug, the device lines at the end", L.platformBug.path === "/lokeshmohanty/games/issues/new" && L.platformBug.q.title === "It froze" && L.platformBug.q.body === "Tapped twice.\n\n---\nDevice / browser: X" && L.platformBug.q.labels === "bug" && L.platformBug.where === "issue", L.platformBug);
		check("…the arcade, a suggestion → a discussion in Ideas", L.platformIdea.path === "/lokeshmohanty/games/discussions/new" && L.platformIdea.q.category === "ideas" && L.platformIdea.q.title === "Dark mode" && !("labels" in L.platformIdea.q), L.platformIdea);
		check("…one of the arcade's own games → a discussion in Game feedback, the game named in the title", L.own.path === "/lokeshmohanty/games/discussions/new" && L.own.q.category === "game-feedback" && L.own.q.title === "Connect 4: More colours", L.own);
		check("…a web-games game's suggestion → an issue on lokeshmohanty/web-games labelled enhancement (no Discussions there)", L.webIdea.path === "/lokeshmohanty/web-games/issues/new" && L.webIdea.q.title === "Suggestion: Ludo: Faster dice" && L.webIdea.q.labels === "enhancement" && L.webIdea.where === "issue", L.webIdea);
		check("…a card-games game, broken → an issue on lokeshmohanty/card-games", L.cardBug.path === "/lokeshmohanty/card-games/issues/new" && L.cardBug.q.title === "Rummy: Card vanished" && L.cardBug.q.body.endsWith("---\nAbout: Rummy") && L.cardBug.q.labels === "bug", L.cardBug);
		check("…& ? # = % + and emoji encoded: they come back exactly", L.odd.q.title === "A & B? #1 = 100% ünï 😀 +" && L.odd.q.body === "A & B? #1 = 100% ünï 😀 +" && !L.oddRaw.includes("#") && !L.oddRaw.includes(" ") && (L.oddRaw.match(/&/g) ?? []).length === 2, L.oddRaw);
		check("…a text too long for one link is cut to fit (under 7000), never mid-emoji, said in the text, the device lines kept", L.long.len <= 7000 && L.long.cut && L.long.whole && L.long.q.body.includes("cut to fit the link") && L.long.q.body.endsWith("Device / browser: X"), { len: L.long.len, cut: L.long.cut, whole: L.long.whole });

		// The page, at 390x844: the game preselected, the template, the link.
		const before = await p.evaluate(() => ({ about: document.querySelector("[data-about]").value, href: document.querySelector("[data-go]").href, target: document.querySelector("[data-go]").target, rel: document.querySelector("[data-go]").rel }));
		check("Feedback page: &game=connect4 preselects Connect 4; CONTINUE ON GITHUB opens a new tab (noopener)", before.about === "connect4" && before.href.startsWith("https://github.com/lokeshmohanty/games/discussions/new?category=game-feedback") && before.target === "_blank" && before.rel === "noopener", before);
		await p.locator(".fb-kind", { hasText: "Something's broken" }).click();
		await p.locator(".fb-title").fill("Board & pieces");
		const bug = await p.evaluate(() => ({ text: document.querySelector(".fb-body-input").value, q: Object.fromEntries(new URL(document.querySelector("[data-go]").href).searchParams) }));
		check("…Something's broken: the template to fill, an issue with the game, device and arcade added", /What happened\?/.test(bug.text) && /What did you expect\?/.test(bug.text) && bug.q.title === "Connect 4: Board & pieces" && bug.q.body.includes(`Device / browser: ${await p.evaluate(() => navigator.userAgent)}`) && bug.q.body.includes("About: Connect 4 (connect4)") && /Arcade: http/.test(bug.q.body), bug);
		await p.locator(".fb-find").fill("zzzz");
		const filtered = await p.evaluate(() => [...document.querySelectorAll("[data-about] option")].map((o) => o.value));
		await p.locator(".fb-find").fill("");
		await p.locator("[data-about]").selectOption("");
		const arcade = await p.evaluate(() => new URL(document.querySelector("[data-go]").href).pathname);
		check("…the game list filters as you type (the arcade always there); the arcade sends it to lokeshmohanty/games", filtered[0] === "" && filtered.length <= 2 && arcade === "/lokeshmohanty/games/issues/new", { filtered, arcade });
		const floors = await phoneFloors(p, "[data-feedback]", { exempt: [{ sel: ".fb-kind", tap: 12, why: "a radio inside its 44px label: the label is what is tapped" }] });
		check("…44px taps, 12px text, no sideways scroll at 390x844", floors.measured.taps >= 4 && !floors.taps.length && !floors.text.length && !(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth)), floors);

		// The game's 💬 sheet links here, the game preselected.
		await p.goto(site.url("index.html?game=connect4"));
		await p.locator(".top-feedback").click({ timeout: TIMEOUT });
		await p.locator("dialog.neon-sheet .fb-github").click({ timeout: TIMEOUT });
		await p.locator("[data-go]").waitFor({ timeout: TIMEOUT });
		check("the 💬 sheet's \"Suggest or report on GitHub ↗\" opens Feedback & Suggestions on that game", (await p.locator("[data-about]").inputValue()) === "connect4" && (await p.locator("dialog.neon-sheet").count()) === 0, p.url());
	}

	console.log("\nportal: the old leaderboard addresses land on Leaderboards (2026-12-11), a group they named kept");
	for (const [from, group] of [["./?page=leaderboard", null], ["./?page=leaderboard&game=neon-fission&scope=friends&vs=bots", null], ["./?page=leaderboard&scope=group&group=G1x", "G1x"], ["leaderboard.html", null], ["leaderboard.html?game=connect4&scope=global", null], ["leaderboard.html?group=G2y", "G2y"]]) {
		await p.goto(site.url(from));
		const landed = await p.waitForFunction(() => document.body.dataset.view === "leaderboards", null, { timeout: TIMEOUT }).then(() => true, () => false);
		const u = new URL(p.url());
		const keys = [...u.searchParams.keys()].join();
		check(`${from} → ./?page=leaderboards${group ? `&group=${group}` : ""}, nothing else of the old board kept, no 404`, landed && u.pathname.endsWith("/") && u.searchParams.get("page") === "leaderboards" && (group ? keys === "page,group" && u.searchParams.get("group") === group : keys === "page"), p.url());
	}
	await p.goto(site.url("index.html"));
	await p.locator("[data-nav] .site-menu-list").waitFor({ state: "attached", timeout: TIMEOUT });
	await p.evaluate(() => {
		history.pushState(null, "", "./?page=leaderboard&game=x");
		dispatchEvent(new PopStateEvent("popstate"));
	});
	await p.waitForFunction(() => document.body.dataset.view === "leaderboards", null, { timeout: TIMEOUT }).catch(() => {});
	check("…and so does Back or Forward to one (popstate)", new URL(p.url()).searchParams.get("page") === "leaderboards" && !new URL(p.url()).searchParams.has("game"), p.url());
	for (const [w, h] of [[390, 844], [354, 696]]) {
		const pc = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true });
		const pp = await pc.newPage();
		await pp.goto(site.url("leaderboard.html"));
		await pp.waitForFunction(() => document.body.dataset.view === "leaderboards" && document.querySelector("[data-leaderboards] section"), null, { timeout: TIMEOUT });
		const floors = await phoneFloors(pp, "[data-leaderboards]");
		const sideways = await pp.evaluate(() => document.documentElement.scrollWidth > innerWidth);
		check(`${w}x${h}: where leaderboard.html lands (Leaderboards, signed out) has 44px taps, 12px text, no sideways scroll`, floors.measured.taps > 0 && !floors.taps.length && !floors.text.length && !sideways, { floors, sideways });
		await pc.close();
	}
	await p.goto(site.url(ALL));
	await p.locator("[data-nav] .site-menu-list").waitFor({ state: "attached", timeout: TIMEOUT });
	await p.waitForSelector(".game-card:visible");
	await p.locator("[data-nav] .site-menu-btn").click();
	// A press outside that turned into a scroll (pointercancel): no click
	// comes, so the next real tap is not eaten.
	await p.evaluate(() => {
		const c = document.querySelector('[data-section="popular"] .game-card[data-game="connect4"]');
		c.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 50, clientY: 600 }));
		c.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true }));
	});
	await p.locator('[data-section="popular"] .game-card[data-game="connect4"]').click({ position: { x: 6, y: 6 } });
	await p.waitForFunction(() => document.body.dataset.view === "party", null, { timeout: 5000 }).catch(() => {});
	check("…and a press outside that became a scroll leaves the next tap alone (it opens the game)", await quickStart(p, "connect4"), p.url());
	// A right-click outside sends no click: it closes the menu and the
	// next real click is not eaten (re-review, 2026-11-19).
	await p.goto(site.url(ALL));
	await p.locator("[data-nav] .site-menu-list").waitFor({ state: "attached", timeout: TIMEOUT });
	await p.waitForSelector(".game-card:visible");
	await p.locator("[data-nav] .site-menu-btn").click();
	await p.mouse.click(30, 700, { button: "right" });
	await p.locator('[data-section="popular"] .game-card[data-game="connect4"]').click({ position: { x: 6, y: 6 } });
	await p.waitForFunction(() => document.body.dataset.view === "party", null, { timeout: 5000 }).catch(() => {});
	check("…a right-click outside closes it and leaves the next click alone (it opens the game)", (await p.evaluate(() => document.querySelector(".site-menu-list")?.hidden !== false)) && await quickStart(p, "connect4"), p.url());
	await p.goto(site.url("index.html"));
	await p.locator("[data-nav] .site-menu-list").waitFor({ state: "attached", timeout: TIMEOUT });
	await p.locator(".site-tab", { hasText: "Community" }).click();
	await p.locator(".site-subtab.is-on").waitFor({ timeout: TIMEOUT });
	check("Community opens on Collections", (await p.locator(".site-subtab.is-on").textContent()) === "Collections" && new URL(p.url()).searchParams.get("page") === "collections");
	await p.locator(".site-subtab", { hasText: "Contributors" }).click();
	await p.locator(".person").first().waitFor({ timeout: TIMEOUT });
	check("…and its Contributors tab opens Contributors, Community still on", (await p.locator(".site-subtab.is-on").textContent()) === "Contributors" && (await p.locator(".site-tab.is-on").textContent()) === "Community");

	console.log("\nportal: the bar with the phone's text larger (Firefox)");
	// Firefox for Android applies the system font size as text zoom: at 130%
	// the tabs ran under ☰ and the page scrolled sideways (Lokesh's phone,
	// 2026-11-15). The tabs scroll inside their own column now, the lit one
	// in view; the sub-tabs wrap; nothing on the bar overlaps.
	// Its own try: a Firefox that fails (NEON_FIREFOX=1 and none here) is
	// one loud failure, never every portal check after it skipped.
	try {
	for (const scale of [130, 200]) {
		const ff = await launchFirefox(pw, { textScale: scale });
		if (!ff) break;
		for (const [w, h] of [
			[390, 844],
			[354, 696],
		]) {
			const fc = await ff.newContext({ viewport: { width: w, height: h }, hasTouch: true });
			await fc.route("**/api/stats/summary", (r) => r.abort());
			const fp = await fc.newPage();
			for (const [page, lit] of [
				["index.html?page=games&tab=all", "All Games"],
				["index.html?page=games&tab=mine", "My Games"],
				["./?page=collections", "Community"],
				["./?page=contributors", "Community"],
			]) {
				await fp.goto(site.url(page));
				await fp.locator("[data-nav] .site-row").waitFor({ timeout: TIMEOUT });
				await fp.evaluate(() => document.fonts.ready);
				await fp.waitForTimeout(150); // lib/nav.js re-fits the strip on the webfont's resize
				const bar = await fp.evaluate(() => {
					const r = (n) => n.getBoundingClientRect();
					const tabs = document.querySelector("[data-nav] .site-tabs");
					const menu = document.querySelector("[data-nav] .site-menu-btn");
					const subs = [...document.querySelectorAll("[data-nav] .site-subtab")].map(r);
					const lit = document.querySelector("[data-nav] .site-tab.is-on");
					const s = r(tabs);
					const each = [...tabs.querySelectorAll(".site-tab")].map(r);
					const fade = { start: tabs.classList.contains("fade-start"), end: tabs.classList.contains("fade-end") };
					const FADE = 28; // lib/styles.css .site-tabs.fade-*
					return {
						// Every tab whole, or the side that clips one fades (the scrollbar is hidden).
						whole: each.every((b) => b.left >= s.left - 0.5 && b.right <= s.right + 0.5),
						hinted: each.every((b) => (b.left >= s.left - 0.5 || fade.start) && (b.right <= s.right + 0.5 || fade.end)),
						fade,
						// The lit tab out from under a fade.
						litClear: !!lit && (!fade.start || r(lit).left >= s.left + FADE - 1) && (!fade.end || r(lit).right <= s.right - FADE + 1),
						clear: r(tabs).right <= r(menu).left && r(menu).right <= innerWidth,
						lit: lit?.textContent,
						litInView: !!lit && r(lit).left >= r(tabs).left - 1 && r(lit).right <= r(tabs).right + 1,
						tabsH: Math.round(r(tabs).height),
						subsApart: subs.every((a, i) => subs.every((b, j) => i >= j || a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top)),
						subsInside: subs.every((b) => b.left >= 0 && b.right <= innerWidth && b.height >= 44),
						sideways: document.documentElement.scrollWidth > innerWidth,
					};
				});
				check(`Firefox, text at ${scale}%, ${w}x${h}, ${page}: tabs clear of ☰ (the lit ${lit} in view), sub-tabs apart and 44px, no sideways scroll`, bar.clear && bar.lit === lit && bar.litInView && bar.tabsH >= 43 && bar.subsApart && bar.subsInside && !(page.startsWith("index") && bar.sideways), bar);
				// 130%: all three whole (they tighten: lib/styles.css); 200%: they
				// cannot fit, so a fade shows, never over the lit tab.
				if (scale === 130) check(`Firefox, text at 130%, ${w}x${h}, ${page}: every tab whole`, bar.whole, bar);
				else check(`Firefox, text at ${scale}%, ${w}x${h}, ${page}: the strip fades where it hides a tab, the lit one clear of the fade`, (bar.fade.start || bar.fade.end) && bar.hinted && bar.litClear, bar);
			}
			if (scale === 200) {
				// ☰ open with the text at 200%: the list stays on screen (its
				// 13rem floor gives way to the viewport).
				await fp.goto(site.url("index.html?page=games&tab=all"));
				await fp.locator(".site-menu-btn").first().tap();
				const list = await fp.locator(".site-menu-list:not([hidden])").first().boundingBox();
				check(`Firefox, text at 200%, ${w}x${h}: the ☰ list stays on screen`, !!list && list.x >= 0 && list.x + list.width <= w, list);
			}
			if (scale === 200 && w === 354) {
				// JOIN WITH A CODE in Firefox, its text at 200%: still 44px and
				// 12px, and a refused code said in the dialog.
				await fp.goto(site.url("index.html?mockroom=1"));
				await fp.locator(".join-code-btn").tap();
				await fp.locator("dialog.join-code[open]").waitFor({ timeout: TIMEOUT });
				const floors = await phoneFloors(fp, "dialog.join-code");
				await fp.keyboard.insertText("12 34 56");
				await fp.keyboard.press("Enter");
				const said = await fp
					.waitForFunction(() => document.querySelector(".join-code-error")?.textContent, null, { timeout: TIMEOUT })
					.then((h) => h.jsonValue(), () => "");
				check("Firefox, text at 200%, 354x696: JOIN WITH A CODE's buttons 44px, its lines 12px, a refused code said in place", floors.measured.taps >= 4 && !floors.taps.length && !floors.text.length && /no longer meeting/.test(said) && (await fp.locator("dialog.join-code[open]").count()) === 1, { floors, said });
			}
			await fc.close();
		}
		await ff.close();
	}
	} catch (err) {
		check(`the Firefox lane: ${err.message.split("\n")[0]}`, false);
	}

console.log("\nportal: My Games · All Games");
// Lokesh, 2026-11-15: "All favourites land under My Games". Two tabs with
// addresses (Games' sub-tabs until 2026-11-26); ./ opens on My Games once
// this device has a favourite or a recent game, decided before the first paint.
{
	/** A phone of its own, with this device's storage set before the first load. */
	const phone = async (storage = {}, { width = 390, height = 844, init = null, counts = null, serviceWorkers = "allow" } = {}) => {
		const c = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, serviceWorkers });
		if (init) await c.addInitScript(init);
		// No play counts (unless the test plays them): Popular (and PLAY
		// SOMETHING's pool) in the catalog's order.
		await c.route("**/api/stats/summary", counts ?? ((r) => r.abort()));
		await c.route("**/summary.json", (r) => r.abort());
		const pg = await c.newPage();
		pg.on("pageerror", pageErr);
		await pg.goto(site.url("?page=contribute"));
		await pg.evaluate((s) => {
			for (const [k, v] of Object.entries(s)) localStorage.setItem(k, JSON.stringify(v));
		}, storage);
		return { c, pg };
	};
	const tabOf = (pg) => new URL(pg.url()).searchParams.get("tab");
	const subOn = (pg) => pg.locator("[data-nav] .site-tab.is-on").textContent({ timeout: TIMEOUT });
	const RECENT = ["connect4", "neon-bid", "undercover", "neon-fission", "lokeshmohanty/sudoku"];

	// The default, by what the device holds.
	for (const [what, storage, want] of [
		["nothing of yours", {}, "all"],
		["a starred game", { "neon.favs": ["connect4"] }, "mine"],
		["only a starred collection", { "neon.favs": ["collection:lokeshmohanty/web-games"] }, "mine"],
		["only a game played", { "neon.recent": ["connect4"] }, "mine"],
	]) {
		const { c, pg } = await phone(storage);
		await pg.goto(site.url("index.html"));
		const on = await subOn(pg);
		check(`./ with ${what}: opens on ${want === "mine" ? "My Games" : "All Games"} (address and tab)`, tabOf(pg) === want && on === (want === "mine" ? "My Games" : "All Games"), { url: pg.url(), on });
		await c.close();
	}
	{
		const { c, pg } = await phone({ "neon.favs": ["connect4"] });
		await pg.goto(site.url("?q=" + encodeURIComponent("tag:quick")));
		await subOn(pg);
		check("…but a search link (./?q=) opens on All Games, searched", tabOf(pg) === "all" && (await pg.locator("[data-search]").inputValue()) === "tag:quick" && (await pg.locator(".games-grid:not([hidden]) .game-card:not([hidden])").count()) > 0, pg.url());
		await c.close();
	}

	// The first paint: index.html's static frame, before any of the app's
	// code runs, already lights the tab that will show — and the drawn row
	// lands exactly on it, with no sub-tab row on either.
	// A wide window too (2026-12-11): ⚙ and you come out beside ☰ there, to
	// its left, so ☰ and the tabs still do not move.
	for (const [storage, want, width, height] of [
		[{}, "all", 390, 844],
		[{ "neon.recent": ["connect4"] }, "mine", 390, 844],
		[{}, "all", 1280, 800],
	]) {
		// Two things ran the app's code past the abort below, so the static
		// frame was gone when sampled (CI 2026-12-03 to -10, last runs
		// 48567888394 and 48571173050):
		// - phone()'s page, ?page=contribute, asks for its view's chunk only
		//   after load; aborted, App.tsx's chunk-failure reload sent that page
		//   to ?page=contribute again, racing the load below and at times
		//   winning it (no frame there). So a page of its own, with nothing
		//   pending, and the storage phone() set.
		// - sw.js, registered by that load, could control this one: page.route
		//   does not see a request the worker answers. So no worker.
		const { c, pg: setup } = await phone(storage, { serviceWorkers: "block", width, height });
		await setup.close();
		const pg = await c.newPage();
		pg.on("pageerror", pageErr);
		// The app's code held back on purpose: not a failed start for
		// index.html's boot watch to recover from (docs/spa.md).
		await pg.addInitScript(() => {
			window.NeonArcade = window.NeonArcade || {};
			window.NeonArcade.bootWatch = false;
		});
		await pg.route(/\/app\/[^/]+\.js(\?|$)/, (r) => r.abort());
		await pg.goto(site.url("index.html"));
		const frame = () =>
			pg.evaluate(() => {
				const box = (n) => {
					if (!n) return null;
					const r = n.getBoundingClientRect();
					return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)].join(",");
				};
				const tabs = [...document.querySelectorAll(".site-tab")];
				return {
					boot: !!document.querySelector(".boot"),
					tabs: tabs.map((t) => `${t.textContent}@${box(t)}`).join(" "),
					subs: document.querySelectorAll(".site-subtab, .site-subtabs").length,
					bg: Object.fromEntries(tabs.map((t) => [t.dataset.tab, `${getComputedStyle(t).color} ${getComputedStyle(t).borderBottomColor}`])),
					on: document.querySelector(".site-tab.is-on")?.dataset.tab ?? null,
					current: document.querySelector('.site-tab[aria-current="page"]')?.dataset.tab ?? null,
					h1: box(document.querySelector("h1")),
					menu: box(document.querySelector(".site-menu-btn")),
					trophy: getComputedStyle(document.querySelector('.site-tab[data-tab="leaderboards"] svg')).display !== "none",
				};
			});
		const first = await frame();
		await pg.unroute(/\/app\/[^/]+\.js(\?|$)/);
		await pg.goto(site.url("index.html"));
		// The app's own row and heading, not the static frame's: that one has
		// a lit tab too, and the app's heading can follow its nav (a
		// runner read no h1 here, CI run 44143511384).
		await pg.waitForFunction(() => !document.querySelector(".boot") && document.querySelector("[data-nav] .site-tab.is-on") && document.querySelector("main h1"), null, { timeout: TIMEOUT }).catch(() => {});
		const drawn = await frame();
		const other = want === "mine" ? "all" : "mine";
		const at = width === 390 ? "" : `, ${width}x${height}`;
		check(`first paint (${want === "mine" ? "a game played" : "a first visit"}${at}): the static frame lights ${want === "mine" ? "My Games" : "All Games"}, as the app does`, first.boot && first.bg[want] === drawn.bg[want] && first.bg[other] === drawn.bg[other] && first.bg[want] !== first.bg[other] && drawn.on === want && first.current === want && drawn.current === want, { first, drawn });
		check(`…the same tabs in the same places${width === 390 ? " (Leaderboards a trophy)" : " (Leaderboards in words)"}, ☰ where it was, no sub-tab row, and the title does not move`, !drawn.boot && first.tabs === drawn.tabs && first.menu === drawn.menu && first.trophy === drawn.trophy && first.trophy === (width === 390) && first.subs === 0 && drawn.subs === 0 && first.h1 === drawn.h1, { first, drawn });
		await c.close();
	}

	// The tabs are addresses: Back and Forward move between them.
	{
		const { c, pg } = await phone();
		await pg.goto(site.url("index.html"));
		await pg.locator("[data-nav] .site-tab", { hasText: "My Games" }).click();
		await pg.locator("[data-my-empty]:not([hidden])").waitFor({ timeout: TIMEOUT });
		const empty = await pg.evaluate(() => ({
			text: document.querySelector("[data-my-empty] p").textContent,
			quick: document.querySelector("[data-my-empty] [data-quick]")?.getAttribute("href"),
			sections: document.querySelectorAll("[data-section]:not([hidden])").length,
			search: document.querySelector(".search").hidden,
		}));
		check("My Games is ./?page=games&tab=mine, and with nothing of yours it says how to star (★, from inside a game)", tabOf(pg) === "mine" && (await subOn(pg)) === "My Games" && /★/.test(empty.text) && /inside/.test(empty.text) && !/card/.test(empty.text) && !empty.sections && empty.search, { url: pg.url(), empty });
		check("…with PLAY SOMETHING (a game's single player, starting at once, bots only: start=pick) and ALL GAMES", /^\.\/\?game=[^&]+&fresh=1.*&start=pick$/.test(empty.quick ?? "") && (await pg.locator("[data-my-empty] .my-empty-all").textContent()) === "ALL GAMES", empty.quick);
		await pg.goBack();
		await pg.locator('[data-section="popular"]:not([hidden]) .game-card').first().waitFor({ timeout: TIMEOUT });
		check("Back: All Games again (its address, search and sections)", tabOf(pg) === "all" && (await subOn(pg)) === "All Games" && (await pg.locator(".search").isVisible()) && (await pg.locator("[data-my-empty]").isHidden()), pg.url());
		await pg.goForward();
		await pg.locator("[data-my-empty]:not([hidden])").waitFor({ timeout: TIMEOUT });
		check("Forward: My Games", tabOf(pg) === "mine" && (await subOn(pg)) === "My Games");
		await pg.locator("[data-my-empty] .my-empty-all").click();
		await pg.locator('[data-section="popular"]:not([hidden]) .game-card').first().waitFor({ timeout: TIMEOUT });
		check("…and the empty state's ALL GAMES opens All Games", tabOf(pg) === "all", pg.url());

		// Stars come from inside a game (Lokesh, 2026-11-16: "Only inside
		// games"), not from the cards; each lands in My Games at once.
		check("no star on any card: a game is starred only from inside it", (await pg.locator(".game-card button:not(.card-open), .game-card [aria-pressed]").count()) === 0 && !(await pg.locator(".game-card").allTextContents()).some((t) => /[☆★]/.test(t)));
		const favs = () => pg.locator('[data-section="favs"] .game-card').evaluateAll((cs) => cs.map((c) => c.dataset.game).join());
		await pg.evaluate(() => NeonArcade.stats.toggleFav("connect4")); // as the game's ★ does
		check("…a star from a game leaves you where you are", tabOf(pg) === "all");
		await pg.locator("[data-nav] .site-tab", { hasText: "My Games" }).click();
		await pg.locator('[data-section="favs"]:not([hidden]) .game-card').first().waitFor({ timeout: TIMEOUT });
		check("…and the game is in My Games", (await favs()) === "connect4" && (await pg.locator("[data-my-empty]").isHidden()));
		await pg.evaluate(() => NeonArcade.stats.toggleFav("connect4"));
		check("unstarred, it is gone from My Games at once, and the empty state is back", (await pg.locator('[data-section="favs"]').isHidden()) && (await pg.locator("[data-my-empty]").isVisible()));

		// A card left open on My Games, then All Games, a star changed, and
		// back: the row is current (review 2026-11-16: the open card survived
		// the switch, held its row back, and My Games froze).
		await pg.evaluate(() => ["connect4", "neon-bid"].forEach((id) => NeonArcade.stats.toggleFav(id)));
		await pg.locator('[data-section="favs"] .game-card[data-game="connect4"]').waitFor({ timeout: TIMEOUT });
		await pg.locator('[data-section="favs"] .game-card[data-game="connect4"]').dispatchEvent("contextmenu"); // a long press
		const opened = await settled(() => pg.locator('[data-section="favs"] .game-card.is-open').count(), (n) => n === 1, 3000);
		await pg.locator("[data-nav] .site-tab", { hasText: "All Games" }).click();
		await pg.locator('[data-section="popular"]:not([hidden]) .game-card').first().waitFor({ timeout: TIMEOUT });
		await pg.evaluate(() => NeonArcade.stats.toggleFav("connect4"));
		await pg.locator("[data-nav] .site-tab", { hasText: "My Games" }).click();
		await pg.locator('[data-section="favs"]:not([hidden]) .game-card').first().waitFor({ timeout: TIMEOUT });
		const back = await settled(async () => ({ favs: await favs(), open: await pg.locator(".game-card.is-open").count() }), (b) => b.favs === "neon-bid" && b.open === 0, 5000);
		check("a card left open, a tab away, a star changed: My Games is current on return", opened === 1 && back.favs === "neon-bid" && back.open === 0, { opened, back });
		await c.close();
	}

	// PLAY SOMETHING: a popular game one person can play now, at once.
	{
		const { c, pg } = await phone();
		await pg.goto(site.url(ALL));
		await pg.locator('[data-section="popular"] [data-quick]').waitFor({ timeout: TIMEOUT });
		await pg.evaluate(() => NeonArcade.catalogs);
		const pool = await pg.evaluate(() => {
			const P = NeonArcade.portal;
			const C = NeonArcade.CATALOG;
			const base = C.find((g) => g.id === "connect4");
			const shape = (g) => ({ id: g.id, bots: !!g.bots, local: !!g.local, alone: (g.players?.min ?? g.seats.min) <= 1, runtime: g.runtime });
			const real = P.quickPool().map(shape);
			// The most played, were it so: a Python game and a people-only one.
			const fakes = [{ ...base, id: "py-game", runtime: "python" }, { ...base, id: "people-game", bots: false, local: false }, { ...base, id: "crowd-phone", bots: false, local: true, players: { min: 3, max: 12 } }];
			C.unshift(...fakes);
			const withFakes = P.quickPool().map(shape);
			C.splice(0, fakes.length);
			return { real, withFakes };
		});
		check("its pool: the 5 most played with bots (or one-device and playable alone), no Python game", pool.real.length === 5 && pool.real.every((g) => (g.bots || (g.local && g.alone)) && g.runtime !== "python"), pool.real);
		check("…never a Python game, a people-only game or a one-phone game for a crowd, however popular", pool.withFakes.length === 5 && !pool.withFakes.some((g) => ["py-game", "people-game", "crowd-phone"].includes(g.id)), pool.withFakes);
		const ids = pool.real.map((g) => g.id);
		const q = pg.locator('[data-section="popular"] [data-quick]');
		check("…a pick from that pool", ids.includes(await q.getAttribute("data-game")));
		const box = await q.boundingBox();
		const picked = await q.getAttribute("data-game");
		await q.click();
		await pg.waitForSelector(".game-frame", { timeout: TIMEOUT });
		// Single player: you and the game's bots, nobody else (a game one
		// person can play, Neon Survival, may seat no bot at all).
		const game = await pg.evaluate(() => {
			const room = window.__party.room;
			return { game: window.__party?.game, alone: room.getMembers().every((m) => m.id === room.selfId || m.id.startsWith("bot_")), lobby: !!document.querySelector(".party-choice"), table: !!document.querySelector(".quick-table") };
		});
		check("…one tap starts it in single player: that game, you and its bots only, no lobby, no quick table", game.game === picked && game.alone && !game.lobby && !game.table && box.height >= 44, { game, picked, h: box.height });
		await c.close();
	}
	// Never the last visit's pick again: Math.random() always 0 would offer
	// the pool's first game every time, but for that rule.
	{
		const { c, pg } = await phone({}, { init: () => (Math.random = () => 0) });
		const picks = [];
		for (let i = 0; i < 6; i++) {
			await pg.goto(site.url(ALL));
			picks.push(await pg.locator('[data-section="popular"] [data-quick]').getAttribute("data-game", { timeout: TIMEOUT }));
		}
		check("PLAY SOMETHING never offers the last visit's game again (Math.random fixed at 0: 6 visits)", picks.every((id) => !!id) && picks.every((id, i) => i === 0 || id !== picks[i - 1]) && new Set(picks).size === 2, picks);
		await c.close();
	}
	// The pick is chosen once per visit: play counts landing late reorder the
	// pool, never the button under a finger; and the game saved as the last
	// one is the game that was shown.
	{
		let release;
		const held = new Promise((r) => (release = r));
		const { c, pg } = await phone({}, {
			init: () => (Math.random = () => 0.999), // the pool's last game: the first to drop out
			counts: async (route) => {
				await held;
				await summary(route).catch(() => {});
			},
		});
		await pg.goto(site.url(ALL));
		const q = pg.locator('[data-section="popular"] [data-quick]');
		const first = await q.getAttribute("data-game", { timeout: TIMEOUT });
		const poolBefore = await pg.evaluate(() => NeonArcade.portal.quickPool().map((g) => g.id));
		release();
		await pg.waitForFunction(() => !!localStorage.getItem("neon.plays"), null, { timeout: TIMEOUT });
		await pg.waitForTimeout(400);
		const after = await pg.evaluate(() => ({ shown: document.querySelector('[data-section="popular"] [data-quick]').dataset.game, saved: localStorage.getItem("neon.quick"), pool: NeonArcade.portal.quickPool().map((g) => g.id) }));
		check("PLAY SOMETHING keeps its pick when late counts reorder the pool (out of it, even)", after.shown === first && !after.pool.includes(first) && after.saved === first, { first, poolBefore, after });
		await c.close();
	}

	// The layout, at 390x844, on Lokesh's phone (354x696, DPR 3.5) and on
	// the narrowest phone we meet (320x640).
	for (const [width, height] of [
		[390, 844],
		[354, 696],
		[320, 640],
	]) {
		const { c, pg } = await phone({ "neon.recent": RECENT, "neon.favs": ["connect4", "lokeshmohanty/sudoku", "neon-bid", "contributor:lokeshmohanty"] }, { width, height });
		for (const t of ["mine", "all"]) {
			await pg.goto(site.url(`index.html?page=games&tab=${t}`));
			await pg.locator(`[data-section="${t === "mine" ? "favs" : "popular"}"]:not([hidden]) .game-card`).first().waitFor({ timeout: TIMEOUT });
			await pg.evaluate(() => NeonArcade.catalogs);
			const L = await pg.evaluate(() => {
				const shown = (n) => n.getClientRects().length > 0 && getComputedStyle(n).visibility !== "hidden";
				const r = (n) => n.getBoundingClientRect();
				const targets = [...document.querySelectorAll(".party-banner .play-btn, .site-tab, .site-subtab, .site-menu-btn, .recent-game, .fav-more-item, [data-quick], .search input, .my-empty-all")]
					.filter(shown)
					.map((n) => ({ what: n.className || n.tagName, text: n.textContent.trim().slice(0, 20), h: Math.round(r(n).height) }));
				// Every line a card says, on the cards the first rows show.
				const cards = [...document.querySelectorAll(".portal-section:not([hidden]) .game-card")].filter(shown);
				const text = cards
					.flatMap((card) => [...card.querySelectorAll("h3, p, .card-play")])
					.filter((n) => shown(n) && n.textContent.trim())
					.map((n) => ({ what: n.className || n.tagName, size: parseFloat(getComputedStyle(n).fontSize) }));
				const row = document.querySelector(".portal-section:not([hidden]) .section-row");
				const inRow = [...row.children].map(r);
				// A full-size card's: New and Popular Games' compact ones let it wrap (2026-12-08).
				const meta = (cards.find((c) => !c.closest(".is-compact")) ?? cards[0]).querySelector(".game-meta");
				const list = document.querySelector(".recent:not([hidden]) .recent-list");
				let recent = null;
				if (list) {
					const chips = [...list.children];
					list.scrollLeft = list.scrollWidth;
					const end = Math.round(r(chips.at(-1)).right);
					list.scrollLeft = 0;
					recent = {
						left: Math.round(r(list).left),
						right: Math.round(r(list).right),
						chip: Math.round(r(chips[0]).left),
						heading: Math.round(r(list.previousElementSibling).left),
						scrolls: list.scrollWidth > list.clientWidth,
						end,
						bar: getComputedStyle(list).scrollbarWidth,
						barH: list.offsetHeight - list.clientHeight,
					};
				}
				const search = document.querySelector(".search:not([hidden]) input");
				const strip = document.querySelector("[data-nav] .site-tabs");
				const tabs = [...strip.querySelectorAll(".site-tab")].map(r);
				const menu = r(document.querySelector("[data-nav] .site-menu-btn"));
				return {
					vw: innerWidth,
					// The three tabs and ☰ in one row: no tab scrolled out of
					// sight, none over another or under ☰, the open one lit.
					bar: {
						tabs: [...strip.querySelectorAll(".site-tab")].map((a) => a.textContent).join(),
						fade: strip.classList.contains("fade-start") || strip.classList.contains("fade-end"),
						whole: strip.scrollWidth <= strip.clientWidth && tabs.every((b) => b.left >= 0 && b.right <= menu.left),
						apart: tabs.every((b, i) => i === 0 || tabs[i - 1].right <= b.left + 0.5),
						row: tabs.every((b) => Math.abs(b.top - tabs[0].top) < 1) && menu.top < tabs[0].bottom && menu.bottom > tabs[0].top,
						lit: document.querySelector("[data-nav] .site-tab.is-on")?.dataset.tab ?? null,
						current: document.querySelector('[data-nav] .site-tab[aria-current="page"]')?.dataset.tab ?? null,
						subs: document.querySelectorAll("[data-nav] .site-subtabs").length,
					},
					sideways: document.documentElement.scrollWidth > innerWidth,
					targets,
					text,
					rowWhole: inRow.filter((b) => b.left >= 0 && b.right <= innerWidth).length,
					rowPeeks: inRow.some((b) => b.left < innerWidth && b.right > innerWidth),
					rowEdges: [Math.round(r(row).left), Math.round(r(row).right)],
					rowCount: inRow.length,
					cols: new Set(inRow.map((b) => Math.round(b.left))).size,
					card: Math.round(inRow[0].left),
					metaLines: Math.round(r(meta).height / parseFloat(getComputedStyle(meta).fontSize)),
					recent,
					search: search ? Math.round(r(search).left) : null,
					title: Math.round(r(document.querySelector(".portal-section:not([hidden]) .section-title")).left),
					// PLAY SOMETHING where this tab shows it: Popular's heading, or Recently played's.
					quick: [...document.querySelectorAll("[data-quick]")].filter(shown).map((a) => ({ where: a.closest("[data-section], [data-recent]")?.dataset.section ?? "recent", h: Math.round(r(a).height), left: Math.round(r(a).left), right: Math.round(r(a).right), game: a.dataset.game })),
				};
			});
			const at = `${width}x${height} ${t === "mine" ? "My Games" : "All Games"}`;
			check(`${at}: no sideways scroll`, !L.sideways);
			check(`${at}: My Games · All Games · Community · Leaderboards and ☰ in one row, every tab whole (no fade), ${t} lit, no sub-tab row`, L.bar.tabs === "My Games,All Games,Community,Leaderboards" && L.bar.whole && !L.bar.fade && L.bar.apart && L.bar.row && L.bar.lit === t && L.bar.current === t && L.bar.subs === 0, L.bar);
			check(`${at}: every tap target 44px tall (START A PARTY, JOIN WITH A CODE, tabs, chips, PLAY SOMETHING…)`, L.targets.length >= 8 && L.targets.every((x) => x.h >= 44), L.targets.filter((x) => x.h < 44));
			check(`${at}: every line on a card 12px or more`, L.text.length > 0 && L.text.every((x) => x.size >= 12), L.text.filter((x) => x.size < 12));
			check(`${at}: …and the meta line still on one line`, L.metaLines <= 1, L.metaLines);
			// Both tabs are grids going down (My Games: Lokesh, 2026-11-21; All
			// Games: 2026-12-08), every card whole: ★ Favourites two columns,
			// New Games three compact ones.
			check(`${at}: ${t === "all" ? "New Games is a grid of three columns" : "★ Favourites is a grid of two columns"}, every card whole, none past the edge`, L.cols === (t === "all" ? Math.min(3, L.rowCount) : 2) && L.rowWhole === L.rowCount && !L.rowPeeks, L);
			check(`${at}: the cards line up with their heading`, Math.abs(L.card - L.title) <= 1, { card: L.card, title: L.title });
			if (t === "all") check(`${at}: the search lines up with the cards`, Math.abs(L.search - L.card) <= 1, { search: L.search, card: L.card });
			if (t === "mine") {
				const R = L.recent;
				check(`${at}: Recently played lines up with the cards and its heading`, !!R && Math.abs(R.chip - L.card) <= 1 && Math.abs(R.heading - L.card) <= 1, { R, card: L.card });
				check(`${at}: …wraps instead of scrolling sideways, its last chip all the way in view`, !!R && !R.scrolls && R.end <= L.vw && R.right <= L.vw, R);
				check(`${at}: PLAY SOMETHING for a returning player too, in Recently played's heading, 44px and on screen`, L.quick.length === 1 && L.quick[0].where === "recent" && L.quick[0].h >= 44 && L.quick[0].left >= 0 && L.quick[0].right <= L.vw && !!L.quick[0].game, L.quick);
				check(`${at}: …with no scrollbar, like the card rows`, !!R && R.bar === "none" && R.barH === 0, R);
			}
		}
		await c.close();
	}
	// My Games with favourites but nothing played yet: PLAY SOMETHING in ★ Favourites' heading.
	for (const width of [390, 354, 320]) {
		const { c, pg } = await phone({ "neon.favs": ["connect4", "neon-bid"] }, { width, height: 700 });
		await pg.goto(site.url("index.html"));
		await pg.locator('[data-section="favs"]:not([hidden]) .game-card').first().waitFor({ timeout: TIMEOUT });
		const q = await pg.evaluate(() =>
			[...document.querySelectorAll("[data-quick]")]
				.filter((a) => a.getClientRects().length)
				.map((a) => {
					const r = a.getBoundingClientRect();
					return { where: a.closest("[data-section]")?.dataset.section ?? null, h: Math.round(r.height), left: Math.round(r.left), right: Math.round(r.right), sideways: document.documentElement.scrollWidth > innerWidth };
				}),
		);
		check(`${width}px My Games, favourites only: PLAY SOMETHING in ★ Favourites' heading, 44px, on screen`, tabOf(pg) === "mine" && q.length === 1 && q[0].where === "favs" && q[0].h >= 44 && q[0].left >= 0 && q[0].right <= width && !q[0].sideways, q);
		await c.close();
	}
}

	console.log("\nportal: contributors");
	// The play counts, played here (the server's /api/stats/summary): the
	// arcade's own repo is played more than web-games.
	const PLAYS = { connect4: 500, "neon-bid": 1, "lokeshmohanty/sudoku": 100 };
	await ctx.route("**/api/stats/summary", (route) =>
		route.fulfill({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: JSON.stringify({ games: Object.fromEntries(Object.entries(PLAYS).map(([g, played]) => [g, { played }])) }) }),
	);
	const repoGames = await p.evaluate(() => Object.fromEntries(["lokeshmohanty/games", "lokeshmohanty/web-games", "lokeshmohanty/card-games"].map((r) => [r, NeonArcade.CATALOG.filter((g) => g.repo === `https://github.com/${r}`).length])));
	await p.goto(site.url("?page=contributors"));
	await p.locator(".person").first().waitFor({ timeout: TIMEOUT });
	await p.waitForFunction(() => !document.querySelector(".person-plays")?.textContent.startsWith("…"), null, { timeout: TIMEOUT });
	const readPerson = () =>
		p.evaluate(() => {
			const c = document.querySelector('.person[data-login="lokeshmohanty"]');
			return {
				name: c?.querySelector("h2")?.textContent,
				bio: c?.querySelector(".person-bio")?.textContent,
				facts: c?.querySelector(".person-facts")?.textContent,
				cols: [...(c?.querySelectorAll(".person-collection") ?? [])].map((li) => ({
					repo: li.dataset.repo,
					href: li.querySelector(".person-collection-name")?.getAttribute("href"),
					gh: li.querySelector(".person-collection-gh")?.getAttribute("href"),
					meta: li.querySelector(".person-meta")?.textContent,
					update: !!li.querySelector(".person-update button"),
				})),
				see: c?.querySelector(".person-links a")?.getAttribute("href"),
				star: c?.querySelector(".fav-star")?.getAttribute("aria-pressed"),
			};
		});
	const person = await readPerson();
	const games = repoGames["lokeshmohanty/games"];
	const arcadeGames = repoGames["lokeshmohanty/web-games"];
	// lokeshmohanty/card-games once the registry pins it (or a build with
	// NEON_PIN_OVERRIDE): a third collection, unplayed here, so last.
	const cards = communityHas("lokeshmohanty/twenty-nine") ? repoGames["lokeshmohanty/card-games"] : 0;
	const theirRepos = `lokeshmohanty/games,lokeshmohanty/web-games${cards ? ",lokeshmohanty/card-games" : ""}`;
	check("a card from the registry (registry/<owner>/main.json): name and bio", person.name === "Lokesh Mohanty" && !!person.bio, person);
	check("…one person, every collection of theirs (games repos), most played first", person.cols.map((c) => c.repo).join() === theirRepos, person.cols);
	check("…each with its games and plays", person.cols[0]?.meta === `${games} games · 501 plays` && person.cols[1]?.meta === `${arcadeGames} games · 100 plays`, person.cols);
	check("…linking to its games in the portal, and to GitHub", person.cols[1]?.href === "./?q=from%3Alokeshmohanty%2Fweb-games" && person.cols[1]?.gh === "https://github.com/lokeshmohanty/web-games", person.cols[1]);
	check("…CHECK FOR UPDATES on a pinned collection only (the arcade's own has no pin)", !person.cols[0]?.update && person.cols[1]?.update, person.cols);
	check("…and their games' total plays", person.facts === `${games + arcadeGames + cards} games · 601 plays · ${cards ? 3 : 2} collections`, person.facts);
	check("…SEE THEIR GAMES opens the portal searched by author", person.see === "./?q=author%3Alokeshmohanty", person.see);
	check("…fits the phone", await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
	await p.locator('.person[data-login="lokeshmohanty"] .fav-star').click();
	check("★ makes a contributor a favourite", (await readPerson()).star === "true" && (await p.evaluate(() => NeonArcade.stats.isFav("contributor:lokeshmohanty"))));
	await p.reload();
	await p.locator(".person").first().waitFor({ timeout: TIMEOUT });
	check("…which a reload keeps", (await readPerson()).star === "true");
	await p.locator('.person[data-login="lokeshmohanty"] .fav-star').click();
	check("…and ★ again forgets", (await readPerson()).star === "false" && !(await p.evaluate(() => NeonArcade.stats.favs().length)));
	// Starred first: two people from the catalogs, the second one starred.
	const firstStarred = await p.evaluate(() => {
		const C = NeonArcade.collections;
		const people = [{ login: "a" }, { login: "b" }];
		return C.favFirst(people, (c) => c.login === "b").map((c) => c.login).join();
	});
	check("…a starred contributor comes first", firstStarred === "b,a", firstStarred);
	await p.locator(".person-links a", { hasText: "SEE THEIR GAMES" }).first().click();
	await p.waitForSelector(".game-card:visible");
	check("…which lists their games", (await p.locator("[data-search]").inputValue()) === "author:lokeshmohanty" && (await shown()).length > 0);
	await p.goto(site.url("?page=contributors"));
	await p.locator('.person-collection[data-repo="lokeshmohanty/web-games"] .person-collection-name').click();
	await p.locator(".game-card:visible").first().waitFor({ timeout: TIMEOUT });
	check("a collection's name lists its games (from:owner/repo)", (await p.locator("[data-search]").inputValue()) === "from:lokeshmohanty/web-games" && new Set(await shown()).size === arcadeGames, await shown());

	console.log("\nportal: collections");
	await p.goto(site.url("./?page=collections"));
	await p.locator(".collection").first().waitFor({ timeout: TIMEOUT });
	await p.waitForFunction(() => !document.querySelector(".collection-plays")?.textContent.startsWith("…"), null, { timeout: TIMEOUT });
	const readCols = () =>
		p.evaluate(() =>
			[...document.querySelectorAll(".collection")].map((c) => ({
				repo: c.dataset.repo,
				name: c.querySelector("h2")?.textContent,
				owner: c.querySelector(".collection-owner")?.textContent,
				meta: c.querySelector(".collection-meta")?.textContent,
				previews: c.querySelectorAll(".collection-preview").length,
				names: c.querySelector(".collection-games")?.textContent ?? "",
				see: c.querySelector(".collection-links a")?.getAttribute("href"),
				star: c.querySelector(".fav-star")?.getAttribute("aria-pressed"),
			})),
		);
	let cols = await readCols();
	// Everyone else's collections are unplayed here, so they follow, with
	// card-games, by name (ties by name; the sort is checked below).
	const others = await p.evaluate(() => [...new Set(NeonArcade.CATALOG.filter((g) => g.author !== "lokeshmohanty" && g.repo).map((g) => g.repo.replace("https://github.com/", "")))]);
	const unplayed = [...(cards ? ["lokeshmohanty/card-games"] : []), ...others].sort((a, b) => a.split("/")[1].localeCompare(b.split("/")[1]));
	// External Games last (2026-12-11; test-external covers its card): no plays to rank.
	const everyRepo = ["lokeshmohanty/games", "lokeshmohanty/web-games", ...unplayed, "external"].join();
	check("every collection, most played first (the summary's counts)", cols.map((c) => c.repo).join() === everyRepo, { got: cols.map((c) => c.repo), want: everyRepo });
	check("…each: its name, owner, games and plays", cols[1]?.name === "web-games" && cols[1]?.owner === "@lokeshmohanty" && cols[1]?.meta === `${arcadeGames} games · 100 plays` && cols[0]?.meta === `${games} games · 501 plays`, cols);
	// A preview is optional (Locale has none): at most three, and ours have some.
	check("…a few posters and game names", cols.every((c) => c.previews <= 3 && (c.owner !== "@lokeshmohanty" || c.previews > 0) && c.names) && cols[1]?.names.includes("Bubble Rush"), cols);
	check("…and a link to its games: the portal searched by from:owner/repo", cols[1]?.see === "./?q=from%3Alokeshmohanty%2Fweb-games", cols[1]?.see);
	const sorted = await p.evaluate(() => {
		const g = (id, repo) => ({ id, repo: `https://github.com/${repo}` });
		const catalog = [g("a1", "z/zeta"), g("b1", "y/beta"), g("c1", "x/alpha"), g("c2", "x/alpha")];
		const list = NeonArcade.collections.list(catalog, [{ login: "w", repos: ["https://github.com/w/empty"], pins: {} }], { games: { a1: { played: 5 }, b1: { played: 9 }, c1: { played: 2 }, c2: { played: 3 } } });
		return list.map((c) => `${c.repo}:${c.plays}`).join();
	});
	check("…sorted by plays, ties by name; a repo with no game listed still shows", sorted === "y/beta:9,x/alpha:5,z/zeta:5,w/empty:0", sorted);
	const layout = await p.evaluate(() => ({
		sideways: document.documentElement.scrollWidth > innerWidth,
		star: [...document.querySelectorAll(".collection .fav-star")].map((b) => b.getBoundingClientRect()).every((r) => r.width >= 44 && r.height >= 44 && r.right <= innerWidth),
		top: document.querySelector(".view-collections h1").getBoundingClientRect().top >= document.querySelector(".site-subtabs").getBoundingClientRect().bottom,
	}));
	check("…fits the phone: no sideways scroll, ★ 44px, nothing under the bar", !layout.sideways && layout.star && layout.top, layout);
	await p.locator('.collection[data-repo="lokeshmohanty/web-games"] .fav-star').click();
	cols = await readCols();
	check("★ makes a collection a favourite, and puts it first", cols[0]?.repo === "lokeshmohanty/web-games" && cols[0]?.star === "true" && cols[1]?.star === "false", cols.map((c) => [c.repo, c.star]));
	check("…kept as collection:owner/repo beside the games' plain ids", await p.evaluate(() => JSON.stringify(NeonArcade.stats.favs()) === '["collection:lokeshmohanty/web-games"]'));
	await p.reload();
	await p.locator(".collection").first().waitFor({ timeout: TIMEOUT });
	cols = await readCols();
	check("…which a reload keeps", cols[0]?.repo === "lokeshmohanty/web-games" && cols[0]?.star === "true", cols.map((c) => [c.repo, c.star]));
	await p.locator('.collection[data-repo="lokeshmohanty/web-games"] .fav-star').click();
	cols = await readCols();
	check("…and ★ again puts it back in plays order", cols[0]?.repo === "lokeshmohanty/games" && cols.every((c) => c.star === "false"), cols.map((c) => [c.repo, c.star]));
	await p.locator('.collection[data-repo="lokeshmohanty/web-games"] .collection-links a', { hasText: "SEE ITS GAMES" }).click();
	await p.locator(".game-card:visible").first().waitFor({ timeout: TIMEOUT });
	check("SEE ITS GAMES lists that collection's games, in the page", (await p.locator("[data-search]").inputValue()) === "from:lokeshmohanty/web-games" && new Set(await shown()).size === arcadeGames, await shown());
	await p.locator("[data-search]").fill("from:lokeshmohanty/games");
	check("…and from:lokeshmohanty/games the arcade's own", new Set(await shown()).size === games, await shown());

	console.log("\nportal: add your game");
	await p.goto(site.url("?page=contribute"));
	await p.locator("[data-guide] h1").waitFor({ timeout: TIMEOUT });
	const guide = await p.evaluate(() => ({
		h1: document.querySelector("[data-guide] h1").textContent,
		h2: [...document.querySelectorAll("[data-guide] h2")].map((h) => h.textContent),
		code: document.querySelectorAll("[data-guide] pre code").length,
		sdk: document.querySelector('[data-guide] a[href$="docs/sdk-v2.md"]')?.getAttribute("href"),
		examples: [...document.querySelectorAll('[data-guide] a[href*="sdk/v2/examples/tic-tac-toe-"]')].map((a) => a.getAttribute("href").replace(/.*\/tic-tac-toe-/, "")),
		plays: [...document.querySelectorAll('[data-guide] a[href*="?game=tic-tac-toe-"]')].map((a) => new URL(a.href).searchParams.get("game")),
		local: document.querySelector('[data-guide] a[href="./?page=contributors"]') !== null,
	}));
	check("the guide is CONTRIBUTING.md, rendered", guide.h1 === "Putting your game in the arcade" && guide.h2.length >= 4 && guide.code >= 3, guide);
	check("…repo files link to GitHub, site pages stay here", guide.sdk === "https://github.com/lokeshmohanty/games/blob/main/docs/sdk-v2.md" && guide.local, guide);
	// Read on GitHub, "./?page=…" would resolve to github.com/…/blob/main/?page=…;
	// so the source names site pages by the live address, which the renderer
	// turns back into this site's own view (lib/markdown.js).
	const contributing = readFileSync(new URL("../CONTRIBUTING.md", import.meta.url), "utf8");
	check("…and CONTRIBUTING.md writes site pages as live addresses, so they work on GitHub", !/\]\(\.?\/?\?page=/.test(contributing) && contributing.includes("](https://www.lokeshmohanty.in/games/?page=contributors)"));
	check("…and it lists the seven examples: each one's code on GitHub and a link to play it", guide.examples.join() === "js,html,ts,rust,c,go,python" && guide.plays.join() === "tic-tac-toe-js,tic-tac-toe-html,tic-tac-toe-ts,tic-tac-toe-rust,tic-tac-toe-c,tic-tac-toe-go,tic-tac-toe-python", guide);
	const unsafe = await p.evaluate(() =>
		NeonArcade.markdown.render('<img src=x onerror=alert(1)> [x](javascript:alert(1)) **b** `<b>`\n\n```\n<script>\n```'),
	);
	check("the renderer lets no HTML or javascript: link through", !/<img|<script|javascript:/i.test(unsafe) && /<strong>b<\/strong>/.test(unsafe), unsafe);
	// One page (docs/spa.md): the guide's site link moves in-app, and Back
	// draws the guide again in the same document.
	await p.evaluate(() => (window.__samePage = true));
	await p.locator('[data-guide] a[href="./?page=contributors"]').first().click();
	await p.locator(".person").first().waitFor({ timeout: TIMEOUT });
	await p.goBack();
	await p.locator("[data-guide] h1").waitFor({ timeout: TIMEOUT });
	check("…its link to Contributors and Back again never reload the page", await p.evaluate(() => window.__samePage === true && new URLSearchParams(location.search).get("page") === "contribute"));
	console.log("\nportal: proposing games (GitHub's own page, filled in)");
	// GitHub's API, played here: a new repo with two games, and web-games
	// moved past its pin.
	const NEW = "ada/minis";
	const HEAD = "b".repeat(40);
	await ctx.route("https://api.github.com/**", (route) => {
		const u = new URL(route.request().url());
		const json = (o) => route.fulfill({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: JSON.stringify(o) });
		if (/\/commits\/(HEAD|arcade)$/.test(u.pathname)) return json({ sha: HEAD });
		if (u.pathname.includes("/git/trees/")) return json({ tree: [{ type: "blob", path: "chess/game.json" }, { type: "blob", path: "go/game.json" }, { type: "blob", path: "README.md" }] });
		if (u.pathname === "/users/ada") return json({ login: "ada", name: "Ada Lovelace", bio: "Small games.", location: null, blog: "ada.dev" });
		return route.fulfill({ status: 404, body: "{}" });
	});
	await p.goto(site.url("?page=contribute"));
	await p.locator("[data-guide] h1").waitFor({ timeout: TIMEOUT });
	check("Propose your games sits at the bottom, after the guide", await p.evaluate(() => {
		const guide = document.querySelector("[data-guide]");
		const form = document.querySelector(".propose");
		return !!(guide.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING);
	}));
	await p.locator("[data-repo]").fill(NEW);
	await p.locator("[data-propose] button").click();
	const open = p.locator("[data-propose-out] a", { hasText: "OPEN ON GITHUB" });
	await open.waitFor({ timeout: TIMEOUT });
	const href = new URL(await open.getAttribute("href"));
	const value = href.searchParams.get("value") ?? "";
	check("a new repo opens GitHub's new-file page in the arcade's registry", href.origin + href.pathname === "https://github.com/lokeshmohanty/games/new/main" && href.searchParams.get("filename") === `registry/${NEW}.json`, href.href);
	check("…filled in: the repo, its head commit, every folder with a game.json", value.includes(`"https://github.com/${NEW}"`) && value.includes(HEAD) && value.includes('["chess", "go"]'), value);
	const cardLink = p.locator("[data-propose-out] a[data-card]");
	const cardHref = (await cardLink.count()) ? new URL(await cardLink.getAttribute("href")) : null;
	const cardValue = JSON.parse(cardHref?.searchParams.get("value") ?? "null");
	check("…and, first, the owner's card (they have none): registry/ada/main.json from their GitHub profile", cardHref?.searchParams.get("filename") === "registry/ada/main.json" && JSON.stringify(cardValue) === JSON.stringify({ name: "Ada Lovelace", bio: "Small games.", links: [{ label: "Website", url: "https://ada.dev" }] }), cardHref?.href);
	await p.locator("[data-repo]").fill(`${NEW}@arcade`);
	await p.locator("[data-propose] button").click();
	await p.locator("[data-propose-out] pre", { hasText: '"branch": "arcade"' }).waitFor({ timeout: TIMEOUT }).catch(() => {});
	const onBranch = new URL(await open.getAttribute("href")).searchParams.get("value") ?? "";
	check("…owner/name@branch: the branch's head, and the entry names the branch", onBranch.includes('"branch": "arcade"') && onBranch.includes(HEAD), onBranch);
	await p.locator("[data-repo]").fill("lokeshmohanty/more-games");
	await p.locator("[data-propose] button").click();
	await p.locator("[data-propose-out] pre", { hasText: "lokeshmohanty/more-games" }).waitFor({ timeout: TIMEOUT });
	check("…an owner who has a card goes straight to the pin", (await p.locator("[data-propose-out] a[data-card]").count()) === 0 && (await open.count()) === 1);
	await p.locator("[data-repo]").fill("https://github.com/lokeshmohanty/web-games");
	await p.locator("[data-propose] button").click();
	const pin = p.locator("[data-propose-out] a", { hasText: "COPY THE COMMIT & OPEN THE PIN" });
	await pin.waitFor({ timeout: TIMEOUT });
	check("a pinned repo that moved opens its pin's edit page, with the commit to paste", (await pin.getAttribute("href")) === "https://github.com/lokeshmohanty/games/edit/main/registry/lokeshmohanty/web-games.json" && (await p.locator("[data-propose-out] pre").textContent()) === HEAD);
	await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: site.base });
	const [tab] = await Promise.all([ctx.waitForEvent("page"), pin.click()]);
	await tab.close();
	check("…and one tap copies the new commit as it opens the page", (await p.evaluate(() => navigator.clipboard.readText())) === HEAD);
	check("…with the three steps to paste it", (await p.locator(".propose-steps li").count()) === 3);
	await p.goto(site.url("?page=contributors"));
	await p.locator(".person-update button").first().click();
	const upd = p.locator(".person-update-out a", { hasText: "Copy the commit" });
	check("Contributors: CHECK FOR UPDATES offers the same for a moved repo", await upd.waitFor({ timeout: TIMEOUT }).then(() => true, () => false));
	check("…nobody's pull request is opened for them: every link is GitHub's own page", /github\.com\/lokeshmohanty\/games\/edit\//.test(await upd.getAttribute("href")));

	console.log("\nportal: one fetch per preview clip");
	// A game sits in several sections at once, a card in each: its clip is
	// fetched once and shared (lib/portal.js clip). Measured with the HTTP
	// cache off, as on Lokesh's phone, where each card fetched it again
	// (neon-bid.webm three times, 2026-11-15); the cache did not save it either.
	if (!engineSkip(["webkit", "firefox"], "one fetch per preview clip", "it turns the HTTP cache off with CDP (Network.setCacheDisabled), Chromium only")) {
		const cp = await ctx.newPage();
		const cdp = await ctx.newCDPSession(cp);
		await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
		const clipRequests = {};
		cp.on("request", (r) => {
			const url = r.url();
			if (!url.startsWith("blob:") && /\.(webm|mp4)$/.test(new URL(url).pathname)) clipRequests[new URL(url).pathname] = (clipRequests[new URL(url).pathname] ?? 0) + 1;
		});
		await cp.goto(site.url(ALL));
		await cp.waitForSelector(".game-card:visible");
		await cp.evaluate(() => NeonArcade.catalogs);
		// A clip plays (not paused) from play(), before its fetch and decode
		// have landed: until every playing one has a frame to show.
		const firstScreen = await settled(
			() =>
				cp.evaluate(() =>
					[...document.querySelectorAll("video.card-preview")]
						.filter((v) => !v.paused)
						.map((v) => ({ game: v.closest(".game-card").dataset.game, src: v.currentSrc, poster: !!v.poster, ready: v.readyState })),
				),
			(vs) => vs.length > 0 && vs.every((v) => v.poster && v.src.startsWith("blob:") && v.ready >= 2),
			15_000,
		);
		check("at 390x844 the first screen plays its previews, over their posters", firstScreen.length > 0 && firstScreen.every((v) => v.poster && v.src.startsWith("blob:") && v.ready >= 2), firstScreen);
		await cp.evaluate(async () => {
			for (const c of document.querySelectorAll(".game-card")) {
				c.scrollIntoView();
				await new Promise((r) => setTimeout(r, 80));
			}
		});
		await cp.waitForTimeout(1500);
		const twice = Object.entries(clipRequests).filter(([, n]) => n > 1);
		const shared = await cp.evaluate(() => {
			const by = {};
			for (const v of document.querySelectorAll("video.card-preview[src]")) (by[v.closest(".game-card").dataset.game] ??= new Set()).add(v.getAttribute("src"));
			const cards = (id) => document.querySelectorAll(`.game-card[data-game="${CSS.escape(id)}"] video.card-preview[src]`).length;
			return Object.entries(by).filter(([id]) => cards(id) > 1).map(([id, srcs]) => [id, cards(id), srcs.size]);
		});
		check("every card scrolled past: each clip fetched once, however many sections show its game", Object.keys(clipRequests).length >= 5 && !twice.length, { fetched: Object.keys(clipRequests).length, twice });
		// All Games shows each game once now (2026-12-08); any shown twice still shares one copy.
		check("…and a game shown more than once plays one shared copy", shared.every(([, , srcs]) => srcs === 1), shared);
		await cp.close();
	}

	// ------------------------------------------------- one tap, against bots
	//
	// Lokesh, 2026-11-21: "when a user clicks on a game, directly take to the
	// single-player game page (it has a button at bottom to rather play with
	// friends)"; since 2026-12-06 the tap opens the remembered table first
	// (?mode=bots), with no room server, and START GAME plays it. PLAY WITH FRIENDS ends that game and opens the
	// party lobby for it: between rounds at the bottom of the end card
	// (test-bots), during play in PARTY's screen over the game (2026-11-22:
	// "Bottom, between rounds"; no bar, so the game keeps the whole screen).
	console.log("\nportal: one tap on a game starts it against bots");
	for (const [w, h] of PHONE_SIZES) {
		const at = `${w}x${h}`;
		const oc = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true });
		// PLAY WITH FRIENDS asks the room server for a code: an unreachable
		// loopback one, never production (test-bots newContext).
		await oc.addInitScript(() => {
			try {
				localStorage.setItem("neon.rs", "http://127.0.0.1:9");
			} catch {} // a game's sandboxed frame has no storage
		});
		await oc.route("**/api/stats/summary", (r) => r.abort());
		await oc.route("**/summary.json", (r) => r.abort());
		const op = await oc.newPage();
		op.on("pageerror", (e) => check(`${at}: no page error (${e.message})`, false));
		// No room server answers: a bots game must not wait on one.
		const pings = [];
		op.on("request", (r) => /\/ping(?:$|\?)/.test(r.url()) && pings.push(r.url()));
		await op.goto(site.url(ALL));
		await op.waitForSelector(".game-card:visible");
		await op.evaluate(() => NeonArcade.catalogs);
		await op.evaluate(() => (window.__samePage = true));
		const fcard = op.locator('.portal-section .game-card[data-game="neon-fission"]');
		const tapped = Date.now();
		await fcard.locator("h3").tap();
		const tabled = await op.locator(".quick-table .quick-go button").waitFor({ timeout: TIMEOUT }).then(() => Date.now() - tapped, () => null);
		const seen = await op.evaluate(() => ({ choice: !!document.querySelector(".party-choice"), search: location.search }));
		check(`${at}: one tap on a card opens its table, in the page (${tabled} ms), no two-button choice, the address without start`, tabled !== null && !seen.choice && !new URLSearchParams(seen.search).has("start"), { tabled, ...seen });
		await op.locator(".quick-table .quick-go button").click();
		const running = await op.waitForFunction(() => window.__party?.game === "neon-fission" && document.querySelector(".game-frame"), null, { timeout: TIMEOUT }).then(() => true, () => null);
		const ran = await op.evaluate(() => ({
			same: !!window.__samePage,
			bots: window.__party.room.getMembers().filter((m) => m.id.startsWith("bot_")).length,
			code: !!document.querySelector(".party-code-digits"),
			search: location.search,
		}));
		check(`${at}: …START GAME runs that game against bots, in the page`, running !== null && ran.same && ran.bots >= 1, ran);
		check(`${at}: …no party wait: the room server not asked, no party code`, !pings.length && !ran.code, { pings, code: ran.code });
		// A reload mid-game is a fresh bots game, as the tap was (Lokesh,
		// 2026-11-22: "A fresh bots game"): the address keeps the tap's flags
		// while this page plays alone.
		const tapQ = new URLSearchParams(ran.search);
		check(`${at}: …and while it plays alone the address is the tap's (game, fresh, mode=bots, start), for a reload`, tapQ.get("game") === "neon-fission" && tapQ.get("fresh") === "1" && tapQ.get("mode") === "bots" && tapQ.get("start") === "1", ran.search);
		await op.reload();
		const reran = await op
			.waitForFunction(() => window.__party?.game === "neon-fission" && document.querySelector(".game-frame"), null, { timeout: TIMEOUT })
			.then(() => op.evaluate(() => ({ bots: window.__party.room.getMembers().filter((m) => m.id.startsWith("bot_")).length, screen: !!document.querySelector(".party-quick, .party-choice") && !document.getElementById("party").hidden })), () => null);
		check(`${at}: a reload mid-game starts a new game against bots at once, not the party screen`, !!reran && reran.bots >= 1 && !reran.screen, reran);
		// No bar over or under the game (Lokesh, 2026-11-22: "Bottom, between
		// rounds"): the frame keeps the whole screen. During play PLAY WITH
		// FRIENDS is in the party screen pulled up over the game (PARTY).
		const full = await op.evaluate(() => ({ frame: Math.round(document.querySelector(".game-frame").getBoundingClientRect().bottom), fixed: [...document.body.children].filter((n) => n.getClientRects().length && getComputedStyle(n).position === "fixed" && n.getBoundingClientRect().bottom >= innerHeight - 1 && n.textContent.includes("FRIENDS")).length }));
		check(`${at}: …the game has the whole screen: no PLAY WITH FRIENDS bar at the bottom`, full.frame === h && full.fixed === 0, full);
		await op.locator(".party-pill").tap();
		await op.locator(".party-peek").waitFor({ timeout: TIMEOUT });
		const peekBtn = op.locator(".party-peek button", { hasText: "PLAY WITH FRIENDS" });
		const pb = await peekBtn.boundingBox().catch(() => null);
		const peekFloors = await phoneFloors(op, ".party-peek");
		check(`${at}: PARTY over the game offers PLAY WITH FRIENDS, 44px, inside the screen, beside BACK TO GAME and CHANGE PLAYERS`, !!pb && pb.height >= 44 && pb.x >= 0 && pb.x + pb.width <= w && (await op.locator(".party-peek button", { hasText: "CHANGE PLAYERS" }).count()) === 1 && !peekFloors.taps.length && !peekFloors.text.length, { pb, peekFloors });
		// It ends the game, so it asks first, as END GAME does (review,
		// 2026-11-22): KEEP PLAYING keeps it; yes opens the lobby.
		await peekBtn.tap();
		const asked = op.locator('dialog.neon-ask[open]');
		const askedText = await asked.textContent({ timeout: 5000 }).catch(() => null);
		await op.locator('dialog.neon-ask[open] [data-ask="no"]').tap().catch(() => {});
		await op.waitForTimeout(300);
		check(`${at}: …it asks before ending the game, and KEEP PLAYING keeps it`, /End Neon Fission/i.test(askedText ?? "") && (await op.evaluate(() => window.__party.game)) === "neon-fission", askedText);
		await op.locator(".party-peek button", { hasText: "CHANGE PLAYERS" }).tap();
		const askedSeats = await asked.textContent({ timeout: 5000 }).catch(() => null);
		await op.locator('dialog.neon-ask[open] [data-ask="no"]').tap().catch(() => {});
		await op.waitForTimeout(300);
		check(`${at}: …so does CHANGE PLAYERS beside it`, /End Neon Fission/i.test(askedSeats ?? "") && (await op.evaluate(() => window.__party.game)) === "neon-fission", askedSeats);
		await peekBtn.tap();
		await op.locator('dialog.neon-ask[open] [data-ask="yes"]').tap();
		await op.waitForFunction(() => !window.__party.game && document.querySelector(".party-quick"), null, { timeout: TIMEOUT }).catch(() => {});
		const lobby = await op.evaluate(() => ({
			game: window.__party.game,
			title: document.querySelector(".lobby-title")?.textContent,
			invite: [...document.querySelectorAll("#party button")].some((b) => b.textContent === "INVITE A FRIEND" && b.getClientRects().length),
			start: [...document.querySelectorAll(".party-quick button")].some((b) => b.textContent === "START GAME"),
			addBot: [...document.querySelectorAll(".party-quick button")].some((b) => b.textContent === "ADD BOT"),
			says: document.querySelector(".party-quick .party-bots-count")?.textContent,
			members: window.__party.room.getMembers().length,
			peek: !!document.querySelector(".party-peek"),
		}));
		check(`${at}: PLAY WITH FRIENDS ends the bots game and opens the lobby for it (its name, INVITE A FRIEND, START GAME)`, lobby.game === null && lobby.title === "NEON FISSION" && lobby.invite && lobby.start, lobby);
		check(`${at}: …the party screen is the lobby now, not pulled up over a game`, !lobby.peek, lobby);
		const lobbyQ = await op.evaluate(() => location.search);
		check(`${at}: …and the address drops the tap's flags, so a reload rejoins rather than starting a bots game`, !/fresh=|mode=|start=/.test(lobbyQ), lobbyQ);
		check(`${at}: …the lobby keeps the table that was playing (its bots), and says who is at it`, lobby.addBot && lobby.members >= 2 && lobby.says === `${lobby.members} players: You and ${lobby.members - 1} bot${lobby.members === 2 ? "" : "s"}`, lobby);
		// The seats from the lobby: ADD BOT seats one more, and the table is remembered for the game.
		await op.locator(".party-quick button", { hasText: "ADD BOT" }).tap();
		const more = await settled(() => op.evaluate(() => ({ members: window.__party.room.getMembers().length, says: document.querySelector(".party-quick .party-bots-count")?.textContent, saved: JSON.parse(localStorage.getItem("neon.table") ?? "{}")["neon-fission"]?.n })), (x) => x.members === lobby.members + 1);
		check(`${at}: the lobby's ADD BOT seats one more, and the table is remembered for Neon Fission`, more.members === lobby.members + 1 && more.says?.startsWith(`${more.members} players`) && more.saved === more.members, more);
		const lobbyFloors = await phoneFloors(op, "#party .party-quick");
		check(`${at}: …the lobby's seats: taps 44px, text 12px, no sideways scroll`, !lobbyFloors.taps.length && !lobbyFloors.text.length && (await op.evaluate(() => document.documentElement.scrollWidth)) <= w, lobbyFloors);
		// The next tap on the card starts that remembered table.
		await op.goto(site.url(ALL));
		await op.waitForSelector(".game-card:visible");
		await op.locator('.portal-section .game-card[data-game="neon-fission"] h3').tap();
		await op.waitForFunction(() => window.__party?.game === "neon-fission", null, { timeout: TIMEOUT }).catch(() => {});
		const again = await op.evaluate(() => window.__party?.room?.getMembers().length ?? 0);
		check(`${at}: …and the next tap on the card plays that table at once (${more.members} players)`, again === more.members, again);
		// A people-only game has no bots: its lobby with friends, straight away.
		await op.goto(site.url(ALL));
		await op.waitForSelector(".game-card:visible");
		await op.locator('.game-card[data-game="lokeshmohanty/draw-guess"] h3').first().tap();
		await op.locator("button", { hasText: "INVITE A FRIEND" }).first().waitFor({ timeout: TIMEOUT }).catch(() => {});
		const dg = await op.evaluate(() => ({ game: window.__party?.game, choice: !!document.querySelector(".party-choice"), invite: [...document.querySelectorAll("#party button")].some((b) => b.textContent === "INVITE A FRIEND") }));
		check(`${at}: a people-only game (Draw & Guess) opens straight on its lobby with friends, no choice first`, dg.game === null && !dg.choice && dg.invite, dg);
		// A one-device game starts at once, with no PLAY WITH FRIENDS (one phone, passed round).
		await op.goto(site.url(ALL));
		await op.waitForSelector(".game-card:visible");
		await op.locator('.game-card[data-game="undercover"] h3').first().tap();
		await op.waitForFunction(() => window.__party?.game === "undercover", null, { timeout: TIMEOUT }).catch(() => {});
		const uc = { game: await op.evaluate(() => window.__party?.game) };
		await op.locator(".party-pill").tap().catch(() => {});
		await op.locator(".party-peek").waitFor({ timeout: TIMEOUT }).catch(() => {});
		uc.friends = await op.locator(".party-peek button", { hasText: "PLAY WITH FRIENDS" }).count();
		check(`${at}: a one-device game (Undercover) starts at once, and offers no PLAY WITH FRIENDS`, uc.game === "undercover" && uc.friends === 0, uc);
		await oc.close();
	}
	{
		// A tap with a seat this browser still has saved (review, 2026-11-22):
		// with no room server (offline, or none answering) the token is
		// kept, since nothing released it; with a seat another tab holds, the
		// bots game starts anyway, with a note, and that tab keeps its token
		// (Lokesh, 2026-11-23: "Start the bots game anyway").
		const tc = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
		await tc.addInitScript(() => {
			try {
				localStorage.setItem("neon.rs", "http://127.0.0.1:9");
			} catch {}
		});
		const t1 = await tc.newPage();
		await t1.goto(site.url(ALL));
		await t1.waitForSelector(".game-card:visible");
		const seat = { code: "123456", id: "seatheldbyothertab", secret: "s3cret" };
		await t1.evaluate((t) => localStorage.setItem("neon.room", JSON.stringify(t)), seat);
		await t1.locator('[data-section="popular"] .game-card[data-game="connect4"] h3').tap();
		await passTable(t1, TIMEOUT).catch(() => {}); // its table (2026-12-06): START GAME
		await t1.waitForFunction(() => window.__party?.game === "connect4", null, { timeout: TIMEOUT }).catch(() => {});
		await t1.waitForTimeout(3000); // the background probe's time to fail
		const kept = await t1.evaluate(() => ({ game: window.__party?.game, token: JSON.parse(localStorage.getItem("neon.room") ?? "null")?.code ?? null }));
		check("a tap with a saved seat and no room server: the game runs, and the token is kept (nothing released it)", kept.game === "connect4" && kept.token === seat.code, kept);
		const t2 = await tc.newPage();
		await t2.goto(site.url("?page=contribute"));
		await t2.evaluate((id) => void navigator.locks.request(`neon.seat.${id}`, () => new Promise(() => {})), seat.id);
		await t1.goto(site.url(ALL));
		await t1.waitForSelector(".game-card:visible");
		await t1.locator('[data-section="popular"] .game-card[data-game="connect4"] h3').tap();
		await passTable(t1, TIMEOUT).catch(() => {}); // its table (2026-12-06): START GAME
		await t1.waitForFunction(() => window.__party?.game === "connect4", null, { timeout: TIMEOUT }).catch(() => {});
		const busy = await t1.evaluate(() => ({
			game: window.__party?.game ?? null,
			note: [...document.querySelectorAll(".neon-toast")].map((t) => t.textContent).join(" | "),
			screen: /open in another tab/i.test(document.querySelector(".lobby-status")?.textContent ?? ""),
			token: JSON.parse(localStorage.getItem("neon.room") ?? "null")?.code ?? null,
		}));
		check("…a seat another tab holds: the tap starts the bots game anyway, notes \"Your party is still open in another tab\", and leaves that tab its token", busy.game === "connect4" && /Your party is still open in another tab/.test(busy.note) && !busy.screen && busy.token === seat.code, busy);
		await tc.close();
	}
	{
		// Recently played and the card's SINGLE PLAYER take the same one tap.
		await p.goto(site.url(ALL));
		await p.waitForSelector(".game-card:visible");
		const links = await p.evaluate(() => {
			const g = NeonArcade.CATALOG.find((x) => x.id === "connect4");
			return { tap: NeonArcade.portal.tapLink(g), solo: document.querySelector('.game-card[data-game="connect4"] .card-play.is-bots')?.getAttribute("href") };
		});
		const q = new URLSearchParams(links.tap.slice(2));
		check("a card's SINGLE PLAYER is the same address, its table (mode=bots, no start)", q.get("mode") === "bots" && !q.has("start") && links.solo === links.tap, links);
		await p.goto(site.url("index.html?page=games&tab=mine"));
		const chip = await p.locator("[data-recent] .recent-game").first().getAttribute("href", { timeout: TIMEOUT }).catch(() => null);
		check("…and so is a Recently played chip", !!chip && !new URLSearchParams(chip.slice(2)).has("start") && new URLSearchParams(chip.slice(2)).get("mode") === "bots", chip);
		await p.goto(site.url(ALL));
		await p.waitForSelector(".game-card:visible");
	}

	// ------------------------------------------------------ the grids
	//
	// Lokesh, 2026-11-21: My Games "vertical scrollable with multiple
	// columns", and a genre's own page the same, from All Games.
	console.log("\nportal: My Games and a genre's page are grids");
	for (const [w, h] of PHONE_SIZES) {
		const at = `${w}x${h}`;
		const gc = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true });
		await gc.addInitScript(() => {
			try {
				localStorage.setItem("neon.favs", JSON.stringify(["connect4", "neon-bid", "neon-fission", "undercover", "lokeshmohanty/sudoku"]));
			} catch {}
		});
		const gp = await gc.newPage();
		const grid = (sel) =>
			gp.evaluate(
				([sel, w]) => {
					const row = document.querySelector(sel);
					const cards = [...row.querySelectorAll(".game-card")].filter((c) => !c.hidden);
					const rects = cards.map((c) => c.getBoundingClientRect());
					return {
						isGrid: row.classList.contains("is-grid"),
						cols: new Set(rects.map((r) => Math.round(r.left))).size,
						rows: new Set(rects.map((r) => Math.round(r.top))).size,
						sideways: row.scrollWidth > row.clientWidth + 1 || document.documentElement.scrollWidth > w,
						whole: rects.every((r) => r.left >= 0 && r.right <= w + 0.5 && r.width >= 44 && r.height >= 44),
						n: cards.length,
					};
				},
				[sel, w],
			);
		await gp.goto(site.url("index.html?page=games&tab=mine"));
		await gp.waitForSelector('[data-section="favs"]:not([hidden]) .game-card');
		const mine = await grid('[data-section="favs"] .section-row');
		check(`${at}: My Games' favourites are a grid: two columns, rows going down, no sideways scroll, every card whole and at least 44px`, mine.isGrid && mine.cols === 2 && mine.rows === Math.ceil(mine.n / 2) && !mine.sideways && mine.whole, mine);
		const mineFloors = await phoneFloors(gp, '[data-section="favs"] .section-row');
		check(`${at}: …its text at least 12px`, !mineFloors.text.length, mineFloors.text);
		// All Games (Lokesh, 2026-12-08): New Games, Popular Games and All
		// Games, each a grid going down; Popular's six are two rows of three.
		await gp.goto(site.url(ALL));
		await gp.waitForSelector('[data-section="rest"]:not([hidden]) .game-card');
		await gp.evaluate(() => NeonArcade.catalogs);
		const fresh = await grid('[data-section="new"] .section-row');
		const pop = await grid('[data-section="popular"] .section-row');
		const rest = await grid('[data-section="rest"] .section-row');
		check(`${at}: All Games' New Games is a grid three across, All Games two: no sideways scroll, every card whole`, fresh.isGrid && fresh.cols === Math.min(3, fresh.n) && fresh.rows === Math.ceil(fresh.n / 3) && rest.isGrid && rest.cols === 2 && rest.rows === Math.ceil(rest.n / 2) && [fresh, rest].every((g) => !g.sideways && g.whole), { fresh, rest });
		const sortAt = await gp.evaluate(() => ({ inHead: !!document.querySelector('[data-section="rest"] .section-head [data-rest-sort] .filter-sort'), barShown: [...document.querySelectorAll("[data-chips] .sort-row")].some((r) => !r.hidden) }));
		check(`${at}: …All Games' sort sits at its heading's right, not in a row of its own`, sortAt.inHead && !sortAt.barShown, sortAt);
		check(`${at}: …Popular Games' six are two rows of three`, pop.isGrid && pop.n === 6 && pop.cols === 3 && pop.rows === 2 && !pop.sideways && pop.whole, pop);
		const popFloors = await phoneFloors(gp, '[data-section="popular"] .section-row');
		check(`${at}: …its text at least 12px`, !popFloors.text.length, popFloors.text);
		check(`${at}: …no SEE ALL: the genres are the chips now`, (await gp.locator("[data-see-all]").count()) === 0);
		// An old genre page's address: All Games with that genre's chip on.
		await gp.goto(site.url("index.html?page=games&tab=all&genre=party"));
		await gp.waitForSelector(".games-grid:not([hidden]) .game-card:not([hidden])", { timeout: TIMEOUT }).catch(() => {});
		const was = await gp.evaluate(() => ({
			url: location.search,
			on: [...document.querySelectorAll("[data-chips] [aria-pressed='true']")].map((b) => b.textContent),
			shown: [...document.querySelectorAll(".games-grid .game-card:not([hidden])")].map((c) => c.dataset.game),
			party: NeonArcade.CATALOG.filter((g) => (g.categories ?? []).includes("party")).map((g) => g.id),
		}));
		check(`${at}: an old genre=party address is All Games with the Party chip on, and the address says so`, !/genre=/.test(was.url) && /tags=party/.test(was.url) && was.on.includes("Party") && was.shown.length === was.party.length && was.party.every((id) => was.shown.includes(id)), was);
		await gp.goto(site.url("index.html?page=games&tab=all&genre=nope"));
		await gp.waitForSelector('[data-section="rest"]:not([hidden]) .game-card');
		const nope = await gp.evaluate(() => ({ url: location.search, on: document.querySelectorAll("[data-chips] [aria-pressed='true']").length }));
		check(`${at}: …an unknown genre is plain All Games, the address without it`, !/genre=|tags=/.test(nope.url) && nope.on === 0, nope);
		await gc.close();
	}
	{
		const ph = await p.evaluate(() => document.querySelector("[data-search]").placeholder);
		check('the search box says "Search games", and advertises no filters', ph === "Search games", ph);
	}

	// ------------------------------------------------------ first visit's name
	//
	// Lokesh, 2026-11-21: "first time a user enters, pop up asking for his
	// name (default: random two word title case name), with a button to
	// generate a new random name". Away under automation (lib/rules.js's
	// rule); localStorage neon.namePrompt = "on" brings it back here.
	console.log("\nportal: tag chips, search and sort (lib/game-filter.js)");
	await portalFilter(browser, (x) => site.url(x), check);

	console.log("\nportal: a first visit asks for a name");
	const TWO_WORDS = /^[A-Z][a-z-]+ [A-Z][a-z-]+$/;
	for (const [w, h] of PHONE_SIZES) {
		const at = `${w}x${h}`;
		const nc = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true });
		await nc.addInitScript(() => {
			try {
				localStorage.setItem("neon.namePrompt", "on");
				localStorage.setItem("neon.rs", "http://127.0.0.1:9");
			} catch {} // a game's sandboxed frame has no storage
		});
		const np = await nc.newPage();
		const native = [];
		np.on("dialog", (d) => (native.push(d.type()), d.dismiss()));
		if (w === 390) await np.goto(site.url("index.html"));
		else {
			// At 354: a game running first (one tap's address), then ← Games:
			// the dialog over the portal, with the party live behind it.
			await np.goto(site.url("?game=connect4&fresh=1&mode=bots&start=1"));
			await np.waitForFunction(() => window.__party?.game === "connect4", null, { timeout: TIMEOUT });
			await np.locator(".top-band .portal-link").tap();
		}
		const dlg = np.locator("dialog.name-prompt[open]");
		const opened = await dlg.waitFor({ timeout: TIMEOUT }).then(() => true, () => false);
		const first = await np.evaluate(() => ({ value: document.getElementById("name-prompt-field")?.value, focus: document.activeElement?.id, def: NeonArcade.defaultName() }));
		check(`${at}: a first visit opens the name dialog over the portal, in the page (no native prompt)`, opened && !native.length, { opened, native });
		check(`${at}: …the field holds a random two-word Title Case name (this device's default), focused`, TWO_WORDS.test(first.value ?? "") && first.value.length <= 16 && first.value === first.def && first.focus === "name-prompt-field", first);
		const box = await dlg.boundingBox();
		const nf = await phoneFloors(np, "dialog.name-prompt");
		check(`${at}: …it fits: inside the screen, taps 44px, text 12px`, box && box.x >= 0 && box.x + box.width <= w && box.y >= 0 && box.y + box.height <= h && !nf.taps.length && !nf.text.length && nf.measured.taps >= 3, { box, nf });
		const rolled = [];
		for (let i = 0; i < 3; i++) {
			await np.locator(".name-prompt-roll").tap();
			rolled.push(await np.locator("#name-prompt-field").inputValue());
		}
		check(`${at}: NEW NAME gives another two-word name each time`, rolled.every((n) => TWO_WORDS.test(n) && n.length <= 16) && new Set([first.value, ...rolled]).size === 4, rolled);
		if (w === 390) {
			// THAT'S ME keeps what the field says — typed, here.
			await np.locator("#name-prompt-field").fill("Ada");
			await np.locator(".name-prompt-ok").tap();
		} else {
			// Escape keeps the suggested name (the last rolled), not a half-typed edit.
			await np.locator("#name-prompt-field").fill("Half typ");
			await np.keyboard.press("Escape");
		}
		const want = w === 390 ? "Ada" : rolled.at(-1);
		const saved = await settled(() => np.evaluate(() => ({ open: !!document.querySelector("dialog.name-prompt"), name: localStorage.getItem("neon.name") })), (x) => !x.open);
		check(`${at}: ${w === 390 ? "THAT'S ME saves the name typed" : "Escape closes it and keeps the suggested name"} where the party reads it`, !saved.open && saved.name === want, { saved, want });
		if (w !== 390) {
			// The party live behind the portal takes the name at once (review, 2026-11-22).
			const live = await np.evaluate(() => window.__party?.room?.self()?.name);
			check(`${at}: …and the party running behind the portal takes it at once`, live === want, { live, want });
		}
		await np.reload();
		await np.waitForSelector(".view-portal [data-nav] .site-tab", { timeout: TIMEOUT }); // My Games may hold no card
		await np.waitForTimeout(300);
		check(`${at}: …and it is never asked again`, (await np.locator("dialog.name-prompt").count()) === 0);
		if (w === 390) {
			await np.goto(site.url("?game=connect4&fresh=1&mode=bots"));
			await np.waitForFunction(() => window.__party?.room, null, { timeout: TIMEOUT });
			check(`${at}: …the party uses it`, (await np.evaluate(() => window.__party.room.self()?.name)) === "Ada");
		}
		await nc.close();
	}
	{
		// A signed-in account with a display name: used, never asked.
		const sc = await browser.newContext({ viewport: { width: 390, height: 844 } });
		await sc.addInitScript(() => {
			try {
				localStorage.setItem("neon.namePrompt", "on");
				localStorage.setItem("neon.token", "test-token");
			} catch {}
		});
		await sc.route("**/api/me", (r) => r.fulfill({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: JSON.stringify({ id: "u1", name: "Grace Hopper", identities: [] }) }));
		await sc.route("**/api/**", (r) => (r.request().url().endsWith("/api/me") ? r.fallback() : r.fulfill({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: "{}" })));
		const sp = await sc.newPage();
		await sp.goto(site.url("index.html"));
		await sp.waitForSelector(".game-card:visible");
		const used = await settled(() => sp.evaluate(() => localStorage.getItem("neon.name")), (n) => n === "Grace Hopper", 5000);
		await sp.waitForTimeout(300);
		check("signed in with a display name: not asked, and that name is the player's", used === "Grace Hopper" && (await sp.locator("dialog.name-prompt").count()) === 0, used);
		await sc.close();
		// Never asked: no dialog under automation without the switch, and the
		// default is a friendly random name, the same on every visit — not "Linux".
		const dc = await browser.newContext({ viewport: { width: 390, height: 844 } });
		const dp = await dc.newPage();
		await dp.goto(site.url("index.html"));
		await dp.waitForSelector(".game-card:visible");
		await dp.waitForTimeout(300);
		const d1 = await dp.evaluate(() => NeonArcade.defaultName());
		await dp.reload();
		await dp.waitForSelector(".game-card:visible");
		const d2 = await dp.evaluate(() => NeonArcade.defaultName());
		check("under automation the dialog stays away (the suites are not stopped by it)", (await dp.locator("dialog.name-prompt").count()) === 0);
		check("a name nobody chose is a random two-word name, kept for the device (not the device's name)", TWO_WORDS.test(d1) && d1 === d2 && !/^(Linux|Android|iPhone|Mac|Windows)$/.test(d1), { d1, d2 });
		const pool = await dp.evaluate(() => ({ a: NeonArcade.names.adjectives.length, n: NeonArcade.names.nouns.length, fit: NeonArcade.names.adjectives.flatMap((a) => NeonArcade.names.nouns.map((n) => `${a} ${n}`)).filter((s) => s.length <= 16).length }));
		check("…from big lists: at least 200 adjectives and 250 nouns, over 50,000 names that fit the 16-character field", pool.a >= 200 && pool.n >= 250 && pool.fit > 50_000, pool);
		await dc.close();
	}

	console.log("\nportal: previews when no video plays");
	// Every video fails (offline, or a browser that plays neither format):
	// each card shows its ~5 KB poster, still — never the 0.4–1 MB gif.
	const vp = await ctx.newPage();
	const gifs = [];
	await vp.route(/\.(webm|mp4)$/, (route) => route.abort());
	vp.on("request", (r) => r.url().endsWith(".gif") && gifs.push(r.url()));
	await vp.goto(site.url(ALL));
	await vp.waitForSelector(".game-card:visible");
	await vp.evaluate(async () => {
		for (const c of document.querySelectorAll(".game-card")) {
			c.scrollIntoView();
			await new Promise((r) => setTimeout(r, 60));
		}
	});
	const posters = await vp
		.waitForFunction(() => !document.querySelector("video.card-preview") && [...document.querySelectorAll("img.card-preview")].every((i) => /\.webp$|placeholder/.test(i.src)), null, { timeout: TIMEOUT })
		.then(() => true, () => false);
	check("a card whose videos fail shows its poster", posters, await vp.evaluate(() => [...document.querySelectorAll(".card-preview")].map((e) => e.tagName + " " + (e.currentSrc || e.src || "")).slice(0, 4)));
	check("…and no gif is downloaded instead", !gifs.length, gifs.slice(0, 3).join(", "));
	await vp.close();
} catch (err) {
	check(`unexpected: ${err.message.split("\n")[0]}`, false);
} finally {
	await browser.close();
	site.stop();
}
console.log(failures ? `\n${failures} portal check(s) failed` : "\nall portal checks passed");
process.exit(failures ? 1 : 0);
