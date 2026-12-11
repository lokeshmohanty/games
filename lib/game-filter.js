// lib/game-filter.js — finding a game: the search and the tag chips.
//
// One filter for every list of games (Lokesh, 2026-12-08: "in the general
// party screen, allow the host to search a game … and add tags (togglable)
// below the search bar"; "Similarly in the All Games page and My Games
// page, add the toggle tags"). The portal (lib/portal.js: All Games, My
// Games) and the party screen's game list (lib/party.js) both use it, so a
// word and a chip mean the same thing everywhere. Loaded with the shell
// (src/main.tsx), not with the portal's chunk: the party screen needs it
// without the portal ever opening.
//
//   NeonArcade.gameFilter.parseQuery(q)        the search, parsed (below)
//   NeonArcade.gameFilter.matches(g, terms)    does game g match every term
//   NeonArcade.gameFilter.CHIPS                [{ id, label, test(g) }]
//   NeonArcade.gameFilter.chipsFor(games)      the chips with a game behind them
//   NeonArcade.gameFilter.pass(g, q, on)       the search q and every chip on
//   NeonArcade.gameFilter.chipRow(games, on, onChange)  the row of toggles
//   NeonArcade.gameFilter.SORTS / sort(games, how) / sortSelect(how, onChange)
//                                              the order of a list (Lokesh,
//                                              2026-12-08: "add a sort option")
//
// `g` is a catalog entry (lib/catalog.js, community/catalog.js): title,
// description, tags, categories, seats.

window.NeonArcade = window.NeonArcade || {};

(() => {
	/**
	 * A search, parsed: free words match the title, description and tags;
	 * `field:value` narrows — author: (or by:), type: (or kind:), tag:,
	 * players: (a number the game seats), from: (arcade | community | an
	 * owner | a collection, owner/repo). Quotes keep spaces: author:"some one".
	 * Pure; exported for tests.
	 */
	function parseQuery(q) {
		const terms = [];
		// A space after the colon is the same field (a phone's keyboard puts
		// one there: "type: duel" found nothing, 2026-11-21); a field still
		// waiting for its value ("author:") narrows nothing yet.
		for (const m of String(q ?? "").matchAll(/(\w+):\s*"([^"]*)"|(\w+):\s*([^\s"]+)|(\w+):\s*$|"([^"]*)"|(\S+)/g)) {
			const [, k1, v1, k2, v2, , quoted, word] = m;
			const key = (k1 ?? k2)?.toLowerCase();
			const value = (v1 ?? v2 ?? quoted ?? word ?? "").toLowerCase();
			if (value) terms.push({ key: key ?? null, value });
		}
		return terms;
	}
	const KEYS = { by: "author", author: "author", kind: "type", type: "type", tag: "tag", tags: "tag", players: "players", from: "from" };
	const tagsOf = (g) => g.tags ?? [];
	function matches(g, terms) {
		return terms.every(({ key, value }) => {
			const k = KEYS[key] ?? (key ? "unknown" : null);
			if (k === "author") return (g.author ?? "").toLowerCase().includes(value);
			if (k === "type") return [g.kind, g.shape, g.local ? "local one-device" : ""].join(" ").toLowerCase().includes(value);
			if (k === "tag") return tagsOf(g).some((t) => t.toLowerCase().includes(value));
			if (k === "players") {
				const n = Number(value);
				return Number.isFinite(n) && n >= (g.players?.min ?? g.seats.min) && n <= (g.players?.max ?? g.seats.max);
			}
			if (k === "from") {
				// External Games (src/external.json; lib/portal.js extFilterable) are
				// from:external, and from nowhere else; no game is.
				if (value === "external" || g.external) return value === "external" && !!g.external;
				if (value === "arcade") return !g.community;
				if (value === "community") return g.community;
				// A collection (lib/collections.js): the games repo it came from.
				if (value.includes("/")) return (g.repo ?? "").toLowerCase().replace(/^https:\/\/github\.com\//, "").replace(/\.git$|\/$/g, "") === value;
				return (g.author ?? "").toLowerCase() === value;
			}
			if (k === "unknown") return false;
			return [g.title, g.name, g.description, g.blurb, g.author, g.kind, ...tagsOf(g)].join(" ").toLowerCase().includes(value);
		});
	}

	const cats = (g) => g.categories ?? [];
	/**
	 * The portal's genres (its sections, lib/portal.js SECTIONS, take their
	 * games from these same tests), then the tags several games carry. A
	 * chip on keeps the games it takes; several on keep what every one takes.
	 */
	const GENRE_CHIPS = [
		{ id: "arcade", label: "Arcade", test: (g) => cats(g).includes("arcade") },
		{ id: "party", label: "Party", test: (g) => cats(g).includes("party") },
		{ id: "strategy", label: "Strategy", test: (g) => cats(g).includes("strategy") },
		// Not only the puzzles: anything one person can play on their own — with
		// bots, or on one screen with a single player (the portal's `alone`).
		// Not seats: Undercover seats one phone but needs three people.
		{ id: "solo", label: "Alone", test: (g) => cats(g).includes("puzzle") || !!g.bots || (!!g.local && (g.players?.min ?? g.seats.min) <= 1) },
	];
	const TAG_CHIPS = [
		["cards", "Cards"],
		["dice", "Dice"],
		["duel", "Duel"],
		["quick", "Quick"],
		["one-phone", "One phone"],
	].map(([id, label]) => ({ id, label, test: (g) => tagsOf(g).includes(id) }));
	const CHIPS = [...GENRE_CHIPS, ...TAG_CHIPS];
	const chipOf = new Map(CHIPS.map((c) => [c.id, c]));

	/** The chips some game in `games` answers to: no chip that can only empty the list. */
	const chipsFor = (games) => CHIPS.filter((c) => games.some(c.test));
	/** Does `g` pass the search `q` (a string, or terms) and every chip id in `on`? */
	function pass(g, q, on = []) {
		const terms = typeof q === "string" ? parseQuery(q) : (q ?? []);
		return matches(g, terms) && on.every((id) => chipOf.get(id)?.test(g) ?? true);
	}
	/** The chips in an address's `tags` (comma-separated), known ones only. */
	const fromParam = (s) => String(s ?? "").split(",").filter((id) => chipOf.has(id));

	/**
	 * The row of toggles: a 44px pill per chip, `aria-pressed`, wrapping onto
	 * more lines rather than scrolling the page sideways. `onChange(on)` gets
	 * the chips now on, in the row's order.
	 */
	function chipRow(games, on, onChange) {
		const row = document.createElement("div");
		row.className = "filter-chips";
		row.setAttribute("role", "group");
		row.setAttribute("aria-label", "Filter by tag");
		const now = new Set(on);
		for (const c of chipsFor(games)) {
			const b = document.createElement("button");
			b.type = "button";
			b.className = "filter-chip";
			b.dataset.chip = c.id;
			b.textContent = c.label;
			b.setAttribute("aria-pressed", String(now.has(c.id)));
			b.onclick = () => {
				if (now.has(c.id)) now.delete(c.id);
				else now.add(c.id);
				b.setAttribute("aria-pressed", String(now.has(c.id)));
				onChange(CHIPS.filter((x) => now.has(x.id)).map((x) => x.id));
			};
			row.append(b);
		}
		return row;
	}

	// ------------------------------------------------------------ sorting

	const title = (g) => String(g.title ?? g.name ?? g.id);
	const byName = (a, b) => title(a).localeCompare(title(b), undefined, { sensitivity: "base" });
	/** How often each game was played by everybody, as the portal keeps it (lib/portal.js PLAYS). */
	const plays = () => {
		try {
			return JSON.parse(localStorage.getItem("neon.plays")) ?? {};
		} catch {
			return {};
		}
	};
	/**
	 * The orders a list of games can take. No "Newest": the catalog carries
	 * no date a game was added (lib/catalog.js, community/catalog.js), and a
	 * registry pin's date is the repo's, not the game's.
	 */
	const SORTS = [
		{ id: "popular", label: "Popular" }, // everybody's plays (the summary), most first
		{ id: "az", label: "A–Z" },
		{ id: "recent", label: "Recently played" }, // on this device (lib/stats.js)
		{ id: "players", label: "Players" }, // fewest seats first
		{ id: "newest", label: "Newest" }, // the day it joined the arcade (registry/released.json)
	];
	const SORT_IDS = new Set(SORTS.map((x) => x.id));
	/** A sort's id, or the default: Popular where there are counts, else A–Z. */
	const sortOr = (how) => (SORT_IDS.has(how) ? how : Object.keys(plays()).length ? "popular" : "az");
	/** `games` in the order `how`, ties by name; a new array. */
	function sort(games, how) {
		how = sortOr(how);
		const list = [...games];
		if (how === "az") return list.sort(byName);
		if (how === "popular") {
			const n = plays();
			return list.sort((a, b) => (n[b.id] ?? 0) - (n[a.id] ?? 0) || byName(a, b));
		}
		if (how === "newest") {
			const day = (g) => NeonArcade.RELEASED?.[g.id] ?? "";
			return list.sort((a, b) => day(b).localeCompare(day(a)) || byName(a, b));
		}
		if (how === "players") {
			const seats = (g) => g.players?.min ?? g.seats?.min ?? 1;
			return list.sort((a, b) => seats(a) - seats(b) || byName(a, b));
		}
		// Recently played: this device's list, most recent first; then any
		// other game it played, by when; then the rest by name.
		const recent = NeonArcade.stats?.recent?.() ?? [];
		const rank = new Map(recent.map((id, i) => [id, i]));
		const stats = NeonArcade.stats?.read?.() ?? {};
		const last = (g) => stats[g.id]?.last ?? 0;
		return list.sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) || last(b) - last(a) || byName(a, b));
	}
	/**
	 * The sort control: a 44px select, "Sort: …". `onChange(id)`. `own`: a
	 * list's own order offered first and taken when nothing is chosen (My
	 * Games: the order starred), as { label }; its value is "".
	 */
	function sortSelect(how, onChange, own = null) {
		const s = document.createElement("select");
		s.className = "filter-sort";
		s.setAttribute("aria-label", "Sort games");
		s.dataset.sort = "";
		for (const o of [...(own ? [{ id: "", label: own.label }] : []), ...SORTS]) {
			const opt = document.createElement("option");
			opt.value = o.id;
			opt.textContent = `Sort: ${o.label}`;
			s.append(opt);
		}
		s.value = own && !SORT_IDS.has(how) ? "" : sortOr(how);
		s.onchange = () => onChange(s.value || null);
		return s;
	}

	NeonArcade.gameFilter = { parseQuery, matches, CHIPS, GENRE_CHIPS, chipsFor, pass, fromParam, chipRow, SORTS, sortOr, sort, sortSelect };
})();
