// lib/group-board.js — a group's leaderboard, and the two forms that make
// or join a group: drawn by the profile (lib/profile.js: your groups, a
// group's page) and by Leaderboards (lib/leaderboards.js).
//
//   NeonArcade.groupBoard.board(base, me) → <section data-section="board">
//          base: "/api/groups/<id>"; me: your account id (your rows marked)
//   NeonArcade.groupBoard.forms(done)     → [make, join] forms; done(group)
//          once one is made or joined
//   NeonArcade.groupBoard.inviteButton(id, name) → INVITE FRIENDS: a sheet of
//          your friends not in the group yet, several picked, SEND

window.NeonArcade = window.NeonArcade || {};

(() => {
	const A = () => NeonArcade.account;
	const el = (tag, cls, text) => {
		const n = document.createElement(tag);
		if (cls) n.className = cls;
		if (text != null) n.textContent = text;
		return n;
	};
	const btn = (label, onClick, cls = "neon-btn") => {
		const b = el("button", cls, label);
		b.type = "button";
		b.onclick = onClick;
		return b;
	};
	/** A section tests and links can find: [data-section=<key>]. */
	const keyed = (key, title, ...kids) => {
		const s = el("section");
		s.append(el("h2", null, title), ...kids);
		s.dataset.section = key;
		return s;
	};
	const titleOf = (id) => [...(NeonArcade.CATALOG ?? []), ...(NeonArcade.UNLISTED ?? [])].find((c) => c.id === id)?.title ?? id;
	const toast = (t, k) => NeonArcade.toast?.(t, k);
	const fail = (err) => toast(err.message, "warn");
	const day = (t) => new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

	// The group's leaderboard (Lokesh, 2026-12-10): wins in the games two or
	// more members played together, or, with SOLO BESTS pressed, the members'
	// personal bests from their records. Only games someone played and only
	// members who played them; the group's members only (worker/api/social.js
	// groupBoard; docs/accounts.md "The group's leaderboard").

	/** Rows ranked by `key`, ties sharing a place: [[rank, item], …]. */
	const ranked = (items, key) => {
		let rank = 0;
		return items.map((x, i) => {
			if (i === 0 || key(x) !== key(items[i - 1])) rank = i + 1;
			return [rank, x];
		});
	};
	// A row: avatar, name (and a #tag where two members of the view share one,
	// lib/board-names.js), the result; a link to the member's profile.
	const boardRow = (rank, p, me, value, tags) => NeonArcade.boardNames.row({ rank, p, me, tag: tags.get(p.id), value });
	function boardGame(game, ...kids) {
		const box = el("div", "board-game");
		box.dataset.boardGame = game;
		box.append(el("h3", null, titleOf(game)), ...kids);
		return box;
	}
	/** Head-to-head games: per game, the members who played, by wins. */
	function togetherBoard(games, me) {
		const tags = NeonArcade.boardNames.tags(games.flatMap((g) => g.players));
		if (!games.length) return el("p", "muted", "Nothing yet. Play a game with two or more of you signed in, and it shows here.");
		const wrap = el("div");
		for (const g of games) {
			const rows = el("div");
			for (const [rank, p] of ranked(g.players, (x) => `${x.wins}/${x.played}`)) rows.append(boardRow(rank, p, me, `${p.wins} / ${p.played}`, tags));
			wrap.append(boardGame(g.game, el("p", "muted", `Last played ${day(g.last)}`), rows));
		}
		return wrap;
	}
	/** Solo bests: per game, each record (and each of its groups, "Best time · Hard"), the members' bests. */
	function soloBoard(games, me) {
		const R = NeonArcade.records;
		const wrap = el("div");
		const tags = NeonArcade.boardNames.tags(games.flatMap((g) => g.players));
		const worth = (v) => (v && typeof v === "object" ? v.best : v);
		for (const g of games) {
			const lists = [];
			for (const rec of R?.rulesOf(g.game).records ?? []) {
				// Each member's values, a best kept before the record had `by` moved
				// into its group (lib/achievements.js regroup), as their own panel shows it.
				const held = new Map(g.players.filter((p) => p.r?.[rec.id]?.b === rec.best).map((p) => [p.id, R.regroup(rec, p.r[rec.id].v)]));
				const groups = new Set([...held.values()].flatMap((v) => Object.keys(v)));
				for (const k of [...groups].sort()) {
					const vals = g.players
						.map((p) => ({ ...p, v: held.get(p.id)?.[k] }))
						.filter((p) => Number.isFinite(worth(p.v)))
						.sort((x, y) => (rec.best === "min" ? worth(x.v) - worth(y.v) : worth(y.v) - worth(x.v)) || x.name.localeCompare(y.name));
					if (!vals.length) continue;
					const list = el("div", "board-list");
					list.dataset.record = k ? `${rec.id}:${k}` : rec.id;
					const rows = el("div");
					for (const [rank, p] of ranked(vals, (x) => worth(x.v))) rows.append(boardRow(rank, p, me, R.shown(rec, p.v), tags));
					list.append(el("h4", null, k ? `${rec.title} · ${R.groupLabel(k, rec.by)}` : rec.title), rows);
					lists.push(list);
				}
			}
			if (lists.length) wrap.append(boardGame(g.game, ...lists));
		}
		return wrap.childElementCount ? wrap : el("p", "muted", "No records yet — yours, or your friends' in this group.");
	}
	function boardSection(base, me) {
		let solo = false;
		let data = null;
		const box = el("div", null, "…");
		const note = el("p", "muted");
		const toggle = btn("SOLO BESTS", () => {
			solo = !solo;
			paint();
		}, "party-mini board-toggle");
		toggle.dataset.boardToggle = "";
		const paint = () => {
			toggle.setAttribute("aria-pressed", String(solo));
			note.textContent = solo
				? "Each one's personal bests, from their records."
				: "Wins / played, in matches two or more of you played together.";
			box.dataset.view = solo ? "solo" : "together";
			if (data) box.replaceChildren(solo ? soloBoard(data.records ?? [], me) : togetherBoard(data.games ?? [], me));
		};
		paint();
		A()
			.api(`${base}/board`)
			.then((b) => {
				data = b;
				paint();
			})
			.catch((err) => box.replaceChildren(el("p", "muted", `Could not load it (${err.message}).`)));
		const row = el("div", "row");
		row.append(toggle);
		return keyed("board", "Leaderboard", row, note, box);
	}

	/** Make a group (a name) or join one (its code): two forms. */
	function forms(done) {
		const make = el("form", "row");
		const name = el("input");
		name.type = "text";
		name.placeholder = "New group's name";
		name.maxLength = 32;
		name.setAttribute("aria-label", "New group name");
		make.append(name, el("button", "neon-btn", "CREATE"));
		make.onsubmit = async (e) => {
			e.preventDefault();
			try {
				const g = await A().api("/api/groups", { method: "POST", body: { name: name.value } });
				toast(`Made "${g.name}" — share code ${g.code}.`, "good");
				done(g);
			} catch (err) {
				fail(err);
			}
		};
		const join = el("form", "row");
		const code = el("input");
		code.type = "text";
		code.placeholder = "A group's join code";
		code.setAttribute("aria-label", "Group join code");
		join.append(code, el("button", "neon-btn", "JOIN"));
		join.onsubmit = async (e) => {
			e.preventDefault();
			try {
				const g = await A().api("/api/groups/join", { method: "POST", body: { code: code.value } });
				toast(`Joined "${g.name}".`, "good");
				done(g);
			} catch (err) {
				fail(err);
			}
		};
		return [make, join];
	}

	// INVITE FRIENDS (Lokesh, 2026-12-11): any member picks friends who are
	// not in the group yet and sends each an invitation, which they ACCEPT
	// (joining without the code) or DECLINE — pushed to their open pages and
	// counted on ☰ like a friend request (worker/api/social.js inviteToGroup;
	// docs/accounts.md "Group invitations"). Sharing the code stays as it is.
	const UI = () => NeonArcade.accountUi;
	async function inviteSheet(id, name) {
		const { dialog, body } = UI().sheet(`Invite to ${name}`);
		body.classList.add("group-invite");
		body.append(el("p", "muted", "Loading…"));
		let friends, members;
		try {
			[friends, { members }] = await Promise.all([UI().loadFriends(true), A().api(`/api/groups/${encodeURIComponent(id)}`)]);
		} catch (err) {
			body.replaceChildren(el("p", "neon-sheet-text", `Could not load it (${err.message}).`));
			return;
		}
		const inside = new Set(members.map((m) => m.id));
		const out = (friends?.friends ?? []).filter((f) => !inside.has(f.id));
		if (!out.length) {
			body.replaceChildren(
				el("p", "neon-sheet-text", friends?.friends?.length ? "All your friends are in this group already." : "No friends yet. Add some from your profile, or share the group's code."),
			);
			return;
		}
		const picked = new Set();
		const send = btn("SEND", async () => {
			send.disabled = true;
			try {
				const { results } = await A().api(`/api/groups/${encodeURIComponent(id)}/invites`, { method: "POST", body: { to: [...picked] } });
				const n = (k) => Object.values(results).filter((v) => v === k).length;
				const said = [n("invited") && `Invited ${n("invited")}`, n("pending") && `${n("pending")} invited already`, n("member") && `${n("member")} in it already`].filter(Boolean).join(" · ");
				toast(`${said}.`, "good");
				dialog.close();
			} catch (err) {
				fail(err);
				send.disabled = false;
			}
		}, "neon-btn neon-btn--accent");
		send.dataset.inviteSend = "";
		const paint = () => {
			send.disabled = !picked.size;
			send.textContent = picked.size ? `SEND (${picked.size})` : "SEND";
		};
		const list = el("div", "group-invite-list");
		for (const f of out) {
			const row = el("label", "group-invite-row");
			row.dataset.inviteFriend = f.id;
			const box = el("input");
			box.type = "checkbox";
			box.onchange = () => {
				if (box.checked) picked.add(f.id);
				else picked.delete(f.id);
				paint();
			};
			row.append(box, el("span", "group-invite-name", f.name));
			list.append(row);
		}
		paint();
		body.replaceChildren(el("p", "neon-sheet-text", "Friends who are not in it yet. Each gets an invitation to accept — no code needed."), list, send);
	}
	function inviteButton(id, name) {
		const b = btn("INVITE FRIENDS", () => inviteSheet(id, name), "party-mini");
		b.dataset.inviteFriends = id;
		return b;
	}

	NeonArcade.groupBoard = { board: boardSection, forms, inviteButton };
})();
