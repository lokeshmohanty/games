// lib/feedback-page.js — Feedback & Suggestions (Lokesh, 2026-12-11): ☰'s
// entry, and "Suggest or report on GitHub ↗" in a game's 💬 sheet. The
// player says what it is about (the arcade, or a game), what kind (a
// suggestion, or something broken), a title and the text; CONTINUE ON
// GITHUB opens the right repository's own new-issue or new-discussion page
// with it filled in. Nothing is posted by the arcade: the player posts it,
// as themselves (the 💬 sheet's in-app discussion stays as it was).
//
//   ./?page=feedback              about the arcade
//   ./?page=feedback&game=<id>    about that game (preselected)
//
// Where it goes:
//   the arcade, or one of this repo's games   lokeshmohanty/games
//   a community game                          its catalog entry's `repo`
//   something broken                          an issue
//   a suggestion                              a discussion where the repo has
//                                             Discussions (DISCUSSIONS), else
//                                             an issue labelled enhancement
// GitHub ignores `labels` from someone who cannot triage the repo: the
// "Suggestion:" title says it either way.
//
//   NeonArcade.feedbackLink({ game, kind, title, body, env }) → { url, repo,
//          where: "discussion"|"issue", category, cut }   (pure; test-portal)
//   NeonArcade.feedbackPage.mount(root) → cleanup     src/views/Feedback.tsx

window.NeonArcade = window.NeonArcade || {};

(() => {
	const HOME = "lokeshmohanty/games";
	// Repositories with Discussions, and the category a suggestion goes in.
	// Checked 2026-12-11 (gh api graphql hasDiscussionsEnabled): web-games,
	// card-games and locale-chess have none, so theirs are issues. A repo
	// that turns them on gets a line here.
	const DISCUSSIONS = { [HOME]: { arcade: "ideas", game: "game-feedback" } };
	// GitHub answers 414 past about 8 KB of address: the text is cut to fit.
	const MAX_URL = 7000;
	const CUT = "\n\n[…cut to fit the link: paste the rest here]";

	/** "owner/name" of a GitHub URL, or null. */
	const repoOf = (url) => {
		const m = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url ?? "");
		return m ? `${m[1]}/${m[2]}` : null;
	};

	/**
	 * The GitHub page to open. game: a catalog entry ({ id, title, repo }) or
	 * null for the arcade; kind: "idea" | "bug"; env: lines added at the end
	 * of the body (device, versions).
	 */
	function feedbackLink({ game = null, kind = "idea", title = "", body = "", env = [] }) {
		const repo = (game && repoOf(game.repo)) || HOME;
		const disc = kind === "idea" ? DISCUSSIONS[repo] : null;
		const category = disc ? (game ? disc.game : disc.arcade) : null;
		const where = category ? "discussion" : "issue";
		// A repository with more than one game: say which in the title.
		const head = `${kind === "idea" && !category ? "Suggestion: " : ""}${game ? `${game.title}: ` : ""}`;
		const t = `${head}${title.trim() || (kind === "bug" ? "Something's broken" : "A suggestion")}`;
		const tail = env.length ? `\n\n---\n${env.join("\n")}` : "";
		const build = (text, cut) => {
			// %20, not URLSearchParams' "+": a space either way, read anywhere.
			const q = [
				...(category ? [["category", category]] : []),
				["title", t],
				["body", `${text}${cut ? CUT : ""}${tail}`],
				...(category ? [] : [["labels", kind === "bug" ? "bug" : "enhancement"]]),
			];
			return `https://github.com/${repo}/${category ? "discussions" : "issues"}/new?${q.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&")}`;
		};
		let chars = Array.from(body.trim()); // whole characters: an emoji is never split
		let url = build(chars.join(""), false);
		let cut = false;
		while (url.length > MAX_URL && chars.length) {
			cut = true;
			chars = chars.slice(0, Math.max(0, chars.length - Math.max(1, Math.ceil((url.length - MAX_URL) / 12))));
			url = build(chars.join(""), true);
		}
		return { url, repo, where, category, cut };
	}

	// ------------------------------------------------------------ the page

	const el = (tag, cls, text) => {
		const n = document.createElement(tag);
		if (cls) n.className = cls;
		if (text != null) n.textContent = text;
		return n;
	};
	const TEMPLATE = "What happened?\n\n\nWhat did you expect?\n\n\nHow to make it happen again:\n1. ";
	let version = null;
	/** The arcade's build (sw.js VERSION), once; null where there is none. */
	const arcadeVersion = () =>
		(version ??= fetch("sw.js")
			.then((r) => (r.ok ? r.text() : ""))
			.then((t) => /const VERSION = "([^"]+)"/.exec(t)?.[1] ?? null)
			.catch(() => null));
	const games = () => [...(NeonArcade.CATALOG ?? [])].sort((a, b) => a.title.localeCompare(b.title));
	/** The pinned commit of a community game's repo (CONTRIBUTORS pins). */
	const pinOf = (g) => {
		for (const c of NeonArcade.CONTRIBUTORS ?? []) if (c.pins?.[g.repo]) return c.pins[g.repo].slice(0, 7);
		return null;
	};

	let ctx = null;
	function mount(root) {
		const c = (ctx = {});
		const box = root.querySelector("[data-feedback]");
		const want = new URLSearchParams(location.search).get("game");
		let ver = null;

		// What it is about: the arcade, or a game (a filter over the list).
		const find = el("input", "fb-find");
		find.type = "search";
		find.placeholder = "Find a game";
		find.setAttribute("aria-label", "Find a game");
		const about = el("select", "fb-about");
		about.setAttribute("aria-label", "About");
		about.dataset.about = "";
		const fill = () => {
			const q = find.value.trim().toLowerCase();
			const was = about.value || want || "";
			const keep = (g) => !q || g.title.toLowerCase().includes(q) || g.id.toLowerCase().includes(q) || g.id === was;
			const arcade = el("option", null, "The arcade (platform)");
			arcade.value = "";
			about.replaceChildren(arcade, ...games().filter(keep).map((g) => {
				const o = el("option", null, g.title);
				o.value = g.id;
				return o;
			}));
			about.value = [...about.options].some((o) => o.value === was) ? was : "";
		};
		find.oninput = () => {
			fill();
			// One match: chosen.
			if (about.options.length === 2 && find.value.trim()) about.value = about.options[1].value;
			paint();
		};
		about.onchange = paint;

		// The kind: two radios.
		const kinds = el("fieldset", "fb-kinds");
		kinds.append(el("legend", null, "What kind?"));
		const radios = {};
		for (const [k, label] of [["idea", "Suggestion / feedback"], ["bug", "Something's broken"]]) {
			const l = el("label", "fb-kind");
			const r = el("input");
			r.type = "radio";
			r.name = "fb-kind";
			r.value = k;
			r.checked = k === "idea";
			r.onchange = () => {
				// The bug template, while the text is empty or still the template.
				if (k === "bug" && !text.value.trim()) text.value = TEMPLATE;
				if (k === "idea" && text.value === TEMPLATE) text.value = "";
				paint();
			};
			radios[k] = r;
			l.append(r, el("span", null, label));
			kinds.append(l);
		}

		const title = el("input", "fb-title");
		title.type = "text";
		title.maxLength = 120;
		title.placeholder = "A short title";
		title.setAttribute("aria-label", "Title");
		const text = el("textarea", "fb-body-input");
		text.rows = 8;
		text.placeholder = "Say it in your own words.";
		text.setAttribute("aria-label", "Your feedback");
		title.oninput = text.oninput = paint;

		const added = el("p", "muted fb-added");
		const where = el("p", "muted fb-where");
		const go = el("a", "neon-btn neon-btn--accent fb-go", "CONTINUE ON GITHUB");
		go.target = "_blank";
		go.rel = "noopener";
		go.dataset.go = "";
		go.onclick = (e) => {
			if (title.value.trim()) return;
			e.preventDefault();
			title.focus();
			NeonArcade.toast?.("Give it a title first.", "warn");
		};

		function kind() {
			return radios.bug.checked ? "bug" : "idea";
		}
		function env(game) {
			if (kind() !== "bug") return [];
			const pin = game && pinOf(game);
			return [
				`About: ${game ? `${game.title} (${game.id})` : "the arcade"}`,
				`Device / browser: ${navigator.userAgent}`,
				`Arcade: ${location.origin}${location.pathname}${ver ? ` · ${ver}` : ""}`,
				...(pin ? [`Game version: ${pin}`] : []),
			];
		}
		function paint() {
			if (!current(c)) return;
			const game = games().find((g) => g.id === about.value) ?? null;
			const e = env(game);
			const link = feedbackLink({ game, kind: kind(), title: title.value, body: text.value, env: e });
			go.href = link.url;
			added.textContent = e.length ? `Added for you at the end: ${e.map((l) => l.split(": ")[0].toLowerCase()).join(", ")}.` : "";
			added.hidden = !e.length;
			where.textContent =
				link.where === "discussion"
					? `Opens a new discussion on ${link.repo}, filled in: you post it from your GitHub account.`
					: `Opens a new issue on ${link.repo}, filled in${kind() === "idea" ? " (it has no Discussions, so a suggestion is an issue there)" : ""}: you post it from your GitHub account.`;
			if (link.cut) where.textContent += " Your text is too long for one link: the end is cut, paste it in there.";
		}
		const current = (x) => x === ctx;

		const field = (label, ...kids) => {
			const s = el("section");
			s.append(el("h2", null, label), ...kids);
			return s;
		};
		const aboutRow = el("div", "row");
		aboutRow.append(find, about);
		const goRow = el("div", "row");
		goRow.append(go);
		box.replaceChildren(
			el("p", null, "Tell the people who make it — an idea, a wish, or something that went wrong. It goes to the game's (or the arcade's) page on GitHub, where everyone can see and answer it."),
			field("About", aboutRow),
			field("Kind", kinds),
			field("Your words", title, text, added),
			where,
			goRow,
		);
		fill();
		paint();
		// The community games arrive after the first paint; the build too.
		NeonArcade.catalogs?.then(() => {
			fill();
			paint();
		});
		arcadeVersion().then((v) => {
			ver = v;
			paint();
		});
		return () => {
			if (current(c)) ctx = null;
		};
	}

	NeonArcade.feedbackLink = feedbackLink;
	NeonArcade.feedbackPage = { mount };
})();
