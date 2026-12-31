// lib/retention.js — what the end card says beyond the ranking, from this
// device's own memory (Lokesh, 2026-12-31, the retention items):
//
//   shareText     the spoiler-free text of SHARE
//   closest       the nearest unearned achievement, with its progress
//   personas      stable names for bot seats, by level
//   rivals        your record against each persona (neon.rivals)
//   adapt         the offer to change the bots' level after a streak (neon.adapt)
//
// Casual, not competitive: all of it stays on the device, and the rival and
// adaptive lines are only ever about bots — never when people are at the table.
// Pure functions take and return plain data; `NeonArcade.retention` is the
// storage layer over them (docs/platform.md "The end card's extras").

import { daysNow as runNow } from "./achievements.js";

window.NeonArcade = window.NeonArcade || {};

// -- share -----------------------------------------------------------------

export const SHARE_CHARS = 400;
export const SHARE_LINES = 8;

/**
 * A game's own `share` block, made safe: strings only, no control characters
 * or links (a block must not carry a tracker or a second address), trailing
 * space trimmed, at most SHARE_LINES lines and SHARE_CHARS characters.
 */
export function cleanShare(s) {
	if (typeof s !== "string") return "";
	const lines = s
		.replace(/\r\n?/g, "\n")
		// eslint-disable-next-line no-control-regex
		.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, "")
		.replace(/\b(?:https?:\/\/|www\.)\S*/gi, "")
		.split("\n")
		.map((l) => l.replace(/[ \t]+$/g, ""))
		.slice(0, SHARE_LINES);
	while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
	while (lines.length && !lines[0].trim()) lines.shift();
	// Characters, not UTF-16 units: a cut never splits an emoji.
	return [...lines.join("\n")].slice(0, SHARE_CHARS).join("").replace(/\s+$/g, "");
}

const WORD = { solved: "Solved", failed: "Not solved", won: "Won", lost: "Lost", drawn: "Drew", played: "Played" };

/** 754 s → "12:34"; an hour or more → "1:02:03". */
export function clock(ms) {
	const t = Math.max(0, Math.round(ms / 1000));
	const two = (n) => String(n).padStart(2, "0");
	const h = Math.floor(t / 3600);
	const m = Math.floor(t / 60) % 60;
	return h ? `${h}:${two(m)}:${two(t % 60)}` : `${m}:${two(t % 60)}`;
}

/** The streak line for a result, or "": a win or solve streak of 2 or more, else a day streak of 2 or more. */
export function streakLine(how, rec, days = 0) {
	const run = how === "won" ? rec?.streak : how === "solved" ? rec?.solveStreak : 0;
	if (run >= 2) return `🔥 ${run} in a row`;
	if (days >= 2) return `📅 ${days} days in a row`;
	return "";
}

/**
 * The text SHARE sends: title and how it went (with the time), the streak,
 * the game's own block, then the link. Spoiler-free: a result and a time,
 * nothing about the board. `url` carries no tracking parameters (the caller
 * gives `?game=<id>` and nothing else).
 */
export function shareText({ title, how, ms = null, streak = "", own = "", url }) {
	const head = `${String(title ?? "").slice(0, 60)} · ${WORD[how] ?? "Played"}${Number.isFinite(ms) && ms >= 0 && how !== "lost" ? ` in ${clock(ms)}` : ""}`;
	return [head, streak, cleanShare(own), url].filter(Boolean).join("\n");
}

// -- the closest achievement -------------------------------------------------

/** How far an unearned achievement `a` has got: { have, need, unit } or null. `p`: its progress in the game's state. */
export function progress(a, p, today) {
	if (a.count) return { have: Math.min(Number(p) || 0, a.count), need: a.count, unit: "" };
	if (a.streak) return { have: Math.min(Number(p) || 0, a.streak), need: a.streak, unit: " in a row" };
	if (a.days) return { have: Math.min(today ?? 0, a.days), need: a.days, unit: " days" };
	if (a.distinct) return { have: Math.min(p?.d?.length ?? 0, a.distinct.count), need: a.distinct.count, unit: "" };
	if (a.total && a.total.atLeast) return { have: Math.min(Math.floor(Number(p) || 0), a.total.atLeast), need: a.total.atLeast, unit: "" };
	return null;
}

/**
 * The one unearned achievement nearest to done, at least half way: `{ id,
 * title, text }`, or null. `state` is the game's records state ({ a:
 * unlocked, p: progress }); `daysNow(p)` reads a day-streak's progress.
 */
export function closest(achievements, state, daysNow = runNow) {
	let best = null;
	for (const a of Array.isArray(achievements) ? achievements : []) {
		if (!a?.id || state?.a?.[a.id]) continue;
		const g = progress(a, state?.p?.[a.id], a.days ? daysNow(state?.p?.[a.id]) : 0);
		if (!g || g.have >= g.need || g.have / g.need < 0.5) continue;
		const frac = g.have / g.need;
		if (!best || frac > best.frac) best = { a, g, frac };
	}
	if (!best) return null;
	const left = best.g.need - best.g.have;
	const n = left.toLocaleString("en");
	const text = best.g.unit === " in a row" ? `${n} more in a row for ${best.a.title}` : best.g.unit === " days" ? `${n} more ${left === 1 ? "day" : "days"} for ${best.a.title}` : `${n} more to go for ${best.a.title}`;
	return { id: best.a.id, title: best.a.title, text, frac: best.frac };
}

// -- rival bots --------------------------------------------------------------

export const LEVELS = ["easy", "medium", "hard"];
/** Friendly names for bot seats at each level, the first the one most tables show. */
export const PERSONAS = Object.freeze({
	easy: ["Pip", "Dot", "Bean", "Moss"],
	medium: ["Nova", "Vega", "Echo", "Juno"],
	hard: ["Rex", "Titan", "Blaze", "Orion"],
});
export const levelOf = (v) => (LEVELS.includes(v) ? v : "medium");

/** The persona for the `k`th bot at a table of level `level`: a fifth bot of a level gets "Pip 2". */
export function persona(level, k) {
	const list = PERSONAS[levelOf(level)];
	return k < list.length ? list[k] : `${list[k % list.length]} ${Math.floor(k / list.length) + 1}`;
}
/** Persona by bot id, bots in the order given (the table's seat order). */
export const personaMap = (botIds, level) => new Map(botIds.map((id, k) => [id, persona(level, k)]));

/**
 * The bots a result was played against, or null when anyone else was there.
 * `others` is everyone but `me`; each must be a bot, not a person on this
 * phone (`isPerson`), and not a seat the game named (`r.names`: people here).
 */
export function botsOnly(r, me, isBot, isPerson = () => false) {
	const others = (Array.isArray(r?.ranking) ? r.ranking.flat() : []).filter((id) => id !== me);
	if (!others.length) return null;
	const named = (id) => !!r.names && Object.prototype.hasOwnProperty.call(r.names, id);
	return others.every((id) => isBot(id) && !isPerson(id) && !named(id)) ? others : null;
}

/**
 * Who beat whom in a competitive result: for each bot, 1 when you placed
 * above it, -1 when it placed above you, 0 when you shared a slot (not counted).
 */
export function edges(r, me, bots) {
	const at = (id) => r.ranking.findIndex((slot) => slot.includes(id));
	const mine = at(me);
	return bots.map((id) => ({ id, edge: Math.sign(at(id) - mine) }));
}

/** The records after a result: `all` is { [game]: { [persona]: [you, them] } }; `seen` is [{ name, edge }]. Pure. */
export function applyRivals(all, game, seen) {
	const mine = { ...(all?.[game] ?? {}) };
	for (const { name, edge } of seen) {
		if (!edge) continue;
		const [you = 0, them = 0] = mine[name] ?? [];
		mine[name] = edge > 0 ? [you + 1, them] : [you, them + 1];
	}
	return { ...all, [game]: mine };
}

/** The persona to speak of: the one at this table played most (ties: the first listed). */
export function pickRival(all, game, names) {
	let best = null;
	let most = -1;
	for (const n of names) {
		const [you = 0, them = 0] = all?.[game]?.[n] ?? [];
		if (you + them > most) (best = n), (most = you + them);
	}
	return best;
}

/** "Nova leads 7–5", "You lead Rex 3–1", or "You and Pip are level 2–2". */
export function rivalLine(name, [you = 0, them = 0] = []) {
	if (you > them) return `You lead ${name} ${you}–${them}`;
	if (them > you) return `${name} leads ${them}–${you}`;
	return `You and ${name} are level ${you}–${them}`;
}

// -- the adaptive offer -------------------------------------------------------

export const STREAK = 3;

/**
 * One bots-only result at `level`: the streak state kept per game ({ l:
 * level, w: wins in a row, x: losses in a row, o: this streak was offered })
 * and the level to offer, or null. Wins offer one step up (Easy → Medium,
 * Medium → Hard), losses one step down, never from the end of the scale.
 * A level changed outside the card starts the count again; a draw or any
 * other result ends both streaks. An offer is made once for a streak: the
 * flag is kept until the streak ends. Pure.
 */
export function adapt(prev, level, how) {
	level = levelOf(level);
	const s = prev && prev.l === level ? { ...prev } : { l: level, w: 0, x: 0, o: false };
	const i = LEVELS.indexOf(level);
	let offer = null;
	if (how === "won") {
		if (s.x) (s.x = 0), (s.o = false);
		s.w += 1;
		if (s.w >= STREAK && i < 2 && !s.o) (offer = LEVELS[i + 1]), (s.o = true);
	} else if (how === "lost") {
		if (s.w) (s.w = 0), (s.o = false);
		s.x += 1;
		if (s.x >= STREAK && i > 0 && !s.o) (offer = LEVELS[i - 1]), (s.o = true);
	} else {
		s.w = 0;
		s.x = 0;
		s.o = false;
	}
	return { state: s, offer };
}

// -- storage -----------------------------------------------------------------

const RIVALS = "neon.rivals";
const ADAPT = "neon.adapt";
const OPTIONS = "neon.options";
const read = (key) => {
	try {
		const v = JSON.parse(globalThis.localStorage?.getItem(key) ?? "{}");
		return v && typeof v === "object" && !Array.isArray(v) ? v : {};
	} catch {
		return {};
	}
};
const write = (key, v) => {
	try {
		globalThis.localStorage?.setItem(key, JSON.stringify(v));
	} catch {}
};

NeonArcade.retention = {
	shareText,
	cleanShare,
	streakLine,
	closest,
	persona,
	personaMap,
	levelOf,
	botsOnly,
	/**
	 * A result is in. `bots`: ids of the bots (the table's seat order) when
	 * only bots sat with you, else null. Returns { rival, offer } for the card
	 * (each null when there is nothing to say) and keeps what it learned.
	 */
	afterMatch({ game, r, me, how, level, bots, adaptive }) {
		if (!bots || !["won", "lost", "drawn"].includes(how)) return { rival: null, offer: null };
		const names = personaMap(bots, level);
		const all = applyRivals(read(RIVALS), game, edges(r, me, bots).map(({ id, edge }) => ({ name: names.get(id), edge })));
		write(RIVALS, all);
		const name = pickRival(all, game, [...names.values()]);
		const rival = name ? { name, text: rivalLine(name, all[game]?.[name]) } : null;
		let offer = null;
		if (adaptive) {
			const next = adapt(read(ADAPT)[game], level, how);
			write(ADAPT, { ...read(ADAPT), [game]: next.state });
			offer = next.offer;
		}
		return { rival, offer };
	},
	/** Take the offer: remember `level` as the game's bot level (neon.options). */
	setLevel(game, level) {
		const all = read(OPTIONS);
		all[game] = { ...(all[game] && typeof all[game] === "object" ? all[game] : {}), botLevel: levelOf(level) };
		write(OPTIONS, all);
		const a = read(ADAPT);
		delete a[game];
		write(ADAPT, a);
	},
};
