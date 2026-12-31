// lib/leaderboards.js — Leaderboards, the nav's fourth tab (Lokesh,
// 2026-12-11): two tabs. GROUPS: the boards of the groups you are in — no
// global board of matches: a group is a few people you play with
// (docs/accounts.md "The group's leaderboard"; casual, not competitive).
// DAILY (2026-12-31): the public boards of the solo daily puzzles, open to
// anyone (lib/solo-boards-ui.js; docs/accounts.md "Solo boards").
//
//   ./?page=leaderboards             Daily, unless a group is in the address or
//                                    this device remembers one (then Groups)
//   ./?page=leaderboards&tab=daily&game=<id>…   the daily boards
//   ./?page=leaderboards&group=<id>  that group's
//
// Groups, signed out: what it is, and SIGN IN. Signed in with no group: make one or
// join one (lib/group-board.js forms), then its board. With groups: a
// picker, the board with its SOLO BESTS toggle (lib/group-board.js board),
// INVITE FRIENDS, and a link to the group's page on the profile.
//
//   NeonArcade.leaderboardsPage.mount(root) → cleanup
//                              draws into root's [data-leaderboards];
//                              src/views/Leaderboards.tsx.

window.NeonArcade = window.NeonArcade || {};

(() => {
	const A = () => NeonArcade.account;
	const B = () => NeonArcade.groupBoard;
	const LAST = "neon.board.group";
	let ctx = null;
	const current = (c) => c === ctx;
	const TABS = [["daily", "DAILY"], ["groups", "GROUPS"]];
	const el = (tag, cls, text) => {
		const n = document.createElement(tag);
		if (cls) n.className = cls;
		if (text != null) n.textContent = text;
		return n;
	};
	const section = (key, title, ...kids) => {
		const s = el("section");
		s.dataset.section = key;
		s.append(el("h2", null, title), ...kids);
		return s;
	};
	const remembered = () => {
		try {
			return localStorage.getItem(LAST);
		} catch {
			return null;
		}
	};
	const remember = (id) => {
		try {
			localStorage.setItem(LAST, id);
		} catch {}
	};
	/** The address names the group shown, in place (not a navigation). */
	const name = (id) => history.replaceState(history.state, "", `./?${new URLSearchParams({ page: "leaderboards", group: id })}`);

	function signedOut(box) {
		const sign = el("button", "neon-btn neon-btn--accent", "SIGN IN");
		sign.type = "button";
		sign.onclick = () => NeonArcade.accountUi?.signInChooser("Sign in to see your groups' leaderboards: who wins most in the games you play together, and everyone's personal bests.");
		const row = el("div", "row");
		row.append(sign);
		box.replaceChildren(
			section(
				"signin",
				"Your groups' leaderboards",
				el("p", null, "Make a group with the people you play with — friends, family, the lunch table — and see who wins most in the games you play together, and everyone's personal bests. Only your groups: there is no board of strangers."),
				row,
			),
		);
	}

	function noGroups(c, box) {
		box.replaceChildren(
			section(
				"start",
				"Start a group",
				el("p", null, "A leaderboard is a group's: a few people you play with. Make one and share its code, or join one with a code someone gave you."),
				...B().forms((g) => {
					remember(g.id);
					name(g.id);
					if (current(c)) drawGroups(c);
				}),
			),
		);
	}

	function boards(c, box, groups, id) {
		const g = groups.find((x) => x.id === id) ?? groups[0];
		remember(g.id);
		const pick = el("select", "board-pick");
		pick.setAttribute("aria-label", "Group");
		pick.dataset.groupPick = "";
		for (const x of groups) {
			const o = el("option", null, x.name);
			o.value = x.id;
			o.selected = x.id === g.id;
			pick.append(o);
		}
		const open = el("a", "board-open", "Group page →");
		const point = (id) => (open.href = `./?page=profile&group=${encodeURIComponent(id)}`);
		point(g.id);
		const row = el("div", "row");
		row.append(pick, open);
		const slot = el("div");
		// INVITE FRIENDS for the group shown (lib/group-board.js inviteButton).
		const invite = el("div", "row");
		const show = (id) => {
			remember(id);
			point(id);
			invite.replaceChildren(B().inviteButton(id, groups.find((x) => x.id === id)?.name ?? ""));
			slot.replaceChildren(B().board(`/api/groups/${encodeURIComponent(id)}`, A().me.id));
		};
		pick.onchange = () => {
			name(pick.value);
			show(pick.value);
		};
		show(g.id);
		box.replaceChildren(
			section("pick", groups.length === 1 ? "Your group" : "Your groups", row, invite),
			slot,
			section("more", "Another group", ...B().forms((n) => {
				remember(n.id);
				name(n.id);
				if (current(c)) drawGroups(c);
			})),
		);
	}

	async function drawGroups(c) {
		const box = c.box;
		if (A()?.signedIn() && !A().me) await A().load();
		if (!current(c)) return;
		if (!A()?.me) return signedOut(box);
		box.replaceChildren(el("p", "muted", "Loading…"));
		let groups;
		try {
			groups = (await A().api("/api/groups")).groups;
		} catch (err) {
			if (current(c)) box.replaceChildren(el("p", "muted", `Could not load your groups (${err.message}).`));
			return;
		}
		if (!current(c)) return;
		if (!groups.length) return noGroups(c, box);
		boards(c, box, groups, new URLSearchParams(location.search).get("group") ?? remembered());
	}

	/** The tabs, then the one chosen: Groups when the address or this device names a group, else Daily. */
	function draw(c) {
		const q = new URLSearchParams(location.search);
		let tab = q.get("tab");
		if (!TABS.some(([k]) => k === tab)) tab = q.get("group") || remembered() ? "groups" : "daily";
		const bar = el("div", "row board-tabs");
		bar.setAttribute("role", "group");
		bar.setAttribute("aria-label", "Boards");
		for (const [k, text] of TABS) {
			const b = el("button", "party-mini board-toggle", text);
			b.type = "button";
			b.dataset.tab = k;
			b.setAttribute("aria-pressed", String(k === tab));
			b.onclick = () => {
				history.replaceState(history.state, "", `./?${new URLSearchParams({ page: "leaderboards", tab: k })}`);
				draw(c);
			};
			bar.append(b);
		}
		const slot = el("div");
		c.box = slot;
		c.root.replaceChildren(bar, slot);
		if (tab === "daily") NeonArcade.soloBoardsUi.draw(slot, () => current(c) && c.box === slot);
		else drawGroups(c);
	}

	/** Draw into `root`'s [data-leaderboards]; → cleanup. */
	function mount(root) {
		const c = (ctx = { root: root.querySelector("[data-leaderboards]"), box: null });
		draw(c);
		return () => {
			if (current(c)) ctx = null;
		};
	}

	NeonArcade.leaderboardsPage = { mount };
})();
