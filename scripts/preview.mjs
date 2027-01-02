#!/usr/bin/env node
/**
 * preview.mjs — drive a game in a real browser and record it, so the portal's
 * preview gifs can be regenerated without a human playing each game by hand.
 *
 *   node scripts/preview.mjs connect4
 *   node scripts/preview.mjs draw-guess --seconds 14
 *
 * Prints `key=value` lines for scripts/make-preview.sh to consume:
 *   video=<path to .webm>   start=<seconds of lobby to trim>   duration=<seconds>
 *
 * The P2P games need two peers, so this opens two pages in one browser and
 * performs the invite/answer handshake between them (see connectPeers). Only
 * the first page records; it is the one that appears in the gif, and it is also
 * the host, since only the host can start the game.
 *
 * NixOS note: Playwright's bundled chromium cannot run here (exit 127 — the
 * downloaded binaries are not patched for the nix dynamic linker). We always
 * drive the nix-provided Chrome via executablePath.
 */
import { existsSync, mkdtempSync, readdirSync, renameSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve as resolvePath } from "node:path";
import { gameScope, readyToClick, serve } from "./serve.mjs";
import { loadPlaywright } from "./playwright.mjs";

/** Where the browser lives. Bundled browsers do not run on NixOS. */
function chromePath() {
	const candidates = [
		process.env.CHROME,
		"/run/current-system/sw/bin/google-chrome-stable",
		"/run/current-system/sw/bin/chromium",
		join(homedir(), ".nix-profile", "bin", "google-chrome-stable"),
	].filter(Boolean);
	const found = candidates.find((p) => existsSync(p));
	if (!found) {
		console.error("error: no system Chrome found; set CHROME=/path/to/chrome");
		process.exit(1);
	}
	return found;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ helpers

/**
 * Walk the manual handshake the party asks players to perform: the first page
 * hosts and mints an invite link, each other page opens that link and produces
 * an answer code, and the host pastes it back. There is no signaling server to
 * wait on (the recorder keeps away from it, below), so this is deterministic
 * rather than a poll-until-discovered loop.
 */
async function connectPeers(pages, timeoutMs = 30_000) {
	const [host, ...guests] = pages;
	for (const [i, guest] of guests.entries()) {
		// The game's address opens the party's quick start: INVITE A FRIEND, every
		// time — it is offered again once the last invite has connected.
		// count() does not wait: before the quick start has drawn it read 0, the
		// MULTI-PLAYER step was skipped and INVITE A FRIEND never came (a 30s
		// TimeoutError). Wait for whichever of the two is offered first.
		await host.locator("button", { hasText: /MULTI-PLAYER|INVITE A FRIEND/ }).first().waitFor({ timeout: timeoutMs });
		const friends = host.locator("button", { hasText: "MULTI-PLAYER" });
		if (await friends.count()) await friends.first().click();
		await host.locator("button", { hasText: "INVITE A FRIEND" }).first().click();

		const inviteBox = host.locator("textarea.share-code").first();
		await inviteBox.waitFor({ timeout: timeoutMs });
		const link = await inviteBox.inputValue();

		// The guest is already sitting on this page, so navigating straight to the
		// invite would be a fragment-only change and would not re-run the page.
		await guest.goto("about:blank");
		await guest.goto(link);
		const answerBox = guest.locator("textarea.share-code").first();
		await answerBox.waitFor({ timeout: timeoutMs });
		const answer = await answerBox.inputValue();

		await host.locator("textarea.share-code").last().fill(answer);
		await host.locator("button", { hasText: "CONNECT" }).first().click();
		await host
			.locator(".party-member")
			.nth(i + 1)
			.waitFor({ timeout: timeoutMs });
	}
}

/** Only the host can start, and it is always the first page. */
async function startGame(pages) {
	await pages[0].locator("button", { hasText: "START GAME" }).first().click();
}

/** Click column `col` of a 7-wide board, in canvas-relative coordinates. */
async function dropPiece(page, scope, col, cols = 7) {
	const box = await scope.locator("#board").boundingBox();
	if (!box) return;
	await page.mouse.click(box.x + ((col + 0.5) * box.width) / cols, box.y + box.height / 2);
}

/**
 * Play Neon Survival properly: read the live game state and fly the ship out
 * of the way of the drones, with a pull toward gems. A blind sine sweep walks
 * into hazards and the clip ends on "You're down! Spectating…" or a DRAW card,
 * which is a poor portal card. Drones come from all four sides and home on a
 * ship (once, at spawn), and the mouse is the ship (it goes where the pointer
 * points), so each step picks the safest of a ring of nearby points: far from
 * where every drone is now and a half-second on. (This was a "safest column"
 * search, from when drones fell from the top only: both ships died within two
 * seconds of the clip, 2026-12-19.) The game publishes `player`/`enemies`/
 * `gems` on its frame's window, so they are read in the game's scope; the
 * mouse is the page's, which reaches into the frame.
 */
async function dodgeLoop(page, seconds, canvasSel = "#gameCanvas") {
	const scope = await gameScope(page, 20_000).catch(() => page);
	const box = await scope.locator(canvasSel).boundingBox();
	if (!box) return;
	const end = Date.now() + seconds * 1000;
	// `gameActive` is also false *before* the game starts, so only treat it as
	// the end once we have seen it true.
	let started = false;
	while (Date.now() < end) {
		const aim = await scope
			.evaluate(() => {
				if (typeof player === "undefined" || typeof W === "undefined" || !W) return null;
				if (!player.alive || (typeof gameActive !== "undefined" && gameActive !== true)) return "idle";
				const drones = typeof enemies !== "undefined" ? enemies : [];
				const prizes = typeof gems !== "undefined" ? gems : [];
				let best = null;
				for (let r = 0; r <= 70; r += 35) {
					for (let i = 0; i < (r ? 24 : 1); i++) {
						const a = (i / 24) * Math.PI * 2;
						const x = Math.min(W - 15, Math.max(15, player.x + Math.cos(a) * r));
						const y = Math.min(H - 15, Math.max(15, player.y + Math.sin(a) * r));
						let score = 0;
						for (const e of drones) {
							for (const t of [0, 15, 30]) {
								const d = Math.hypot(x - (e.x + e.vx * t), y - (e.y + e.vy * t));
								if (d < 90) score -= (90 - d) ** 2 / (1 + t / 15);
							}
						}
						for (const g of prizes) score += Math.max(0, 260 - Math.hypot(g.x - x, g.y - y)) * 1.6;
						score -= Math.hypot(x - W / 2, y - H / 2) * 0.15; // stay off the walls
						score -= r * 0.5; // and do not twitch
						if (!best || score > best.score) best = { x, y, score };
					}
				}
				return best && { fx: best.x / W, fy: best.y / H };
			})
			.catch(() => null);
		// Stop when every ship is down: a preview card should show play, not an
		// end card. Before the game has started, "idle" just means we are waiting.
		if (aim === "idle") {
			if (started) return;
			await sleep(60);
			continue;
		}
		if (aim) {
			started = true;
			await page.mouse.move(box.x + aim.fx * box.width, box.y + aim.fy * box.height);
		}
		await sleep(50);
	}
}

/**
 * Neon Fission: when it is this phone's move, tap the cell the game's own bot
 * would pick (rules.js `botMove`, read in the frame), as a person would.
 * Returns the moves played so far, or -1 once someone has won.
 */
async function fissionStep(page, G) {
	const v = await G.evaluate(() => window.__game.handle.debug()).catch(() => null);
	if (!v || v.winner !== null) return v ? -1 : 0;
	if (v.canPlay && !v.animating) {
		const cell = await G.evaluate(() => {
			const v = window.__game.handle.debug();
			const n = v.players.length;
			const g = { ...v, players: n, played: v.players.map((p, i) => p.cells > 0 || v.moves >= n || i < v.turn), out: v.players.map((p) => (p.out ? 0 : null)), gone: v.players.map((p) => p.gone) };
			return window.neonFissionRules.botMove(g);
		});
		const box = await G.locator("#board").boundingBox();
		if (box) await page.mouse.click(box.x + ((cell % v.cols) + 0.5) * v.cell, box.y + (Math.floor(cell / v.cols) + 0.5) * v.cell);
		await sleep(250);
	}
	return v.moves;
}

/**
 * SINGLE PLAYER with `players` seated at the quick table (the others bots),
 * then START GAME, off camera; returns once the game's first view is in.
 */
async function soloTable(page, players) {
	await page.locator("button", { hasText: "SINGLE PLAYER" }).first().click();
	// A game whose seats leave a choice opens on the quick table; one with a
	// fixed number (Tic Tac Toe) offers START GAME straight away.
	const table = page.locator(".quick-table");
	if (await table.waitFor({ timeout: 5000 }).then(() => true, () => false)) {
		for (let i = 0; i < 10 && Number(await page.locator(".quick-n").textContent()) !== players; i++) {
			const now = Number(await page.locator(".quick-n").textContent());
			await page.locator(`.quick-table [data-qt="${now < players ? "plus" : "minus"}"]`).click();
			await sleep(120);
		}
		await page.locator(".quick-table button", { hasText: "START GAME" }).first().click();
	} else if (!(await page.evaluate(() => !!window.__game?.handle))) await page.locator("button", { hasText: "START GAME" }).first().click({ timeout: 5000 }).catch(() => {});
	await page.waitForFunction(() => window.__game?.handle, null, { timeout: 20_000 });
	const G = await gameScope(page, 20_000);
	await G.waitForFunction(() => { const d = window.__game.handle.debug(); return !!d && (d.match != null || Array.isArray(d.board)); }, null, { timeout: 20_000 }).catch(() => {});
	await readyToClick(page);
}

/** Snakes & Ladders: tap the die on this phone's roll, for `seconds` or until `done(view)`. */
async function slRolls(page, seconds, done) {
	const G = await gameScope(page, 20_000);
	const end = Date.now() + seconds * 1000;
	while (Date.now() < end) {
		const v = await G.evaluate(() => window.__game.handle.debug()).catch(() => null);
		if (!v || done(v)) break;
		if (v.myTurn && !v.tumbling) {
			await sleep(250);
			await G.locator(".sl-die").click({ timeout: 2000 }).catch(() => {});
		}
		await sleep(200);
	}
}

/**
 * Stack Up: swipe the way the game's own bot would (stack-up-rules.js
 * `chooseMove`, read in the frame), dragged across the board like a finger,
 * for `seconds` or until the race is over or this board is stuck.
 */
async function stackSwipes(page, seconds) {
	const G = await gameScope(page, 20_000);
	const end = Date.now() + seconds * 1000;
	while (Date.now() < end) {
		const v = await G.evaluate(() => window.__game.handle.debug()).catch(() => null);
		if (!v || v.phase === "over" || v.stuck) break;
		// Turns (one shared board): only on this phone's turn; the bots swipe between.
		if (v.phase !== "play" || !v.board || (v.how === "turns" && (!v.myTurn || v.busy))) {
			await sleep(200);
			continue;
		}
		const dir = await G.evaluate(() => {
			const d = window.__game.handle.debug();
			return window.stackUpRules.chooseMove(d.board, d.size);
		});
		const box = await G.locator(".st-board").boundingBox().catch(() => null);
		if (!dir || !box) break;
		const [dx, dy] = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }[dir];
		const x = box.x + box.width / 2;
		const y = box.y + box.height / 2;
		await page.mouse.move(x - dx * 40, y - dy * 40);
		await page.mouse.down();
		for (let i = 1; i <= 6; i++) await page.mouse.move(x - dx * 40 + dx * i * 20, y - dy * 40 + dy * i * 20);
		await page.mouse.up();
		await sleep(650);
	}
}

/**
 * Defuse: a person working the field out — the next panel the game's own
 * solver (defuse-rules.js `deduce`, read in the frame) proves safe is tapped,
 * and every so often a proven charge is held until it is tagged; for
 * `seconds` or until this field is done.
 */
async function defuseMoves(page, seconds) {
	const G = await gameScope(page, 20_000);
	const end = Date.now() + seconds * 1000;
	let last = -1;
	let n = 0;
	while (Date.now() < end) {
		const pick = await G.evaluate((last) => {
			const d = window.__game.handle.debug();
			if (!d || d.phase !== "play" || !d.board) return { wait: true };
			if (d.board.done || d.board.out) return { done: true };
			if (d.board.lockedMs) return { wait: true };
			const R = window.defuseRules;
			const f = R.fieldFrom(d.field);
			const open = [...d.board.open].map(Number);
			const tags = [...d.board.tags].map(Number);
			const blown = [...d.board.blown].map(Number);
			const known = tags.map((t, k) => t || blown[k]);
			const r = R.deduce(f, open, known);
			const near = (list) => {
				if (last < 0) return list[0];
				const at = (k) => Math.hypot(Math.floor(k / f.cols) - Math.floor(last / f.cols), (k % f.cols) - (last % f.cols));
				return list.reduce((a, k) => (at(k) < at(a) ? k : a));
			};
			const mines = r.mines.filter((k) => !known[k]);
			return { safe: r.safe.length ? near(r.safe) : null, mine: mines.length ? near(mines) : null };
		}, last).catch(() => null);
		if (!pick || pick.done) break;
		if (pick.wait) {
			await sleep(200);
			continue;
		}
		const tag = pick.mine != null && (pick.safe == null || n % 3 === 2);
		const cell = tag ? pick.mine : pick.safe;
		if (cell == null) break;
		const box = await G.locator(`.c[data-i="${cell}"]`).boundingBox().catch(() => null);
		if (!box) break;
		// Under 44px plates a probe is two taps: the first marks the plate.
		const taps = !tag && (await G.evaluate(() => window.__game.handle.debug().twoTap)) ? 2 : 1;
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
		for (let t = 0; t < taps; t++) {
			if (t) await sleep(220);
			await page.mouse.down();
			await sleep(tag ? 560 : 60);
			await page.mouse.up();
		}
		last = cell;
		n++;
		await sleep(tag ? 300 : 420);
	}
}

/**
 * Pairs: this phone's turns, played with a memory of every face it has been
 * shown (a pair it knows first, else a card it has not seen), each card
 * tapped like a finger; for `seconds` or until the game is over.
 */
async function pairsTurns(page, seconds) {
	const G = await gameScope(page, 20_000);
	const seen = new Map();
	const end = Date.now() + seconds * 1000;
	while (Date.now() < end) {
		const d = await G.evaluate(() => window.__game.handle.debug()).catch(() => null);
		if (!d || d.phase === "over") break;
		d.cards.forEach((c, i) => c && seen.set(i, c.v));
		if (d.miss) d.miss.cards.forEach((i, k) => seen.set(i, d.miss.values[k]));
		if (d.phase !== "play" || d.turn !== d.you || d.missOnShow) {
			await sleep(150);
			continue;
		}
		const free = d.cards.map((c, i) => (c ? -1 : i)).filter((i) => i >= 0 && i !== d.up);
		let i;
		if (d.up != null) i = free.find((k) => seen.get(k) === d.cards[d.up].v) ?? free.find((k) => !seen.has(k)) ?? free[0];
		else {
			for (const a of free) for (const b of free) if (i == null && a !== b && seen.has(a) && seen.get(a) === seen.get(b)) i = a;
			i ??= free.find((k) => !seen.has(k)) ?? free[0];
		}
		const box = await G.locator(`.pa-card[data-i="${i}"]`).boundingBox().catch(() => null);
		if (!box) break;
		await sleep(350);
		await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
		await sleep(450);
	}
}

/**
 * Tile Trail: the pair the game's own bot would take (tile-trail-rules.js
 * `plan`, read in the frame), tapped tile then twin; SHUFFLE when there is
 * none; for `seconds` or until this board is done.
 */
async function trailMoves(page, seconds) {
	const G = await gameScope(page, 20_000);
	const end = Date.now() + seconds * 1000;
	while (Date.now() < end) {
		const m = await G.evaluate(() => {
			const d = window.__game.handle.debug();
			if (!d.board || d.phase !== "play") return { wait: true };
			if (d.board.done || d.board.stuck) return { done: true };
			if (d.board.lockedMs) return { wait: true };
			const R = window.tileTrailRules;
			return { pair: R.plan(R.geometry(d.deal.layout), Uint8Array.from(d.board.present, Number), d.board.faces, Math.random, 2) };
		}).catch(() => null);
		if (!m || m.done) break;
		if (m.wait) {
			await sleep(200);
			continue;
		}
		if (!m.pair) {
			await G.locator(".tt-shuffle").click({ timeout: 2000 }).catch(() => {});
			await sleep(900);
			continue;
		}
		for (const i of m.pair) {
			const box = await G.locator(`.tt-board .tl[data-i="${i}"]`).boundingBox().catch(() => null);
			if (!box) break;
			await sleep(300);
			await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
		}
		await sleep(500);
	}
}

/**
 * Bingo Night, the 1–25 · Take turns preset, from the call screen on: on this
 * phone's turn a number of the line nearest done is called, each number called
 * is struck a moment after (the letters above the card cross off with the
 * lines), BINGO is tapped when the target is reached, then the winners board
 * is opened and held; for `seconds` or until the game is over. The card is
 * written beforehand (`bingoArrange`), off camera. `stopAt`: return once that
 * many numbers are called and struck (the calls before it are off camera).
 */
async function bingoTurns(page, seconds, stopAt = 0) {
	const G = await gameScope(page, 20_000);
	const end = Date.now() + seconds * 1000;
	let claimed = false;
	while (Date.now() < end) {
		const d = await G.evaluate(() => window.__game.handle.debug()).catch(() => null);
		if (!d || d.phase === "over") break;
		if (d.phase !== "call" || !d.card) {
			await sleep(200);
			continue;
		}
		const tapAt = async (sel) => {
			const box = await G.locator(sel).first().boundingBox().catch(() => null);
			if (!box) return false;
			await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
			return true;
		};
		const struck = d.turns.strikes;
		const i = d.card.findIndex((n, k) => struck[k] !== "1" && d.called.includes(n));
		if (i < 0 && stopAt && d.called.length >= stopAt) return;
		if (i >= 0) {
			await sleep(stopAt ? 150 : 600);
			await tapAt(`.tn-cell[data-i="${i}"]`);
			await sleep(250);
			continue;
		}
		if (claimed) {
			await sleep(200);
			continue;
		}
		const lines = await G.evaluate(() => {
			const x = window.__game.handle.debug();
			return window.bingoNightTurns.struckLines(x.card, (k) => x.turns.strikes[k] === "1");
		});
		if (lines >= d.choices.turns.target && !d.turns.buttonOff) {
			await sleep(500);
			claimed = await tapAt(".tn-bingo");
			await sleep(1500);
			await tapAt(".tn-wins");
			await sleep(Math.max(0, Math.min(3000, end - Date.now())));
			break;
		}
		const pick = await G.evaluate(() => {
			const x = window.__game.handle.debug();
			const cs = [...document.querySelectorAll(".tn-cell")];
			const have = new Set(x.called);
			const need = (l) => l.filter((j) => !have.has(x.card[j])).length;
			const line = window.bingoNightRules.LINES.filter((l) => need(l)).sort((a, b) => need(a) - need(b))[0];
			const j = line?.find((k) => !have.has(x.card[k]));
			const c = cs.find((e) => e.classList.contains("can") && Number(e.dataset.i) === j) ?? cs.find((e) => e.classList.contains("can"));
			return c ? Number(c.dataset.i) : -1;
		});
		if (pick >= 0) {
			await sleep(700);
			await tapAt(`.tn-cell[data-i="${pick}"]`);
			await sleep(300);
			continue;
		}
		await sleep(200);
	}
}

/** Bingo Night, the 1–25 preset: the card written by a tap or two, FILL REST and READY, then the calls begin. */
async function bingoArrange(page) {
	const G = await gameScope(page, 20_000);
	await G.locator(".tn-cell.empty").first().click({ timeout: 10_000 });
	await G.waitForFunction(() => window.__game.handle.debug().card.some(Boolean), null, { timeout: 10_000 });
	await G.locator(".tn-tools button", { hasText: "FILL REST" }).click({ timeout: 10_000 });
	await G.waitForFunction(() => window.__game.handle.debug().card.every(Boolean), null, { timeout: 10_000 });
	await G.locator(".tn-bingo").click({ timeout: 10_000 });
	await G.waitForFunction(() => window.__game.handle.debug().phase === "call", null, { timeout: 60_000 });
}

/**
 * Pixel Logic: the picture filled run by run (the puzzle's own, read in the
 * frame), a drag along each run like a finger, a lone cell tapped (twice
 * where the cells take two taps); for `seconds` or until this sheet is done.
 */
async function pixelStrokes(page, seconds) {
	const G = await gameScope(page, 20_000);
	const end = Date.now() + seconds * 1000;
	while (Date.now() < end) {
		const d = await G.evaluate(() => window.__game.handle.debug()).catch(() => null);
		if (!d || d.phase === "over" || d.board?.done) break;
		if (d.phase !== "play" || !d.board || d.board.lockedMs) {
			await sleep(200);
			continue;
		}
		// The first run, row by row, with a cell still to fill: its unfilled stretch from there.
		const { n, pic, given } = d.puzzle;
		const todo = (i) => pic[i] === "1" && d.board.marks[i] !== "1" && given?.[i] !== "1";
		let run = null;
		for (let i = 0; i < n * n && !run; i++) {
			if (!todo(i)) continue;
			let j = i;
			while ((j + 1) % n && todo(j + 1)) j++;
			run = [i, j];
		}
		if (!run) break;
		const at = async (i) => {
			const b = await G.locator(`.pl-cell[data-i="${i}"]`).boundingBox().catch(() => null);
			return b && { x: b.x + b.width / 2, y: b.y + b.height / 2 };
		};
		const A = await at(run[0]);
		const B = await at(run[1]);
		if (!A || !B) break;
		await page.mouse.move(A.x, A.y);
		if (run[0] === run[1]) {
			for (let k = 0; k < (d.twoTap ? 2 : 1); k++) {
				if (k) await sleep(200);
				await page.mouse.down();
				await sleep(60);
				await page.mouse.up();
			}
		} else {
			await page.mouse.down();
			for (let k = 1; k <= 8; k++) {
				await sleep(30);
				await page.mouse.move(A.x + ((B.x - A.x) * k) / 8, A.y + ((B.y - A.y) * k) / 8);
			}
			await sleep(60);
			await page.mouse.up();
		}
		await sleep(900);
	}
}

/**
 * Guess the Word (five-letters): this phone's guesses, each the one a sharp bot would make from
 * the rows so far (five-letters-rules.js `botGuess`, read in the frame),
 * typed on the on-screen keys; for `seconds` or until this board is done.
 */
async function fiveLetterGuesses(page, seconds) {
	const G = await gameScope(page, 20_000);
	const end = Date.now() + seconds * 1000;
	while (Date.now() < end) {
		const d = await G.evaluate(() => window.__game.handle.debug()).catch(() => null);
		if (!d || d.phase === "over" || d.done) break;
		if (d.phase !== "play" || d.sent || d.turning >= 0 || d.typed) {
			await sleep(200);
			continue;
		}
		const word = await G.evaluate(() => {
			const rows = window.__game.handle.debug().rows.map((r) => ({ w: r.w, m: r.m }));
			return window.fiveLettersRules.botGuess(rows, Math.random, {}, "sharp");
		}).catch(() => null);
		if (!word) break;
		for (const ch of [...word, "enter"]) {
			const box = await G.locator(`.fl-k[data-key="${ch}"]`).boundingBox().catch(() => null);
			if (!box) return;
			await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
			await sleep(ch === "enter" ? 400 : 160);
		}
		await G.waitForFunction(() => { const d = window.__game.handle.debug(); return !d.sent && d.turning < 0; }, null, { timeout: 8000 }).catch(() => {});
		await sleep(600);
	}
}

/** A person's Tic Tac Toe move (tttPick), clicked on the square. */
async function tttMove(page, G, v) {
	const box = await G.locator("#ttt button").nth(tttPick(v.board, v.you)).boundingBox();
	if (box) await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

/** Tic Tac Toe as a person plays it: win, block, the centre, a corner, the first free square. */
function tttPick(board, me) {
	const lines = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
	const them = me === 1 ? 2 : 1;
	for (const who of [me, them]) {
		for (const l of lines) {
			const mine = l.filter((i) => board[i] === who).length;
			const free = l.filter((i) => !board[i]);
			if (mine === 2 && free.length === 1) return free[0];
		}
	}
	return [4, 0, 2, 6, 8, 1, 3, 5, 7].find((i) => !board[i]) ?? 0;
}

/**
 * Ludo: roll on this phone's turn and pick a token (a capture or the token
 * furthest on, like its bot), for `seconds` or until `done(view)`.
 */
async function ludoTurns(page, seconds, done) {
	const G = await gameScope(page, 20_000);
	const end = Date.now() + seconds * 1000;
	while (Date.now() < end) {
		const v = await G.evaluate(() => window.__game.handle.debug()).catch(() => null);
		if (!v || done(v)) break;
		if (v.myTurn && v.stage === "roll" && !v.tumbling && !v.busy) {
			await sleep(250);
			// The die and the rings pulse, so never "stable": a forced click, where a finger would land.
			await G.locator(".lu-die").click({ timeout: 2000, force: true }).catch(() => {});
		} else if (v.targets?.length && !v.picking && !v.busy) {
			await sleep(450);
			const best = v.targets.reduce((a, b) => (v.tokens[b.owner][b.token] > v.tokens[a.owner][a.token] ? b : a));
			await G.locator(`.lu-pick[data-owner="${best.owner}"][data-token="${best.token}"]`).click({ timeout: 2000, force: true }).catch(() => {});
		}
		await sleep(200);
	}
}

/** A button in the game's frame, pressed (`element.click()`); false when there is none. */
const press = (G, sel) =>
	G.evaluate((sel) => {
		const b = document.querySelector(sel);
		b?.click();
		return !!b;
	}, sel).catch(() => false);
const view = (G) => G.evaluate(() => window.__game.handle.debug()).catch(() => null);

/** 29 as a person plays it: the lowest bid, the first card offered for the trump, the first card that may be played. */
async function twentyNineMove(G) {
	const v = await view(G);
	if (!v) return v;
	if (v.phase === "hand-over") {
		await press(G, ".tn-bar .tn-btn");
		return v;
	}
	if (!v.myTurn) return v;
	await sleep(500);
	// Bid the lowest while the bidding is low; past 18, pass (the last button), unless made to bid.
	if (v.phase === "bid") await press(G, v.mustBid || v.high < 18 ? ".tn-bids .tn-btn" : ".tn-bids .tn-btn:last-child");
	else if (v.phase === "trump") await press(G, ".tn-card:not(:disabled)");
	else if (v.phase === "play") await press(G, `.tn-card[data-card="${v.legal[0]}"]`);
	return v;
}

/** One move in Bridge (card-games), as a person makes it: pass in the auction, the first legal card in the play (from the dummy too, as declarer). */
async function bridgeMove(G) {
	const v = await view(G);
	if (!v) return v;
	if (v.phase === "deal-over") {
		await press(G, ".br-btn.go");
		return v;
	}
	if (v.phase === "auction" && v.canCall) {
		await sleep(400);
		await press(G, '[data-call="pass"]');
	} else if (v.phase === "play" && v.actor === v.you && v.legal?.length) {
		await sleep(450);
		await press(G, `.br-card[data-card="${v.legal[0]}"]`);
	}
	return v;
}

/** One move in Rummy (card-games): draw from the stock, then discard a loose card (tap it, then DISCARD). */
async function rummyMove(G) {
	const v = await view(G);
	if (!v) return v;
	if (v.phase === "deal-over") {
		await press(G, ".rm-next-deal");
		return v;
	}
	if (v.phase !== "play" || v.turn !== v.you) return v;
	await sleep(450);
	if (v.canDraw) await press(G, "#rm-stock");
	else if (v.canDiscard) {
		// As a player would: the hand in its melds, then the costliest loose card that is not a joker.
		await G.evaluate(() => [...document.querySelectorAll(".rm-btn")].find((b) => b.textContent === "SORT")?.click()).catch(() => {});
		await sleep(250);
		const id = await G.evaluate(() => {
			const v = window.__game.handle.debug();
			const R = window.rummyRules;
			const loose = v.groups.filter((g, k) => !v.groupKinds?.[k]).flat();
			const pool = (loose.length ? loose : v.cards).filter((x) => !R.isJoker(x, v.wild));
			pool.sort((a, b) => R.valueOf(b, v.wild) - R.valueOf(a, v.wild));
			return pool[0] ?? v.cards[0];
		}).catch(() => null);
		if (id == null) return v;
		await press(G, `.rm-card[data-card="${id}"]`);
		await sleep(300);
		await G.evaluate(() => [...document.querySelectorAll(".rm-btn")].find((b) => b.textContent === "DISCARD")?.click()).catch(() => {});
	}
	return v;
}

/**
 * Locale (rajarshi99/locale-chess, a web app): its frame is the one titled
 * Locale. It publishes no debug view, so a move is made as a person would:
 * tap a piece until its moves light up, then tap one — a red (moving) square
 * three times in four, else a blue one (the eye moves).
 */
async function localeFrame(page, timeout = 30_000) {
	for (const end = Date.now() + timeout; Date.now() < end; await sleep(250)) {
		for (const f of page.frames()) {
			if (f !== page.mainFrame() && !f.isDetached() && (await f.evaluate(() => document.querySelector("h1")?.textContent.includes("Locale")).catch(() => false))) return f;
		}
	}
	throw new Error("no Locale frame");
}
const localeCells = (F, what) =>
	F.evaluate((w) => {
		const grid = [...document.querySelectorAll("div")].find((d) => d.style.gridTemplateColumns);
		const cells = grid ? [...grid.children] : [];
		return cells.map((c, i) => [i, w === "pieces" ? !!c.querySelector("img") : c.style.outline.includes("red") ? "red" : c.style.outline.includes("solid") ? "eye" : ""]).filter(([, v]) => v);
	}, what);
const localeTap = (F, i) => F.evaluate((n) => [...document.querySelectorAll("div")].find((d) => d.style.gridTemplateColumns).children[n].click(), i);
async function localeMove(F) {
	const pick = (a) => a[Math.floor(Math.random() * a.length)];
	for (let tries = 0; tries < 12; tries++) {
		const pieces = await localeCells(F, "pieces");
		if (!pieces.length) return;
		await localeTap(F, pick(pieces)[0]);
		await sleep(700);
		const lit = await localeCells(F, "moves");
		if (!lit.length) continue;
		const red = lit.filter(([, v]) => v === "red");
		await localeTap(F, pick(red.length && Math.random() < 0.75 ? red : lit)[0]);
		await sleep(900);
		return;
	}
}

// ---------------------------------------------------------------- scenarios

const GAMES = {
	undercover: {
		file: "?game=undercover&fresh=1",
		// One device, one page — there is nothing to connect, which is the whole
		// point of the game. The harness only runs its handshake for peers > 1,
		// so this scenario starts the game itself.
		peers: 1,
		seconds: 18,
		async play([a], seconds) {
			// A one-device game starts by itself (lib/party.js autoStart).
			await a.waitForFunction(() => window.__game?.handle, null, { timeout: 20_000 });
			// The game runs in the party's sandboxed frame: find its buttons there.
			const page = a;
			a = await gameScope(page, 20_000);
			await readyToClick(page);

			await a.locator("button", { hasText: "+ PLAYER" }).click();
			const names = ["ANA", "BO", "CY", "DI"];
			for (const [i, name] of names.entries()) {
				await a.locator(".uc-name input").nth(i).fill(name);
				await sleep(160);
			}
			await sleep(400);
			// A glimpse of the topic picker: two topics, hard pairs.
			await a.locator("button", { hasText: "WORDS:" }).click();
			await sleep(700);
			await a.locator("button", { hasText: "NONE" }).click();
			for (const topic of ["Animals", "Food & drink"]) {
				await sleep(350);
				await a.locator(".uc-cats button", { hasText: topic }).click();
			}
			await sleep(350);
			await a.locator("button", { hasText: "HARD" }).click();
			await sleep(800);
			await a.locator("button", { hasText: "DONE" }).click();
			await sleep(500);
			await a.locator("button", { hasText: "DEAL" }).click();
			await sleep(600);

			// The pass-the-phone deal is the part worth showing: a name, a tap, a
			// word, gone again.
			for (let i = 0; i < names.length; i++) {
				await a.locator("button", { hasText: "TAP TO SEE" }).click();
				await sleep(1100);
				await a.locator("button", { hasText: "HIDE &" }).click();
				await sleep(500);
			}

			const deadline = Date.now() + seconds * 1000;
			while (Date.now() < deadline) {
				const phase = await a.evaluate(() => window.__game.handle.debug().phase).catch(() => "over");
				if (phase === "over") break;
				if (phase === "describe") {
					await a.locator("button", { hasText: /^(NEXT|GO TO VOTE)$/ }).first().click().catch(() => {});
				} else if (phase === "vote") {
					await a.locator(".uc-row.pick").first().click().catch(() => {});
					await sleep(500);
					await a.locator("button", { hasText: "VOTE OUT" }).click().catch(() => {});
				} else if (phase === "reveal") {
					await sleep(900);
					await a.locator("button", { hasText: /NEXT ROUND|SEE THE RESULT/ }).click().catch(() => {});
				} else if (phase === "guess") {
					await a.locator("button", { hasText: "PASS" }).click().catch(() => {});
				}
				await sleep(600);
			}
			await sleep(1200);
		},
	},

	"neon-bid": {
		file: "?game=neon-bid&fresh=1",
		peers: 2,
		seconds: 16,
		async beforeStart([host]) {
			// Four bidders: a reveal of four cards reads as an auction, two reads
			// as a coin toss.
			for (let i = 0; i < 2; i++) {
				await host.locator("button", { hasText: "ADD BOT" }).first().click().catch(() => {});
				await sleep(150);
			}
		},
		async play([a, b], seconds) {
			// Both people bid what the game's own bot would, entered through the
			// stepper a person would use, so the clip shows sensible prices.
			// Framed (SDK v2): the game's DOM is in each page's game frame.
			const F = new Map([[a, await gameScope(a, 20_000)], [b, await gameScope(b, 20_000)]]);
			// The first game opens on the host's setup (hot colour or not): START it.
			await F.get(a).locator(".nb-start").click({ timeout: 20_000 }).catch(() => {});
			const act = (page) =>
				F.get(page).evaluate(() => {
					const d = window.__game.handle.debug();
					if (d.phase !== "bid" || d.committed) return;
					const go = document.querySelector(".nb-go:not([disabled])");
					const out = document.querySelector(".nb-step output");
					if (!go || !out) return;
					const R = window.neonBidRules;
					const self = window.arcade?.party?.self ?? d.players[0]?.id;
					const want = R.botBid({ order: d.order, lot: d.lot, players: d.players }, self);
					const step = (label) => document.querySelector(`.nb-step button[aria-label='${label}']`)?.click();
					let now = Number(out.textContent);
					for (let i = 0; i < 120 && now !== want; i++) {
						step(now < want ? "bid one more" : "bid one less");
						const next = Number(document.querySelector(".nb-step output").textContent);
						if (next === now) break;
						now = next;
					}
					document.querySelector(".nb-go:not([disabled])")?.click();
				}).catch(() => {});

			const deadline = Date.now() + seconds * 1000;
			while (Date.now() < deadline) {
				await sleep(700);
				await act(a);
				await sleep(500);
				await act(b);
				const done = await F.get(a).evaluate(() => !!window.__game.handle.debug().over).catch(() => false);
				if (done) break;
			}
			await sleep(800);
		},
	},

	"bubble-rush": {
		file: "?game=lokeshmohanty%2Fbubble-rush&fresh=1",
		peers: 2,
		seconds: 10, // constant motion: 14 s was 1.4MB even at the low profile
		// Upright, like the phone it is made for: its 1 : 2 field is a thin
		// column in the default landscape frame.
		width: 420,
		height: 760,
		async beforeStart([host]) {
			// Two people and two bots: four on the field.
			for (let i = 0; i < 2; i++) {
				await host.locator("button", { hasText: "ADD BOT" }).first().click().catch(() => {});
				await sleep(150);
			}
		},
		async play([a, b], seconds) {
			const scopes = await Promise.all([a, b].map((p) => gameScope(p, 20_000)));
			const [H] = scopes;
			// Two a side: TEAMS shows the two colours and the denials, which a
			// free-for-all clip would not. Sides are set here, while the game is
			// on its mode choice (it reads the party's sides live then): the
			// quick start deals its own as START GAME is pressed.
			await a.evaluate(() => {
				const room = window.__party.room;
				room.getMembers().forEach((m, i) => room.setTeam(m.id, i % 2 ? "B" : "A"));
			});
			await H.waitForFunction(() => window.__game.handle.debug().phase === "setup" && window.__game.handle.debug().teamsOk, null, { timeout: 20_000 }).catch(() => {});
			await readyToClick(a);
			await H.locator('.br-setup button[data-mode="teams"]').click().catch(() => {});
			await sleep(400);
			// START waits for a mode (asked every round): FREE-FOR-ALL if TEAMS could not be picked.
			if (!(await H.locator(".br-setup .br-start").isEnabled().catch(() => false))) await H.locator('.br-setup button[data-mode="ffa"]').click();
			await H.locator(".br-setup button", { hasText: "START" }).click();
			// A person's tap, on the page's mouse: their own colour or gold,
			// never a bomb, and not always the first one up.
			const tap = async (page, G) => {
				const d = await G.evaluate(() => window.__game.handle.debug()).catch(() => null);
				if (!d || d.phase !== "play" || d.stunned || !d.you) return;
				const mine = await G.evaluate(() => window.arcade.party.members.find((m) => m.id === window.arcade.party.self)?.team ?? null);
				const ok = d.bubbles.filter((x) => x.k !== "x" && (!x.team || x.team === mine) && x.py > x.pr && x.py < d.field.h * 0.8);
				const pick = ok[Math.floor(Math.random() * Math.min(3, ok.length))];
				const box = await G.locator(".br-field canvas").boundingBox();
				const inset = await G.evaluate(() => document.querySelector(".br-field canvas").clientLeft);
				if (pick && box) await page.mouse.click(box.x + inset + pick.px, box.y + inset + pick.py);
			};
			const end = Date.now() + seconds * 1000;
			while (Date.now() < end) {
				await Promise.all([a, b].map((p, i) => tap(p, scopes[i])));
				await sleep(380);
			}
		},
	},

	connect4: {
		file: "?game=connect4&fresh=1",
		peers: 2,
		seconds: 12,
		async play([a, b], seconds) {
			// Turn order is enforced by the game, so offering the same column to
			// both peers is safe: only the one to move acts on it.
			const cols = [3, 3, 4, 2, 4, 5, 2, 1, 5, 0, 6, 3];
			const per = Math.max(500, (seconds * 1000) / cols.length);
			// Framed (SDK v2): the board is in each page's game frame.
			const [A, B] = await Promise.all([a, b].map((p) => gameScope(p, 20_000)));
			await A.locator("#board").waitFor({ timeout: 20_000 });
			const won = () => A.evaluate(() => window.__game.handle.debug()?.winner != null).catch(() => false);
			for (const col of cols) {
				await dropPiece(a, A, col);
				await sleep(per / 2);
				await dropPiece(b, B, col);
				await sleep(per / 2);
				// A win ends the interesting part; hold the overlay briefly, then stop
				// rather than filling the rest of the gif with it.
				if (await won()) break;
			}
			await sleep(1400);
		},
	},

	"draw-guess": {
		file: "?game=lokeshmohanty%2Fdraw-guess&fresh=1",
		peers: 2,
		seconds: 16,
		async play([a, b], seconds) {
			// Framed (SDK v2): the game's DOM is in each page's game frame.
			const F = new Map([[a, await gameScope(a, 20_000)], [b, await gameScope(b, 20_000)]]);
			// The first game opens on the host's word-set picker (START), then
			// the drawer picks one of three words: press them, off camera's worth.
			for (let end = Date.now() + 30_000; Date.now() < end; await sleep(200)) {
				const phases = await Promise.all([a, b].map((p) => F.get(p).evaluate(() => window.__game.handle.debug().phase).catch(() => null)));
				if (phases.every((x) => x === "drawing")) break;
				for (const p of [a, b]) await F.get(p).evaluate(() => (document.querySelector(".dg-choice") ?? [...document.querySelectorAll(".dg-start")].find((b) => b.checkVisibility?.() ?? !!b.offsetParent))?.click()).catch(() => {});
			}
			// The game disables the chat box for whoever is drawing, so that is
			// what tells the two roles apart, once the round is under way.
			const guesser = await Promise.race(
				[a, b].map(async (page) => {
					await F.get(page).waitForFunction(() => document.querySelector("#chat-input")?.disabled === false, null, { timeout: 30_000 });
					return page;
				}),
			);
			const drawer = guesser === a ? b : a;

			const box = await F.get(drawer).locator("#board").boundingBox();
			if (box) {
				// A few strokes: a big loop, then two short slashes.
				const strokes = [
					Array.from({ length: 24 }, (_, i) => {
						const t = (i / 24) * Math.PI * 2;
						return [0.5 + 0.22 * Math.cos(t), 0.5 + 0.26 * Math.sin(t)];
					}),
					[[0.3, 0.72], [0.45, 0.86]],
					[[0.7, 0.72], [0.55, 0.86]],
				];
				for (const stroke of strokes) {
					const [sx, sy] = stroke[0];
					await drawer.mouse.move(box.x + sx * box.width, box.y + sy * box.height);
					await drawer.mouse.down();
					for (const [px, py] of stroke.slice(1)) {
						await drawer.mouse.move(box.x + px * box.width, box.y + py * box.height);
						await sleep(35);
					}
					await drawer.mouse.up();
					await sleep(200);
				}
			}
			// The guesser types — the chat is the point of this game's preview.
			for (const guess of ["is it a face?", "a balloon?"]) {
				await F.get(guesser).locator("#chat-input").fill(guess);
				await F.get(guesser).locator("#chat-send").click();
				await sleep(900);
			}
			await sleep(Math.max(0, seconds * 1000 - 8000));
		},
	},

	"neon-fission": {
		file: "?game=neon-fission&fresh=1",
		// One phone against three bots: no handshake, so the harness skips its
		// own and `beforeStart` sets the quick table to 4 players and plays the
		// quiet opening off camera; the clip opens on a grid about to chain.
		peers: 1,
		seconds: 14,
		async beforeStart([page]) {
			await page.locator("button", { hasText: "SINGLE PLAYER" }).first().click();
			for (let i = 0; i < 8 && Number(await page.locator(".quick-n").textContent()) < 4; i++) await page.locator('.quick-table [data-qt="plus"]').click();
			await page.locator("button", { hasText: "START GAME" }).first().click();
			await page.waitForFunction(() => window.__game?.handle, null, { timeout: 20_000 });
			const G = await gameScope(page, 20_000);
			await G.waitForFunction(() => window.__game.handle.debug().match, null, { timeout: 20_000 });
			await readyToClick(page);
			const end = Date.now() + 40_000;
			while (Date.now() < end && (await fissionStep(page, G)) < 22) await sleep(80);
		},
		async play([page], seconds) {
			const G = await gameScope(page, 20_000);
			const end = Date.now() + seconds * 1000;
			while (Date.now() < end) {
				const moves = await fissionStep(page, G);
				if (moves < 0) break; // someone won
				await sleep(80);
			}
			await sleep(1200);
		},
	},

	"tic-tac-toe-js": {
		// The Tic Tac Toe listed under Strategy (scripts/build-catalog.mjs
		// LISTED_EXAMPLE): one phone against the bot, a game and the start of
		// the next.
		file: "?game=tic-tac-toe-js&fresh=1",
		peers: 1,
		seconds: 12,
		async beforeStart([page]) {
			await soloTable(page, 2);
			// The opening off camera, so the poster (the clip's first frame)
			// is a game under way rather than an empty grid.
			const G = await gameScope(page, 20_000);
			for (let i = 0; i < 40; i++) {
				const v = await G.evaluate(() => window.__game.handle.debug()).catch(() => null);
				if (v?.board && v.board.filter(Boolean).length >= 3) break;
				if (v?.you && v.turn === v.you && v.winner === null) await tttMove(page, G, v);
				await sleep(250);
			}
		},
		async play([page], seconds) {
			const G = await gameScope(page, 20_000);
			const end = Date.now() + seconds * 1000;
			let games = 0;
			while (Date.now() < end) {
				const v = await G.evaluate(() => window.__game.handle.debug()).catch(() => null);
				if (v && v.winner !== null && v.winner !== undefined) {
					if (++games >= 2) break;
					await sleep(1600);
					await page.locator(".managed-over button", { hasText: "PLAY AGAIN" }).first().click({ timeout: 5000 }).catch(() => {});
					await sleep(500);
					continue;
				}
				if (v && v.you && v.turn === v.you) {
					await sleep(350);
					await tttMove(page, G, v);
				}
				await sleep(200);
			}
			await sleep(1200);
		},
	},

	"five-in-a-row": {
		file: "?game=lokeshmohanty%2Ffive-in-a-row&fresh=1",
		// One phone and three bots: four colours and shapes on the board.
		peers: 1,
		seconds: 12,
		async beforeStart([page]) {
			await soloTable(page, 4);
		},
		async play([page], seconds) {
			const G = await gameScope(page, 20_000);
			const end = Date.now() + seconds * 1000;
			while (Date.now() < end) {
				const v = await G.evaluate(() => window.__game.handle.debug()).catch(() => null);
				if (!v || v.winner !== null) break;
				if (v.myTurn) {
					// The cell the game's own bot would take, tapped like a person.
					const [x, y] = await G.evaluate(() => {
						const d = window.__game.handle.debug();
						const order = d.seats.map((_, i) => (d.you + i) % d.seats.length).filter((i) => !d.out[i]);
						return window.fiveInARowRules.botCell(d.marks, d.you, order, d.moves);
					});
					const at = await G.evaluate(([x, y]) => {
						const d = window.__game.handle.debug();
						return [d.box.left + d.box.w / 2 + (x - d.cam.x) * d.cam.z, d.box.top + d.box.h / 2 + (y - d.cam.y) * d.cam.z];
					}, [x, y]);
					const frame = await page.locator("iframe").first().boundingBox();
					await sleep(300);
					if (frame) await page.mouse.click(frame.x + at[0], frame.y + at[1]);
				}
				await sleep(200);
			}
			// The whole board, to finish on.
			await G.locator(".fr-tools button").nth(2).click().catch(() => {});
			await sleep(1500);
		},
	},

	"snakes-and-ladders": {
		file: "?game=lokeshmohanty%2Fsnakes-and-ladders&fresh=1",
		// One phone and three bots, upright like the phone it is made for.
		peers: 1,
		seconds: 14,
		width: 460,
		height: 760,
		async beforeStart([page]) {
			await soloTable(page, 4);
			// The opening off camera: the clip starts with tokens up the board,
			// near the ladders and snakes.
			await slRolls(page, 40, (v) => Math.max(...v.pos) >= 30);
		},
		async play([page], seconds) {
			await slRolls(page, seconds, (v) => v.over);
			await sleep(1200);
		},
	},

	ludo: {
		file: "?game=lokeshmohanty%2Fludo&fresh=1&mode=bots",
		// One phone and three bots on the 4-player board, upright like the
		// phone it is made for.
		peers: 1,
		seconds: 14,
		width: 460,
		height: 760,
		async beforeStart([page]) {
			// The quick table: four players, START GAME, then the host's START.
			const table = page.locator(".quick-table");
			if (await table.waitFor({ timeout: 8000 }).then(() => true, () => false)) {
				for (let i = 0; i < 10 && Number(await page.locator(".quick-n").textContent()) !== 4; i++) {
					const now = Number(await page.locator(".quick-n").textContent());
					await page.locator(`.quick-table [data-qt="${now < 4 ? "plus" : "minus"}"]`).click();
					await sleep(120);
				}
				await page.locator(".quick-table .quick-go button").click();
			}
			await page.waitForFunction(() => window.__game?.handle, null, { timeout: 20_000 });
			const G = await gameScope(page, 20_000);
			await readyToClick(page);
			// A fresh phone's tap goes straight in; a setup shows only for a different table.
			await G.waitForFunction(() => window.__game.handle.debug().phase, null, { timeout: 20_000 });
			if ((await G.evaluate(() => window.__game.handle.debug().phase)) === "setup") await G.locator(".lu-start").click({ timeout: 20_000 });
			// The opening off camera: the clip starts with tokens out round the board.
			await ludoTurns(page, 90, (v) => v.tokens.flat().filter((p) => p >= 0).length >= 6 && !v.busy);
		},
		async play([page], seconds) {
			await ludoTurns(page, seconds, (v) => v.over);
			await sleep(1000);
		},
	},

	// The card games (lokeshmohanty/card-games): record with --gif into that
	// repo's folder. Upright, like the phones they are made for.
	"stack-up": {
		file: "?game=lokeshmohanty%2Fstack-up&fresh=1",
		// One phone and two bots taking turns on one board (the default with
		// bots since 2026-12-13), upright like a phone.
		peers: 1,
		seconds: 14,
		width: 460,
		height: 760,
		async beforeStart([page]) {
			await soloTable(page, 3);
			const G = await gameScope(page, 20_000);
			await G.locator('.st-go [data-start="new"]').first().click({ timeout: 10_000 });
			await G.waitForFunction(() => window.__game.handle.debug()?.phase === "play", null, { timeout: 20_000 });
			// A few swipes off camera: the clip opens on stacks, not two chips.
			await stackSwipes(page, 4);
		},
		async play([page], seconds) {
			await stackSwipes(page, seconds);
			await sleep(1200);
		},
	},

	defuse: {
		file: "?game=lokeshmohanty%2Fdefuse&fresh=1",
		// One phone racing two bots on the same Small field, upright like a phone.
		peers: 1,
		seconds: 16,
		width: 460,
		height: 760,
		async beforeStart([page]) {
			await soloTable(page, 3);
			const G = await gameScope(page, 20_000);
			await G.locator("button", { hasText: "NEW FIELD" }).first().click({ timeout: 10_000 });
			await G.waitForFunction(() => window.__game.handle.debug()?.board, null, { timeout: 20_000 });
		},
		async play([page], seconds) {
			await defuseMoves(page, seconds);
			await sleep(1500);
		},
	},

	pairs: {
		file: "?game=lokeshmohanty%2Fpairs&fresh=1",
		// One phone and two bots on the 4×4 board, upright like a phone.
		peers: 1,
		seconds: 16,
		width: 460,
		height: 760,
		async beforeStart([page]) {
			await soloTable(page, 3);
			const G = await gameScope(page, 20_000);
			await G.locator(".pa-go button", { hasText: "DEAL" }).first().click({ timeout: 10_000 });
			await G.waitForFunction(() => window.__game.handle.debug()?.phase === "play", null, { timeout: 20_000 });
			// The opening off camera: the clip starts with pairs taken and faces known.
			await pairsTurns(page, 15);
		},
		async play([page], seconds) {
			await pairsTurns(page, seconds);
			await sleep(1200);
		},
	},

	"tile-trail": {
		file: "?game=lokeshmohanty%2Ftile-trail&fresh=1",
		// One phone racing two bots on the same deal, upright like a phone.
		peers: 1,
		seconds: 16,
		width: 460,
		height: 760,
		async beforeStart([page]) {
			await soloTable(page, 3);
			const G = await gameScope(page, 20_000);
			await G.locator('.tt-setup button[data-start="new"]').first().click({ timeout: 10_000 });
			await G.waitForFunction(() => window.__game.handle.debug()?.board, null, { timeout: 20_000 });
		},
		async play([page], seconds) {
			await trailMoves(page, seconds);
			await sleep(1200);
		},
	},

	"bingo-night": {
		file: "?game=lokeshmohanty%2Fbingo-night&fresh=1",
		// One phone and two bots, the 1–25 preset (the default) to three lines (B I N), upright like a phone.
		peers: 1,
		seconds: 30,
		width: 460,
		height: 760,
		async beforeStart([page]) {
			await soloTable(page, 3);
			const G = await gameScope(page, 20_000);
			await G.locator('.bn-setup button[data-target="3"]').first().click({ timeout: 10_000 });
			await G.locator(".bn-deal").first().click({ timeout: 10_000 });
			await G.waitForFunction(() => window.__game.handle.debug()?.phase === "arrange", null, { timeout: 20_000 });
			// The card is written, and the first calls made and struck, off camera: the clip opens mid-game.
			await bingoArrange(page);
			await bingoTurns(page, 40, 7);
		},
		async play([page], seconds) {
			await bingoTurns(page, seconds);
			await sleep(1200);
		},
	},

	"pixel-logic": {
		file: "?game=lokeshmohanty%2Fpixel-logic&fresh=1",
		// One phone racing two bots on the same 10×10 picture, upright like a phone.
		peers: 1,
		seconds: 16,
		width: 460,
		height: 760,
		async beforeStart([page]) {
			await soloTable(page, 3);
			const G = await gameScope(page, 20_000);
			await G.locator('.pl-setup button[data-size="10"]').first().click({ timeout: 10_000 });
			await G.locator('.pl-setup button[data-start="new"]').first().click({ timeout: 10_000 });
			await G.waitForFunction(() => window.__game.handle.debug()?.board, null, { timeout: 20_000 });
			// A few runs off camera: the clip opens on a sheet part filled.
			await pixelStrokes(page, 4);
		},
		async play([page], seconds) {
			await pixelStrokes(page, seconds);
			await sleep(1200);
		},
	},

	"five-letters": {
		file: "?game=lokeshmohanty%2Ffive-letters&fresh=1",
		// One phone racing two sharp bots for the same word, upright like a phone.
		peers: 1,
		seconds: 16,
		width: 460,
		height: 760,
		async beforeStart([page]) {
			await soloTable(page, 3);
			const G = await gameScope(page, 20_000);
			await G.locator('.fl-setup button[data-level="sharp"]').first().click({ timeout: 10_000 });
			await G.locator('.fl-setup button[data-start="new"]').first().click({ timeout: 10_000 });
			await G.waitForFunction(() => window.__game.handle.debug()?.phase === "play", null, { timeout: 20_000 });
			// The first guess off camera: the clip opens on a marked row.
			await fiveLetterGuesses(page, 3);
		},
		async play([page], seconds) {
			await fiveLetterGuesses(page, seconds);
			await sleep(1500);
		},
	},

	"twenty-nine": {
		file: "?game=lokeshmohanty%2Ftwenty-nine&fresh=1",
		peers: 1,
		seconds: 16,
		width: 420,
		height: 760,
		async beforeStart([page]) {
			await soloTable(page, 4);
			const G = await gameScope(page, 20_000);
			// The bidding and the trump off camera: the clip opens on the tricks.
			for (const end = Date.now() + 30_000; Date.now() < end; ) {
				const v = await twentyNineMove(G);
				if (v?.phase === "play" && v.trick.length >= 1) break;
				await sleep(200);
			}
		},
		async play([page], seconds) {
			const G = await gameScope(page, 20_000);
			for (const end = Date.now() + seconds * 1000; Date.now() < end; ) {
				const v = await twentyNineMove(G);
				if (!v || v.phase === "over") break;
				await sleep(200);
			}
			await sleep(1200);
		},
	},

	bridge: {
		file: "?game=lokeshmohanty%2Fbridge&fresh=1",
		peers: 1,
		seconds: 16,
		width: 420,
		height: 760,
		async beforeStart([page]) {
			await soloTable(page, 4);
			const G = await gameScope(page, 20_000);
			// The auction off camera: the clip opens on the play, the dummy down.
			for (const end = Date.now() + 40_000; Date.now() < end; ) {
				const v = await bridgeMove(G);
				if (v?.phase === "play" && v.dummyCards) break;
				await sleep(200);
			}
		},
		async play([page], seconds) {
			const G = await gameScope(page, 20_000);
			for (const end = Date.now() + seconds * 1000; Date.now() < end; ) {
				const v = await bridgeMove(G);
				if (!v || v.phase === "over") break;
				await sleep(200);
			}
			await sleep(1200);
		},
	},

	rummy: {
		file: "?game=lokeshmohanty%2Frummy&fresh=1",
		peers: 1,
		seconds: 16,
		width: 420,
		height: 760,
		async beforeStart([page]) {
			await soloTable(page, 3);
			const G = await gameScope(page, 20_000);
			await G.waitForFunction(() => window.__game?.handle?.debug?.()?.phase === "play", null, { timeout: 30_000 }).catch(() => {});
		},
		async play([page], seconds) {
			const G = await gameScope(page, 20_000);
			for (const end = Date.now() + seconds * 1000; Date.now() < end; ) {
				const v = await rummyMove(G);
				if (!v || v.phase === "over") break;
				await sleep(250);
			}
			await sleep(1000);
		},
	},

	"guess-what": {
		file: "?game=lokeshmohanty%2Fguess-what&fresh=1",
		peers: 1,
		seconds: 16,
		width: 420,
		height: 760,
		async beforeStart([page]) {
			await soloTable(page, 3);
			const G = await gameScope(page, 20_000);
			// Wait for a round this phone gives clues in: the picture shows.
			for (const end = Date.now() + 60_000; Date.now() < end; ) {
				const v = await view(G);
				if (v?.phase === "ready" && !v.iGuess) break;
				if (v?.phase === "guess" && v.iGuess && v.clues.length >= 2) await press(G, `.gw-tile[data-pick="${v.choices.findIndex((_, k) => !v.struck.includes(k))}"]`);
				await sleep(300);
			}
		},
		async play([page], seconds) {
			const G = await gameScope(page, 20_000);
			let typed = false;
			for (const end = Date.now() + seconds * 1000; Date.now() < end; ) {
				const v = await view(G);
				if (!v || v.phase === "over") break;
				if (v.phase === "guess" && !v.iGuess && !typed && v.clues.length >= 1) {
					typed = true;
					await G.locator(".gw-say input").pressSequentially("not a car", { delay: 90 }).catch(() => {});
					await press(G, ".gw-say button");
				}
				if (v.phase === "reveal") {
					await sleep(2500);
					break;
				}
				await sleep(300);
			}
		},
	},

	// An outside web app (kind "shared"): one phone starts the party alone and
	// plays both sides over the board (an unclaimed seat is anyone's).
	locale: {
		file: "?game=rajarshi99%2Flocale-chess&fresh=1",
		peers: 1,
		seconds: 14,
		width: 420,
		height: 760,
		async beforeStart([page]) {
			await page.locator("button", { hasText: "MULTI-PLAYER" }).first().click();
			await page.locator("button", { hasText: "START GAME" }).first().click();
			const F = await localeFrame(page, 60_000);
			await readyToClick(page);
			await F.locator("button", { hasText: "Over the Board" }).click();
			await F.waitForFunction(() => /You play/.test(document.querySelector("h1 + p")?.textContent ?? ""), null, { timeout: 30_000 });
			// Two moves off camera: the clip opens on a game under way.
			for (let i = 0; i < 2; i++) await localeMove(F);
		},
		async play([page], seconds) {
			const F = await localeFrame(page);
			for (const end = Date.now() + seconds * 1000; Date.now() < end; ) await localeMove(F);
		},
	},

	"neon-survival-mp": {
		file: "?game=neon-survival-mp&fresh=1",
		peers: 2,
		seconds: 10,
		async play([a, b], seconds) {
			// Both peers dodge at once, so the clip shows two live players and
			// does not end on a DRAW card when the second ship is hit; we only
			// await peer A, so the clip ends if A is the last one down.
			const bMoving = dodgeLoop(b, seconds).catch(() => {});
			await Promise.race([dodgeLoop(a, seconds), sleep(seconds * 1000)]);
			void bMoving;
		},
	},
};

// -------------------------------------------------------------------- main

const args = process.argv.slice(2);

// The shell wrapper asks for the list rather than keeping its own copy, so a
// new game is registered in exactly one place.
if (args[0] === "--list") {
	console.log(Object.keys(GAMES).join(" "));
	process.exit(0);
}

const game = args[0];
const flag = (name, dflt) => {
	const i = args.indexOf(`--${name}`);
	return i > 0 && args[i + 1] ? args[i + 1] : dflt;
};

if (!game || !GAMES[game]) {
	console.error(`usage: preview.mjs <${Object.keys(GAMES).join("|")}> [--seconds N] [--out FILE]`);
	process.exit(2);
}

const spec = GAMES[game];
const seconds = Number(flag("seconds", spec.seconds));
// A game may want its own frame: Bubble Rush's field is a 1 : 2 column.
const width = Number(flag("width", spec.width ?? 900));
const height = Number(flag("height", spec.height ?? 620));
const outDir = mkdtempSync(join(tmpdir(), "game-preview-"));

const { chromium } = loadPlaywright();
const browser = await chromium.launch({ headless: true, executablePath: chromePath() });

const viewport = { width, height };
const contexts = [];
const pages = [];
for (let i = 0; i < spec.peers; i++) {
	// Only the first peer's context records — that page becomes the gif.
	const ctx = await browser.newContext(
		i === 0 ? { viewport, recordVideo: { dir: outDir, size: viewport } } : { viewport },
	);
	// Never the deployed room server: a game page opens a party, and a party
	// with a reachable server would host a real one per peer per recording.
	await ctx.addInitScript(() => {
		try {
			localStorage.setItem("neon.rs", "http://127.0.0.1:9");
		} catch {}
	});
	contexts.push(ctx);
	const page = await ctx.newPage();
	page.on("pageerror", (e) => console.error(`[peer${i}] ${String(e).slice(0, 140)}`));
	pages.push(page);
}

const t0 = Date.now();
// Served, not file://: a framed game (lib/bridge.js) cannot load its sandboxed
// frame from a file URL.
const SITE = await serve(8736);
const url = SITE.url(spec.file);
await Promise.all(pages.map((p) => p.goto(url)));

if (spec.peers > 1) {
	await connectPeers(pages);
	await sleep(800);
	// A game that wants more than the two connected peers — bots, mostly — seats
	// them here, while the lobby is still on screen.
	if (spec.beforeStart) await spec.beforeStart(pages);
	await startGame(pages);
	// Games that lay out a `.g-stage` (Neon Bid, Undercover) have no `#game`. Waiting
	// for only the old selector meant a silent 20-second stall per recording.
	// A framed game (SDK v2) has neither on the page — only its `.game-frame` —
	// so that wait was the same 20-second stall again, for every framed game,
	// and it trimmed away their opening (a die's tumble). Wait for
	// the frame, then for the game's own mount inside it.
	await pages[0]
		.locator("#game, .g-stage, .game-frame")
		.first()
		.waitFor({ state: "visible", timeout: 20_000 })
		.catch(() => {});
	await gameScope(pages[0], 20_000).catch(() => {});
} else if (spec.beforeStart) {
	// One page, no handshake: the scenario seats and starts itself, off camera.
	await spec.beforeStart(pages);
}
await sleep(600);

// Everything before this point is lobby/connection noise the gif should skip.
const startOffset = (Date.now() - t0) / 1000;
await spec.play(pages, seconds);
const playedFor = (Date.now() - t0) / 1000 - startOffset;

for (const ctx of contexts) await ctx.close(); // flushes the video file
await browser.close();

const file = readdirSync(outDir).find((f) => f.endsWith(".webm"));
if (!file) {
	console.error("error: no video was produced");
	process.exit(1);
}
let video = join(outDir, file);
const out = flag("out", null);
if (out) {
	renameSync(video, resolvePath(out));
	video = resolvePath(out);
}

console.log(`video=${video}`);
console.log(`start=${startOffset.toFixed(1)}`);
console.log(`duration=${playedFor.toFixed(1)}`);
// The served site's python process would otherwise keep node alive.
process.exit(0);
