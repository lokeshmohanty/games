// lib/my-games.js — My Games' ADD A GAME picker and the shortcut form
// (Lokesh, 2026-12-11; docs/accounts.md "Favourites and shortcuts").
//
// ADD A GAME (src/views/Portal.tsx [data-add-games]) opens a sheet listing
// every game: the arcade's (NeonArcade.CATALOG) and the External Games
// (NeonArcade.EXTERNAL), each a checkbox — the ones already in My Games come
// checked, so unchecking takes one out. The search and the tag chips are All
// Games' own (lib/game-filter.js parseQuery / pass / chipRow); an External
// Game is found by its name and line here too (lib/portal.js extFilterable),
// though All Games' search leaves them out. DONE applies the lot at once:
// adding is starring (lib/stats.js favs, "ext:<id>" for a site), so it syncs
// with the account like any ★.
//
// "Add a shortcut to another game", at the top of the list, turns the sheet
// into the shortcut form: a name and a web address, kept on this device
// (lib/stats.js saveShortcut: http(s) only, 40-character names, 24 at most,
// one per address) and synced when signed in (lib/account.js). A shortcut's
// ⋯ on My Games opens the same form to rename, change or remove it.
//
// The sheets are lib/account-ui.js's (a modal <dialog>: focus stays inside,
// Esc closes); full height on a phone.

window.NeonArcade = window.NeonArcade || {};

(() => {
	const S = () => NeonArcade.stats;
	const GF = () => NeonArcade.gameFilter;
	const UI = () => NeonArcade.accountUi;
	const el = (tag, cls, text) => {
		const n = document.createElement(tag);
		if (cls) n.className = cls;
		if (text != null) n.textContent = text;
		return n;
	};
	const button = (cls, text, onClick, type = "button") => {
		const b = el("button", cls, text);
		b.type = type;
		if (onClick) b.addEventListener("click", onClick);
		return b;
	};
	let uid = 0;

	/**
	 * The shortcut form: name and address, its refusal said under them.
	 * `was`: the address of the one being changed (REMOVE shows), else a new
	 * one. `done(saved)` after a save or a removal; `cancel()` otherwise.
	 */
	function shortcutForm({ was = null, done, cancel }) {
		const n = ++uid;
		const old = was ? (S()?.shortcuts() ?? []).find((x) => x.url === was) : null;
		const form = el("form", "sc-form");
		form.noValidate = true;
		const nameLabel = el("label", "sc-label", "Name");
		nameLabel.htmlFor = `sc-name-${n}`;
		const name = el("input", "sc-field");
		name.id = nameLabel.htmlFor;
		name.name = "name";
		name.maxLength = S()?.SHORTCUT_NAME_MAX ?? 40;
		name.autocomplete = "off";
		name.placeholder = "Optional: the site's name";
		name.value = old?.name ?? "";
		const urlLabel = el("label", "sc-label", "Web address");
		urlLabel.htmlFor = `sc-url-${n}`;
		const url = el("input", "sc-field");
		url.id = urlLabel.htmlFor;
		url.name = "url";
		url.type = "url";
		url.inputMode = "url";
		url.autocomplete = "off";
		url.spellcheck = false;
		url.setAttribute("autocapitalize", "none");
		url.setAttribute("enterkeyhint", "done");
		url.placeholder = "https://…";
		url.value = old?.url ?? "";
		const error = el("p", "sc-error");
		error.id = `sc-error-${n}`;
		error.setAttribute("role", "alert");
		url.setAttribute("aria-describedby", error.id);
		const say = el("p", "neon-sheet-small", "Opens in a new tab. Only you see your shortcuts.");
		const row = el("div", "lobby-row sc-actions");
		if (old) {
			row.append(
				button("neon-btn neon-btn--danger sc-remove", "REMOVE", async () => {
					const ok = await UI().confirm(`Remove ${old.name} from your shortcuts?`, { ok: "REMOVE" });
					if (!ok) return;
					S()?.removeShortcut(old.url);
					NeonArcade.toast?.(`${old.name} is no longer a shortcut.`);
					done(null);
				}),
			);
		}
		row.append(button("neon-btn sc-cancel", "CANCEL", () => cancel()), button("neon-btn neon-btn--accent sc-save", old ? "SAVE" : "ADD SHORTCUT", null, "submit"));
		form.append(nameLabel, name, urlLabel, url, error, row, say);
		const clear = () => {
			error.textContent = "";
			url.removeAttribute("aria-invalid");
		};
		name.addEventListener("input", clear);
		url.addEventListener("input", clear);
		form.addEventListener("submit", (e) => {
			e.preventDefault();
			const r = S()?.saveShortcut(name.value, url.value, old?.url ?? null) ?? { error: "Shortcuts are not available here." };
			if (r.error) {
				error.textContent = r.error;
				url.setAttribute("aria-invalid", "true");
				url.focus();
				return;
			}
			NeonArcade.toast?.(old ? `${r.name} saved.` : `${r.name} is in My Games.`, "good");
			done(r);
		});
		return { form, focus: () => (old ? name : url).focus() };
	}

	/** ⋯ on a shortcut's card: the form, to rename, change or remove it. */
	function editShortcut(was, opener = null) {
		if (!(S()?.shortcuts() ?? []).some((x) => x.url === was)) return;
		const { dialog, body } = UI().sheet("Your shortcut");
		dialog.classList.add("sc-sheet");
		const close = () => dialog.close();
		const f = shortcutForm({ was, done: close, cancel: close });
		body.append(f.form);
		f.focus();
		dialog.addEventListener("close", () => opener?.isConnected && opener.focus());
	}

	/** A picker row: a checkbox, its picture (a poster, or the site's emoji), name and a line. */
	function row(id, title, line, art, checked) {
		const label = el("label", "add-game-row");
		label.dataset.pick = id;
		const box = el("input", "add-game-check");
		box.type = "checkbox";
		box.value = id;
		box.checked = checked;
		const pic = el("span", "add-game-art");
		pic.setAttribute("aria-hidden", "true");
		if (art.poster) {
			const img = el("img");
			img.alt = "";
			img.loading = "lazy";
			img.decoding = "async";
			img.src = art.poster;
			img.onerror = () => img.remove();
			pic.append(img);
		} else pic.textContent = art.glyph ?? "🎮";
		const text = el("span", "add-game-text");
		text.append(el("span", "add-game-name", title), el("span", "add-game-line", line));
		label.append(box, pic, text);
		return label;
	}

	/** ADD A GAME: every game and site, checked when in My Games; DONE applies. */
	function picker(opener = null) {
		const games = [...(NeonArcade.CATALOG ?? [])].sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }));
		const sites = NeonArcade.EXTERNAL ?? [];
		const P = NeonArcade.portal;
		const favs = S()?.favs() ?? [];
		const ids = new Set([...games.map((g) => g.id), ...sites.map((x) => `ext:${x.id}`)]);
		const before = new Set(favs.filter((f) => ids.has(f)));
		const chosen = new Set(before);
		let chips = [];

		const { dialog, body } = UI().sheet("Add games to My Games");
		dialog.classList.add("add-games");
		const h2 = dialog.querySelector(".neon-sheet-head h2");
		h2.id = `add-games-title-${++uid}`;
		dialog.setAttribute("aria-labelledby", h2.id);
		dialog.addEventListener("close", () => opener?.isConnected && opener.focus());

		// The list view: the search and chips over the rows, DONE under them.
		const view = el("div", "add-games-view");
		const tools = el("div", "add-games-tools");
		tools.setAttribute("role", "search");
		const search = el("input", "add-games-search");
		search.type = "search";
		search.placeholder = "Search games and sites";
		search.setAttribute("aria-label", "Search games and sites");
		search.autocomplete = "off";
		search.spellcheck = false;
		const chipRow = GF().chipRow(games, chips, (on) => {
			chips = on;
			filter();
		});
		tools.append(search, chipRow);

		const list = el("div", "add-games-list");
		list.setAttribute("role", "group");
		list.setAttribute("aria-labelledby", h2.id);
		const toShortcut = button("add-games-shortcut", "+ Add a shortcut to another game", () => showForm());
		const arcadeHead = el("h3", "add-games-head", "Arcade games");
		const arcadeRows = games.map((g) => row(g.id, g.title, P?.meta?.(g) ?? "", { poster: g.poster }, chosen.has(g.id)));
		const sitesHead = el("h3", "add-games-head", "On other sites");
		const siteRows = sites.map((x) => row(`ext:${x.id}`, x.title, x.mode === "tab" ? `${x.blurb} Opens in a new tab.` : x.blurb, { glyph: x.emoji }, chosen.has(`ext:${x.id}`)));
		const none = el("p", "add-games-none", "Nothing matches that. Add it as a shortcut instead.");
		none.hidden = true;
		list.append(toShortcut, arcadeHead, ...arcadeRows, sitesHead, ...siteRows, none);

		const foot = el("div", "lobby-row add-games-foot");
		const done = button("neon-btn neon-btn--accent add-games-done", "DONE", apply);
		foot.append(button("neon-btn add-games-cancel", "CANCEL", () => dialog.close()), done);
		view.append(tools, list, foot);
		body.append(view);

		list.addEventListener("change", (e) => {
			const box = e.target.closest?.(".add-game-check");
			if (!box) return;
			if (box.checked) chosen.add(box.value);
			else chosen.delete(box.value);
			paintDone();
		});
		search.addEventListener("input", filter);

		function changes() {
			const add = [...chosen].filter((id) => !before.has(id));
			const drop = [...before].filter((id) => !chosen.has(id));
			return { add, drop };
		}
		function paintDone() {
			const { add, drop } = changes();
			done.textContent = add.length && !drop.length ? `ADD (${add.length})` : add.length + drop.length ? `DONE (${add.length + drop.length})` : "DONE";
		}
		function filter() {
			const terms = GF().parseQuery(search.value);
			let shown = 0;
			for (const [i, g] of games.entries()) {
				const hit = GF().pass(g, terms, chips);
				arcadeRows[i].hidden = !hit;
				if (hit) shown++;
			}
			arcadeHead.hidden = !arcadeRows.some((r) => !r.hidden);
			// A site has no tags: a chip on puts them away; a word finds them.
			for (const [i, x] of sites.entries()) {
				const hit = !chips.length && GF().matches(P.extFilterable(x), terms);
				siteRows[i].hidden = !hit;
				if (hit) shown++;
			}
			sitesHead.hidden = !siteRows.some((r) => !r.hidden);
			none.hidden = shown > 0;
		}
		function apply() {
			const { add, drop } = changes();
			if (add.length || drop.length) {
				const gone = new Set(drop);
				S()?.setFavs([...(S()?.favs() ?? []).filter((f) => !gone.has(f)), ...add]);
				const say = [add.length && `${add.length} added to My Games`, drop.length && `${drop.length} taken out`].filter(Boolean).join(", ");
				NeonArcade.toast?.(`${say}.`, "good");
			}
			dialog.close();
		}

		// The shortcut form, in place of the list (what is checked stays).
		function showForm() {
			const back = () => {
				f.form.remove();
				view.hidden = false;
				toShortcut.focus();
			};
			const f = shortcutForm({ done: back, cancel: back });
			view.hidden = true;
			body.append(f.form);
			f.focus();
		}

		paintDone();
		filter();
		return dialog;
	}

	NeonArcade.myGames = { picker, editShortcut, shortcutForm };
})();
