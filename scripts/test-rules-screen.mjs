// scripts/test-rules-screen.mjs — a game's rules (manifest "rules", lib/rules.js),
// in a browser at 390x844.
//
// Since 2026-12-10 a game's RULES.md is on its pre-game page (lib/party.js
// rulesBlock), open there on a device that has not read it, folded once it
// has; it no longer pops up over a game as it starts — unless the reader was
// still reading at START, when the sheet carries on over the game. "?"
// brings the sheet any time; a game without rules has no "?" and no rules
// on its page; the sheet fits the phone in every theme; and with the network
// gone the rules still come, from the service worker's snapshot.
//
// Under automation the page keeps them folded (so the other suites can
// drive games); localStorage "neon.rules" = "on" turns that back on here.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { gameScope, passTable, serve } from "./serve.mjs";
import { loadPlaywright } from "./playwright.mjs";

const TIMEOUT = 30_000;
let failures = 0;
const check = (label, ok, detail = "") => {
	console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${!ok && detail !== "" ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
	if (!ok) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pw = loadPlaywright();
const chrome = [process.env.CHROME, "/run/current-system/sw/bin/google-chrome-stable", "/run/current-system/sw/bin/chromium", "/usr/bin/google-chrome"].filter(Boolean).find(existsSync);
const site = await serve(8746);
const browser = await pw.chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] });

/** A phone that never reaches the real room server, with the first-open sheet on. */
async function phone({ theme = null, scheme = "light", init = null } = {}) {
	const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: scheme });
	await ctx.addInitScript((theme) => {
		try {
			localStorage.setItem("neon.rs", "http://127.0.0.1:9");
			localStorage.setItem("neon.rules", "on");
			if (theme) localStorage.setItem("neon.theme", JSON.stringify(theme));
		} catch {}
	}, theme);
	if (init) await ctx.addInitScript(init);
	const page = await ctx.newPage();
	page.on("pageerror", (e) => check(`no page error (${e.message})`, false));
	return { ctx, page };
}

/** A game's pre-game page (a card's SINGLE PLAYER, ?mode=bots: its table). */
async function table(page, id) {
	await page.goto(site.url(`index.html?game=${id}&mode=bots`));
	await page.locator(".quick-table .quick-go button").waitFor({ timeout: TIMEOUT });
}
/** …and past it (START GAME), into the game. */
async function play(page, id) {
	await table(page, id);
	await passTable(page, TIMEOUT);
	await page.waitForFunction((id) => window.__game?.id === id || window.__party?.room?.getGame?.() === id, id, { timeout: TIMEOUT });
	await gameScope(page, TIMEOUT);
}

const sheet = (page) => page.locator("dialog.rules-sheet[open]");
/** The pre-game page's rules: open, with their text drawn. */
const onPage = (page, ms = TIMEOUT) => page.waitForFunction(() => document.querySelector(".quick-table details.pregame-rules[open] .rules-body h1"), null, { timeout: ms }).then(() => true, () => false);
const shown = (page, ms = TIMEOUT) =>
	sheet(page)
		.waitFor({ state: "visible", timeout: ms })
		.then(() => true)
		.catch(() => false);
/** The sheet's text has arrived (not the loading line). */
const loaded = (page) => page.waitForFunction(() => document.querySelector("dialog.rules-sheet .rules-body h1"), null, { timeout: TIMEOUT }).then(() => true, () => false);

/** Everything about the sheet and the top buttons that "fits a phone" means. */
function layout(page) {
	return page.evaluate(() => {
		const d = document.querySelector("dialog.rules-sheet[open]");
		const r = (n) => n && n.getBoundingClientRect();
		const body = d?.querySelector(".rules-body");
		const ok = d?.querySelector(".rules-ok");
		const box = r(d);
		const okBox = r(ok);
		const cs = d && getComputedStyle(d);
		const bodyCs = body && getComputedStyle(body);
		return {
			sideways: document.documentElement.scrollWidth > innerWidth,
			inView: !!box && box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight,
			gutter: box ? Math.min(box.left, innerWidth - box.right) : 0,
			okInView: !!okBox && okBox.top >= 0 && okBox.bottom <= innerHeight && okBox.height >= 36,
			bodyScrolls: !!body && (body.scrollHeight <= body.clientHeight + 1 || ["auto", "scroll"].includes(bodyCs.overflowY)),
			bodySideways: !!body && body.scrollWidth > body.clientWidth + 1,
			ink: cs?.color,
			paper: cs?.backgroundColor,
		};
	});
}

/** The party's top band (← Games, ?, feedback, favourite, PARTY): inside the phone, clear of each other and of the site's own links. */
function topBar(page) {
	return page.evaluate(() => {
		// The band (lib/party.js .top-band): ← Games and the top-right buttons, one row.
		const btns = [...document.querySelectorAll(".top-band .portal-link, .top-actions > :not([hidden])")].map((b) => b.getBoundingClientRect());
		const over = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
		const others = [...document.querySelectorAll("body > *:not(.top-band) a, body > *:not(.top-band) button")]
			.filter((n) => {
				const s = getComputedStyle(n);
				const b = n.getBoundingClientRect();
				return b.width && b.height && b.top < 60 && s.visibility !== "hidden" && n.closest("[hidden]") === null && n.closest("#party-layer, iframe") === null;
			})
			.map((n) => ({ box: n.getBoundingClientRect(), text: n.textContent.trim().slice(0, 20) }));
		return {
			inside: btns.every((b) => b.left >= 0 && b.right <= innerWidth && b.top >= 0),
			apart: btns.every((a, i) => btns.every((b, j) => i === j || !over(a, b))),
			clash: others.filter((o) => btns.some((b) => over(b, o.box))).map((o) => o.text),
		};
	});
}

try {
	console.log("\nrules: on the pre-game page, not over the game");
	{
		const { ctx, page } = await phone();
		await table(page, "connect4");
		check("Connect 4's pre-game page shows its rules, open, on a first visit", await onPage(page));
		check("…the RULES.md, rendered (title, an example)", await page.evaluate(() => {
			const b = document.querySelector(".quick-table details.pregame-rules .rules-body");
			return /Connect 4/.test(b.querySelector("h1")?.textContent) && [...b.querySelectorAll("h2")].some((h) => /example/i.test(h.textContent));
		}));
		const fit = await page.evaluate(() => {
			const go = document.querySelector(".quick-table .quick-go button").getBoundingClientRect();
			return { startInView: go.top >= 0 && go.bottom <= innerHeight, sideways: document.documentElement.scrollWidth > innerWidth };
		});
		check("…under the seats: START GAME still on the first screen, no sideways scroll", fit.startInView && !fit.sideways, fit);
		check("…and the party record says this person is reading them", await page.waitForFunction(() => window.__party.room.self()?.rulesOpen === true, null, { timeout: 5000 }).then(() => true, () => false));
		check("…not yet marked read while they are open", (await page.evaluate(() => localStorage.getItem("neon.rules.connect4"))) === null);
		await page.locator(".quick-table details.pregame-rules summary").click();
		check("closing them marks them read for this game", await page.waitForFunction(() => localStorage.getItem("neon.rules.connect4") === "seen" && window.__party.room.self()?.rulesOpen !== true, null, { timeout: 5000 }).then(() => true, () => false));
		await passTable(page, TIMEOUT);
		await page.waitForFunction(() => window.__party?.room?.getGame?.() === "connect4", null, { timeout: TIMEOUT });
		await sleep(1500);
		check("the game starts with no rules popping up over it", !(await sheet(page).count()));
		const rulesBtn = page.locator(".top-actions .top-rules");
		check('the "?" is in the party\'s top buttons', await rulesBtn.isVisible());
		check('…labelled for the game ("How to play Connect 4")', /How to play Connect 4/.test((await rulesBtn.getAttribute("aria-label")) ?? ""));
		const t = await topBar(page);
		check("…the top buttons fit the phone, apart, clear of the site's links", t.inside && t.apart && !t.clash.length, t);
		await rulesBtn.click();
		check('"?" opens the rules any time', (await shown(page, 5000)) && (await loaded(page)));
		check("…while the game keeps running underneath", await page.evaluate(() => !!window.__game?.handle));
		const l = await layout(page);
		check("…the sheet fits 390x844: inside the screen, a gutter, GOT IT in view, no sideways scroll", l.inView && l.gutter >= 8 && l.okInView && !l.sideways && !l.bodySideways && l.bodyScrolls, l);
		await page.keyboard.press("Escape");
		check("…and Escape closes them", !(await sheet(page).count()));
		await rulesBtn.click();
		await shown(page, 5000);
		await page.locator("dialog.rules-sheet .neon-sheet-x").click();
		check("…as does ✕", !(await sheet(page).count()));

		await table(page, "connect4");
		await sleep(800);
		check("read once, the pre-game page keeps them folded (still there to open)", (await page.locator(".quick-table details.pregame-rules").count()) === 1 && !(await page.locator(".quick-table details.pregame-rules[open]").count()));

		// Still reading at START: the sheet carries on over the game.
		await table(page, "tic-tac-toe-js");
		check("another game's page has its own rules, open", (await onPage(page)) && /Tic Tac Toe/.test(await page.locator(".quick-table details.pregame-rules h1").textContent()));
		await passTable(page, TIMEOUT);
		check("START while reading them: the rules carry on in the sheet over the game", (await shown(page)) && (await loaded(page)) && /Tic Tac Toe/.test(await page.locator("dialog.rules-sheet h1").textContent()));
		check("…still reading, on the record", await page.evaluate(() => window.__party.room.self()?.rulesOpen === true));
		await page.locator("dialog.rules-sheet .rules-ok").click();
		check("…GOT IT: read, and no longer reading", await page.waitForFunction(() => localStorage.getItem("neon.rules.tic-tac-toe-js") === "seen" && window.__party.room.self()?.rulesOpen !== true, null, { timeout: 5000 }).then(() => true, () => false));
		await ctx.close();
	}

	console.log("\nrules: a game without rules");
	{
		// Tic Tac Toe (JS) with its manifest's "rules" taken away as it registers.
		const { ctx, page } = await phone({
			init: () => {
				const NA = (window.NeonArcade = window.NeonArcade || {});
				let reg;
				Object.defineProperty(NA, "registerFramedGame", {
					configurable: true,
					get: () => reg,
					set: (fn) => {
						reg = (def) => fn(def.id === "tic-tac-toe-js" ? { ...def, rules: undefined } : def);
					},
				});
			},
		});
		await table(page, "tic-tac-toe-js");
		check("no rules on its pre-game page", !(await page.locator(".pregame-rules").count()));
		await passTable(page, TIMEOUT);
		await sleep(1500);
		check("no rules sheet", !(await sheet(page).count()));
		check('no "?"', !(await page.locator(".top-actions .top-rules").isVisible()));
		check("…while feedback and favourite are there", await page.locator(".top-actions .top-fav").isVisible());
		await ctx.close();
	}

	console.log("\nrules: fits 390x844 in every theme");
	for (const [name, theme, scheme] of [
		["paper, light", { theme: "paper", mode: "light" }, "light"],
		["paper, dark", { theme: "paper", mode: "dark" }, "dark"],
		["neon", { theme: "neon", mode: "dark" }, "dark"],
	]) {
		const { ctx, page } = await phone({ theme, scheme });
		await table(page, "neon-bid"); // the longest rules
		check(`${name}: the pre-game page shows them, no sideways scroll`, (await onPage(page)) && !(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)));
		await page.locator(".quick-table details.pregame-rules summary").click();
		await passTable(page, TIMEOUT);
		await page.waitForFunction(() => window.__party?.room?.getGame?.() === "neon-bid", null, { timeout: TIMEOUT });
		await page.locator(".top-actions .top-rules").click();
		const ok = (await shown(page)) && (await loaded(page));
		const l = await layout(page);
		check(`${name}: the sheet fits, GOT IT in view, no sideways scroll`, ok && l.inView && l.okInView && !l.sideways && !l.bodySideways && l.bodyScrolls, l);
		check(`${name}: ink is not the paper's colour`, !!l.ink && l.ink !== l.paper, l);
		await page.screenshot({ path: join(process.env.NEON_SHOTS ?? "/tmp", `rules-${name.replace(/\W+/g, "-")}.png`) }).catch(() => {});
		await page.locator("dialog.rules-sheet .rules-ok").click();
		const t = await topBar(page);
		check(`${name}: the top buttons fit, apart, clear of the site's links`, t.inside && t.apart && !t.clash.length, t);
		await page.screenshot({ path: join(process.env.NEON_SHOTS ?? "/tmp", `rules-top-${name.replace(/\W+/g, "-")}.png`) }).catch(() => {});
		await ctx.close();
	}

	console.log("\nrules: offline");
	{
		const { ctx, page } = await phone({ init: () => {
				try {
					localStorage.setItem("neon.sw", "snapshot");
				} catch {} // the game's sandboxed frame has no storage
			},
		});
		await page.goto(site.url("index.html"));
		await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 20_000 }).catch(() => {});
		// Poll from Node (an async predicate does not wait in Playwright 1.62).
		let cached = false;
		for (const end = Date.now() + 30_000; !cached && Date.now() < end; ) {
			cached = await page.evaluate(async () => {
				for (const k of await caches.keys()) if (await (await caches.open(k)).match("./games/undercover/RULES.md")) return true;
				return false;
			});
			if (!cached) await sleep(200);
		}
		check("the rules are in the service worker's snapshot", cached);
		await ctx.route("**/*", (route) => route.abort("internetdisconnected"));
		await table(page, "neon-survival-mp");
		check("with no network, the pre-game page still shows the rules", (await onPage(page)) && /Neon Survival/.test(await page.locator(".quick-table details.pregame-rules h1").textContent()));
		await ctx.close();
	}
} finally {
	await browser.close();
	site.close?.();
}

console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
