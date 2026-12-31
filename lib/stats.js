// lib/stats.js — what this device remembers about your games: results,
// favourites, and what you played last.
//
// Everything here is on the device (localStorage), needs no account and works
// offline. Signing in (lib/account.js) syncs favourites and reports results to
// the server for head-to-head; this file is the part that never needs a network.
//
// A result comes from a game's `result` message (sdk/v2/runtime.js →
// lib/sdk-host.js → party.js; docs/platform.md, "Results"), in one shape for
// every game:
//
//   { kind: "duel" | "ffa" | "teams" | "coop" | "local",
//     ranking: [[id, …], [id, …], …],   // places: ranking[0] won; a slot
//                                       // holding several is a tie / a team
//     match?: number,                   // which match of this run (a rematch
//                                       // counts up), so identical ends count
//     scores?: { id: number },          // optional, e.g. coop survival time
//     solved?: boolean,                 // optional, for coop / solo: solved or failed
//     reason?: string }                 // optional, e.g. "left"
//
// A game reports on every peer (each one saw the end); `record` keeps one per
// run (party `run` id, net.js setGame), match and ranking, so a repeated report
// is not counted twice.
//
// Achievements and records (lib/records.js) are counted from the same call:
// `record` hands every result it counted on, with this game's record after
// it, so the two can never disagree about whether a result counted.
//
// Two kinds of streak (Lokesh, 2026-12-31): a competitive game keeps
// won / lost / drawn and a win streak; a solo puzzle or co-op game keeps
// solved / failed and a "solved in a row" streak. Both keep a day streak
// (consecutive local days with a counted result), per game and across games
// (neon.daily). A streak that read from before yesterday is 0 on read (`days`,
// `dayStreak`, `daily`), not only on the next write.
//
// Leaving a live match is a loss (competitive) or a fail (solo / co-op): the
// match is marked live in localStorage (neon.pending, `matchLive`) and cleared
// by its result (`record`); leaving it any other way (`abandonLive`), or a
// page that died with the marker left (`sweepPending`, `matchLive` of another
// run), is counted as an abandon here and never reported to the server.
//
// Keys: neon.stats {[gameId]: Rec}, neon.favs [id], neon.recent [gameId]
// (newest first, at most 10), neon.daily {cur,best,last}, neon.pending. Pure functions are exported for the Node tests.
//
// Favourites hold more than games (2026-11-15): a game keeps its plain id, a
// contributor is "contributor:<login>" and a collection (one registered games
// repo) "collection:<owner>/<repo>" — favId builds them. One list, so the
// account keeps all three in step the same way (lib/account.js). An External
// Game (src/external.json) is "ext:<id>" (2026-12-11), so it can never be
// taken for a game of the same id.
//
// Shortcuts (2026-12-11; docs/accounts.md "Shortcuts"): the player's own
// links to games on other sites, neon.shortcuts [{ name, url }], each opened
// in a new tab from My Games. http: and https: only, at most SHORTCUTS_MAX,
// one per address; `shortcut` checks what was typed. Private: synced to the
// account (lib/account.js) like the favourites, never shown to anyone else.

window.NeonArcade = window.NeonArcade || {};

(() => {
	const KEYS = { stats: "neon.stats", favs: "neon.favs", recent: "neon.recent", seen: "neon.seen", shortcuts: "neon.shortcuts", daily: "neon.daily", pending: "neon.pending" };
	const RECENT_MAX = 10;
	const SEEN_MAX = 50;

	const load = (key, fallback) => {
		try {
			const v = JSON.parse(globalThis.localStorage?.getItem(key) ?? "null");
			return v ?? fallback;
		} catch {
			return fallback;
		}
	};
	const save = (key, value) => {
		try {
			globalThis.localStorage?.setItem(key, JSON.stringify(value));
		} catch {
			// Private mode or full: the session still has it in memory.
		}
	};

	// byBots: { [bot opponents]: [played, won] } for matches with no other
	// person (the records panel's win rate per bot count); ms: time played,
	// where the result says how long it took (lib/sdk-managed.js times a
	// managed game's matches).
	// solved, failed, solveStreak, bestSolve: a solo or co-op game's results; abandoned: matches left
	// while live (counted in lost or failed too); dayStreak, bestDays, lastDay: consecutive local days played.
	const empty = () => ({
		played: 0, won: 0, lost: 0, drawn: 0, vsBots: 0, vsPeople: 0, streak: 0, best: 0, bestScore: null, last: 0, byBots: {}, ms: 0,
		solved: 0, failed: 0, solveStreak: 0, bestSolve: 0, abandoned: 0, dayStreak: 0, bestDays: 0, lastDay: 0,
	});
	const BY_BOTS_MAX = 15;

	/** Is this a well-formed result? (A game's report crosses the frame.) */
	function valid(r) {
		return (
			!!r &&
			["duel", "ffa", "teams", "coop", "local"].includes(r.kind) &&
			Array.isArray(r.ranking) &&
			r.ranking.length > 0 &&
			r.ranking.every((slot) => Array.isArray(slot) && slot.every((id) => typeof id === "string"))
		);
	}

	const defaultBot = (id) => String(id).startsWith("bot_");
	/** A local calendar day as a number (lib/achievements.js dayOf, which this script cannot import). */
	const dayOf = (t) => {
		const d = new Date(t);
		return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000);
	};
	/** A run of days as it reads on `now`: 0 once `last` is before yesterday. Pure. */
	const runNow = (cur, last, now = Date.now()) => (Number.isInteger(last) && last >= dayOf(now) - 1 ? cur | 0 : 0);
	/** { cur, best, last } after a counted day `day`. Pure. */
	function nextRun(cur, best, last, day) {
		if (last === day) return { cur: cur | 0, best: best | 0, last };
		const c = last === day - 1 ? (cur | 0) + 1 : 1;
		return { cur: c, best: Math.max(best | 0, c), last: day };
	}

	/**
	 * How the result went for `me`: "won" | "lost" | "drawn" (competitive),
	 * "solved" | "failed" | "played" (coop, or `me` alone with bots and a
	 * `solved` in the result; "played" when it carries none; local), or null
	 * when `me` was not in it (a spectator).
	 */
	function outcome(r, me, isBot = defaultBot) {
		if (r.kind === "local") return "played";
		const place = r.ranking.findIndex((slot) => slot.includes(me));
		if (place < 0) return null;
		const said = typeof r.solved === "boolean" ? (r.solved ? "solved" : "failed") : "played";
		if (r.kind === "coop") return said;
		if (typeof r.solved === "boolean") {
			// A puzzle played alone (against nobody, or only bot seats): solved or not.
			const others = r.ranking.flat().filter((id) => id !== me);
			const here = (id) => !!r.names && Object.prototype.hasOwnProperty.call(r.names, id);
			if (others.every((id) => isBot(id) && !here(id))) return said;
		}
		// One slot holding everyone: nobody beat anybody.
		if (r.ranking.length === 1) return r.ranking[0].length > 1 ? "drawn" : "won";
		return place === 0 ? "won" : "lost";
	}
	const competitive = (how) => how === "won" || how === "lost" || how === "drawn";

	/** A new stats object with `r` applied for `me`. Pure. */
	function apply(stats, gameId, r, me, isBot, now = Date.now(), ms = r.ms) {
		const how = outcome(r, me, isBot);
		if (!how) return stats;
		const rec = { ...empty(), ...(stats[gameId] ?? {}) };
		const others = r.ranking.flat().filter((id) => id !== me);
		rec.played++;
		// People on this phone are bot seats too, named in the result (`names`): people here, not bots
		// (lib/achievements.js contextOf says the same).
		const here = (id) => !!r.names && Object.prototype.hasOwnProperty.call(r.names, id);
		if (others.length && others.every(isBot) && !others.some(here)) {
			rec.vsBots++;
			if (others.length <= BY_BOTS_MAX && competitive(how)) {
				const [p = 0, w = 0] = rec.byBots?.[others.length] ?? [];
				rec.byBots = { ...(rec.byBots ?? {}), [others.length]: [p + 1, w + (how === "won" ? 1 : 0)] };
			}
		} else if (others.some((id) => !isBot(id) || here(id))) rec.vsPeople++;
		if (typeof ms === "number" && Number.isFinite(ms) && ms > 0) rec.ms = (rec.ms ?? 0) + Math.round(ms);
		if (how === "won") {
			rec.won++;
			rec.streak++;
			rec.best = Math.max(rec.best, rec.streak);
		} else if (how === "lost") {
			rec.lost++;
			rec.streak = 0;
		} else if (how === "drawn") {
			rec.drawn++;
			rec.streak = 0;
		} else if (how === "solved") {
			rec.solved++;
			rec.solveStreak++;
			rec.bestSolve = Math.max(rec.bestSolve, rec.solveStreak);
		} else if (how === "failed") {
			rec.failed++;
			rec.solveStreak = 0;
		}
		countDay(rec, now);
		const score = r.scores?.[me];
		if (typeof score === "number" && Number.isFinite(score)) rec.bestScore = Math.max(rec.bestScore ?? -Infinity, score);
		rec.last = now;
		return { ...stats, [gameId]: rec };
	}

	/** `rec`'s day streak after a counted result at `now` (mutates the copy `apply` made). */
	function countDay(rec, now) {
		const d = nextRun(rec.dayStreak, rec.bestDays, rec.lastDay, dayOf(now));
		rec.dayStreak = d.cur;
		rec.bestDays = d.best;
		rec.lastDay = d.last;
	}

	/**
	 * A new stats object with a live match left, for a game whose match was
	 * `solo` (no competition: solved / failed) or not (lost). Pure. It plays
	 * and loses (or fails) and ends that streak; never a win or a solve.
	 */
	function applyAbandon(stats, gameId, solo, now = Date.now()) {
		const rec = { ...empty(), ...(stats[gameId] ?? {}) };
		rec.played++;
		rec.abandoned++;
		if (solo) {
			rec.failed++;
			rec.solveStreak = 0;
		} else {
			rec.lost++;
			rec.streak = 0;
		}
		countDay(rec, now);
		rec.last = now;
		return { ...stats, [gameId]: rec };
	}

	/** Recently played, newest first, without duplicates. Pure. */
	const touch = (recent, gameId) => [gameId, ...recent.filter((id) => id !== gameId)].slice(0, RECENT_MAX);

	/** Favourites with `gameId` toggled. Pure. */
	const toggle = (favs, gameId) => (favs.includes(gameId) ? favs.filter((id) => id !== gameId) : [...favs, gameId]);

	/** Merge two favourite lists (this device's and an account's). Pure. */
	const mergeFavs = (a, b) => [...new Set([...(a ?? []), ...(b ?? [])])];

	/** The favourite id of a contributor or a collection ("owner/repo"). Pure. */
	const favId = {
		contributor: (login) => `contributor:${login}`,
		collection: (repo) => `collection:${repo}`,
		external: (id) => `ext:${id}`,
	};
	/** Is this favourite a game's (not a contributor's, a collection's or an External Game's)? Pure. */
	const isGameFav = (id) => !/^(contributor|collection|ext):/.test(id);

	// ------------------------------------------------------------ shortcuts

	const SHORTCUTS_MAX = 24;
	const SHORTCUT_NAME_MAX = 40;
	const SHORTCUT_URL_MAX = 2000;
	/**
	 * A shortcut from what was typed: { name, url } or { error }. Pure. The
	 * address is trimmed and given https:// when it names no scheme
	 * ("florr.io"); only http: and https: are kept (never javascript:, data:,
	 * file: …). No name: the site's host.
	 */
	function shortcut(name, url) {
		let u = String(url ?? "").trim();
		if (!u) return { error: "Type the game's web address." };
		// No scheme, or a host and port ("localhost:8080"): https://.
		if (!/^[a-z][a-z0-9+.-]*:/i.test(u) || /^[^/:]+:\d+(?:[/?#]|$)/.test(u)) u = `https://${u}`;
		let p;
		try {
			p = new URL(u);
		} catch {
			return { error: "That is not a web address." };
		}
		if (p.protocol !== "http:" && p.protocol !== "https:") return { error: "Only web addresses (http:// or https://) can be shortcuts." };
		if (!p.hostname) return { error: "That is not a web address." };
		if (p.href.length > SHORTCUT_URL_MAX) return { error: "That address is too long." };
		const n = String(name ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim() || p.hostname.replace(/^www\./, "");
		return { name: [...n].slice(0, SHORTCUT_NAME_MAX).join(""), url: p.href };
	}
	/** A list made safe: each one checked, one per address, at most SHORTCUTS_MAX. Pure. */
	function cleanShortcuts(list) {
		const out = [];
		const seen = new Set();
		for (const x of Array.isArray(list) ? list : []) {
			const s = x && typeof x === "object" ? shortcut(x.name, x.url) : { error: true };
			if (s.error || seen.has(s.url) || out.length >= SHORTCUTS_MAX) continue;
			seen.add(s.url);
			out.push(s);
		}
		return out;
	}
	/** This device's and the account's: this device's first, then the others it lacks. Pure. */
	const mergeShortcuts = (a, b) => cleanShortcuts([...(a ?? []), ...(b ?? [])]);

	// How long a match took, when the result does not say (`ms`: a managed
	// game's comes from the host's clock, lib/sdk-managed.js): from the game's
	// mount on this page, or its last result, to this one. At most an hour and
	// a half, so a tab left open between games does not count as play.
	const began = new Map(); // gameId -> when its current match began here
	const GUESS_MAX_MS = 90 * 60_000;
	const tookOf = (gameId, r, now) => {
		if (typeof r.ms === "number" && Number.isFinite(r.ms) && r.ms >= 0) return r.ms;
		const t = began.get(gameId);
		return t != null && now - t <= GUESS_MAX_MS ? now - t : null;
	};

	/** The days-in-a-row across every game, after a counted result at `now`. */
	function countDaily(now) {
		const d = load(KEYS.daily, {});
		save(KEYS.daily, nextRun(d.cur, d.best, d.last, dayOf(now)));
	}

	// ------------------------------------------------------- leaving a live match
	//
	// neon.pending: { gameId, run, match, solo, kind, me, at } while a match is
	// live on this page: written when it begins (`matchLive`), cleared by its
	// result (`record` → endPending). `at` is renewed every PENDING_BEAT_MS while
	// the page lives, so one older than PENDING_STALE_MS is a page that died.
	const PENDING_BEAT_MS = 30_000;
	const PENDING_STALE_MS = 10 * 60_000;
	let beat = null;
	const pending = () => {
		const p = load(KEYS.pending, null);
		return p && typeof p === "object" && typeof p.gameId === "string" ? p : null;
	};
	const stopBeat = () => {
		clearInterval(beat);
		beat = null;
	};
	function endPending(gameId, run) {
		const p = pending();
		if (!p || p.gameId !== gameId || p.run !== (run ?? "")) return;
		globalThis.localStorage?.removeItem(KEYS.pending);
		stopBeat();
	}
	/** Count the marker `p` as a left match, once (the `seen` key), without telling the server. */
	function abandon(p) {
		globalThis.localStorage?.removeItem(KEYS.pending);
		stopBeat();
		const seen = load(KEYS.seen, []);
		const key = `abandon|${p.gameId}|${p.run}|${p.match ?? ""}`;
		if (seen.includes(key)) return null;
		save(KEYS.seen, [key, ...seen].slice(0, SEEN_MAX));
		const now = Date.now();
		const next = applyAbandon(load(KEYS.stats, {}), p.gameId, !!p.solo, now);
		save(KEYS.stats, next);
		countDaily(now);
		changed("stats");
		const how = p.solo ? "failed" : "lost";
		try {
			// Through the same path as a result (lib/records.js), so win streaks and
			// the platform's counts agree; the result carries no facts, so nothing
			// a win or a solve unlocks can fire.
			const me = p.me || "me";
			const r = { kind: p.solo ? "coop" : p.kind || "duel", ranking: p.solo ? [[me]] : [["opponent"], [me]], solved: p.solo ? false : undefined, reason: "abandoned" };
			NeonArcade.records?.count(p.gameId, r, { me, isBot: defaultBot, how, ms: null, rec: next[p.gameId] });
		} catch (err) {
			console.error("records:", err);
		}
		return how;
	}

	const listeners = new Set();
	const changed = (what) => {
		for (const fn of listeners) {
			try {
				fn(what);
			} catch (err) {
				console.error(err);
			}
		}
	};

	NeonArcade.stats = {
		valid,
		outcome,
		apply,
		applyAbandon,
		runNow,
		dayOf,
		touch,
		toggle,
		mergeFavs,
		favId,
		isGameFav,
		shortcut,
		cleanShortcuts,
		mergeShortcuts,
		SHORTCUTS_MAX,
		SHORTCUT_NAME_MAX,

		read: () => load(KEYS.stats, {}),
		/** This game's day streak now: 0 once a day has been missed. */
		dayStreak: (gameId, now = Date.now()) => {
			const rec = load(KEYS.stats, {})[gameId];
			return runNow(rec?.dayStreak, rec?.lastDay, now);
		},
		/** The days in a row played across all games, now: { cur, best } (cur is 0 once a day has been missed). */
		daily: (now = Date.now()) => {
			const d = load(KEYS.daily, {});
			return { cur: runNow(d.cur, d.last, now), best: Math.max(d.best | 0, runNow(d.cur, d.last, now)) };
		},
		favs: () => load(KEYS.favs, []),
		recent: () => load(KEYS.recent, []),
		isFav: (gameId) => load(KEYS.favs, []).includes(gameId),

		/** Star or unstar a game (or a favId). Returns whether it is a favourite now. */
		toggleFav(gameId) {
			const next = toggle(load(KEYS.favs, []), gameId);
			save(KEYS.favs, next);
			changed("favs");
			return next.includes(gameId);
		},
		setFavs(list) {
			save(KEYS.favs, [...new Set(list)]);
			changed("favs");
		},

		shortcuts: () => cleanShortcuts(load(KEYS.shortcuts, [])),
		/**
		 * Add a shortcut, or change the one at `was` (its address): { ok } or
		 * { error } — a bad address, one already kept, or the list full.
		 */
		saveShortcut(name, url, was = null) {
			const s = shortcut(name, url);
			if (s.error) return s;
			const list = cleanShortcuts(load(KEYS.shortcuts, []));
			const at = was == null ? -1 : list.findIndex((x) => x.url === was);
			if (list.some((x, i) => x.url === s.url && i !== at)) return { error: "That address is already one of your shortcuts." };
			if (at < 0 && list.length >= SHORTCUTS_MAX) return { error: `${SHORTCUTS_MAX} shortcuts at most: remove one first.` };
			if (at < 0) list.push(s);
			else list[at] = s;
			save(KEYS.shortcuts, list);
			changed("shortcuts");
			return { ok: true, ...s };
		},
		removeShortcut(url) {
			save(KEYS.shortcuts, cleanShortcuts(load(KEYS.shortcuts, [])).filter((x) => x.url !== url));
			changed("shortcuts");
		},
		setShortcuts(list) {
			save(KEYS.shortcuts, cleanShortcuts(list));
			changed("shortcuts");
		},

		/** A game was started on this device. */
		played(gameId) {
			save(KEYS.recent, touch(load(KEYS.recent, []), gameId));
			changed("recent");
			began.set(gameId, Date.now());
		},

		/**
		 * Count a result for this player. `key` identifies it (run id + ranking)
		 * so the same end reported twice counts once. Returns the outcome, or
		 * null when it was not counted (invalid, a spectator, seen before).
		 */
		record(gameId, r, { me, isBot = defaultBot, key, run } = {}) {
			if (!valid(r) || !me) return null;
			// A result ends the live match it belongs to (counted or not: it is over).
			if (run !== undefined) endPending(gameId, run);
			const seen = load(KEYS.seen, []);
			const id = key ?? `${gameId}|${JSON.stringify(r.ranking)}|${Math.floor(Date.now() / 10_000)}`;
			if (seen.includes(id)) return null;
			const how = outcome(r, me, isBot);
			if (!how) return null;
			save(KEYS.seen, [id, ...seen].slice(0, SEEN_MAX));
			const now = Date.now();
			const ms = tookOf(gameId, r, now);
			began.set(gameId, now);
			const next = apply(load(KEYS.stats, {}), gameId, r, me, isBot, now, ms);
			save(KEYS.stats, next);
			countDaily(now);
			changed("stats");
			// Achievements and records, from the same result (lib/records.js).
			try {
				NeonArcade.records?.count(gameId, r, { me, isBot, how, ms, rec: next[gameId] });
			} catch (err) {
				console.error("records:", err);
			}
			return how;
		},

		/**
		 * Every game's record at once: another account's set-aside copy coming
		 * back on a shared device, or none (lib/records.js `own`).
		 */
		replaceAll(stats) {
			save(KEYS.stats, stats && typeof stats === "object" ? stats : {});
			changed("stats");
		},

		/**
		 * The account's copy of a game's record (lib/records.js, on sign-in):
		 * each count raised to the larger of the two — the account's word is
		 * taken, as the device's is (docs/accounts.md "Records and achievements").
		 */
		mergeIn(gameId, rec) {
			if (!rec || typeof rec !== "object") return;
			const all = load(KEYS.stats, {});
			const mine = { ...empty(), ...(all[gameId] ?? {}) };
			const out = { ...mine };
			for (const k of ["played", "won", "lost", "drawn", "vsBots", "vsPeople", "best", "last", "ms", "solved", "failed", "bestSolve", "abandoned", "bestDays", "lastDay"]) {
				if (Number.isFinite(rec[k])) out[k] = Math.max(mine[k] ?? 0, rec[k]);
			}
			if (Number.isFinite(rec.bestScore)) out.bestScore = Math.max(mine.bestScore ?? -Infinity, rec.bestScore);
			// A current streak is the side's that played last.
			if ((rec.last ?? 0) > (mine.last ?? 0)) {
				if (Number.isFinite(rec.streak)) out.streak = rec.streak;
				if (Number.isFinite(rec.solveStreak)) out.solveStreak = rec.solveStreak;
			}
			if (Number.isFinite(rec.dayStreak) && (rec.lastDay ?? 0) > (mine.lastDay ?? 0)) out.dayStreak = rec.dayStreak;
			const by = { ...(mine.byBots ?? {}) };
			for (const [n, pair] of Object.entries(rec.byBots ?? {})) {
				if (!Array.isArray(pair)) continue;
				const [p = 0, w = 0] = by[n] ?? [];
				by[n] = [Math.max(p, pair[0] | 0), Math.max(w, pair[1] | 0)];
			}
			out.byBots = by;
			if (JSON.stringify(out) === JSON.stringify(all[gameId])) return;
			save(KEYS.stats, { ...all, [gameId]: out });
			changed("stats");
		},


		/**
		 * A match of `gameId` is live (begun; not a pre-game page, not the gap
		 * after a result) on `run`. `solo`: no competition (a co-op or solo
		 * game, or nobody else seated), so leaving it is a fail, not a loss.
		 * Another game's or another run's marker still standing is a match that
		 * was left without a word (a closed tab): counted as left now. The same
		 * run and match again (a reload resuming it, an heir) is no news.
		 */
		matchLive({ gameId, run = null, match = null, solo = false, kind = null, me = null }) {
			if (!gameId || kind === "local" || String(gameId).startsWith("dev/")) return;
			const p = pending();
			if (p && (p.gameId !== gameId || p.run !== (run ?? ""))) abandon(p);
			save(KEYS.pending, { gameId, run: run ?? "", match, solo: !!solo, kind, me, at: Date.now() });
			stopBeat();
			beat = setInterval(() => {
				const q = pending();
				if (q && q.gameId === gameId && q.run === (run ?? "")) save(KEYS.pending, { ...q, at: Date.now() });
				else stopBeat();
			}, PENDING_BEAT_MS);
			beat?.unref?.();
		},

		/**
		 * The live match was left on purpose (LEAVE PARTY, ending or switching
		 * the game): counted as a loss, or a fail when solo. Returns the
		 * outcome, or null when no match was live.
		 */
		abandonLive() {
			const p = pending();
			return p ? abandon(p) : null;
		},

		/** The live match ended without this player's choice (the host ended it, the party closed): forgotten, not counted. */
		forgetLive() {
			globalThis.localStorage?.removeItem(KEYS.pending);
			stopBeat();
		},

		/** App start: a marker nobody has renewed for PENDING_STALE_MS is a match whose page died; counted as left. */
		sweepPending(now = Date.now()) {
			const p = pending();
			if (p && !(now - p.at < PENDING_STALE_MS)) return abandon(p);
			return null;
		},

		pending,

		/** Call `fn(what)` after any change; returns an unsubscribe. */
		onChange(fn) {
			listeners.add(fn);
			return () => listeners.delete(fn);
		},
	};
})();
