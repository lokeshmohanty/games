// lib/solo-boards.js — sending a solo daily's result to the public boards
// (Lokesh, 2026-12-31; docs/accounts.md "Solo boards", worker/api/boards.js).
//
// A game that was played alone on a daily puts the player's own numbers in
// its result: `facts.dailyDate` and `facts.board` (solved/cleared, ms and the
// game's count of mistakes, guesses, slips, hits or shuffles). For a
// signed-in player that is queued here and sent to POST /api/boards/submit;
// signed out, nothing is kept or sent (a board is for accounts).
//
// The queue lives in localStorage ("neon.boardq"), so a result played
// offline, or while the server was busy, goes when the page can reach it
// again: on `online`, after the next sign-in load, and on a backoff timer
// (30 s, 2 min, 10 min, 30 min). An entry the server refuses as impossible
// (400 or 422) is dropped, anything else kept — no network, 5xx, 429, 401, and a
// 404 from a Worker not deployed yet; an entry older than two days is dropped
// (the server only takes a daily within a day of its own UTC date, so an
// offline daily must be sent within a day of being played). The server
// keeps only a player's first attempt of a day, so a retry that arrives twice
// is harmless.
//
//   NeonArcade.soloBoards.result({ game, result })  queue (if it is a solo daily) and send
//                                                   (the account: the signed-in one, or the last this page saw
//                                                   while the profile cannot be fetched)
//   NeonArcade.soloBoards.entryOf(game, result)     the entry a result makes, or null
//   NeonArcade.soloBoards.flush()                   send what is queued → Promise
//   NeonArcade.soloBoards.queued()                  the queue (a copy)
//   NeonArcade.soloBoards.url(game, date)           the address of a game's daily board page

window.NeonArcade = window.NeonArcade || {};

(() => {
	const KEY = "neon.boardq";
	const MAX = 30;
	// The server takes a daily only within a day of its own UTC date, and the
// date is the player's local one: what is still deliverable two days after it
// was played never is. So an offline daily must be sent within a day.
const KEEP_MS = 2 * 86_400_000;
	const BACKOFF = [30_000, 120_000, 600_000, 1_800_000];
	const FIELDS = ["solved", "cleared", "ms", "mistakes", "guesses", "slips", "hits", "shuffled"];
	const DATE = /^\d{4}-\d{2}-\d{2}$/;
	const A = () => NeonArcade.account;

	const load = () => {
		try {
			const q = JSON.parse(localStorage.getItem(KEY) ?? "[]");
			return Array.isArray(q) ? q.filter((e) => e && typeof e === "object") : [];
		} catch {
			return [];
		}
	};
	const save = (q) => {
		try {
			if (q.length) localStorage.setItem(KEY, JSON.stringify(q.slice(-MAX)));
			else localStorage.removeItem(KEY);
		} catch {}
	};

	/**
	 * What a result sends, or null: one seat, no bot, a dated daily, a board.
	 * `variant` is the level, size or layout the daily was played on (each is
	 * its own puzzle, so its own board).
	 */
	function entryOf(game, result) {
		const f = result?.facts;
		const b = f?.board;
		if (!b || typeof b !== "object" || Array.isArray(b) || typeof f.dailyDate !== "string" || !DATE.test(f.dailyDate)) return null;
		const ids = Array.isArray(result.ranking) ? result.ranking.flat() : [];
		if (ids.length !== 1 || ids.some((id) => NeonArcade.isBotId?.(id) ?? String(id).startsWith("bot_"))) return null;
		const board = {};
		for (const k of FIELDS) if (typeof b[k] === "boolean" || Number.isFinite(b[k])) board[k] = b[k];
		const v = f.level ?? f.size ?? f.layout;
		return { game: String(game), dailyDate: f.dailyDate, variant: v == null ? "" : String(v), board };
	}

	// Who is signed in, even while the profile cannot be fetched (offline at
	// load): the last account this page saw, if there is still a sign-in.
	const WHO = "neon.boardq.me";
	const who = () => {
		const id = A()?.me?.id;
		try {
			if (id) localStorage.setItem(WHO, id);
			return id ?? (A()?.signedIn?.() ? localStorage.getItem(WHO) : null);
		} catch {
			return id ?? null;
		}
	};

	const same = (a, b) => a.account === b.account && a.game === b.game && a.dailyDate === b.dailyDate && a.variant === b.variant && a.at === b.at;

	let flushing = null;
	let timer = null;
	let step = 0;

	function later() {
		clearTimeout(timer);
		timer = setTimeout(() => flush(), BACKOFF[Math.min(step, BACKOFF.length - 1)]);
		step++;
	}

	/** Send what is queued for the signed-in account, oldest first; stops at the first one that could not be answered. */
	function flush() {
		if (flushing) return flushing;
		const me = A()?.me;
		if (!me || !load().length) return Promise.resolve();
		flushing = (async () => {
			let stuck = false;
			for (const e of load()) {
				if (Date.now() - e.at > KEEP_MS) {
					save(load().filter((x) => !same(x, e)));
					continue;
				}
				if (e.account !== me.id) continue;
				try {
					await A().api("/api/boards/submit", { method: "POST", body: { game: e.game, dailyDate: e.dailyDate, variant: e.variant, board: e.board, at: e.at } });
				} catch (err) {
					const s = err.status;
					// The server said it cannot be (400/422: an unknown game, an impossible value):
					// forget it. Anything else — 404 before the Worker is deployed, 403/405/408/410/413
					// from a gateway, 5xx, 429, 401, no network — is kept, bounded by the backoff and
					// the expiry above.
					if (s === 400 || s === 422) {
						console.info(`solo board: not accepted: ${err.message}`);
						save(load().filter((x) => !same(x, e)));
						continue;
					}
					stuck = true;
					break;
				}
				save(load().filter((x) => !same(x, e)));
			}
			if (stuck) later();
			else step = 0;
		})().finally(() => {
			flushing = null;
		});
		return flushing;
	}

	/** lib/account.js hands every result of this device here. */
	function result({ game, result: r }) {
		const account = who();
		if (!account) return;
		const e = entryOf(game, r);
		if (!e) return;
		const q = load();
		const entry = { ...e, account, at: Date.now() };
		if (!q.some((x) => same(x, entry))) q.push(entry);
		save(q);
		flush();
	}

	const url = (game, date) => `./?${new URLSearchParams({ page: "leaderboards", tab: "daily", game: String(game).replace(/^[^/]+\//, ""), ...(date ? { date } : {}) })}`;

	NeonArcade.soloBoards = { result, entryOf, flush, queued: () => load(), url };
	if (typeof addEventListener === "function") {
		addEventListener("online", () => flush());
		// The account loaded or changed (signed in): what waited can go.
		addEventListener("DOMContentLoaded", () => NeonArcade.account?.onChange?.(() => (who(), flush())));
	}
})();
