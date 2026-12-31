#!/usr/bin/env node
/**
 * test-neon-survival.mjs — Neon Survival's bot levels (game.json "botLevels").
 *
 *   node scripts/test-neon-survival.mjs
 *
 * The game file registers its rules with `arcade.managed` and then builds its
 * canvas; only the rules half is loaded here, with a stand-in `arcade`. One
 * run is three bots of one level against the swarm, ticked 30 times a second
 * until the last ship is down (or ten minutes); the measure is how long the
 * ships last, over seeded runs.
 */
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../games/neon-survival-mp/neon-survival-mp.js", import.meta.url), "utf8");
const rulesOnly = src.slice(0, src.indexOf("const style = document.createElement"));
let G = null;
globalThis.window = globalThis;
globalThis.innerWidth = 390;
globalThis.innerHeight = 700;
const stub = new Function("arcade", "document", `const onState = () => {}; // the drawing half, not loaded\n${rulesOnly}\nreturn { levelOf, BOT_LEVELS };`);
const lv = stub({ managed: (g) => (G = g), party: { self: "x", members: [] }, send() {}, on() {}, ready() {} }, { getElementById: () => null, createElement: () => ({ style: {}, append() {}, addEventListener() {} }), head: { append() {} }, body: { append() {} } });

let failures = 0;
const check = (label, ok, detail = "") => {
	console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${ok || !detail ? "" : ` — ${detail}`}`);
	if (!ok) failures++;
};

const seats = ["a", "b", "c"].map((id) => ({ id, name: id, bot: true }));
/** One run; the mean of the ships' time survived, in ms. */
function run(seed, level) {
	G.init({ seats, match: 0, seed, opts: { botLevel: level, lives: 1 } });
	const DT = 1 / 30;
	for (let t = 0; t < 600 * 30; t++) {
		const inputs = {};
		for (const p of seats) {
			const i = G.bot({ seat: p.id });
			if (i) inputs[p.id] = i;
		}
		G.tick({ inputs, dt: DT });
		if (G.result()) break;
	}
	const s = G.snapshot();
	return Object.values(s.ships).reduce((n, sh) => n + (sh.died ?? s.ms), 0) / seats.length;
}

console.log("Neon Survival bot levels");
check("a missing or unknown level is medium", lv.levelOf(undefined) === "medium" && lv.levelOf("zzz") === "medium" && lv.levelOf("hard") === "hard");
G.init({ seats, match: 0, seed: 1, opts: { botLevel: "hard" } });
check("the level is in the state, so a reload keeps it", JSON.parse(JSON.stringify(G.snapshot())).level === "hard");
G.init({ seats, match: 0, seed: 1, opts: {} });
check("no level in the options is medium", G.snapshot().level === "medium");

const N = 12;
const mean = { easy: 0, medium: 0, hard: 0 };
for (const level of Object.keys(mean)) {
	for (let i = 0; i < N; i++) mean[level] += run(300 + i, level) / N;
}
console.log(`  mean time survived over ${N} seeded runs: easy ${(mean.easy / 1000).toFixed(1)} s, medium ${(mean.medium / 1000).toFixed(1)} s, hard ${(mean.hard / 1000).toFixed(1)} s`);
check("hard outlasts easy", mean.hard > mean.easy * 1.2, JSON.stringify(mean));
check("medium outlasts easy", mean.medium > mean.easy, JSON.stringify(mean));
check("hard is no worse than medium", mean.hard >= mean.medium * 0.95, JSON.stringify(mean));

if (failures) {
	console.error(`\n${failures} failed`);
	process.exit(1);
}
console.log("\nok");
