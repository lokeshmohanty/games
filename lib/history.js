// lib/history.js — this device's last results in a game, for the end card's
// "Faster than your last 10" / "Your best time" / "3rd best of 41".
//
// Lokesh, 2026-12-31 (retention items): after a solo or puzzle result, one or
// two short lines comparing it with this device's own history. Casual, not
// competitive: nothing here leaves the device, and nobody else's times are in
// it. Kept outside lib/stats.js so that file's streak and record rules are
// not touched.
//
// Storage: localStorage "neon.history" = { [game]: [[ms|null, solved 1|0|null, score|null], …] },
// oldest first, the last MAX kept. Pure functions take and return plain data;
// `NeonArcade.history` is the thin storage layer over them.

window.NeonArcade = window.NeonArcade || {};

export const KEY = "neon.history";
export const MAX = 50;

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** One result as kept: { ms, solved, score }, each null when the result had none. */
export const entry = ({ ms, solved, score } = {}) => ({ ms: num(ms) !== null && ms >= 0 ? Math.round(ms) : null, solved: typeof solved === "boolean" ? solved : null, score: num(score) });

const pack = (e) => [e.ms, e.solved === null ? null : e.solved ? 1 : 0, e.score];
const unpack = (a) => (Array.isArray(a) ? entry({ ms: a[0], solved: a[1] === null || a[1] === undefined ? null : a[1] === 1, score: a[2] }) : null);

/**
 * The key a game's results are kept under: the game, and, when it has
 * options that change what a time means (a board size, a level), a short
 * stable hash of them, so a 5x5 time is never set beside a 9x9. The bots'
 * level is not one of them (it is the opponent's, not the puzzle's). Pure.
 */
export function variantKey(game, options = {}) {
	const own = Object.entries(options && typeof options === "object" ? options : {})
		.filter(([k, v]) => k !== "botLevel" && ["string", "number", "boolean"].includes(typeof v))
		.sort(([a], [b]) => (a < b ? -1 : 1));
	if (!own.length) return game;
	let h = 0x811c9dc5;
	for (const c of JSON.stringify(own)) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
	return `${game}#${h.toString(36)}`;
}

/** The stored lists, whole, tolerating anything a bad write left. */
export function parse(text) {
	try {
		const v = JSON.parse(text ?? "null");
		if (!v || typeof v !== "object" || Array.isArray(v)) return {};
		const out = {};
		for (const [g, list] of Object.entries(v)) if (Array.isArray(list)) out[g] = list.map(unpack).filter(Boolean).slice(-MAX);
		return out;
	} catch {
		return {};
	}
}
export const serialise = (all) => JSON.stringify(Object.fromEntries(Object.entries(all).map(([g, l]) => [g, l.map(pack)])));

/** `list` with `e` added, the oldest dropped past MAX. Pure. */
export const push = (list, e) => [...list, e].slice(-MAX);

/** 1 → "1st", 3 → "3rd", 11 → "11th", 22 → "22nd". */
export const ordinal = (n) => {
	if (n % 100 >= 11 && n % 100 <= 13) return `${n}th`;
	return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
};

const timed = (e) => e.solved === true && e.ms !== null;

/**
 * Up to two lines comparing `cur` with `prior` (the results before it).
 * Times are compared only among solves; a score among scores. Nothing with
 * too little to compare: a first result says nothing. Pure.
 */
export function lines(prior, cur) {
	const out = [];
	if (timed(cur)) {
		const times = prior.filter(timed).map((e) => e.ms);
		if (times.length) {
			const total = times.length + 1;
			const rank = 1 + times.filter((t) => t < cur.ms).length;
			if (rank === 1 && cur.ms < Math.min(...times)) out.push("Your best time");
			else {
				const last = times.slice(-10);
				if (last.length >= 3 && last.every((t) => cur.ms < t)) out.push(`Faster than your last ${last.length}`);
				if (total >= 5) out.push(`${ordinal(rank)} best of ${total}`);
			}
		}
	}
	// A failed attempt's score is not a score to beat, nor one that beats.
	const scores = prior.filter((e) => e.solved !== false).map((e) => e.score).filter((s) => s !== null);
	if (cur.solved !== false && cur.score !== null && scores.length && cur.score > Math.max(...scores)) out.push("Your best score");
	return out.slice(0, 2);
}

const load = () => {
	try {
		return parse(globalThis.localStorage?.getItem(KEY));
	} catch {
		return {};
	}
};

NeonArcade.history = {
	variantKey,
	read: (game) => load()[game] ?? [],
	/** The lines for result `r` against what is kept (under `game`, or its variantKey), then keep it. Returns the lines. */
	record(game, r) {
		const all = load();
		const cur = entry(r);
		const out = lines(all[game] ?? [], cur);
		all[game] = push(all[game] ?? [], cur);
		try {
			globalThis.localStorage?.setItem(KEY, serialise(all));
		} catch {}
		return out;
	},
};
