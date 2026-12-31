// scripts/test-retention.mjs — lib/history.js and lib/retention.js with no
// browser: the history lines, rival records (never with people), the adaptive
// offer, the closest achievement and the share text (sanitising, limits).

const store = new Map();
globalThis.window = globalThis;
globalThis.localStorage = {
	getItem: (k) => (store.has(k) ? store.get(k) : null),
	setItem: (k, v) => store.set(k, String(v)),
	removeItem: (k) => store.delete(k),
};
const H = await import("../lib/history.js");
const R = await import("../lib/retention.js");

let failures = 0;
const check = (label, ok, detail = "") => {
	console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${!ok && detail ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
	if (!ok) failures++;
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const solve = (ms, score = null) => H.entry({ ms, solved: true, score });

console.log("\nhistory: the lines");
check("a first result says nothing", same(H.lines([], solve(5000)), []));
check("faster than every one before: your best time", same(H.lines([solve(9000), solve(8000)], solve(7000)), ["Your best time"]));
check("not the best, faster than the last 10 (and its rank)", same(H.lines([solve(1000), ...Array.from({ length: 10 }, () => solve(9000))], solve(8000)), ["Faster than your last 10", "2nd best of 12"]));
check("…never with fewer than 3 to beat", H.lines([solve(1000), solve(9000)], solve(8000)).every((l) => !l.startsWith("Faster")));
const forty = Array.from({ length: 40 }, (_, i) => solve(1000 + i * 100));
check("3rd best of 41 beside faster than the last 10", same(H.lines([solve(1000), solve(1200), ...Array.from({ length: 38 }, (_, i) => solve(2000 + i))], solve(1500)), ["Faster than your last 10", "3rd best of 41"]));
check("rank alone when a recent one was quicker", H.lines([solve(1000), solve(1200), ...Array.from({ length: 37 }, (_, i) => solve(2000 + i)), solve(1300)], solve(1500)).join() === "4th best of 41");
check("a tie with the best is not 'your best time'", !H.lines([solve(5000), solve(6000)], solve(5000)).includes("Your best time"));
check("failed attempts are not times", same(H.lines([H.entry({ ms: 100, solved: false }), solve(9000)], solve(8000)), ["Your best time"]));
check("a failure gets no time line", same(H.lines([solve(9000)], H.entry({ ms: 100, solved: false })), []));
check("a best score is said, beside the time (two lines at most)", same(H.lines([solve(9000, 10)], solve(7000, 20)), ["Your best time", "Your best score"]));
check("a score alone, with no time", same(H.lines([H.entry({ score: 5 })], H.entry({ score: 9 })), ["Your best score"]));
check("ordinals: 1st 2nd 3rd 4th 11th 12th 13th 21st 22nd 103rd", ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "103rd"].every((t, i) => H.ordinal([1, 2, 3, 4, 11, 12, 13, 21, 22, 103][i]) === t));

check("a failed attempt's score is no score to beat", same(H.lines([H.entry({ solved: false, score: 99 }), H.entry({ solved: true, score: 5 })], H.entry({ solved: true, score: 7 })), ["Your best score"]));
check("…and a failed attempt gets no 'best score'", same(H.lines([H.entry({ solved: true, score: 5 })], H.entry({ solved: false, score: 50 })), []));
check("a failed attempt's time is not in the time pool", same(H.lines([H.entry({ ms: 100, solved: false }), solve(9000)], solve(8000)), ["Your best time"]));

console.log("\nhistory: kept per game and its options");
check("no options: the game's own key", H.variantKey("sudoku", {}) === "sudoku" && H.variantKey("sudoku") === "sudoku");
check("the bots' level is not part of it", H.variantKey("c4", { botLevel: "hard" }) === "c4");
check("a board size makes its own key, stable whatever the order", H.variantKey("m", { size: 5, mode: "x" }) === H.variantKey("m", { mode: "x", size: 5 }) && H.variantKey("m", { size: 5 }) !== H.variantKey("m", { size: 9 }) && H.variantKey("m", { size: 5 }).startsWith("m#"));
NeonArcade.history.record(H.variantKey("m", { size: 5 }), { ms: 1000, solved: true });
check("a 9x9 time is not compared with a 5x5", same(NeonArcade.history.record(H.variantKey("m", { size: 9 }), { ms: 9000, solved: true }), []) && same(NeonArcade.history.record(H.variantKey("m", { size: 5 }), { ms: 800, solved: true }), ["Your best time"]));

console.log("\nhistory: the ring on this device");
for (let i = 0; i < 60; i++) NeonArcade.history.record("g", { ms: 1000 + i, solved: true });
check("only the last 50 are kept", NeonArcade.history.read("g").length === 50 && NeonArcade.history.read("g")[0].ms === 1010);
check("record returns the lines against what was there", same(NeonArcade.history.record("g", { ms: 1, solved: true }), ["Your best time"]));
store.set("neon.history", "not json");
check("a bad write reads as empty", same(NeonArcade.history.read("g"), []));
check("an entry keeps only ms, solved, score", same(H.entry({ ms: 12.4, solved: "yes", score: NaN, extra: 1 }), { ms: 12, solved: null, score: null }));

console.log("\nrivals: a record per persona");
const names = R.personaMap(["bot_a", "bot_b"], "medium");
check("personas by level: Pip, Nova, Rex first", R.persona("easy", 0) === "Pip" && R.persona("medium", 0) === "Nova" && R.persona("hard", 0) === "Rex");
check("stable: the same bots at the same level get the same names; the second bot another", names.get("bot_a") === "Nova" && names.get("bot_b") === "Vega" && R.persona("medium", 4) === "Nova 2");
check("an unknown level means Medium", R.persona("nope", 0) === "Nova");
const isBot = (id) => id.startsWith("bot_");
const duel = (first) => ({ kind: "duel", ranking: first === "me" ? [["me"], ["bot_a"]] : [["bot_a"], ["me"]] });
let all = {};
const play = (first) => (all = R.applyRivals(all, "c4", R.edges(duel(first), "me", ["bot_a"]).map(({ edge }) => ({ name: "Nova", edge }))));
for (const f of ["me", "me", "bot", "me", "bot", "bot", "me"]) play(f);
check("won 4, lost 3 against Nova", same(all.c4.Nova, [4, 3]), all);
check("lines: you lead / it leads / level", R.rivalLine("Rex", [3, 1]) === "You lead Rex 3–1" && R.rivalLine("Nova", [5, 7]) === "Nova leads 7–5" && R.rivalLine("Pip", [2, 2]) === "You and Pip are level 2–2");
check("another game keeps its own record", all.other === undefined);
check("a draw changes nothing", same(R.applyRivals(all, "c4", [{ name: "Nova", edge: 0 }]), all));
const ffa = { kind: "ffa", ranking: [["bot_a"], ["me"], ["bot_b"]] };
check("a free-for-all: beat one bot, lost to the other", same(R.edges(ffa, "me", ["bot_a", "bot_b"]).map((e) => e.edge), [-1, 1]));
check("the rival spoken of is the one played most at the table", R.pickRival({ g: { Nova: [1, 0], Vega: [4, 3] } }, "g", ["Nova", "Vega"]) === "Vega" && R.pickRival({}, "g", ["Nova", "Vega"]) === "Nova");
check("bots only: bots are the others", same(R.botsOnly(duel("me"), "me", isBot), ["bot_a"]));
check("a person at the table: never", R.botsOnly({ kind: "duel", ranking: [["me"], ["bot_a"], ["asha"]] }, "me", isBot) === null);
check("a person on this phone (a bot seat the game names, or marked) is a person", R.botsOnly({ kind: "duel", ranking: [["me"], ["bot_a"]], names: { bot_a: "Player 2" } }, "me", isBot) === null && R.botsOnly(duel("me"), "me", isBot, (id) => id === "bot_a") === null);
check("alone with nobody: no rival", R.botsOnly({ kind: "ffa", ranking: [["me"]] }, "me", isBot) === null);
// The stored path
store.clear();
const input = (bots, how = "won", r = duel("me")) => ({ game: "c4", r, me: "me", how, level: "hard", bots, names: new Map([["bot_a", "REX"], ["bot_b", "TITAN"]]), adaptive: true });
check("with people, nothing is shown or stored", same(NeonArcade.retention.afterMatch({ ...input(null) }), { rival: null, offer: null }) && store.get("neon.rivals") === undefined);
const one = NeonArcade.retention.afterMatch(input(["bot_a"]));
check("a win against Rex: 'You lead Rex 1–0', stored in neon.rivals", one.rival?.text === "You lead Rex 1–0" && JSON.parse(store.get("neon.rivals")).c4.REX[0] === 1, one);
check("keyed by the bot's real name: another table's bot is its own record", NeonArcade.retention.afterMatch({ ...input(["bot_b"], "won", { kind: "duel", ranking: [["me"], ["bot_b"]] }), names: new Map([["bot_b", "TITAN"]]) }).rival?.text === "You lead Titan 1–0");
check("a puzzle result (solved) has no rival", NeonArcade.retention.afterMatch(input(["bot_a"], "solved")).rival === null);

console.log("\nadaptive: the offer after a streak");
const run = (level, hows) => {
	let st;
	const offers = [];
	for (const h of hows) {
		const o = R.adapt(st, level, h);
		st = o.state;
		offers.push(o.offer);
	}
	return offers;
};
check("3 wins at Medium: offers Hard, on the third only", same(run("medium", ["won", "won", "won"]), [null, null, "hard"]));
check("3 wins at Easy: offers Medium", run("easy", ["won", "won", "won"])[2] === "medium");
check("3 wins at Hard: nothing above Hard", run("hard", ["won", "won", "won", "won"]).every((o) => o === null));
check("3 losses at Medium: offers Easy; at Hard, one step down: Medium", run("medium", ["lost", "lost", "lost"])[2] === "easy" && run("hard", ["lost", "lost", "lost"])[2] === "medium");
check("3 losses at Easy: nothing below Easy", run("easy", ["lost", "lost", "lost", "lost"]).every((o) => o === null));
check("two wins and a loss: no offer", run("medium", ["won", "won", "lost", "won"]).every((o) => o === null));
check("a draw ends the streak", run("medium", ["won", "won", "drawn", "won"]).every((o) => o === null));
check("never twice for the same streak: the fourth and fifth win say nothing", same(run("medium", ["won", "won", "won", "won", "won"]), [null, null, "hard", null, null]));
check("a new streak after a break is offered again", same(run("medium", ["won", "won", "won", "lost", "won", "won", "won"]).filter(Boolean), ["hard", "hard"]));
check("a loss streak after a win streak was offered is its own", same(run("medium", ["won", "won", "won", "lost", "lost", "lost"]).filter(Boolean), ["hard", "easy"]));
check("a level changed elsewhere starts the count again", R.adapt({ l: "easy", w: 2, x: 0, o: false }, "medium", "won").state.w === 1);
store.clear();
const nodes = [];
for (let i = 0; i < 4; i++) nodes.push(NeonArcade.retention.afterMatch({ ...input(["bot_a"]), level: "medium" }).offer);
check("stored per game: 3 wins offers Hard once, over four matches", same(nodes, [null, null, "hard", null]), nodes);
NeonArcade.retention.setLevel("c4", "hard");
check("taking it sets the remembered botLevel in neon.options and resets the count", JSON.parse(store.get("neon.options")).c4.botLevel === "hard" && JSON.parse(store.get("neon.adapt")).c4 === undefined);
store.set("neon.options", JSON.stringify({ c4: { turnTimer: 30 } }));
NeonArcade.retention.setLevel("c4", "easy");
check("…keeping the game's other options", same(JSON.parse(store.get("neon.options")).c4, { turnTimer: 30, botLevel: "easy" }));
check("a game without botLevels (adaptive off) gets no offer", NeonArcade.retention.afterMatch({ ...input(["bot_a"]), adaptive: false }).offer === null);

store.clear();
const seed = () => {
	for (let i = 0; i < 2; i++) NeonArcade.retention.afterMatch({ ...input(["bot_a"]), level: "medium" });
};
seed();
NeonArcade.retention.afterMatch({ ...input(null, "lost", { kind: "duel", ranking: [["asha"], ["me"]] }), level: "medium" });
check("a competitive result against people resets the streak", JSON.parse(store.get("neon.adapt")).c4 === undefined);
check("…so the next bots-only win is the first of a new streak, not the third", NeonArcade.retention.afterMatch({ ...input(["bot_a"]), level: "medium" }).offer === null);
check("a puzzle or co-op result against nobody leaves the streak alone", (seed(), NeonArcade.retention.afterMatch({ ...input(null, "solved"), level: "medium" }), JSON.parse(store.get("neon.adapt")).c4 !== undefined));
store.clear();
seed();
check("an abandon since the last result breaks the streak", NeonArcade.retention.afterMatch({ ...input(["bot_a"]), level: "medium", abandoned: 1 }).offer === null && R.adapt({ l: "medium", w: 2, x: 0, o: false, ab: 0 }, "medium", "won", 1).state.w === 1);
check("…and no abandon: the third win offers", R.adapt({ l: "medium", w: 2, x: 0, o: false, ab: 1 }, "medium", "won", 1).offer === "hard");

console.log("\nclosest achievement");
const A = [
	{ id: "far", title: "Far Off", count: 100 },
	{ id: "sharp", title: "Sharp Eye", count: 10 },
	{ id: "done", title: "Done", count: 5 },
	{ id: "row", title: "Hot Streak", streak: 5 },
];
const st = { a: { done: 1 }, p: { far: 10, sharp: 9, done: 5, row: 4 } };
check("the nearest by fraction, with what is left", R.closest(A, st)?.id === "sharp" && R.closest(A, st).text === "1 more to go for Sharp Eye", R.closest(A, st));
check("the streak wording: '1 more in a row for Hot Streak'", R.closest([A[3]], st)?.text === "1 more in a row for Hot Streak");
check("hidden when none is half way", R.closest([A[0]], st) === null && R.closest([], st) === null && R.closest(undefined, st) === null);
check("an earned one is never offered", R.closest([A[2]], st) === null);
check("days: reads the run as it stands", R.closest([{ id: "w", title: "Week", days: 7 }], { p: { w: { last: 1e9, cur: 6, best: 6 } } }, (p) => p.cur)?.text === "1 more day for Week");

console.log("\nshare text");
const url = "https://x.test/games/?game=wordle";
const text = R.shareText({ title: "Guess the Word", how: "solved", ms: 83000, streak: R.streakLine("solved", { solveStreak: 4 }), url });
check("title, solved in a time, streak line and the link, in that order", text === `Guess the Word · Solved in 1:23\n🔥 4 in a row\n${url}`, text);
check("lost has no time; a draw reads Drew", R.shareText({ title: "T", how: "lost", ms: 5000, url }).split("\n")[0] === "T · Lost" && R.shareText({ title: "T", how: "drawn", url }).startsWith("T · Drew"));
check("streak lines: wins, solves, then days; none for a run of one", R.streakLine("won", { streak: 3 }) === "🔥 3 in a row" && R.streakLine("won", { streak: 1 }, 4) === "📅 4 days in a row" && R.streakLine("won", { streak: 1 }, 1) === "");
check("the game's own block sits between the streak and the link", R.shareText({ title: "T", how: "won", own: "🟩🟨⬛\n🟩🟩🟩", url }).split("\n").slice(1, 3).join("|") === "🟩🟨⬛|🟩🟩🟩");
check("no tracking parameters: the link is only ?game=", !/utm_|[?&](?!game=)\w+=/.test(text.split("\n").pop()));
const dirty = R.cleanShare("ok\u0000\u0007 line‮\r\nsee https://evil.test/?utm_source=x here\n\n\n");
check("sanitised: control and bidi characters, links and trailing blank lines go", dirty === "ok line\nsee here", JSON.stringify(dirty));
for (const [what, bad] of [["a link with a glued prefix", "Xhttps://evil.com/a"], ["a bare domain path", "evil.com/x"], ["a shortener", "bit.ly/abc"], ["a javascript: url", "javascript:alert(1)"], ["a protocol-relative link", "//evil.com"], ["an address", "me@evil.com"], ["a link split by a zero-width space", "ev\u200bil.com"], ["a link split by a soft hyphen", "evil\u00ad.com/x"]]) {
	check(`allowlist: ${what} is dropped`, R.cleanShare(`ok ${bad} fine`) === "ok fine", JSON.stringify(R.cleanShare(`ok ${bad} fine`)));
}
check("allowlist: line and paragraph separators, BOM, soft hyphen, Arabic mark, word joiners are dropped", R.cleanShare("a\u2028b\u2029c\ufeffd\u00ade\u061cf\u2060g\u2061h\u2062i\u2063j\u2064k") === "abcdefghijk");
check("allowlist: tag characters (U+E0000-E007F) are dropped", R.cleanShare("t\u{e0041}\u{e0067}\u{e007f}x") === "tx");
check("allowlist: a joiner or selector alone is dropped, inside an emoji sequence kept", R.cleanShare("a\u200db\ufe0f") === "ab" && R.cleanShare("👨\u200d👩\u200d👧 ❤\ufe0f 1\ufe0f\u20e3") === "👨\u200d👩\u200d👧 ❤\ufe0f 1\ufe0f\u20e3");
check("allowlist: numbers, times and scores survive (3:21, 4/6, 12.5, 80%)", R.cleanShare("3:21 4/6 12.5 80% done.") === "3:21 4/6 12.5 80% done.");
check("allowlist: letters of other scripts and accents survive; fancy spaces become plain", R.cleanShare("Café 日本語\u00a0x\u3000y") === "Café 日本語 x y");
check("the title is cleaned too: one line, no link, 60 characters", R.cleanTitle("Evil\ngame evil.com/x \u202e") === "Evil game" && R.cleanTitle("evil.com", "fallback") === "fallback" && R.cleanTitle("x".repeat(100)).length === 60 && R.shareText({ title: "Hi bit.ly/x", how: "won", url }).startsWith("Hi · Won"));
check("not a string: nothing", R.cleanShare(null) === "" && R.cleanShare({}) === "" && R.cleanShare(5) === "");
check("limited to 8 lines", R.cleanShare(Array.from({ length: 20 }, (_, i) => `l${i}`).join("\n")).split("\n").length === 8);
check("limited to 400 characters, an emoji never split", [...R.cleanShare("🟩".repeat(1000))].length === 400 && !/�|[\ud800-\udbff](?![\udc00-\udfff])/.test(R.cleanShare("🟩".repeat(1000))));
check("the whole block, then, is still the head, streak, block, link", R.shareText({ title: "T", how: "won", own: "x".repeat(900), url }).split("\n").length === 3);

if (failures) {
	console.error(`\n${failures} failed`);
	process.exit(1);
}
console.log("\nok");
