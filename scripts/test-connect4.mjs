#!/usr/bin/env node
/**
 * test-connect4.mjs — Connect 4's bot levels (game.json "botLevels").
 *
 *   node scripts/test-connect4.mjs
 *
 * The game file is one script that registers its rules with `arcade.managed`
 * and then builds its board; only the rules half is loaded here, with a
 * stand-in `arcade`. Hard plays easy over seeded games, each colour in turn.
 */
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../games/connect4/connect4.js", import.meta.url), "utf8");
const rulesOnly = src.slice(0, src.indexOf("// ------------------------------------------------------------- the board"));
let G = null;
const mk = new Function("arcade", `${rulesOnly}\nreturn { levelOf, LEVELS };`);
const lv = mk({ managed: (g) => (G = g) });

let failures = 0;
const check = (label, ok, detail = "") => {
	console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${ok || !detail ? "" : ` — ${detail}`}`);
	if (!ok) failures++;
};

const seats = [{ id: "a", team: "A" }, { id: "b", team: "B" }];
/** Play one match: `levels[id]` is each seat's bot level (one level per game in the platform; per seat here, to compare). Resolves to the winner id or null. */
async function play(seed, redLevel, yellowLevel, opts = {}) {
	let ms = 0;
	// The rules carry one level per match (as the platform does); to pit two,
	// the level is swapped in the state before each bot move.
	G.init({ seats, match: 0, seed, opts: { ...opts, botLevel: redLevel } });
	const snap = G.snapshot();
	for (let i = 0; i < 100; i++) {
		const [who] = G.turn();
		if (!who) break;
		snap.level = who === "a" ? redLevel : yellowLevel;
		const t = performance.now();
		const { col } = await G.bot();
		ms = Math.max(ms, performance.now() - t);
		const err = G.apply({ action: { col }, by: who });
		if (err) throw new Error(`bad bot move ${col}: ${err}`);
		if (G.result()) break;
	}
	const r = G.result();
	return { winner: r?.ranking.length === 2 ? r.ranking[0][0] : null, ms };
}

console.log("Connect 4 bot levels");
check("an unknown or missing level is medium", lv.levelOf(undefined) === "medium" && lv.levelOf("expert") === "medium" && lv.levelOf("hard") === "hard");
G.init({ seats, match: 0, seed: 1, opts: { botLevel: "hard" } });
check("the level is in the state, so a reload keeps it", JSON.parse(JSON.stringify(G.snapshot())).level === "hard");
G.init({ seats, match: 0, seed: 1, opts: {} });
check("no level in the options is medium", G.snapshot().level === "medium");

// A bot must take an immediate win and (hard, medium) block one.
G.init({ seats, match: 0, seed: 3, opts: { botLevel: "medium" } });
const s0 = G.snapshot();
for (const c of [0, 1, 2]) s0.board[5][c] = 1; // red threatens column 3
s0.turn = 2;
check("medium blocks an immediate win", (await G.bot()).col === 3);

const N = 12;
const tally = { hard: 0, easy: 0, draw: 0 };
let slow = 0;
for (let i = 0; i < N; i++) {
	const hardIsRed = i % 2 === 0;
	const { winner, ms } = await play(1000 + i, hardIsRed ? "hard" : "easy", hardIsRed ? "easy" : "hard");
	slow = Math.max(slow, ms);
	if (!winner) tally.draw++;
	else tally[(winner === "a") === hardIsRed ? "hard" : "easy"]++;
}
console.log(`  hard v easy over ${N} seeded games: hard ${tally.hard}, easy ${tally.easy}, drawn ${tally.draw}; slowest move ${slow.toFixed(0)} ms`);
check("hard beats easy", tally.hard > tally.easy && tally.hard >= N * 0.75, JSON.stringify(tally));
const mid = { hard: 0, medium: 0 };
for (let i = 0; i < 6; i++) {
	const hardIsRed = i % 2 === 0;
	const { winner } = await play(2000 + i, hardIsRed ? "hard" : "medium", hardIsRed ? "medium" : "hard");
	if (winner) mid[(winner === "a") === hardIsRed ? "hard" : "medium"]++;
}
console.log(`  hard v medium over 6: ${JSON.stringify(mid)}`);
check("hard does not lose to medium", mid.hard >= mid.medium, JSON.stringify(mid));

if (failures) {
	console.error(`\n${failures} failed`);
	process.exit(1);
}
console.log("\nok");
