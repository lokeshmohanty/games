// scripts/check-game-filter.mjs — the search, the tag chips and the sort
// (lib/game-filter.js) as a person uses them, at 390x844 and 354x696: the
// portal's All Games and My Games (test-portal) and the party screen's game
// list (test-party). One file, so both suites hold the same filter to the
// same checks.

import { phoneFloors } from "./serve.mjs";

/** A chip scrolled out of its row (the portal's row scrolls sideways) is off the screen, not short. */
const scrolledOut = (t) => t[0] === "filter-chip" && /off the screen/.test(t[6]) && t[2] >= 44 && t[3] >= 44;

async function phone(browser, w, h) {
	const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
	await ctx.addInitScript(() => {
		try {
			localStorage.setItem("neon.rs", "http://127.0.0.1:9");
			localStorage.setItem("neon.plays", JSON.stringify({ connect4: 50, "lokeshmohanty/sudoku": 90, "neon-bid": 5 }));
		} catch {}
	});
	const p = await ctx.newPage();
	const errors = [];
	p.on("pageerror", (e) => errors.push(e.message));
	const cat = async () => p.evaluate(async () => (await NeonArcade.catalogs, Object.fromEntries(NeonArcade.CATALOG.map((g) => [g.id, { tags: g.tags ?? [], cats: g.categories ?? [], min: g.players?.min ?? g.seats.min, t: g.title }]))));
	return { ctx, p, errors, cat };
}

/** The portal: chips under the search, a chip, two, with a search, each sort, nothing found and CLEAR, Back, My Games. */
export async function portalFilter(browser, url, check) {
	for (const [w, h] of [
		[390, 844],
		[354, 696],
	]) {
		const { ctx, p, errors, cat: catOf } = await phone(browser, w, h);
		const site = { url };
		await p.goto(site.url("?page=games&tab=all"));
		await p.locator(".filter-chip").first().waitFor();
		await p.evaluate(() => NeonArcade.catalogs);
		await p.waitForTimeout(400);
		const grid = () => p.evaluate(() => [...document.querySelectorAll(".games-grid:not([hidden]) .game-card:not([hidden])")].map((c) => c.dataset.game));
		const cat = await catOf();
		const chipsShown = await p.evaluate(() => [...document.querySelectorAll(".filter-chip")].map((b) => b.dataset.chip));
		check(`${w}: All Games: chips under the search`, chipsShown.length >= 5 && (await p.evaluate(() => document.querySelector("[data-chips]").getBoundingClientRect().top >= document.querySelector(".search").getBoundingClientRect().bottom)), chipsShown);
		const f0 = await phoneFloors(p, ".search, [data-chips]", { hit: true });
		// A chip scrolled out of its row (the row scrolls sideways) is off the screen, not short.
		const short0 = f0.taps.filter((t) => !(t[0] === "filter-chip" && /off the screen/.test(t[6]) && t[2] >= 44 && t[3] >= 44));
		check(`${w}: chips and sort 44px, 12px text`, !short0.length && !f0.text.length, f0);
		const rowInfo = await p.evaluate(() => { const r = document.querySelector(".chip-slot .filter-chips"); return { scrolls: r.scrollWidth > r.clientWidth, one: new Set([...r.children].map((c) => Math.round(c.getBoundingClientRect().top))).size === 1, top: document.querySelector("[data-sections]").getBoundingClientRect().top }; });
		check(`${w}: one chip row, scrolling inside itself; the sections start within the first screen`, rowInfo.one && rowInfo.top < h * 0.6, rowInfo);
		check(`${w}: no sideways scroll`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
		if (process.env.NEON_SHOTS) await p.screenshot({ path: `${process.env.NEON_SHOTS}/portal-chips-${w}x${h}.png` });
		await p.locator('.filter-chip[data-chip="party"]').click();
		let g1 = await grid();
		check(`${w}: a chip (Party) gives one grid of party games`, g1.length > 0 && g1.every((id) => cat[id].cats.includes("party")) && /tags=party/.test(p.url()), { g1, url: p.url() });
		await p.locator('.filter-chip[data-chip="cards"]').click();
		let g2 = await grid();
		check(`${w}: two chips (Party + Cards): every one`, g2.length > 0 && g2.length <= g1.length && g2.every((id) => cat[id].cats.includes("party") && cat[id].tags.includes("cards")), g2);
		await p.locator("[data-search]").fill("bridge");
		let g3 = await grid();
		check(`${w}: a chip plus search`, g3.length >= 0 && g3.every((id) => g2.includes(id)) && g3.length < g2.length || g3.length === 1, { g3, g2 });
		await p.locator("[data-search]").fill("");
		// sorts
		const day = await p.evaluate(() => NeonArcade.RELEASED ?? {});
		for (const how of ["az", "players", "popular", "recent", "newest"]) {
			await p.locator(".filter-sort").first().selectOption(how);
			const ids = await grid();
			const ts = ids.map((id) => cat[id]);
			let ok;
			if (how === "az") ok = ids.every((id, i) => !i || cat[ids[i - 1]].t.localeCompare(cat[id].t, undefined, { sensitivity: "base" }) <= 0);
			if (how === "players") ok = ts.every((g, i) => !i || ts[i - 1].min <= g.min);
			if (how === "popular") { const n = { connect4: 50, "lokeshmohanty/sudoku": 90, "neon-bid": 5 }; ok = ids.every((id, i) => !i || (n[ids[i - 1]] ?? 0) >= (n[id] ?? 0)); }
			if (how === "recent") ok = ids.length > 0;
			if (how === "newest") ok = ids.every((id, i) => !i || (day[ids[i - 1]] ?? "") >= (day[id] ?? ""));
			check(`${w}: sort ${how} orders the grid, in the address`, ok && new URL(p.url()).searchParams.get("sort") === how, { ids, url: p.url() });
		}
		// a nothing
		await p.locator("[data-search]").fill("zzzzqq");
		const none = await p.evaluate(() => ({ shown: !document.querySelector(".filter-empty").hidden, text: document.querySelector(".filter-empty").textContent }));
		check(`${w}: nothing matches: says so with CLEAR`, none.shown && /No game matches/.test(none.text) && /CLEAR/.test(none.text), none);
		await p.locator(".filter-clear").click();
		check(`${w}: CLEAR: chips off, search empty, sections back`, await p.evaluate(() => !document.querySelector('.filter-chip[aria-pressed="true"]') && document.querySelector("[data-search]").value === "" && !document.querySelector("[data-sections]").hidden));
		// Alone: games with bots, not a one-phone game that needs three people.
		await p.locator('.filter-chip[data-chip="solo"]').click();
		const alone = await grid();
		check(`${w}: Alone: Connect 4 (bots) in, Undercover (three people) out`, alone.includes("connect4") && !alone.includes("undercover"), alone);
		await p.locator('.filter-chip[data-chip="solo"]').click();
		// Duel: two-player games, and bigger ones that play as well with two.
		await p.locator('.filter-chip[data-chip="duel"]').click();
		const duel = await grid();
		check(`${w}: Duel: Connect 4 and Five in a Row (2–4 players) in, Ludo out`, duel.includes("connect4") && duel.includes("lokeshmohanty/five-in-a-row") && !duel.includes("lokeshmohanty/ludo"), duel);
		await p.locator('.filter-chip[data-chip="duel"]').click();
		// Back restores
		await p.locator('.filter-chip[data-chip="strategy"]').click();
		const before = await grid();
		// The first card on show: a chip hides the others in place, and New Games
		// (newest first) can lead with one it hides (Defuse under Strategy, 2026-12-12).
		await p.locator(".games-grid .game-card .card-open:visible").first().click();
		await p.waitForFunction(() => /game=/.test(location.search), null, { timeout: 15000 });
		await p.goBack();
		await p.locator(".filter-chip").first().waitFor();
		await p.waitForTimeout(500);
		const after = await grid();
		const pressed = await p.evaluate(() => [...document.querySelectorAll('.filter-chip[aria-pressed="true"]')].map((b) => b.dataset.chip));
		check(`${w}: Back restores the chip and its grid`, pressed.join() === "strategy" && after.join() === before.join(), { pressed, before, after });
		// My Games
		await p.evaluate(() => { localStorage.setItem("neon.favs", JSON.stringify(["connect4", "lokeshmohanty/bridge", "neon-bid", "lokeshmohanty/sudoku"])); });
		await p.goto(site.url("?page=games&tab=mine"));
		await p.locator('[data-section="favs"] .game-card').first().waitFor();
		await p.waitForTimeout(400);
		const mine = () => p.evaluate(() => [...document.querySelectorAll('[data-section="favs"] .game-card:not([hidden])')].map((c) => c.dataset.game));
		const m0 = await mine();
		await p.locator('.filter-chip[data-chip="duel"]').click();
		const m1 = await mine();
		check(`${w}: My Games: a chip thins its grid`, m1.length > 0 && m1.length < m0.length && m1.every((id) => cat[id].tags.includes("duel")), { m0, m1 });
		await p.locator(".filter-sort").selectOption("az");
		await p.locator('.filter-chip[data-chip="duel"]').click();
		const m2 = await mine();
		check(`${w}: My Games: A–Z`, m2.every((id, i) => !i || cat[m2[i - 1]].t.localeCompare(cat[id].t, undefined, { sensitivity: "base" }) <= 0), m2);
		const f1 = await phoneFloors(p, "[data-chips]", { hit: true });
		check(`${w}: My Games chips 44px/12px`, !f1.taps.filter((t) => !(t[0] === "filter-chip" && /off the screen/.test(t[6]) && t[2] >= 44 && t[3] >= 44)).length && !f1.text.length, f1);
		if (process.env.NEON_SHOTS) await p.screenshot({ path: `${process.env.NEON_SHOTS}/mygames-chips-${w}x${h}.png` });
		check(`${w}: no page errors`, !errors.length, errors);
		await ctx.close();
	}
}

/** The party screen: typing narrows, a chip filters, both, a roster change keeps them and the focus, CLEAR, A–Z kept on the device. */
export async function partyFilter(browser, url, check) {
	for (const [w, h] of [
		[390, 844],
		[354, 696],
	]) {
		const { ctx, p, errors, cat: catOf } = await phone(browser, w, h);
		const site = { url };
		await p.goto(site.url("./"));
		const cat = await catOf();
		await p.goto(site.url("?party&fresh=1"));
		await p.locator(".party-filter input").waitFor({ timeout: 20000 });
		const plist = () => p.evaluate(() => [...document.querySelectorAll(".party-game")].map((c) => c.dataset.game));
		const all = await plist();
		await p.locator(".party-filter input").fill("sudo");
		const q1 = await plist();
		check(`${w}: party: typing narrows the list`, q1.length >= 1 && q1.length < all.length && q1.includes("lokeshmohanty/sudoku"), q1);
		await p.locator(".party-filter input").fill("");
		await p.locator('.party-filter .filter-chip[data-chip="cards"]').click();
		const c1 = await plist();
		check(`${w}: party: a chip filters`, c1.length > 0 && c1.every((id) => cat[id]?.tags.includes("cards")), c1);
		await p.locator(".party-filter input").fill("ru");
		await p.locator(".party-filter input").focus();
		await p.keyboard.press("End");
		const c2 = await plist();
		check(`${w}: party: chip and search together`, c2.length >= 1 && c2.every((id) => c1.includes(id)), c2);
		// ADD BOT re-renders: kept, focus kept
		await p.evaluate(() => window.__party.room.addBot());
		await p.waitForTimeout(500);
		const kept = await p.evaluate(() => ({ q: document.querySelector(".party-filter input").value, focus: document.activeElement?.dataset?.partySearch !== undefined, chips: [...document.querySelectorAll('.party-filter .filter-chip[aria-pressed="true"]')].map((b) => b.dataset.chip), n: document.querySelectorAll(".party-game").length }));
		check(`${w}: party: a roster change keeps the text, the chip and the focus`, kept.q === "ru" && kept.chips.join() === "cards" && kept.focus && kept.n === c2.length, kept);
		await p.locator(".party-filter input").fill("zzzq");
		await p.locator(".party-no-match .filter-clear").click();
		const cl = await plist();
		check(`${w}: party: CLEAR brings every game back`, cl.length === all.length, cl.length);
		await p.locator(".party-filter .filter-sort").selectOption("az");
		const az = await plist();
		check(`${w}: party: A–Z`, az.every((id, i) => !i || (cat[az[i - 1]]?.t ?? "").localeCompare(cat[id]?.t ?? "", undefined, { sensitivity: "base" }) <= 0), az);
		check(`${w}: party: the sort kept on the device`, (await p.evaluate(() => localStorage.getItem("neon.party.sort"))) === "az");
		await p.evaluate(() => document.querySelector(".party-filter").scrollIntoView({ block: "center" }));
		await p.waitForTimeout(200);
		const f2 = await phoneFloors(p, ".party-filter", { hit: true });
		check(`${w}: party filter 44px/12px, no sideways scroll`, !f2.taps.length && !f2.text.length && (await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)), f2);
		if (process.env.NEON_SHOTS) await p.screenshot({ path: `${process.env.NEON_SHOTS}/party-filter-${w}x${h}.png` });
		check(`${w}: no page errors`, !errors.length, errors);
		await ctx.close();
	}
}
