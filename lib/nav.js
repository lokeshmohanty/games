// lib/nav.js — the row at the top of the arcade's own pages (portal,
// collections, contributors, profile, add-your-game, leaderboards).
//
//   tabs   My Games · All Games · Community · Leaderboards (the boards of
//          your groups, src/views/Leaderboards.tsx, 2026-12-11; no global
//          boards). My Games and All Games were Games' sub-tabs until
//          2026-11-26 (Lokesh: "keep them separate tabs"); under Community,
//          Collections · Contributors · Recent Changes. On a narrow row
//          Leaderboards shows as a trophy, its name kept for screen readers
//          (lib/styles.css, a container query in em: index.html's static
//          first frame does the same with no script).
//   right  ⚙ Settings and you (or Sign in), then ☰: Add your game,
//          Feedback & Suggestions (src/views/Feedback.tsx), and the source
//          on GitHub, always; Settings and you too once folded. Friend
//          requests and group invitations waiting for an answer show as a
//          count on you (lib/account-ui.js incomingCount, incomingWords).
//
// Priority+ (Lokesh, 2026-12-11): when ⚙ and you do not fit beside the
// tabs they go into ☰, one at a time as the row narrows — Settings first,
// then you (fit: measured, no breakpoints; again on every resize of the row
// or a tab). On a phone both are in ☰, as everything was before. The
// count goes with you: on ☰ and your entry in it once you are folded.
// ☰ is always there, at the right end, so index.html's static first frame
// can draw it where it will stay.
//
// One row, phone and desktop alike: the buttons that used to sit above the
// tabs crowded a phone (Lokesh, 2026-11-15).
//
// A page marks where it goes with <nav data-nav data-page="mine|all|
// contributors|collections|profile|contribute|leaderboards"></nav> (mine and
// all: the portal's two tabs, src/views/Portal.tsx). Game pages and the party keep
// their "← Games" pill instead: a running game has no room for a bar.

window.NeonArcade = window.NeonArcade || {};

(() => {
	const REPO = "https://github.com/lokeshmohanty/games";
	// The views keep their own addresses (src/router.ts); ./ lands on the
	// tab the router picks (My Games once you have one, else All Games),
	// Community on its first page. index.html's static first frame draws
	// this row too, for the portal: change both together.
	// A trophy, for Leaderboards on a narrow row (lib/styles.css).
	const TROPHY =
		'<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 4h8v5a4 4 0 0 1-8 0V4zM8 6H5v1a3 3 0 0 0 3 3M16 6h3v1a3 3 0 0 1-3 3M12 13v4M8 20h8M10 17h4"/></svg>';
	const TABS = [
		["mine", "My Games", "./?page=games&tab=mine"],
		["all", "All Games", "./?page=games&tab=all"],
		["community", "Community", "./?page=collections"],
		["leaderboards", "Leaderboards", "./?page=leaderboards", TROPHY],
	];
	const SUBTABS = {
		community: [
			["collections", "Collections", "./?page=collections"],
			["contributors", "Contributors", "./?page=contributors"],
			["changes", "Recent Changes", "./?page=changes"],
		],
	};
	let menus = 0;
	const tabOf = (page) => Object.keys(SUBTABS).find((tab) => SUBTABS[tab].some(([id]) => id === page)) ?? page;
	const el = (tag, cls, text) => {
		const n = document.createElement(tag);
		if (cls) n.className = cls;
		if (text != null) n.textContent = text;
		return n;
	};
	// GitHub's mark, inline: no request, and it takes the theme's ink.
	const GITHUB =
		'<svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true" fill="currentColor"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>';
	const GEAR =
		'<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';

	/** The waiting friend requests and group invitations, `n`, as a badge on `node` (0: no badge). */
	function badge(node, n) {
		let b = node.querySelector(":scope > .site-badge");
		if (!n) return void b?.remove();
		if (!b) {
			b = el("span", "site-badge");
			node.append(b);
		}
		b.textContent = n > 9 ? "9+" : String(n);
		b.setAttribute("aria-label", NeonArcade.accountUi?.incomingWords?.() ?? `${n} friend request${n === 1 ? "" : "s"}`);
	}
	// On you, wherever you are: your chip in the row, or your entry in ☰ and
	// ☰ itself once you are folded into it.
	function badges() {
		const n = NeonArcade.accountUi?.incomingCount?.() ?? 0;
		for (const node of document.querySelectorAll(".site-menu-item.acct-me, .site-chip.acct-me")) badge(node, n);
		for (const b of document.querySelectorAll(".site-menu-btn")) {
			const me = b.parentElement.querySelector(".site-menu-item.acct-me");
			const c = me && !me.hidden ? n : 0;
			badge(b, c);
			b.setAttribute("aria-label", c ? `Menu, ${NeonArcade.accountUi?.incomingWords?.() ?? `${c} friend request${c === 1 ? "" : "s"}`}` : "Menu");
		}
	}

	function item(tag, cls, label) {
		const n = el(tag, "site-menu-item" + (cls ? ` ${cls}` : ""));
		if (tag === "button") n.type = "button";
		if (label != null) n.append(label);
		return n;
	}

	// The theme, and sound and vibration (lib/theme.js); the note on a
	// changed game in My Games (lib/changes.js); error reports (lib/errors.js).
	function settings() {
		const { body } = NeonArcade.accountUi.sheet("Settings");
		body.append(
			NeonArcade.theme.picker(),
			...(NeonArcade.settings ? [NeonArcade.settings.picker()] : []),
			...(NeonArcade.changes ? [NeonArcade.changes.picker()] : []),
			...(NeonArcade.push ? [NeonArcade.push.reminderRow()] : []),
			...(NeonArcade.dailyPing ? [NeonArcade.dailyPing.row()] : []),
			...(NeonArcade.errors ? [NeonArcade.errors.picker()] : []),
		);
	}

	// ☰'s entries, in order. Settings and you are drawn twice: `out`, their
	// form in the row, and their entry in ☰; `fold` is the order they go
	// into ☰ as the row narrows (Settings first). Add your game, Feedback &
	// Suggestions and GitHub live only in ☰ (Lokesh, 2026-12-11).
	function offers(page) {
		const entries = [];
		const outs = [];
		const pair = (fold, out, inside) => {
			out.dataset.fold = inside.dataset.fold = String(fold);
			outs.push(out);
			entries.push(inside);
		};

		const add = item("a", page === "contribute" ? "is-on" : "", "Add your game");
		add.href = "./?page=contribute";
		entries.push(add);

		const look = el("button", "site-icon-btn site-settings");
		look.type = "button";
		look.innerHTML = GEAR;
		look.setAttribute("aria-label", "Settings");
		look.title = "Settings";
		look.onclick = settings;
		const lookIn = item("button", "acct-theme", "Settings");
		lookIn.onclick = settings;
		pair(0, look, lookIn);

		const A = NeonArcade.account;
		if (A?.me || A?.signedIn()) {
			const chip = el("a", "site-out site-chip acct-me" + (page === "profile" ? " is-on" : ""));
			const me = item("a", "acct-me" + (page === "profile" ? " is-on" : ""));
			for (const n of [chip, me]) {
				n.href = "./?page=profile";
				if (page === "profile") n.setAttribute("aria-current", "page");
				if (A.me?.avatar) {
					const img = el("img");
					img.src = A.me.avatar;
					img.alt = "";
					img.referrerPolicy = "no-referrer";
					n.append(img);
				}
				n.append(el("span", "site-menu-name", A.me ? A.me.name : "Profile"));
			}
			pair(1, chip, me);
		} else if (A) {
			const sign = el("button", "site-out site-chip acct-signin", "Sign in");
			sign.type = "button";
			const signIn = item("button", "acct-signin", "Sign in");
			sign.onclick = signIn.onclick = () => NeonArcade.accountUi?.signInChooser();
			pair(1, sign, signIn);
		}

		// To GitHub, pre-filled: src/views/Feedback.tsx (the game's own 💬
		// sheet stays in the party).
		const say = item("a", page === "feedback" ? "is-on" : "", "Feedback & Suggestions");
		say.href = "./?page=feedback";
		entries.push(say);

		const gh = item("a", "site-menu-gh");
		gh.href = REPO;
		gh.target = "_blank";
		gh.rel = "noopener";
		gh.innerHTML = GITHUB;
		gh.append("Source on GitHub");
		entries.push(gh);
		for (const n of entries) if (n.classList.contains("is-on")) n.setAttribute("aria-current", "page");
		return { entries, outs };
	}

	// The ☰ button and its list: the entries of `offers` (Settings and you
	// only while folded). It closes on a choice, a tap outside, or Esc, and gives focus
	// back to the button.
	function menu(offered) {
		const wrap = el("div", "site-menu");
		const btn = el("button", "site-menu-btn");
		btn.type = "button";
		btn.setAttribute("aria-expanded", "false");
		btn.setAttribute("aria-label", "Menu");
		btn.title = "Menu";
		btn.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>';
		const list = el("div", "site-menu-list");
		list.id = `site-menu-${++menus}`;
		btn.setAttribute("aria-controls", list.id);
		list.hidden = true;
		list.append(...offered.entries);

		// A tap outside only closes the list: the click it ends is dropped, so
		// it never also opens the game card or follows the link under it (one
		// tap opens a card, 2026-11-18). On window, in capture, so it runs
		// before every document listener (the router's links among them).
		// Disarmed when no click is coming: the press became a scroll
		// (pointercancel), or a moment passed.
		const swallow = (e) => {
			e.preventDefault();
			e.stopImmediatePropagation();
			disarm();
		};
		const disarm = () => {
			removeEventListener("click", swallow, true);
			removeEventListener("pointercancel", disarm, true);
		};
		const outside = (e) => {
			if (wrap.contains(e.target)) return;
			set(false);
			// Only a primary press ends in a click: a right-click outside
			// closes the list and arms nothing (review, 2026-11-19).
			if (e.button !== 0) return;
			addEventListener("click", swallow, true);
			addEventListener("pointercancel", disarm, true);
			setTimeout(disarm, 600);
		};
		const esc = (e) => {
			if (e.key !== "Escape") return;
			set(false);
			btn.focus();
		};
		function set(open) {
			list.hidden = !open;
			btn.setAttribute("aria-expanded", String(open));
			wrap.classList.toggle("is-open", open);
			const how = open ? "addEventListener" : "removeEventListener";
			document[how]("pointerdown", outside, true);
			document[how]("keydown", esc);
			if (open) list.querySelector(".site-menu-item:not([hidden])")?.focus();
		}
		btn.onclick = () => set(list.hidden);
		// A choice closes the list first; a sheet it opens takes the focus.
		list.addEventListener("click", (e) => e.target.closest(".site-menu-item") && set(false));
		wrap.append(btn, list);
		return wrap;
	}

	// Each link in a listitem of its own, so it is still announced as a link.
	function tabRow(cls, entries, on) {
		const t = el("div", cls);
		t.setAttribute("role", "list");
		for (const [id, label, href, icon] of entries) {
			const li = el("span");
			li.setAttribute("role", "listitem");
			const a = el("a", (cls === "site-tabs" ? "site-tab" : "site-subtab") + (id === on ? " is-on" : ""), icon ? null : label);
			// A short form for a narrow row: the icon, the name kept for
			// screen readers (lib/styles.css .site-tab-label).
			if (icon) {
				a.innerHTML = icon;
				a.firstChild.classList.add("site-tab-icon");
				a.append(el("span", "site-tab-label", label));
				a.setAttribute("aria-label", label);
			}
			a.href = href;
			a.dataset.tab = id;
			if (id === on) a.setAttribute("aria-current", "page");
			li.append(a);
			t.append(li);
		}
		return t;
	}

	// Tabs wider than their column scroll sideways (lib/styles.css), with no
	// scrollbar: a fade on each side that hides a tab says there is more
	// (a phone's larger text; review of PR #27, 2026-11-26).
	function edges(t) {
		const more = t.scrollWidth - t.clientWidth;
		t.classList.toggle("fade-start", more > 1 && t.scrollLeft > 1);
		t.classList.toggle("fade-end", more > 1 && t.scrollLeft < more - 1);
	}
	// The lit tab in view, centred so neither fade covers it.
	function reveal(t) {
		const lit = t.querySelector(".is-on");
		if (lit && t.scrollWidth > t.clientWidth) {
			const s = t.getBoundingClientRect();
			const l = lit.getBoundingClientRect();
			t.scrollLeft += l.left - s.left - (s.width - l.width) / 2;
		}
		edges(t);
	}
	// Fold the right of the row into ☰, one at a time (the lowest `fold`
	// first), until the tabs fit beside what is left; all of them folded
	// when even that leaves the tabs too wide (they scroll, above).
	// Synchronous, so nothing is ever painted unfitted.
	function fold(row, k) {
		for (const n of row.querySelectorAll("[data-fold]")) {
			const folded = Number(n.dataset.fold) < k;
			n.hidden = n.classList.contains("site-menu-item") ? !folded : folded;
		}
		row.dataset.folded = String(k);
	}
	function fit(row) {
		const tabs = row.querySelector(".site-tabs");
		const all = row.querySelectorAll(".site-end > [data-fold]").length;
		let k = 0;
		for (; k < all; k++) {
			fold(row, k);
			if (tabs.scrollWidth <= tabs.clientWidth) break;
		}
		if (k === all) fold(row, all);
		reveal(tabs);
	}
	// A new width, or the webfont arriving and widening the labels: again.
	// Watched: the row (its width) and each tab (a font); not the strip,
	// whose width fit itself changes.
	const sizes =
		typeof ResizeObserver === "function"
			? new ResizeObserver((seen) => {
					for (const row of new Set(seen.map((e) => e.target.closest(".site-row")))) if (row?.isConnected) fit(row);
					badges();
				})
			: null;

	// Recent Changes newer than this device last saw (Lokesh, 2026-12-08:
	// "dot until seen"): a dot on Community and on its Recent Changes tab.
	// What is seen is lib/changes.js's: a first visit has seen everything so
	// far, and a page filtered to one game sees only that game's entries.
	const changesNew = () => !!NeonArcade.changes?.anyNew();
	/** Recent Changes opened: everything in it is seen. */
	function changesSeen(shown = true) {
		NeonArcade.changes?.markSeen(shown);
		draw();
	}
	function dots(nav) {
		if (!changesNew()) return;
		for (const a of nav.querySelectorAll('.site-tab[data-tab="community"], .site-subtab[data-tab="changes"]')) {
			const dot = el("span", "site-dot");
			dot.setAttribute("aria-hidden", "true");
			a.append(dot, el("span", "visually-hidden", ", new changes"));
		}
	}

	function draw() {
		sizes?.disconnect();
		for (const nav of document.querySelectorAll("[data-nav]")) {
			const page = nav.dataset.page ?? "";
			nav.setAttribute("aria-label", "Arcade");
			const row = el("div", "site-row");
			const offered = offers(page);
			const end = el("div", "site-end");
			end.append(...offered.outs, menu(offered));
			row.append(tabRow("site-tabs", TABS, tabOf(page)), end);
			nav.replaceChildren(row);
			const subs = SUBTABS[tabOf(page)];
			if (subs) nav.append(tabRow("site-subtabs", subs, page));
			dots(nav);
			const tabs = row.firstChild;
			tabs.addEventListener("scroll", () => edges(tabs), { passive: true });
			for (const n of [row, ...tabs.querySelectorAll(".site-tab")]) sizes?.observe(n);
			fit(row);
		}
		badges();
	}

	NeonArcade.nav = { draw, REPO, changesSeen };
	document.addEventListener("DOMContentLoaded", () => {
		draw();
		NeonArcade.account?.onChange(draw);
	});
	// A new friends list: only the counts change, so an open menu stays open.
	document.addEventListener("neon:friends", badges);
})();
