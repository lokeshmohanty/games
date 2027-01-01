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
check("a duel whose other side left and the game played on alone: played, not won", S.outcome({ kind: "duel", ranking: [["me"]] }, "me") === "played" && S.outcome({ kind: "ffa", ranking: [["me"], []] }, "me") === "played");
check("…but a real other seat in the ranking is a real win, and a shared slot still a draw", S.outcome({ kind: "duel", ranking: [["me"], ["pal"]] }, "me") === "won" && S.outcome({ kind: "duel", ranking: [["me", "pal"]] }, "me") === "drawn");
check("…and played alone counts played only: no win, no streak, no vs counts", (() => { const a = S.apply({}, "alone", { kind: "duel", ranking: [["me"]] }, "me").alone; return a.played === 1 && a.won === 0 && a.streak === 0 && a.vsBots === 0 && a.vsPeople === 0; })());
check("a shared first place in a free-for-all is a win", S.outcome({ kind: "ffa", ranking: [["a", "me"], ["c"]] }, "me") === "won");
check("my team lost", S.outcome({ kind: "teams", ranking: [["a", "b"], ["me", "c"]] }, "me") === "lost");
// A side everyone left keeps its place as an empty slot (Bubble Rush): the
// side still here won or lost by it, never drew.
check("my team lost to a side that has left (an empty first place)", S.outcome({ kind: "teams", ranking: [[], ["me", "c"]] }, "me") === "lost");
check("my team won against a side that has left (an empty last place)", S.outcome({ kind: "teams", ranking: [["me", "c"], []] }, "me") === "won");
check("…and an empty place is well-formed", S.valid({ kind: "teams", ranking: [[], ["me"]] }));
check("co-op with no `solved` is played, not won (older games)", S.outcome({ kind: "coop", ranking: [["me", "x"]] }, "me") === "played");
check("co-op solved / failed", S.outcome({ kind: "coop", ranking: [["me"]], solved: true }, "me") === "solved" && S.outcome({ kind: "coop", ranking: [["me"]], solved: false }, "me") === "failed");
check("a puzzle alone in an ffa result: solved / failed by `solved`, won when it says nothing", S.outcome({ kind: "ffa", ranking: [["me"]], solved: true }, "me") === "solved" && S.outcome({ kind: "ffa", ranking: [["me"]], solved: false }, "me") === "failed" && S.outcome({ kind: "ffa", ranking: [["me"]] }, "me") === "played");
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
	store.delete("neon.daily"); // earlier checks played in real time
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
		const live = (o) => S.matchLive({ kind: "duel", bots: 1, people: 0, me: "me", ...o });
		clock = day(20);
		live({ gameId: "leaver", run: "R0", match: 0 });
		check("a game with no result yet is not tracked (it may never send one)", S.pending() === null);
		S.record("leaver", { kind: "duel", ranking: [["me"], ["bot_1"]], match: 0 }, { me: "me", key: "R0|0|x", isBot, run: "R0" });
		live({ gameId: "leaver", run: "R1", match: 0 });
		check("a live match leaves a marker, tagged with this page", S.pending()?.gameId === "leaver" && S.pending().run === "R1" && S.pending().bots === 1 && !!S.pageId && Object.keys(JSON.parse(store.get("neon.pending")))[0] === S.pageId);
		check("a reload resuming the same run is not an abandon", (live({ gameId: "leaver", run: "R1", match: 0 }), rec().played === 1 && !!S.pending()));
		check("a result for that run clears it", (S.record("leaver", { kind: "duel", ranking: [["me"], ["bot_1"]], match: 0 }, { me: "me", key: "R1|0|x", isBot, run: "R1" }), S.pending() === null && rec().won === 2 && rec().streak === 2 && rec().played === 2));
		check("…so leaving after the result is nothing", S.abandonLive() === null && rec().played === 2);
		live({ gameId: "leaver", run: "R1", match: 1 });
		S.record("leaver", { kind: "duel", ranking: [["me"], ["bot_1"]], match: 0 }, { me: "me", key: "R1|0|late", isBot, run: "R1" });
		check("a late result for match 0 does not clear match 1's marker", S.pending()?.match === 1);
		check("leaving a live competitive match is a loss that ends the win streak (best kept), counted against bots", S.abandonLive() === "lost" && rec().lost === 1 && rec().abandoned === 1 && rec().played === 4 && rec().streak === 0 && rec().best === 3 && rec().vsBots === 4 && JSON.stringify(rec().byBots) === '{"1":[4,3]}' && S.pending() === null, JSON.stringify(rec()));
		check("…twice is once", S.abandonLive() === null && rec().abandoned === 1);
		live({ gameId: "leaver", run: "R1", match: 1 });
		check("…even if the same match is marked live again afterwards (seen key)", S.abandonLive() === null && rec().abandoned === 1);
		live({ gameId: "leaver", run: "R8", match: 0, bots: 0, people: 2 });
		S.abandonLive();
		check("against people it is vsPeople, not byBots", rec().vsPeople === 1 && JSON.stringify(rec().byBots) === '{"1":[4,3]}', JSON.stringify(rec()));

		live({ gameId: "leaver", run: "R5", match: 0 });
		S.record("leaver", { kind: "duel" }, { me: "me", run: "R5" });
		check("a malformed or spectator report still ends the live match it names", S.pending() === null);
		// a puzzle game: failed; a game that never says `solved`: played only
		S.record("puz", { kind: "coop", ranking: [["me"]], solved: true, match: 0 }, { me: "me", key: "R2|0|x", run: "R2" });
		check("a result with a boolean `solved` marks the game a puzzle", S.read().puz.puzzle === true && !S.read().leaver.puzzle);
		S.matchLive({ gameId: "puz", run: "R2", match: 1, kind: "coop", bots: 0, people: 0, me: "me" });
		check("leaving a puzzle is a fail that ends the solved-in-a-row, never a win or a solve", S.abandonLive() === "failed" && S.read().puz.failed === 1 && S.read().puz.solved === 1 && S.read().puz.solveStreak === 0 && S.read().puz.bestSolve === 1 && S.read().puz.won === 0 && S.read().puz.lost === 0 && S.read().puz.abandoned === 1, JSON.stringify(S.read().puz));
		S.record("endless", { kind: "coop", ranking: [["me"]], scores: { me: 9 }, match: 0 }, { me: "me", key: "E|0", run: "E" });
		S.matchLive({ gameId: "endless", run: "E", match: 1, kind: "coop", bots: 0, people: 0, me: "me" });
		check("leaving a game that never says `solved` counts abandoned only (no played, no day): no fail, no loss", S.abandonLive() === "played" && S.read().endless.played === 1 && S.read().endless.abandoned === 1 && S.read().endless.failed === 0 && S.read().endless.lost === 0 && S.read().endless.solved === 0);
		S.record("racer", { kind: "ffa", ranking: [["me"], ["bot_1"]], solved: false, match: 0 }, { me: "me", key: "RC|0", isBot, run: "RC" });
		S.matchLive({ gameId: "racer", run: "RC", match: 1, kind: "ffa", bots: 1, people: 0, me: "me" });
		check("a puzzle played against bots only reads the way outcome() does: failed", S.abandonLive() === "failed");
		S.matchLive({ gameId: "racer", run: "RC", match: 2, kind: "ffa", bots: 0, people: 1, me: "me" });
		check("…against a person it is a loss", S.abandonLive() === "lost");

		// markers of several pages
		const mine = () => JSON.parse(store.get("neon.pending") ?? "{}");
		live({ gameId: "leaver", run: "R3", match: 0 });
		const m1 = mine();
		const foreign = { gameId: "leaver", run: "RX", match: 0, kind: "duel", bots: 1, people: 0, me: "me", at: Date.now() };
		store.set("neon.pending", JSON.stringify({ ...m1, otherTab: foreign }));
		S.forgetLive();
		check("forgetLive removes this page's marker only; another tab's stays", !mine()[S.pageId] && !!mine().otherTab);
		live({ gameId: "puz", run: "R2", match: 2, kind: "coop", bots: 0, people: 0 });
		check("matchLive and abandonLive never touch a foreign marker", !!mine().otherTab && S.abandonLive() === "failed" && !!mine().otherTab && S.read().leaver.abandoned === 2);
		check("a fresh foreign marker is not swept (its tab keeps renewing it)", S.sweepPending(clock + 60_000) === null && !!mine().otherTab);

		// the sweep: reversible, only after hours
		const before = JSON.stringify(rec());
		const was = rec();
		const dailyBefore = store.get("neon.daily");
		const hours = clock + 4 * 3_600_000;
		check("a marker silent for three hours is a page that died: counted left", S.sweepPending(hours) === "lost" && !mine().otherTab && rec().abandoned === 3 && rec().lost === 3 && rec().streak === 0, JSON.stringify(rec()));
		S.record("leaver", { kind: "duel", ranking: [["me"], ["bot_1"]], match: 0 }, { me: "me", key: "RX|0|x", isBot, run: "RX" });
		const r = rec();
		check("…and the run's real result takes the sweep back before it counts: a win, no loss, the streak goes on", r.abandoned === was.abandoned && r.lost === was.lost && r.won === was.won + 1 && r.played === was.played + 1 && r.streak === 1, JSON.stringify(r));
		check("…the day streak and counts are as if it never happened", r.byBots[1][0] === was.byBots[1][0] + 1 && r.byBots[1][1] === was.byBots[1][1] + 1 && r.vsBots === was.vsBots + 1 && S.daily(clock).cur >= 1);
		void dailyBefore;
		store.set("neon.pending", JSON.stringify({ otherTab: { ...foreign, run: "RY", at: clock - 5 * 3_600_000 } }));
		S.sweepPending(clock);
		S.matchLive({ gameId: "leaver", run: "RY", match: 0, kind: "duel", bots: 1, people: 0, me: "me" });
		check("a reload resuming that run took the old page's marker over: nothing to sweep", Object.keys(mine()).join() === S.pageId || Object.keys(mine()).length <= 1);

		check("sweepLater waits: nothing is counted until it fires", (() => { S.forgetLive(); store.set("neon.pending", JSON.stringify({ o2: { ...foreign, run: "RZ", at: clock - 5 * 3_600_000 } })); const n = rec().abandoned; S.sweepLater(60_000); return rec().abandoned === n; })());
		S.sweepPending(clock);
		store.delete("neon.pending");
		S.forgetLive();
		const had = JSON.stringify(S.read().puz);
		S.matchLive({ gameId: "puz", run: "R7", match: 0, kind: "local", me: "me" });
		check("a one-phone game has no match to leave", S.pending() === null && JSON.stringify(S.read().puz) === had);
		// another tab's live marker survives; a dead page's is taken over
		store.delete("neon.pending");
		S.forgetLive();
		store.set("neon.pending", JSON.stringify({ freshTab: { ...foreign, run: "RF", at: clock - 10_000 }, deadTab: { ...foreign, run: "RD", at: clock - 5 * 60_000 } }));
		live({ gameId: "leaver", run: "RF", match: 0 });
		check("a fresh foreign marker for the same run survives a matchLive of it", !!mine().freshTab && !!mine()[S.pageId]);
		S.forgetLive();
		live({ gameId: "leaver", run: "RD", match: 0 });
		check("a stale one (a reload's dead page) is taken over", !mine().deadTab && !!mine()[S.pageId]);
		S.forgetLive();
		store.delete("neon.pending");

		// a sweep restored after another result was counted: streaks stand
		clock = day(40);
		const sg = "sweepy";
		const win = (k, run) => S.record(sg, { kind: "duel", ranking: [["me"], ["bot_1"]], match: 0 }, { me: "me", key: k, isBot, run });
		const lose = (k, run) => S.record(sg, { kind: "duel", ranking: [["bot_1"], ["me"]], match: 0 }, { me: "me", key: k, isBot, run });
		win("s1", "S1"); win("s2", "S2"); win("s3", "S3");
		store.set("neon.pending", JSON.stringify({ gone: { gameId: sg, run: "SR", match: 0, kind: "duel", bots: 1, people: 0, me: "me", at: clock } }));
		clock += 4 * 3_600_000;
		S.sweepPending(clock);
		check("the sweep ends the streak", S.read()[sg].streak === 0 && S.read()[sg].lost === 1);
		clock += 1000;
		lose("s4", "S4");
		clock += 1000;
		win("s5", "SR");
		const q = S.read()[sg];
		check("a loss counted since the sweep: the swept run's win starts the streak at 1, not 4", q.streak === 1 && q.won === 4 && q.lost === 1 && q.abandoned === 0 && q.played === 5, JSON.stringify(q));
		// and with nothing in between it restores as before
		win("t1", "T1");
		store.set("neon.pending", JSON.stringify({ gone: { gameId: sg, run: "TR", match: 0, kind: "duel", bots: 1, people: 0, me: "me", at: clock } }));
		clock += 4 * 3_600_000;
		S.sweepPending(clock);
		win("t2", "TR");
		check("nothing counted since: streak goes on from before the sweep", S.read()[sg].streak === 3 && S.read()[sg].abandoned === 0, JSON.stringify(S.read()[sg]));

		// the sweep credits the marker's day, not today
		clock = day(40);
		S.record("daysweep", { kind: "duel", ranking: [["me"], ["bot_1"]], match: 0 }, { me: "me", key: "d0", isBot, run: "D0" });
		const stale = day(50);
		clock = day(60);
		store.set("neon.pending", JSON.stringify({ gone: { gameId: "daysweep", run: "DR", match: 0, kind: "duel", bots: 1, people: 0, me: "me", at: stale } }));
		S.sweepPending(clock);
		const dd = S.read().daysweep;
		check("an old stale match is credited to its own day, not today's", dd.lastDay === S.dayOf(stale) && dd.dayStreak === 1 && dd.abandoned === 1, JSON.stringify(dd));
		check("…the platform's day streak is not moved to today by it", JSON.parse(store.get("neon.daily")).last === S.dayOf(stale));

		// leaving a non-puzzle co-op or solo match farms nothing
		S.record("noplay", { kind: "coop", ranking: [["me"]], scores: { me: 1 }, match: 0 }, { me: "me", key: "n0", run: "N0" });
		const dailyN = store.get("neon.daily");
		const lastN = S.read().noplay.last;
		clock += 3 * 86_400_000;
		S.matchLive({ gameId: "noplay", run: "N1", match: 1, kind: "coop", bots: 0, people: 0, me: "me" });
		S.abandonLive();
		const nn = S.read().noplay;
		check("leaving a non-puzzle co-op match counts abandoned only: no played, no day, last unmoved", nn.played === 1 && nn.abandoned === 1 && nn.lastDay === S.dayOf(clock - 3 * 86_400_000) && store.get("neon.daily") === dailyN && nn.last === lastN, JSON.stringify(nn));
		// "A freeze kept your streak" said (ack) is not a play: the sweep's restore still takes the daily back
		clock = day(80);
		S.record("ackgame", { kind: "duel", ranking: [["me"], ["bot_1"]], match: 0 }, { me: "me", key: "a0", isBot, run: "A0" });
		store.set("neon.daily", JSON.stringify({ cur: 5, best: 5, last: S.dayOf(clock) - 2, freezes: 1 }));
		const preAck = store.get("neon.daily");
		store.set("neon.pending", JSON.stringify({ gone: { gameId: "ackgame", run: "AR", match: 0, kind: "duel", bots: 1, people: 0, me: "me", at: clock } }));
		clock += 4 * 3_600_000;
		S.sweepPending(clock);
		check("(setup) the sweep spent the freeze", JSON.parse(store.get("neon.daily")).froze != null && JSON.parse(store.get("neon.daily")).freezes === 0, store.get("neon.daily"));
		S.ackFreeze();
		S.record("ackgame", { kind: "duel", ranking: [["me"], ["bot_1"]], match: 0 }, { me: "me", key: "a1", isBot, run: "AR" });
		const afterAck = JSON.parse(store.get("neon.daily"));
		check("a swept abandon taken back leaves neon.daily alone: the day it counted (the player was there) stands, the freeze stays spent, the ack stays", S.read().ackgame.abandoned === 0 && afterAck.cur === 6 && afterAck.freezes === 0 && afterAck.ack === true && S.daily(clock).froze === false, JSON.stringify(afterAck));
		void preAck;

		// a really-played day survives a restored sweep (audit: cur 6 -> 1 instead of 8)
		{
			const duelR = (g, k, run) => S.record(g, { kind: "duel", ranking: [["me"], ["bot_1"]], match: 0 }, { me: "me", key: k, isBot, run });
			for (let d = 0; d < 5; d++) {
				clock = day(100 + d, 10);
				duelR("dA", "da" + d, "DA" + d);
				duelR("dB", "db" + d, "DB" + d);
			}
			clock = day(105, 10);
			duelR("dA", "da5", "DA5");
			clock = day(106, 19); // A's next match is live, its page beating
			store.set("neon.pending", JSON.stringify({ gone: { gameId: "dA", run: "DX", match: 0, kind: "duel", bots: 1, people: 0, me: "me", at: clock } }));
			clock = day(106, 22);
			S.sweepPending(clock + 3 * 3_600_000);
			clock = day(106, 23);
			duelR("dB", "db6", "DB6"); // another game, the same evening: a really-played day
			clock = day(107, 0);
			duelR("dA", "da7", "DX"); // the rejoined match's real result, next day
			check("a restored sweep never rolls a played day back: the run goes on", S.daily(clock).cur === 8, JSON.stringify(S.daily(clock)));
		}

		// a reload's dead marker goes when this tab takes the match up again (audit-mp r2): no phantom loss;
		// another live tab's marker is never touched
		{
			const sess = new Map();
			const realSession = globalThis.sessionStorage;
			globalThis.sessionStorage = { getItem: (k) => (sess.has(k) ? sess.get(k) : null), setItem: (k, v) => sess.set(k, String(v)), removeItem: (k) => sess.delete(k) };
			const statsSrc = readFileSync(new URL("../lib/stats.js", import.meta.url), "utf8");
			// Each page's own pagehide/pageshow listeners, fired by hand (a reload, the back/forward cache).
			const realAdd = globalThis.addEventListener;
			const loadPage = () => {
				const keep = globalThis.NeonArcade.stats;
				const on = {};
				globalThis.addEventListener = (type, fn) => (on[type] = fn);
				new Function(statsSrc)();
				globalThis.addEventListener = realAdd;
				const fresh = globalThis.NeonArcade.stats;
				globalThis.NeonArcade.stats = keep;
				fresh.hide = () => on.pagehide?.({});
				fresh.show = () => on.pageshow?.({ persisted: true });
				return fresh;
			};
			const liveOn = (P, o) => P.matchLive({ kind: "duel", bots: 0, people: 1, me: "me", ...o });
			store.delete("neon.pending");
			clock = day(120);
			S.record("ghost", { kind: "duel", ranking: [["me"], ["pal"]], match: 0 }, { me: "me", key: "gh0", isBot, run: "GH0" });
			const P1 = loadPage();
			liveOn(P1, { gameId: "ghost", run: "GH1", match: 0 });
			clock += 20_000; // the page reloads 20 s later: its marker is not stale yet
			P1.hide(); // a reload: the old page goes (pagehide) before the new one loads
			const P2 = loadPage();
			liveOn(P2, { gameId: "ghost", run: "GH1", match: 0 });
			check("a reload taking its match up again takes over its dead page's marker, stale or not", Object.keys(JSON.parse(store.get("neon.pending"))).join() === P2.pageId, store.get("neon.pending"));
			P2.forgetLive();
			check("forgetLive then leaves nothing behind", !store.get("neon.pending"), store.get("neon.pending"));
			clock += 4 * 3_600_000;
			S.sweepPending(clock);
			check("…so the sweep counts no phantom loss", S.read().ghost.lost === 0 && S.read().ghost.abandoned === 0);
			// two live tabs: each keeps the other's marker through its own forgetLive
			const tabA = loadPage();
			liveOn(tabA, { gameId: "ghost", run: "GH5", match: 0 });
			sess.clear(); // another tab has its own sessionStorage
			const tabB = loadPage();
			liveOn(tabB, { gameId: "ghost", run: "GH5", match: 0 });
			check("(setup) two live tabs of one run hold a marker each", Object.keys(JSON.parse(store.get("neon.pending"))).length === 2);
			tabB.forgetLive();
			check("a live tab's forgetLive leaves the other live tab's marker", Object.keys(JSON.parse(store.get("neon.pending"))).join() === tabA.pageId, store.get("neon.pending"));
			tabA.forgetLive();
			// "Duplicate tab" copies sessionStorage while the first tab lives on: the copy is not its reload
			store.delete("neon.pending");
			sess.clear();
			const tabC = loadPage();
			liveOn(tabC, { gameId: "ghost", run: "GH6", match: 0 });
			const tabD = loadPage(); // same sessionStorage, no pagehide: a duplicate
			liveOn(tabD, { gameId: "ghost", run: "GH6", match: 0 });
			check("a duplicated tab does not take over the first tab's live marker", Object.keys(JSON.parse(store.get("neon.pending"))).sort().join() === [tabC.pageId, tabD.pageId].sort().join(), store.get("neon.pending"));
			tabD.forgetLive();
			check("…nor drop it when it forgets its own match", Object.keys(JSON.parse(store.get("neon.pending"))).join() === tabC.pageId, store.get("neon.pending"));
			clock += 4 * 3_600_000;
			S.sweepPending(clock);
			check("…so a first tab that then dies is still counted as left", S.read().ghost.abandoned === 1 && S.read().ghost.lost === 1, JSON.stringify(S.read().ghost));
			// a page back from the back/forward cache takes the tab back: a duplicate made later is still not its reload
			sess.clear();
			store.delete("neon.pending");
			const tabE = loadPage();
			tabE.hide();
			tabE.show();
			liveOn(tabE, { gameId: "ghost", run: "GH7", match: 0 });
			const tabF = loadPage();
			liveOn(tabF, { gameId: "ghost", run: "GH7", match: 0 });
			check("a page restored from the back/forward cache is not a duplicate's previous page", Object.keys(JSON.parse(store.get("neon.pending"))).length === 2, store.get("neon.pending"));
			tabE.forgetLive();
			tabF.forgetLive();
			store.delete("neon.pending");
			clock += 1000;
			const P3 = loadPage();
			liveOn(P3, { gameId: "ghost", run: "GH2", match: 0 });
			const leftBefore = S.read().ghost.abandoned;
			check("leaving on purpose counts one loss", P3.abandonLive() === "lost" && S.read().ghost.abandoned === leftBefore + 1);
			check("…and leaves no marker", !store.get("neon.pending"), store.get("neon.pending"));
			// an unmanaged game (no `match` anywhere): LEAVE PARTY, rejoin, the re-sent result counts only the loss
			S.record("unm", { kind: "duel", ranking: [["me"], ["pal"]] }, { me: "me", key: "un0", isBot, run: "UN0" });
			const P4 = loadPage();
			P4.matchLive({ gameId: "unm", run: "UN1", kind: "duel", bots: 0, people: 1, me: "me" });
			check("(setup) an unmanaged match left on purpose is a loss", P4.abandonLive() === "lost" && S.read().unm.lost === 1 && S.read().unm.played === 2);
			check("…and its result re-sent after rejoining the run (no `match`) counts nothing more", S.record("unm", { kind: "duel", ranking: [["me"], ["pal"]] }, { me: "me", key: "un1", isBot, run: "UN1" }) === null && S.read().unm.played === 2 && S.read().unm.won === 1);
			globalThis.sessionStorage = realSession;

			// LEAVE PARTY then the re-sent result for the same match: the quit stands (no second count)
			const before = JSON.stringify(S.read().ghost);
			check("the result of a match left on purpose, re-sent after rejoining the run, does not count", S.record("ghost", { kind: "duel", ranking: [["me"], ["pal"]], match: 0 }, { me: "me", key: "gh2", isBot, run: "GH2" }) === null && JSON.stringify(S.read().ghost) === before);
			check("…a later match of that run counts as any", S.record("ghost", { kind: "duel", ranking: [["me"], ["pal"]], match: 1 }, { me: "me", key: "gh3", isBot, run: "GH2" }) === "won");
		}

		// a "played" abandon (co-op without a solved) touches no platform counts
		{
			const calls = [];
			const had = globalThis.NeonArcade.records;
			globalThis.NeonArcade.records = { count: (...a) => calls.push(a) };
			clock = day(130);
			S.record("coopg", { kind: "coop", ranking: [["me"]], scores: { me: 1 }, match: 0 }, { me: "me", key: "cg0", run: "CG0" });
			calls.length = 0;
			live({ gameId: "coopg", run: "CG1", match: 1, kind: "coop" });
			S.abandonLive();
			check("leaving a co-op match with no `solved` calls no records.count", calls.length === 0, calls.length);
			live({ gameId: "ghost", run: "GH9", match: 0, kind: "duel", bots: 1 });
			S.abandonLive();
			check("…a lost duel leave still does", calls.length === 1 && calls[0][2].how === "lost", calls.length);
			globalThis.NeonArcade.records = had;
		}

		// a clock gone back (travelling west) never moves the day streak backwards
		const west = S.apply(S.apply({}, "w", { kind: "local", ranking: [["me"]] }, "me", isBot, day(5)), "w", { kind: "local", ranking: [["me"]] }, "me", isBot, day(4)).w;
		check("a clock gone back leaves lastDay and the streak where they were", west.lastDay === S.dayOf(day(5)) && west.dayStreak === 1);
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
console.log("\nstats: the streak freeze (arcade-wide day streak only)");
{
	const D = (cur, last, freezes = 0, extra = {}) => ({ cur, best: cur, last, freezes, ...extra });
	const play = (d, days) => days.reduce((x, n) => S.nextDaily(x, n), d);
	const run = (n, from = 100) => Array.from({ length: n }, (_, i) => from + i);
	check("no freeze before the 7th day", play({}, run(6)).freezes === 0 && play({}, run(6)).cur === 6);
	check("the 7th consecutive day earns one", play({}, run(7)).freezes === 1);
	check("the 14th earns a second", play({}, run(14)).freezes === 2);
	check("at most 2 are held (21st day)", play({}, run(21)).freezes === 2 && play({}, run(28)).freezes === 2);
	check("playing twice on the 7th day earns once", S.nextDaily(play({}, run(7)), 106).freezes === 1);
	const held = D(5, 100, 1);
	const bridged = S.nextDaily(held, 102);
	check("a single missed day is bridged: the run goes on, the freeze is spent", bridged.cur === 6 && bridged.freezes === 0 && bridged.froze === 102, JSON.stringify(bridged));
	check("two missed days still reset, the freeze is kept", S.nextDaily(held, 103).cur === 1 && S.nextDaily(held, 103).freezes === 1);
	check("with no freeze one missed day resets", S.nextDaily(D(5, 100, 0), 102).cur === 1);
	check("a bridge that reaches a 7th day earns the next one at once", S.nextDaily(D(6, 100, 1), 102).cur === 7 && S.nextDaily(D(6, 100, 1), 102).freezes === 1);
	check("the best run survives a reset", S.nextDaily(D(9, 100, 0), 105).best === 9);
	const t = (n) => new Date(2026, 5, 1 + n, 12).getTime();
	const dn = (d, n) => S.dailyNow(d, t(n));
	const base = D(5, S.dayOf(t(0)), 1);
	check("read: alive the same day and the next", dn(base, 0).cur === 5 && dn(base, 1).cur === 5);
	check("read: one missed day with a freeze held still reads alive (saving)", dn(base, 2).cur === 5 && dn(base, 2).saving === true);
	check("read: two missed days is 0, as writing would", dn(base, 3).cur === 0 && S.nextDaily(base, S.dayOf(t(3))).cur === 1);
	check("read: one missed day without a freeze is 0", dn(D(5, S.dayOf(t(0)), 0), 2).cur === 0);
	check("read agrees with write for every gap and freeze count", [0, 1, 2].every((f) => [0, 1, 2, 3, 4].every((g) => (dn(D(4, S.dayOf(t(0)), f), g).cur > 0) === (S.nextDaily(D(4, S.dayOf(t(0)), f), S.dayOf(t(g))).cur > 1 || g === 0))));
	check("read: a reset run keeps its best and its freezes", dn(D(5, S.dayOf(t(0)), 2), 9).best === 5 && dn(D(5, S.dayOf(t(0)), 2), 9).freezes === 2);
	check("the per-game streak stays strict", S.runNow(5, S.dayOf(t(0)), t(2)) === 0);

	// live storage: the message once
	const realNow = Date.now;
	store.set("neon.daily", JSON.stringify(D(5, S.dayOf(t(0)), 1)));
	Date.now = () => t(2);
	try {
		S.record("fz", { kind: "coop", ranking: [["me"]], solved: true }, { me: "me", key: "fz|1" });
		check("a result after one missed day spends it", S.daily(t(2)).cur === 6 && S.daily(t(2)).freezes === 0 && S.daily(t(2)).froze === true, JSON.stringify(S.daily(t(2))));
		S.ackFreeze();
		check("…and the message is said once", S.daily(t(2)).froze === false);
		Date.now = () => t(3);
		S.record("fz", { kind: "coop", ranking: [["me"]], solved: true }, { me: "me", key: "fz|2" });
		check("…a later day does not bring it back", S.daily(t(3)).froze === false && S.daily(t(3)).cur === 7 && S.daily(t(3)).freezes === 1);
	} finally {
		Date.now = realNow;
	}
	// merge: neon.daily is the streak of the account (lib/records.js syncs it with GET/PUT /me/daily); a stats merge leaves it be
	const before = store.get("neon.daily");
	S.mergeIn("fz", { played: 9, dayStreak: 40, bestDays: 40, lastDay: 99999 });
	check("merging an account's record never touches neon.daily (the streak syncs through its own endpoint)", store.get("neon.daily") === before);
	store.delete("neon.daily");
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
