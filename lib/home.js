// lib/home.js — what the home screen brings people back with (Lokesh,
// 2026-12-31; docs/platform.md "The home screen's retention"): the CONTINUE
// tile and the welcome-back sheet's trigger. Casual, local, no service: all
// of it is this device's localStorage. The day streak and its freezes are
// lib/stats.js; the reminder is lib/push.js; the tile and the sheet are drawn
// by src/views/HomeTop.tsx and src/WhatsNew.tsx.
//
//   NeonArcade.home.continueOffer(input)   which unfinished game to offer, or null (pure)
//   NeonArcade.home.current(games)         the same, read from this device
//   NeonArcade.home.dismiss(offer)         the tile's ✕: not offered again until it is played on
//   NeonArcade.home.touchStore(id)         a game saved a resumable state (lib/sdk-host.js)
//   NeonArcade.home.welcomeDue(last, now)  was this visit after a long absence (pure)
//   NeonArcade.home.sheetPlan(facts)       { open, welcome }: What's new, or the welcome-back sheet with its entries (pure)
//   NeonArcade.home.visit()                { last, away } of this page load, and the visit now stored
//   NeonArcade.home.ago(ms, now)           "3 min ago"
//
// Which games can truly be resumed. A sandboxed game's own state is only its
// store (lib/bridge.js, localStorage neon.g.<id>), written by `store.set`, so
// the shell can offer only a game that keeps a resumable save there AND shows
// its own CONTINUE / RESUME for it:
//   lokeshmohanty/sudoku   store.current { puzzle, solution, … }   its pre-game page's CONTINUE (one player)
//   lokeshmohanty/stack-up store.resume  { at, snap: { phase: "play" } }   its RESUME screen (alone, bots allowed)
// The tile opens the game's table at the usual solo address; the game's own
// CONTINUE / RESUME is one tap more (a game's frame cannot be told to resume
// from outside: docs/sdk-v2.md). A managed game's match in progress is NOT
// offered: its snapshot lives in memory for the heir's handover only
// (lib/sdk-managed.js), so a reload deals a fresh bots game; nor is a
// neon.pending marker, which exists to count a left match as a loss.
//
// When it was saved: `neon.home.saved` {[id]: ms}, set by `touchStore` on each
// resumable save (sdk-host.js), or the save's own `at` (Stack Up). A save
// with neither is never offered ("3 min ago" would be a guess).

window.NeonArcade = window.NeonArcade || {};

(() => {
	const AT = "neon.home.saved";
	const DISMISSED = "neon.continue.dismissed"; // {[id]: the save's time it was dismissed at}
	const VISIT = "neon.visit";
	const AWAY_DAYS = 7;
	const OFFER_MAX_DAYS = 30;
	const DAY_MS = 86_400_000;

	const load = (key, fallback) => {
		try {
			return JSON.parse(localStorage.getItem(key) ?? "null") ?? fallback;
		} catch {
			return fallback;
		}
	};
	const save = (key, value) => {
		try {
			localStorage.setItem(key, JSON.stringify(value));
		} catch {}
	};

	/** The games that can be resumed: how to tell a store holds an unfinished one, and when it was saved (or null). */
	const RESUMABLE = {
		"lokeshmohanty/sudoku": {
			key: "current",
			open: (v) => !!v && typeof v === "object" && typeof v.puzzle === "string" && typeof v.solution === "string",
		},
		"lokeshmohanty/stack-up": {
			key: "resume",
			open: (v) => !!v && typeof v === "object" && v.snap?.phase === "play",
			at: (v) => (Number.isFinite(v.at) ? v.at : null),
		},
	};
	/** The registered id of a resumable game (a game's id is its repo owner and name). */
	const resumableIds = () => Object.keys(RESUMABLE);

	/**
	 * The unfinished game to offer, or null. Pure.
	 *   stores:    { [gameId]: the game's store object }
	 *   at:        { [gameId]: when a resumable save was last written }
	 *   dismissed: { [gameId]: the save time that was dismissed }
	 *   known:     (id) => bool, the game is in the catalog and can be played alone
	 * The newest wins. Returns { id, at }.
	 */
	function continueOffer({ stores = {}, at = {}, dismissed = {}, known = () => true, now = Date.now() }) {
		let best = null;
		for (const [id, rule] of Object.entries(RESUMABLE)) {
			const v = stores[id]?.[rule.key];
			if (!rule.open(v) || !known(id)) continue;
			const t = (rule.at ? rule.at(v) : null) ?? (Number.isFinite(at[id]) ? at[id] : null);
			if (t == null || t > now + 60_000 || now - t > OFFER_MAX_DAYS * DAY_MS) continue;
			if ((dismissed[id] ?? -1) >= t) continue;
			if (!best || t > best.at) best = { id, at: t };
		}
		return best;
	}
	function current(known) {
		const stores = Object.fromEntries(resumableIds().map((id) => [id, load(`neon.g.${id}`, {})]));
		return continueOffer({ stores, at: load(AT, {}), dismissed: load(DISMISSED, {}), known });
	}
	function dismiss(offer) {
		if (offer) save(DISMISSED, { ...load(DISMISSED, {}), [offer.id]: offer.at });
	}
	function touchStore(id, key) {
		if (RESUMABLE[id]?.key !== key) return;
		save(AT, { ...load(AT, {}), [id]: Date.now() });
	}

	/** "just now", "3 min ago", "2 h ago", "yesterday", "5 days ago". Pure. */
	function ago(ms, now = Date.now()) {
		const m = Math.floor(Math.max(0, now - ms) / 60_000);
		if (m < 1) return "just now";
		if (m < 60) return `${m} min ago`;
		const h = Math.floor(m / 60);
		if (h < 24) return `${h} h ago`;
		const d = Math.floor(h / 24);
		return d === 1 ? "yesterday" : `${d} days ago`;
	}

	/** Is this visit after a long absence? `last`: the previous visit (ms) or null (a first visit is not). Pure. */
	const welcomeDue = (last, now = Date.now(), days = AWAY_DAYS) => Number.isFinite(last) && now - last >= days * DAY_MS;

	/**
	 * What the arcade opens with, from this load's facts: nothing, What's new,
	 * or the welcome-back sheet (which carries What's new's entries when there
	 * are any, so the two never stack). `plain`: a plain visit (no game, party
	 * or invite in the address); `popup`: What's new's setting. Pure.
	 */
	function sheetPlan({ plain, away, popup, unseen }) {
		if (!plain) return { open: false, welcome: false };
		if (away) return { open: true, welcome: true };
		return { open: !!popup && unseen > 0, welcome: false };
	}

	let seen = null;
	/**
	 * This page load's visit: the previous one's time and whether it was long
	 * ago, read once; the stored time is now (and kept fresh while the page is
	 * used, below), so a reload is never "away".
	 */
	function visit() {
		if (!seen) {
			const last = load(VISIT, null);
			seen = { last: Number.isFinite(last) ? last : null, away: welcomeDue(last, Date.now()) };
			save(VISIT, Date.now());
		}
		return seen;
	}
	const stamp = () => save(VISIT, Date.now());
	document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && seen && stamp());
	addEventListener("pagehide", () => seen && stamp());

	NeonArcade.home = { continueOffer, current, dismiss, touchStore, welcomeDue, sheetPlan, visit, ago, RESUMABLE, AWAY_DAYS };
})();
