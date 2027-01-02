// lib/sdk-managed.js — SDK v2's Layer 2: the platform runs the game.
//
// A managed game (manifest `"state": "managed"`) writes only its rules:
//
//   init({ seats, opts, seed, match, first }) → ()    state lives in the game; first: who moves first
//   apply({ action, by })               → ok | reason  a move, by a seat
//   tick({ inputs, dt })                → ()          real-time games (manifest `tick`)
//   view({ seat })                      → json        what that seat may see (null: a spectator)
//   turn()                              → [seat]      whose move it is
//   bot({ seat })                       → action|null a bot's move (or, ticking, its input)
//   result()                            → r | null    the outcome, as docs/platform.md "Results"
//   snapshot() / restore({ snapshot })               for the heir
//   skip({ seat })                      → bool        optional: pass a missed turn
//   leave({ seat })                     → bool        optional: a seated player left for good
//
// and this file does everything else, which every game used to write by hand:
//
//   - Host authority. Every phone's frame holds the rules; only the host's
//     are live. A guest's `act` travels to the host, is applied there, and
//     each phone gets its own `view` — sent only when it changed.
//   - Bots: after every change the host asks `turn()`, and a bot seat on it
//     moves after a human-feeling pause. Ticking, a bot's input comes from
//     `bot()` every tick.
//   - Waiting: a lone human on turn who has left or lost connection gets the
//     shell's turn-wait banner; SKIP calls the game's `skip`.
//   - Results: `result()` is checked after every change, reported once on
//     every phone, and the shell draws the end card with PLAY AGAIN. A frame
//     that has said `idle` keeps the card back until it has finished showing
//     the move that ended it (at most HOLD_MS): the result is reported at once.
//   - Handover: the host sends `snapshot()` to the heir (net.js `heir()`)
//     after every change, at most once a second when ticking. When the crown
//     moves, the heir restores it and carries on — no game writes `takeOver`.
//   - Rejoin: a phone that comes back is sent its view at once.
//   - Who starts: `first` in init is a random seat for a run's first match,
//     then the seat after the last match's opener on each rematch; the
//     heir's copy carries it, so a handover does not reset the rotation.
//
// The calls cross into the frame as one `rules` request with a list of calls
// (protocol.json), so a tick and its views are one round trip.

window.NeonArcade = window.NeonArcade || {};

(() => {
	const BOT_MS = [600, 1100]; // a bot's pause before moving, min–max
	const SNAP_EVERY_MS = 1000; // ticking: the heir's copy at most this stale
	const CALL_TIMEOUT_MS = 5000;
	const BOT_RETRIES = 1; // a bot's move that failed is asked again this many times
	// The end card waits at most this long for the frame's `idle`: a game
	// that stops saying it (crashed, hidden, a bug) still gets its card.
	const HOLD_MS = 6000;

	/**
	 * Who moves first in a new match (docs/sdk-v2.md "Who starts"): the seat
	 * after the one that opened the last match, or a random one for a run's
	 * first. `prev` is { id, at }, the last opener and its place in that
	 * match's seats, or null; `ids` the seats now, in party order. A last
	 * opener who has left is succeeded by whoever took their place: the seat
	 * that was next. Returns { id, at }, or null with nobody seated.
	 */
	NeonArcade.nextFirst = (prev, ids, random = Math.random) => {
		if (!ids.length) return null;
		const i = prev ? ids.indexOf(prev.id) : -1;
		const at = !prev ? Math.floor(random() * ids.length) : i >= 0 ? (i + 1) % ids.length : (Number.isInteger(prev.at) ? prev.at : 0) % ids.length;
		return { id: ids[at], at };
	};

	// -- people on the host's phone (manifest "sameDevice") -----------------
	//
	// A bot seat the quick table made a PERSON (`local` on its record) is
	// someone beside the host, sharing the host's phone. Everywhere a game
	// hears of one (its frame's party, a managed `init`) it is named as the
	// table names it, "Player <n>" by its place in the party.

	/** Whether `m` (a party member) is a person on the host's phone. */
	NeonArcade.isPerson = (m) => !!m && NeonArcade.isBotId?.(m.id) && m.local === true;
	/** `members` with each person on the host's phone named "Player <n>" (n: their place). */
	NeonArcade.namePeople = (members) => members.map((m, i) => (NeonArcade.isPerson(m) ? { ...m, name: `Player ${i + 1}` } : m));

	/**
	 * The pass-the-phone cover (docs/sdk-v2.md "People on the host's phone"):
	 * opaque over the game frame, "Pass to <name>", TAP WHEN READY, so the
	 * one handing the phone on does not see the next one's private view and
	 * the next one has not yet seen it. `color`: the seat's player colour, an
	 * index into the theme's players. Returns { done, remove }: `done`
	 * resolves true on the tap, false when removed first.
	 */
	NeonArcade.passCover = ({ root, name, color }) => {
		let settle;
		const done = new Promise((r) => (settle = r));
		const cover = document.createElement("div");
		cover.className = "pass-cover";
		cover.setAttribute("role", "dialog");
		cover.setAttribute("aria-modal", "true");
		cover.setAttribute("aria-label", `Pass the phone to ${name}`);
		if (Number.isInteger(color)) cover.style.setProperty("--seat", `var(--p${(color % 8) + 1})`);
		const pass = document.createElement("p");
		pass.className = "pass-cover-to";
		pass.append("Pass to ");
		const who = document.createElement("strong");
		who.textContent = name;
		pass.append(who);
		const go = document.createElement("button");
		go.type = "button";
		go.className = "neon-btn pass-cover-go";
		go.textContent = "TAP WHEN READY";
		const hint = document.createElement("p");
		hint.className = "pass-cover-hint";
		hint.textContent = "Only they should look until they have played.";
		const box = document.createElement("div");
		box.append(pass, go, hint);
		cover.append(box);
		const end = (tapped) => {
			if (!cover.isConnected) return;
			cover.remove();
			// Its button had the focus: the next player's keys go to the game.
			if (tapped) NeonArcade.focusGame?.();
			settle(tapped);
		};
		// Anywhere on the cover: a phone handed over is grabbed, not aimed.
		cover.addEventListener("click", () => end(true));
		root.append(cover);
		queueMicrotask(() => go.focus({ preventScroll: true }));
		return { done, remove: () => end(false) };
	};

	/**
	 * Whose turn it is on a shared phone, for an open game: a short notice
	 * over the frame in that seat's colour ("Player 2's turn"), gone by itself.
	 */
	NeonArcade.passTurn = ({ root, name, color }) => {
		root.querySelector(":scope > .pass-turn")?.remove();
		const note = document.createElement("div");
		note.className = "pass-turn";
		note.setAttribute("role", "status");
		if (Number.isInteger(color)) note.style.setProperty("--seat", `var(--p${(color % 8) + 1})`);
		note.textContent = `${name}'s turn`;
		root.append(note);
		setTimeout(() => note.remove(), 1600);
		return note;
	};

	/**
	 * The engine for one mount. `call(calls)` sends a `rules` request and
	 * resolves to its list of outcomes ({ v } or { err }); `toFrame(msg)` posts
	 * to this phone's frame; `chan(name)` is a service channel (v:m$…).
	 */
	NeonArcade.managedEngine = ({ game, ctx, room, call, toFrame, chan, onTurn, paused, bin, options = {} }) => {
		const tickHz = Number.isFinite(game.tick) && game.tick > 0 ? Math.min(60, game.tick) : 0;
		const viewEvery = tickHz ? Math.max(1, Math.round(tickHz / Math.min(tickHz, game.viewRate > 0 ? game.viewRate : 15))) : 1;
		// Binary inside actions, inputs, views and snapshots crosses between
		// phones as { $bin } (lib/sdk-host.js binOut / binIn).
		const wireOut = bin?.out ?? ((v) => v);
		const wireIn = bin?.in ?? ((v) => v);
		const act = chan("m$act"); // guest → host: { a, m }
		const input = chan("m$in"); // guest → host: { i }
		const viewCh = chan("m$view"); // host → a phone: { v, m }
		const turnCh = chan("m$turn"); // host → everyone: { who } for the turn-wait banner
		const snapCh = chan("m$snap"); // host → heir: { s, m, over }
		const resCh = chan("m$res"); // host → everyone (or a newcomer): { r, m }
		const rejCh = chan("m$rej"); // host → a guest: { a, reason }
		const againCh = chan("m$again"); // host → everyone: a rematch began

		let ready = false; // this phone's frame has registered its rules
		let live = false; // we are the host and the rules are initialised
		let goLive; // resolves the next time `live` turns true
		let whenLive = new Promise((r) => (goLive = r));
		// Bumped by every start (a match, a rematch, a takeover): an await that
		// began under an older epoch drops what it got. Found by review: a
		// refresh in flight across PLAY AGAIN ended the new match at once.
		let epoch = 0;
		let match = 0;
		let opener = null; // { id, at }: the seat that moved first this match (nextFirst)
		let over = null; // the result, once the match is decided
		let lastView = undefined; // this phone's, kept until the frame is ready
		let viewSeq = 0; // views posted to this phone's frame, numbered (`seq`)
		let idleAt = null; // the newest view the frame has finished showing (`idle`); null: it never says
		let held = null; // the end card waiting for `idle`: { r, timer }
		const sent = new Map(); // phone -> JSON of the view it last got
		let snapshot = null; // the heir's copy: { s, m, over }
		const bots = new Map(); // bot seat -> its pending move's timer
		let turnNow = []; // whose move it is, as the newest refresh heard it (turn-based)
		let inputs = {}; // ticking: seat -> latest input
		let ticker = null;
		let ticks = 0;
		let lastSnap = 0;
		let lastTurn = null; // who the banner waits on, as last told
		let busy = Promise.resolve(); // calls run one at a time, in order
		let disposed = false;
		let card = null;
		// The end card's extras (drawCard). How long a match took: the host
		// times it from init (an heir from its copy, `ms` in) and tells every
		// phone with the result. The series counts the results this mount saw.
		let startedAt = Date.now(); // this match's start, on this phone's clock
		let timed = null; // { m, ms }: how long match m took
		let extras = null; // the end card's lines from this device's memory (retain): { lines, rival, closest, offer }
		const series = { draws: 0, wins: new Map() }; // wins: id -> matches won
		const named = new Map(); // id -> { name, seat }: still named once they have left
		// Who left for good since the heir's copy was taken: on a takeover only
		// these are told to `leave` (the copy already has the earlier ones), and
		// never someone who has come back since.
		let leftSinceSnap = new Set();
		const actBudget = new Map(); // guest -> acts left this second
		const budgetReset = setInterval(() => actBudget.clear(), 1000);
		const MAX_ACTS_PER_SECOND = 30;

		const seats = () => ctx.players();
		// People on the host's phone, played by the platform (manifest
		// "sameDevice": "open" or "private"; docs/sdk-v2.md): their seats are
		// bot ids that no bot plays. The host's phone acts for whichever of
		// its seats is on turn and shows that seat's view; a "private" game
		// gets the pass-the-phone cover whenever the phone changes hands.
		const passing = !tickHz && (game.sameDevice === "open" || game.sameDevice === "private");
		const covering = passing && game.sameDevice === "private";
		/** The seats this phone plays for people beside its player, in seat order (only ever on the host). */
		const localSeats = () => (passing && room.isHost() ? seats().filter((id) => NeonArcade.isPerson(room.getMember(id))) : []);
		/** Every seat this phone plays, its own first among equals: [] unless it plays someone else's too. */
		const hereSeats = () => {
			const l = localSeats();
			return l.length ? seats().filter((id) => id === room.selfId || l.includes(id)) : [];
		};
		let holder = null; // on a shared phone, the seat it shows and acts for (null: its own)
		let cover = null; // the pass cover over the frame: { to, remove }
		const holding = () => (holder && hereSeats().includes(holder) ? holder : room.selfId);
		/** The seat whose view this phone's frame shows (null: a spectator). */
		const shownSeat = () => (holding() !== room.selfId ? holding() : viewer(room.selfId));
		const nameOf = (id) => NeonArcade.namePeople(room.getMembers()).find((m) => m.id === id)?.name ?? named.get(id)?.name ?? "Player";
		const colorOf = (id) => {
			const c = room.getMember(id)?.color;
			return Number.isInteger(c) ? c : Math.max(0, seats().indexOf(id));
		};
		// The account layer hears once of each match this phone sees begin — the
		// host as it starts one, a guest at its first view — with who is seated
		// (lib/account.js matchStart: the result's seats and departures).
		let begun = -1;
		const began = (m) => {
			if (m <= begun) return;
			begun = m;
			NeonArcade.account?.matchStart?.(game.id, { room, seats: seats(), kind: game.kind, match: m });
			// Live from here until its result: leaving it counts (lib/stats.js matchLive).
			// A spectator has no match to leave; a co-op or lone seat fails rather than loses.
			if (seats().includes(room.selfId)) {
				const others = seats().filter((id) => id !== room.selfId);
				const here = new Set(localSeats()); // people on this phone are bot seats to the platform, people to the player
				const bots = others.filter((id) => NeonArcade.isBotId(id) && !here.has(id)).length;
				NeonArcade.stats?.matchLive?.({ gameId: game.id, run: room.getRun?.() ?? null, match: m, kind: game.kind, bots, people: others.length - bots, me: room.selfId });
			}
		};
		// A bot seat a person on the host's phone plays (the quick table's
		// PERSON, `local` on the bot's record): told to a game that takes such
		// seats (manifest "sameDevice"), which plays it for that person.
		const seatList = () =>
			room.getMembers().filter((m) => seats().includes(m.id)).map((m) => {
				const bot = NeonArcade.isBotId(m.id);
				return {
					id: m.id,
					name: m.name,
					team: m.team ?? null,
					bot,
					...(bot && m.local === true && game.sameDevice ? { local: true, name: nameOf(m.id) } : {}),
					...(Number.isInteger(m.color) ? { color: m.color } : {}),
				};
			});
		const viewer = (id) => (seats().includes(id) ? id : null);

		/** Queue `calls` behind the ones in flight; resolves to their outcomes. */
		const run = (calls) => {
			const next = busy.then(() => {
				if (disposed) return calls.map(() => ({ err: "unmounted" }));
				let timer;
				return Promise.race([
					call(calls).finally(() => clearTimeout(timer)),
					new Promise((_, no) => (timer = setTimeout(() => no(new Error("the game did not answer")), CALL_TIMEOUT_MS))),
				]);
			});
			busy = next.catch(() => {});
			return next;
		};
		const fail = (err) => {
			if (disposed) return;
			console.warn(`${game.id}: ${err?.message ?? err}`);
		};

		// -- what this phone sees ---------------------------------------------------

		// Each seat's player colour, an index into the theme's players
		// (docs/sdk-v2.md "Seat colours"): what the party record settled
		// (net.js assignColors), read from this phone's copy, so it rides
		// every view and a change mid-game reaches the frame.
		const colorMap = () => {
			const out = {};
			for (const id of seats()) {
				const c = room.getMember(id)?.color;
				if (Number.isInteger(c)) out[id] = c;
			}
			return out;
		};
		let shownColors = "{}";
		let lastSeat = null; // on a shared phone, whose view `lastView` is: { seat, shared }
		const postView = () => {
			const colors = colorMap();
			shownColors = JSON.stringify(colors);
			toFrame({ t: "view", state: lastView, seq: ++viewSeq, colors, ...(lastSeat ?? {}) });
		};
		const show = (v) => {
			lastView = v;
			const shared = hereSeats();
			lastSeat = shared.length ? { seat: shownSeat(), shared } : null;
			if (ready) postView();
		};

		/**
		 * The end card for `r`, once this phone's frame has finished showing
		 * every view it was sent (its `idle`), so a game's replay of the last
		 * move is not covered. A game that never says `idle` gets it at once.
		 */
		const reveal = (r) => {
			if (idleAt === null || idleAt >= viewSeq) return drawCard(r);
			drawCard(null);
			held = { r, timer: setTimeout(() => drawCard(r), HOLD_MS) };
		};

		const DETAILS_KEY = "neon.overDetails"; // the card's DETAILS open on this device: "1"
		const MAX_DETAILS = 8; // a game's own rows (result `details`)

		/** Who is seated, by name and seat (their colour): kept for after they leave. */
		const remember = () => {
			const all = NeonArcade.namePeople(room.getMembers());
			seats().forEach((id, seat) => {
				const m = all.find((x) => x.id === id);
				named.set(id, { name: m?.name ?? named.get(id)?.name ?? "Player", seat, color: Number.isInteger(m?.color) ? m.color : named.get(id)?.color });
			});
		};

		/** 754 s → "12:34"; an hour or more → "1:02:03". */
		const clock = (ms) => {
			const t = Math.max(0, Math.round(ms / 1000));
			const two = (n) => String(n).padStart(2, "0");
			const h = Math.floor(t / 3600);
			const m = Math.floor(t / 60) % 60;
			return h ? `${h}:${two(m)}:${two(t % 60)}` : `${m}:${two(t % 60)}`;
		};
		const shown = (v) => (typeof v === "string" ? v.trim() : typeof v === "number" && Number.isFinite(v) ? String(Math.round(v * 100) / 100) : "");

		/** A game's own `details`: at most MAX_DETAILS rows of short strings or numbers. */
		const detailsOf = (r) =>
			(Array.isArray(r.details) ? r.details : [])
				.map((d) => [shown(d?.label).slice(0, 32), shown(d?.value).slice(0, 40)])
				.filter(([label, value]) => label && value)
				.slice(0, MAX_DETAILS);

		/** A small table: `rows` of [label, value]. */
		const table = (section, caption, rows) => {
			const t = document.createElement("table");
			t.dataset.section = section;
			const cap = document.createElement("caption");
			cap.textContent = caption;
			t.append(cap);
			for (const [label, value] of rows) {
				const tr = document.createElement("tr");
				const th = document.createElement("th");
				th.scope = "row";
				th.textContent = label;
				const td = document.createElement("td");
				td.textContent = value;
				tr.append(th, td);
				t.append(tr);
			}
			return t;
		};

		/**
		 * The end card (Lokesh, 2026-11-15: everything, but extra information
		 * behind a toggle so the screen stays simple). Always: the title, the
		 * ranking, PLAY AGAIN or who can (and, alone with bots, CHANGE
		 * PLAYERS and PLAY WITH FRIENDS), SEE THE BOARD. Behind DETAILS: the
		 * series and the time, your stats, the game's own details.
		 */
		/** SHARE: the spoiler-free text, to the share sheet, else the clipboard with a "Copied" toast. */
		const shareResult = async (btn, r, how, ms) => {
			const R = NeonArcade.retention;
			const rec = NeonArcade.stats?.read?.()?.[game.id];
			const link = new URL(location.href);
			const url = `${link.origin}${link.pathname}?game=${encodeURIComponent(game.id)}`;
			const title = R.cleanTitle(game.title ?? game.name, game.id);
			const text = R.shareText({
				title,
				how,
				ms,
				streak: R.streakLine(how, rec, NeonArcade.stats?.dayStreak?.(game.id) ?? 0),
				own: r.share,
				url,
			});
			if (navigator.share) {
				try {
					await navigator.share({ title, text });
					return;
				} catch (err) {
					if (err?.name === "AbortError") return; // closed the sheet: not an error
				}
			}
			try {
				await navigator.clipboard.writeText(text);
				NeonArcade.toast?.("Copied", "good");
				btn.textContent = "COPIED";
				setTimeout(() => btn.isConnected && (btn.textContent = "SHARE"), 1500);
			} catch {
				NeonArcade.toast?.("Could not copy", "warn");
			}
		};

		/**
		 * What this device remembers about the result just counted (`how`):
		 * history lines for a solo or puzzle result, the rival record and the
		 * adaptive offer for a match against bots only, the nearest
		 * achievement. Kept as the card's `extras`.
		 */
		const retain = (r, how, ms) => {
			const R = NeonArcade.retention;
			if (!R || !how) return null;
			const me = room.selfId;
			const level = R.levelOf(game.botLevels === true ? options.botLevel : "medium");
			const others = R.botsOnly(r, me, NeonArcade.isBotId, (id) => NeonArcade.isPerson(room.getMember(id)));
			const bots = others && hereSeats().length === 0 ? [...seats().filter((id) => others.includes(id)), ...others.filter((id) => !seats().includes(id))] : null;
			const out = { lines: [], rival: null, closest: null, offer: null };
			if (["solved", "failed", "played"].includes(how) && r.kind !== "local") {
				out.lines = NeonArcade.history?.record(NeonArcade.history.variantKey(game.id, { ...(game.opts ?? {}), ...options }), { ms, solved: how === "played" ? null : how === "solved", score: r.scores?.[me] }) ?? [];
			}
			const names = new Map((bots ?? []).map((id) => [id, room.getMember(id)?.name ?? named.get(id)?.name ?? id]));
			const got = R.afterMatch({ game: game.id, r, me, how, level, bots, names, adaptive: game.botLevels === true, abandoned: NeonArcade.stats?.read?.()?.[game.id]?.abandoned ?? 0 });
			out.rival = got.rival;
			out.offer = got.offer;
			out.closest = R.closest(NeonArcade.records?.rulesOf?.(game.id)?.achievements, NeonArcade.records?.read?.()?.[game.id]);
			return out;
		};

		const drawCard = (r) => {
			clearTimeout(held?.timer);
			held = null;
			card?.remove();
			card = null;
			remember();
			if (!r) return;
			const ranking = (Array.isArray(r.ranking) ? r.ranking : []).filter(Array.isArray);
			// A game may name its own bot seats (result `names`): a person
			// playing on the host's phone is a bot seat to the platform
			// (Neon Fission's "Player 3"). Never a real member's name.
			const given = (id) => (NeonArcade.isBotId(id) && typeof r.names?.[id] === "string" && r.names[id].trim() ? r.names[id].trim().slice(0, 24) : null);
			const nameOf = (id) => given(id) ?? named.get(id)?.name ?? room.getMember(id)?.name ?? "Player";
			let title = "GAME OVER";
			// A game may name its own ending ("SOLVED IN 3:12"); else the ranking does.
			if (typeof r.title === "string" && r.title.trim()) title = r.title.trim().slice(0, 40).toUpperCase();
			else if (r.kind === "coop" || aloneIn(r)) title = "GAME OVER";
			else if (ranking.length === 1 && ranking[0].length > 1) title = "DRAW";
			// A shared phone has more than one "you": the winner by name.
			else if (ranking[0]?.includes(room.selfId) && !hereSeats().length) title = "YOU WIN";
			else if (ranking[0]?.length) title = `${ranking[0].map(nameOf).join(" & ").toUpperCase()} ${ranking[0].length > 1 ? "WIN" : "WINS"}`;
			card = document.createElement("div");
			card.className = "managed-over";
			card.setAttribute("role", "dialog");
			card.setAttribute("aria-labelledby", "managed-over-title");
			const box = document.createElement("div");
			const h = document.createElement("h2");
			h.id = "managed-over-title";
			h.textContent = title;
			box.append(h);

			const body = document.createElement("div");
			body.className = "managed-body";
			// The ranking: place (a tie or a team shares one), seat colour, name,
			// score. Co-op is one slot: no places, best score first.
			const scoreOf = (id) => (typeof r.scores?.[id] === "number" && Number.isFinite(r.scores[id]) ? r.scores[id] : null);
			const placed = ranking.length > 1 || r.kind !== "coop";
			const rows = ranking.flatMap((slot, i) => slot.map((id) => ({ id, place: i + 1 })));
			if (!placed) rows.sort((a, b) => (scoreOf(b.id) ?? -Infinity) - (scoreOf(a.id) ?? -Infinity));
			const list = document.createElement("ol");
			list.className = "managed-rank";
			list.setAttribute("aria-label", "Ranking");
			rows.forEach(({ id, place }, i) => {
				const li = document.createElement("li");
				li.dataset.id = id;
				if (id === room.selfId) li.className = "is-you";
				const at = document.createElement("span");
				at.className = "managed-place";
				at.textContent = placed ? String(place) : "";
				const dot = document.createElement("span");
				dot.className = "managed-dot";
				dot.style.background = `var(--p${((named.get(id)?.color ?? named.get(id)?.seat ?? i) % 8) + 1})`;
				const who = document.createElement("span");
				who.className = "managed-name";
				who.textContent = nameOf(id);
				if (id === room.selfId) {
					const you = document.createElement("small");
					you.textContent = "you";
					who.append(" ", you);
				}
				const score = document.createElement("span");
				score.className = "managed-score";
				score.textContent = scoreOf(id) === null ? "" : shown(scoreOf(id));
				li.append(at, dot, who, score);
				list.append(li);
			});
			if (rows.length) body.append(list);
			// A line the account layer fills — the head-to-head once the
			// server answers ("You 5–3 Asha"), in place if that is after this
			// is drawn (lib/account.js endCard).
			const ranked = document.createElement("p");
			ranked.className = "managed-rating";
			ranked.setAttribute("aria-live", "polite");
			ranked.hidden = true;
			body.append(ranked);
			NeonArcade.account?.endCard?.(game.id, match, ranked, room.getRun?.() ?? null);
			// A solo daily is on the public boards (lib/solo-boards.js): the day's board, a tap away.
			const dated = NeonArcade.soloBoards?.entryOf(game.id, r);
			if (dated && NeonArcade.account?.signedIn?.()) {
				const see = document.createElement("a");
				see.className = "managed-board-link";
				see.href = NeonArcade.soloBoards.url(game.id, dated.dailyDate);
				see.textContent = "See today's board";
				body.append(see);
			}

			// What this device remembers (lib/history.js, lib/retention.js):
			// how it compares with your last results, your record against the
			// bot, the nearest achievement. One short line each, none when
			// there is nothing to say.
			const notes = [...(extras?.lines ?? []), ...(extras?.rival ? [extras.rival.text] : []), ...(extras?.closest ? [`🏆 ${extras.closest.text}`] : [])];
			if (notes.length) {
				const list = document.createElement("div");
				list.className = "managed-notes";
				for (const t of notes) {
					const n = document.createElement("p");
					n.textContent = t;
					list.append(n);
				}
				body.append(list);
			}

			// DETAILS: closed until opened, then open on this device's next cards.
			const extra = document.createElement("div");
			extra.className = "managed-details";
			extra.id = "managed-over-details";
			const me = ranking.some((slot) => slot.includes(room.selfId));
			// Only who has won one: eight rows of "0 won" would bury the rest.
			const winners = [...series.wins.keys()].sort((a, b) => series.wins.get(b) - series.wins.get(a));
			const took = timed?.m === match ? timed.ms : null;
			extra.append(
				table("series", "Series", [
					["Match", String(match + 1)],
					...(took === null ? [] : [["Time", clock(took)]]),
					...winners.map((id) => [nameOf(id), `${series.wins.get(id)} won`]),
					...(series.draws ? [["Draws", String(series.draws)]] : []),
				]),
			);
			const rec = NeonArcade.stats?.read?.()?.[game.id];
			// Wins for a match, solves for a puzzle: only the rows the results so far have.
			const matches = rec ? (rec.won ?? 0) + (rec.lost ?? 0) + (rec.drawn ?? 0) : 0;
			const puzzles = rec ? (rec.solved ?? 0) + (rec.failed ?? 0) : 0;
			const days = rec ? (NeonArcade.stats?.dayStreak?.(game.id) ?? 0) : 0;
			extra.append(
				table(
					"stats",
					"Your stats",
					rec
						? [
								["Played", String(rec.played ?? 0)],
								...(matches > 0
									? [
											["Won", String(rec.won ?? 0)],
											["Streak", `${rec.streak ?? 0} (best ${rec.best ?? 0})`],
											["Vs bots · people", `${rec.vsBots ?? 0} · ${rec.vsPeople ?? 0}`],
										]
									: []),
								...(puzzles > 0
									? [
											["Solved", String(rec.solved ?? 0)],
											["Solved in a row", `${rec.solveStreak ?? 0} (best ${rec.bestSolve ?? 0})`],
											["Failed", String(rec.failed ?? 0)],
										]
									: []),
								...(days >= 2 ? [["Days in a row", String(days)]] : []),
								...(typeof rec.bestScore === "number" ? [["Best score", shown(rec.bestScore)]] : []),
							]
						: [["Played", me ? "not counted" : "you watched"]],
				),
			);
			const own = detailsOf(r);
			if (own.length) extra.append(table("game", game.title ?? game.name ?? "This game", own));
			let open = false;
			try {
				open = localStorage.getItem(DETAILS_KEY) === "1";
			} catch {}
			const toggle = document.createElement("button");
			toggle.type = "button";
			toggle.className = "managed-toggle";
			toggle.textContent = "DETAILS";
			toggle.setAttribute("aria-controls", extra.id);
			const setOpen = (on) => {
				open = on;
				extra.hidden = !on;
				toggle.setAttribute("aria-expanded", String(on));
			};
			setOpen(open);
			toggle.onclick = () => {
				setOpen(!open);
				try {
					localStorage.setItem(DETAILS_KEY, open ? "1" : "0");
				} catch {}
			};
			body.append(toggle, extra);
			// Signed-in people from this match to add as friends (lib/account-ui.js).
			const met = NeonArcade.accountUi?.justPlayed?.(rows.map((x) => x.id), room);
			if (met) body.append(met);
			// A solo daily: "Notify me when tomorrow's is ready?" (lib/daily-ping.js).
			const ping = NeonArcade.dailyPing?.prompt(game.id, r, NeonArcade.retention?.cleanTitle?.(game.title ?? game.name, game.id));
			if (ping) body.append(ping);
			box.append(body);

			const actions = document.createElement("div");
			actions.className = "managed-actions";
			if (room.isHost()) {
				const again = document.createElement("button");
				again.className = "neon-btn";
				again.textContent = "PLAY AGAIN";
				again.onclick = () => rematch();
				actions.append(again);
				// After three wins or losses in a row against bots, a step to
				// another level: the player's own choice, so the rematch it
				// starts is not "straight in" (lib/retention.js adapt).
				if (extras?.offer && game.botLevels === true) {
					const level = extras.offer;
					const offer = document.createElement("button");
					offer.className = "neon-btn managed-offer";
					offer.dataset.level = level;
					offer.textContent = `TRY ${level.toUpperCase()}?`;
					offer.onclick = () => {
						NeonArcade.retention.setLevel(game.id, level);
						options.botLevel = level;
						rematch();
					};
					actions.append(offer);
				}
				// The host alone with bots, in a game whose seats leave a
				// choice: the table, for the next round (lib/party.js
				// changePlayers; Lokesh, 2026-11-21).
				if (ctx.canChangePlayers?.()) {
					const seats = document.createElement("button");
					seats.className = "neon-btn managed-seats";
					seats.textContent = "CHANGE PLAYERS";
					seats.onclick = () => ctx.changePlayers?.();
					actions.append(seats);
				}
			} else {
				const p = document.createElement("p");
				p.textContent = `${nameOf(room.hostId())} can start another`;
				actions.append(p);
			}
			const look = document.createElement("button");
			look.className = "neon-btn";
			look.textContent = "SEE THE BOARD";
			look.onclick = () => (look.textContent = card?.classList.toggle("is-peek") ? "SHOW RESULT" : "SEE THE BOARD");
			const row = document.createElement("div");
			row.className = "managed-row";
			const how = NeonArcade.stats?.outcome?.(r, room.selfId, NeonArcade.isBotId);
			if (how && NeonArcade.retention) {
				const share = document.createElement("button");
				share.className = "neon-btn managed-share";
				share.textContent = "SHARE";
				share.onclick = () => shareResult(share, r, how, took);
				row.append(share);
			}
			row.append(look);
			actions.append(row);
			// At the bottom, alone with bots: PLAY WITH FRIENDS ends this one
			// and opens the lobby (lib/party.js playWithFriends; Lokesh,
			// 2026-11-22: "Bottom, between rounds").
			if (ctx.canPlayWithFriends?.()) {
				const friends = document.createElement("button");
				friends.className = "neon-btn neon-btn--accent managed-friends";
				friends.textContent = "PLAY WITH FRIENDS";
				friends.onclick = () => ctx.playWithFriends?.();
				actions.append(friends);
			}
			box.append(actions);
			card.append(box);
			ctx.root.append(card);
		};

		/**
		 * A result for match `m`, which took `ms` (the host's clock): reported
		 * once on this phone, counted in the series, and the card.
		 */
		// Nobody else anywhere in the ranking and no `solved` (the others left, the game played on):
		// lib/stats.js counts it "played", so the card and the series win nobody either.
		const aloneIn = (r) => typeof r.solved !== "boolean" && new Set((Array.isArray(r.ranking) ? r.ranking : []).flat()).size <= 1;
		const decided = (r, m, ms) => {
			if (m < match || (over && m === match)) return; // never backwards, never twice
			match = m;
			over = r;
			timed = Number.isFinite(ms) && ms >= 0 ? { m, ms } : null;
			const ranking = Array.isArray(r.ranking) ? r.ranking : [];
			if (r.kind !== "coop" && r.kind !== "local" && Array.isArray(ranking[0]) && !aloneIn(r)) {
				if (ranking.length === 1 && ranking[0].length > 1) series.draws += 1;
				else for (const id of ranking[0]) series.wins.set(id, (series.wins.get(id) ?? 0) + 1);
			}
			// `ms`: how long it took (the host's clock), for this device's
			// records and time played (lib/stats.js, lib/records.js).
			const how = ctx.reportResult?.({ ...r, match: m, ...(timed ? { ms: timed.ms } : {}) }, game);
			// Only the report this device had not counted: a repeat adds nothing.
			try {
				extras = how ? retain(r, how, timed?.ms ?? null) : null;
			} catch (err) {
				// A memory that fails must not cost the card.
				extras = null;
				console.warn(`${game.id}: end card extras: ${err.message}`);
			}
			reveal(r);
		};

		// -- the turn timer ---------------------------------------------------------
		//
		// Lokesh, 2026-12-10: "add timers (optional) to turn based games". The
		// host's option on the pre-game page (`turnTimer`: 0 off, the default,
		// or 15, 30 or 60 seconds), for a game that says `"turnTimer": true`
		// (docs/sdk-v2.md "The turn timer"). Every person on turn is timed —
		// on their own phone or beside the host (a PERSON seat); bots are not.
		// Only the turn-holder's own accepted move starts it again; the
		// pass-the-phone cover, and a pause of the game, hold it. At zero the
		// holder is told "Time's up — play now" (a buzz), and the other people
		// at the table are offered SKIP TURN: when most of them (a lone one is
		// most) have pressed it, the turn is skipped (the game's `skip`), or,
		// in a game that cannot skip, played for them with the bot's move.
		// The host keeps the clock and tells everyone (`m$clock`); a vote goes
		// to the host (`m$vote`).
		const clockCh = chan("m$clock"); // host → everyone: { seat, left, up, n, votes, need, voters }
		const voteCh = chan("m$vote"); // a voter's phone → host: { n }
		const timerSecs = !tickHz && game.turnTimer === true ? Math.max(0, Number(options.turnTimer) || 0) : 0;
		let tclock = null; // host: { seat, endsAt, n, up, votes: Set }
		let clockSerial = 0;
		let clockShown = null; // every phone: the clock as last told
		let clockSaid = "";
		let warnedFor = -1; // the turn (n) this phone was told "time's up" for
		let votedFor = -1; // the turn (n) this phone voted to skip
		/** The phone that plays seat `id`: its own, or the host's for a PERSON seat. */
		const phoneOf = (id) => (NeonArcade.isPerson(room.getMember(id)) ? room.hostId() : id);
		/** The phones whose people may vote to skip `seat`: every other person at the table, by phone. */
		const votersFor = (seat) => [...new Set(seats().filter((id) => id !== seat && (!NeonArcade.isBotId(id) || NeonArcade.isPerson(room.getMember(id)))).map(phoneOf))];
		/** Host: whose turn is timed now — one person on turn, a person and not a bot. */
		function armClock(turn) {
			if (!timerSecs || !room.isHost()) return;
			const seat = !over && turn.length === 1 && (!NeonArcade.isBotId(turn[0]) || NeonArcade.isPerson(room.getMember(turn[0]))) ? turn[0] : null;
			if (tclock?.seat === seat) return;
			tclock = seat ? { seat, endsAt: Date.now() + timerSecs * 1000, n: ++clockSerial, up: false, votes: new Set() } : null;
			tellClock();
		}
		/** Host: the clock as everyone is told it. */
		function clockState() {
			if (!tclock) return null;
			const voters = votersFor(tclock.seat);
			for (const v of tclock.votes) if (!voters.includes(v)) tclock.votes.delete(v);
			return { seat: tclock.seat, left: Math.max(0, Math.ceil((tclock.endsAt - Date.now()) / 1000)), up: tclock.up, n: tclock.n, votes: tclock.votes.size, need: Math.floor(voters.length / 2) + 1, voters };
		}
		function tellClock() {
			const st = clockState();
			const said = JSON.stringify(st);
			if (said === clockSaid) return;
			clockSaid = said;
			clockCh.send({ c: st });
			showClock(st);
		}
		// Host: once a quarter-second, the count; held under the cover or a pause.
		const clockTicker = timerSecs
			? setInterval(() => {
					if (!room.isHost() || !live || !tclock) return;
					// Held: what was left stays left, however long the hold.
					if (cover || paused?.()) {
						tclock.hold ??= Math.max(0, tclock.endsAt - Date.now());
						tclock.endsAt = Date.now() + tclock.hold;
					} else {
						tclock.hold = null;
						if (!tclock.up && Date.now() >= tclock.endsAt) tclock.up = true;
					}
					tellClock();
				}, 250)
			: null;
		voteCh.onMessage = (d, { peerId }) => takeVote(peerId, d?.n);
		/** Host: phone `from` votes to skip turn `n`; most of the voters, and it is skipped. */
		function takeVote(from, n) {
			if (!room.isHost() || !tclock?.up || n !== tclock.n || !votersFor(tclock.seat).includes(from)) return;
			tclock.votes.add(from);
			const st = clockState();
			tellClock();
			if (st.votes >= st.need) timeUpSkip(tclock.seat);
		}
		/** Host: the vote passed — skip the turn, or, where the game cannot, play the bot's move for them. */
		async function timeUpSkip(seat) {
			tclock = null;
			tellClock();
			const e = epoch;
			const [t] = await run([{ fn: "turn" }]);
			if (e !== epoch || !Array.isArray(t?.v) || !t.v.includes(seat)) return;
			const [out] = await run([{ fn: "skip", seat }]);
			if (e !== epoch) return;
			if (out?.v === true) return void (await refresh());
			const [pick] = await run([{ fn: "bot", seat }]);
			if (e === epoch && pick?.v != null) await applyBy(pick.v, seat, match);
		}
		clockCh.onMessage = (d, { peerId }) => {
			if (peerId === room.hostId() && !room.isHost() && d) showClock(d.c ?? null);
		};
		// Every phone: the count in the top band, and the time-up bar.
		const clockPill = document.createElement("span");
		clockPill.className = "turn-clock";
		clockPill.setAttribute("role", "timer");
		clockPill.hidden = true;
		const clockBar = document.createElement("div");
		clockBar.className = "turn-wait turn-vote";
		clockBar.setAttribute("role", "status");
		clockBar.hidden = true;
		const clockText = document.createElement("p");
		const clockActs = document.createElement("div");
		clockActs.className = "turn-wait-actions";
		clockBar.append(clockText, clockActs);
		if (timerSecs) {
			(document.querySelector(".top-band .top-actions") ?? document.body).prepend(clockPill);
			document.body.append(clockBar);
		}
		function showClock(st) {
			clockShown = st;
			if (!st) {
				clockPill.hidden = clockBar.hidden = true;
				return;
			}
			const name = nameOf(st.seat);
			const mine = phoneOf(st.seat) === room.selfId;
			clockPill.hidden = false;
			clockPill.textContent = `⏱ ${st.left}`;
			clockPill.classList.toggle("is-low", st.left <= 5);
			clockPill.setAttribute("aria-label", `${name}: ${st.left} second${st.left === 1 ? "" : "s"} left`);
			clockPill.title = `${name}'s turn: ${st.left} s`;
			if (!st.up) {
				clockBar.hidden = true;
				return;
			}
			if (mine && warnedFor !== st.n) {
				warnedFor = st.n;
				NeonArcade.toast?.(`Time's up — play now${hereSeats().length ? `, ${name}` : ""}`, "warn");
				// A gentle buzz, if the player keeps vibration on (lib/theme.js settings).
				if (NeonArcade.settings?.get?.().haptics !== false) {
					try {
						navigator.vibrate?.([40, 60, 40]);
					} catch {}
				}
			}
			const voter = st.voters.includes(room.selfId);
			const lines = [mine ? `Time's up — play now${hereSeats().length ? `, ${name}` : ""}.` : `Time's up for ${name}.`];
			if (st.voters.length) lines.push(`Skip the turn? ${st.votes} of ${st.need} needed.`);
			clockText.textContent = lines.join(" ");
			clockActs.replaceChildren();
			if (voter) {
				const b = document.createElement("button");
				b.className = "neon-btn turn-vote-skip";
				b.type = "button";
				const done = votedFor === st.n;
				b.textContent = done ? "VOTED" : "SKIP TURN";
				b.disabled = done;
				b.onclick = () => {
					votedFor = st.n;
					if (room.isHost()) takeVote(room.selfId, st.n);
					else voteCh.send({ n: st.n }, { target: room.hostId() });
					showClock(clockShown);
				};
				clockActs.append(b);
			}
			clockBar.hidden = false;
		}

		// -- the host -------------------------------------------------------------

		/**
		 * After any change: views to whoever's changed, the banner, bots, the
		 * result, the heir's copy. `before`: calls to make first in the same
		 * round trip (a tick).
		 */
		async function refresh({ views = true, snap = true, before = [] } = {}) {
			if (!live || disposed) return;
			const e = epoch;
			const ids = room.getMembers().map((m) => m.id).filter((id) => !NeonArcade.isBotId(id));
			const calls = [...before, { fn: "turn" }, { fn: "result" }];
			if (views) for (const id of ids) calls.push({ fn: "view", seat: id === room.selfId ? shownSeat() : viewer(id) });
			const out = await run(calls);
			if (!live || e !== epoch) return;
			for (const o of out.slice(0, before.length)) if (o?.err) fail(new Error(o.err));
			const [turnOut, resOut, ...viewOuts] = out.slice(before.length);
			const turn = Array.isArray(turnOut?.v) ? turnOut.v : [];
			turnNow = turn;
			const decidedNow = !!(resOut?.v ?? null) || !!over;
			if (views) {
				ids.forEach((id, i) => {
					if (viewOuts[i]?.err) return fail(new Error(viewOuts[i].err));
					const v = viewOuts[i]?.v ?? null;
					const w = wireOut(v);
					const json = JSON.stringify(w);
					if (sent.get(id) === json) return;
					sent.set(id, json);
					if (id === room.selfId) show(v);
					else viewCh.send({ v: w, m: match }, { target: id });
				});
			}
			let r = resOut?.v ?? null;
			// People on this phone are bot seats to the platform: the card
			// and this device's stats name them as the table did.
			if (r && passing && typeof r === "object") {
				const people = Object.fromEntries(localSeats().map((id) => [id, nameOf(id)]));
				if (Object.keys(people).length) r = { ...r, names: { ...people, ...(r.names && typeof r.names === "object" ? r.names : {}) } };
			}
			if (r && !over) {
				const ms = Date.now() - startedAt;
				resCh.send({ r, m: match, ms });
				decided(r, match, ms);
				// The heir's copy must know it is over, now: ticking, the copy is
				// rate-limited and the ticker stops here, so without this an heir
				// restored a running match from a second before the end.
				sendSnapshot(true).catch(fail);
				snap = false;
			}
			// A lone human on turn gets the shell's banner while they are gone,
			// on every phone.
			const people = turn.filter((id) => !NeonArcade.isBotId(id));
			tellTurn(!over && people.length === 1 && turn.length === 1 ? people[0] : null);
			armClock(over || decidedNow ? [] : turn);
			const beside = localSeats(); // people on this phone: no bot plays them
			if (!over && !tickHz) for (const id of turn) if (NeonArcade.isBotId(id) && !beside.includes(id)) botMove(id);
			if (snap) sendSnapshot().catch(fail);
			if (passing && !over) passOn(turn);
			else if (cover) {
				// Over: nobody is to be handed it now, and the card is for everyone.
				cover.remove();
				cover = null;
			}
		}

		/**
		 * A shared phone (passing): the seat on turn here is the one it acts
		 * for and shows. In a "private" game the change waits behind the pass
		 * cover until the next person taps; in an open one it is made at once,
		 * with a notice of whose turn it is. Several here on turn at once (a
		 * sealed bid): the one holding the phone first, then the next.
		 */
		function passOn(turn) {
			const here = hereSeats();
			if (!here.length) return;
			const now = holding();
			const mine = turn.filter((id) => here.includes(id));
			const next = mine.includes(now) ? now : (mine[0] ?? now);
			if (cover) {
				if (cover.to === next) return;
				cover.remove();
				cover = null;
			}
			if (next === now) return;
			const who = { root: ctx.root, name: nameOf(next), color: colorOf(next) };
			const take = () => {
				holder = next;
				sent.delete(room.selfId);
				refresh().catch(fail);
			};
			if (!covering) {
				NeonArcade.passTurn(who);
				return take();
			}
			const c = NeonArcade.passCover(who);
			const mark = { to: next, remove: c.remove };
			cover = mark;
			c.done.then((tapped) => {
				if (cover !== mark) return;
				cover = null;
				if (tapped && !disposed) take();
			});
		}

		function tellTurn(who, to) {
			if (to) return turnCh.send({ who }, { target: to });
			if (who === lastTurn) return;
			lastTurn = who;
			onTurn(who);
			turnCh.send({ who });
		}

		async function sendSnapshot(force = false) {
			const heir = room.heir?.();
			if (!heir || NeonArcade.isBotId(heir) || heir === room.selfId) return;
			if (tickHz && !force && Date.now() - lastSnap < SNAP_EVERY_MS) return;
			lastSnap = Date.now();
			const e = epoch;
			const [out] = await run([{ fn: "snapshot" }]);
			if (out?.err) return fail(new Error(out.err));
			// ms: how long the match has run (or took), for the heir's end card.
			const ms = over ? (timed?.m === match ? timed.ms : null) : Date.now() - startedAt;
			const f = opener ? { f: opener.id, fi: opener.at } : {}; // who started, so the heir's rematch rotates on
			if (live && e === epoch) snapCh.send({ s: wireOut(out.v ?? null), m: match, over, ms, o: options, ...f }, { target: heir });
		}

		/**
		 * A bot on turn moves after its pause. A `bot` call the game did not
		 * answer in CALL_TIMEOUT_MS is asked once more after another pause,
		 * through the same queue: before 2026-11-19 nothing asked again and
		 * the game stalled on the bot's turn. The first call's late answer, if
		 * one comes, is dropped (run's race is over), and a move from an older
		 * match by the epoch. (A bot that throws answers `err`; it is not
		 * asked again. Only the `bot` call itself is retried: a move that was
		 * chosen but whose apply timed out may still land, and asking again
		 * then could move on a turn that is no longer the bot's — review,
		 * 2026-11-20.)
		 *
		 * A bot still on turn after its own move (Ludo's extra roll on a 6, a
		 * turn of several steps) moves again, after another pause. The
		 * refresh its move set off saw it on turn while this move was still
		 * pending, so that refresh could not schedule it (before 2026-11-23
		 * nothing did, and the game stalled): the turn it saw (`turnNow`) is
		 * read here once the pending move is cleared. Only a move the game
		 * took leads to another: a bot that answers null, or whose move is
		 * refused, is not asked again until something else changes, so a game
		 * that keeps naming a bot with no move is not asked in a loop.
		 */
		function botMove(id, tries = 0) {
			if (bots.has(id)) return;
			const e = epoch;
			const wait = BOT_MS[0] + Math.random() * (BOT_MS[1] - BOT_MS[0]);
			bots.set(
				id,
				setTimeout(async () => {
					let again = false;
					let chose = false;
					let moved = false;
					try {
						if (!live || over || e !== epoch) return;
						const [out] = await run([{ fn: "bot", seat: id }]);
						chose = true;
						if (out?.v != null && live && e === epoch) moved = (await applyBy(out.v, id, match)) === null;
					} catch (err) {
						fail(err);
						again = !chose && tries < BOT_RETRIES;
					} finally {
						if (e === epoch) bots.delete(id);
					}
					if (!live || over || e !== epoch) return;
					if (again) botMove(id, tries + 1);
					else if (moved && turnNow.includes(id)) botMove(id);
				}, wait),
			);
		}

		/** Apply `a` by seat `by` in match `m`; the reason when it is refused. */
		async function applyBy(a, by, m) {
			if (!live) return "the game is starting";
			if (m !== match) return "that move was for the last game";
			if (over) return "the game is over";
			const e = epoch;
			const [out] = await run([{ fn: "apply", action: a, by }]);
			if (e !== epoch) return "that move was for the last game";
			const v = out?.err ? out.err : out?.v;
			const reason = v === undefined || v === null || v === true ? null : typeof v === "string" ? v : "not allowed";
			// The turn-holder's own move: their clock starts again.
			if (!reason && tclock?.seat === by) tclock = null;
			if (!reason) await refresh();
			return reason;
		}

		/**
		 * Host: the bot seats take their level's names (lib/retention.js
		 * PERSONAS: Medium NOVA, VEGA, ECHO, JUNO; Hard REX, …), so the lobby,
		 * the board and the end card say the same. Only in a game with bot
		 * levels; others keep the party's names. Each match, so a level
		 * changed by the offer or a table changed by CHANGE PLAYERS is named
		 * anew; a person on the host's phone is never renamed.
		 */
		const namePersonas = () => {
			const R = NeonArcade.retention;
			if (!R || game.botLevels !== true || !room.isHost() || !room.renameBot) return;
			const level = R.levelOf(options.botLevel);
			seats()
				.filter((id) => NeonArcade.isBotId(id) && !NeonArcade.isPerson(room.getMember(id)))
				.forEach((id, k) => room.renameBot(id, R.persona(level, k).toUpperCase()));
			remember();
		};

		async function start(snap) {
			if (disposed) return false;
			epoch += 1;
			// The match before stops here, before any await: a rematch waits for
			// the rules' init, and a ticker still running meanwhile
			// stepped the finished world and re-reported its result into the new
			// match (review, 2026-11-15).
			live = false;
			clearInterval(ticker);
			ticker = null;
			for (const t of bots.values()) clearTimeout(t);
			bots.clear();
			sent.clear();
			inputs = {};
			lastTurn = null;
			turnNow = [];
			const replay = snap ? [...leftSinceSnap].filter((id) => !room.getMember(id)) : [];
			if (snap) {
				const [out] = await run([{ fn: "restore", snapshot: snap.s }]);
				if (out?.err) {
					fail(new Error(out.err));
					return false;
				}
				// A result this phone already heard for that match stands, even if
				// the copy was taken a moment before it.
				const known = snap.m === match ? over : null;
				match = snap.m;
				over = snap.over ?? known;
				if (typeof snap.f === "string") opener = { id: snap.f, at: snap.fi };
				// The host's options (the bot level, the board): the next match this
				// phone starts as the new host must be set up as the host's were.
				if (snap.o && typeof snap.o === "object" && !Array.isArray(snap.o)) options = { ...options, ...snap.o };
			} else {
				// Always a local seed: there are no server-issued runs since
				// 2026-11-25 (no solo boards, docs/accounts.md "No boards").
				began(match);
				namePersonas();
				const seats = seatList();
				const seed = Math.floor(Math.random() * 2 ** 31);
				// NeonArcade.firstDraw: tests only, a fixed draw for a run's first match.
				opener = NeonArcade.nextFirst(opener, seats.map((p) => p.id), NeonArcade.firstDraw);
				const first = opener ? { first: opener.id } : {};
				// The manifest's fixed `opts`, and the host's options from the
				// pre-game page (docs/sdk-v2.md "Options"), the same every match.
				const [out] = await run([{ fn: "init", seats, opts: { ...(game.opts ?? {}), ...options }, seed, match, ...first }]);
				if (out?.err) {
					fail(new Error(out.err));
					return false;
				}
				over = null; // only now: the new match exists
			}
			leftSinceSnap = new Set();
			startedAt = Date.now() - (snap && !over && Number.isFinite(snap.ms) ? snap.ms : 0);
			if (over && timed?.m !== match && Number.isFinite(snap?.ms)) timed = { m: match, ms: snap.ms };
			live = true;
			goLive();
			// An heir taking over mid-replay keeps the card held for its frame.
			if (over) reveal(over);
			else drawCard(null);
			if (tickHz) startTicking();
			// Taking over: whoever left after the copy was taken (the old host,
			// usually) is told to the rules now.
			if (replay.length && !over) await run(replay.map((seat) => ({ fn: "leave", seat })));
			await refresh();
			return true;
		}

		function rematch() {
			if (!room.isHost()) return;
			match += 1;
			againCh.send({ m: match });
			// Whoever joined during the last match (no seat yet) is seated for this one.
			ctx.seatNewcomers?.();
			drawCard(null);
			// PLAY AGAIN kept the focus, and went with the card: the keys to
			// the game (lib/sdk-host.js focusGame says why, and when not).
			NeonArcade.focusGame?.();
			start(null).catch(fail);
		}

		function startTicking() {
			clearInterval(ticker);
			const dt = 1 / tickHz;
			let stepping = false;
			ticker = setInterval(async () => {
				// A tick still in flight (a slow phone) is not stacked behind.
				if (!live || over || disposed || stepping || paused()) return;
				stepping = true;
				try {
					ticks += 1;
					// Only seated players' inputs: a bot removed, a player gone or
					// moved to watching must not leave a ghost behind.
					const seated = new Set(seats());
					for (const k of Object.keys(inputs)) if (!seated.has(k)) delete inputs[k];
					const botSeats = [...seated].filter((id) => NeonArcade.isBotId(id));
					const e = epoch;
					const moves = botSeats.length ? await run(botSeats.map((seat) => ({ fn: "bot", seat }))) : [];
					if (e !== epoch) return;
					botSeats.forEach((seat, i) => {
						if (moves[i]?.v != null) inputs[seat] = moves[i].v;
					});
					await refresh({ views: ticks % viewEvery === 0, snap: true, before: [{ fn: "tick", inputs: { ...inputs }, dt }] });
				} catch (err) {
					fail(err);
				} finally {
					stepping = false;
				}
			}, 1000 / tickHz);
		}

		// -- the wire -------------------------------------------------------------

		act.onMessage = async (d, { peerId }) => {
			if (!room.isHost() || !d || !("a" in d)) return;
			const left = actBudget.get(peerId) ?? MAX_ACTS_PER_SECOND;
			if (left <= 0) return; // a flood must not starve everyone's rules calls
			actBudget.set(peerId, left - 1);
			try {
				const reason = await applyBy(wireIn(d.a), peerId, d.m);
				if (reason) rejCh.send({ a: d.a, reason }, { target: peerId });
			} catch (err) {
				fail(err);
				rejCh.send({ a: d.a, reason: "the host could not apply it" }, { target: peerId });
			}
		};
		input.onMessage = (d, { peerId }) => {
			if (room.isHost() && d && "i" in d && seats().includes(peerId)) inputs[peerId] = wireIn(d.i);
		};
		viewCh.onMessage = (d, { peerId }) => {
			if (peerId !== room.hostId() || room.isHost() || !d) return;
			if (d.m > match) {
				match = d.m;
				over = null;
				drawCard(null);
			}
			if (!over && d.m === match) began(match);
			// A copy from an older match is no copy: restoring it would rewind.
			if (snapshot && d.m > snapshot.m) snapshot = null;
			show(wireIn(d.v ?? null));
		};
		turnCh.onMessage = (d, { peerId }) => {
			if (peerId === room.hostId() && !room.isHost() && d) onTurn(typeof d.who === "string" ? d.who : null);
		};
		snapCh.onMessage = (d, { peerId }) => {
			if (peerId !== room.hostId() || room.isHost() || !d) return;
			snapshot = { ...d, s: wireIn(d.s) };
			leftSinceSnap = new Set();
		};
		resCh.onMessage = (d, { peerId }) => {
			if (peerId === room.hostId() && !room.isHost() && d?.r) decided(d.r, d.m, d.ms);
		};
		rejCh.onMessage = (d, { peerId }) => {
			if (peerId === room.hostId() && d) toFrame({ t: "rejected", a: d.a ?? null, reason: String(d.reason ?? "") });
		};
		againCh.onMessage = (d, { peerId }) => {
			if (peerId !== room.hostId() || !d || d.m < match) return;
			match = d.m;
			over = null;
			// Only if this phone's focus was on the card (SEE THE BOARD, DETAILS):
			// a guest elsewhere — a sheet, a field — keeps it.
			const had = !!card?.contains(document.activeElement);
			drawCard(null);
			if (had) NeonArcade.focusGame?.();
		};

		return {
			/** This phone's frame registered its rules (it said `ready`). */
			ready() {
				if (ready) return;
				ready = true;
				if (lastView !== undefined) postView();
				if (room.isHost() && !live) start(null).catch(fail);
			},
			/** This phone's player acted (`act` from its frame). */
			async act(a) {
				try {
					if (room.isHost()) {
						// A shared phone acts for the seat it holds; never from under the cover.
						if (cover) return;
						const reason = await applyBy(a, passing ? holding() : room.selfId, match);
						if (reason) toFrame({ t: "rejected", a, reason });
					} else act.send({ a: wireOut(a), m: match }, { target: room.hostId() });
				} catch (err) {
					fail(err);
				}
			},
			/** This phone's frame has finished showing view `seq` (`idle`): a held end card may show. */
			idle(seq) {
				if (disposed || !Number.isInteger(seq) || seq < 0) return;
				idleAt = Math.max(idleAt ?? 0, seq);
				if (held && idleAt >= viewSeq) drawCard(held.r);
			},
			/** This phone's player's latest input (`input`), for a ticking game. */
			input(i) {
				if (room.isHost()) inputs[room.selfId] = i;
				else input.send({ i: wireOut(i) }, { target: room.hostId() });
			},
			/** The turn-wait banner's SKIP TURN. */
			async skip(seat) {
				// The heir's banner gets its buttons as the crown arrives, a moment
				// before the takeover runs (party.js waits for the crown to
				// settle): a SKIP pressed then waits for it instead of vanishing.
				if (!live) await Promise.race([whenLive, new Promise((r) => setTimeout(r, 5000))]);
				if (!live) return;
				const e = epoch;
				// Only if it is still their turn: the banner may be a beat behind.
				const [t] = await run([{ fn: "turn" }]);
				if (e !== epoch || !Array.isArray(t?.v) || !t.v.includes(seat)) return;
				const [out] = await run([{ fn: "skip", seat }]);
				if (e !== epoch) return;
				if (out?.v === true) await refresh();
				else NeonArcade.toast?.("This game cannot skip a turn", "warn");
			},
			/** Someone joined or came back: their view, the banner, and the result if it is over. */
			peerJoined(id) {
				leftSinceSnap.delete(id);
				if (!live) return;
				sent.delete(id);
				if (over) resCh.send({ r: over, m: match, ms: timed?.m === match ? timed.ms : null }, { target: id });
				tellTurn(lastTurn, id);
				refresh().catch(fail);
			},
			/**
			 * The party record changed. Every view is sent again if it differs
			 * from nothing: a phone whose link dropped and came back without a
			 * reload fires no join, and a view sent into the outage is lost.
			 */
			roster() {
				remember(); // names for the end card, before anyone leaves
				// New colours since the view this frame last showed: the view
				// again, with them — on a guest whose record came after the
				// view, and on the host between rounds, when no refresh sends one.
				if (ready && lastView !== undefined && JSON.stringify(colorMap()) !== shownColors) postView();
				if (!live) return;
				sent.clear();
				// The result too, if the match is over: a guest whose link came back fires no join,
				// and the one it got (or missed) while away is the only one it will ever see. Its
				// `decided` ignores a repeat.
				if (over && room.isHost()) resCh.send({ r: over, m: match, ms: timed?.m === match ? timed.ms : null });
				refresh().catch(fail);
			},
			/** A member left the party for good (not a held seat): the rules' `leave`. */
			async peerLeft(id) {
				leftSinceSnap.add(id);
				if (!live || over || !seats().length) return;
				const e = epoch;
				const [out] = await run([{ fn: "leave", seat: id }]);
				if (e === epoch && out?.v === true) await refresh();
			},
			/** The crown moved here: carry on from the heir's copy, if we have one. */
			async takeOver() {
				if (live) return true;
				if (!snapshot) return false;
				return start(snapshot).catch((err) => {
					fail(err);
					return false;
				});
			},
			dispose() {
				// Taken down with its match undecided while still in the party:
				// the account layer withdraws this phone's start (lib/account.js matchEnd).
				if (begun >= 0) NeonArcade.account?.matchEnd?.(game.id, { decided: !!over, room });
				disposed = true;
				live = false;
				epoch += 1;
				clearInterval(ticker);
				clearInterval(budgetReset);
				clearInterval(clockTicker);
				clockPill.remove();
				clockBar.remove();
				for (const t of bots.values()) clearTimeout(t);
				clearTimeout(held?.timer);
				held = null;
				card?.remove();
				cover?.remove();
				cover = null;
				for (const c of [act, input, viewCh, turnCh, snapCh, resCh, rejCh, againCh]) c.onMessage = null;
			},
		};
	};
})();
