// sdk/v2/runtime.js — the frame's end of the SDK v2 protocol.
//
// A game runs in a sandboxed frame (lib/bridge.js: no same-origin, no
// network), and what it may say to the party is a list of messages,
// sdk/v2/protocol.json, not a JavaScript object. Anything that can
// post a message can be a game: this file is the JavaScript end, and the
// adapters for Rust, C, Go and Python sit on top of it. docs/sdk-v2.md
// explains each message.
//
// The shell inlines this file ahead of the game's own scripts and then posts
// `{ t: "neon:port" }` to the window with a MessagePort (and, on a first cold
// visit, `{ t: "neon:fonts" }` once the fonts arrive: below). From then on:
//
//   arcade.on("msg", (m) => …)            every message of a type → off()
//   arcade.on("*", (m) => …)              every message (a dispatch-style game)
//   arcade.send("send", { ch, d, to })    fire and forget
//   await arcade.request("ask", { text }) a request; its reply, or throws err
//   arcade.answer("takeOver", (m) => ok)  answer the shell's own requests
//   arcade.wasm                           a WASM game's module bytes (also init.wasm)
//   await arcade.init                     the `init` message
//   arcade.party                          { self, host, members }, kept current
//   arcade.seatColors(ids)                each seat's player colour, an index into
//                                         theme.players: their pick, never two alike
//
// and a few one-liners over the same wire, for the commonest needs:
//
//   arcade.channel(ch, (d, from) => …)    listen + filter `msg` → { send(d, to?) }
//   arcade.isHost()  arcade.ready()  arcade.result(r)  arcade.toast(text)
//   arcade.settings                       { sound, haptics }: the player's switches, kept current
//   arcade.setSettings({ sound })         ask the page to change them (a game's own 🔊)
//   arcade.haptic(ms)                     a buzz (ms, or a pattern), unless vibration is off
//   await arcade.cover(name, { color })   people on one phone: "Pass to <name>" over the
//                                         game until they tap (true); arcade.uncover() drops it
//
// Layer 2, managed state: `arcade.managed(rules)`, `arcade.act(a)`,
// `arcade.input(i)`, `arcade.on("view", …)`, `arcade.idle()`, `arcade.seat`
// and `arcade.shared` (a phone that plays several seats: whose view it shows,
// and all of them; docs/sdk-v2.md "People on the host's phone"), and
// data-arcade-* bindings for a game written as markup (lib/sdk-managed.js
// runs the rest).
//
// Messages the game posts before the port arrives wait in an outbox. A
// handler added after `init` arrived still gets `init` (on("init") replays it).
// The theme is applied to <html> here, so a DOM game's CSS variables follow
// the page; canvases and other languages read `init.theme` / `theme.set`.

(() => {
	const V = 2;
	let port = null;
	let seq = 0;
	let initMsg = null;
	let viewSeq = 0; // the newest view's `seq`, for `idle`
	const outbox = [];
	const handlers = new Map(); // t -> Set(fn)
	const answers = new Map(); // t -> fn, for the shell's requests
	const waiting = new Map(); // id -> { ok, fail }
	let resolveInit;

	const post = (msg, transfer) => {
		const m = { v: V, ...msg };
		if (port) port.postMessage(m, transfer ?? []);
		else outbox.push([m, transfer]);
	};

	// `data-mode` is what shows (light or dark), as on the page: lib/theme.css
	// has a block for each. `theme.mode` is what the player picked, and
	// "system" (Paper's default) matched no block, so the frame fell back to
	// Paper light under a dark page (Lokesh's phone, 2026-11-15).
	const applyTheme = (theme) => {
		if (!theme) return;
		arcade.theme = theme;
		document.documentElement.dataset.theme = theme.name;
		document.documentElement.dataset.mode = theme.dark ? "dark" : "light";
	};

	const emit = (m) => {
		for (const fn of [...(handlers.get(m.t) ?? []), ...(handlers.get("*") ?? [])]) {
			try {
				fn(m);
			} catch (err) {
				console.error(`arcade: a "${m.t}" handler threw`, err);
			}
		}
	};

	async function onShell(e) {
		const m = e.data;
		if (!m || m.v !== V || typeof m.t !== "string") return;
		switch (m.t) {
			case "reply": {
				const w = waiting.get(m.re);
				waiting.delete(m.re);
				if (w) m.ok ? w.ok(m) : w.fail(new Error(m.err ?? "refused"));
				return;
			}
			case "init":
				initMsg = m;
				arcade.party = m.party;
				takeColors(m.party);
				arcade.wasm = m.wasm ?? null;
				applyTheme(m.theme);
				if (m.settings && typeof m.settings === "object") arcade.settings = { ...arcade.settings, ...m.settings };
				resolveInit(m);
				break;
			case "settings.set":
				if (m.settings && typeof m.settings === "object") arcade.settings = { ...arcade.settings, ...m.settings };
				break;
			case "roster":
				arcade.party = m.party;
				takeColors(m.party);
				break;
			case "view":
				if (m.colors && typeof m.colors === "object") Object.assign(arcade.colors, m.colors);
				// A phone shared by people beside its player: whose view this is, and every seat it plays.
				arcade.seat = typeof m.seat === "string" ? m.seat : null;
				arcade.shared = Array.isArray(m.shared) ? m.shared : [];
				break;
			case "theme.set":
				applyTheme(m.theme);
				break;
		}
		if (typeof m.id === "number" && m.t !== "reply") {
			// The shell's request (takeOver): answered by the game, or refused.
			// A game that hears everything ("*") and has no answer registered
			// sends its own `reply` (re: m.id); the shell times out without one.
			// An answer is a boolean (ok), or an object of reply fields.
			const fn = answers.get(m.t);
			if (!fn && handlers.get("*")?.size) return emit(m);
			let out = false;
			try {
				out = fn ? await fn(m) : false;
			} catch (err) {
				console.error(`arcade: answering "${m.t}" threw`, err);
			}
			post(out && typeof out === "object" ? { ok: true, ...out, t: "reply", re: m.id } : { t: "reply", re: m.id, ok: !!out });
		}
		emit(m);
	}

	// Each player's colour, as the party settled it (docs/sdk-v2.md "Seat
	// colours"): `color` on the roster's members, `colors` on a managed view.
	const takeColors = (party) => {
		for (const m of party?.members ?? []) if (Number.isInteger(m?.color)) arcade.colors[m.id] = m.color;
	};
	const arcade = {
		version: V,
		party: null,
		/** id → player colour (an index into `theme.players`), kept current. */
		colors: {},
		/**
		 * The colours to draw `ids` (seats, in order) in, as indices into
		 * `theme.players`: each player's own where the party sent one, and
		 * no two alike — a seat without one (an older shell, a seat the
		 * party does not know) takes its own place's, or the next free.
		 */
		seatColors(ids, size = 8) {
			const out = [];
			const used = new Set();
			ids.forEach((id) => {
				const c = arcade.colors[id];
				const ok = Number.isInteger(c) && c >= 0 && c < size && !used.has(c);
				out.push(ok ? c : null);
				if (ok) used.add(c);
			});
			return out.map((c, i) => {
				if (c !== null) return c;
				let k = i % size;
				for (let n = 0; used.has(k) && n < size; n++) k = (k + 1) % size;
				used.add(k);
				return k;
			});
		},
		wasm: null,
		/** The page's theme as values (protocol.json `theme`), kept current. */
		theme: null,
		/** Sound and vibration, as the player set them on the page (an older shell sends none: both on). */
		settings: { sound: true, haptics: true },
		init: new Promise((r) => (resolveInit = r)),
		on(t, fn) {
			if (!handlers.has(t)) handlers.set(t, new Set());
			handlers.get(t).add(fn);
			if (t === "init" && initMsg) queueMicrotask(() => fn(initMsg));
			return () => handlers.get(t)?.delete(fn);
		},
		send(t, fields = {}, transfer) {
			post({ ...fields, t }, transfer);
		},
		request(t, fields = {}, transfer) {
			return new Promise((ok, fail) => {
				const id = ++seq;
				waiting.set(id, { ok, fail });
				post({ ...fields, t, id }, transfer);
			});
		},
		answer(t, fn) {
			answers.set(t, fn);
		},

		// -- one-liners over the wire ------------------------------------------
		isHost: () => !!arcade.party && arcade.party.host === arcade.party.self,
		ready: () => post({ t: "ready" }),
		result: (r) => post({ t: "result", r }),
		toast: (text, kind = "") => post({ t: "toast", text: String(text).slice(0, 200), kind }),
		setSettings: (patch) => post({ t: "settings.change", settings: { ...patch } }),
		haptic: (ms) => arcade.settings.haptics !== false && post({ t: "haptic", ms }),
		/**
		 * The pass-the-phone cover (a game with manifest "sameDevice"): "Pass
		 * to <name>" over the game, opaque, until they tap — true then, false
		 * if it was dropped first. `color`: their seat's, an index into
		 * theme.players. A managed "private" game gets it without asking.
		 */
		cover: (name, { color } = {}) =>
			arcade.request("cover", { name: String(name).slice(0, 24), ...(Number.isInteger(color) ? { color } : {}) }).then((r) => r?.tapped === true),
		uncover: () => post({ t: "cover", name: null }),
		/** A managed view's seat on a phone that plays several (`view.seat`); null otherwise. */
		seat: null,
		/** Every seat a shared phone plays, its player's among them (`view.shared`); [] otherwise. */
		shared: [],
		channel(ch, onMessage) {
			post({ t: "listen", ch });
			const off = arcade.on("msg", (m) => m.ch === ch && onMessage?.(m.d, m.from));
			return {
				send: (d, to) => post(to ? { t: "send", ch, d, to } : { t: "send", ch, d }),
				emitAs: (bot, d, to) => post(to ? { t: "emitAs", bot, ch, d, to } : { t: "emitAs", bot, ch, d }),
				off,
			};
		},
		/** For tests: a game may set `arcade.debug = () => ({ … })`. */
		debug: null,

		// -- Layer 2: managed state (lib/sdk-managed.js) -----------------------
		/**
		 * Hand the platform your rules: { init, apply, view, turn, bot, result,
		 * snapshot, restore, tick?, skip? } (docs/sdk-v2.md "Managed state").
		 * The platform calls them on the host and sends each phone its view;
		 * render it in `arcade.on("view", (m) => draw(m.state))`. Says `ready`.
		 */
		managed(rules) {
			arcade.answer("rules", async (m) => {
				const out = [];
				for (const c of Array.isArray(m.calls) ? m.calls : []) {
					const fn = rules[c?.fn];
					try {
						// skip and leave are optional: a game without them declines.
						if (typeof fn !== "function") out.push(c?.fn === "skip" || c?.fn === "leave" ? { v: false } : { err: `no rule "${c?.fn}"` });
						else out.push({ v: (await fn.call(rules, c)) ?? null });
					} catch (err) {
						out.push({ err: String(err?.message ?? err) });
					}
				}
				return { out };
			});
			arcade.init.then(() => post({ t: "ready" }));
		},
		/**
		 * Managed rules behind one function of strings, for a language compiled
		 * to WebAssembly (or Python): `dispatch('{"fn":"apply","action":…,"by":…}')`
		 * returns the call's outcome as JSON, `{"v": …}` or `{"err": "…"}`
		 * (protocol.json `rulesCall` / `rulesOut`). Every adapter's glue is this.
		 */
		managedJson(dispatch) {
			const rules = {};
			for (const fn of ["init", "apply", "tick", "view", "turn", "bot", "result", "snapshot", "restore", "skip", "leave"]) {
				rules[fn] = (c) => {
					const out = JSON.parse(dispatch(JSON.stringify(c)));
					if (out && typeof out === "object" && "err" in out) throw new Error(out.err);
					return out?.v ?? null;
				};
			}
			arcade.managed(rules);
		},
		/** This player's move: applied on the host by `apply({ action, by })`. */
		act: (a) => post({ t: "act", a }),
		/** A ticking game: this player's latest input (latest wins). */
		input: (i) => post({ t: "input", i }),
		/** The last view this phone was sent (null before the first). */
		view: null,
		/**
		 * This phone has finished showing the latest view (its animation is
		 * over, or there was none). Once a game says it, the end card waits
		 * for it after the final move, at most a few seconds.
		 */
		idle: () => post({ t: "idle", seq: viewSeq }),
	};
	window.arcade = arcade;

	// The HTML/CSS lane: a managed game's markup binds to its view without
	// code. `data-arcade-act='{"i":4}'` on a button sends that action;
	// `data-arcade-text="board.3"` shows that path of the view;
	// `data-arcade-show="mine"` shows the element while that path is truthy;
	// `data-arcade-class="cls:path"` toggles a class;
	// `data-arcade-attr="data-mark:board.3"` sets an attribute to that path's
	// value, for CSS to style (`[data-mark="1"]::after { content: "X" }`).
	const at = (v, path) => path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), v);
	const ATTR_OK = /^(?:data-[\w-]+|aria-[\w-]+|value|title|alt|disabled|hidden|checked|role|tabindex)$/i;
	const bind = (v) => {
		for (const el of document.querySelectorAll("[data-arcade-text]")) {
			const x = at(v, el.dataset.arcadeText);
			el.textContent = x == null ? "" : String(x);
		}
		for (const el of document.querySelectorAll("[data-arcade-show]")) el.hidden = !at(v, el.dataset.arcadeShow);
		for (const el of document.querySelectorAll("[data-arcade-attr]")) {
			for (const pair of el.dataset.arcadeAttr.split(/\s+/)) {
				const [name, path] = pair.split(":");
				// Only attributes that cannot run code or load anything: a view can
				// carry a player's text, and href/src/srcdoc would let it be a
				// javascript: URL on everyone's phone (review, 2026-11-14).
				if (!name || !path || !ATTR_OK.test(name)) continue;
				const x = at(v, path);
				if (x == null) el.removeAttribute(name);
				else el.setAttribute(name, String(x));
			}
		}
		for (const el of document.querySelectorAll("[data-arcade-class]")) {
			for (const pair of el.dataset.arcadeClass.split(/\s+/)) {
				const [cls, path] = pair.split(":");
				if (cls && path) el.classList.toggle(cls, !!at(v, path));
			}
		}
	};
	arcade.on("view", (m) => {
		arcade.view = m.state;
		if (Number.isInteger(m.seq)) viewSeq = m.seq;
		bind(m.state);
	});
	addEventListener("click", (e) => {
		const el = e.target.closest?.("[data-arcade-act]");
		if (!el || el.disabled) return;
		try {
			arcade.act(JSON.parse(el.dataset.arcadeAct));
		} catch (err) {
			console.error("arcade: data-arcade-act is not JSON", err);
		}
	});

	// The tests reach a running game through `window.__game.handle.debug()`
	// (scripts/serve.mjs gameFrame). It appears once
	// the game has its `init`.
	arcade.init.then(() => {
		window.__game = { handle: { debug: () => arcade.debug?.() ?? null } };
	});

	// The fonts a first cold visit opened the frame without (lib/bridge.js
	// finishParts): the shell posts their @font-face rules, data: URLs inlined,
	// once they have downloaded. The text swaps to them (font-display: swap);
	// once they are loaded, the theme is announced again (`theme.set`, the
	// same values), so a canvas that drew text in the fallback font redraws,
	// and a `resize` is dispatched, so a game that measured its layout in the
	// fallback font (a board sized from the room its text leaves) measures
	// again.
	// The frame still fetches nothing: the fonts arrive as data.
	addEventListener("message", (e) => {
		if (e.source !== parent || e.data?.t !== "neon:fonts" || typeof e.data.css !== "string") return;
		const style = document.createElement("style");
		style.textContent = e.data.css;
		(document.head ?? document.documentElement).append(style);
		const faces = [...document.fonts].filter((f) => f.status !== "loaded");
		Promise.all(faces.map((f) => f.load().catch(() => {}))).then(() => {
			if (arcade.theme) emit({ v: V, t: "theme.set", theme: arcade.theme });
			dispatchEvent(new Event("resize"));
		});
	});

	// The shell sends the port once, as the frame's first message. Anything
	// else posted to the window (another frame, an extension) is ignored.
	addEventListener("message", function take(e) {
		if (e.source !== parent || e.data?.t !== "neon:port" || !e.ports[0]) return;
		removeEventListener("message", take);
		port = e.ports[0];
		port.onmessage = onShell;
		port.postMessage({ v: V, t: "hello", sdk: V, runtime: document.documentElement.dataset.runtime || "js", features: [] });
		for (const [m, transfer] of outbox.splice(0)) port.postMessage(m, transfer ?? []);
	});
})();
