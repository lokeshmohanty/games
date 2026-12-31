// lib/solo-boards-ui.js — the public boards of single-player games (Lokesh,
// 2026-12-31; docs/accounts.md "Solo boards"), drawn in Leaderboards'
// Daily tab (lib/leaderboards.js). Open to anyone, signed out too; a
// signed-in player's own row is marked, and shown under the list when it is
// past the top 20. The data is worker/api/boards.js.
//
//   ./?page=leaderboards&tab=daily&game=<id>[&board=best][&date=YYYY-MM-DD][&variant=<v>]
//
//   NeonArcade.soloBoardsUi.draw(box, live) draws into `box`; `live()` is
//          false once the page has moved on (answers then land nowhere).

window.NeonArcade = window.NeonArcade || {};

(() => {
	const A = () => NeonArcade.account;
	const el = (tag, cls, text) => {
		const n = document.createElement(tag);
		if (cls) n.className = cls;
		if (text != null) n.textContent = text;
		return n;
	};
	const LABELS = { sudoku: "Sudoku", "five-letters": "Guess the Word", "pixel-logic": "Pixel Logic", "tile-trail": "Tile Trail", defuse: "Defuse" };
	const VARIANTS = { "5": "5×5", "10": "10×10", "15": "15×15" };
	const titleOf = (id) => LABELS[id] ?? id;
	const variantText = (v) => VARIANTS[v] ?? v.charAt(0).toUpperCase() + v.slice(1);
	const DAYS = 7;

	const pad = (n) => String(n).padStart(2, "0");
	/** A local date as the games write it ("YYYY-MM-DD"). */
	const dateOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
	/** Today and the six days before, newest first: [{ date, label }]. */
	function days(now = new Date()) {
		return Array.from({ length: DAYS }, (_, i) => {
			const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
			const nice = d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
			return { date: dateOf(d), label: i === 0 ? `Today · ${nice}` : i === 1 ? `Yesterday · ${nice}` : nice };
		});
	}
	const clock = (ms) => {
		if (ms == null) return "—";
		const s = Math.round(ms / 1000);
		return `${Math.floor(s / 60)}:${pad(s % 60)}`;
	};
	const countText = (g, n) => `${n} ${g.unit[n === 1 ? 0 : 1]}`;

	function select(label, key, options, value, onchange) {
		const s = el("select", "board-pick");
		s.setAttribute("aria-label", label);
		s.dataset[key] = "";
		for (const [v, text] of options) {
			const o = el("option", null, text);
			o.value = v;
			o.selected = v === value;
			s.append(o);
		}
		s.onchange = () => onchange(s.value);
		return s;
	}

	function row(g, r, mine) {
		const item = el("div", `item board-row${mine ? " is-you" : ""}`);
		item.dataset.player = r.id;
		const what = r.solved ? `${clock(r.ms)} · ${countText(g, r.score)}` : "not solved";
		item.append(el("span", "board-rank n", String(r.rank)), el("span", "grow line", mine ? `${r.name} (you)` : r.name), el("span", "n", what));
		return item;
	}

	function draw(box, live = () => true) {
		const q = new URLSearchParams(location.search);
		let games = [];
		const st = { game: q.get("game"), kind: q.get("board") === "best" ? "best" : "daily", date: q.get("date"), variant: q.get("variant") };
		const slot = el("div");
		const controls = el("div");
		const sec = el("section");
		box.replaceChildren(sec);
		sec.dataset.section = "solo";
		sec.append(el("h2", null, "Daily boards"), el("p", "muted", "Today's puzzle in each solo game, and the best of all time. Open to everyone; every signed-in player is listed under their account name (hide yourself in Settings)."), controls, slot);
		const remember = () => history.replaceState(history.state, "", `./?${new URLSearchParams({ page: "leaderboards", tab: "daily", game: st.game, ...(st.kind === "best" ? { board: "best" } : { date: st.date }), ...(st.variant ? { variant: st.variant } : {}) })}`);
		const week = days();
		if (!week.some((d) => d.date === st.date)) st.date = week[0].date;

		async function show(user = false) {
			const g = games.find((x) => x.id === st.game);
			if (!g) return;
			if (!g.variants.length) st.variant = "";
			else if (!g.variants.includes(st.variant)) st.variant = g.variants[0];
			// The address is written once the reader changes something, not on the first paint.
			if (user) remember();
			// Controls: game, daily | all-time, the day, the level.
			const pick = select("Game", "boardGame", games.map((x) => [x.id, titleOf(x.id)]), st.game, (v) => {
				st.game = v;
				show(true);
			});
			const seg = el("div", "row");
			for (const [k, text] of [["daily", "DAILY"], ["best", "ALL-TIME"]]) {
				const b = el("button", "party-mini board-toggle", text);
				b.type = "button";
				b.dataset.boardKind = k;
				b.setAttribute("aria-pressed", String(st.kind === k));
				b.onclick = () => {
					st.kind = k;
					show(true);
				};
				seg.append(b);
			}
			const more = el("div", "row");
			if (st.kind === "daily") more.append(select("Day", "boardDay", week.map((d) => [d.date, d.label]), st.date, (v) => ((st.date = v), show(true))));
			if (g.variants.length) more.append(select("Level", "boardVariant", g.variants.map((v) => [v, variantText(v)]), st.variant, (v) => ((st.variant = v), show(true))));
			const top = el("div", "row");
			top.append(pick);
			controls.replaceChildren(top, seg, ...(more.childElementCount ? [more] : []));
			slot.replaceChildren(el("p", "muted", "Loading…"));
			const path = `/api/boards/${encodeURIComponent(g.id)}/${st.kind}?${new URLSearchParams({ ...(st.kind === "daily" ? { date: st.date } : {}), ...(st.variant ? { variant: st.variant } : {}) })}`;
			let b;
			try {
				b = await A().api(path, { auth: !!A()?.signedIn?.() });
			} catch (err) {
				if (live() && st.game === g.id) slot.replaceChildren(el("p", "muted", `Could not load the board (${err.message}).`));
				return;
			}
			if (!live() || b.game !== st.game || b.kind !== st.kind) return;
			paint(g, b);
		}

		function paint(g, b) {
			const me = A()?.me?.id ?? null;
			const list = el("div", "board-list");
			list.dataset.boardRows = "";
			if (!b.rows.length) list.append(el("p", "muted", st.kind === "daily" ? "Nobody yet. Be the first to play it." : "No solved runs yet."));
			for (const r of b.rows) list.append(row(g, r, r.id === me));
			const kids = [list];
			if (b.you && !b.rows.some((r) => r.id === b.you.id)) {
				const gap = el("p", "muted board-gap", "…");
				kids.push(gap, row(g, b.you, true));
			}
			const note = el("p", "muted");
			note.dataset.boardNote = "";
			const how = "Solved first, then fewer " + g.unit[1] + ", then time.";
			if (!A()?.signedIn?.()) note.textContent = `${how} Sign in to be listed.`;
			else if (b.listed === false) note.textContent = `${how} You are not listed: you chose to stay off the public boards (Settings).`;
			else if (!b.you && st.kind === "daily") note.textContent = `${how} Play the daily to be on it.`;
			else note.textContent = `${how}${st.kind === "daily" ? " Your first attempt of the day counts." : ""}`;
			const head = el("h3", null, `${titleOf(g.id)}${st.variant ? ` · ${variantText(st.variant)}` : ""} · ${st.kind === "daily" ? "daily" : "all-time best"}`);
			slot.replaceChildren(head, el("p", "muted", `${b.total} ${b.total === 1 ? "player" : "players"}`), ...kids, note);
		}

		(async () => {
			slot.replaceChildren(el("p", "muted", "Loading…"));
			try {
				games = (await A().api("/api/boards", { auth: false })).games;
			} catch (err) {
				if (live()) slot.replaceChildren(el("p", "muted", `Could not load the boards (${err.message}).`));
				return;
			}
			if (!live()) return;
			if (!games.some((g) => g.id === st.game)) st.game = games[0]?.id;
			await show();
		})();
	}

	NeonArcade.soloBoardsUi = { draw, days, dateOf };
})();
