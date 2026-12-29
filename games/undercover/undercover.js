// games/undercover/undercover.js — Undercover, on SDK v2 (docs/sdk-v2.md).
//
// The first game here that is **played on one device**, and that is the point
// rather than a limitation.
//
// Everything else in this arcade is organised around a cost: two browsers
// cannot find each other without a signalling server, so the players carry the
// handshake themselves, once per person. That is a good trade when people are
// apart. It is a silly one for six people round a table who could simply pass a
// phone — five handshakes to play a game that needs no second screen. So this
// game does not use the network at all. `"kind": "local"` in game.json is the
// whole of what the shell needs to know: it starts the game at once, with no
// lobby and no bots (lib/party.js). The frame speaks only Layer 1 of the
// protocol, and only to the shell: storage, a session that survives a reload
// mid-hand, and the result. Nothing is sent to another phone.
//
// ## The game
//
// Everyone gets a secret word. Most people get the same one; one or two get a
// word that is *close but not the same*, and — if you turn it on — one person
// gets nothing at all and has to bluff from cold. Going round the table, each
// player says one word describing theirs, out loud, off the phone. Then you
// vote somebody out and the phone says what they were.
//
// The host picks which topics to deal from (food, animals, tech…) and how
// close the two words should be; the words themselves are in `words.js`, and
// the phone remembers which pairs it has dealt so a regular table does not
// keep meeting the same ones. Points carry over from hand to hand.
//
// Civilians win by voting out every undercover. The undercovers win by
// surviving until they match the civilians in number. The blank wins outright
// if, on being voted out, they can name the civilians' word.
//
// ## What the code is actually responsible for
//
// Almost none of the game. The describing and the arguing happen in the room,
// between people; the phone deals the words, remembers who is out, and — the
// only part that really matters — **never shows a word to the wrong person**.
// Two deliberate taps to reveal, one to hide, and nothing lingering on screen
// between hands. Or press and hold the card to peek under its corner: let go
// and the word is gone again (Lokesh, 2026-12-06, docs/feel-real.md §3).

(() => {
	// The word pairs live in words.js, by category and by how close the two
	// halves are. Parsed once here into `{ words, level, category }`.
	const parse = (text) => text.split(",").map((s) => s.trim()).filter(Boolean)
		.map((s) => s.split("/").map((w) => w.trim()));
	const CATEGORIES = window.undercoverWords.map((c) => ({
		id: c.id,
		label: c.label,
		simple: !!c.simple,
		pairs: ["easy", "hard"].flatMap((level) =>
			parse(c[level]).map((words) => ({ words, level, category: c.id }))),
	}));
	const ALL_PAIRS = CATEGORIES.flatMap((c) => c.pairs);
	const PAIRS = ALL_PAIRS.map((p) => p.words);
	const LEVELS = ["easy", "mixed", "hard"];
	// What a phone starts with: the everyday topics, easy pairs.
	const SIMPLE = CATEGORIES.filter((c) => c.simple).map((c) => c.id);
	const labelOf = (id) => CATEGORIES.find((c) => c.id === id)?.label ?? id;

	/** Every pair the host's choice of categories and difficulty deals from. */
	const pairPool = (categoryIds, level = "mixed") => ALL_PAIRS.filter((p) =>
		categoryIds.includes(p.category) && (level === "mixed" || p.level === level));

	const pairKey = (pair) => pair.words.join("/").toLowerCase();

	/** The saved WORDS choice, or the starting one; a topic since removed is dropped. */
	function wordChoice(saved) {
		const ids = CATEGORIES.map((c) => c.id);
		let categories = Array.isArray(saved?.categories) ? saved.categories.filter((id) => ids.includes(id)) : [];
		if (!categories.length) categories = [...SIMPLE];
		return { categories, level: LEVELS.includes(saved?.level) ? saved.level : "easy" };
	}

	/** Who played last time and how, or a blank table of three. */
	function playerChoice(saved) {
		const names = (Array.isArray(saved?.names) ? saved.names : [])
			.filter((n) => typeof n === "string").slice(0, MAX_PLAYERS).map((n) => n.slice(0, 14));
		while (names.length < MIN_PLAYERS) names.push("");
		return {
			names,
			spies: Number.isInteger(saved?.spies) && saved.spies >= 1 ? saved.spies : 1,
			withBlank: saved?.withBlank === true,
		};
	}

	// How the table hunts for the undercover (Lokesh, 2026-12-30). CLUES: one
	// word each, round the table, as it always was. QUESTIONS: one player asks
	// another a question about their word; whoever answered asks the next
	// person, anyone still in but the one who just asked them, until the time
	// runs out (1, 2, 3 or 5 minutes; 2 to start).
	const FIND_MODES = ["clues", "questions"];
	const ASK_MINUTES = [1, 2, 3, 5];

	/** The saved FIND choice, or clues for two minutes of questions. */
	function findChoice(saved) {
		return {
			mode: FIND_MODES.includes(saved?.mode) ? saved.mode : "clues",
			minutes: ASK_MINUTES.includes(saved?.minutes) ? saved.minutes : 2,
		};
	}

	/**
	 * Who the asker may question: anyone still in but themself and whoever
	 * just asked them, so two players cannot keep a question bouncing between
	 * them. If that leaves nobody (never at three or more still in), the one
	 * who asked them is allowed after all.
	 */
	function askable(aliveNames, asker, askedBy = null) {
		const others = aliveNames.filter((n) => n !== asker);
		const fresh = others.filter((n) => n !== askedBy);
		return fresh.length ? fresh : others;
	}

	/**
	 * Draw a pair this phone has not dealt yet.
	 *
	 * `seen` is the keys of pairs already dealt, oldest first, kept across
	 * evenings in the game's storage. Only once every pair in the pool has come
	 * up does the pool start over — and even then not with the pair just played.
	 * Returns the pair and the new `seen`, capped so it stays well inside the
	 * storage budget.
	 */
	function drawPair(pool, seen = [], rng = Math.random) {
		const dealt = new Set(seen);
		let fresh = pool.filter((p) => !dealt.has(pairKey(p)));
		let kept = seen;
		if (!fresh.length) {
			const inPool = new Set(pool.map(pairKey));
			kept = seen.filter((k) => !inPool.has(k));
			const last = seen[seen.length - 1];
			fresh = pool.length > 1 ? pool.filter((p) => pairKey(p) !== last) : pool;
		}
		const pair = fresh[Math.floor(rng() * fresh.length)];
		return { pair, seen: [...kept, pairKey(pair)].slice(-ALL_PAIRS.length) };
	}

	/**
	 * Points for one hand, by name. Winning as an undercover is harder than
	 * winning as one of many civilians, and the blank's word guess is the
	 * longest shot of all, so they pay accordingly. Everybody on the winning
	 * side scores, voted out or not.
	 */
	const POINTS = { civilian: 1, spy: 3, blank: 4 };
	const WINNING_ROLE = { civilians: "civilian", spies: "spy", blank: "blank" };
	function handPoints(players, done) {
		const role = WINNING_ROLE[done];
		return Object.fromEntries(players.filter((p) => p.role === role).map((p) => [p.name, POINTS[role]]));
	}

	const MIN_PLAYERS = 3;
	const MAX_PLAYERS = 12;

	/**
	 * How many undercovers a table of this size should have.
	 *
	 * The constraint that matters is the win condition: undercovers win when
	 * they equal the civilians, so a table that starts anywhere near parity is
	 * over before anybody has spoken twice. Roughly a quarter keeps the first
	 * vote meaningful.
	 */
	const defaultSpies = (n, withBlank = false) =>
		Math.min(n <= 5 ? 1 : n <= 9 ? 2 : 3, maxSpies(n, withBlank));

	/**
	 * The most non-civilians a table can carry and still be worth playing.
	 *
	 * The undercovers win at parity, so the real constraint is that the table
	 * must survive **one wrong vote**: after a civilian is lost there should
	 * still be more civilians than everybody else. That is `n >= 2*others + 2`.
	 *
	 * Getting this wrong does not look like a bug. It looks like a game that
	 * keeps ending on the first vote — which is exactly what five players with
	 * one undercover *and* a blank did: three civilians against two, over the
	 * moment the table guessed wrong, before anybody had spoken twice.
	 */
	const maxOthers = (n) => Math.max(1, Math.floor((n - 2) / 2));

	/** How many undercovers are allowed, given whether a blank is taking a slot. */
	const maxSpies = (n, withBlank = false) =>
		Math.max(1, maxOthers(n) - (withBlank ? 1 : 0));

	/** A blank needs a table with room for two non-civilians. */
	const blankAllowed = (n) => maxOthers(n) >= 2;

	const shuffle = (list, rng = Math.random) => {
		const out = [...list];
		for (let i = out.length - 1; i > 0; i--) {
			const j = Math.floor(rng() * (i + 1));
			[out[i], out[j]] = [out[j], out[i]];
		}
		return out;
	};

	/**
	 * Deal roles and words.
	 *
	 * Returns one entry per player: `{ name, role, word }` where role is
	 * "civilian" | "spy" | "blank". The blank's word is null, which is the
	 * whole of its difficulty. `pair` is one from `drawPair`; left out, any
	 * pair from any category will do.
	 */
	function dealRoles(names, spyCount, withBlank, rng = Math.random, pair = drawPair(ALL_PAIRS, [], rng).pair) {
		// Which half of the pair the civilians get is itself random, so a player
		// who has seen the word list cannot infer their role from it.
		const flip = rng() < 0.5;
		const civilianWord = flip ? pair.words[0] : pair.words[1];
		const spyWord = flip ? pair.words[1] : pair.words[0];

		const roles = [];
		for (let i = 0; i < spyCount; i++) roles.push("spy");
		if (withBlank) roles.push("blank");
		while (roles.length < names.length) roles.push("civilian");

		const assigned = shuffle(roles, rng);
		return {
			civilianWord,
			spyWord,
			category: labelOf(pair.category),
			level: pair.level,
			players: names.map((name, i) => ({
				name,
				role: assigned[i],
				word: assigned[i] === "civilian" ? civilianWord : assigned[i] === "spy" ? spyWord : null,
				out: false,
			})),
		};
	}

	// What each word means (meanings.js): for a player who does not know
	// theirs (Lokesh, 2026-12-08). `{ word: [meaning, emoji?] }`.
	const MEANINGS = window.undercoverMeanings ?? {};
	/** A word's meaning and its emoji ("" where none is clear): `{ text, emoji }`, or null (the blank's word). */
	const meaningOf = (word) => {
		const m = word != null ? MEANINGS[word] : null;
		return m ? { text: m[0], emoji: m[1] ?? "" } : null;
	};

	/**
	 * NEW WORDS (Lokesh, 2026-12-08): somebody did not know their word, before
	 * the first clue. The same table — the same undercovers, the same blank —
	 * on a fresh pair, its halves flipped at random again.
	 */
	function reword(deal, pair, rng = Math.random) {
		const flip = rng() < 0.5;
		const civilianWord = flip ? pair.words[0] : pair.words[1];
		const spyWord = flip ? pair.words[1] : pair.words[0];
		return {
			...deal,
			civilianWord,
			spyWord,
			category: labelOf(pair.category),
			level: pair.level,
			players: deal.players.map((p) => ({ ...p, word: p.role === "civilian" ? civilianWord : p.role === "spy" ? spyWord : null })),
		};
	}

	/**
	 * Who has won, if anybody has. `null` means play on.
	 *
	 * The blank counts as a non-civilian for the parity test — it is one more
	 * person the civilians have to find — but it does not win with the spies;
	 * its only win is the word guess when it is voted out.
	 */
	function winner(players) {
		const alive = players.filter((p) => !p.out);
		const civilians = alive.filter((p) => p.role === "civilian").length;
		const others = alive.length - civilians;
		if (others === 0) return "civilians";
		if (others >= civilians) return "spies";
		return null;
	}

	// The rules on their own, for scripts/test-undercover.mjs.
	window.undercoverRules = {
		PAIRS, CATEGORIES, SIMPLE, LEVELS, MIN_PLAYERS, MAX_PLAYERS, POINTS, defaultSpies, maxOthers, maxSpies, blankAllowed,
		shuffle, pairPool, pairKey, drawPair, dealRoles, winner, handPoints, wordChoice, playerChoice, MEANINGS, meaningOf, reword,
		FIND_MODES, ASK_MINUTES, findChoice, askable,
	};
})();

// ------------------------------------------------------------------ the game
//
// Everything below runs on the phone on the table, in the sandboxed frame,
// once the shell's `init` has arrived. Outside a frame (the rules test loads
// this file on its own) there is nothing to mount.

if (window.arcade) arcade.init.then(mountUndercover);

function mountUndercover(init) {
	const {
		CATEGORIES, SIMPLE, LEVELS, MIN_PLAYERS, MAX_PLAYERS, maxSpies, blankAllowed, shuffle, pairPool, pairKey, drawPair,
		dealRoles, winner, handPoints, wordChoice, playerChoice, meaningOf, reword, ASK_MINUTES, findChoice, askable,
	} = window.undercoverRules;

	const el = (tag, className, text) => {
		const node = document.createElement(tag);
		if (className) node.className = className;
		if (text != null) node.textContent = text;
		return node;
	};

	// The stage and status line v1's gameShell (lib/ui.js) used to build: a
	// v2 frame has no NeonArcade, so the game draws its own, the same way.
	const style = el("style");
	style.textContent = `
		.g-stage { position: absolute; inset: 0; display: flex; flex-direction: column;
			align-items: center; justify-content: center; gap: 8px;
			padding-left: max(12px, env(safe-area-inset-left));
			padding-right: max(12px, env(safe-area-inset-right));
			padding-bottom: max(12px, env(safe-area-inset-bottom));
			/* Room for the shell's "ALL GAMES" link, fixed at the top-left over
			   the frame: without it the status line sits underneath. */
			padding-top: calc(env(safe-area-inset-top) + 52px); }
		.g-fill { flex: 1 1 auto; min-height: 0; width: 100%;
			display: flex; flex-direction: column; align-items: center;
			justify-content: center; gap: 8px; }
		.g-hud { display: flex; flex-wrap: wrap; align-items: baseline;
			justify-content: center; gap: 4px 14px; min-height: 1.5em;
			font-size: clamp(0.85rem, 3vw, 1.1rem); color: var(--accent);
			text-shadow: 0 0 8px var(--accent-glow); text-align: center; }
		.g-hud .g-muted { color: var(--muted); text-shadow: none; }
		.uc { display: flex; flex-direction: column; gap: 12px; align-items: center;
			width: 100%; max-width: 420px; }
		.uc-names { display: flex; flex-direction: column; gap: 6px; width: 100%; }
		.uc-name { display: flex; gap: 6px; align-items: center; }
		.uc-name input { flex: 1; min-width: 0; min-height: 46px; padding: 8px 12px;
			background: var(--panel); border: 2px solid var(--border); border-radius: 8px;
			color: var(--ink); font-size: 16px; font-family: inherit; }
		.uc-name input:focus { outline: none; border-color: var(--accent); }
		.uc-name button { min-width: 46px; min-height: 46px; background: var(--panel);
			border: 2px solid var(--border); border-radius: 8px; color: var(--danger);
			font-size: 1.1rem; cursor: pointer; }
		.uc-opts { display: flex; flex-wrap: wrap; gap: 10px; justify-content: center;
			align-items: center; font-size: 0.75rem; color: var(--muted); }
		.uc-step { display: flex; gap: 6px; align-items: center; }
		.uc-step button { min-width: 44px; min-height: 44px; background: var(--panel);
			border: 2px solid var(--border); border-radius: 8px; color: var(--accent);
			font-size: 1.1rem; cursor: pointer; }
		.uc-step b { min-width: 1.5ch; text-align: center; color: var(--ink); font-weight: normal;
			font-size: 1.1rem; }
		.uc-toggle { min-height: 44px; padding: 8px 14px; background: var(--panel);
			border: 2px solid var(--border); border-radius: 8px; color: var(--muted);
			font-size: 0.75rem; letter-spacing: 0.08em; cursor: pointer; }
		.uc-toggle.on { border-color: var(--accent); color: var(--accent); }
		.uc-big { font-size: clamp(1.6rem, 8vw, 2.4rem); text-align: center; color: var(--ink);
			line-height: 1.15; }
		.uc-word { font-size: clamp(2.2rem, 12vw, 3.4rem); color: var(--accent);
			text-shadow: 0 0 18px var(--accent-glow); text-align: center; line-height: 1.1;
			word-break: break-word; }
		/* The word is a button: a tap shows what it means (meanings.js). */
		.uc-wordbtn { display: inline-flex; align-items: center; justify-content: center; gap: 0.25em; min-height: 44px;
			padding: 2px 10px; background: none; border: 0; border-radius: 10px; font-family: inherit; cursor: pointer; }
		.uc-wordbtn:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
		.uc-wordline { display: inline-flex; align-items: center; justify-content: center; gap: 0.3em; max-width: 100%; }
		.uc-emoji { font-size: clamp(1.8rem, 9vw, 2.6rem); line-height: 1; }
		.uc-what { min-height: 44px; padding: 8px 14px; background: none; border: 0; color: var(--muted); font: inherit;
			font-size: 0.8rem; letter-spacing: 0.06em; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
		.uc-meaning { max-width: 32ch; padding: 8px 12px; border-radius: 8px; background: var(--panel); border: 1px solid var(--border);
			color: var(--ink); font-size: 0.9rem; line-height: 1.4; text-align: center; }
		.uc-note { color: var(--accent); font-size: 0.9rem; text-align: center; }
		.g-hud .uc-talk { font-variant-numeric: tabular-nums; }
		.g-hud .uc-talk.is-up { color: var(--ink); font-weight: bold; text-shadow: none; }
		.uc-hint { font-size: 0.76rem; color: var(--muted); text-align: center;
			max-width: 30ch; line-height: 1.45; }
		.uc-list { display: flex; flex-direction: column; gap: 6px; width: 100%; }
		.uc-row { display: flex; justify-content: space-between; align-items: center;
			gap: 8px; padding: 10px 12px; min-height: 46px; border-radius: 8px;
			background: var(--panel); border: 2px solid var(--border); color: var(--ink);
			font-size: 0.9rem; text-align: left; cursor: default; }
		.uc-row.pick { cursor: pointer; }
		.uc-row.now { border-color: var(--accent); color: var(--accent); }
		.uc-row.gone { opacity: 0.4; text-decoration: line-through; }
		.uc-row small { color: var(--muted); font-size: 0.75rem; letter-spacing: 0.08em; }
		.uc-row.held { opacity: 0.55; }
		.uc-chain { font-size: 0.8rem; color: var(--muted); text-align: center; max-width: 34ch;
			line-height: 1.45; overflow-wrap: anywhere; }
		.uc-chain b { color: var(--ink); font-weight: normal; }
		.uc-actions { display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; }
		.uc-actions .neon-btn { min-height: 46px; }
		.uc-cats { display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; }
		.uc-row .uc-pts { color: var(--accent); font-size: 0.9rem; min-width: 3ch; text-align: right; }
		/* The face-down card (renderPass): hold it and its corner lifts off the
		   table over the word; let go and it drops back. A tap still turns it
		   over for good (renderReveal). */
		.uc-card { position: relative; width: 100%; min-height: 160px; padding: 0; border: 0; background: none; cursor: pointer;
			touch-action: none; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; perspective: 700px; }
		.uc-under { position: absolute; inset: 0; border-radius: 14px; background: var(--panel); border: 2px solid var(--accent);
			display: flex; flex-direction: column; align-items: center; justify-content: flex-end; gap: 4px; padding: 0 12px 14px; box-sizing: border-box; }
		.uc-under .uc-word { font-size: clamp(1.8rem, 9vw, 2.6rem); }
		.uc-cover { position: absolute; inset: 0; border-radius: 14px; background: var(--panel); border: 2px dashed var(--border);
			color: var(--muted); font-size: 0.9rem; letter-spacing: 0.12em; display: flex; flex-direction: column; align-items: center;
			justify-content: center; gap: 6px; transform-origin: 20% 0; transition: transform 0.18s ease-out;
			box-shadow: 0 2px 6px rgb(0 0 0 / 0.15); } /* theme-exempt: a shadow is dark in every theme */
		.uc-cover small { font-size: 0.75rem; letter-spacing: 0.06em; }
		.uc-card.lift .uc-cover { transform: rotateX(var(--lift, 62deg)) rotateY(var(--twist, 6deg)); transition: transform 0.22s cubic-bezier(0.2, 0.8, 0.3, 1.1);
			box-shadow: 0 14px 18px rgb(0 0 0 / 0.25); } /* theme-exempt: a shadow is dark in every theme */
		.uc-card:focus-visible .uc-cover { outline: 3px solid var(--accent); outline-offset: 2px; }
		@media (prefers-reduced-motion: reduce) {
			.uc-cover, .uc-card.lift .uc-cover { transition: none; transform: none; }
			.uc-card.lift .uc-cover { opacity: 0; }
		}
		/* The vote token (renderVote): drag it onto whoever the table picked. */
		.uc-tokenbar { display: flex; align-items: center; gap: 10px; font-size: 0.75rem; color: var(--muted); }
		.uc-token { width: 56px; height: 56px; border-radius: 50%; border: 3px solid var(--danger); background: var(--panel);
			color: var(--danger); font: 700 0.75rem var(--font-display, inherit); letter-spacing: 0.06em; cursor: grab; touch-action: none;
			display: grid; place-items: center; flex: none; }
		.uc-token.held { position: fixed; left: 0; top: 0; z-index: 10; pointer-events: none; cursor: grabbing;
			box-shadow: 0 10px 16px rgb(0 0 0 / 0.3); } /* theme-exempt: a shadow is dark in every theme */
		.uc-token.home { transition: transform 0.2s ease-out; }
		.uc-row.over { border-color: var(--danger); color: var(--danger); }
		@media (prefers-reduced-motion: reduce) { .uc-token.home { transition: none; } }
		.uc-guess { width: 100%; min-height: 46px; padding: 8px 12px; background: var(--panel);
			border: 2px solid var(--border); border-radius: 8px; color: var(--ink);
			font-size: 16px; font-family: inherit; }
	`;
	document.head.append(style);

	const stage = el("div", "g-stage");
	const hud = el("div", "g-hud");
	hud.setAttribute("role", "status");
	hud.setAttribute("aria-live", "polite");
	const wrap = el("div", "uc");
	const fill = el("div", "g-fill");
	fill.append(wrap);
	stage.append(hud, fill);
	document.body.append(stage);

	/** The status line: `[{ key, text, className }]`, text updated in place. */
	const hudCells = new Map();
	function setHud(parts) {
		const keep = new Set();
		for (const part of parts) {
			keep.add(part.key);
			let node = hudCells.get(part.key);
			if (!node) {
				node = el("span");
				hudCells.set(part.key, node);
				hud.append(node);
			}
			if (node.textContent !== part.text) node.textContent = part.text;
			if (node.className !== (part.className ?? "")) node.className = part.className ?? "";
		}
		for (const [key, node] of hudCells) {
			if (keep.has(key)) continue;
			node.remove();
			hudCells.delete(key);
		}
	}

	// Kept on this device (the shell's `store.set`): the table, the word
	// choice, the pairs dealt and the scores. The values arrive in `init`.
	const saved = { ...(init.storage ?? {}) };
	let talkSecs = [60, 90].includes(Number(saved.talk)) ? Number(saved.talk) : 0;
	// CLUES round the table, or QUESTIONS passed from player to player for
	// `askMinutes` (findChoice). Kept on this phone with the rest of the setup.
	let { mode: findMode, minutes: askMinutes } = findChoice(saved.find);
	const storage = {
		get: (key) => saved[key],
		set(key, value) {
			saved[key] = value;
			arcade.send("store.set", { key, value });
		},
	};

	// -------------------------------------------------------------- state

	let phase = "setup";
	// Who is playing, how many undercovers, the blank: kept on the device, so
	// the same table next time does not set itself up again.
	let { names, spies, withBlank } = playerChoice(storage.get("players"));
	let deal = null; // { civilianWord, spyWord, players }
	let handIndex = 0; // whose turn to look at the phone
	let revealed = false; // is the word on screen right now
	let order = []; // speaking order for this round
	let speaker = 0;
	let round = 1;
	let lastOut = null; // the player just voted out
	let done = null; // "civilians" | "spies" | "blank"
	let deals = 0; // hands finished in this tab (the session keeps it over a reload)
	let picked = null; // who the table has tapped, before it is confirmed
	let peeking = false; // a finger is holding the card's corner up over the word
	let peeked = false; // this hand's player has peeked, so may pass on
	let showMeaning = false; // the word's meaning is open on the word screen
	let renewed = false; // NEW WORDS was asked for this deal: everyone looks again
	// QUESTIONS: who holds the question now, who asked them, and the names in
	// the order they were asked this round (the first is the opening asker).
	let asker = null;
	let askedBy = null;
	let chain = [];

	// What to deal from, and which pairs this phone has dealt already. Both
	// are kept on the device, so a group that plays every week keeps getting
	// pairs it has not had (drawPair).
	const allIds = CATEGORIES.map((c) => c.id);
	let { categories, level } = wordChoice(storage.get("words"));
	let seen = Array.isArray(storage.get("seen")) ? storage.get("seen") : [];
	// Points by name, kept on the device until RESET SCORES, so a reload or a
	// closed tab mid-evening does not wipe the table's tally. By name, so
	// CHANGE PLAYERS (adding a late arrival) keeps everyone else's.
	const savedScores = storage.get("scores");
	let scores = savedScores && typeof savedScores === "object" ? { ...savedScores } : {};
	let gained = {}; // this hand's points, shown beside the totals

	const alive = () => (deal ? deal.players.filter((p) => !p.out) : []);
	const cleanNames = () => names.map((n) => n.trim()).filter(Boolean);

	const button = (label, onClick, { accent = false, className = "neon-btn" } = {}) => {
		const b = el("button", className + (accent ? " neon-btn--accent" : ""), label);
		b.type = "button";
		b.addEventListener("click", onClick);
		return b;
	};

	// -------------------------------------------------------------- setup

	function savePlayers() {
		storage.set("players", { names, spies, withBlank });
	}

	function renderSetup() {
		clampSpies();
		savePlayers();
		wrap.replaceChildren();
		wrap.append(el("div", "uc-hint",
			"Everyone plays on this one phone. Type in who is here, then pass it round."));

		const list = el("div", "uc-names");
		names.forEach((value, i) => {
			const row = el("div", "uc-name");
			const input = document.createElement("input");
			input.value = value;
			input.placeholder = `Player ${i + 1}`;
			input.maxLength = 14;
			input.setAttribute("aria-label", `name of player ${i + 1}`);
			// Written straight into the array on every keystroke: re-rendering
			// the list on each one would steal the caret mid-word.
			input.addEventListener("input", () => {
				names[i] = input.value;
				savePlayers();
				updateSetupActions();
			});
			row.append(input);
			if (names.length > MIN_PLAYERS) {
				row.append(button("−", () => {
					names.splice(i, 1);
					clampSpies();
					renderSetup();
				}, { className: "" }));
			}
			list.append(row);
		});
		wrap.append(list);

		const opts = el("div", "uc-opts");
		if (names.length < MAX_PLAYERS) {
			opts.append(button("+ PLAYER", () => {
				names.push("");
				clampSpies();
				renderSetup();
			}, { className: "uc-toggle" }));
		}

		const step = el("div", "uc-step");
		step.append(el("span", null, "UNDERCOVERS"));
		step.append(button("−", () => {
			spies = Math.max(1, spies - 1);
			renderSetup();
		}, { className: "" }));
		step.append(el("b", null, String(spies)));
		step.append(button("+", () => {
			spies = Math.min(maxSpies(cleanNames().length || names.length, withBlank), spies + 1);
			renderSetup();
		}, { className: "" }));
		opts.append(step);

		const canBlank = blankAllowed(cleanNames().length || names.length);
		const blank = button(withBlank ? "BLANK: ON" : "BLANK: OFF", () => {
			withBlank = !withBlank;
			clampSpies();
			renderSetup();
		}, { className: "uc-toggle" + (withBlank ? " on" : "") });
		blank.title = "One player gets no word at all";
		blank.disabled = !canBlank;
		opts.append(blank);

		const which = categories.length === CATEGORIES.length ? "ALL"
			: categories.length === SIMPLE.length && SIMPLE.every((id) => categories.includes(id)) ? "EVERYDAY"
			: categories.length === 1 ? CATEGORIES.find((c) => c.id === categories[0]).label.toUpperCase()
			: `${categories.length} TOPICS`;
		// How the table finds the undercover (Lokesh, 2026-12-30): CLUES round
		// the table, or QUESTIONS passed on from player to player.
		const asking = findMode === "questions";
		const find = button(`FIND BY: ${asking ? "QUESTIONS" : "CLUES"}`, () => {
			findMode = asking ? "clues" : "questions";
			storage.set("find", { mode: findMode, minutes: askMinutes });
			renderSetup();
		}, { className: "uc-toggle" + (asking ? " on" : "") });
		find.dataset.find = findMode;
		find.setAttribute("aria-label", `Find the undercover by ${asking ? "questions" : "clues"}. Tap for ${asking ? "clues" : "questions"}.`);
		opts.append(find);
		if (asking) {
			// QUESTIONS always runs against the clock: 1, 2, 3 or 5 minutes a round.
			const nextMin = ASK_MINUTES[(ASK_MINUTES.indexOf(askMinutes) + 1) % ASK_MINUTES.length];
			const time = button(`TIME: ${askMinutes} MIN`, () => {
				askMinutes = nextMin;
				storage.set("find", { mode: findMode, minutes: askMinutes });
				renderSetup();
			}, { className: "uc-toggle on" });
			time.dataset.minutes = String(askMinutes);
			time.setAttribute("aria-label", `Questions last ${askMinutes} minute${askMinutes === 1 ? "" : "s"} a round. Tap for ${nextMin}.`);
			opts.append(time);
		} else {
			// The discussion timer (Lokesh, 2026-12-10): off, 60 s or 90 s a round.
			const nextTalk = { 0: 60, 60: 90, 90: 0 }[talkSecs] ?? 0;
			const talk = button(`TIMER: ${talkSecs ? `${talkSecs} S` : "OFF"}`, () => {
				talkSecs = nextTalk;
				storage.set("talk", talkSecs);
				renderSetup();
			}, { className: "uc-toggle" + (talkSecs ? " on" : "") });
			talk.dataset.talk = String(talkSecs);
			talk.setAttribute("aria-label", `Discussion timer: ${talkSecs ? `${talkSecs} seconds` : "off"}. Tap for ${nextTalk ? `${nextTalk} seconds` : "off"}.`);
			opts.append(talk);
		}
		opts.append(button(`WORDS: ${which} · ${level.toUpperCase()}`, () => {
			phase = "words";
			render();
		}, { className: "uc-toggle" }));
		wrap.append(opts);

		if (asking) {
			wrap.append(el("div", "uc-hint",
				`One player asks another a question about their word. Whoever answers asks the next — anyone but the one who just asked them — for ${askMinutes} minute${askMinutes === 1 ? "" : "s"}. Then vote.`));
		}
		if (withBlank && canBlank) {
			wrap.append(el("div", "uc-hint",
				"The blank gets no word. If they are voted out they may guess the civilians' word — and win outright if they get it."));
		} else if (!canBlank) {
			wrap.append(el("div", "uc-hint", "A blank needs six players, or five with no undercover to spare."));
		}

		const actions = el("div", "uc-actions");
		const go = button("DEAL", () => startHand(), { accent: true });
		go.id = "uc-deal";
		actions.append(go);
		wrap.append(actions);
		updateSetupActions();
	}

	/** Enable or disable DEAL in place, so typing does not rebuild the list. */
	function updateSetupActions() {
		const go = wrap.querySelector("#uc-deal");
		if (!go) return;
		const ready = cleanNames().length >= MIN_PLAYERS
			&& new Set(cleanNames().map((n) => n.toLowerCase())).size === cleanNames().length;
		go.disabled = !ready;
		const hint = wrap.querySelector("#uc-warn");
		hint?.remove();
		if (!ready) {
			const why = cleanNames().length < MIN_PLAYERS
				? `Name at least ${MIN_PLAYERS} players.`
				: "Two players have the same name.";
			const warn = el("div", "uc-hint", why);
			warn.id = "uc-warn";
			go.parentElement.before(warn);
		}
	}

	function clampSpies() {
		const n = cleanNames().length || names.length;
		if (withBlank && !blankAllowed(n)) withBlank = false;
		spies = Math.min(Math.max(1, spies), maxSpies(n, withBlank));
	}

	// -------------------------------------------------------------- words

	function saveWords() {
		storage.set("words", { categories, level });
	}

	function renderWords() {
		wrap.replaceChildren();
		wrap.append(el("div", "uc-big", "Words"));
		wrap.append(el("div", "uc-hint", "Deal from any of these. Everyone is told the topic, never the word."));

		const cats = el("div", "uc-cats");
		for (const c of CATEGORIES) {
			const on = categories.includes(c.id);
			const chip = button(c.label, () => {
				categories = on ? categories.filter((id) => id !== c.id) : allIds.filter((id) => id === c.id || categories.includes(id));
				saveWords();
				render();
			}, { className: "uc-toggle" + (on ? " on" : "") });
			chip.setAttribute("aria-pressed", String(on));
			cats.append(chip);
		}
		wrap.append(cats);

		const bulk = el("div", "uc-opts");
		bulk.append(button("EVERYDAY", () => {
			categories = [...SIMPLE];
			saveWords();
			render();
		}, { className: "uc-toggle" }));
		bulk.append(button("ALL", () => {
			categories = [...allIds];
			saveWords();
			render();
		}, { className: "uc-toggle" }));
		bulk.append(button("NONE", () => {
			categories = [];
			render();
		}, { className: "uc-toggle" }));
		wrap.append(bulk);

		// How close the two words are: easy pairs pull apart within a round,
		// hard ones (Butterfly / Moth) can take several.
		const levels = el("div", "uc-opts");
		for (const l of LEVELS) {
			const b = button(l.toUpperCase(), () => {
				level = l;
				saveWords();
				render();
			}, { className: "uc-toggle" + (l === level ? " on" : "") });
			b.setAttribute("aria-pressed", String(l === level));
			levels.append(b);
		}
		wrap.append(levels);

		const pool = pairPool(categories, level);
		const dealt = new Set(seen);
		const fresh = pool.filter((p) => !dealt.has(pairKey(p))).length;
		wrap.append(el("div", "uc-hint", pool.length
			? `${pool.length} pairs · ${fresh} not dealt on this phone yet`
			: "Pick at least one topic."));

		const actions = el("div", "uc-actions");
		const done = button("DONE", () => {
			phase = "setup";
			render();
		}, { accent: true });
		done.disabled = !pool.length;
		actions.append(done);
		wrap.append(actions);
	}

	// --------------------------------------------------------------- deal

	function startHand() {
		const list = cleanNames();
		// Re-checked here as well as in the UI: the toggle can be left on from
		// a bigger game and then players removed.
		const blank = withBlank && blankAllowed(list.length);
		// The words screen will not close on an empty pool, but a saved choice
		// from an older list could still name nothing; fall back to everything.
		let pool = pairPool(categories, level);
		if (!pool.length) pool = pairPool(CATEGORIES.map((c) => c.id), "mixed");
		const draw = drawPair(pool, seen);
		seen = draw.seen;
		storage.set("seen", seen);
		deal = dealRoles(list, Math.min(spies, maxSpies(list.length, blank)), blank, Math.random, draw.pair);
		handIndex = 0;
		revealed = false;
		showMeaning = false;
		renewed = false;
		round = 1;
		lastOut = null;
		done = null;
		phase = "pass";
		render();
	}

	/**
	 * I DON'T KNOW MY WORD, on the word screen before the first clue: a fresh
	 * pair for the whole table, the same roles, and the phone goes round again
	 * from the first player. Nobody is told who asked. The pair skipped stays
	 * in `seen`, so it is not dealt again soon.
	 */
	function newWords() {
		let pool = pairPool(categories, level);
		if (!pool.length) pool = pairPool(allIds, "mixed");
		const draw = drawPair(pool, seen);
		seen = draw.seen;
		storage.set("seen", seen);
		deal = reword(deal, draw.pair);
		handIndex = 0;
		revealed = false;
		showMeaning = false;
		peeking = false;
		peeked = false;
		renewed = true;
		render();
	}

	const HOLD_MS = 220; // a press held this long is a peek, not a tap
	function renderPass() {
		const player = deal.players[handIndex];
		wrap.replaceChildren();
		if (renewed) wrap.append(el("div", "uc-note", "New words — everyone look again."));
		wrap.append(el("div", "uc-big", `Pass to ${player.name}`));
		wrap.append(el("div", "uc-hint", "Everyone else: look away."));
		// A deliberate act, not an automatic reveal. The screen has just been
		// in somebody else's hand, and the whole game is one careless glance
		// away from being over. A tap turns the card over (renderReveal); a
		// press held lifts its corner over the word, only while it is held.
		const card = el("button", "uc-card");
		card.type = "button";
		card.setAttribute("aria-label", "Your word: tap to see it, or press and hold to peek");
		const under = el("div", "uc-under");
		under.setAttribute("aria-hidden", "true");
		const cover = el("div", "uc-cover");
		cover.append(document.createTextNode("HOLD TO PEEK"), el("small", null, "or tap to see your word"));
		card.append(under, cover);
		let press = null; // { id, timer, held }
		const lift = () => {
			// The word goes under the card only now, and comes out again on release.
			const word = el("div", "uc-wordline");
			word.append(el("span", "uc-word", player.word ?? "—"));
			const emoji = meaningOf(player.word)?.emoji;
			if (emoji) word.append(el("span", "uc-emoji", emoji));
			under.replaceChildren(el("div", "uc-hint", `Topic: ${deal.category}`), word);
			if (!player.word) under.append(el("div", "uc-hint", "You are the blank. Bluff."));
			// Never the same twice: the corner comes up a little higher or lower, twisted a little either way.
			card.style.setProperty("--lift", `${56 + Math.random() * 12}deg`);
			card.style.setProperty("--twist", `${(Math.random() * 12 - 6).toFixed(1)}deg`);
			card.classList.add("lift");
			peeking = true;
			peeked = true;
			arcade.haptic?.(8);
		};
		const drop = () => {
			card.classList.remove("lift");
			peeking = false;
			// After the card has fallen back over it.
			setTimeout(() => !peeking && under.replaceChildren(), matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 200);
		};
		card.addEventListener("pointerdown", (e) => {
			if (press || e.button > 0) return;
			press = { id: e.pointerId, held: false };
			try {
				card.setPointerCapture(e.pointerId);
			} catch {}
			press.timer = setTimeout(() => {
				if (!press) return;
				press.held = true;
				lift();
			}, HOLD_MS);
		});
		const up = (e) => {
			if (!press || e.pointerId !== press.id) return;
			clearTimeout(press.timer);
			const held = press.held;
			press = null;
			if (!held) return; // a tap: the click turns the card over
			drop();
			card.dataset.swallow = "1"; // the click this press ends in is not a tap
			passOnAfterPeek();
		};
		card.addEventListener("pointerup", up);
		card.addEventListener("pointercancel", up);
		card.addEventListener("contextmenu", (e) => e.preventDefault()); // a long press is not a menu
		card.addEventListener("click", () => {
			if (card.dataset.swallow) return void delete card.dataset.swallow;
			revealed = true;
			render();
		});
		wrap.append(card);
		if (peeked) passOnAfterPeek();
		function passOnAfterPeek() {
			if (wrap.querySelector(".uc-actions")) return;
			const actions = el("div", "uc-actions");
			actions.append(button(handIndex === deal.players.length - 1 ? "DONE · START" : "DONE · PASS ON", () => passOn(), { accent: true }));
			wrap.append(actions);
			// Not sure what it was? The word screen, its meaning open (and NEW WORDS there).
			if (player.word) {
				wrap.append(button("WHAT'S THIS?", () => {
					revealed = true;
					showMeaning = true;
					render();
				}, { className: "uc-what" }));
			}
		}
	}
	/** This hand's player has seen their word: the next one, or the describing. */
	function passOn() {
		revealed = false;
		peeking = false;
		peeked = false;
		showMeaning = false;
		if (handIndex === deal.players.length - 1) {
			renewed = false;
			// A fresh speaking order each hand, so the same person is not
			// always first to give something away.
			startRound();
		} else {
			handIndex++;
		}
		render();
	}

	function renderReveal() {
		const player = deal.players[handIndex];
		wrap.replaceChildren();
		wrap.append(el("div", "uc-hint", player.name));
		wrap.append(el("div", "uc-hint", `Topic: ${deal.category}`));
		if (player.word) {
			// The word is a button: a tap says what it means, with an emoji
			// where a clear one exists (meanings.js).
			const m = meaningOf(player.word);
			const toggle = () => {
				showMeaning = !showMeaning;
				render();
			};
			const word = el("button", "uc-wordbtn uc-wordline");
			word.type = "button";
			word.append(el("span", "uc-word", player.word));
			if (m?.emoji) word.append(el("span", "uc-emoji", m.emoji));
			word.setAttribute("aria-label", `${player.word}: tap for what it means`);
			word.setAttribute("aria-expanded", String(showMeaning));
			word.addEventListener("click", toggle);
			wrap.append(word);
			if (showMeaning && m) wrap.append(el("div", "uc-meaning", m.text));
			else if (m) wrap.append(button("WHAT'S THIS?", toggle, { className: "uc-what" }));
		} else {
			wrap.append(el("div", "uc-word", "—"));
			wrap.append(el("div", "uc-hint", "You are the blank. You have no word. Bluff."));
		}
		const actions = el("div", "uc-actions");
		const last = handIndex === deal.players.length - 1;
		actions.append(button(last ? "HIDE & START" : "HIDE & PASS ON", passOn, { accent: true }));
		wrap.append(actions);
		// Still lost? New words for everybody, before anyone has said a thing.
		// The phone goes round again from the first player; nobody is told who asked.
		// Kept quiet (a link, not a big button): one stray tap redeals the whole table.
		if (player.word) wrap.append(button("I DON'T KNOW MY WORD", newWords, { className: "uc-what uc-new" }));
	}

	/**
	 * A round's talking starts: a fresh speaking order for CLUES (so the same
	 * person is not always first to give something away), or a random first
	 * asker for QUESTIONS; and the clock, if there is one.
	 */
	function startRound() {
		const still = alive().map((p) => p.name);
		if (findMode === "questions") {
			asker = shuffle(still)[0];
			askedBy = null;
			chain = [asker];
			phase = "ask";
		} else {
			order = shuffle(still);
			speaker = 0;
			phase = "describe";
		}
		startTalk();
	}

	// ----------------------------------------------------------- describe

	function renderDescribe() {
		wrap.replaceChildren();
		wrap.append(el("div", "uc-hint",
			`Round ${round} · ${deal.category}. One word each, out loud. Do not say your word itself.`));
		const list = el("div", "uc-list");
		order.forEach((name, i) => {
			const row = el("div", "uc-row" + (i === speaker ? " now" : ""));
			row.append(el("span", null, name));
			if (i === speaker) row.append(el("small", null, "SPEAKING"));
			else if (i < speaker) row.append(el("small", null, "DONE"));
			list.append(row);
		});
		wrap.append(list);
		const actions = el("div", "uc-actions");
		const last = speaker >= order.length - 1;
		actions.append(button(last ? "GO TO VOTE" : "NEXT", () => {
			if (last) phase = "vote";
			else speaker++;
			render();
		}, { accent: true }));
		wrap.append(actions);
	}

	// ---------------------------------------------------------------- ask
	//
	// QUESTIONS (findMode): the phone only keeps track. It says who holds the
	// question; they ask someone out loud, the table taps who, and that person
	// answers and holds the next question. Anyone still in but themself and
	// whoever just asked them (askable). The clock is in the status line;
	// when it runs out the phone buzzes and GO TO VOTE lights up, but nobody
	// is moved to the vote until the table taps it.

	function renderAsk() {
		wrap.replaceChildren();
		wrap.append(el("div", "uc-hint", `Round ${round} · ${deal.category}. Ask about their word, answer about yours. Never say the word itself.`));
		wrap.append(el("div", "uc-big", `${asker} asks`));
		wrap.append(el("div", "uc-hint", "Tap who they ask. That player answers, then asks the next."));
		const may = new Set(askable(alive().map((p) => p.name), asker, askedBy));
		const list = el("div", "uc-list");
		for (const player of alive()) {
			const name = player.name;
			if (may.has(name)) {
				const row = el("button", "uc-row pick");
				row.type = "button";
				row.dataset.player = name;
				row.append(el("span", null, name));
				row.addEventListener("click", () => {
					askedBy = asker;
					asker = name;
					chain.push(name);
					arcade.haptic?.(15);
					render();
				});
				list.append(row);
			} else {
				const row = el("div", "uc-row held" + (name === asker ? " now" : ""));
				row.dataset.player = name;
				row.append(el("span", null, name));
				row.append(el("small", null, name === asker ? "ASKING" : "JUST ASKED"));
				list.append(row);
			}
		}
		wrap.append(list);
		if (chain.length > 1) {
			// The last few questions, so the table can see who has been left out.
			const shown = chain.slice(-6);
			const line = el("div", "uc-chain");
			if (chain.length > shown.length) line.append("… → ");
			shown.forEach((name, i) => {
				if (i) line.append(" → ");
				line.append(el("b", null, name));
			});
			line.append(` · ${chain.length - 1} asked`);
			wrap.append(line);
		}
		const actions = el("div", "uc-actions");
		const up = talking() && !talkLeft();
		const vote = button("GO TO VOTE", () => {
			phase = "vote";
			render();
		}, { accent: up });
		vote.id = "uc-tovote";
		actions.append(vote);
		wrap.append(actions);
	}

	// --------------------------------------------------------------- vote

	function renderVote() {
		wrap.replaceChildren();
		wrap.append(el("div", "uc-big", "Who is out?"));
		wrap.append(el("div", "uc-hint", "Argue it out, then drag the token onto whoever the table picked (or tap them)."));
		const bar = el("div", "uc-tokenbar");
		const token = el("div", "uc-token", "OUT");
		token.setAttribute("aria-hidden", "true"); // the rows are the keyboard's way
		bar.append(token, el("span", null, "drag me onto a player"));
		wrap.append(bar);
		const list = el("div", "uc-list");
		for (const player of deal.players) {
			if (player.out) continue;
			const row = el("button", "uc-row pick" + (picked === player ? " now" : ""));
			row.type = "button";
			row.dataset.player = player.name;
			row.append(el("span", null, player.name));
			row.addEventListener("click", () => {
				picked = picked === player ? null : player;
				render();
			});
			list.append(row);
		}
		wrap.append(list);
		dragToken(token);

		// Two taps, not one. A stray thumb on a phone going round a table
		// would otherwise knock somebody out of the game, and the reveal that
		// follows cannot be un-seen.
		const actions = el("div", "uc-actions");
		if (picked) {
			actions.append(button(`VOTE OUT ${picked.name}`, () => {
				const target = picked;
				picked = null;
				voteOut(target);
			}, { accent: true }));
		}
		wrap.append(actions);
	}

	/**
	 * The token follows the finger, lifted, and the row under it lights up;
	 * let go over a row and that player is picked (as a tap would), anywhere
	 * else and it springs home. The pick still waits for VOTE OUT.
	 */
	function dragToken(token) {
		let grab = null; // { id, dx, dy, over }
		const rowAt = (x, y) => document.elementFromPoint(x, y)?.closest?.(".uc-row.pick") ?? null;
		const place = (x, y) => (token.style.transform = `translate(${x - grab.dx}px, ${y - grab.dy}px) rotate(${grab.tilt}deg) scale(1.08)`);
		token.addEventListener("pointerdown", (e) => {
			if (grab || e.button > 0) return;
			const r = token.getBoundingClientRect();
			grab = { id: e.pointerId, dx: e.clientX - r.left, dy: e.clientY - r.top, home: r, over: null, tilt: Math.random() * 16 - 8 };
			try {
				token.setPointerCapture(e.pointerId);
			} catch {}
			token.classList.remove("home");
			token.classList.add("held");
			place(e.clientX, e.clientY);
			arcade.haptic?.(6);
		});
		token.addEventListener("pointermove", (e) => {
			if (!grab || e.pointerId !== grab.id) return;
			place(e.clientX, e.clientY);
			const row = rowAt(e.clientX, e.clientY);
			if (row !== grab.over) {
				grab.over?.classList.remove("over");
				row?.classList.add("over");
				grab.over = row;
			}
		});
		const up = (e) => {
			if (!grab || e.pointerId !== grab.id) return;
			const g = grab;
			grab = null;
			g.over?.classList.remove("over");
			const name = g.over?.dataset.player;
			const player = name != null ? deal.players.find((p) => p.name === name && !p.out) : null;
			if (player && e.type === "pointerup") {
				arcade.haptic?.(15);
				picked = player;
				return render();
			}
			// Back where it came from.
			token.classList.add("home");
			token.style.transform = `translate(${g.home.left}px, ${g.home.top}px)`;
			setTimeout(() => {
				token.classList.remove("held", "home");
				token.style.transform = "";
			}, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 200);
		};
		token.addEventListener("pointerup", up);
		token.addEventListener("pointercancel", up);
	}

	function voteOut(player) {
		player.out = true;
		lastOut = player;
		// The blank's one shot: name the civilians' word on the way out.
		phase = player.role === "blank" ? "guess" : "reveal";
		if (phase === "reveal") done = winner(deal.players);
		render();
	}

	function renderGuess() {
		wrap.replaceChildren();
		wrap.append(el("div", "uc-big", `${lastOut.name} was the blank`));
		wrap.append(el("div", "uc-hint", "One guess at the civilians' word. Get it and you win outright."));
		const input = document.createElement("input");
		input.className = "uc-guess";
		input.placeholder = "The word…";
		input.setAttribute("aria-label", "the blank's guess");
		wrap.append(input);
		const actions = el("div", "uc-actions");
		actions.append(button("GUESS", () => {
			const said = input.value.trim().toLowerCase();
			if (said && said === deal.civilianWord.toLowerCase()) done = "blank";
			else done = winner(deal.players);
			phase = "reveal";
			render();
		}, { accent: true }));
		actions.append(button("PASS", () => {
			done = winner(deal.players);
			phase = "reveal";
			render();
		}));
		wrap.append(actions);
		input.focus();
	}

	function renderRevealVote() {
		wrap.replaceChildren();
		const role = lastOut.role === "spy" ? "UNDERCOVER" : lastOut.role === "blank" ? "THE BLANK" : "a civilian";
		wrap.append(el("div", "uc-big", `${lastOut.name} was ${role}`));
		if (lastOut.word) wrap.append(el("div", "uc-hint", `Their word: ${lastOut.word}`));

		const actions = el("div", "uc-actions");
		if (done) {
			actions.append(button("SEE THE RESULT", () => {
				phase = "over";
				// One phone, typed-in names: it counts as a game played here,
				// never as anyone's win (lib/stats.js "local").
				deals++;
				arcade.result({ kind: "local", match: deals, ranking: [[arcade.party.self]] });
				gained = handPoints(deal.players, done);
				for (const [name, pts] of Object.entries(gained)) scores[name] = (scores[name] ?? 0) + pts;
				storage.set("scores", scores);
				render();
			}, { accent: true }));
		} else {
			actions.append(button("NEXT ROUND", () => {
				round++;
				startRound();
				render();
			}, { accent: true }));
		}
		wrap.append(actions);
	}

	function renderOver() {
		wrap.replaceChildren();
		const title = done === "civilians" ? "CIVILIANS WIN"
			: done === "spies" ? "UNDERCOVER WINS"
			: "THE BLANK WINS";
		wrap.append(el("div", "uc-big", title));
		wrap.append(el("div", "uc-hint",
			`${deal.category}: civilians had "${deal.civilianWord}". The undercover had "${deal.spyWord}".`));
		// Everyone at this table, best total first: this hand's role and
		// points on the left, the running total on the right.
		const list = el("div", "uc-list");
		const ranked = [...deal.players].sort((a, b) => (scores[b.name] ?? 0) - (scores[a.name] ?? 0));
		for (const player of ranked) {
			const row = el("div", "uc-row" + (player.out ? " gone" : ""));
			const who = el("span", null, player.name + " ");
			const role = player.role === "spy" ? "UNDERCOVER" : player.role === "blank" ? "BLANK" : "CIVILIAN";
			who.append(el("small", null, gained[player.name] ? `${role} +${gained[player.name]}` : role));
			row.append(who);
			row.append(el("span", "uc-pts", String(scores[player.name] ?? 0)));
			list.append(row);
		}
		wrap.append(list);
		const actions = el("div", "uc-actions");
		actions.append(button("PLAY AGAIN", () => startHand(), { accent: true }));
		actions.append(button("CHANGE PLAYERS", () => {
			phase = "setup";
			render();
		}));
		actions.append(button("RESET SCORES", () => {
			scores = {};
			gained = {};
			storage.set("scores", scores);
			render();
		}));
		wrap.append(actions);
	}

	// -------------------------------------------------------------- shell

	// ------------------------------------------------------ discussion timer
	//
	// An option on the setup screen (Lokesh, 2026-12-10; TIMER: OFF / 60 S /
	// 90 S, kept on this phone): off by default, else that many seconds for
	// each round's clues and argument. It counts down in the status line from
	// the first clue; when it runs out it says it is time to vote, with a
	// buzz. It never votes for anyone. (Undercover is played on this one
	// phone, so its setup is the pre-game page: the shell's options are not.)
	let talkEnds = 0;
	let talkBuzzed = false;
	// QUESTIONS always has a clock: `askMinutes` a round.
	const roundSecs = () => (findMode === "questions" ? askMinutes * 60 : talkSecs);
	function startTalk() {
		talkEnds = 0;
		if (!roundSecs()) return;
		talkEnds = Date.now() + roundSecs() * 1000;
		talkBuzzed = false;
	}
	const talkLeft = () => Math.max(0, Math.ceil((talkEnds - Date.now()) / 1000));
	const talking = () => !!talkEnds && (phase === "describe" || phase === "ask" || phase === "vote");
	setInterval(() => {
		if (!talking()) return;
		if (!talkLeft() && !talkBuzzed) {
			talkBuzzed = true;
			arcade.haptic?.([60, 40, 60]);
			// GO TO VOTE lights up on the questions screen.
			if (phase === "ask") wrap.querySelector("#uc-tovote")?.classList.add("neon-btn--accent");
		}
		renderHud();
	}, 1000);

	function renderHud() {
		const parts = [];
		if (phase === "setup") parts.push({ key: "s", text: "Who is playing?", className: "g-muted" });
		else if (phase === "words") parts.push({ key: "s", text: "Words", className: "g-muted" });
		else if (phase === "pass") parts.push({ key: "s", text: "Dealing", className: "g-muted" });
		else if (phase === "describe") parts.push({ key: "s", text: `Round ${round}` });
		else if (phase === "ask") parts.push({ key: "s", text: `Round ${round} · Questions` });
		else if (phase === "vote") parts.push({ key: "s", text: "Vote" });
		else if (phase === "over") parts.push({ key: "s", text: "Result" });
		if (deal && phase !== "setup" && phase !== "over") {
			parts.push({ key: "n", text: `${alive().length} still in`, className: "g-muted" });
		}
		if (talking()) {
			const left = talkLeft();
			parts.push(left ? { key: "t", text: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`, className: "uc-talk" } : { key: "t", text: "Time's up — vote now", className: "uc-talk is-up" });
		}
		setHud(parts);
	}

	function render() {
		if (phase === "setup") renderSetup();
		else if (phase === "words") renderWords();
		else if (phase === "pass") (revealed ? renderReveal : renderPass)();
		else if (phase === "describe") renderDescribe();
		else if (phase === "ask") renderAsk();
		else if (phase === "vote") renderVote();
		else if (phase === "guess") renderGuess();
		else if (phase === "reveal") renderRevealVote();
		else if (phase === "over") renderOver();
		renderHud();
		saveHand();
	}

	// ------------------------------------------------------------ session
	//
	// The hand in progress, in this tab's session (the shell's `session.set`),
	// so a reload or a remount mid-hand carries on where it was. What it never
	// carries is a word on screen: `revealed` is not kept, so a hand reloaded
	// mid-deal comes back on "Pass to …", and the person holding the phone has
	// to tap again. Nor a half-made vote: `picked` starts empty.

	function saveHand() {
		const hand = { phase, deals };
		if (deal) Object.assign(hand, { deal, handIndex, order, speaker, round, done, gained, renewed, lastOut: deal.players.indexOf(lastOut), asker, askedBy, chain, talkEnds });
		arcade.send("session.set", { key: "hand", value: JSON.stringify(hand) });
	}

	const ROLES = ["civilian", "spy", "blank"];
	const DONE = [null, "civilians", "spies", "blank"];
	const PHASES = ["setup", "words", "pass", "describe", "ask", "vote", "guess", "reveal", "over"];
	/** Restore the saved hand, if there is one that makes sense; else stay on setup. */
	function restoreHand(text) {
		let h;
		try {
			h = JSON.parse(text);
		} catch {
			return;
		}
		if (!h || typeof h !== "object") return;
		if (Number.isInteger(h.deals) && h.deals > 0) deals = h.deals;
		if (h.phase === "words") phase = "words";
		const d = h.deal;
		const n = d?.players?.length;
		const ok = PHASES.includes(h.phase) && h.phase !== "setup" && h.phase !== "words"
			&& Array.isArray(d?.players) && n >= MIN_PLAYERS && n <= MAX_PLAYERS
			&& d.players.every((p) => typeof p?.name === "string" && ROLES.includes(p.role)
				&& (p.word === null || typeof p.word === "string") && typeof p.out === "boolean")
			&& typeof d.civilianWord === "string" && typeof d.spyWord === "string"
			&& Number.isInteger(h.handIndex) && h.handIndex >= 0 && h.handIndex < n
			&& Array.isArray(h.order) && h.order.every((x) => typeof x === "string")
			&& Number.isInteger(h.speaker) && h.speaker >= 0 && h.speaker < Math.max(1, h.order.length)
			&& Number.isInteger(h.round) && h.round >= 1 && DONE.includes(h.done ?? null)
			&& Number.isInteger(h.lastOut) && h.lastOut < n
			&& (h.lastOut >= 0 || !["guess", "reveal"].includes(h.phase))
			&& (h.done || h.phase !== "over")
			&& (h.phase !== "ask" || (d.players.some((p) => p.name === h.asker && !p.out)
				&& (h.askedBy === null || typeof h.askedBy === "string")
				&& Array.isArray(h.chain) && h.chain.length >= 1 && h.chain.every((x) => typeof x === "string")));
		if (!ok) return;
		deal = d;
		({ handIndex, order, speaker, round } = h);
		done = h.done ?? null;
		lastOut = h.lastOut >= 0 ? deal.players[h.lastOut] : null;
		gained = h.gained && typeof h.gained === "object" ? h.gained : {};
		renewed = h.renewed === true && h.phase === "pass";
		if (h.phase === "ask") ({ asker, askedBy, chain } = h);
		// The round's clock carries on over a reload, from when it started.
		if (Number.isFinite(h.talkEnds) && h.talkEnds > 0) {
			talkEnds = h.talkEnds;
			talkBuzzed = talkLeft() === 0;
		}
		phase = h.phase;
	}

	// If somebody did connect a second device, say what is going on rather
	// than leaving them with an empty screen. Nothing here is networked.
	if (!arcade.isHost()) {
		wrap.replaceChildren();
		wrap.append(el("div", "uc-big", "Gather round"));
		wrap.append(el("div", "uc-hint",
			"Undercover is played on one phone, passed from hand to hand. Everything happens on the host's screen."));
		setHud([{ key: "s", text: "One device", className: "g-muted" }]);
	} else {
		restoreHand(init.session?.hand);
		render();
	}
	arcade.ready();

	arcade.debug = () => ({
		phase,
		revealed,
		round,
		players: deal ? deal.players.map((p) => ({ ...p })) : [],
		civilianWord: deal?.civilianWord ?? null,
		spyWord: deal?.spyWord ?? null,
		category: deal?.category ?? null,
		level: deal?.level ?? null,
		categories: [...categories],
		wordLevel: level,
		seen: seen.length,
		scores: { ...scores },
		order: [...order],
		speaker,
		alive: alive().length,
		done,
		// Whether a word is on screen right now, and whose. The one thing
		// worth asserting about a game whose whole job is not showing it.
		onScreen: (revealed || peeking) && deal ? deal.players[handIndex].name : null,
		peeking,
		meaningShown: showMeaning && (revealed || false),
		renewed,
		talk: talking() ? talkLeft() : null,
		find: findMode,
		askMinutes,
		asker,
		askedBy,
		chain: [...chain],
	});
}
