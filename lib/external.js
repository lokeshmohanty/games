// lib/external.js — the player for another site's game (External Games,
// Lokesh 2026-12-10; docs/external-games.md).
//
// ./?page=external&id=<id> (src/views/External.tsx) frames the site named in
// src/external.json (NeonArcade.EXTERNAL, mode "frame") over the whole
// screen: the visual viewport's height (a phone's address bar comes and
// goes), clear of the notch. Over it, one small control pill: back to the
// arcade, full screen (and landscape, where the phone allows it), UI: Fit /
// 1:1, ★ (a favourite "ext:<id>": My Games, synced like any star;
// 2026-12-11), and the game on its own site. The pill folds away after 6 s
// on a touch screen, leaving its handle.
//
// A site whose sign-in cannot work in a frame (`signin` in its entry: florr's
// Discord sign-in sends the whole page to discord.com, which refuses to be
// framed, and a framed site's storage is kept apart from its own) plays here
// as a guest; Sign in ↗ opens it on its own site, where the sign-in works and
// the site keeps it (Lokesh 2026-12-18: "Frame + sign-in link"). A site that
// signs in with a passkey too (`passkey`) gets the frame's leave to ask for
// one (publickey-credentials-get/create, for the site's own origin only):
// signed in once on its own site with a passkey added there, Sign in with
// Passkey works in the frame, with the arcade's Fit and full screen, and the
// frame's storage keeps it from then on.
//
// Fit draws the site at a desktop's width (FIT_WIDTH) scaled down to the
// screen, for the sites made for a wide screen (orientation "landscape"):
// their UI otherwise falls off a phone's edge. It is the default for those,
// only on a screen narrower than FIT_WIDTH; the toggle switches it either way.
//
// Nothing here is precached or cached: offline, the page says the game needs
// the internet and loads it once the browser is back online.

window.NeonArcade = window.NeonArcade || {};

(() => {
	const FIT_WIDTH = 960;
	const COLLAPSE_MS = 6000;
	// Scripts and storage on its own origin; its sign-in popups (florr) outside
	// the sandbox; forms; pointer lock for the shooters.
	const SANDBOX = "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms allow-pointer-lock";
	const ALLOW = "fullscreen; autoplay; gamepad; clipboard-write";
	// No allowlist: the frame's own origin only, never a page it navigates to.
	const PASSKEY = "publickey-credentials-get; publickey-credentials-create";

	const el = (tag, cls, text) => {
		const n = document.createElement(tag);
		if (cls) n.className = cls;
		if (text != null) n.textContent = text;
		return n;
	};
	const find = (id) => (NeonArcade.EXTERNAL ?? []).find((x) => x.id === id && x.mode === "frame") ?? null;
	const touch = () => matchMedia("(hover: none)").matches;
	// The sites whose sign-in word was put away (OK, or Sign in ↗ tapped): once is enough.
	const SIGNIN_KEY = "neon.ext.signin";
	const signinSeen = () => {
		try {
			return JSON.parse(localStorage.getItem(SIGNIN_KEY) ?? "[]");
		} catch {
			return [];
		}
	};
	const signinDone = (id) => {
		try {
			const seen = signinSeen();
			if (!seen.includes(id)) localStorage.setItem(SIGNIN_KEY, JSON.stringify([...seen, id]));
		} catch {}
	};
	/** A link to the site itself, in a new tab (an installed app: the browser). */
	const outLink = (href, cls, text) => {
		const a = el("a", cls, text);
		a.href = href;
		a.target = "_blank";
		a.rel = "noopener noreferrer";
		return a;
	};

	/** A way back to All Games, where External Games are listed. */
	const backLink = (text, cls) => {
		const a = el("a", cls, text);
		a.href = "./?page=games&tab=all";
		return a;
	};

	/**
	 * Draw the player for site `id` into `root`: at `join`, a party lobby's
	 * link (lib/party.js), when the site's own pattern takes it, else at its
	 * address. Returns the cleanup: the view mounts again for another id, and
	 * every listener and timer goes with it.
	 */
	function mount(root, id, join = null) {
		const off = [];
		const on = (target, type, fn, opts) => {
			target.addEventListener(type, fn, opts);
			off.push(() => target.removeEventListener(type, fn, opts));
		};
		const cleanup = () => {
			for (const f of off) f();
			if (document.fullscreenElement && root.contains(document.fullscreenElement)) document.exitFullscreen?.().catch(() => {});
			root.replaceChildren();
		};
		const site = find(id);
		root.replaceChildren();
		if (!site) {
			const box = el("div", "ext-missing");
			box.append(el("p", "", "That game is not on the arcade's list."), backLink("← All Games", "neon-btn neon-btn--accent"));
			root.append(box);
			return cleanup;
		}
		document.title = `${site.title} — Arcade Games`;
		const src = (join && NeonArcade.joinLink?.(site, join) === join ? join : null) ?? site.url;

		const stage = el("div", "ext-stage");
		const box = el("div", "ext-box");
		const frame = document.createElement("iframe");
		frame.className = "ext-frame";
		frame.title = site.title;
		frame.setAttribute("sandbox", SANDBOX);
		frame.setAttribute("allow", site.passkey ? `${ALLOW}; ${PASSKEY}` : ALLOW);
		frame.allowFullscreen = true;
		box.append(frame);

		const offline = el("div", "ext-offline");
		offline.hidden = true;
		offline.append(el("p", "", `${site.title} needs the internet. It loads here when you are back online.`), backLink("← All Games", "neon-btn neon-btn--accent"));

		// The control pill: its handle, then the controls it folds away.
		const pill = el("div", "ext-pill");
		const handle = el("button", "ext-handle", "☰");
		handle.type = "button";
		handle.setAttribute("aria-label", "Game controls");
		const items = el("div", "ext-items");
		items.id = "ext-items";
		handle.setAttribute("aria-controls", items.id);
		const back = backLink("← Arcade", "ext-btn ext-back");
		const full = el("button", "ext-btn ext-full", "⛶ Full screen");
		full.type = "button";
		full.hidden = !document.fullscreenEnabled;
		const fitBtn = el("button", "ext-btn ext-fit");
		fitBtn.type = "button";
		// ★: this site in My Games (lib/stats.js favId.external).
		const favId = NeonArcade.stats?.favId.external(site.id) ?? `ext:${site.id}`;
		const fav = el("button", "ext-btn ext-fav");
		fav.type = "button";
		fav.hidden = !NeonArcade.stats;
		const paintFav = () => {
			const on = !!NeonArcade.stats?.isFav(favId);
			fav.textContent = on ? "★" : "☆";
			fav.setAttribute("aria-pressed", String(on));
			fav.title = on ? `Remove ${site.title} from My Games` : `Add ${site.title} to My Games`;
			fav.setAttribute("aria-label", fav.title);
		};
		paintFav();
		const own = outLink(site.url, "ext-btn ext-site", "Open on site ↗");
		// Sign in ↗: the site on its own, where its sign-in works (`signin`).
		const signin = site.signin ? outLink(site.url, "ext-btn ext-signin", "Sign in ↗") : null;
		if (signin) {
			signin.title = site.passkey ? `Sign in to ${site.title} with ${site.signin} on its own site and add a passkey there; then Sign in with Passkey here.` : `Sign in to ${site.title} with ${site.signin}: it opens on its own site. Here you play as a guest.`;
			signin.setAttribute("aria-label", signin.title);
		}
		items.append(back, fav, full, fitBtn, ...(signin ? [signin] : []), own);
		pill.append(handle, items);

		// A gentle word, one at a time: turn the phone sideways (a wide-screen
		// game held upright), where to sign in (`signin`, any screen), or the
		// site's own note (a touch screen). Never blocking; OK puts each away.
		const hint = el("div", "ext-hint");
		hint.setAttribute("role", "status");
		const hintText = el("p");
		const hintGo = site.signin ? outLink(site.url, "ext-btn ext-hint-go", "SIGN IN ↗") : null;
		const ok = el("button", "ext-btn ext-hint-ok", "OK");
		ok.type = "button";
		hint.append(hintText, ...(hintGo ? [hintGo] : []), ok);
		hint.hidden = true;

		stage.append(box, offline, pill, hint);
		root.append(stage);

		// ---------------------------------------------------------- layout
		let fit = site.orientation === "landscape";
		const gone = new Set(site.signin && signinSeen().includes(site.id) ? ["signin"] : []);
		let shown = null;
		function layout() {
			// The visual viewport: what is on screen under a phone's address bar.
			const vv = window.visualViewport;
			stage.style.setProperty("--ext-h", `${Math.round(vv?.height ?? innerHeight)}px`);
			const w = box.clientWidth;
			const h = box.clientHeight;
			const narrow = w > 0 && w < FIT_WIDTH;
			fitBtn.hidden = !narrow;
			fitBtn.textContent = fit ? "UI: Fit" : "UI: 1:1";
			fitBtn.setAttribute("aria-pressed", String(fit));
			if (fit && narrow) {
				const s = w / FIT_WIDTH;
				frame.style.width = `${FIT_WIDTH}px`;
				frame.style.height = `${h / s}px`;
				frame.style.transform = `scale(${s})`;
				stage.dataset.fit = "1";
			} else {
				frame.style.width = "100%";
				frame.style.height = "100%";
				frame.style.transform = "none";
				stage.dataset.fit = "0";
			}
			const upright = innerHeight > innerWidth;
			const words = [
				["sideways", site.orientation === "landscape" && upright && touch() && "Turn your phone sideways: this game is made for a wide screen."],
				["signin", site.signin && (site.passkey ? `Sign in with ${site.signin} works only on ${site.title} itself: sign in there once and add a passkey, then use Sign in with Passkey here.` : `Sign in with ${site.signin} works only on ${site.title} itself. Here you play as a guest.`)],
				["note", touch() && site.note],
			].find(([key, text]) => text && !gone.has(key));
			shown = words?.[0] ?? null;
			hintText.textContent = words?.[1] ?? "";
			if (hintGo) hintGo.hidden = shown !== "signin";
			hint.hidden = !words;
		}
		on(window, "resize", layout);
		if (window.visualViewport) on(window.visualViewport, "resize", layout);
		on(window, "orientationchange", layout);
		const putAway = (key) => {
			if (!key) return;
			gone.add(key);
			if (key === "signin") signinDone(site.id);
			layout();
		};
		on(ok, "click", () => putAway(shown));
		if (hintGo) on(hintGo, "click", () => putAway("signin"));
		if (signin) on(signin, "click", () => putAway("signin"));
		on(fav, "click", () => {
			const now = NeonArcade.stats.toggleFav(favId);
			NeonArcade.toast?.(now ? `${site.title} is in My Games.` : `${site.title} is no longer a favourite.`);
		});
		off.push(NeonArcade.stats?.onChange((what) => what === "favs" && paintFav()) ?? (() => {}));
		on(fitBtn, "click", () => {
			fit = !fit;
			layout();
		});

		// ---------------------------------------------------------- the pill
		let timer = 0;
		const setOpen = (open) => {
			pill.dataset.open = open ? "1" : "0";
			items.hidden = !open;
			handle.setAttribute("aria-expanded", String(open));
			handle.textContent = open ? "×" : "☰";
		};
		setOpen(true);
		on(handle, "click", () => {
			clearTimeout(timer);
			setOpen(pill.dataset.open !== "1");
		});
		if (touch()) timer = setTimeout(() => setOpen(false), COLLAPSE_MS);
		off.push(() => clearTimeout(timer));

		// Full screen on the stage, then landscape where the phone lets a page
		// lock it (Android Chrome); either refused is fine.
		on(full, "click", async () => {
			try {
				if (document.fullscreenElement) return void (await document.exitFullscreen());
				await stage.requestFullscreen({ navigationUI: "hide" });
				await screen.orientation?.lock?.("landscape");
			} catch {}
		});
		on(document, "fullscreenchange", () => {
			full.textContent = document.fullscreenElement ? "⛶ Exit full screen" : "⛶ Full screen";
			layout();
		});

		// ---------------------------------------------------------- online
		const load = () => {
			offline.hidden = navigator.onLine;
			box.hidden = !navigator.onLine;
			if (navigator.onLine && !frame.getAttribute("src")) frame.src = src;
			layout();
		};
		on(window, "online", load);
		load();
		return cleanup;
	}

	NeonArcade.external = { mount, FIT_WIDTH };
})();
