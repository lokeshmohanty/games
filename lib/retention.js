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

const KEEP = /^[\p{L}\p{N}\p{P}\p{S}]$/u;
const PICT = /^[\p{Extended_Pictographic}\p{Emoji_Modifier}]$/u;
const MARK = /^[̀-͎͐-ͯ⃣]$/u;
/** What reads as a number, a time or a score and may hold a dot, colon or slash: 3:21, 4/6, 12.5, 80%. */
const NUMERIC = /^[+-]?\d+(?:[:./,]\d+)*%?$/;
/** What reads as a link or an address: something, then . : / or @, then something. */
const LINKISH = /\S+[.:/@]\S+/;

/**
 * Text made safe by an allowlist, one line: letters, numbers, punctuation,
 * symbols and emoji stay; every control, format (zero-width, bidi, soft
 * hyphen, tag), separator and private-use character goes, and spaces are
 * plain. A joiner or emoji selector stays only inside an emoji sequence.
 * Then any word that looks like a link or an address goes, unless it is
 * only a number, time or score. Returns the text with its newlines kept.
 */
function allow(text) {
	const out = [];
	let marks = 0;
	for (const ch of text) {
		const prev = out[out.length - 1] ?? "";
		const cp = ch.codePointAt(0);
		let keep = null;
		if (ch === "\n") keep = "\n";
		else if (ch === "\t" || /^\p{Zs}$/u.test(ch)) keep = " ";
		else if (cp >= 0xe0000 || (cp >= 0xfe00 && cp <= 0xfe0f && cp !== 0xfe0f)) keep = null;
		else if (ch === "‍") keep = PICT.test(prev) || prev === "️" ? "‍" : null;
		else if (ch === "️") keep = /^[\p{Emoji}]$/u.test(prev) ? ch : null;
		else if (MARK.test(ch)) keep = marks < 2 && prev && prev !== "\n" && prev !== " " ? ch : null;
		else if (KEEP.test(ch)) keep = ch;
		// A joiner kept above is dropped again unless a picture follows it.
		if (keep === null) continue;
		marks = MARK.test(keep) ? marks + 1 : 0;
		out.push(keep);
	}
	// A trailing joiner joins nothing; one before a non-picture neither.
	const s = out.join("").replace(/‍(?![\p{Extended_Pictographic}])/gu, "");
	return s
		.split("\n")
		.map((line) =>
			line
				.split(" ")
				.filter((w) => !(LINKISH.test(w) && !NUMERIC.test(w)))
				.join(" ")
				.replace(/ {2,}/g, " ")
				.trim(),
		)
		.join("\n");
}

/**
 * A game's own `share` block, made safe: strings only, the allowlist above,
 * at most SHARE_LINES lines and SHARE_CHARS characters.
 */
export function cleanShare(s) {
	if (typeof s !== "string") return "";
	const lines = allow(s.replace(/\r\n?/g, "\n")).split("\n").slice(0, SHARE_LINES);
	while (lines.length && !lines[lines.length - 1]) lines.pop();
	while (lines.length && !lines[0]) lines.shift();
	// Characters, not UTF-16 units: a cut never splits an emoji.
	return [...lines.join("\n")].slice(0, SHARE_CHARS).join("").trim();
}

/** A title (a game's name) for the shared text: one clean line of at most 60 characters. */
export function cleanTitle(s, fallback = "") {
	const t = typeof s === "string" ? [...allow(s.replace(/\s+/g, " "))].slice(0, 60).join("").trim() : "";
	return t || fallback;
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
	const head = `${cleanTitle(title, "Arcade game")} · ${WORD[how] ?? "Played"}${Number.isFinite(ms) && ms >= 0 && how !== "lost" ? ` in ${clock(ms)}` : ""}`;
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

/** "NOVA 2" → "Nova 2": a name as the rival line says it. */
export const titleCase = (n) => String(n).toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase());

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
export function adapt(prev, level, how, abandoned = 0) {
	level = levelOf(level);
	const s = prev && prev.l === level ? { ...prev } : { l: level, w: 0, x: 0, o: false };
	// A match left since the last result (lib/stats.js counts it a loss or a
	// fail, and `abandoned`) breaks the streak too.
	if (Number.isInteger(s.ab) && abandoned > s.ab) (s.w = 0), (s.x = 0), (s.o = false);
	s.ab = abandoned;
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
	cleanTitle,
	streakLine,
	closest,
	persona,
	personaMap,
	levelOf,
	botsOnly,
	/**
	 * A result is in. `bots`: ids of the bots (the table's seat order) when
	 * only bots sat with you, else null; `names`: id -> the bot's name at the
	 * table (its persona, in a game with bot levels). Returns { rival, offer }
	 * for the card (each null when there is nothing to say) and keeps what it
	 * learned. A competitive result against people ends the adaptive streak.
	 */
	afterMatch({ game, r, me, how, bots, names = new Map(), adaptive, level, abandoned = 0 }) {
		const competitive = ["won", "lost", "drawn"].includes(how);
		if (!bots) {
			if (competitive) {
				const a = read(ADAPT);
				if (a[game]) (delete a[game]), write(ADAPT, a);
			}
			return { rival: null, offer: null };
		}
		if (!competitive) return { rival: null, offer: null };
		const all = applyRivals(read(RIVALS), game, edges(r, me, bots).map(({ id, edge }) => ({ name: names.get(id) ?? id, edge })));
		write(RIVALS, all);
		const name = pickRival(all, game, bots.map((id) => names.get(id) ?? id));
		const rival = name ? { name, text: rivalLine(titleCase(name), all[game]?.[name]) } : null;
		let offer = null;
		if (adaptive) {
			const next = adapt(read(ADAPT)[game], level, how, abandoned);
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
