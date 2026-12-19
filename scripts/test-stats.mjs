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
check("co-op is played, not won", S.outcome({ kind: "coop", ranking: [["me", "x"]] }, "me") === "played");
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
