// worker/api/errors.js — error reports from the arcade's pages (Lokesh,
// 2026-12-11: our own Worker, no third-party service).
//
//   POST /api/errors   { kind, message, stack, page, build, sw, ua,
//                        standalone, online, fatal, healing, game }
//                      → { ok: true }. No sign-in, and none is read: a
//                      report carries no account, no address, no id.
//
// The page (index.html's first script, lib/errors.js) strips query strings,
// fragments and long tokens, keeps one report per kind of error a session
// and 20 a day per device, and sends nothing when "Send error reports" is
// off. This end does not trust that: every field is typed and clipped here,
// URLs lose their query and fragment again, and anything token-like goes.
// Charged to the sender's address like every write (IpGate `api`,
// worker/api/index.js), before it touches D1.
//
// Kept in D1 `kv` (no migration) as a ring: `err:n` counts reports, and
// report n is `err:<n mod ERRORS_KEEP>`, so the table holds at most
// ERRORS_KEEP of them, a newer one writing over the oldest. The hourly cron
// also drops any older than ERRORS_TTL_MS (scheduledSnapshot, index.js).
// Read with `just errors` (wrangler d1 execute --remote): there is no route
// that reads them, so there is nothing to guard.

import { HttpError, body, now } from "./http.js";

/** How many reports are kept; the oldest go first. */
export const ERRORS_KEEP = 500;
/** And for how long at most. */
export const ERRORS_TTL_MS = 30 * 24 * 3600_000;

const KINDS = new Set(["error", "rejection", "chunk", "sw-install", "boot", "frame", "view"]);

/** Query strings, fragments and token-like runs out of `s`, at most `max` characters. */
export function scrub(s, max) {
	if (typeof s !== "string") return null;
	const out = s
		.replace(/([a-z][\w+.-]*:\/\/[^\s?#)"'`]*)[?#][^\s)"'`]*/gi, "$1")
		.replace(/[A-Za-z0-9_-]{32,}/g, "…")
		.slice(0, max);
	return out || null;
}

const word = (s, re, max) => (typeof s === "string" && s.length <= max && re.test(s) ? s : null);

export async function postError(env, request) {
	const b = await body(request, 4096);
	if (!KINDS.has(b.kind)) throw new HttpError(400, `kind is one of ${[...KINDS].join(", ")}`);
	const report = {
		at: now(),
		kind: b.kind,
		message: scrub(b.message, 300),
		stack: scrub(b.stack, 1500),
		page: word(b.page, /^[a-z-]{1,24}$/, 24),
		build: word(b.build, /^[\w.-]{1,60}$/, 60),
		sw: word(b.sw, /^[\w.-]{1,60}$/, 60),
		ua: word(b.ua, /^[\w .]{1,40}$/, 40),
		game: word(b.game, /^[\w/-]{1,80}$/, 80),
		standalone: b.standalone === true,
		online: b.online !== false,
		fatal: b.fatal === true,
		healing: b.healing === true,
	};
	const keep = Number(env.ERRORS_KEEP ?? ERRORS_KEEP);
	const row = await env.DB.prepare(
		"INSERT INTO kv (k, v) VALUES ('err:n', '1') ON CONFLICT (k) DO UPDATE SET v = CAST(v AS INTEGER) + 1 RETURNING v",
	).first();
	const n = Number(row?.v ?? 1);
	await env.DB.prepare("INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v")
		.bind(`err:${n % keep}`, JSON.stringify(report))
		.run();
	return { ok: true };
}

/** The cron: reports older than ERRORS_TTL_MS go. */
export async function sweepErrors(env, t = now()) {
	await env.DB.prepare("DELETE FROM kv WHERE k LIKE 'err:%' AND k != 'err:n' AND json_extract(v, '$.at') < ?")
		.bind(t - Number(env.ERRORS_TTL_MS ?? ERRORS_TTL_MS))
		.run();
}

/** Tests only (AUTH_TEST=1, loopback host): every report kept, newest first. */
export async function listErrors(env) {
	const { results } = await env.DB.prepare("SELECT k, v FROM kv WHERE k LIKE 'err:%' AND k != 'err:n' ORDER BY json_extract(v, '$.at') DESC, k DESC").all();
	return { errors: results.map((r) => ({ slot: r.k, ...JSON.parse(r.v) })) };
}
