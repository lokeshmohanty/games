// games/neon-fission/neon-fission.js — Neon Fission, an SDK v2 managed game.
//
// The rules are rules.js (pure, seat numbers); this file maps them onto the
// party and draws. The platform (lib/sdk-managed.js) runs the rules on the
// host, sends each phone its view, plays bot seats with `bot()`, shows the
// turn-wait banner, draws the end card and hands over to the heir.
//
// Different devices: each phone is a seat, bots fill the rest. Same device:
// the platform's quick table (SINGLE PLAYER / SAME DEVICE, lib/party.js;
// "sameDevice" in game.json) may make any bot seat a person beside the one
// player, and says so with `local` on that seat in init. Such a seat is
// still a bot id to the platform, but its turn is reported as the person's
// (turn()), so no bot plays it and no "waiting for" banner shows; the
// person's tap is applied for it. (Until 2026-11-17 the game set that table
// itself, on a screen before the first move.)

const R = globalThis.neonFissionRules;

// ------------------------------------------------------------------ rules

/** mulberry32 over a state kept in the snapshot, so an heir's bots carry on the same stream. */
function draw01() {
	s.rng = (s.rng + 0x6d2b79f5) | 0;
	let t = Math.imul(s.rng ^ (s.rng >>> 15), 1 | s.rng);
	t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
	return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

// The "Voids" option is asked before the first game only (Lokesh,
// 2026-11-23, as Ludo): friends' first game opens on the setup, the host's to
// change; PLAY AGAIN goes straight in with it; one person (alone with bots or
// people on their phone) goes straight in with the options last played on
// this phone (`opts` in the game's storage). At the end the host's phone
// offers "Next game: … · CHANGE" (`nextGame` / `setNext`, below).
let lastOpts = null;
arcade.init.then((m) => {
	const o = m?.storage?.opts;
	if (o && typeof o === "object") lastOpts = o;
});
const cleanOpts = (o) => ({ voids: o?.voids === true });
// Refusals of a tap the game had moved past (apply, below), and the
// platform's for a move from the last game: not toasted (the rejected handler).
const NOT_YOUR_TURN = "not your turn";
const PASSED = "that move has passed";
const STALE = new Set([NOT_YOUR_TURN, PASSED, "that move was for the last game"]);
// Who sets the game up: the party's host (anyone, where there is no party: the tests).
const isHost = (id) => !arcade.party?.host || id === arcade.party.host;

// { match, g, ids, names, kinds: "human"|"bot"|"local", owner, last, rng,
//   phase: "setup"|"play", opts: { voids }, seed, next }
let s = null;
const seatOf = (id) => (s ? s.ids.indexOf(id) : -1);
const hasLocal = () => s.kinds.includes("local");
/** The party id that moves for seat `i`: a local seat's person is the owner. */
const moverOf = (i) => (s.kinds[i] === "local" ? s.owner : s.ids[i]);
const nameFor = (kind, seat, name) => (kind === "local" ? `Player ${seat + 1}` : name);
// The board's size, the host's option on the pre-game page (game.json
// "options" `board`, Lokesh 2026-12-10): by player count (6x9 for up to
// four, 8x12 past that; the default), always small or always large.
let boardOpt = "auto";
const sizeFor = (n) => (boardOpt === "small" ? { cols: 6, rows: 9 } : boardOpt === "large" ? { cols: 8, rows: 12 } : R.dims(n));
/** A fresh board for `n` seats: with the Voids option, its voids dealt from the match's seed. */
function newBoard(n, opts, seed) {
	const size = sizeFor(n);
	return R.newGame(n, size, opts.voids ? R.voidsFor(size.cols, size.rows, seed | 0) : []);
}

// The rules, held here too: the host's page calls nextGame / setNext on them.
const fission = {
	init({ seats, seed, match, first, opts: platform }) {
		boardOpt = ["small", "large"].includes(platform?.board) ? platform.board : "auto";
		const level = R.levelOf(platform?.botLevel); // in the state: a reload keeps it
		const prev = s;
		const humans = seats.filter((p) => !p.bot);
		// The one person seated plays the seats of the people beside them
		// (the platform's `local`; it keeps them for PLAY AGAIN). With more
		// than one person there is no one phone to pass: those are bots.
		const owner = humans.length === 1 ? humans[0].id : null;
		const kinds = seats.map((p) => (!p.bot ? "human" : owner && p.local ? "local" : "bot"));
		let saved = null;
		try {
			saved = prev ? (prev.next ?? prev.opts) : lastOpts;
		} catch {}
		const opts = cleanOpts(saved);
		const straight = prev ? match > 0 : humans.length <= 1;
		s = {
			match: match + 1,
			phase: straight ? "play" : "setup",
			opts,
			next: null,
			seed: seed | 0,
			g: newBoard(seats.length, opts, seed),
			ids: seats.map((p) => p.id),
			bare: seats.map((p) => p.name ?? "Player"),
			names: seats.map((p, i) => nameFor(kinds[i], i, p.name ?? "Player")),
			kinds,
			owner,
			last: null,
			rng: seed | 0,
			board: boardOpt,
			level,
		};
		// Who plays first: the platform's `first`, the next seat on each
		// rematch (docs/sdk-v2.md "Who starts"); seat 0 from an older shell.
		s.g.turn = Math.max(0, s.ids.indexOf(first));
	},
	apply({ action, by }) {
		if (!action || typeof action !== "object") return "no such move";
		if (s.phase === "setup") {
			if (!isHost(by)) return "the host sets up the game";
			if (typeof action.voids === "boolean") {
				s.opts = cleanOpts({ voids: action.voids });
				const turn = s.g.turn;
				s.g = newBoard(s.ids.length, s.opts, s.seed);
				s.g.turn = turn;
				return;
			}
			if (action.start === true) {
				// Two seats at least (the manifest's minimum): the only other
				// seat leaving during the setup must not leave a game one move
				// wins (review, 2026-11-25).
				if (s.ids.length < 2) return "waiting for players";
				s.phase = "play";
				return;
			}
			return "the game has not started";
		}
		const g = s.g;
		if (g.winner !== null) return "the game is over";
		if (moverOf(g.turn) !== by) return NOT_YOUR_TURN;
		// A tap carries the move it was meant for: on one phone the same person
		// moves for several seats, so a late second tap must not land on the next.
		if (action.n !== undefined && action.n !== g.moves) return PASSED;
		const before = { owner: [...g.owner], count: [...g.count] };
		const r = R.play(g, action.cell);
		if (typeof r === "string") return r;
		s.last = { n: g.moves, cell: r.cell, seat: r.seat, waves: r.waves, before };
	},
	view({ seat }) {
		const g = s.g;
		const { cells, orbs } = R.holdings(g);
		return {
			match: s.match,
			phase: s.phase,
			voidsOn: s.opts.voids,
			voids: [...(g.voids ?? [])],
			cols: g.cols,
			rows: g.rows,
			owner: g.owner,
			count: g.count,
			turn: g.turn,
			moves: g.moves,
			winner: g.winner,
			players: s.ids.map((id, i) => ({ id, name: s.names[i], kind: s.kinds[i], out: g.out[i] !== null, gone: g.gone[i], cells: cells[i], orbs: orbs[i] })),
			you: seat ? seatOf(seat) : -1,
			// This phone plays the local seats.
			setter: !!seat && seat === s.owner,
			ownerName: s.owner ? s.names[seatOf(s.owner)] : null,
			last: s.last,
		};
	},
	turn() {
		if (s.g.winner !== null || s.phase === "setup") return [];
		return [moverOf(s.g.turn)];
	},
	bot({ seat }) {
		if (s.g.winner !== null || s.phase === "setup" || s.ids[s.g.turn] !== seat || s.kinds[s.g.turn] !== "bot") return null;
		return { cell: R.botMove(s.g, draw01, s.level) };
	},
	result() {
		const g = s.g;
		if (g.winner === null || s.phase === "setup") return null;
		const ranking = R.standings(g).map((slot) => slot.map((i) => s.ids[i]));
		const { cells, orbs } = R.holdings(g);
		const details = [
			{ label: "Turns played", value: g.moves },
			{ label: "Biggest chain", value: g.biggest.bursts ? `${g.biggest.bursts} bursts in ${g.biggest.waves} waves` : "no bursts" },
		];
		if (g.winner >= 0) details.push({ label: "Cells held at the end", value: `${cells[g.winner]} cells, ${orbs[g.winner]} orbs` });
		details.push({ label: "Grid", value: `${g.cols} × ${g.rows}${g.voids?.length ? `, ${g.voids.length} voids` : ""}` });
		// `facts` / `seatFacts`: what game.json's achievements and records read
		// (docs/platform.md): the turns, and each seat's biggest chain.
		const out = { kind: "ffa", ranking, details, facts: { turns: g.moves, finished: g.ended === "play" }, seatFacts: Object.fromEntries(s.ids.map((id, i) => [id, { chain: g.chains?.[i] ?? 0 }])) };
		// Players on this device are bot seats to the platform: the end card
		// names them as the game does (lib/sdk-managed.js, result `names`).
		if (hasLocal()) {
			out.names = Object.fromEntries(s.ids.flatMap((id, i) => (s.kinds[i] === "local" ? [[id, s.names[i]]] : [])));
			if (g.winner >= 0) out.title = `${s.names[g.winner]} wins`.slice(0, 40);
		}
		return out;
	},
	// The host's SKIP TURN: a move is missed.
	skip() {
		return R.skip(s.g);
	},
	leave({ seat }) {
		const i = seatOf(seat);
		if (i < 0) return false;
		// Before the start a seat that leaves simply goes: the board is dealt again for the rest.
		if (s.phase === "setup") {
			const keep = (_, j) => j !== i;
			const turnId = s.ids[s.g.turn];
			for (const k of ["ids", "bare", "names", "kinds"]) s[k] = s[k].filter(keep);
			s.g = newBoard(s.ids.length, s.opts, s.seed);
			s.g.turn = Math.max(0, s.ids.indexOf(turnId));
			return true;
		}
		if (seat === s.owner) {
			// Nobody is left to play the local seats: bots take them over.
			s.kinds = s.kinds.map((k) => (k === "local" ? "bot" : k));
			s.names = s.names.map((n, j) => nameFor(s.kinds[j], j, s.bare[j]));
			s.owner = null;
		}
		return R.leave(s.g, i);
	},
	snapshot: () => s,
	restore({ snapshot }) {
		s = snapshot;
		s.phase ??= "play"; // a copy from before the setup
		s.opts ??= cleanOpts(null);
		boardOpt = s.board ?? "auto";
	},
	/** Not a rule: the next game's options, for the host's page at the end ("Next game: … · CHANGE"). */
	nextGame: () => ({ ...(s.next ?? s.opts) }),
	/**
	 * Not a rule: pick the next game's options once this one is over (the
	 * platform takes no moves after the end, so the host's page calls this on
	 * its own rules, the live ones). PLAY AGAIN starts with them.
	 */
	setNext(o = {}) {
		if (s.phase !== "play" || s.g.winner === null) return "only once the game is over";
		if (typeof o.voids !== "boolean") return "no such option";
		s.next = cleanOpts({ ...(s.next ?? s.opts), ...o });
	},
};
arcade.managed(fission);

// ------------------------------------------------------------- the board

const turnEl = document.getElementById("turn");
const seatsEl = document.getElementById("seats");
const wrapEl = document.getElementById("wrap");
const canvas = document.getElementById("board");
const setupEl = document.createElement("div");
setupEl.className = "nf-setup";
setupEl.hidden = true;
const nextEl = document.createElement("div");
nextEl.className = "nf-next";
nextEl.hidden = true;
wrapEl.append(setupEl, nextEl);
const c2d = canvas.getContext("2d");
const reduced = matchMedia("(prefers-reduced-motion: reduce)");

let view = null;
let cell = 40; // CSS px per cell
let anim = null; // the chain being shown: { frames, waves, seat, cell, t0, placeMs, waveMs, settleMs, total, taken, final, timer }
let shownMove = -1; // the move whose chain has been shown (or skipped)
let painted = null; // the owners last drawn, for the tests
// The move this phone sent and has not seen come back: { match, n, at }. A
// tap while it is on its way does nothing (Android pass, 2026-12-05): a
// guest's move, or a slow phone's, takes a moment to come back, and a
// hurried second tap was sent too, refused ("not your turn"), and toasted.
let sent = null;
const SENT_MS = 3000; // a move never answered stops holding taps back after this

// How fast a chain replays is rules.js `pace`. The platform keeps the end
// card back until `arcade.idle()` says the winning one has been shown.

// Each seat's colour, an index into the theme's players: its player's pick,
// never two alike (docs/sdk-v2.md "Seat colours"; seat order on an older
// shell). Shapes do not change with it: orbs, the dashed halo, the rings.
let seatCols = [];
const seatIdx = (i) => seatCols[i] ?? i % 8;
const seatVar = (i) => `var(--p${seatIdx(i) + 1})`;
const seatColour = (i) => arcade.theme.players[seatIdx(i)];
const alpha = (rgba, a) => rgba.replace(/,\s*[\d.]+\)$/, `, ${a})`);
const glows = () => !/,\s*0\)$/.test(arcade.theme?.tokens?.glow ?? ", 0)");

function resize() {
	if (!view) return;
	const w = wrapEl.clientWidth;
	const h = wrapEl.clientHeight;
	cell = Math.max(24, Math.floor(Math.min(w / view.cols, h / view.rows, 72)));
	const dpr = Math.min(window.devicePixelRatio || 1, 3);
	canvas.style.width = `${cell * view.cols}px`;
	canvas.style.height = `${cell * view.rows}px`;
	canvas.width = Math.round(cell * view.cols * dpr);
	canvas.height = Math.round(cell * view.rows * dpr);
	c2d.setTransform(dpr, 0, 0, dpr, 0, 0);
	paint();
}

/** Orb offsets inside a cell, for 1…4 orbs (more draw as four). */
const LAYOUT = [[], [[0, 0]], [[-0.17, 0], [0.17, 0]], [[0, -0.16], [-0.16, 0.12], [0.16, 0.12]], [[-0.16, -0.16], [0.16, -0.16], [-0.16, 0.16], [0.16, 0.16]]];

// Each seat's orbs have their own shape as well as its colour, so no two
// seats read alike without colour (review, 2026-11-24: picked colours can be
// close, or one under colour blindness). The chips' dots match.
// (A ring, not a pentagon: at 1x a pentagon, a hexagon and a circle read
// alike; review, 2026-11-24.)
const SHAPES = ["circle", "square", "triangle", "diamond", "hexagon", "star", "plus", "ring"];
const shapeOf = (seat) => SHAPES[((seat % 8) + 8) % 8];
/** The path of `shape` round (x, y), about r across from the centre. */
function shapePath(shape, x, y, r) {
	const poly = (n, rot = -Math.PI / 2, rr = r) => {
		for (let k = 0; k < n; k++) {
			const a = rot + (k * 2 * Math.PI) / n;
			c2d[k ? "lineTo" : "moveTo"](x + rr * Math.cos(a), y + rr * Math.sin(a));
		}
		c2d.closePath();
	};
	c2d.beginPath();
	if (shape === "square") c2d.rect(x - r * 0.85, y - r * 0.85, r * 1.7, r * 1.7);
	else if (shape === "triangle") poly(3, -Math.PI / 2, r * 1.2);
	else if (shape === "diamond") poly(4, -Math.PI / 2, r * 1.15);
	else if (shape === "hexagon") poly(6, 0, r * 1.05);
	else if (shape === "ring") {
		// A disc with a hole: the inner circle wound the other way.
		c2d.arc(x, y, r * 1.05, 0, Math.PI * 2);
		c2d.moveTo(x + r * 0.5, y);
		c2d.arc(x, y, r * 0.5, 0, Math.PI * 2, true);
	}
	else if (shape === "star") {
		for (let k = 0; k < 10; k++) {
			const a = -Math.PI / 2 + (k * Math.PI) / 5;
			const rr = k % 2 ? r * 0.55 : r * 1.25;
			c2d[k ? "lineTo" : "moveTo"](x + rr * Math.cos(a), y + rr * Math.sin(a));
		}
		c2d.closePath();
	} else if (shape === "plus") {
		const t = r * 0.42;
		c2d.rect(x - r * 1.1, y - t, r * 2.2, t * 2);
		c2d.rect(x - t, y - r * 1.1, t * 2, r * 2.2);
	} else c2d.arc(x, y, r, 0, Math.PI * 2);
}
function orb(x, y, colour, r, seat = 0) {
	const { tokens } = arcade.theme;
	shapePath(shapeOf(seat), x, y, r);
	c2d.fillStyle = colour;
	c2d.shadowBlur = glows() ? r * 1.6 : 0;
	c2d.shadowColor = colour;
	c2d.fill();
	c2d.shadowBlur = 0;
	// A small highlight: a nucleus, not a flat dot.
	c2d.beginPath();
	c2d.arc(x - r * 0.3, y - r * 0.3, r * 0.32, 0, Math.PI * 2);
	c2d.fillStyle = alpha(arcade.theme.dark ? tokens.ink : tokens.bg, 0.55);
	c2d.fill();
}

/** One board: `owner`/`count` arrays; `hide`: cells drawn empty (mid-burst). */
function board(owner, count, { hide = null, lastCell = -1 } = {}) {
	painted = owner;
	const { tokens } = arcade.theme;
	const { cols, rows } = view;
	const W = cols * cell;
	const H = rows * cell;
	c2d.clearRect(0, 0, W, H);
	c2d.fillStyle = tokens.surface;
	c2d.fillRect(0, 0, W, H);
	for (let i = 0; i < owner.length; i++) {
		const o = owner[i];
		if (o < 0 || hide?.has(i)) continue;
		c2d.fillStyle = alpha(seatColour(o), 0.12);
		c2d.fillRect((i % cols) * cell, Math.floor(i / cols) * cell, cell, cell);
	}
	c2d.strokeStyle = tokens.rule;
	c2d.lineWidth = 1;
	c2d.beginPath();
	for (let c = 1; c < cols; c++) {
		c2d.moveTo(c * cell + 0.5, 0);
		c2d.lineTo(c * cell + 0.5, H);
	}
	for (let r = 1; r < rows; r++) {
		c2d.moveTo(0, r * cell + 0.5);
		c2d.lineTo(W, r * cell + 0.5);
	}
	c2d.stroke();
	// Voids: no cell there — the page's own background, a cross, and no grid lines over it.
	for (const i of view.voids ?? []) {
		const x = (i % cols) * cell;
		const y = Math.floor(i / cols) * cell;
		c2d.fillStyle = tokens.bg;
		c2d.fillRect(x, y, cell + 1, cell + 1);
		c2d.strokeStyle = tokens.rule;
		c2d.lineWidth = 1.5;
		c2d.beginPath();
		c2d.moveTo(x + cell * 0.3, y + cell * 0.3);
		c2d.lineTo(x + cell * 0.7, y + cell * 0.7);
		c2d.moveTo(x + cell * 0.7, y + cell * 0.3);
		c2d.lineTo(x + cell * 0.3, y + cell * 0.7);
		c2d.stroke();
	}
	const sh = R.shape(cols, rows, view.voids);
	for (let i = 0; i < owner.length; i++) {
		const o = owner[i];
		const n = hide?.has(i) ? 0 : count[i];
		if (o < 0 || !n) continue;
		const cx = (i % cols) * cell + cell / 2;
		const cy = Math.floor(i / cols) * cell + cell / 2;
		const colour = seatColour(o);
		// One orb short of bursting: a dashed halo says "unstable".
		if (n === sh.cap[i] - 1) {
			c2d.beginPath();
			c2d.setLineDash([3, 3]);
			c2d.arc(cx, cy, cell * 0.4, 0, Math.PI * 2);
			c2d.strokeStyle = alpha(colour, 0.75);
			c2d.lineWidth = 1.5;
			c2d.stroke();
			c2d.setLineDash([]);
		}
		for (const [dx, dy] of LAYOUT[Math.min(n, 4)]) orb(cx + dx * cell, cy + dy * cell, colour, cell * 0.14, o);
	}
	if (lastCell >= 0) {
		const x = (lastCell % cols) * cell;
		const y = Math.floor(lastCell / cols) * cell;
		c2d.strokeStyle = alpha(seatColour(owner[lastCell] >= 0 ? owner[lastCell] : view.last?.seat ?? 0), 0.9);
		c2d.lineWidth = 2;
		c2d.strokeRect(x + 2, y + 2, cell - 4, cell - 4);
	}
}

// One frame loop at most, however many things ask for a repaint mid-chain.
let raf = 0;
const again = () => {
	if (!raf) raf = requestAnimationFrame(() => ((raf = 0), paint()));
};

// ------------------------------------------------------------ the chain you feel
//
// Lokesh, 2026-12-06 ("make all interactions feel real", docs/feel-real.md
// §3): each wave of a chain throws sparks from every cell that bursts to its
// neighbours, makes a soft pop that rises in pitch as the chain grows, and
// buzzes the phone whose move it was. Sparks scatter a little differently
// every time; there are never more than MAX_SPARKS in the air (an eight-seat
// grid on a phone, docs/perf.md), and they are plain fills, no glow. Under
// reduced motion there are no sparks: one pop and one buzz for the chain.
const MAX_SPARKS = 160; // in the air at once, whatever the chain
const SPARK_MS = 380; // a spark's flight
const POP_GAP_MS = 55; // a long chain's waves come faster than this: one pop for several
const BUZZ_GAP_MS = 90; // and one buzz
let sparks = []; // { x0, y0, x1, y1, bend, t0, r, seat }
let feel = { sparks: 0, peak: 0, pops: 0, buzzes: 0, lastPop: -1e9, lastBuzz: -1e9 }; // counts, for the tests
/** The sparks of one wave: from each cell in it to each neighbour, as many as the cap allows. */
function burstSparks(wave, seat, now) {
	const sh = R.shape(view.cols, view.rows, view.voids);
	const lines = wave.reduce((t, i) => t + sh.nbr[i].length, 0);
	const room = MAX_SPARKS - sparks.length;
	if (room <= 0 || !lines) return;
	const per = Math.max(1, Math.min(3, Math.floor(room / lines)));
	for (const i of wave) {
		const cx = (i % view.cols) * cell + cell / 2;
		const cy = Math.floor(i / view.cols) * cell + cell / 2;
		for (const j of sh.nbr[i]) {
			const nx = (j % view.cols) * cell + cell / 2;
			const ny = Math.floor(j / view.cols) * cell + cell / 2;
			for (let k = 0; k < per && sparks.length < MAX_SPARKS; k++) {
				// Never the same twice: each spark overshoots or falls short a little, bends, and starts late.
				const reach = 0.7 + Math.random() * 0.55;
				sparks.push({ x0: cx, y0: cy, x1: cx + (nx - cx) * reach, y1: cy + (ny - cy) * reach, bend: (Math.random() - 0.5) * cell * 0.5, t0: now + Math.random() * 60, r: cell * (0.035 + Math.random() * 0.04), seat });
			}
		}
	}
	feel.peak = Math.max(feel.peak, sparks.length);
}
function drawSparks(now) {
	if (!sparks.length) return;
	c2d.save();
	sparks = sparks.filter((p) => now - p.t0 < SPARK_MS);
	for (const p of sparks) {
		const t = (now - p.t0) / SPARK_MS;
		if (t < 0) continue;
		const e = 1 - (1 - t) * (1 - t);
		// Across the line from the burst, bowed sideways by `bend`.
		const dx = p.x1 - p.x0;
		const dy = p.y1 - p.y0;
		const len = Math.hypot(dx, dy) || 1;
		const b = p.bend * Math.sin(Math.PI * e);
		c2d.globalAlpha = 1 - t;
		c2d.fillStyle = seatColour(p.seat);
		c2d.beginPath();
		c2d.arc(p.x0 + dx * e - (dy / len) * b, p.y0 + dy * e + (dx / len) * b, p.r * (1 - 0.5 * t), 0, Math.PI * 2);
		c2d.fill();
	}
	c2d.restore();
	feel.sparks = sparks.length;
}
/** Whether this phone made the move being shown: its own seat, or a person on it (a local seat). */
const mine = (seat) => !!view && (seat === view.you || (view.setter && view.players[seat]?.kind === "local"));
let audio = null;
/** A soft pop: a short falling blip, higher for a later wave (k), made here, only while sound is on. */
function pop(k) {
	if (arcade.settings?.sound === false) return;
	try {
		audio ??= new AudioContext();
		if (audio.state !== "running") return void audio.resume();
		const t = audio.currentTime;
		// A semitone a wave, up to two octaves, and a little off each time.
		const f = 260 * 2 ** (Math.min(k, 24) / 12) * (0.97 + Math.random() * 0.06);
		const o = audio.createOscillator();
		o.type = "sine";
		o.frequency.setValueAtTime(f * 1.7, t);
		o.frequency.exponentialRampToValueAtTime(f, t + 0.05);
		const g = audio.createGain();
		g.gain.setValueAtTime(0.0001, t);
		g.gain.exponentialRampToValueAtTime(0.22, t + 0.008);
		g.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
		o.connect(g).connect(audio.destination);
		o.start(t);
		o.stop(t + 0.13);
	} catch {}
}
/** Wave k of the chain is bursting: a pop, and a buzz on the mover's phone (each at most so often). */
function waveFelt(k, seat, now) {
	if (now - feel.lastPop >= POP_GAP_MS) {
		feel.lastPop = now;
		feel.pops++;
		pop(k);
	}
	if (mine(seat) && now - feel.lastBuzz >= BUZZ_GAP_MS) {
		feel.lastBuzz = now;
		feel.buzzes++;
		arcade.haptic?.(Math.min(30, 10 + k * 2));
	}
}

function paint(now = performance.now()) {
	if (!view || !arcade.theme) return;
	if (!anim) return board(view.owner, view.count, { lastCell: view.last?.cell ?? -1 });
	const { frames, waves, seat, t0, placeMs, waveMs, settleMs, total } = anim;
	const t = now - t0;
	if (t >= total) return finish();
	if (t < placeMs) {
		board(frames[0].owner, frames[0].count, { lastCell: anim.cell });
		return again();
	}
	const k = Math.floor((t - placeMs) / waveMs);
	if (k >= waves.length) {
		// The settle: the final board, each cell this move took ringed, fading.
		board(view.owner, view.count, { lastCell: anim.cell });
		const p = (t - placeMs - waves.length * waveMs) / settleMs;
		c2d.strokeStyle = alpha(seatColour(seat), 0.9 * (1 - p));
		c2d.lineWidth = 3;
		for (const i of anim.taken) c2d.strokeRect((i % view.cols) * cell + 3.5, Math.floor(i / view.cols) * cell + 3.5, cell - 7, cell - 7);
		drawSparks(now);
		return again();
	}
	if (anim.felt < k) {
		// Each wave reached, once (a frame may skip one in a fast chain: it still bursts).
		for (let w = anim.felt + 1; w <= k; w++) {
			if (!reduced.matches) burstSparks(waves[w], seat, now);
			waveFelt(w, seat, now);
		}
		anim.felt = k;
	}
	const p = (t - placeMs - k * waveMs) / waveMs;
	const e = 1 - (1 - p) * (1 - p);
	const wave = new Set(waves[k]);
	board(frames[k].owner, frames[k].count, { hide: wave });
	const colour = seatColour(seat);
	const sh = R.shape(view.cols, view.rows, view.voids);
	for (const i of wave) {
		const cx = (i % view.cols) * cell + cell / 2;
		const cy = Math.floor(i / view.cols) * cell + cell / 2;
		// The flash, then one orb flying to each neighbour.
		c2d.beginPath();
		c2d.arc(cx, cy, cell * (0.2 + 0.35 * e), 0, Math.PI * 2);
		c2d.strokeStyle = alpha(colour, 0.8 * (1 - p));
		c2d.lineWidth = 2;
		c2d.stroke();
		for (const j of sh.nbr[i]) {
			const nx = (j % view.cols) * cell + cell / 2;
			const ny = Math.floor(j / view.cols) * cell + cell / 2;
			orb(cx + (nx - cx) * e, cy + (ny - cy) * e, colour, cell * 0.13, seat);
		}
	}
	drawSparks(now);
	again();
}

/**
 * The chain is over (played out, tapped past, or replaced): the board as it
 * is, and the platform told this phone is idle, so a held end card shows.
 */
function finish() {
	if (anim) clearTimeout(anim.timer);
	anim = null;
	sparks = [];
	feel.sparks = 0;
	hud();
	renderNext();
	paint();
	// `?.`: a shell from before `idle` (2026-11-15) has no such call.
	arcade.idle?.();
}

/** Start showing the chain of `last` (a move this phone has not shown yet). */
function animate(last) {
	if (!last?.before || !last.waves.length) return;
	if (reduced.matches) return void waveFelt(0, last.seat, performance.now()); // no flight: one pop, one buzz

	const { cols, rows } = view;
	const sh = R.shape(cols, rows, view.voids);
	const o = [...last.before.owner];
	const c = [...last.before.count];
	o[last.cell] = last.seat;
	c[last.cell]++;
	const frames = [{ owner: [...o], count: [...c] }];
	for (const wave of last.waves) {
		for (const i of wave) {
			c[i] -= sh.cap[i];
			if (c[i] <= 0) {
				c[i] = 0;
				o[i] = -1;
			}
			for (const j of sh.nbr[i]) {
				o[j] = last.seat;
				c[j]++;
			}
		}
		frames.push({ owner: [...o], count: [...c] });
	}
	// A long chain runs faster, within its budget (rules.js `pace`).
	const final = view.winner !== null;
	const { placeMs, waveMs, settleMs, total } = R.pace(last.waves.length, final);
	const taken = view.owner.flatMap((o, i) => (o === last.seat && last.before.owner[i] !== last.seat ? [i] : []));
	anim = { frames, waves: last.waves, seat: last.seat, cell: last.cell, t0: performance.now(), placeMs, waveMs, settleMs, total, taken, final, felt: -1 };
	// Frames stop in a hidden tab; this does not, so the end card is not held for nothing.
	anim.timer = setTimeout(() => anim && performance.now() - anim.t0 >= anim.total && finish(), total + 50);
}

const canPlay = () =>
	!!view && view.winner === null && view.phase !== "setup" && (view.turn === view.you || (view.setter && view.players[view.turn]?.kind === "local"));

function hud() {
	if (!view) return;
	const { players } = view;
	const turnSeat = view.winner !== null ? view.winner : view.turn;
	const local = players.some((p) => p.kind === "local");
	let text = "";
	let sub = "";
	if (view.phase === "setup") text = "Setting up";
	else if (view.winner !== null) text = view.winner >= 0 ? (view.winner === view.you && !local ? "You win" : `${players[view.winner].name} wins`) : "Game over";
	else if (players[view.turn].kind === "local" && view.setter) {
		text = players[view.turn].name;
		sub = "pass the phone";
	} else if (view.turn === view.you) {
		text = local ? view.ownerName ?? "Your turn" : "Your turn";
		if (local) sub = "your turn";
	} else text = `${players[view.turn].name}'s turn`;
	const dot = document.createElement("span");
	dot.className = "dot";
	if (turnSeat >= 0) dot.dataset.shape = shapeOf(turnSeat);
	const label = document.createElement("span");
	label.className = "label";
	label.textContent = text;
	const parts = [dot, label];
	if (sub) {
		const s2 = document.createElement("span");
		s2.className = "sub";
		s2.textContent = `— ${sub}`;
		parts.push(s2);
	}
	turnEl.replaceChildren(...parts);
	turnEl.style.setProperty("--seat", turnSeat < 0 ? "var(--accent)" : seatVar(turnSeat));
	seatsEl.replaceChildren(
		...players.map((p, i) => {
			const chip = document.createElement("span");
			chip.className = "chip" + (view.winner === null && i === view.turn ? " is-turn" : "") + (p.out || p.gone ? " is-out" : "");
			chip.style.setProperty("--seat", seatVar(i));
			chip.title = p.name;
			const d = document.createElement("span");
			d.className = "dot";
			d.dataset.shape = shapeOf(i);
			const nm = document.createElement("span");
			nm.className = "name";
			nm.textContent = i === view.you ? "You" : p.name;
			const n = document.createElement("span");
			n.className = "n";
			n.textContent = String(p.cells);
			chip.append(d, nm, n);
			return chip;
		}),
	);
}

// ---------------------------------------------------------------- setup
//
// Friends' first game only: the host picks a plain grid or VOIDS (2 to 4
// cells taken out, turned 180° about the centre) and STARTs; everyone else
// sees what is picked. The grid behind shows the voids as they are picked.

const el = (tag, className, text) => {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text != null) node.textContent = text;
	return node;
};
const optsText = (o) => (o.voids ? "voids" : "plain grid");
/** PLAIN GRID / VOIDS, the one pressed showing which. */
function voidButtons(on, pick) {
	const group = el("div", "nf-choice");
	group.setAttribute("role", "group");
	group.setAttribute("aria-label", "Grid");
	for (const [value, label] of [[false, "PLAIN GRID"], [true, "VOIDS"]]) {
		const btn = el("button", "neon-btn", label);
		btn.type = "button";
		btn.dataset.voids = String(value);
		btn.setAttribute("aria-pressed", String(on === value));
		btn.onclick = () => pick(value);
		group.append(btn);
	}
	return group;
}
let lastSetup = "";
function renderSetup() {
	const on = view?.phase === "setup";
	setupEl.hidden = !on;
	wrapEl.classList.toggle("is-setup", on);
	if (!on) return void (lastSetup = "");
	const host = arcade.isHost();
	const alone = view.players.length < 2;
	const key = JSON.stringify([view.voidsOn, host, arcade.party?.host, alone]);
	if (key === lastSetup) return;
	lastSetup = key;
	const parts = [el("h2", null, "NEON FISSION")];
	if (host) {
		parts.push(el("p", null, "Voids take a few cells out of the grid: the cells beside them hold one orb fewer."));
		parts.push(voidButtons(view.voidsOn, (voids) => arcade.act({ voids })));
		const start = el("button", "neon-btn neon-btn--accent nf-start", "START");
		start.type = "button";
		start.disabled = alone;
		start.onclick = () => arcade.act({ start: true });
		if (alone) parts.push(el("p", null, "Waiting for players: add a bot or invite a friend."));
		parts.push(start);
	} else {
		const hostName = arcade.party?.members?.find((p) => p.id === arcade.party?.host)?.name || "The host";
		// The host's choice, live and disabled here (2026-12-10).
		parts.push(el("p", "nf-setup-host", `${hostName} is setting up the game.`));
		const choice = voidButtons(view.voidsOn, () => {});
		for (const b of choice.querySelectorAll("button")) b.disabled = true;
		const start = el("button", "neon-btn neon-btn--accent nf-start", "START");
		start.type = "button";
		start.disabled = true;
		parts.push(choice, start);
	}
	setupEl.replaceChildren(...parts);
}

// ------------------------------------------------------------ next game
//
// At the end the host's phone says what PLAY AGAIN starts — "Next game:
// plain grid · CHANGE" — over the top of the grid, clear of the shell's card
// (SEE THE BOARD tucks it to the bottom). The pick goes to the host's own
// rules, the live ones, and is kept on this phone.

let choosingNext = false;
function nextGame() {
	if (!view || view.phase !== "play" || view.winner === null || anim || !arcade.isHost()) return null;
	try {
		return fission.nextGame();
	} catch {
		return null;
	}
}
function keepOpts(o) {
	if (JSON.stringify(o) === JSON.stringify(lastOpts)) return;
	lastOpts = { ...o };
	arcade.send("store.set", { key: "opts", value: lastOpts });
}
let lastNext = "";
function renderNext() {
	const n = nextGame();
	if (!n) choosingNext = false;
	const key = JSON.stringify([n, choosingNext]);
	if (key === lastNext) return;
	lastNext = key;
	nextEl.hidden = !n;
	if (!n) return void nextEl.replaceChildren();
	const change = el("button", "neon-btn nf-next-change", choosingNext ? "DONE" : "CHANGE");
	change.type = "button";
	change.setAttribute("aria-label", choosingNext ? "Done choosing the next game" : "Change the next game's grid");
	change.onclick = () => {
		choosingNext = !choosingNext;
		renderNext();
	};
	const what = el("span");
	what.append(document.createTextNode("Next game: "), el("b", null, optsText(n)));
	const line = el("div", "nf-next-line");
	line.append(what, change);
	if (!choosingNext) return void nextEl.replaceChildren(line);
	nextEl.replaceChildren(
		line,
		voidButtons(n.voids, (voids) => {
			if (fission.setNext({ voids }) !== undefined) return;
			keepOpts(fission.nextGame());
			renderNext();
		}),
	);
}

// Sound may start only from a press (the browser's rule): wake it on the first.
canvas.addEventListener("pointerdown", () => {
	if (arcade.settings?.sound === false) return;
	try {
		audio ??= new AudioContext();
		if (audio.state === "suspended") audio.resume();
	} catch {}
});
canvas.addEventListener("click", (e) => {
	if (anim) {
		// A tap during a chain skips it to the end; it is not a move.
		return finish();
	}
	if (!canPlay()) return;
	const rect = canvas.getBoundingClientRect();
	const c = Math.floor((e.clientX - rect.left) / cell);
	const r = Math.floor((e.clientY - rect.top) / cell);
	if (c < 0 || c >= view.cols || r < 0 || r >= view.rows) return;
	const i = r * view.cols + c;
	if (view.voids?.includes(i)) return arcade.toast("There is no cell there.", "warn");
	const o = view.owner[i];
	if (o !== -1 && o !== view.turn) return arcade.toast("That cell is taken: play an empty one or your own.", "warn");
	if (sent && sent.match === view.match && sent.n === view.moves && performance.now() - sent.at < SENT_MS) return;
	sent = { match: view.match, n: view.moves, at: performance.now() };
	arcade.act({ cell: i, n: view.moves });
});

// The grid is sized when the window changes and when a match begins — after
// the turn line and the chips are filled in: sized before them, eight
// players' chips took another 50px and the grid ran 20px off a 354x696
// phone. Not on a chip's reflow mid-game (review 2026-11-19: watching #wrap
// shrank the grid under a finger); a chip's count is two digits wide
// whatever it holds (neon-fission.css), so the chips keep their rows.
addEventListener("resize", resize);
arcade.on("theme.set", () => paint());
arcade.on("view", ({ state }) => {
	const first = !view;
	const reshaped = !view || view.cols !== state.cols || view.rows !== state.rows || String(view.voids) !== String(state.voids);
	const fresh = view && state.match !== view.match;
	view = state;
	seatCols = arcade.seatColors?.(state.players.map((p) => p.id ?? "")) ?? [];
	if (fresh) shownMove = -1;
	const last = state.last;
	if (last && last.n !== shownMove) {
		// A phone that (re)joins mid-game draws the board as it is.
		const showIt = !first && last.n === state.moves;
		shownMove = last.n;
		if (anim) clearTimeout(anim.timer);
		anim = null;
		if (showIt) animate(last);
	} else if (!last && anim) {
		clearTimeout(anim.timer);
		anim = null;
	}
	// The turn line and chips wait for a winning chain to play out, so they
	// do not announce the winner over it (finish() draws them).
	if (!anim?.final) hud();
	// The options played, kept on the host's phone for its next one-person game.
	if (state.phase === "play" && arcade.isHost()) keepOpts({ voids: !!state.voidsOn });
	renderSetup();
	renderNext();
	if (reshaped || fresh) resize(); // paints
	else paint();
	// Nothing to replay: this view is shown (else finish() says so).
	if (!anim) arcade.idle?.();
});
arcade.on("rejected", (m) => {
	sent = null;
	// A tap the game had already moved past (its turn over, its move made):
	// the next view shows why, and a notice would only say "too quick".
	if (STALE.has(m.reason)) return;
	arcade.toast(m.reason, "warn");
});
arcade.init.then(resize);

/** The game as this phone sees it, for the tests. */
arcade.debug = () => (view ? { ...view, canPlay: canPlay(), animating: !!anim, replayMs: anim ? Math.round(anim.total) : 0, painted, cell, feel: { ...feel }, colors: view.players.map((_, i) => seatIdx(i)), shapes: view.players.map((_, i) => shapeOf(i)) } : { match: null });
