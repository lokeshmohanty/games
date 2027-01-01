// worker/api/boards.js — the public boards of single-player games (Lokesh,
// 2026-12-31; docs/accounts.md "Solo boards"). The one exception to "No
// boards" (2026-11-25): a solo puzzle with a daily challenge has a daily
// board and an all-time best board, readable by anyone.
//
//   GET  /api/boards                      { games: [{ id, score, unit, variants }] }
//   GET  /api/boards/<game>/daily?date=YYYY-MM-DD&variant=&limit=
//   GET  /api/boards/<game>/best?variant=&limit=
//                                         { game, kind, date?, variant, variants,
//                                           rows: [{ rank, id, name, avatar, solved, score, ms, you? }],
//                                           total, you: row | null, listed }
//                                         Public; a signed-in reader also gets `you`
//                                         (their row and rank even past the top
//                                         `limit`) and `listed` (false: they are
//                                         opted out, so no row).
//   POST /api/boards/submit               signed in. { game, dailyDate, variant?,
//                                         board: { solved|cleared, ms, <count> }, at? }
//                                         → { daily, best, listed }: whether this run
//                                         became the player's daily row / all-time best.
//   POST /api/admin/boards/hide           the owner: { game, account, variant?, day?,
//                                         hidden? } — day a date hides that daily
//                                         entry, no day the all-time one. Needs
//                                         `Authorization: Bearer <BOARDS_ADMIN_KEY>`;
//                                         404 while the secret is not set.
//
// Ranking: solved first, then the score (fewer mistakes / guesses / slips /
// hits / shuffles), then the time. Only a player's FIRST attempt of a
// daily counts (the earliest `at` wins, so a queue flushed out of order
// still keeps the first); the all-time board holds each player's best
// solved run.
//
// Trust (memory casual-not-competitive: UX >>> anti-cheat): the device's word
// is taken. Refused are only impossible values — an unknown game, a count
// out of range, a time under MIN_MS or over a day, a dailyDate not within one
// day of the server's UTC date — and a player writing faster than RATE_MAX
// a RATE_MS. Listed: every signed-in player, unless they opted out
// (accounts.hide_boards; a private profile, hide_public, too) or the owner
// hid the entry.

import { HttpError, body, now, requestNow, same } from "./http.js";
import { sessionOf } from "./auth.js";

/** The games with a board: the id as the catalog writes it (bare), what is counted, and the field that says it was solved. */
export const GAMES = {
	sudoku: { count: "mistakes", unit: ["mistake", "mistakes"], solved: "solved", max: 999, variants: ["easy", "medium", "hard", "expert"] },
	"five-letters": { count: "guesses", unit: ["guess", "guesses"], solved: "solved", max: 6, min: 1, variants: [] },
	"pixel-logic": { count: "slips", unit: ["slip", "slips"], solved: "solved", max: 999, variants: ["5", "10", "15"] },
	"tile-trail": { count: "shuffled", unit: ["shuffle", "shuffles"], solved: "cleared", max: 99, variants: ["pond", "lantern", "hills"] },
	defuse: { count: "hits", unit: ["hit", "hits"], solved: "cleared", max: 999, variants: ["small", "medium", "large"] },
};
export const MIN_MS = 3000;
export const MAX_MS = 24 * 3_600_000;
export const RATE_MS = 10 * 60_000;
export const RATE_MAX = 40;
const DAY = 86_400_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const VARIANT = /^[a-z0-9-]{1,16}$/;
const LIMIT = 20;
const LIMIT_MAX = 50;
const NO_TIME = 1e15; // sorts an unsolved run with no time last among its score

const all = async (stmt) => (await stmt.all()).results ?? [];
const utcDay = (t) => new Date(t).toISOString().slice(0, 10);
const dayNumber = (s) => Date.parse(`${s}T00:00:00Z`) / DAY;

/** The id of a board game: bare, or `lokeshmohanty/<id>` (the registry's); anything else is unknown. */
export function gameOf(id) {
	const bare = typeof id === "string" ? id.replace(/^lokeshmohanty\//, "") : "";
	return Object.hasOwn(GAMES, bare) ? bare : null;
}

/** A date no more than `slack` days from `t`'s UTC date, and a real one. */
export function dateOk(s, t, slack = 1) {
	if (typeof s !== "string" || !DATE.test(s) || utcDay(Date.parse(`${s}T00:00:00Z`)) !== s) return false;
	return Math.abs(dayNumber(s) - dayNumber(utcDay(t))) <= slack;
}

/**
 * A submission, checked and cleaned: `{ game, day, variant, solved, score, ms, at }`,
 * or throws a 400 naming what is impossible.
 */
export function check(b, t) {
	const game = gameOf(b?.game);
	if (!game) throw new HttpError(400, "no board for that game");
	const g = GAMES[game];
	if (!dateOk(b.dailyDate, t, 1)) throw new HttpError(400, "dailyDate is a date within a day of today");
	const variant = b.variant === undefined || b.variant === null ? "" : String(b.variant);
	// A game with levels takes only its own (no "" and no made-up names); one without takes none.
	if (g.variants.length ? !g.variants.includes(variant) : variant !== "") throw new HttpError(400, g.variants.length ? `variant is one of ${g.variants.join(", ")}` : "that game has no variants");
	const r = b.board;
	if (!r || typeof r !== "object" || Array.isArray(r)) throw new HttpError(400, "board is the result's facts.board");
	const solved = r[g.solved];
	if (typeof solved !== "boolean") throw new HttpError(400, `board.${g.solved} is true or false`);
	// A count the page never got (Sudoku's marks report from the player's phone can miss) is the
	// least there can be: the device's word is taken, and a lost run is worse than a generous one.
	const score = r[g.count] === undefined ? g.min ?? 0 : r[g.count];
	if (!Number.isInteger(score) || score < 0 || score > g.max) throw new HttpError(400, `board.${g.count} is a count from 0 to ${g.max}`);
	if (solved && score < (g.min ?? 0)) throw new HttpError(400, `board.${g.count} is at least ${g.min}`);
	let ms = r.ms ?? null;
	if (ms !== null && !(Number.isInteger(ms) && ms >= 0 && ms <= MAX_MS)) throw new HttpError(400, "board.ms is a time in ms, at most a day");
	if (solved && (ms === null || ms < MIN_MS)) throw new HttpError(400, `a solved run takes at least ${MIN_MS / 1000} s`);
	let at = b.at === undefined ? t : b.at;
	if (!Number.isFinite(at)) throw new HttpError(400, "at is a time in ms");
	at = Math.round(Math.min(Math.max(at, t - 3 * DAY), t + 60_000));
	return { game, day: b.dailyDate, variant, solved, score, ms, at };
}

/** `a` is a better run than `b`: solved first, then score, then time. */
export const better = (a, b) => a.solved !== b.solved ? a.solved : a.score !== b.score ? a.score < b.score : (a.ms ?? NO_TIME) < (b.ms ?? NO_TIME);

/** The player's writes in this window; throws 429 past RATE_MAX. Old windows' counters go with it. */
async function charge(env, account, t) {
	const max = Number(env.BOARD_RATE_MAX) || RATE_MAX;
	const win = Math.floor(t / RATE_MS);
	const k = `boards:rl:${account}:${win}`;
	const n = (await env.DB.prepare("INSERT INTO kv (k, v) VALUES (?, '1') ON CONFLICT (k) DO UPDATE SET v = CAST(v AS INTEGER) + 1 RETURNING v").bind(k).first()).v;
	if (Number(n) === 1) await env.DB.prepare("DELETE FROM kv WHERE k LIKE ? AND k != ?").bind(`boards:rl:${account}:%`, k).run();
	if (Number(n) > max) throw new HttpError(429, "too many results from this player; wait a few minutes");
}

const isListed = (a) => !a.hide_boards && !a.hide_public;

export async function submit(env, me, request) {
	const t = requestNow(env, request);
	const s = check((await body(request, 2048)) ?? {}, t);
	await charge(env, me.id, t);
	const out = { daily: false, best: false, listed: isListed(me) };
	const ms = s.ms;
	// The first attempt: the earliest `at` for the day, decided in one statement (two writers cannot
	// both win). The same run sent twice (a retry) changes nothing.
	const put = await env.DB.prepare(
		`INSERT INTO solo_daily (account, game, day, variant, solved, score, ms, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT (account, game, day, variant) DO UPDATE SET solved = excluded.solved, score = excluded.score, ms = excluded.ms, at = excluded.at
		 WHERE excluded.at < solo_daily.at`,
	).bind(me.id, s.game, s.day, s.variant, s.solved ? 1 : 0, s.score, ms, s.at).run();
	out.daily = (put.meta?.changes ?? 0) > 0;
	if (s.solved) {
		const best = await env.DB.prepare("SELECT score, ms FROM solo_best WHERE account = ? AND game = ? AND variant = ?").bind(me.id, s.game, s.variant).first();
		if (!best || better({ solved: true, score: s.score, ms }, { solved: true, score: best.score, ms: best.ms })) {
			await env.DB.prepare(
				`INSERT INTO solo_best (account, game, variant, score, ms, day, at) VALUES (?, ?, ?, ?, ?, ?, ?)
				 ON CONFLICT (account, game, variant) DO UPDATE SET score = excluded.score, ms = excluded.ms, day = excluded.day, at = excluded.at`,
			).bind(me.id, s.game, s.variant, s.score, ms, s.day, s.at).run();
			out.best = true;
		}
	}
	return out;
}

export const catalog = () => ({
	games: Object.entries(GAMES).map(([id, g]) => ({ id, score: g.count, unit: g.unit, variants: g.variants })),
});

/** The columns every board query ranks by, over `solo_daily` or `solo_best`. */
// (A bare "1 DESC" would be column 1, not a constant.)
const SOLVED = { daily: "s.solved", best: "(s.ms IS NOT NULL)" };
const order = (kind) => `${SOLVED[kind]} DESC, s.score, COALESCE(s.ms, ${NO_TIME}), s.at, s.account`;
const before = (kind) => `(1 - ${SOLVED[kind]}, s.score, COALESCE(s.ms, ${NO_TIME}), s.at, s.account) < (?, ?, ?, ?, ?)`;

/**
 * One board. `viewer`: the signed-in reader, whose row is returned too (with
 * its rank) when it is past the top `limit`.
 */
export async function board(env, game, kind, { date = null, variant = "", limit = LIMIT, viewer = null } = {}) {
	const g = GAMES[game];
	const table = kind === "daily" ? "solo_daily" : "solo_best";
	const scope = `FROM ${table} s JOIN accounts a ON a.id = s.account WHERE s.game = ? ${kind === "daily" ? "AND s.day = ?" : ""} AND s.hidden = 0 AND a.hide_boards = 0 AND a.hide_public = 0`;
	const scopeArgs = kind === "daily" ? [game, date] : [game];
	const from = `${scope} AND s.variant = ?`;
	const args = [...scopeArgs, variant];
	const cols = `s.account AS id, a.name, a.avatar, ${SOLVED[kind]} AS solved, s.score, s.ms, s.at`;
	const rows = await all(env.DB.prepare(`SELECT ${cols} ${from} ORDER BY ${order(kind)} LIMIT ?`).bind(...args, limit));
	const total = (await env.DB.prepare(`SELECT COUNT(*) AS n ${from}`).bind(...args).first()).n;
	const shape = (r, rank) => ({ rank, id: r.id, name: r.name, avatar: r.avatar ?? null, solved: !!r.solved, score: r.score, ms: r.ms ?? null });
	const out = rows.map((r, i) => shape(r, i + 1));
	// Variants that have a board in this scope, in the game's own order.
	const seen = new Set((await all(env.DB.prepare(`SELECT DISTINCT s.variant AS v ${scope}`).bind(...scopeArgs))).map((r) => r.v));
	const variants = g.variants.filter((v) => seen.has(v));
	let you = null;
	let listed = null;
	if (viewer) {
		listed = isListed(viewer);
		const mine = out.find((r) => r.id === viewer.id);
		if (mine) you = mine;
		else if (listed) {
			const r = (await all(env.DB.prepare(`SELECT ${cols} ${from} AND s.account = ?`).bind(...args, viewer.id)))[0];
			if (r) {
				const ahead = (await env.DB.prepare(`SELECT COUNT(*) AS n ${from} AND ${before(kind)}`).bind(...args, 1 - r.solved, r.score, r.ms ?? NO_TIME, r.at, r.id).first()).n;
				you = shape(r, ahead + 1);
			}
		}
	}
	return { game, kind, ...(kind === "daily" ? { date } : {}), variant, variants, rows: out, total, you, listed };
}

/** The public reads. `seg` is the path after /api/boards. */
export async function read(env, request, seg) {
	if (!seg.length) return { body: catalog(), viewer: false };
	const [id, kind] = seg;
	const game = gameOf(id);
	if (!game || seg.length !== 2 || (kind !== "daily" && kind !== "best")) throw new HttpError(404, "no such board");
	const q = new URL(request.url).searchParams;
	const t = now();
	let date = null;
	if (kind === "daily") {
		date = q.get("date");
		// Today and the past week: a day's board is browsed, never searched.
		if (!dateOk(date ?? "", t, 8)) throw new HttpError(400, "date is a day within the last week (YYYY-MM-DD)");
	}
	const g = GAMES[game];
	// No variant asked for: the game's first level (or none, for a game without).
	const variant = q.get("variant") ?? g.variants[0] ?? "";
	if (g.variants.length ? !g.variants.includes(variant) : variant !== "") throw new HttpError(400, g.variants.length ? `variant is one of ${g.variants.join(", ")}` : "that game has no variants");
	const limit = Math.min(Math.max(Number.parseInt(q.get("limit") ?? "", 10) || LIMIT, 1), LIMIT_MAX);
	const viewer = request.headers.has("Authorization") ? await sessionOf(env, request) : null;
	return { body: await board(env, game, kind, { date, variant, limit, viewer }, t), viewer: !!viewer };
}

/** The owner hides (or shows again) one entry. Guarded by a secret of the Worker's, not an account. */
export async function hide(env, request) {
	const key = env.BOARDS_ADMIN_KEY;
	if (!key) throw new HttpError(404, "not found");
	const auth = request.headers.get("Authorization") ?? "";
	if (!same(auth.startsWith("Bearer ") ? auth.slice(7).trim() : "", key)) throw new HttpError(401, "not the owner");
	const b = (await body(request, 2048)) ?? {};
	if (typeof b !== "object" || Array.isArray(b)) throw new HttpError(400, "the body is an object");
	const game = gameOf(b.game);
	if (!game) throw new HttpError(400, "no board for that game");
	if (typeof b.account !== "string" || !b.account) throw new HttpError(400, "account is a player's id");
	const variant = b.variant ? String(b.variant) : "";
	const hidden = b.hidden === false ? 0 : 1;
	const res = b.day
		? await env.DB.prepare("UPDATE solo_daily SET hidden = ? WHERE account = ? AND game = ? AND variant = ? AND day = ?").bind(hidden, b.account, game, variant, String(b.day)).run()
		: await env.DB.prepare("UPDATE solo_best SET hidden = ? WHERE account = ? AND game = ? AND variant = ?").bind(hidden, b.account, game, variant).run();
	return { changed: res.meta?.changes ?? 0, hidden: !!hidden };
}

/** Everything of ours, for the export. */
export async function exportBoards(env, account) {
	return {
		daily: await all(env.DB.prepare("SELECT game, day, variant, solved, score, ms, at FROM solo_daily WHERE account = ? ORDER BY day DESC, game").bind(account)),
		best: await all(env.DB.prepare("SELECT game, variant, score, ms, day, at FROM solo_best WHERE account = ? ORDER BY game, variant").bind(account)),
	};
}
