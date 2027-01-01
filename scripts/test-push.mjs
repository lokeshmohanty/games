// scripts/test-push.mjs — party invites and group invitations as
// notifications (Web Push), end to end: the API under `wrangler dev` with a local D1, sending to a fake push
// service (scripts/push-fake.mjs) that decrypts every message as the browser
// would and checks its VAPID signature; then the page in Chromium at 390x844
// and 354x696 — the offer card, the profile's switch, the service worker's
// notification and its tap.
//
// What a browser cannot do here: Chromium without Google's keys cannot
// subscribe to FCM, so the page's PushManager is stubbed to hand out a
// subscription on the fake service (keys only the test holds); the message
// the Worker sends there is decrypted and then handed to the real service
// worker with CDP ServiceWorker.deliverPushMessage. A real notification
// click cannot be made from CDP, so the tap is a NotificationEvent
// dispatched in the worker with the real notification (clients.openWindow
// recorded, since it needs a real click).
//
// Needs wrangler (scripts/wrangler.mjs); skips with a message without it.

import { existsSync } from "node:fs";
import { webcrypto as crypto } from "node:crypto";
import { pushEndpointOk, vapidFingerprint } from "../worker/api/webpush.js";
import { PUSH_DEVICES_MAX, dailyDue, localParts, reminderDue, sendDailyReady, sendStreakReminders } from "../worker/api/push.js";
import { decrypt, makeVapidKeys, startFakePush, unb64url, b64url } from "./push-fake.mjs";
import { loadPlaywright } from "./playwright.mjs";
import { phoneFloors, serve } from "./serve.mjs";
import { startWrangler } from "./wrangler.mjs";

let failures = 0;
const check = (label, ok, detail = "") => {
	console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${!ok && detail !== "" ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
	if (!ok) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TIMEOUT = 30_000;

// ------------------------------------------------------------ no server

console.log("\npush: the fake push service against RFC 8291's own example (Appendix A)");
{
	const uaPub = unb64url("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4");
	const jwk = { kty: "EC", crv: "P-256", d: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94", x: b64url(uaPub.slice(1, 33)), y: b64url(uaPub.slice(33)) };
	const privateKey = await crypto.subtle.importKey("jwk", jwk, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
	const body = unb64url(
		"DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
	);
	const got = await decrypt(body, { privateKey, pub: uaPub, auth: unb64url("BTBZMqHH6r4Tts7J_aSIgg") }).catch((e) => ({ text: e.message }));
	check("the receiver side decrypts the RFC's message (so it checks the Worker, not itself)", got.text === "When I grow up, I want to be a watermelon", got.text);
}

console.log("\npush: which endpoints the Worker will fetch (webpush.js pushEndpointOk)");
{
	const ok = [
		"https://fcm.googleapis.com/fcm/send/abc:def",
		"https://fcm.googleapis.com/wp/abc",
		"https://updates.push.services.mozilla.com/wpush/v2/gAAAA",
		"https://web.push.apple.com/QGuQyavX",
		"https://wns2-par02p.notify.windows.com/w/?token=BQYAAA",
	];
	const refused = [
		"http://fcm.googleapis.com/fcm/send/abc", // not https
		"https://fcm.googleapis.com.evil.example/x",
		"https://evilfcm.googleapis.com/x",
		"https://fcm.googleapis.com:8443/x", // a port
		"https://user:pw@fcm.googleapis.com/x", // credentials
		"https://push.apple.com.evil.example/x",
		"https://notify.windows.com.evil.example/x",
		"https://169.254.169.254/latest/meta-data",
		"https://10.0.0.1/x",
		"https://[::1]/x",
		"ftp://fcm.googleapis.com/x",
		"not a url",
		`https://fcm.googleapis.com/${"a".repeat(1100)}`,
	];
	check("the browsers' push services are accepted", ok.every((u) => pushEndpointOk(u)), ok.filter((u) => !pushEndpointOk(u)));
	check("anything else is refused", refused.every((u) => !pushEndpointOk(u)), refused.filter((u) => pushEndpointOk(u)));
	check("a loopback fake push service only in tests", !pushEndpointOk("http://127.0.0.1:9/push/x") && pushEndpointOk("http://127.0.0.1:9/push/x", { loopback: true }) && !pushEndpointOk("http://10.0.0.1/x", { loopback: true }));
}

console.log("\npush: streak reminders, the pure part (worker/api/push.js reminderDue)");
{
	const at = (iso) => Date.parse(iso);
	const lp = localParts("Asia/Kolkata", at("2026-12-31T14:00:00Z")); // 19:30 there
	check("localParts: the wall clock of a zone (Kolkata is +5:30), the day as days since 1970", lp?.hour === 19 && lp.day === Math.floor(Date.UTC(2026, 11, 31) / 86_400_000), lp);
	check("…a zone it does not know is null", localParts("Mars/Olympus", 0) === null);
	const day = (iso, tz) => localParts(tz, at(iso)).day;
	const row = (o = {}) => ({ remind_tz: "Europe/London", remind_streak: 6, remind_day: day("2026-12-30T12:00:00Z", "Europe/London"), remind_sent: null, ...o });
	check("due in the evening when yesterday was the last day played", reminderDue(row(), at("2026-12-31T19:07:00Z")) === true);
	check("not in the morning, nor at night", !reminderDue(row(), at("2026-12-31T09:07:00Z")) && !reminderDue(row(), at("2026-12-31T22:07:00Z")));
	check("not once today is played", !reminderDue(row({ remind_day: day("2026-12-31T12:00:00Z", "Europe/London") }), at("2026-12-31T19:07:00Z")));
	check("not when the streak has already lapsed (the last day was before yesterday)", !reminderDue(row({ remind_day: day("2026-12-29T12:00:00Z", "Europe/London") }), at("2026-12-31T19:07:00Z")));
	check("not when it was sent today, but again tomorrow", !reminderDue(row({ remind_sent: day("2026-12-31T12:00:00Z", "Europe/London") }), at("2026-12-31T20:07:00Z")) && reminderDue(row({ remind_day: day("2026-12-31T12:00:00Z", "Europe/London"), remind_sent: day("2026-12-31T12:00:00Z", "Europe/London") }), at("2027-01-01T19:07:00Z")));
	const fz = (iso, tz) => localParts(tz, at(iso)).day;
	check("the freeze day: last played two days ago with a freeze held is due (today is the last chance)", reminderDue(row({ remind_day: fz("2026-12-29T12:00:00Z", "Europe/London"), remind_freezes: 1 }), at("2026-12-31T19:07:00Z")) === true);
	check("…but not without a freeze, and never three days on", !reminderDue(row({ remind_day: fz("2026-12-29T12:00:00Z", "Europe/London"), remind_freezes: 0 }), at("2026-12-31T19:07:00Z")) && !reminderDue(row({ remind_day: fz("2026-12-28T12:00:00Z", "Europe/London"), remind_freezes: 2 }), at("2026-12-31T19:07:00Z")));
	check("not with no streak, or no reminder on", !reminderDue(row({ remind_streak: 0 }), at("2026-12-31T19:07:00Z")) && !reminderDue(row({ remind_tz: null }), at("2026-12-31T19:07:00Z")));
	check("the evening is the player's: 19:07 in New York is not 19:07 in London", !reminderDue(row({ remind_tz: "America/New_York", remind_day: day("2026-12-30T12:00:00Z", "America/New_York") }), at("2026-12-31T19:07:00Z")) && reminderDue(row({ remind_tz: "America/New_York", remind_day: day("2026-12-30T12:00:00Z", "America/New_York") }), at("2027-01-01T00:07:00Z")));
}


console.log("\npush: daily-ready notifications, the pure part (worker/api/push.js dailyDue)");
{
	const at = (iso) => Date.parse(iso);
	const ymd = (iso, tz) => new Date(localParts(tz, at(iso)).day * 86_400_000).toISOString().slice(0, 10);
	const row = (o = {}) => ({ ping_tz: "Europe/London", ping_games: JSON.stringify(["sudoku", "defuse"]), ping_played: null, ping_sent: null, ...o });
	const NINE = at("2026-12-31T09:07:00Z"); // 09:07 in London
	const today0 = localParts("Europe/London", NINE).day;
	check("due from 09:00 to 11:59 local: the games asked for", dailyDue(row(), NINE).join() === "sudoku,defuse", dailyDue(row(), NINE));
	check("…still due at 10:xx and 11:xx (a crowd over the cap is served by the later runs)", dailyDue(row(), at("2026-12-31T10:07:00Z")).length === 2 && dailyDue(row(), at("2026-12-31T11:59:00Z")).length === 2);
	check("not at 08:xx, 12:xx or in the evening", !dailyDue(row(), at("2026-12-31T08:07:00Z")).length && !dailyDue(row(), at("2026-12-31T12:07:00Z")).length && !dailyDue(row(), at("2026-12-31T19:07:00Z")).length);
	check("never twice within 20 h, even when the zone's day changed (travel)", !dailyDue(row({ ping_sent: today0 - 1, ping_at: NINE - 5 * 3_600_000 }), NINE).length && dailyDue(row({ ping_sent: today0 - 1, ping_at: NINE - 21 * 3_600_000 }), NINE).length === 2);
	check("the hour is the player's: 09:07 UTC is 14:37 in Kolkata, 04:07 in New York, and 09:07 in Kolkata is 03:37 UTC", !dailyDue(row({ ping_tz: "Asia/Kolkata" }), NINE).length && !dailyDue(row({ ping_tz: "America/New_York" }), NINE).length && dailyDue(row({ ping_tz: "Asia/Kolkata" }), at("2026-12-31T03:37:00Z")).length === 2);
	const today = localParts("Europe/London", NINE).day;
	check("once a local day: not when sent today, again tomorrow", !dailyDue(row({ ping_sent: today }), NINE).length && dailyDue(row({ ping_sent: today }), at("2027-01-01T09:07:00Z")).length === 2);
	check("a game already played today (the account's solo_daily) is left out", dailyDue(row(), NINE, ["sudoku"]).join() === "defuse");
	check("…or the one the page said it played today (the board queue may lag)", dailyDue(row({ ping_played: JSON.stringify({ defuse: ymd("2026-12-31T09:07:00Z", "Europe/London") }) }), NINE).join() === "sudoku");
	check("…yesterday's play does not count", dailyDue(row({ ping_played: JSON.stringify({ defuse: "2026-12-30", sudoku: "2026-12-30" }) }), NINE).length === 2);
	check("all played: nothing to say", !dailyDue(row(), NINE, ["sudoku", "defuse"]).length);
	check("off (no zone), or a zone it does not know, or junk games", !dailyDue(row({ ping_tz: null }), NINE).length && !dailyDue(row({ ping_tz: "Mars/Olympus" }), NINE).length && !dailyDue(row({ ping_games: "{" }), NINE).length && dailyDue(row({ ping_games: JSON.stringify(["sudoku", "nope", 3]) }), NINE).join() === "sudoku");
}

// ------------------------------------------------------------ the Worker

const vapid = await makeVapidKeys();
const fake = await startFakePush({ vapidPublicKey: vapid.publicKey });
const DEVICES = 3;
const w = await startWrangler({
	AUTH_TEST: "1",
	SESSION_KEY: "push-test-key-0123456789",
	VAPID_PUBLIC_KEY: vapid.publicKey,
	VAPID_PRIVATE_KEY: vapid.privateKey,
	PUSH_DEVICES_MAX: String(DEVICES),
	// Short so the tests can reach them: one invite per pair every 20 s
	// deployed, a notification per pair every 2 min, a quiet socket counts
	// as a page in view for 5 min.
	INVITE_AGAIN_MS: "1000",
	INVITE_NOTIFY_AGAIN_MS: "8000",
	ATTENTIVE_MS: "2500",
	REMIND_PER_RUN: "1", // the cron's cap, so its fairness can be seen
	DAILY_PER_RUN: "1", // …and the daily-ready cron's
});
if (!w) {
	fake.stop();
	process.exit(0);
}
const B = w.base;
const SITE = "http://127.0.0.1:8000";
let ipN = 0;
const freshIp = () => `10.30.${Math.floor(++ipN / 250)}.${ipN % 250}`;

/** One API call: { status, body, headers }. */
async function call(method, path, { token, body, ip = freshIp() } = {}) {
	const res = await fetch(B + path, {
		method,
		redirect: "manual",
		headers: { Origin: SITE, "CF-Connecting-IP": ip, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
		body: body ? JSON.stringify(body) : undefined,
	});
	const text = await res.text();
	let parsed = text;
	try {
		parsed = JSON.parse(text);
	} catch {}
	return { status: res.status, body: parsed, headers: res.headers, text };
}
async function login(name) {
	let url = `${B}/auth/test?name=${encodeURIComponent(name)}&uid=${encodeURIComponent(name)}&back=${encodeURIComponent(SITE + "/")}`;
	for (let i = 0; i < 6 && !url.startsWith(SITE); i++) {
		const res = await fetch(url, { redirect: "manual" });
		url = new URL(res.headers.get("location"), url).href;
	}
	const token = new URL(url).hash.match(/token=([^&]+)/)?.[1];
	return { token, name, id: (await call("GET", "/api/me", { token })).body.id };
}
const befriend = async (x, y) => {
	await call("POST", `/api/friends/${y.id}`, { token: x.token });
	await call("POST", `/api/friends/${x.id}`, { token: y.token });
};
const subscribeAs = (p, sub) => call("POST", "/api/push", { token: p.token, body: { endpoint: sub.endpoint, keys: sub.keys } });
const rows = async (where) => (await w.sql(`SELECT endpoint, account FROM push_subs WHERE ${where} ORDER BY at`))[0];
// What a sender is told: status, body and every header but the clock's.
const answer = (r) => JSON.stringify({ s: r.status, b: r.text, h: [...r.headers].filter(([k]) => !/^(date|cf-ray)$/i.test(k)) });
const listen = async (token) => {
	const heard = [];
	const ws = new WebSocket(`${B.replace("http", "ws")}/live`, ["neon", token]);
	await new Promise((ok, bad) => {
		ws.onopen = ok;
		ws.onerror = bad;
		setTimeout(bad, 8000);
	}).catch(() => {});
	ws.onmessage = (e) => heard.push(JSON.parse(e.data));
	return { heard, close: () => ws.close(), send: (m) => ws.send(JSON.stringify(m)) };
};
/** `who` is offline to `friend` (their last live socket has closed). */
const offline = async (friend, who) => {
	for (const end = Date.now() + 10_000; Date.now() < end; await sleep(150)) {
		const f = (await call("GET", "/api/friends", { token: friend.token })).body.friends?.find((x) => x.id === who.id);
		if (f && !f.online) return true;
	}
	return false;
};

const pw = loadPlaywright();
let browser = null;
let site = null;

try {
	console.log("\npush: subscribing, the allowlist, the device cap");
	{
		const key = await call("GET", "/api/push");
		check("GET /api/push gives the VAPID public key to subscribe with", key.status === 200 && key.body.key === vapid.publicKey, key.body);
		const zed = await login("Zed");
		const sub = await fake.subscription("zed1");
		check("subscribing needs a sign-in", (await call("POST", "/api/push", { body: { endpoint: sub.endpoint, keys: sub.keys } })).status === 401);
		const r = await subscribeAs(zed, sub);
		check("a device on a loopback fake push service is accepted in tests", r.status === 200 && r.body.on === true, r.body);
		check("…one row, keyed to the account", (await rows(`account = '${zed.id}'`)).length === 1);
		check("subscribing again refreshes the same row", (await subscribeAs(zed, sub)).status === 200 && (await rows(`account = '${zed.id}'`)).length === 1);
		const refusedHosts = ["https://evil.example/push/1", "http://fcm.googleapis.com/fcm/send/1", "https://fcm.googleapis.com.evil.example/1", "https://fcm.googleapis.com:8443/1", "https://169.254.169.254/x", "http://10.0.0.1/push/1", "https://[::1]/push"];
		const statuses = [];
		for (const endpoint of refusedHosts) statuses.push((await call("POST", "/api/push", { token: zed.token, body: { endpoint, keys: sub.keys } })).status);
		check("endpoints off the push services' hosts are refused (400), and nothing is stored", statuses.every((s) => s === 400) && (await rows(`account = '${zed.id}'`)).length === 1, statuses);
		const shortKey = await call("POST", "/api/push", { token: zed.token, body: { endpoint: `${fake.base}/push/zbad`, keys: { p256dh: "AAAA", auth: sub.keys.auth } } });
		const notPoint = await call("POST", "/api/push", { token: zed.token, body: { endpoint: `${fake.base}/push/zbad`, keys: { p256dh: "B" + "A".repeat(86), auth: sub.keys.auth } } });
		const noAuth = await call("POST", "/api/push", { token: zed.token, body: { endpoint: `${fake.base}/push/zbad`, keys: { p256dh: sub.keys.p256dh } } });
		check("keys that are not a P-256 point and a 16-byte secret are refused", shortKey.status === 400 && notPoint.status === 400 && noAuth.status === 400, [shortKey.status, notPoint.status, noAuth.status]);
		// A real push service's host is accepted too (and removed at once: no
		// invite is ever sent to it from here).
		const real = { endpoint: "https://fcm.googleapis.com/fcm/send/test-push-not-real", keys: sub.keys };
		check("…and a real push service's host is accepted", (await subscribeAs(zed, real)).status === 200);
		check("DELETE /api/push forgets that device", (await call("DELETE", "/api/push", { token: zed.token, body: { endpoint: real.endpoint } })).body.on === false && (await rows(`endpoint = '${real.endpoint}'`)).length === 0);

		console.log(`  (PUSH_DEVICES_MAX is ${DEVICES} here, ${PUSH_DEVICES_MAX} deployed)`);
		const subs = [];
		for (let i = 2; i <= DEVICES + 1; i++) {
			subs.push(await fake.subscription(`zed${i}`));
			await sleep(5);
			await subscribeAs(zed, subs.at(-1));
		}
		let mine = (await rows(`account = '${zed.id}'`)).map((r) => r.endpoint);
		check(`past ${DEVICES} devices, the least recently refreshed goes`, mine.length === DEVICES && !mine.includes(sub.endpoint), mine);
		await sleep(5);
		await subscribeAs(zed, subs[0]); // zed2 refreshed: now zed3 is the oldest
		await subscribeAs(zed, sub);
		mine = (await rows(`account = '${zed.id}'`)).map((r) => r.endpoint);
		check("…a device in use (refreshed) keeps its place", mine.length === DEVICES && mine.includes(subs[0].endpoint) && !mine.includes(subs[1].endpoint), mine);
		const other = await login("Yan");
		await subscribeAs(other, sub);
		const moved = await rows(`endpoint = '${sub.endpoint}'`);
		check("the same browser signed in as someone else: the device is theirs now (one row)", moved.length === 1 && moved[0].account === other.id, moved);
		check("no message was sent to any of these", fake.received.length === 0, fake.received.length);

		// One device, one row, however its endpoint is spelled (review, 2026-11-21).
		const port = new URL(fake.base).port;
		const one = await fake.subscription("spell");
		const spellings = [one.endpoint, `HTTP://127.0.0.1:${port}/push/spell`, `http://127.1:${port}/push/spell`, ` http://0x7f000001:${port}/push/spell`];
		for (const endpoint of spellings) await call("POST", "/api/push", { token: other.token, body: { endpoint, keys: one.keys } });
		const spelled = await rows(`endpoint LIKE '%/push/spell'`);
		check("four spellings of one endpoint are one row, stored as its canonical URL", spelled.length === 1 && spelled[0].endpoint === one.endpoint, spelled);
		const gone = await call("DELETE", "/api/push", { body: { endpoint: `HTTP://127.1:${port}/push/spell` } });
		check("DELETE needs no sign-in (an expired session still forgets its device), by any spelling", gone.status === 200 && (await rows(`endpoint LIKE '%/push/spell'`)).length === 0, gone.status);
	}

	console.log("\npush: an invite, pushed only when no page is open");
	{
		const [asha, bo, cy, dee, eve, fay, gus, hal] = [await login("Asha"), await login("Bo"), await login("Cy"), await login("Dee"), await login("Eve"), await login("Fay"), await login("Gus"), await login("Hal")];
		for (const x of [asha, cy, dee, eve, fay, hal]) await befriend(x, bo);
		await befriend(asha, gus);
		const bo1 = await fake.subscription("bo1");
		await subscribeAs(bo, bo1);

		const ear = await listen(bo.token);
		const live = await call("POST", `/api/friends/${bo.id}/invite`, { token: asha.token, body: { code: "111111", game: "connect4" } });
		for (const end = Date.now() + 8000; !ear.heard.some((m) => m.t === "invite") && Date.now() < end; ) await sleep(100);
		await sleep(1500);
		check("Bo has a page open: the page gets the invite…", ear.heard.some((m) => m.t === "invite" && m.code === "111111"), ear.heard);
		check("…and no notification is sent", fake.to("bo1").length === 0, fake.to("bo1"));
		ear.close();
		check("(Bo's last page closed: offline)", await offline(cy, bo));

		const pushed = await call("POST", `/api/friends/${bo.id}/invite`, { token: cy.token, body: { code: "222222", game: "connect4" } });
		const cyNotified = Date.now();
		await fake.waitFor(() => fake.to("bo1").length >= 1);
		const m = fake.to("bo1")[0];
		check("no page open: one notification to Bo's device", fake.to("bo1").length === 1, fake.received);
		check("…its VAPID JWT verifies under the arcade's key, for this push service's origin", m?.ok === true && m.claims?.aud === fake.base, m?.error ?? m?.claims);
		check("…and it decrypts with the browser's private key to the invite, the game by its catalog title", m?.payload?.t === "invite" && m.payload.from?.id === cy.id && m.payload.from?.name === "Cy" && m.payload.code === "222222" && m.payload.game === "Connect 4", m?.payload);
		check("…TTL the invite's 10 minutes, urgent, one topic per sender, padded to 512 bytes", m?.ttl === "600" && m.urgency === "high" && /^inv[A-Za-z0-9_-]+$/.test(m.topic ?? "") && m.topic.length <= 32 && m.padded === 512, { ttl: m?.ttl, urgency: m?.urgency, topic: m?.topic, padded: m?.padded });
		check("the sender's answer is identical whether a page or a notification got it", answer(live) === answer(pushed) && pushed.body.invited === true, [answer(live), answer(pushed)]);
		const noDevice = await call("POST", `/api/friends/${gus.id}/invite`, { token: asha.token, body: { code: "333333" } });
		check("…or neither (a friend with no page and no device)", answer(noDevice) === answer(pushed), answer(noDevice));

		await call("POST", `/api/friends/${bo.id}/invite`, { token: dee.token, body: { code: "444444" } });
		await fake.waitFor(() => fake.to("bo1").length >= 2);
		const m2 = fake.to("bo1")[1];
		check("a second message to the same push service reuses the cached JWT", m2?.ok && m2.jwt === m.jwt, { a: m?.jwt?.slice(-12), b: m2?.jwt?.slice(-12) });
		check("no game named: the payload has none (the notification says \"Tap to see the invite.\")", m2?.payload && !("game" in m2.payload), m2?.payload);

		// A friend re-inviting as often as allowed does not make the phone buzz
		// each time (review, 2026-11-21): the same code never again while it
		// waits, a new code at most every INVITE_NOTIFY_AGAIN_MS (8 s here).
		await sleep(1100);
		const again = await call("POST", `/api/friends/${bo.id}/invite`, { token: cy.token, body: { code: "222222" } });
		const tooSoon = await call("POST", `/api/friends/${bo.id}/invite`, { token: cy.token, body: { code: "222222" } });
		check("the invite limits still apply: Cy again at once is refused", tooSoon.status === 429, tooSoon.status);
		await sleep(1100);
		const newCode = await call("POST", `/api/friends/${bo.id}/invite`, { token: cy.token, body: { code: "232323" } });
		await sleep(1500);
		check("re-inviting with the same code, or a new one at once: no new notification", again.status === 200 && newCode.status === 200 && fake.to("bo1").length === 2, fake.to("bo1").length);
		check("…the sender is answered the same", answer(again) === answer(pushed) && answer(newCode) === answer(pushed));
		const waitingNow = (await call("GET", "/api/invites", { token: bo.token })).body.invites?.find((i) => i.from.id === cy.id);
		check("…and the waiting invite is the newest code", waitingNow?.code === "232323", waitingNow);
		await sleep(Math.max(0, cyNotified + 8300 - Date.now())); // 8 s since Cy's last notification
		await call("POST", `/api/friends/${bo.id}/invite`, { token: cy.token, body: { code: "242424", game: "Free coins at evil.example" } });
		await fake.waitFor(() => fake.to("bo1").length >= 3);
		const m3 = fake.to("bo1")[2];
		check("a new party code after the gap notifies again", fake.to("bo1").length === 3 && m3?.payload?.code === "242424", fake.to("bo1").map((x) => x.payload?.code));
		check("…and a game the arcade does not list, or free text, shows no game line", m3?.payload && !("game" in m3.payload), m3?.payload);

		// A page that is open but not in view: a phone switched to another
		// app, a hidden tab (it said so), or one that has gone quiet.
		const hidden = await listen(bo.token);
		hidden.send({ t: "vis", visible: false });
		await sleep(300);
		await call("POST", `/api/friends/${bo.id}/invite`, { token: asha.token, body: { code: "121212", game: "connect4" } });
		await fake.waitFor(() => fake.to("bo1").length >= 4);
		check("a page that is hidden still gets the invite, and the device a notification", hidden.heard.some((x) => x.t === "invite" && x.code === "121212") && fake.to("bo1").at(-1)?.payload?.code === "121212", { heard: hidden.heard, sent: fake.to("bo1").length });
		hidden.close();
		const quiet = await listen(bo.token);
		quiet.send({ t: "status", game: null, visible: true });
		await sleep(2800); // ATTENTIVE_MS is 2.5 s here (5 min deployed; a visible page pings every 4)
		await call("POST", `/api/friends/${bo.id}/invite`, { token: dee.token, body: { code: "131313" } });
		await fake.waitFor(() => fake.to("bo1").length >= 5);
		check("a page not heard from lately (frozen) counts as not in view: a notification", fake.to("bo1").at(-1)?.payload?.code === "131313", fake.to("bo1").length);
		quiet.close();
		check("(Bo's pages closed again)", await offline(cy, bo));
		const sent = fake.to("bo1").length;

		await call("POST", `/api/friends/${eve.id}/mute`, { token: bo.token });
		const muted = await call("POST", `/api/friends/${bo.id}/invite`, { token: eve.token, body: { code: "555555" } });
		await call("POST", `/api/friends/${fay.id}/block`, { token: bo.token });
		const blocked = await call("POST", `/api/friends/${bo.id}/invite`, { token: fay.token, body: { code: "666666" } });
		await sleep(1500);
		check("muted: answered the same, and no notification", answer(muted) === answer(pushed) && fake.to("bo1").length === sent, answer(muted));
		check("blocked: refused as before (no longer friends), and no notification", blocked.status === 403 && fake.to("bo1").length === sent, blocked.status);

		// The VAPID key changed (a row made with another key): never sent to, and deleted.
		const old = await fake.subscription("bo-oldkey");
		await subscribeAs(bo, old);
		await w.sql(`UPDATE push_subs SET vapid = 'an-older-key' WHERE endpoint = '${old.endpoint}'`);

		const bo2 = await fake.subscription("bo2");
		await subscribeAs(bo, bo2);
		fake.status.set("/push/bo1", 410);
		fake.status.set("/push/bo2", 404);
		await call("POST", `/api/friends/${bo.id}/invite`, { token: hal.token, body: { code: "777777" } });
		await fake.waitFor(() => fake.to("bo1").length >= sent + 1 && fake.to("bo2").length >= 1);
		let left = [];
		for (const end = Date.now() + 8000; Date.now() < end; await sleep(200)) if (!(left = await rows(`account = '${bo.id}'`)).length) break;
		check("a 410 and a 404 from the push service delete those devices", fake.to("bo1").length === sent + 1 && fake.to("bo2").length === 1 && left.length === 0, { left, sent: [fake.to("bo1").length, fake.to("bo2").length] });
		check("a device made with an older VAPID key is not sent to, and is deleted", fake.to("bo-oldkey").length === 0 && !left.some((r) => r.endpoint === old.endpoint), fake.to("bo-oldkey").length);
	}

	console.log("\npush: a repeat after a page in view, NOT NOW, an idle page (re-review, 2026-11-21)");
	{
		const [att, vic, ida] = [await login("Att"), await login("Vic"), await login("Ida")];
		await befriend(att, vic);
		await befriend(ida, vic);
		await subscribeAs(vic, await fake.subscription("vic1"));
		const seenPage = await listen(vic.token);
		seenPage.send({ t: "vis", visible: true, active: true });
		await sleep(300);
		const first = await call("POST", `/api/friends/${vic.id}/invite`, { token: att.token, body: { code: "515151" } });
		await sleep(1500);
		check("Vic's arcade in view and in use: no notification for the first invite", fake.to("vic1").length === 0 && first.status === 200);
		seenPage.close();
		check("(Vic's arcade closed)", await offline(att, vic));
		const repeat = await call("POST", `/api/friends/${vic.id}/invite`, { token: att.token, body: { code: "515151" } });
		await fake.waitFor(() => fake.to("vic1").length >= 1);
		check("the same invite repeated once the arcade is closed: now it notifies", fake.to("vic1").length === 1 && fake.to("vic1")[0].payload?.code === "515151" && answer(repeat) === answer(first), fake.to("vic1").length);
		await sleep(1100);
		await call("POST", `/api/friends/${vic.id}/invite`, { token: att.token, body: { code: "515151" } });
		await sleep(1500);
		check("…and once only: repeated again, the same code does not", fake.to("vic1").length === 1, fake.to("vic1").length);
		const beforeNo = fake.to("vic1").length;
		await call("DELETE", `/api/invites/${att.id}`, { token: vic.token }); // NOT NOW
		await sleep(1100);
		const afterNo = await call("POST", `/api/friends/${vic.id}/invite`, { token: att.token, body: { code: "515151" } });
		await sleep(1500);
		check("NOT NOW, then the same invite again: no new notification (NOT NOW re-arms nothing)", afterNo.status === 200 && fake.to("vic1").length === beforeNo, { before: beforeNo, after: fake.to("vic1").length });
		check("…though it waits again for Vic's next visit", (await call("GET", "/api/invites", { token: vic.token })).body.invites?.some((i) => i.from.id === att.id && i.code === "515151"));
		const idle = await listen(vic.token);
		idle.send({ t: "vis", visible: true, active: false });
		await sleep(300);
		await call("POST", `/api/friends/${vic.id}/invite`, { token: ida.token, body: { code: "525252" } });
		await fake.waitFor(() => fake.to("vic1").length >= 2);
		check("a page in view but idle (a desktop tab left open) does not keep the phone quiet", fake.to("vic1").at(-1)?.payload?.code === "525252" && idle.heard.some((x) => x.t === "invite" && x.code === "525252"), { sent: fake.to("vic1").length, heard: idle.heard });
		idle.close();
	}

	console.log("\npush: group invitations to closed phones (Lokesh, 2026-12-11)");
	{
		const [gio, kai, lou, moe, ned] = [await login("Gio"), await login("Kai"), await login("Lou"), await login("Moe"), await login("Ned")];
		for (const x of [kai, lou, moe, ned]) await befriend(gio, x);
		await subscribeAs(kai, await fake.subscription("kai1"));
		await subscribeAs(lou, await fake.subscription("lou1"));
		await subscribeAs(moe, await fake.subscription("moe1"));
		const g = (await call("POST", "/api/groups", { token: gio.token, body: { name: "Lunch table" } })).body;
		const groupInvite = (to) => call("POST", `/api/groups/${g.id}/invites`, { token: gio.token, body: { to } });

		const first = await groupInvite([kai.id]);
		await fake.waitFor(() => fake.to("kai1").length >= 1);
		const m = fake.to("kai1")[0];
		check("a group invitation to a subscribed friend with the arcade closed: one notification", first.body.results?.[kai.id] === "invited" && fake.to("kai1").length === 1, { first: first.body, sent: fake.to("kai1").length });
		check("…signed and decrypting to the invitation: who, which group", m?.ok === true && m.payload?.t === "group" && m.payload.group?.id === g.id && m.payload.group.name === "Lunch table" && m.payload.from?.id === gio.id && m.payload.from.name === "Gio", m?.error ?? m?.payload);
		check("…TTL the invitation's 7 days, urgency normal, one topic per group (not the sender's party topic)", m?.ttl === String(7 * 86_400) && m.urgency === "normal" && m.topic === `gi${g.id}`.slice(0, 32) && m.padded === 512, { ttl: m?.ttl, urgency: m?.urgency, topic: m?.topic });

		const pending = await groupInvite([kai.id]);
		await sleep(1500);
		check("inviting again while it waits (\"pending\"): no second notification", pending.body.results?.[kai.id] === "pending" && fake.to("kai1").length === 1, { pending: pending.body, sent: fake.to("kai1").length });

		await call("POST", `/api/friends/${gio.id}/mute`, { token: lou.token });
		const muted = await groupInvite([lou.id]);
		await sleep(1500);
		check("muted by them: answered \"invited\" as ever, and no notification", muted.body.results?.[lou.id] === "invited" && fake.to("lou1").length === 0, { muted: muted.body, sent: fake.to("lou1").length });

		const seen = await listen(moe.token);
		seen.send({ t: "vis", visible: true, active: true });
		await sleep(300);
		const live = await groupInvite([moe.id]);
		for (const end = Date.now() + 8000; !seen.heard.some((x) => x.t === "group") && Date.now() < end; ) await sleep(100);
		await sleep(1500);
		check("an arcade page in view: the page gets it, and no notification", seen.heard.some((x) => x.t === "group" && x.group?.id === g.id) && fake.to("moe1").length === 0, { heard: seen.heard, sent: fake.to("moe1").length });
		check("…the inviter's answer is the same either way", answer(live).replace(moe.id, "X") === answer(first).replace(kai.id, "X"), [answer(live), answer(first)]);
		seen.close();

		// Many at once: PUSH_DEVICES_MAX devices in all (a Worker invocation's
		// CPU), each friend's newest device first.
		const crowd = [];
		for (let i = 0; i < DEVICES + 1; i++) {
			const p = await login(`Crowd${i}`);
			await befriend(gio, p);
			await subscribeAs(p, await fake.subscription(`crowd${i}a`));
			await sleep(5);
			await subscribeAs(p, await fake.subscription(`crowd${i}b`));
			crowd.push(p);
		}
		await groupInvite([...crowd.map((p) => p.id), ned.id]);
		await fake.waitFor(() => crowd.filter((p, i) => fake.to(`crowd${i}b`).length).length >= DEVICES);
		await sleep(1500);
		const newest = crowd.map((p, i) => fake.to(`crowd${i}b`).length);
		const older = crowd.map((p, i) => fake.to(`crowd${i}a`).length);
		check(`${DEVICES + 1} friends invited at once, two devices each: ${DEVICES} notifications, one each to the newest devices`, newest.reduce((a, b) => a + b) === DEVICES && newest.every((n) => n <= 1) && older.every((n) => n === 0), { newest, older });
	}

	console.log("\npush: the streak reminder (opt-in, per device; the cron sends it in the local evening)");
	{
		const kay = await login("Kay");
		const dev = await fake.subscription("kay1");
		const put = (b, t = kay.token) => call("PUT", "/api/push/reminder", { token: t, body: b });
		const noSub = await put({ endpoint: dev.endpoint, on: true, tz: "Europe/London", day: 1, streak: 3 });
		check("a device that is not subscribed to notifications has no reminder (404)", noSub.status === 404, noSub.status);
		check("signed out: refused", (await call("PUT", "/api/push/reminder", { body: { endpoint: dev.endpoint, on: true, tz: "UTC", day: 1, streak: 3 } })).status === 401);
		await subscribeAs(kay, dev);
		check("a time zone the server does not know is refused", (await put({ endpoint: dev.endpoint, on: true, tz: "Mars/Olympus", day: 1, streak: 3 })).status === 400);
		check("another account cannot set it for this device", (await put({ endpoint: dev.endpoint, on: true, tz: "UTC", day: 1, streak: 3 }, (await login("Lou")).token)).status === 404);
		// A zone where it is 19:xx now: Etc/GMT-N is UTC+N.
		const utcHour = new Date().getUTCHours();
		let off = (19 - utcHour + 24) % 24;
		if (off > 14) off -= 24;
		const tz = off === 0 ? "UTC" : `Etc/GMT${off > 0 ? "-" : "+"}${Math.abs(off)}`;
		const today = localParts(tz, Date.now()).day;
		const on = await put({ endpoint: dev.endpoint, on: true, tz, day: today - 1, streak: 6, freezes: 0 });
		const row = (await rows(`endpoint LIKE '%/push/kay1'`))[0];
		check("on: the device's zone, the day last played and the streak are kept", on.status === 200 && on.body.on === true, on.body);
		const cron = () => fetch(`${B}/__scheduled?cron=7+*+*+*+*`);
		await cron();
		await fake.waitFor(() => fake.to("kay1").length >= 1).catch(() => {});
		const m = fake.to("kay1")[0];
		check("the cron sends one streak notification in the local evening", fake.to("kay1").length === 1 && m?.ok === true && m.payload?.t === "streak" && m.payload.streak === 6, { n: fake.to("kay1").length, m: m?.payload ?? m?.error });
		check("…low urgency, its own topic, gone after six hours", m?.urgency === "low" && m.topic === "streak" && m.ttl === "21600", { u: m?.urgency, t: m?.topic, ttl: m?.ttl });
		await cron();
		await sleep(1500);
		check("…and not again the same local day", fake.to("kay1").length === 1, fake.to("kay1").length);
		// Played today: a page tells the server, and the next evening's check stays quiet.
		await put({ endpoint: dev.endpoint, on: true, tz, day: today, streak: 7 });
		await cron();
		await sleep(1500);
		check("played today: nothing", fake.to("kay1").length === 1);
		// Off needs no sign-in: the endpoint is the proof (a session that ended must still be able to say off).
		const off1 = await call("PUT", "/api/push/reminder", { body: { endpoint: dev.endpoint, on: false } });
		const after = (await w.sql(`SELECT remind_tz, remind_day, remind_streak, remind_freezes, remind_sent FROM push_subs WHERE endpoint LIKE '%/push/kay1'`))[0][0];
		check("off, signed out: the server forgets the zone, the day, the streak and the freezes", off1.status === 200 && off1.body.on === false && Object.values(after).every((v) => v === null), { s: off1.status, after });
		void row;

		// Another account signing in on this browser does not inherit the reminder.
		await put({ endpoint: dev.endpoint, on: true, tz, day: today - 1, streak: 4, freezes: 1 });
		const lou = await login("Lou2");
		await subscribeAs(lou, dev);
		const moved = (await w.sql(`SELECT account, remind_tz, remind_day, remind_streak, remind_freezes, remind_sent FROM push_subs WHERE endpoint LIKE '%/push/kay1'`))[0][0];
		check("the device moved to another account starts with no reminder", moved.account === lou.id && Object.entries(moved).every(([k, v]) => k === "account" || v === null), moved);
		await call("DELETE", "/api/push", { body: { endpoint: dev.endpoint } });

		// A cap of one per run (here): each run reminds the device reminded longest ago, so none is passed over for ever.
		const [ra, rb] = [await login("Rae"), await login("Rob")];
		const [da, db] = [await fake.subscription("fair-a"), await fake.subscription("fair-b")];
		await subscribeAs(ra, da);
		await subscribeAs(rb, db);
		for (const [who, d] of [[ra, da], [rb, db]]) await put({ endpoint: d.endpoint, on: true, tz, day: today - 1, streak: 3, freezes: 0 }, who.token);
		await cron();
		await fake.waitFor(() => fake.to("fair-a").length + fake.to("fair-b").length >= 1).catch(() => {});
		await sleep(1000);
		const first = fake.to("fair-a").length + fake.to("fair-b").length;
		await cron();
		await fake.waitFor(() => fake.to("fair-a").length + fake.to("fair-b").length >= 2).catch(() => {});
		await sleep(500);
		check("the cap sends one a run, and the next run reaches the other (least recently reminded first)", first === 1 && fake.to("fair-a").length === 1 && fake.to("fair-b").length === 1, { a: fake.to("fair-a").length, b: fake.to("fair-b").length });
	}


	console.log("\npush: daily-ready notifications (per device; the cron sends one at local 09:xx)");
	{
		const zoneAt = (hour) => {
			let off = (hour - new Date().getUTCHours() + 24) % 24;
			if (off > 14) off -= 24;
			return off === 0 ? "UTC" : `Etc/GMT${off > 0 ? "-" : "+"}${Math.abs(off)}`;
		};
		const nine = zoneAt(9);
		const twelve = zoneAt(12);
		const ten = zoneAt(10);
		const isoToday = (tz) => new Date(localParts(tz, Date.now()).day * 86_400_000).toISOString().slice(0, 10);
		const cron = () => fetch(`${B}/__scheduled?cron=7+*+*+*+*`);
		const put = (b, t) => call("PUT", "/api/push/daily", { token: t, body: b });
		const ping = async (ep) => (await w.sql(`SELECT ping_tz, ping_games, ping_played, ping_sent, ping_at, ping_try FROM push_subs WHERE endpoint LIKE '%/push/${ep}'`))[0][0];
		const sent = (ep) => fake.to(ep).filter((m) => m.payload?.t === "daily");
		const nat = await login("Nat");
		const dev = await fake.subscription("dly1");
		check("a device not subscribed to notifications has no daily-ready (404)", (await put({ endpoint: dev.endpoint, tz: nine, games: { sudoku: true } }, nat.token)).status === 404);
		check("signed out: refused", (await put({ endpoint: dev.endpoint, tz: nine, games: { sudoku: true } })).status === 401);
		await subscribeAs(nat, dev);
		check("a game with no daily is refused (400)", (await put({ endpoint: dev.endpoint, tz: nine, games: { chess: true } }, nat.token)).status === 400);
		check("a time zone the server does not know is refused", (await put({ endpoint: dev.endpoint, tz: "Mars/Olympus", games: { sudoku: true } }, nat.token)).status === 400);
		check("another account cannot set it for this device", (await put({ endpoint: dev.endpoint, tz: nine, games: { sudoku: true } }, (await login("Nan")).token)).status === 404);
		const on = await put({ endpoint: dev.endpoint, tz: nine, games: { "lokeshmohanty/sudoku": true, defuse: true, "five-letters": false }, played: { defuse: "2020-01-01", nope: "2026-01-01", sudoku: "junk" } }, nat.token);
		const kept = await ping("dly1");
		check("on: the registry's id is kept bare, the false one dropped, junk in played dropped", on.status === 200 && kept.ping_games === '["defuse","sudoku"]' && kept.ping_tz === nine && kept.ping_played === '{"defuse":"2020-01-01"}', { on: on.body, kept });

		// Not at 10:xx local.
		await put({ endpoint: dev.endpoint, tz: twelve, games: { sudoku: true, defuse: true } }, nat.token);
		await cron();
		await sleep(1200);
		check("the cron sends nothing at 12:xx local", sent("dly1").length === 0, sent("dly1").length);

		// At 09:xx: one notification, both games, each once a local day.
		await put({ endpoint: dev.endpoint, tz: nine, games: { sudoku: true, defuse: true } }, nat.token);
		await cron();
		await fake.waitFor(() => sent("dly1").length >= 1).catch(() => {});
		const m = sent("dly1")[0];
		check("at 09:xx local: one notification for both games, the titles with them", sent("dly1").length === 1 && m.ok === true && m.payload.games.join() === "lokeshmohanty/defuse,lokeshmohanty/sudoku" && m.payload.titles.join() === "Defuse,Sudoku", { n: sent("dly1").length, m: m?.payload ?? m?.error });
		check("…low urgency, its own topic, gone after six hours", m?.urgency === "low" && m.topic === "daily" && m.ttl === "21600", { u: m?.urgency, t: m?.topic, ttl: m?.ttl });
		check("…and the local day is marked", (await ping("dly1")).ping_sent === localParts(nine, Date.now()).day);
		await cron();
		await sleep(1200);
		check("…not again the same local day", sent("dly1").length === 1, sent("dly1").length);

		// Played today: the account's own board row, or what the page said.
		const [dev2, dev3] = [await fake.subscription("dly2"), await fake.subscription("dly3")];
		const [pat, pam] = [await login("Pat"), await login("Pam")];
		await subscribeAs(pat, dev2);
		await subscribeAs(pam, dev3);
		await put({ endpoint: dev2.endpoint, tz: nine, games: { sudoku: true, defuse: true } }, pat.token);
		await w.sql(`INSERT INTO solo_daily (account, game, day, variant, solved, score, ms, at) VALUES ('${pat.id}', 'sudoku', '${isoToday(nine)}', 'easy', 1, 0, 60000, 1)`);
		await put({ endpoint: dev3.endpoint, tz: nine, games: { sudoku: true }, played: { sudoku: isoToday(nine) } }, pam.token);
		await cron();
		await fake.waitFor(() => sent("dly2").length >= 1).catch(() => {});
		await sleep(800);
		check("a game already played today (a board row) is left out: only Defuse is said", sent("dly2").length === 1 && sent("dly2")[0].payload.games.join() === "lokeshmohanty/defuse", sent("dly2").map((x) => x.payload));
		await cron();
		await sleep(1200);
		check("…all played (the page's word, before its board submit got through): nothing at all", sent("dly3").length === 0, sent("dly3").length);

		// A cap of one a run (here): least recently sent first, so the next run reaches the others.
		await put({ endpoint: dev3.endpoint, tz: nine, games: { sudoku: true, defuse: true } }, pam.token);
		await cron();
		await fake.waitFor(() => sent("dly3").length >= 1).catch(() => {});
		await sleep(500);
		check("the cap of one a run: only the device not yet sent to today is sent to", sent("dly3").length === 1 && sent("dly1").length === 1 && sent("dly2").length === 1, { a: sent("dly1").length, b: sent("dly2").length, c: sent("dly3").length });

		// The window runs to 11:59: a device in a zone where it is 10:xx is served (cap 1 a run: the others were sent today).
		const [devT, devF, devG] = [await fake.subscription("dlyt"), await fake.subscription("aa-fail"), await fake.subscription("dlyg")];
		const [tia, fay, gus] = [await login("Tia"), await login("Fay"), await login("Gus")];
		for (const [who, d] of [[tia, devT], [fay, devF], [gus, devG]]) {
			await subscribeAs(who, d);
		}
		await put({ endpoint: devT.endpoint, tz: ten, games: { sudoku: true } }, tia.token);
		await cron();
		await fake.waitFor(() => sent("dlyt").length >= 1).catch(() => {});
		check("at 10:xx local (the window is 09:00–11:59) a device not yet sent to is sent to", sent("dlyt").length === 1, sent("dlyt").length);
		// A device that fails does not starve the rest: it goes behind the others (a cap of one a run).
		fake.status.set("/push/aa-fail", 500);
		await put({ endpoint: devF.endpoint, tz: nine, games: { sudoku: true } }, fay.token);
		await put({ endpoint: devG.endpoint, tz: nine, games: { sudoku: true } }, gus.token);
		await cron();
		await sleep(1500);
		const failed = (await w.sql(`SELECT ping_try, ping_sent FROM push_subs WHERE endpoint LIKE '%/push/aa-fail'`))[0][0];
		check("a failing device is tried first (never tried), not marked sent, but marked tried", failed.ping_try > 0 && failed.ping_sent === null && sent("dlyg").length === 0, { failed, g: sent("dlyg").length });
		await cron();
		await fake.waitFor(() => sent("dlyg").length >= 1).catch(() => {});
		check("…and next run the healthy one gets its slot, though the failing one sorts first", sent("dlyg").length === 1, sent("dlyg").length);
		check("…the send time is kept (ping_at), for the 20-hour guard", (await ping("dlyg")) && (await w.sql(`SELECT ping_at FROM push_subs WHERE endpoint LIKE '%/push/dlyg'`))[0][0].ping_at > 0);
		for (const d of [devT, devF, devG]) await call("DELETE", "/api/push", { body: { endpoint: d.endpoint } });

		// The D1 budget (Free plan: 50 queries an invocation, a batch() is one): the number of queries a run
		// makes must not grow with the devices it sends to. Counted on a stand-in DB that hands back canned rows.
		{
			const fp = await vapidFingerprint({ VAPID_PUBLIC_KEY: vapid.publicKey });
			const run = async (n, fn, rowOf, played = []) => {
				const rowsOut = [];
				for (let i = 0; i < n; i++) {
					const d = await fake.subscription(`bud-${fn.name}-${n}-${i}`);
					rowsOut.push({ endpoint: d.endpoint, account: `acct${i}`, p256dh: d.keys.p256dh, auth: d.keys.auth, vapid: fp, ...rowOf });
				}
				const log = { queries: 0, batches: [] };
				const stmt = (sql) => ({ sql, bind() { return this; }, all: async () => ((log.queries++), { results: /FROM solo_daily/.test(sql) ? played.map((g) => ({ account: "acct0", game: g, day: isoToday(nine) })) : rowsOut }), run: async () => ((log.queries++), { meta: { changes: 1 } }) });
				const env = { DB: { prepare: stmt, batch: async (l) => ((log.queries++), log.batches.push(l.length), l.map(() => ({ meta: { changes: 1 } }))) }, VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey, AUTH_TEST: "1", DAILY_PER_RUN: "40", REMIND_PER_RUN: "40" };
				const sentN = await fn(env, Date.now());
				return { log, sentN };
			};
			const dailyRow = { ping_tz: nine, ping_games: '["sudoku"]', ping_played: null, ping_sent: null, ping_at: null, ping_try: null };
			const small = await run(3, sendDailyReady, dailyRow);
			const big = await run(18, sendDailyReady, dailyRow);
			check("daily-ready: 3 and 18 due devices cost the same number of D1 queries (a SELECT, the played SELECT, ONE batch)", small.log.queries === 3 && big.log.queries === 3 && small.sentN === 3 && big.sentN === 18 && big.log.batches.join() === "18", { small, big: big.log });
			const some = await run(4, sendDailyReady, dailyRow, ["sudoku"]);
			check("…the games an account played today come from that one played query: its device is not sent to", some.sentN === 3 && some.log.queries === 3, some);
			const remind = { remind_tz: zoneAt(19), remind_day: localParts(zoneAt(19), Date.now()).day - 1, remind_streak: 3, remind_freezes: 0, remind_sent: null };
			const rs = await run(3, sendStreakReminders, remind);
			const rb = await run(18, sendStreakReminders, remind);
			check("streak reminders: 3 and 18 due devices cost the same (a SELECT and ONE batch)", rs.log.queries === 2 && rb.log.queries === 2 && rs.sentN === 3 && rb.sentN === 18 && rb.log.batches.join() === "18", { rs, rb: rb.log });
		}

		// Off needs no sign-in: the endpoint is the proof.
		const offRes = await call("PUT", "/api/push/daily", { body: { endpoint: dev.endpoint, games: {} } });
		const cleared = await ping("dly1");
		check("off, signed out: the zone, the games, the played days and the sent day are forgotten", offRes.status === 200 && Object.values(cleared).every((v) => v === null), { s: offRes.status, cleared });

		// Another account signing in on this browser does not inherit it.
		await put({ endpoint: dev.endpoint, tz: nine, games: { sudoku: true } }, nat.token);
		const lee = await login("Lee");
		await subscribeAs(lee, dev);
		const moved = await ping("dly1");
		check("the device moved to another account starts with none", Object.values(moved).every((v) => v === null), moved);
		check("the same account refreshing its row keeps it", (await put({ endpoint: dev.endpoint, tz: nine, games: { sudoku: true } }, lee.token), await subscribeAs(lee, dev), (await ping("dly1")).ping_games === '["sudoku"]'));
		for (const ep of ["dly1", "dly2", "dly3"]) await call("DELETE", "/api/push", { body: { endpoint: ({ dly1: dev, dly2: dev2, dly3: dev3 })[ep].endpoint } });
		check("the device's row and its choices go together (DELETE /api/push)", (await rows(`endpoint LIKE '%/push/dly%'`)).length === 0);
		// Deleting the account deletes its device rows (and with them the choices).
		const del = await login("Del");
		const devD = await fake.subscription("dlyd");
		await subscribeAs(del, devD);
		await put({ endpoint: devD.endpoint, tz: nine, games: { sudoku: true } }, del.token);
		await call("DELETE", "/api/me", { token: del.token });
		check("deleting the account clears its daily-ready rows", (await rows(`endpoint LIKE '%/push/dlyd'`)).length === 0);
	}

	console.log("\npush: export and account deletion");
	{
		const ivy = await login("Ivy");
		await subscribeAs(ivy, await fake.subscription("ivy1"));
		await subscribeAs(ivy, await fake.subscription("ivy2"));
		const ex = await call("GET", "/api/me/export", { token: ivy.token });
		const devices = ex.body.pushDevices ?? [];
		const raw = JSON.stringify(devices);
		check("the export lists the player's devices: push service and dates", devices.length === 2 && devices.every((d) => d.service === new URL(fake.base).host && d.created > 0 && d.at > 0), devices);
		check("…without the endpoints or keys (they would let anyone send to the device)", !/ivy1|ivy2|p256dh|auth|endpoint/.test(raw), raw);
		check("deleting the account deletes its devices", (await call("DELETE", "/api/me", { token: ivy.token })).body.deleted === true && (await rows(`account = '${ivy.id}'`)).length === 0);
	}

	// ------------------------------------------------------------ browser

	const chrome = [process.env.CHROME, "/run/current-system/sw/bin/google-chrome-stable", "/run/current-system/sw/bin/chromium", "/usr/bin/google-chrome"].filter(Boolean).find(existsSync);
	browser = await pw.chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] });
	site = await serve(8747);
	const RS = encodeURIComponent(B);
	const page = (p, extra = "") => `${site.base}/${p}${p.includes("?") ? "&" : "?"}rs=${RS}${extra}`;
	const inView = (p, sel) =>
		p.evaluate((sel) => {
			const r = document.querySelector(sel)?.getBoundingClientRect();
			return !!r && r.width > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth;
		}, sel);
	const floors = async (p, sel, label) => {
		// Hit mode: each tap's box and the area that really takes the tap, on screen and not covered.
		await p.locator(sel).first().scrollIntoViewIfNeeded();
		const f = await phoneFloors(p, sel, { hit: true });
		check(`${label}: every text ≥ 12px and every tap ≥ 44px, box and hit area (${f.measured.text} texts, ${f.measured.taps} taps)`, f.measured.taps > 0 && !f.text.length && !f.taps.length, f);
	};

	/** A signed-in phone whose PushManager hands out `sub` (on the fake push service). */
	async function phone(name, viewport, sub) {
		const ctx = await browser.newContext({ viewport, isMobile: true, hasTouch: true });
		await ctx.grantPermissions(["notifications"], { origin: site.base });
		await ctx.addInitScript((s) => {
			try {
				const KEY = "test.pushsub";
				const make = (j) => ({ endpoint: j.endpoint, options: { userVisibleOnly: true, applicationServerKey: null }, toJSON: () => ({ endpoint: j.endpoint, expirationTime: null, keys: j.keys }), getKey: () => null, unsubscribe: async () => (localStorage.removeItem(KEY), true) });
				PushManager.prototype.getSubscription = async function () {
					const j = localStorage.getItem(KEY);
					return j ? make(JSON.parse(j)) : null;
				};
				PushManager.prototype.subscribe = async function (opts) {
					localStorage.setItem("test.pushopts", JSON.stringify({ userVisibleOnly: opts.userVisibleOnly, key: btoa(String.fromCharCode(...new Uint8Array(opts.applicationServerKey))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") }));
					localStorage.setItem(KEY, JSON.stringify(s));
					return make(s);
				};
			} catch {} // a sandboxed game frame: no storage, no PushManager
		}, { endpoint: sub.endpoint, keys: sub.keys });
		const p = await ctx.newPage();
		p.on("pageerror", (e) => check(`no page error on ${name}'s phone (${e.message})`, false));
		await p.goto(`${B}/auth/test?name=${encodeURIComponent(name)}&uid=${encodeURIComponent(name)}&back=${encodeURIComponent(page("?page=profile"))}`);
		await p.locator(".who .name").waitFor({ timeout: TIMEOUT });
		const token = await p.evaluate(() => localStorage.getItem("neon.token"));
		const id = await p.evaluate(() => NeonArcade.account.me.id);
		return { ctx, p, token, id, name };
	}
	const friendsLoaded = (p) => p.evaluate(() => new Promise((r) => (NeonArcade.accountUi?.loadFriends(true) ?? Promise.resolve()).then(() => setTimeout(r, 300))));

	for (const [vw, vh] of [
		[390, 844],
		[354, 696],
	]) {
		const tag = `${vw}x${vh}`;
		console.log(`\npush: the page at ${tag}`);
		const sub = await fake.subscription(`page-${vw}`);
		const asha = await phone(`Asha${vw}`, { width: vw, height: vh }, sub);
		const bo = await phone(`Bo${vw}`, { width: vw, height: vh }, sub);

		await bo.p.goto(page("index.html"));
		await bo.p.locator(".site-menu .acct-me").waitFor({ state: "attached", timeout: TIMEOUT });
		await friendsLoaded(bo.p);
		check("no friend yet: no offer", (await bo.p.locator(".neon-push-offer").count()) === 0);
		await befriend(asha, bo);
		await bo.p.reload();
		const offer = bo.p.locator(".neon-push-offer");
		check("the first time there is a friend, the offer shows", await offer.waitFor({ timeout: TIMEOUT }).then(() => true, () => false));
		check("…asking \"Get party invites when the arcade is closed?\" with TURN ON and NOT NOW", (await offer.locator("p").textContent()) === "Get party invites when the arcade is closed?" && (await offer.locator("button").allTextContents()).join() === "TURN ON,NOT NOW");
		check("…on the screen, nothing scrolling sideways", await inView(bo.p, ".neon-push-offer"));
		await floors(bo.p, ".neon-push-offer", "…the card");
		check("…and nothing asked of the browser yet (no subscription)", (await bo.p.evaluate(() => localStorage.getItem("test.pushsub"))) === null);

		if (vw === 390) {
			await offer.locator("button", { hasText: "NOT NOW" }).click();
			check("NOT NOW: the card goes", (await offer.count()) === 0);
			await bo.p.reload();
			await bo.p.locator(".site-menu .acct-me").waitFor({ state: "attached", timeout: TIMEOUT });
			await friendsLoaded(bo.p);
			check("…and never comes back on this device", (await bo.p.locator(".neon-push-offer").count()) === 0 && (await bo.p.evaluate(() => localStorage.getItem("neon.push.offer"))) === "no");

			await bo.p.goto(page("?page=profile"));
			const sw = bo.p.locator('[data-section="notifications"] [data-setting="push"]');
			await bo.p.waitForFunction(() => document.querySelector('[data-setting="push"]') && !document.querySelector('[data-setting="push"]').disabled, null, { timeout: TIMEOUT });
			check("the profile has the per-device switch, off", (await sw.getAttribute("aria-checked")) === "false" && (await sw.textContent()).includes("Party invites on this device"));
			await sw.scrollIntoViewIfNeeded();
			await floors(bo.p, '[data-section="notifications"]', "…the section");
			check("…nothing scrolling sideways", await bo.p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
			await sw.click();
			await bo.p.waitForFunction(() => document.querySelector('[data-setting="push"]').getAttribute("aria-checked") === "true", null, { timeout: TIMEOUT });
			const opts = JSON.parse((await bo.p.evaluate(() => localStorage.getItem("test.pushopts"))) ?? "{}");
			check("switched on: subscribed with userVisibleOnly and the server's key", opts.userVisibleOnly === true && opts.key === vapid.publicKey, opts);
			check("…and the server has this device", (await rows(`account = '${bo.id}'`)).length === 1);
			await sw.click();
			await bo.p.waitForFunction(() => document.querySelector('[data-setting="push"]').getAttribute("aria-checked") === "false" && !document.querySelector('[data-setting="push"]').disabled, null, { timeout: TIMEOUT });
			check("switched off: the server forgets the device and the browser unsubscribes", (await rows(`account = '${bo.id}'`)).length === 0 && (await bo.p.evaluate(() => localStorage.getItem("test.pushsub"))) === null);
			await sw.click();
			await bo.p.waitForFunction(() => document.querySelector('[data-setting="push"]').getAttribute("aria-checked") === "true", null, { timeout: TIMEOUT });
		} else {
			await offer.locator("button", { hasText: "TURN ON" }).click();
			check("TURN ON: turned on, and said so", await bo.p.locator(".neon-toast", { hasText: "Party invites will show as notifications" }).waitFor({ timeout: TIMEOUT }).then(() => true, () => false));
			check("…the server has this device", (await rows(`account = '${bo.id}'`)).length === 1);
			await bo.p.goto(page("?page=profile"));
			await bo.p.waitForFunction(() => document.querySelector('[data-setting="push"]')?.getAttribute("aria-checked") === "true", null, { timeout: TIMEOUT }).catch(() => {});
			check("…and the profile's switch shows it on", (await bo.p.locator('[data-setting="push"]').getAttribute("aria-checked")) === "true");
			await floors(bo.p, '[data-section="notifications"]', "…the section");
		}

		if (vw === 390) {
			// The server cannot be asked for its key: the switch still shows
			// this device's choice (review, 2026-11-21: it said "Not available yet").
			const keyless = (u) => u.pathname === "/api/push";
			await bo.ctx.route(keyless, (r) => (r.request().method() === "GET" ? r.abort() : r.continue()));
			await bo.p.reload();
			await bo.p.waitForFunction(() => document.querySelector('[data-section="notifications"]')?.querySelector(".push-toggle")?.dataset.state, null, { timeout: TIMEOUT });
			const st = await bo.p.evaluate(() => {
				const t = document.querySelector('[data-section="notifications"] .push-toggle');
				const b = t.querySelector('[data-setting="push"]');
				return { state: t.dataset.state, checked: b.getAttribute("aria-checked"), disabled: b.disabled, note: t.querySelector("p").textContent };
			});
			check("the key cannot be fetched: an on switch still shows on, and is not \"Not available yet\"", st.state === "on" && st.checked === "true" && !st.disabled && !/not available/i.test(st.note), st);
			await bo.ctx.unroute(keyless);

			// The app switched away (the page hidden): the invite comes as a
			// notification as well as to the page (review, 2026-11-21).
			const cyn = await login(`Cyn${vw}`);
			await befriend(cyn, bo);
			const frames = [];
			bo.p.on("websocket", (s) => s.url().endsWith("/live") && s.on("framesent", (f) => frames.push(String(f.payload))));
			await bo.p.goto(page("index.html"));
			await bo.p.locator(".site-menu .acct-me").waitFor({ state: "attached", timeout: TIMEOUT });
			await sleep(500); // the live socket is open
			check("the page tells the server it is in view and in use", frames.some((f) => /"t":"status"/.test(f) && /"visible":true/.test(f) && /"active":true/.test(f)), frames);
			await bo.p.evaluate(() => {
				Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
				document.dispatchEvent(new Event("visibilitychange"));
			});
			await sleep(300);
			check("…and when it is hidden", frames.some((f) => /"t":"vis"/.test(f) && /"visible":false/.test(f)), frames);
			const n0 = fake.to(`page-${vw}`).length;
			await call("POST", `/api/friends/${bo.id}/invite`, { token: cyn.token, body: { code: "343434", game: "neon-bid" } });
			await fake.waitFor(() => fake.to(`page-${vw}`).length > n0);
			const hm = fake.to(`page-${vw}`).at(-1);
			check("a hidden arcade page (app switched away): the device gets a notification…", fake.to(`page-${vw}`).length === n0 + 1 && hm?.payload?.code === "343434" && hm.payload.game === "Neon Bid", hm?.payload);
			check("…and the page has the invite for when it comes back", await bo.p.locator(".neon-invite[data-invite]", { hasText: "invited you to a party" }).waitFor({ state: "attached", timeout: TIMEOUT }).then(() => true, () => false));
			await bo.p.evaluate(() => document.querySelector(".neon-invite[data-invite] button")?.click()); // NOT NOW
		}

		// Bo closes the arcade (a blank tab); Asha invites from her party.
		await bo.p.goto("about:blank");
		check("(Bo's arcade closed: offline)", await offline(asha, bo));
		const before = fake.to(`page-${vw}`).length;
		// Connect 4 picked, MULTI-PLAYER: the party screen with its code.
		await asha.p.goto(page("?party", "&game=connect4"));
		await asha.p.locator("button", { hasText: "MULTI-PLAYER" }).click({ timeout: TIMEOUT });
		await asha.p.locator(".party-code-digits").waitFor({ timeout: TIMEOUT });
		const code = (await asha.p.locator(".party-code-digits").textContent()).replace(/\D/g, "");
		const inv = asha.p.locator(`.party-friend[data-friend="${bo.id}"] button:visible`, { hasText: "INVITE" }).first();
		await inv.click({ timeout: TIMEOUT });
		await asha.p.locator(".neon-toast", { hasText: `Invited ${bo.name}.` }).waitFor({ timeout: TIMEOUT });
		await fake.waitFor(() => fake.to(`page-${vw}`).length > before);
		const msg = fake.to(`page-${vw}`).at(-1);
		check("the party screen's INVITE reaches Bo's device, encrypted and signed", msg?.ok === true && msg.payload?.from?.name === asha.name && msg.payload.code === code && msg.payload.game === "Connect 4", msg?.error ?? msg?.payload);

		// Into the real service worker, as the push service would deliver it.
		const cdp = await bo.ctx.newCDPSession(bo.p);
		const regs = [];
		cdp.on("ServiceWorker.workerRegistrationUpdated", (e) => regs.push(...e.registrations));
		await cdp.send("ServiceWorker.enable");
		for (const end = Date.now() + 10_000; !regs.some((r) => r.scopeURL.startsWith(site.base)) && Date.now() < end; ) await sleep(100);
		const reg = regs.find((r) => r.scopeURL.startsWith(site.base));
		const worker = bo.ctx.serviceWorkers().find((x) => x.url().startsWith(site.base));
		check("(Bo's phone has the arcade's service worker)", !!reg && !!worker, regs);
		const shown = async () => worker.evaluate(async () => (await self.registration.getNotifications()).map((n) => ({ title: n.title, body: n.body, tag: n.tag, data: n.data })));
		// Deliver, wait for the worker's own showNotification to settle, and
		// only then ask getNotifications. Chrome loses a notification stored
		// while a getNotifications() is in flight (2026-11-25: the two calls
		// overlapping, 100 of 100 gone; one after the other, none), so polling
		// during a slow push lost it: the "[]" flake, 3 times in CI.
		await worker.evaluate(() => {
			self.__shows = 0;
			const show = ServiceWorkerRegistration.prototype.showNotification;
			ServiceWorkerRegistration.prototype.showNotification = function (...args) {
				return show.apply(this, args).finally(() => self.__shows++);
			};
		});
		const push = async (data) => {
			const n = await worker.evaluate(() => self.__shows);
			await cdp.send("ServiceWorker.deliverPushMessage", { origin: new URL(site.base).origin, registrationId: reg.registrationId, data });
			for (const end = Date.now() + 8000; (await worker.evaluate(() => self.__shows)) === n && Date.now() < end; ) await sleep(50);
			return shown();
		};
		let notes = await push(JSON.stringify(msg.payload));
		check(`push → a notification: "${asha.name} invited you to a party", the game as its body`, notes.length === 1 && notes[0].title === `${asha.name} invited you to a party` && notes[0].body === "Connect 4" && notes[0].tag === `invite:${asha.id}`, notes);
		notes = await push("not json");
		check("a payload it cannot read still shows a notification (userVisibleOnly)", notes.some((n) => n.title === "A friend invited you to a party" && n.tag === "invite:unknown"), notes);
		await worker.evaluate(async () => (await self.registration.getNotifications({ tag: "invite:unknown" })).forEach((n) => n.close()));

		// The tap, with no arcade page open: opens ./?invite=<Asha>.
		const tap = (which = `invite:${asha.id}`) =>
			worker.evaluate(async (tag) => {
				self.__opened = null;
				Object.defineProperty(self.clients, "openWindow", { configurable: true, value: async (u) => ((self.__opened = u), null) });
				const [n] = await self.registration.getNotifications({ tag });
				try {
					self.dispatchEvent(new NotificationEvent("notificationclick", { notification: n }));
				} catch {}
				await new Promise((r) => setTimeout(r, 500));
				return { tapped: !!n, opened: self.__opened, left: (await self.registration.getNotifications({ tag })).length };
			}, which);
		const t1 = await tap();
		check("tapped with the arcade closed: it opens the arcade at that invite, and the notification goes", t1.opened === `${site.base}/?invite=${encodeURIComponent(asha.id)}` && t1.left === 0, t1);
		// (Plus ?rs=: this page's room server is the test's wrangler.)
		await bo.p.goto(`${t1.opened ?? `${site.base}/?invite=${asha.id}`}&rs=${RS}`);
		const card = bo.p.locator(".neon-invite[data-invite]", { hasText: "invited you to a party" });
		check("…which shows the waiting invite with JOIN and NOT NOW", await card.waitFor({ timeout: TIMEOUT }).then(() => true, () => false));
		check("…JOIN for that party's code, and the address loses ?invite=", ((await card.locator("a", { hasText: "JOIN" }).getAttribute("href")) ?? "").endsWith(`#c=${code}`) && (await card.locator("button", { hasText: "NOT NOW" }).count()) === 1 && !bo.p.url().includes("invite="), bo.p.url());
		check("…on the screen", await inView(bo.p, ".neon-invite[data-invite]"));
		await floors(bo.p, ".neon-invite[data-invite]", "…the invite");

		// The tap with an arcade page open: that page shows it, nothing opens.
		await bo.p.evaluate(() => document.querySelector(".neon-invite[data-invite]")?.remove());
		await push(JSON.stringify(msg.payload));
		const t2 = await tap();
		check("tapped with an arcade page open: no new window…", t2.tapped && t2.opened === null, t2);
		check("…the open page shows the invite", await card.waitFor({ timeout: TIMEOUT }).then(() => true, () => false));
		await card.locator("button", { hasText: "NOT NOW" }).click();
		for (const end = Date.now() + 8000; Date.now() < end; await sleep(200)) if (!(await call("GET", "/api/invites", { token: bo.token })).body.invites?.length) break;
		await bo.p.goto(page("", `&invite=${encodeURIComponent(asha.id)}`));
		check("a notification tapped after its invite is gone says so", await bo.p.locator(".neon-toast", { hasText: "That invite has expired." }).waitFor({ timeout: TIMEOUT }).then(() => true, () => false));

		if (vw === 390) {
			// A group invitation (2026-12-11): its own notification, and its tap.
			const g = (await call("POST", "/api/groups", { token: asha.token, body: { name: "Lunch table" } })).body;
			await call("POST", `/api/groups/${g.id}/invites`, { token: asha.token, body: { to: [bo.id] } });
			const gPayload = JSON.stringify({ t: "group", group: { id: g.id, name: g.name }, from: { id: asha.id, name: asha.name }, at: Date.now() });
			const gTag = `group:${g.id}`;
			await bo.p.goto("about:blank");
			notes = (await push(gPayload)).filter((n) => n.tag === gTag);
			check(`a group invitation pushed → "${asha.name} invited you to Lunch table", "Tap to answer.", one per group`, notes.length === 1 && notes[0].title === `${asha.name} invited you to Lunch table` && notes[0].body === "Tap to answer.", notes);
			const g1 = await tap(gTag);
			check("tapped with the arcade closed: it opens the profile, and the notification goes", g1.opened === `${site.base}/?page=profile` && g1.left === 0, g1);
			await bo.p.goto(`${g1.opened ?? `${site.base}/?page=profile`}&rs=${RS}`);
			const gRow = bo.p.locator(`[data-section="friends"] [data-group-invite="${g.id}"]`);
			check("…whose Friends list has the invitation at the top, ACCEPT and DECLINE", (await gRow.waitFor({ timeout: TIMEOUT }).then(() => true, () => false)) && (await gRow.locator("button").allTextContents()).join() === "ACCEPT,DECLINE");
			await gRow.scrollIntoViewIfNeeded();
			check("…on the screen", await inView(bo.p, `[data-section="friends"] [data-group-invite="${g.id}"]`));
			await push(gPayload);
			const g2 = await tap(gTag);
			const gNotice = bo.p.locator(`.neon-invite[data-group-invite="${g.id}"]`);
			check("tapped with an arcade page open: no new window, the page shows it with ACCEPT and DECLINE", g2.tapped && g2.opened === null && (await gNotice.waitFor({ timeout: TIMEOUT }).then(() => true, () => false)) && (await gNotice.locator("button").allTextContents()).join() === "ACCEPT,DECLINE", g2);
			await gNotice.locator("button", { hasText: "DECLINE" }).click();
			await bo.p.locator(".neon-toast", { hasText: "Declined." }).waitFor({ timeout: TIMEOUT }).catch(() => {});
			await push(gPayload);
			await tap(gTag);
			check("…tapped after it was answered: says it has gone", await bo.p.locator(".neon-toast", { hasText: "That invitation has expired." }).waitFor({ timeout: TIMEOUT }).then(() => true, () => false));
		}

		if (vw === 390) {
			// "Today's <game> is ready" (2026-12-31): one notification, several games in one, its tap.
			await bo.p.goto("about:blank");
			const one = JSON.stringify({ t: "daily", games: ["lokeshmohanty/sudoku"], titles: ["Sudoku"] });
			notes = (await push(one)).filter((n) => n.tag === "daily");
			check(`a daily-ready push → "Today's Sudoku is ready", one tag`, notes.length === 1 && notes[0].title === "Today's Sudoku is ready" && notes[0].data?.game === "lokeshmohanty/sudoku", notes);
			const d1 = await tap("daily");
			check("tapped with the arcade closed: it opens that game, and the notification goes", d1.opened === `${site.base}/?game=lokeshmohanty%2Fsudoku` && d1.left === 0, d1);
			notes = (await push(JSON.stringify({ t: "daily", games: ["lokeshmohanty/sudoku", "lokeshmohanty/defuse"], titles: ["Sudoku", "Defuse"] }))).filter((n) => n.tag === "daily");
			check(`two games → one notification, "Today's Sudoku and Defuse are ready"`, notes.length === 1 && notes[0].title === "Today's Sudoku and Defuse are ready" && notes[0].data?.game === null, notes);
			notes = (await push(JSON.stringify({ t: "daily", games: ["lokeshmohanty/sudoku", "lokeshmohanty/defuse", "lokeshmohanty/tile-trail"], titles: ["Sudoku", "Defuse", "Tile Trail"] }))).filter((n) => n.tag === "daily");
			check(`three → "Today's Sudoku and 2 more are ready", replacing the one before`, notes.length === 1 && notes[0].title === "Today's Sudoku and 2 more are ready", notes);
			const d3 = await tap("daily");
			check("…tapped: the arcade itself", d3.opened === `${site.base}/` && d3.left === 0, d3);
			notes = (await push(JSON.stringify({ t: "daily", games: ["../evil"], titles: ["<b>x</b>"] }))).filter((n) => n.tag === "daily");
			check("a payload with an odd id is shown without it (no game to open)", notes.length === 1 && notes[0].data?.game === null, notes);
			await worker.evaluate(async () => (await self.registration.getNotifications({ tag: "daily" })).forEach((n) => n.close()));
			await bo.p.goto(page(""));
			await bo.p.waitForFunction(() => window.NeonArcade?.account?.me, null, { timeout: TIMEOUT });

			// The page side: Settings' switch, the server told, a played day, a YES that came back from sign-in.
			const mine = async () => (await w.sql(`SELECT ping_tz, ping_games, ping_played FROM push_subs WHERE account = '${bo.id}'`))[0][0];
			await bo.p.locator(".site-menu-btn").click();
			await bo.p.locator(".site-menu-item.acct-theme").click();
			const sw = bo.p.locator(".settings-daily [data-setting=daily-sudoku]");
			await sw.waitFor({ timeout: TIMEOUT });
			await bo.p.waitForFunction(() => !document.querySelector(".settings-daily [data-setting=daily-sudoku]").disabled, null, { timeout: TIMEOUT });
			check("Settings, signed in with notifications on: the Sudoku switch is off and can be turned on", (await sw.getAttribute("aria-checked")) === "false" && !(await sw.isDisabled()));
			await sw.click();
			let row1 = null;
			for (const end = Date.now() + 8000; Date.now() < end && !row1?.ping_games; await sleep(200)) row1 = await mine();
			check("turning it on tells the server: this device's zone and game", row1?.ping_games === '["sudoku"]' && row1.ping_tz === (await bo.p.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)), row1);
			check("…the switch shows it, and the choice is the device's (neon.dailyping)", (await sw.getAttribute("aria-checked")) === "true" && JSON.parse(await bo.p.evaluate(() => localStorage.getItem("neon.dailyping"))).sudoku === "yes");
			// A finished daily: no question any more for a game that is on, and the played day is told.
			const today = await bo.p.evaluate(() => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10));
			const asked = await bo.p.evaluate((d) => NeonArcade.dailyPing.prompt("lokeshmohanty/sudoku", { facts: { dailyDate: d } }, "Sudoku") === null, today);
			let row2 = null;
			for (const end = Date.now() + 8000; Date.now() < end && !row2?.ping_played?.includes(today); await sleep(200)) row2 = await mine();
			check("a daily finished while it is on: no question, and the played day goes to the server", asked && row2?.ping_played === JSON.stringify({ sudoku: today }), { asked, row2 });
			await sw.click();
			let row3 = row2;
			for (const end = Date.now() + 8000; Date.now() < end && row3?.ping_tz; await sleep(200)) row3 = await mine();
			check("turning it off: the server forgets it (and it is not asked again on the card)", row3?.ping_tz === null && row3.ping_games === null && JSON.parse(await bo.p.evaluate(() => localStorage.getItem("neon.dailyping"))).sudoku === "never", row3);
			await bo.p.evaluate(() => document.querySelector("dialog[open]")?.close());
			// Back from sign-in with the permission already given: no tap needed.
			await bo.p.evaluate(() => localStorage.setItem("neon.dailyping.pending", JSON.stringify({ game: "defuse", at: Date.now() })));
			await bo.p.reload();
			let row4 = null;
			for (const end = Date.now() + 10_000; Date.now() < end && !row4?.ping_games; await sleep(250)) row4 = await mine();
			check("a YES that went to sign in finishes by itself when the permission is already given", row4?.ping_games === '["defuse"]' && (await bo.p.evaluate(() => localStorage.getItem("neon.dailyping.pending"))) === null, row4);
			await bo.p.evaluate(() => NeonArcade.dailyPing.turnOff("defuse"));
			await bo.p.goto(page(""));
			await bo.p.waitForFunction(() => window.NeonArcade?.account?.me, null, { timeout: TIMEOUT });
		}

		let after = [];
		if (vw === 390) {
			await bo.p.evaluate(() => NeonArcade.account.signOut());
			for (const end = Date.now() + 8000; Date.now() < end; await sleep(200)) if (!(after = await rows(`account = '${bo.id}'`)).length) break;
			check("signing out: this device stops getting the account's invites", after.length === 0 && (await bo.p.evaluate(() => localStorage.getItem("test.pushsub"))) === null, after);
		} else {
			// The session ends elsewhere (expired, signed out on another
			// device): the next 401 forgets the device too (review, 2026-11-21).
			check("(the device is on, told as this account)", (await rows(`account = '${bo.id}'`)).length === 1 && ((await bo.p.evaluate(() => localStorage.getItem("neon.push.sent"))) ?? "").split(" ")[1] === bo.id);
			await call("POST", "/api/me/signout", { token: bo.token });
			// Watched from before the 401: the toast lasts 4.5 s, and the rows
			// below are read by starting wrangler, a second or more a read.
			const said = bo.p.locator(".neon-toast", { hasText: "party invites by notification are off" }).waitFor({ timeout: TIMEOUT }).then(() => true, () => false);
			await bo.p.evaluate(() => NeonArcade.account.api("/api/me").catch(() => {}));
			for (const end = Date.now() + 8000; Date.now() < end; await sleep(200)) if (!(after = await rows(`account = '${bo.id}'`)).length) break;
			check("a session that ended elsewhere (401): this device stops getting the account's invites", after.length === 0 && (await bo.p.evaluate(() => [localStorage.getItem("test.pushsub"), localStorage.getItem("neon.push")])).every((x) => x === null), after);
			check("…and says so", await said);
			await bo.p.goto(`${B}/auth/test?name=${encodeURIComponent(bo.name)}&uid=${encodeURIComponent(bo.name)}&back=${encodeURIComponent(page("index.html"))}`);
			const again = bo.p.locator(".neon-push-offer");
			check("signed in again: the offer comes back, once", await again.waitFor({ timeout: TIMEOUT }).then(() => true, () => false));
			await again.locator("button", { hasText: "NOT NOW" }).click();
			await bo.p.reload();
			await bo.p.locator(".site-menu .acct-me").waitFor({ state: "attached", timeout: TIMEOUT });
			await friendsLoaded(bo.p);
			check("…and not again after NOT NOW", (await bo.p.locator(".neon-push-offer").count()) === 0);
		}
		await asha.ctx.close();
		await bo.ctx.close();
	}
} catch (err) {
	check(`unexpected: ${err.message}`, false);
	console.log(err.stack);
} finally {
	await browser?.close();
	site?.stop();
	w.stop();
	fake.stop();
}

console.log(failures ? `\n${failures} push check(s) failed` : "\nall push checks passed");
process.exit(failures ? 1 : 0);
