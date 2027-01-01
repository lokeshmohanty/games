// worker/api/social.js — friends, presence, party invites, groups.
//
// Friends (Lokesh, 2026-11-13; fixed and extended 2026-11-16):
//   GET    /api/friends              { friends: [{id,name,avatar,online,away,game,muted}],
//                                      incoming, outgoing, blocked }
//   GET    /api/friends/recent       { players: [{id,name,avatar,game,at}] } —
//                                      people from your recent matches
//                                      who are not friends, blocked or hidden
//   POST   /api/friends/<who>        ask — or accept, if they asked first.
//                                    <who> is an account id or a friend code
//   DELETE /api/friends/<id>         unfriend, decline (remembered: no new ask
//                                    from them for DECLINE_COOLDOWN_MS) or withdraw
//   POST/DELETE /api/friends/<id>/block   block (ends everything, they cannot ask) / unblock
//   POST/DELETE /api/friends/<id>/mute    mute a friend's invites / unmute
//   POST   /api/friends/<id>/invite  { code, game? (an id) } → { invited: true }: pushed to
//                                    their open pages and kept for INVITE_TTL_MS;
//                                    with no page open, a notification to each
//                                    device that turned them on (push.js)
//   GET    /api/invites              { invites: [{ from: {id,name}, code, at }] }
//   DELETE /api/invites/<sender>     JOIN or NOT NOW: forget that invite
//   POST   /api/me/friend-code       a new friend code; the old one dies
//
// `friends` rows: (a, b, state). 'pending' a asked b; 'friends' (one row per
// pair); 'declined' a asked, b said no, at = when; 'blocked' a blocked b.
//
// The friend code (0005): eight letters and digits without look-alikes,
// given lazily, rotatable. A friend link or QR carries it (./?page=profile&u=
// <code>); a link by account id still works (the id is public in match
// histories anyway — block is the answer to someone who uses it). Looking a code up is
// charged to the sender's address like a write, so codes cannot be walked.
// Online means a page of theirs holds the live socket (live.js) and they have
// not chosen "appear offline"; `game` is what that page is playing.
//
// Groups:
//   GET    /api/groups                     the groups you are in
//   POST   /api/groups { name }            make one; you own it
//   POST   /api/groups/join { code }       join by its code (not if removed)
//   GET    /api/groups/<id>                members, the games they play; the
//                                          owner also sees who was removed
//   PATCH  /api/groups/<id> { name }       the owner renames it
//   DELETE /api/groups/<id>                the owner deletes it
//   POST   /api/groups/<id>/code           the owner rotates the join code
//   POST   /api/groups/<id>/owner { account }  the owner hands it to a member
//   DELETE /api/groups/<id>/members/<acct> the owner removes someone (banned, and
//                                          the code rotates); anyone leaves — the
//                                          owner too: the longest-standing member
//                                          owns it next, and the last one out
//                                          deletes it
//   DELETE /api/groups/<id>/bans/<acct>    the owner lets someone back
//   GET    /api/groups/<id>/board          members only: wins in the games two or
//                                          more of them played together, and their
//                                          personal bests (groupBoard)
//   POST   /api/groups/<id>/invites { to: [account ids] }  any member invites
//                                          friends: { results: { [id]: "invited" |
//                                          "pending" | "member" } } (inviteToGroup)
//   POST   /api/groups/<id>/accept         an invitation's ACCEPT: joins, no code
//   POST   /api/groups/<id>/decline        its DECLINE (remembered, as a request's)
//   Waiting invitations come with GET /api/friends, as `groupInvites`.

import { GAMES, TITLES } from "./games.js";
import { GAME_ID, HttpError, body, now, randomId, requestNow, testing } from "./http.js";
import { pushGroupInvite, pushInvite } from "./push.js";

const all = async (stmt) => (await stmt.all()).results ?? [];
export const FRIENDS_MAX = 200;
export const GROUPS_MAX = 20;
export const GROUP_MEMBERS_MAX = 100;
const ONLINE_MS = 10 * 60_000; // a live page heartbeats every 4 minutes
export const DECLINE_COOLDOWN_MS = 7 * 86_400_000;
const REQUEST_PUSH_MS = 86_400_000; // one pushed request per pair a day
export const INVITE_TTL_MS = 10 * 60_000;
const INVITE_AGAIN_MS = 20_000; // one invite per friend this often
const inviteAgain = (env) => Number(env.INVITE_AGAIN_MS ?? INVITE_AGAIN_MS);
const INVITES_PER_SENDER = 20; // friends invited per INVITE_TTL_MS
const INVITES_PER_RECIPIENT = 10; // invites waiting for one person
// A notification per pair at most this often, even for a new party code: a
// friend re-inviting every 20 s must not make a closed phone buzz (review,
// 2026-11-21). The same code never notifies twice within INVITE_TTL_MS.
const INVITE_NOTIFY_AGAIN_MS = 2 * 60_000;
const notifyAgain = (env) => Number(env.INVITE_NOTIFY_AGAIN_MS ?? INVITE_NOTIFY_AGAIN_MS);
const friendsMax = (env) => Number(env.FRIENDS_MAX ?? FRIENDS_MAX);
const groupsMax = (env) => Number(env.GROUPS_MAX ?? GROUPS_MAX);
const inviteTtl = (env) => Number(env.INVITE_TTL_MS ?? INVITE_TTL_MS);

// Codes people can say: no 0/O, 1/I/L.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const newCode = () => [...crypto.getRandomValues(new Uint8Array(8))].map((x) => ALPHABET[x % ALPHABET.length]).join("");
const CODE = /^[A-HJKMNP-Z2-9]{4}-?[A-HJKMNP-Z2-9]{4}$/i;
/** A friend code (any case, a dash or not), as opposed to an account id (12 characters). */
export const isFriendCode = (x) => CODE.test(String(x));
const normal = (x) => String(x).toUpperCase().replace(/-/g, "");

/**
 * The account `who` names — an account id, or a friend code (charged to the
 * address through `gate`, which resolves false when it is spent: 429).
 */
export async function findAccount(env, who, gate = null, cols = "id, name, avatar, created, hide_public") {
	if (isFriendCode(who)) {
		if (gate && !(await gate())) throw new HttpError(429, "too many lookups from this address; wait a few minutes");
		return env.DB.prepare(`SELECT ${cols} FROM accounts WHERE friend_code = ?`).bind(normal(who)).first();
	}
	return env.DB.prepare(`SELECT ${cols} FROM accounts WHERE id = ?`).bind(String(who)).first();
}

/** The account's friend code, made the first time it is asked for. */
export async function ensureFriendCode(env, account) {
	if (account.friend_code) return account.friend_code;
	for (let i = 0; i < 4; i++) {
		try {
			await env.DB.prepare("UPDATE accounts SET friend_code = ? WHERE id = ? AND friend_code IS NULL").bind(newCode(), account.id).run();
			break;
		} catch (err) {
			if (!/UNIQUE/i.test(String(err?.message))) throw err; // a collision: draw again
		}
	}
	const row = await env.DB.prepare("SELECT friend_code FROM accounts WHERE id = ?").bind(account.id).first();
	account.friend_code = row?.friend_code ?? null;
	return account.friend_code;
}

export async function rotateFriendCode(env, me) {
	for (let i = 0; i < 4; i++) {
		const code = newCode();
		try {
			await env.DB.prepare("UPDATE accounts SET friend_code = ? WHERE id = ?").bind(code, me.id).run();
			return { friendCode: code };
		} catch (err) {
			if (!/UNIQUE/i.test(String(err?.message))) throw err;
		}
	}
	throw new HttpError(503, "could not make a new code; try again");
}

export async function friendIds(env, me) {
	const rows = await all(env.DB.prepare("SELECT a, b FROM friends WHERE state = 'friends' AND (a = ? OR b = ?)").bind(me, me));
	return [...new Set(rows.map((r) => (r.a === me ? r.b : r.a)))];
}
// Friends, and no block either way (a block replaces the pair's row today;
// checked again here so a stray row can never show a blocker's records).
export const areFriends = async (env, x, y) =>
	!!(await env.DB.prepare(
		"SELECT 1 FROM friends WHERE state = 'friends' AND ((a = ? AND b = ?) OR (a = ? AND b = ?)) AND NOT EXISTS (SELECT 1 FROM friends WHERE state = 'blocked' AND ((a = ? AND b = ?) OR (a = ? AND b = ?)))",
	).bind(x, y, y, x, x, y, y, x).first());

const pairRows = (env, x, y) => all(env.DB.prepare("SELECT a, b, state, at FROM friends WHERE (a = ? AND b = ?) OR (a = ? AND b = ?)").bind(x, y, y, x));
const friendCount = async (env, id) =>
	(await env.DB.prepare("SELECT COUNT(*) AS n FROM friends WHERE state = 'friends' AND (a = ? OR b = ?)").bind(id, id).first()).n;

export async function listFriends(env, me) {
	const rows = await all(
		env.DB.prepare(
			`SELECT f.a, f.b, f.state, f.at, o.id, o.name, o.avatar, o.appear_offline, p.online, p.game, p.at AS seen,
			        EXISTS (SELECT 1 FROM mutes m WHERE m.account = ? AND m.muted = o.id) AS muted
			 FROM friends f JOIN accounts o ON o.id = CASE WHEN f.a = ? THEN f.b ELSE f.a END
			 LEFT JOIN presence p ON p.account = o.id
			 WHERE (f.a = ? OR f.b = ?) AND f.state != 'declined' ORDER BY o.name`,
		).bind(me.id, me.id, me.id, me.id),
	);
	const person = (r) => ({ id: r.id, name: r.name, avatar: r.avatar ?? null });
	const t = now();
	// One relation per person: a friendship outranks a request left from
	// crossing asks, and our own block hides everything else of theirs. A
	// block of theirs on us is invisible: our request to them stays in our
	// outgoing list, as any other would.
	const friendsWith = new Set(rows.filter((r) => r.state === "friends").map((r) => r.id));
	const blockedBy = new Set(rows.filter((r) => r.state === "blocked" && r.a === me.id).map((r) => r.id));
	const seen = new Set();
	return {
		friends: rows
			.filter((r) => r.state === "friends" && !blockedBy.has(r.id) && !seen.has(r.id) && seen.add(r.id))
			.map((r) => {
				const online = !r.appear_offline && !!r.online && t - (r.seen ?? 0) < ONLINE_MS;
				// Away (live.js): still online — an invite still reaches their
				// pages — but no page in use; "away" says it, not the game.
				const away = online && r.online === 2;
				return { ...person(r), online, away, game: online && !away ? (r.game ?? null) : null, muted: !!r.muted };
			}),
		incoming: rows.filter((r) => r.state === "pending" && r.b === me.id && !friendsWith.has(r.id) && !blockedBy.has(r.id)).map(person),
		outgoing: rows.filter((r) => r.state === "pending" && r.a === me.id && !friendsWith.has(r.id) && !blockedBy.has(r.id)).map(person),
		blocked: rows.filter((r) => r.state === "blocked" && r.a === me.id).map(person),
		groupInvites: await listGroupInvites(env, me),
	};
}

/**
 * Ask `who` (an account id or a friend code) — or say yes, if they asked
 * first. Pushes only what is new: a request the first time, a yes once.
 */
export async function addFriend(env, me, who, gate = null) {
	const them = await findAccount(env, who, gate, "id, name");
	if (!them) throw new HttpError(404, "no such player");
	const other = them.id;
	if (other === me.id) throw new HttpError(400, "that is you");
	const rows = await pairRows(env, me.id, other);
	const mine = rows.find((r) => r.a === me.id);
	const theirs = rows.find((r) => r.a === other);
	// Blocked by them: everything goes as for anyone — the request is kept,
	// in our outgoing list — but they never see it and nothing is pushed.
	const silent = theirs?.state === "blocked";
	if (mine?.state === "blocked") throw new HttpError(400, "you blocked them — unblock them first");
	if (mine?.state === "friends" || theirs?.state === "friends") return { state: "friends" };
	if (theirs?.state === "pending") return accept(env, me, them);
	if (mine?.state === "pending") return { state: "pending" };
	if (mine?.state === "declined" && now() - mine.at < DECLINE_COOLDOWN_MS) {
		const days = Math.ceil((DECLINE_COOLDOWN_MS - (now() - mine.at)) / 86_400_000);
		throw new HttpError(429, `they said no for now; you can ask again in ${days} day${days === 1 ? "" : "s"}`);
	}
	const mineOut = await env.DB.prepare("SELECT COUNT(*) AS n FROM friends WHERE a = ? AND state = 'pending'").bind(me.id).first();
	if ((await friendCount(env, me.id)) + mineOut.n >= friendsMax(env)) throw new HttpError(400, `at most ${friendsMax(env)} friends`);
	// Who declined may change their mind: their 'declined' row goes, and this
	// is a new request of their own.
	const stmts = [];
	if (theirs?.state === "declined") stmts.push(env.DB.prepare("DELETE FROM friends WHERE a = ? AND b = ? AND state = 'declined'").bind(other, me.id));
	stmts.push(
		env.DB.prepare(
			`INSERT INTO friends (a, b, state, at) VALUES (?, ?, 'pending', ?)
			 ON CONFLICT (a, b) DO UPDATE SET state = 'pending', at = excluded.at WHERE friends.state = 'declined'`,
		).bind(me.id, other, now()),
	);
	const res = await env.DB.batch(stmts);
	// They asked at the same moment (crossing requests): that is a yes.
	const crossed = await env.DB.prepare("SELECT 1 FROM friends WHERE a = ? AND b = ? AND state = 'pending'").bind(other, me.id).first();
	if (crossed) return accept(env, me, them);
	if (res.at(-1)?.meta?.changes && !silent && (await firstAskToday(env, me.id, other))) {
		await push(env, other, { t: "friend", id: me.id, name: me.name, state: "asked" });
	}
	return { state: "pending" };
}

/**
 * At most one pushed request per pair a day, however often it is withdrawn
 * and asked again (D1 `request_pushes`). True when this one may be pushed.
 */
async function firstAskToday(env, asker, target) {
	const t = now();
	const res = await env.DB.prepare(
		`INSERT INTO request_pushes (asker, target, at) VALUES (?, ?, ?)
		 ON CONFLICT (asker, target) DO UPDATE SET at = excluded.at WHERE request_pushes.at <= ?`,
	)
		.bind(asker, target, t, t - REQUEST_PUSH_MS)
		.run();
	return !!res.meta?.changes;
}

/** `them` asked `me`: the friendship, within both friend caps. */
async function accept(env, me, them) {
	const max = friendsMax(env);
	if ((await friendCount(env, me.id)) >= max) throw new HttpError(400, `at most ${max} friends — remove someone first`);
	if ((await friendCount(env, them.id)) >= max) throw new HttpError(400, `${them.name} has ${max} friends already`);
	const [made] = await env.DB.batch([
		env.DB.prepare("UPDATE friends SET state = 'friends', at = ? WHERE a = ? AND b = ? AND state = 'pending'").bind(now(), them.id, me.id),
		// Our own request, crossing theirs, is answered by this.
		env.DB.prepare(
			"DELETE FROM friends WHERE a = ? AND b = ? AND state = 'pending' AND EXISTS (SELECT 1 FROM friends WHERE a = ? AND b = ? AND state = 'friends')",
		).bind(me.id, them.id, them.id, me.id),
	]);
	if (made?.meta?.changes) {
		await push(env, them.id, { t: "friend", id: me.id, name: me.name, state: "friends" });
		return { state: "friends" };
	}
	// Nothing changed: they withdrew, or a crossing ask got there first. Say
	// what is true now, so the page does not announce a friendship.
	const now2 = await pairRows(env, me.id, them.id);
	if (now2.some((r) => r.state === "friends")) return { state: "friends" };
	return { state: now2.some((r) => r.a === me.id && r.state === "pending") ? "pending" : "none" };
}

/** Unfriend, withdraw — or decline, which is remembered. Never lifts a block. */
export async function removeFriend(env, me, other) {
	await env.DB.batch([
		env.DB.prepare("UPDATE friends SET state = 'declined', at = ? WHERE a = ? AND b = ? AND state = 'pending'").bind(now(), other, me.id),
		env.DB.prepare("DELETE FROM friends WHERE a = ? AND b = ? AND state = 'pending'").bind(me.id, other),
		env.DB.prepare("DELETE FROM friends WHERE state = 'friends' AND ((a = ? AND b = ?) OR (a = ? AND b = ?))").bind(me.id, other, other, me.id),
		...forgetPair(env, me.id, other),
	]);
	return { state: "none" };
}

/** Waiting invites and mutes between two people (unfriended, blocked). */
const forgetPair = (env, x, y) => [
	env.DB.prepare("DELETE FROM invites WHERE (recipient = ? AND sender = ?) OR (recipient = ? AND sender = ?)").bind(x, y, y, x),
	env.DB.prepare("DELETE FROM invite_notices WHERE (recipient = ? AND sender = ?) OR (recipient = ? AND sender = ?)").bind(x, y, y, x),
	env.DB.prepare("DELETE FROM mutes WHERE (account = ? AND muted = ?) OR (account = ? AND muted = ?)").bind(x, y, y, x),
	forgetGroupInvites(env, x, y),
	forgetGroupInvites(env, y, x),
];

export async function block(env, me, who) {
	const them = await findAccount(env, who, null, "id");
	if (!them) throw new HttpError(404, "no such player");
	const other = them.id;
	if (other === me.id) throw new HttpError(400, "that is you");
	await env.DB.batch([
		// Our own rows go (a request of ours, a friendship). Of theirs, only a
		// friendship: a request they are waiting on and a decline's cooldown
		// stay exactly as they were, so nothing they can see tells a block
		// from a request nobody answered (listFriends hides it from us).
		env.DB.prepare("DELETE FROM friends WHERE a = ? AND b = ?").bind(me.id, other),
		env.DB.prepare("DELETE FROM friends WHERE a = ? AND b = ? AND state = 'friends'").bind(other, me.id),
		env.DB.prepare("INSERT INTO friends (a, b, state, at) VALUES (?, ?, 'blocked', ?)").bind(me.id, other, now()),
		...forgetPair(env, me.id, other),
	]);
	return { state: "blocked" };
}

/**
 * Lift a block. A request of theirs that waited through it is left alone:
 * it shows as incoming now, to answer, and nothing changes on their side.
 */
export async function unblock(env, me, who) {
	const other = (await findAccount(env, who, null, "id"))?.id ?? who;
	const lifted = await env.DB.prepare("DELETE FROM friends WHERE a = ? AND b = ? AND state = 'blocked'").bind(me.id, other).run();
	return { state: "none", lifted: !!lifted.meta?.changes };
}

export async function mute(env, me, other, on) {
	if (on) {
		if (!(await areFriends(env, me.id, other))) throw new HttpError(400, "you can only mute a friend");
		await env.DB.batch([
			env.DB.prepare("INSERT OR IGNORE INTO mutes (account, muted, at) VALUES (?, ?, ?)").bind(me.id, other, now()),
			env.DB.prepare("DELETE FROM invites WHERE recipient = ? AND sender = ?").bind(me.id, other),
			forgetGroupInvites(env, me.id, other),
		]);
	} else await env.DB.prepare("DELETE FROM mutes WHERE account = ? AND muted = ?").bind(me.id, other).run();
	return { muted: !!on };
}

/**
 * People from your most recent matches you might add: not you, not a
 * friend, nobody blocked either way, nobody hidden (hide_public).
 * Bounded: the last 50 matches, a dozen people.
 */
export async function recentPlayers(env, me) {
	const players = await all(
		env.DB.prepare(
			`SELECT a.id, a.name, a.avatar, m.game, MAX(m.at) AS at
			 FROM (SELECT p.match FROM match_players p JOIN matches mm ON mm.id = p.match WHERE p.account = ? ORDER BY mm.at DESC LIMIT 50) mine
			 JOIN matches m ON m.id = mine.match
			 JOIN match_players q ON q.match = mine.match AND q.account != ?
			 JOIN accounts a ON a.id = q.account
			 WHERE a.hide_public = 0
			   AND NOT EXISTS (SELECT 1 FROM friends f WHERE f.state = 'friends'
			                   AND ((f.a = ? AND f.b = a.id) OR (f.a = a.id AND f.b = ?)))
			   -- our blocks only: theirs on us must not show
			   AND NOT EXISTS (SELECT 1 FROM friends f WHERE f.state = 'blocked' AND f.a = ? AND f.b = a.id)
			 GROUP BY a.id ORDER BY at DESC LIMIT 12`,
		).bind(me.id, me.id, me.id, me.id, me.id),
	);
	return { players: players.map((p) => ({ id: p.id, name: p.name, avatar: p.avatar ?? null, game: p.game, at: p.at })) };
}

// ------------------------------------------------------------------ invites

/**
 * Invite a friend into the party with this six-digit code: pushed to their
 * open pages, and kept for INVITE_TTL_MS for when they next open the arcade.
 * The answer is the same whether any page of theirs got it — a friend who
 * appears offline must not be given away by a count.
 *
 * With no page of theirs in view (live.js `attentive`: hidden, frozen or
 * none), it also goes to their devices as a notification (Web Push,
 * push.js; opt-in per device) — only when it is news (below). Both
 * deliveries run after the answer (ctx.waitUntil), so neither its words nor
 * its timing say which. `game`: the id of the game the party is on, for the
 * notification's body (its catalog title).
 */
export async function invite(env, me, other, request, { ctx = null } = {}) {
	const { code, game: gameId } = await body(request);
	if (!/^\d{6}$/.test(String(code ?? ""))) throw new HttpError(400, "an invite carries the party's six-digit code");
	if (!(await areFriends(env, me.id, other))) throw new HttpError(403, "you can only invite friends");
	const t = now();
	const since = t - inviteTtl(env);
	const last = await env.DB.prepare("SELECT at FROM invites WHERE recipient = ? AND sender = ?").bind(other, me.id).first();
	if (last && t - last.at < inviteAgain(env)) throw new HttpError(429, "you invited them just now");
	const sent = await env.DB.prepare("SELECT COUNT(*) AS n FROM invites WHERE sender = ? AND at > ?").bind(me.id, since).first();
	if (sent.n >= INVITES_PER_SENDER) throw new HttpError(429, "that is a lot of invites; wait a few minutes");
	// Muted by them: answered the same, and nothing is pushed or kept.
	if (await env.DB.prepare("SELECT 1 FROM mutes WHERE account = ? AND muted = ?").bind(other, me.id).first()) return { invited: true };
	const waiting = await env.DB.prepare("SELECT COUNT(*) AS n FROM invites WHERE recipient = ? AND sender != ? AND at > ?").bind(other, me.id, since).first();
	if (waiting.n >= INVITES_PER_RECIPIENT) throw new HttpError(429, "they have plenty of invites waiting; try again soon");
	await env.DB.batch([
		env.DB.prepare("DELETE FROM invites WHERE recipient = ? AND at <= ?").bind(other, since),
		env.DB.prepare(
			"INSERT INTO invites (recipient, sender, code, at) VALUES (?, ?, ?, ?) ON CONFLICT (recipient, sender) DO UPDATE SET code = excluded.code, at = excluded.at",
		).bind(other, me.id, String(code), t),
	]);
	const msg = { t: "invite", from: { id: me.id, name: me.name }, code: String(code), at: t };
	// The game by its id, shown by its catalog title (games.js TITLES): never
	// text the sender wrote. An id the arcade does not list shows no game.
	const game = typeof gameId === "string" && GAME_ID.test(gameId) && GAMES[gameId] ? (TITLES[gameId] ?? null) : null;
	const loopback = testing(env, request);
	const deliver = async () => {
		const live = await push(env, other, msg);
		if (live.attentive) return; // a page of theirs is in view and showed it
		// A notification only for news (D1 invite_notices: the last one that
		// reached a device): none for this code within the invite's life, and a
		// new code at most once per INVITE_NOTIFY_AGAIN_MS. A repeat still
		// refreshes the waiting invite and reaches open pages.
		const seen = await env.DB.prepare("SELECT code, at FROM invite_notices WHERE recipient = ? AND sender = ?").bind(other, me.id).first();
		const recent = seen && t - seen.at < inviteTtl(env);
		if (recent && (seen.code === String(code) || t - seen.at < notifyAgain(env))) return;
		const sent = await pushInvite(env, other, { ...msg, ...(game ? { game } : {}) }, { ttlMs: inviteTtl(env), loopback });
		if (sent) {
			await env.DB.prepare(
				"INSERT INTO invite_notices (recipient, sender, code, at) VALUES (?, ?, ?, ?) ON CONFLICT (recipient, sender) DO UPDATE SET code = excluded.code, at = excluded.at",
			)
				.bind(other, me.id, String(code), t)
				.run()
				.catch((err) => console.error("invite_notices", err));
		}
	};
	if (ctx?.waitUntil) ctx.waitUntil(deliver());
	else await deliver();
	return { invited: true };
}

/** The invites waiting for you, newest first (and the expired ones gone). */
export async function listInvites(env, me) {
	const since = now() - inviteTtl(env);
	const rows = await all(
		env.DB.prepare(
			`SELECT i.sender, i.code, i.at, a.name FROM invites i JOIN accounts a ON a.id = i.sender
			 WHERE i.recipient = ? AND i.at > ? ORDER BY i.at DESC LIMIT 5`,
		).bind(me.id, since),
	);
	await env.DB.prepare("DELETE FROM invites WHERE recipient = ? AND at <= ?").bind(me.id, since).run();
	return { invites: rows.map((r) => ({ from: { id: r.sender, name: r.name }, code: r.code, at: r.at })), ttl: inviteTtl(env) };
}

export async function dismissInvite(env, me, sender) {
	await env.DB.prepare("DELETE FROM invites WHERE recipient = ? AND sender = ?").bind(me.id, sender).run();
	return { dismissed: true };
}

/**
 * Send `msg` to every open page of `account`: { delivered, attentive } —
 * how many sockets got it, and how many of those are visible pages heard
 * from lately (live.js). Never told to a sender.
 */
export async function push(env, account, msg) {
	if (!env.LIVE) return { delivered: 0, attentive: 0 };
	try {
		const res = await env.LIVE.get(env.LIVE.idFromName(account)).fetch("https://live/push", {
			method: "POST",
			body: JSON.stringify(msg),
		});
		const r = await res.json();
		return { delivered: r.delivered ?? 0, attentive: r.attentive ?? r.delivered ?? 0 };
	} catch (err) {
		console.error("push", err);
		return { delivered: 0, attentive: 0 };
	}
}

// ------------------------------------------------------------------ groups

const cleanName = (raw) =>
	String(raw ?? "")
		.replace(/[\u0000-\u001f\u007f]/g, "")
		.trim();
const groupCount = async (env, account) => (await env.DB.prepare("SELECT COUNT(*) AS n FROM group_members WHERE account = ?").bind(account).first()).n;

export async function listGroups(env, me) {
	return {
		groups: await all(
			env.DB.prepare(
				`SELECT g.id, g.name, g.code, g.owner = ? AS mine, (SELECT COUNT(*) FROM group_members m WHERE m.grp = g.id) AS members
				 FROM group_members gm JOIN groups g ON g.id = gm.grp WHERE gm.account = ? ORDER BY g.name`,
			).bind(me.id, me.id),
		),
	};
}

export async function createGroup(env, me, request) {
	const name = cleanName((await body(request)).name);
	if (!name || name.length > 32) throw new HttpError(400, "a group's name is 1–32 characters");
	if ((await groupCount(env, me.id)) >= groupsMax(env)) throw new HttpError(400, `at most ${groupsMax(env)} groups`);
	const id = randomId(8);
	// A join code people can say: eight letters/digits, no look-alikes.
	const code = newCode();
	await env.DB.batch([
		env.DB.prepare("INSERT INTO groups (id, name, owner, code, created) VALUES (?, ?, ?, ?, ?)").bind(id, name, me.id, code, now()),
		env.DB.prepare("INSERT INTO group_members (grp, account, joined) VALUES (?, ?, ?)").bind(id, me.id, now()),
	]);
	return { id, name, code, mine: 1, members: 1 };
}

export async function joinGroup(env, me, request) {
	const code = String((await body(request)).code ?? "")
		.toUpperCase()
		.replace(/[^A-Z0-9]/g, "");
	const g = await env.DB.prepare("SELECT id, name FROM groups WHERE code = ?").bind(code).first();
	if (!g) throw new HttpError(404, "no group has that code");
	return enterGroup(env, me, g);
}

/** `me` into `g` (by its code, or an invitation): not if removed, within both caps. */
async function enterGroup(env, me, g) {
	if (await env.DB.prepare("SELECT 1 FROM group_members WHERE grp = ? AND account = ?").bind(g.id, me.id).first()) return { id: g.id, name: g.name };
	if (await env.DB.prepare("SELECT 1 FROM group_bans WHERE grp = ? AND account = ?").bind(g.id, me.id).first()) {
		throw new HttpError(403, "the group's owner removed you from it");
	}
	if ((await groupCount(env, me.id)) >= groupsMax(env)) throw new HttpError(400, `at most ${groupsMax(env)} groups — leave one first`);
	const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM group_members WHERE grp = ?").bind(g.id).first();
	if (n.n >= GROUP_MEMBERS_MAX) throw new HttpError(400, "that group is full");
	await env.DB.prepare("INSERT OR IGNORE INTO group_members (grp, account, joined) VALUES (?, ?, ?)").bind(g.id, me.id, now()).run();
	return { id: g.id, name: g.name };
}

export async function getGroup(env, me, id) {
	const g = await env.DB.prepare("SELECT id, name, owner, code, created FROM groups WHERE id = ?").bind(id).first();
	if (!g) throw new HttpError(404, "no such group");
	const members = await all(
		env.DB.prepare("SELECT a.id, a.name, a.avatar, gm.joined FROM group_members gm JOIN accounts a ON a.id = gm.account WHERE gm.grp = ? ORDER BY gm.joined, a.id").bind(id),
	);
	if (!members.some((m) => m.id === me.id)) throw new HttpError(403, "you are not in that group");
	// A group is its members, to find and invite; its leaderboard is a call
	// of its own (groupBoard, 2026-12-10), so this answer stays small.
	const mine = g.owner === me.id;
	const out = { ...g, mine, members };
	if (mine) {
		out.bans = await all(env.DB.prepare("SELECT a.id, a.name, b.at FROM group_bans b JOIN accounts a ON a.id = b.account WHERE b.grp = ? ORDER BY b.at DESC LIMIT 100").bind(id));
	}
	return out;
}

// The group's own leaderboard (Lokesh, 2026-12-10: "the group page should
// show the leaderboard of the games and group players … with a toggle … for
// single player games"). Only the group's members see it, and it ranks
// nobody outside it — the one exception to "No boards" (2026-11-25), which
// Lokesh confirmed; it still holds for everything else (docs/accounts.md
// "The group's leaderboard").
const BOARD_GAMES = 50; // games in either view
const BOARD_RECORD_ROWS = 2000; // (member, game) rows of records read
const GAME_LIST = JSON.stringify(Object.keys(GAMES));

/**
 * GET /api/groups/<id>/board, members only:
 *   { games: [{ game, last, players: [{ id, name, avatar, wins, played }] }],
 *     records: [{ game, players: [{ id, name, avatar, r: { [record]: { b, v } } }] }] }
 * `games`: the matches at least two members were recorded in together (others
 * at the table fine; co-op never — as head-to-head), per game the members in
 * them, most recently played game first. A win is first place in a match with
 * more than one place (a draw is none; a team's win is each of its players').
 * `records`: each member's synced personal records (records.js), the `r` of
 * each game's state — the page ranks them by the manifest's `best`. Being in
 * a group shows members each other's bests here (Lokesh, 2026-12-10), though
 * a profile shows records to friends only.
 * A hidden member (people.js) — their matches and their records — only to
 * themselves and their friends.
 */
export async function groupBoard(env, me, id) {
	const members = await all(
		env.DB.prepare(
			`SELECT a.id, a.name, a.avatar, a.hide_public AS hidden,
			   (a.id = ? OR (EXISTS (SELECT 1 FROM friends f WHERE f.state = 'friends' AND ((f.a = ? AND f.b = a.id) OR (f.b = ? AND f.a = a.id)))
			     AND NOT EXISTS (SELECT 1 FROM friends f WHERE f.state = 'blocked' AND ((f.a = ? AND f.b = a.id) OR (f.b = ? AND f.a = a.id))))) AS close
			 FROM group_members gm JOIN accounts a ON a.id = gm.account WHERE gm.grp = ?`,
		).bind(me.id, me.id, me.id, me.id, me.id, id),
	);
	if (!members.some((m) => m.id === me.id)) {
		if (!(await env.DB.prepare("SELECT 1 FROM groups WHERE id = ?").bind(id).first())) throw new HttpError(404, "no such group");
		throw new HttpError(403, "you are not in that group");
	}
	const who = new Map(members.map((m) => [m.id, m]));
	// One pass over the members' matches (match_players_account), kept where
	// two or more of them played; then those matches' members, per game.
	const rows = await all(
		env.DB.prepare(
			`WITH mem AS (SELECT account FROM group_members WHERE grp = ?),
			 together AS (SELECT p.match FROM match_players p JOIN mem ON mem.account = p.account GROUP BY p.match HAVING COUNT(*) >= 2)
			 SELECT m.game, p.account, COUNT(*) AS played, SUM(p.place = 0 AND json_array_length(m.ranking) > 1) AS wins, MAX(m.at) AS last
			 FROM together t JOIN matches m ON m.id = t.match JOIN match_players p ON p.match = t.match JOIN mem ON mem.account = p.account
			 WHERE m.kind <> 'coop' AND m.game IN (SELECT value FROM json_each(?))
			 GROUP BY m.game, p.account`,
		).bind(id, GAME_LIST),
	);
	const games = new Map();
	for (const r of rows) {
		const m = who.get(r.account);
		if (!m || (m.hidden && !m.close)) continue;
		const g = games.get(r.game) ?? { game: r.game, last: 0, players: [] };
		g.last = Math.max(g.last, r.last);
		g.players.push({ id: m.id, name: m.name, avatar: m.avatar ?? null, wins: r.wins ?? 0, played: r.played });
		games.set(r.game, g);
	}
	const byWins = (x, y) => y.wins - x.wins || x.played - y.played || x.name.localeCompare(y.name);
	const board = [...games.values()].sort((x, y) => y.last - x.last).slice(0, BOARD_GAMES);
	for (const g of board) g.players.sort(byWins);

	// Records: only the `r` of each game's state, cut out by D1 rather than
	// parsed here whole (a row is up to 8 KB, mostly achievements and stats).
	const shown = members.filter((m) => !m.hidden || m.close).map((m) => m.id);
	const recs = await all(
		env.DB.prepare(
			`SELECT account, game, json_extract(data, '$.r') AS r FROM records
			 WHERE account IN (SELECT value FROM json_each(?)) AND game <> '*' AND json_extract(data, '$.r') IS NOT NULL
			 ORDER BY game LIMIT ?`,
		).bind(JSON.stringify(shown), BOARD_RECORD_ROWS),
	);
	const solo = new Map();
	for (const row of recs) {
		let r;
		try {
			r = JSON.parse(row.r);
		} catch {
			continue;
		}
		if (!r || typeof r !== "object" || Array.isArray(r) || !Object.keys(r).length) continue;
		const g = solo.get(row.game) ?? { game: row.game, players: [] };
		g.players.push({ id: row.account, name: who.get(row.account).name, avatar: who.get(row.account).avatar ?? null, r });
		solo.set(row.game, g);
	}
	const records = [...solo.values()].sort((x, y) => y.players.length - x.players.length || x.game.localeCompare(y.game)).slice(0, BOARD_GAMES);
	return { games: board, records };
}

/** The group, if `me` owns it; else 404 or 403. */
async function owned(env, me, id) {
	const g = await env.DB.prepare("SELECT id, name, owner, code FROM groups WHERE id = ?").bind(id).first();
	if (!g) throw new HttpError(404, "no such group");
	if (g.owner !== me.id) throw new HttpError(403, "only the group's owner can do that");
	return g;
}

export async function renameGroup(env, me, id, request) {
	await owned(env, me, id);
	const name = cleanName((await body(request)).name);
	if (!name || name.length > 32) throw new HttpError(400, "a group's name is 1–32 characters");
	await env.DB.prepare("UPDATE groups SET name = ? WHERE id = ?").bind(name, id).run();
	return { id, name };
}

/** A fresh join code for the group (the old one stops working). */
async function newGroupCode(env, id) {
	for (let i = 0; i < 4; i++) {
		const code = newCode();
		try {
			await env.DB.prepare("UPDATE groups SET code = ? WHERE id = ?").bind(code, id).run();
			return code;
		} catch (err) {
			if (!/UNIQUE/i.test(String(err?.message))) throw err;
		}
	}
	throw new HttpError(503, "could not make a new code; try again");
}

export async function rotateGroupCode(env, me, id) {
	await owned(env, me, id);
	return { id, code: await newGroupCode(env, id) };
}

export async function transferGroup(env, me, id, request) {
	await owned(env, me, id);
	const to = String((await body(request)).account ?? "");
	if (to === me.id) return { id, owner: me.id };
	// One statement: the new owner is a member at that instant (not one who
	// left a moment ago), and we still own it.
	const res = await env.DB.prepare(
		"UPDATE groups SET owner = ? WHERE id = ? AND owner = ? AND EXISTS (SELECT 1 FROM group_members WHERE grp = ? AND account = ?)",
	)
		.bind(to, id, me.id, id, to)
		.run();
	if (!res.meta?.changes) throw new HttpError(400, "the new owner must be a member");
	return { id, owner: to };
}

export async function deleteGroup(env, me, id) {
	await owned(env, me, id);
	await env.DB.batch([
		env.DB.prepare("DELETE FROM group_members WHERE grp = ?").bind(id),
		// Its invitations, wherever they wait (keys end in ":<group>").
		env.DB.prepare("DELETE FROM kv WHERE k >= 'gi:' AND k < 'gi;' AND substr(k, -(length(?) + 1)) = ':' || ?").bind(id, id),
		env.DB.prepare("DELETE FROM group_bans WHERE grp = ?").bind(id),
		env.DB.prepare("DELETE FROM groups WHERE id = ?").bind(id),
	]);
	return { deleted: true };
}

/**
 * Someone leaves (anyone, the owner too), or the owner removes them — which
 * keeps them out (group_bans) and rotates the code, since they know it.
 */
export async function removeMember(env, me, id, account) {
	const g = await env.DB.prepare("SELECT owner FROM groups WHERE id = ?").bind(id).first();
	if (!g) throw new HttpError(404, "no such group");
	if (account === me.id) {
		await env.DB.batch(handover(env, me.id, id));
		return { removed: true };
	}
	if (g.owner !== me.id) throw new HttpError(403, "only its owner can remove someone");
	// Only a member is removed (and banned); removing one again is a no-op.
	// Nobody else can be banned ahead of time.
	if (!(await env.DB.prepare("SELECT 1 FROM group_members WHERE grp = ? AND account = ?").bind(id, account).first())) {
		if (await env.DB.prepare("SELECT 1 FROM group_bans WHERE grp = ? AND account = ?").bind(id, account).first()) return { removed: true };
		throw new HttpError(404, "they are not in this group");
	}
	await env.DB.batch([
		env.DB.prepare("DELETE FROM group_members WHERE grp = ? AND account = ?").bind(id, account),
		env.DB.prepare("INSERT OR REPLACE INTO group_bans (grp, account, at) VALUES (?, ?, ?)").bind(id, account, now()),
	]);
	return { removed: true, code: await newGroupCode(env, id) };
}

export async function unban(env, me, id, account) {
	await owned(env, me, id);
	await env.DB.prepare("DELETE FROM group_bans WHERE grp = ? AND account = ?").bind(id, account).run();
	return { unbanned: true };
}

// ------------------------------------------------------- group invitations

// Lokesh, 2026-12-11: "members get INVITE FRIENDS … Invited friends get an
// invitation they can ACCEPT/DECLINE … ACCEPT joins the group (same effect as
// joining with its code, but without needing the code)". Any member invites,
// as any member may share the code (getGroup gives it to every member); only
// friends, as a party invite. Kept in `kv` — no migration — one row per
// recipient and group, `gi:<recipient>:<group>` → { from, at } (a key range
// lists one person's), and `no` once declined. docs/accounts.md "Group
// invitations".
export const GROUP_INVITE_TTL_MS = 7 * 86_400_000;
const GROUP_INVITES_PER_HOUR = 30; // people one sender invites, any groups
const GROUP_INVITES_AT_ONCE = 50;
const groupInviteTtl = (env) => Number(env.GROUP_INVITE_TTL_MS ?? GROUP_INVITE_TTL_MS);
const giKey = (recipient, grp) => `gi:${recipient}:${grp}`;
const giRange = (recipient) => [`gi:${recipient}:`, `gi:${recipient};`];
const parseV = (v) => {
	try {
		return JSON.parse(v);
	} catch {
		return null;
	}
};

/** Invitations from `sender` waiting for `recipient` (unfriended, blocked, muted). */
function forgetGroupInvites(env, recipient, sender) {
	const [lo, hi] = giRange(recipient);
	return env.DB.prepare("DELETE FROM kv WHERE k >= ? AND k < ? AND json_extract(v, '$.from') = ?").bind(lo, hi, sender);
}

/** Every invitation to or from `account`, and its send count (deleting the account, me.js). */
export function forgetAllGroupInvites(env, account) {
	const [lo, hi] = giRange(account);
	return [
		env.DB.prepare("DELETE FROM kv WHERE (k >= ? AND k < ?) OR k = ?").bind(lo, hi, `gis:${account}`),
		env.DB.prepare("DELETE FROM kv WHERE k >= 'gi:' AND k < 'gi;' AND json_extract(v, '$.from') = ?").bind(account),
	];
}

/** Invitations to or from `account`, for its export (me.js). */
export async function exportGroupInvites(env, account) {
	const rows = await all(env.DB.prepare("SELECT k, v FROM kv WHERE k >= 'gi:' AND k < 'gi;'"));
	return rows
		.map((r) => {
			const [, to, grp] = r.k.split(":");
			const v = parseV(r.v) ?? {};
			return { to, grp, from: v.from, at: v.at, ...(v.no ? { declined: v.no } : {}) };
		})
		.filter((x) => x.to === account || x.from === account);
}

/**
 * The invitations waiting for `me`, newest first: [{ group: {id,name}, from:
 * {id,name}, at }] — only while the group is there, its inviter still in it,
 * and `me` neither in it nor removed from it. Expired, declined-and-cooled
 * and orphaned rows go.
 */
export async function listGroupInvites(env, me) {
	const [lo, hi] = giRange(me.id);
	const t = now();
	const since = t - groupInviteTtl(env);
	const rows = await all(
		env.DB.prepare(
			`SELECT g.id, g.name, a.id AS fid, a.name AS fname, json_extract(kv.v, '$.at') AS at
			 FROM kv JOIN groups g ON g.id = substr(kv.k, ?)
			 JOIN accounts a ON a.id = json_extract(kv.v, '$.from')
			 JOIN group_members gm ON gm.grp = g.id AND gm.account = a.id
			 WHERE kv.k >= ? AND kv.k < ? AND json_extract(kv.v, '$.no') IS NULL AND json_extract(kv.v, '$.at') > ?
			   AND NOT EXISTS (SELECT 1 FROM group_members x WHERE x.grp = g.id AND x.account = ?)
			   AND NOT EXISTS (SELECT 1 FROM group_bans b WHERE b.grp = g.id AND b.account = ?)
			 ORDER BY at DESC LIMIT 50`,
		).bind(lo.length + 1, lo, hi, since, me.id, me.id),
	);
	await env.DB.prepare(
		`DELETE FROM kv WHERE k >= ? AND k < ? AND (
		   (json_extract(v, '$.no') IS NULL AND json_extract(v, '$.at') <= ?) OR json_extract(v, '$.no') <= ?
		   OR NOT EXISTS (SELECT 1 FROM groups g WHERE g.id = substr(kv.k, ?)))`,
	)
		.bind(lo, hi, since, t - DECLINE_COOLDOWN_MS, lo.length + 1)
		.run();
	return rows.map((r) => ({ group: { id: r.id, name: r.name }, from: { id: r.fid, name: r.fname }, at: r.at }));
}

/**
 * POST /api/groups/<id>/invites { to: [account ids] }: a member invites
 * friends. Per person: "member" (already in: nothing), "pending" (an
 * invitation to this group waits for them already, from anyone: nothing new,
 * nothing pushed), else "invited" — kept GROUP_INVITE_TTL_MS, pushed to
 * their open pages and, with none in view, to their devices as a
 * notification (push.js pushGroupInvite; after the answer). Quietly
 * "invited" with nothing kept or pushed, as a party invite is: muted by them, removed from the group by its owner, or they
 * declined one to this group within DECLINE_COOLDOWN_MS. Anyone not a friend
 * (a block ends a friendship): 403 for the lot. At most
 * GROUP_INVITES_PER_HOUR new invitations a sender an hour.
 */
export async function inviteToGroup(env, me, id, request, { ctx = null } = {}) {
	const { to } = await body(request);
	if (!Array.isArray(to) || !to.length || to.length > GROUP_INVITES_AT_ONCE || !to.every((x) => typeof x === "string" && x.length <= 64)) {
		throw new HttpError(400, `to: a list of 1–${GROUP_INVITES_AT_ONCE} account ids`);
	}
	const ids = [...new Set(to)].filter((x) => x !== me.id);
	const g = await env.DB.prepare("SELECT id, name FROM groups WHERE id = ?").bind(id).first();
	if (!g) throw new HttpError(404, "no such group");
	if (!(await env.DB.prepare("SELECT 1 FROM group_members WHERE grp = ? AND account = ?").bind(id, me.id).first())) throw new HttpError(403, "you are not in that group");
	const t = requestNow(env, request);
	const people = await all(
		env.DB.prepare(
			`SELECT a.id,
			   EXISTS (SELECT 1 FROM friends f WHERE f.state = 'friends' AND ((f.a = ?1 AND f.b = a.id) OR (f.b = ?1 AND f.a = a.id)))
			     AND NOT EXISTS (SELECT 1 FROM friends f WHERE f.state = 'blocked' AND ((f.a = ?1 AND f.b = a.id) OR (f.b = ?1 AND f.a = a.id))) AS friend,
			   EXISTS (SELECT 1 FROM group_members m WHERE m.grp = ?2 AND m.account = a.id) AS member,
			   EXISTS (SELECT 1 FROM group_bans b WHERE b.grp = ?2 AND b.account = a.id) AS banned,
			   EXISTS (SELECT 1 FROM mutes m WHERE m.account = a.id AND m.muted = ?1) AS muted,
			   (SELECT v FROM kv WHERE kv.k = 'gi:' || a.id || ':' || ?2) AS inv
			 FROM accounts a WHERE a.id IN (SELECT value FROM json_each(?3))`,
		).bind(me.id, id, JSON.stringify(ids)),
	);
	if (people.length !== ids.length || people.some((p) => !p.friend && !p.member)) throw new HttpError(403, "you can only invite friends");
	const results = {};
	const fresh = [];
	for (const p of people) {
		const inv = p.inv ? parseV(p.inv) : null;
		if (p.member) results[p.id] = "member";
		else if (inv && !inv.no && t - inv.at < groupInviteTtl(env)) results[p.id] = "pending";
		else {
			results[p.id] = "invited";
			const quiet = p.muted || p.banned || (inv?.no && t - inv.no < DECLINE_COOLDOWN_MS);
			fresh.push({ id: p.id, quiet });
		}
	}
	if (fresh.length) {
		const sentKey = `gis:${me.id}`;
		const sent = (parseV((await env.DB.prepare("SELECT v FROM kv WHERE k = ?").bind(sentKey).first())?.v) ?? []).filter((x) => typeof x === "number" && t - x < 3_600_000);
		if (sent.length + fresh.length > GROUP_INVITES_PER_HOUR) {
			throw new HttpError(429, `at most ${GROUP_INVITES_PER_HOUR} group invitations an hour; ${Math.max(0, GROUP_INVITES_PER_HOUR - sent.length)} left now`);
		}
		const keep = fresh.filter((x) => !x.quiet);
		await env.DB.batch([
			env.DB.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)").bind(sentKey, JSON.stringify([...sent, ...fresh.map(() => t)])),
			...keep.map((x) => env.DB.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)").bind(giKey(x.id, id), JSON.stringify({ from: me.id, at: t }))),
		]);
		const msg = { t: "group", group: { id: g.id, name: g.name }, from: { id: me.id, name: me.name }, at: t };
		const loopback = testing(env, request);
		// As a party invite: to their open pages, and as a notification to the
		// devices of those with no page in view (Lokesh, 2026-12-11: "push group
		// invitations to closed phones too"). After the answer, so it is the
		// same whichever got it. A new invitation is news by itself: "pending"
		// and the quiet ones never reach here.
		const deliver = async () => {
			const live = await Promise.all(keep.map((x) => push(env, x.id, msg)));
			const away = keep.filter((x, i) => !live[i].attentive).map((x) => x.id);
			await pushGroupInvite(env, away, msg, { ttlMs: groupInviteTtl(env), loopback });
		};
		if (ctx?.waitUntil) ctx.waitUntil(deliver());
		else await deliver();
	}
	return { results };
}

/** The invitation to `id` waiting for `me`, or an HttpError saying why there is none. */
async function invitation(env, me, id) {
	const row = await env.DB.prepare("SELECT v FROM kv WHERE k = ?").bind(giKey(me.id, id)).first();
	const inv = row ? parseV(row.v) : null;
	if (!inv || inv.no) throw new HttpError(404, "no invitation to that group — it may have expired");
	if (now() - inv.at >= groupInviteTtl(env)) throw new HttpError(410, "that invitation has expired — ask for a new one");
	return inv;
}

/** ACCEPT: into the group, as its code would let them (not if removed; both caps). */
export async function acceptGroupInvite(env, me, id) {
	const g = await env.DB.prepare("SELECT id, name FROM groups WHERE id = ?").bind(id).first();
	if (!g) {
		await env.DB.prepare("DELETE FROM kv WHERE k = ?").bind(giKey(me.id, id)).run();
		throw new HttpError(404, "that group is gone");
	}
	if (await env.DB.prepare("SELECT 1 FROM group_members WHERE grp = ? AND account = ?").bind(id, me.id).first()) {
		await env.DB.prepare("DELETE FROM kv WHERE k = ?").bind(giKey(me.id, id)).run();
		return { id: g.id, name: g.name };
	}
	const inv = await invitation(env, me, id);
	// Whoever invited must still be in it: one removed by the owner takes
	// their invitations along.
	if (!(await env.DB.prepare("SELECT 1 FROM group_members WHERE grp = ? AND account = ?").bind(id, inv.from).first())) {
		await env.DB.prepare("DELETE FROM kv WHERE k = ?").bind(giKey(me.id, id)).run();
		throw new HttpError(410, "whoever invited you has left that group — ask for a new invitation");
	}
	const out = await enterGroup(env, me, g);
	await env.DB.prepare("DELETE FROM kv WHERE k = ?").bind(giKey(me.id, id)).run();
	return out;
}

/** DECLINE: remembered, so nobody can invite them to it again for DECLINE_COOLDOWN_MS. */
export async function declineGroupInvite(env, me, id) {
	const inv = await invitation(env, me, id).catch(() => null);
	if (inv) await env.DB.prepare("UPDATE kv SET v = ? WHERE k = ?").bind(JSON.stringify({ ...inv, no: now() }), giKey(me.id, id)).run();
	return { declined: true };
}

/**
 * `account` leaves `grp` — or every group, with no `grp` (deleting the
 * account, worker/api/me.js): a group it owns passes to its longest-standing
 * other member, and one with nobody left is deleted. Statements for one
 * batch, so ownership moves before the membership goes.
 */
export function handover(env, account, grp = null) {
	const only = grp ? " AND id = ?" : "";
	const args = grp ? [grp] : [];
	return [
		env.DB.prepare(
			`UPDATE groups SET owner = (SELECT gm.account FROM group_members gm WHERE gm.grp = groups.id AND gm.account != ? ORDER BY gm.joined, gm.account LIMIT 1)
			 WHERE owner = ?${only} AND EXISTS (SELECT 1 FROM group_members gm WHERE gm.grp = groups.id AND gm.account != ?)`,
		).bind(account, account, ...args, account),
		env.DB.prepare(`DELETE FROM group_members WHERE account = ?${grp ? " AND grp = ?" : ""}`).bind(account, ...args),
		// Still ours: nobody else was in it.
		env.DB.prepare(`DELETE FROM group_bans WHERE grp IN (SELECT id FROM groups WHERE owner = ?${only})`).bind(account, ...args),
		env.DB.prepare(`DELETE FROM groups WHERE owner = ?${only}`).bind(account, ...args),
	];
}
