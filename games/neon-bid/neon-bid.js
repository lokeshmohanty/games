// games/neon-bid/neon-bid.js — Neon Bid, a sealed-bid gem auction, on SDK v2.
//
// The rules (what a lot costs, what a hand scores, the bot) are rules.js; this
// file is the screen and the wire. docs/neon-bid.md has the design.
//
// ## Why this is not a managed game
//
// Managed state (docs/sdk-v2.md, Layer 2) runs every rule on the host, so the
// host would hold every bid as it is placed — and the host is a player. So
// this game speaks the protocol itself (Layer 1): the host referees, but never
// sees a bid before everybody's is locked in.
//
// Every bid is **committed** (the shell's `commit`, lib/secrets.js) during a
// collecting phase: only its digest reaches the host. The bid and its nonce
// stay on the bidder's phone until the phase has closed, then go to the host
// as an opening, which the host checks (`verify`) against the commitment and
// against the bidder's credits; a bad opening counts as 0. The platform's
// commit and reveal (lib/secrets.js) — see the `unrefereed-honesty` memory in
// the multiplayer skill.
//
// Each lot's gem is drawn by the host from the gems left as its bidding
// opens, and published then (Lokesh, 2026-12-10: the future gems are masked,
// a plain square each, until they come up). For the bots' bids the host
// draws the next gem while the last one is on show (`upcoming`), and keeps
// it to itself: it is in no state sent and on no screen until its lot opens.
// With the "Hot colour" option, the hot colour is drawn at the deal and
// published at once. What is left is public; its order is nobody's.
//
// ## People on one phone
//
// "sameDevice": true (docs/sdk-v2.md "People on the host's phone"): the
// quick table may make bot seats PERSONs, people beside the host, whose
// members carry `local` (named "Player <n>" by the shell). The host's phone
// bids for each of them in turn — the one holding it first — and between
// two of them it puts up the shell's pass-the-phone cover (`arcade.cover`),
// so nobody sees another's envelope. Their bids are committed on this phone
// as a bot's are, and opened with the bots'.
//
// ## Rounds
//
// One round per lot on the shell's clock (`timer.*`, lib/rounds.js), three
// phases: `bid` collects commitments and ends the moment everyone has one in;
// `open` collects the openings, and the host ends it with `next` as soon as
// the lot is settled; `show` is the reveal on screen.

(() => {
	const R = globalThis.neonBidRules;
	const { COLOURS, LOTS } = R;

	// Seat colours are the theme's (lib/theme.css --p1…--p8, each its
	// player's pick) — and so are the gems' (--p2…--p5), so a seat may share
	// a colour with a gem. A seat is therefore marked by a ring in its colour
	// around its initial (`seatMark`), never by a filled dot that could read
	// as a gem.
	const SEAT_HEX = Array.from({ length: 8 }, (_, i) => `var(--p${i + 1})`);
	const CHIPS = [0, 5, 10, 25];
	const CLOCK = "nbRound";

	// ------------------------------------------------------------- the party

	const self = () => arcade.party?.self ?? null;
	const hostId = () => arcade.party?.host ?? null;
	const isHost = () => arcade.isHost();
	const members = () => arcade.party?.members ?? [];
	/** Everyone seated (on a team, not spectating), in join order. */
	const players = () => members().filter((m) => m.team && m.team !== "spectator").map((m) => m.id);
	// A bot is a member the host plays; its id says so (lib/net.js BOT_PREFIX).
	const isBot = (id) => typeof id === "string" && id.startsWith("bot_");
	/** A seat a person beside the host plays on the host's phone (the quick table's PERSON). */
	const isLocal = (id) => isHost() && isBot(id) && members().find((m) => m.id === id)?.local === true;

	// ------------------------------------------------------- the shell's help

	/** A commitment to `value`: publish the digest now, open value + nonce later. */
	const commit = (value) => arcade.request("commit", { value }).then((r) => ({ digest: r.digest, nonce: r.nonce, value }));
	const verify = ({ digest, nonce, value }) => arcade.request("verify", { digest, nonce, value }).then((r) => r.valid === true);
	const clock = (op, fields = {}) => arcade.send("timer.do", { name: CLOCK, op, ...fields });

	// A reload keeps the seat but not the page, and a commitment that lived
	// only here is gone with it: the bid can no longer be opened, and the audit
	// reads that as a cheat. So the sealed bid is kept in this tab's session
	// (it survives exactly a reload), by member id. A kept value proves nothing
	// by itself: `restoreBid` checks it against the digest first.
	let session = {};
	const keptKey = () => `kept.${self()}`;
	const keep = (data) => {
		const value = JSON.stringify(data);
		session[keptKey()] = value;
		arcade.send("session.set", { key: keptKey(), value });
	};
	const kept = () => {
		try {
			return JSON.parse(session[keptKey()] ?? "null");
		} catch {
			return null;
		}
	};

	// ------------------------------------------------------------- markup

	const $ = (sel) => document.querySelector(sel);
	const hud = $("#hud");
	const gemRow = $(".nb-row");
	const seatsEl = $(".nb-seats");
	const lotEl = $(".nb-lot");
	const panel = $(".nb-panel");
	const notice = $(".nb-notice");

	const el = (tag, className, text) => {
		const node = document.createElement(tag);
		if (className) node.className = className;
		if (text != null) node.textContent = text;
		return node;
	};

	const setNotice = (t) => {
		notice.textContent = t ?? "";
	};

	// The status line, `[{ key, text, className }]`: a key already on screen
	// has its text updated in place, so a screen reader is not re-read it all.
	const hudCells = new Map();
	function setHud(parts) {
		const seen = new Set();
		for (const part of parts) {
			seen.add(part.key);
			let node = hudCells.get(part.key);
			if (!node) {
				node = el("span");
				hudCells.set(part.key, node);
				hud.append(node);
			}
			if (node.textContent !== String(part.text)) node.textContent = String(part.text);
			const cls = part.className ?? "";
			if (node.className !== cls) node.className = cls;
		}
		for (const [key, node] of hudCells) {
			if (seen.has(key)) continue;
			node.remove();
			hudCells.delete(key);
		}
	}

	// -------------------------------------------------------------- state

	let phase = "waiting"; // waiting | setup | bid | open | show | over
	// The "Hot colour" option, asked before the first game only (Lokesh,
	// 2026-11-23, as Ludo): friends' first game opens on the setup (`setup`,
	// the host's to change, and broadcast); NEW GAME goes straight in with the
	// options picked for it at the end ("Next game: … · CHANGE"), and one
	// person with bots goes straight in with the options last played on this
	// phone (`opts` in the game's storage). Like the lot order it is the
	// host's draw (Math.random): a protocol game has no managed seed.
	let setup = null; // { hot } while the setup is up
	let opts = { hot: false }; // host: this game's options
	let nextOpts = null; // host: picked at the end for NEW GAME
	let lastOpts = null; // this phone's last played (storage)
	// The host's options from the pre-game page (game.json "options": price,
	// credits, tie, reveal), in `init.options`; R.rulesOf fills the defaults.
	let platformOpts = {};
	let choosingNext = false;
	const cleanOpts = (o) => ({ hot: o?.hot === true });
	const hotOf = () => game?.hot ?? null;
	let game = null; // public: { order, lot, players, results } — see newGame
	let digests = {}; // id -> digest for the lot being bid; published once collected
	let opened = {}; // host only: id -> { lot, bid, nonce } for this lot
	let over = null; // { rows, winners, match }
	let matchNo = 0; // host: games started in this run
	let reportedOver = null;
	// The shell's clock, as its last `timer` event told it: { round, phase,
	// submitted, secondsLeft, finished }. `phase` is null until the host's
	// clock has said anything.
	let tick = { round: 0, phase: null, submitted: [], secondsLeft: 0, finished: false };
	let starting = null; // host: the interval that repeats `start` until the clock answers
	// Host: the next lot's gem, drawn early for the bots' bids, published only
	// as its bidding opens (`revealLot`). Never in a state sent.
	let upcoming = null; // { lot, colour }
	// The first lot of a run waits for its first readers (Lokesh, 2026-12-10):
	// every person at the table who has the rules open (the roster's
	// `rulesOpen`, docs/sdk-v2.md) has closed them once, or READ_CAP_MS has
	// passed. Host: `readHold` is { ids, until } while it waits, and published.
	const READ_CAP_MS = 180_000;
	let readHold = null;

	/** Tell the platform how it ended — places by points, then credits. */
	function reportOver() {
		if (!over || reportedOver === over) return;
		reportedOver = over;
		const places = [];
		for (const r of over.rows) {
			const last = places.at(-1);
			if (last && last.points === r.points && last.credits === r.credits) last.ids.push(r.id);
			else places.push({ points: r.points, credits: r.credits, ids: [r.id] });
		}
		arcade.result({
			kind: "ffa",
			match: over.match ?? 1,
			ranking: places.map((p) => p.ids),
			scores: Object.fromEntries(over.rows.map((r) => [r.id, r.points])),
			// What game.json's achievements and records read (docs/platform.md):
			// each player's credits left and whether they hold a rainbow.
			seatFacts: Object.fromEntries(over.rows.map((r) => [r.id, { credits: r.credits, rainbow: !!r.rainbow }])),
			// People beside the host are bot seats to the platform: named, for this device's stats.
			...(shared() ? { names: Object.fromEntries(hereIds().filter(isLocal).map((id) => [id, nameOf(id)])) } : {}),
		});
	}
	let myCommit = null; // { lot, bid, commit }
	let committing = false;
	let botCommits = {}; // host only: botId -> { lot, bid, commit }
	let botPrep = { lot: -1, promise: Promise.resolve() };
	let botsIn = new Set(); // host only: bots whose commitment went in for this lot
	let settledLot = -1;
	let settling = false;
	let openTimer = null;
	let draft = 0;
	let disposed = false;
	let sliding = false; // a finger is on the credit slider: the panel is not rebuilt under it
	let sealedShown = -1; // the lot whose envelope has been seen sealing
	let revealHeard = -1; // the lot whose envelopes have been opened on screen (once a lot)
	let revealDone = -1; // the lot whose reveal has ended: its winner's seat shows the gem and the price paid
	let holding = false; // a chip or the envelope is under the finger: the panel is not rebuilt under it
	let popChip = false; // a chip just went in: it drops onto the envelope's pile
	// Your envelope's way to the table: where it was when sealed, and until
	// when the table keeps showing (the last to seal sends the phase on at
	// once, and the reveal waits for the envelope to land).
	let sealedFrom = null;
	let sealHold = 0;
	// The chips in your envelope, in the order they went in; their sum is `draft`.
	let inEnv = [];
	const DENOMS = [1, 5, 10, 25]; // your stacks, left to right
	const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

	const seatOf = (id) => game?.players.find((p) => p.id === id) ?? null;
	// On a phone shared by people beside the host: every seat it bids for
	// (the host's own, then theirs, in seat order), the one holding it now
	// (`actor`), and the host's own sealed bid while someone else holds it.
	const hereIds = () => {
		const ids = (game?.players ?? []).map((p) => p.id);
		return ids.some(isLocal) ? ids.filter((id) => id === self() || isLocal(id)) : [];
	};
	const shared = () => hereIds().length > 1;
	let actor = null; // null: this phone's own player
	const actorId = () => (actor && hereIds().includes(actor) ? actor : self());
	let ownCommit = null; // the host's own commitment, while the phone is in someone else's hands
	let passing = null; // the cover is up for this id
	const mySeat = () => seatOf(actorId());
	// A seat's ring is its player's colour (docs/sdk-v2.md "Seat colours"),
	// no two alike; in seat order on an older shell.
	const seatHex = (id) => {
		const ids = game?.players.map((p) => p.id) ?? [];
		const i = Math.max(0, ids.indexOf(id));
		return SEAT_HEX[(arcade.seatColors?.(ids)[i] ?? i) % SEAT_HEX.length];
	};
	// "You" means nothing on a shared phone: everyone by name there.
	const nameOf = (id) => (id === self() && !shared() ? "You" : (members().find((m) => m.id === id)?.name ?? "Player"));
	/** Whether `id` is this phone's one player ("You win", not "wins"). */
	const isYou = (id) => id === self() && !shared();
	const themeNow = () => document.documentElement.dataset.theme || "paper";
	const gemName = (colour) => COLOURS[colour].names?.[themeNow()] ?? COLOURS[colour].name;

	/** One letter per seat, two where two names share a first letter. */
	function initialOf(id) {
		const first = (who) => Array.from(nameOf(who).trim() || "?")[0].toUpperCase();
		const mine = first(id);
		const clash = (game?.players ?? []).some((p) => p.id !== id && first(p.id) === mine);
		return clash ? Array.from(nameOf(id).trim()).slice(0, 2).join("") : mine;
	}
	function seatMark(id) {
		const mark = el("span", "nb-mark", initialOf(id));
		mark.style.setProperty("--seat", seatHex(id));
		return mark;
	}
	// The lot on the table is the round clock's, never `game.lot`: a guest can
	// receive the settled state (lot already advanced) a moment before the
	// phase change, and reading `game.lot` then flashes the *next* gem.
	const lotNow = () => tick.round;
	const curLot = () => (over || !game || phase === "waiting" ? -1 : lotNow());

	// ------------------------------------------------------------ the wire

	const stateCh = arcade.channel("nbState", onState);
	const openCh = arcade.channel("nbOpen", (payload, from) => {
		if (isHost()) takeOpen(from, payload);
	});

	/**
	 * Publish the state **and redraw our own screen** — the host sends the
	 * state and never receives it, so without the redraw its own screen
	 * freezes (an unrefereed game learned this the hard way).
	 */
	function pushState() {
		if (isHost()) stateCh.send({ game, digests, over, setup, held: readHold });
		render();
	}

	// ------------------------------------------------------------- rounds

	arcade.on("timer", (m) => {
		if (m.name !== CLOCK || disposed) return;
		const info = m.info ?? {};
		if (m.ev !== "collect" && m.ev !== "bot") tick = info;
		if (m.ev === "phase") onPhase(info);
		else if (m.ev === "tick") {
			renderHud();
			renderSeats();
			renderEnvs();
			if (phase === "bid") renderPanel();
		} else if (m.ev === "bot") onBot(m.bot, info);
		else if (m.ev === "collect") {
			// Host side: the commitments are in, and now they are public.
			// Only seated players' — a late arrival's "pass" is not a bid.
			digests = Object.fromEntries(Object.entries(m.entries ?? {}).filter(([id]) => seatOf(id)));
			pushState();
		} else if (m.ev === "finish") onFinish();
	});
	arcade.send("timer.open", {
		name: CLOCK,
		rounds: LOTS,
		phases: [
			// Ends the moment everybody has committed. The deadline only
			// matters for somebody who has walked away; their bid is a pass.
			{ name: "bid", ms: 60_000, collect: true },
			// The host ends this with `next` once the lot is settled; the
			// deadline is a backstop for an opening that never arrives.
			{ name: "open", ms: 6_000 },
			// The reveal: envelopes one by one, a drum-roll beat before the
			// winner's, then the gem flies to its winner (about 3 s for eight).
			{ name: "show", ms: 3_800 },
		],
		bots: true,
	});

	function onPhase(info) {
		if (starting) {
			clearInterval(starting);
			starting = null;
		}
		phase = info.phase;
		// A reload lands here first, on whatever phase is running.
		if (info.phase !== "bid") restoreBid(info);
		if (info.phase === "bid") beginBid(info);
		else if (info.phase === "open") beginOpen(info);
		else if (info.phase === "show" && isHost() && settledLot < info.round) settle();
		render();
	}

	function onFinish() {
		if (!isHost() || !game) return;
		over = { ...R.standings(game.players, hotOf()), match: matchNo };
		phase = "over";
		pushState();
		reportOver();
	}

	/**
	 * Host side: a collecting phase opened and a bot owes its commitment. It
	 * must exist already — bots' bids for the next lot are committed while
	 * the previous one is on show; if it does not yet, `beginBid` sends it
	 * the moment it does.
	 */
	function onBot(botId, info) {
		if (!isHost() || isLocal(botId)) return; // a person beside the host bids for it
		// A bot added after the deal has no seat; it passes, or the phase
		// would wait out its deadline for it every lot.
		if (!seatOf(botId)) return clock("submitFor", { bot: botId, value: "pass" });
		const held = botCommits[botId];
		if (held && held.lot === info.round && !botsIn.has(botId)) {
			botsIn.add(botId);
			sealForBot(botId, held, info.round);
		}
	}

	/**
	 * Host: a bot's sealed bid goes in. Under "the earlier bidder wins" a bot
	 * that sealed the instant bidding opened would win every tie, so it takes
	 * 1–6 s, as a person might.
	 */
	function sealForBot(id, held, round) {
		const send = () => !disposed && phase === "bid" && lotNow() === round && clock("submitFor", { bot: id, value: held.commit.digest });
		if (game?.rules?.tie === "earlier") setTimeout(send, 1000 + Math.random() * 5000);
		else send();
	}

	/**
	 * Host only. Start lot 1. `timer.open` loads the clock in the shell, and a
	 * `timer.do` that arrives before it has loaded is dropped, so `start` is
	 * said again until the first phase comes back (it does nothing to a
	 * running clock).
	 */
	function startClock() {
		clearInterval(starting);
		clock("start");
		starting = setInterval(() => (disposed || !isHost() ? clearInterval(starting) : clock("start")), 500);
	}

	// ---------------------------------------------------------------- bid

	function beginBid(info) {
		myCommit = null;
		ownCommit = null;
		committing = false;
		opened = {};
		digests = {};
		botsIn = new Set();
		const me = mySeat();
		if (me && draft > me.credits) setDraft(me.credits);
		else if (inEnv.reduce((a, b) => a + b, 0) !== draft) inEnv = makeChange(draft);
		setNotice("");
		restoreBid(info);
		// Somebody who arrived after the deal has no seat but is still seated
		// in the party, so the phase waits for them: answer for them.
		if (!me && players().includes(self())) clock("submit", { value: "pass" });
		if (!isHost()) return;
		revealLot(info.round);
		// A backstop for `onBot`: if a bot's commitment was not ready when the
		// phase opened, submit it the moment it is.
		prepareBots(info.round).then(() => {
			if (disposed || phase !== "bid" || lotNow() !== info.round) return;
			for (const [id, held] of Object.entries(botCommits)) {
				if (held.lot !== info.round || botsIn.has(id)) continue;
				botsIn.add(id);
				sealForBot(id, held, info.round);
			}
		});
	}

	/**
	 * After a reload, take back the bid sealed for this lot before it. Valid
	 * while bidding if the host already counts us in, and after that only if
	 * the published digest is its own. Without it the bid is never opened,
	 * which the audit treats as a pass at best.
	 */
	function restoreBid(info) {
		if (myCommit || isHost()) return;
		const held = kept();
		if (!held || held.lot !== info.round) return;
		const mine = digests[self()];
		const ok = mine
			? mine === held.commit.digest
			: info.phase === "bid" && info.submitted?.includes(self());
		if (ok) myCommit = held;
	}

	/** Host: lot `lot`'s gem — drawn already, or the one drawn early, or drawn now — kept off the wire. */
	function gemFor(lot) {
		if (game.order[lot] != null) return game.order[lot];
		if (upcoming?.lot !== lot) upcoming = { lot, colour: R.drawColour(game.order) };
		return upcoming.colour;
	}
	/** Host: lot `lot`'s bidding opened — its gem goes on the table, for everyone. */
	function revealLot(lot) {
		if (!game || lot !== game.order.length || lot >= LOTS) return;
		game.order.push(gemFor(lot));
		upcoming = null;
		pushState();
	}

	/** Host side. Decide and commit every bot's bid for `lot`, once. */
	function prepareBots(lot) {
		if (!isHost() || !game) return Promise.resolve();
		if (botPrep.lot === lot) return botPrep.promise;
		// Decided from the state as it stands before the lot opens, all at
		// once, so no bot's bid can depend on another's. The lot's gem may be
		// the one drawn early, which only this copy holds.
		const view = { ...game, order: lot < game.order.length ? game.order : [...game.order, gemFor(lot)] };
		const bids = game.players
			.filter((p) => isBot(p.id) && !isLocal(p.id))
			.map((p) => [p.id, R.botBid(view, p.id)]);
		const promise = (async () => {
			for (const [id, bid] of bids) {
				const c = await commit(bid);
				if (disposed) return;
				botCommits[id] = { lot, bid, commit: c };
			}
		})().catch((err) => setNotice(err.message));
		botPrep = { lot, promise };
		return promise;
	}

	async function placeBid() {
		const me = mySeat();
		if (phase !== "bid" || !me || myCommit || committing) return;
		const bid = Math.max(0, Math.min(draft, me.credits));
		const lot = lotNow();
		sealedFrom = panel.querySelector(".nb-env")?.getBoundingClientRect() ?? null;
		committing = true;
		render();
		const c = await commit(bid).catch((err) => (setNotice(err.message), null));
		committing = false;
		if (disposed) return;
		if (!c || phase !== "bid" || lotNow() !== lot) {
			render();
			return;
		}
		myCommit = { lot, bid, commit: c };
		sealHold = reduced() ? 0 : performance.now() + 900;
		setTimeout(render, reduced() ? 0 : 920);
		const who = actorId();
		if (who === self()) {
			keep(myCommit);
			clock("submit", { value: c.digest });
		} else {
			// A person beside the host: committed here as a bot's bid is, and
			// opened with the bots' (beginOpen).
			botCommits[who] = myCommit;
			botsIn.add(who);
			clock("submitFor", { bot: who, value: c.digest });
		}
		render();
		passOn();
	}

	/** Whether `id`, bidding on this phone, has sealed a bid for the lot under way. */
	function hasBid(id) {
		const lot = lotNow();
		if (id === actorId()) return myCommit?.lot === lot;
		if (id === self()) return ownCommit?.lot === lot;
		return botCommits[id]?.lot === lot;
	}

	/**
	 * A shared phone: the next one here still to bid gets it, behind the
	 * shell's pass-the-phone cover, so they see neither the last envelope
	 * nor theirs before they hold it. Their own panel then starts empty.
	 */
	function passOn() {
		if (!shared() || phase !== "bid" || passing) return;
		const next = hereIds().find((id) => !hasBid(id));
		if (!next || next === actorId()) return;
		passing = next;
		const ids = game.players.map((p) => p.id);
		const color = arcade.seatColors?.(ids)[ids.indexOf(next)];
		const take = () => {
			passing = null;
			if (disposed) return;
			if (actorId() === self()) ownCommit = myCommit;
			actor = next;
			myCommit = next === self() ? ownCommit : botCommits[next]?.lot === lotNow() ? botCommits[next] : null;
			draft = 0;
			inEnv = [];
			sealedFrom = null;
			sealHold = 0;
			panelKey = "";
			render();
			passOn(); // the lot moved on while the cover was up: whoever is still to bid
		};
		if (!arcade.cover) return take(); // an older shell: no cover to put up
		arcade.cover(nameOf(next), Number.isInteger(color) ? { color } : {}).then(take, take);
	}

	// --------------------------------------------------------------- open

	function beginOpen(info) {
		if (isHost()) {
			// An opening that never comes is that player's loss, not the table's.
			// Armed *before* the openings below: when only the host and bots are
			// bidding they all open right here and settle the lot, and a timer
			// armed after that fired into the next lot's bidding and settled it
			// as everybody passing (fixed 2026-11-14). It is also tied to this
			// lot, so it can never settle another.
			clearTimeout(openTimer);
			openTimer = setTimeout(() => settle(info.round), 4_000);
		}
		// The host's own bid, whoever holds the phone (a person beside the
		// host's is among the bots', below).
		const mine = actorId() === self() ? myCommit : ownCommit;
		if (mine && mine.lot === info.round) {
			const payload = { lot: info.round, bid: mine.commit.value, nonce: mine.commit.nonce };
			if (isHost()) takeOpen(self(), payload);
			else openCh.send(payload, hostId());
		}
		if (!isHost()) return;
		for (const [id, held] of Object.entries(botCommits)) {
			if (held.lot === info.round) takeOpen(id, { lot: info.round, bid: held.commit.value, nonce: held.commit.nonce });
		}
	}

	/** Host side. One player's opened bid. */
	function takeOpen(id, payload) {
		if (!isHost() || phase !== "open" || payload?.lot !== lotNow()) return;
		opened[id] = payload;
		if (Object.keys(digests).every((d) => opened[d])) settle();
	}

	/**
	 * Host side. Audit every opening, then settle the lot. Only ever the lot
	 * the round clock is on, and only once its bids are opening or open: the
	 * clock is what everybody's screen shows, and settling `game.lot` while
	 * the clock is still collecting bids for it throws that lot away.
	 */
	async function settle(expected = lotNow()) {
		if (!isHost() || !game || settling) return;
		const lot = game.lot;
		if (settledLot >= lot || lot >= LOTS) return;
		if (lot !== expected || lot !== lotNow() || (phase !== "open" && phase !== "show")) return;
		settling = true;
		clearTimeout(openTimer);
		// Snapshot everything the audit is judged against before the first
		// await — see `auditBid`.
		const snap = game.players.map((p) => ({
			id: p.id,
			credits: p.credits,
			digest: digests[p.id],
			opened: opened[p.id],
		}));
		const audits = await Promise.all(snap.map((s) => R.auditBid(s, verify)));
		if (disposed) return;
		const bids = {};
		const problems = {};
		snap.forEach((s, i) => {
			bids[s.id] = audits[i].bid;
			if (audits[i].problem) problems[s.id] = audits[i].problem;
		});
		// The seal order: the clock's commitments, in the order they came.
		const result = R.applyLot(game, bids, Object.keys(digests));
		result.problems = problems;
		settledLot = lot;
		settling = false;
		pushState();
		if (game.lot < LOTS) prepareBots(game.lot);
		if (phase === "open") clock("next");
	}

	// ---------------------------------------------------------- messages

	function onState(msg, from) {
		if (isHost() || from !== hostId()) return;
		game = msg.game;
		setup = msg.setup ?? null;
		readHold = msg.held ?? null;
		if (setup) phase = "setup";
		else if (phase === "setup") phase = "waiting";
		digests = msg.digests ?? {};
		over = msg.over ?? null;
		if (over) {
			phase = "over";
			if (reportedOver?.match !== over.match) reportOver();
		}
		// The digests can land after the phase did (see restoreBid): open now.
		if (!myCommit && phase === "open") {
			restoreBid(tick);
			if (myCommit) beginOpen(tick);
		}
		render();
	}

	// -------------------------------------------------------------- render

	// ------------------------------------------------------------- the gems
	//
	// Lokesh, 2026-12-07 ("more realistic, visually appealing gems"): each
	// colour is a cut of its own, so a gem reads by its shape as well as its
	// colour — Cyan/Blue a round brilliant, Magenta a kite, Lime an emerald
	// cut, Amber a trillion. Drawn in SVG from the gem's own theme token:
	// facets lit from the top left (lighter and darker mixes of it), a table,
	// a highlight streak and a glint.
	const CUTS = ["round", "kite", "emerald", "trillion"];
	const NS = "http://www.w3.org/2000/svg";
	const pts = (a) => a.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
	/** `n` points round (cx, cy) at radii (rx, ry), turned `off` of a step from the top. */
	const ring = (n, rx, ry, off = 0, cx = 50, cy = 60) =>
		Array.from({ length: n }, (_, k) => {
			const a = ((k + off) / n) * Math.PI * 2 - Math.PI / 2;
			return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)];
		});
	/** How bright a facet facing `a` (radians from straight up, clockwise) is: lit from the top left. */
	const shade = (a) => {
		const lit = Math.cos(a + Math.PI / 4);
		return lit > 0.55 ? "l1" : lit > 0.1 ? "l2" : lit > -0.45 ? "b" : lit > -0.8 ? "d1" : "d2";
	};
	/** The facets between an outline and its table (the same number of corners each). */
	function crown(out, tab) {
		return out.map((p, k) => {
			const q = out[(k + 1) % out.length];
			const mx = (p[0] + q[0]) / 2 - 50;
			const my = (p[1] + q[1]) / 2 - 60;
			return [shade(Math.atan2(mx, -my)), [p, q, tab[(k + 1) % tab.length], tab[k]]];
		});
	}
	const GEM_SHAPES = {
		round() {
			const out = ring(8, 47, 52, 0.5);
			const tab = ring(8, 24, 26, 0.5);
			const facets = crown(out, tab);
			// Star facets from the table's corners, for the sparkle of a brilliant.
			ring(8, 37, 41, 0).forEach((s, k) => facets.push([k % 2 ? "l2" : "d1", [tab[(k + 7) % 8], s, tab[k]]]));
			return { out, tab, facets };
		},
		kite() {
			const out = [[50, 3], [97, 44], [50, 117], [3, 44]];
			const tab = [[50, 22], [70, 44], [50, 84], [30, 44]];
			return { out, tab, facets: crown(out, tab) };
		},
		emerald() {
			const out = [[24, 4], [76, 4], [96, 22], [96, 98], [76, 116], [24, 116], [4, 98], [4, 22]];
			const tab = [[34, 26], [66, 26], [74, 34], [74, 86], [66, 94], [34, 94], [26, 86], [26, 34]];
			return { out, tab, facets: crown(out, tab) };
		},
		trillion() {
			const out = [[50, 5], [97, 108], [3, 108]];
			const tab = [[50, 42], [72, 92], [28, 92]];
			return { out, tab, facets: crown(out, tab) };
		},
	};
	const gemSvgs = {};
	/** The SVG inside colour `c`'s gem (made once). */
	function gemSvg(c) {
		if (gemSvgs[c]) return gemSvgs[c];
		const { out, tab, facets } = GEM_SHAPES[CUTS[c]]();
		const polys = facets.map(([cls, p]) => `<polygon class="${cls}" points="${pts(p)}"/>`).join("");
		// The streak: a sliver of light across the table's upper left.
		const [a, b] = [tab[0], tab[tab.length - 1]];
		const streak = [a, [(a[0] + b[0]) / 2 + 3, (a[1] + b[1]) / 2 + 2], [(a[0] * 2 + b[0]) / 3 + 6, (a[1] * 2 + b[1]) / 3 + 10]];
		gemSvgs[c] = `<polygon class="b" points="${pts(out)}"/>${polys}<polygon class="tb" points="${pts(tab)}"/>`
			+ `<polygon class="sheen" points="${pts(streak)}"/><polygon class="edge" points="${pts(out)}"/>`
			+ `<path class="glint" d="M33 30l2.5-8 2.5 8 8 2.5-8 2.5-2.5 8-2.5-8-8-2.5z"/>`;
		return gemSvgs[c];
	}
	function gem(colour, className = "") {
		const glow = el("div", "nb-glow " + className);
		glow.style.setProperty("--gem", COLOURS[colour].hex);
		const svg = document.createElementNS(NS, "svg");
		svg.setAttribute("viewBox", "0 0 100 120");
		svg.setAttribute("class", "nb-gem");
		svg.setAttribute("aria-hidden", "true");
		svg.dataset.cut = CUTS[colour];
		svg.innerHTML = gemSvg(colour);
		glow.append(svg);
		return glow;
	}
	/** A gem's small sign: its colour, in its cut's outline. */
	function tinyGem(c) {
		const t = el("span", "nb-tiny");
		t.style.setProperty("--gem", COLOURS[c].hex);
		t.dataset.cut = CUTS[c];
		return t;
	}

	function renderRow() {
		if (!game) {
			gemRow.replaceChildren();
			return;
		}
		const current = curLot();
		gemRow.replaceChildren(
			...Array.from({ length: LOTS }, (_, i) => {
				const colour = game.order[i];
				// A lot not yet up: a plain square, no colour, no shape, no hot mark.
				if (colour == null) {
					const slot = el("div", "nb-slot future");
					const mask = el("span", "nb-mask");
					mask.setAttribute("aria-hidden", "true");
					slot.append(mask, el("span", "nb-mark none"));
					slot.setAttribute("aria-label", `Lot ${i + 1}: not drawn yet`);
					return slot;
				}
				const result = game.results[i];
				const slot = el("div", "nb-slot");
				if (colour === hotOf()) slot.classList.add("hot");
				if (i === current) slot.classList.add("now");
				if (result && i !== current) slot.classList.add(result.kind === "won" ? "won" : "lost");
				// The lot on show keeps its winner to itself until its reveal has ended.
				const told = result?.kind === "won" && (i !== current || revealDone === i);
				const mark = told ? seatMark(result.winner) : el("span", "nb-mark none");
				mark.setAttribute("aria-hidden", "true");
				slot.append(gem(colour), mark);
				slot.setAttribute("aria-label", `${gemName(colour)}${colour === hotOf() ? " (hot)" : ""}${result && (i !== current || revealDone === i) ? (result.kind === "won" ? `, won by ${nameOf(result.winner)}` : ", lost") : ""}`);
				return slot;
			}),
		);
	}

	function renderSeats() {
		// At the end the table says all the seats did (hands, credits,
		// points): the seats give it their room, so NEW GAME and the next
		// game's choices stay on a 354x696 phone with eight players.
		if (!game || over) {
			seatsEl.replaceChildren();
			return;
		}
		const ready = phase === "bid" ? (tick.submitted ?? []) : [];
		seatsEl.replaceChildren(
			...game.players.map((p0) => {
				const p = shownSeat(p0);
				const box = el("div", "nb-seat" + (p.id === actorId() ? " me" : ""));
				box.dataset.id = p.id;
				const sw = seatMark(p.id);
				const who = el("span", "who", nameOf(p.id));
				if (ready.includes(p.id)) who.append(el("span", "ready", " ✓"));
				const cr = el("span", "cr", `${paying?.id === p.id ? paying.now : p.credits} cr`);
				const gems = el("span", "gems");
				p.hand.forEach((n, c) => {
					const g = el("i");
					g.dataset.colour = String(c);
					g.append(tinyGem(c), document.createTextNode(String(n)));
					gems.append(g);
				});
				gems.append(el("span", null, `${R.score(p.hand, hotOf())} pts`));
				box.append(sw, who, cr, gems);
				return box;
			}),
		);
	}

	// The lot is redrawn only when what it shows changes: its gem turns
	// slowly on the pedestal, and a redraw would jerk it back.
	let lotKey = "";
	function renderLot() {
		const i = curLot();
		const me = mySeat();
		const key = JSON.stringify([!!game && !over, i, phase === "bid", game?.order?.[i], hotOf(), themeNow(), me?.hand, game?.players.length]);
		if (key === lotKey) return;
		lotKey = key;
		lotEl.replaceChildren();
		if (!game || over) return;
		if (i < 0 || i >= LOTS) return;
		const colour = game.order[i];
		if (colour == null) return void (lotKey = ""); // drawn a moment from now
		// The gem on a lit pedestal, turning slowly (not under reduced motion).
		const big = el("div", "nb-big");
		big.style.setProperty("--gem", COLOURS[colour].hex);
		const turn = el("div", "nb-turn");
		turn.append(gem(colour));
		big.append(turn, el("span", "nb-base"));
		const txt = el("div", "txt");
		// The hot colour in words on the lot's own line, not a line of its own:
		// at 354x696 with eight seats the bid buttons have no height to spare.
		const hot = colour === hotOf() ? ` · HOT +${R.HOT_BONUS}` : "";
		txt.append(el("span", "lotno", `LOT ${i + 1} OF ${LOTS}${hot}`), el("span", "name", gemName(colour)));
		if (me && phase === "bid") {
			const w = R.worth(me.hand, colour, hotOf());
			const line = el("div", "nb-worth", `+${w.points} point${w.points === 1 ? "" : "s"} to you`);
			line.append(el("small", null, w.reasons.join(" · ")));
			txt.append(line);
		}
		lotEl.append(big, txt);
	}

	// ------------------------------------------------------- sound and touch
	//
	// Lokesh, 2026-12-06 ("make all interactions feel real", docs/feel-real.md
	// §3): credits clink as they slide in (higher as the pile grows), and each
	// envelope tears open at the reveal. 2026-12-07: an envelope or a gem
	// whooshes across the table, and a drum roll comes before the winner's. Made here, no files; only while the
	// player's sound is on (arcade.settings), and a buzz through
	// arcade.haptic, which says nothing while vibration is off.
	let audio = null;
	let lastClink = 0;
	function wake() {
		if (arcade.settings?.sound === false) return null;
		try {
			audio ??= new AudioContext();
			if (audio.state === "suspended") audio.resume();
			return audio.state === "running" ? audio : null;
		} catch {
			return null;
		}
	}
	/** A credit going in: a short metallic tick, its pitch the share of your credits bid. */
	function clink(n, of) {
		const now = performance.now();
		if (now - lastClink < 45) return;
		lastClink = now;
		arcade.haptic?.(4);
		const a = wake();
		if (!a) return;
		const t = a.currentTime;
		const f = (900 + 900 * (of ? n / of : 0)) * (0.96 + Math.random() * 0.08);
		const o = a.createOscillator();
		o.type = "triangle";
		o.frequency.setValueAtTime(f, t);
		const g = a.createGain();
		g.gain.setValueAtTime(0.0001, t);
		g.gain.exponentialRampToValueAtTime(0.12, t + 0.004);
		g.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
		o.connect(g).connect(a.destination);
		o.start(t);
		o.stop(t + 0.08);
	}
	/** Paper tearing: a short burst of filtered noise, a little different each time. */
	function rip() {
		const a = wake();
		if (!a) return;
		const len = Math.ceil(a.sampleRate * (0.08 + Math.random() * 0.05));
		const buf = a.createBuffer(1, len, a.sampleRate);
		const d = buf.getChannelData(0);
		for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) * (0.6 + 0.4 * Math.sin(i / (30 + Math.random() * 20)));
		const src = a.createBufferSource();
		src.buffer = buf;
		const hp = a.createBiquadFilter();
		hp.type = "highpass";
		hp.frequency.value = 1800 + Math.random() * 1200;
		const g = a.createGain();
		g.gain.value = 0.25;
		src.connect(hp).connect(g).connect(a.destination);
		src.start();
	}
	/** Noise through a filter, its gain shaped by `amp(share, seconds)`: the table's sounds. */
	function noise(ms, type, freq, amp, gain = 0.25) {
		const a = wake();
		if (!a) return;
		const len = Math.ceil((a.sampleRate * ms) / 1000);
		const buf = a.createBuffer(1, len, a.sampleRate);
		const d = buf.getChannelData(0);
		for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * amp(i / len, i / a.sampleRate);
		const src = a.createBufferSource();
		src.buffer = buf;
		const f = a.createBiquadFilter();
		f.type = type;
		f.frequency.value = freq;
		const g = a.createGain();
		g.gain.value = gain;
		src.connect(f).connect(g).connect(a.destination);
		src.start();
	}
	/** An envelope, or a gem, sliding across the table. */
	const whoosh = () => noise(220, "bandpass", 900 + Math.random() * 500, (k) => Math.sin(Math.PI * k) * 0.7, 0.18);
	/** A drum roll for `ms`: quick soft beats, louder as it goes. */
	function drumroll(ms) {
		const rate = 22 + Math.random() * 4;
		noise(ms, "lowpass", 260, (k, t) => ((t * rate) % 1 < 0.35 ? 0.35 + 0.65 * k : 0.05), 0.5);
		arcade.haptic?.([8, 40, 8, 40, 8, 40, 12]);
	}

	function stillToBid() {
		const ready = tick.submitted ?? [];
		const present = players();
		return (game?.players ?? []).filter((p) => present.includes(p.id) && !ready.includes(p.id)).length;
	}

	// ------------------------------------------------------------ the chips
	//
	// Lokesh, 2026-12-07 ("make the bid feel more real and interactive"): your
	// credits are stacks of chips (1, 5, 10, 25) in your colour. Drag one up
	// into the envelope, or tap its stack; pull one back down out of the
	// envelope. The envelope's count is the chips in it. The slider, −/+ and
	// the quick chips (0, 5, 10, 25) set the same pile: they lay it in the
	// fewest chips.

	/** The fewest chips that make `n`, largest first. */
	function makeChange(n) {
		const out = [];
		for (const v of [25, 10, 5, 1]) while (n >= v) (out.push(v), (n -= v));
		return out;
	}
	/** Set the bid to `n` (the slider, −/+, a quick chip): the envelope holds its chips. */
	function setDraft(n) {
		const me = mySeat();
		draft = Math.max(0, Math.min(me ? me.credits : n, n));
		inEnv = makeChange(draft);
	}
	const canBid = () => !!mySeat() && phase === "bid" && !myCommit && !committing;
	/** One chip of `v` into the envelope. */
	function addChip(v) {
		const me = mySeat();
		if (!canBid() || draft + v > me.credits) return false;
		inEnv.push(v);
		draft += v;
		popChip = true;
		clink(draft, me.credits);
		arcade.haptic?.(8);
		render();
		return true;
	}
	/** The top chip back out of the envelope, onto its stack. */
	function takeChip() {
		if (!canBid() || !inEnv.length) return 0;
		const v = inEnv.pop();
		draft -= v;
		clink(0, 1);
		arcade.haptic?.(4);
		render();
		return v;
	}
	/** A chip: your colour round its edge, its value in the middle (none on a small one). */
	function chipEl(v, className = "", label = true) {
		const c = el("span", `nb-chip${className ? ` ${className}` : ""}`, label ? String(v) : null);
		c.dataset.v = String(v);
		c.style.setProperty("--seat", seatHex(actorId()));
		return c;
	}

	function renderBidPanel() {
		const me = mySeat();
		if (!me) {
			panel.append(el("div", "nb-wallet", "Watching — bids open together when everyone is in."));
			return;
		}
		const lotsLeft = LOTS - game.lot;
		const locked = !!myCommit || committing;
		const step = el("div", "nb-step");
		const stepBtn = (label, delta, aria) => {
			const b = el("button", null, label);
			b.type = "button";
			b.setAttribute("aria-label", aria);
			b.disabled = locked || draft + delta < 0 || draft + delta > me.credits;
			b.addEventListener("click", () => {
				setDraft(draft + delta);
				clink(draft, me.credits);
				render();
			});
			return b;
		};
		// Your envelope: the bid written on it, the chips in it piled at its
		// foot. Sealing folds the flap; then it goes to the table (drag or
		// flick it up, or BID does both).
		const shown = locked && myCommit ? myCommit.bid : draft;
		const env = el("div", "nb-env");
		env.setAttribute("aria-hidden", "true");
		if (myCommit) {
			env.classList.add("sealed", "away");
			if (sealedShown !== myCommit.lot) {
				sealedShown = myCommit.lot;
				env.classList.add("just");
			}
		} else if (!locked) env.classList.add("live");
		const out = el("output", null, String(shown));
		out.setAttribute("aria-label", "your bid");
		const pile = el("span", "nb-pile");
		// The chips in it, by value: a column each, up to six high.
		const chips = myCommit ? makeChange(myCommit.bid) : inEnv;
		for (const v of [25, 10, 5, 1]) {
			const n = chips.filter((x) => x === v).length;
			if (!n) continue;
			const col = el("span", "col");
			for (let k = 0; k < Math.min(6, n); k++) col.append(chipEl(v, "mini", false));
			pile.append(col);
		}
		env.append(pile, el("span", "nb-flap"), out);
		if (popChip && !reduced()) {
			const last = [...pile.querySelectorAll(`.nb-chip[data-v="${inEnv.at(-1)}"]`)].at(-1);
			last?.animate([{ transform: "translateY(-18px) scale(1.3)", opacity: 0.4 }, { transform: "none", opacity: 1 }], { duration: 220, easing: "cubic-bezier(0.3, 1.4, 0.5, 1)" });
		}
		popChip = false;
		step.append(stepBtn("−", -1, "bid one less"), env, stepBtn("+", 1, "bid one more"));

		// Your stacks, what is not in the envelope; a tap puts one in.
		const rest = me.credits - draft;
		const bank = el("div", "nb-bank");
		const stacks = el("div", "nb-stacks");
		for (const v of DENOMS) {
			const n = locked ? 0 : Math.floor(rest / v);
			const b = el("button", "nb-stack");
			b.type = "button";
			b.dataset.v = String(v);
			b.disabled = n === 0;
			b.setAttribute("aria-label", `put a ${v} chip in your envelope`);
			for (let k = Math.min(4, Math.max(1, n)) - 1; k >= 0; k--) {
				const c = chipEl(v, k ? "under" : "");
				c.style.setProperty("--k", String(k));
				if (k) c.setAttribute("aria-hidden", "true");
				b.append(c);
			}
			b.addEventListener("click", () => addChip(v));
			stacks.append(b);
		}
		const wallet = el("div", "nb-wallet");
		wallet.append(el("b", null, String(me.credits)), " credits", el("br"), `~${Math.floor(me.credits / Math.max(1, lotsLeft))} a lot`);
		bank.append(stacks, wallet);

		// The slider, the other way to pile credits in.
		const slide = el("input", "nb-slide");
		slide.type = "range";
		slide.min = "0";
		slide.max = String(me.credits);
		slide.step = "1";
		slide.value = String(shown);
		slide.disabled = locked || me.credits === 0;
		slide.setAttribute("aria-label", "slide credits into your envelope");
		slide.style.setProperty("--fill", String(me.credits ? shown / me.credits : 0));
		const live = () => {
			// A ruler already taken off the panel says nothing: Firefox, its
			// touch still down when a rebuild removed it, cancels that drag
			// and puts the old value back with an `input` — which set the bid
			// back to what it was before the slide (2026-12-11, test-inputs).
			if (!slide.isConnected) return;
			// In place, so the slider under the finger is not rebuilt.
			setDraft(Number(slide.value) || 0);
			const f = String(me.credits ? draft / me.credits : 0);
			out.textContent = String(draft);
			slide.style.setProperty("--fill", f);
			for (const c of panel.querySelectorAll(".nb-chips button")) c.classList.toggle("sel", c.textContent === String(draft));
			const [minus, plus] = step.querySelectorAll("button");
			minus.disabled = draft <= 0;
			plus.disabled = draft >= me.credits;
			const go = panel.querySelector(".nb-go");
			if (go && !myCommit && !committing) go.textContent = draft === 0 ? "PASS" : `BID ${draft}`;
			clink(draft, me.credits);
		};
		slide.addEventListener("pointerdown", () => {
			sliding = true;
			wake();
		});
		// Rebuilt once the gesture is over, not inside its pointerup: the
		// browser finishes a range's drag after that (Firefox on the
		// touchend), and a ruler removed before then has its drag cancelled.
		const letGo = () => {
			if (!sliding) return;
			sliding = false;
			setTimeout(render, 0);
		};
		slide.addEventListener("input", live);
		slide.addEventListener("pointerup", letGo);
		slide.addEventListener("pointercancel", letGo);
		slide.addEventListener("change", () => ((sliding = false), render()));

		const quick = el("div", "nb-chips");
		for (const v of CHIPS) {
			const b = el("button", draft === v ? "sel" : "", String(v));
			b.type = "button";
			b.setAttribute("aria-label", v === 0 ? "pass" : `bid ${v}`);
			b.disabled = locked || v > me.credits;
			b.addEventListener("click", () => {
				setDraft(v);
				clink(draft, me.credits);
				render();
			});
			quick.append(b);
		}

		const go = el("button", "neon-btn nb-go");
		go.type = "button";
		if (myCommit) {
			const n = stillToBid();
			go.textContent = n ? `WAITING FOR ${n} MORE…` : "OPENING…";
			go.disabled = true;
		} else if (committing) {
			go.textContent = "SEALING…";
			go.disabled = true;
		} else {
			go.textContent = draft === 0 ? "PASS" : `BID ${draft}`;
			go.addEventListener("click", () => placeBid());
		}
		// The chips and BID: one column, or one row on a short phone (neon-bid.css).
		const act = el("div", "nb-act");
		act.append(quick, go);
		panel.append(step, bank, slide, act);
	}

	// ------------------------------------------------- picking things up
	//
	// A press on a stack that moves picks a chip up (a press that does not is
	// a tap: one chip in). A press on the envelope that moves up lifts the
	// envelope (let go high, or flick it, and it is sealed and sent); one that
	// moves down or sideways takes its top chip out. The panel is not rebuilt
	// while something is held.
	let held = null;
	let swallow = false;
	const MOVE = 7;
	const near = (r, x, y, pad) => x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad;
	/** A copy of a chip under the finger. */
	function ghostChip(v, x, y) {
		const g = chipEl(v, "nb-ghost");
		g.style.transform = `translate(${x - 22}px, ${y - 22}px) scale(1.1)`;
		document.body.append(g);
		return g;
	}
	/** The ghost to `rect`'s middle, then gone (at once under reduced motion). */
	function settleGhost(g, rect, done) {
		if (!rect || reduced()) {
			g.remove();
			return done?.();
		}
		const to = `translate(${rect.left + rect.width / 2 - 22}px, ${rect.top + rect.height / 2 - 22}px) scale(0.5)`;
		const a = g.animate([{ transform: g.style.transform }, { transform: to, opacity: 0.6 }], { duration: 180, easing: "ease-in", fill: "forwards" });
		a.onfinish = () => {
			g.remove();
			done?.();
		};
	}
	panel.addEventListener("pointerdown", (e) => {
		if (held || e.button > 0 || !canBid()) return;
		const stack = e.target.closest?.(".nb-stack");
		const env = e.target.closest?.(".nb-env.live");
		if (stack && !stack.disabled) held = { kind: "chip", v: Number(stack.dataset.v), src: stack };
		else if (env) held = { kind: "env?", src: env };
		if (!held) return;
		Object.assign(held, { x0: e.clientX, y0: e.clientY, pid: e.pointerId, live: false, vy: 0, lastY: e.clientY, lastT: e.timeStamp });
		wake();
	});
	addEventListener("pointermove", (e) => {
		const h = held;
		if (!h || e.pointerId !== h.pid) return;
		const dx = e.clientX - h.x0;
		const dy = e.clientY - h.y0;
		const dt = Math.max(1, e.timeStamp - h.lastT);
		h.vy = h.vy * 0.5 + ((e.clientY - h.lastY) / dt) * 0.5;
		h.lastY = e.clientY;
		h.lastT = e.timeStamp;
		if (!h.live) {
			if (Math.hypot(dx, dy) < MOVE) return;
			if (h.kind === "env?") {
				if (dy < 0 && -dy >= Math.abs(dx)) h.kind = "env";
				else if (inEnv.length) {
					h.kind = "out";
					h.v = inEnv.at(-1);
					// Its place in the envelope empties while it is held.
					const col = h.src.querySelector(`.nb-chip[data-v="${h.v}"]`)?.parentElement;
					col?.lastElementChild?.classList.add("gone");
				} else return void (held = null);
			}
			h.live = true;
			holding = true;
			try {
				h.src.setPointerCapture(e.pointerId);
			} catch {}
			if (h.kind === "env") h.src.classList.add("lifted");
			else {
				h.ghost = ghostChip(h.v, e.clientX, e.clientY);
				if (h.kind === "chip") arcade.haptic?.(4);
			}
		}
		if (h.kind === "env") {
			const up = Math.min(0, dy);
			h.src.style.transform = `translate(${dx * 0.25}px, ${up}px) rotate(${(dx * 0.04).toFixed(2)}deg)`;
			return;
		}
		const tilt = Math.max(-12, Math.min(12, dx * 0.1));
		h.ghost.style.transform = `translate(${e.clientX - 22}px, ${e.clientY - 22}px) rotate(${tilt}deg) scale(1.1)`;
		const env = panel.querySelector(".nb-env");
		const over = h.kind === "chip" && env && near(env.getBoundingClientRect(), e.clientX, e.clientY, 24);
		env?.classList.toggle("over", !!over);
	});
	function letGoHeld(e) {
		const h = held;
		if (!h || e.pointerId !== h.pid) return;
		held = null;
		if (!h.live) return; // a tap: the click does it
		swallow = true;
		setTimeout(() => (swallow = false), 0);
		holding = false;
		const env = panel.querySelector(".nb-env");
		env?.classList.remove("over");
		const cancel = e.type === "pointercancel";
		if (h.kind === "env") {
			const dy = e.clientY - h.y0;
			// High enough, or flicked up: sealed and sent to the table.
			if (!cancel && (dy < -56 || h.vy < -0.7)) {
				h.src.style.transform = `translateY(${Math.min(0, dy)}px)`;
				placeBid();
				return;
			}
			h.src.classList.remove("lifted");
			if (!reduced()) h.src.animate([{ transform: h.src.style.transform }, { transform: "none" }], { duration: 220, easing: "cubic-bezier(0.3, 1.4, 0.5, 1)" });
			h.src.style.transform = "";
			return render();
		}
		const er = env?.getBoundingClientRect();
		if (h.kind === "chip") {
			if (!cancel && er && near(er, e.clientX, e.clientY, 24)) settleGhost(h.ghost, er, () => addChip(h.v));
			else settleGhost(h.ghost, h.src.getBoundingClientRect(), () => render());
			return;
		}
		// A chip out of the envelope: let go away from it, it goes back to its stack.
		if (!cancel && er && !near(er, e.clientX, e.clientY, 16)) {
			takeChip();
			settleGhost(h.ghost, panel.querySelector(`.nb-stack[data-v="${h.v}"]`)?.getBoundingClientRect());
		} else settleGhost(h.ghost, er, () => render());
	}
	addEventListener("pointerup", letGoHeld);
	addEventListener("pointercancel", letGoHeld);
	// The click a drag ends in is not a tap.
	addEventListener("click", (e) => {
		if (!swallow) return;
		swallow = false;
		e.stopImmediatePropagation();
		e.preventDefault();
	}, true);

	// ---------------------------------------------------- the table's envelopes
	//
	// While bidding, a place at the table for each seat (under the gem): a
	// sealed envelope arrives in it from that player's seat as they seal, and
	// yours from your hand once BID (or your flick) has sealed it.
	const envsEl = el("div", "nb-envs");
	lotEl.after(envsEl);
	let envsLot = -1;
	const envsIn = new Set();
	function renderEnvs() {
		const holdingSeal = !!myCommit && myCommit.lot === curLot() && performance.now() < sealHold;
		const show = !!game && !over && !setup && (phase === "bid" || holdingSeal);
		envsEl.hidden = !show;
		if (!show) return;
		const lot = curLot();
		const ids = game.players.map((p) => p.id);
		if (envsLot !== lot || envsEl.dataset.ids !== ids.join()) {
			envsLot = lot;
			envsIn.clear();
			envsEl.dataset.ids = ids.join();
			envsEl.replaceChildren(
				...ids.map((id) => {
					const spot = el("span", "nb-spot");
					spot.dataset.id = id;
					spot.style.setProperty("--seat", seatHex(id));
					return spot;
				}),
			);
		}
		const sealed = new Set(tick.submitted ?? []);
		if (myCommit && myCommit.lot === lot) sealed.add(actorId());
		let k = 0;
		for (const spot of envsEl.children) {
			const id = spot.dataset.id;
			if (!sealed.has(id) || envsIn.has(id)) continue;
			envsIn.add(id);
			const mini = el("span", "nb-mini", initialOf(id));
			spot.append(mini);
			if (reduced()) continue;
			const mine = id === actorId();
			const a = mine ? (panel.querySelector(".nb-env")?.getBoundingClientRect() ?? sealedFrom) : seatsEl.querySelector(`.nb-seat[data-id="${CSS.escape(id)}"]`)?.getBoundingClientRect();
			const b = mini.getBoundingClientRect();
			if (!a || !b.width) continue;
			const dx = a.left + a.width / 2 - (b.left + b.width / 2);
			const dy = a.top + a.height / 2 - (b.top + b.height / 2);
			const tilt = (Math.random() - 0.5) * 30;
			mini.animate(
				[
					{ transform: `translate(${dx}px, ${dy}px) rotate(${tilt}deg) scale(${mine ? 2.6 : 1.3})`, opacity: mine ? 1 : 0.2 },
					{ transform: `rotate(${(tilt * 0.15).toFixed(1)}deg)`, opacity: 1, offset: 0.85 },
					{ transform: "none", opacity: 1 },
				],
				{ duration: mine ? 480 : 380, delay: mine ? 340 : k++ * 70, easing: "cubic-bezier(0.2, 0.7, 0.3, 1)", fill: "backwards" },
			);
			if (mine) setTimeout(() => whoosh(), 340);
		}
		envsEl.setAttribute("aria-label", `${sealed.size} of ${ids.length} bids sealed`);
	}

	// ----------------------------------------------------------- the reveal
	//
	// The envelopes open one at a time, the smallest bid first: a paper tear,
	// the credits spilling out and counting up. Before the last (the winner's)
	// a short drum roll. Then the banner, and the gem leaves its pedestal for
	// the winner's seat, whose credits count down by the price as chips leave
	// it. The seats show the lot's outcome only once the reveal has ended.
	// Under reduced motion everything is open at once.
	let revealTimers = [];
	let paying = null; // { id, from, to, now }: the winner's credits counting down
	/** A seat as the seats should show it: the lot on show not yet paid while its reveal runs. */
	function shownSeat(p) {
		const lot = curLot();
		const r = game?.results[lot];
		if ((phase === "open" || phase === "show") && r?.kind === "won" && r.winner === p.id && revealDone !== lot)
			return { ...p, credits: p.credits + r.price, hand: p.hand.map((n, c) => (c === r.colour ? n - 1 : n)) };
		return p;
	}
	/** A card's number counts up to `amt`. */
	function countUp(node, amt) {
		const t0 = performance.now();
		const step = (t) => {
			const k = Math.min(1, (t - t0) / 380);
			node.textContent = String(Math.round(amt * (1 - (1 - k) ** 3)));
			if (k < 1 && node.isConnected) requestAnimationFrame(step);
		};
		requestAnimationFrame(step);
	}
	/** Chips spilling out of a card as it opens. */
	function spill(card, amt, id) {
		const n = Math.min(6, 2 + Math.ceil(amt / 15));
		for (let k = 0; k < n; k++) {
			const c = el("span", "nb-chip mini nb-spill");
			c.style.setProperty("--seat", seatHex(id));
			const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.4;
			const d = 22 + Math.random() * 18;
			c.animate([{ transform: "translate(0, 0) scale(0.6)", opacity: 1 }, { transform: `translate(${Math.cos(a) * d}px, ${Math.sin(a) * d + 26}px) scale(1)`, opacity: 0 }], {
				duration: 520 + Math.random() * 200,
				delay: k * 30,
				easing: "cubic-bezier(0.2, 0.6, 0.4, 1)",
				fill: "both",
			}).onfinish = () => c.remove();
			card.append(c);
		}
	}
	function openCard(card, amt, id, won) {
		card.classList.remove("drum");
		card.classList.add("open");
		rip();
		if (id === self() && won) arcade.haptic?.([20, 40, 20]);
		const n = card.querySelector(".amt");
		if (amt && n) {
			countUp(n, amt);
			spill(card, amt, id);
		}
	}
	/** The reveal is over: the gem goes to its winner, who pays. */
	function finishReveal(lot) {
		if (revealDone === lot) return;
		revealDone = lot;
		const r = game?.results[lot];
		if (!r || curLot() !== lot || (phase !== "open" && phase !== "show")) return render();
		const ped = lotEl.querySelector(".nb-big");
		if (r.kind !== "won") {
			ped?.classList.add("lost");
			return render();
		}
		const g = ped?.querySelector(".nb-glow");
		const to = seatsEl.querySelector(`.nb-seat[data-id="${CSS.escape(r.winner)}"] .gems i[data-colour="${r.colour}"]`);
		const pay = () => {
			paying = { id: r.winner, from: r.price + (seatOf(r.winner)?.credits ?? 0), to: seatOf(r.winner)?.credits ?? 0 };
			paying.now = paying.from;
			renderRow();
			renderSeats();
			payOut(r.winner, r.price);
		};
		if (!g || !to || reduced()) {
			if (g) g.style.visibility = "hidden";
			return pay();
		}
		const a = g.getBoundingClientRect();
		const b = to.getBoundingClientRect();
		const fly = g.cloneNode(true);
		fly.classList.add("nb-flying");
		Object.assign(fly.style, { left: `${a.left}px`, top: `${a.top}px`, width: `${a.width}px` });
		document.body.append(fly);
		g.style.visibility = "hidden";
		const dx = b.left + b.width / 2 - (a.left + a.width / 2);
		const dy = b.top + b.height / 2 - (a.top + a.height / 2);
		const k = Math.max(0.12, 12 / a.width);
		whoosh();
		fly.animate(
			[
				{ transform: "none" },
				{ transform: `translate(${dx * 0.45}px, ${dy * 0.45 - 40}px) rotate(160deg) scale(${(1 + k) / 2})`, offset: 0.5 },
				{ transform: `translate(${dx}px, ${dy}px) rotate(360deg) scale(${k})` },
			],
			{ duration: 560, easing: "cubic-bezier(0.4, 0, 0.3, 1)", fill: "forwards" },
		).onfinish = () => {
			fly.remove();
			clink(1, 1);
			pay();
			seatsEl.querySelector(`.nb-seat[data-id="${CSS.escape(r.winner)}"] .gems i[data-colour="${r.colour}"]`)
				?.animate([{ transform: "scale(1.8)" }, { transform: "none" }], { duration: 300, easing: "ease-out" });
		};
	}
	/** The price leaves the winner's credits: they count down, and chips float off. */
	function payOut(id, price) {
		const box = () => seatsEl.querySelector(`.nb-seat[data-id="${CSS.escape(id)}"]`);
		const b = box();
		if (b && !reduced()) {
			const r = b.querySelector(".cr").getBoundingClientRect();
			const tag = el("span", "nb-paid", `−${price}`);
			Object.assign(tag.style, { left: `${r.left}px`, top: `${r.top}px` });
			document.body.append(tag);
			tag.animate([{ transform: "none", opacity: 1 }, { transform: "translateY(-26px)", opacity: 0 }], { duration: 900, easing: "ease-out", fill: "forwards" }).onfinish = () => tag.remove();
			for (let k = 0; k < Math.min(5, 1 + Math.ceil(price / 10)); k++) {
				const c = el("span", "nb-chip mini nb-paid-chip");
				c.style.setProperty("--seat", seatHex(id));
				Object.assign(c.style, { left: `${r.left + r.width / 2 - 6}px`, top: `${r.top}px` });
				document.body.append(c);
				c.animate([{ transform: "none", opacity: 1 }, { transform: `translate(${(Math.random() - 0.5) * 50}px, ${-30 - Math.random() * 30}px)`, opacity: 0 }], { duration: 600, delay: k * 60, easing: "ease-out", fill: "both" }).onfinish = () => c.remove();
			}
		}
		const t0 = performance.now();
		const step = (t) => {
			if (!paying || paying.id !== id) return;
			const k = reduced() ? 1 : Math.min(1, (t - t0) / 600);
			paying.now = Math.round(paying.from + (paying.to - paying.from) * k);
			const cr = box()?.querySelector(".cr");
			if (cr) cr.textContent = `${paying.now} cr`;
			if (k < 1) requestAnimationFrame(step);
			else paying = null;
		};
		requestAnimationFrame(step);
	}

	function renderReveal() {
		const lot = curLot();
		const result = game.results[lot] ?? null;
		const banner = el("div", "nb-banner");
		if (!result) {
			banner.textContent = "Opening the bids…";
			panel.append(banner);
			return;
		}
		const colour = gemName(result.colour);
		if (result.kind === "won") {
			banner.textContent = `${nameOf(result.winner)} ${isYou(result.winner) ? "win" : "wins"} the ${colour} gem`;
			const first = game.rules?.price === "first";
			const lone = !first && !result.hidden && result.price === R.RESERVE && Object.values(result.bids).filter((b) => b > 0).length === 1;
			const why = result.byEarlier ? " (a tie: sealed first)" : "";
			banner.append(el("small", null, `pays ${result.price} — ${first ? "their own bid" : "the second-highest bid"}${lone ? " (nobody else bid: the reserve)" : ""}${why}`));
		} else if (result.kind === "tie") {
			banner.textContent = `Tie at ${result.top} — nobody pays`;
			banner.append(el("small", null, `the ${colour} gem is lost`));
		} else {
			banner.textContent = "Everybody passed";
			banner.append(el("small", null, `the ${colour} gem is lost`));
		}
		const cards = el("div", "nb-cards");
		// The smallest bid opens first and the winner's last; each envelope sits
		// a little askew, and a little off the beat, so no two reveals look alike.
		const order = game.players.map((p) => p.id).sort((a, b) => (result.bids[a] ?? 0) - (result.bids[b] ?? 0) || (a === result.winner) - (b === result.winner));
		const byId = new Map();
		game.players.forEach((p) => {
			const amt = result.bids[p.id] ?? 0;
			// Only the winner's bid shown (the option): the rest stay sealed.
			const sealedCard = !!result.hidden && result.winner !== p.id;
			const card = el("div", "nb-card" + (sealedCard ? " sealed" : ""));
			card.style.setProperty("--tilt", `${(Math.random() * 5 - 2.5).toFixed(1)}deg`);
			card.style.setProperty("--seat", seatHex(p.id));
			card.dataset.opens = String(order.indexOf(p.id));
			if (result.winner === p.id) card.classList.add("win");
			if (result.tied?.includes(p.id)) card.classList.add("tie");
			const problem = result.problems?.[p.id];
			if (problem) card.classList.add("bad");
			card.append(el("span", "who", nameOf(p.id)), el("span", "amt", sealedCard ? "?" : amt ? "0" : "–"));
			if (sealedCard) card.append(el("span", null, "sealed"));
			else if (problem) card.append(el("span", null, "⚠ forfeited"));
			else if (result.winner === p.id) card.append(el("span", "pays", `pays ${result.price}`));
			else card.append(el("span", null, amt ? "bid" : "pass"));
			if (problem) card.title = problem;
			byId.set(p.id, { card, amt, sealedCard });
			cards.append(card);
		});
		panel.append(banner, cards);
		const bad = Object.entries(result.problems ?? {});
		if (bad.length) setNotice(bad.map(([id, why]) => `${nameOf(id)} ${why} — counted as 0`).join(" · "));

		const allOpen = () => {
			for (const [, { card, amt, sealedCard }] of byId) {
				if (sealedCard) continue;
				card.classList.add("open", "still");
				const n = card.querySelector(".amt");
				if (n && amt) n.textContent = String(amt);
			}
			banner.classList.add("on");
		};
		// Once a lot: a redraw (a theme change) shows it as it ended.
		if (revealHeard === lot) return allOpen();
		revealHeard = lot;
		for (const t of revealTimers) clearTimeout(t);
		revealTimers = [];
		if (reduced()) {
			allOpen();
			rip();
			if (result.winner === self()) arcade.haptic?.([20, 40, 20]);
			revealDone = lot;
			return;
		}
		banner.classList.add("wait");
		// Your envelope is still on its way to the table: the opening waits for it.
		const wait = Math.max(0, sealHold - performance.now());
		const later = (fn, ms) => revealTimers.push(setTimeout(fn, ms + wait));
		const n = order.length;
		const gap = Math.min(260, 1100 / Math.max(1, n - 1));
		const drum = n > 1 && (result.kind === "won" || result.kind === "tie");
		const DRUM_MS = 700;
		order.forEach((id, i) => {
			const { card, amt, sealedCard } = byId.get(id);
			if (sealedCard) return;
			const last = i === n - 1;
			const at = last ? (n - 1) * gap + (drum ? DRUM_MS : 0) : Math.round(i * gap + (i ? Math.random() * 40 : 0));
			if (last && drum) later(() => (card.classList.add("drum"), drumroll(DRUM_MS)), (n - 1) * gap);
			later(() => openCard(card, amt, id, id === result.winner), at);
		});
		const end = (n - 1) * gap + (drum ? DRUM_MS : 0);
		later(() => banner.classList.add("on"), end + 380);
		later(() => finishReveal(lot), end + 650);
	}

	function renderEnd() {
		const table = el("table", "nb-table");
		const head = el("tr");
		head.append(el("th", null, ""), ...COLOURS.map((c, ci) => {
			// The hot colour's column says so (underlined, as its slots are, and
			// in words for a screen reader), so PTS visibly adds up.
			const hot = ci === hotOf();
			const th = el("th", hot ? "hot" : null);
			th.append(tinyGem(ci));
			th.setAttribute("aria-label", hot ? `${gemName(ci)}, the hot colour: its set scores ${R.HOT_BONUS} more` : gemName(ci));
			if (hot) th.title = `Hot colour: +${R.HOT_BONUS} for the set`;
			return th;
		}), el("th", null, "🌈"), el("th", null, "CR"), el("th", null, "PTS"));
		table.append(head);
		for (const row of over.rows) {
			const tr = el("tr", over.winners.includes(row.id) ? "win" : "");
			tr.append(el("td", "who", nameOf(row.id)), ...row.hand.map((n) => el("td", null, String(n))),
				el("td", null, row.rainbow ? "✓" : ""), el("td", null, String(row.credits)), el("td", "pts", String(row.points)));
			table.append(tr);
		}
		panel.append(table);
		if (isHost()) {
			const again = el("button", "neon-btn nb-go", "NEW GAME");
			again.type = "button";
			again.addEventListener("click", startGame);
			panel.append(again, nextLine());
		}
	}

	// ------------------------------------------------------- setup, next game

	const optsText = (o) => (o.hot ? "hot colour" : "no hot colour");
	/** NO HOT COLOUR / HOT COLOUR, the one pressed showing which. */
	function hotButtons(on, pick) {
		const group = el("div", "nb-choice");
		group.setAttribute("role", "group");
		group.setAttribute("aria-label", "Hot colour");
		for (const [value, label] of [[false, "NO HOT COLOUR"], [true, "HOT COLOUR"]]) {
			const btn = el("button", "neon-btn", label);
			btn.type = "button";
			btn.dataset.hot = String(value);
			btn.setAttribute("aria-pressed", String(on === value));
			btn.addEventListener("click", () => pick(value));
			group.append(btn);
		}
		return group;
	}
	function keepOpts(o) {
		if (JSON.stringify(o) === JSON.stringify(lastOpts)) return;
		lastOpts = { ...o };
		arcade.send("store.set", { key: "opts", value: lastOpts });
	}
	/** Friends' first game: the host picks, everyone sees what is picked. */
	function renderSetup() {
		panel.append(el("h2", "nb-setup-title", "NEON BID"));
		if (isHost()) {
			panel.append(el("p", "nb-setup-text", `A hot colour: one colour, drawn now and shown all game, whose set scores ${R.HOT_BONUS} more.`));
			panel.append(hotButtons(setup.hot, (hot) => {
				setup = { hot };
				pushState();
			}));
			const waiting = R.startProblem(players());
			if (waiting) panel.append(el("p", "nb-setup-text", "Waiting for players: add a bot or invite a friend."));
			const go = el("button", "neon-btn neon-btn--accent nb-go nb-start", "START");
			go.type = "button";
			go.disabled = !!waiting;
			go.addEventListener("click", () => {
				if (R.startProblem(players())) return renderPanel();
				opts = cleanOpts(setup);
				setup = null;
				startGame();
			});
			panel.append(go);
		} else {
			// The host's choices, live, and disabled here (Lokesh, 2026-12-10).
			const hostName = members().find((m) => m.id === hostId())?.name || "The host";
			panel.append(el("p", "nb-setup-host", `${hostName} is setting up the game.`));
			const choice = hotButtons(setup.hot, () => {});
			for (const b of choice.querySelectorAll("button")) b.disabled = true;
			panel.append(choice);
			const go = el("button", "neon-btn neon-btn--accent nb-go nb-start", "START");
			go.type = "button";
			go.disabled = true;
			panel.append(go);
		}
	}
	/** At the end, the host's: "Next game: … · CHANGE". */
	function nextLine() {
		const box = el("div", "nb-next");
		const n = nextOpts ?? opts;
		const line = el("div", "nb-next-line");
		const what = el("span");
		what.append(document.createTextNode("Next game: "), el("b", null, optsText(n)));
		const change = el("button", "neon-btn nb-next-change", choosingNext ? "DONE" : "CHANGE");
		change.type = "button";
		change.setAttribute("aria-label", choosingNext ? "Done choosing the next game" : "Change the next game's options");
		change.addEventListener("click", () => {
			choosingNext = !choosingNext;
			panelKey = "";
			renderPanel();
		});
		line.append(what, change);
		box.append(line);
		if (choosingNext)
			box.append(hotButtons(n.hot, (hot) => {
				nextOpts = cleanOpts({ hot });
				keepOpts(nextOpts);
				panelKey = "";
				renderPanel();
			}));
		return box;
	}

	// The panel holds the buttons, and it is redrawn on every clock tick while
	// bidding. Rebuilding a button between a finger going down and coming up
	// eats the tap, and rebuilding the reveal replays its flip — so it is only
	// rebuilt when something it shows has changed.
	let panelKey = "";
	function renderPanel() {
		if (sliding || holding) return; // rebuilt when the finger lets go
		const me = mySeat();
		// The reveal is built once a lot (with its result), whatever the phase
		// says meanwhile: a rebuild would open its envelopes again.
		const revealing = (phase === "open" || phase === "show") && !!game?.results[curLot()] && !over;
		const key = JSON.stringify(revealing ? ["reveal", curLot(), themeNow(), isHost()] : [phase, setup, readHold?.ids, readHold ? readHold.ids.map(nameOf) : 0, setup ? players().length : 0, curLot(), !!over, draft, inEnv, me?.credits, !!myCommit, committing, actorId(),
			phase === "bid" ? stillToBid() : 0, game?.players.length, themeNow(), isHost()]);
		if (key === panelKey) return;
		panelKey = key;
		// A key or a tap on a control rebuilds the panel: the focus stays on
		// the same control (the slider's arrow keys go on working).
		const had = panel.contains(document.activeElement) ? document.activeElement.getAttribute("aria-label") : null;
		panel.replaceChildren();
		if (had) queueMicrotask(() => [...panel.querySelectorAll("[aria-label]")].find((n) => n.getAttribute("aria-label") === had && !n.disabled)?.focus());
		if (setup) return renderSetup();
		if (!game) return;
		if (readHold && !over) return renderReaders();
		if (over) renderEnd();
		else if (phase === "bid") renderBidPanel();
		else if (phase === "open" || phase === "show") renderReveal();
	}

	/** Lot 1 waits for the people still reading the rules for the first time. */
	const readersLine = () => `Waiting for ${listNames(readHold.ids.map((id) => (isYou(id) ? "you" : nameOf(id))))} to finish reading the rules`;
	const listNames = (a) => (a.length < 2 ? a.join("") : `${a.slice(0, -1).join(", ")} and ${a.at(-1)}`);
	function renderReaders() {
		const p = el("p", "nb-readers", readersLine());
		p.setAttribute("role", "status");
		panel.append(p);
		if (readHold.ids.includes(self())) panel.append(el("p", "nb-setup-text", "Close the rules (GOT IT) when you are ready: the bidding starts then."));
		else panel.append(el("p", "nb-setup-text", "The bidding starts as soon as they close them (3 minutes at most)."));
	}

	function renderHud() {
		const parts = [];
		if (over) {
			const w = over.winners;
			const text = w.length > 1
				? `Shared win: ${w.map(nameOf).join(" & ")}`
				: isYou(w[0]) ? "You win" : `${nameOf(w[0])} wins`;
			parts.push({ key: "s", text });
		} else if (setup) {
			parts.push({ key: "s", text: "Setting up", className: "g-muted" });
		} else if (!game) {
			parts.push({ key: "s", text: "Laying out the gems…", className: "g-muted" });
		} else if (readHold) {
			parts.push({ key: "s", text: "Reading the rules", className: "g-muted" });
		} else if (phase === "bid") {
			if (hotOf() != null) parts.push({ key: "h", text: `Hot: ${gemName(hotOf())}`, className: "nb-hot-says" });
			// A shared phone: whose envelope this is.
			if (shared()) parts.push({ key: "w", text: `${nameOf(actorId())}'s bid`, className: "nb-whose" });
			parts.push({ key: "s", text: myCommit ? "Sealed" : "Bid in secret" });
			parts.push({ key: "t", text: `${tick.secondsLeft ?? 0}s`, className: "g-muted" });
		} else if (phase === "open") {
			parts.push({ key: "s", text: "Bids open", className: "g-muted" });
		} else if (phase === "show") {
			parts.push({ key: "s", text: `Lot ${curLot() + 1} of ${LOTS}`, className: "g-muted" });
		} else {
			parts.push({ key: "s", text: "Getting ready…", className: "g-muted" });
		}
		setHud(parts);
	}

	function render() {
		renderRow();
		renderSeats();
		renderLot();
		renderPanel();
		renderEnvs();
		renderHud();
	}

	// --------------------------------------------------------------- start

	/** Host side. Shuffle the lots once, publish them, then open lot 1. */
	async function startGame() {
		if (!isHost()) return;
		if (matchNo > 0 && nextOpts) opts = nextOpts;
		nextOpts = null;
		choosingNext = false;
		keepOpts(opts);
		game = R.newGame(players(), Math.random, { ...platformOpts, ...opts });
		matchNo++;
		over = null;
		digests = {};
		opened = {};
		botCommits = {};
		botPrep = { lot: -1, promise: Promise.resolve() };
		settledLot = -1;
		settling = false;
		draft = 0;
		inEnv = [];
		setNotice("");
		upcoming = null;
		// Lot 1's gem goes out now (the rest are drawn as they come up).
		pushState();
		await prepareBots(0);
		if (disposed) return;
		// The run's first game waits for its first readers.
		if (matchNo === 1) await readersDone();
		if (disposed) return;
		startClock();
	}

	/**
	 * Host: wait while a person at the table has the rules open for the first
	 * time this run (`rulesOpen` on their roster record), at most
	 * READ_CAP_MS. One who closes them is done; opening ? again later holds
	 * nobody up. Bots and people on this phone (bot seats) are not waited for.
	 */
	function readersDone() {
		const done = new Set();
		const until = Date.now() + READ_CAP_MS;
		return new Promise((resolve) => {
			let timer = null;
			const check = () => {
				const people = (game?.players ?? []).map((p) => p.id).filter((id) => !isBot(id));
				const reading = people.filter((id) => !done.has(id) && members().find((m) => m.id === id)?.rulesOpen === true);
				for (const id of people) if (readHold?.ids.includes(id) && !reading.includes(id)) done.add(id);
				const wait = disposed || !isHost() || Date.now() >= until ? [] : reading;
				const was = JSON.stringify(readHold?.ids ?? []);
				readHold = wait.length ? { ids: wait, until } : null;
				if (JSON.stringify(readHold?.ids ?? []) !== was) pushState();
				if (readHold) return;
				clearInterval(timer);
				offRoster();
				resolve();
			};
			const offRoster = onRosterChange(check);
			timer = setInterval(check, 1000);
			check();
		});
	}

	// A gem's name follows the theme (the runtime has already set <html>'s
	// data-theme), so redraw.
	arcade.on("theme.set", () => render());
	// A player picked another colour (docs/sdk-v2.md "Seat colours"):
	// redraw, only then — the roster changes for many other reasons.
	let seatColorsShown = "";
	const rosterWatchers = new Set();
	const onRosterChange = (fn) => (rosterWatchers.add(fn), () => rosterWatchers.delete(fn));
	arcade.on("roster", () => {
		for (const fn of [...rosterWatchers]) fn();
		const now = JSON.stringify(arcade.seatColors?.(game?.players.map((p) => p.id) ?? []) ?? null);
		if (now === seatColorsShown) return;
		seatColorsShown = now;
		render();
	});

	/**
	 * The crown moved to us mid-auction. Credits, gems and results came with
	 * every broadcast; the sealed bids — the bots', and whatever was collected
	 * for the lot under way — went with the old host. So the lot that was not
	 * yet settled opens for bidding again (Lokesh, 2026-11-13); everything
	 * settled stands.
	 */
	arcade.answer("takeOver", () => {
		if (over || !game) {
			pushState();
			return !!over;
		}
		settledLot = game.lot - 1;
		settling = false;
		botPrep = { lot: -1, promise: Promise.resolve() };
		botCommits = {};
		if (game.lot >= LOTS) return false;
		// The clock adopts only what it has run: never started, or finished,
		// there is nothing to carry on.
		if (tick.phase == null || tick.finished) return false;
		clock("adopt", { round: game.lot, index: 0 });
		pushState();
		return true;
	});
	arcade.on("join", () => {
		if (!isHost()) return;
		pushState();
		clock("sync");
	});
	// A player who leaves keeps their gems on the table; from now on their bid
	// is simply absent, which is a pass. The clock stops waiting for them
	// because they are no longer seated in the party.
	arcade.on("leave", () => isHost() && pushState());
	arcade.on("unmount", () => {
		disposed = true;
		clearTimeout(openTimer);
		clearInterval(starting);
		for (const t of revealTimers) clearTimeout(t);
	});

	arcade.debug = () => ({
		phase,
		hot: game?.hot ?? null,
		setup: setup ? { ...setup } : null,
		lot: game?.lot ?? null,
		// The round clock's lot: the one on screen. Equal to `lot` while
		// bidding; the two drifting apart is how lots got thrown away.
		round: lotNow(),
		order: game ? [...game.order] : [],
		readHold: readHold ? { ids: [...readHold.ids], until: readHold.until } : null,
		players: game ? game.players.map((p) => ({ id: p.id, credits: p.credits, hand: [...p.hand] })) : [],
		results: game ? game.results.map((r) => ({ ...r })) : [],
		digests: Object.keys(digests).length,
		committed: !!myCommit,
		myBid: myCommit?.bid ?? null,
		// A shared phone: whose panel this is, every seat it bids for, and whom the cover waits for.
		actor: actorId(),
		here: hereIds(),
		passing,
		submitted: [...(tick.submitted ?? [])],
		draft,
		chips: [...inEnv],
		sliding,
		holding,
		revealDone,
		over: over ? { ...over } : null,
	});

	arcade.init.then(async (init) => {
		session = { ...(init.session ?? {}) };
		platformOpts = init.options && typeof init.options === "object" ? { ...init.options } : {};
		const o = init.storage?.opts;
		if (o && typeof o === "object") lastOpts = cleanOpts(o);
		render();
		arcade.ready();
		// A browser without WebCrypto cannot commit, and then nothing keeps the
		// bids honest: say so rather than play an auction anybody can rig.
		const can = await commit(0).then(() => true, () => false);
		if (disposed) return;
		if (!can) {
			setNotice("This browser cannot make a sealed commitment, so there is no way to keep the bids honest here.");
			return;
		}
		if (!isHost()) return;
		// Friends' first game: the setup. One person (with bots): straight in,
		// on this phone's last options.
		const people = players().filter((id) => !isBot(id)).length;
		opts = cleanOpts(lastOpts);
		if (people > 1) {
			setup = { ...opts };
			phase = "setup";
			pushState();
		} else startGame();
	});
})();
