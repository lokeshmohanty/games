// worker/api/push.js — party invites and group invitations as
// notifications, when the arcade is closed (Web Push; Lokesh, 2026-11-15,
// 2026-11-18, and for group invitations 2026-12-11). Opt-in per device,
// invites only: no friend requests, no reminders, nothing else.
//
//   GET    /api/push   { key }: the VAPID public key a page subscribes with,
//                      or null while the server has none (nothing is offered)
//   POST   /api/push   { endpoint, keys: { p256dh, auth } } → { on: true }:
//                      this device gets this account's invites. The same
//                      endpoint again just refreshes it (or moves it to the
//                      account now signed in there). At most PUSH_DEVICES_MAX
//                      devices: past that, the one least recently refreshed goes
//   DELETE /api/push   { endpoint } → { on: false }: not this device any more
//                      (no sign-in needed: the endpoint is the device's secret)
//
// Endpoints are stored and compared in one spelling (canonicalEndpoint), and
// with a fingerprint of the VAPID key they were made with: only rows of the
// current key are sent to; others are deleted.
//
// When: an invite (social.js invite) that is news (no invite of the sender's
// waiting, or a new party code, at most every 2 minutes) and that no page of
// the friend's has in view (live.js: hidden, frozen or none) is sent to each
// of their devices, after the
// sender has been answered (ctx.waitUntil), so the answer is the same
// `{ invited: true }` whether anything was pushed (D16). Mutes, blocks and
// every invite limit apply before this is reached. A group invitation
// (social.js inviteToGroup) that is kept — not "pending", "member" or a quiet
// one — goes the same way to each invited friend with no page in view
// (pushGroupInvite). A 404 or 410 from the push
// service deletes the device's row; so does an endpoint no longer allowed.
//
// Streak reminders (2026-12-31, migration 0011; docs/accounts.md "Streak
// reminders"): PUT /api/push/reminder { endpoint, on, tz, day, streak } sets
// the device's time zone and the day it last played; the hourly cron
// (sendStreakReminders) sends one notification a local day, in the evening,
// to a device whose streak is alive and that has not played today.
//
// Daily-ready notifications (2026-12-31, migration 0012; docs/accounts.md
// "Daily-ready notifications"): PUT /api/push/daily { endpoint, tz, games,
// played } sets which daily games this device asked to hear about and the
// time zone it lives in; the hourly cron (sendDailyReady) sends one
// notification, at local 09:00-11:59, "Today's <game> is ready" (several games in
// one), for games not played yet that day.
//
// Table push_subs (0006). The export lists a player's devices by push
// service and dates, not their endpoints or keys (me.js exportMe).

import { GAMES as DAILY_GAMES, gameOf } from "./boards.js";
import { HttpError, body, now, testing } from "./http.js";
import { canonicalEndpoint, importReceiverKey, pushEndpointOk, sendPush, vapidFingerprint, vapidReady } from "./webpush.js";

// Five: each device costs ~0.6–0.7 ms of CPU per invite (encryption), on top
// of ~4 ms for a cold isolate's first push (scripts/push-cpu.mjs), inside 10 ms.
export const PUSH_DEVICES_MAX = 5;
const devicesMax = (env) => Number(env.PUSH_DEVICES_MAX ?? PUSH_DEVICES_MAX);
const B64URL = /^[A-Za-z0-9_-]+$/;

export function pushKey(env) {
	return { key: vapidReady(env) ? env.VAPID_PUBLIC_KEY.trim() : null };
}

export async function subscribe(env, me, request) {
	if (!vapidReady(env)) throw new HttpError(503, "invites by notification are not set up on this server");
	const b = await body(request);
	const endpoint = canonicalEndpoint(b.endpoint);
	// Unpadded base64url, as PushSubscription.toJSON() gives it (a stray '=' forgiven).
	const p256dh = typeof b.keys?.p256dh === "string" ? b.keys.p256dh.replace(/=+$/, "") : null;
	const auth = typeof b.keys?.auth === "string" ? b.keys.auth.replace(/=+$/, "") : null;
	if (!pushEndpointOk(endpoint, { loopback: testing(env, request) })) throw new HttpError(400, "that push service is not one the arcade sends to");
	if (!p256dh || !B64URL.test(p256dh) || p256dh.length !== 87) throw new HttpError(400, "keys.p256dh is a P-256 public key (base64url)");
	if (!auth || !B64URL.test(auth) || auth.length !== 22) throw new HttpError(400, "keys.auth is 16 bytes (base64url)");
	try {
		await importReceiverKey(p256dh);
	} catch {
		throw new HttpError(400, "keys.p256dh is not a P-256 public key");
	}
	const t = now();
	const fp = await vapidFingerprint(env);
	await env.DB.batch([
		env.DB.prepare(
			`INSERT INTO push_subs (endpoint, account, p256dh, auth, vapid, created, at) VALUES (?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT (endpoint) DO UPDATE SET
			   created = CASE WHEN push_subs.account = excluded.account THEN push_subs.created ELSE excluded.created END,
			   account = excluded.account, p256dh = excluded.p256dh, auth = excluded.auth, vapid = excluded.vapid, at = excluded.at,
			   -- A reminder is the account's own choice: another account signing in on this browser starts with none.
			   remind_tz = CASE WHEN push_subs.account = excluded.account THEN push_subs.remind_tz END,
			   remind_day = CASE WHEN push_subs.account = excluded.account THEN push_subs.remind_day END,
			   remind_streak = CASE WHEN push_subs.account = excluded.account THEN push_subs.remind_streak END,
			   remind_freezes = CASE WHEN push_subs.account = excluded.account THEN push_subs.remind_freezes END,
			   remind_sent = CASE WHEN push_subs.account = excluded.account THEN push_subs.remind_sent END,
			   -- So is "tell me when a daily is ready".
			   ping_tz = CASE WHEN push_subs.account = excluded.account THEN push_subs.ping_tz END,
			   ping_games = CASE WHEN push_subs.account = excluded.account THEN push_subs.ping_games END,
			   ping_played = CASE WHEN push_subs.account = excluded.account THEN push_subs.ping_played END,
			   ping_sent = CASE WHEN push_subs.account = excluded.account THEN push_subs.ping_sent END,
			   ping_at = CASE WHEN push_subs.account = excluded.account THEN push_subs.ping_at END,
			   ping_try = CASE WHEN push_subs.account = excluded.account THEN push_subs.ping_try END`,
		).bind(endpoint, me.id, p256dh, auth, fp, t, t),
		// Devices made with an older key cannot be sent to any more.
		env.DB.prepare("DELETE FROM push_subs WHERE account = ? AND vapid != ?").bind(me.id, fp),
		// The cap: the devices refreshed longest ago go (a page refreshes its
		// row once a day, lib/push.js), so a device in use keeps its place.
		env.DB.prepare(
			`DELETE FROM push_subs WHERE account = ? AND endpoint NOT IN
			   (SELECT endpoint FROM push_subs WHERE account = ? ORDER BY at DESC, endpoint LIMIT ?)`,
		).bind(me.id, me.id, devicesMax(env)),
	]);
	return { on: true };
}

/**
 * Forget a device by its endpoint — with or without a sign-in. The endpoint
 * is the device's own secret (the browser hands it only to this site's page),
 * so holding it is the proof: a page whose session expired still stops its
 * device getting that account's invites (review, 2026-11-21). The worst a
 * stolen endpoint does here is turn one device's notifications off.
 */
export async function unsubscribe(env, request) {
	const endpoint = canonicalEndpoint((await body(request)).endpoint);
	if (!endpoint) throw new HttpError(400, "which endpoint?");
	await env.DB.prepare("DELETE FROM push_subs WHERE endpoint = ?").bind(endpoint).run();
	return { on: false };
}

/** A Topic header (≤ 32 base64url characters): a newer message with the same topic replaces one not yet delivered. */
const topicOf = (prefix, id) => `${prefix}${String(id).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32 - prefix.length)}`;

/**
 * The devices of `account` that can be sent to, newest first (at most
 * PUSH_DEVICES_MAX). Rows made with an older VAPID key go now: the push
 * service would refuse them (403, not 410); their pages subscribe again on
 * their next visit.
 */
async function devicesOf(env, account, fp) {
	const rows = (await env.DB.prepare("SELECT endpoint, p256dh, auth, vapid FROM push_subs WHERE account = ? ORDER BY at DESC").bind(account).all()).results ?? [];
	if (rows.some((s) => s.vapid !== fp)) await env.DB.prepare("DELETE FROM push_subs WHERE account = ? AND vapid != ?").bind(account, fp).run();
	return rows.filter((s) => s.vapid === fp).slice(0, devicesMax(env));
}

/** `text` to each of `subs` (devices of `account`): how many a push service accepted. */
async function sendAll(env, account, subs, text, opts) {
	let sent = 0;
	await Promise.all(
		subs.map(async (s) => {
			try {
				const r = await sendPush(env, s, text, opts);
				if (r.gone) await env.DB.prepare("DELETE FROM push_subs WHERE endpoint = ? AND account = ?").bind(s.endpoint, account).run();
				else if (r.status >= 200 && r.status < 300) sent++;
				else console.error("push", r.status, new URL(s.endpoint).host);
			} catch (err) {
				console.error("push", err);
			}
		}),
	);
	return sent;
}

/**
 * The invite `msg` to every device of `account`. Never throws: it runs after
 * the answer has gone (ctx.waitUntil), and a failure is only logged.
 */
export async function pushInvite(env, account, msg, { ttlMs, loopback = false } = {}) {
	if (!vapidReady(env)) return 0;
	try {
		const subs = await devicesOf(env, account, await vapidFingerprint(env));
		if (!subs.length) return 0;
		return await sendAll(env, account, subs, JSON.stringify(msg), { ttl: ttlMs / 1000, topic: topicOf("inv", msg.from?.id), loopback });
	} catch (err) {
		console.error("push", err);
		return 0;
	}
}

/**
 * A group invitation `msg` (social.js inviteToGroup) to the devices of each
 * of `accounts` — at most PUSH_DEVICES_MAX devices in all, one call being one
 * Worker invocation's CPU (above): each person's newest device first, then
 * their second, and so on. Someone past that still has the invitation in the
 * arcade (the profile, ☰). Topic per group, so it never replaces a party
 * invite; urgency normal, as an invitation is not a party about to start.
 * Never throws.
 */
export async function pushGroupInvite(env, accounts, msg, { ttlMs, loopback = false } = {}) {
	if (!vapidReady(env) || !accounts.length) return 0;
	try {
		const fp = await vapidFingerprint(env);
		const lists = await Promise.all(accounts.map((a) => devicesOf(env, a, fp)));
		const picked = accounts.map(() => []);
		for (let round = 0, left = devicesMax(env); left > 0; round++) {
			let any = false;
			lists.forEach((subs, i) => {
				if (left > 0 && subs[round]) {
					picked[i].push(subs[round]);
					left--;
					any = true;
				}
			});
			if (!any) break;
		}
		const text = JSON.stringify(msg);
		const opts = { ttl: ttlMs / 1000, topic: topicOf("gi", msg.group?.id), urgency: "normal", loopback };
		const sent = await Promise.all(accounts.map((a, i) => (picked[i].length ? sendAll(env, a, picked[i], text, opts) : 0)));
		return sent.reduce((x, y) => x + y, 0);
	} catch (err) {
		console.error("push", err);
		return 0;
	}
}

// ------------------------------------------------------- streak reminders

export const REMIND_FROM_HOUR = 18; // local evening: 18:00 …
export const REMIND_TO_HOUR = 21; // … to 21:59
export const REMIND_BATCH = 4; // sent at once
// Budget of one cron invocation (scheduledSnapshot does the sweep, the error
// sweep, both sends below and the snapshot in it): the Free plan allows 50
// subrequests AND 50 D1 queries an invocation (a db.batch() counts as ONE
// query, a push fetch as one subrequest). So the sends here cost a constant
// number of queries (a SELECT, at most one more, ONE batch of writes) plus one
// push each: REMIND_PER_RUN + DAILY_PER_RUN pushes and ~6 queries, ~40 in all,
// leaving room for the rest. A Paid plan (1000) can raise both (env vars).
export const REMIND_PER_RUN = 12; // sends in one cron run (and a Worker invocation's CPU, above)

/** { day, hour } of `ms` on the wall clock of IANA zone `tz` (day: days since 1970-01-01 of that local date, as lib/stats.js dayOf), or null for a zone this runtime does not know. */
export function localParts(tz, ms) {
	try {
		const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", hourCycle: "h23" });
		const p = Object.fromEntries(f.formatToParts(ms).map((x) => [x.type, Number(x.value)]));
		return { day: Math.floor(Date.UTC(p.year, p.month - 1, p.day) / 86_400_000), hour: p.hour % 24 };
	} catch {
		return null;
	}
}

/** Is a reminder due for this device row at `ms`? Pure. */
export function reminderDue(row, ms) {
	if (!row.remind_tz || !(row.remind_streak >= 1)) return false;
	const t = localParts(row.remind_tz, ms);
	if (!t || t.hour < REMIND_FROM_HOUR || t.hour > REMIND_TO_HOUR) return false;
	// Alive (played yesterday), or held by a freeze (played the day before: today
	// is the last chance), not played today, not already sent today.
	const alive = row.remind_day === t.day - 1 || (row.remind_day === t.day - 2 && row.remind_freezes > 0);
	return alive && row.remind_sent !== t.day;
}

/**
 * Set (or clear) this device's reminder. Clearing is keyed by the endpoint
 * alone, with no sign-in, as `unsubscribe` is: the endpoint is the device's own
 * secret, and "off" must work for a page whose session has ended. Setting
 * needs the account that owns the row (`getMe` throws 401 otherwise).
 */
export async function setReminder(env, getMe, request) {
	const b = await body(request);
	const endpoint = canonicalEndpoint(b.endpoint);
	if (!endpoint) throw new HttpError(400, "which endpoint?");
	if (b.on !== true) {
		await env.DB.prepare("UPDATE push_subs SET remind_tz = NULL, remind_day = NULL, remind_streak = NULL, remind_freezes = NULL, remind_sent = NULL WHERE endpoint = ?").bind(endpoint).run();
		return { on: false };
	}
	const me = await getMe();
	const tz = typeof b.tz === "string" && b.tz.length <= 64 ? b.tz : "";
	if (!tz || !localParts(tz, now())) throw new HttpError(400, "tz is an IANA time zone, e.g. Europe/London");
	const day = Number.isInteger(b.day) && b.day >= 0 && b.day < 1_000_000 ? b.day : 0;
	const streak = Number.isInteger(b.streak) && b.streak >= 0 && b.streak <= 100_000 ? b.streak : 0;
	const freezes = Number.isInteger(b.freezes) && b.freezes >= 0 && b.freezes <= 2 ? b.freezes : 0;
	const r = await env.DB.prepare(
		// A new day played clears "sent", so tomorrow's reminder is not blocked.
		`UPDATE push_subs SET remind_tz = ?, remind_day = ?, remind_streak = ?, remind_freezes = ?,
		   remind_sent = CASE WHEN remind_day IS NOT ? THEN NULL ELSE remind_sent END
		 WHERE endpoint = ? AND account = ?`,
	)
		.bind(tz, day, streak, freezes, day, endpoint, me.id)
		.run();
	if (!r.meta?.changes) throw new HttpError(404, "this device is not subscribed to notifications");
	return { on: true };
}

/** The cron's job: remind each due device once. Never throws. */
export async function sendStreakReminders(env, ms = now(), { loopback = env.AUTH_TEST === "1" } = {}) {
	if (!env.DB || !vapidReady(env)) return 0;
	try {
		const fp = await vapidFingerprint(env);
		// Least recently reminded first (never reminded: first), so a cap cannot always pass over the same devices.
		const rows = (
			await env.DB.prepare(
				"SELECT endpoint, account, p256dh, auth, vapid, remind_tz, remind_day, remind_streak, remind_freezes, remind_sent FROM push_subs WHERE remind_tz IS NOT NULL AND remind_streak >= 1 AND vapid = ? ORDER BY remind_sent, endpoint",
			).bind(fp).all()
		).results ?? [];
		const cap = Number(env.REMIND_PER_RUN ?? REMIND_PER_RUN);
		const due = rows.filter((row) => reminderDue(row, ms)).slice(0, cap);
		let sent = 0;
		const marks = []; // the rows a push service accepted: marked in ONE batch after
		// Small parallel batches, each row on its own: one failing or slow device never costs the others theirs.
		for (let i = 0; i < due.length; i += REMIND_BATCH) {
			const results = await Promise.all(
				due.slice(i, i + REMIND_BATCH).map(async (row) => {
					try {
						const day = localParts(row.remind_tz, ms).day;
						const msg = JSON.stringify({ t: "streak", streak: row.remind_streak });
						// Until the local day ends: a reminder that arrives after midnight is no use.
						const n = await sendAll(env, row.account, [row], msg, { ttl: 6 * 3600, topic: "streak", urgency: "low", loopback });
						// Marked once a push service has the message.
						if (n) marks.push(env.DB.prepare("UPDATE push_subs SET remind_sent = ? WHERE endpoint = ?").bind(day, row.endpoint));
						return n;
					} catch (err) {
						console.error("streak reminder", err);
						return 0;
					}
				}),
			);
			sent += results.reduce((a, b) => a + b, 0);
		}
		if (marks.length) await env.DB.batch(marks);
		return sent;
	} catch (err) {
		console.error("streak reminders", err);
		return 0;
	}
}

// ------------------------------------------------- daily-ready notifications

export const DAILY_FROM_HOUR = 9; // local 09:00 …
export const DAILY_TO_HOUR = 11; // … 11:59: a crowd over the cap at 09:xx is served by the next runs, still once a local day
export const DAILY_PER_RUN = 20; // sends in one cron run (the budget above); the three-hour window gives ~60 devices a zone a day
const DAILY_GAP_MS = 20 * 3_600_000; // never twice within 20 h, whatever the zone says (travel)
/** The daily games' names in the notification (the catalog's titles). */
export const DAILY_TITLES = { sudoku: "Sudoku", "five-letters": "Five Letters", "pixel-logic": "Pixel Logic", "tile-trail": "Tile Trail", defuse: "Defuse" };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isoOf = (day) => new Date(day * 86_400_000).toISOString().slice(0, 10);
const parseJson = (text, fallback) => {
	try {
		return JSON.parse(text) ?? fallback;
	} catch {
		return fallback;
	}
};

/**
 * The daily games to say are ready for this device row at `ms`: [] unless it
 * is 09:00–11:59 local and none was sent today (nor within 20 h). Opted-in games that are played
 * today already are left out — `played` is what the server knows (solo_daily
 * rows of the account for that local date); the row's own `ping_played` (what
 * the page told) adds to it. Pure.
 */
export function dailyDue(row, ms, played = []) {
	if (!row.ping_tz) return [];
	const t = localParts(row.ping_tz, ms);
	if (!t || t.hour < DAILY_FROM_HOUR || t.hour > DAILY_TO_HOUR || row.ping_sent === t.day) return [];
	if (row.ping_at != null && ms - row.ping_at < DAILY_GAP_MS) return [];
	const games = parseJson(row.ping_games, []);
	if (!Array.isArray(games)) return [];
	const today = isoOf(t.day);
	const told = parseJson(row.ping_played, {});
	const done = new Set(played);
	for (const [g, d] of Object.entries(told && typeof told === "object" ? told : {})) if (d === today) done.add(g);
	return games.filter((g) => typeof g === "string" && g in DAILY_GAMES && !done.has(g));
}

/**
 * Set (or clear) this device's daily-ready choices: `games` is { [id]: bool }
 * (the ones true are wanted). Nothing wanted is OFF, keyed by the endpoint
 * alone with no sign-in, as setReminder's off: the endpoint is the device's
 * own secret and an off must work for a page whose session has ended.
 * Wanting needs the account that owns the row.
 */
export async function setDaily(env, getMe, request) {
	const b = await body(request);
	const endpoint = canonicalEndpoint(b.endpoint);
	if (!endpoint) throw new HttpError(400, "which endpoint?");
	const asked = b.games && typeof b.games === "object" && !Array.isArray(b.games) ? b.games : {};
	// Bare or the registry's `lokeshmohanty/<id>`: kept bare.
	const wantedIds = Object.keys(asked).filter((g) => asked[g] === true);
	const wanted = [...new Set(wantedIds.map((g) => gameOf(g)))];
	if (wanted.includes(null)) throw new HttpError(400, "games are daily games: " + Object.keys(DAILY_GAMES).join(", "));
	if (!wanted.length) {
		await env.DB.prepare("UPDATE push_subs SET ping_tz = NULL, ping_games = NULL, ping_played = NULL, ping_sent = NULL, ping_at = NULL, ping_try = NULL WHERE endpoint = ?").bind(endpoint).run();
		return { games: [] };
	}
	const me = await getMe();
	const tz = typeof b.tz === "string" && b.tz.length <= 64 ? b.tz : "";
	if (!tz || !localParts(tz, now())) throw new HttpError(400, "tz is an IANA time zone, e.g. Europe/London");
	const played = {};
	for (const [g, d] of Object.entries(b.played && typeof b.played === "object" && !Array.isArray(b.played) ? b.played : {})) {
		const id = gameOf(g);
		if (id && typeof d === "string" && DATE.test(d)) played[id] = d;
	}
	const r = await env.DB.prepare("UPDATE push_subs SET ping_tz = ?, ping_games = ?, ping_played = ? WHERE endpoint = ? AND account = ?")
		.bind(tz, JSON.stringify(wanted.sort()), JSON.stringify(played), endpoint, me.id)
		.run();
	if (!r.meta?.changes) throw new HttpError(404, "this device is not subscribed to notifications");
	return { games: wanted };
}

/** The payload: the games as the catalog ids them (`lokeshmohanty/<id>`, what ?game= opens), with their titles. */
const dailyMessage = (games) => ({ t: "daily", games: games.map((g) => `lokeshmohanty/${g}`), titles: games.map((g) => DAILY_TITLES[g] ?? g) });

/** The cron's job: tell each due device, once a local day, which dailies are ready. Never throws. */
export async function sendDailyReady(env, ms = now(), { loopback = env.AUTH_TEST === "1" } = {}) {
	if (!env.DB || !vapidReady(env)) return 0;
	try {
		const fp = await vapidFingerprint(env);
		const rows = (
			await env.DB.prepare(
				"SELECT endpoint, account, p256dh, auth, vapid, ping_tz, ping_games, ping_played, ping_sent, ping_at, ping_try FROM push_subs WHERE ping_tz IS NOT NULL AND ping_games IS NOT NULL AND vapid = ? ORDER BY ping_try, endpoint",
			).bind(fp).all()
		).results ?? [];
		const cap = Number(env.DAILY_PER_RUN ?? DAILY_PER_RUN);
		// What these accounts played, in ONE query: every account asking for a daily, over the UTC days a local
		// date can be (yesterday to tomorrow). Not a query a row.
		const day0 = Math.floor(ms / 86_400_000);
		const played = new Map(); // `${account}|${day}` -> [game]
		if (rows.length) {
			const found = (
				await env.DB.prepare("SELECT DISTINCT account, game, day FROM solo_daily WHERE day >= ? AND day <= ? AND account IN (SELECT account FROM push_subs WHERE ping_tz IS NOT NULL AND ping_games IS NOT NULL)")
					.bind(isoOf(day0 - 1), isoOf(day0 + 1))
					.all()
			).results ?? [];
			for (const r of found) played.set(`${r.account}|${r.day}`, [...(played.get(`${r.account}|${r.day}`) ?? []), r.game]);
		}
		const due = [];
		for (const row of rows) {
			const t = localParts(row.ping_tz, ms);
			if (!t || t.hour < DAILY_FROM_HOUR || t.hour > DAILY_TO_HOUR || row.ping_sent === t.day) continue;
			if (row.ping_at != null && ms - row.ping_at < DAILY_GAP_MS) continue;
			const games = dailyDue(row, ms, played.get(`${row.account}|${isoOf(t.day)}`) ?? []);
			if (games.length) due.push({ row, games, day: t.day });
			if (due.length >= cap) break;
		}
		let sent = 0;
		const marks = []; // every try, in ONE batch after
		for (let i = 0; i < due.length; i += REMIND_BATCH) {
			const results = await Promise.all(
				due.slice(i, i + REMIND_BATCH).map(async ({ row, games, day }) => {
					try {
						// Until the local day is half over: a morning message at supper is no use.
						const n = await sendAll(env, row.account, [row], JSON.stringify(dailyMessage(games)), { ttl: 6 * 3600, topic: "daily", urgency: "low", loopback });
						// Tried, sent or not: a device that fails goes behind the others next run, and never holds a slot for good.
						marks.push(
							env.DB.prepare("UPDATE push_subs SET ping_try = ?, ping_sent = CASE WHEN ? THEN ? ELSE ping_sent END, ping_at = CASE WHEN ? THEN ? ELSE ping_at END WHERE endpoint = ?").bind(ms, n > 0 ? 1 : 0, day, n > 0 ? 1 : 0, ms, row.endpoint),
						);
						return n;
					} catch (err) {
						console.error("daily ready", err);
						return 0;
					}
				}),
			);
			sent += results.reduce((a, b) => a + b, 0);
		}
		if (marks.length) await env.DB.batch(marks);
		return sent;
	} catch (err) {
		console.error("daily ready", err);
		return 0;
	}
}
