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
// Keys: neon.stats {[gameId]: Rec}, neon.favs [id], neon.recent [gameId]
// (newest first, at most 10). Pure functions are exported for the Node tests.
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
	const KEYS = { stats: "neon.stats", favs: "neon.favs", recent: "neon.recent", seen: "neon.seen", shortcuts: "neon.shortcuts" };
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
	const empty = () => ({ played: 0, won: 0, lost: 0, drawn: 0, vsBots: 0, vsPeople: 0, streak: 0, best: 0, bestScore: null, last: 0, byBots: {}, ms: 0 });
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

	/**
	 * How the result went for `me`: "won" | "lost" | "drawn" | "played" (coop,
	 * local), or null when `me` was not in it (a spectator).
	 */
	function outcome(r, me) {
		if (r.kind === "local") return "played";
		const place = r.ranking.findIndex((slot) => slot.includes(me));
		if (place < 0) return null;
		if (r.kind === "coop") return "played";
		// One slot holding everyone: nobody beat anybody.
		if (r.ranking.length === 1) return r.ranking[0].length > 1 ? "drawn" : "won";
		return place === 0 ? "won" : "lost";
	}

	/** A new stats object with `r` applied for `me`. Pure. */
	function apply(stats, gameId, r, me, isBot, now = Date.now(), ms = r.ms) {
		const how = outcome(r, me);
		if (!how) return stats;
		const rec = { ...empty(), ...(stats[gameId] ?? {}) };
		const others = r.ranking.flat().filter((id) => id !== me);
		rec.played++;
		// People on this phone are bot seats too, named in the result (`names`): people here, not bots
		// (lib/achievements.js contextOf says the same).
		const here = (id) => !!r.names && Object.prototype.hasOwnProperty.call(r.names, id);
		if (others.length && others.every(isBot) && !others.some(here)) {
			rec.vsBots++;
			if (others.length <= BY_BOTS_MAX) {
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
		}
		const score = r.scores?.[me];
		if (typeof score === "number" && Number.isFinite(score)) rec.bestScore = Math.max(rec.bestScore ?? -Infinity, score);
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
		record(gameId, r, { me, isBot = (id) => id.startsWith("bot_"), key } = {}) {
			if (!valid(r) || !me) return null;
			const seen = load(KEYS.seen, []);
			const id = key ?? `${gameId}|${JSON.stringify(r.ranking)}|${Math.floor(Date.now() / 10_000)}`;
			if (seen.includes(id)) return null;
			const how = outcome(r, me);
			if (!how) return null;
			save(KEYS.seen, [id, ...seen].slice(0, SEEN_MAX));
			const now = Date.now();
			const ms = tookOf(gameId, r, now);
			began.set(gameId, now);
			const next = apply(load(KEYS.stats, {}), gameId, r, me, isBot, now, ms);
			save(KEYS.stats, next);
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
			for (const k of ["played", "won", "lost", "drawn", "vsBots", "vsPeople", "best", "last", "ms"]) {
				if (Number.isFinite(rec[k])) out[k] = Math.max(mine[k] ?? 0, rec[k]);
			}
			if (Number.isFinite(rec.bestScore)) out.bestScore = Math.max(mine.bestScore ?? -Infinity, rec.bestScore);
			if (Number.isFinite(rec.streak) && (rec.last ?? 0) > (mine.last ?? 0)) out.streak = rec.streak;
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

		/** Call `fn(what)` after any change; returns an unsubscribe. */
		onChange(fn) {
			listeners.add(fn);
			return () => listeners.delete(fn);
		},
	};
})();
