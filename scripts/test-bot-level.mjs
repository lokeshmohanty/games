#!/usr/bin/env node
/**
 * test-bot-level.mjs — the bot level on the pre-game page (game.json
 * "botLevels", docs/sdk-v2.md "The bot level"), on a phone, 390x844.
 *
 *   node scripts/test-bot-level.mjs
 *
 * Connect 4 against a bot: the Options block offers Bots Easy / Medium /
 * Hard, Medium preselected, each choice a 44px tap, no sideways scroll; the
 * pick is remembered per game on the device (a reload keeps it); START hands
 * it to the game (`opts.botLevel`, in the match's state); a game without
 * "botLevels" has no such row.
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { serve, gameScope } from "./serve.mjs";
import { loadPlaywright } from "./playwright.mjs";

const SITE = await serve(8737);
const url = SITE.url;
const TIMEOUT = 30_000;
const chrome = [process.env.CHROME, "/run/current-system/sw/bin/google-chrome-stable", "/run/current-system/sw/bin/chromium", join(homedir(), ".nix-profile", "bin", "google-chrome-stable")].filter(Boolean).find((p) => existsSync(p));
if (!chrome) {
	console.error("error: no system Chrome found; set CHROME=/path/to/chrome");
	process.exit(1);
}
let failures = 0;
const check = (label, ok, detail = "") => {
	console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${ok || !detail ? "" : ` — ${detail}`}`);
	if (!ok) failures++;
};

const { chromium } = loadPlaywright();
const browser = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
// No room server: classic local parties, as the other suites.
await ctx.addInitScript(() => {
	try {
		localStorage.setItem("neon.rs", "http://127.0.0.1:9");
	} catch {}
	window.NeonArcade = window.NeonArcade || {};
	window.NeonArcade.firstDraw = () => 0;
});
const page = await ctx.newPage();
page.on("pageerror", (err) => {
	console.log(`  FAIL page error: ${err.message}`);
	failures++;
});

/** From the address to the pre-game page of `game`, against bots. */
async function toPregame(game) {
	await page.goto(url(`?game=${game}&mode=bots`));
	await page.locator(".pregame-options").waitFor({ timeout: TIMEOUT });
}
const open = async () => {
	const box = page.locator(".pregame-options");
	if (!(await box.evaluate((d) => d.open))) await box.locator("summary").click();
	await page.locator('.pregame-options [data-option="botLevel"]').waitFor({ timeout: TIMEOUT });
};
const level = (v) => page.locator(`.pregame-options [data-qt="opt-botLevel-${v}"]`);
const pressed = async () => {
	const out = [];
	for (const v of ["easy", "medium", "hard"]) if ((await level(v).getAttribute("aria-pressed")) === "true") out.push(v);
	return out;
};

try {
	console.log("the bot level on the pre-game page, 390x844");
	await toPregame("connect4");
	check("the options summary reads the choices as they stand, Medium among them", /Medium/.test(await page.locator(".pregame-options-now").textContent()));
	await open();
	const labels = await page.locator('.pregame-options [data-option="botLevel"] .quick-seg-btn').allTextContents();
	check("three choices: Easy, Medium, Hard", JSON.stringify(labels.map((t) => t.trim())) === JSON.stringify(["Easy", "Medium", "Hard"]), JSON.stringify(labels));
	check("the default reads Medium", JSON.stringify(await pressed()) === JSON.stringify(["medium"]), JSON.stringify(await pressed()));
	const lay = await page.evaluate(() => {
		const row = document.querySelector('.pregame-options [data-option="botLevel"]');
		const btns = [...row.querySelectorAll(".quick-seg-btn")].map((b) => b.getBoundingClientRect());
		return { minH: Math.min(...btns.map((r) => r.height)), minW: Math.min(...btns.map((r) => r.width)), right: Math.max(...btns.map((r) => r.right)), left: Math.min(...btns.map((r) => r.left)), doc: document.documentElement.scrollWidth, label: row.textContent.slice(0, 20) };
	});
	check("each choice is tappable: at least 44px high and wide", lay.minH >= 44 && lay.minW >= 44, JSON.stringify(lay));
	check("no horizontal overflow: the row inside 390px and the page no wider", lay.left >= 0 && lay.right <= 390 && lay.doc <= 390, JSON.stringify(lay));

	await level("hard").click();
	await page.waitForFunction(() => document.querySelector('.pregame-options [data-qt="opt-botLevel-hard"]')?.getAttribute("aria-pressed") === "true", null, { timeout: TIMEOUT });
	check("Hard picked", JSON.stringify(await pressed()) === JSON.stringify(["hard"]));
	const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("neon.options") ?? "{}").connect4?.botLevel);
	check("remembered per game in neon.options", saved === "hard", String(saved));

	await page.reload();
	await page.locator(".pregame-options").waitFor({ timeout: TIMEOUT });
	await open();
	check("after a reload Hard is still the pick", JSON.stringify(await pressed()) === JSON.stringify(["hard"]), JSON.stringify(await pressed()));
	check("…and the summary says Hard", /Hard/.test(await page.locator(".pregame-options-now").textContent()));

	await page.locator(".quick-table button", { hasText: "START GAME" }).click({ timeout: TIMEOUT });
	const F = await gameScope(page, TIMEOUT);
	await F.waitForFunction(() => window.__game?.handle?.debug?.().level, null, { timeout: TIMEOUT }).catch(() => {});
	const lv = await F.evaluate(() => window.__game?.handle?.debug?.().level ?? null).catch(() => null);
	check("START hands Hard to the game (its state's level)", lv === "hard", String(lv));

	// Another game keeps its own pick; one without botLevels has no row.
	await toPregame("neon-fission");
	await open();
	check("another game has its own pick: Neon Fission starts on Medium", JSON.stringify(await pressed()) === JSON.stringify(["medium"]), JSON.stringify(await pressed()));
	await toPregame("connect4");
	check("Connect 4 still Hard (its pick is its own)", /Hard/.test(await page.locator(".pregame-options-now").textContent()));
	const offered = await page.evaluate(() => NeonArcade.gameOptions(NeonArcade.getGame("undercover")).some((o) => o.id === "botLevel"));
	check("a game without botLevels (Undercover) is offered no bot level", offered === false);
} finally {
	await browser.close();
	SITE.stop();
}
if (failures) {
	console.error(`\n${failures} failed`);
	process.exit(1);
}
console.log("\nok");
