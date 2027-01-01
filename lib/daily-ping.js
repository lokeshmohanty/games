// lib/daily-ping.js — "Notify me when tomorrow's <game> is ready" (Lokesh,
// 2026-12-31; docs/accounts.md "Daily-ready notifications"). The daily games
// (worker/api/boards.js GAMES: Sudoku, Five Letters, Pixel Logic, Tile Trail,
// Defuse) publish a new puzzle each local day. After a player finishes one, the
// end card asks, per game: YES / NO / DON'T ASK AGAIN.
//
//   YES      signed in: notifications are turned on (lib/push.js enable, the
//            permission is asked by this tap) and this device tells the server
//            (PUT /api/push/daily). Signed out: the sign-in sheet opens (a
//            full-page redirect); after coming back, a TURN ON card finishes it
//            (the browser wants a tap for the permission, and a redirect left
//            none). No notifications on this browser (iOS outside the Home
//            Screen, blocked, no server key): the card says why instead.
//   NO       asked again after the next daily of that game.
//   NEVER    DON'T ASK AGAIN: never for that game (Settings can still turn it on).
//
// The Worker sends one notification a local day, in the morning (09:00–11:59), for the games
// asked for and not played yet (worker/api/push.js sendDailyReady). Per device,
// on the device's push subscription, as the streak reminder. Settings → "Tell
// me when a daily is ready" turns each game on or off.
//
// localStorage: "neon.dailyping" { [game]: "yes" | "no" | "never" } (bare ids),
// "neon.dailyping.pending" (a YES that went to sign in), "neon.dailyping.played"
// { [game]: "YYYY-MM-DD" } (the daily played here last: told to the server so it
// does not say "ready" for a game played before its board submit got through),
// "neon.dailyping.sent" (what the server was last told).

window.NeonArcade = window.NeonArcade || {};

(() => {
	const STATE = "neon.dailyping";
	const PENDING = "neon.dailyping.pending";
	const PLAYED = "neon.dailyping.played";
	const SENT = "neon.dailyping.sent";
	const DATE = /^\d{4}-\d{2}-\d{2}$/;
	const PENDING_MS = 15 * 60_000; // a sign-in that takes longer than this is not the one that was asked for
	/** The daily games (worker/api/boards.js GAMES) and their names, for Settings where the catalog may not have them. */
	const TITLES = { sudoku: "Sudoku", "five-letters": "Five Letters", "pixel-logic": "Pixel Logic", "tile-trail": "Tile Trail", defuse: "Defuse" };
	const DAILY = Object.keys(TITLES);
	const A = () => NeonArcade.account;
	const P = () => NeonArcade.push;

	const read = (k) => {
		try {
			return localStorage.getItem(k);
		} catch {
			return null;
		}
	};
	const write = (k, v) => {
		try {
			if (v == null) localStorage.removeItem(k);
			else localStorage.setItem(k, v);
		} catch {}
	};
	const json = (k, fallback) => {
		try {
			const v = JSON.parse(read(k) ?? "null");
			return v && typeof v === "object" && !Array.isArray(v) ? v : fallback;
		} catch {
			return fallback;
		}
	};
	const el = (tag, cls, text) => {
		const n = document.createElement(tag);
		if (cls) n.className = cls;
		if (text != null) n.textContent = text;
		return n;
	};

	/** A game's id as the server has it: bare (`lokeshmohanty/sudoku` → `sudoku`), or null if it has no daily. */
	const bare = (id) => {
		const b = typeof id === "string" ? id.replace(/^[^/]+\//, "") : "";
		return DAILY.includes(b) ? b : null;
	};
	const titleOf = (b) => {
		const g = NeonArcade.getGame?.(`lokeshmohanty/${b}`) ?? NeonArcade.getGame?.(b);
		const t = g?.title ?? g?.name;
		return t ? (NeonArcade.retention?.cleanTitle?.(t, b) ?? t) : TITLES[b];
	};
	const localDate = (t = Date.now()) => {
		const d = new Date(t);
		return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
	};
	const zone = () => {
		try {
			return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
		} catch {
			return "";
		}
	};

	const states = () => json(STATE, {});
	const stateOf = (b) => states()[b] ?? null;
	const setState = (b, v) => write(STATE, JSON.stringify({ ...states(), [b]: v }));
	const wanted = () => DAILY.filter((b) => states()[b] === "yes");
	/** Is this game's notification working on this device now: asked for, signed in, notifications on? */
	const working = (b) => stateOf(b) === "yes" && !!A()?.me && P()?.isOn?.();

	// ------------------------------------------------------ telling the server

	let syncing = null;
	/** Tell the server this device's games, zone and played days, when they changed (or `force`); "none wanted" is its off. */
	function sync(force = false) {
		syncing ??= (async () => {
			try {
				const push = P();
				if (!push?.supported?.()) return;
				const yes = wanted();
				const endpoint = await push.endpoint();
				if (!endpoint) return void write(SENT, null); // no subscription (its row went with it): nothing to tell
				if (!yes.length || !push.isOn() || !A()?.me) {
					// An off, keyed by the endpoint alone (no sign-in), like the reminder's.
					if (!read(SENT)) return;
					await A().api("/api/push/daily", { method: "PUT", body: { endpoint, games: {} }, auth: false });
					return void write(SENT, null);
				}
				const tz = zone();
				if (!tz) return;
				const cut = localDate(Date.now() - 3 * 86_400_000);
				const played = Object.fromEntries(Object.entries(json(PLAYED, {})).filter(([b, d]) => DAILY.includes(b) && DATE.test(d) && d >= cut));
				const mark = `${tz}|${yes.join()}|${JSON.stringify(played)}|${endpoint}|${A().me.id}`;
				if (!force && read(SENT) === mark) return;
				await A().api("/api/push/daily", { method: "PUT", body: { endpoint, tz, games: Object.fromEntries(yes.map((b) => [b, true])), played } });
				write(SENT, mark);
			} catch (err) {
				console.warn("daily ready:", err?.message ?? err);
			}
		})().finally(() => {
			syncing = null;
		});
		return syncing;
	}

	// --------------------------------------------------------- turning it on / off

	/** Why this device cannot get notifications (a sentence), or null when it can: "unsupported", "denied", "unavailable". */
	async function whyNot() {
		const s = (await P()?.state?.()) ?? "unsupported";
		return s === "on" || s === "off" ? null : P()?.whyNot?.(s) ?? "This browser cannot show notifications from a web page.";
	}

	/**
	 * YES, or Settings turning a game on: signed in, notifications turned on
	 * (the tap asks for the permission), the server told. Signed out: the
	 * sign-in sheet, and the intent waits in PENDING for `resume`. Resolves
	 * "on" or "signin"; throws a sentence on failure.
	 */
	async function turnOn(b) {
		const why = await whyNot();
		if (why) throw new Error(why);
		if (!A()?.me) {
			write(PENDING, JSON.stringify({ game: b, at: Date.now() }));
			NeonArcade.accountUi?.signInChooser?.(`Sign in to get a notification when tomorrow's ${titleOf(b)} is ready. Notifications go to your account's devices, and playing never needs an account.`);
			// Closing the sheet without signing in (a redirect never closes it) cancels the YES.
			document.querySelector("dialog[open]")?.addEventListener("close", () => write(PENDING, null));
			return "signin";
		}
		if (!P().isOn()) await P().enable(); // the permission, asked here
		setState(b, "yes");
		write(PENDING, null);
		await sync(true);
		return "on";
	}
	async function turnOff(b) {
		setState(b, "never"); // turned off on purpose: not asked again, the switch is still in Settings
		await sync();
	}

	/** The game a YES is waiting on, if it was asked for a moment ago; an old or unreadable one is forgotten. */
	function pendingGame() {
		const p = json(PENDING, null);
		const b = bare(p?.game);
		if (b && Date.now() - p.at < PENDING_MS && p.at <= Date.now() + 60_000) return b;
		write(PENDING, null);
		return null;
	}
	/**
	 * After the sign-in redirect: finish a YES. With the permission already
	 * given it needs no tap; otherwise a TURN ON card (the tap is the gesture).
	 */
	async function resume() {
		const b = pendingGame();
		if (!b || !A()?.me || document.querySelector(".neon-daily-offer")) return void (b ? 0 : write(PENDING, null));
		if (await whyNot()) return void write(PENDING, null);
		if (Notification.permission === "granted") {
			try {
				await turnOn(b);
				NeonArcade.toast?.(`You will be told when tomorrow's ${titleOf(b)} is ready.`, "good");
			} catch (err) {
				NeonArcade.toast?.(err.message, "warn");
			}
			return;
		}
		const box = el("div", "neon-invite neon-daily-offer");
		box.setAttribute("role", "dialog");
		box.setAttribute("aria-label", "Daily notification");
		box.append(el("p", null, `Signed in. Turn on the notification for tomorrow's ${titleOf(b)}?`));
		const row = el("div", "neon-invite-row");
		const on = el("button", "neon-btn neon-btn--accent", "TURN ON");
		on.type = "button";
		on.onclick = async () => {
			box.remove();
			try {
				await turnOn(b);
				NeonArcade.toast?.(`You will be told when tomorrow's ${titleOf(b)} is ready.`, "good");
			} catch (err) {
				NeonArcade.toast?.(err.message, "warn");
			}
		};
		const no = el("button", "neon-btn", "NOT NOW");
		no.type = "button";
		no.onclick = () => {
			write(PENDING, null);
			box.remove();
		};
		row.append(on, no);
		box.append(row);
		(A()?.notices?.() ?? document.body).append(box);
	}

	// ----------------------------------------------------- the end card's question

	const isDaily = (id, r) => !!bare(id) && typeof r?.facts?.dailyDate === "string" && DATE.test(r.facts.dailyDate);

	/**
	 * What a finished daily tells this module (call for every result): the day
	 * is remembered as played, and the server told if it is waiting for one.
	 * Returns the question for the end card, or null: not a daily of today, or
	 * already answered (YES that works, DON'T ASK AGAIN). Its space is kept
	 * whatever happens in it, so nothing on the card moves.
	 */
	function prompt(id, r, title) {
		if (!isDaily(id, r)) return null;
		const b = bare(id);
		write(PLAYED, JSON.stringify({ ...json(PLAYED, {}), [b]: r.facts.dailyDate }));
		void sync();
		if (r.facts.dailyDate !== localDate() || stateOf(b) === "never" || working(b)) return null;
		const name = title || titleOf(b);
		const box = el("div", "managed-ping");
		box.dataset.game = b;
		const say = el("p", "managed-ping-text");
		say.setAttribute("aria-live", "polite");
		const actions = el("div", "managed-ping-actions");
		const btn = (text, cls, fn) => {
			const x = el("button", `neon-btn ${cls}`, text);
			x.type = "button";
			x.onclick = fn;
			return x;
		};
		// The space the question took stays after it is answered.
		const settle = (text) => {
			box.style.minHeight = `${box.offsetHeight}px`;
			say.textContent = text;
			actions.replaceChildren();
		};
		const ask = () => {
			say.textContent = `Notify me when tomorrow's ${name} is ready?`;
			const yes = btn("YES", "neon-btn--accent", async () => {
				for (const x of actions.querySelectorAll("button")) x.disabled = true;
				try {
					const done = await turnOn(b);
					box.dataset.answer = "yes";
					settle(done === "on" ? "You will be told in the morning." : "Sign in to finish turning it on.");
				} catch (err) {
					box.style.minHeight = `${box.offsetHeight}px`;
					NeonArcade.toast?.(err.message, "warn");
					for (const x of actions.querySelectorAll("button")) x.disabled = false;
				}
			});
			const no = btn("NO", "", () => {
				setState(b, "no");
				box.dataset.answer = "no";
				settle("OK, maybe another time.");
			});
			const never = btn("DON'T ASK AGAIN", "managed-ping-never", () => {
				setState(b, "never");
				box.dataset.answer = "never";
				settle(`OK. Settings can turn it on for ${name}.`);
			});
			actions.replaceChildren(yes, no, never);
		};
		ask();
		box.append(say, actions);
		// Notifications cannot work here: say why, not a YES that cannot do anything. Known at once except the server's key.
		const unusable = (why) => {
			box.style.minHeight = `${box.offsetHeight}px`;
			say.textContent = why;
			actions.replaceChildren(
				btn("DON'T ASK AGAIN", "managed-ping-never", () => {
					setState(b, "never");
					box.dataset.answer = "never";
					settle("OK.");
				}),
			);
			box.dataset.unusable = "1";
		};
		whyNot().then((why) => why && box.isConnected && unusable(`Notifications for tomorrow's ${name} are not available here. ${why}`));
		return box;
	}

	// ------------------------------------------------------------- Settings

	/** The Settings sheet's group: one switch per daily game. */
	function row() {
		const wrap = el("div", "settings-daily");
		wrap.setAttribute("role", "group");
		wrap.setAttribute("aria-label", "Tell me when a daily is ready");
		wrap.append(el("span", "settings-label", "Tell me when a daily is ready"));
		const note = el("p", "muted settings-note");
		const switches = DAILY.map((b) => {
			const s = el("button", "push-switch");
			s.type = "button";
			s.setAttribute("role", "switch");
			s.dataset.setting = `daily-${b}`;
			s.setAttribute("aria-checked", String(stateOf(b) === "yes"));
			s.append(el("span", "push-switch-track"), el("span", "push-switch-label", titleOf(b)));
			s.onclick = async () => {
				const want = s.getAttribute("aria-checked") !== "true";
				s.disabled = true;
				try {
					if (want) await turnOn(b);
					else await turnOff(b);
				} catch (err) {
					NeonArcade.toast?.(err.message, "warn");
				}
				await paint();
			};
			return s;
		});
		const paint = async () => {
			const why = await whyNot();
			for (const [i, s] of switches.entries()) {
				s.setAttribute("aria-checked", String(working(DAILY[i])));
				s.disabled = !!why;
			}
			note.textContent = why ?? (A()?.me ? "One notification at about 9 in the morning, only for a game you have not played yet today. Nothing else." : "Needs you to be signed in: turning one on opens sign-in. One notification at about 9 in the morning, only for a game you have not played yet.");
		};
		wrap.append(...switches, note);
		paint();
		return wrap;
	}

	NeonArcade.dailyPing = { DAILY, bare, isDaily, prompt, sync, resume, turnOn, turnOff, state: stateOf, row, pendingGame };

	document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && void sync());
	addEventListener("online", () => void sync());
	A()?.onChange?.((me) => {
		if (me) void resume().then(() => sync());
	});
})();
