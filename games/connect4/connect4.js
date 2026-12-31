// games/connect4/connect4.js — Connect 4, an SDK v2 managed game.
//
// The game is its rules and a canvas. The platform (lib/sdk-managed.js) runs
// the rules on the host, sends each phone its view, plays the bot seat with
// `bot()`, shows the turn-wait banner, reports the result, draws the end
// card with PLAY AGAIN, and hands the board to the heir if the host leaves.
// (The v1 version wrote all of that by hand: 576 lines.)
//
// Seats come from the party's teams: Team A plays red, Team B yellow. Those
// are the sides' names in the rules; each side's discs are drawn in its
// player's own colour (docs/sdk-v2.md "Seat colours": the party's picker),
// which is red and yellow for nobody having picked.

// The board and the line to make: 7x6 and four by default; the host may
// pick 8x7 or 9x7, and on those five in a row (Lokesh, 2026-12-10; the
// platform's options, game.json "options", reach `init` as `opts`). Every
// phone takes them from the view (`setDims`).
let COLS = 7;
let ROWS = 6;
let NEED = 4;
const BOARDS = { "7x6": [7, 6], "8x7": [8, 7], "9x7": [9, 7] };
/** The board's size and the line to make, from the options; anything else is the default. */
function dimsOf(opts) {
	const [cols, rows] = BOARDS[opts?.board] ?? BOARDS["7x6"];
	const need = Number(opts?.connect) === 5 && cols > 7 ? 5 : 4;
	return { cols, rows, need };
}
const RED = 1;
const YELLOW = 2;

// ------------------------------------------------------------------ rules

const emptyBoard = () => Array.from({ length: ROWS }, () => Array(COLS).fill(0));
const dropRowIn = (board, col) => {
	for (let r = ROWS - 1; r >= 0; r--) if (board[r][col] === 0) return r;
	return -1;
};
function checkWin(board, row, col, player) {
	for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
		let count = 1;
		for (const sign of [1, -1]) {
			for (let d = 1; d < NEED; d++) {
				const r = row + dr * d * sign;
				const c = col + dc * d * sign;
				if (r < 0 || r >= ROWS || c < 0 || c >= COLS || board[r][c] !== player) break;
				count++;
			}
		}
		if (count >= NEED) return true;
	}
	return false;
}
const isDraw = (board) => board[0].every((v) => v !== 0);
/** The cells of `player`'s winning line through (row, col), as "a1" (column, row from the bottom). */
function winLine(board, row, col, player) {
	for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
		const cells = [[row, col]];
		for (const sign of [1, -1]) {
			for (let d = 1; ; d++) {
				const r = row + dr * d * sign;
				const c = col + dc * d * sign;
				if (r < 0 || r >= ROWS || c < 0 || c >= COLS || board[r][c] !== player) break;
				cells[sign > 0 ? "push" : "unshift"]([r, c]);
			}
		}
		if (cells.length >= NEED) return cells.sort((a, b) => a[1] - b[1] || b[0] - a[0]).map(([r, c]) => `${"abcdefghi"[c]}${ROWS - r}`);
	}
	return null;
}

// The bot: plain minimax with alpha-beta over a 7x6 board, a full-width
// search to five plies. Five sees a double threat being built two moves out,
// which is where Connect 4 is won, while stopping short of a solved game's
// deadening perfection.
//
// It does not fit in a frame on a phone: in one go it held the frame for
// 63-174 ms a move on a OnePlus (2026-11-15), 90-135 ms at 4x CPU here. So
// the same search runs in slices (`sliced`): a generator that yields every
// SLICE_MS, continued on the next macrotask, and `bot()` returns a promise
// of its move, which the runtime awaits (docs/sdk-v2.md "Managed state").
// The search and its answer are unchanged; only when it runs is.
const SLICE_MS = 8; // the longest stretch the search keeps the frame
// Each search has its own context, { end, deadline, abort }: `end` is when its
// running slice should yield, `deadline` when an iterative-deepening search
// gives up the iteration it is in. Two overlapping bot calls (the 5 s retry)
// cannot interleave through globals.
// The clock is read at every position searched: read every 64th, the first
// slice of a game ran 33 ms at 4x CPU (the search's code still cold, 2026-11-25)
// and 175 ms on a loaded machine, past the 50 ms of a long task. Read at every
// one, no slice ran past 10 ms, in as many slices a move as before.
// Centre-out: alpha-beta prunes far more when the likely-best move comes first.
let BOT_ORDER = [3, 2, 4, 1, 5, 0, 6];
// Every NEED-in-a-row line, computed once per board: the evaluation walks these.
let WINDOWS = [];
function windows() {
	const out = [];
	const k = NEED - 1;
	const line = (r, c, dr, dc) => Array.from({ length: NEED }, (_, i) => [r + dr * i, c + dc * i]);
	for (let r = 0; r < ROWS; r++) {
		for (let c = 0; c < COLS; c++) {
			if (c + k < COLS) out.push(line(r, c, 0, 1));
			if (r + k < ROWS) out.push(line(r, c, 1, 0));
			if (r + k < ROWS && c + k < COLS) out.push(line(r, c, 1, 1));
			if (r + k < ROWS && c - k >= 0) out.push(line(r, c, 1, -1));
		}
	}
	return out;
}
/** Take a board's size and line: the search's tables follow. */
function setDims({ cols, rows, need }) {
	if (cols === COLS && rows === ROWS && need === NEED && WINDOWS.length) return false;
	COLS = cols;
	ROWS = rows;
	NEED = need;
	const mid = (COLS - 1) / 2;
	BOT_ORDER = [...Array(COLS).keys()].sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid) || a - b);
	WINDOWS = windows();
	return true;
}
setDims({ cols: 7, rows: 6, need: 4 });

/** A quiet position's worth, from `me`'s side. */
function evaluate(board, me) {
	const foe = me === RED ? YELLOW : RED;
	let score = 0;
	const centre = Math.floor(COLS / 2);
	for (let r = 0; r < ROWS; r++) if (board[r][centre] === me) score += 6; // the centre takes part in most lines
	const n = WINDOWS.length;
	for (let i = 0; i < n; i++) {
		const w = WINDOWS[i];
		let mine = 0;
		let theirs = 0;
		for (let k = 0; k < NEED; k++) {
			const v = board[w[k][0]][w[k][1]];
			if (v === me) mine++;
			else if (v === foe) theirs++;
		}
		if (mine && theirs) continue; // a line both colours sit in is dead
		if (mine === NEED - 1) score += 50;
		else if (mine === NEED - 2) score += 8;
		else if (theirs === NEED - 1) score -= 60;
		else if (theirs === NEED - 2) score -= 8;
	}
	return score;
}

/**
 * Minimax with alpha-beta, scored from `me`'s side; `board` is restored in
 * place. A generator: it pauses (yield) when the slice is spent, and returns
 * the value.
 */
function* search(ctx, board, depth, alpha, beta, turn, me) {
	const now = performance.now();
	if (now >= ctx.deadline) ctx.abort = true;
	if (ctx.abort) return 0;
	if (now >= ctx.end) yield;
	const cols = BOT_ORDER.filter((c) => board[0][c] === 0);
	if (!cols.length) return 0;
	const maximising = turn === me;
	let best = maximising ? -Infinity : Infinity;
	for (const c of cols) {
		const r = dropRowIn(board, c);
		board[r][c] = turn;
		let value;
		// Depth is added so a sooner win outranks a later one, and a loss is
		// postponed rather than walked into.
		if (checkWin(board, r, c, turn)) value = maximising ? 10000 + depth : -10000 - depth;
		else if (depth === 0) value = evaluate(board, me);
		else value = yield* search(ctx, board, depth - 1, alpha, beta, turn === RED ? YELLOW : RED, me);
		board[r][c] = 0;
		if (ctx.abort) return 0;
		if (maximising) {
			best = Math.max(best, value);
			alpha = Math.max(alpha, best);
		} else {
			best = Math.min(best, value);
			beta = Math.min(beta, best);
		}
		if (alpha >= beta) break;
	}
	return best;
}

// Variety (Lokesh, 2026-11-24): among columns whose value is within MARGIN
// of the best, the bot picks at random — a draw from the match's `seed` — so
// two games do not open the same way. Never among wins or losses: a column
// that wins, or one whose search sees a forced result, is played or avoided
// exactly as before. MARGIN is one "two in a line" (evaluate's 8): 11 of 12
// seeds open a bots-only game differently over eight moves (6 gave 4).
const MARGIN = 8;
// The bot's level (2026-12-31, game.json "botLevels"; `opts.botLevel`, one for
// every bot, "medium" when missing or unknown). depth: plies searched (one
// less on the bigger boards, never under 2; medium is the bot as it was before
// there were levels); budget (hard): once that depth is done, it deepens one
// ply at a time while this many ms of search remain, so it sees further as the
// board fills; margin: how far from the best
// a column may be and still be drawn; blunder: the chance of a random column
// that does not hand over a win, instead of the search's; block: the chance
// that an immediate win of the opponent's is still blocked when it blunders.
const LEVELS = {
	easy: { depth: 2, margin: 48, blunder: 0.2, block: 0.85 },
	medium: { depth: 5, margin: MARGIN, blunder: 0, block: 1 },
	hard: { depth: 5, margin: 4, blunder: 0, block: 1, budget: 250 },
};
const levelOf = (v) => (Object.hasOwn(LEVELS, v) ? v : "medium");
const DECIDED = 5000; // a search value past this is a forced win or loss

/** A small seeded generator (mulberry32) whose whole state is one number, so it travels in a snapshot. */
function rng(seed) {
	let a = seed >>> 0;
	const next = () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	return { next, state: () => a };
}

/**
 * The column the side `me` plays. Never a full column. A generator, as
 * `search`. `pick` (0..1) chooses among the near-best columns; 0 is the
 * first of them in centre-out order.
 */
function* columnFor(ctx, board0, me, pick = 0, level = "medium", dice = null) {
	const L = LEVELS[levelOf(level)];
	const depth = Math.max(2, L.depth - (L.depth > 2 && COLS > 7 ? 1 : 0)); // one less on the bigger boards
	const board = board0.map((row) => [...row]);
	const cols = BOT_ORDER.filter((c) => board[0][c] === 0);
	// A mistake (easy): a random column that does not give the opponent a win
	// on top of it; the opponent's immediate win is still blocked `block` of the time.
	if (dice && L.blunder && dice.next() < L.blunder) {
		const foe = me === RED ? YELLOW : RED;
		const wins = (who) => cols.filter((c) => {
			const r = dropRowIn(board, c);
			board[r][c] = who;
			const w = checkWin(board, r, c, who);
			board[r][c] = 0;
			return w;
		});
		const mine = wins(me);
		const theirs = wins(foe);
		if (mine.length) return mine[0];
		if (theirs.length && dice.next() < L.block) return theirs[0];
		const safe = cols.filter((c) => {
			const r = dropRowIn(board, c);
			board[r][c] = me;
			const ok = r === 0 || (board[r - 1][c] = foe, !checkWin(board, r - 1, c, foe));
			if (r > 0) board[r - 1][c] = 0;
			board[r][c] = 0;
			return ok;
		});
		const from = safe.length ? safe : cols;
		return from[Math.min(from.length - 1, Math.floor(dice.next() * from.length))];
	}
	// Every column's value at `d` plies, or null when the deadline cut the iteration short.
	function* valuesAt(d) {
		const out = [];
		for (const c of cols) {
			const r = dropRowIn(board, c);
			board[r][c] = me;
			const value = checkWin(board, r, c, me) ? Infinity : yield* search(ctx, board, d - 1, -Infinity, Infinity, me === RED ? YELLOW : RED, me);
			board[r][c] = 0;
			if (ctx.abort) return null;
			out.push(value);
		}
		return out;
	}
	let values = yield* valuesAt(depth); // never cut short: the deadline is not set yet
	if (L.budget) {
		// Iterative deepening: the last finished iteration answers. Stops at a
		// forced result or when the board has no more plies to look.
		const empties = board.reduce((n, row) => n + row.filter((x) => !x).length, 0);
		ctx.deadline = performance.now() + L.budget;
		for (let d = depth + 1; d <= empties && Math.max(...values) < DECIDED && Math.min(...values) > -DECIDED; d++) {
			const v = yield* valuesAt(d);
			if (!v) break;
			values = v;
		}
	}
	const best = Math.max(...values);
	const near = cols.filter((_, i) => (best >= DECIDED ? values[i] === best : values[i] >= best - L.margin && values[i] > -DECIDED));
	if (!near.length) return cols[values.indexOf(best)]; // every column loses: the longest resistance, as before
	return near[Math.min(near.length - 1, Math.floor(pick * near.length))];
}

/**
 * Run generator `gen` in slices of SLICE_MS, each its own macrotask (a
 * MessageChannel message: no setTimeout's 4 ms clamp), so the frame can draw
 * and take taps between them. Resolves to what it returns.
 */
function sliced(gen, ctx) {
	return new Promise((done, fail) => {
		const ch = new MessageChannel();
		const step = () => {
			ctx.end = performance.now() + SLICE_MS;
			try {
				const r = gen.next();
				if (!r.done) return ch.port2.postMessage(0);
				ch.port1.close();
				done(r.value);
			} catch (err) {
				ch.port1.close();
				fail(err);
			} finally {
				ctx.end = Infinity;
			}
		};
		ch.port1.onmessage = step;
		step();
	});
}

/** The column the side `me` plays, without holding the frame: a promise. */
const chooseColumn = (board, me, pick, level, dice) => {
	const ctx = { end: Infinity, deadline: Infinity, abort: false };
	return sliced(columnFor(ctx, board, me, pick, level, dice), ctx);
};

let s = null; // { match, board, turn, winner, started, red, yellow, moves, line, last, rng }
const colourOf = (id) => (id === s.red ? RED : id === s.yellow ? YELLOW : 0);
const idOf = (colour) => (colour === RED ? s.red : s.yellow);

arcade.managed({
	init({ seats, match, first, seed, opts }) {
		const dims = dimsOf(opts);
		const level = levelOf(opts?.botLevel); // in the snapshot: a reload keeps it
		setDims(dims);
		const team = (t, i) => (seats.find((p) => p.team === t) ?? seats[i])?.id ?? null;
		// `rng`: the bot's generator, from the match's seed (a run replays); in the snapshot, not the view.
		s = { match: match + 1, ...dims, level, board: emptyBoard(), turn: RED, winner: null, started: true, red: team("A", 0), yellow: team("B", 1), moves: 0, line: null, last: null, rng: (Math.abs(Math.floor(Number(seed) || 0)) ^ 0xc0ec4) >>> 0 };
		// Who drops first: the platform's `first`, which takes turns between
		// rematches (docs/sdk-v2.md "Who starts"). Red stays red; only the
		// opening move changes hands. An older shell sends none: red starts.
		if (first && first === s.yellow) s.turn = YELLOW;
	},
	apply({ action, by }) {
		const col = action?.col;
		if (s.winner !== null) return "the game is over";
		if (colourOf(by) !== s.turn) return "not your turn";
		if (!Number.isInteger(col) || col < 0 || col >= COLS) return "no such column";
		const row = dropRowIn(s.board, col);
		if (row < 0) return "that column is full";
		s.board[row][col] = s.turn;
		s.moves = (s.moves ?? 0) + 1;
		s.last = [row, col]; // the disc dropped last, its cell edged on every phone
		if (checkWin(s.board, row, col, s.turn)) {
			s.winner = s.turn;
			s.line = winLine(s.board, row, col, s.turn);
		}
		else if (isDraw(s.board)) s.winner = 0;
		else s.turn = s.turn === RED ? YELLOW : RED;
	},
	view: ({ seat }) => {
		const { rng: _, ...shown } = s;
		return { ...shown, board: s.board.map((r) => [...r]), you: seat ? colourOf(seat) : 0 };
	},
	turn: () => (s.winner === null && s.red && s.yellow ? [idOf(s.turn)] : []),
	// A promise: the runtime awaits it, and the platform's queue holds every
	// other rules call until it settles, so `s` cannot change under it.
	// The draw comes first, so the generator moves on once per move asked.
	bot: async () => {
		const r = rng(s.rng ?? 0);
		const pick = r.next();
		const col = await chooseColumn(s.board, s.turn, pick, s.level, r);
		s.rng = r.state(); // after the extra draws a mistake takes
		return { col };
	},
	result() {
		if (s.winner === null) return null;
		const places = (...slots) => slots.map((x) => x.filter(Boolean)).filter((x) => x.length);
		const ranking = s.winner === 0 ? places([s.red, s.yellow]) : places([idOf(s.winner)], [idOf(s.winner === RED ? YELLOW : RED)]);
		// The end card's DETAILS (docs/sdk-v2.md, result `details`).
		const details = [{ label: "Moves played", value: s.moves ?? 0 }];
		if (s.line) details.push({ label: "Winning line", value: s.line.join(" ") });
		// `facts`: what game.json's achievements and records read (docs/platform.md).
		// four: won with four in a row (not because the other left).
		return { kind: "duel", ranking, details, facts: { moves: s.moves ?? 0, four: !!s.line } };
	},
	skip() {
		s.turn = s.turn === RED ? YELLOW : RED;
		return true;
	},
	// A seated player left the party for good: the one still sitting wins.
	leave({ seat }) {
		const gone = colourOf(seat);
		if (!gone || s.winner !== null) return false;
		s.winner = gone === RED ? YELLOW : RED;
		return true;
	},
	snapshot: () => s,
	restore({ snapshot }) {
		s = snapshot;
		setDims(dimsOf(s.cols ? { board: `${s.cols}x${s.rows}`, connect: s.need } : null));
	},
});

// ------------------------------------------------------------- the board

const style = document.createElement("style");
style.textContent = `
	#game { position: absolute; inset: 0; display: flex; flex-direction: column;
		align-items: center; justify-content: center; gap: 12px; padding: 12px; }
	#hud { font-size: clamp(0.9rem, 3vw, 1.2rem); color: var(--accent);
		text-shadow: 0 0 8px var(--accent-glow); text-align: center; min-height: 1.5em; }
	#hud .you-side { text-shadow: 0 0 8px var(--glow); }
	#hud .you-spec { color: var(--muted); }
	#moved { font-size: clamp(0.8rem, 2.6vw, 1rem); color: var(--muted); min-height: 1.4em; text-align: center; }
	#board { box-sizing: content-box; border: 3px solid var(--rule); border-radius: 12px;
		box-shadow: 0 0 30px var(--glow); touch-action: none; }
	/* The disc in your hand, above the board (placeHeld): yours to drag along the top. */
	#held { position: absolute; left: 0; top: 0; border-radius: 50%; pointer-events: none; z-index: 2;
		box-shadow: 0 6px 14px rgb(0 0 0 / 0.25), 0 0 14px var(--glow); transition: transform 90ms ease-out; } /* theme-exempt: a shadow is dark in every theme */
	#held.grab { transition: transform 40ms linear; }
	@media (prefers-reduced-motion: reduce) { #held { transition: none; } }
`;
document.head.append(style);
const hudEl = document.getElementById("hud");
// The last move in words, for anyone who cannot see its edge: "Yellow dropped
// in column 6". Said for a move this phone sees made; a first view says nothing.
const movedEl = document.getElementById("moved");
const canvas = document.getElementById("board");
const c2d = canvas.getContext("2d");
let view = null;
let hoverCol = -1;
// The last move: the cell of the disc in view.last has its edge drawn, in
// the disc's own colour (as Tic Tac Toe's last cell; a square edge, so it
// reads without colour too). A move this phone sees made falls into place
// first (`drop`); a first view (a joiner, a new host's frame), a rematch, a
// jump of several moves, or reduced motion draws the edge at once.
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const FALL_MS = 260; // the longest fall, top row to bottom
const SETTLE_MS = 220; // the edge settling as it lands (and the disc's bounce)
const HELD_ROOM = 0.9; // the margin above the board for the disc in hand, in cells
let drop = null; // { row, col, t0, fall } while a disc falls and settles
let drops = 0; // falls started, for the tests
let marked = null; // [row, col] the last move's edge was last painted on, for the tests
let raf = 0;

/** "rgba(r, g, b, a)" with its alpha replaced. */
const alpha = (rgba, a) => rgba.replace(/,\s*[\d.]+\)$/, `, ${a})`);

// The board is cell x 7 by cell x 6 CSS px; its backing store holds dpr times
// that a side, so a phone's screen draws it sharp (at 1x it was blurry on a
// DPR-3.5 OnePlus, 2026-11-15). DPR is capped at 3, as Neon Fission's: past
// that the fill grows and the eye cannot tell. Drawing and hit-testing stay in
// CSS px; only the transform knows about dpr.
const DPR_MAX = 3;
let cell = 20; // CSS px per cell
let dpr = 1; // backing pixels per CSS px
// The size is set here and only here: a CSS max-width/max-height on #board
// squeezed one axis of it (at 1280x650, 70vh made it 553x455, discs 4% wide,
// review 2026-11-19), so its old limits (95vw, 70vh) are in these sums.
function resize() {
	const maxW = Math.min(window.innerWidth - 24, window.innerWidth * 0.95, 560);
	const maxH = Math.min(window.innerHeight - 176, window.innerHeight * 0.7); // 176: the HUD, the move line under the board, the gaps
	// ROWS + HELD_ROOM: the disc in hand sits above the board, in a margin of its own.
	cell = Math.max(20, Math.floor(Math.min(maxW / COLS, maxH / (ROWS + HELD_ROOM))));
	canvas.style.marginTop = `${Math.round(cell * HELD_ROOM)}px`;
	dpr = Math.min(window.devicePixelRatio || 1, DPR_MAX);
	canvas.style.width = `${cell * COLS}px`;
	canvas.style.height = `${cell * ROWS}px`;
	canvas.width = Math.round(cell * COLS * dpr);
	canvas.height = Math.round(cell * ROWS * dpr);
	c2d.setTransform(dpr, 0, 0, dpr, 0, 0);
	watchDpr();
	draw();
	placeHeld();
}
// A ratio change need not fire "resize" (a window dragged to another screen,
// some zooms): a query on the current ratio fires once when it stops
// matching, and resize() arms a fresh one for the new ratio.
let dprQuery = null;
function watchDpr() {
	const now = window.devicePixelRatio || 1;
	if (dprQuery?.ratio === now) return;
	dprQuery?.mq.removeEventListener("change", resize);
	const mq = matchMedia(`(resolution: ${now}dppx)`);
	mq.addEventListener("change", resize);
	dprQuery = { mq, ratio: now };
}

// Each side's colour, an index into the theme's players: its player's pick,
// never the other side's (sdk/v2/runtime.js seatColors); the theme's first
// two, red and yellow, on an older shell or before anyone picks.
let sideCols = [0, 1];
const sideIdx = (v) => sideCols[v === RED ? 0 : 1];
// And each side's mark, so the two never differ by colour alone (picked
// colours can be close, or one under colour blindness: review, 2026-11-24):
// red's discs are solid, yellow's have a hollow centre.
const MARKS = ["solid", "ring"];
const GLYPHS = ["●", "◎"];
/** Punch yellow's hollow into the disc just filled at (x, y). */
function mark(v, x, y, tokens) {
	if (v !== YELLOW) return;
	c2d.beginPath();
	c2d.arc(x, y, cell * 0.17, 0, Math.PI * 2);
	c2d.fillStyle = tokens.bg;
	c2d.fill();
}
/** "Red", "Blue"…: a side's colour in this theme's words. */
const sideName = (v) => arcade.theme?.playerNames?.[sideIdx(v)] ?? (v === RED ? "Red" : "Yellow");

const myTurn = () => view && view.winner === null && view.you && view.turn === view.you;

function draw() {
	const t = arcade.theme;
	if (!t || !view) return;
	const { tokens, players } = t;
	const glows = !/,\s*0\)$/.test(tokens.glow ?? ", 0)");
	const W = cell * COLS;
	const H = cell * ROWS;
	// Where the falling disc is: p (0..1) of its fall, then q (0..1) of the settle.
	const at = drop ? performance.now() - drop.t0 : 0;
	if (drop && at >= drop.fall + SETTLE_MS) drop = null;
	const falling = drop && at < drop.fall;
	c2d.fillStyle = tokens.surface2;
	c2d.fillRect(0, 0, W, H);
	if (hoverCol >= 0 && hoverCol < COLS && myTurn()) {
		c2d.fillStyle = alpha(tokens.accent, 0.12);
		c2d.fillRect(hoverCol * cell, 0, cell, H);
	}
	for (let r = 0; r < ROWS; r++) {
		for (let c = 0; c < COLS; c++) {
			const v = falling && r === drop.row && c === drop.col ? 0 : view.board[r][c];
			c2d.beginPath();
			c2d.arc(c * cell + cell / 2, r * cell + cell / 2, cell * 0.4, 0, Math.PI * 2);
			if (v === 0) {
				c2d.fillStyle = tokens.bg;
				c2d.fill();
			} else {
				const colour = players[sideIdx(v)];
				c2d.shadowBlur = glows ? 15 * dpr : 0; // backing px: shadowBlur ignores the transform
				c2d.shadowColor = colour;
				c2d.fillStyle = colour;
				c2d.fill();
				c2d.shadowBlur = 0;
				mark(v, c * cell + cell / 2, r * cell + cell / 2, tokens);
			}
		}
	}
	const last = view.last;
	marked = null;
	if (!last || view.board[last[0]]?.[last[1]] == null) return;
	const [row, col] = last;
	const cx = col * cell + cell / 2;
	const cy = row * cell + cell / 2;
	if (falling) {
		// Gravity: from above the board to its row, quickening.
		const p = at / drop.fall;
		const y = -cell / 2 + (cy + cell / 2) * p * p;
		c2d.save();
		// It falls inside its column, behind the board's front.
		c2d.beginPath();
		c2d.rect(col * cell, 0, cell, H);
		c2d.clip();
		c2d.beginPath();
		c2d.arc(cx, y, cell * 0.4, 0, Math.PI * 2);
		c2d.fillStyle = players[sideIdx(view.board[row][col])];
		c2d.fill();
		mark(view.board[row][col], cx, y, tokens);
		c2d.restore();
		return again();
	}
	marked = [row, col];
	// Its cell's edge, inset, in the disc's own colour (Lokesh, 2026-12-07:
	// a ring over the last mark felt intrusive, "just highlight the boundary
	// similar to tic-tac-toe"). No glow, nothing over the disc.
	const edge = Math.max(2, cell * 0.05);
	c2d.lineWidth = edge;
	c2d.strokeStyle = players[sideIdx(view.board[row][col])];
	c2d.strokeRect(col * cell + edge / 2 + 1, row * cell + edge / 2 + 1, cell - edge - 2, cell - edge - 2);
	if (drop) {
		// The landing: the edge settles in from a little wider, fading in.
		const q = (at - drop.fall) / SETTLE_MS;
		if (!drop.landed) {
			drop.landed = true;
			clack(0.4 + 0.6 * ((row + 1) / ROWS));
			if (view.board[row][col] === view.you) arcade.haptic?.(15);
		}
		const grow = cell * 0.08 * (1 - q);
		c2d.lineWidth = Math.max(1.5, cell * 0.03);
		c2d.strokeStyle = alpha(players[sideIdx(view.board[row][col])], 0.6 * (1 - q));
		c2d.strokeRect(col * cell + 1 - grow, row * cell + 1 - grow, cell - 2 + 2 * grow, cell - 2 + 2 * grow);
		again();
	}
}
/** One frame loop at most, while a disc falls or settles. */
function again() {
	if (!raf) raf = requestAnimationFrame(() => ((raf = 0), draw(), drop || placeHeld()));
}

function updateHud() {
	if (!view) return;
	const mine = view.you;
	const tag = document.createElement("span");
	tag.className = mine ? "you-side" : "you-spec";
	if (mine) tag.style.color = `var(--p${sideIdx(mine) + 1})`;
	tag.textContent = mine ? `${GLYPHS[mine - 1]} ${sideName(mine).toUpperCase()}` : "SPECTATOR";
	let msg = "";
	// One phone passed between two people (a PERSON seat at the quick table,
	// "sameDevice": "open"; docs/sdk-v2.md): "YOUR TURN" says nothing about
	// whose hands it is in, so the side to move is named, in its colour.
	if ((arcade.shared?.length ?? 0) > 1 && view.red && view.yellow) {
		const side = view.winner > 0 ? view.winner : view.turn;
		const id = side === RED ? view.red : view.yellow;
		const name = arcade.party?.members?.find((m) => m.id === id)?.name ?? sideName(side);
		tag.className = "you-side";
		tag.style.color = `var(--p${sideIdx(side) + 1})`;
		tag.textContent = `${GLYPHS[side - 1]} ${name.toUpperCase()}`;
		msg = view.winner === 0 ? " — DRAW" : view.winner ? " WINS!" : arcade.shared.includes(id) ? "'S TURN" : " TO MOVE";
		hudEl.replaceChildren(tag, document.createTextNode(msg));
		return;
	}
	if (view.winner !== null) msg = view.winner === 0 ? " — DRAW" : view.winner === mine ? " — YOU WIN!" : mine ? " — YOU LOSE" : "";
	else if (!view.red || !view.yellow) msg = " — Waiting for opponent…";
	else if (mine) msg = view.turn === mine ? " — YOUR TURN" : " — Opponent's turn";
	else {
		// A watcher: whose turn, by colour and name, as who opens takes turns
		// between matches (docs/sdk-v2.md "Who starts").
		const colour = sideName(view.turn);
		const name = arcade.party?.members?.find((m) => m.id === (view.turn === RED ? view.red : view.yellow))?.name;
		msg = ` — ${name ? `${name} (${colour})` : colour} to move`;
	}
	hudEl.replaceChildren(tag, document.createTextNode(msg));
}

// ------------------------------------------------------------ in hand
//
// Lokesh, 2026-12-06 ("make all interactions feel real"): on your turn a disc
// of your colour waits above the board. Press on the board and it follows
// the finger from column to column (the column lights up); let go and it
// drops there, falls, and lands with a clack (and a buzz). A tap is a press
// let go at once: it drops in the column tapped, as before.
const held = document.createElement("div");
held.id = "held";
held.setAttribute("aria-hidden", "true");
document.getElementById("game").append(held);
let heldCol = Math.floor(COLS / 2);
let grabbing = null; // the pointer holding it
function placeHeld() {
	const show = !!view && myTurn() && !drop;
	held.hidden = !show;
	if (!show) return;
	const size = Math.round(cell * 0.8);
	const colour = `var(--p${sideIdx(view.you) + 1})`;
	held.style.width = held.style.height = `${size}px`;
	// Yellow's discs are hollow-centred (MARKS), in the hand too.
	held.style.background = view.you === YELLOW ? `radial-gradient(circle, var(--bg) 0 21%, ${colour} 22%)` : colour;
	const x = canvas.offsetLeft + canvas.clientLeft + heldCol * cell + (cell - size) / 2;
	const y = canvas.offsetTop - size - Math.round(cell * 0.06);
	held.style.transform = `translate(${x}px, ${y}px)${grabbing ? " scale(1.08)" : ""}`;
	held.classList.toggle("grab", !!grabbing);
}

// The sound a disc makes landing: a short knock, lower for a longer fall.
// Made here (no files), only while the player's sound is on.
let audio = null;
function clack(k) {
	if (arcade.settings?.sound === false) return;
	try {
		audio ??= new AudioContext();
		if (audio.state !== "running") return void audio.resume();
		const len = Math.ceil(audio.sampleRate * 0.05);
		const buf = audio.createBuffer(1, len, audio.sampleRate);
		const d = buf.getChannelData(0);
		for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3;
		const src = audio.createBufferSource();
		src.buffer = buf;
		const band = audio.createBiquadFilter();
		band.type = "bandpass";
		band.frequency.value = 1100 - 400 * k;
		const g = audio.createGain();
		g.gain.value = 0.3 + 0.5 * k;
		src.connect(band).connect(g).connect(audio.destination);
		src.start();
	} catch {}
}

// In CSS px, inside the board's border.
const colAt = (clientX) => {
	const rect = canvas.getBoundingClientRect();
	return Math.floor((clientX - rect.left - canvas.clientLeft) / ((canvas.clientWidth || rect.width) / COLS));
};
function play(clientX) {
	const col = colAt(clientX);
	if (myTurn() && col >= 0 && col < COLS) arcade.act({ col });
}
const clampCol = (c) => Math.min(COLS - 1, Math.max(0, c));
canvas.addEventListener("pointerdown", (e) => {
	if (audio?.state === "suspended") audio.resume();
	if (!myTurn() || grabbing != null) return;
	grabbing = e.pointerId;
	try {
		canvas.setPointerCapture(e.pointerId);
	} catch {}
	heldCol = hoverCol = clampCol(colAt(e.clientX));
	arcade.haptic?.(6);
	placeHeld();
	draw();
});
canvas.addEventListener("pointermove", (e) => {
	if (grabbing != null && e.pointerId !== grabbing) return;
	if (grabbing == null && e.pointerType !== "mouse") return;
	const col = grabbing != null ? clampCol(colAt(e.clientX)) : colAt(e.clientX);
	if (col === hoverCol) return;
	hoverCol = col;
	if (col >= 0 && col < COLS) heldCol = col;
	placeHeld();
	draw();
});
canvas.addEventListener("pointerup", (e) => {
	if (e.pointerId !== grabbing) return;
	grabbing = null;
	// Let go: it drops in the column it was over.
	if (myTurn()) arcade.act({ col: heldCol });
	if (e.pointerType !== "mouse") hoverCol = -1;
	placeHeld();
	draw();
});
canvas.addEventListener("pointercancel", () => {
	grabbing = null;
	hoverCol = -1;
	placeHeld();
	draw();
});
canvas.addEventListener("pointerleave", (e) => {
	if (e.pointerType !== "mouse" || grabbing != null) return;
	hoverCol = -1;
	draw();
});
addEventListener("resize", resize);
arcade.on("theme.set", () => (draw(), updateHud())); // the HUD names the colour, which a theme renames
arcade.on("view", ({ state }) => {
	const before = view;
	view = state;
	// The board this match is played on (the host's options): resized if it changed.
	if (state.cols && setDims({ cols: state.cols, rows: state.rows, need: state.need ?? 4 })) resize();
	sideCols = arcade.seatColors?.([state.red ?? "", state.yellow ?? ""]) ?? [0, 1];
	// One more disc in the same match, seen arrive: it falls. Anything else
	// (the same move again, a first view, a rematch) stops a fall in flight.
	const fresh = before && state.last && before.match === state.match && state.moves === (before.moves ?? 0) + 1;
	if (fresh) {
		const [row, col] = state.last;
		movedEl.textContent = `${sideName(state.board[row][col])} dropped in column ${col + 1}`;
	} else if (!before || before.match !== state.match || state.moves !== before.moves) movedEl.textContent = "";
	if (fresh && !reduced.matches) {
		drop = { row: state.last[0], col: state.last[1], t0: performance.now(), fall: FALL_MS * Math.sqrt((state.last[0] + 1) / ROWS) };
		drops++;
	} else if (!before || before.match !== state.match || state.moves !== before.moves) drop = null;
	draw();
	updateHud();
	placeHeld();
});
arcade.on("rejected", (m) => arcade.toast(m.reason, "warn"));
arcade.init.then(resize);

/**
 * The board as every phone sees it, for the tests: { board, turn, winner,
 * started, red, yellow, match, moves, last, you }, with `marked` (the cell
 * edged as the last move, [row, col] or null), `drops` (falls shown) and
 * `px` (the canvas: CSS cell, backing pixels per CSS px, backing size).
 */
arcade.debug = () => ({ ...(view ?? { started: false, board: [] }), marked, drops, colors: [...sideCols], marks: [...MARKS], px: { cell, dpr, w: canvas.width, h: canvas.height } });
