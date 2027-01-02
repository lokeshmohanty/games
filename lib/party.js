// lib/party.js — the persistent party shell.
//
// The party is the thing that lasts; a game is just what it is currently
// mounting. Because every game is a module (see lib/games.js) and the room is
// a mesh (see lib/net.js), switching games is a DOM swap rather than a page
// navigation, so nobody reconnects and nobody re-scans anything.
//
// What this screen owns:
//   - the roster: who is here, what they are called, which team they are on
//   - recruiting: ANY member can mint an invite, not only the host
//   - the game switcher, with the roster validated against each game's shape
//   - host controls: hand over the crown, remove someone, delete the party
//   - succession: when the host goes, the crown passes to the longest-present
//     remaining member automatically
//
// A classic script on window.NeonArcade, bundled into the shell by src/main.tsx
// (docs/spa.md).

(() => {
	// Shared with lib/lobby.js, loaded first.
	const { el, savedName, rememberName, shareBlock } = NeonArcade;

	// Room-server join failures (lib/room-join.js), in the party screen's own
	// words. Anything not listed shows the reason's own message, which
	// room-join already words for a person.
	const JOIN_ERRORS = {
		unreachable: "Could not reach the room server. Check your connection and retry.",
	};
	// The network failed us, not the party: worth trying again as-is.
	// "no-route" too — the pair of networks had no path this time, and a
	// phone that moves to other wifi or a hotspot may well have one.
	const RETRYABLE = new Set(["unreachable", "blocked", "no-route"]);
	// The server's answer that the seat a rejoin token claims is gone for good.
	// "no-answer" is not one: the party may only be slow to answer, so
	// room-join keeps the claim and the token, and the screen offers RETRY
	// beside START A NEW PARTY (which gives the claim back).
	const SEAT_GONE = new Set(["no-room", "id-taken", "bad-code", "full"]);

	// This device's player colour (Lokesh, 2026-11-21: "every game with
	// colours"): an index into the theme's --p1…--p8, never a colour, since
	// every theme draws them differently. Remembered per game (Lokesh,
	// 2026-12-01: "colours depend on the game"), offered to each party as our
	// record's `colorWant` for the game in hand; the host's record settles
	// `color` (net.js assignColors: the first to pick keeps it). A game with
	// no player colours (manifest "colors": false, and every web app) has no
	// picker. docs/index.md "Player colours".
	const COLORS_KEY = "neon.colors"; // { gameId: index }
	const OLD_COLOR_KEY = "neon.color"; // the one pick for every game, before 2026-12-01
	const paletteIndex = (v) => {
		const i = v == null ? NaN : Number(v);
		return Number.isInteger(i) && i >= 0 && i < (NeonArcade.PALETTE_SIZE ?? 8) ? i : null;
	};
	const savedColors = () => {
		try {
			const all = JSON.parse(localStorage.getItem(COLORS_KEY) ?? "{}");
			return all && typeof all === "object" && !Array.isArray(all) ? all : {};
		} catch {
			return {};
		}
	};
	/** This device's pick for `gameId`: its own, else the one pick made before picks were per game. */
	const savedColor = (gameId) => {
		const own = paletteIndex(savedColors()[gameId]);
		if (own !== null) return own;
		try {
			return paletteIndex(localStorage.getItem(OLD_COLOR_KEY));
		} catch {
			return null;
		}
	};
	const saveColor = (gameId, i) => {
		try {
			localStorage.setItem(COLORS_KEY, JSON.stringify({ ...savedColors(), [gameId]: i }));
		} catch {}
	};
	/** Does `game` colour its players? Not one that says "colors": false, nor a web app. */
	const hasColors = (game) => !!game && game.colors !== false && game.kind !== "shared";
	const colorNames = () => NeonArcade.theme?.playerNames?.() ?? ["Red", "Yellow", "Blue", "Magenta", "Green", "Orange", "Purple", "Teal"];
	/** A seat's colour as CSS: its member's settled `color`, else its place. */
	const seatColor = (m, i = 0) => `var(--p${((Number.isInteger(m?.color) ? m.color : i) % 8) + 1})`;

	// ------------------------------------------- another site's game, together
	//
	// Lokesh, 2026-12-10 (docs/external-games.md): a party can pick one of the
	// External Games whose entry in src/external.json declares lobby links
	// (`join`, a pattern; `joinUrl`, the address a bare lobby id fills in).
	// The arcade cannot see inside that site, so the host makes a lobby there
	// and pastes its invite link; the party carries it, on the host's record
	// (`external`: { id, link }), to every member as one button.

	/** The External Games a party can play together: those that declare lobby links. */
	const partyExternals = () => (NeonArcade.EXTERNAL ?? []).filter((x) => typeof x.join === "string" && typeof x.joinUrl === "string");
	const externalOf = (id) => (id ? (partyExternals().find((x) => x.id === id) ?? null) : null);
	/**
	 * `text` as `site`'s lobby link, or null: only an address its `join`
	 * pattern takes, on the site's own https host; a bare lobby id goes into
	 * `joinUrl` and must pass the same. Nothing else is ever sent through the
	 * party, nor opened from it — a guest checks what arrives again.
	 */
	function joinLink(site, text) {
		if (!site?.join || typeof text !== "string") return null;
		const ok = (u) => {
			try {
				const url = new URL(u);
				return new RegExp(site.join).test(u) && url.protocol === "https:" && url.hostname === new URL(site.url).hostname ? u : null;
			} catch {
				return null;
			}
		};
		const t = text.trim();
		if (ok(t)) return t;
		return /^[A-Za-z0-9_-]{1,64}$/.test(t) && site.joinUrl ? ok(site.joinUrl.replace("{id}", t)) : null;
	}
	NeonArcade.joinLink = joinLink;

	/**
	 * @param {HTMLElement} container  where the party screen lives
	 * @param {HTMLElement} stage      where a mounted game builds itself
	 */
	NeonArcade.mountParty = (container, stage) => {
		container.replaceChildren();
		// A match whose page died (a closed tab, a crash) leaves its marker behind: one
		// nobody has renewed for hours was left, once the party has had its chance to rejoin (lib/stats.js sweepLater).
		NeonArcade.stats?.sweepLater?.();

		const shell = el("div", { className: "lobby party" });
		const title = el("h1", { className: "lobby-title", textContent: "PARTY" });
		const sub = el("p", { className: "lobby-sub" });
		// The game's description, under its name on its table, its friends
		// lobby and a one-device game's START (Lokesh, 2026-12-07: "move it
		// to the game page … where we select the number of players"; the
		// portal card no longer carries it). Three lines, then MORE.
		const about = el("div", { className: "lobby-about" });
		about.hidden = true;
		const aboutText = el("p", { className: "lobby-desc" });
		aboutText.id = "lobby-desc";
		const aboutMore = el("button", { className: "lobby-more", type: "button", textContent: "MORE" });
		aboutMore.setAttribute("aria-controls", "lobby-desc");
		aboutMore.onclick = () => {
			const open = !about.classList.contains("is-open");
			about.classList.toggle("is-open", open);
			aboutMore.textContent = open ? "LESS" : "MORE";
			aboutMore.setAttribute("aria-expanded", String(open));
		};
		about.append(aboutText, aboutMore);
		const body = el("div", { className: "lobby-stage" });
		const statusEl = el("div", { className: "lobby-status" });
		shell.append(title, about, sub, body, statusEl);
		/** The description of the game in hand, or none; MORE only when three lines do not hold it. */
		function showAbout(game) {
			const text = game?.description ?? "";
			if (aboutText.textContent !== text) {
				aboutText.textContent = text;
				about.classList.remove("is-open");
				aboutMore.textContent = "MORE";
				aboutMore.setAttribute("aria-expanded", "false");
			}
			about.hidden = !text;
			if (!text) return;
			aboutMore.hidden = false;
			requestAnimationFrame(() => {
				if (about.classList.contains("is-open")) return;
				aboutMore.hidden = aboutText.scrollHeight <= aboutText.clientHeight + 1;
			});
		}
		// The one-page shell keeps the party across views, so "← Games"
		// no longer leaves it: this does (lib/lobby.js asks first).
		if (NeonArcade.shell) {
			const leave = el("a", { className: "neon-btn", href: "./", textContent: "LEAVE PARTY" });
			leave.dataset.leaves = "";
			// A live room is lib/lobby.js's to leave (leaveParty). Without one —
			// reconnecting, RETRY, "open in another tab" — there is still a
			// saved seat to give back, or the next visit reconnects to it, or
			// finds it "open in another tab" (2026-11-15).
			leave.addEventListener("click", (e) => {
				if ((!closed && room && !room.closed) || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
				e.preventDefault();
				if (leave.dataset.going) return;
				leave.dataset.going = "1";
				forgetSeat().finally(() => (location.href = leave.href));
			});
			const row = el("div", { className: "lobby-row party-leave" });
			row.append(leave);
			shell.append(row);
		}
		container.append(shell);

		let room = null;
		let mounted = null; // { id, handle, host } — host: who held the crown at mount
		let lastPlayed = null; // the id of the game mounted last: between games, the colours picked are its
		let stopScanner = null;
		let invitePanel = null;
		// The room-server code this party is meeting under, when it is: the
		// one number a newcomer can type instead of carrying an invite and a
		// reply by hand. Set by whichever flow hosted or joined through the
		// room server; null for a classic-invite-only party.
		let partyCode = null;
		// Whether the party code's QR is unfolded. It survives re-renders, which
		// rebuild the whole screen on every roster change.
		let codeQrOpen = false;
		let codeQr = null; // { link, canvas } — the party code's QR, drawn once
		// The game the address names (./?game=connect4, a portal card's link):
		// offered up front — PLAY A BOT, INVITE A FRIEND, START GAME — until it
		// has been started once, then this is an ordinary party (Lokesh,
		// 2026-11-13: a game's link is a party shortcut). CHANGE PLAYERS and
		// PLAY WITH FRIENDS (below) offer the game in hand up front again, so
		// it becomes that game.
		let quickGame = (() => {
			const id = new URLSearchParams(location.search).get("game");
			return id && NeonArcade.getGame(id) ? id : null;
		})();
		let quick = false; // hostFlow sets it: this load hosts a fresh party for quickGame
		// Its frame starts building now, while the party is still being set
		// up, so the mount finds the files fetched (lib/bridge.js).
		if (quickGame) NeonArcade.prefetchFrame?.(NeonArcade.getGame(quickGame));
		// A game page's first choice (Lokesh, 2026-11-13): null until picked,
		// then "bots" (seats filled with bots, no code on show) or "friends"
		// (the party code, invites). Someone joining by code means friends.
		let quickMode = null;
		// PLAY WITH BOTS from a card, or a one-device game: nobody else is
		// coming, so hostFlow hosts at once, without the room server's probe
		// and dial (up to 2.5 s + 8 s on a phone), and the game starts with no
		// START tap. A party code is fetched later, only if friends are
		// wanted (ensureCode). Measured 2026-11-14 (docs/perf.md): a cold
		// PLAY WITH BOTS took 7.3 s and a tap to reach the game.
		let autoStart = false;
		// The shared pre-game page (Lokesh, 2026-12-10: "every other party
		// member sees the SAME page live, read-only"). The host's game in
		// hand goes on its own record as `pregame` ({ game, mode, keep });
		// everyone else draws the page from it (watchBlock), with "<host> is
		// setting up the game", and only their colour and the rules to touch.
		// `listPick`: the host picked it from the party's game list, so START
		// keeps the roster's teams (the table's own rule seats a card's pick).
		let listPick = false;
		// The host's choice of who plays when more are here than the game
		// seats (sitList): member ids, first in line first; everyone it does
		// not name follows in join order. Travels with the pregame record.
		let sitOrder = [];
		// render() is taking the screen apart: removing the focused name field
		// fires its blur, which must not save the name mid-typing (below).
		let rebuilding = false;
		let pickedFromList = false; // ever: an ordinary party, not one a game's address opened (guardParty)
		let watchId = null; // a guest: the game the host is setting up, while its page shows
		// The last pregame seen on another host's record, kept when that host
		// goes: an heir carries the page on (render, heir mid-setup).
		let seenPregame = null;
		let lastHost = null;
		// The pre-game page's rules (rulesBlock): open for which game, and
		// whether they are. Open by default on a device that has not read them.
		let rulesFor = null;
		let rulesOpen = false;
		let pregameShown = null; // the game whose pre-game page is on screen now
		// Host: the External Game whose lobby panel is up (pickExternal), the
		// link shared for it, and what is typed in its field (kept across rebuilds).
		let extPick = null;
		let extLink = null;
		let extDraft = null;
		let extError = "";
		let extFocus = null; // the field's caret, while a rebuild puts it back
		// The party screen's game list: its search and chips (kept across its
		// rebuilds) and its sort (kept on this device).
		let gameQuery = "";
		let searchFocus = null; // the search's caret, while a rebuild puts it back
		let gameChips = [];
		let gameSort = (() => {
			try {
				return localStorage.getItem("neon.party.sort");
			} catch {
				return null;
			}
		})();
		// Set when hostFlow skipped the room server on purpose (autoStart):
		// the one kind of party ensureCode may host again under a code. A
		// party hosted classically because the server was down keeps its
		// classic invites.
		let skippedServer = false;
		// A card's PLAY WITH BOTS / PLAY WITH FRIENDS (lib/portal.js) arrives as
		// ?mode=bots|friends: that choice is made already. Taken once.
		let pendingMode = (() => {
			const m = new URLSearchParams(location.search).get("mode");
			return m === "bots" || m === "friends" ? m : null;
		})();
		// A tap's ?start=1 (or PLAY SOMETHING's ?start=pick): the game's
		// remembered (or smallest) table at once, with no table on screen, so
		// it stays one tap. Taken once.
		let startNow = new URLSearchParams(location.search).has("start");
		// PLAY SOMETHING's random pick (?start=pick): the remembered table's
		// size, every other seat a bot (Lokesh, 2026-11-23: "Bots only for
		// random picks"), and the PERSON seats saved for that game left as
		// they were. A card's tap (?start=1) seats them. Until a table drawn
		// on screen starts instead (CHANGE PLAYERS).
		let botsOnly = new URLSearchParams(location.search).get("start") === "pick";
		// A room-server join still meeting the party: { ctl, done }, so START
		// A NEW PARTY can cancel it (see startFresh). Null otherwise.
		let joining = null;
		// Set the moment this page is done with its party (deleted, removed,
		// closed by the host). The room keeps firing callbacks until its links
		// are torn down — deleteParty waits 250ms for the notice to drain — and
		// a render in that window would paint the live roster over the
		// terminal screen.
		let closed = false;
		const presence = NeonArcade.presence();
		// The party screen pulled up over a running game (PARTY), which keeps
		// running underneath; and the pill that does it, shown only mid-game.
		let peeking = false;
		const partyPill = el("button", { className: "party-pill", textContent: "PARTY" });
		partyPill.hidden = true;
		partyPill.onclick = () => setPeek(true);
		// Beside it, FEEDBACK and FAVOURITE for the game in hand — the one
		// running, else the one a game page sent us here for (Lokesh,
		// 2026-11-14: moved here from every portal card).
		const topActions = el("div", { className: "top-actions" });
		const topButton = (cls, icon, label) => {
			const b = el("button", { className: `top-btn ${cls}`, type: "button" });
			b.append(el("span", { className: "icon", textContent: icon, "aria-hidden": "true" }), el("span", { className: "label", textContent: label }));
			return b;
		};
		const feedbackBtn = topButton("top-feedback", "💬", "Feedback");
		const favBtn = topButton("top-fav", "☆", "Favourite");
		// "?": the game's rules (manifest "rules"), any time (lib/rules.js).
		const rulesBtn = topButton("top-rules", "?", "Rules");
		// 🏆: your records and achievements for it (lib/records.js). In the band
		// only while no game runs: mid-game the band is full on a phone (← GAMES
		// would lose its word), and it is on the PARTY screen instead
		// (lib/account-ui.js partyBlock).
		const recordsBtn = topButton("top-records", "🏆", "Records");
		const inHand = () => mounted?.id ?? watchId ?? quickGame;
		const titleOf = (id) => NeonArcade.CATALOG?.find((g) => g.id === id)?.title ?? NeonArcade.getGame(id)?.name ?? id;
		rulesBtn.onclick = () => inHand() && NeonArcade.rules?.show(NeonArcade.getGame(inHand()));
		recordsBtn.onclick = () => inHand() && NeonArcade.records?.sheet(inHand());
		feedbackBtn.onclick = () => inHand() && NeonArcade.accountUi?.feedback(inHand(), titleOf(inHand()));
		favBtn.onclick = () => {
			const id = inHand();
			if (!id || !NeonArcade.stats) return;
			const on = NeonArcade.stats.toggleFav(id);
			NeonArcade.toast(on ? `${titleOf(id)} is a favourite.` : `${titleOf(id)} is no longer a favourite.`);
		};
		function paintTop() {
			const id = inHand();
			feedbackBtn.hidden = favBtn.hidden = !id;
			rulesBtn.hidden = !id || !NeonArcade.rules?.has(NeonArcade.getGame(id));
			recordsBtn.hidden = !id || !!mounted || !NeonArcade.records?.has(id);
			if (!id) return;
			const title = titleOf(id);
			rulesBtn.title = `How to play ${title}`;
			rulesBtn.setAttribute("aria-label", rulesBtn.title);
			recordsBtn.title = `Your records in ${title}`;
			recordsBtn.setAttribute("aria-label", recordsBtn.title);
			const on = !!NeonArcade.stats?.isFav(id);
			favBtn.setAttribute("aria-pressed", String(on));
			favBtn.querySelector(".icon").textContent = on ? "★" : "☆";
			favBtn.title = `${on ? "Remove" : "Add"} ${title} ${on ? "from" : "to"} favourites`;
			favBtn.setAttribute("aria-label", favBtn.title);
			feedbackBtn.title = `Feedback on ${title}`;
			feedbackBtn.setAttribute("aria-label", feedbackBtn.title);
		}
		topActions.append(rulesBtn, recordsBtn, feedbackBtn, favBtn, partyPill);
		// One row across the top (lib/styles.css .top-band): "← Games" at the
		// left, these at the right. Two fixed pills overlapped once the
		// phone's text was larger (Firefox at 130%, Lokesh's phone,
		// 2026-11-15); in one row ← GAMES gives up its word instead.
		const band = el("div", { className: "top-band" });
		const back = document.querySelector("#party-layer > .portal-link");
		if (back) band.append(back);
		band.append(topActions);
		document.body.append(band);
		// ← GAMES whole when its word fits beside the right end, else the
		// arrow alone (.is-tight). The word is measured even while hidden
		// (lib/styles.css), so the choice cannot flip back and forth.
		const fitBack = () => {
			const word = back?.querySelector(".label");
			if (!word || !band.clientWidth) return;
			const gap = (n) => parseFloat(getComputedStyle(n).columnGap) || 0;
			const whole = back.querySelector(".icon").offsetWidth + gap(back) + word.offsetWidth + 24 + 2; // its padding and border
			back.classList.toggle("is-tight", whole > band.clientWidth - topActions.offsetWidth - gap(band));
		};
		if (back && "ResizeObserver" in window) {
			const fit = new ResizeObserver(fitBack);
			fit.observe(band);
			fit.observe(topActions);
			document.fonts?.ready.then(fitBack);
		}
		paintTop();
		NeonArcade.stats?.onChange((what) => what === "favs" && paintTop());

		// Pending check that the crown really moved under a running game.
		let crownTimer = null;
		// Cut off from the side of a split party that holds the crown
		// (net.js _lose): the game stops and the screen says so.
		let lost = false;
		// Every way off this page asks first while the party is live (lobby.js).
		// A party a game page opened is "you and the bots" until someone joins:
		// walking off it alone is not asked (see guardParty).
		NeonArcade.guardParty({ room: () => (closed ? null : room), askAlone: () => !quickGame || pickedFromList });
		// Signing in (or the friends list arriving) changes the party screen.
		NeonArcade.account?.onChange(() => {
			NeonArcade.account?.attach(room);
			render();
		});

		const setStatus = (text, kind) => {
			statusEl.textContent = text;
			statusEl.className = "lobby-status" + (kind ? ` is-${kind}` : "");
		};

		// ------------------------------------------------------ game mounting

		function syncGame() {
			if (closed || lost) return;
			const wanted = room?.getGame() ?? null;
			if (mounted?.id === wanted) return;

			if (mounted) {
				// Ended because the crown moved under it (checkCrown): say so,
				// or a game vanishing mid-move reads as a crash.
				if (!wanted && room && mounted.host !== room.hostId()) {
					const was = room.getMember(mounted.host);
					NeonArcade.toast(
						was
							? `The host changed, so the game ended — ${room.getMember(room.hostId())?.name ?? "the new host"} picks the next one.`
							: "The host left, so the game ended.",
						"warn",
					);
				}
				// Ending or switching the game on this phone while its match is
				// live is leaving it: a loss, or a fail (lib/stats.js). When the host
				// did it, or the crown moved, it is not this player's doing.
				if (room?.isHost() && mounted.host === room.selfId) NeonArcade.stats?.abandonLive?.();
				else NeonArcade.stats?.forgetLive?.();
				// A game that leaves a loop or a listener behind would fight the next
				// one for input, so unmount is not optional.
				try {
					mounted.handle?.unmount?.();
				} catch (err) {
					console.error("unmount failed", err);
				}
				stage.replaceChildren();
				mounted = null;
			}
			setPeek(false);
			if (!wanted) NeonArcade.account?.status(null);
			partyPill.hidden = !wanted;
			paintTop();
			NeonArcade.keepAwake(!!wanted);
			if (!wanted) {
				container.hidden = false;
				stage.hidden = true;
				render();
				return;
			}

			const game = NeonArcade.getGame(wanted);
			if (!game) return setStatus(`Unknown game "${wanted}".`, "error");

			container.hidden = true;
			stage.hidden = false;
			const ctx = NeonArcade.gameContext({
				root: stage,
				room,
				teamOf: (id) => room.getMember(id)?.team ?? null,
				onEnd: () => room.isHost() && room.setGame(null),
			});
			// A game says how it ended (its `result`, lib/sdk-host.js). Kept
			// on this device (lib/stats.js), once per run and ranking however
			// often it is reported; then offered to whoever listens — the
			// account's match report (lib/account.js).
			const run = room.getRun?.() ?? null;
			ctx.reportResult = (r) => {
				const how = NeonArcade.stats?.record(wanted, r, {
					me: room.selfId,
					key: `${run}|${r?.match ?? 0}|${JSON.stringify(r?.ranking)}`,
					run,
				});
				if (how) NeonArcade.onResult?.({ game: wanted, run, result: r, how, room });
				return how; // falsy: a result this device already had
			};
			NeonArcade.stats?.played(wanted);
			NeonArcade.account?.status(wanted);
			try {
				// CHANGE PLAYERS and PLAY WITH FRIENDS on the end card
				// (lib/sdk-managed.js), for the host alone with bots.
				ctx.canChangePlayers = canChangePlayers;
				ctx.changePlayers = changePlayers;
				ctx.canPlayWithFriends = canPlayWithFriends;
				ctx.playWithFriends = playWithFriends;
				ctx.seatNewcomers = () => seatNewcomers(game);
				mounted = { id: wanted, handle: game.mount(ctx), host: room.hostId(), ctx, run };
				lastPlayed = wanted;
				paintTop();
				syncAddress();
				// The rules no longer pop up as a game starts (Lokesh,
				// 2026-12-10): they were on the pre-game page. Someone still
				// reading them there at START reads on, in the sheet over the
				// game (and a game may wait for them: `rulesOpen`, sdk-v2.md).
				pregameShown = null;
				if (rulesOpen && rulesFor === wanted) {
					rulesOpen = false;
					NeonArcade.rules?.show(game);
				}
				publishReading();
				const hi = mountedNotice();
				handoverNotice();
				if (!room.isHost() && room.hostId()) hi.send({ game: wanted }, { target: room.hostId() });
			} catch (err) {
				console.error(err);
				mounted = null;
				partyPill.hidden = true;
				paintTop();
				NeonArcade.keepAwake(false);
				container.hidden = false;
				stage.hidden = true;
				setStatus(`${game.name} failed to start: ${err.message}`, "error");
			}
		}

		/**
		 * A member who mounts the game the host is running says so, and the
		 * host's game hears it as `onPeerJoin(id, { back: true })`. This is
		 * for a returner after a reload: net.js fires onPeerJoin only for a new
		 * id, never for a held seat coming back — and when it does re-announce
		 * one, it is before their page has mounted anything, so whatever the
		 * game pushed then was lost. Only the fresh mount knows when it is ready.
		 * A newcomer's notice repeats what net.js already triggered, which
		 * every game's onPeerJoin takes as a harmless second push.
		 */
		function mountedNotice() {
			const action = room.makeAction("p$mounted");
			action.onMessage = (msg, { peerId }) => {
				if (!room.isHost() || mounted?.id !== msg?.game) return;
				mounted.handle?.onPeerJoin?.(peerId, { back: true });
			};
			return action;
		}

		/**
		 * Pull the party screen up over the running game, or put it away. The
		 * game keeps running underneath — nobody else's round waits on this —
		 * and the screen gains BACK TO GAME, and END GAME for the host.
		 */
		function setPeek(on) {
			on = on && !!mounted && !closed;
			if (on === peeking) return;
			peeking = on;
			container.classList.toggle("party-peek", on);
			container.hidden = !on && !!mounted;
			partyPill.hidden = on || !mounted;
			if (on) {
				container.scrollTop = 0;
				render();
			}
		}

		/**
		 * The crown moved under a running game. Every game keeps its state on
		 * the host that started it, so a new host has nothing to carry on
		 * from: the game is over, and saying so beats a board that silently
		 * never moves again. The new host ends it for everyone (only the host
		 * can set the game); the rest hear it through the record and are told
		 * in syncGame. Not on the spot — a crown can flicker for a moment
		 * while two computed heirs settle (net.js _outranks), and a false
		 * alarm must not end anybody's game.
		 */
		const CROWN_SETTLE_MS = 1500;
		function checkCrown() {
			if (!mounted || closed || crownTimer || room.hostId() === mounted.host) return;
			crownTimer = setTimeout(() => {
				crownTimer = null;
				if (!mounted || closed || room.closed || room.hostId() === mounted.host) return;
				if (room.isHost()) return takeOverGame();
				// We held the crown and it moved on (a blip long enough for the
				// party to crown the heir): our copy of the game still thinks it
				// is the referee. Mount it again as a guest; the new host's game
				// hears the mounted notice and sends us where things stand.
				if (mounted.host === room.selfId) remountAsGuest();
			}, CROWN_SETTLE_MS);
		}

		/**
		 * The crown moved to us under a running game. A game that can carry on
		 * from what everyone was sent — `takeOver()` returning true — does, and
		 * the departed host's seat is held like any lost player's (Lokesh,
		 * 2026-11-13); one that cannot (its state, or a secret it needs, lived
		 * only on the old host) ends as before. The others are told which.
		 */
		async function takeOverGame() {
			const name = NeonArcade.getGame(mounted.id)?.name ?? "The game";
			const was = mounted;
			let kept = false;
			mounted.ctx.isHost = true;
			try {
				// A framed game answers across its frame (lib/bridge.js), so this
				// may be a promise; an in-page game's plain boolean awaits the same.
				kept = !!(await mounted.handle?.takeOver?.());
			} catch (err) {
				console.error("takeOver failed", err);
			}
			if (mounted !== was || closed) return;
			if (!kept) {
				mounted.ctx.isHost = false;
				return room.setGame(null);
			}
			mounted.host = room.selfId;
			room.makeAction("p$handover").send({ game: mounted.id });
			NeonArcade.toast(`You are the host now — ${name} goes on.`, "good");
		}

		/** Guests: the new host kept the game going, so it is theirs now. */
		function handoverNotice() {
			room.makeAction("p$handover").onMessage = (msg, { peerId }) => {
				if (!mounted || msg?.game !== mounted.id || peerId !== room.hostId()) return;
				if (mounted.host === peerId) return;
				mounted.host = peerId;
				const name = NeonArcade.getGame(mounted.id)?.name ?? "The game";
				NeonArcade.toast(`${room.getMember(peerId)?.name ?? "The new host"} carries ${name} on.`, "good");
			};
		}

		function remountAsGuest() {
			const id = mounted.id;
			try {
				mounted.handle?.unmount?.();
			} catch (err) {
				console.error("unmount failed", err);
			}
			stage.replaceChildren();
			mounted = null;
			syncGame();
			if (mounted?.id === id) mounted.host = room.hostId();
		}

		// ------------------------------------------------------------- render

		/**
		 * The party's six-digit code for INVITE, whoever this member is (Lokesh,
		 * 2026-11-16: any party member can invite a friend). The host and anyone
		 * in by code know it; a member in by a classic invite does not, so
		 * whoever knows it publishes it in the party record (meta `pcode`, which
		 * only members see) and the rest read it there — the host's first.
		 */
		function sharedCode() {
			if (partyCode && room.self()?.pcode !== partyCode) room.setMeta({ pcode: partyCode });
			if (partyCode) return partyCode;
			const valid = (m) => (/^\d{6}$/.test(String(m?.pcode ?? "")) ? m.pcode : null);
			return valid(room.getMember(room.hostId())) ?? room.getMembers().map(valid).find(Boolean) ?? null;
		}

		// TAKE OVER shows 30 s into a held crown with no party event to draw it.
		let takeOverShown = false;
		const takeOverWatch = setInterval(() => {
			if (closed) return clearInterval(takeOverWatch);
			const offered = !!room?.takeOverOffered?.();
			if (offered === takeOverShown) return;
			takeOverShown = offered;
			render();
		}, 1000);

		function render() {
			if (!room || closed) return;
			if (lost) return lostScreen();
			syncAddress();
			// The game in hand may have changed: its own pick, or none.
			offerColor();
			NeonArcade.account?.attach(room);
			// Behind a running game nobody can see it, and every roster event
			// (a mark, a meta change, a team move) used to rebuild it all, QR
			// included. setPeek and the game's end both render on the way back.
			if (container.hidden && mounted && !peeking) return;
			// A name being typed survives the rebuild: value, caret and focus.
			const typing = document.activeElement?.dataset?.partyName !== undefined
				? { value: document.activeElement.value, at: document.activeElement.selectionStart, to: document.activeElement.selectionEnd }
				: null;
			// So does the game search: its text, caret and focus.
			// (Two rebuilds back to back: the second finds the field already
			// gone, so the first's caret waits in `searchFocus` until restored.)
			const searching = document.activeElement?.dataset?.partySearch !== undefined
				? { at: document.activeElement.selectionStart, to: document.activeElement.selectionEnd }
				: searchFocus;
			searchFocus = searching;
			// A quick-table control in use keeps the focus across the rebuild.
			qtFocus = document.activeElement?.dataset?.qt ?? null;
			// So does a colour swatch.
			colorFocus = document.activeElement?.dataset?.color ?? null;
			// And the External Game's link field.
			extFocus = document.activeElement?.dataset?.extLink !== undefined ? { at: document.activeElement.selectionStart, to: document.activeElement.selectionEnd } : null;
			rebuilding = true;
			try {
				body.replaceChildren();
			} finally {
				rebuilding = false;
			}
			const me = room.self();
			const isHost = room.isHost();
			takeOverPregame(isHost);

			const quickOn = quick && isHost && !mounted && !closed;
			// A guest: the host's pre-game page, read-only.
			const watching = !isHost && !mounted ? watchedGame() : null;
			watchId = watching?.game.id ?? null;
			if (watching) offerColor();
			const shownGame = quickOn ? NeonArcade.getGame(quickGame) : watching?.game ?? null;
			pregameShown = shownGame && (watching || quickMode) ? shownGame.id : null;
			publishPregame(quickOn);
			publishReading();
			paintTop();
			// Another site's game (pickExternal): its lobby link, and nothing of
			// a game here — no seats, bots, options, records or rules.
			if (!isHost) extPick = extLink = null;
			const ext = externalShown(isHost);
			publishExternal(isHost ? ext : null);
			if (ext) {
				rulesBtn.hidden = recordsBtn.hidden = feedbackBtn.hidden = favBtn.hidden = true;
				title.textContent = ext.site.title;
				showAbout(null);
				externalBlock(ext, isHost);
				return;
			}
			title.textContent = shownGame ? shownGame.name : "PARTY";
			showAbout(shownGame);
			sub.textContent = isHost
				? "You are the host. Add players, choose a game."
				: "Waiting for the host to start something.";
			if (quickOn) quickBlock();
			if (watching) watchBlock(watching);
			// Played on one device: nobody to name yourself to, invite or list.
			if (quickOn && NeonArcade.getGame(quickGame).local) return;
			// A game page before its choice, or playing the bots: no code, no
			// roster to manage — the two buttons, or the bot controls, are all.
			if (quickOn && quickMode !== "friends") return;

			// -- over a running game -------------------------------------------
			if (peeking && mounted) {
				const name = NeonArcade.getGame(mounted.id)?.name ?? "the game";
				sub.textContent = isHost
					? `${name} is still running. End it to pick another, or go back to it.`
					: `${name} is still running. The host can end it.`;
				const peekRow = el("div", { className: "lobby-row" });
				const back = el("button", { className: "neon-btn neon-btn--accent", textContent: "BACK TO GAME" });
				back.onclick = () => setPeek(false);
				peekRow.append(back);
				if (isHost) {
					const end = el("button", { className: "neon-btn", textContent: "END GAME" });
					end.onclick = async () => {
						const ok = await NeonArcade.ask(`End ${name} for everyone and go back to the party?`, {
							ok: "END GAME",
							cancel: "KEEP PLAYING",
						});
						if (ok && mounted && room.isHost()) room.setGame(null);
					};
					peekRow.append(end);
				}
				// The seats of a game played alone, for the next round (the
				// end card has it too, in a managed game; this is every game's).
				// Both end the game, so both ask first, as END GAME does (the
				// end card's, between rounds, need not).
				const ending = async (what, ok, go) => {
					if (await NeonArcade.ask(`End ${name} and ${what}?`, { ok, cancel: "KEEP PLAYING" })) go();
				};
				if (canChangePlayers()) {
					const seats = el("button", { className: "neon-btn party-seats", textContent: "CHANGE PLAYERS" });
					seats.onclick = () => ending("change the players", "CHANGE PLAYERS", changePlayers);
					peekRow.append(seats);
				}
				// During play, PLAY WITH FRIENDS is here (the end card has it
				// between rounds; Lokesh, 2026-11-22: "Bottom, between rounds").
				if (canPlayWithFriends()) {
					const friends = el("button", { className: "neon-btn neon-btn--accent party-play-friends", textContent: "PLAY WITH FRIENDS" });
					friends.setAttribute("aria-label", "Play with friends: end this game and open the party lobby");
					friends.onclick = () => ending("open the lobby to play with friends", "PLAY WITH FRIENDS", playWithFriends);
					peekRow.append(friends);
				}
				body.append(peekRow);
			}

			// -- your name ---------------------------------------------------
			const youWrap = el("div", { className: "share" });
			youWrap.append(el("div", { className: "share-label", textContent: "You" }));
			const nameRow = el("div", { className: "lobby-row" });
			const nameInput = el("input", {
				className: "lobby-input",
				value: me?.name ?? "",
				maxLength: "16",
				placeholder: "Your name",
			});
			nameInput.dataset.partyName = "";
			const saveName = () => {
				// Taking the field out of the page blurs it: that is not the player
				// finishing. Saving then set the name, which drew the screen again
				// from inside the removal (a NotFoundError that abandoned the
				// rebuild, and with it the typing kept for the new field).
				if (rebuilding) return;
				const v = nameInput.value.trim().slice(0, 16);
				if (!v || v === me?.name) return;
				rememberName(v);
				room.setName(v);
			};
			nameInput.addEventListener("change", saveName);
			nameInput.addEventListener("blur", saveName);
			nameRow.append(nameInput);
			// Your colour, once there is a game that has colours (Lokesh,
			// 2026-12-01: "colour pick should only be after game selection").
			youWrap.append(nameRow, ...(colourGame() ? [colorPicker()] : []));
			body.append(youWrap);
			if (typing) {
				nameInput.value = typing.value;
				nameInput.focus();
				nameInput.setSelectionRange(typing.at, typing.to);
			}

			// -- the party code -------------------------------------------------
			//
			// The room-server door: six digits, and a QR of the `#c=` link for
			// a phone across the table. It is shown only when this party
			// actually has one — a classic-invite party has not, and a phantom
			// code is a promise nobody can keep. The QR is folded away by
			// default: at full scanning size it would push the roster below the
			// fold on a phone, and the digits alone are what most people need.
			// A party that skipped the room server to start a bots game at once
			// asks for its code now, while it is still just us (ensureCode).
			if (!partyCode && isHost && !quickOn) ensureCode();
			if (partyCode) {
				const codeWrap = el("div", { className: "share" });
				codeWrap.append(
					el("div", { className: "share-label", textContent: "Party code" }),
					el("div", {
						className: "share-hint",
						textContent: "Anyone with this code joins straight away — no scanning, no pasting.",
					}),
					el("div", { className: "party-code-digits", textContent: partyCode }),
				);
				const qrBtn = el("button", {
					className: "neon-btn party-code-qr-btn",
					textContent: codeQrOpen ? "HIDE QR" : "SHOW QR",
				});
				qrBtn.onclick = () => {
					codeQrOpen = !codeQrOpen;
					render();
				};
				codeWrap.append(qrBtn);
				if (codeQrOpen) {
					// The page's own query rides along, so a test's mock (or a
					// loopback `?rs=` server) is the one the scanner reaches too.
					const link = NeonArcade.shareBase() + "#c=" + partyCode;
					// Encoded once per link, not on every re-render.
					if (codeQr?.link !== link) {
						try {
							const canvas = NeonArcade.qrCanvas(link, {
								scale: 3,
								quiet: 3,
								dark: "#000", // theme-exempt: QR
								light: "#fff", // theme-exempt: QR
							});
							canvas.className = "share-qr party-code-qr";
							codeQr = { link, canvas };
						} catch {
							// Too long to encode (a very long path): the digits still work.
							codeQr = { link, canvas: null };
						}
					}
					if (codeQr.canvas) codeWrap.append(codeQr.canvas);
				}
				body.append(codeWrap);
			} else if (!sharedCode()) {
				// No code (offline, or the room server unreachable): the classic
				// invite is the way in, so it goes where the code would be, not
				// under the games list (Lokesh, 2026-12-08, two phones offline:
				// ADD PLAYER was 3,200px down). ADD PLAYER stays at the bottom.
				const inviteWrap = el("div", { className: "share party-no-code" });
				const invite = el("button", { className: "neon-btn neon-btn--accent party-invite-top", textContent: "INVITE A FRIEND" });
				invite.onclick = () => showInvite();
				inviteWrap.append(
					el("div", {
						className: "share-hint",
						textContent: navigator.onLine === false ? "No internet: invite by QR — they scan it, you scan their reply." : "No party code right now: invite by QR — they scan it, you scan their reply.",
					}),
					invite,
				);
				body.append(inviteWrap);
			}

			// -- roster ------------------------------------------------------
			const rosterWrap = el("div", { className: "share" });
			rosterWrap.append(
				el("div", {
					className: "share-label",
					textContent: `Party (${room.getMembers().length})`,
				}),
			);
			// The host has been out of reach a while (its phone is in another
			// app, and the crown is held for it): a guest may end the wait.
			if (room.takeOverOffered?.()) {
				const offer = el("div", { className: "party-takeover" });
				offer.append(el("p", { textContent: `${room.getMember(room.hostId())?.name ?? "The host"} has been away a while.` }));
				const take = el("button", { className: "neon-btn neon-btn--accent", type: "button", textContent: "TAKE OVER" });
				take.dataset.takeover = "1";
				take.onclick = () => room.takeOver();
				offer.append(take);
				rosterWrap.append(offer);
			}
			for (const m of room.getMembers()) {
				const isBot = NeonArcade.isBotId(m.id);
				const row = el("div", { className: "party-member" });
				row.dataset.member = m.id;
				const label = el("div", { className: "party-name" });
				// Their player colour, named for anyone who cannot tell it.
				const dot = el("span", { className: "party-dot", role: "img" });
				dot.style.setProperty("--seat", seatColor(m));
				dot.setAttribute("aria-label", colorNames()[m.color] ?? "No colour yet");
				dot.dataset.memberColor = String(m.color ?? "");
				label.append(dot, el("span", { textContent: m.name }));
				// A bot seat a person on the host's phone plays (the quick
				// table's, or the toggle below): PERSON, not BOT.
				if (isBot) {
					label.append(el("span", { className: "party-tag is-bot", textContent: m.local === true ? "PERSON" : m.online === true ? "ONLINE" : "BOT" }));
				} else if (m.id !== room.hostId()) {
					// A person on their own phone.
					label.append(el("span", { className: "party-tag", textContent: "ONLINE" }));
				}
				// A held seat: their links are down, the reconnect grace is
				// running, and coming back is automatic — one reload costs one
				// RECONNECT and nothing else.
				if (m.reconnecting) {
					label.append(
						el("span", {
							className: "party-tag is-reconnecting",
							textContent: "RECONNECTING",
						}),
					);
				} else if (m.away) {
					// Switched to another app or locked the phone; still connected.
					label.append(el("span", { className: "party-tag is-away", textContent: "AWAY" }));
				}
				if (m.id === room.hostId()) {
					label.append(el("span", { className: "party-tag is-host", textContent: "HOST" }));
				}
				if (m.id === room.selfId) {
					label.append(el("span", { className: "party-tag", textContent: "YOU" }));
				}
				row.append(label);

				const controls = el("div", { className: "party-controls" });
				if (isHost && m.id !== room.selfId) {
					// A bot cannot hold the crown — there is no browser behind it to
					// run the party — so it is only ever offered REMOVE.
					// Both are small and side by side, and neither can be taken
					// back from this end — so a mis-tap asks first. A bot's
					// removal is just a seat freed, and is not asked about.
					if (!isBot) {
						const crown = el("button", { className: "party-mini", textContent: "MAKE HOST" });
						crown.onclick = async () => {
							// The game's state lives on its host; see checkCrown.
							const ending = mounted ? " The game in progress ends." : "";
							const ok = await NeonArcade.ask(`Hand the crown to ${m.name}? Only they can give it back.${ending}`, {
								ok: "MAKE HOST",
								cancel: "KEEP IT",
							});
							if (ok && room.getMember(m.id)) room.transferHost(m.id);
						};
						controls.append(crown);
					}
					// BOT / PERSON for the host alone with bots, when a game
					// takes people at bot seats ("sameDevice"): the roster's
					// own way to the quick table's choice. Not over a running
					// game, which has its seats already.
					if (isBot && !mounted && !othersHere(room) && sameDeviceNames().length) {
						const on = m.local === true;
						const person = el("button", { className: "party-mini party-person", type: "button", textContent: "PERSON" });
						person.dataset.person = m.id;
						person.setAttribute("aria-pressed", String(on));
						person.setAttribute("aria-label", `${m.name}: a person beside you plays this seat`);
						person.onclick = () => setPerson(room.getMember(m.id) ?? m, !on);
						controls.append(person);
					}
					const kick = el("button", {
						className: "party-mini is-danger",
						textContent: "REMOVE",
					});
					kick.onclick = async () => {
						if (!isBot) {
							const ok = await NeonArcade.ask(`Remove ${m.name} from the party?`, {
								ok: "REMOVE",
								cancel: "CANCEL",
							});
							if (!ok) return;
						}
						room.removeMember(m.id);
					};
					controls.append(kick);
				}
				// Signed in, and so are they: ADD FRIEND (lib/account-ui.js).
				const friend = NeonArcade.accountUi?.memberControl(m);
				if (friend) controls.append(friend);
				row.append(controls);
				rosterWrap.append(row);
			}
			// -- bots ---------------------------------------------------------
			//
			// Only the host runs bots, so only the host is offered the button. The
			// selected game decides whether it is offered at all: a game that a
			// bot cannot meaningfully play says so in its registration.
			// (The quick block has its own.)
			if (isHost && !quickOn) {
				const game = NeonArcade.getGame(room.getGame());
				const botsAllowed = !game || game.bots !== false;
				const full = room.getMembers().length >= room.maxMembers;
				const botRow = el("div", { className: "lobby-row" });
				const addBot = el("button", {
					className: "neon-btn",
					textContent: "ADD BOT",
					disabled: !botsAllowed || full,
				});
				addBot.onclick = () => room.addBot();
				botRow.append(addBot);
				if (!botsAllowed) {
					botRow.append(
						el("div", {
							className: "share-hint",
							textContent: `${game.name} needs real players — a bot has nothing to do in it.`,
						}),
					);
				} else if (full) {
					botRow.append(
						el("div", { className: "share-hint", textContent: "The party is full." }),
					);
				}
				rosterWrap.append(botRow);
				if (!mounted && !othersHere(room) && sameDeviceNames().length && room.getMembers().some((m) => NeonArcade.isBotId(m.id))) {
					rosterWrap.append(
						el("div", {
							className: "share-hint party-person-hint",
							textContent: `PERSON: someone beside you plays that seat on this phone, in ${sameDeviceNames().join(", ")}. Other games play it as a bot.`,
						}),
					);
				}
			}
			body.append(rosterWrap);
			// Friends online with INVITE, and FEEDBACK on the game in play.
			if (NeonArcade.accountUi) body.append(NeonArcade.accountUi.partyBlock({ partyCode: sharedCode(), game: mounted?.id ?? null, picked: room.getGame() || quickGame || null }));
			// One game, one decision: the rest of the party screen waits until
			// it has been played.
			if (quickOn || watching) return;

			// -- games -------------------------------------------------------
			// A search, the sort and tag chips over the list (Lokesh,
			// 2026-12-08), for everyone: a guest may look too, the host picks.
			// The same filter as the portal's (lib/game-filter.js).
			const gamesWrap = el("div", { className: "share party-games" });
			gamesWrap.append(el("div", { className: "share-label", textContent: "Game" }));
			const games = NeonArcade.listGames();
			if (!games.length) {
				gamesWrap.append(
					el("div", { className: "share-hint", textContent: "No games are loaded." }),
				);
			}
			const GF = NeonArcade.gameFilter;
			// The catalog's entry (title, description, tags, categories); a game
			// without one is still searched by its name and blurb.
			const entryOf = (game) =>
				(NeonArcade.CATALOG ?? []).find((c) => c.id === game.id) ?? { id: game.id, title: game.name, description: game.blurb, tags: [], categories: [], seats: game.seats ?? { min: 1, max: 8 } };
			const entries = new Map(games.map((g) => [g.id, entryOf(g)]));
			const list = el("div", { className: "party-game-list" });
			const card = (game) => {
				const card = el("button", { className: "party-game" });
				card.dataset.game = game.id;
				card.append(
					el("div", { className: "party-game-name", textContent: game.name }),
					el("div", { className: "party-game-blurb", textContent: game.blurb }),
				);
				// Judged as the pick would seat them (seatedMembers), not by
				// whatever team a member was left on.
				const problem = NeonArcade.checkRoster(game, seatedMembers(game));
				if (problem) {
					card.append(el("div", { className: "party-game-warn", textContent: problem }));
				}
				card.disabled = !isHost || !!problem;
				card.onclick = async () => {
					if (mounted?.id === game.id) return setPeek(false);
					// Over a running game, switching ends it for everyone.
					if (mounted) {
						const was = NeonArcade.getGame(mounted.id)?.name ?? "the game";
						const ok = await NeonArcade.ask(`Switch to ${game.name}? This ends ${was} for everyone.`, {
							ok: "SWITCH",
							cancel: "KEEP PLAYING",
						});
						if (!ok || !room.isHost()) return;
					}
					pickFromList(game.id);
				};
				return card;
			};
			const paintList = () => {
				const shown = GF
					? GF.sort(games.map((g) => entries.get(g.id)).filter((e) => GF.pass(e, gameQuery, gameChips)), gameSort).map((e) => games.find((g) => g.id === e.id))
					: games;
				if (shown.length || !games.length) return void list.replaceChildren(...shown.map(card));
				const clear = el("button", { className: "filter-clear", type: "button", textContent: "CLEAR" });
				clear.onclick = () => {
					gameQuery = "";
					gameChips = [];
					render();
				};
				const none = el("div", { className: "share-hint party-no-match" });
				none.append(el("span", { textContent: "No game matches." }), clear);
				list.replaceChildren(none);
			};
			if (GF && games.length) {
				const bar = el("div", { className: "filter-bar party-filter" });
				const row = el("div", { className: "filter-row" });
				const input = el("input", { type: "search", placeholder: "Search games", autocomplete: "off" });
				input.setAttribute("aria-label", "Search games");
				input.dataset.partySearch = "";
				input.spellcheck = false;
				input.value = gameQuery;
				input.oninput = () => {
					gameQuery = input.value;
					paintList();
				};
				const sorter = GF.sortSelect(gameSort, (how) => {
					gameSort = how;
					try {
						localStorage.setItem("neon.party.sort", how);
					} catch {}
					paintList();
				});
				row.append(input, sorter);
				const chipsRow = GF.chipRow([...entries.values()], gameChips, (on) => {
					gameChips = on;
					paintList();
				});
				bar.append(row, chipsRow);
				gamesWrap.append(bar);
				if (searching) queueMicrotask(() => {
					if (!input.isConnected) return;
					input.focus();
					input.setSelectionRange(searching.at, searching.to);
					searchFocus = null;
				});
			}
			paintList();
			gamesWrap.append(list);
			// External Games the party can play together (on their own site).
			const exts = partyExternals();
			if (exts.length) {
				const extList = el("div", { className: "party-game-list party-ext-list" });
				for (const site of exts) {
					const c = el("button", { className: "party-ext-game", type: "button" });
					c.dataset.external = site.id;
					c.append(
						el("div", { className: "party-game-name", textContent: `${site.title} ↗` }),
						el("div", { className: "party-game-blurb", textContent: site.blurb }),
						el("div", { className: "party-game-warn", textContent: "External site: the host makes a lobby there, everyone joins it" }),
					);
					c.disabled = !isHost;
					c.onclick = async () => {
						if (mounted) {
							const was = NeonArcade.getGame(mounted.id)?.name ?? "the game";
							const ok = await NeonArcade.ask(`Switch to ${site.title}? This ends ${was} for everyone.`, { ok: "SWITCH", cancel: "KEEP PLAYING" });
							if (!ok || !room.isHost()) return;
						}
						pickExternal(site.id);
					};
					extList.append(c);
				}
				gamesWrap.append(el("div", { className: "share-label party-ext-label", textContent: "On other sites" }), extList);
			}
			body.append(gamesWrap);

			// -- actions -----------------------------------------------------
			const actions = el("div", { className: "lobby-row" });
			const addBtn = el("button", {
				className: "neon-btn neon-btn--accent",
				textContent: "ADD PLAYER",
			});
			// Deliberately not host-only: whoever is standing next to the new
			// player should be the one doing the scanning.
			addBtn.onclick = () => showInvite();
			actions.append(addBtn);

			if (isHost) {
				const del = el("button", { className: "neon-btn", textContent: "DELETE PARTY" });
				del.onclick = async () => {
					const ok = await NeonArcade.ask("This will end the party for everyone and make them leave. Are you sure?", {
						ok: "DELETE",
						cancel: "CANCEL",
					});
					if (!ok || closed) return;
					setStatus("Party deleted.", "error");
					room.deleteParty();
					showClosed("You deleted the party.");
				};
				actions.append(del);
			}
			const refresh = el("button", {
				className: "neon-btn",
				textContent: "NEW PARTY",
			});
			refresh.onclick = async () => {
				refresh.disabled = true;
				if (await NeonArcade.leaveParty("Leave this party and start a fresh one with a new code?")) {
					NeonArcade.hostNewGame();
				} else refresh.disabled = false;
			};
			actions.append(refresh);
			// A way out like "← Games": lobby.js asks, leaves, then goes.
			const portal = el("a", {
				className: "neon-btn",
				textContent: "GAMES",
				href: "./",
				"data-leaves": "",
			});
			actions.append(portal);
			body.append(actions);

			if (invitePanel) body.append(invitePanel);
		}

		// ------------------------------------------------------ player colour

		// The room and game our saved colour was offered for (once each: net.js
		// says it again while the host's record disagrees, _reassert).
		let colorRoom = null;
		let colorGame = null;
		// The swatch that had the focus before a rebuild (render).
		let colorFocus = null;
		/**
		 * The game whose colours are picked: the one running, else the one in
		 * hand before it starts (a game's link, CHANGE PLAYERS, PLAY WITH
		 * FRIENDS), else between games the one just played (a rematch is the
		 * same game); null when there is none, or it colours no players. A
		 * guest learns the host's choice only when it starts.
		 */
		function colourGame() {
			const game = NeonArcade.getGame(mounted?.id ?? room?.getGame() ?? watchId ?? quickGame ?? lastPlayed);
			return hasColors(game) ? game : null;
		}
		/**
		 * Offer this device's colour for the game in hand to the party: once per
		 * room and game, once we are on its record. No pick for this game (or no
		 * game with colours) withdraws the last one, so a pick never carries
		 * from one game into another.
		 */
		function offerColor() {
			if (!room || closed || !room.self()) return;
			const id = colourGame()?.id ?? null;
			if (colorRoom === room && colorGame === id) return;
			colorRoom = room;
			colorGame = id;
			const want = id ? savedColor(id) : null;
			const r = room;
			// Not inside the party event that called us: on the host, setMeta commits.
			if ((r.self()?.colorWant ?? null) !== want) queueMicrotask(() => r === room && !closed && r.setMeta({ colorWant: want }));
		}
		/** Pick colour `i` for the game in hand: remembered on this device, and asked of the party. */
		function pickColor(i) {
			const id = colourGame()?.id;
			if (!id) return;
			saveColor(id, i);
			// Not yet on the record: offerColor sends the saved pick once we are.
			if (!room?.self()) return;
			colorRoom = room;
			colorGame = id;
			room.setMeta({ colorWant: i });
		}
		/**
		 * The colour picker: a swatch per player colour, each 44px, the colour
		 * alone (its name to a screen reader; Lokesh, 2026-12-08: "just the
		 * colours are sufficient"), yours pressed. One
		 * a person picked before you is marked taken: picking it still asks,
		 * and you have the nearest free one until it is free (assignColors).
		 */
		function colorPicker() {
			const me = room.self();
			const names = colorNames();
			const members = room.getMembers();
			const holder = (i) => members.find((m) => m.id !== room.selfId && m.color === i);
			// Taken: what a pick of it would not get you now — the host's record
			// settled again with that wish (net.js assignColors): a colour an
			// earlier picker holds (their wish or a stand-in), or a bot's
			// mid-game. One a person was only given is not: picking takes it.
			const live = !!room.getGame();
			const wouldGet = (i) => {
				const copy = members.map((m) => ({ ...m, ...(m.id === room.selfId ? { colorWant: i, colorAt: undefined } : {}) }));
				NeonArcade.assignColors?.(copy, { live });
				return copy.find((m) => m.id === room.selfId)?.color;
			};
			const wrap = el("div", { className: "color-pick" });
			const row = el("div", { className: "color-swatches", role: "group" });
			row.setAttribute("aria-label", "Your colour");
			for (let i = 0; i < names.length; i++) {
				const who = holder(i);
				const taken = !!who && me?.color !== i && wouldGet(i) !== i;
				const b = el("button", { className: "color-swatch" + (taken ? " is-taken" : ""), type: "button" });
				b.style.setProperty("--swatch", `var(--p${i + 1})`);
				b.dataset.color = String(i);
				b.setAttribute("aria-pressed", String(me?.color === i));
				b.setAttribute("aria-label", taken ? `${names[i]}, taken by ${who.name}` : names[i]);
				if (taken) b.title = `${names[i]}: ${who.name} has it`;
				b.onclick = () => pickColor(i);
				row.append(b);
				if (colorFocus === String(i)) queueMicrotask(() => b.isConnected && b.focus());
			}
			const want = me?.colorWant;
			let says = Number.isInteger(me?.color) ? `You are ${names[me.color]}.` : "Pick your colour.";
			if (Number.isInteger(want) && Number.isInteger(me?.color) && want !== me.color) {
				const first = holder(want);
				says = `${names[want]} is taken${first ? ` by ${first.name}` : ""}: you are ${names[me.color]} until it is free.`;
			}
			wrap.append(el("div", { className: "share-label color-label", textContent: "Your colour" }), row, el("div", { className: "share-hint color-says", textContent: says }));
			return wrap;
		}

		// ------------------------------------------------------- quick start

		/**
		 * Who plays where when the quick game starts: the rule game pages always
		 * had. The host is Team A. A one-against-one game seats the first other
		 * member on B and the rest watch; a bigger team game deals the others
		 * out alternately (B first, so the host's side is not simply
		 * outnumbered); any other game seats everyone on one side — except
		 * one person and bots in a free game, dealt out like a team game, so a
		 * game with a teams mode of its own (Bubble Rush) can be played that
		 * way alone (2026-11-17). Past the game's seats, the rest watch.
		 */
		function quickTeams(game, order = sitOrder) {
			const hostId = room.hostId();
			const teams = new Map([[hostId, "A"]]);
			const others = orderedOthers(order);
			const solo = others.every((id) => NeonArcade.isBotId(id));
			others.forEach((id, seat) => {
				let team;
				if (seat + 1 >= game.seats.max) team = "spectator";
				else if (game.shape === "teams" && game.seats.max === 2) team = seat === 0 ? "B" : "spectator";
				else if (game.shape === "teams" || (game.shape === "free" && solo)) team = seat % 2 === 0 ? "B" : "A";
				else team = "A";
				teams.set(id, team);
			});
			return teams;
		}

		/**
		 * Who comes first for a seat (Lokesh, 2027-01-02: the party shows who
		 * is here, and the game's pick seats them): the host's own choice of
		 * who sits out, `order`, as far as it goes — the ids it names first,
		 * in its order — then everyone else in join order. quickTeams gives
		 * the seats to the first ones; the rest watch.
		 */
		function orderedOthers(order) {
			const hostId = room.hostId();
			const ids = room.getMembers().map((m) => m.id).filter((id) => id !== hostId);
			const named = [...new Set(order)].filter((id) => ids.includes(id));
			// Unnamed: people before bots, so bots are the first to sit out.
			const rest = ids.filter((id) => !named.includes(id));
			const person = (id) => !NeonArcade.isBotId(id);
			return [...named, ...rest.filter(person), ...rest.filter((id) => !person(id))];
		}
		/**
		 * Host, at a rematch: members who joined during the last match have no
		 * team (START seated everyone who was here). They take the seats the
		 * game still has, people first, in join order, on the emptier side of a
		 * teams game; the rest watch. Whoever is already seated stays.
		 */
		function seatNewcomers(game) {
			if (!room.isHost() || !game || game.local) return;
			const members = room.getMembers();
			const playing = members.filter((m) => m.team && m.team !== "spectator");
			let free = (game.seats?.max ?? 8) - playing.length;
			const count = (t) => members.filter((m) => m.team === t).length;
			const fresh = members.filter((m) => !m.team);
			for (const m of [...fresh.filter((x) => !NeonArcade.isBotId(x.id)), ...fresh.filter((x) => NeonArcade.isBotId(x.id))]) {
				let team = "spectator";
				if (free > 0) {
					team = game.shape === "teams" ? (count("A") <= count("B") ? "A" : "B") : "A";
					free--;
				}
				room.setTeam(m.id, team);
			}
		}
		/** The members as a pick of `game` would seat them: each on the team quickTeams gives, for checkRoster and the seat lists. */
		function seatedMembers(game, order = sitOrder) {
			const teams = quickTeams(game, order);
			return room.getMembers().map((m) => ({ ...m, team: teams.get(m.id) ?? m.team }));
		}
		/** Host: make `id` play (first in line: the last player makes room) or watch (last in line). */
		function setSit(id, play) {
			const rest = orderedOthers(sitOrder).filter((x) => x !== id);
			sitOrder = play ? [id, ...rest] : [...rest, id];
			render();
		}
		/**
		 * The seat list for the host's page while more people are here than the
		 * game seats: who plays, who watches, and a PLAY | WATCH choice on every
		 * member but the host (who always plays). `members` are seated ones.
		 */
		function sitList(game, members) {
			const list = el("ol", { className: "quick-seats party-sit" });
			list.setAttribute("aria-label", "Who plays");
			members.forEach((m, i) => {
				const li = el("li", { className: "quick-seat" });
				li.dataset.member = m.id;
				li.style.setProperty("--seat", seatColor(m, i));
				li.append(el("span", { className: "quick-dot", "aria-hidden": "true" }), el("span", { className: "quick-who", textContent: m.name }));
				if (m.id === room.selfId) li.append(el("span", { className: "party-tag", textContent: m.id === room.hostId() ? "HOST" : "YOU" }));
				else {
					const playing = m.team !== "spectator";
					const seg = el("span", { className: "quick-seg", role: "group" });
					seg.setAttribute("aria-label", `${m.name}: plays or watches`);
					for (const [text, want] of [["PLAY", true], ["WATCH", false]]) {
						const b = el("button", { className: "quick-seg-btn", type: "button", textContent: text });
						b.dataset.sit = m.id;
						b.dataset.seat = want ? "play" : "watch";
						b.setAttribute("aria-pressed", String(playing === want));
						b.onclick = () => playing !== want && setSit(m.id, want);
						seg.append(b);
					}
					li.append(seg);
				}
				list.append(li);
			});
			return list;
		}

		// ------------------------------------------------------- quick table
		//
		// SINGLE PLAYER of a game whose seats leave a choice opens on its table
		// (Lokesh, 2026-11-17, "Quick table before start"): how many play —
		// you, and bots in the other seats — and, in a game that takes them
		// (manifest "sameDevice"), which seats are people beside you, passed
		// the phone on their turns. Such a seat is a bot to the party marked
		// `local` (room.setBotMeta), and the game is told (lib/sdk-managed.js).
		// The table is remembered per game (written at START, and as it is
		// changed while you are the one person here).
		//
		// From 2026-11-21 to 2026-12-06 a card's tap started the remembered
		// table at once (?start=1). Since 2026-12-06 (Lokesh: "the game page
		// should open where the user can select the number of players
		// (bots/same device/online)") a card's tap opens the table again, for
		// every game with bots — fixed seats too, whose seats are still a
		// choice of who plays them. Each seat but yours is a BOT, a PERSON
		// (a "sameDevice" game) or ONLINE: a seat kept for a friend on their
		// own phone, a bot marked `online` until one joins and takes it
		// (seatFriends). An ONLINE seat fetches the party code (ensureCode)
		// and shows it with INVITE A FRIEND on the table; one nobody took by
		// START is played by its bot. PERSON and ONLINE seats do not mix:
		// with a friend on another phone there is no one phone to pass round
		// (tidyPeople), so choosing either clears the other.
		// ?start=1 still starts at once: the address a reload mid-game finds
		// (syncAddress). The table is also reached from CHANGE PLAYERS — the
		// end card's (lib/sdk-managed.js) or the party screen's over a
		// running game — and the party lobby for the game (PLAY WITH
		// FRIENDS) has its own seats, ADD BOT and REMOVE BOT (remembered
		// while you are the one person there), and a friend takes a bot's.

		const TABLE_KEY = "neon.table"; // { [game id]: { n, people: [seat index…], online: [seat index…] } }
		/** Does SINGLE PLAYER of `game` open on the table? Not for a one-device game or a people-only one. */
		const hasTable = (game) => !game.local && game.bots !== false;
		const tableRange = (game) => [game.seats.min, Math.min(game.seats.max, room?.maxMembers ?? 8)];
		const tablesSaved = () => {
			try {
				const all = JSON.parse(localStorage.getItem(TABLE_KEY) ?? "{}");
				return all && typeof all === "object" && !Array.isArray(all) ? all : {};
			} catch {
				return {};
			}
		};
		/** The table last started for `game`, or its smallest: { n, people, online }. */
		function savedTable(game) {
			const t = tablesSaved()[game.id];
			const [lo, hi] = tableRange(game);
			const n = Number.isInteger(t?.n) ? Math.min(hi, Math.max(lo, t.n)) : lo;
			const seats = (list) => (Array.isArray(list) ? list.filter((i) => Number.isInteger(i) && i > 0 && i < n) : []);
			const people = game.sameDevice ? seats(t?.people) : [];
			// Never both on one table (see above); PERSON wins an old mix.
			const online = people.length ? [] : seats(t?.online);
			return { n, people, online };
		}
		function saveTable(game) {
			const members = room.getMembers();
			const all = tablesSaved();
			const mark = (k) => members.flatMap((m, i) => (NeonArcade.isBotId(m.id) && m[k] === true ? [i] : []));
			// A random pick's start keeps the PERSON seats chosen for this
			// game; any start with no table drawn keeps its ONLINE seats
			// (they were not offered, so were not given up).
			const people = botsOnly ? (all[game.id]?.people ?? []) : mark("local");
			const online = botsOnly || quickGoing ? (all[game.id]?.online ?? []) : mark("online");
			all[game.id] = { n: members.length, people, online };
			try {
				localStorage.setItem(TABLE_KEY, JSON.stringify(all));
			} catch {}
		}
		/** Seat `n`: bots join, or the last ones go. */
		function setTableSize(game, n) {
			const [lo, hi] = tableRange(game);
			n = Math.min(hi, Math.max(lo, n));
			let have = room.getMembers().length;
			while (have < n && room.addBot()) have++;
			const bots = room.getMembers().filter((m) => NeonArcade.isBotId(m.id));
			while (have > n && bots.length) {
				room.removeMember(bots.pop().id);
				have--;
			}
			seatTarget = room.getMembers().length;
		}
		/**
		 * The lobby's seat count (PLAY WITH FRIENDS, or a card's MULTI-PLAYER):
		 * how many play, people and bots, as the host last set it (the stepper,
		 * ADD BOT, REMOVE BOT) or found it. A friend who joins takes a bot's
		 * seat rather than one more (fitTable): a two-seat game that was you
		 * and a bot is you and your friend, not a friend left watching.
		 */
		let seatTarget = 0;
		const humans = () => room.getMembers().filter((m) => !NeonArcade.isBotId(m.id)).length;
		function fitTable() {
			if (!seatTarget || !room || closed || mounted || !quick || quickMode !== "friends" || !room.isHost()) return;
			const bots = room.getMembers().filter((m) => NeonArcade.isBotId(m.id));
			let over = room.getMembers().length - Math.max(seatTarget, humans());
			while (over-- > 0 && bots.length) room.removeMember(bots.pop().id);
		}
		/** Is there a game played alone whose seats CHANGE PLAYERS may show: the host, nobody else here, a game with a table. */
		function canChangePlayers() {
			const game = mounted ? NeonArcade.getGame(mounted.id) : null;
			return !!game && !!room && !closed && !lost && room.isHost() && !othersHere(room) && hasTable(game);
		}
		/** CHANGE PLAYERS: end the game played alone and show its table; START GAME plays it. */
		function changePlayers() {
			if (!canChangePlayers()) return;
			quickGame = mounted.id;
			quick = true;
			quickMode = "bots";
			sitOrder = [];
			quickGoing = startNow = false;
			pendingMode = null;
			room.setGame(null);
			syncGame();
			focusQuick();
		}
		/**
		 * PLAY WITH FRIENDS from a game played alone (Lokesh, 2026-11-21: one
		 * tap on a card starts the game against bots, "it has a button at
		 * bottom to rather play with friends"; 2026-11-22: "Bottom, between
		 * rounds"). Where: the bottom of the end card (lib/sdk-managed.js)
		 * and of the shell's start screens, and during play the party screen
		 * pulled up over the game (PARTY) — never a bar over or under the
		 * game, so a board keeps its whole height. For the host alone with
		 * bots (gone once a person is in the party), online, in a game not
		 * played on one phone.
		 */
		function canPlayWithFriends() {
			const game = mounted ? NeonArcade.getGame(mounted.id) : null;
			return !!game && !game.local && !!room && !closed && !lost && room.isHost() && !othersHere(room) && navigator.onLine !== false;
		}
		/**
		 * End the game played alone and open the party lobby for that game —
		 * the code, INVITE A FRIEND, the seats (its bots stay, and friends
		 * take their seats), START GAME.
		 */
		function playWithFriends() {
			if (!canPlayWithFriends()) return;
			quickGame = mounted.id;
			quick = true;
			quickMode = "friends";
			sitOrder = [];
			quickGoing = startNow = false;
			pendingMode = null;
			// Nobody beside you any more, and the lobby keeps its own seats:
			// every marked seat goes back to the bots.
			for (const m of room.getMembers()) if (NeonArcade.isBotId(m.id)) setSeat(m, "bot");
			seatTarget = room.getMembers().length;
			room.setGame(null);
			syncGame();
			ensureCode();
			focusQuick();
		}
		/** After CHANGE PLAYERS or PLAY WITH FRIENDS: the keyboard lands on the screen's first control, not on a button that is gone. */
		const focusQuick = () => queueMicrotask(() => body.querySelector(".party-quick button:not(:disabled), .party-quick [tabindex]")?.focus());
		/** A bot seat `m` played by a person beside you, or a bot again. */
		const setPerson = (m, on) => {
			if ((m.local === true) === on) return;
			if (on) peopleMine = true;
			room.setBotMeta?.(m.id, { local: on });
		};
		/** A bot seat `m` kept for a friend online (its bot plays it until one joins), or not. */
		const setOnline = (m, on) => {
			if ((m.online === true) === on) return;
			room.setBotMeta?.(m.id, { online: on });
		};
		/**
		 * The table's seat choice: "bot", "person" or "online". PERSON and
		 * ONLINE never share a table, so choosing one turns the other's
		 * seats back into bots. ONLINE asks for the party code.
		 */
		function setSeat(m, kind) {
			for (const o of room.getMembers()) {
				if (!NeonArcade.isBotId(o.id)) continue;
				if (kind === "online" || o.id === m.id) setPerson(o, kind === "person" && o.id === m.id);
				if (kind === "person" || o.id === m.id) setOnline(o, kind === "online" && o.id === m.id);
			}
			if (kind === "online") ensureCode();
		}
		/**
		 * A friend who joins while the table is up takes an ONLINE seat: its
		 * bot goes, so the table keeps its size (seatTarget). Run on every
		 * party change (roomOpts onParty).
		 */
		function seatFriends() {
			if (!seatTarget || !room || closed || mounted || room.getGame() || !quick || quickMode !== "bots" || !room.isHost()) return;
			const open = room.getMembers().filter((m) => NeonArcade.isBotId(m.id) && m.online === true);
			let over = room.getMembers().length - seatTarget;
			while (over-- > 0 && open.length) room.removeMember(open.pop().id);
		}
		// PERSON seats are this page's own choice, made at the quick table or
		// on the roster, and hold only while it hosts and is the one person
		// here (review, 2026-11-17): a second person, or the crown moving to
		// another phone (whose page never chose them), turns them back into
		// bots. Run on every party change (roomOpts onParty).
		let peopleMine = false;
		function tidyPeople() {
			if (!room || closed || !room.isHost()) return;
			const marked = room.getMembers().filter((m) => NeonArcade.isBotId(m.id) && m.local === true);
			if (!marked.length || (peopleMine && !othersHere(room))) return;
			for (const m of marked) room.setBotMeta?.(m.id, { local: false });
		}
		/** The games that seat people at bot seats, by name ("Neon Fission"). */
		const sameDeviceNames = () => NeonArcade.listGames().filter((g) => g.sameDevice).map((g) => titleOf(g.id));
		/** "You, 1 person beside you and 2 bots"; in the lobby, "You, 2 friends and 1 bot". */
		function tableSays() {
			const bots = room.getMembers().filter((m) => NeonArcade.isBotId(m.id));
			const people = bots.filter((m) => m.local === true).length;
			const online = bots.filter((m) => m.online === true).length;
			const friends = humans() - 1;
			const n = bots.length - people - online;
			const parts = ["You"];
			if (friends > 0) parts.push(`${friends} friend${friends === 1 ? "" : "s"}`);
			if (people) parts.push(`${people} ${people === 1 ? "person" : "people"} beside you`);
			if (online) parts.push(`${online} seat${online === 1 ? "" : "s"} for friends online`);
			if (n) parts.push(`${n} bot${n === 1 ? "" : "s"}`);
			if (parts.length === 1) return "Just you";
			return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
		}
		// The table's live region, kept out of the screen rebuilt on every
		// roster change, so a change is announced once (and is announced).
		const quickLive = el("div", { className: "visually-hidden", role: "status" });
		shell.append(quickLive);
		const announce = () => (quickLive.textContent = `${room.getMembers().length} players. ${tableSays()}.`);
		// The table control that had the focus before a rebuild (render).
		let qtFocus = null;
		// PLAY SOMETHING is starting the remembered table: not drawn meanwhile.
		let quickGoing = false;

		/**
		 * Players − n +: from `lo` to `hi` seats, bots joining or going as it
		 * moves; `after()` once a step has landed. A labelled group: arrow
		 * keys, Home and End.
		 */
		function stepperOf(game, lo, hi, after) {
			const n = room.getMembers().length;
			const stepper = el("div", { className: "quick-stepper", role: "group" });
			stepper.setAttribute("aria-label", "Players");
			const count = el("span", { className: "quick-n", id: "quick-n", textContent: String(n) });
			const stepBtn = (key, text, label, d, off) => {
				const b = el("button", { className: "quick-step", type: "button", textContent: text, disabled: off });
				b.dataset.qt = key;
				b.setAttribute("aria-label", label);
				b.setAttribute("aria-describedby", "quick-n");
				b.onclick = () => step(d);
				return b;
			};
			const step = (d) => {
				const now = room.getMembers().length;
				const to = d === -Infinity ? lo : d === Infinity ? hi : Math.min(hi, Math.max(lo, now + d));
				if (to === now) return;
				setTableSize(game, to);
				after?.();
				announce();
			};
			stepper.addEventListener("keydown", (e) => {
				const d = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, Home: -Infinity, End: Infinity }[e.key];
				if (!d) return;
				e.preventDefault();
				step(d);
			});
			stepper.append(
				el("span", { className: "quick-label", textContent: "Players", "aria-hidden": "true" }),
				stepBtn("minus", "−", "One player fewer", -1, n <= lo),
				count,
				stepBtn("plus", "+", "One player more", 1, n >= hi),
			);
			return stepper;
		}

		/** The table: Players − n +, START GAME, then the seats — named, coloured, and who plays each. */
		function tableBlock(game, wrap, start, problem) {
			const [lo, hi] = tableRange(game);
			const members = room.getMembers();
			// Friends need a network; offline the table is bots (and people here) only.
			const online = navigator.onLine !== false;
			// A friend is here: nobody beside you any more (tidyPeople).
			const person = game.sameDevice && !othersHere(room);
			sub.textContent = [
				lo === hi ? `${lo} players.` : "Choose how many play.",
				online && person ? "Each seat: a bot, someone beside you, or a friend online." : online ? "Each seat: a bot, or a friend online." : person ? "Each seat: a bot, or someone beside you." : "You and the bots, on this phone.",
				"Then start.",
			].join(" ");
			wrap.classList.add("quick-table");
			botsOnly = false; // a table on screen is the one that starts
			// Remembered as it changes, not only at START: CHANGE PLAYERS then
			// PLAY WITH FRIENDS instead still keeps it.
			const remember = () => !othersHere(room) && saveTable(game);
			// Fixed seats (Connect 4): nothing to count, only who plays them.
			let stepper = stepperOf(game, lo, hi, remember);
			if (lo === hi) {
				stepper = el("div", { className: "quick-stepper is-fixed" });
				stepper.append(el("span", { className: "quick-n", textContent: String(lo) }), el("span", { className: "quick-label", textContent: lo === 1 ? "player" : "players" }));
			}

			const says = el("div", { className: "share-hint party-bots-count", textContent: tableSays() });
			const row = el("div", { className: "lobby-row quick-go" });
			row.append(start);

			const list = el("ol", { className: "quick-seats" });
			list.setAttribute("aria-label", "Seats");
			// The seat choices this table offers: BOT always, PERSON in a
			// same-device game, ONLINE with a network.
			const kinds = [["BOT", "bot"], ...(person ? [["PERSON", "person"]] : []), ...(online ? [["ONLINE", "online"]] : [])];
			members.forEach((m, i) => {
				const isBot = NeonArcade.isBotId(m.id);
				const kind = !isBot ? null : m.local === true ? "person" : m.online === true ? "online" : "bot";
				const li = el("li", { className: "quick-seat" + (kind === "person" ? " is-person" : kind === "online" ? " is-online" : "") });
				li.style.setProperty("--seat", seatColor(m, i));
				const who = m.id === room.selfId ? m.name || "You" : kind === "person" ? `Player ${i + 1}` : kind === "online" ? "A friend" : m.name;
				li.append(el("span", { className: "quick-dot", "aria-hidden": "true" }), el("span", { className: "quick-who", textContent: who }));
				if (!isBot) li.append(el("span", { className: "party-tag", textContent: m.id === room.selfId ? "YOU" : "ONLINE" }));
				else if (kinds.length > 1) {
					const seg = el("span", { className: "quick-seg", role: "group" });
					seg.setAttribute("aria-label", `Seat ${i + 1}`);
					for (const [text, k] of kinds) {
						const b = el("button", { className: "quick-seg-btn", type: "button", textContent: text });
						b.dataset.qt = `seat${i}-${k}`;
						b.setAttribute("aria-pressed", String(kind === k));
						b.onclick = () => {
							if (kind === k) return;
							setSeat(m, k);
							remember();
							announce();
						};
						seg.append(b);
					}
					li.append(seg);
				} else li.append(el("span", { className: "party-tag is-bot", textContent: "BOT" }));
				list.append(li);
			});

			// A seat kept for a friend: the code to join by, and INVITE A FRIEND, right under the seats.
			const friends = online && members.some((m) => m.online === true || (m.id !== room.selfId && !NeonArcade.isBotId(m.id)));
			wrap.append(stepper, says, row, list, ...(friends ? [friendsBlock()] : []), ...(hasColors(game) ? [colorPicker()] : []));
			if (person) {
				wrap.append(el("div", { className: "share-hint", textContent: "Someone beside you? Make their seat PERSON and pass them the phone on their turn." }));
			}
			if (online) {
				const other = el("button", { className: "party-switch", textContent: "Play with friends instead" });
				other.onclick = () => {
					// Nobody beside you any more, and the lobby keeps its own
					// seats: every marked seat goes back to the bots.
					for (const m of room.getMembers()) if (NeonArcade.isBotId(m.id)) setSeat(m, "bot");
					quickMode = "friends";
					seatTarget = room.getMembers().length;
					ensureCode();
					render();
				};
				wrap.append(other);
			}
			// The options, folded, under the seats: START and the seats stay on the first screen.
			wrap.append(...optionsBlock(game, chosenOptions(game), false));
			if (problem) wrap.append(el("div", { className: "share-hint", textContent: problem }));
			wrap.append(...rulesBlock(game));
			body.append(wrap);
			keepQtFocus(wrap);
			if (invitePanel) body.append(invitePanel);
		}
		/**
		 * The table's way in for the friends its ONLINE seats wait for: the
		 * party code once the room server has given one (ensureCode), and
		 * INVITE A FRIEND, the classic invite, which needs no server.
		 */
		function friendsBlock() {
			const box = el("div", { className: "quick-friends" });
			const open = room.getMembers().filter((m) => m.online === true).length;
			box.append(el("div", { className: "share-label", textContent: open ? `Waiting for ${open} friend${open === 1 ? "" : "s"}` : "Friends" }));
			if (partyCode) {
				box.append(
					el("div", { className: "share-hint", textContent: "They open the arcade and join with this code. A seat nobody takes by START is played by its bot." }),
					el("div", { className: "party-code-digits", textContent: partyCode }),
				);
			} else {
				ensureCode();
				box.append(el("div", { className: "share-hint", textContent: coding ? "Getting a party code…" : "Send an invite. A seat nobody takes by START is played by its bot." }));
			}
			if (!invitePanel) {
				const row = el("div", { className: "lobby-row" });
				const b = el("button", { className: "neon-btn", textContent: "INVITE A FRIEND" });
				b.onclick = () => showInvite();
				row.append(b);
				box.append(row);
			}
			return box;
		}
		/** Keep the focus on the table control in use across the rebuild; a stepper button that just went disabled hands it to the other. */
		function keepQtFocus(wrap) {
			if (!qtFocus) return;
			let to = wrap.querySelector(`[data-qt="${qtFocus}"]`);
			if (to?.disabled) to = wrap.querySelector(`[data-qt="${qtFocus === "plus" ? "minus" : "plus"}"]`);
			to?.focus();
		}

		function quickBlock() {
			const game = NeonArcade.getGame(quickGame);
			const botsAllowed = game.bots !== false && !game.local;
			const min = game.seats?.min ?? 2;
			const max = game.seats?.max ?? 8;
			const wrap = el("div", { className: "share party-quick" });
			const row = el("div", { className: "lobby-row" });
			const button = (text, onClick, accent = false) => {
				const b = el("button", { className: "neon-btn" + (accent ? " neon-btn--accent" : ""), textContent: text });
				b.onclick = onClick;
				return b;
			};
			// Every pick seats by the game's rule (quickTeams): everyone plays,
			// past its seats they watch. Teams are the game's own setup.
			const members = seatedMembers(game);
			const problem = NeonArcade.checkRoster(game, members);
			const start = button(game.local ? "START" : "START GAME", () => startQuick(), true);
			start.classList.add("pregame-start");
			start.disabled = !!problem;
			const seated = members.filter((m) => m.team !== "spectator").length;
			// A person already here (in by the party code) is playing with friends.
			if (!quickMode && members.some((m) => m.id !== room.selfId && !NeonArcade.isBotId(m.id))) quickMode = "friends";
			const startQuick = () => {
				const table = quickMode === "bots" && hasTable(game);
				if (table) saveTable(game);
				// PERSON seats start only from the table: shown, or the one last
				// played that a tap starts (Lokesh, 2026-11-22: "Yes, reuse the
				// table" — a group passing one phone just taps and plays).
				// A pick from the party's list keeps the roster's PERSON seats too.
				if (!table && !listPick) for (const m of room.getMembers()) if (NeonArcade.isBotId(m.id)) setPerson(m, false);
				const now = quickTeams(game);
				for (const [id, team] of now) if (room.getMember(id)?.team !== team) room.setTeam(id, team);
				// The options it starts with, on our record for every phone's
				// mount. `quick` holds until the game is set: a render between
				// the two would take this for an ordinary party and ask the
				// room server for a code (ensureCode).
				room.setMeta({ gameOptions: { game: game.id, values: chosenOptions(game) } });
				listPick = false;
				sitOrder = [];
				room.setGame(game.id);
				quick = false;
			};
			const withBots = (go = false) => {
				quickMode = "bots";
				if (hasTable(game)) {
					// From a card: the table first, unless PLAY SOMETHING said
					// start — then it is never drawn, not even for a frame.
					go = quickGoing = go && startNow;
					startNow = false;
					// The table as it was last played (or the smallest), PERSON
					// seats included, whether it is drawn or a tap starts it —
					// but a random pick (PLAY SOMETHING) seats bots only.
					const t = savedTable(game);
					setTableSize(game, t.n);
					const people = botsOnly && quickGoing ? [] : t.people;
					// ONLINE seats only on a table drawn, with a network: a
					// start at once plays them as bots, and keeps them saved.
					const online = quickGoing || navigator.onLine === false ? [] : t.online;
					room.getMembers().forEach((m, i) => {
						if (!NeonArcade.isBotId(m.id)) return;
						setPerson(m, people.includes(i));
						setOnline(m, online.includes(i));
					});
					if (online.length) ensureCode();
				} else {
					// Enough bots to make the game legal: the common case is one tap.
					let n = room.getMembers().length;
					while (n < min && n < max && room.addBot()) n++;
				}
				// Arrived by PLAY WITH BOTS: straight into the game. Outside this
				// render, which is still building the screen being replaced.
				if (go && !NeonArcade.checkRoster(game, seatedMembers(game))) {
					queueMicrotask(() => room && !closed && quick && startQuick());
				} else quickGoing = false;
				render();
			};
			const withFriends = () => {
				quickMode = "friends";
				seatTarget = room.getMembers().length;
				ensureCode();
				render();
			};
			const labels = NeonArcade.playLabels(game);
			const botLabel = labels.solo;
			if (pendingMode && !quickMode) {
				const m = pendingMode;
				pendingMode = null;
				if (m === "bots" && botsAllowed) return void withBots(autoStart);
				if (m === "friends") return void withFriends();
			}
			// The lobby's seats are a table too: remembered for the game while
			// you are the one person here, so the next tap on its card plays it.
			const remember = () => quickMode === "friends" && hasTable(game) && !othersHere(room) && saveTable(game);
			const botControls = () => {
				// The lobby's seat count follows them (fitTable).
				const add = button("ADD BOT", () => {
					seatTarget = room.getMembers().length + 1; // first: fitTable keeps the bot
					if (!room.addBot()) seatTarget = room.getMembers().length;
					remember();
				});
				add.disabled = seated >= max || room.getMembers().length >= room.maxMembers;
				const bots = room.getMembers().filter((m) => NeonArcade.isBotId(m.id));
				const drop = button("REMOVE BOT", () => {
					room.removeMember(bots.at(-1).id);
					seatTarget = room.getMembers().length;
					remember();
				});
				drop.disabled = !bots.length;
				return [add, drop];
			};

			if (game.local && autoStart && !problem) {
				autoStart = false;
				queueMicrotask(() => room && !closed && quick && startQuick());
			}
			if (game.local) {
				sub.textContent = "Played on this one device. Gather round and pass it along.";
				row.append(start);
			} else if (!quickMode) {
				sub.textContent = botsAllowed
					? "On this device against bots, or with friends on theirs — no server, no sign-up."
					: "With friends on their own phones — no server, no sign-up.";
				row.classList.add("party-choice");
				if (botsAllowed) row.append(button(botLabel, () => withBots(), true));
				row.append(button(labels.multi, withFriends, true));
			} else if (quickMode === "bots" && hasTable(game) && !quickGoing) {
				return void tableBlock(game, wrap, start, problem);
			} else if (quickMode === "bots") {
				sub.textContent = min <= 1 ? "Just you — add bots if you want company." : "You against the bots. Add or remove them, then start.";
				row.append(...botControls(), start);
				const nBots = room.getMembers().filter((m) => NeonArcade.isBotId(m.id)).length;
				wrap.append(el("div", { className: "share-hint party-bots-count", textContent: nBots ? `You and ${nBots} bot${nBots === 1 ? "" : "s"}` : "Just you" }));
				const other = el("button", { className: "party-switch", textContent: "Play with friends instead" });
				other.onclick = withFriends;
				wrap.append(row, ...optionsBlock(game, chosenOptions(game), false), ...(hasColors(game) ? [colorPicker()] : []), other);
				if (problem) wrap.append(el("div", { className: "share-hint", textContent: problem }));
				wrap.append(...rulesBlock(game));
				body.append(wrap);
				return;
			} else {
				sub.textContent = "Share the code below, or send an invite. Bots can fill empty seats.";
				// The seats: ADD BOT and REMOVE BOT (the contract the suites
				// and validate-game drive), and who is at the table. A friend
				// who joins takes a bot's seat (fitTable).
				if (botsAllowed) {
					row.append(...botControls());
					wrap.classList.add("quick-lobby");
					wrap.append(el("div", { className: "share-hint party-bots-count", textContent: `${room.getMembers().length} players: ${tableSays()}` }));
				}
				if (!invitePanel) {
					row.append(button("INVITE A FRIEND", () => showInvite()));
				}
				row.append(start);
			}
			wrap.append(row);
			// More people than seats: the host says who plays (the rest watch).
			if (quickMode && !game.local && members.length > max) wrap.append(sitList(game, members));
			if (quickMode || game.local) wrap.append(...optionsBlock(game, chosenOptions(game), false));
			if (quickMode && problem) wrap.append(el("div", { className: "share-hint", textContent: problem }));
			if (listPick) {
				const other = el("button", { className: "party-switch", textContent: "Choose another game" });
				other.onclick = () => {
					quick = false;
					listPick = false;
					sitOrder = [];
					render();
				};
				wrap.append(other);
			}
			if (quickMode) wrap.append(...rulesBlock(game));
			body.append(wrap);
			keepQtFocus(wrap);
			if (invitePanel) body.append(invitePanel);
		}

		// ---------------------------------------------------- game options
		//
		// A game's own choices (Lokesh, 2026-12-10: "host settings for the
		// arcade's own games … today's rule stays the default"), declared in
		// game.json "options" and set by the host on the pre-game page, where
		// everyone else sees them read-only. Remembered per game on the host's
		// device (localStorage `neon.options`, { [game]: { [id]: value } }),
		// published with the page (`pregame.options`) and, at START, on the
		// host's record as `gameOptions` ({ game, values }), which every
		// phone's shell reads as the game mounts (lib/sdk-host.js: a managed
		// game's `init` `opts`, a protocol game's `init.options`).
		// docs/sdk-v2.md "Options".
		const OPTIONS_KEY = "neon.options";
		const optionsSaved = () => {
			try {
				const all = JSON.parse(localStorage.getItem(OPTIONS_KEY) ?? "{}");
				return all && typeof all === "object" && !Array.isArray(all) ? all : {};
			} catch {
				return {};
			}
		};
		/** `game`'s options as the pre-game page offers them (NeonArcade.gameOptions: the manifest's and the platform's). */
		const optionsOf = (game) => NeonArcade.gameOptions?.(game) ?? [];
		/** The host's values for `game`: saved, else each option's default; one whose `when` fails is its default. */
		const chosenOptions = (game) => NeonArcade.fillOptions?.(game, optionsSaved()[game.id]) ?? {};
		function setOption(game, id, value) {
			const all = optionsSaved();
			all[game.id] = { ...chosenOptions(game), [id]: value };
			try {
				localStorage.setItem(OPTIONS_KEY, JSON.stringify(all));
			} catch {}
			render();
		}
		/**
		 * The options on the pre-game page: a row of choices each, 44px. The
		 * host's change them; a guest's copy (`values` from the host's record)
		 * shows the same, disabled.
		 */
		let optionsOpen = false; // folded by default, so START and the seats stay on the first screen
		function optionsBlock(game, values, readOnly) {
			const list = optionsOf(game).filter((o) => NeonArcade.optionShown?.(o, values) ?? true);
			if (!list.length) return [];
			// Folded under OPTIONS, its summary the choices as they stand.
			const box = el("details", { className: "pregame-options" });
			box.open = optionsOpen;
			box.addEventListener("toggle", () => (optionsOpen = box.open));
			const now = list.map((o) => o.choices.find((c) => c.value === values[o.id])?.label).filter(Boolean).join(" · ");
			const head = el("summary", { className: "pregame-options-head" });
			head.append(el("span", { className: "share-label", textContent: "Options" }), el("span", { className: "pregame-options-now", textContent: now }));
			box.append(head);
			for (const o of list) {
				const row = el("div", { className: "pregame-option" });
				row.dataset.option = o.id;
				const label = el("span", { className: "pregame-option-label", textContent: o.label });
				label.id = `opt-${o.id}`;
				const seg = el("span", { className: "quick-seg pregame-seg", role: "group" });
				seg.setAttribute("aria-labelledby", label.id);
				for (const c of o.choices) {
					const b = el("button", { className: "quick-seg-btn", type: "button", textContent: c.label });
					b.dataset.qt = `opt-${o.id}-${c.value}`;
					b.dataset.value = String(c.value);
					b.setAttribute("aria-pressed", String(values[o.id] === c.value));
					b.disabled = readOnly;
					if (!readOnly) b.onclick = () => values[o.id] !== c.value && setOption(game, o.id, c.value);
					seg.append(b);
				}
				row.append(label, seg);
				box.append(row);
			}
			return [box];
		}

		// ----------------------------------------------------- pre-game page
		//
		// Lokesh, 2026-12-10: the host's pre-game page (the table, or the
		// lobby for friends: seats, bots, the game's description and rules,
		// START) is everyone's, live. The host's record carries `pregame`
		// ({ game, mode: "table" | "lobby", keep }); every other member draws
		// it from there, read-only, under "<host> is setting up the game".
		// What stays theirs: their colour, and the rules. An heir mid-setup
		// carries the page on (takeOverPregame).

		/** Host: say on our record which game's page is up, or that none is. */
		function publishPregame(quickOn) {
			const game = quickOn && quickMode ? NeonArcade.getGame(quickGame) : null;
			const want = game ? { game: game.id, mode: quickMode === "bots" && hasTable(game) ? "table" : "lobby", keep: listPick, order: sitOrder, options: chosenOptions(game) } : null;
			const same = (r) => JSON.stringify(r.self()?.pregame ?? null) === JSON.stringify(want);
			if (same(room)) return;
			const r = room;
			queueMicrotask(() => r === room && !closed && r.self() && !same(r) && r.setMeta({ pregame: want }));
		}
		/**
		 * Our record's `rulesOpen`: true while this person has the rules of
		 * the game in hand open — the pre-game page's, or the sheet (?). A
		 * game may wait for its first readers (Neon Bid's first lot; sdk-v2.md).
		 */
		function publishReading() {
			if (!room || closed || !room.self()) return;
			// Decided when it is sent, not when asked: a START between the two
			// hands the reading from the page to the sheet (syncGame).
			const reading = () => (!!pregameShown && rulesOpen && rulesFor === pregameShown && !mounted) || !!NeonArcade.rules?.isOpen?.();
			if ((room.self().rulesOpen === true) === reading()) return;
			const r = room;
			queueMicrotask(() => {
				if (r !== room || closed || !r.self()) return;
				const want = reading();
				if ((r.self().rulesOpen === true) !== want) r.setMeta({ rulesOpen: want });
			});
		}
		NeonArcade.rules?.onChange?.(() => publishReading());
		/** A guest: the game the host is setting up, from the host's record, or null. */
		function watchedGame() {
			const host = room.getMember(room.hostId());
			const pg = host?.pregame;
			const game = pg?.game ? NeonArcade.getGame(pg.game) : null;
			if (!game || room.getGame()) return null;
			return { game, mode: pg.mode === "table" ? "table" : "lobby", keep: pg.keep === true, order: Array.isArray(pg.order) ? pg.order.filter((x) => typeof x === "string").slice(0, 64) : [], host, options: pg.options && typeof pg.options === "object" ? pg.options : {} };
		}
		/**
		 * The crown came to us (an heir, or handed it) while no game runs: the
		 * page the last host had up carries on here, as the lobby for that
		 * game; with none up, none here either.
		 */
		function takeOverPregame(isHost) {
			const hostNow = room.hostId();
			if (!isHost) {
				const h = room.getMember(hostNow);
				if (h && h.id !== room.selfId) seenPregame = h.pregame?.game ? { ...h.pregame } : null;
			} else if (lastHost && lastHost !== room.selfId && !mounted && !room.getGame()) {
				const game = seenPregame ? NeonArcade.getGame(seenPregame.game) : null;
				if (game) {
					quickGame = game.id;
					quick = true;
					quickMode = "friends";
					listPick = seenPregame.keep === true;
					sitOrder = Array.isArray(seenPregame.order) ? seenPregame.order.filter((x) => typeof x === "string").slice(0, 64) : [];
					quickGoing = startNow = false;
					pendingMode = null;
					seatTarget = room.getMembers().length;
				} else {
					quick = false;
					listPick = false;
				}
				seenPregame = null;
			}
			lastHost = hostNow;
		}
		/** The host picked `id` from the party's game list: its pre-game page, for everyone. */
		function pickFromList(id) {
			extPick = extLink = null;
			quickGame = id;
			quick = true;
			quickMode = "friends";
			listPick = pickedFromList = true;
			sitOrder = [];
			quickGoing = startNow = false;
			pendingMode = null;
			seatTarget = room.getMembers().length;
			if (room.getGame()) room.setGame(null);
			render();
			focusQuick();
		}
		// -------------------------------------- another site's game, together

		/** The host picked External Game `id` from the list: its lobby panel, for everyone. */
		function pickExternal(id) {
			extPick = id;
			extLink = null;
			extDraft = null;
			extError = "";
			quick = false;
			listPick = false;
			if (room.getGame()) room.setGame(null);
			render();
		}
		/**
		 * The External Game whose panel shows ({ site, link, host }), or null:
		 * the host's own pick; a guest's, from the host's record — its link
		 * only when it passes the site's pattern again, exactly as sent.
		 */
		function externalShown(isHost) {
			if (mounted || room.getGame()) return null;
			if (isHost) {
				const site = externalOf(extPick);
				return site ? { site, link: extLink, host: room.self() } : null;
			}
			const host = room.getMember(room.hostId());
			const said = host?.external;
			const site = externalOf(said?.id);
			if (!site) return null;
			const link = typeof said.link === "string" && joinLink(site, said.link) === said.link ? said.link : null;
			return { site, link, host };
		}
		/** Host: say on our record which External Game's lobby is up, and its link (or that none is). */
		function publishExternal(ext) {
			const want = ext ? { id: ext.site.id, link: ext.link ?? null } : null;
			const same = (r) => JSON.stringify(r.self()?.external ?? null) === JSON.stringify(want);
			if (!room.self() || same(room)) return;
			const r = room;
			queueMicrotask(() => r === room && !closed && r.self() && !same(r) && r.setMeta({ external: want }));
		}
		/** The lobby panel: the host pastes the site's invite link; everyone gets a button to join it. */
		function externalBlock({ site, link, host }, isHost) {
			const hostName = host?.name || "The host";
			const wrap = el("div", { className: "share party-external" });
			wrap.dataset.external = site.id;
			wrap.append(el("div", { className: "share-label", textContent: `${site.title} · external site` }));
			if (isHost) {
				sub.textContent = `Make a lobby on ${site.title}, copy its invite link and paste it here. Everyone in the party gets a button that joins it.`;
				const make = el("a", { className: "neon-btn party-ext-open", href: site.url, target: "_blank", rel: "noopener noreferrer", textContent: `OPEN ${site.title.toUpperCase()} ↗` });
				const makeRow = el("div", { className: "lobby-row" });
				makeRow.append(make);
				const label = el("label", { className: "share-hint party-ext-field-label", htmlFor: "party-ext-link", textContent: `Paste the ${site.title} invite link` });
				const input = el("input", { className: "lobby-input party-ext-input", id: "party-ext-link", type: "url", inputMode: "url", autocomplete: "off", placeholder: site.joinUrl.replace("{id}", "…"), value: extDraft ?? link ?? "" });
				input.dataset.extLink = "";
				input.spellcheck = false;
				input.oninput = () => (extDraft = input.value);
				const share = el("button", { className: "neon-btn neon-btn--accent party-ext-share", type: "button", textContent: link ? "UPDATE LINK" : "SHARE LINK" });
				const error = el("div", { className: "share-hint party-ext-error", role: "alert", textContent: extError });
				error.hidden = !extError;
				const submit = () => {
					const ok = joinLink(site, input.value);
					if (ok) {
						extLink = ok;
						extDraft = null;
						extError = "";
					} else {
						extDraft = input.value;
						extError = `That is not a ${site.title} invite link. It looks like ${site.joinUrl.replace("{id}", "AbC123")}`;
					}
					render();
				};
				share.onclick = submit;
				input.onkeydown = (e) => e.key === "Enter" && submit();
				const row = el("div", { className: "lobby-row party-ext-row" });
				row.append(input, share);
				wrap.append(makeRow, label, row, error);
				if (extFocus) {
					const at = extFocus;
					queueMicrotask(() => {
						if (!input.isConnected) return;
						input.focus();
						input.setSelectionRange(at.at, at.to);
					});
				}
			} else {
				sub.textContent = `Only the host sets the lobby. ${site.title} opens on its own site.`;
			}
			if (link) {
				const frame = site.mode === "frame";
				const join = el("a", {
					className: "neon-btn neon-btn--accent party-ext-join",
					href: frame ? `./?${new URLSearchParams({ page: "external", id: site.id, join: link })}` : link,
					textContent: `JOIN ${isHost ? "YOUR" : `${hostName.toUpperCase()}'S`} LOBBY ↗`,
				});
				if (!frame) {
					join.target = "_blank";
					join.rel = "noopener noreferrer";
				}
				const joinRow = el("div", { className: "lobby-row" });
				joinRow.append(join);
				wrap.append(joinRow, el("div", { className: "share-hint party-ext-link", textContent: link }));
			} else if (!isHost) {
				wrap.append(el("div", { className: "share-hint party-ext-wait", textContent: `${hostName} is setting up a lobby on ${site.title}. A button to join it appears here.` }));
			}
			if (isHost) {
				const back = el("button", { className: "neon-btn party-ext-back", type: "button", textContent: "BACK TO GAMES" });
				back.onclick = () => {
					extPick = extLink = extDraft = null;
					extError = "";
					render();
				};
				const backRow = el("div", { className: "lobby-row" });
				backRow.append(back);
				wrap.append(backRow);
			}
			body.append(wrap);
		}

		/**
		 * The rules, on the pre-game page (Lokesh, 2026-12-10: moved there
		 * from popping up as the game starts): folded under RULES, open on a
		 * device that has not read them. Closing them is reading them.
		 */
		function rulesBlock(game) {
			if (!NeonArcade.rules?.has(game)) return [];
			if (rulesFor !== game.id) {
				rulesFor = game.id;
				rulesOpen = NeonArcade.rules.firstLook(game);
			}
			const d = el("details", { className: "share pregame-rules" });
			d.open = rulesOpen;
			const summary = el("summary", { className: "pregame-rules-head" });
			summary.append(el("span", { className: "share-label", textContent: "Rules" }), el("span", { className: "pregame-rules-hint", textContent: `How to play ${titleOf(game.id)}` }));
			const text = el("div", { className: "rules-body pregame-rules-body" });
			NeonArcade.rules.fill(game, text);
			d.append(summary, text);
			d.addEventListener("toggle", () => {
				if (d.open === rulesOpen) return;
				rulesOpen = d.open;
				if (!rulesOpen) NeonArcade.rules.markSeen(game.id);
				publishReading();
			});
			return [d];
		}
		/** A guest's copy of the host's pre-game page: what is chosen, live; nothing to change but their colour. */
		function watchBlock({ game, mode, order, host, options }) {
			const hostName = host?.name || "The host";
			const line = `${hostName} is setting up the game.`;
			sub.textContent = "Only the host changes the seats and starts. You can pick your colour and read the rules.";
			const wrap = el("div", { className: "share party-quick pregame-watch" + (mode === "table" ? " quick-table" : " quick-lobby") });
			const says = el("div", { className: "pregame-host", textContent: line });
			says.id = "pregame-host";
			const members = seatedMembers(game, order);
			const seated = members.filter((m) => m.team !== "spectator");
			const count = el("div", { className: "quick-stepper is-fixed" });
			count.append(el("span", { className: "quick-n", textContent: String(seated.length) }), el("span", { className: "quick-label", textContent: seated.length === 1 ? "player" : "players" }));
			const list = el("ol", { className: "quick-seats" });
			list.setAttribute("aria-label", "Seats");
			members.forEach((m, i) => {
				const isBot = NeonArcade.isBotId(m.id);
				const kind = !isBot ? null : m.local === true ? "person" : m.online === true ? "online" : "bot";
				const li = el("li", { className: "quick-seat" + (kind === "online" ? " is-online" : kind === "person" ? " is-person" : "") });
				li.dataset.member = m.id;
				li.style.setProperty("--seat", seatColor(m, i));
				const who = kind === "online" ? "A friend" : kind === "person" ? `Player ${i + 1}` : m.name;
				const tag = m.id === room.selfId ? "YOU" : m.id === host?.id ? "HOST" : m.team === "spectator" ? "WATCHING" : kind === "online" ? "ONLINE" : kind === "person" ? "PERSON" : isBot ? "BOT" : "ONLINE";
				li.append(el("span", { className: "quick-dot", "aria-hidden": "true" }), el("span", { className: "quick-who", textContent: who }), el("span", { className: "party-tag" + (isBot ? " is-bot" : ""), textContent: tag }));
				list.append(li);
			});
			const start = el("button", { className: "neon-btn neon-btn--accent pregame-start", type: "button", textContent: game.local ? "START" : "START GAME", disabled: true });
			start.setAttribute("aria-describedby", "pregame-host");
			const row = el("div", { className: "lobby-row quick-go" });
			row.append(start);
			const problem = NeonArcade.checkRoster(game, members);
			wrap.append(says, count, row, ...optionsBlock(game, NeonArcade.fillOptions?.(game, options) ?? {}, true), list);
			if (problem) wrap.append(el("div", { className: "share-hint", textContent: problem }));
			wrap.append(...rulesBlock(game));
			body.append(wrap);
		}

		// ------------------------------------------------------------ invites

		// The invite on screen, withdrawn (its PeerConnection closed) when it is
		// cancelled, replaced or the party ends — not left open for the life of
		// the room.
		let openInvite = null;
		const withdrawInvite = () => {
			openInvite?.withdraw?.();
			openInvite = null;
		};

		async function showInvite() {
			stopScanner?.();
			withdrawInvite();
			invitePanel = el("div", { className: "share" });
			invitePanel.append(
				el("div", { className: "share-label", textContent: "1. Send this invite" }),
				el("div", {
					className: "share-hint",
					textContent:
						"They scan it, or you send the link. Everyone else in the party connects to them automatically afterwards.",
				}),
			);
			render();
			setStatus("Preparing invite…");

			let invite;
			try {
				invite = await room.createInvite();
				openInvite = invite;
			} catch (err) {
				invitePanel = null;
				render();
				return setStatus(err.message, "error");
			}
			setStatus("");

			invitePanel.append(shareBlock({ value: invite.link }));

			invitePanel.append(
				el("div", { className: "share-label", textContent: "2. Take their reply" }),
				el("div", {
					className: "share-hint",
					textContent: "Scan it off their screen, or paste the code they send back.",
				}),
			);
			const reply = NeonArcade.replyEntry({
				room,
				setStatus,
				placeholder: "Paste their reply code…",
				scanPrompt: "Point the camera at their reply code…",
				onConnected: () => {
					setStatus("Connected.", "good");
					openInvite = null; // answered: it is a link now, not an invite
					invitePanel = null;
					render();
				},
			});
			stopScanner = reply.close;

			const cancel = el("button", { className: "neon-btn", textContent: "CANCEL" });
			cancel.onclick = () => {
				reply.close();
				withdrawInvite();
				invitePanel = null;
				render();
			};
			reply.row.append(cancel);
			invitePanel.append(...reply.nodes);
			render();
		}

		// ------------------------------------------------------- terminal ui

		/**
		 * The party split as its host left, and this phone is on a side that
		 * cannot take the crown (net.js _lose; Lokesh, 2026-11-16/17: only the
		 * heir's side — or one holding a quorum — carries on). The game stops
		 * and the screen says so, with TRY AGAIN where a room server may still
		 * reach the others, and LEAVE PARTY. Hidden, not unmounted, for
		 * LOST_KEEP_MS: a phone back in touch within it resumes the game where
		 * it was, its own hidden state (a hand, a sealed bid) included; after
		 * that the game is dropped, and comes back as for any returner.
		 */
		const LOST_KEEP_MS = 60_000;
		let lostDrop = null;
		function showLost(on) {
			if (closed || on === lost) return;
			lost = on;
			if (on) {
				clearTimeout(crownTimer);
				crownTimer = null;
				if (mounted) lostDrop = setTimeout(dropLostGame, LOST_KEEP_MS);
				// Out of the match from here, though its frame is kept a while:
				// a ranked start without a result is withdrawn now (lib/account.js),
				// so leaving or closing the tab while lost is never booked as a
				// departure — the game is not unmounted, so matchEnd will not.
				NeonArcade.account?.partyGone?.();
				container.classList.remove("party-peek");
				peeking = false;
				partyPill.hidden = true;
				container.hidden = false;
				stage.hidden = true;
				NeonArcade.keepAwake(false);
				paintTop();
				NeonArcade.toast("Lost connection to the party.", "warn");
				return render();
			}
			clearTimeout(lostDrop);
			lostDrop = null;
			setStatus("");
			NeonArcade.toast("Back in the party.", "good");
			// The same run of the same game: a new run (the heir started it
			// again meanwhile) is a fresh mount, not the frame we kept.
			if (mounted && room.getGame() === mounted.id && (room.getRun?.() ?? null) === mounted.run) {
				// Kept underneath: shown again, and the host is asked where
				// things stand, as a returner's mounted notice does.
				container.hidden = true;
				stage.hidden = false;
				partyPill.hidden = false;
				NeonArcade.keepAwake(true);
				paintTop();
				if (!room.isHost() && room.hostId()) room.makeAction("p$mounted").send({ game: mounted.id }, { target: room.hostId() });
				return;
			}
			// Anything else the kept frame was running is over.
			dropLostGame(true);
			render();
			syncGame();
		}

		/** Lost for longer than LOST_KEEP_MS (or found on another run): the hidden game goes. */
		function dropLostGame(found = false) {
			lostDrop = null;
			if ((!lost && !found) || !mounted) return;
			NeonArcade.stats?.forgetLive?.(); // the connection went, not the player
			try {
				mounted.handle?.unmount?.();
			} catch (err) {
				console.error("unmount failed", err);
			}
			stage.replaceChildren();
			mounted = null;
			paintTop();
		}

		function lostScreen() {
			body.replaceChildren();
			title.textContent = "PARTY";
			showAbout(null);
			sub.textContent = "Lost connection to the party.";
			// Sworn to a candidate we cannot reach (net.js `stranded`): it may
			// have won and carried on out of our reach, or never come back.
			// With a room server, TRY AGAIN may still find it, so it stays,
			// with NEW PARTY beside it; without one, NEW PARTY (and the
			// shell's LEAVE PARTY) is the way on.
			if (room.stranded) {
				body.append(
					el("p", {
						className: "lobby-sub party-lost",
						textContent: room.canRejoin
							? "This phone gave its vote to a player it can't reach. If they carried on, TRY AGAIN may find them; otherwise start a new party."
							: "This phone gave its vote to a player it can't reach, and there is no room server to find them through. Start a new party, or leave.",
					}),
				);
				const row = el("div", { className: "lobby-row" });
				if (room.canRejoin) {
					const again = el("button", { className: "neon-btn neon-btn--accent", textContent: "TRY AGAIN" });
					again.onclick = () => {
						room.rejoin();
						setStatus("Trying to get back in…");
					};
					row.append(again);
				}
				const fresh = el("button", { className: room.canRejoin ? "neon-btn" : "neon-btn neon-btn--accent", textContent: "NEW PARTY" });
				fresh.onclick = async () => {
					if (await NeonArcade.leaveParty?.("Leave this party and start a new one?")) NeonArcade.hostNewGame?.();
				};
				row.append(fresh);
				body.append(row);
				setStatus("This phone can't reach the player it voted for.", "error");
				return;
			}
			const why = el("p", {
				className: "lobby-sub party-lost",
				textContent: room.canRejoin
					? "The rest of the party carries on without this phone, and its game stopped here. Trying to get back in through the room server…"
					: "The rest of the party carries on without this phone, and its game stopped here. There is no room server to find them again through: leave, and ask to be invited back.",
			});
			body.append(why);
			if (room.canRejoin) {
				const row = el("div", { className: "lobby-row" });
				const again = el("button", { className: "neon-btn neon-btn--accent", textContent: "TRY AGAIN" });
				again.onclick = () => {
					room.rejoin();
					setStatus("Trying to get back in…");
				};
				row.append(again);
				body.append(row);
			}
			setStatus("Lost connection to the party.", "error");
		}

		function showClosed(msg, actions = freshPartyRow) {
			closed = true;
			partyCode = null; // an ended party's code is no longer this page's party (src/App.tsx's guard)
			clearTimeout(crownTimer);
			NeonArcade.keepAwake(false);
			container.classList.remove("party-peek");
			peeking = false;
			partyPill.hidden = true;
			stopScanner?.();
			withdrawInvite();
			invitePanel = null;
			container.hidden = false;
			stage.hidden = true;
			if (mounted) {
				NeonArcade.stats?.forgetLive?.(); // leaving ourselves was counted by leaveParty; the rest is not the player's doing
				NeonArcade.stats?.sweepPending?.(); // the party is not coming back: dead pages' matches are settled now
				// Same reason as syncGame: a game that throws on the way out must
				// not leave this screen half-drawn.
				try {
					mounted.handle?.unmount?.();
				} catch (err) {
					console.error("unmount failed", err);
				}
				stage.replaceChildren();
				mounted = null;
			}
			title.textContent = "PARTY";
			showAbout(null);
			sub.textContent = msg;
			actions();
			setStatus(msg, "error");
		}

		/**
		 * Another tab of this browser reconnected with our rejoin token and
		 * has the seat now (room-join's `displaced`), or holds the seat this
		 * page was about to give back (releaseRejoin's `busy` — a live page,
		 * by its seat lock); this one has already let go of its links and
		 * will not redial — two tabs taking turns would each knock the other
		 * off every second. USE IT HERE is the reload the other tab made:
		 * this page reconnects with the token and the *other* one lands here
		 * instead. Without `fresh` in the address, or the reload would only
		 * come back to this screen.
		 *
		 * No plain START A NEW PARTY: it gives back the claim the token names,
		 * and that claim is the other tab's live seat now. (Pressed on a RETRY
		 * screen while another tab holds the seat, it lands here too —
		 * startFresh.) `start` is how this page would start a party of its
		 * own, given when that is what the player asked for (START A PARTY
		 * in a second tab): START A PARTY HERE moves on the way JOIN HERE does.
		 */
		function showDisplaced(moveTo = null, { start = null } = {}) {
			// Reached by a link to ANOTHER party (a phone opens it in a new
			// tab, the old party's tab still open): that party is what the
			// player asked for, so it is offered first — JOIN HERE leaves the
			// old one, after asking (releaseRejoin `move`). USE IT HERE alone
			// sent a player who wanted party B back into party A (2026-12-09).
			// START A PARTY in a second tab offers the same move into a new
			// party of its own (Lokesh, 2026-12-10).
			const held = NeonArcade.rejoinToken?.()?.code ?? null;
			const other = moveTo && moveTo !== held ? moveTo : null;
			const startHere = !other && start ? start : null;
			const moving = other || startHere;
			showClosed(moving && held ? `Your party ${held} is open in another tab.` : "This party is open in another tab.", () => {
				body.replaceChildren();
				const row = el("div", { className: "lobby-row" });
				if (other) {
					const join = el("button", {
						className: "neon-btn neon-btn--accent",
						textContent: `JOIN PARTY ${other} HERE`,
					});
					join.dataset.moveJoin = "";
					join.onclick = async () => {
						const q = held ? `Leave party ${held} (open in another tab) and join party ${other} here?` : `Join party ${other} here?`;
						if (!(await NeonArcade.ask(q, { ok: "JOIN HERE", cancel: "STAY" }))) return;
						join.disabled = true;
						closed = false;
						showJoining(other);
						await NeonArcade.releaseRejoin?.({ move: true });
						joinCodeFlow(other);
					};
					row.append(join);
				}
				if (startHere) {
					const begin = el("button", { className: "neon-btn neon-btn--accent", textContent: "START A PARTY HERE" });
					begin.dataset.moveStart = "";
					begin.onclick = async () => {
						const q = held ? `Leave party ${held} (open in another tab) and start a new party here?` : "Start a new party here?";
						if (!(await NeonArcade.ask(q, { ok: "START HERE", cancel: "STAY" }))) return;
						begin.disabled = true;
						closed = false;
						body.replaceChildren();
						sub.textContent = "Starting the party…";
						setStatus("Starting the party…");
						await NeonArcade.releaseRejoin?.({ move: true });
						startHere();
					};
					row.append(begin);
				}
				const here = el("button", {
					className: moving ? "neon-btn" : "neon-btn neon-btn--accent",
					textContent: moving && held ? `USE PARTY ${held} HERE` : "USE IT HERE",
				});
				here.onclick = () => {
					here.disabled = true;
					// The hash would make the boot join by code, not reconnect.
					NeonArcade.clearHash();
					dropFreshFlags();
					location.reload();
				};
				row.append(here);
				body.append(row);
			});
		}

		/**
		 * Leave whatever this page still holds and start over. A join still
		 * in flight is cancelled — which hands its seat back — and a claim
		 * left over from a rejoin nobody answered is given back too, so the
		 * old party does not keep a seat for a browser that has moved on.
		 */
		async function startFresh() {
			if ((await forgetSeat()) === "busy") {
				// The token's seat is live in another tab of this browser.
				// Releasing it would knock that tab out of its party, and a
				// new party here would overwrite the token both tabs share —
				// the other tab's next reload would land in *this* party. So
				// nothing is started: this tab says where the party is, and
				// offers to take it over, or to move on (START A PARTY HERE).
				return showDisplaced(null, { start: () => NeonArcade.hostNewGame() });
			}
			NeonArcade.hostNewGame();
		}

		/**
		 * Give back the seat this page still claims without a live room: a
		 * join in flight is cancelled (which hands its seat back), else the
		 * token's claim is released. Resolves releaseRejoin's answer — "busy"
		 * when a live page of this browser holds that seat, which keeps it.
		 */
		async function forgetSeat() {
			let outcome = "released";
			if (joining) {
				joining.ctl.abort();
				await joining.done.catch(() => {});
			} else outcome = await NeonArcade.releaseRejoin?.();
			// The leave is in flight; let it land before unloading.
			await NeonArcade.roomSettled?.();
			return outcome;
		}

		/** A START A NEW PARTY row, with whatever message goes above it. */
		function freshPartyRow() {
			body.replaceChildren();
			const row = el("div", { className: "lobby-row" });
			const fresh = NeonArcade.hostNewGameButton("START A NEW PARTY");
			fresh.onclick = () => {
				fresh.disabled = true;
				startFresh();
			};
			row.append(fresh, el("a", { className: "neon-btn", textContent: "GAMES", href: "./", "data-leaves": "" }));
			body.append(row);
			return row;
		}

		/**
		 * Run a room-server join cancellably: START A NEW PARTY pressed while
		 * it is still meeting the party aborts it rather than leaving its
		 * claim behind.
		 */
		function trackedJoin(joinCode) {
			const ctl = new AbortController();
			const done = NeonArcade.joinRoom(joinCode, { ...roomOpts(), signal: ctl.signal });
			joining = { ctl, done };
			const clear = () => {
				if (joining?.done === done) joining = null;
			};
			done.then(clear, clear);
			return done;
		}

		/**
		 * A join through the room server failed. Say why in the party's own
		 * words, and offer a way on: RETRY when the failure is the network's
		 * (the party may well still be there) or `canRetry` says so, a fresh
		 * party either way.
		 */
		function showJoinFailed(err, retry, canRetry = false) {
			title.textContent = "PARTY";
			showAbout(null);
			setStatus(JOIN_ERRORS[err?.reason] ?? err?.message ?? String(err), "error");
			const row = freshPartyRow();
			// This page is an older deploy than the party: UPDATE loads the
			// new one (pwa.js updateApp waits for the service worker; a plain
			// reload could be served the same old snapshot again).
			if (err?.reason === "outdated-self" && NeonArcade.updateApp) {
				const update = el("button", { className: "neon-btn neon-btn--accent", textContent: "UPDATE" });
				update.dataset.update = "";
				update.onclick = () => {
					update.disabled = true;
					update.textContent = "UPDATING…";
					NeonArcade.updateApp();
				};
				row.prepend(update);
				return;
			}
			if (canRetry || RETRYABLE.has(err?.reason)) {
				const again = el("button", {
					className: "neon-btn neon-btn--accent",
					textContent: "RETRY",
				});
				again.onclick = retry;
				row.prepend(again);
			}
		}

		// ---------------------------------------------------------- wiring up

		function roomOpts() {
			return {
				name: savedName() || NeonArcade.defaultName(),
				// A full party opened to friends (PLAY WITH FRIENDS from an
				// eight-seat table) takes a newcomer in place of its newest
				// bot, never over a running game (net.js createInvite,
				// _addMember).
				// `now`: give the seat up (the newcomer is being admitted);
				// else only say whether one would be (the invite is made).
				// `reserved`: seats outstanding invites already count on.
				yieldBot: (now, reserved = 0) => {
					if (!room || closed || mounted || room.getGame() || !room.isHost()) return false;
					const bots = room.getMembers().filter((m) => NeonArcade.isBotId(m.id));
					if (!now) return bots.length > reserved;
					if (!bots.length) return false;
					// The seat kept for a friend, if there is one (the table's ONLINE).
					room.removeMember((bots.findLast((m) => m.online === true) ?? bots.at(-1)).id);
					return true;
				},
				onParty: () => {
					offerColor();
					tidyPeople();
					fitTable();
					seatFriends();
					presence.sync(room);
					NeonArcade.account?.attach(room);
					checkCrown();
					render();
					syncGame();
					// A game that is already running wants to know the teams moved.
					mounted?.handle?.onRoster?.();
				},
				onPeerJoin: (id) => {
					presence.sync(room);
					render();
					mounted?.handle?.onPeerJoin?.(id);
				},
				onPeerLeave: (id, info) => {
					presence.left(room, id, info);
					render();
					mounted?.handle?.onPeerLeave?.(id, info);
				},
				onHostVacant: () => {
					presence.sync(room);
					checkCrown();
					render();
				},
				onLost: (on) => showLost(on),
				// Neither is leaving: a ranked match's start is withdrawn (lib/account.js).
				onEvicted: () => (NeonArcade.account?.partyGone?.(), showClosed("You were removed from the party.")),
				onPartyClosed: () => (NeonArcade.account?.partyGone?.(), showClosed("The host closed the party.")),
				// The status line is on the party screen, which a game hides.
				onError: (msg) => {
					setStatus(msg, "error");
					if (mounted) NeonArcade.toast(msg, "warn");
				},
				onDisplaced: () => showDisplaced(),
				// This browser joined another party in another tab, and the
				// player chose to leave this one for it (room-join seatChannel):
				// room-join has left the room; this screen says where they went.
				onMoved: () => (NeonArcade.account?.partyGone?.(), showClosed("You joined another party in another tab.")),
				// Back from the back/forward cache with the seat free: the boot
				// decides again, by the token, what this page is now.
				onRestored: () => location.reload(),
			};
		}

		/** Someone opened an invite link: answer it and wait to be let in. */
		async function joinFlow(inviteCode) {
			let linked = false;
			const identity = await NeonArcade.identity();
			room = NeonArcade.createGuest({
				...roomOpts(),
				identity,
				onError: (msg, info) => {
					// Our reply's link failed before it ever opened — it was
					// carried back too late, or these networks have no path:
					// say so, and offer a fresh reply (lobby.js replyFailed).
					if (info?.reason === "no-route" && !linked && !closed) {
						const { hint, again } = NeonArcade.replyFailed(setStatus);
						title.textContent = "JOINING";
						showAbout(null);
						const row = freshPartyRow();
						row.prepend(again);
						body.prepend(hint);
						return;
					}
					setStatus(msg, "error");
				},
			});
			room.resume();
			title.textContent = "JOINING";
			showAbout(null);
			sub.textContent = "Send this reply back so they can let you in.";
			body.replaceChildren();
			setStatus("Preparing your reply…");

			let answer;
			try {
				answer = await room.answerInvite(inviteCode);
			} catch (err) {
				room.leave();
				title.textContent = "PARTY";
				showAbout(null);
				sub.textContent = "Ask for a fresh invite — they expire when the inviter reloads.";
				freshPartyRow();
				return setStatus("That invite is not readable: " + err.message, "error");
			}
			setStatus("Waiting for them to accept…");
			body.append(
				shareBlock({
					label: "Your reply code",
					hint: `Show this to whoever invited you, or send it back to them. ${NeonArcade.REPLY_NOW}`,
					value: answer,
				}),
			);

			room.onOpen = () => {
				linked = true;
				// In through an invite, so any rejoin token left over is for some
				// other party — and a later reload must not reconnect to that one.
				// Released rather than just cleared: the old party drops the seat
				// at once, and a token another tab holds live ("busy") is kept.
				NeonArcade.releaseRejoin?.();
				title.textContent = "PARTY";
				showAbout(null);
				setStatus("");
				NeonArcade.clearHash();
				render();
				syncGame();
			};
		}

		/**
		 * Join through the room server: six digits, and the offer that used to
		 * be pasted back by hand arrives over the wire instead. The party
		 * record — roster, teams, the game under way — arrives with the first
		 * link and renders as usual, so joining a party mid-game is the same
		 * DOM swap switching games has always been.
		 *
		 * joinRoom resolves only once a link to the party is open (and rejects
		 * `no-answer` if none opens), so everything until then is honestly
		 * "meeting the party", and a resolve really does mean connected.
		 */
		function showJoining(joinCode) {
			title.textContent = "JOINING";
			showAbout(null);
			sub.textContent = `Joining party ${joinCode}…`;
			body.replaceChildren();
			setStatus("Meeting the party…");
		}
		async function joinCodeFlow(joinCode) {
			codeFailed = false;
			showJoining(joinCode);
			try {
				const made = await trackedJoin(joinCode);
				room = made.room;
				partyCode = joinCode;
				room.resume();
				// Only on the party's own address: joined while another view
				// shows (Back during the join), clearHash would rewrite that
				// view's entry into a party address.
				if (!NeonArcade.shell || document.body.dataset.view === "party") NeonArcade.clearHash();
				title.textContent = "PARTY";
				showAbout(null);
				setStatus("");
				render();
				syncGame();
				toldJoin(joinCode);
			} catch (err) {
				if (err?.reason === "aborted") return; // START A NEW PARTY is on its way
				toldJoin(joinCode, err);
				if (err?.reason === "displaced") return showDisplaced();
				// The hash stays, so the link that brought us here is still the
				// one RETRY (or a reload) tries again.
				codeFailed = true;
				sub.textContent = `Could not join party ${joinCode}.`;
				// "no-answer" too: the seat was given back, so a try again is a
				// clean join — and a phone that slept through the 30 s (the
				// tab in the background) had no other way back but the code.
				showJoinFailed(err, () => joinCodeFlow(joinCode), err?.reason === "no-answer");
			}
		}

		/**
		 * How a code join ended, for the portal's JOIN WITH A CODE
		 * (src/JoinCode.tsx), which stays on screen until then and says why
		 * one failed in place: `neon:code-join` on document, `{ code, ok }`,
		 * and `reason` and `message` when it failed.
		 */
		function toldJoin(code, err) {
			const detail = err ? { code, ok: false, reason: err.reason ?? null, message: JOIN_ERRORS[err.reason] ?? err.message ?? String(err) } : { code, ok: true };
			document.dispatchEvent(new CustomEvent("neon:code-join", { detail }));
		}
		// A code join failed, and nothing has happened since: another code may
		// be tried in place (joinCode, below), with no page load.
		let codeFailed = false;

		/**
		 * This browser was in a party and its token is still live — the
		 * reload case the room server exists for. It reconnects on its own:
		 * the same member id returns, the seat was held, the team comes back
		 * with it. A visible way out, because "automatic" must never mean
		 * "inescapable" — and the way out is a reload rather than a second
		 * host flow, so the two can never race to own this page.
		 */
		async function reconnectFlow(token) {
			title.textContent = "PARTY";
			showAbout(null);
			sub.textContent = `Reconnecting to party ${token.code}…`;
			// START A NEW PARTY goes through hostNewGame, which drops the token
			// first, so "start fresh" means it.
			freshPartyRow();
			setStatus("Reconnecting…");
			try {
				const made = await trackedJoin(token.code);
				room = made.room;
				partyCode = token.code;
				room.resume();
				setStatus("");
				render();
				syncGame();
				toldJoin(token.code); // a code typed for the party we hold a seat in
			} catch (err) {
				if (err?.reason === "aborted") return; // START A NEW PARTY is on its way
				toldJoin(token.code, err);
				if (err?.reason === "displaced") return showDisplaced();
				// Only an answer that says the seat is gone ends the claim. A
				// network that failed us says nothing about the party, so the
				// token is kept for RETRY — or for the next reload.
				if (SEAT_GONE.has(err?.reason)) NeonArcade.clearRejoinToken?.();
				// Nobody answering a rejoin is either a slow party or one that
				// ended — a lone host who reloaded has nobody to answer them.
				// RETRY covers the first, START A NEW PARTY the second; say
				// both, so neither reads as a dead end.
				const silent = err?.reason === "no-answer";
				sub.textContent = silent
					? `Nobody from party ${token.code} answered. It may have ended — start a new party, or retry if they are still playing.`
					: `Could not reconnect to party ${token.code}.`;
				showJoinFailed(err, () => reconnectFlow(token), silent);
			}
		}

		/**
		 * Give a party hosted without the room server (autoStart) its code,
		 * once friends are wanted: PLAY WITH FRIENDS, or the party screen after
		 * the bots game. A room-server room cannot be grafted onto a live one,
		 * so while it is still just us and bots the party is hosted again
		 * through the server and the bots re-seated — nothing anyone could
		 * lose. Never with another person here, or a game running: they would
		 * be dropped, so that party keeps its classic invite. A failed probe
		 * waits 30 s before the next try (net.js caches only success).
		 */
		let coding = null;
		let codeTriedAt = 0;
		const othersHere = (r) => r.getMembers().some((m) => m.id !== r.selfId && !NeonArcade.isBotId(m.id));
		// An invite on screen is bound to this room (its reply box answers it),
		// so a party with one open is left alone until it closes.
		const inviting = () => !!(invitePanel || openInvite);
		function ensureCode() {
			if (!skippedServer || coding || partyCode || !room || closed || mounted || room.getGame() || !NeonArcade.hostRoom) return;
			if (!room.isHost() || othersHere(room) || inviting() || Date.now() - codeTriedAt < 30_000) return;
			codeTriedAt = Date.now();
			coding = (async () => {
				// The token names a seat a live page of this browser holds (a
				// SINGLE PLAYER started beside it): hosting would write this
				// party's token over it, and that page's next reload would walk
				// in here. So no code while it lasts; the classic invite stays,
				// and the next ask (30 s on) looks again.
				const saved = NeonArcade.rejoinToken?.();
				if (saved && (await NeonArcade.seatHeld?.(saved.id))) return;
				if (!(await NeonArcade.roomServerReachable?.())) return;
				const old = room;
				let made;
				try {
					made = await NeonArcade.hostRoom(roomOpts());
				} catch {
					return;
				}
				// Things moved while we dialled: someone came in by invite, a
				// game started, the page was closed. Keep what is here.
				// Not a failure, so no 30 s wait before the next ask.
				if (room !== old || closed || old.closed || mounted || old.getGame() || othersHere(old) || inviting()) {
					codeTriedAt = 0;
					return void made.room.leave();
				}
				// Each bot as it was: its team and its seat's choice (PERSON, ONLINE).
				const bots = old.getMembers().filter((m) => NeonArcade.isBotId(m.id)).map((m) => ({ team: m.team, local: m.local === true, online: m.online === true }));
				room = made.room;
				partyCode = made.code;
				skippedServer = false;
				old.leave();
				room.resume();
				for (const b of bots) {
					const id = room.addBot(b.team);
					if (id && (b.local || b.online)) room.setBotMeta(id, { local: b.local, online: b.online });
				}
				render();
				syncGame();
			})().finally(() => {
				coding = null;
				// The table's "Getting a party code…" says what came of it.
				if (room && !closed && quick && !mounted) render();
			});
		}

		/**
		 * A `?fresh=1` load is intentionally starting a new party; don't leave
		 * the flag in the URL, or a later reload/bookmark would keep spawning
		 * new parties instead of reconnecting. Only that flag goes (and `mode`
		 * and `start`: a card's choice is for this load, not every reload): `?rs=`
		 * (loopback only) and `?mockroom=` choose the room server and must
		 * outlive it.
		 */
		function dropFreshFlags() {
			const params = new URLSearchParams(location.search);
			if (!["fresh", "mode", "start"].some((k) => params.has(k))) return;
			params.delete("fresh");
			params.delete("mode");
			params.delete("start");
			// The shell is one page (src/router.ts): an address with no party
			// word in it would read as the portal on Back/Forward.
			if (!["game", "dev", "party"].some((k) => params.has(k))) params.set("party", "");
			const query = params.toString();
			try {
				history.replaceState(
					history.state, // src/router.ts keeps its count of the arcade's entries here
					"",
					location.pathname + (query ? "?" + query : "") + location.hash,
				);
			} catch {}
		}

		/**
		 * The game this page plays alone against bots, or null: the host, no
		 * other person, no party code (the party skipped the room server and
		 * has not been given one), not the lobby for friends, a game with bots
		 * that is not played on one phone.
		 */
		function soloBotsGame() {
			if (!room || closed || lost || !room.isHost() || othersHere(room) || partyCode || !skippedServer) return null;
			if (quick && quickMode === "friends") return null;
			const id = mounted?.id ?? (quick ? quickGame : null);
			const g = id ? NeonArcade.getGame(id) : null;
			return g && !g.local && g.bots !== false ? id : null;
		}
		/**
		 * A reload in the middle of a game played alone starts a new one
		 * against bots at once, as the card's tap does (Lokesh, 2026-11-22: "A
		 * fresh bots game"): while this page plays alone, the address is the
		 * tap's, `?game=<id>&fresh=1&mode=bots&start=1`. Once friends are
		 * wanted (the lobby, a party code, another person) the flags go
		 * (dropFreshFlags), so a reload reconnects as before. Only while the
		 * party view shows: another view's address is that view's.
		 */
		function syncAddress() {
			if (NeonArcade.shellView && NeonArcade.shellView(location.href) !== "party") return;
			const id = soloBotsGame();
			if (!id) return dropFreshFlags();
			const params = new URLSearchParams(location.search);
			// `start` only while the game runs: a reload of the table is the
			// table again (Lokesh, 2026-12-06), a reload mid-game a new game.
			const want = { game: id, fresh: "1", mode: "bots", ...(mounted ? { start: botsOnly ? "pick" : "1" } : {}) };
			const stale = !mounted && params.has("start");
			if (!stale && Object.entries(want).every(([k, v]) => params.get(k) === v) && !params.has("party")) return;
			params.delete("party");
			params.delete("start");
			for (const [k, v] of Object.entries(want)) params.set(k, v);
			try {
				history.replaceState(history.state, "", `${location.pathname}?${params}${location.hash}`);
			} catch {}
		}
		// Back on the party view (BACK TO GAME, Back): its address again.
		new MutationObserver(() => document.body.dataset.view === "party" && syncAddress()).observe(document.body, { attributes: true, attributeFilter: ["data-view"] });

		/** Nobody else is coming (PLAY WITH BOTS, a one-device game): host at once, no room server. */
		function startsAtOnce() {
			const qg = quickGame ? NeonArcade.getGame(quickGame) : null;
			return !!qg && (!!qg.local || (pendingMode === "bots" && qg.bots !== false));
		}

		/**
		 * Host the party. Through the room server when it is reachable,
		 * which is what gives the party its code, its rejoin token and its
		 * cross-network legs; classically — an invite, carried by a person —
		 * when it is not, which is the mode the whole arcade ran in before
		 * the room server existed and still does, unchanged.
		 */
		async function hostFlow() {
			if (room) return;
			quick = !!quickGame;
			// The probe and the dial take a moment; say so rather than show
			// an empty page.
			sub.textContent = "Starting the party…";
			setStatus("Starting the party…");
			dropFreshFlags();
			autoStart = startsAtOnce();
			skippedServer = autoStart;
			if (!autoStart && (await NeonArcade.roomServerReachable?.())) {
				try {
					const made = await NeonArcade.hostRoom(roomOpts());
					room = made.room;
					partyCode = made.code;
				} catch {
					// The room server was reachable and then failed us. The
					// party does not need it: fall through and host classically.
					partyCode = null;
				}
			}
			if (!room) room = NeonArcade.createHost({ ...roomOpts(), identity: await NeonArcade.identity() });
			room.resume();
			setStatus("");
			render();
			syncGame();
		}

		// Boot decides what this page load is for. The room-server branches are
		// async because reachability is a probe; the flows themselves render.
		// A `?fresh=1` load means "start a new party" even if a rejoin token is
		// still in localStorage from an old one — hostNewGame already dropped it
		// on the way here, and the flag keeps the boot from looking for it.
		const fresh = new URLSearchParams(location.search).has("fresh");
		const invite = NeonArcade.inviteFromUrl();
		const code = NeonArcade.codeFromUrl?.();
		const token = NeonArcade.rejoinToken?.();
		(async () => {
			// A card's tap (or a one-device game) starts at once: it needs no
			// room server (hostFlow), so nothing here waits on one. A seat
			// this browser still has saved:
			//  - held by a live page of this browser (another tab's party; a
			//    local lock, no network): the bots game starts here anyway
			//    (Lokesh, 2026-11-23: "Start the bots game anyway"), that tab
			//    keeps its party and its token, and a note says so. A reload
			//    here is a fresh bots game (syncAddress), never a reconnect
			//    into that tab's party; no code is hosted over its token
			//    (ensureCode). The blocking "open in another tab" screen stays
			//    for the ways in that would take the seat: START A PARTY, a
			//    code link (#c=), a reconnect, a displaced seat;
			//  - else handed back in the background, only once the room
			//    server answers: offline, or with no server, the token stays
			//    (releaseRejoin clears it even when it could not release it),
			//    so that party can still be rejoined.
			if (fresh && startsAtOnce()) {
				if (token) {
					if ((await NeonArcade.seatHeld?.(token.id)) === true) NeonArcade.toast("Your party is still open in another tab.");
					else if (navigator.onLine !== false) NeonArcade.roomServerReachable?.().then((up) => up && NeonArcade.releaseRejoin?.());
				}
				return hostFlow();
			}
			// A code link to the party this browser already has a seat in is a
			// way back to that seat, not a reason to give it up.
			if (code && !fresh && token?.code === code && NeonArcade.joinRoom) {
				NeonArcade.clearHash();
				return reconnectFlow(token);
			}
			// Moving on from a party this browser still holds a seat in (the
			// portal's START A PARTY, a code link): give the seat back first, or
			// the old party keeps it for the whole grace — and the new party's
			// token would overwrite one another tab may be using live, whose
			// next reload would then land here. An invite waits until it has
			// linked (joinFlow), so an invite that fails costs nothing. `busy`
			// means a live page of this browser holds that seat (room-join's
			// seat lock) — a socket the server still has open is not one.
			// The code's JOINING screen while that runs (up to two dials):
			// a blank party screen read as a join that never started.
			if (code && !fresh && !invite) showJoining(code);
			if (token && (fresh || code) && !invite && (await NeonArcade.releaseRejoin?.()) === "busy") {
				if (code && !fresh) toldJoin(code, { reason: "displaced", message: "This party is open in another tab." });
				return showDisplaced(code && !fresh ? code : null, { start: fresh ? hostFlow : null });
			}
			if (fresh) return hostFlow();
			if (invite) joinFlow(invite);
			else if (code) joinCodeFlow(code);
			// A token means this browser was in a room-server party, so the
			// reconnect is tried even when the probe would fail: an
			// unreachable server then answers "unreachable", which keeps the
			// token and offers RETRY. Probing first instead silently hosted a
			// brand-new party over the one the player was in.
			else if (token && NeonArcade.joinRoom) reconnectFlow(token);
			else hostFlow();
		})();

		// A reply that comes back as a link lands here when it opens in this very
		// tab; anywhere else it would be a fresh document with no room in it.
		//
		// An invite (`#i=`) or a code (`#c=`) link into a tab that already has
		// this page up is a fragment-only navigation, so it reloads into the
		// boot that joins it. Never silently: with a live party here, the player
		// is asked first, and leaves it properly if they go.
		window.addEventListener("hashchange", () => {
			const answer = NeonArcade.answerFromUrl();
			if (answer) {
				if (room && !closed) {
					NeonArcade.clearHash();
					room.acceptAnswer(answer).catch((err) => setStatus(err.message, "error"));
				}
				return;
			}
			const linkCode = NeonArcade.codeFromUrl?.();
			if (!NeonArcade.inviteFromUrl() && !linkCode) return;
			const live = room && !closed && !room.closed;
			if (!live) return location.reload();
			// The code of the party we are already in: nothing to do.
			if (linkCode && linkCode === partyCode) return NeonArcade.clearHash();
			// Asked with the hash cleared, so the back-button guard does not
			// read this forward step as a step back; put back for the reload.
			const hash = location.hash;
			NeonArcade.clearHash();
			NeonArcade.leaveParty("Leave this party and join the other one?").then((go) => {
				if (!go) return;
				history.replaceState(history.state, "", location.pathname + location.search + hash);
				location.reload();
			});
		});

		// Live getters, published as `window.__party` (and as `window.__game`,
		// the name the old game pages used): the tests drive the real
		// screen rather than a rehearsal of it, and these are otherwise closure
		// variables nothing outside can reach. `handle` is what lets a game be
		// tested **through the party shell**, with several real peers — the
		// only place a dealt hand actually crosses a wire.
		return {
			get room() {
				return room;
			},
			get game() {
				return mounted?.id ?? null;
			},
			get handle() {
				return mounted?.handle ?? null;
			},
			/** The party's code, once it has one (the router's guard: a link to this party is not another). */
			get code() {
				return partyCode;
			},
			/**
			 * Is this party still going: a room, not closed by it or by the
			 * host, not removed from, not cut off. (A room object can outlive
			 * the party: removed, its page still holds it.)
			 */
			get live() {
				return !!room && !room.closed && !closed && !lost;
			},
			/**
			 * Would joinCode take `code`: only after a code join failed and
			 * nothing since (else the caller loads the address instead).
			 */
			canJoinCode(code) {
				return codeFailed && !room && !joining && !closed && /^\d{6}$/.test(code ?? "");
			},
			/**
			 * Join party `code` here, with no page load (canJoinCode; else
			 * false). The portal's JOIN WITH A CODE tries the next code so,
			 * its dialog still open. The steps are the boot's.
			 */
			joinCode(code) {
				if (!this.canJoinCode(code)) return false;
				codeFailed = false;
				history.replaceState(history.state, "", `${location.pathname}${location.search}#c=${code}`);
				const token = NeonArcade.rejoinToken?.();
				(async () => {
					if (token?.code === code && NeonArcade.joinRoom) return NeonArcade.clearHash(), reconnectFlow(token);
					if (token && (await NeonArcade.releaseRejoin?.()) === "busy") return toldJoin(code, { reason: "displaced", message: "This party is open in another tab." }), showDisplaced(code);
					joinCodeFlow(code);
				})();
				return true;
			},
		};
	};
})();
