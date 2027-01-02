// lib/portal.js — the home screen's game cards, drawn from the catalogs.
//
// Every game the arcade lists is in NeonArcade.CATALOG: this repo's
// (lib/catalog.js) and every pinned outside repo's (community/catalog.js).
// Nothing is written by hand, so a merged registry PR shows up here with no
// edit to this page.
//
// The home screen is sections (Lokesh, 2026-11-15; SECTIONS below) under two
// tabs of the nav row (Lokesh, 2026-11-15: "All favourites land under My
// Games"; Games' sub-tabs until 2026-11-26):
//
//   My Games   ADD A GAME (lib/my-games.js), Recently played, ★ Favourites
//              (games, External Games as ext:<id>, contributors,
//              collections) and Shortcuts (the player's own links, new tab;
//              2026-12-11); a line on how to add, when there is none. A
//              starred game with an unseen Recent Changes entry has a
//              "New: …" note on its card (paintNews; 2026-12-11)
//   All Games  the search, its chips and sort, then New Games (this week's,
//              else the three newest: registry/released.json), Popular Games
//              (two rows, PLAY SOMETHING) and All Games (every other game) — each
//              game once (Lokesh, 2026-12-08; the genre rows and their pages
//              gave way to the chips, and an old &genre=<id> is its chip),
//              then External Games: other sites' games (src/external.json,
//              Lokesh, 2026-12-10; docs/external-games.md), framed by the
//              arcade or opened in a new tab — never in New, Popular, a
//              search, the chips or the counts
//
// Every section draws its cards as a grid that scrolls down (.is-grid);
// Popular Games is two rows, as many games as the width fits (six on a
// phone: compact, three across; .is-compact). A
// tap on a game opens its table: who plays each seat, then START GAME (tapLink).
//
// The address names the tab (src/router.ts); only its sections are
// drawn. A search replaces All Games' sections with one grid of what
// matches. From lib/stats.js: what you have played of each game. A game is
// starred, and given feedback, only from inside it (party.js, top right;
// Lokesh, 2026-11-14, and again 2026-11-16: "Only inside games"); a
// contributor or a collection from its own page. Every star lands in My Games.
//
// The page is one page now (docs/spa.md): src/views/Portal.tsx renders the
// static markup and calls NeonArcade.portal.mount(root) each time the view
// opens; the cleanup it returns drops every listener the visit added.

window.NeonArcade = window.NeonArcade || {};

(() => {
	const S = () => NeonArcade.stats;
	const linkOf = (g, mode) => `./?${new URLSearchParams({ game: g.id, fresh: "1", ...(mode ? { mode } : {}) })}`;
	/** A card's SINGLE PLAYER: against bots, or a one-device game; null for a people-only game. */
	const soloLink = (g) => (g.local ? linkOf(g) : g.bots ? linkOf(g, "bots") : null);
	/** PLAY SOMETHING's random pick: the remembered table's size, bots in every other seat (?start=pick; Lokesh, 2026-11-23: "Bots only for random picks"). */
	const pickLink = (g) => soloLink(g) && `${soloLink(g)}&start=pick`;
	/**
	 * A tap on a game (its card, its SINGLE PLAYER, Recently played): the
	 * game's table, set as it was last played — how many play, and each seat
	 * a bot, a person beside you or a friend online — then START GAME
	 * (Lokesh, 2026-12-06: "the game page should open where the user can
	 * select the number of players (bots/same device/online)"; it replaced
	 * 2026-11-21's start at once). The party is still hosted with no room
	 * server, so the table is up at once. A one-device game starts at once
	 * (it takes its names itself); a people-only game, which has no bots,
	 * opens straight on its lobby with friends.
	 */
	const tapLink = (g) => soloLink(g) ?? linkOf(g, "friends");
	/** Move within the shell (src/main.tsx), or load the page outside it. */
	const go = (href) => (NeonArcade.navigate ? NeonArcade.navigate(href) : location.assign(href));
	/** The tab showing: "mine" (My Games) or "all" (All Games). */
	let tab = "all";
	/**
	 * A genre's own page on All Games (Lokesh, 2026-11-21: "tapping on a game
	 * genre … should open a similar page with vertical scrollable with
	 * multiple columns"): a category section's id (GENRES), from
	 * `./?page=games&tab=all&genre=<id>`, or null for All Games itself.
	 */
	let genre = null;
	// The genre rows and their pages gave way to New / Popular / All Games
	// (Lokesh, 2026-12-08): an old genre address is that genre's chip now,
	// written into the address in place before the chips are read from it.
	const genreOf = (t) => {
		const u = new URL(location.href);
		const g = t === "all" ? u.searchParams.get("genre") : null;
		if (g === null) return null;
		const tags = GF().fromParam(u.searchParams.get("tags"));
		if (GF().GENRE_CHIPS.some((c) => c.id === g) && !tags.includes(g)) u.searchParams.set("tags", [...tags, g].join(","));
		u.searchParams.delete("genre");
		try {
			history.replaceState(history.state, "", u);
		} catch {}
		return null;
	};
	/** The address without its genre (in place: no history entry). */
	const dropGenre = () => {
		const u = new URL(location.href);
		if (!u.searchParams.has("genre")) return;
		u.searchParams.delete("genre");
		try {
			history.replaceState(history.state, "", u);
		} catch {}
	};
	/** Has genre `id` no game (More games, while every game has a category)? Asked once the catalogs are in. */
	const emptyGenre = (id) => {
		const games = NeonArcade.CATALOG ?? [];
		return !SECTIONS.find((x) => x.id === id).pick(games, new Map(games.map((g) => [g.id, g]))).length;
	};
	/** SEE ALL was the way here: "← All Games" is Back then, not a new entry. */
	let fromAll = false;
	/** A genre page's address: a real one, so a reload or a shared link opens it, and Back returns to All Games. */
	const genreLink = (id) => `./?${new URLSearchParams({ page: "games", tab: "all", genre: id })}`;
	/** The mounted view (mount), or null: everything below looks inside it. */
	let root = null;
	const $ = (sel) => root?.querySelector(sel) ?? null;
	const $$ = (sel) => (root ? [...root.querySelectorAll(sel)] : []);
	const el = (tag, cls, text) => {
		const n = document.createElement(tag);
		if (cls) n.className = cls;
		if (text != null) n.textContent = text;
		return n;
	};

	/**
	 * A card's preview. The video twins (scripts/preview-media.mjs: ~15 KB
	 * WebM / ~30 KB MP4 with a ~5 KB poster) when the catalog lists them,
	 * playing only while the card is on screen; else the still `preview` (the
	 * arcade's games name their poster; an outside repo's may be a gif).
	 * Nothing loads until the card nears the viewport. The home screen holds
	 * a card per game per section, so two observers: `near` fetches a little
	 * ahead of the scroll, `seen` plays only what is at least half on screen
	 * (a card scrolled out of its row, or in a hidden section, is not).
	 */
	/** A video not fetched yet → its game. */
	const unfetched = new WeakMap();
	/** The videos at least half on screen: the ones that play. */
	const onScreen = new WeakSet();
	/**
	 * One fetch per clip, however many cards show it: a game sits in several
	 * sections at once (Favourites, Popular, Party, Strategy), and each card's
	 * own <source> fetched the file again — neon-bid.webm three times on one
	 * load, with the HTTP cache on or off (2026-11-15). The first card near
	 * the screen fetches it; every card plays the same blob: URL, for the
	 * page's life. A failure is kept too: those cards show their posters.
	 */
	const clips = new Map(); // absolute video URL → Promise<blob: URL>
	const clip = (src) => {
		const url = new URL(src, document.baseURI).href;
		if (!clips.has(url)) clips.set(url, fetch(url).then((r) => (r.ok ? r.blob() : Promise.reject(new Error(`${r.status}`)))).then((b) => URL.createObjectURL(b)));
		return clips.get(url);
	};
	/**
	 * Give a video its clip, and fetch it. Only now, when the card nears the
	 * screen: every card fetching at once was the whole catalog's videos
	 * before the first screenful had played.
	 */
	const fetchVideo = (v) => {
		const g = unfetched.get(v);
		if (!g) return;
		unfetched.delete(v);
		// WebM first, as the <source> order was; only formats this browser
		// says it may play.
		const options = [
			[g.webm, "video/webm"],
			[g.mp4, "video/mp4"],
		].filter(([src, type]) => src && v.canPlayType(type));
		// No clip would play (offline: sw.js leaves videos to the network; or
		// neither format): the poster, still. Never the gif: a perf run
		// (2026-11-14) caught every video failing at once on a cold load, and
		// the gifs that replaced them cost 5.9 MB.
		const next = () => {
			const [src] = options.shift() ?? [];
			if (!src) {
				near?.unobserve(v);
				seen?.unobserve(v);
				v.replaceWith(still(g, g.poster ?? g.preview));
				return;
			}
			clip(src).then((url) => {
				v.src = url;
				if (onScreen.has(v)) v.play().catch(() => {});
			}, next);
		};
		v.addEventListener("error", next); // a clip it could not decode: the next format
		next();
	};
	const observer = (fn, options) =>
		"IntersectionObserver" in window
			? new IntersectionObserver((entries) => {
					for (const e of entries) fn(e.target, e);
				}, options)
			: null;
	const near = observer((v, e) => e.isIntersecting && fetchVideo(v), { rootMargin: "200px" });
	const seen = observer(
		(v, e) => {
			if (!e.isIntersecting || e.intersectionRatio < 0.5) {
				onScreen.delete(v);
				return v.pause();
			}
			onScreen.add(v);
			fetchVideo(v);
			if (v.src) v.play().catch(() => {});
		},
		{ threshold: 0.5 },
	);
	/** Stop watching the videos under `node` (its cards are being replaced). */
	const unwatch = (node) => {
		for (const v of node.querySelectorAll("video")) {
			near?.unobserve(v);
			seen?.unobserve(v);
		}
	};
	const still = (g, src = g.preview) => {
		const img = el("img", "card-preview");
		img.alt = `${g.title} preview`;
		img.loading = "lazy";
		img.src = src || "assets/placeholder.svg";
		img.onerror = () => {
			img.onerror = null;
			img.src = "assets/placeholder.svg";
		};
		return img;
	};
	const preview = (g) => {
		if (seen && (g.webm || g.mp4)) {
			const v = el("video", "card-preview");
			v.muted = true;
			v.loop = true;
			v.playsInline = true;
			v.preload = "none";
			v.setAttribute("aria-label", `${g.title} preview`);
			if (g.poster) v.poster = g.poster;
			unfetched.set(v, g); // its sources come when the card is near
			near.observe(v);
			seen.observe(v);
			return v;
		}
		return still(g);
	};

	/** "2 players · bots", "1–8 players · bots", "2–8 players · people only". */
	function meta(g) {
		const { min, max } = g.seats;
		if (g.local) return `${g.players?.min ?? min}–${g.players?.max ?? max} players · one device`;
		const players = min === max ? `${min} players` : `${min}–${max} players`;
		return g.bots ? `${players} · bots` : `${players} · people only`;
	}

	function card(g) {
		const c = el("div", "game-card");
		c.dataset.game = g.id;
		c.dataset.tags = [...g.tags, ...(S()?.isFav(g.id) ? ["favs"] : [])].join(" ");
		// One tap (a click; Enter or Space on its title) opens the game's
		// table (tapLink; Lokesh, 2026-11-21, 2026-12-06). Lokesh, 2026-11-18: on
		// a phone the first tap only showed the card's two buttons, so a game
		// took two. The title is the card's button
		// (.card-open, named by the game): what a keyboard and assistive tech
		// reach. The two buttons (SINGLE PLAYER, MULTI-PLAYER) are a mouse's
		// on hover and a keyboard's on focus; a touch screen long-presses for
		// them (is-open), and a tap off them closes them again. A row
		// scrolled sideways under the finger, or dragged with a mouse, is not
		// a tap: the click that may follow is dropped. A click with no
		// pointer behind it (detail 0: the keyboard, element.click(),
		// assistive tech) always counts.
		let down = null;
		// Where the press began, and where the row and the page were scrolled:
		// All Games' sections are grids that scroll with the page now (2026-12-08).
		c.addEventListener("pointerdown", (e) => (down = { x: e.clientX, y: e.clientY, at: c.parentElement?.scrollLeft ?? 0, top: scrollY }));
		c.addEventListener("pointercancel", () => (down = null)); // a scroll took the gesture
		c.addEventListener("click", (e) => {
			if (e.target.closest?.(".card-play")) return;
			const moved = e.detail !== 0 && !!down && (Math.abs(e.clientX - down.x) > 10 || Math.abs(e.clientY - down.y) > 10 || Math.abs((c.parentElement?.scrollLeft ?? 0) - down.at) > 2 || Math.abs(scrollY - down.top) > 2);
			down = null;
			if (moved) return;
			if (c.classList.contains("is-open")) {
				c.classList.remove("is-open");
				return settle(); // a row whose card just closed may have a redraw waiting
			}
			go(tapLink(g));
		});
		c.addEventListener("contextmenu", (e) => {
			if (!matchMedia("(hover: none)").matches || e.target.closest?.("a")) return;
			e.preventDefault(); // the long press is ours, not the image's menu
			for (const o of $$(".game-card.is-open")) if (o !== c) o.classList.remove("is-open");
			c.classList.add("is-open");
		});

		const img = preview(g);

		const m = el("p", "game-meta");
		const t = meta(g);
		if (!g.bots && !g.local) {
			const [players, how] = t.split(" · ");
			m.append(`${players} · `, el("span", "no-bots", how));
		} else m.textContent = t;

		const mine = S()?.read()[g.id];
		const you = el("p", "game-you");
		if (mine?.played) {
			// What the results were, not what the game's manifest kind says: a
			// puzzle played alone is solved, a match is won (docs/accounts.md "Records").
			const matches = (mine.won ?? 0) + (mine.lost ?? 0) + (mine.drawn ?? 0);
			const puzzles = (mine.solved ?? 0) + (mine.failed ?? 0);
			const bits = [];
			if (matches > 0) bits.push(`${mine.won ?? 0} won of ${matches}`);
			if (puzzles > 0) bits.push(`${mine.solved ?? 0} solved`);
			if (!bits.length) bits.push(`${mine.played} played`);
			if (mine.bestScore != null && (g.kind === "coop" || g.local)) bits.push(`best ${mine.bestScore}`);
			const days = S()?.dayStreak?.(g.id) ?? 0;
			if (days >= 1) bits.push(`🔥 ${days} ${days === 1 ? "day" : "days"}`); // strict per game: no freezes (lib/stats.js)
			you.textContent = `You: ${bits.join(" · ")}`;
		} else you.hidden = true;

		// Play with bots / with friends (Lokesh, 2026-11-13). A one-device game
		// has one way to play; a people-only game has no bots.
		const actions = el("div", "card-actions");
		const play = (label, href, cls) => {
			const a = el("a", `card-play ${cls}`, label);
			a.href = href;
			a.addEventListener("click", (e) => e.stopPropagation());
			return a;
		};
		const label = NeonArcade.playLabels(g);
		if (soloLink(g)) actions.append(play(label.solo, soloLink(g), "is-bots"));
		if (!g.local) actions.append(play(label.multi, linkOf(g, "friends"), "is-friends"));

		const by = g.community ? el("p", "game-by", `by ${g.author}`) : null;
		const plays = el("p", "game-plays");
		plays.hidden = true;
		const title = el("h3");
		const open = el("button", "card-open", g.title);
		open.type = "button";
		title.append(open);
		// Name, preview, players (and the tags, for the filters): the
		// description is on the game's table (lib/party.js showAbout;
		// Lokesh, 2026-12-07), not the card. The search still reads it.
		c.append(img, title, m, you, plays, ...(by ? [by] : []), actions);
		return c;
	}

	/**
	 * An External Games card (src/external.json): no art of theirs, a drawn
	 * card — an emoji, the name, the site's address, a line on the game, and
	 * EXTERNAL SITE. A framed one opens the arcade's player for it
	 * (./?page=external&id=…, src/views/External.tsx); a "tab" one is a link
	 * to the site in a new tab (↗), for a site that will not be framed.
	 * Beside the link (not in it: a button inside a link is neither), its ★:
	 * a favourite "ext:<id>" (lib/stats.js favId.external; 2026-12-11), so it
	 * lands in My Games with the games.
	 */
	function extCard(x) {
		const tab = x.mode === "tab";
		const item = el("div", "ext-item");
		item.dataset.extItem = x.id;
		const a = el("a", "ext-card");
		a.dataset.external = x.id;
		a.href = tab ? x.url : `./?${new URLSearchParams({ page: "external", id: x.id })}`;
		if (tab) {
			a.target = "_blank";
			a.rel = "noopener noreferrer";
		}
		const art = el("span", "ext-art", x.emoji ?? "🎮");
		art.setAttribute("aria-hidden", "true");
		const title = el("h3", "", x.title);
		if (tab) {
			const mark = el("span", "ext-out", " ↗");
			mark.setAttribute("aria-label", "(opens in a new tab)");
			title.append(mark);
		}
		const domain = el("p", "ext-domain", hostOf(x.url));
		const blurb = el("p", "ext-blurb", x.blurb);
		const note = x.note ? el("p", "ext-note", x.note) : null;
		const label = el("p", "ext-label", tab ? "External site · new tab" : "External site");
		a.append(art, title, domain, blurb, ...(note ? [note] : []), label);
		const star = el("button", "fav-star");
		star.type = "button";
		star.dataset.fav = S()?.favId.external(x.id) ?? `ext:${x.id}`;
		star.dataset.what = x.title;
		star.addEventListener("click", (e) => {
			e.stopPropagation();
			const on = S()?.toggleFav(star.dataset.fav);
			NeonArcade.toast?.(on ? `${x.title} is in My Games.` : `${x.title} is no longer a favourite.`);
		});
		paintStar(star);
		item.append(a, star);
		return item;
	}
	/** A site's address as a card shows it: its host, without www. */
	const hostOf = (url) => {
		try {
			return new URL(url).hostname.replace(/^www\./, "");
		} catch {
			return "";
		}
	};
	/** A ★'s look, as on Contributors and Collections (lib/collections.js paintStar). */
	function paintStar(b) {
		const on = !!S()?.isFav(b.dataset.fav);
		b.textContent = on ? "★" : "☆";
		b.setAttribute("aria-pressed", String(on));
		b.title = `${on ? "Remove" : "Add"} ${b.dataset.what} ${on ? "from" : "to"} favourites`;
		b.setAttribute("aria-label", b.title);
	}
	/** Is `x` one of NeonArcade.EXTERNAL's sites (not a catalog game)? */
	const isExt = (x) => (NeonArcade.EXTERNAL ?? []).includes(x);
	/** An External Game's favourite id, "ext:<id>"; its site from one. */
	const EXT_FAV = /^ext:(.+)$/;
	const extOf = (favId) => {
		const m = String(favId).match(EXT_FAV);
		return m ? ((NeonArcade.EXTERNAL ?? []).find((x) => x.id === m[1]) ?? null) : null;
	};
	/**
	 * An External Game as the search reads it (lib/game-filter.js matches):
	 * its name, line and host; `external`, so from:external takes it and
	 * no seat count or other origin does.
	 */
	const extFilterable = (x) => ({ id: x.id, title: x.title, blurb: x.blurb, name: hostOf(x.url), description: x.note ?? "", tags: [], categories: [], seats: { min: 0, max: -1 }, external: true });

	/**
	 * A shortcut of the player's own (lib/stats.js shortcuts; 2026-12-11): a
	 * link to a game on another site, always in a new tab, never framed —
	 * the name, the host, ↗, and a glyph of the name's first letter (no
	 * favicon: fetching one would ask a third party on every view). ⋯ beside
	 * it renames, changes or removes it (lib/my-games.js).
	 */
	function shortcutCard(sc) {
		const item = el("div", "ext-item sc-item");
		item.dataset.shortcut = sc.url;
		const a = el("a", "ext-card sc-card");
		a.href = sc.url;
		a.target = "_blank";
		a.rel = "noopener noreferrer";
		const art = el("span", "ext-art sc-glyph", ([...sc.name.trim()][0] ?? "?").toUpperCase());
		art.setAttribute("aria-hidden", "true");
		const title = el("h3", "", sc.name);
		const mark = el("span", "ext-out", " ↗");
		mark.setAttribute("aria-label", "(opens in a new tab)");
		title.append(mark);
		a.append(art, title, el("p", "ext-domain", hostOf(sc.url)), el("p", "ext-label", "Your shortcut · new tab"));
		const more = el("button", "sc-more", "⋯");
		more.type = "button";
		more.setAttribute("aria-label", `Change or remove ${sc.name}`);
		more.title = more.getAttribute("aria-label");
		more.addEventListener("click", (e) => {
			e.stopPropagation();
			NeonArcade.myGames?.editShortcut(sc.url, more);
		});
		item.append(a, more);
		return item;
	}

	/**
	 * How often each game was played, by everybody ({ [id]: n }): the server's
	 * summary, else the public snapshot (lib/account.js). Kept on this device,
	 * so the next visit paints its counts and its Popular row at once.
	 */
	const PLAYS = "neon.plays";
	let plays = null;
	const readPlays = () => {
		try {
			return JSON.parse(localStorage.getItem(PLAYS)) ?? null;
		} catch {
			return null;
		}
	};
	/** "1,204 plays" on each card. */
	function paintCounts() {
		if (!plays) return;
		for (const c of $$(".game-card")) {
			const n = plays[c.dataset.game];
			const p = c.querySelector(".game-plays");
			if (!p) continue;
			p.hidden = !n;
			if (n) p.textContent = `${n.toLocaleString()} ${n === 1 ? "play" : "plays"}`;
		}
	}
	function loadCounts() {
		NeonArcade.account
			?.summary()
			.then((s) => {
				const next = Object.fromEntries(Object.entries(s?.games ?? {}).map(([id, r]) => [id, r?.played ?? 0]));
				// Offline the summary is { games: {} }: no news, keep what we had.
				if (!Object.keys(next).length) return;
				plays = next;
				try {
					localStorage.setItem(PLAYS, JSON.stringify(plays));
				} catch {}
				drawSection("daily"); // most played first
				drawSection("popular"); // only if the order moved
				drawSection("rest"); // what Popular no longer takes comes back here
				applySearch(); // the rest in the sort's order
				paintCounts();
				paintQuick();
			})
			.catch(() => {});
	}

	// ------------------------------------------------------------ sections

	/**
	 * Popular Games: two rows, as many games as the width fits (Lokesh,
	 * 2026-12-13; six until then): the grid's columns as laid out, twice.
	 * Three until it is measured (a phone's).
	 */
	const POPULAR_ROWS = 2;
	let popularCols = 3;
	/** Popular Games' columns as laid out now, else null (the sections are hidden: a search). */
	function measurePopular() {
		const node = $('[data-section="popular"]');
		const row = node?.querySelector(".section-row");
		if (!row) return null;
		// An empty grid still has its tracks: shown for the measure, put back.
		const was = [node.hidden, row.hidden];
		node.hidden = row.hidden = false;
		const tracks = getComputedStyle(row).gridTemplateColumns.split(" ");
		[node.hidden, row.hidden] = was;
		return tracks.every((t) => /^[\d.]+px$/.test(t)) ? tracks.length : null;
	}
	/** The width changed the columns: Popular takes more or fewer, and All Games the difference. */
	function refitPopular() {
		const n = measurePopular();
		if (!n || n === popularCols) return;
		popularCols = n;
		drawSection("popular");
		drawSection("rest");
		applySearch(); // the rest in the sort's order
		paintCounts();
	}
	/** New Games: everything that joined the arcade in the last week, else the three newest (registry/released.json). */
	const NEW_DAYS = 7;
	const NEW_LEAST = 3;
	const releasedOf = (g) => NeonArcade.RELEASED?.[g.id] ?? null;
	function newGames(games) {
		const dated = games.filter(releasedOf).sort((a, b) => releasedOf(b).localeCompare(releasedOf(a)));
		const since = new Date(Date.now() - NEW_DAYS * 864e5).toISOString().slice(0, 10);
		const week = dated.filter((g) => releasedOf(g) >= since);
		return week.length >= NEW_LEAST ? week : dated.slice(0, NEW_LEAST);
	}
	/** Popular Games: the most played of the rest (New Games' games are already above). */
	const popularGames = (games) => {
		const fresh = new Set(newGames(games).map((g) => g.id));
		return byPlays(games.filter((g) => !fresh.has(g.id))).slice(0, POPULAR_ROWS * popularCols);
	};
	/** A game with a daily puzzle (its manifest's "daily" tag): Daily Puzzles, at the top of All Games. */
	const isDaily = (g) => Array.isArray(g.tags) && g.tags.includes("daily");
	const notDaily = (games) => games.filter((g) => !isDaily(g));
	/** A favourite that is a contributor or a collection (lib/stats.js favId); "collection:external" is External Games'. */
	const OTHER_FAV = /^(contributor|collection):(.+)$/;
	/**
	 * The home screen, top to bottom (Lokesh, 2026-11-15). `pick` chooses a
	 * section's games, in order, from the catalog; an empty section is hidden.
	 * The categories are the catalog's (scripts/manifest.mjs CATEGORIES).
	 */
	/** Most played first. A tie, or no counts at all (offline on a first visit), keeps the catalog's order: sort is stable. */
	const byPlays = (games) => [...games].sort((a, b) => (plays?.[b.id] ?? 0) - (plays?.[a.id] ?? 0));
	/** `tab`: the tab a section is on (My Games: mine; All Games: all). */
	const SECTIONS = [
		// The games starred, and the External Games (ext:<id>, drawn as their own cards).
		{ id: "favs", tab: "mine", title: "★ Favourites", pick: (games, byId) => (S()?.favs() ?? []).map((id) => byId.get(id) ?? extOf(id)).filter(Boolean) },
		// The player's own links to other sites (2026-12-11), added from ADD A GAME.
		{ id: "shortcuts", tab: "mine", title: "Shortcuts", shortcuts: true, pick: () => S()?.shortcuts() ?? [] },
		// All Games, top to bottom (Lokesh, 2026-12-08): New Games, Popular
		// Games, then every other game; the genres are the chips above.
		// Daily Puzzles first (Lokesh, 2027-01-02: "under All Games, keep a
		// section for Daily puzzles at the top"): every game tagged "daily",
		// most played first. Each game is still listed once, so the
		// sections below are drawn from the rest.
		{ id: "daily", tab: "all", title: "Daily Puzzles", pick: (games) => byPlays(games.filter(isDaily)) },
		{ id: "new", tab: "all", title: "New Games", pick: (games) => newGames(notDaily(games)) },
		{ id: "popular", tab: "all", title: "Popular Games", pick: (games) => popularGames(notDaily(games)) },
		{
			id: "rest",
			tab: "all",
			title: "All Games",
			pick: (games) => {
				const rest = notDaily(games);
				const above = new Set([...newGames(rest), ...popularGames(rest)].map((g) => g.id));
				return rest.filter((g) => !above.has(g.id));
			},
		},
		// Other sites' games, last (Lokesh, 2026-12-10): not the catalog's, so
		// their own cards (extCard), and nothing else here counts them.
		{ id: "external", tab: "all", title: "External Games", external: true, pick: () => NeonArcade.EXTERNAL ?? [] },
	];

	/** The sections with a page of their own: the categories (not ★ Favourites or Popular). */
	const GENRES = [];
	/** Is section `sec` drawn now: its tab's, and on a genre page only that genre. */
	const showing = (sec) => sec.tab === tab && (!genre || sec.id === genre);

	// ------------------------------------------------------------ quick play

	/**
	 * PLAY SOMETHING (approved 2026-11-15): one tap into a popular game in
	 * single player, the card's own SINGLE PLAYER address, so it plays offline
	 * after one visit like the card — plus `start=pick`: the game's remembered
	 * table's size (or its smallest), every other seat a bot (2026-11-23), never
	 * the table screen, so it stays one tap.
	 * The pool is the QUICK most played games one person can play now: with bots, or one-device and playable alone —
	 * never people-only, and never a Python game (Pyodide is ~13 MB). The pick
	 * varies: at random each visit, never the one the last visit offered.
	 */
	const QUICK = 5;
	const QUICK_LAST = "neon.quick";
	const alone = (g) => g.bots || (g.local && (g.players?.min ?? g.seats.min) <= 1);
	const quickPool = (games = NeonArcade.CATALOG ?? []) => byPlays(games.filter((g) => alone(g) && g.runtime !== "python")).slice(0, QUICK);
	/**
	 * This visit's pick (an id). Chosen once per visit and kept, even when
	 * late play counts reorder the pool: it never changes under a finger.
	 */
	let quick = null;
	/** Has this visit's pick been on screen (and so saved as the last one)? */
	let quickShown = false;
	function quickPick() {
		const kept = quick && (NeonArcade.CATALOG ?? []).find((g) => g.id === quick);
		if (kept) return kept;
		const pool = quickPool();
		let last = null;
		try {
			last = localStorage.getItem(QUICK_LAST);
		} catch {}
		const fresh = pool.length > 1 ? pool.filter((g) => g.id !== last) : pool;
		const g = fresh[Math.floor(Math.random() * fresh.length)] ?? null;
		quick = g?.id ?? null;
		return g;
	}
	/**
	 * Point every PLAY SOMETHING ([data-quick]) at this visit's pick: Popular's
	 * heading and My Games' (Recently played's, else ★ Favourites'), and the
	 * empty state. The pick is saved as the last one once it is on screen, so
	 * the next visit offers another.
	 */
	function paintQuick() {
		const g = quickPick();
		const recent = !$("[data-recent]")?.hidden;
		for (const a of $$("[data-quick]")) {
			a.hidden = !g || (recent && !!a.closest('[data-section="favs"]'));
			if (!g) continue;
			a.href = pickLink(g);
			a.dataset.game = g.id;
			a.title = `${g.title}, single player`;
		}
		if (g && !quickShown && $$("[data-quick]").some((a) => a.getClientRects().length)) {
			quickShown = true;
			try {
				localStorage.setItem(QUICK_LAST, g.id);
			} catch {}
		}
	}

	/**
	 * Is someone using this row of cards: a finger (or button) down on it,
	 * one long-pressed open, or hovered with a mouse, or reached by
	 * keyboard? (A tap focuses a card too, and keeps it focused; that is no
	 * reason to hold the row back once the finger is up.)
	 */
	const inUse = (row) => row.dataset.pressed === "1" || !!row.querySelector(".game-card.is-open, :focus-visible") || (matchMedia("(hover: hover)").matches && row.matches(":hover"));

	/** Redraw the rows held back while in use (drawSection) that nobody is using now. */
	const settle = () =>
		setTimeout(() => {
			for (const row of $$(".section-row[data-pending]")) if (!inUse(row)) drawSection(row.closest("[data-section]").dataset.section, row.dataset.pending === "force");
		});

	/** A section's empty frame: a heading, its row of cards (and, for favourites, the people and repos starred; for Popular, PLAY SOMETHING). */
	function shell({ id, title }) {
		const n = el("section", "portal-section");
		n.dataset.section = id;
		n.hidden = true;
		const heading = el("h2", "section-title", title);
		heading.id = `section-${id}`;
		if (id === "popular" || id === "favs") {
			const head = el("div", "section-head");
			const q = el("a", "quick-play-btn", "PLAY SOMETHING");
			q.dataset.quick = "";
			head.append(heading, q);
			n.append(head);
		} else {
			const head = el("div", "section-head");
			head.append(heading);
			// All Games' grid: its sort at its heading's right (paintChips).
			if (id === "rest") {
				const slot = el("span", "rest-sort");
				slot.dataset.restSort = "";
				head.append(slot);
			}
			n.append(head);
			if (id === "external") n.append(el("p", "ext-intro", "Games on other sites, with their own ads and rules. Some play here, some open in a new tab."));
		}
		const row = el("div", "section-row");
		row.setAttribute("aria-labelledby", heading.id);
		// Every section is a grid (All Games' rows gave way, 2026-12-08); New
		// and Popular Games (and Daily Puzzles) are compact, three across on a phone, so they fit
		// a phone's first screen. Set here, so Popular's columns can be
		// measured before its first draw (measurePopular).
		row.classList.add("is-grid");
		row.classList.toggle("is-compact", id === "popular" || id === "new" || id === "daily");
		// Held while pressed: a redraw under a finger would slide another game
		// beneath it. Released wherever the press ends, in the row or not (a
		// mouse let go outside it).
		row.addEventListener("pointerdown", () => {
			row.dataset.pressed = "1";
			const up = () => {
				removeEventListener("pointerup", up, true);
				removeEventListener("pointercancel", up, true);
				delete row.dataset.pressed;
				settle();
			};
			addEventListener("pointerup", up, true);
			addEventListener("pointercancel", up, true);
		});
		for (const type of ["click", "pointerleave", "focusout"]) row.addEventListener(type, settle);
		n.append(row);
		if (id === "favs") {
			const more = el("div", "fav-more");
			more.hidden = true;
			n.append(more);
		}
		return n;
	}

	/** Fill one section. Unless `force`d, its cards are left alone when the same games would be drawn. */
	function drawSection(id, force = false) {
		const sec = SECTIONS.find((s) => s.id === id);
		const node = $(`[data-section="${id}"]`);
		if (!sec || !node) return;
		const games = NeonArcade.CATALOG ?? [];
		// Another tab's section (or genre's): drawn when it shows, not before.
		const list = showing(sec) ? sec.pick(games, new Map(games.map((g) => [g.id, g]))) : [];
		const row = node.querySelector(".section-row");
		const all = node.querySelector("[data-see-all]");
		if (all) all.hidden = !!genre;
		const ids = list.map((g) => (sec.shortcuts ? `${g.url}\t${g.name}` : isExt(g) ? `ext:${g.id}` : g.id)).join(" ");
		if (force || row.dataset.ids !== ids) {
			// Someone is using this row (a card tapped open, hovered or
			// focused): replacing it would close that card, or slide another
			// under their finger — the play counts arrive late on a slow phone.
			// Redrawn when they leave it (shell: the row's listeners).
			// (Never a section of the other tab: nobody can be using it.)
			if (showing(sec) && row.childElementCount && inUse(row)) row.dataset.pending = force || row.dataset.pending === "force" ? "force" : "1";
			else {
				const x = row.scrollLeft; // where they had scrolled it to
				unwatch(row);
				row.replaceChildren(...list.map((g) => (sec.shortcuts ? shortcutCard(g) : isExt(g) ? extCard(g) : card(g))));
				row.dataset.ids = ids;
				delete row.dataset.pending;
				row.scrollLeft = x;
				paintCounts();
			}
		}
		row.hidden = !list.length;
		let others = 0;
		const more = node.querySelector(".fav-more");
		if (more) {
			// Starred on Contributors and Collections: each opens its games (All Games, searched).
			const favs = sec.tab === tab ? (S()?.favs() ?? []).map((f) => f.match(OTHER_FAV)).filter(Boolean) : [];
			more.replaceChildren(
				...favs.map(([, kind, name]) => {
					const b = el("button", "fav-more-item", kind === "collection" && name === "external" ? "External Games" : name);
					b.type = "button";
					b.dataset.q = kind === "contributor" ? `author:${name}` : `from:${name}`;
					return b;
				}),
			);
			more.hidden = !favs.length;
			others = favs.length;
		}
		node.hidden = !list.length && !others;
		if (id === "favs") paintNews();
	}

	/**
	 * A game in My Games that changed since this device last looked (Lokesh,
	 * 2026-12-11: "dot + note on card"): "New: <its words>" on its card in
	 * ★ Favourites, a link to Recent Changes about that game, until the
	 * entry is seen there (lib/changes.js). Settings turns it off
	 * ("Tell me about changes to My Games"; lib/changes.js notify).
	 */
	function paintNews() {
		const C = NeonArcade.changes;
		const node = $('[data-section="favs"]');
		if (!node || !C) return;
		const on = C.notify();
		for (const c of node.querySelectorAll(".section-row > .game-card, .section-row > .ext-item:not(.sc-item)")) {
			const id = c.dataset.game ?? `ext:${c.dataset.extItem}`;
			const entry = on ? C.newAbout(id) : null;
			let note = c.querySelector(":scope > .card-news");
			if (!entry) {
				note?.remove();
				continue;
			}
			if (!note) {
				note = el("a", "card-news");
				note.addEventListener("click", (e) => e.stopPropagation()); // not the card's tap
				const before = c.querySelector(":scope > .card-actions");
				if (before) before.before(note);
				else c.append(note);
			}
			const words = C.plain(entry.text);
			note.href = C.link(`game:${id}`);
			note.title = words;
			const text = el("span", "card-news-words");
			text.append(el("span", "card-news-tag", "New:"), ` ${words}`);
			note.replaceChildren(text);
		}
	}

	function recentRow(byId) {
		const row = $("[data-recent]");
		if (!row) return;
		const ids = tab === "mine" ? (S()?.recent() ?? []).filter((id) => byId.has(id)).slice(0, 6) : [];
		row.hidden = !ids.length;
		const list = row.querySelector(".recent-list");
		list.replaceChildren(
			...ids.map((id) => {
				const a = el("a", "recent-game", byId.get(id).title);
				a.href = tapLink(byId.get(id));
				return a;
			}),
		);
	}

	// ------------------------------------------------------------ search

	// The search and the tag chips are one filter with the party screen's
	// (lib/game-filter.js), so a word and a chip mean the same everywhere.
	const GF = () => NeonArcade.gameFilter;
	const parseQuery = (q) => GF().parseQuery(q);
	const matches = (g, terms) => GF().matches(g, terms);
	const genreTest = (id) => GF().GENRE_CHIPS.find((c) => c.id === id).test;

	/** My Games with nothing in it: how to star, PLAY SOMETHING and All Games. */
	function paintEmpty() {
		const empty = $("[data-my-empty]");
		if (!empty) return;
		empty.hidden = tab !== "mine" || !!$("[data-recent] .recent-game") || !$$('[data-section="favs"], [data-section="shortcuts"]').every((n) => n.hidden);
		const add = $("[data-add-games]");
		if (add) add.hidden = tab !== "mine";
	}

	let query = "";
	/** The tag chips on (lib/game-filter.js), from the address's `tags`. */
	let chips = [];
	/** The grids' order (lib/game-filter.js SORTS), from the address's `sort`; null: the default. */
	let sortHow = null;
	const sortOf = (u = location.search) => {
		const v = new URLSearchParams(u).get("sort");
		return GF().SORTS.some((x) => x.id === v) ? v : null;
	};
	/** The address with the search and the chips as they now are (in place: no history entry). */
	function writeFilter() {
		const u = new URL(location.href);
		if (query) u.searchParams.set("q", query);
		else u.searchParams.delete("q");
		if (chips.length) u.searchParams.set("tags", chips.join(","));
		else u.searchParams.delete("tags");
		if (sortHow) u.searchParams.set("sort", sortHow);
		else u.searchParams.delete("sort");
		try {
			history.replaceState(history.state, "", u);
		} catch {}
	}
	/** The chip row under the search (All Games) or at the top (My Games); none on a genre's page. */
	function paintChips() {
		const slot = $("[data-chips]");
		if (!slot) return;
		// Under the search on All Games; on My Games over what it thins.
		const at = tab === "mine" ? $("[data-recent]") : $(".search")?.nextElementSibling;
		if (at && at !== slot && slot.nextElementSibling !== at) at.before(slot);
		slot.hidden = false;
		// The sort, for a grid: My Games, All Games' search or chips — and
		// All Games' own grid, from its heading (2026-12-08: a row of its own
		// over New Games pushed the first game down past 400px on a phone).
		// My Games' own order is the order starred: kept until a sort is chosen.
		const sortWith = () =>
			GF().sortSelect(
				sortHow,
				(how) => {
					sortHow = how;
					writeFilter();
					paintChips(); // both selects say the same
					applySearch();
				},
				tab === "mine" ? { label: "Starred" } : null,
			);
		const sorter = sortWith();
		const own = $("[data-rest-sort]");
		if (own) own.replaceChildren(tab === "all" ? sortWith() : "");
		const bar = el("div", "filter-bar");
		const top = el("div", "filter-row sort-row");
		top.append(sorter);
		bar.append(top);
		// No chips on a genre's page: the genre is the filter there.
		if (!genre) {
			bar.append(
				GF().chipRow(NeonArcade.CATALOG ?? [], chips, (on) => {
					chips = on;
					writeFilter();
					applySearch();
				}),
			);
		}
		slot.replaceChildren(bar);
	}
	/** The cards in `box` in the sort's order (the grids only: All Games' rows keep their own). */
	function orderCards(box) {
		if (!box) return;
		const byId = new Map((NeonArcade.CATALOG ?? []).map((g) => [g.id, g]));
		const own = tab === "mine" && !sortHow ? (S()?.favs() ?? []) : null;
		// In the order starred, an External Game keeps its place among the
		// games; sorted, the External Games follow them.
		const keyOf = (c) => (c.dataset.extItem ? `ext:${c.dataset.extItem}` : c.dataset.game);
		const cards = [...box.children].filter((c) => (c.classList.contains("game-card") && byId.has(c.dataset.game)) || (own && c.dataset.extItem && !c.dataset.shortcut));
		const order = own ?? GF().sort(cards.map((c) => byId.get(c.dataset.game)), sortHow).map((g) => g.id);
		const at = new Map(order.map((id, i) => [id, i]));
		const sorted = [...cards].sort((a, b) => (at.get(keyOf(a)) ?? Infinity) - (at.get(keyOf(b)) ?? Infinity));
		if (sorted.some((c, i) => c !== cards[i])) box.append(...sorted, ...[...box.children].filter((c) => !cards.includes(c)));
	}
	/** The sort shows where a grid does. */
	const paintSort = (grid) => {
		const row = $(".sort-row");
		if (row) row.hidden = !grid;
	};
	/** Search text and chips off: everything again. */
	function clearFilter() {
		query = "";
		chips = [];
		const box = $("[data-search]");
		if (box) box.value = "";
		writeFilter();
		paintChips();
		applySearch();
	}
	/**
	 * All Games' sections, or — while a search is typed or a chip is on —
	 * one grid of what matches (the grid, not the sections thinned out: a
	 * game sits in several sections, so a thinned home screen shows it two
	 * or three times and leaves half-empty rows). My Games: its cards and
	 * Recently played, thinned in place.
	 */
	function applySearch() {
		const grid = $(".games-grid");
		if (!grid) return;
		const games = NeonArcade.CATALOG ?? [];
		if (tab === "mine") return applyMine(games);
		const terms = tab === "all" && !genre ? parseQuery(query) : [];
		const on = tab === "all" && !genre ? chips : [];
		const searching = terms.length > 0 || on.length > 0;
		// The sort orders the search's grid, or All Games' own grid below New and Popular.
		paintSort(searching);
		if (!searching) orderCards($('[data-section="rest"] .section-row'));
		const box = $(".search");
		if (box) box.hidden = tab !== "all" || !!genre;
		// A genre page: its title's way back to All Games (Back does the same).
		const back = $("[data-genre-back]");
		if (back) back.hidden = !genre;
		const sections = $("[data-sections]");
		if (sections) sections.hidden = searching;
		const recent = $("[data-recent]");
		if (recent) recent.hidden = searching || !recent.querySelector(".recent-game");
		grid.hidden = !searching;
		// A card per game, made on the first search: until then nobody needs them.
		// The External Games too, shown only when asked for by name of origin
		// (from:external: Community › Collections' SEE ITS GAMES), never by
		// a word or a chip alone.
		const extAsked = terms.some((t) => t.key === "from" && t.value === "external");
		if (searching && !grid.childElementCount) {
			grid.replaceChildren(...games.map(card));
			paintCounts();
		}
		if (extAsked && !grid.querySelector(".ext-item")) grid.append(...(NeonArcade.EXTERNAL ?? []).map(extCard));
		const byId = new Map(games.map((g) => [g.id, g]));
		let shown = 0;
		for (const c of grid.children) {
			if (c.dataset.extItem) {
				const x = (NeonArcade.EXTERNAL ?? []).find((e) => e.id === c.dataset.extItem);
				c.hidden = !(x && extAsked && !on.length && matches(extFilterable(x), terms));
				if (!c.hidden) shown++;
				continue;
			}
			const g = byId.get(c.dataset.game);
			const match = !g || (matches(g, terms) && GF().pass(g, [], on));
			c.hidden = !match;
			if (match) shown++;
		}
		if (searching) orderCards(grid);
		paintNone(searching && shown === 0);
	}
	/** "No game matches", what was asked, and CLEAR. */
	function paintNone(none) {
		const empty = $(".filter-empty");
		if (!empty) return;
		empty.hidden = !none;
		if (!none) return;
		const asked = [query.trim() && `"${query.trim()}"`, ...chips.map((id) => GF().CHIPS.find((c) => c.id === id)?.label)].filter(Boolean).join(" + ");
		const clear = el("button", "filter-clear", "CLEAR");
		clear.type = "button";
		clear.onclick = clearFilter;
		empty.replaceChildren(el("span", "", `No game matches ${asked}.`), clear);
	}
	/** My Games under the chips: its cards and Recently played, the rest hidden. */
	function applyMine(games) {
		// All Games' search may have hidden the sections and Recently played: back.
		const sections = $("[data-sections]");
		if (sections) sections.hidden = false;
		const recent = $("[data-recent]");
		if (recent) recent.hidden = !recent.querySelector(".recent-game");
		const box = $(".search");
		if (box) box.hidden = true;
		const back = $("[data-genre-back]");
		if (back) back.hidden = true;
		const byId = new Map(games.map((g) => [g.id, g]));
		const keep = (id) => {
			const g = byId.get(id);
			return !g || GF().pass(g, [], chips);
		};
		let shown = 0;
		let any = 0;
		for (const c of $$('[data-section="favs"] .game-card')) {
			any++;
			c.hidden = !keep(c.dataset.game);
			if (!c.hidden) shown++;
		}
		// An External Game has no tags: any chip on puts it away.
		for (const c of $$('[data-section="favs"] .ext-item')) {
			any++;
			c.hidden = chips.length > 0;
			if (!c.hidden) shown++;
		}
		for (const a of $$("[data-recent] .recent-game")) {
			const id = new URLSearchParams(a.getAttribute("href").split("?")[1] ?? "").get("game");
			any++;
			a.hidden = !keep(id);
			if (!a.hidden) shown++;
		}
		$(".games-grid").hidden = true;
		paintSort(true);
		orderCards($('[data-section="favs"] .section-row'));
		// Nothing on My Games yet (its empty note shows): nothing to filter.
		const slot = $("[data-chips]");
		if (slot) slot.hidden = !any;
		paintNone(chips.length > 0 && any > 0 && shown === 0);
	}

	function draw() {
		const grid = $(".games-grid");
		if (!grid) return; // not mounted
		const games = NeonArcade.CATALOG ?? [];
		// The old cards' videos; the new ones observe themselves.
		near?.disconnect();
		seen?.disconnect();
		for (const s of SECTIONS) drawSection(s.id, true);
		// A row held back (in use) keeps its cards: watch their videos again.
		for (const v of $$(".section-row[data-pending] video")) {
			near?.observe(v);
			seen?.observe(v);
		}
		grid.replaceChildren(); // the search's cards: made again when wanted
		recentRow(new Map(games.map((g) => [g.id, g])));
		paintChips();
		applySearch();
		paintEmpty();
		paintQuick();
	}

	/** Mark the view with the genre page showing (lib/portal.js CSS hooks: the heading, the grid). */
	function setGenre() {
		if (genre) root.dataset.genre = genre;
		else delete root.dataset.genre;
		// Arrived by SEE ALL: the entry remembers it (a reload keeps it), so
		// "← All Games" goes Back to the entry before rather than adding one.
		if (genre && fromAll) {
			fromAll = false;
			try {
				history.replaceState({ ...(history.state ?? {}), genreFrom: "all" }, "");
			} catch {}
		}
	}
	/**
	 * A genre with no game (More games, while every game has a category) is
	 * a blank page: All Games instead, its address fixed. Only once the
	 * community games are in, which may fill it.
	 */
	function checkGenre() {
		Promise.resolve(NeonArcade.catalogs).then(() => {
			if (!root || !genre || !emptyGenre(genre)) return;
			genre = null;
			dropGenre();
			setGenre();
			draw();
		});
	}

	/** A star changed (inside a game, on Contributors or Collections, from the account): My Games. */
	function favsChanged() {
		const favs = new Set(S()?.favs() ?? []);
		const byId = new Map((NeonArcade.CATALOG ?? []).map((g) => [g.id, g]));
		for (const c of $$(".game-card")) {
			const g = byId.get(c.dataset.game);
			if (!g) continue;
			const fav = favs.has(g.id);
			c.dataset.tags = [...g.tags, ...(fav ? ["favs"] : [])].join(" ");
		}
		for (const b of $$(".ext-item .fav-star")) paintStar(b);
		drawSection("favs");
		paintEmpty();
		applySearch();
	}
	/** A shortcut added, changed or removed (here, or from the account): its section. */
	function shortcutsChanged() {
		drawSection("shortcuts");
		paintEmpty();
	}

	/** Show tab `t` ("mine" | "all"), the search and the genre page taken from the address. */
	function show(t) {
		const next = t === "mine" ? "mine" : "all";
		query = next === "all" ? (new URLSearchParams(location.search).get("q") ?? "") : "";
		const g = genreOf(next); // first: an old genre address becomes a chip in it
		const was = chips.join();
		chips = GF().fromParam(new URLSearchParams(location.search).get("tags"));
		const wasSort = sortHow;
		sortHow = sortOf();
		const box = $("[data-search]");
		if (box && box.value !== query) box.value = query;
		if (next === tab && root?.dataset.tab === next && g === genre) {
			if (chips.join() !== was || sortHow !== wasSort) paintChips();
			return applySearch();
		}
		genre = g;
		if (root) setGenre();
		checkGenre();
		// A card left open on the tab being left would hold its row back
		// (inUse) when that tab shows again: close them all first.
		for (const c of $$(".game-card.is-open")) c.classList.remove("is-open");
		tab = next;
		if (root) root.dataset.tab = tab;
		draw();
	}

	/**
	 * Draw the portal into `r` (src/views/Portal.tsx: the search,
	 * [data-recent], [data-sections], .games-grid) and keep it current.
	 * Returns the cleanup: the view mounts and unmounts many times in one page.
	 */
	function mount(r, t = new URLSearchParams(location.search).get("tab")) {
		root = r;
		tab = t === "mine" ? "mine" : "all";
		r.dataset.tab = tab;
		genre = genreOf(tab);
		setGenre();
		checkGenre();
		query = tab === "all" ? (new URLSearchParams(location.search).get("q") ?? "") : "";
		chips = GF().fromParam(new URLSearchParams(location.search).get("tags"));
		sortHow = sortOf();
		quick = null; // a new pick each visit
		quickShown = false;
		plays ??= readPlays();
		const off = [];
		const on = (target, type, fn, capture = false) => {
			target.addEventListener(type, fn, capture);
			off.push(() => target.removeEventListener(type, fn, capture));
		};
		// SEE ALL, and "← All Games" as Back when SEE ALL led here. On the
		// window, capturing: before the router's own handler (src/router.ts,
		// document, capturing) turns the link into a new entry.
		on(
			window,
			"click",
			(e) => {
				if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
				if (e.target.closest?.("[data-see-all]") && root?.contains(e.target)) fromAll = true;
				else if (e.target.closest?.("[data-genre-back]") && root?.contains(e.target) && history.state?.genreFrom === "all") {
					e.preventDefault();
					e.stopPropagation();
					history.back();
				}
			},
			true,
		);
		$("[data-sections]")?.replaceChildren(...SECTIONS.map(shell));
		popularCols = measurePopular() ?? popularCols;
		// A wider or narrower window (a phone turned, a desktop resized): Popular's two rows refilled.
		if ("ResizeObserver" in window && $("[data-sections]")) {
			const fit = new ResizeObserver(() => refitPopular());
			fit.observe($("[data-sections]"));
			off.push(() => fit.disconnect());
		}
		const box = $("[data-search]");
		const search = (q) => {
			query = q;
			// The search (and the chips) are in the address, so they can be
			// shared or linked to, and Back to this entry finds them.
			// replaceState, not the router's navigate: the view stays mounted.
			writeFilter();
			applySearch();
		};
		if (box) {
			box.value = query;
			on(box, "input", () => search(box.value));
		}
		// A starred contributor or collection: its games, as a search on All Games.
		on(r, "click", (e) => {
			const b = e.target.closest?.(".fav-more-item");
			if (b) go(`./?${new URLSearchParams({ page: "games", tab: "all", q: b.dataset.q })}`);
		});
		draw();
		loadCounts();
		off.push(NeonArcade.account?.onChange(draw) ?? (() => {}));
		// A star changed (My Games only: All Games' rows keep
		// their place), or a game played: redraw.
		off.push(S()?.onChange((what) => (what === "favs" ? favsChanged() : what === "shortcuts" ? shortcutsChanged() : draw())) ?? (() => {}));
		// Seen on Recent Changes, or the note turned off in Settings: the notes.
		off.push(NeonArcade.changes?.onChange(paintNews) ?? (() => {}));
		on(window, "storage", (e) => e.key?.startsWith("neon.") && e.key !== PLAYS && e.key !== QUICK_LAST && draw());
		on(window, "pageshow", (e) => e.persisted && draw());
		return () => {
			for (const f of off) f();
			near?.disconnect();
			seen?.disconnect();
			if (root === r) root = null;
		};
	}

	NeonArcade.portal = { mount, draw, show, linkOf, soloLink, tapLink, genreLink, GENRES, meta, parseQuery, matches, quickPool, quickPick, extFilterable };
})();
