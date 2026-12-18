// scripts/test-external.mjs — External Games (src/external.json;
// docs/external-games.md): their cards at the bottom of All Games, and the
// player that frames a site, at 390x844 and 844x390; and a party playing
// one together (OpenFront): the host's lobby link reaches a guest, checked.
// Then My Games (2026-12-11): ★ on an External Game, ADD A GAME (the picker:
// arcade games and sites in one go, search, a chip, unchecking), shortcuts
// of the player's own (added, refused, changed, removed), both kept over a
// reload and synced with an account (the API stubbed); and External Games
// as a collection on Community › Collections.
//
// The real sites are never loaded: every request to their domains is
// answered with a stub page here, and anything else outside the test
// server is refused. The room server points nowhere (neon.rs).
//
// EXTERNAL_SHOTS=<dir> saves a screenshot of each state there.

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { serve, settled } from "./serve.mjs";
import { loadPlaywright } from "./playwright.mjs";

let failures = 0;
const check = (label, ok, detail = "") => {
	console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${!ok && detail !== "" ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
	if (!ok) failures++;
};
const SHOTS = process.env.EXTERNAL_SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const shot = (p, name) => (SHOTS ? p.screenshot({ path: join(SHOTS, `${name}.png`) }) : null);

const LIST = JSON.parse(readFileSync(new URL("../src/external.json", import.meta.url), "utf8"));
const HOSTS = new Set(LIST.map((x) => new URL(x.url).hostname));
const pw = loadPlaywright();
const chrome = [process.env.CHROME, "/run/current-system/sw/bin/google-chrome-stable", "/run/current-system/sw/bin/chromium", "/usr/bin/google-chrome"].filter(Boolean).find(existsSync);
const site = await serve(8751);
const browser = await pw.chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] });
const ALL = "index.html?page=games&tab=all";

/** A context whose outside world is stubs: the listed sites answer with a page naming itself, all else outside fails. */
async function context(viewport, extra = {}) {
	const ctx = await browser.newContext({ viewport, ...extra });
	await ctx.addInitScript(() => localStorage.setItem("neon.rs", "http://127.0.0.1:9"));
	const asked = [];
	await ctx.route(
		(u) => u.protocol.startsWith("http") && u.hostname !== "127.0.0.1" && u.hostname !== "localhost",
		(route) => {
			const u = new URL(route.request().url());
			asked.push(u.hostname);
			if (HOSTS.has(u.hostname)) return route.fulfill({ status: 200, contentType: "text/html", body: `<!doctype html><title>stub</title><body style="margin:0"><h1 id="stub">stub ${u.hostname}</h1></body>` });
			return route.abort();
		},
	);
	return { ctx, asked };
}

/** test-party's invite walk: the host mints an invite, the joiner opens it and replies, the host takes the reply. */
async function invite(inviter, joiner) {
	await inviter.locator("button", { hasText: "ADD PLAYER" }).first().click();
	const box = inviter.locator("textarea.share-code").first();
	await box.waitFor({ timeout: 40_000 });
	await joiner.goto(await box.inputValue());
	const reply = joiner.locator("textarea.share-code").first();
	await reply.waitFor({ timeout: 40_000 });
	await inviter.locator("textarea.share-code").last().fill(await reply.inputValue());
	await inviter.locator("button.neon-btn", { hasText: /^CONNECT$/ }).first().click();
	await joiner.locator(".party-member").first().waitFor({ timeout: 40_000 });
}

try {
	console.log("\nexternal: the cards at the bottom of All Games (390x844)");
	{
		const { ctx } = await context({ width: 390, height: 844 }, { hasTouch: true, isMobile: true });
		const p = await ctx.newPage();
		p.on("pageerror", (e) => check(`no page error (${e.message})`, false));
		await p.goto(site.url(ALL));
		await p.waitForSelector('[data-section="external"] .ext-card');
		await p.evaluate(() => NeonArcade.catalogs);
		const s = await p.evaluate(() => ({
			order: [...document.querySelectorAll("[data-section]:not([hidden])")].map((n) => n.dataset.section),
			title: document.querySelector('[data-section="external"] .section-title')?.textContent,
			cards: [...document.querySelectorAll('[data-section="external"] .ext-card')].map((a) => ({ id: a.dataset.external, href: a.getAttribute("href"), target: a.target, rel: a.rel, label: a.querySelector(".ext-label")?.textContent, out: !!a.querySelector(".ext-out") })),
			gameCardsInIt: document.querySelectorAll('[data-section="external"] .game-card').length,
			elsewhere: [...document.querySelectorAll(".ext-card")].filter((a) => !a.closest('[data-section="external"]')).length,
			catalog: NeonArcade.CATALOG.some((g) => NeonArcade.EXTERNAL.some((x) => x.id === g.id)),
			wide: document.documentElement.scrollWidth - innerWidth,
		}));
		check("All Games ends with External Games", s.order.at(-1) === "external" && s.title === "External Games", s.order);
		check(`every listed site has a card (${LIST.length}), in the list's order`, s.cards.map((c) => c.id).join() === LIST.map((x) => x.id).join(), s.cards.map((c) => c.id));
		const framed = LIST.filter((x) => x.mode === "frame");
		check("a framed one opens the arcade's player", framed.every((x) => s.cards.find((c) => c.id === x.id)?.href === `./?page=external&id=${x.id}` && !s.cards.find((c) => c.id === x.id).target), s.cards);
		check("a new-tab one links to its site, _blank, noopener noreferrer, marked ↗", LIST.filter((x) => x.mode === "tab").every((x) => {
			const c = s.cards.find((c) => c.id === x.id);
			return c.href === x.url && c.target === "_blank" && c.rel === "noopener noreferrer" && c.out;
		}), s.cards);
		check("every card says EXTERNAL SITE", s.cards.every((c) => /^External site/.test(c.label ?? "")), s.cards.map((c) => c.label));
		check("they are not game cards, and in no other section", s.gameCardsInIt === 0 && s.elsewhere === 0 && !s.catalog);
		check("no sideways scroll", s.wide <= 0, s.wide);
		await p.locator('[data-section="external"]').scrollIntoViewIfNeeded();
		await shot(p, "portal-390x844");
		// A search shows games only: the External Games section goes with the sections.
		await p.locator("[data-search]").fill("florr");
		const searched = await p.evaluate(() => ({ visible: [...document.querySelectorAll(".ext-card")].some((a) => a.offsetParent !== null) }));
		check("a search does not list them", !searched.visible);
		await p.locator("[data-search]").fill("");
		// A tap on a framed card: the player, in place (no reload).
		await p.evaluate(() => (window.__same = 1));
		await p.locator('.ext-card[data-external="florr"]').click();
		await p.waitForSelector(".ext-frame");
		check("a framed card opens ./?page=external&id=florr in the same page", new URL(p.url()).searchParams.get("page") === "external" && new URL(p.url()).searchParams.get("id") === "florr" && (await p.evaluate(() => window.__same)) === 1, p.url());
		await ctx.close();
	}

	for (const [w, h] of [
		[390, 844],
		[844, 390],
	]) {
		console.log(`\nexternal: the player at ${w}x${h}`);
		const { ctx, asked } = await context({ width: w, height: h }, { hasTouch: true, isMobile: true });
		const p = await ctx.newPage();
		p.on("pageerror", (e) => check(`no page error (${e.message})`, false));
		await p.goto(site.url("index.html?page=external&id=florr"));
		await p.waitForSelector(".ext-frame");
		const stub = await settled(() => p.frames().find((f) => f.url().startsWith("https://florr.io"))?.locator("#stub").textContent().catch(() => null) ?? null, Boolean, 10_000);
		check("the frame loads the site (stubbed)", stub === "stub florr.io", stub);
		check("…and only listed sites were asked for", asked.every((hst) => HOSTS.has(hst)), [...new Set(asked)]);
		const m = () =>
			p.evaluate(() => {
				const f = document.querySelector(".ext-frame");
				const r = f.getBoundingClientRect();
				const stage = document.querySelector(".ext-stage").getBoundingClientRect();
				return {
					frame: { x: r.x, y: r.y, w: r.width, h: r.height },
					stage: { w: stage.width, h: stage.height },
					style: { width: f.style.width, transform: f.style.transform },
					sandbox: f.getAttribute("sandbox"),
					allow: f.getAttribute("allow"),
					fit: document.querySelector(".ext-fit")?.textContent,
					wide: document.documentElement.scrollWidth - innerWidth,
					tall: document.documentElement.scrollHeight - innerHeight,
					nav: !!document.querySelector("nav[data-nav]"),
					buttons: [...document.querySelectorAll(".ext-pill .ext-handle, .ext-pill .ext-btn")].filter((b) => b.offsetParent !== null).map((b) => ({ t: b.textContent, w: b.getBoundingClientRect().width, h: b.getBoundingClientRect().height, r: b.getBoundingClientRect().right })),
					hint: (() => {
						const n = document.querySelector(".ext-hint");
						return n && !n.hidden ? n.textContent : null;
					})(),
				};
			});
		let s = await m();
		const fills = (s) => Math.abs(s.frame.w - w) <= 1 && Math.abs(s.frame.h - h) <= 1 && Math.abs(s.frame.x) <= 1 && Math.abs(s.frame.y) <= 1;
		check("the frame fills the viewport", fills(s), s.frame);
		check("no scroll either way, and no site nav over it", s.wide <= 0 && s.tall <= 0 && !s.nav, s);
		check("the sandbox and permissions as decided", s.sandbox === "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms allow-pointer-lock" && s.allow === "fullscreen; autoplay; gamepad; clipboard-write; publickey-credentials-get; publickey-credentials-create", s);
		check("every pill button is a 44px tap target, on screen", s.buttons.length >= 4 && s.buttons.every((b) => b.w >= 44 && b.h >= 44 && b.r <= w), s.buttons);
		check("a wide-screen site on a narrow screen starts in UI: Fit — 960 px wide, scaled down", s.fit === "UI: Fit" && s.style.width === "960px" && /scale\(0\.\d+\)/.test(s.style.transform), s.style);
		check(w < h ? "held upright: a word to turn the phone sideways" : "held sideways: no word about turning it", w < h ? /sideways/.test(s.hint ?? "") : !/sideways/.test(s.hint ?? ""), s.hint);
		await shot(p, `player-fit-${w}x${h}`);
		await p.locator(".ext-fit").click();
		s = await m();
		check("UI: 1:1 draws it at the screen's own width, unscaled", s.fit === "UI: 1:1" && s.style.width === "100%" && s.style.transform === "none" && fills(s), s);
		await shot(p, `player-1to1-${w}x${h}`);
		await p.locator(".ext-fit").click();
		s = await m();
		check("…and back to Fit", s.fit === "UI: Fit" && s.style.width === "960px", s.style);
		if (w < h) {
			await p.locator(".ext-hint-ok").click();
			s = await m();
			check("OK puts the sideways word away, and the sign-in word follows", /works only on florr\.io itself/.test(s.hint ?? ""), s.hint);
		} else check("held sideways: the word is where to sign in (florr: Discord, then a passkey)", /Discord works only on florr\.io itself.*Sign in with Passkey here/.test(s.hint ?? ""), s.hint);
		check("…with SIGN IN ↗: the site, in a new tab", await p.locator(".ext-hint-go").evaluate((a) => !a.hidden && a.getAttribute("href") === "https://florr.io/" && a.target === "_blank" && a.rel === "noopener noreferrer"));
		const hb = await p.locator(".ext-hint").boundingBox();
		check("…the strip on screen", hb && hb.x >= 0 && hb.x + hb.width <= w && hb.y + hb.height <= h, hb);
		await shot(p, `player-signin-${w}x${h}`);
		await p.locator(".ext-hint-ok").click();
		check("OK puts the hint away", (await m()).hint === null);
		check("Sign in ↗ in the pill is the site, in a new tab", await p.locator(".ext-pill .ext-signin").evaluate((a) => a.getAttribute("href") === "https://florr.io/" && a.target === "_blank" && a.rel === "noopener noreferrer"));
		await p.reload();
		await p.waitForSelector(".ext-frame");
		s = await m();
		check("the sign-in word, once put away, stays away", !/works only on/.test(s.hint ?? ""), s.hint);
		check("Open on site ↗ is the site, in a new tab", await p.locator(".ext-site").evaluate((a) => a.getAttribute("href") === "https://florr.io/" && a.target === "_blank" && a.rel === "noopener noreferrer"));
		// The pill folds away on a touch screen after about 6 s; the handle opens it again.
		await p.waitForFunction(() => document.querySelector(".ext-pill")?.dataset.open === "0", null, { timeout: 9000 }).catch(() => {});
		check("the pill folds itself away after a few seconds", (await p.locator(".ext-pill").getAttribute("data-open")) === "0" && (await p.locator(".ext-items").isHidden()));
		await p.locator(".ext-handle").click();
		check("…and its handle opens it again", (await p.locator(".ext-pill").getAttribute("data-open")) === "1");
		await p.locator(".ext-back").click();
		await p.waitForSelector('[data-section="external"]');
		check("← Arcade goes to All Games", new URL(p.url()).searchParams.get("tab") === "all" && (await p.evaluate(() => document.querySelectorAll(".ext-frame").length)) === 0, p.url());
		await ctx.close();
	}

	console.log("\nexternal: offline, an unknown id, a site that is not framed");
	{
		const { ctx } = await context({ width: 390, height: 844 });
		const p = await ctx.newPage();
		p.on("pageerror", (e) => check(`no page error (${e.message})`, false));
		await p.goto(site.url("index.html?page=external&id=wormate"));
		await p.waitForSelector(".ext-frame");
		await p.evaluate(() => NeonArcade.navigate("./?page=games&tab=all"));
		await ctx.setOffline(true);
		await p.evaluate(() => NeonArcade.navigate("./?page=external&id=evoworld"));
		await p.waitForSelector(".ext-offline");
		check("a site without its own sign-in: no Sign in ↗, no passkey leave", (await p.evaluate(() => !document.querySelector(".ext-signin") && document.querySelector(".ext-frame").getAttribute("allow") === "fullscreen; autoplay; gamepad; clipboard-write")));
		const off = await p.evaluate(() => ({ msg: document.querySelector(".ext-offline:not([hidden])")?.textContent ?? "", src: document.querySelector(".ext-frame")?.getAttribute("src") ?? null, box: document.querySelector(".ext-box").hidden }));
		check("offline: a plain word that it needs the internet, no dead frame", /needs the internet/.test(off.msg) && off.src === null && off.box, off);
		await shot(p, "player-offline-390x844");
		await ctx.setOffline(false);
		await p.evaluate(() => dispatchEvent(new Event("online")));
		const src = await settled(() => p.evaluate(() => document.querySelector(".ext-frame")?.getAttribute("src")), Boolean, 5000);
		check("…and it loads once back online", src === "https://evoworld.io/", src);
		await p.evaluate(() => NeonArcade.navigate("./?page=external&id=nope"));
		await p.waitForSelector(".ext-missing");
		check("an id not on the list: says so, with a way back", (await p.locator(".ext-missing a").getAttribute("href")) === "./?page=games&tab=all");
		await p.evaluate(() => NeonArcade.navigate("./?page=external&id=openfront"));
		await p.waitForSelector(".ext-missing");
		check("a new-tab site is never framed, even by its address", (await p.locator(".ext-frame").count()) === 0);
		await ctx.close();
	}

	console.log("\nexternal: a party plays OpenFront together (two members, 390x844)");
	{
		const { ctx, asked } = await context({ width: 390, height: 844 });
		const host = await ctx.newPage();
		const guest = await ctx.newPage();
		for (const [pg, tag] of [
			[host, "host"],
			[guest, "guest"],
		])
			pg.on("pageerror", (e) => check(`no page error on ${tag} (${e.message})`, false));
		await host.goto(site.url("?party"));
		await host.locator(".party-member").first().waitFor({ timeout: 40_000 });
		await invite(host, guest);
		await host.locator(".party-member").nth(1).waitFor({ timeout: 40_000 });
		const card = host.locator('.party-ext-game[data-external="openfront"]');
		check("the party's list offers OpenFront, a site with lobby links (and only those)", (await card.count()) === 1 && (await host.locator(".party-ext-game").count()) === LIST.filter((x) => x.join).length);
		check("…which a guest cannot pick", await guest.locator('.party-ext-game[data-external="openfront"]').isDisabled());
		await card.click();
		await host.locator(".party-external").waitFor();
		await guest.locator(".party-external .party-ext-wait").waitFor({ timeout: 10_000 });
		check("the host's panel: OPEN OPENFRONT ↗ to its site in a new tab", await host.locator(".party-ext-open").evaluate((a) => a.getAttribute("href") === "https://openfront.io/" && a.target === "_blank" && a.rel === "noopener noreferrer"));
		check("a guest sees the panel, waiting for the host's link", /setting up a lobby on OpenFront/.test(await guest.locator(".party-ext-wait").textContent()));
		const none = (pg) => pg.evaluate(() => ({ bots: [...document.querySelectorAll("#party button")].filter((b) => /ADD BOT|REMOVE BOT/.test(b.textContent)).length, person: document.querySelectorAll(".party-person").length, options: document.querySelectorAll(".pregame-options").length, records: !!document.querySelector(".top-band [aria-label^='Your records']:not([hidden])"), start: document.querySelectorAll(".pregame-start").length }));
		const n = await none(host);
		check("no bots, same-device seats, options (the turn timer), records or START", n.bots + n.person + n.options + n.start === 0 && !n.records, n);
		await shot(host, "party-host-empty-390x844");

		// Anything not an OpenFront lobby link is refused, and never sent.
		await host.locator(".party-ext-input").fill("https://evil.example/#join=abc");
		await host.locator(".party-ext-share").click();
		await host.locator(".party-ext-error:not([hidden])").waitFor();
		await new Promise((r) => setTimeout(r, 500));
		const refused = { said: await host.evaluate(() => window.__party.room.self().external), joins: await guest.locator(".party-ext-join").count() };
		check("a link not on openfront.io is refused, said so, and not broadcast", refused.said?.link === null && refused.joins === 0, refused);
		await shot(host, "party-host-refused-390x844");

		const LINK = "https://openfront.io/#join=AbC123";
		await host.locator(".party-ext-input").fill(LINK);
		await host.locator(".party-ext-share").click();
		const join = guest.locator(".party-ext-join");
		await join.waitFor({ timeout: 10_000 });
		const got = await join.evaluate((a) => ({ href: a.getAttribute("href"), target: a.target, rel: a.rel, text: a.textContent, h: a.getBoundingClientRect().height }));
		check("the guest gets JOIN <host>'S LOBBY ↗, exactly the link, in a new tab", got.href === LINK && got.target === "_blank" && got.rel === "noopener noreferrer" && /^JOIN .+'S LOBBY ↗$/.test(got.text) && got.h >= 44, got);
		await shot(guest, "party-guest-join-390x844");
		// A bare lobby id is the link built from it.
		await host.locator(".party-ext-input").fill("Zz9_x-1");
		await host.locator(".party-ext-share").click();
		const updated = await settled(() => join.getAttribute("href").catch(() => null), (h) => h === "https://openfront.io/#join=Zz9_x-1", 10_000);
		check("updating it (a bare lobby id) reaches the guest as the built link", updated === "https://openfront.io/#join=Zz9_x-1", updated);
		check("the host's button too, and SHARE LINK became UPDATE LINK", (await host.locator(".party-ext-join").getAttribute("href")) === "https://openfront.io/#join=Zz9_x-1" && (await host.locator(".party-ext-share").textContent()) === "UPDATE LINK");
		await shot(host, "party-host-shared-390x844");
		// A guest checks what arrives: only the site's pattern, on its own host.
		const bad = await guest.evaluate(() => {
			const site = NeonArcade.EXTERNAL.find((x) => x.id === "openfront");
			return ["https://openfront.io.evil.com/#join=abc", "http://openfront.io/#join=abc", "javascript:alert(1)", "https://openfront.io/#join=a b", "https://openfront.io/#join=abc&x=1", "https://openfront.io/evil#join=abc", " ", "a".repeat(65)].filter((u) => NeonArcade.joinLink(site, u) !== null);
		});
		check("joinLink refuses look-alikes, http, other paths and junk", bad.length === 0, bad);
		const wide = await Promise.all([host, guest].map((pg) => pg.evaluate(() => document.documentElement.scrollWidth - innerWidth)));
		check("no sideways scroll on either phone", wide.every((x) => x <= 0), wide);
		const taps = await host.evaluate(() => [...document.querySelectorAll(".party-external a.neon-btn, .party-external button")].map((b) => [b.textContent, Math.round(b.getBoundingClientRect().height)]).filter(([, h]) => h < 44));
		check("every button on the panel is a 44px tap target", taps.length === 0, taps);

		await host.locator(".party-ext-back").click();
		await guest.locator('.party-ext-game[data-external="openfront"]').waitFor({ timeout: 10_000 });
		check("BACK TO GAMES: everyone is back at the party's game list", (await guest.locator(".party-external").count()) === 0 && (await host.locator(".party-external").count()) === 0);
		check("the real site was never loaded", !asked.includes("openfront.io"), asked);
		await ctx.close();
	}

	console.log("\nexternal: ★ on an External Game, ADD A GAME and shortcuts in My Games (390x844)");
	{
		const { ctx, asked } = await context({ width: 390, height: 844 }, { hasTouch: true, isMobile: true });
		const p = await ctx.newPage();
		p.on("pageerror", (e) => check(`no page error (${e.message})`, false));
		const MINE = "index.html?page=games&tab=mine";
		const mine = () =>
			p.evaluate(() => ({
				favs: [...document.querySelectorAll('[data-section="favs"]:not([hidden]) .section-row > *')].filter((c) => !c.hidden).map((c) => (c.dataset.extItem ? `ext:${c.dataset.extItem}` : c.dataset.game)),
				shortcuts: [...document.querySelectorAll('[data-section="shortcuts"]:not([hidden]) .sc-item')].map((c) => {
					const a = c.querySelector("a");
					return { url: c.dataset.shortcut, name: a.querySelector("h3").firstChild.textContent, href: a.getAttribute("href"), target: a.target, rel: a.rel, glyph: a.querySelector(".sc-glyph")?.textContent, host: a.querySelector(".ext-domain")?.textContent, more: Math.round(c.querySelector(".sc-more").getBoundingClientRect().height) };
				}),
				stored: JSON.parse(localStorage.getItem("neon.favs") ?? "[]"),
				wide: document.documentElement.scrollWidth - innerWidth,
			}));
		await p.goto(site.url(ALL));
		const star = p.locator('[data-section="external"] .ext-item[data-ext-item="florr"] .fav-star');
		await star.waitFor();
		const st = await star.evaluate((b) => ({ pressed: b.getAttribute("aria-pressed"), w: b.getBoundingClientRect().width, h: b.getBoundingClientRect().height, inLink: !!b.closest("a") }));
		check("every External Game card has a ☆ — 44px, beside its link, not in it", st.pressed === "false" && st.w >= 44 && st.h >= 44 && !st.inLink && (await p.locator('[data-section="external"] .ext-item .fav-star').count()) === LIST.length, st);
		await star.click();
		check("…★ stars it as ext:florr (never the plain id), and the page stays put", (await star.getAttribute("aria-pressed")) === "true" && JSON.stringify(await p.evaluate(() => JSON.parse(localStorage.getItem("neon.favs")))) === '["ext:florr"]' && new URL(p.url()).searchParams.get("tab") === "all");
		await shot(p, "ext-starred-390x844");
		await p.goto(site.url(MINE));
		await p.locator('[data-section="favs"] .ext-item[data-ext-item="florr"]').waitFor();
		let m = await mine();
		check("…it is in My Games' favourites, as its External Game card", m.favs.join() === "ext:florr", m);
		check("…opening the player, as from All Games", (await p.locator('[data-section="favs"] .ext-card[data-external="florr"]').getAttribute("href")) === "./?page=external&id=florr");
		await p.reload();
		await p.locator('[data-section="favs"] .ext-item[data-ext-item="florr"]').waitFor();
		check("…and it survives a reload", (await mine()).favs.join() === "ext:florr");

		// ADD A GAME: two arcade games and a site in one go.
		const add = p.locator(".my-add-btn");
		const ab = await add.boundingBox();
		check("My Games has ADD A GAME, a 44px button", ab && ab.height >= 44, ab);
		await add.click();
		const sheet = p.locator("dialog.add-games[open]");
		await sheet.waitFor();
		const rows = () => p.evaluate(() => [...document.querySelectorAll(".add-game-row")].filter((r) => !r.hidden).map((r) => ({ id: r.dataset.pick, on: r.querySelector("input").checked })));
		const all = await rows();
		const catalog = await p.evaluate(() => NeonArcade.CATALOG.map((g) => g.id));
		const sh = await p.evaluate(() => {
			const d = document.querySelector("dialog.add-games").getBoundingClientRect();
			const small = [...document.querySelectorAll(".add-game-row, .add-games-shortcut, .add-games-foot .neon-btn, dialog.add-games .neon-sheet-x, dialog.add-games .filter-chip")].filter((n) => !n.hidden && n.getBoundingClientRect().height < 44).length;
			return { h: d.height, w: d.width, small, wide: document.querySelector("dialog.add-games .neon-sheet-body").scrollWidth - document.querySelector("dialog.add-games .neon-sheet-body").clientWidth, boxes: document.querySelectorAll('dialog.add-games input[type="checkbox"]').length, modal: document.querySelector("dialog.add-games").matches(":modal") };
		});
		check("the picker: a modal sheet the phone's full height, every game and site a checkbox", sh.modal && sh.h >= 840 && sh.w <= 390 && all.length === catalog.length + LIST.length && sh.boxes === all.length, { ...sh, rows: all.length, want: catalog.length + LIST.length });
		check("…no sideways scroll, and every row, chip and button 44px or more", sh.wide <= 0 && sh.small === 0 && (await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, sh);
		check("…what is in My Games comes checked", all.filter((r) => r.on).map((r) => r.id).join() === "ext:florr", all.filter((r) => r.on));
		await shot(p, "add-a-game-390x844");
		await p.locator(".add-games-search").fill("skribbl");
		let r = await rows();
		check("…the search finds an External Game by its name (All Games' search never does)", r.map((x) => x.id).join() === "ext:skribbl", r);
		await p.locator(".add-games-search").fill("connect");
		r = await rows();
		check("…and arcade games by theirs", r.length >= 1 && r.every((x) => catalog.includes(x.id)) && r.some((x) => x.id === "connect4"), r);
		await p.locator(".add-games-search").fill("");
		const chip = p.locator("dialog.add-games .filter-chip").first();
		const chipId = await chip.getAttribute("data-chip");
		await chip.click();
		r = await rows();
		const want = await p.evaluate((id) => NeonArcade.CATALOG.filter((g) => NeonArcade.gameFilter.pass(g, "", [id])).length, chipId);
		check(`…a chip (${chipId}) narrows it to the games it takes, and no site`, r.length === want && r.length < all.length && r.every((x) => catalog.includes(x.id)), { shown: r.length, want });
		await shot(p, "add-a-game-chip-390x844");
		await chip.click();
		const two = catalog.filter((id) => id !== "connect4").slice(0, 1).concat("connect4");
		for (const id of [...two, "ext:skribbl"]) await p.locator(`.add-game-row[data-pick="${id}"] input`).check();
		check("…DONE says what it will add", (await p.locator(".add-games-done").textContent()) === "ADD (3)", await p.locator(".add-games-done").textContent());
		await p.locator(".add-games-done").click();
		await sheet.waitFor({ state: "detached" });
		await p.locator('[data-section="favs"] .ext-item[data-ext-item="skribbl"]').waitFor();
		m = await mine();
		check("two arcade games and a site in one go: all three in My Games, with the one starred before", [...two, "ext:skribbl", "ext:florr"].every((id) => m.favs.includes(id)) && m.favs.length === 4, m.favs);
		check("…a new-tab site opens in a new tab from there too", await p.locator('[data-section="favs"] .ext-card[data-external="skribbl"]').evaluate((a) => a.target === "_blank" && a.rel === "noopener noreferrer" && a.getAttribute("href") === "https://skribbl.io/"));
		await p.reload();
		await p.locator('[data-section="favs"] .ext-item[data-ext-item="skribbl"]').waitFor();
		m = await mine();
		check("…and after a reload", [...two, "ext:skribbl", "ext:florr"].every((id) => m.favs.includes(id)) && m.favs.length === 4 && m.wide <= 0, m);
		await shot(p, "my-games-added-390x844");
		await p.locator(".my-add-btn").click();
		await sheet.waitFor();
		await p.locator('.add-game-row[data-pick="ext:skribbl"] input').uncheck();
		await p.locator(`.add-game-row[data-pick="${two[0]}"] input`).uncheck();
		check("…unchecking: DONE (2)", (await p.locator(".add-games-done").textContent()) === "DONE (2)");
		await p.locator(".add-games-done").click();
		await sheet.waitFor({ state: "detached" });
		await p.waitForFunction(() => !document.querySelector('[data-section="favs"] .ext-item[data-ext-item="skribbl"]'));
		m = await mine();
		check("…takes them out of My Games", m.favs.length === 2 && m.favs.includes("connect4") && m.favs.includes("ext:florr"), m.favs);

		// A shortcut of the player's own, from the picker.
		await p.locator(".my-add-btn").click();
		await sheet.waitFor();
		await p.locator(".add-games-shortcut").click();
		const url = p.locator("dialog.add-games .sc-form input[name=url]");
		await url.waitFor();
		check("…Add a shortcut opens the form in place of the list", await p.locator(".add-games-view").isHidden());
		await p.locator("dialog.add-games .sc-form input[name=name]").fill("Evil");
		for (const bad of ["javascript:alert(document.cookie)", "data:text/html,<script>alert(1)</script>", "file:///etc/passwd"]) {
			await url.fill(bad);
			await p.locator("dialog.add-games .sc-save").click();
			await p.waitForTimeout(100);
			const said = await p.locator("dialog.add-games .sc-error").textContent();
			check(`${bad.split(":")[0]}: is refused, and said so`, /Only web addresses/.test(said) && (await url.getAttribute("aria-invalid")) === "true" && (await p.evaluate(() => localStorage.getItem("neon.shortcuts"))) === null, said);
		}
		await shot(p, "shortcut-refused-390x844");
		await p.locator("dialog.add-games .sc-form input[name=name]").fill("My Puzzle Site");
		await url.fill("  puzzles.example/play?id=7  ");
		await p.locator("dialog.add-games .sc-save").click();
		await p.locator(".add-games-view").waitFor();
		check("…a good one is kept, and the list comes back", (await p.locator("dialog.add-games .sc-form").count()) === 0);
		await p.locator(".add-games-cancel").click();
		await p.locator('[data-section="shortcuts"] .sc-item').waitFor();
		m = await mine();
		const sc = m.shortcuts[0];
		check("the shortcut is in My Games: name, host, ↗, a letter for a picture", m.shortcuts.length === 1 && sc.name === "My Puzzle Site" && sc.host === "puzzles.example" && sc.glyph === "M", m.shortcuts);
		check("…https:// given, trimmed; a new tab, rel noopener noreferrer, never framed", sc.href === "https://puzzles.example/play?id=7" && sc.target === "_blank" && sc.rel === "noopener noreferrer" && sc.more >= 44, sc);
		await shot(p, "my-games-shortcut-390x844");
		await p.reload();
		await p.locator('[data-section="shortcuts"] .sc-item').waitFor();
		check("…kept over a reload", (await mine()).shortcuts.length === 1);
		// ⋯: rename it, then remove it.
		await p.locator(".sc-more").click();
		const edit = p.locator("dialog.sc-sheet[open]");
		await edit.waitFor();
		await edit.locator("input[name=name]").fill("Puzzles");
		await edit.locator(".sc-save").click();
		await edit.waitFor({ state: "detached" });
		await p.waitForFunction(() => document.querySelector(".sc-item h3")?.firstChild.textContent === "Puzzles");
		check("⋯ renames it", (await mine()).shortcuts.map((x) => x.name).join() === "Puzzles");
		await p.locator(".sc-more").click();
		await edit.waitFor();
		await shot(p, "shortcut-edit-390x844");
		await edit.locator(".sc-remove").click();
		await p.locator("dialog.neon-sheet[open] .neon-btn--danger", { hasText: "REMOVE" }).click();
		await p.waitForFunction(() => !document.querySelector(".sc-item"));
		check("…and REMOVE (asked first) takes it away", (await mine()).shortcuts.length === 0 && (await p.evaluate(() => JSON.parse(localStorage.getItem("neon.shortcuts")))).length === 0);

		// ★ in the player's pill.
		await p.goto(site.url("index.html?page=external&id=wormate"));
		const fav = p.locator(".ext-pill .ext-fav");
		await fav.waitFor();
		const fb = await fav.boundingBox();
		check("the player's pill has ☆, 44px", (await fav.textContent()) === "☆" && fb.width >= 44 && fb.height >= 44, fb);
		await fav.click();
		check("…★ puts the site in My Games", (await fav.getAttribute("aria-pressed")) === "true" && (await p.evaluate(() => JSON.parse(localStorage.getItem("neon.favs")).includes("ext:wormate"))));
		await shot(p, "player-starred-390x844");
		check("the shortcut's site was never contacted (no favicon, no preview)", !asked.includes("puzzles.example"), [...new Set(asked)]);
		await ctx.close();
	}

	console.log("\nexternal: signing in syncs starred External Games and shortcuts (the account API stubbed)");
	{
		const { ctx } = await context({ width: 390, height: 844 });
		await ctx.addInitScript(() => {
			if (sessionStorage.getItem("seeded")) return;
			sessionStorage.setItem("seeded", "1");
			localStorage.setItem("neon.token", "test-token");
			localStorage.setItem("neon.favs", JSON.stringify(["ext:florr"]));
			localStorage.setItem("neon.shortcuts", JSON.stringify([{ name: "Mine", url: "https://mine.example/" }]));
		});
		const server = { favs: ["connect4", "ext:evoworld"], shortcuts: [{ name: "Theirs", url: "https://theirs.example/" }, { name: "Dup", url: "https://mine.example/" }] };
		const puts = { favs: [], shortcuts: [] };
		const p = await ctx.newPage();
		p.on("pageerror", (e) => check(`no page error (${e.message})`, false));
		const H = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "GET, PUT, POST, PATCH, DELETE" };
		await p.route("http://127.0.0.1:9/**", async (route) => {
			const req = route.request();
			const u = new URL(req.url());
			const send = (body) => route.fulfill({ status: 200, contentType: "application/json", headers: H, body: JSON.stringify(body) });
			if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: H });
			if (u.pathname === "/api/me") return send({ id: "u1", name: "Ada", identities: [] });
			for (const k of ["favs", "shortcuts"]) {
				if (u.pathname !== `/api/me/${k}`) continue;
				if (req.method() === "PUT") {
					server[k] = JSON.parse(req.postData())[k];
					puts[k].push(server[k]);
				}
				return send({ [k]: server[k] });
			}
			return send({});
		});
		await p.goto(site.url("index.html?page=games&tab=mine"));
		await p.locator('[data-section="favs"] .ext-item[data-ext-item="evoworld"]').waitFor({ timeout: 15_000 });
		await p.locator('[data-section="shortcuts"] .sc-item[data-shortcut="https://theirs.example/"]').waitFor({ timeout: 15_000 });
		const got = await p.evaluate(() => ({ favs: JSON.parse(localStorage.getItem("neon.favs")), shortcuts: JSON.parse(localStorage.getItem("neon.shortcuts")) }));
		check("the account's starred site and this device's are both in My Games", ["ext:florr", "connect4", "ext:evoworld"].every((id) => got.favs.includes(id)), got.favs);
		check("…and the merged list went up, ext: ids and all", puts.favs.some((f) => f.includes("ext:florr") && f.includes("ext:evoworld")), puts.favs);
		check("shortcuts merge: this device's first, one per address", got.shortcuts.map((x) => x.name).join() === "Mine,Theirs", got.shortcuts);
		check("…and the merged list went up", JSON.stringify(puts.shortcuts.at(-1)) === JSON.stringify(got.shortcuts), puts.shortcuts);
		await p.reload();
		await p.locator('[data-section="favs"] .ext-item[data-ext-item="evoworld"]').waitFor({ timeout: 15_000 });
		check("…and both survive a reload", (await p.locator('[data-section="shortcuts"] .sc-item').count()) === 2);
		// A change on this device goes up.
		await p.locator('[data-section="favs"] .ext-item[data-ext-item="florr"] .fav-star').click();
		await p.evaluate(() => NeonArcade.stats.saveShortcut("New", "https://new.example/"));
		const up = await settled(() => ({ f: server.favs, s: server.shortcuts }), (x) => !x.f.includes("ext:florr") && x.s.some((y) => y.url === "https://new.example/"), 5000);
		check("unstarring and a new shortcut reach the account", !up.f.includes("ext:florr") && up.s.some((y) => y.url === "https://new.example/"), up);
		await shot(p, "my-games-synced-390x844");
		await ctx.close();
	}

	console.log("\nexternal: External Games on Community › Collections (390x844)");
	{
		const { ctx } = await context({ width: 390, height: 844 }, { hasTouch: true, isMobile: true });
		const p = await ctx.newPage();
		p.on("pageerror", (e) => check(`no page error (${e.message})`, false));
		await p.goto(site.url("index.html?page=collections"));
		const card = p.locator('.collection[data-repo="external"]');
		await card.waitFor();
		await p.evaluate(() => NeonArcade.catalogs);
		const c = await card.evaluate((n) => ({
			name: n.querySelector("h2").textContent,
			meta: n.querySelector(".collection-meta").textContent,
			names: n.querySelector(".collection-games").textContent,
			glyphs: n.querySelectorAll(".collection-glyph").length,
			imgs: n.querySelectorAll("img").length,
			links: [...n.querySelectorAll("a")].map((a) => a.textContent),
			star: n.querySelector(".fav-star")?.getAttribute("aria-pressed"),
			last: n === n.parentElement.lastElementChild,
			wide: document.documentElement.scrollWidth - innerWidth,
		}));
		check(`an External Games card: ${LIST.length} games, on other sites, no plays, no GitHub (NEWS: Recent Changes about them)`, c.name === "External Games" && c.meta === `${LIST.length} games · on other sites` && c.links.join() === "SEE ITS GAMES,NEWS" && !/plays/.test(c.meta), c);
		check("…the sites' emoji, no posters, a few names; last (it has no plays), no sideways scroll", c.glyphs > 0 && c.imgs === 0 && c.names.startsWith(LIST[0].title) && c.last && c.wide <= 0, c);
		await card.scrollIntoViewIfNeeded();
		await shot(p, "collections-external-390x844");
		await card.locator(".fav-star").click();
		check("…★ stars it (collection:external) and it moves up with the starred", (await card.locator(".fav-star").getAttribute("aria-pressed")) === "true" && (await p.evaluate(() => JSON.parse(localStorage.getItem("neon.favs")).includes("collection:external") && document.querySelector("[data-collections]").firstElementChild.dataset.repo === "external")));
		await card.locator(".fav-star").click();
		await p.locator(".find-open").click();
		await p.locator(".find-input").fill("wormate");
		check("…the 🔍 search finds it by a site's name", await card.isVisible());
		await p.locator(".find-input").fill("other sites");
		check("…and by \"other sites\"", await card.isVisible());
		await card.locator("a", { hasText: "SEE ITS GAMES" }).click();
		await p.waitForFunction(() => document.querySelector("[data-search]")?.value === "from:external");
		const shown = await p.evaluate(() => ({
			ext: [...document.querySelectorAll(".games-grid .ext-item")].filter((n) => !n.hidden).map((n) => n.dataset.extItem),
			games: [...document.querySelectorAll(".games-grid .game-card")].filter((n) => !n.hidden).length,
			sections: document.querySelector("[data-sections]").hidden,
			wide: document.documentElement.scrollWidth - innerWidth,
		}));
		check("SEE ITS GAMES: All Games searched from:external — exactly the External Games, no game", shown.ext.join() === LIST.map((x) => x.id).join() && shown.games === 0 && shown.sections && shown.wide <= 0, shown);
		await shot(p, "from-external-390x844");
		await p.locator("[data-search]").fill("from:external wormate");
		check("…narrowed by a word", (await p.evaluate(() => [...document.querySelectorAll(".games-grid .ext-item")].filter((n) => !n.hidden).map((n) => n.dataset.extItem).join())) === "wormate");
		await p.locator("[data-search]").fill("worm");
		check("…while a plain search still lists no External Game", (await p.evaluate(() => [...document.querySelectorAll(".games-grid .ext-item")].filter((n) => !n.hidden).length)) === 0);
		await ctx.close();
	}
} catch (e) {
	check(`ran to the end (${e.message})`, false);
} finally {
	await browser.close();
	site.stop();
}
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
