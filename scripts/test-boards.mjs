// scripts/test-boards.mjs — the public solo boards with no browser and no
// wrangler (docs/accounts.md "Solo boards"): the Worker's rules in
// worker/api/boards.js run through the real router (worker/api/index.js)
// over a real SQLite (node:sqlite, with the D1 migrations applied in order),
// and lib/solo-boards.js's submit queue over a fake account, storage and
// network.
//
// The same rules are driven under wrangler dev by scripts/test-accounts.mjs
// (CORS, sign-in) and in browsers by scripts/test-boards-ui.mjs.

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { api } from "../worker/api/index.js";
import { newSession } from "../worker/api/auth.js";
import { groupBoard } from "../worker/api/social.js";
import { GAMES, better, check as checkRun, dateOk, gameOf } from "../worker/api/boards.js";

let failures = 0;
const check = (label, ok, detail = "") => {
	console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${!ok && detail !== "" ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
	if (!ok) failures++;
};

// ----------------------------------------------------------- a D1 over SQLite

function d1() {
	const db = new DatabaseSync(":memory:");
	const dir = new URL("../worker/migrations/", import.meta.url);
	for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) db.exec(readFileSync(new URL(f, dir), "utf8"));
	const stmt = (sql, args = []) => ({
		bind: (...a) => stmt(sql, a),
		all: async () => ({ results: db.prepare(sql).all(...args) }),
		first: async () => db.prepare(sql).get(...args) ?? null,
		run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
	});
	return { db, prepare: (sql) => stmt(sql), batch: async (list) => Promise.all(list.map((s) => s.run())) };
}

const env = { DB: d1(), SESSION_KEY: "boards-test-key-0123456789", AUTH_TEST: "1", BOARDS_ADMIN_KEY: "owner-secret" };
const db = env.DB.db;
let n = 0;
async function player(name, { hide_boards = 0, hide_public = 0 } = {}) {
	const id = `acct${++n}`;
	db.prepare("INSERT INTO accounts (id, provider, provider_uid, name, created, hide_boards, hide_public) VALUES (?, 'test', ?, ?, 1, ?, ?)").run(id, id, name, hide_boards, hide_public);
	return { id, name, token: await newSession(env, id) };
}
const NOW = Date.parse("2026-12-31T12:00:00Z");
const TODAY = "2026-12-31";
/** One request through the router, the clock pinned to NOW. */
async function call(method, path, { token, body, headers = {}, now = NOW, raw } = {}) {
	const res = await api(
		new Request(`http://127.0.0.1:8787${path}`, {
			method,
			headers: { "X-Test-Now": String(now), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body || raw ? { "Content-Type": "application/json" } : {}), ...headers },
			body: raw ?? (body ? JSON.stringify(body) : undefined),
		}),
		env,
	);
	return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
}
const sudoku = (mistakes, ms, solved = true) => ({ game: "lokeshmohanty/sudoku", dailyDate: TODAY, variant: "easy", board: { solved, ms, mistakes } });
const send = (p, b) => call("POST", "/api/boards/submit", { token: p.token, body: b });
const daily = async (game = "sudoku", extra = "&variant=easy", opts = {}) => (await call("GET", `/api/boards/${game}/daily?date=${TODAY}${extra}`, opts)).body;
const names = (b) => b.rows.map((r) => r.name).join(",");

// ------------------------------------------------------------------ pure rules

console.log("\nboards: what is impossible");
{
	const ok = { game: "sudoku", dailyDate: TODAY, variant: "easy", board: { solved: true, ms: 90_000, mistakes: 1 } };
	const refused = (patch, label) => {
		try {
			checkRun({ ...ok, ...patch }, NOW);
			return check(label, false, "accepted");
		} catch (err) {
			check(label, err.status === 400, err.message);
		}
	};
	check("a sane run is accepted, the registry's id too", checkRun(ok, NOW).game === "sudoku" && checkRun({ ...ok, game: "lokeshmohanty/sudoku" }, NOW).game === "sudoku");
	refused({ game: "connect4" }, "an unknown game has no board");
	refused({ game: "someone/sudoku" }, "…nor another owner's game of the same name");
	refused({ game: "__proto__" }, "…nor a prototype key");
	refused({ board: { solved: true, ms: 2999, mistakes: 0 } }, "a solved run under 3 s is impossible");
	refused({ board: { solved: true, mistakes: 0 } }, "a solved run with no time is too");
	refused({ board: { solved: true, ms: 86_400_001, mistakes: 0 } }, "…a time past a day");
	refused({ board: { solved: true, ms: 90_000, mistakes: -1 } }, "a negative count");
	refused({ board: { solved: true, ms: 90_000, mistakes: 1.5 } }, "…a fractional one");
	refused({ board: { solved: true, ms: 90_000, mistakes: 1000 } }, "…one past the game's range");
	refused({ board: { solved: "yes", ms: 90_000, mistakes: 0 } }, "solved must be a boolean");
	refused({ board: { cleared: true, ms: 90_000, mistakes: 0 } }, "the game's own field says solved (sudoku: solved, not cleared)");
	refused({ board: null }, "no board");
	refused({ dailyDate: "2026-12-29" }, "a date two days back");
	refused({ dailyDate: "2027-01-02" }, "…two days ahead");
	refused({ dailyDate: "2026-02-30" }, "…and one that is no date");
	refused({ dailyDate: undefined }, "…or none");
	refused({ variant: "Easy Mode!" }, "a variant that is no name");
	refused({ variant: "zzz-junk" }, "a level the game does not have");
	refused({ variant: "" }, "…no level at all, for a game that has levels");
	refused({ variant: undefined }, "…or none given");
	refused({ game: "defuse", variant: "easy", board: { cleared: true, ms: 9000, hits: 0 } }, "another game's level");
	refused({ game: "five-letters", variant: "easy", board: { solved: false, guesses: 6 } }, "a variant for a game that has none");
	check("a date one day either side of the server's UTC date is fine", dateOk("2026-12-30", NOW) && dateOk("2027-01-01", NOW) && !dateOk("2026-12-29", NOW));
	check("five-letters: a solve needs at least one guess, six is the most", (() => {
		const f = (guesses, solved = true) => {
			try {
				return checkRun({ game: "five-letters", dailyDate: TODAY, board: { solved, guesses, ms: 20_000 } }, NOW);
			} catch {
				return null;
			}
		};
		return f(0) === null && f(1) && f(6) && f(7) === null && f(0, false);
	})());
	check("a count that never arrived (Sudoku's marks) is the least, 0", checkRun({ ...ok, board: { solved: true, ms: 90_000 } }, NOW).score === 0 && checkRun({ ...ok, board: { solved: false } }, NOW).score === 0);
	check("an unsolved run needs no time, and may have one", checkRun({ ...ok, board: { solved: false, mistakes: 3 } }, NOW).ms === null && checkRun({ ...ok, board: { solved: false, mistakes: 3, ms: 500 } }, NOW).ms === 500);
	check("`at` is clamped to the last 3 days and a minute ahead", checkRun({ ...ok, at: 0 }, NOW).at === NOW - 3 * 86_400_000 && checkRun({ ...ok, at: NOW + 1e9 }, NOW).at === NOW + 60_000);
	check("every game has the field the web-games result() writes", ["sudoku:solved:mistakes", "five-letters:solved:guesses", "pixel-logic:solved:slips", "tile-trail:cleared:shuffled", "defuse:cleared:hits"].every((x) => {
		const [g, solved, count] = x.split(":");
		return GAMES[g]?.solved === solved && GAMES[g]?.count === count;
	}));
	check("gameOf", gameOf("defuse") === "defuse" && gameOf("lokeshmohanty/tile-trail") === "tile-trail" && gameOf("x/defuse") === null && gameOf(3) === null);
	check("better: solved, then score, then time", better({ solved: true, score: 5, ms: 1e6 }, { solved: false, score: 0, ms: 5000 }) && better({ solved: true, score: 1, ms: 9e6 }, { solved: true, score: 2, ms: 5000 }) && better({ solved: true, score: 1, ms: 5000 }, { solved: true, score: 1, ms: 6000 }) && !better({ solved: true, score: 1, ms: 5000 }, { solved: true, score: 1, ms: 5000 }));
}

// ------------------------------------------------------------- through the router

console.log("\nboards: submitting");
const ana = await player("Ana");
const bo = await player("Bo");
const cy = await player("Cy");
const di = await player("Di");
{
	check("signed out, a result is refused (401)", (await call("POST", "/api/boards/submit", { body: sudoku(0, 90_000) })).status === 401);
	const r = await send(ana, sudoku(2, 120_000));
	check("a result is taken: it is her daily and her best", r.status === 200 && r.body.daily && r.body.best && r.body.listed, r);
	check("an impossible one is a 400, and writes nothing", (await send(ana, sudoku(0, 1000))).status === 400 && db.prepare("SELECT COUNT(*) n FROM solo_daily").get().n === 1);
	check("an unknown game is a 400", (await send(ana, { ...sudoku(0, 90_000), game: "chess" })).status === 400);
	check("a date two days away is a 400", (await send(ana, { ...sudoku(0, 90_000), dailyDate: "2026-12-29" })).status === 400);
}

console.log("\nboards: ranking, first attempt, all-time");
{
	await send(bo, sudoku(0, 300_000)); // fewer mistakes beats a faster time
	await send(cy, sudoku(2, 100_000)); // same count as Ana, faster
	await send(di, sudoku(3, 50_000, false)); // not solved: last whatever the time
	const b = await daily();
	check("solved first, then fewer mistakes, then time (Bo, Cy, Ana, then Di unsolved)", names(b) === "Bo,Cy,Ana,Di" && b.rows.map((r) => r.rank).join() === "1,2,3,4", names(b));
	check("a row says solved, score and ms", b.rows[0].solved && b.rows[0].score === 0 && b.rows[0].ms === 300_000 && !b.rows[3].solved);
	check("the total counts everyone listed", b.total === 4);
	// Ana plays the daily again, and better: only the first attempt is on the day's board.
	const again = await send(ana, { ...sudoku(0, 60_000), at: NOW + 5000 });
	check("a second attempt of the same day does not replace the first", again.status === 200 && !again.body.daily, again.body);
	const b2 = await daily();
	check("…the daily board is unchanged (Ana still 2 mistakes in 120 s)", names(b2) === "Bo,Cy,Ana,Di" && b2.rows[2].score === 2 && b2.rows[2].ms === 120_000);
	check("…but her all-time best is the better run", again.body.best === true && (await call("GET", "/api/boards/sudoku/best?variant=easy")).body.rows.find((r) => r.name === "Ana").ms === 60_000);
	check("(a later `at` never replaces the first, however often it is sent)", (await send(ana, { ...sudoku(0, 50_000), at: NOW + 9000 })).body.daily === false && (await daily()).rows.find((r) => r.name === "Ana").ms === 120_000);
	// A queue flushed out of order: the earlier `at` is the first attempt.
	const eve = await player("Eve");
	await send(eve, { ...sudoku(0, 40_000), at: NOW - 1000 + 500 });
	const earlier = await send(eve, { ...sudoku(5, 200_000), at: NOW - 1000 });
	check("a result that was played earlier but arrives later takes the day's place", earlier.body.daily === true && (await daily()).rows.find((r) => r.name === "Eve").score === 5);
	check("the same result sent again changes nothing", (await send(eve, { ...sudoku(5, 200_000), at: NOW - 1000 })).body.daily === false);
	const best = (await call("GET", "/api/boards/sudoku/best?variant=easy")).body;
	check("all-time: each player once, best run, solved only (Di, who never solved, is absent)", best.rows.every((r) => r.solved) && !best.rows.some((r) => r.name === "Di") && best.rows.filter((r) => r.name === "Eve").length === 1 && best.rows.find((r) => r.name === "Eve").score === 0, names(best));
	check("…ranked by score then time: Ana 0@60 s, Eve 0@40 s first", best.rows.slice(0, 2).map((r) => r.name).join() === "Eve,Ana", names(best));
	check("a worse solved run does not lower the best", (await send(bo, { ...sudoku(4, 500_000), at: NOW + 1 })).body.best === false && (await call("GET", "/api/boards/sudoku/best?variant=easy")).body.rows.find((r) => r.name === "Bo").score === 0);
}

console.log("\nboards: levels and games are boards of their own");
{
	await send(ana, { ...sudoku(0, 30_000), variant: "hard", at: NOW + 10 });
	check("the same player, day and game on another level is a first attempt there", (await daily("sudoku", "&variant=hard")).rows.length === 1 && (await daily()).rows.length === 5);
	await send(ana, { game: "five-letters", dailyDate: TODAY, board: { solved: true, guesses: 3, ms: 40_000 } });
	await send(bo, { game: "five-letters", dailyDate: TODAY, board: { solved: true, guesses: 2, ms: 90_000 } });
	const f = await daily("five-letters", "");
	check("Guess the Word ranks fewer guesses first", names(f) === "Bo,Ana" && f.rows[0].score === 2, names(f));
	await send(ana, { game: "tile-trail", dailyDate: TODAY, variant: "pond", board: { cleared: true, shuffled: 1, ms: 80_000 } });
	await send(ana, { game: "defuse", dailyDate: TODAY, variant: "small", board: { cleared: false, hits: 3 } });
	await send(ana, { game: "pixel-logic", dailyDate: TODAY, variant: "10", board: { solved: true, slips: 4, ms: 200_000 } });
	check("tile-trail, defuse (unsolved, no time) and pixel-logic have boards", (await daily("tile-trail", "&variant=pond")).rows.length === 1 && (await daily("defuse", "&variant=small")).rows[0].ms === null && (await daily("pixel-logic", "&variant=10")).rows[0].score === 4);
	check("an unsolved Defuse run is not an all-time best", (await call("GET", "/api/boards/defuse/best?variant=small")).body.rows.length === 0);
	check("/api/boards lists the games, counts and levels", (await call("GET", "/api/boards")).body.games.map((g) => g.id).join() === Object.keys(GAMES).join());
}

console.log("\nboards: who can read, and who is listed");
{
	const anon = await call("GET", `/api/boards/sudoku/daily?date=${TODAY}&variant=easy`);
	check("anyone can read (no sign-in), cacheable, open to every origin", anon.status === 200 && anon.body.you === null && /max-age/.test(anon.headers.get("cache-control")) && anon.headers.get("access-control-allow-origin") === "*");
	check("a date outside the last week, or none, is a 400", (await call("GET", "/api/boards/sudoku/daily?date=2026-12-01")).status === 400 && (await call("GET", "/api/boards/sudoku/daily")).status === 400);
	check("a read of a level the game does not have is a 400; none asked is the first level", (await call("GET", `/api/boards/sudoku/daily?date=${TODAY}&variant=zzz`)).status === 400 && (await call("GET", `/api/boards/sudoku/daily?date=${TODAY}`)).body.variant === "easy" && (await call("GET", `/api/boards/five-letters/best?variant=easy`)).status === 400);
	check("`variants` lists only the game's own levels that have rows", (await daily()).variants.join() === "easy,hard" || (await daily()).variants.join() === "easy", (await daily()).variants);
	check("an unknown game or kind is a 404", (await call("GET", "/api/boards/chess/daily?date=" + TODAY)).status === 404 && (await call("GET", "/api/boards/sudoku/weekly")).status === 404);
	check("the old /api/lb/ still answers 410", (await call("GET", "/api/lb/global")).status === 410);
	// Opting out.
	const before = names(await daily());
	await call("PATCH", "/api/me", { token: bo.token, body: { hideBoards: true } });
	const hidden = await daily("sudoku", "&variant=easy", { token: bo.token });
	check("opted out, a player leaves the daily and all-time boards", !names(hidden).includes("Bo") && !(await call("GET", "/api/boards/sudoku/best?variant=easy")).body.rows.some((r) => r.name === "Bo"));
	check("…and is told they are not listed, with no row of their own", hidden.listed === false && hidden.you === null);
	check("…the others' ranks close up", hidden.rows.map((r) => r.rank).join() === "1,2,3,4,5" || hidden.total === 4, hidden.total);
	check("the setting is on the profile", (await call("GET", "/api/me", { token: bo.token })).body.hideBoards === true);
	await call("PATCH", "/api/me", { token: bo.token, body: { hideBoards: false } });
	check("turning it off brings the rows back (nothing was deleted)", names(await daily()) === before);
	await call("PATCH", "/api/me", { token: cy.token, body: { hidePublic: true } });
	check("a private profile is not on a public board either", !names(await daily()).includes("Cy"));
	await call("PATCH", "/api/me", { token: cy.token, body: { hidePublic: false } });
	check("a bad value for the setting is a 400", (await call("PATCH", "/api/me", { token: bo.token, body: { hideBoards: "yes" } })).status === 400);
}

console.log("\nboards: your own row, even past the top");
{
	// Twenty-five more people, all better than Di (the unsolved one).
	const crowd = [];
	for (let i = 0; i < 25; i++) {
		const p = await player(`Crowd ${i}`);
		crowd.push(p);
		await send(p, { ...sudoku(0, 10_000 + i * 1000), variant: "expert" });
	}
	const late = await player("Late");
	await send(late, { ...sudoku(1, 500_000), variant: "expert" });
	const b = await daily("sudoku", "&variant=expert", { token: late.token });
	check("the top is 20 rows, the total is all 26", b.rows.length === 20 && b.total === 26, [b.rows.length, b.total]);
	check("the viewer is not in them, and `you` is their row with its true rank (26th)", !b.rows.some((r) => r.name === "Late") && b.you?.name === "Late" && b.you.rank === 26, b.you);
	check("a viewer inside the top gets their row among the rows", (await daily("sudoku", "&variant=expert", { token: crowd[3].token })).you?.rank === 4);
	check("a signed-out reader has no `you`", (await daily("sudoku", "&variant=expert")).you === null);
	check("`limit` asks for fewer, and at most 50", (await call("GET", `/api/boards/sudoku/daily?date=${TODAY}&variant=expert&limit=3`)).body.rows.length === 3 && (await call("GET", `/api/boards/sudoku/daily?date=${TODAY}&variant=expert&limit=500`)).body.rows.length === 26);
}

console.log("\nboards: the owner hides an entry");
{
	const hide = (token, body) => call("POST", "/api/admin/boards/hide", { token, body });
	const target = { game: "sudoku", account: ana.id, variant: "easy", day: TODAY };
	check("without the key: 401; with a player's session: 401", (await hide(undefined, target)).status === 401 && (await hide(ana.token, target)).status === 401);
	check("with a wrong key: 401", (await hide("nope", target)).status === 401);
	const off = { ...env };
	delete env.BOARDS_ADMIN_KEY;
	check("while the Worker has no key set the route does not exist (404)", (await hide("owner-secret", target)).status === 404);
	env.BOARDS_ADMIN_KEY = off.BOARDS_ADMIN_KEY;
	const r = await hide("owner-secret", target);
	check("the owner hides Ana's daily entry", r.status === 200 && r.body.changed === 1 && r.body.hidden === true, r);
	check("…it is gone from the daily board, and the ranks close up", !names(await daily()).includes("Ana") && (await daily()).rows.map((x) => x.rank).join() === "1,2,3,4");
	check("…her all-time best is another entry and stays", (await call("GET", "/api/boards/sudoku/best?variant=easy")).body.rows.some((x) => x.name === "Ana"));
	check("…her other days and levels stay", (await daily("sudoku", "&variant=hard")).rows.some((x) => x.name === "Ana"));
	const mine = await daily("sudoku", "&variant=easy", { token: ana.token });
	check("…and she has no row of her own on it", mine.you === null);
	await hide("owner-secret", { game: "sudoku", account: ana.id, variant: "easy" });
	check("without a day it is the all-time entry that goes", !(await call("GET", "/api/boards/sudoku/best?variant=easy")).body.rows.some((x) => x.name === "Ana"));
	await send(ana, { ...sudoku(0, 20_000), at: NOW + 99 });
	check("a hidden entry stays hidden when she plays better", !(await call("GET", "/api/boards/sudoku/best?variant=easy")).body.rows.some((x) => x.name === "Ana"));
	await hide("owner-secret", { ...target, hidden: false });
	await hide("owner-secret", { game: "sudoku", account: ana.id, variant: "easy", hidden: false });
	check("and can be shown again", names(await daily()).includes("Ana") && (await call("GET", "/api/boards/sudoku/best?variant=easy")).body.rows.some((x) => x.name === "Ana"));
	check("a body of `null`, an array or a string is a 400, not a 500", (await call("POST", "/api/admin/boards/hide", { token: "owner-secret", raw: "null" })).status === 400 && (await call("POST", "/api/admin/boards/hide", { token: "owner-secret", raw: "[]" })).status === 400 && (await call("POST", "/api/admin/boards/hide", { token: "owner-secret", raw: '"x"' })).status === 400);
	check("…and a submit of `null` is a 400", (await call("POST", "/api/boards/submit", { token: bo.token, raw: "null" })).status === 400);
	check("a bad game or account in the request is a 400", (await hide("owner-secret", { ...target, game: "chess" })).status === 400 && (await hide("owner-secret", { game: "sudoku" })).status === 400);
}

console.log("\nboards: rate limit, export, deletion");
{
	const fast = await player("Fast");
	env.BOARD_RATE_MAX = "3";
	const codes = [];
	for (let i = 0; i < 5; i++) codes.push((await send(fast, { ...sudoku(0, 90_000 + i), variant: "expert", at: NOW + i })).status);
	check("a player's writes are limited per window (3 here, 40 deployed): 200 ×3, then 429", codes.join() === "200,200,200,429,429", codes.join());
	check("…another player is not held up by it", (await send(await player("Slow"), sudoku(0, 90_000))).status === 200);
	const rows = () => db.prepare("SELECT k FROM kv WHERE k LIKE ?").all(`boards:rl:${fast.id}:%`).length;
	check("one counter row for the window", rows() === 1, rows());
	delete env.BOARD_RATE_MAX;
	await call("POST", "/api/boards/submit", { token: fast.token, body: { ...sudoku(0, 90_000), variant: "expert", at: NOW + 50 }, now: NOW + 11 * 60_000 });
	check("a later window's first write drops the old counter row", rows() === 1, rows());
	const exp = (await call("GET", "/api/me/export", { token: ana.token })).body;
	check("the export carries her rows", exp.soloBoards.daily.length >= 4 && exp.soloBoards.best.length >= 1 && exp.account.hideBoards === false);
	await call("DELETE", "/api/me", { token: ana.token });
	await call("DELETE", "/api/me", { token: fast.token });
	check("deleting the account deletes its rows and rate counter", rows() === 0 && db.prepare("SELECT COUNT(*) n FROM solo_daily WHERE account = ?").get(ana.id).n === 0 && db.prepare("SELECT COUNT(*) n FROM solo_best WHERE account = ?").get(ana.id).n === 0);
}

// -------------------------------------------------------------------- avatars

console.log("\nboards: rows carry the stored avatar, and hidden players stay off");
{
	const pic = await player("Pia");
	const bare = await player("Bare");
	const ghost = await player("Ghost", { hide_public: 1 });
	const off = await player("Off", { hide_boards: 1 });
	db.prepare("UPDATE accounts SET avatar = ? WHERE id = ?").run("https://avatars.example/pia.png", pic.id);
	db.prepare("UPDATE accounts SET avatar = ? WHERE id = ?").run("https://avatars.example/ghost.png", ghost.id);
	db.prepare("UPDATE accounts SET avatar = ? WHERE id = ?").run("https://avatars.example/off.png", off.id);
	for (const [i, p] of [pic, bare, ghost, off].entries()) await send(p, { ...sudoku(0, 70_000 + i * 1000), dailyDate: TODAY, variant: "hard" });
	const d = (await call("GET", `/api/boards/sudoku/daily?date=${TODAY}&variant=hard`)).body;
	const best = (await call("GET", "/api/boards/sudoku/best?variant=hard")).body;
	for (const [label, b] of [["daily", d], ["all-time", best]]) {
		const row = (id) => b.rows.find((r) => r.id === id);
		check(`${label}: a row carries the stored avatar, or null`, row(pic.id)?.avatar === "https://avatars.example/pia.png" && row(bare.id)?.avatar === null, b.rows);
		check(`${label}: a private profile and an opted-out player are still absent (and so their avatars)`, !row(ghost.id) && !row(off.id) && !JSON.stringify(b).includes("ghost.png") && !JSON.stringify(b).includes("off.png"), b.rows);
	}
	const mine = (await call("GET", `/api/boards/sudoku/daily?date=${TODAY}&variant=hard&limit=1`, { token: bare.token })).body;
	check("your own row past the limit carries the avatar field too", mine.you && "avatar" in mine.you && mine.you.id === bare.id, mine.you);

	// The group's board: members' avatars, a hidden member still out.
	const mem = await player("Gia");
	db.prepare("UPDATE accounts SET avatar = ? WHERE id = ?").run("https://avatars.example/gia.png", mem.id);
	const hid = await player("Hal", { hide_public: 1 });
	db.prepare("UPDATE accounts SET avatar = ? WHERE id = ?").run("https://avatars.example/hal.png", hid.id);
	db.prepare("INSERT INTO groups (id, name, owner, code, created) VALUES ('g1', 'G', ?, 'CODE1', 1)").run(mem.id);
	for (const a of [mem, bare, hid]) db.prepare("INSERT INTO group_members (grp, account, joined) VALUES ('g1', ?, 1)").run(a.id);
	for (const a of [mem, bare, hid]) db.prepare("INSERT INTO records (account, game, data, at) VALUES (?, 'sudoku', ?, 1)").run(a.id, JSON.stringify({ r: { best: { b: "min", v: 5 } } }));
	const gb = await groupBoard(env, { id: mem.id }, "g1");
	const ps = gb.records.flatMap((g) => g.players);
	check("a group's board rows carry the avatar (null when none)", ps.find((p) => p.id === mem.id)?.avatar === "https://avatars.example/gia.png" && ps.find((p) => p.id === bare.id)?.avatar === null, ps);
	check("…and a hidden member (not a friend) is absent with their avatar", !ps.some((p) => p.id === hid.id) && !JSON.stringify(gb).includes("hal.png"), ps);
}

// ------------------------------------------------------------- the submit queue

console.log("\nboards: the submit queue (lib/solo-boards.js)");
{
	const store = new Map();
	globalThis.window = globalThis;
	globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
	const listeners = {};
	globalThis.addEventListener = (t, f) => (listeners[t] ??= []).push(f);
	globalThis.NeonArcade = { isBotId: (id) => id.startsWith("bot_") };
	const sent = [];
	let outcome = () => null;
	let signedIn = true;
	let me = { id: "me1" };
	NeonArcade.account = {
		get me() {
			return me;
		},
		signedIn: () => signedIn,
		api: async (path, opts) => {
			sent.push({ path, body: opts.body });
			const o = outcome(opts.body);
			if (o) throw Object.assign(new Error(o.message ?? "x"), { status: o.status });
			return {};
		},
		onChange: (f) => f,
	};
	new Function(readFileSync(new URL("../lib/solo-boards.js", import.meta.url), "utf8"))();
	const Q = NeonArcade.soloBoards;
	const result = (over = {}) => ({ kind: "coop", solved: true, ranking: [["me"]], facts: { level: "hard", daily: true, dailyDate: "2026-12-31", board: { solved: true, ms: 91_000, mistakes: 1, left: true, junk: "x" } }, ...over });
	const tick = () => new Promise((r) => setTimeout(r, 5));

	check("a solo daily makes an entry: game, day, level and only the board's own fields", JSON.stringify(Q.entryOf("lokeshmohanty/sudoku", result())) === JSON.stringify({ game: "lokeshmohanty/sudoku", dailyDate: "2026-12-31", variant: "hard", board: { solved: true, ms: 91_000, mistakes: 1 } }));
	check("the level is the game's size or layout when it has no level", Q.entryOf("defuse", result({ facts: { size: "small", dailyDate: "2026-12-31", board: { cleared: true, hits: 0, ms: 5000 } } })).variant === "small" && Q.entryOf("five-letters", result({ facts: { dailyDate: "2026-12-31", board: { solved: false, guesses: 6 } } })).variant === "");
	check("no entry without a board, a date, with a bot or with other people", Q.entryOf("sudoku", result({ facts: { daily: true } })) === null && Q.entryOf("sudoku", result({ facts: { dailyDate: "2026-12-31" } })) === null && Q.entryOf("sudoku", result({ ranking: [["me"], ["bot_1"]] })) === null && Q.entryOf("sudoku", result({ ranking: [["me", "x"]] })) === null && Q.entryOf("sudoku", result({ facts: { dailyDate: "yesterday", board: {} } })) === null);
	check("the end card's link names the game and the day", Q.url("lokeshmohanty/sudoku", "2026-12-31") === "./?page=leaderboards&tab=daily&game=sudoku&date=2026-12-31");

	Q.result({ game: "lokeshmohanty/sudoku", result: result() });
	await tick();
	check("a result is sent at once, signed in, then forgotten", sent.length === 1 && sent[0].path === "/api/boards/submit" && sent[0].body.game === "lokeshmohanty/sudoku" && sent[0].body.board.ms === 91_000 && Q.queued().length === 0, sent);
	check("…with the time it was played (the first attempt's)", Number.isFinite(sent[0].body.at));

	// Offline: kept, and sent when the page is back.
	sent.length = 0;
	outcome = () => ({ message: "Failed to fetch" });
	Q.result({ game: "sudoku", result: result() });
	await tick();
	check("offline (a network error), it stays queued", Q.queued().length === 1 && Q.queued()[0].account === "me1", Q.queued());
	check("…across a reload: it is in storage", JSON.parse(localStorage.getItem("neon.boardq")).length === 1);
	outcome = () => ({ status: 503 });
	await Q.flush();
	check("a busy server (503) keeps it too, as does a rate limit (429) or a lost session (401)", Q.queued().length === 1);
	outcome = () => ({ status: 429 });
	await Q.flush();
	outcome = () => ({ status: 401 });
	await Q.flush();
	check("…still there", Q.queued().length === 1);
	sent.length = 0;
	outcome = () => null;
	listeners.online?.forEach((f) => f());
	await tick();
	check("back online, it goes and the queue is empty", sent.length === 1 && Q.queued().length === 0, sent);

	// Refused as impossible: dropped, not retried forever.
	outcome = () => ({ status: 400, message: "a solved run takes at least 3 s" });
	Q.result({ game: "sudoku", result: result() });
	await tick();
	check("a result the server calls impossible (400) is dropped", Q.queued().length === 0);

	// Anything but 400/422 is kept: a Worker not deployed yet answers 404.
	outcome = () => ({ status: 404 });
	Q.result({ game: "sudoku", result: result() });
	await tick();
	for (const status of [404, 503, 403, 405, 408, 410, 413]) {
		outcome = () => ({ status });
		await Q.flush();
		check(`a ${status} keeps the entry`, Q.queued().length === 1, status);
	}
	outcome = () => ({ status: 422 });
	await Q.flush();
	check("a 422 (impossible) drops it", Q.queued().length === 0);
	outcome = () => null;

	// A daily ended unsolved (three mistakes, left, BOOM) is still the day's first attempt.
	const left = Q.entryOf("lokeshmohanty/defuse", result({ solved: false, facts: { size: "small", dailyDate: "2026-12-31", board: { cleared: false, hits: 2, left: true } } }));
	check("a left or failed daily is sent as unsolved, with its count and no time", left && left.board.cleared === false && left.board.hits === 2 && left.board.ms === undefined && left.board.left === undefined, left);

	// Order and several entries.
	outcome = () => ({ message: "offline" });
	Q.result({ game: "sudoku", result: result() });
	Q.result({ game: "defuse", result: result({ facts: { size: "small", dailyDate: "2026-12-31", board: { cleared: true, hits: 0, ms: 5000 } } }) });
	await tick();
	check("several results wait together", Q.queued().length === 2 && Q.queued()[0].game === "sudoku");
	sent.length = 0;
	outcome = () => null;
	await Q.flush();
	check("…and go oldest first", sent.map((s) => s.body.game).join() === "sudoku,defuse" && Q.queued().length === 0);

	// A different account's entries wait for their owner.
	outcome = () => ({ message: "offline" });
	Q.result({ game: "sudoku", result: result() });
	await tick();
	me = { id: "me2" };
	sent.length = 0;
	outcome = () => null;
	await Q.flush();
	check("another account signed in does not send the first one's results", sent.length === 0 && Q.queued().length === 1);
	me = { id: "me1" };
	await Q.flush();
	check("…they go when that account is back", sent.length === 1 && Q.queued().length === 0);

	// Offline at load: no profile yet, but still signed in.
	me = null;
	outcome = () => ({ message: "offline" });
	Q.result({ game: "sudoku", result: result() });
	await tick();
	check("signed in but the profile is not loaded (offline from the start): queued for the last account seen", Q.queued().length === 1 && Q.queued()[0].account === "me1");
	me = { id: "me1" };
	outcome = () => null;
	await Q.flush();
	check("…and sent once the profile loads", Q.queued().length === 0);

	// Signed out: nothing is kept.
	signedIn = false;
	me = null;
	Q.result({ game: "sudoku", result: result() });
	check("signed out, nothing is queued", Q.queued().length === 0);

	// Old entries expire; duplicates are not queued twice.
	signedIn = true;
	me = { id: "me1" };
	outcome = () => ({ message: "offline" });
	localStorage.setItem("neon.boardq", JSON.stringify([{ account: "me1", game: "sudoku", dailyDate: "2026-12-25", variant: "easy", board: { solved: true, ms: 9000, mistakes: 0 }, at: Date.now() - 4 * 86_400_000 }]));
	await Q.flush();
	localStorage.setItem("neon.boardq", JSON.stringify([{ account: "me1", game: "sudoku", dailyDate: "2026-12-30", variant: "easy", board: { solved: true, ms: 9000, mistakes: 0 }, at: Date.now() - 86_400_000 }]));
	const kept = (await Q.flush(), Q.queued().length === 1);
	localStorage.setItem("neon.boardq", JSON.stringify([{ account: "me1", game: "sudoku", dailyDate: "2026-12-25", variant: "easy", board: { solved: true, ms: 9000, mistakes: 0 }, at: Date.now() - 3 * 86_400_000 }]));
	await Q.flush();
	check("an entry older than two days is dropped, one from yesterday is kept", kept && Q.queued().length === 0);
	localStorage.setItem("neon.boardq", "not json");
	check("a damaged queue is an empty one", Q.queued().length === 0);
	for (let i = 0; i < 40; i++) {
		localStorage.setItem("neon.boardq", JSON.stringify(Array.from({ length: 35 }, (_, k) => ({ account: "other", game: "sudoku", dailyDate: "2026-12-31", variant: "", board: {}, at: k }))));
		break;
	}
	Q.result({ game: "sudoku", result: result() });
	check("the queue is bounded (30)", Q.queued().length <= 30, Q.queued().length);
}

// ------------------------------------------------------- who a row is (tags)

console.log("\nboards: the clash tag (lib/board-names.js, pure)");
{
	new Function(readFileSync(new URL("../lib/board-names.js", import.meta.url), "utf8"))();
	const { tags, norm } = NeonArcade.boardNames;
	const P = (id, name) => ({ id, name });
	check("unique names get no tag", tags([P("a1b2c3", "Ann"), P("d4e5f6", "Bo")]).size === 0);
	const t = tags([P("3f2aXyz", "Alex"), P("9c11Qrs", "Alex"), P("zzzz", "Bo")]);
	check("a clash tags both, the first 4 characters of the id uppercased; Bo stays clean", t.get("3f2aXyz") === "#3F2A" && t.get("9c11Qrs") === "#9C11" && t.size === 2, [...t]);
	check("names clash case-insensitively, trimmed, whitespace collapsed", tags([P("aaaa1", "  alex  b"), P("bbbb2", "ALEX B")]).size === 2);
	check("…and look-alikes clash (NFKC: fullwidth letters, ligatures)", tags([P("aaaa1", "Alex"), P("bbbb2", "Ａｌｅｘ")]).size === 2 && norm("ﬁsh") === "fish");
	check("a different name does not clash", tags([P("aaaa1", "Alex"), P("bbbb2", "Alexa")]).size === 0);
	const l = tags([P("3f2aAAA1", "Sam"), P("3f2aBBB2", "Sam"), P("3f2aBBB3", "Sam")]);
	check("ids sharing the prefix: the tag lengthens until the clashing ids differ", new Set(l.values()).size === 3 && [...l.values()].every((v) => v.length > 5), [...l]);
	check("the lengthening is only as long as needed, per name", tags([P("3f2aAAA1", "Sam"), P("3f2aBBB2", "Sam"), P("1111ZZZZ", "Bo"), P("2222YYYY", "Bo")]).get("1111ZZZZ") === "#1111", "");
	check("the same player twice (a row and 'you') is no clash", tags([P("aaaa1", "Alex"), P("aaaa1", "Alex")]).size === 0);
	check("non-alphanumeric id characters (base64url - and _) are left out of a tag", tags([P("-_ab12", "Al"), P("cd34ef", "Al")]).get("-_ab12") === "#AB12", "");
	const imp = tags([P("3f2a9", "Alex"), P("77bb1", "alex"), P("99cc", "Alex · #3F2A")]);
	check("impersonation: a name ending in a tag clashes with the real one, and is tagged itself", imp.get("3f2a9") === "#3F2A" && imp.get("77bb1") === "#77BB" && imp.get("99cc") === "#99CC", [...imp]);
	check("…\"Alex #77BB\" (no dot) and repeated suffixes too", tags([P("77bb1", "Alex"), P("99cc", "Alex #77BB"), P("aa11x", "Alex · #1a · #2b")]).size === 3);
	check("a lone tag-looking name is always tagged; a plain lone name is not", tags([P("99cc", "Alex · #3F2A")]).get("99cc") === "#99CC" && tags([P("99cc", "Alex")]).size === 0);
	const same = tags([P("b_a", "Zed"), P("b-a", "Zed"), P("b-c", "Zed")]);
	check("ids equal in letters and digits (a-b / a_b) still end distinct, by id order", new Set(same.values()).size === 3 && same.get("b-a") === "#BA" && same.get("b_a") === "#BA-2", [...same]);
	check("the tag depends on the id only, not on who else is on the board", tags([P("3f2aXyz", "Alex"), P("9c11Qrs", "Alex")]).get("3f2aXyz") === tags([P("3f2aXyz", "Alex"), P("9c11Qrs", "alex")]).get("3f2aXyz"));
}

console.log(failures ? `\n${failures} FAILED` : "\nall boards checks passed");
process.exit(failures ? 1 : 0);
