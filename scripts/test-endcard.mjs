#!/usr/bin/env node
/**
 * test-endcard.mjs — what the end card remembers (lib/retention.js,
 * lib/history.js; docs/platform.md "The end card's extras"), on a phone,
 * 390x844.
 *
 *   node scripts/test-endcard.mjs
 *
 * Connect 4 against a bot, three wins in a row: the rival's name and record,
 * the nearest achievement, SHARE (copied with a "Copied" toast when there is
 * no share sheet; the share sheet's text when there is), the offer "TRY
 * HARD?" after the third win that starts the next match at Hard and is
 * remembered; never twice for the streak. Every tap 44px, no sideways scroll.
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { serve, gameScope, phoneFloors } from "./serve.mjs";
import { loadPlaywright } from "./playwright.mjs";

const SITE = await serve(8739);
const TIMEOUT = 30_000;
const chrome = [process.env.CHROME, "/run/current-system/sw/bin/google-chrome-stable", "/run/current-system/sw/bin/chromium", join(homedir(), ".nix-profile", "bin", "google-chrome-stable")].filter(Boolean).find((p) => existsSync(p));
if (!chrome) {
	console.error("error: no system Chrome found; set CHROME=/path/to/chrome");
	process.exit(1);
}
let failures = 0;
const check = (label, ok, detail = "") => {
	console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${ok || !detail ? "" : ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
	if (!ok) failures++;
};

const { chromium } = loadPlaywright();
const browser = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
await ctx.addInitScript(() => {
	try {
		localStorage.setItem("neon.rs", "http://127.0.0.1:9");
	} catch {}
	window.NeonArcade = window.NeonArcade || {};
	window.NeonArcade.firstDraw = () => 0;
	// No share sheet and a clipboard that keeps what it was given.
	window.__copied = null;
	try {
		Object.defineProperty(navigator, "share", { value: undefined, configurable: true });
		Object.defineProperty(navigator, "clipboard", { value: { writeText: async (t) => ((window.__copied = t), undefined) }, configurable: true });
	} catch {}
});
const page = await ctx.newPage();
page.on("pageerror", (err) => {
	console.log(`  FAIL page error: ${err.message}`);
	failures++;
});

/** In the running match: our turn, three in a row on the bottom, the fourth wins. */
async function winNow() {
	const F = await gameScope(page, TIMEOUT);
	// A fresh match (the last one's view may still be there): nobody has won, at most the bot's opening move.
	await F.waitForFunction(() => window.arcade.view?.started && !window.arcade.view.winner && window.arcade.view.moves <= 1 && window.arcade.view.turn === window.arcade.view.you, null, { timeout: TIMEOUT });
	await F.evaluate(() => {
		const me = s.turn;
		const them = 3 - me;
		s.board = Array.from({ length: 6 }, () => Array(7).fill(0));
		s.board[5] = [me, me, me, 0, 0, 0, 0];
		s.board[4] = [them, them, them, 0, 0, 0, 0];
		s.moves = 6;
		window.arcade.act({ col: 3 });
	});
	await page.locator(".managed-over h2").waitFor({ timeout: TIMEOUT });
}
/** The card as measured: its lines, buttons (with sizes), width. */
const card = () =>
	page.evaluate(() => {
		const c = document.querySelector(".managed-over");
		const box = c.firstElementChild.getBoundingClientRect();
		return {
			title: c.querySelector("h2").textContent,
			names: [...c.querySelectorAll(".managed-name")].map((n) => n.firstChild.textContent),
			notes: [...c.querySelectorAll(".managed-notes p")].map((p) => p.textContent),
			buttons: [...c.querySelectorAll("button")].map((b) => ({ t: b.textContent.trim(), h: Math.round(b.getBoundingClientRect().height), w: Math.round(b.getBoundingClientRect().width), right: Math.round(b.getBoundingClientRect().right), left: Math.round(b.getBoundingClientRect().left) })),
			box: { left: Math.round(box.left), right: Math.round(box.right), top: Math.round(box.top), bottom: Math.round(box.bottom) },
			doc: document.documentElement.scrollWidth,
		};
	});

try {
	console.log("the end card's memory, 390x844");
	await page.goto(SITE.url("?game=connect4&mode=bots"));
	await page.locator(".quick-table button", { hasText: "START GAME" }).click({ timeout: TIMEOUT });

	// The board, the roster and the end card say one name for the bot.
	const botNames = async () => {
		const F = await gameScope(page, TIMEOUT);
		return {
			board: await F.evaluate(() => (window.arcade.party?.members ?? []).filter((m) => String(m.id).startsWith("bot_")).map((m) => m.name)),
			roster: await page.evaluate(() => window.__party.room.getMembers().filter((m) => String(m.id).startsWith("bot_")).map((m) => m.name)),
		};
	};
	const first = await botNames();
	check("Medium table: the roster and the board (the frame's party) both name the bot NOVA", JSON.stringify(first.roster) === '["NOVA"]' && JSON.stringify(first.board) === '["NOVA"]', first);
	await winNow();
	let k = await card();
	check("win 1: YOU WIN, the bot is a persona (NOVA at Medium), not a seat number", k.title === "YOU WIN" && k.names.includes("NOVA"), k.names);
	check("…its rival line: 'You lead Nova 1–0'", k.notes.includes("You lead Nova 1–0"), k.notes);
	check("…no offer yet", !k.buttons.some((b) => /^TRY /.test(b.t)), k.buttons);
	const taps = (kk) => kk.buttons.filter((b) => b.h < 44);
	check("…every button 44px high, inside the card, no sideways scroll", !taps(k).length && k.buttons.every((b) => b.left >= k.box.left - 1 && b.right <= k.box.right + 1) && k.doc <= 390 && k.box.left >= 0 && k.box.right <= 390, k);
	check("…SHARE is there", k.buttons.some((b) => b.t === "SHARE"));

	await page.locator(".managed-over button", { hasText: "SHARE" }).click();
	await page.waitForFunction(() => window.__copied, null, { timeout: 5000 });
	const copied = await page.evaluate(() => window.__copied);
	const lines = copied.split("\n");
	check("SHARE with no share sheet copies: title and result, then the link", /^Connect 4 · Won/.test(lines[0]) && /\?game=connect4$/.test(lines[lines.length - 1]), copied);
	check("…no tracking parameters, no board", !/utm_|[?&](?!game=)\w+=/.test(copied) && !/[a-g][1-6]/.test(lines[0]), copied);
	check("…and a 'Copied' toast", await page.locator("text=Copied").first().isVisible({ timeout: 3000 }).catch(() => false));

	// Share sheet when there is one.
	await page.evaluate(() => {
		window.__shared = null;
		Object.defineProperty(navigator, "share", { value: async (d) => void (window.__shared = d), configurable: true });
		window.__copied = null;
	});
	await page.locator(".managed-over button", { hasText: "SHARE" }).click();
	await page.waitForFunction(() => window.__shared, null, { timeout: 5000 });
	check("with a share sheet, the text goes there, not to the clipboard", /Connect 4 · Won/.test(await page.evaluate(() => window.__shared.text)) && (await page.evaluate(() => window.__copied)) === null);
	await page.evaluate(() => Object.defineProperty(navigator, "share", { value: undefined, configurable: true }));

	await page.locator(".managed-over button", { hasText: "PLAY AGAIN" }).click();
	await winNow();
	k = await card();
	check("win 2: 'You lead Nova 2–0'", k.notes.includes("You lead Nova 2–0"), k.notes);
	check("…the nearest achievement, with what is left (Hat Trick: 1 more in a row)", k.notes.some((n) => /1 more in a row for Hat Trick/.test(n)), k.notes);
	check("…still no offer", !k.buttons.some((b) => /^TRY /.test(b.t)));

	await page.locator(".managed-over button", { hasText: "PLAY AGAIN" }).click();
	await winNow();
	k = await card();
	check("win 3: 'TRY HARD?' is offered, 44px", k.buttons.some((b) => b.t === "TRY HARD?" && b.h >= 44), k.buttons);
	check("…the card still fits 390x844", !taps(k).length && k.doc <= 390 && k.box.top >= 0 && k.box.bottom <= 844, k);
	// The smallest phone with everything on the card: notes, the offer, every button.
	await page.setViewportSize({ width: 354, height: 696 });
	await page.waitForTimeout(200);
	const small = await page.evaluate(() => {
		const c = document.querySelector(".managed-over");
		const box = c.firstElementChild.getBoundingClientRect();
		const body = c.querySelector(".managed-body");
		const btns = [...c.querySelectorAll(".managed-actions button")].map((b) => {
			const r = b.getBoundingClientRect();
			return { t: b.textContent.trim(), top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), h: Math.round(r.height) };
		});
		return { box: { top: Math.round(box.top), bottom: Math.round(box.bottom), left: Math.round(box.left), right: Math.round(box.right) }, notes: c.querySelectorAll(".managed-notes p").length, btns, doc: document.documentElement.scrollWidth, bodyScrolls: body.scrollHeight > body.clientHeight + 1, boxScrolls: c.firstElementChild.scrollHeight > c.firstElementChild.clientHeight + 1 };
	});
	check("354x696 with every extra: the rival line, the nearest achievement, the offer all there", small.notes >= 2 && small.btns.some((b) => b.t === "TRY HARD?"), small);
	check("…every main button is on the screen, 44px, inside the card, and the card does not scroll its footer", small.btns.every((b) => b.top >= small.box.top && b.bottom <= small.box.bottom && b.bottom <= 696 && b.h >= 44 && b.left >= 0 && b.right <= 354) && !small.boxScrolls && small.doc <= 354, small);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.locator(".managed-over button", { hasText: "SEE THE BOARD" }).click();
	await page.locator(".managed-over button", { hasText: "SHOW RESULT" }).click();
	await page.locator(".managed-over button", { hasText: "TRY HARD?" }).click();
	await page.locator(".managed-over").waitFor({ state: "detached", timeout: TIMEOUT });
	const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("neon.options") ?? "{}").connect4?.botLevel);
	check("tapping it remembers Hard for the game (neon.options)", saved === "hard", String(saved));
	const F = await gameScope(page, TIMEOUT);
	const hard = await F.waitForFunction(() => window.arcade.view?.started && window.arcade.view.level === "hard" && window.arcade.view.moves <= 1, null, { timeout: TIMEOUT }).then(() => true, () => false);
	check("…and the rematch is at Hard, straight in (the game's own state says so)", hard);

	const second = await botNames();
	check("Hard table: roster and board both say REX, not the party's old name", JSON.stringify(second.roster) === '["REX"]' && JSON.stringify(second.board) === '["REX"]', second);
	await winNow();
	k = await card();
	check("the next win is against Rex, a fresh record", k.names.includes("REX") && k.notes.includes("You lead Rex 1–0"), [k.names, k.notes]);
	check("…and no second offer for a streak already offered", !k.buttons.some((b) => /^TRY /.test(b.t)), k.buttons);
	const rivals = await page.evaluate(() => JSON.parse(localStorage.getItem("neon.rivals") ?? "{}"));
	check("neon.rivals holds both personas, per game", rivals.connect4?.NOVA?.[0] === 3 && rivals.connect4?.REX?.[0] === 1, rivals);

	// ---- "Notify me when tomorrow's is ready?" on a solo daily's card (lib/daily-ping.js).
	// No daily game is in this repo (they are pinned from web-games), so Connect 4's
	// result is made to look like a Sudoku daily of today at the one place the card
	// asks (NeonArcade.dailyPing.prompt): the card, its layout and the answers are real.
	console.log("\nthe daily-ready question, 390x844 and 354x696");
	await page.evaluate(() => {
		localStorage.removeItem("neon.dailyping");
		localStorage.removeItem("neon.dailyping.pending");
		const P = NeonArcade.dailyPing;
		if (!P.__real) {
			P.__real = P.prompt;
			P.prompt = (id, r, t) => (window.__daily ? P.__real("lokeshmohanty/sudoku", { ...r, facts: { ...r.facts, dailyDate: new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10) } }, t) : P.__real(id, r, t));
		}
		window.__daily = false;
	});
	const again = async () => {
		await page.locator(".managed-over button", { hasText: "PLAY AGAIN" }).click();
		await winNow();
	};
	const ping = () =>
		page.evaluate(() => {
			const b = document.querySelector(".managed-over .managed-ping");
			if (!b) return null;
			const r = b.getBoundingClientRect();
			const c = document.querySelector(".managed-over").firstElementChild.getBoundingClientRect();
			return {
				text: b.querySelector(".managed-ping-text").textContent,
				buttons: [...b.querySelectorAll("button")].map((x) => ({ t: x.textContent.trim(), h: Math.round(x.getBoundingClientRect().height), l: Math.round(x.getBoundingClientRect().left), r: Math.round(x.getBoundingClientRect().right) })),
				h: Math.round(r.height),
				inCard: r.left >= c.left - 1 && r.right <= c.right + 1,
				above: r.bottom <= document.querySelector(".managed-actions").getBoundingClientRect().top + 1,
				doc: document.documentElement.scrollWidth,
				state: localStorage.getItem("neon.dailyping"),
			};
		});
	await again();
	check("a result that is not a daily: no question", (await ping()) === null);
	await page.evaluate(() => (window.__daily = true));
	await again();
	let q = await ping();
	check("a daily: 'Notify me when tomorrow's Connect 4 is ready?' with YES, NO and DON'T ASK AGAIN", q?.text === "Notify me when tomorrow's Connect 4 is ready?" && q.buttons.map((b) => b.t).join("|") === "YES|NO|DON'T ASK AGAIN", q);
	check("…every tap 44px, inside the card, above the actions, no sideways scroll", q.buttons.every((b) => b.h >= 44 && b.l >= 0 && b.r <= 390) && q.inCard && q.above && q.doc <= 390, q);
	const f = await phoneFloors(page, ".managed-over .managed-ping", { hit: true });
	check(`…text ≥ 12px, taps ≥ 44px by box and hit area (${f.measured.text} texts, ${f.measured.taps} taps)`, f.measured.taps === 3 && !f.text.length && !f.taps.length, f);
	await page.setViewportSize({ width: 354, height: 696 });
	await page.waitForTimeout(200);
	q = await ping();
	const fit = await page.evaluate(() => {
		const c = document.querySelector(".managed-over").firstElementChild;
		const a = document.querySelector(".managed-over .managed-actions").getBoundingClientRect();
		return { actionsOn: a.bottom <= 696, cardScrolls: c.scrollHeight > c.clientHeight + 1 };
	});
	check("354x696: the same, every tap 44px, and the card's own buttons stay on the screen", q.buttons.every((b) => b.h >= 44 && b.l >= 0 && b.r <= 354) && q.inCard && q.doc <= 354 && fit.actionsOn, { q, fit });
	await page.setViewportSize({ width: 390, height: 844 });
	await page.waitForTimeout(200);
	const before = (await ping()).h;
	await page.locator(".managed-over .managed-ping button", { hasText: /^NO$/ }).click();
	q = await ping();
	check("NO: remembered as 'no', the answer shown, and the card does not move (the space is kept)", JSON.parse(q.state).sudoku === "no" && q.buttons.length === 0 && q.h === before, { q, before });
	await again();
	q = await ping();
	check("…asked again after the next daily", q?.buttons.length === 3, q);
	await page.locator(".managed-over .managed-ping button", { hasText: "DON'T ASK AGAIN" }).click();
	check("DON'T ASK AGAIN: remembered as 'never'", JSON.parse((await ping()).state).sudoku === "never");
	await again();
	check("…and never asked for that game again", (await ping()) === null);
	// YES, signed out: the sign-in sheet (a full-page redirect later), and the intent kept for after it.
	await page.evaluate(() => localStorage.removeItem("neon.dailyping"));
	await again();
	await page.locator(".managed-over .managed-ping button", { hasText: /^YES$/ }).click();
	await page.locator("dialog[open] button", { hasText: "WITH GITHUB" }).waitFor({ timeout: TIMEOUT });
	const st = await page.evaluate(() => ({ pending: localStorage.getItem("neon.dailyping.pending"), ping: localStorage.getItem("neon.dailyping") }));
	check("YES signed out: the sign-in sheet opens, the game waits as pending, nothing is turned on yet", JSON.parse(st.pending ?? "{}").game === "sudoku" && st.ping === null, st);
	// After the redirect: signed in, the permission still needs a tap → a TURN ON card.
	// Closing the sheet without signing in cancels the YES (no surprise enabling days later).
	await page.evaluate(() => document.querySelector("dialog[open]")?.close());
	await page.waitForFunction(() => localStorage.getItem("neon.dailyping.pending") === null, null, { timeout: 3000 }).catch(() => {});
	check("closing the sign-in sheet without signing in forgets the pending YES", (await page.evaluate(() => localStorage.getItem("neon.dailyping.pending"))) === null);
	// A sign-in that came back long after (over 15 minutes) is not the one asked for.
	await page.evaluate(() => {
		localStorage.setItem("neon.dailyping.pending", JSON.stringify({ game: "sudoku", at: Date.now() - 16 * 60_000 }));
		Object.defineProperty(NeonArcade.account, "me", { configurable: true, get: () => ({ id: "x" }) });
		return NeonArcade.dailyPing.resume();
	});
	check("a pending YES older than 15 minutes is dropped: no card, nothing turned on", (await page.locator(".neon-daily-offer").count()) === 0 && (await page.evaluate(() => localStorage.getItem("neon.dailyping.pending"))) === null);
	await page.evaluate(() => {
		localStorage.setItem("neon.dailyping.pending", JSON.stringify({ game: "sudoku", at: Date.now() }));
		Object.defineProperty(NeonArcade.account, "me", { configurable: true, get: () => ({ id: "x" }) });
		return NeonArcade.dailyPing.resume();
	});
	const offer = page.locator(".neon-daily-offer");
	check("coming back signed in: a TURN ON card finishes it (the permission wants a tap)", (await offer.waitFor({ timeout: 5000 }).then(() => true, () => false)) && (await offer.locator("button").allTextContents()).join() === "TURN ON,NOT NOW");
	const fo = await phoneFloors(page, ".neon-daily-offer", { hit: true });
	check("…44px taps, text ≥ 12px", !fo.text.length && !fo.taps.length && fo.measured.taps === 2, fo);
	await offer.locator("button", { hasText: "NOT NOW" }).click();
	check("NOT NOW forgets the pending YES", (await page.evaluate(() => localStorage.getItem("neon.dailyping.pending"))) === null && (await offer.count()) === 0);
	await page.evaluate(() => delete NeonArcade.account.me);
	// Notifications cannot work here (iOS outside the Home Screen, say): the reason, not a YES.
	await page.evaluate(() => {
		localStorage.removeItem("neon.dailyping");
		delete window.PushManager;
	});
	await again();
	q = await ping();
	check("no Push API: it says why, and only offers DON'T ASK AGAIN (no YES that does nothing)", q?.text.startsWith("Notifications for tomorrow's Connect 4 are not available here.") && q.buttons.map((b) => b.t).join() === "DON'T ASK AGAIN" && q.buttons[0].h >= 44, q);
} finally {
	await browser.close();
	SITE.stop();
}
if (failures) {
	console.error(`\n${failures} failed`);
	process.exit(1);
}
console.log("\nok");
