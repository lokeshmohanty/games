// worker/api/live.js — UserLive, one Durable Object per account: the open
// pages of a signed-in player, for presence and for things pushed to them
// (a party invite, a friend request).
//
// A page opens `wss://…/live` with the session token as its WebSocket
// subprotocol (["neon", token] — a browser cannot set headers on a socket);
// the Worker checks it and hands the socket here with the account id. The
// sockets hibernate (state.acceptWebSocket), so an idle player costs nothing.
// Presence is written to D1 (`presence`), where friends lists read it:
// online on the first socket, offline when the last closes; a page says what
// it is playing with {t:"status", game} and heartbeats with {t:"ping"}.
//
// Attention (for invites by notification, push.js): an open socket is not an
// open page a person is looking at. A phone's app switched away keeps its
// socket for minutes, frozen, and a hidden tab is not seen. So each socket's
// attachment holds when it last spoke (`seen`) and whether its page said it
// was visible and in use ({t:"vis", visible, active}, also on status and
// ping; lib/account.js: active = a tap or key on it within 5 minutes, or a
// game frame holding the focus). /push answers `attentive`: the sockets of
// visible, active pages heard from within ATTENTIVE_MS. An invite is sent as
// a notification when that is 0, though every open page still gets it — so a
// desktop tab left on the arcade does not keep a phone quiet for hours. A
// page from before these flags (unknown) counts as both while it is fresh.

// Away (Lokesh, 2026-12-11): friends see a player as away — a dimmed dot,
// "away" — once none of their pages is in use: each is either hidden for
// AWAY_MS, or in view with no tap, key or scroll on it for 5 minutes
// (lib/account.js IDLE_MS, its `active`) and no game running in it (the
// `game` of its last {t:"status"}: played or watched). Back to online the
// moment one is in use again. Nothing more is sent for it: the page says
// `vis` when its flags change, as it already did, and this object works it
// out; a hidden page cannot be relied on to say anything later (a phone
// freezes it), so an alarm turns it away when its AWAY_MS is up. Written to
// D1 as `presence.online = 2` (1: online, 0: gone; no migration), only when
// it changes; social.js listFriends reads it as `away`.

// A visible page pings every 4 minutes (lib/account.js): a socket quiet for
// longer than this is a frozen or gone page.
export const ATTENTIVE_MS = 5 * 60_000;
/** A page hidden this long is away. */
export const AWAY_MS = 5 * 60_000;

const attachment = (ws) => {
	try {
		return ws.deserializeAttachment();
	} catch {
		return null;
	}
};
const gameOf = (msg) => (typeof msg?.game === "string" && msg.game.length <= 80 ? msg.game : null);

export class UserLive {
	constructor(state, env) {
		this.state = state;
		this.env = env;
	}

	/** This socket's page is visible and was heard from lately. */
	attentive(ws, t = Date.now()) {
		let a = null;
		try {
			a = ws.deserializeAttachment();
		} catch {}
		const fresh = t - (a?.seen ?? 0) < Number(this.env.ATTENTIVE_MS ?? ATTENTIVE_MS);
		return fresh && a?.visible !== false && a?.active !== false;
	}

	/**
	 * A message from this socket's page: when, what it said of itself, the
	 * game it runs (status), and since when it has been hidden.
	 */
	heard(ws, msg) {
		const a = attachment(ws);
		const t = Date.now();
		const flag = (k) => (typeof msg?.[k] === "boolean" ? msg[k] : (a?.[k] ?? null));
		const visible = flag("visible");
		const game = msg?.t === "status" ? gameOf(msg) : (a?.game ?? null);
		const hiddenAt = visible === false ? (a?.visible === false && a.hiddenAt ? a.hiddenAt : t) : null;
		try {
			ws.serializeAttachment({ seen: t, visible, active: flag("active"), game, hiddenAt });
		} catch {}
	}

	/** AWAY_MS, or the test's (env). */
	awayMs() {
		return Number(this.env.AWAY_MS ?? AWAY_MS);
	}

	/**
	 * Whether every open page (but `gone`, closing) is away at `t`, and when
	 * the next hidden one will be.
	 */
	awayNow(t = Date.now(), gone = null) {
		const pages = this.state.getWebSockets().filter((s) => s !== gone);
		let next = Infinity;
		const away = pages.every((ws) => {
			const a = attachment(ws);
			// A page from before these flags says nothing of itself: here.
			if (!a || (a.visible == null && a.active == null)) return false;
			if (a.visible === false) {
				const at = (a.hiddenAt ?? t) + this.awayMs();
				if (t >= at) return true;
				next = Math.min(next, at);
				return false;
			}
			return a.active === false && !a.game;
		});
		return { away: pages.length > 0 && away, next };
	}

	/**
	 * Online or away now: kept in storage (it outlives hibernation), the
	 * alarm set for the next hidden page's turn. `changed`: not what was
	 * last decided.
	 */
	async decide(gone = null) {
		const { away, next } = this.awayNow(Date.now(), gone);
		if (Number.isFinite(next)) await this.state.storage.setAlarm(next);
		const changed = ((await this.state.storage.get("away")) ?? false) !== away;
		if (changed) await this.state.storage.put("away", away);
		return { away, changed };
	}

	/** Online or away, written to D1 when it changed. */
	async settle(account, gone = null) {
		const { away, changed } = await this.decide(gone);
		if (!changed) return;
		await this.env.DB?.prepare("UPDATE presence SET online = ? WHERE account = ? AND online != 0")
			.bind(away ? 2 : 1, account)
			.run()
			.catch((err) => console.error("presence", err));
	}

	async alarm() {
		const account = await this.state.storage.get("account");
		if (account && this.state.getWebSockets().length) await this.settle(account);
	}

	async fetch(request) {
		const url = new URL(request.url);
		if (url.pathname === "/push") {
			const msg = await request.text();
			let delivered = 0;
			let attentive = 0;
			for (const ws of this.state.getWebSockets()) {
				try {
					ws.send(msg);
					delivered++;
					if (this.attentive(ws)) attentive++;
				} catch {}
			}
			return Response.json({ delivered, attentive });
		}
		if (request.headers.get("Upgrade") !== "websocket") return new Response("websocket required", { status: 426 });
		const account = request.headers.get("X-Account");
		if (!account) return new Response("no account", { status: 400 });
		const pair = new WebSocketPair();
		const [client, server] = Object.values(pair);
		this.state.acceptWebSocket(server, [account]);
		server.serializeAttachment({ seen: Date.now(), visible: null, active: null, game: null, hiddenAt: null });
		await this.state.storage.put({ account, away: false });
		await this.presence(account, 1, null);
		return new Response(null, { status: 101, webSocket: client, headers: { "Sec-WebSocket-Protocol": "neon" } });
	}

	async webSocketMessage(ws, data) {
		const [account] = this.state.getTags(ws);
		let msg;
		try {
			msg = JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data));
		} catch {
			return;
		}
		this.heard(ws, msg);
		if (msg?.t === "status") {
			const { away } = await this.decide();
			await this.presence(account, away ? 2 : 1, gameOf(msg));
		} else if (msg?.t === "ping") {
			// A heartbeat comes from an open page: online (or away), whatever an
			// older Worker wrote (it once set online = 0 on "appear offline").
			const { away } = await this.decide();
			await this.env.DB?.prepare("UPDATE presence SET at = ?, online = ? WHERE account = ?").bind(Date.now(), away ? 2 : 1, account).run();
			ws.send(JSON.stringify({ t: "pong" }));
		} else if (msg?.t === "vis") {
			await this.settle(account);
		}
	}

	async webSocketClose(ws) {
		const [account] = this.state.getTags(ws);
		const left = this.state.getWebSockets().filter((s) => s !== ws).length;
		if (!left) {
			await this.state.storage.put("away", false);
			await this.presence(account, 0, null);
		} else await this.settle(account, ws);
	}

	async webSocketError(ws) {
		await this.webSocketClose(ws);
	}

	async presence(account, online, game) {
		if (!this.env.DB || !account) return;
		await this.env.DB.prepare(
			`INSERT INTO presence (account, online, game, at) VALUES (?, ?, ?, ?)
			 ON CONFLICT (account) DO UPDATE SET online = excluded.online, game = excluded.game, at = excluded.at`,
		)
			.bind(account, online, game, Date.now())
			.run()
			.catch((err) => console.error("presence", err));
	}
}
