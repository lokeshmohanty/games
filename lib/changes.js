// lib/changes.js — Recent Changes' bookkeeping, for the page and the rest
// of the shell (docs/index.md "Recent Changes").
//
// The entries are src/changes.json (NeonArcade.CHANGES, set by
// src/main.tsx): { date, game, kind?, text }, newest first. This file knows
// what each entry is about (a game, its collection, its maker, or the
// arcade itself), which ones this device has not seen, and the setting that
// puts a note on a game's card in My Games when it has changed (Lokesh,
// 2026-12-11: "dot + note on card"). Framework-free, like the other lib/
// files: lib/nav.js (the dot), lib/portal.js (the note), lib/collections.js
// and lib/contributors.js (their News links) and src/views/Changes.tsx use it.
//
//   NeonArcade.changes.list()               every entry
//   NeonArcade.changes.subject(c)           { key, game, collection, by } of an entry
//   NeonArcade.changes.parseAbout(s)        a filter from the address's `about`
//   NeonArcade.changes.matches(c, about)    does entry c pass filter `about`
//   NeonArcade.changes.has(about)           is any entry about it (News links)
//   NeonArcade.changes.isNew(c)             not seen on this device yet
//   NeonArcade.changes.anyNew()             the nav's dot
//   NeonArcade.changes.newAbout(id)         the newest unseen entry about game id, or null
//   NeonArcade.changes.markSeen(shown)      these entries were shown (all: every entry)
//   NeonArcade.changes.mine()               the ids in My Games (favourites, recently played)
//   NeonArcade.changes.unseen()             the entries not seen yet, My Games' first (What's new)
//   NeonArcade.changes.notify() / setNotify(on)   the My Games note's setting
//   NeonArcade.changes.popup() / setPopup(on)     What's new's setting (src/WhatsNew.tsx)
//   NeonArcade.changes.picker()             both settings' rows, for the Settings sheet
//   NeonArcade.changes.segments(text)       **bold** split out: [{ text, bold }]
//   NeonArcade.changes.textNodes(text)      the same as DOM nodes (never HTML)
//   NeonArcade.changes.dayLabel(iso, now)   "Today", "Yesterday" or "8 December 2026"
//   NeonArcade.changes.plain(text)          the text without its ** marks
//
// Seen: `neon.changes.seen` is the newest date this device has seen
// everything up to (the whole page opened); `neon.changes.seenAbout` is
// { key: date } for what a filtered page showed — a key is a game's id, or
// "arcade" for an entry about no game. An entry is new while its date is
// after both. By date, so an entry added later on a day already seen is not
// new (as before 2026-12-11). A first visit has seen everything so far.

window.NeonArcade = window.NeonArcade || {};

(() => {
	const SEEN = "neon.changes.seen";
	const SEEN_ABOUT = "neon.changes.seenAbout";
	const NOTIFY = "neon.changes.notify";
	const POPUP = "neon.changes.popup";
	const ARCADE = "arcade";
	/** The arcade's own games repo: a game with no slash in its id is from it. */
	const HOME = "lokeshmohanty/games";
	const OWNER = "lokeshmohanty";

	const list = () => NeonArcade.CHANGES ?? [];
	const latest = () => list()[0]?.date ?? null;
	const get = (k) => {
		try {
			return localStorage.getItem(k);
		} catch {
			return null;
		}
	};
	const put = (k, v) => {
		try {
			if (v == null) localStorage.removeItem(k);
			else localStorage.setItem(k, v);
		} catch {}
	};

	// ------------------------------------------------------------ subjects

	const repoOf = (url) => String(url ?? "").replace(/^https:\/\/github\.com\//, "").replace(/\.git$|\/$/g, "");
	/** A game's catalog entry, listed or not (lib/catalog.js, community/catalog.js). */
	const gameOf = (id) => (NeonArcade.CATALOG ?? []).find((g) => g.id === id) ?? NeonArcade.getGame?.(id) ?? null;
	const EXT = /^ext:(.+)$/;
	const extOf = (id) => {
		const m = String(id).match(EXT);
		return m ? ((NeonArcade.EXTERNAL ?? []).find((x) => x.id === m[1]) ?? null) : null;
	};
	/**
	 * What entry `c` is about: its key (the game's id, or "arcade"), and the
	 * game's collection (the repo it comes from: "owner/repo", "external" for
	 * an External Game) and maker (its author's login). Before the community
	 * catalog loads, a community game's collection is unknown (null) and its
	 * maker is its id's owner.
	 */
	function subject(c) {
		const id = c?.game ?? null;
		if (!id) return { key: ARCADE, game: null, collection: null, by: null };
		if (EXT.test(id)) return { key: id, game: id, collection: "external", by: null };
		const g = gameOf(id);
		const own = !id.includes("/");
		return {
			key: id,
			game: id,
			collection: g?.repo ? repoOf(g.repo) : own ? HOME : null,
			by: g?.author ?? (own ? OWNER : id.split("/")[0]),
		};
	}

	/**
	 * The address's `about` as a filter: "platform" (about no game), "mine"
	 * (games in My Games), "game:<id>", "collection:<owner/repo>" (or
	 * "collection:external"), "by:<login>". Anything else: null (everything).
	 */
	function parseAbout(s) {
		s = String(s ?? "").trim();
		if (s === "platform" || s === "mine") return { type: s, value: null };
		const m = s.match(/^(game|collection|by):(.+)$/);
		return m ? { type: m[1], value: m[2] } : null;
	}
	/** `about` back as the address writes it. */
	const aboutParam = (a) => (!a ? null : a.value == null ? a.type : `${a.type}:${a.value}`);

	/** The game ids in My Games: the games starred (and External Games, ext:<id>), and those played lately. */
	function mine() {
		const S = NeonArcade.stats;
		const favs = (S?.favs() ?? []).filter((id) => !/^(contributor|collection):/.test(id));
		return new Set([...favs, ...(S?.recent() ?? [])]);
	}

	function matches(c, about, my = null) {
		if (!about) return true;
		const s = subject(c);
		if (about.type === "platform") return s.key === ARCADE;
		if (about.type === "mine") return !!s.game && (my ?? mine()).has(s.game);
		if (about.type === "game") return s.game === about.value;
		if (about.type === "collection") return s.collection === about.value;
		if (about.type === "by") return !!s.by && s.by.toLowerCase() === about.value.toLowerCase();
		return true;
	}
	const has = (about) => list().some((c) => matches(c, about));

	// ------------------------------------------------------------ seen

	/** The date everything was seen up to; a first visit sets it to the newest. */
	function seenAll() {
		const top = latest();
		let s = get(SEEN);
		if (!s && top) {
			put(SEEN, top);
			s = top;
		}
		return s ?? "";
	}
	function seenAbout() {
		try {
			const o = JSON.parse(get(SEEN_ABOUT) ?? "{}");
			return o && typeof o === "object" ? o : {};
		} catch {
			return {};
		}
	}
	function isNew(c, all = seenAll(), about = seenAbout()) {
		const k = subject(c).key;
		return c.date > all && c.date > (about[k] ?? "");
	}
	const anyNew = () => {
		const all = seenAll();
		const about = seenAbout();
		return list().some((c) => isNew(c, all, about));
	};
	/**
	 * The entries not seen yet, those about a game in My Games first, each
	 * part newest first: the What's new sheet's list (src/WhatsNew.tsx).
	 */
	function unseen() {
		const all = seenAll();
		const about = seenAbout();
		const my = mine();
		const fresh = list().filter((c) => isNew(c, all, about));
		const ours = (c) => !!c.game && my.has(c.game);
		return [...fresh.filter(ours), ...fresh.filter((c) => !ours(c))];
	}
	/** The newest entry about game `id` not seen yet, or null. */
	function newAbout(id) {
		const all = seenAll();
		const about = seenAbout();
		return list().find((c) => c.game === id && isNew(c, all, about)) ?? null;
	}
	/**
	 * `shown` were on screen: seen. Every entry (or `true`): everything up to
	 * the newest, and the per-subject dates are no longer needed.
	 */
	function markSeen(shown = true) {
		const top = latest();
		if (!top) return;
		if (shown === true || shown.length === list().length) {
			put(SEEN, top);
			put(SEEN_ABOUT, null);
		} else {
			const about = seenAbout();
			for (const c of shown) {
				const k = subject(c).key;
				if (c.date > (about[k] ?? "")) about[k] = c.date;
			}
			put(SEEN_ABOUT, JSON.stringify(about));
		}
		for (const fn of listeners) fn();
	}
	const listeners = new Set();
	/** Seen changed (here): fn(). Returns the unsubscribe. */
	function onChange(fn) {
		listeners.add(fn);
		return () => listeners.delete(fn);
	}

	// ------------------------------------------------------------ the setting

	/** "Tell me about changes to My Games": on unless turned off, on this device. */
	const notify = () => get(NOTIFY) !== "0";
	function setNotify(on) {
		put(NOTIFY, on ? null : "0");
		for (const fn of listeners) fn();
	}
	/**
	 * "Show what's new when I open the arcade" (Lokesh, 2026-12-11): on
	 * unless turned off, on this device, as the note's.
	 */
	const popup = () => get(POPUP) !== "0";
	const setPopup = (on) => put(POPUP, on ? null : "0");
	/** Their rows for the Settings sheet, as the sound and vibration ones (lib/theme.js). */
	function picker() {
		const box = document.createElement("div");
		box.className = "theme-picker settings-picker";
		const row = (label, id, now, set) => {
			const r = document.createElement("div");
			r.className = "theme-row settings-row-wide"; // a long name on its own line, On and Off together under it
			r.setAttribute("role", "group");
			r.setAttribute("aria-label", label);
			const name = document.createElement("span");
			name.className = "settings-label";
			name.textContent = label;
			r.append(name);
			for (const [text, on] of [["On", true], ["Off", false]]) {
				const b = document.createElement("button");
				b.type = "button";
				b.className = "theme-choice";
				b.dataset.setting = `${id}-${on ? "on" : "off"}`;
				b.textContent = text;
				b.setAttribute("aria-pressed", String(now() === on));
				b.onclick = () => {
					set(on);
					draw();
				};
				r.append(b);
			}
			return r;
		};
		const draw = () =>
			box.replaceChildren(
				row("Tell me about changes to My Games", "changes", notify, setNotify),
				row("Show what's new when I open the arcade", "whatsnew", popup, setPopup),
			);
		draw();
		return box;
	}

	// ------------------------------------------------------------ words

	/**
	 * `text` with its **bold** parts split out. Plain text only: nothing in
	 * it is ever read as HTML (scripts/check-changes.mjs holds the marks to
	 * pairs). Pure.
	 */
	function segments(text) {
		const out = [];
		const parts = String(text ?? "").split(/\*\*([^*]+)\*\*/);
		parts.forEach((t, i) => t && out.push({ text: t, bold: i % 2 === 1 }));
		return out;
	}
	/** The segments as text nodes and <strong>s: built with textContent, never innerHTML. */
	function textNodes(text) {
		return segments(text).map(({ text: t, bold }) => {
			if (!bold) return document.createTextNode(t);
			const b = document.createElement("strong");
			b.textContent = t;
			return b;
		});
	}
	const plain = (text) => segments(text).map((s) => s.text).join("");

	/** "2026-12-08" as "Today", "Yesterday" or "8 December 2026": calendar days, no time zone shift. Pure but for the locale. */
	function dayLabel(iso, now = new Date()) {
		const [y, m, d] = String(iso).split("-").map(Number);
		const day = new Date(y, m - 1, d);
		const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
		const diff = Math.round((today - day) / 864e5);
		if (diff === 0) return "Today";
		if (diff === 1) return "Yesterday";
		return day.toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
	}

	/** The Recent Changes page about `about` ("game:<id>", …). */
	const link = (about) => `./?${new URLSearchParams({ page: "changes", ...(about ? { about } : {}) })}`;

	NeonArcade.changes = {
		list,
		latest,
		subject,
		parseAbout,
		aboutParam,
		matches,
		has,
		mine,
		isNew,
		anyNew,
		newAbout,
		unseen,
		markSeen,
		onChange,
		notify,
		setNotify,
		popup,
		setPopup,
		picker,
		segments,
		textNodes,
		plain,
		dayLabel,
		link,
		extOf,
		gameOf,
		ARCADE,
	};
})();
