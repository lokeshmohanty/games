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
// (newest first, at most 10), neon.daily {cur,best,last} (this device's:
// never synced, unlike the per-game streaks and records' own run; since
// 2026-12-31 it also holds `freezes`, `froze`, `ack`: a streak freeze), neon.pending
// {[page]: marker}, neon.swept. Pure functions are exported for the Node tests.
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
	const KEYS = { stats: "neon.stats", favs: "neon.favs", recent: "neon.recent", seen: "neon.seen", shortcuts: "neon.shortcuts", daily: "neon.daily", pending: "neon.pending", swept: "neon.swept" };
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
	// while live (a loss or a fail too, for a game with results to lose); puzzle: its results carry a boolean `solved`;
	// dayStreak, bestDays, lastDay: consecutive local days played.
	const empty = () => ({
		played: 0, won: 0, lost: 0, drawn: 0, vsBots: 0, vsPeople: 0, streak: 0, best: 0, bestScore: null, last: 0, byBots: {}, ms: 0,
		solved: 0, failed: 0, solveStreak: 0, bestSolve: 0, abandoned: 0, dayStreak: 0, bestDays: 0, lastDay: 0, puzzle: false,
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
		// The same day, or a clock gone back (travelling west): `last` never moves backwards.
		if (Number.isInteger(last) && last >= day) return { cur: cur | 0, best: best | 0, last };
		const c = last === day - 1 ? (cur | 0) + 1 : 1;
		return { cur: c, best: Math.max(best | 0, c), last: day };
	}

	// The arcade-wide day streak (neon.daily) may be bridged by a streak freeze
	// (2026-12-31): one is earned at every 7th consecutive day, at most
	// FREEZE_MAX are held, and one is spent, on the day played, to bridge
	// exactly one missed day. Two missed days still reset. A per-game streak
	// (`nextRun`) stays strict.
	const FREEZE_EVERY = 7;
	const FREEZE_MAX = 2;
	/** neon.daily after a counted day `day`: { cur, best, last, freezes, froze?, ack? }. Pure. */
	function nextDaily(d, day) {
		const freezes = Math.min(FREEZE_MAX, Math.max(0, d.freezes | 0));
		if (Number.isInteger(d.last) && d.last >= day) return { ...d, cur: d.cur | 0, best: d.best | 0, freezes };
		let cur;
		let left = freezes;
		const out = {};
		if (d.froze != null) {
			out.froze = d.froze;
			if (d.ack) out.ack = true;
		}
		if (d.last === day - 1) cur = (d.cur | 0) + 1;
		else if (d.last === day - 2 && freezes > 0 && (d.cur | 0) > 0) {
			cur = (d.cur | 0) + 1;
			left -= 1;
			out.froze = day; // until the home screen says so (ackFreeze)
			delete out.ack;
		} else cur = 1;
		if (cur > (d.cur | 0) && cur % FREEZE_EVERY === 0) left = Math.min(FREEZE_MAX, left + 1);
		return { cur, best: Math.max(d.best | 0, cur), last: day, freezes: left, ...out };
	}
	/** The arcade-wide run as it reads on `now`: a freeze keeps it alive across one missed day. Pure. */
	function dailyNow(d, now = Date.now()) {
		const today = dayOf(now);
		const alive = Number.isInteger(d.last) && (d.last >= today - 1 || (d.last === today - 2 && (d.freezes | 0) > 0 && (d.cur | 0) > 0));
		const cur = alive ? d.cur | 0 : 0;
		return {
			cur,
			best: Math.max(d.best | 0, cur),
			freezes: Math.min(FREEZE_MAX, Math.max(0, d.freezes | 0)),
			last: Number.isInteger(d.last) ? d.last : null, // the local day last played (dayOf)
			// Played today already, or not yet (the reminder and the flame's urgency).
			today: Number.isInteger(d.last) && d.last >= today,
			// A freeze will bridge a missed day when today's first result counts.
			saving: alive && d.last === today - 2,
			froze: Number.isInteger(d.froze) && d.froze >= today - 1 && !d.ack,
		};
	}

	/**
	 * How the result went for `me`: "won" | "lost" | "drawn" (competitive; "played"
	 * when nobody else is anywhere in the ranking and it carries no `solved`),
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
		// Nobody else anywhere in it (the others left and the game played on): played, not won.
		if (!r.ranking.flat().some((id) => id !== me)) return "played";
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
		if (typeof r.solved === "boolean") rec.puzzle = true;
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
	 * What leaving the live match `p` (the marker: kind, bots, people) counts
	 * as, given the game's record `rec`, read the way `outcome` reads its
	 * results: "failed" for a puzzle played alone (or co-op, or against bots
	 * only) in a game that reports `solved`; "played" (nothing to lose) for
	 * such a game that never has; "lost" for anything competitive.
	 */
	function abandonHow(rec, p) {
		const alone = (p.people | 0) === 0 && ((p.bots | 0) === 0 || !!rec?.puzzle);
		return p.kind === "coop" || alone ? (rec?.puzzle ? "failed" : "played") : "lost";
	}

	/**
	 * A new stats object with a live match left. Pure. It plays and abandons,
	 * and — by `abandonHow` — loses or fails, ending that streak, with the
	 * opponents counted as a loss would; never a win or a solve.
	 */
	function applyAbandon(stats, gameId, p, now = Date.now()) {
		const rec = { ...empty(), ...(stats[gameId] ?? {}) };
		const how = abandonHow(rec, p);
		rec.abandoned++;
		// Leaving a match with nothing to lose is no play: no played, no day,
		// no platform count (start-and-leave must not farm them).
		if (how === "played") return { ...stats, [gameId]: rec };
		rec.played++;
		if (how === "failed") {
			rec.failed++;
			rec.solveStreak = 0;
		} else if (how === "lost") {
			rec.lost++;
			rec.streak = 0;
		}
		const bots = p.bots | 0;
		if (bots > 0 && !(p.people | 0)) {
			rec.vsBots++;
			if (bots <= BY_BOTS_MAX && how === "lost") {
				const [n = 0, w = 0] = rec.byBots?.[bots] ?? [];
				rec.byBots = { ...(rec.byBots ?? {}), [bots]: [n + 1, w] };
			}
		} else if ((p.people | 0) > 0) rec.vsPeople++;
		countDay(rec, now);
		rec.last = Math.max(rec.last | 0, now);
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
		save(KEYS.daily, nextDaily(load(KEYS.daily, {}), dayOf(now)));
	}

	// ------------------------------------------------------- leaving a live match
	//
	// neon.pending: { [page]: { gameId, run, match, kind, bots, people, solo, me, at } },
	// one marker per open page (PAGE, random at load), while a match is live on
	// it: written when it begins (`matchLive`), cleared by its result (`record`
	// → endPending). A page acts on its own marker only; `at` is renewed every
	// PENDING_BEAT_MS by a page that lives, so another page's marker is
	// touched by the stale sweep alone.
	//
	// A game with no results has nothing to lose: a match is marked live only
	// for a game whose record shows a real result before (`played` beyond its
	// `abandoned`), so an endless or score-only game never costs a phantom loss.
	// The first match of a new game is not tracked.
	//
	// The sweep (a page that died: a closed tab, a phone that slept) is
	// reversible: the app may yet rejoin the same run and finish the match. It
	// keeps neon.swept — what the abandon changed — and a real result for that
	// run and match takes it back before counting itself (`restoreSwept`).
	const PENDING_BEAT_MS = 30_000;
	const PENDING_STALE_MS = 3 * 60 * 60_000;
	const SWEEP_WAIT_MS = 45_000; // for the party to rejoin before the sweep looks
	const SWEPT_MAX = 8;
	const PAGE = Math.random().toString(36).slice(2) + Date.now().toString(36);
	// This tab's page before a reload (sessionStorage outlives a reload, not a second tab): its marker is
	// dead, whatever its age, and a same-run match taken up again here takes it over. "Duplicate tab" and
	// window.open copy sessionStorage while the first page lives on, so the page before counts only if it
	// said it went (`neon.page.left`, written on pagehide; a page restored from the back/forward cache
	// takes the tab back). A page that went without a pagehide (a discarded tab) falls to the 60 s
	// staleness instead.
	const PREV = (() => {
		try {
			const ss = globalThis.sessionStorage;
			const was = ss?.getItem("neon.page") ?? null;
			const went = ss?.getItem("neon.page.left") ?? null;
			ss?.setItem("neon.page", PAGE);
			ss?.removeItem("neon.page.left");
			return was && went === was ? was : null;
		} catch {
			return null;
		}
	})();
	if (typeof globalThis.addEventListener === "function") {
		globalThis.addEventListener("pagehide", () => {
			try {
				globalThis.sessionStorage?.setItem("neon.page.left", PAGE);
			} catch {}
		});
		globalThis.addEventListener("pageshow", (e) => {
			if (!e?.persisted) return;
			try {
				globalThis.sessionStorage?.setItem("neon.page", PAGE);
				globalThis.sessionStorage?.removeItem("neon.page.left");
			} catch {}
		});
	}
	let beat = null;
	let sweepTimer = null;
	const markers = () => {
		const m = load(KEYS.pending, null);
		return m && typeof m === "object" && !Array.isArray(m) && typeof m.gameId !== "string" ? m : {};
	};
	const saveMarkers = (m) => (Object.keys(m).length ? save(KEYS.pending, m) : globalThis.localStorage?.removeItem(KEYS.pending));
	const pending = () => markers()[PAGE] ?? null;
	const sameMatch = (p, match) => p.match == null || match == null || p.match === match;
	/** A marker no page is renewing: this tab's page before a reload, or one whose beat stopped. Never another live tab's. */
	const dead = (tab, q) => tab === PREV || Date.now() - (q?.at ?? 0) > 2 * PENDING_BEAT_MS;
	// A reload's dead page leaves its marker of the same match behind: forgetting the match forgets that too.
	const dropOwn = () => {
		const m = markers();
		const own = m[PAGE];
		delete m[PAGE];
		if (own) for (const [tab, q] of Object.entries(m)) if (q?.gameId === own.gameId && q.run === own.run && sameMatch(q, own.match) && dead(tab, q)) delete m[tab];
		saveMarkers(m);
		clearInterval(beat);
		beat = null;
	};
	/** A result of `run`'s match ends the live match it belongs to, on any page (a reload's old marker too). */
	function endPending(gameId, run, match) {
		const m = markers();
		let hit = false;
		for (const [tab, p] of Object.entries(m)) {
			if (p?.gameId === gameId && p.run === (run ?? "") && sameMatch(p, match)) {
				delete m[tab];
				hit = true;
			}
		}
		if (!hit) return;
		saveMarkers(m);
		if (!m[PAGE]) {
			clearInterval(beat);
			beat = null;
		}
	}
	const FIELDS_COUNT = ["played", "lost", "failed", "abandoned", "vsBots", "vsPeople"];
	const FIELDS_RUN = ["streak", "solveStreak", "dayStreak", "bestDays", "lastDay", "last"];
	const pick = (o, ks) => Object.fromEntries(ks.map((k) => [k, o?.[k] ?? 0]));
	/**
	 * Count the marker `p` as a left match, once (the `seen` key), without
	 * telling the server. `swept`: found long after, so reversibly and without
	 * achievements (their progress cannot be taken back).
	 */
	function abandon(p, { swept = false } = {}) {
		const m = markers();
		for (const [tab, q] of Object.entries(m)) if (q === p || (q.gameId === p.gameId && q.run === p.run && (q.at === p.at || (sameMatch(q, p.match) && dead(tab, q))))) delete m[tab];
		saveMarkers(m);
		if (!m[PAGE]) {
			clearInterval(beat);
			beat = null;
		}
		const seen = load(KEYS.seen, []);
		const key = `abandon|${p.gameId}|${p.run}|${p.match ?? ""}`;
		if (seen.includes(key)) return null;
		save(KEYS.seen, [key, ...seen].slice(0, SEEN_MAX));
		const now = Date.now();
		const at = swept ? p.at ?? now : now;
		const all = load(KEYS.stats, {});
		const before = { ...empty(), ...(all[p.gameId] ?? {}) };
		const how = abandonHow(before, p);
		const next = applyAbandon(all, p.gameId, p, at);
		const after = next[p.gameId];
		const dailyBefore = load(KEYS.daily, {});
		save(KEYS.stats, next);
		if (how !== "played") countDaily(at);
		if (swept) {
			const sw = load(KEYS.swept, {});
			const ent = {
				gameId: p.gameId, run: p.run, match: p.match ?? "", at: now,
				delta: Object.fromEntries(FIELDS_COUNT.map((k) => [k, (after[k] | 0) - (before[k] | 0)])),
				byBots: Object.fromEntries(Object.entries(after.byBots ?? {}).map(([n, v]) => [n, [v[0] - (before.byBots?.[n]?.[0] ?? 0), v[1] - (before.byBots?.[n]?.[1] ?? 0)]]).filter(([, v]) => v[0] || v[1])),
				pre: pick(before, FIELDS_RUN), post: pick(after, FIELDS_RUN),
				daily: { pre: dailyBefore, post: load(KEYS.daily, {}) },
			};
			const list = [ent, ...Object.values(sw)].slice(0, SWEPT_MAX);
			save(KEYS.swept, Object.fromEntries(list.map((e) => [`${e.gameId}|${e.run}|${e.match}`, e])));
		}
		changed("stats");
		if (swept) return how;
		try {
			// Through the same path as a result (lib/records.js), so win streaks and
			// the platform's counts agree; the result carries no facts, so nothing
			// a win or a solve unlocks can fire. Its seats are the real ones.
			const me = p.me || "me";
			const bots = Array.from({ length: Math.min(p.bots | 0, 15) }, (_, i) => `bot_${i + 1}`);
			const people = Array.from({ length: Math.min(p.people | 0, 15) }, (_, i) => `person_${i + 1}`);
			const alone = how !== "lost";
			const r = alone
				? { kind: "coop", ranking: [[me, ...bots, ...people]], reason: "abandoned" }
				: { kind: p.kind && p.kind !== "coop" && p.kind !== "local" ? p.kind : "ffa", ranking: [[...bots, ...people].length ? [...bots, ...people] : ["opponent"], [me]], reason: "abandoned" };
			// A "played" leave (co-op without a `solved`) counted nothing above: no platform counts either.
			if (how !== "played") NeonArcade.records?.count(p.gameId, r, { me, isBot: defaultBot, how, ms: null, rec: after });
		} catch (err) {
			console.error("records:", err);
		}
		return how;
	}
	/** A real result for a match the sweep had counted as left: take the abandon back, then it counts itself. */
	function restoreSwept(gameId, run, match) {
		const sw = load(KEYS.swept, {});
		const hit = Object.entries(sw).find(([, e]) => e.gameId === gameId && e.run === (run ?? "") && (e.match === "" || match == null || String(e.match) === String(match)));
		if (!hit) return;
		const [key, e] = hit;
		delete sw[key];
		save(KEYS.swept, sw);
		const all = load(KEYS.stats, {});
		const rec = all[gameId];
		const untouched = !rec || rec.last === e.post?.last; // nothing counted for this game since the sweep
		if (rec) {
			for (const k of FIELDS_COUNT) rec[k] = Math.max(0, (rec[k] | 0) - (e.delta?.[k] | 0));
			for (const [n, [dp, dw]] of Object.entries(e.byBots ?? {})) if (rec.byBots?.[n]) rec.byBots[n] = [Math.max(0, rec.byBots[n][0] - dp), Math.max(0, rec.byBots[n][1] - dw)];
			// Streaks, days and `last` go back only if nothing was counted since
			// the sweep; otherwise they stand and the result applies on top.
			if (untouched) for (const k of FIELDS_RUN) rec[k] = e.pre?.[k];
			save(KEYS.stats, { ...all, [gameId]: rec });
		}
		// neon.daily is never rolled back: a swept abandon counted only a day the player was really there (its heartbeat), and a played day stands.
		save(KEYS.seen, load(KEYS.seen, []).filter((x) => x !== `abandon|${gameId}|${run ?? ""}|${e.match}`));
		changed("stats");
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
		abandonHow,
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
		daily: (now = Date.now()) => dailyNow(load(KEYS.daily, {}), now),
		/** The home screen has said "A freeze kept your streak": never again for that use. */
		ackFreeze() {
			const d = load(KEYS.daily, {});
			if (d.froze == null || d.ack) return;
			save(KEYS.daily, { ...d, ack: true });
			changed("daily");
		},
		/** neon.daily as kept (the record to sync with the account, lib/records.js): { cur, best, last, freezes, froze?, ack? } or {}. */
		dailyRaw: () => load(KEYS.daily, {}),
		/** Make `d` (the account's streak, or one set aside) this device's; {} clears. Keeps `ack` only for the same freeze. */
		dailyReplace(d) {
			const have = load(KEYS.daily, {});
			const next = d && typeof d === "object" && !Array.isArray(d) ? { ...d } : {};
			delete next.ack;
			if (have.ack && next.froze != null && next.froze === have.froze) next.ack = true;
			if (JSON.stringify(next) === JSON.stringify(have)) return;
			save(KEYS.daily, next);
			changed("daily");
		},
		nextDaily,
		dailyNow,
		FREEZE_EVERY,
		FREEZE_MAX,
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
			// A result ends the live match it belongs to (counted or not: it is over).
			if (run !== undefined) endPending(gameId, run, r?.match);
			if (!valid(r) || !me) return null;
			const seen = load(KEYS.seen, []);
			const id = key ?? `${gameId}|${JSON.stringify(r.ranking)}|${Math.floor(Date.now() / 10_000)}`;
			if (seen.includes(id)) return null;
			const how = outcome(r, me, isBot);
			if (!how) return null;
			save(KEYS.seen, [id, ...seen].slice(0, SEEN_MAX));
			if (run !== undefined) restoreSwept(gameId, run, r.match);
			// A match left on purpose (LEAVE PARTY) was counted as a loss: the quit stands, and the
			// result re-sent on rejoining the same run does not count again. (A swept leave was just taken back above.)
			if (run) {
				const want = `abandon|${gameId}|${run}|${r.match ?? ""}`;
				if (load(KEYS.seen, []).includes(want)) return null;
			}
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
			if (rec.puzzle === true) out.puzzle = true;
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
		 * after a result) on `run`, with `bots` bot seats and `people` other
		 * people (`kind`: the game's). Only for a game that has reported a
		 * result before (see above). This page's own marker for another game or
		 * run is a match it left without a word: counted now. The same run again
		 * (a reload resuming it, an heir) is no news, and takes over the old
		 * page's marker of that run.
		 */
		matchLive({ gameId, run = null, match = null, kind = null, bots = 0, people = 0, solo = false, me = null }) {
			if (!gameId || kind === "local" || String(gameId).startsWith("dev/")) return;
			const r = run ?? "";
			const own = pending();
			if (own && (own.gameId !== gameId || own.run !== r)) abandon(own);
			const rec = load(KEYS.stats, {})[gameId];
			const m = markers();
			// A reload's dead page leaves a marker no beat renews; a live page's is fresh.
			for (const [tab, q] of Object.entries(m)) if (tab !== PAGE && q?.gameId === gameId && q.run === r && dead(tab, q)) delete m[tab];
			if ((rec?.played | 0) - (rec?.abandoned | 0) <= 0) return saveMarkers(m);
			m[PAGE] = { gameId, run: r, match, kind, bots: bots | 0, people: people | 0, solo: !!solo, me, at: Date.now() };
			saveMarkers(m);
			clearInterval(beat);
			beat = setInterval(() => {
				const q = markers();
				if (q[PAGE]?.gameId === gameId && q[PAGE].run === r) {
					q[PAGE].at = Date.now();
					saveMarkers(q);
				} else {
					clearInterval(beat);
					beat = null;
				}
			}, PENDING_BEAT_MS);
			beat?.unref?.();
		},

		/**
		 * This page's live match was left on purpose (LEAVE PARTY, ending or
		 * switching the game): counted at once as a loss, or a fail for a puzzle
		 * played alone. Returns the outcome, or null when none was live.
		 */
		abandonLive() {
			const p = pending();
			return p ? abandon(p) : null;
		},

		/** This page's live match ended without the player's choice (the host ended it, the party closed): forgotten, not counted. */
		forgetLive: dropOwn,

		/**
		 * Another page's marker nobody has renewed for PENDING_STALE_MS (a page
		 * that died): counted as left, reversibly (see above).
		 */
		sweepPending(now = Date.now()) {
			clearTimeout(sweepTimer);
			sweepTimer = null;
			let how = null;
			for (const [tab, p] of Object.entries(markers())) {
				if (tab !== PAGE && !(now - (p?.at ?? 0) < PENDING_STALE_MS)) how = abandon(p, { swept: true }) ?? how;
			}
			return how;
		},
		/** The sweep, once the party has had its chance to rejoin (lib/party.js calls `sweepPending` itself when it fails or closes). */
		sweepLater(ms = SWEEP_WAIT_MS) {
			clearTimeout(sweepTimer);
			sweepTimer = setTimeout(() => NeonArcade.stats.sweepPending(), ms);
			sweepTimer?.unref?.();
		},
		pageId: PAGE,

		pending,

		/** Call `fn(what)` after any change; returns an unsubscribe. */
		onChange(fn) {
			listeners.add(fn);
			return () => listeners.delete(fn);
		},
	};
})();
