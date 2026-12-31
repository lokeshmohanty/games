// scripts/test-stats.mjs — lib/stats.js with no browser: how a result reads
// for each kind of game, that a repeated report counts once and a rematch
// counts again, streaks, bots vs people, favourites and recently played.

import { readFileSync } from "node:fs";

const store = new Map();
globalThis.window = globalThis;
globalThis.localStorage = {
	getItem: (k) => (store.has(k) ? store.get(k) : null),
	setItem: (k, v) => store.set(k, String(v)),
	removeItem: (k) => store.delete(k),
};
new Function(readFileSync(new URL("../lib/stats.js", import.meta.url), "utf8"))();
const S = globalThis.NeonArcade.stats;

let failures = 0;
const check = (label, ok, detail = "") => {
	console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${!ok && detail ? ` — ${detail}` : ""}`);
	if (!ok) failures++;
};

console.log("\nstats: what a result means for me");
check("a duel I won", S.outcome({ kind: "duel", ranking: [["me"], ["bot_1"]] }, "me") === "won");
check("a duel I lost", S.outcome({ kind: "duel", ranking: [["x"], ["me"]] }, "me") === "lost");
check("a draw: everyone in one slot", S.outcome({ kind: "duel", ranking: [["me", "x"]] }, "me") === "drawn");
check("a duel whose other side left: I won alone", S.outcome({ kind: "duel", ranking: [["me"]] }, "me") === "won");
check("a shared first place in a free-for-all is a win", S.outcome({ kind: "ffa", ranking: [["a", "me"], ["c"]] }, "me") === "won");
check("my team lost", S.outcome({ kind: "teams", ranking: [["a", "b"], ["me", "c"]] }, "me") === "lost");
// A side everyone left keeps its place as an empty slot (Bubble Rush): the
// side still here won or lost by it, never drew.
check("my team lost to a side that has left (an empty first place)", S.outcome({ kind: "teams", ranking: [[], ["me", "c"]] }, "me") === "lost");
check("my team won against a side that has left (an empty last place)", S.outcome({ kind: "teams", ranking: [["me", "c"], []] }, "me") === "won");
check("…and an empty place is well-formed", S.valid({ kind: "teams", ranking: [[], ["me"]] }));
check("co-op with no `solved` is played, not won (older games)", S.outcome({ kind: "coop", ranking: [["me", "x"]] }, "me") === "played");
check("co-op solved / failed", S.outcome({ kind: "coop", ranking: [["me"]], solved: true }, "me") === "solved" && S.outcome({ kind: "coop", ranking: [["me"]], solved: false }, "me") === "failed");
check("a puzzle alone in an ffa result: solved / failed by `solved`, won when it says nothing", S.outcome({ kind: "ffa", ranking: [["me"]], solved: true }, "me") === "solved" && S.outcome({ kind: "ffa", ranking: [["me"]], solved: false }, "me") === "failed" && S.outcome({ kind: "ffa", ranking: [["me"]] }, "me") === "won");
check("a puzzle against bots only reads `solved` too; against a person it does not", S.outcome({ kind: "ffa", ranking: [["me"], ["bot_1"]], solved: false }, "me") === "failed" && S.outcome({ kind: "ffa", ranking: [["me"], ["bot_1"]], names: { bot_1: "P2" }, solved: false }, "me") === "won" && S.outcome({ kind: "duel", ranking: [["me"], ["x"]], solved: true }, "me") === "won");
check("a non-boolean `solved` is ignored", S.outcome({ kind: "coop", ranking: [["me"]], solved: "yes" }, "me") === "played");
check("a one-phone game stays played whatever it says", S.outcome({ kind: "local", ranking: [["me"]], solved: true }, "me") === "played");
check("a one-phone game is played", S.outcome({ kind: "local", ranking: [["me"]] }, "me") === "played");
check("a spectator gets nothing", S.outcome({ kind: "duel", ranking: [["a"], ["b"]] }, "me") === null);

console.log("\nstats: validation");
check("a malformed result is refused", !S.valid({ kind: "duel", ranking: "me" }) && !S.valid({ kind: "chess", ranking: [["a"]] }));
check("…and a well-formed one is not", S.valid({ kind: "ffa", ranking: [["a"], ["b", "c"]] }));
check("record() ignores what is not valid", S.record("g", { kind: "duel" }, { me: "me" }) === null);

console.log("\nstats: counting");
const isBot = (id) => id.startsWith("bot_");
check("a win is counted", S.record("connect4", { kind: "duel", ranking: [["me"], ["bot_1"]] }, { me: "me", key: "r1|1|a" }) === "won");
check("the same report again is not", S.record("connect4", { kind: "duel", ranking: [["me"], ["bot_1"]] }, { me: "me", key: "r1|1|a" }) === null);
check("a rematch with the same ending is", S.record("connect4", { kind: "duel", ranking: [["me"], ["bot_1"]] }, { me: "me", key: "r1|2|a" }) === "won");
S.record("connect4", { kind: "duel", ranking: [["p2"], ["me"]] }, { me: "me", key: "r1|3|b", isBot });
let c4 = S.read().connect4;
check("played / won / lost", c4.played === 3 && c4.won === 2 && c4.lost === 1, JSON.stringify(c4));
check("against bots / against people", c4.vsBots === 2 && c4.vsPeople === 1, JSON.stringify(c4));
S.record("fission", { kind: "ffa", ranking: [["me"], ["bot_1"], ["bot_2"]], names: { bot_1: "Player 2", bot_2: "Player 3" } }, { me: "me", key: "f|1", isBot });
S.record("fission", { kind: "ffa", ranking: [["me"], ["bot_1"], ["bot_2"]], names: { bot_2: "Player 3" } }, { me: "me", key: "f|2", isBot });
S.record("fission", { kind: "ffa", ranking: [["me"], ["bot_1"], ["bot_2"]] }, { me: "me", key: "f|3", isBot });
const fi = S.read().fission;
check("people on this phone are not bots: only the all-bot match counts against bots", fi.played === 3 && fi.vsBots === 1 && fi.vsPeople === 2 && JSON.stringify(fi.byBots) === '{"2":[1,1]}', JSON.stringify(fi));
check("a loss ends the streak, the best is kept", c4.streak === 0 && c4.best === 2, JSON.stringify(c4));
S.record("neon-survival-mp", { kind: "coop", ranking: [["me"]], scores: { me: 40 } }, { me: "me", key: "s|1" });
S.record("neon-survival-mp", { kind: "coop", ranking: [["me"]], scores: { me: 25 } }, { me: "me", key: "s|2" });
const ns = S.read()["neon-survival-mp"];
check("co-op keeps the best score", ns.played === 2 && ns.bestScore === 40 && ns.won === 0, JSON.stringify(ns));
check("a spectator's report counts nothing", S.record("connect4", { kind: "duel", ranking: [["a"], ["b"]] }, { me: "me", key: "x" }) === null);

console.log("\nstats: solving, streaks of days, leaving (2026-12-31)");
{
	const day = (n, h = 12) => new Date(2026, 0, n, h).getTime(); // local noon on 2026-01-n
	const solve = (st, g, how, n) => S.apply(st, g, { kind: "coop", ranking: [["me"]], solved: how }, "me", isBot, day(n));
	let st = {};
	st = solve(st, "sudoku", true, 1);
	st = solve(st, "sudoku", true, 1);
	st = solve(st, "sudoku", false, 1);
	st = solve(st, "sudoku", true, 1);
	let r = st.sudoku;
	check("solved / failed counts, and a fail ends the solved-in-a-row", r.solved === 3 && r.failed === 1 && r.solveStreak === 1 && r.bestSolve === 2 && r.played === 4 && r.won === 0 && r.streak === 0, JSON.stringify(r));
	st = S.apply(st, "sudoku", { kind: "coop", ranking: [["me"]] }, "me", isBot, day(1));
	check("an old coop result (no `solved`) is played: touches neither streak", st.sudoku.played === 5 && st.sudoku.solveStreak === 1 && st.sudoku.solved === 3);
	const coop = S.apply({}, "gm", { kind: "coop", ranking: [["me"], ["bot_1"]], solved: true }, "me", isBot, day(1)).gm;
	check("coop with bots is not a win, and not in byBots", coop.solved === 1 && coop.won === 0 && JSON.stringify(coop.byBots) === "{}" && coop.vsBots === 1, JSON.stringify(coop));
	const comp = S.apply({}, "gm", { kind: "duel", ranking: [["me"], ["bot_1"]] }, "me", isBot, day(1)).gm;
	check("a competitive win against bots is in byBots", JSON.stringify(comp.byBots) === '{"1":[1,1]}');

	// the day streak: consecutive local days, per game
	let d = {};
	for (const n of [1, 2, 3]) d = S.apply(d, "g", { kind: "duel", ranking: [["me"], ["bot_1"]] }, "me", isBot, day(n));
	check("three days running: 3, best 3", d.g.dayStreak === 3 && d.g.bestDays === 3 && d.g.lastDay === S.dayOf(day(3)), JSON.stringify(d.g));
	d = S.apply(d, "g", { kind: "duel", ranking: [["me"], ["bot_1"]] }, "me", isBot, day(3, 20));
	check("twice in a day is one day", d.g.dayStreak === 3);
	check("read the next day it still stands (yesterday counts)", S.runNow(d.g.dayStreak, d.g.lastDay, day(4)) === 3);
	check("read two days on, with a day missed, it is 0 — without any new result", S.runNow(d.g.dayStreak, d.g.lastDay, day(5)) === 0 && d.g.bestDays === 3);
	d = S.apply(d, "g", { kind: "duel", ranking: [["me"], ["bot_1"]] }, "me", isBot, day(6));
	check("the next result after a gap starts again at 1, best kept", d.g.dayStreak === 1 && d.g.bestDays === 3);
	check("a local-day boundary, not 24 hours: 23:30 then 00:30 are two days", S.apply(S.apply({}, "g", { kind: "local", ranking: [["me"]] }, "me", isBot, day(1, 23)), "g", { kind: "local", ranking: [["me"]] }, "me", isBot, day(2, 0)).g.dayStreak === 2);

	// live storage: the getters and the platform-wide streak
	const realNow = Date.now;
	let clock = day(10);
	Date.now = () => clock;
	try {
		S.record("daygame", { kind: "coop", ranking: [["me"]], solved: true }, { me: "me", key: "dg|1" });
		clock = day(11);
		S.record("other-daygame", { kind: "duel", ranking: [["me"], ["bot_1"]] }, { me: "me", key: "dg|2", isBot });
		check("the platform-wide streak counts a day with any game", S.daily(clock).cur === 2 && S.daily(clock).best === 2, JSON.stringify(S.daily(clock)));
		check("…each game's own streak counts only its days", S.dayStreak("daygame", clock) === 1 && S.dayStreak("other-daygame", clock) === 1);
		check("…and decays on read: still 2 the day after, 0 two days after (nothing written)", S.daily(day(12)).cur === 2 && S.daily(day(13)).cur === 0 && S.daily(day(13)).best === 2 && S.dayStreak("daygame", day(13)) === 0);
		check("…the record is in neon.daily", JSON.parse(store.get("neon.daily")).cur === 2);

		// leaving a live match
		const rec = () => S.read().leaver ?? {};
		clock = day(20);
		S.matchLive({ gameId: "leaver", run: "R1", match: 0, solo: false, kind: "duel", me: "me" });
		check("a live match leaves a marker", S.pending()?.gameId === "leaver" && S.pending().run === "R1" && S.pending().solo === false);
		check("a reload resuming the same run is not an abandon", (S.matchLive({ gameId: "leaver", run: "R1", match: 0, solo: false, kind: "duel", me: "me" }), (rec().played ?? 0) === 0 && !!S.pending()));
		check("a result for that run clears it", (S.record("leaver", { kind: "duel", ranking: [["me"], ["bot_1"]], match: 0 }, { me: "me", key: "R1|0|x", isBot, run: "R1" }), S.pending() === null && rec().won === 1 && rec().streak === 1));
		check("…so leaving after the result is nothing", S.abandonLive() === null && rec().played === 1);
		S.matchLive({ gameId: "leaver", run: "R1", match: 1, solo: false, kind: "duel", me: "me" });
		check("leaving a live competitive match is a loss that ends the win streak (best kept)", S.abandonLive() === "lost" && rec().lost === 1 && rec().abandoned === 1 && rec().played === 2 && rec().streak === 0 && rec().best === 1 && rec().won === 1 && S.pending() === null, JSON.stringify(rec()));
		check("…twice is once", S.abandonLive() === null && rec().abandoned === 1);
		S.matchLive({ gameId: "leaver", run: "R1", match: 1, solo: false, kind: "duel", me: "me" });
		check("…even if the same match is marked live again afterwards (seen key)", S.abandonLive() === null && rec().abandoned === 1 && S.pending() === null);
		S.matchLive({ gameId: "puz", run: "R2", match: 0, solo: true, kind: "coop", me: "me" });
		S.record("puz", { kind: "coop", ranking: [["me"]], solved: true, match: 0 }, { me: "me", key: "R2|0|x", run: "R2" });
		S.matchLive({ gameId: "puz", run: "R2", match: 1, solo: true, kind: "coop", me: "me" });
		check("leaving a live solo match is a fail that ends the solved-in-a-row, never a win or a solve", S.abandonLive() === "failed" && S.read().puz.failed === 1 && S.read().puz.solved === 1 && S.read().puz.solveStreak === 0 && S.read().puz.bestSolve === 1 && S.read().puz.won === 0 && S.read().puz.abandoned === 1, JSON.stringify(S.read().puz));
		S.matchLive({ gameId: "leaver", run: "R3", match: 0, solo: false, kind: "duel", me: "me" });
		S.matchLive({ gameId: "puz", run: "R4", match: 0, solo: true, kind: "coop", me: "me" });
		check("another game starting finds the old marker unresolved: counted as left", S.read().leaver.abandoned === 2 && S.pending().gameId === "puz");
		S.matchLive({ gameId: "puz", run: "R5", match: 0, solo: true, kind: "coop", me: "me" });
		check("…and so does the same game in a new run", S.read().puz.abandoned === 2 && S.pending().run === "R5");
		check("a marker renewed a minute ago is not swept; ten minutes silent is", S.sweepPending(clock + 60_000) === null && S.pending() !== null && S.sweepPending(clock + 11 * 60_000) === "failed" && S.pending() === null && S.read().puz.abandoned === 3);
		S.matchLive({ gameId: "puz", run: "R6", match: 0, solo: true, kind: "coop", me: "me" });
		S.forgetLive();
		check("a match ended by someone else is forgotten, not counted", S.pending() === null && S.read().puz.abandoned === 3);
		const before = JSON.stringify(S.read().puz);
		S.matchLive({ gameId: "puz", run: "R7", match: 0, solo: true, kind: "local", me: "me" });
		check("a one-phone game has no match to leave", S.pending() === null && JSON.stringify(S.read().puz) === before);
	} finally {
		Date.now = realNow;
	}

	// merging an account's copy
	localStorage.setItem("neon.stats", JSON.stringify({ mg: { ...{ played: 5, won: 1, solved: 2, failed: 1, solveStreak: 2, bestSolve: 2, abandoned: 1, dayStreak: 1, bestDays: 3, lastDay: 100, last: 1000, streak: 1, best: 1 } } }));
	S.mergeIn("mg", { played: 4, won: 3, solved: 5, failed: 0, solveStreak: 5, bestSolve: 5, abandoned: 0, dayStreak: 4, bestDays: 4, lastDay: 101, last: 2000, streak: 3, best: 3 });
	let m = S.read().mg;
	check("mergeIn: counts and bests the larger", m.played === 5 && m.won === 3 && m.solved === 5 && m.failed === 1 && m.bestSolve === 5 && m.abandoned === 1 && m.bestDays === 4 && m.best === 3, JSON.stringify(m));
	check("…current streaks from the side played later", m.solveStreak === 5 && m.streak === 3 && m.dayStreak === 4 && m.lastDay === 101);
	S.mergeIn("mg", { played: 1, solveStreak: 0, streak: 0, dayStreak: 9, lastDay: 50, last: 10 });
	m = S.read().mg;
	check("…and not from an older side", m.solveStreak === 5 && m.streak === 3 && m.dayStreak === 4);
}

console.log("\nstats: favourites and recently played");
check("a star toggles on", S.toggleFav("connect4") === true && S.isFav("connect4"));
check("…and off", S.toggleFav("connect4") === false && !S.isFav("connect4"));
for (const g of ["a", "b", "c", "a"]) S.played(g);
check("recent: newest first, no repeats", S.recent().join() === "a,c,b", S.recent().join());
for (let i = 0; i < 15; i++) S.played(`g${i}`);
check("recent keeps ten", S.recent().length === 10);
check("favourites merge without duplicates", S.mergeFavs(["a", "b"], ["b", "c"]).join() === "a,b,c");
check("a contributor and a collection are favourites too, beside the games", S.favId.contributor("ada") === "contributor:ada" && S.favId.collection("ada/minis") === "collection:ada/minis" && S.toggleFav(S.favId.collection("ada/minis")) && S.isFav("collection:ada/minis") && !S.isFav("ada/minis"));
check("…told apart from games' plain ids", S.isGameFav("connect4") && S.isGameFav("ada/chess") && !S.isGameFav("contributor:ada") && !S.isGameFav("collection:ada/minis"));
check("an External Game is ext:<id>, never a game's id", S.favId.external("florr") === "ext:florr" && !S.isGameFav("ext:florr") && S.toggleFav("ext:florr") && S.isFav("ext:florr") && !S.isFav("florr"));
S.toggleFav("ext:florr");

console.log("\nstats: shortcuts");
{
	const ok = (n, u) => S.shortcut(n, u);
	check("http and https are kept", ok("A", "https://a.example/x").url === "https://a.example/x" && ok("B", "http://b.example/").url === "http://b.example/");
	check("no scheme: https://", ok("", "florr.io").url === "https://florr.io/" && ok("", "localhost:8080/x").url === "https://localhost:8080/x", ok("", "localhost:8080/x"));
	const bad = ["javascript:alert(1)", " JavaScript:alert(1)", "data:text/html,<b>x</b>", "file:///etc/passwd", "vbscript:x", "blob:https://a.example/1", "ftp://a.example/", "", "   ", "https://"].filter((u) => !ok("x", u).error);
	check("javascript:, data:, file:, blob:, ftp: and nothing are refused", bad.length === 0, JSON.stringify(bad));
	check("trimmed, the name capped at 40, a missing name is the host", ok("  " + "n".repeat(60) + "  ", "  https://www.site.example/  ").name.length === 40 && ok("", "https://www.site.example/").name === "site.example" && ok("", "  https://site.example  ").url === "https://site.example/");
	check("an add, an edit, one per address", S.saveShortcut("One", "https://one.example/").ok && S.saveShortcut("Again", "https://one.example/").error && S.saveShortcut("Uno", "https://uno.example/", "https://one.example/").ok && S.shortcuts().map((x) => x.name).join() === "Uno");
	check("a javascript: shortcut is never saved", !!S.saveShortcut("x", "javascript:alert(1)").error && S.shortcuts().length === 1);
	for (let i = 0; i < 30; i++) S.saveShortcut(`s${i}`, `https://s${i}.example/`);
	check(`at most ${S.SHORTCUTS_MAX}`, S.shortcuts().length === S.SHORTCUTS_MAX);
	S.removeShortcut("https://uno.example/");
	check("removed", !S.shortcuts().some((x) => x.url === "https://uno.example/"));
	S.setShortcuts([]);
	const m = S.mergeShortcuts([{ name: "Mine", url: "https://a.example/" }], [{ name: "Theirs", url: "https://a.example/" }, { name: "B", url: "https://b.example/" }, { name: "X", url: "javascript:alert(1)" }]);
	check("merging: this device's first, one per address, junk dropped", m.map((x) => x.name).join() === "Mine,B", JSON.stringify(m));
	localStorage.setItem("neon.shortcuts", JSON.stringify([{ name: "x", url: "javascript:alert(1)" }, "junk", { name: "ok", url: "https://ok.example/" }]));
	check("a tampered store reads as only its good ones", S.shortcuts().map((x) => x.url).join() === "https://ok.example/");
	S.setShortcuts([]);
}
S.toggleFav("collection:ada/minis");
let heard = 0;
const off = S.onChange(() => heard++);
S.toggleFav("x");
off();
S.toggleFav("x");
check("listeners hear a change, and can stop", heard === 1);

console.log(failures ? `\n${failures} stats check(s) failed` : "\nall stats checks passed");
process.exit(failures ? 1 : 0);
