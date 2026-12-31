// lib/sdk-host.js — the shell's end of the SDK v2 protocol.
//
// A game (manifest `sdk: 2`) runs in a sandboxed frame (lib/bridge.js builds
// it), and it talks to the party only in the messages
// sdk/v2/protocol.json lists, through sdk/v2/runtime.js or any adapter that
// speaks them. This file answers those messages, against the real party.
//
// What changed from SDK v1, removed on 2026-11-15 (docs/sdk-v2.md has the
// full catalogue):
//
//   - Nothing a game needs exists only as JavaScript inside the frame. The
//     clock (lib/rounds.js), the turn-wait banner and host pause
//     (lib/games.js), and sealing and commitments (lib/secrets.js) run HERE,
//     against the shell's room, and the frame only sends and hears messages.
//     So a game in Rust or Python gets them for free. Their channels are
//     wired as `v:<name>`, apart from the game's own `g:<name>`.
//   - The roster goes to the frame only when it changes, not on a 250 ms
//     poll. (The shell still looks every 250 ms: away and reconnecting flags
//     change without a roster event.)
//   - The theme goes as values (rgba tokens, player colours, fonts), so a
//     canvas or WASM game needs no getComputedStyle.
//   - An ArrayBuffer may sit anywhere in a channel message: it crosses into
//     the frame as a transferable and between phones as `{ $bin: base64 }`.
//   - A `runtime: "wasm"` game's module is fetched while the frame is built
//     and handed over in `init`, since the frame itself may fetch nothing.
//
// Tests and the protocol check (scripts/test-protocol.mjs) watch every
// message through `NeonArcade.sdkTrace(direction, message)` when it is set.

window.NeonArcade = window.NeonArcade || {};

(() => {
	const V = 2;
	const SVC = "v:"; // the services' own channels on the wire
	const MAX_MESSAGE = 256 * 1024; // bytes of JSON in one channel message
	const FEATURES = ["timer", "wait", "seal", "haptic", "bin", "cover"];
	// Runtimes the platform ships for a game's language (`runtime.file`).
	const RUNTIME_DIRS = { python: "sdk/pyodide/" };
	const MAX_TIMERS = 16; // open clocks per mount: each ticks in the shell
	const MAX_SEALED = 32; // sealed channels per mount
	// The party record's keys the shell's own services keep: a game may not
	// write them (net.js already guards id, name, team, bot).
	// colorWant: the player's own colour wish (docs/index.md "Player
	// colours"), set by the party screen, never by a game on their behalf.
	// pregame: the host's pre-game page (lib/party.js); rulesOpen: this
	// person has the game's rules open (docs/sdk-v2.md "Rules"), which a
	// game may read on the roster but never write.
	// gameOptions: the host's options for the game started (docs/sdk-v2.md "Options").
	const SHELL_META = new Set(["pk", "away", "reconnecting", "colorWant", "pregame", "rulesOpen", "gameOptions"]);

	// -- binary ---------------------------------------------------------------

	const toBase64 = (bytes) => {
		let s = "";
		for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
		return btoa(s);
	};
	const fromBase64 = (str) => {
		const bin = atob(str);
		const out = new Uint8Array(bin.length);
		for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
		return out.buffer;
	};
	/** For the wire between phones: every ArrayBuffer (or view) → { $bin }. */
	const binOut = (v) => {
		if (v instanceof ArrayBuffer) return { $bin: toBase64(new Uint8Array(v)) };
		if (ArrayBuffer.isView(v)) return { $bin: toBase64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) };
		if (Array.isArray(v)) return v.map(binOut);
		if (v && typeof v === "object") {
			const o = {};
			for (const k of Object.keys(v)) o[k] = binOut(v[k]);
			return o;
		}
		return v;
	};
	/** Back again, collecting the buffers to transfer into the frame. */
	const binIn = (v, transfer) => {
		if (Array.isArray(v)) return v.map((x) => binIn(x, transfer));
		if (v && typeof v === "object") {
			const keys = Object.keys(v);
			if (keys.length === 1 && keys[0] === "$bin" && typeof v.$bin === "string") {
				try {
					const buf = fromBase64(v.$bin);
					transfer.push(buf);
					return buf;
				} catch {
					return null;
				}
			}
			const o = {};
			for (const k of keys) o[k] = binIn(v[k], transfer);
			return o;
		}
		return v;
	};

	// -- the theme, as values ---------------------------------------------------

	const themeValue = () => {
		const p = NeonArcade.palette?.() ?? {};
		const { theme = "paper", mode = "light" } = NeonArcade.theme?.get?.() ?? {};
		const tokens = {};
		for (const [k, v] of Object.entries(p)) if (typeof v === "string") tokens[k] = v;
		return {
			name: theme,
			mode,
			dark: !!p.dark,
			tokens,
			players: Array.isArray(p.players) && p.players.length === 8 ? p.players : Array(8).fill("rgba(136, 136, 136, 1)"), // theme-exempt: only if the page has no palette
			playerNames: Array.isArray(p.playerNames) && p.playerNames.length === 8 ? p.playerNames : ["Red", "Yellow", "Blue", "Magenta", "Green", "Orange", "Purple", "Teal"],
			fonts: p.fonts ?? {},
		};
	};

	// -- the keyboard goes back to the game ----------------------------------
	//
	// The shell's own buttons over a game ("?" and the other sheets' openers,
	// PLAY AGAIN on the end card, a pass-the-phone cover) keep the focus once
	// pressed with a mouse. A dialog that closes hands the focus back to its
	// opener, as dialogs should; but here the opener is chrome beside the
	// main content, and a player at a keyboard is playing the game: the next
	// letters went to "?", and Enter opened the rules again (Guess the Word,
	// 2026-12-13). So when a sheet closes, or a match starts, the focus goes
	// into the game frame instead, as after a tap on the board. Never when
	// it would take keys from someone: a sheet still open, the end card or a
	// cover over the frame, the frame hidden (the party screen over it), or a
	// field being typed in (a guest's name or chat line as the host starts).

	/** Whether keys typed now would belong to something else on this page. */
	const keysTaken = () => {
		if (document.querySelector("dialog[open], .pass-cover, .managed-over")) return true;
		const a = document.activeElement;
		return !!a?.matches?.("input, textarea, select, [contenteditable]:not([contenteditable='false'])");
	};
	/**
	 * Give the running game's frame the keyboard, unless something else on
	 * the page holds it (above). Returns whether it did.
	 */
	NeonArcade.focusGame = () => {
		const frame = document.querySelector("iframe.game-frame");
		if (!frame?.isConnected || !frame.getClientRects().length || keysTaken()) return false;
		if (document.activeElement !== frame) {
			try {
				frame.focus({ preventScroll: true });
			} catch {
				return false;
			}
		}
		return document.activeElement === frame;
	};
	// Any sheet (the rules, records, feedback, a question): `close` fires
	// after the dialog has put the focus back on its opener. It does not
	// bubble, so it is heard in the capture phase, before the sheet's own
	// listener removes it.
	document.addEventListener("close", (e) => e.target instanceof HTMLDialogElement && NeonArcade.focusGame(), true);

	// -- the module of a `runtime: "wasm"` game, fetched once per page ----------

	const wasmCache = new Map();
	const wasmBytes = (game) => {
		if (game.runtime !== "wasm" || !game.wasm) return null;
		const url = new URL(game.wasm, game.base);
		if (url.origin !== new URL(game.base).origin || !url.pathname.startsWith(new URL(".", game.base).pathname)) {
			return Promise.reject(new Error("wasm outside the game folder"));
		}
		const key = url.href;
		const local = url.origin === location.origin;
		if (local && wasmCache.has(key)) return wasmCache.get(key);
		const got = fetch(url).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`${game.wasm}: ${r.status}`))));
		if (local) {
			wasmCache.set(key, got);
			got.catch(() => wasmCache.delete(key));
		}
		return got;
	};
	// A Python game's frame asks for Pyodide's core (runtime.file) as it
	// boots. Starting those downloads when the game is picked fills the
	// service worker's cache (sw.js isAsset) while the lobby draws.
	const PYODIDE_CORE = ["pyodide.asm.mjs", "pyodide.mjs", "pyodide.asm.wasm", "python_stdlib.zip"];
	NeonArcade.prefetchWasm = (game) => {
		wasmBytes(game)?.catch(() => {});
		if (game?.runtime === "python") for (const f of PYODIDE_CORE) fetch(new URL(RUNTIME_DIRS.python + f, document.baseURI)).catch(() => {});
	};

	/**
	 * Mount a v2 game into `ctx.root`. Returns the handle party.js keeps:
	 * unmount, onRoster, onPeerJoin, onPeerLeave, takeOver.
	 */
	NeonArcade.mountFrameV2 = (ctx, game, web = null) => {
		const F = NeonArcade._frames;
		const { room, root } = ctx;
		const frame = document.createElement("iframe");
		frame.className = "game-frame";
		frame.setAttribute("sandbox", "allow-scripts");
		frame.setAttribute("allow", "fullscreen; autoplay; gamepad");
		frame.title = game.name;
		root.append(frame);

		const channel = new MessageChannel();
		const port = channel.port1;
		const held = new Map(); // full wire name -> envelopes, for channels nobody has opened
		const open = new Set(); // game channels the frame listens to
		const store = F.readStore(game.id);
		const session = F.readSession(game.id);
		const wasm = wasmBytes(game);
		let hello = false;
		let started = false; // init posted: before it, a frame hears nothing else
		let closed = false;
		let lastParty = "";
		let seq = 0;
		const replies = new Map(); // id -> resolve(reply | null), for the shell's own requests
		/** A request to the frame; its reply message, or null (refused or no answer in `ms`). */
		const askFrame = (t, fields, ms) =>
			new Promise((resolve) => {
				const id = ++seq;
				// The timeout goes when the answer comes: a ticking game asks 30+
				// times a second, and 5 s timers left behind piled up (review).
				const timer = setTimeout(() => replies.delete(id) && resolve(null), ms);
				replies.set(id, (r) => {
					clearTimeout(timer);
					resolve(r);
				});
				post({ t, id, ...fields });
			});
		let budget = F.MAX_PER_SECOND;
		// A Python game opened offline before it was ever played online: its
		// runtime is cached on first use only (sw.js isAsset). Said once, in
		// words, rather than a game stuck on STARTING PYTHON.
		let toldMissing = false;
		const runtimeMissing = () => {
			if (toldMissing) return;
			toldMissing = true;
			NeonArcade.ask?.(
				`${game.name} runs on Python, which is not on this device yet. It downloads (about 13 MB) the first time a Python game is opened online; after that it plays offline too.`,
				{ ok: "END GAME", cancel: "STAY" },
			).then((yes) => yes && !closed && ctx.end());
		};
		const refill = setInterval(() => (budget = F.MAX_PER_SECOND), 1000);

		const trace = (dir, m) => {
			if (!NeonArcade.sdkTrace) return;
			try {
				NeonArcade.sdkTrace(dir, m);
			} catch {}
		};
		const post = (msg, transfer) => {
			if (closed) return;
			const m = { v: V, ...msg };
			trace("toFrame", m);
			port.postMessage(m, transfer ?? []);
		};
		const reply = (re, fields = {}, transfer) => post({ t: "reply", re, ok: true, ...fields }, transfer);
		const refuse = (re, err) => post({ t: "reply", re, ok: false, err: String(err).slice(0, 300) });

		// People on the host's phone (bot seats marked `local`) are named as the
		// quick table names them, "Player <n>", in a game that seats them.
		const party = () => ({ self: room.selfId, host: room.hostId(), members: game.sameDevice ? NeonArcade.namePeople(room.getMembers()) : room.getMembers() });
		// The pass-the-phone cover a game asked for (`cover`), while it is up.
		let passCover = null;
		const pushRoster = (force) => {
			if (!started) return;
			const p = party();
			const now = JSON.stringify(p);
			if (!force && now === lastParty) return;
			lastParty = now;
			post({ t: "roster", party: p });
		};
		const poll = setInterval(() => pushRoster(false), 250);
		const offTheme = NeonArcade.theme?.onChange(() => started && post({ t: "theme.set", theme: themeValue() }));
		// Sound and vibration (lib/theme.js NeonArcade.settings): in `init`, then on change.
		const settings = () => NeonArcade.settings?.get() ?? { sound: true, haptics: true };
		const offSettings = NeonArcade.settings?.onChange(() => started && post({ t: "settings.set", settings: settings() }));

		// Messages for channels not open yet (the game's, or a service's) are
		// held, so a frame that opens a channel late still hears what came first.
		room.onStray = (env) => {
			if (!env.a?.startsWith(F.PREFIX) && !env.a?.startsWith(SVC)) return;
			const list = held.get(env.a) ?? [];
			if (list.length >= F.MAX_HELD) return;
			list.push(env);
			held.set(env.a, list);
		};
		/**
		 * Hand the held messages of exactly these wire names to their actions.
		 * Exact, not a prefix: "bid" must not take "bids"'s messages, and looking
		 * up an action creates it, after which net.js stops calling it a stray.
		 */
		const flush = (...names) => {
			for (const a of names) {
				const list = held.get(a);
				if (!list) continue;
				held.delete(a);
				const on = room.makeAction(a).onMessage;
				for (const env of list) on?.(env.d, { peerId: env.f });
			}
		};

		// The services run against the room, on channels of their own.
		const svcRoom = new Proxy(room, {
			get(target, key) {
				if (key === "makeAction") return (name) => target.makeAction(SVC + name);
				const v = Reflect.get(target, key, target);
				return typeof v === "function" ? v.bind(target) : v;
			},
		});
		const svcCtx = { ...ctx, room: svcRoom };
		const timers = new Map(); // name -> makeRounds handle
		// name -> the open still loading lib/rounds.js: a timer.do sent right
		// after timer.open waits for it instead of finding no clock (neon-bid
		// opened and started in one breath and lost the start).
		const opening = new Map();
		let turnWait = null;
		let turnOf = null;
		let pause = null;
		let secrets = null;
		const sealed = new Map(); // channel -> secrets channel
		const lib = (name, ready) => (ready() ? Promise.resolve() : NeonArcade.load(name));
		const getSecrets = async () => {
			await lib("secrets", () => NeonArcade.makeSecrets);
			if (closed) throw new Error("the game ended");
			secrets ??= NeonArcade.makeSecrets(svcRoom, { onError: ({ reason }) => console.warn(`${game.id}: ${reason}`) });
			await secrets.ready();
			return secrets;
		};

		const isName = (s) => typeof s === "string" && s.length > 0 && s.length <= F.MAX_NAME;
		/**
		 * `d` as it goes on the wire (binary as base64), or null — with a
		 * warning, since a dropped message is otherwise silent — when it is over
		 * the limit or not JSON at all (a BigInt, a cycle).
		 */
		const wire = (d, what = "a message") => {
			try {
				const out = binOut(d);
				const bytes = JSON.stringify(out ?? null).length;
				if (bytes <= MAX_MESSAGE) return { d: out };
				console.warn(`${game.id}: ${what} of ${bytes} bytes is over ${MAX_MESSAGE}; not sent`);
			} catch (err) {
				console.warn(`${game.id}: ${what} is not JSON (${err.message}); not sent`);
			}
			return null;
		};
		const target = (to) => (typeof to === "string" ? { target: to } : undefined);
		const listen = (ch) => {
			if (open.has(ch)) return;
			open.add(ch);
			room.makeAction(F.PREFIX + ch).onMessage = (d, { peerId }) => {
				const transfer = [];
				post({ t: "msg", ch, d: binIn(d, transfer), from: peerId }, transfer);
			};
			flush(F.PREFIX + ch);
		};
		const sealListen = async (ch) => {
			if (sealed.has(ch)) return sealed.get(ch);
			if (sealed.size >= MAX_SEALED) throw new Error(`more than ${MAX_SEALED} sealed channels`);
			const s = await getSecrets();
			if (sealed.has(ch)) return sealed.get(ch);
			const chan = s.channel(ch);
			sealed.set(ch, chan);
			chan.onMessage = (d, { from, to }) => post(to && to !== room.selfId ? { t: "sealed", ch, d, from, to } : { t: "sealed", ch, d, from });
			flush(SVC + "s$" + ch);
			return chan;
		};

		// The turn-wait banner: whose move it is (a game's `wait.turn`, or the
		// managed engine's own reading of `turn()`). SKIP goes to the game.
		const waitOn = (who) => {
			turnOf = who;
			turnWait ??= NeonArcade.turnWait(svcCtx, {
				turn: () => turnOf,
				skip: (seat) => (engine ? engine.skip(seat) : post({ t: "wait", ev: "skip", who: seat })),
			});
		};

		// The host's options for this game (the pre-game page), as it mounts:
		// the same on every phone, for every match of this mount.
		const options = NeonArcade.mountOptions?.(game, room) ?? {};
		// Layer 2 (lib/sdk-managed.js): the platform runs a managed game.
		const managed = game.state === "managed" && NeonArcade.managedEngine;
		let paused = false;
		// A ticking game pauses everyone while the host's tab is hidden.
		if (managed && game.tick) pause = NeonArcade.hostPause(svcCtx, { onChange: (on) => ((paused = on), post({ t: "paused", on })) });
		const engine = managed
			? NeonArcade.managedEngine({
					game,
					ctx,
					room,
					// Paused while the host's tab is hidden — or, played alone, while
					// its player reads the rules (a real-time game would go on
					// without them; review, 2026-11-15).
					paused: () => paused || (!!NeonArcade.rules?.isOpen?.() && room.getMembers().filter((m) => !NeonArcade.isBotId(m.id)).length === 1),
					bin: { out: binOut, in: (v) => binIn(v, []) },
					options,
					chan: (name) => svcRoom.makeAction(name),
					toFrame: (msg) => started && post(msg),
					onTurn: (who) => (who || turnWait) && waitOn(who),
					call: async (calls) => {
						const r = await askFrame("rules", { calls }, 5000);
						if (!r || !Array.isArray(r.out) || r.out.length !== calls.length) throw new Error("the game's rules did not answer");
						return r.out;
					},
				})
			: null;

		// A game that runs its own matches (not managed): the platform cannot see
		// a match begin, so it takes one as beginning when the game starts and
		// again as each result lands — before the next match can. The account
		// layer hears of it on every phone (lib/account.js matchStart: who is
		// seated, for the result's seats and departures). A managed game's
		// engine does it in its own start().
		let liveMarked = false;
		const armBots = () => {
			if (managed) return;
			const seats = ctx.players();
			NeonArcade.account?.matchStart?.(game.id, { room, seats, kind: game.kind });
			// Live from the game's start until its first result, which clears it
			// (lib/stats.js matchLive). Not again after each result: the next
			// match's start is not visible from here, and a marker left standing in
			// the gap would turn leaving an end card into a loss.
			if (!liveMarked && room?.selfId && seats.includes?.(room.selfId)) {
				liveMarked = true;
				const others = seats.filter((id) => id !== room.selfId);
				NeonArcade.stats?.matchLive?.({ gameId: game.id, run: room.getRun?.() ?? null, kind: game.kind, bots: others.filter((id) => NeonArcade.isBotId?.(id) ?? String(id).startsWith("bot_")).length, people: others.filter((id) => !(NeonArcade.isBotId?.(id) ?? String(id).startsWith("bot_"))).length, me: room.selfId });
			}
		};

		async function onFrame(e) {
			const m = e.data;
			if (closed || !m || m.v !== V || typeof m.t !== "string") return;
			if (--budget < 0) {
				if (budget === -1) console.warn(`${game.id}: more than ${F.MAX_PER_SECOND} messages a second; dropping`);
				return;
			}
			trace("toShell", m);
			const id = Number.isInteger(m.id) && m.id > 0 ? m.id : null;
			switch (m.t) {
				case "hello": {
					if (hello) return;
					hello = true;
					const p = party();
					lastParty = JSON.stringify(p);
					const init = {
						t: "init",
						game: { id: game.id, name: game.name },
						party: p,
						seats: { min: game.seats?.min ?? 1, max: game.seats?.max ?? 16 },
						local: !!game.local,
						canEnd: !!ctx.canEnd,
						storage: store,
						session,
						theme: themeValue(),
						settings: settings(),
						options,
						features: FEATURES,
					};
					if (wasm) {
						try {
							// A copy: the page keeps the original for the next mount.
							const bytes = (await wasm).slice(0);
							post({ ...init, wasm: bytes }, [bytes]);
							started = true;
						} catch (err) {
							NeonArcade.toast?.(`${game.name} failed to load: ${err.message}`, "warn");
						}
					} else {
						post(init);
						started = true;
					}
					armBots();
					// A match starting: START or CHANGE PLAYERS' button is gone, and
					// the keys go to the game, unless they are someone else's (focusGame).
					NeonArcade.focusGame();
					break;
				}
				case "ready":
					frame.dataset.ready = "1";
					engine?.ready();
					break;
				// Checked for size in their wire form; the engine converts binary
				// itself when they cross to the host.
				case "act":
					if (engine && "a" in m && wire(m.a, "an action")) engine.act(m.a);
					break;
				case "input":
					if (engine && "i" in m && wire(m.i, "an input")) engine.input(m.i);
					break;
				case "idle":
					engine?.idle(m.seq);
					break;
				case "reply": {
					const resolve = replies.get(m.re);
					replies.delete(m.re);
					resolve?.(m.ok ? m : null);
					break;
				}
				case "listen":
					if (isName(m.ch)) listen(m.ch);
					break;
				case "send": {
					const w = isName(m.ch) && wire(m.d, `"${m.ch}" message`);
					if (w) room.makeAction(F.PREFIX + m.ch).send(w.d, target(m.to));
					break;
				}
				case "emitAs": {
					const w = isName(m.ch) && NeonArcade.isBotId(m.bot) && wire(m.d, `"${m.ch}" message`);
					if (w) room.emitAs(m.bot, F.PREFIX + m.ch, w.d, target(m.to));
					break;
				}
				case "meta": {
					// net.js drops the reserved keys (id, name, team...) itself;
					// the shell's own (pk, away) go here. Checked as JSON first: a
					// value that cannot be sent would poison the party record.
					if (!m.patch || typeof m.patch !== "object" || Array.isArray(m.patch)) return;
					const patch = Object.fromEntries(Object.entries(m.patch).filter(([k]) => !SHELL_META.has(k)));
					const w = wire(patch, "meta");
					if (w) room.setMeta(w.d);
					break;
				}
				case "store.set": {
					if (typeof m.key !== "string" || m.key.length > 200) return;
					const json = JSON.stringify({ ...store, [m.key]: m.value });
					if (json.length > F.MAX_STORE) return console.warn(`${game.id}: storage over ${F.MAX_STORE} bytes; not saved`);
					store[m.key] = m.value;
					try {
						localStorage.setItem(F.storeKey(game.id), json);
					} catch {}
					if (m.value != null) NeonArcade.home?.touchStore(game.id, m.key); // when a resumable save was made (lib/home.js)
					break;
				}
				case "session.set": {
					if (typeof m.key !== "string" || m.key.length > 200) return;
					if (m.value == null) delete session[m.key];
					else session[m.key] = String(m.value).slice(0, 32_768);
					try {
						sessionStorage.setItem(F.sessionKey(game.id), JSON.stringify(session));
					} catch {}
					break;
				}
				case "asset":
					if (!id) return;
					try {
						// A web app's files are its built site's (manifest app.web).
						const folder = game.app ? new URL(game.app.web, game.base) : new URL(game.base);
						const url = new URL(String(m.path), folder);
						if (url.origin !== folder.origin || !url.pathname.startsWith(new URL(".", folder).pathname)) throw new Error("outside the game folder");
						const res = await fetch(url);
						if (!res.ok) throw new Error(`${res.status}`);
						const type = res.headers.get("content-type") ?? "";
						if (m.as === "text") reply(id, { text: await res.text(), type });
						else {
							const bytes = await res.arrayBuffer();
							reply(id, { bytes, type }, [bytes]);
						}
					} catch (err) {
						refuse(id, `${m.path}: ${err.message}`);
					}
					break;
				// A web app (lib/bridge.js mountApp): its server, and the party's address.
				case "http":
					if (!id) return;
					if (!web) return refuse(id, "not a web app");
					reply(id, await web.http(m));
					break;
				case "address":
					if (web && typeof m.url === "string" && m.url.startsWith("/") && m.url.length <= 2048) web.address(m.url, !!m.reload);
					break;
				case "runtime.file":
					// A runtime the platform ships (Pyodide for a Python game),
					// only from its own folder, only to a game that declared it.
					if (!id) return;
					try {
						const folder = RUNTIME_DIRS[game.runtime];
						if (!folder) throw new Error(`no platform runtime for "${game.runtime ?? "js"}"`);
						const base = new URL(folder, document.baseURI);
						const url = new URL(String(m.path), base);
						if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) throw new Error("outside the runtime's folder");
						const res = await fetch(url).catch(() => null);
						// No network, and not cached by an earlier online play
						// (sw.js answers 504): the one case a player can fix.
						if (!res || res.status === 504) {
							runtimeMissing();
							throw new Error("not on this device yet, and there is no network");
						}
						if (!res.ok) throw new Error(`${res.status}`);
						const bytes = await res.arrayBuffer();
						reply(id, { bytes, type: res.headers.get("content-type") ?? "" }, [bytes]);
					} catch (err) {
						refuse(id, `${m.path}: ${err.message}`);
					}
					break;
				case "result":
					if (m.r && typeof m.r === "object" && ctx.reportResult?.(m.r, game)) armBots();
					break;
				case "end":
					ctx.end();
					break;
				case "hostNew":
					if (await NeonArcade.leaveParty?.("Leave the party and host a new game?")) NeonArcade.hostNewGame?.();
					break;
				case "toast":
					// One slot per game: its newest notice replaces its last (lobby.js toast).
					NeonArcade.toast?.(String(m.text).slice(0, 200), m.kind === "warn" ? "warn" : "", `game:${game.id}`);
					break;
				case "ask": {
					if (!id) return;
					const opts = { ok: String(m.ok ?? "OK").slice(0, 30), cancel: String(m.cancel ?? "CANCEL").slice(0, 30) };
					reply(id, { yes: !!(await NeonArcade.ask?.(String(m.text).slice(0, 300), opts)) });
					break;
				}
				case "cover": {
					// The pass-the-phone cover, for a game that seats people on
					// the host's phone (docs/sdk-v2.md): `name` puts it up until
					// the tap (the reply), null takes it down. One at a time.
					passCover?.remove();
					passCover = null;
					if (m.name == null) {
						if (id) reply(id, { tapped: false });
						break;
					}
					if (!game.sameDevice) {
						if (id) refuse(id, "only a game that seats people on one phone (manifest sameDevice) passes it");
						break;
					}
					const c = NeonArcade.passCover({ root, name: String(m.name).slice(0, 24), color: Number.isInteger(m.color) ? m.color : undefined });
					passCover = c;
					c.done.then((tapped) => {
						if (passCover === c) passCover = null;
						if (id) reply(id, { tapped });
					});
					break;
				}
				case "settings.change":
					// A game's own switch (a 🔊 by the die): only these two, only booleans.
					NeonArcade.settings?.set({ sound: m.settings?.sound, haptics: m.settings?.haptics });
					break;
				case "haptic": {
					if (!settings().haptics) break;
					const ms = Array.isArray(m.ms) ? m.ms.slice(0, 10).map((x) => Math.min(1000, Math.max(0, x | 0))) : Math.min(1000, Math.max(0, m.ms | 0));
					try {
						navigator.vibrate?.(ms);
					} catch {}
					break;
				}

				// -- the clock -------------------------------------------------------
				case "timer.open": {
					if (!isName(m.name) || m.name.length > 32 || timers.has(m.name) || !Array.isArray(m.phases) || !m.phases.length) return;
					if (timers.size + opening.size >= MAX_TIMERS || opening.has(m.name)) return console.warn(`${game.id}: more than ${MAX_TIMERS} clocks, or one opened twice; not opened`);
					const loaded = lib("rounds", () => NeonArcade.makeRounds);
					opening.set(m.name, loaded.catch(() => {}));
					try {
						await loaded;
					} finally {
						opening.delete(m.name);
					}
					if (closed || timers.has(m.name)) return;
					const name = m.name;
					const ev = (kind, info, extra) => post({ t: "timer", name, ev: kind, info, ...extra });
					const phases = m.phases.slice(0, 32).map((p) => ({ name: String(p.name).slice(0, 64), ms: Math.max(0, p.ms | 0), collect: !!p.collect }));
					timers.set(
						name,
						NeonArcade.makeRounds(svcCtx, {
							name,
							rounds: Math.max(1, m.rounds | 0 || 1),
							phases,
							onPhase: (info) => ev("phase", info),
							onTick: (info) => ev("tick", info),
							onFinish: (info) => ev("finish", info),
							onCollect: ({ entries, ...info }) => ev("collect", info, { entries: Object.fromEntries(entries) }),
							// The frame answers with timer.do submitFor; the phase waits for it.
							botSubmit: m.bots ? (bot, info) => void ev("bot", info, { bot }) : undefined,
						}),
					);
					flush(SVC + "r$" + name, SVC + "r$" + name + "!");
					break;
				}
				case "timer.do": {
					await opening.get(m.name);
					const t = timers.get(m.name);
					if (!t) return;
					switch (m.op) {
						case "start":
							t.start();
							break;
						case "submit": {
							const w = wire(m.value, "a submission");
							if (w) t.submit(w.d);
							break;
						}
						case "submitFor": {
							const w = wire(m.value, "a submission");
							if (w) t.submitFor(m.bot, w.d);
							break;
						}
						case "next":
							t.next();
							break;
						case "adopt":
							t.adopt({ round: Number.isInteger(m.round) ? m.round : undefined, index: Number.isInteger(m.index) ? m.index : undefined });
							break;
						case "sync":
							t.sync();
							break;
						case "close":
							t.dispose();
							timers.delete(m.name);
							break;
					}
					break;
				}

				// -- waiting on players ----------------------------------------------
				case "wait.turn":
					if (!engine) waitOn(typeof m.who === "string" ? m.who : null);
					break;
				case "wait.pause":
					if (m.on && !pause) pause = NeonArcade.hostPause(svcCtx, { onChange: (on) => post({ t: "paused", on }) });
					else if (!m.on && pause) {
						pause.dispose();
						pause = null;
					}
					break;

				// -- secrets ---------------------------------------------------------
				case "seal.listen":
					if (!isName(m.ch)) return;
					try {
						await sealListen(m.ch);
					} catch (err) {
						console.warn(`${game.id}: ${err.message}`);
					}
					break;
				case "seal.send": {
					if (!id) return;
					if (!isName(m.ch) || typeof m.to !== "string") return refuse(id, "malformed");
					// Sealed messages are JSON only: the hash and the cipher run over
					// canonical JSON, where an ArrayBuffer would become {}.
					const w = wire(m.d, "a sealed message");
					if (!w) return refuse(id, `over ${MAX_MESSAGE} bytes, or not JSON`);
					if (JSON.stringify(w.d) !== JSON.stringify(m.d)) return refuse(id, "sealed messages carry JSON only, not binary");
					try {
						// Sending opens the channel too, so a reply (or the bot's own
						// copy, on the host) is never lost to a channel nobody heard.
						const chan = await sealListen(m.ch);
						if (await chan.send(m.to, m.d)) reply(id);
						else refuse(id, "not sent (no key for that player, or no WebCrypto)");
					} catch (err) {
						refuse(id, err.message);
					}
					break;
				}
				case "commit":
					if (!id) return;
					try {
						const { digest, nonce } = await (await getSecrets()).commit(m.value);
						reply(id, { digest, nonce });
					} catch (err) {
						refuse(id, err.message);
					}
					break;
				case "verify":
					if (!id) return;
					try {
						reply(id, { valid: await (await getSecrets()).verify({ digest: m.digest, nonce: m.nonce, value: m.value }) });
					} catch (err) {
						refuse(id, err.message);
					}
					break;
			}
		}
		port.onmessage = onFrame;

		F.frameDoc(game, { address: web?.at() })
			.then(({ doc, fonts }) => {
				if (closed) return;
				// Listen only now: the empty frame's own about:blank load must
				// not be the one that gets the port.
				const loaded = new Promise((done) =>
					frame.addEventListener(
						"load",
						() => {
							frame.contentWindow?.postMessage({ t: "neon:port" }, "*", [channel.port2]);
							done();
						},
						{ once: true },
					),
				);
				frame.srcdoc = doc;
				// A first cold visit: the faces that were still downloading
				// follow the frame (lib/bridge.js finishParts, sdk/v2/runtime.js).
				if (fonts)
					Promise.all([fonts, loaded]).then(([css]) => {
						if (!closed && css) frame.contentWindow?.postMessage({ t: "neon:fonts", css }, "*");
					});
			})
			.catch((err) => {
				console.error(err);
				NeonArcade.reportError?.("frame", err, { game: game.id });
				NeonArcade.toast?.(`${game.name} failed to load: ${err.message}`, "warn");
			});

		return {
			unmount() {
				if (closed) return;
				post({ t: "unmount" });
				closed = true;
				clearInterval(poll);
				clearInterval(refill);
				offTheme?.();
				offSettings?.();
				for (const t of timers.values()) t.dispose();
				turnWait?.dispose();
				pause?.dispose();
				secrets?.dispose();
				if (room.onStray) room.onStray = null;
				for (const ch of open) room.makeAction(F.PREFIX + ch).onMessage = null;
				engine?.dispose();
				passCover?.remove();
				for (const r of replies.values()) r(null);
				port.close();
				frame.remove();
			},
			onRoster: () => {
				pushRoster(true);
				engine?.roster();
			},
			/** The crown moved here mid-game: the frame says whether it carries on. */
			takeOver() {
				if (!started || closed) return false;
				pushRoster(false);
				// A managed game's heir carries on from its copy; no game code asked.
				if (engine) return engine.takeOver();
				return askFrame("takeOver", {}, 2000).then((r) => !!r);
			},
			onPeerJoin: (id, info) => {
				pushRoster(false);
				engine?.peerJoined(id);
				if (started) post({ t: "join", who: id, info: info ?? {} });
			},
			onPeerLeave: (id, info) => {
				pushRoster(false);
				engine?.peerLeft(id);
				if (started) post({ t: "leave", who: id, info: info ?? {} });
			},
		};
	};
})();
