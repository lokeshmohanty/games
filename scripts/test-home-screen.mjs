// scripts/test-home-screen.mjs — the home screen's retention pieces at
// 390x844 (docs/platform.md "The home screen's retention"): the day streak
// (🔥, ❄ freezes, "A freeze kept your streak" once), the CONTINUE tile, and
// the welcome-back sheet that never stacks with What's new. Every check is an
// assertion on layout: no sideways scroll, no tap under 44px.

import { PHONE_SIZES, phoneFloors, serve } from "./serve.mjs";
import { launchEngine, loadPlaywright } from "./playwright.mjs";

const TIMEOUT = 20_000;
let failures = 0;
const check = (label, ok, detail = "") => {
	console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${!ok && detail !== "" ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
	if (!ok) failures++;
};
const pw = loadPlaywright();
const site = await serve(8760);
const browser = await launchEngine(pw);

const DAY = 86_400_000;
const dayOf = (t) => {
	const d = new Date(t);
	return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY);
};
const today = dayOf(Date.now());
const SU = "lokeshmohanty/sudoku";
const sudokuSave = { puzzle: "1".repeat(81), solution: "2".repeat(81), level: "easy", entries: "0".repeat(81), elapsed: 1000 };

/** A fresh context with `seed` (localStorage) put in once, before the page's own code. */
async function open(seed, path = "index.html?page=games&tab=mine", ready = ".view-portal", at = null) {
	const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
	if (at != null) await ctx.clock.install({ time: at });
	await ctx.addInitScript((seed) => {
		if (sessionStorage.getItem("seeded")) return;
		sessionStorage.setItem("seeded", "1");
		for (const [k, v] of Object.entries(seed)) localStorage.setItem(k, typeof v === "string" ? v : JSON.stringify(v));
	}, seed);
	const p = await ctx.newPage();
	p.on("pageerror", (e) => check(`no page error (${e.message})`, false));
	await p.goto(site.url(path));
	await p.waitForSelector(ready, { state: "attached" });
	await p.evaluate(() => NeonArcade.catalogs);
	return { ctx, p };
}
const overflow = (p) => p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
const box = async (p, sel) => (await p.locator(sel).first().boundingBox()) ?? null;
const base = { "neon.visit": String(Date.now() - 2 * DAY), "neon.changes.seen": "2099-01-01" }; // not away; nothing unseen (a first visit would set it anyway)

try {
	console.log("\nhome screen: the day streak and a freeze (🔥 ❄)");
	{
		const { ctx, p } = await open({
			...base,
			"neon.daily": { cur: 6, best: 9, last: today - 1, freezes: 1 },
			"neon.favs": [SU],
			"neon.recent": [SU],
			"neon.stats": { [SU]: { played: 4, solved: 3, failed: 1, puzzle: true, dayStreak: 3, bestDays: 3, lastDay: today - 1 } },
		});
		await p.waitForSelector("[data-streak]");
		check("the arcade's streak reads \"🔥 6 days\"", (await p.locator("[data-flame]").innerText()).replace(/\s+/g, " ").trim() === "🔥 6 days", await p.locator("[data-flame]").innerText());
		check("…with \"❄ 1\" beside it", (await p.locator("[data-freeze]").innerText()).replace(/\s+/g, " ").trim() === "❄ 1");
		check("…and no freeze message when none was used", (await p.locator("[data-froze]").count()) === 0);
		const card = await p.locator(`.game-card[data-game="${SU}"] .game-you`).first().innerText();
		check("a game's card shows its own day streak (🔥 3 days)", /🔥 3 days/.test(card), card);
		const b = await box(p, "[data-streak]");
		check("the streak sits inside the screen (390 wide, no sideways scroll)", b && b.x >= 0 && b.x + b.width <= 390 && (await overflow(p)) <= 0, { b, overflow: await overflow(p) });
		await ctx.close();
	}
	{
		console.log("\nhome screen: nothing at 0, decay on read");
		const { ctx, p } = await open({ ...base, "neon.daily": { cur: 3, best: 3, last: today - 5, freezes: 0 } });
		check("a streak that lapsed shows nothing", (await p.locator("[data-streak]").count()) === 0);
		await ctx.close();
		const two = await open({ ...base, "neon.daily": { cur: 8, best: 8, last: today - 2, freezes: 1 } });
		check("one missed day with a freeze held: the streak still shows (it is bridged by the next play)", (await two.p.locator("[data-flame]").innerText()).includes("8 days"));
		await two.ctx.close();
		const lost = await open({ ...base, "neon.daily": { cur: 8, best: 8, last: today - 3, freezes: 2 } });
		check("two missed days: shows nothing, freezes or not", (await lost.p.locator("[data-streak]").count()) === 0);
		await lost.ctx.close();
	}
	{
		console.log("\nhome screen: a page left open reads the clock again (midnight, coming back)");
		// 23:59:50 on the day after `last`'s next day: still alive; ten seconds later a day has been missed.
		const now = new Date();
		const late = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 50).getTime();
		const { ctx, p } = await open({ ...base, "neon.daily": { cur: 5, best: 5, last: today - 1, freezes: 0 } }, undefined, undefined, late);
		await p.waitForSelector("[data-flame]");
		check("just before midnight the flame shows (played yesterday)", (await p.locator("[data-flame]").count()) === 1);
		await p.clock.fastForward(15_000);
		await p.waitForFunction(() => !document.querySelector("[data-flame]"), null, { timeout: TIMEOUT }).then(
			() => check("…and at midnight, with no reload, the lapsed streak is gone", true),
			() => check("…and at midnight, with no reload, the lapsed streak is gone", false, "the flame is still there"),
		);
		await ctx.close();
		const back = await open({ ...base, "neon.daily": { cur: 5, best: 5, last: today - 1, freezes: 0 } });
		await back.p.waitForSelector("[data-flame]");
		await back.p.evaluate((d) => {
			localStorage.setItem("neon.daily", JSON.stringify({ cur: 5, best: 5, last: d - 3, freezes: 0 })); // days passed while it slept
			document.dispatchEvent(new Event("visibilitychange"));
		}, today);
		await back.p.waitForFunction(() => !document.querySelector("[data-flame]"), null, { timeout: TIMEOUT }).then(
			() => check("a tab that comes back visible reads the streak again", true),
			() => check("a tab that comes back visible reads the streak again", false, "the flame is still there"),
		);
		await back.ctx.close();
	}
	{
		console.log("\nhome screen: \"A freeze kept your streak\", once");
		const { ctx, p } = await open({ ...base, "neon.daily": { cur: 8, best: 8, last: today, freezes: 0, froze: today } });
		await p.waitForSelector("[data-froze]");
		check("said when a freeze was used", (await p.locator("[data-froze]").innerText()) === "A freeze kept your streak");
		check("…inside the screen", (await overflow(p)) <= 0);
		await p.reload();
		await p.waitForSelector("[data-streak]");
		check("…and not again after a reload", (await p.locator("[data-froze]").count()) === 0 && JSON.parse(await p.evaluate(() => localStorage.getItem("neon.daily"))).ack === true);
		await ctx.close();
	}
	{
		console.log("\nhome screen: the CONTINUE tile");
		const { ctx, p } = await open({
			...base,
			[`neon.g.${SU}`]: { current: sudokuSave },
			"neon.home.saved": { [SU]: Date.now() - 3 * 60_000 },
		});
		await p.waitForSelector("[data-continue]");
		const text = (await p.locator("[data-continue] .continue-line").innerText()).replace(/\s+/g, " ").trim();
		check("reads \"Continue Sudoku · 3 min ago\"", text === "Continue Sudoku · 3 min ago", text);
		check("…and is honest that the game's own screen needs one more tap", (await p.locator("[data-then]").innerText()) === "Then tap CONTINUE in the game");
		const tile = await box(p, "[data-continue]");
		const open_ = await box(p, ".continue-open");
		const x = await box(p, ".continue-x");
		check("it is the first thing under the title: above the party banner", tile.y < (await box(p, ".party-banner")).y, tile);
		check("the tile and its ✕ are taps of 44px or more, inside the screen", open_.height >= 44 && x.height >= 44 && x.width >= 44 && tile.x >= 0 && tile.x + tile.width <= 390 && (await overflow(p)) <= 0, { open_, x, tile });
		const floors = await phoneFloors(p, "[data-continue]", {});
		check("…no tap or text under the phone floors", !floors.taps.length && !floors.text.length, floors);
		// Opens the game's table at the solo address.
		await Promise.all([p.waitForURL((u) => new URL(u).searchParams.get("game") === SU, { timeout: TIMEOUT }), p.locator(".continue-open").click()]);
		check("tapping it opens the game's table (the party view, not the home screen)", await p.waitForSelector("body[data-view=party]", { timeout: TIMEOUT, state: "attached" }).then(() => true, () => false), `${p.url()} view=${await p.evaluate(() => document.body.dataset.view)}`);
		await p.goBack();
		await p.waitForSelector("[data-continue]");
		await p.locator(".continue-x").click();
		check("✕ dismisses it", (await p.locator("[data-continue]").count()) === 0);
		await p.reload();
		await p.waitForSelector(".view-portal");
		check("…and it stays dismissed after a reload", (await p.locator("[data-continue]").count()) === 0);
		await ctx.close();
		const none = await open({ ...base, [`neon.g.${SU}`]: { current: null }, "neon.home.saved": { [SU]: Date.now() } });
		check("a finished game offers nothing", (await none.p.locator("[data-continue]").count()) === 0);
		await none.ctx.close();
		const solved = await open({ ...base, [`neon.g.${SU}`]: { current: { ...sudokuSave, entries: sudokuSave.solution } }, "neon.home.saved": { [SU]: Date.now() } });
		check("a Sudoku whose grid is filled in right (its real store shape) offers nothing", (await solved.p.locator("[data-continue]").count()) === 0);
		await solved.ctx.close();
	}
	{
		console.log("\nhome screen: the welcome-back sheet (7+ days away) and What's new, as one sheet");
		const { ctx, p } = await open({
			"neon.visit": String(Date.now() - 9 * DAY),
			"neon.changes.seen": "2020-01-01", // everything is unseen: What's new would show too
			"neon.daily": { cur: 2, best: 12, last: today - 9, freezes: 0 },
		});
		await p.waitForSelector("dialog[open]", { timeout: TIMEOUT });
		await p.waitForTimeout(500);
		check("exactly one sheet is open (no stacking)", (await p.locator("dialog[open]").count()) === 1);
		check("it says \"Welcome back!\"", (await p.locator("dialog[open] .neon-sheet-head h2").innerText()) === "Welcome back!");
		const dailies = await p.locator("dialog[open] [data-daily]").evaluateAll((a) => a.map((x) => x.dataset.daily));
		check("today's daily puzzles are listed (those with a daily)", dailies.length >= 1 && dailies.every((id) => ["lokeshmohanty/sudoku", "lokeshmohanty/five-letters", "lokeshmohanty/pixel-logic", "lokeshmohanty/tile-trail", "lokeshmohanty/defuse"].includes(id)), dailies);
		check("your best streak is there (12 days)", /12 days/.test(await p.locator("[data-welcome=best]").innerText()));
		const changes = await p.locator("dialog[open] .whatsnew-list li").count();
		check("the top 3 changes since the last visit, no more", changes === 3, changes);
		const d = await box(p, "dialog[open]");
		check("the sheet is inside the screen", d.x >= 0 && d.x + d.width <= 390 && d.y >= 0 && d.y + d.height <= 844 && (await overflow(p)) <= 0, d);
		const floors = await phoneFloors(p, "dialog[open]", {});
		check("…its links and buttons are 44px or more", !floors.taps.length && !floors.text.length, floors);
		await p.locator("[data-whatsnew=ok]").click();
		await p.waitForSelector("dialog[open]", { state: "detached" });
		await p.reload();
		await p.waitForSelector(".view-portal");
		await p.waitForTimeout(800);
		check("…dismissed, and not again on the next visit", (await p.locator("dialog[open]").count()) === 0);
		await ctx.close();
	}
	{
		console.log("\nhome screen: a deep link after a long absence does not use up the welcome");
		const old = String(Date.now() - 9 * DAY);
		const { ctx, p } = await open({ "neon.visit": old, "neon.changes.seen": "2020-01-01" }, `index.html?game=${SU}&fresh=1&mode=bots`, "body[data-view=party]");
		await p.waitForTimeout(800);
		check("the visit is not stamped by a game's address", (await p.evaluate(() => localStorage.getItem("neon.visit"))) === old);
		await p.goto(site.url("index.html?page=games&tab=mine"));
		await p.waitForSelector("dialog[open]", { timeout: TIMEOUT });
		check("…so the next plain visit still gets the welcome", (await p.locator("dialog[open] .neon-sheet-head h2").innerText()) === "Welcome back!");
		await ctx.close();
	}
	{
		console.log("\nhome screen: an OFF the server has not heard is retried, with no sign-in");
		let seen = [];
		let status = 500;
		const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
		await ctx.addInitScript(() => {
			localStorage.setItem("neon.visit", String(Date.now() - 86_400_000));
			localStorage.setItem("neon.changes.seen", "2099-01-01");
			if (!sessionStorage.getItem("seeded")) {
				sessionStorage.setItem("seeded", "1");
				localStorage.setItem("neon.remind.off", "https://fcm.googleapis.com/fcm/send/abc");
			}
		});
		await ctx.route("**/api/push/reminder", (route) => {
			seen.push({ method: route.request().method(), auth: route.request().headers().authorization ?? null, body: route.request().postDataJSON() });
			route.fulfill({ status, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: status === 200 ? '{"on":false}' : '{"error":"x"}' });
		});
		const p = await ctx.newPage();
		await p.goto(site.url("index.html?page=games&tab=mine"));
		await p.waitForSelector(".view-portal");
		await p.waitForTimeout(1500);
		check("on opening the page the off is sent: endpoint only, no sign-in", seen.length >= 1 && seen[0].method === "PUT" && seen[0].auth === null && seen[0].body.on === false && seen[0].body.endpoint.endsWith("/abc"), seen);
		check("…a failure keeps it pending", (await p.evaluate(() => localStorage.getItem("neon.remind.off"))) !== null);
		status = 200;
		await p.reload();
		await p.waitForSelector(".view-portal");
		await p.waitForTimeout(1500);
		check("…the next open tries again, and once the server answers it is done", (await p.evaluate(() => localStorage.getItem("neon.remind.off"))) === null && seen.length >= 2);
		await ctx.close();
	}
	{
		const { ctx, p } = await open({ "neon.visit": String(Date.now() - 2 * DAY), "neon.changes.seen": "2020-01-01" });
		await p.waitForSelector("dialog[open]", { timeout: TIMEOUT });
		check("not away, changes unseen: What's new alone, as before", (await p.locator("dialog[open] .neon-sheet-head h2").innerText()) === "What's new" && (await p.locator("[data-daily]").count()) === 0);
		await ctx.close();
		const first = await open({});
		await first.p.waitForTimeout(800);
		check("a first visit gets neither", (await first.p.locator("dialog[open]").count()) === 0);
		await first.ctx.close();
	}
	{
		console.log("\nhome screen: Settings, \"Remind me before my streak ends\" (off by default)");
		const { ctx, p } = await open(base);
		await p.locator(".site-menu-btn").click();
		await p.locator(".site-menu-item.acct-theme").click();
		await p.waitForSelector("dialog[open] [data-setting=reminder-on]");
		const off = await p.locator("[data-setting=reminder-off]").getAttribute("aria-pressed");
		check("it is off by default", off === "true" && (await p.locator("[data-setting=reminder-on]").getAttribute("aria-pressed")) === "false");
		const floors = await phoneFloors(p, ".settings-reminder", {});
		check("its On / Off are taps of 44px or more, inside the screen", !floors.taps.length && !floors.text.length && (await overflow(p)) <= 0, floors);
		await p.locator("[data-setting=reminder-on]").click();
		await p.waitForTimeout(400);
		check("signed out, On does not turn on (it needs notifications on an account)", (await p.locator("[data-setting=reminder-off]").getAttribute("aria-pressed")) === "true" && (await p.evaluate(() => localStorage.getItem("neon.remind"))) === null);
		await ctx.close();
	}
	{
		console.log("\nhome screen: Settings, \"Tell me when a daily is ready\" (one switch per daily game)");
		const { ctx, p } = await open(base);
		for (const [w, h] of [[390, 844], [354, 696]]) {
			await p.setViewportSize({ width: w, height: h });
			await p.goto(p.url());
			await p.locator(".site-menu-btn").click();
			await p.locator(".site-menu-item.acct-theme").click();
			await p.waitForSelector("dialog[open] .settings-daily");
			const sw = await p.locator(".settings-daily [role=switch]").evaluateAll((l) => l.map((b) => ({ id: b.dataset.setting, on: b.getAttribute("aria-checked"), dis: b.disabled, h: Math.round(b.getBoundingClientRect().height) })));
			check(`${w}x${h}: a switch each for the five daily games, all off, 44px tall`, sw.map((x) => x.id).join() === "daily-sudoku,daily-five-letters,daily-pixel-logic,daily-tile-trail,daily-defuse" && sw.every((x) => x.on === "false" && x.h >= 44), sw);
			const f = await phoneFloors(p, ".settings-daily", {});
			check("…text ≥ 12px, taps ≥ 44px, nothing sideways", !f.taps.length && !f.text.length && (await overflow(p)) <= 0, f);
			await p.waitForFunction(() => /9 in the morning/.test(document.querySelector(".settings-daily .settings-note")?.textContent ?? ""), null, { timeout: 5000 }).catch(() => {});
			check("…a line saying when it sends, and what needs signing in", /9 in the morning/.test(await p.locator(".settings-daily .settings-note").innerText()), await p.locator(".settings-daily .settings-note").innerText());
		}
		await p.locator(".settings-daily [data-setting=daily-sudoku]").click();
		await p.waitForSelector("dialog[open] button:has-text('WITH GITHUB')", { timeout: TIMEOUT });
		check("signed out, turning one on opens sign-in and remembers the game for afterwards", JSON.parse((await p.evaluate(() => localStorage.getItem("neon.dailyping.pending"))) ?? "{}").game === "sudoku" && (await p.evaluate(() => localStorage.getItem("neon.dailyping"))) === null);
		await ctx.close();
	}
} finally {
	await browser.close();
	site.stop?.();
}
console.log(failures ? `\n${failures} home screen check(s) failed` : "\nall home screen checks passed");
process.exit(failures ? 1 : 0);
