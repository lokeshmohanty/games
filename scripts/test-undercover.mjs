#!/usr/bin/env node
/**
 * test-undercover.mjs — the deal, the win conditions, and the table sizes.
 *
 *   node scripts/test-undercover.mjs
 *
 * Undercover has almost no code in it, because almost none of the game is the
 * phone's job — the describing and the arguing happen between people. What the
 * phone owns is the deal and the arithmetic of who has won, and the arithmetic
 * is where the trouble was.
 *
 * The undercovers win at parity, so a table has to survive **one wrong vote**
 * or it is not a game. Five players with one undercover and a blank does not:
 * three civilians against two, over the moment the table guesses wrong, before
 * anybody has spoken twice. That is not a crash and not a visible bug — it just
 * feels like a game that keeps ending — so the sizes are checked here as a
 * property rather than eyeballed.
 */
import { readFileSync } from "node:fs";

// The game is SDK v2: its rules sit on window.undercoverRules, and the frame
// half of undercover.js mounts only where the runtime's `arcade` exists.
globalThis.window = globalThis;
for (const f of ["../games/undercover/words.js", "../games/undercover/meanings.js", "../games/undercover/undercover.js"]) {
	new Function(readFileSync(new URL(f, import.meta.url), "utf8"))();
}
const R = globalThis.undercoverRules;
const {
	PAIRS, CATEGORIES, SIMPLE, LEVELS, MIN_PLAYERS, MAX_PLAYERS, POINTS, defaultSpies, maxOthers, maxSpies, blankAllowed,
	pairPool, pairKey, drawPair, dealRoles, winner, handPoints, wordChoice, playerChoice, MEANINGS, meaningOf, reword,
	FIND_MODES, ASK_MINUTES, findChoice, askable,
} = R;

let failures = 0;
const check = (label, ok, detail = "") => {
	console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${ok || !detail ? "" : ` — ${detail}`}`);
	if (!ok) failures++;
};

const names = (n) => Array.from({ length: n }, (_, i) => `P${i + 1}`);

// ---------------------------------------------------------------------------
console.log("\nthe word list");

{
	check("there are plenty of pairs", PAIRS.length >= 600, `${PAIRS.length}`);
	// A long evening should not come round to the same pair: every topic needs
	// enough of both kinds that even one topic on one difficulty lasts a while.
	const thin = CATEGORIES.flatMap((c) => ["easy", "hard"]
		.map((l) => [c.id, l, c.pairs.filter((p) => p.level === l).length])
		.filter(([, , n]) => n < 20)
		.map(([id, l, n]) => `${id}/${l}:${n}`));
	check("every topic has at least 20 pairs at each difficulty", thin.length === 0, thin.join(", "));
	check("topic ids are unique", new Set(CATEGORIES.map((c) => c.id)).size === CATEGORIES.length);
	check("every topic has a label", CATEGORIES.every((c) => c.label));
	check("every pair has two words", PAIRS.every((p) => p.length === 2 && p[0] && p[1]));
	check("no pair is the same word twice", PAIRS.every((p) => p[0].toLowerCase() !== p[1].toLowerCase()));
	const flat = PAIRS.flat().map((w) => w.toLowerCase());
	// A word appearing in two pairs would let a player who has seen it before
	// rule out the other half.
	const dupes = flat.filter((w, i) => flat.indexOf(w) !== i);
	check("no word appears in two pairs", dupes.length === 0, [...new Set(dupes)].join(", "));
}

// ---------------------------------------------------------------------------
console.log("\nwhat the words mean (meanings.js)");

{
	// Lokesh, 2026-12-08: a player who gets a word they don't know taps it
	// for one plain line, and an emoji where a clear one exists.
	const words = PAIRS.flat();
	const missing = words.filter((w) => !Array.isArray(MEANINGS[w]) || typeof MEANINGS[w][0] !== "string" || !MEANINGS[w][0].trim());
	check(`every word has a meaning (${words.length} words)`, missing.length === 0, missing.slice(0, 12).join(", "));
	const known = new Set(words);
	const stray = Object.keys(MEANINGS).filter((w) => !known.has(w));
	check("and every meaning is for a word in the list (spelt as words.js spells it)", stray.length === 0, stray.join(", "));
	const long = words.filter((w) => MEANINGS[w]?.[0].length > 72);
	check("a meaning is one short line (72 characters at most)", long.length === 0, long.map((w) => `${w}: ${MEANINGS[w][0].length}`).join(", "));
	// Never the other half of its pair: the meaning explains this word, it
	// does not set the two side by side.
	const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const names = (text, w) => new RegExp(`\\b${esc(w)}(s|es)?\\b`, "i").test(text);
	const tells = PAIRS.flatMap(([a, b]) => [[a, b], [b, a]]).filter(([w, other]) => MEANINGS[w] && names(MEANINGS[w][0], other)).map(([w, o]) => `${w} names ${o}`);
	check("no meaning names the other word of its pair", tells.length === 0, tells.join(", "));
	const self = words.filter((w) => MEANINGS[w] && names(MEANINGS[w][0], w));
	check("…nor the word itself", self.length === 0, self.join(", "));
	const seg = new Intl.Segmenter();
	const badEmoji = words.filter((w) => {
		const e = MEANINGS[w]?.[1];
		return e !== undefined && !(typeof e === "string" && [...seg.segment(e)].length === 1 && /\p{Extended_Pictographic}/u.test(e));
	});
	check("an emoji is one emoji, or there is none", badEmoji.length === 0, badEmoji.map((w) => `${w}: ${MEANINGS[w][1]}`).join(", "));
	const withEmoji = words.filter((w) => MEANINGS[w]?.[1]).length;
	check(`some words have an emoji (${withEmoji}), not every word needs one`, withEmoji > 300 && withEmoji < words.length);
	const m = meaningOf("Cuttlefish");
	check("meaningOf gives the line and the emoji (\"\" where none)", m?.text.length > 10 && m.emoji === "" && meaningOf("Lion").emoji === "🦁");
	check("…and nothing for the blank's word", meaningOf(null) === null);
}

{
	// NEW WORDS: the same table on a fresh pair, before the first clue.
	const first = pairPool(["animals"], "easy")[0];
	const next = pairPool(["food"], "hard")[0];
	const d = dealRoles(names(7), 2, true, Math.random, first);
	const r = reword(d, next);
	check("NEW WORDS: the same players in the same roles", r.players.every((p, i) => p.name === d.players[i].name && p.role === d.players[i].role && p.out === d.players[i].out));
	check("…on the new pair, civilians on one half and undercovers on the other",
		next.words.includes(r.civilianWord) && next.words.includes(r.spyWord) && r.civilianWord !== r.spyWord
			&& r.players.every((p) => p.word === (p.role === "civilian" ? r.civilianWord : p.role === "spy" ? r.spyWord : null)));
	check("…the blank still has none, and the topic is the new pair's", r.players.find((p) => p.role === "blank").word === null && r.category === "Food & drink" && r.level === "hard");
	check("…and the old deal is untouched", d.players.every((p) => p.word === null || first.words.includes(p.word)));
}

// ---------------------------------------------------------------------------
console.log("\ntopics and difficulty");

{
	const food = pairPool(["food"], "mixed");
	check("a topic deals only its own pairs", food.length > 0 && food.every((p) => p.category === "food"));
	check("easy deals only easy pairs", pairPool(["food", "tech"], "easy").every((p) => p.level === "easy"));
	check("hard deals only hard pairs", pairPool(["food", "tech"], "hard").every((p) => p.level === "hard"));
	check("mixed is easy and hard together",
		pairPool(["food"], "mixed").length
			=== pairPool(["food"], "easy").length + pairPool(["food"], "hard").length);
	check("several topics pool together",
		pairPool(["food", "animals"]).length === pairPool(["food"]).length + pairPool(["animals"]).length);
	check("no topics, no pairs", pairPool([], "mixed").length === 0);
	check("the three difficulties", LEVELS.join() === "easy,mixed,hard");

	const fresh = wordChoice(undefined);
	check("a new phone starts easy", fresh.level === "easy");
	check("…with the everyday topics only",
		fresh.categories.join() === "food,animals,places,home,jobs,nature,sports,travel,clothes", fresh.categories.join());
	check("…which still deal plenty", pairPool(SIMPLE, "easy").length >= 200, pairPool(SIMPLE, "easy").length);
	const back = wordChoice({ categories: ["tech", "gone"], level: "hard" });
	check("a saved choice comes back, minus a topic since removed", back.categories.join() === "tech" && back.level === "hard");
	check("a saved choice of nothing starts over", wordChoice({ categories: [], level: "nope" }).categories.length === SIMPLE.length);
	const p = playerChoice({ names: ["Ana", "Bo", "Cy", "Di"], spies: 2, withBlank: true });
	check("the table comes back: names, undercovers, blank", p.names.join() === "Ana,Bo,Cy,Di" && p.spies === 2 && p.withBlank);
	const blank = playerChoice(undefined);
	check("…or a blank table of three", blank.names.length === MIN_PLAYERS && blank.spies === 1 && !blank.withBlank);
	check("…and junk is not trusted",
		playerChoice({ names: [1, "A very long name indeed"], spies: -3 }).names.join() === "A very long na,," && playerChoice({ spies: -3 }).spies === 1);

	const pair = pairPool(["animals"], "hard")[0];
	const d = dealRoles(names(5), 1, false, Math.random, pair);
	check("the deal uses the pair it is given", pair.words.includes(d.civilianWord) && pair.words.includes(d.spyWord));
	check("and says which topic it came from", d.category === "Animals" && d.level === "hard", `${d.category}/${d.level}`);
}

{
	// No repeats until the pool is spent. A table that plays every week should
	// get through every pair in its topics before it meets one again.
	const pool = pairPool(["sports"], "easy");
	let seen = [];
	const dealt = [];
	for (let i = 0; i < pool.length; i++) {
		const draw = drawPair(pool, seen);
		dealt.push(pairKey(draw.pair));
		seen = draw.seen;
	}
	check("every pair comes up once before any comes up twice", new Set(dealt).size === pool.length,
		`${new Set(dealt).size} of ${pool.length}`);
	const next = drawPair(pool, seen);
	check("then the pool starts over", pool.some((p) => pairKey(p) === pairKey(next.pair)));
	check("but not with the pair just played", pairKey(next.pair) !== dealt[dealt.length - 1]);
	check("and forgets only that pool's history", next.seen.length === 1, `${next.seen.length}`);

	// Pairs dealt from other topics stay remembered while this one cycles.
	const other = pairKey(pairPool(["food"])[0]);
	const kept = drawPair(pool, [other, ...pool.map(pairKey)]);
	check("other topics' history survives a cycle", kept.seen.includes(other));

	// The history is stored on the device: it must stay bounded.
	let long = [];
	const all = pairPool(CATEGORIES.map((c) => c.id));
	for (let i = 0; i < PAIRS.length * 2 + 5; i++) long = drawPair(all, long).seen;
	check("the history never outgrows the word list", long.length <= PAIRS.length, `${long.length}`);
	check("and fits the game's storage", JSON.stringify(long).length < 32 * 1024, `${JSON.stringify(long).length} bytes`);
}

// ---------------------------------------------------------------------------
console.log("\nscores");

{
	const players = [
		{ name: "A", role: "civilian", out: false }, { name: "B", role: "civilian", out: true },
		{ name: "C", role: "spy", out: false }, { name: "D", role: "blank", out: true },
	];
	const civ = handPoints(players, "civilians");
	check("civilians all score when they win, out or not", civ.A === POINTS.civilian && civ.B === POINTS.civilian);
	check("and nobody else does", civ.C === undefined && civ.D === undefined);
	check("undercovers score on their win", JSON.stringify(handPoints(players, "spies")) === JSON.stringify({ C: POINTS.spy }));
	check("the blank scores on its guess", JSON.stringify(handPoints(players, "blank")) === JSON.stringify({ D: POINTS.blank }));
	check("the harder win pays more", POINTS.blank > POINTS.spy && POINTS.spy > POINTS.civilian);
}

// ---------------------------------------------------------------------------
console.log("\nthe deal");

{
	const { players, civilianWord, spyWord } = dealRoles(names(6), 2, true);
	check("everybody gets a role", players.length === 6);
	check("the right number of undercovers", players.filter((p) => p.role === "spy").length === 2);
	check("exactly one blank when asked for", players.filter((p) => p.role === "blank").length === 1);
	check("the rest are civilians", players.filter((p) => p.role === "civilian").length === 3);
	check("civilians all share one word",
		players.filter((p) => p.role === "civilian").every((p) => p.word === civilianWord));
	check("undercovers share the other one",
		players.filter((p) => p.role === "spy").every((p) => p.word === spyWord));
	check("the two words are different", civilianWord !== spyWord);
	check("the blank gets nothing at all",
		players.find((p) => p.role === "blank").word === null);
	check("names survive the deal", players.map((p) => p.name).join() === names(6).join());
	check("nobody starts eliminated", players.every((p) => p.out === false));
}

{
	const { players } = dealRoles(names(5), 1, false);
	check("no blank unless asked for", players.every((p) => p.role !== "blank"));
	check("one undercover, four civilians",
		players.filter((p) => p.role === "spy").length === 1
		&& players.filter((p) => p.role === "civilian").length === 4);
}

{
	// Which half of the pair the civilians get must be random. If the civilians
	// always got `pair[0]`, anybody who had seen the word list twice could work
	// out their own role from the word alone.
	const seen = new Set();
	for (let i = 0; i < 400; i++) {
		const d = dealRoles(names(4), 1, false);
		const pair = PAIRS.find((p) => p.includes(d.civilianWord));
		seen.add(pair.indexOf(d.civilianWord));
	}
	check("the civilians' word is not always the same half of the pair", seen.size === 2, [...seen].join(","));
}

{
	// Roles must move around, or the first player is always safe.
	const firstRoles = new Set();
	for (let i = 0; i < 300; i++) firstRoles.add(dealRoles(names(5), 1, false).players[0].role);
	check("the first-named player is not always a civilian", firstRoles.size === 2, [...firstRoles].join(","));
}

// ---------------------------------------------------------------------------
console.log("\nwho has won");

const table = (civ, spy, blank = 0) => [
	...Array(civ).fill({ role: "civilian" }),
	...Array(spy).fill({ role: "spy" }),
	...Array(blank).fill({ role: "blank" }),
].map((p) => ({ ...p, out: false }));

{
	check("a fresh table is undecided", winner(table(4, 1)) === null);
	check("civilians win once every undercover is out", (() => {
		const t = table(3, 1);
		t.find((p) => p.role === "spy").out = true;
		return winner(t) === "civilians";
	})());
	check("undercovers win at parity", (() => {
		const t = table(2, 2);
		return winner(t) === "spies";
	})());
	check("and when they outnumber", winner(table(1, 2)) === "spies");
	// The blank is one more person the civilians must find, so it counts toward
	// parity — but it does not win with the undercovers.
	check("a blank counts against the civilians", winner(table(2, 1, 1)) === "spies");
	check("a table with a blank is undecided while civilians lead", winner(table(4, 1, 1)) === null);
	check("civilians must clear the blank too", (() => {
		const t = table(3, 1, 1);
		t.find((p) => p.role === "spy").out = true;
		return winner(t) === null; // the blank is still in
	})());
	check("eliminated players stop counting", (() => {
		const t = table(3, 2);
		t.filter((p) => p.role === "spy").forEach((p) => (p.out = true));
		return winner(t) === "civilians";
	})());
}

// ---------------------------------------------------------------------------
console.log("\ntable sizes");

{
	// The property: after one wrong vote there must still be more civilians than
	// everybody else, or the first mistake ends the game.
	const bad = [];
	for (let n = 4; n <= MAX_PLAYERS; n++) {
		for (const blank of [false, true]) {
			if (blank && !blankAllowed(n)) continue;
			const others = maxSpies(n, blank) + (blank ? 1 : 0);
			const civilians = n - others;
			if (civilians - 1 <= others) bad.push(`${n}${blank ? "+blank" : ""}: ${civilians}v${others}`);
		}
	}
	check("every table from four up survives a wrong vote", bad.length === 0, bad.join(", "));

	check("three players is the floor", MIN_PLAYERS === 3);
	check("a blank needs six", !blankAllowed(5) && blankAllowed(6));
	check("there is always at least one undercover",
		[...Array(MAX_PLAYERS + 1).keys()].slice(MIN_PLAYERS).every((n) => maxSpies(n, false) >= 1));
	check("the default never exceeds the ceiling",
		[...Array(MAX_PLAYERS + 1).keys()].slice(MIN_PLAYERS).every(
			(n) => defaultSpies(n, false) <= maxSpies(n, false) && defaultSpies(n, true) <= maxSpies(n, true),
		));
	check("bigger tables carry more undercovers", maxOthers(12) > maxOthers(6) && maxOthers(6) > maxOthers(4));
}

// ---------------------------------------------------------------------------
console.log("\na game played out");

/**
 * Play a whole hand where the table votes at random — the worst case, and the
 * one that shows whether a game can run forever or end in a state nobody wins.
 */
function playRandom(n, spyCount, blank, rng = Math.random) {
	const { players } = dealRoles(names(n), spyCount, blank, rng);
	for (let round = 0; round < 40; round++) {
		const done = winner(players);
		if (done) return { done, rounds: round };
		const alive = players.filter((p) => !p.out);
		if (!alive.length) return { done: "nobody", rounds: round };
		alive[Math.floor(rng() * alive.length)].out = true;
	}
	return { done: "stuck", rounds: 40 };
}

{
	const outcomes = new Map();
	let stuck = 0;
	for (let i = 0; i < 600; i++) {
		const n = 4 + (i % 9);
		const blank = blankAllowed(n) && i % 3 === 0;
		const { done } = playRandom(n, maxSpies(n, blank), blank);
		if (done === "stuck" || done === "nobody") stuck++;
		outcomes.set(done, (outcomes.get(done) ?? 0) + 1);
	}
	check("every hand reaches a result", stuck === 0, `${stuck} did not`);
	check("both sides can win",
		(outcomes.get("civilians") ?? 0) > 0 && (outcomes.get("spies") ?? 0) > 0,
		[...outcomes.entries()].map(([k, v]) => `${k}:${v}`).join(" "));
	// Voting at random should mostly lose: if civilians won by luck as often as
	// not, the deduction would be doing nothing.
	const civWins = (outcomes.get("civilians") ?? 0) / 600;
	console.log(`  ·    voting at random, civilians win ${(civWins * 100).toFixed(0)}% of hands`);
	check("random voting is not a winning strategy", civWins < 0.4, `${(civWins * 100).toFixed(0)}%`);
}

// ---------------------------------------------------------------------------
console.log("\nfinding the undercover: clues or questions");

{
	// Lokesh, 2026-12-30: CLUES round the table, or QUESTIONS passed on from
	// player to player against a 1/2/3/5-minute clock.
	check("two ways to play", FIND_MODES.join() === "clues,questions");
	check("question time is 1, 2, 3 or 5 minutes", ASK_MINUTES.join() === "1,2,3,5");
	const fresh = findChoice(undefined);
	check("a new phone plays clues, with two minutes ready for questions", fresh.mode === "clues" && fresh.minutes === 2, JSON.stringify(fresh));
	const kept = findChoice({ mode: "questions", minutes: 5 });
	check("a saved choice is kept", kept.mode === "questions" && kept.minutes === 5, JSON.stringify(kept));
	const odd = findChoice({ mode: "shouting", minutes: 7 });
	check("a choice this version does not know falls back", odd.mode === "clues" && odd.minutes === 2, JSON.stringify(odd));

	const at = ["Ana", "Bo", "Cy", "Di"];
	check("the opening asker may ask anyone but themself", askable(at, "Ana").join() === "Bo,Cy,Di");
	check("whoever answered may ask anyone but themself and their asker", askable(at, "Bo", "Ana").join() === "Cy,Di");
	check("at three still in, there is always somebody to ask", askable(["Ana", "Bo", "Cy"], "Bo", "Ana").join() === "Cy");
	check("and the asker is never offered their own name, at any size",
		[...Array(MAX_PLAYERS + 1).keys()].slice(3).every((n) => {
			const t = names(n);
			return t.every((a, i) => {
				const may = askable(t, a, t[(i + 1) % n]);
				return may.length >= 1 && !may.includes(a) && !may.includes(t[(i + 1) % n]);
			});
		}));
	// A long chain at random: never stuck, never a straight bounce back.
	let bounce = 0;
	let asker = "Ana";
	let by = null;
	for (let i = 0; i < 500; i++) {
		const may = askable(at, asker, by);
		const next = may[Math.floor(Math.random() * may.length)];
		if (next === by) bounce++;
		[by, asker] = [asker, next];
	}
	check("a question never goes straight back to whoever asked it", bounce === 0, `${bounce} bounces`);
}

console.log(failures ? `\n${failures} failing\n` : "\nall passing\n");
process.exit(failures ? 1 : 0);
