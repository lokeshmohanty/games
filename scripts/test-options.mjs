#!/usr/bin/env node
/**
 * test-options.mjs — the host's options for the arcade's own games (docs/sdk-v2.md
 * "Options"; Lokesh, 2026-12-10), checked against each game's own rules with
 * no browser: the platform's filling of the options (lib/games.js), the
 * manifest check (scripts/manifest.mjs), and, for every option that is not
 * the default, the managed games' rules — Connect 4's boards and five in a
 * row (the bot too), Tic Tac Toe's 4x4, Neon Fission's board sizes, Neon
 * Survival's three lives and fast pace. Neon Bid's are in test-neon-bid.mjs,
 * Undercover's timer in test-bots.mjs (a browser).
 *
 *   node scripts/test-options.mjs
 */
import { readFileSync } from "node:fs";
import { validateManifest } from "./manifest.mjs";

const read = (f) => readFileSync(new URL(f, import.meta.url), "utf8");
let failures = 0;
const check = (label, ok, detail = "") => {
	console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${ok || !detail ? "" : ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
	if (!ok) failures++;
};

// The platform's helpers, from the platform's file.
globalThis.window = globalThis;
const stub = () => new Proxy(function () {}, { get: (_, k) => (k === Symbol.toPrimitive ? () => "" : stub()), apply: () => stub(), set: () => true });
globalThis.document = stub();
globalThis.matchMedia = () => ({ matches: true, addEventListener() {} });
globalThis.addEventListener = () => {};
globalThis.requestAnimationFrame = () => 0;
globalThis.innerWidth = 390;
globalThis.innerHeight = 844;
globalThis.devicePixelRatio = 1;
globalThis.performance ??= { now: () => Date.now() };
globalThis.MessageChannel = class {
	constructor() {
		this.port1 = { close() {} };
		this.port2 = { postMessage: () => setTimeout(() => this.port1.onmessage?.(), 0) };
	}
};
new Function(read("../lib/games.js"))();
const NA = globalThis.NeonArcade;
let registered = null;
globalThis.arcade = { managed: (r) => (registered = r), on() {}, answer() {}, init: new Promise(() => {}), toast() {}, act() {}, idle() {}, send() {}, haptic() {}, theme: { players: Array(8).fill("red"), tokens: {}, playerNames: [] }, party: null };
function load(path) {
	registered = null;
	new Function(read(path))();
	if (!registered) throw new Error(`${path} registered no rules`);
	return registered;
}
const manifest = (path) => JSON.parse(read(path));

console.log("\nthe platform's options");
{
	const c4 = manifest("../games/connect4/game.json");
	check("every game's manifest with options passes the check", ["../games/connect4/game.json", "../games/neon-bid/game.json", "../games/neon-fission/game.json", "../games/neon-survival-mp/game.json", "../sdk/v2/examples/tic-tac-toe-js/game.json"].every((p) => !validateManifest(manifest(p)).length), ["../games/connect4/game.json"].map((p) => validateManifest(manifest(p))));
	const filled = NA.fillOptions(c4, null);
	check("nothing picked: every option its default, the turn timer off", JSON.stringify(filled) === JSON.stringify({ board: "7x6", connect: 4, turnTimer: 0, botLevel: "medium" }), filled);
	check("a pick that is a choice stands", NA.fillOptions(c4, { board: "9x7", connect: 5, turnTimer: 30 }).connect === 5);
	check("five in a row is only offered on the bigger boards (`when`): on 7x6 it is four", NA.fillOptions(c4, { board: "7x6", connect: 5 }).connect === 4);
	check("…and is not shown there", !NA.optionShown(c4.options[1], { board: "7x6" }) && NA.optionShown(c4.options[1], { board: "8x7" }));
	check("a value that is no choice is the default", NA.fillOptions(c4, { board: "10x10", turnTimer: 7 }).board === "7x6" && NA.fillOptions(c4, { turnTimer: 7 }).turnTimer === 0);
	check("the turn timer is the platform's, for a game that says turnTimer", NA.gameOptions(c4).some((o) => o.id === "turnTimer") && NA.gameOptions(c4).at(-1).id === "botLevel" && !NA.gameOptions(manifest("../games/neon-survival-mp/game.json")).some((o) => o.id === "turnTimer"));
	const bad = (o) => validateManifest({ ...c4, options: o });
	check("a pick of the bot level stands; unknown or missing is medium", NA.fillOptions(c4, { botLevel: "hard" }).botLevel === "hard" && NA.fillOptions(c4, { botLevel: "brutal" }).botLevel === "medium" && NA.fillOptions(c4, null).botLevel === "medium");
	check("botLevels must be a boolean, and is refused where there are no bots", validateManifest({ ...manifest("../games/connect4/game.json"), botLevels: "yes" }).length > 0 && validateManifest({ ...manifest("../games/connect4/game.json"), bots: false, botLevels: true }).length > 0 && validateManifest(manifest("../games/connect4/game.json")).length === 0);
	check("the manifest check refuses a bad option", bad([{ id: "x", label: "X", choices: [{ value: 1, label: "ONE" }] }]).length > 0 && bad([{ id: "turnTimer", label: "T", choices: [{ value: 1, label: "A" }, { value: 2, label: "B" }] }]).length > 0 && bad([{ id: "a", label: "A", choices: [{ value: 1, label: "A" }, { value: 2, label: "B" }], default: 3 }]).length > 0);
	check("…and turnTimer on a ticking game", validateManifest({ ...manifest("../games/neon-survival-mp/game.json"), turnTimer: true }).length > 0);
}

const seats = [
	{ id: "a", name: "Ada", team: "A", bot: false },
	{ id: "bot_b", name: "Bot", team: "B", bot: true },
];

console.log("\nConnect 4");
for (const [board, connect, cols, rows] of [["7x6", 4, 7, 6], ["8x7", 4, 8, 7], ["9x7", 4, 9, 7], ["8x7", 5, 8, 7], ["9x7", 5, 9, 7]]) {
	const r = load("../games/connect4/connect4.js");
	r.init({ seats, match: 0, seed: 3, first: "a", opts: { board, connect } });
	const v = r.view({ seat: "a" });
	check(`${board}, ${connect} in a row: the board is ${cols}x${rows}`, v.board.length === rows && v.board[0].length === cols && v.cols === cols && v.need === connect, { rows: v.board.length, cols: v.board[0].length, need: v.need });
	// A line along the bottom: a and the bot take turns, a in columns 0.., the bot stacking in the last column.
	for (let k = 0; k < connect - 1; k++) {
		r.apply({ action: { col: k }, by: "a" });
		r.apply({ action: { col: cols - 1 }, by: "bot_b" });
	}
	check(`…${connect - 1} in a row does not win`, r.view({ seat: "a" }).winner === null);
	if (connect === 5) {
		r.apply({ action: { col: 4 }, by: "a" });
		check("…five does (the fourth alone did not)", r.view({ seat: "a" }).winner === 1, r.view({ seat: "a" }).line);
	} else {
		r.apply({ action: { col: connect - 1 }, by: "a" });
		check("…four does", r.view({ seat: "a" }).winner === 1);
	}
	check("…a column past the board is refused", r.apply({ action: { col: cols }, by: "a" }) !== undefined);
}
{
	// The bot on each board: legal moves, and it takes a win / blocks one.
	for (const [board, connect] of [["8x7", 5], ["9x7", 4]]) {
		const r = load("../games/connect4/connect4.js");
		r.init({ seats, match: 0, seed: 5, first: "bot_b", opts: { board, connect } });
		const cols = r.view({ seat: null }).cols;
		let legal = true;
		const t0 = Date.now();
		for (let k = 0; k < 6 && r.view({ seat: null }).winner === null; k++) {
			const m = await r.bot({ seat: "bot_b" });
			legal &&= Number.isInteger(m?.col) && m.col >= 0 && m.col < cols && r.apply({ action: m, by: "bot_b" }) === undefined;
			const free = r.view({ seat: null }).board[0].findIndex((x) => x === 0);
			r.apply({ action: { col: (free + k) % cols }, by: "a" });
		}
		check(`the bot plays ${board}, ${connect} in a row: legal moves, in time (${Date.now() - t0} ms for six)`, legal && Date.now() - t0 < 20_000);
		// A threat to block: a has connect-1 along the bottom from column 0.
		const b = load("../games/connect4/connect4.js");
		b.init({ seats, match: 0, seed: 1, first: "a", opts: { board, connect } });
		for (let k = 0; k < connect - 1; k++) {
			b.apply({ action: { col: k }, by: "a" });
			if (k < connect - 2) b.apply({ action: { col: cols - 1 - (k % 2) }, by: "bot_b" });
		}
		const block = await b.bot({ seat: "bot_b" });
		check(`…and blocks ${connect} in a row`, block?.col === connect - 1, block);
	}
	// The heir's copy keeps the board.
	const r = load("../games/connect4/connect4.js");
	r.init({ seats, match: 0, seed: 3, first: "a", opts: { board: "9x7", connect: 5 } });
	const heir = load("../games/connect4/connect4.js");
	heir.restore({ snapshot: JSON.parse(JSON.stringify(r.snapshot())) });
	check("an heir's restored copy plays the same board", heir.apply({ action: { col: 8 }, by: "a" }) === undefined && heir.view({ seat: null }).board[0].length === 9);
}

console.log("\nTic Tac Toe");
{
	const r = load("../sdk/v2/examples/tic-tac-toe-js/tic-tac-toe.js");
	r.init({ seats, seed: 1, first: "a", opts: {} });
	check("the default is 3x3, its view with no `n` (the conformance lanes' views)", r.view({ seat: "a" }).board.length === 9 && !("n" in r.view({ seat: "a" })));
	const f = load("../sdk/v2/examples/tic-tac-toe-js/tic-tac-toe.js");
	f.init({ seats, seed: 1, first: "a", opts: { grid: "4x4" } });
	check("4x4: sixteen squares", f.view({ seat: "a" }).board.length === 16 && f.view({ seat: "a" }).n === 4);
	for (const [i, j] of [[0, 4], [1, 5], [2, 6]]) {
		f.apply({ action: { i }, by: "a" });
		f.apply({ action: { i: j }, by: "bot_b" });
	}
	check("…three in a row does not win", f.view({ seat: "a" }).winner === null);
	f.apply({ action: { i: 3 }, by: "a" });
	check("…four does", f.view({ seat: "a" }).winner === 1);
	const g = load("../sdk/v2/examples/tic-tac-toe-js/tic-tac-toe.js");
	g.init({ seats, seed: 2, first: "a", opts: { grid: "4x4" } });
	for (const i of [0, 1, 2]) {
		g.apply({ action: { i: i * 5 }, by: "a" });
		if (i < 2) g.apply({ action: { i: 3 + i * 4 }, by: "bot_b" });
	}
	check("the bot blocks four on the diagonal", JSON.stringify(g.bot({ seat: "bot_b" })) === JSON.stringify({ i: 15 }), g.bot({ seat: "bot_b" }));
	let full = true;
	for (let seed = 0; seed < 40 && full; seed++) {
		const h = load("../sdk/v2/examples/tic-tac-toe-js/tic-tac-toe.js");
		h.init({ seats: [{ ...seats[0], id: "bot_a", bot: true }, seats[1]], seed, first: "bot_a", opts: { grid: "4x4" } });
		for (let k = 0; k < 16 && h.view({ seat: null }).winner === null; k++) {
			const who = h.turn()[0];
			full &&= h.apply({ action: h.bot({ seat: who }), by: who }) === undefined;
		}
		full &&= h.view({ seat: null }).winner !== null;
	}
	check("40 bot-against-bot 4x4 games all end, every move legal", full);
}

console.log("\nNeon Fission");
new Function(read("../games/neon-fission/rules.js"))(); // neon-fission.js reads it from globalThis
{
	const people = (n) => Array.from({ length: n }, (_, i) => ({ id: i ? `bot_${i}` : "a", name: `P${i}`, team: "A", bot: i > 0 }));
	for (const [board, n, cols, rows] of [["auto", 2, 6, 9], ["auto", 6, 8, 12], ["small", 6, 6, 9], ["large", 2, 8, 12]]) {
		const r = load("../games/neon-fission/neon-fission.js");
		r.init({ seats: people(n), seed: 4, match: 0, first: "a", opts: { board } });
		const v = r.view({ seat: "a" });
		const g = v.g ?? v;
		check(`${board === "auto" ? "by player count" : `always ${board}`}, ${n} players: ${cols}x${rows}`, g.cols === cols && g.rows === rows, { cols: g.cols, rows: g.rows });
	}
}

console.log("\nNeon Survival");
{
	const r = load("../games/neon-survival-mp/neon-survival-mp.js");
	r.init({ seats: [{ id: "a", name: "Ada", team: "A", bot: false }], match: 0, seed: 9, opts: { lives: 3 } });
	const lives = () => r.view({ seat: "a" }).s.a;
	check("three lives: the ship starts with 3", lives()[5] === 3 && r.view({ seat: "a" }).lv === 3, lives());
	// Park a drone on the ship, tick by tick: a life goes, then the shield holds, then another.
	const at = () => lives();
	const hit = () => {
		const [x, y] = at();
		r.tick({ inputs: { a: { x, y } }, dt: 1 / 60 });
	};
	const snap = r.snapshot();
	const drone = () => snap.enemies.push({ x: snap.ships.a.x, y: snap.ships.a.y, vx: 0, vy: 0, size: 12 });
	drone();
	hit();
	check("a hit costs a life, not the ship", at()[2] === 1 && at()[5] === 2 && at()[6] === 1, at());
	hit();
	check("…and the ship is untouchable a moment (still 2)", at()[5] === 2);
	snap.ms += 2100;
	drone();
	hit();
	drone();
	snap.ms += 2100;
	hit();
	check("the third hit downs it", at()[2] === 0 && at()[5] === 0, at());
	const one = load("../games/neon-survival-mp/neon-survival-mp.js");
	one.init({ seats: [{ id: "a", name: "Ada", team: "A", bot: false }], match: 0, seed: 9, opts: {} });
	const s1 = one.snapshot();
	s1.enemies.push({ x: s1.ships.a.x, y: s1.ships.a.y, vx: 0, vy: 0, size: 12 });
	one.tick({ inputs: { a: { x: s1.ships.a.x, y: s1.ships.a.y } }, dt: 1 / 60 });
	check("the default: one hit and you are down", one.view({ seat: "a" }).s.a[2] === 0 && !("lv" in one.view({ seat: "a" })));
	// Fast: the swarm spawns sooner and flies quicker.
	const runFor = (opts) => {
		const g = load("../games/neon-survival-mp/neon-survival-mp.js");
		g.init({ seats: [{ id: "a", name: "Ada", team: "A", bot: false }], match: 0, seed: 11, opts });
		const s = g.snapshot();
		for (let k = 0; k < 120; k++) {
			s.ships.a.alive = true; // keep flying: only the swarm is measured
			g.tick({ inputs: { a: { x: 5, y: 5 } }, dt: 1 / 6 });
		}
		const speeds = s.enemies.map((e) => Math.hypot(e.vx, e.vy));
		return { n: s.enemies.length, speed: speeds.reduce((a, b) => a + b, 0) / Math.max(1, speeds.length) };
	};
	const normal = runFor({});
	const fast = runFor({ pace: "fast" });
	check("fast: the swarm is quicker than normal", fast.speed > normal.speed * 1.2, { normal, fast });
}

console.log(failures ? `\n${failures} option check${failures > 1 ? "s" : ""} failed` : "\nall option checks passed");
process.exit(failures ? 1 : 0);
