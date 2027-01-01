// worker/api/daily.js — the account's copy of the arcade-wide day streak
// (lib/stats.js neon.daily; owner decision 2026-12-31: one streak per
// account, counting every game, shared by the account's devices).
//
//   GET /api/me/daily   { daily: { cur, best, last, freezes, froze? } | null }
//   PUT /api/me/daily   { daily } → { daily }: the kept streak. The one with
//                       the later `last` is kept (never replaced by an
//                       older day); on the same `last`, the larger cur; `best`
//                       is never lowered. The answer is what is kept, for the
//                       page to take.
//
// The device's word is taken (memory casual-not-competitive); only shape and
// size are checked. Column accounts.daily (migration 0012).

import { HttpError, body } from "./http.js";

const MAX_DAY = 1_000_000; // days since 1970: year 4700
const MAX_RUN = 100_000;
const int = (v, max) => Number.isInteger(v) && v >= 0 && v <= max;

/** A streak as kept: only the known fields, each an in-range integer; null when it is not one. Pure. */
export function cleanDaily(d) {
	if (!d || typeof d !== "object" || Array.isArray(d)) return null;
	if (!int(d.last, MAX_DAY) || !int(d.cur, MAX_RUN) || !int(d.best, MAX_RUN)) return null;
	const out = { cur: d.cur, best: Math.max(d.best, d.cur), last: d.last, freezes: int(d.freezes, 2) ? d.freezes : 0 };
	if (int(d.froze, MAX_DAY)) out.froze = d.froze;
	return out;
}

/** The kept streak when `mine` (held) and `theirs` (sent) meet. Pure. */
export function mergeDaily(mine, theirs) {
	const a = cleanDaily(mine);
	const b = cleanDaily(theirs);
	if (!a || !b) return a ?? b;
	const win = b.last !== a.last ? (b.last > a.last ? b : a) : b.cur > a.cur || (b.cur === a.cur && b.best > a.best) ? b : a;
	return { ...win, best: Math.max(a.best, b.best) };
}

const parse = (text) => {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
};
const heldBy = async (env, id) => cleanDaily(parse((await env.DB.prepare("SELECT daily FROM accounts WHERE id = ?").bind(id).first())?.daily));

export async function getDaily(env, me) {
	return { daily: await heldBy(env, me.id) };
}

export async function putDaily(env, me, request) {
	const b = await body(request, 2048);
	const sent = cleanDaily(b.daily);
	if (!sent) throw new HttpError(400, "daily is { cur, best, last, freezes } (whole numbers)");
	// Compare-and-set on what was read: two devices PUTting at once never lose the later day.
	for (let attempt = 0; attempt < 5; attempt++) {
		const row = await env.DB.prepare("SELECT daily FROM accounts WHERE id = ?").bind(me.id).first();
		const held = row?.daily ?? null;
		const kept = mergeDaily(parse(held), sent);
		const text = JSON.stringify(kept);
		if (text === JSON.stringify(cleanDaily(parse(held)))) return { daily: kept };
		const r = await env.DB.prepare("UPDATE accounts SET daily = ? WHERE id = ? AND daily IS ?").bind(text, me.id, held).run();
		if (r.meta?.changes) return { daily: kept };
	}
	throw new HttpError(409, "busy: try again");
}
