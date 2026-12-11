// lib/collections.js — the Collections view (src/views/Collections.tsx):
// every games repository the arcade lists, most played first.
//
// A collection is one registered games repo — registry/<owner>/<repo>.json
// for an outside one, and the arcade's own (lokeshmohanty/games). A
// contributor can own several (lib/contributors.js lists theirs). Its
// popularity is the sum of its games' plays, the same counts the portal's
// cards show (NeonArcade.account.summary: /api/stats/summary, else the public
// snapshot); ties go by name. Starred ones (lib/stats.js favId.collection)
// come first.
//
// A card: the repo's name and owner, how many games and plays, a few of its
// games (posters and names), ★, SEE ITS GAMES — the portal searched by
// `from:<owner>/<repo>` (lib/portal.js) — the repo on GitHub, and NEWS
// (Recent Changes about its games, when any: lib/changes.js).
//
// Last, one more card (Lokesh, 2026-12-11): External Games
// (src/external.json; docs/external-games.md) — other sites' games, so no
// GitHub link and no plays (nobody counts plays on other sites: "on other
// sites" instead), their emoji for posters, ★ as "collection:external", and
// SEE ITS GAMES → All Games searched by `from:external`.
//
// Also the pieces lib/contributors.js shares: list, playsText, star.

window.NeonArcade = window.NeonArcade || {};

(() => {
	const S = () => NeonArcade.stats;
	const PREVIEWS = 3;
	const NAMES = 4;
	const el = (tag, cls, text) => {
		const n = document.createElement(tag);
		if (cls) n.className = cls;
		if (text != null) n.textContent = text;
		return n;
	};

	/** "owner/repo" from a repo's URL. Pure. */
	const repoOf = (url) => String(url ?? "").replace(/^https:\/\/github\.com\//, "").replace(/\.git$|\/$/g, "");

	/** How often `games` were played, from a summary ({ games: { id: { played } } }). Pure. */
	const playsOf = (games, counts) => games.reduce((n, g) => n + (counts?.games?.[g.id]?.played ?? 0), 0);

	/** "1,204 plays"; "… plays" while the counts are on their way. */
	const playsText = (n, counts) => (counts ? `${n.toLocaleString()} ${n === 1 ? "play" : "plays"}` : "… plays");
	const gamesText = (n) => `${n} game${n === 1 ? "" : "s"}`;

	/**
	 * Every collection, { repo: "owner/name", url, owner, name, games, plays,
	 * pin }, most played first, ties by name. From the catalog's games (each
	 * carries its `repo`) and the contributors' repos and pins (a registered
	 * repo with no game listed still shows). Pure.
	 */
	function list(catalog, contributors, counts) {
		const by = new Map();
		const add = (url) => {
			const repo = repoOf(url);
			if (!by.has(repo)) {
				const [owner, name = repo] = repo.split("/");
				by.set(repo, { repo, url: `https://github.com/${repo}`, owner, name, games: [], pin: null });
			}
			return by.get(repo);
		};
		for (const c of contributors ?? []) {
			for (const r of c.repos ?? []) {
				const col = add(r);
				col.pin ??= c.pins?.[r] ?? null;
			}
		}
		for (const g of catalog ?? []) if (g.repo) add(g.repo).games.push(g);
		return [...by.values()]
			.map((c) => ({ ...c, plays: playsOf(c.games, counts) }))
			.sort((a, b) => b.plays - a.plays || a.repo.localeCompare(b.repo));
	}

	/** `items` with the starred ones first, each part keeping its order. Pure. */
	const favFirst = (items, isFav) => [...items.filter(isFav), ...items.filter((x) => !isFav(x))];

	/** A ★ toggle for favourite `id` (lib/stats.js favId); `what` names it. */
	function star(id, what) {
		const b = el("button", "fav-star");
		b.type = "button";
		b.dataset.fav = id;
		b.dataset.what = what;
		b.onclick = (e) => {
			e.stopPropagation();
			S()?.toggleFav(id); // the view hears the change, repaints and reorders
		};
		paintStar(b);
		return b;
	}
	function paintStar(b) {
		const on = !!S()?.isFav(b.dataset.fav);
		b.textContent = on ? "★" : "☆";
		b.setAttribute("aria-pressed", String(on));
		b.title = `${on ? "Remove" : "Add"} ${b.dataset.what} ${on ? "from" : "to"} favourites`;
		b.setAttribute("aria-label", b.title);
	}

	/**
	 * Put `items` into `holder` as `nodeOf(item)` gives them, moving the nodes
	 * already there rather than drawing them anew (a contributor's CHECK FOR
	 * UPDATES answer stays), and keep the focus where it was.
	 */
	function arrange(holder, nodes) {
		const focused = holder.contains(document.activeElement) ? document.activeElement : null;
		holder.replaceChildren(...nodes);
		for (const b of holder.querySelectorAll(".fav-star")) paintStar(b);
		if (focused?.isConnected) focused.focus({ preventScroll: true });
	}

	function card(c) {
		const box = el("article", "collection");
		box.dataset.repo = c.repo;
		// What the search reads (`search`): every game's title, not only the shown four.
		box.dataset.find = [c.name, c.repo, c.owner, ...c.games.map((g) => g.title)].join(" ").toLowerCase();
		const head = el("div", "collection-head");
		const who = el("div", "collection-who");
		who.append(el("h2", null, c.name));
		const owner = el("a", "collection-owner", `@${c.owner}`);
		owner.href = `https://github.com/${encodeURIComponent(c.owner)}`;
		owner.target = "_blank";
		owner.rel = "noopener";
		who.append(owner);
		head.append(who, star(S()?.favId.collection(c.repo) ?? `collection:${c.repo}`, c.repo));
		box.append(head);
		const facts = el("p", "collection-meta");
		facts.append(el("span", null, gamesText(c.games.length)), " · ", el("span", "collection-plays"));
		box.append(facts);
		// A few of its games: the ~5 KB posters only (never the gifs), and names.
		const posters = c.games.filter((g) => g.poster).slice(0, PREVIEWS);
		if (posters.length) {
			const strip = el("div", "collection-previews");
			for (const g of posters) {
				const img = el("img", "collection-preview");
				img.alt = "";
				img.loading = "lazy";
				img.src = g.poster;
				img.onerror = () => img.remove();
				strip.append(img);
			}
			box.append(strip);
		}
		if (c.games.length) {
			const more = c.games.length - NAMES;
			box.append(el("p", "collection-games", c.games.slice(0, NAMES).map((g) => g.title).join(", ") + (more > 0 ? ` +${more} more` : "")));
		}
		const links = el("div", "collection-links");
		const see = el("a", "neon-btn neon-btn--accent", "SEE ITS GAMES");
		see.href = `./?${new URLSearchParams({ q: `from:${c.repo}` })}`;
		const gh = el("a", "neon-btn", "GitHub ↗");
		gh.href = c.url;
		gh.target = "_blank";
		gh.rel = "noopener";
		links.append(see, gh);
		news(links, c.repo);
		box.append(links);
		return box;
	}

	/** The External Games' card (NeonArcade.EXTERNAL): its sites, never their plays. */
	const EXT_KEY = "external";
	function extCard(sites) {
		const box = el("article", "collection collection-external");
		box.dataset.repo = EXT_KEY;
		box.dataset.find = ["External Games", "external other sites", ...sites.map((x) => `${x.title} ${x.url}`)].join(" ").toLowerCase();
		const head = el("div", "collection-head");
		const who = el("div", "collection-who");
		who.append(el("h2", null, "External Games"), el("p", "collection-owner", "On other sites"));
		head.append(who, star(`collection:${EXT_KEY}`, "External Games"));
		box.append(head);
		box.append(el("p", "collection-meta", `${gamesText(sites.length)} · on other sites`));
		const strip = el("div", "collection-previews");
		for (const x of sites.slice(0, PREVIEWS)) {
			const g = el("span", "collection-preview collection-glyph", x.emoji ?? "🎮");
			g.setAttribute("aria-hidden", "true");
			strip.append(g);
		}
		box.append(strip);
		const more = sites.length - NAMES;
		box.append(el("p", "collection-games", sites.slice(0, NAMES).map((x) => x.title).join(", ") + (more > 0 ? ` +${more} more` : "")));
		const links = el("div", "collection-links");
		const see = el("a", "neon-btn neon-btn--accent", "SEE ITS GAMES");
		see.href = `./?${new URLSearchParams({ q: `from:${EXT_KEY}` })}`;
		links.append(see);
		news(links, EXT_KEY);
		box.append(links);
		return box;
	}
	/** NEWS: Recent Changes about a collection's games, when any entry is (lib/changes.js). */
	function news(links, repo) {
		if (!NeonArcade.changes?.has({ type: "collection", value: repo })) return;
		const a = el("a", "neon-btn", "NEWS");
		a.href = NeonArcade.changes.link(`collection:${repo}`);
		a.dataset.news = "";
		links.append(a);
	}

	/**
	 * The view, drawn into `root` ([data-collections], [data-count]); returns
	 * its cleanup. The counts arrive late (or never, offline): the cards show
	 * "… plays" until then, and are sorted again when they come.
	 */
	/**
	 * A search that stays out of the way (Lokesh, 2026-12-08: "a small search
	 * button clicking which displays the search bar"): a 44px 🔍 beside the
	 * page's heading opens a search box; each word typed must be in a card's
	 * `data-find` (its words, lower case) for the card to stay. × or Esc
	 * clears and closes it. The words ride in the address (`q`, replaceState),
	 * so Back and a shared link keep them, and a `q` opens it. `apply` filters
	 * again after a repaint; the returned function takes it all down.
	 */
	function search(root, holder, { noun, label }) {
		const h1 = root.querySelector("h1");
		const row = el("div", "find-head");
		h1.replaceWith(row);
		const open = el("button", "find-open");
		open.type = "button";
		open.setAttribute("aria-label", `Search ${label}`);
		open.setAttribute("aria-expanded", "false");
		open.title = `Search ${label}`;
		open.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>';
		row.append(h1, open);
		const bar = el("div", "find-bar");
		bar.hidden = true;
		bar.setAttribute("role", "search");
		const input = el("input", "find-input");
		input.type = "search";
		input.placeholder = `Search ${label}`;
		input.setAttribute("aria-label", `Search ${label}`);
		input.autocomplete = "off";
		const close = el("button", "find-close", "×");
		close.type = "button";
		close.setAttribute("aria-label", "Clear and close the search");
		bar.append(input, close);
		row.after(bar);
		const none = el("p", "find-none");
		none.hidden = true;
		holder.after(none);
		const words = () => input.value.toLowerCase().split(/\s+/).filter(Boolean);
		function apply() {
			const want = words();
			let shown = 0;
			for (const n of holder.children) {
				const hit = want.every((w) => (n.dataset.find ?? "").includes(w));
				n.hidden = !hit;
				if (hit) shown++;
			}
			none.hidden = !want.length || shown > 0;
			if (!none.hidden) none.textContent = `No ${noun} matches “${input.value.trim()}”.`;
		}
		function remember() {
			const u = new URL(location.href);
			if (input.value.trim()) u.searchParams.set("q", input.value.trim());
			else u.searchParams.delete("q");
			if (u.href !== location.href) history.replaceState(history.state, "", u);
		}
		function show(on) {
			bar.hidden = !on;
			open.setAttribute("aria-expanded", String(on));
			open.classList.toggle("is-on", on);
			if (on) input.focus();
			else {
				input.value = "";
				apply();
				remember();
			}
		}
		open.onclick = () => (bar.hidden ? show(true) : show(false));
		close.onclick = () => {
			show(false);
			open.focus();
		};
		input.oninput = () => {
			apply();
			remember();
		};
		input.onkeydown = (e) => {
			if (e.key !== "Escape") return;
			e.preventDefault();
			close.onclick();
		};
		const q = new URL(location.href).searchParams.get("q");
		if (q) {
			input.value = q;
			bar.hidden = false;
			open.setAttribute("aria-expanded", "true");
			open.classList.add("is-on");
		}
		return {
			apply,
			off: () => {
				bar.remove();
				none.remove();
				row.replaceWith(h1);
			},
		};
	}

	function mount(root) {
		const holder = root.querySelector("[data-collections]");
		const find = search(root, holder, { noun: "collection", label: "collections" });
		const nodes = new Map(); // repo → its card, kept across repaints
		let counts = null;
		let live = true;
		const paint = () => {
			const all = list(NeonArcade.CATALOG, NeonArcade.CONTRIBUTORS, counts);
			const sites = NeonArcade.EXTERNAL ?? [];
			// External Games last: no plays to rank them by (starred, last of the starred).
			const items = sites.length ? [...all, { repo: EXT_KEY, external: true }] : all;
			const fav = (c) => !!S()?.isFav(`collection:${c.repo}`);
			arrange(
				holder,
				favFirst(items, fav).map((c) => {
					if (!nodes.has(c.repo)) nodes.set(c.repo, c.external ? extCard(sites) : card(c));
					const n = nodes.get(c.repo);
					if (!c.external) n.querySelector(".collection-plays").textContent = playsText(c.plays, counts);
					return n;
				}),
			);
			const n = root.querySelector("[data-count]");
			if (n) n.textContent = `${items.length} collection${items.length === 1 ? "" : "s"}, ${(NeonArcade.CATALOG ?? []).length} games — most played first.`;
			find.apply();
		};
		paint();
		NeonArcade.account
			?.summary()
			.then((s) => {
				if (!live) return;
				counts = s ?? { games: {} };
				paint();
			})
			.catch(() => {});
		const off = S()?.onChange((what) => what === "favs" && paint()) ?? (() => {});
		const storage = (e) => e.key === "neon.favs" && paint();
		addEventListener("storage", storage);
		return () => {
			live = false;
			off();
			removeEventListener("storage", storage);
			holder?.replaceChildren();
			find.off();
		};
	}

	NeonArcade.collections = { repoOf, playsOf, playsText, gamesText, list, favFirst, star, paintStar, arrange, search, mount };
})();
