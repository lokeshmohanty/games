// lib/nav.js — the row at the top of the arcade's own pages (portal,
// collections, contributors, profile, add-your-game).
//
//   tabs   My Games · All Games · Community (no Leaderboards since
//          2026-11-25: no boards; head-to-head is on the profile). My Games
//          and All Games were Games' sub-tabs until 2026-11-26 (Lokesh: "keep
//          them separate tabs"); under Community, Collections · Contributors · Recent Changes
//   ☰      a menu: Add your game, Theme, sign in — or who you are — and the
//          source on GitHub. Friend requests waiting for an answer show as a
//          count on ☰ and on your entry in it (lib/account-ui.js incomingCount).
//
// One row, phone and desktop alike: the buttons that used to sit above the
// tabs crowded a phone (Lokesh, 2026-11-15).
//
// A page marks where it goes with <nav data-nav data-page="mine|all|
// contributors|collections|profile|contribute"></nav> (mine and
// all: the portal's two tabs, src/views/Portal.tsx). Game pages and the party keep
// their "← Games" pill instead: a running game has no room for a bar.

window.NeonArcade = window.NeonArcade || {};

(() => {
	const REPO = "https://github.com/lokeshmohanty/games";
	// The views keep their own addresses (src/router.ts); ./ lands on the
	// tab the router picks (My Games once you have one, else All Games),
	// Community on its first page. index.html's static first frame draws
	// this row too, for the portal: change both together.
	const TABS = [
		["mine", "My Games", "./?page=games&tab=mine"],
		["all", "All Games", "./?page=games&tab=all"],
		["community", "Community", "./?page=collections"],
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

	/** The waiting friend requests, as a badge on `node` (none: no badge). */
	function badge(node) {
		const n = NeonArcade.accountUi?.incomingCount?.() ?? 0;
		let b = node.querySelector(":scope > .site-badge");
		if (!n) return void b?.remove();
		if (!b) {
			b = el("span", "site-badge");
			node.append(b);
		}
		b.textContent = n > 9 ? "9+" : String(n);
		b.setAttribute("aria-label", `${n} friend request${n === 1 ? "" : "s"}`);
	}
	function badges() {
		for (const n of document.querySelectorAll(".site-menu-btn, .site-menu-item.acct-me")) badge(n);
		for (const b of document.querySelectorAll(".site-menu-btn")) {
			const n = NeonArcade.accountUi?.incomingCount?.() ?? 0;
			b.setAttribute("aria-label", n ? `Menu, ${n} friend request${n === 1 ? "" : "s"}` : "Menu");
		}
	}

	function item(tag, cls, label) {
		const n = el(tag, "site-menu-item" + (cls ? ` ${cls}` : ""));
		if (tag === "button") n.type = "button";
		if (label != null) n.append(label);
		return n;
	}

	// The ☰ button and its list. It closes on a choice, a tap outside, or Esc,
	// and gives focus back to the button.
	function menu(page) {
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

		const add = item("a", page === "contribute" ? "is-on" : "", "Add your game");
		add.href = "./?page=contribute";
		// The theme, and sound and vibration (lib/theme.js).
		const look = item("button", "acct-theme", "Settings");
		look.onclick = () => {
			const { body } = NeonArcade.accountUi.sheet("Settings");
			body.append(NeonArcade.theme.picker(), ...(NeonArcade.settings ? [NeonArcade.settings.picker()] : []));
		};
		list.append(add, look);
		const A = NeonArcade.account;
		if (A?.me) {
			const me = item("a", "acct-me" + (page === "profile" ? " is-on" : ""));
			me.href = "./?page=profile";
			if (A.me.avatar) {
				const img = el("img");
				img.src = A.me.avatar;
				img.alt = "";
				img.referrerPolicy = "no-referrer";
				me.append(img);
			}
			me.append(el("span", "site-menu-name", A.me.name));
			list.append(me);
		} else if (A?.signedIn()) {
			const me = item("a", "acct-me" + (page === "profile" ? " is-on" : ""), "Profile");
			me.href = "./?page=profile";
			list.append(me);
		} else if (A) {
			const sign = item("button", "acct-signin", "Sign in");
			sign.onclick = () => NeonArcade.accountUi?.signInChooser();
			list.append(sign);
		}
		const gh = item("a", "site-menu-gh");
		gh.href = REPO;
		gh.target = "_blank";
		gh.rel = "noopener";
		gh.innerHTML = GITHUB;
		gh.append("Source on GitHub");
		list.append(gh);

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
			if (open) list.querySelector(".site-menu-item")?.focus();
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
		for (const [id, label, href] of entries) {
			const li = el("span");
			li.setAttribute("role", "listitem");
			const a = el("a", (cls === "site-tabs" ? "site-tab" : "site-subtab") + (id === on ? " is-on" : ""), label);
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
	// A new width, or the webfont arriving and widening the labels: again.
	const sizes =
		typeof ResizeObserver === "function"
			? new ResizeObserver((seen) => {
					for (const t of new Set(seen.map((e) => e.target.closest(".site-tabs")))) if (t?.isConnected) reveal(t);
				})
			: null;

	// Recent Changes newer than this device last saw (Lokesh, 2026-12-08:
	// "dot until seen"): a dot on Community and on its Recent Changes tab.
	// A first visit has seen everything so far: nothing is new to it.
	const SEEN = "neon.changes.seen";
	function changesNew() {
		const latest = NeonArcade.changesLatest;
		if (!latest) return false;
		let seen = null;
		try {
			seen = localStorage.getItem(SEEN);
			if (!seen) localStorage.setItem(SEEN, latest);
		} catch {}
		return !!seen && latest > seen;
	}
	/** Recent Changes opened: everything in it is seen. */
	function changesSeen() {
		try {
			if (NeonArcade.changesLatest) localStorage.setItem(SEEN, NeonArcade.changesLatest);
		} catch {}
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
			row.append(tabRow("site-tabs", TABS, tabOf(page)), menu(page));
			nav.replaceChildren(row);
			const subs = SUBTABS[tabOf(page)];
			if (subs) nav.append(tabRow("site-subtabs", subs, page));
			dots(nav);
			const tabs = row.firstChild;
			tabs.addEventListener("scroll", () => edges(tabs), { passive: true });
			for (const n of [tabs, ...tabs.querySelectorAll(".site-tab")]) sizes?.observe(n);
			reveal(tabs);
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
