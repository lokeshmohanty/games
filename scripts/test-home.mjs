// scripts/test-home.mjs — lib/home.js with no browser: which unfinished game
// the CONTINUE tile offers, and when the welcome-back sheet opens.

import { readFileSync } from "node:fs";

const store = new Map();
globalThis.window = globalThis;
globalThis.localStorage = {
	getItem: (k) => (store.has(k) ? store.get(k) : null),
	setItem: (k, v) => store.set(k, String(v)),
	removeItem: (k) => store.delete(k),
};
globalThis.document = { addEventListener() {}, visibilityState: "visible" };
globalThis.addEventListener = () => {};
new Function(readFileSync(new URL("../lib/home.js", import.meta.url), "utf8"))();
const H = globalThis.NeonArcade.home;

let failures = 0;
const check = (label, ok, detail = "") => {
	console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${!ok && detail ? ` — ${detail}` : ""}`);
	if (!ok) failures++;
};
const DAY = 86_400_000;
const now = Date.UTC(2026, 11, 31, 12);
const SU = "lokeshmohanty/sudoku";
const ST = "lokeshmohanty/stack-up";
const sudoku = { current: { puzzle: "1".repeat(81), solution: "2".repeat(81), level: "easy" } };
const stack = (at) => ({ resume: { v: 1, at, snap: { phase: "play" } } });

console.log("\nhome: the CONTINUE tile");
{
	const offer = (o) => H.continueOffer({ now, ...o });
	check("nothing saved: nothing offered", offer({}) === null);
	check("a Sudoku in progress, saved 3 minutes ago, is offered", offer({ stores: { [SU]: sudoku }, at: { [SU]: now - 3 * 60_000 } })?.id === SU);
	check("…a save with no time is not (the 'ago' would be a guess)", offer({ stores: { [SU]: sudoku } }) === null);
	check("…a finished game (store.current null) is not", offer({ stores: { [SU]: { current: null } }, at: { [SU]: now - 1000 } }) === null);
	// Sudoku's real store (web-games sudoku.js save()): texts, solved when entries equal the solution
	const real = { mode: "race", puzzle: "1".repeat(81), solution: "2".repeat(81), level: "easy", daily: null, entries: "0".repeat(81), notes: [], mistakes: 0, notesUsed: 0, elapsed: 5 };
	check("Sudoku's real store shape is offered while unfinished", offer({ stores: { [SU]: { current: real } }, at: { [SU]: now - 1000 } })?.id === SU);
	check("…and not once the grid is filled in right (entries equal the solution), whatever is still stored", offer({ stores: { [SU]: { current: { ...real, entries: real.solution } } }, at: { [SU]: now - 1000 } }) === null);
	check("the offer says what the game shows next (CONTINUE / RESUME)", offer({ stores: { [SU]: sudoku }, at: { [SU]: now - 1 } })?.then === "CONTINUE" && offer({ stores: { [ST]: stack(now - 1) } })?.then === "RESUME");
	check("…a store without the puzzle is not", offer({ stores: { [SU]: { current: { level: "easy" } } }, at: { [SU]: now - 1000 } }) === null);
	check("Stack Up's RESUME is offered, timed by its own `at`", offer({ stores: { [ST]: stack(now - 60_000) } })?.id === ST);
	check("…not once its game is over (phase over)", offer({ stores: { [ST]: { resume: { at: now - 1000, snap: { phase: "over" } } } } }) === null);
	check("the newest of two wins", offer({ stores: { [SU]: sudoku, [ST]: stack(now - 5 * 60_000) }, at: { [SU]: now - 60_000 } })?.id === SU);
	check("older than 30 days is not offered", offer({ stores: { [SU]: sudoku }, at: { [SU]: now - 31 * DAY } }) === null);
	check("a game that is not in the catalog (or not playable alone) is not", offer({ stores: { [SU]: sudoku }, at: { [SU]: now - 1000 }, known: () => false }) === null);
	check("another game's store with the same key is never offered (only the listed games resume)", offer({ stores: { "lokeshmohanty/ludo": sudoku }, at: { "lokeshmohanty/ludo": now - 1000 } }) === null);
	const at = now - 10 * 60_000;
	check("dismissed: hidden…", offer({ stores: { [SU]: sudoku }, at: { [SU]: at }, dismissed: { [SU]: at } }) === null);
	check("…until the game is saved again", offer({ stores: { [SU]: sudoku }, at: { [SU]: at + 1000 }, dismissed: { [SU]: at } })?.id === SU);
	check("a clock in the future is not 'ago'", offer({ stores: { [SU]: sudoku }, at: { [SU]: now + 3_600_000 } }) === null);
	// the live store
	store.set(`neon.g.${SU}`, JSON.stringify(sudoku));
	H.touchStore(SU, "current");
	H.touchStore("lokeshmohanty/ludo", "current");
	check("touchStore stamps a resumable key only", JSON.parse(store.get("neon.home.saved"))[SU] > 0 && !("lokeshmohanty/ludo" in JSON.parse(store.get("neon.home.saved"))));
	const o = H.current(() => true);
	check("current() reads this device's stores", o?.id === SU);
	H.dismiss(o);
	check("…and a dismissal is remembered", H.current(() => true) === null);
}

console.log("\nhome: 'ago'");
{
	const t = (ms) => H.ago(now - ms, now);
	check("minutes, hours, days", t(10_000) === "just now" && t(3 * 60_000) === "3 min ago" && t(2 * 3600_000) === "2 h ago" && t(DAY * 1.5) === "yesterday" && t(DAY * 5) === "5 days ago");
}

console.log("\nhome: the welcome-back trigger");
{
	check("a first visit (no last) is not away", H.welcomeDue(null, now) === false);
	check("6 days 23 h is not", H.welcomeDue(now - 7 * DAY + 3_600_000, now) === false);
	check("7 days is", H.welcomeDue(now - 7 * DAY, now) === true);
	check("a month is", H.welcomeDue(now - 30 * DAY, now) === true);
	check("garbage in storage is not", H.welcomeDue("x", now) === false && H.welcomeDue(NaN, now) === false);
	// one sheet: never two
	const plan = (o) => H.sheetPlan(o);
	check("a plain visit, away: the welcome sheet (with What's new's entries)", JSON.stringify(plan({ plain: true, away: true, popup: true, unseen: 4 })) === '{"open":true,"welcome":true}');
	check("away with What's new off or empty: still the welcome sheet", plan({ plain: true, away: true, popup: false, unseen: 0 }).welcome === true);
	check("not away, something unseen, setting on: What's new", JSON.stringify(plan({ plain: true, away: false, popup: true, unseen: 2 })) === '{"open":true,"welcome":false}');
	check("not away, setting off or nothing unseen: nothing", !plan({ plain: true, away: false, popup: false, unseen: 2 }).open && !plan({ plain: true, away: false, popup: true, unseen: 0 }).open);
	check("a game, party or invite address: nothing, whatever else", !plan({ plain: false, away: true, popup: true, unseen: 9 }).open);
	// visit(): read once, then stored now
	store.set("neon.visit", String(now - 9 * DAY));
	const v = H.visit();
	check("visit() reports the previous visit and stores nothing (a deep link must not use up the welcome)", v.away === true && v.last === now - 9 * DAY && store.get("neon.visit") === String(now - 9 * DAY));
	H.stamp();
	check("stamp(), a plain home visit, stores this one", Number(store.get("neon.visit")) > now - DAY * 8 - 1);
	check("…and a second call in the same load is the same answer", H.visit() === v);
}

console.log(failures ? `\n${failures} home check(s) failed` : "\nall home checks passed");
process.exit(failures ? 1 : 0);
