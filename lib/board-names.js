// lib/board-names.js — who a leaderboard row is (Lokesh, 2027-01-01): names
// are not unique (1–24 characters, editable), so two players called "Alex"
// must not look alike on a board. Shared by every board that ranks players by
// name — the public solo boards (lib/solo-boards-ui.js) and a group's
// (lib/group-board.js). docs/accounts.md "Who a board row is".
//
//   NeonArcade.boardNames.tags(players) → Map<id, tag>: a tag only for a
//          player whose name another player of the SAME board shares (names
//          compared trimmed, whitespace collapsed, NFKC, case-folded, so
//          look-alikes collide). The tag is the first 4 characters of the
//          account id, uppercased, lengthened until the clashing ids differ.
//          Unique names get none. Pure: no DOM, tested in node.
//   NeonArcade.boardNames.row({ rank, p, me, tag, value }) → <a class="item
//          board-row"> to the player's public profile (./?page=profile&u=<id>;
//          your own id opens your own): avatar, name (ellipsized, the tag and
//          "(you)" kept), result; named for a screen reader.

window.NeonArcade = window.NeonArcade || {};

(() => {
	const TAG_MIN = 4;
	/** A name as the board compares it: "  ALEX  b" and "Alex B" are one. */
	const norm = (s) => String(s ?? "").normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
	/** An id as its tag reads: letters and digits only, uppercase. */
	const plain = (id) => String(id ?? "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();

	function tags(players) {
		const byName = new Map();
		const seen = new Set();
		for (const p of players) {
			if (!p || seen.has(p.id)) continue; // one player twice (a row and "you") is not a clash
			seen.add(p.id);
			const k = norm(p.name);
			if (!byName.has(k)) byName.set(k, []);
			byName.get(k).push(plain(p.id));
		}
		const out = new Map();
		for (const [, ids] of byName) {
			if (ids.length < 2) continue;
			let n = TAG_MIN;
			const longest = Math.max(...ids.map((i) => i.length));
			while (n < longest && new Set(ids.map((i) => i.slice(0, n))).size < ids.length) n++;
			for (const id of ids) out.set(id, `#${id.slice(0, n)}`);
		}
		// Keyed by the real id: tags() saw the plain ones, so map them back.
		const real = new Map();
		for (const p of players) if (p && out.has(plain(p.id))) real.set(p.id, out.get(plain(p.id)));
		return real;
	}

	if (typeof document === "undefined") {
		NeonArcade.boardNames = { tags, norm };
		return;
	}

	const el = (tag, cls, text) => {
		const n = document.createElement(tag);
		if (cls) n.className = cls;
		if (text != null) n.textContent = text;
		return n;
	};
	/** A fixed-size avatar: the initial is always there, the picture covers it (no shift, no broken icon). */
	function avatar(p) {
		const box = el("span", "bn-av");
		box.dataset.initial = ([...String(p.name ?? "").trim()][0] ?? "?").toUpperCase();
		box.setAttribute("aria-hidden", "true");
		if (typeof p.avatar === "string" && /^https:\/\//i.test(p.avatar)) {
			const img = el("img");
			img.alt = "";
			img.loading = "lazy";
			img.decoding = "async";
			img.referrerPolicy = "no-referrer";
			img.onerror = () => img.remove();
			img.src = p.avatar;
			box.append(img);
		}
		return box;
	}
	function row({ rank, p, me, tag = "", value }) {
		const mine = p.id === me;
		const a = el("a", `item board-row${mine ? " is-you" : ""}`);
		a.href = `./?page=profile&u=${encodeURIComponent(p.id)}`;
		a.dataset.player = p.id;
		a.setAttribute("aria-label", `${p.name}${tag ? ` ${tag}` : ""}${mine ? " (you)" : ""}, place ${rank}, ${value}. Open profile`);
		const who = el("span", "grow bn-who");
		who.append(el("span", "bn-name", p.name));
		if (tag) who.append(el("span", "bn-tag", ` · ${tag}`));
		if (mine) who.append(el("span", "bn-you", " (you)"));
		a.append(el("span", "board-rank n", String(rank)), avatar(p), who, el("span", "n", value));
		return a;
	}

	NeonArcade.boardNames = { tags, norm, row };
})();
