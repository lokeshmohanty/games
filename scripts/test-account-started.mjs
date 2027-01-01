// scripts/test-account-started.mjs — lib/account.js with no browser: a reload keeps who was
// seated as a match began (sessionStorage), so the reloaded reporter's digest (`roster`, `left`,
// `seats`) is the same as the others' and the server does not void the match for disagreement.

import { readFileSync } from "node:fs";

const mem = () => {
	const m = new Map();
	return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
};
const local = mem();
const session = mem(); // survives the "reload" below, as a tab's does
local.setItem("neon.token", "t");
const reports = [];
const calls = [];
let failures = 0;
const check = (label, ok, detail = "") => {
	console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${!ok && detail ? ` — ${detail}` : ""}`);
	if (!ok) failures++;
};

const realFetch = globalThis.fetch;
const src = readFileSync(new URL("../lib/account.js", import.meta.url), "utf8").replace(/^\s*import[^\n]*\n/gm, "");
/** A fresh page (its in-memory state lost), over the same tab storage. */
async function page() {
	globalThis.window = globalThis;
	globalThis.NeonArcade = { isBotId: (id) => String(id).startsWith("bot_"), stats: undefined };
	globalThis.localStorage = local;
	globalThis.sessionStorage = session;
	globalThis.location = { search: "", hash: "", pathname: "/", href: "http://localhost/" };
	globalThis.history = { state: null, replaceState() {} };
	Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true });
	globalThis.addEventListener = () => {};
	globalThis.document = { visibilityState: "visible", addEventListener() {}, hasFocus: () => true, querySelector: () => null };
	globalThis.WebSocket = undefined;
	globalThis.fetch = async (url, init = {}) => {
		const path = String(url).replace(/^https?:\/\/[^/]+/, "");
		if (path === "/api/match/report") reports.push(JSON.parse(init.body));
		if (path === "/api/match/start") calls.push(`${init.method ?? "GET"} ${init.body ?? ""}`);
		const body = path === "/api/me" ? { id: "acct_me", name: "Me", identities: [] } : path.startsWith("/api/me/favs") ? { favs: [] } : path.startsWith("/api/me/shortcuts") ? { shortcuts: [] } : { pending: true };
		return { ok: true, status: 200, json: async () => body };
	};
	new Function(src)();
	await NeonArcade.account.load();
	return NeonArcade;
}

const members = { me: { acct: { id: "acct_me" } }, pal: { acct: { id: "acct_pal" } } };
const room = (gone = []) => ({ isHost: () => false, getMember: (id) => (gone.includes(id) ? null : members[id]), getRun: () => "RUN", selfId: "me", closed: false });
const result = { kind: "duel", ranking: [["me"], ["pal"]], match: 1 };

console.log("\naccount: a reload keeps who was seated as the match began");
{
	const A = await page();
	A.account.matchStart("g", { room: room(), seats: ["me", "pal"], kind: "duel", match: 1 });
	// The party lost pal (left for good) and the page reloads: the new page starts the same match again.
	const B = await page();
	B.account.matchStart("g", { room: room(["pal"]), seats: ["me"], kind: "duel", match: 1 });
	B.onResult({ game: "g", run: "RUN", result, room: room(["pal"]) });
	await new Promise((r) => setTimeout(r, 20));
	const rep = reports.at(-1);
	check("the reloaded reporter still names the leaver and the seats as they began", !!rep && JSON.stringify(rep.left) === '["pal"]' && rep.seats === 2 && rep.roster.pal === "acct_pal" && rep.roster.me === "acct_me", JSON.stringify(rep));
}

console.log("\naccount: a kept start seeds only the same numbered match, and is not withdrawn by a party that closed");
{
	session.removeItem("neon.started");
	const A = await page();
	A.account.matchStart("u", { room: room(), seats: ["me", "pal"], kind: "duel", match: null });
	const B = await page();
	B.account.matchStart("u", { room: room(["pal"]), seats: ["me"], kind: "duel", match: null });
	B.onResult({ game: "u", run: "RUN", result: { kind: "duel", ranking: [["me"], ["pal"]] }, room: room(["pal"]) });
	await new Promise((r) => setTimeout(r, 20));
	check("an unnumbered match (match null) is never seeded from the page before: nothing to report", !reports.some((x) => x.game === "u"), JSON.stringify(reports.filter((x) => x.game === "u")));

	session.removeItem("neon.started");
	const C = await page();
	C.account.matchStart("e", { room: room(), seats: ["me", "pal"], kind: "duel", match: 1 });
	C.account.matchEnd("e", { decided: false, room: room() }); // END GAME: posted, withdrawn
	const C2 = await page();
	C2.account.matchStart("e", { room: room(["pal"]), seats: ["me"], kind: "duel", match: 1 });
	C2.onResult({ game: "e", run: "RUN", result: { kind: "duel", ranking: [["me"], ["pal"]], match: 1 }, room: room(["pal"]) });
	await new Promise((r) => setTimeout(r, 20));
	check("a game taken down undecided and started again in the same run and match is not seeded from the first", !reports.some((x) => x.game === "e"), JSON.stringify(reports.filter((x) => x.game === "e")));

	session.removeItem("neon.started");
	const D = await page();
	D.account.matchStart("p", { room: room(), seats: ["me", "pal"], kind: "duel", match: 1 });
	calls.length = 0;
	const D2 = await page(); // reloaded, has not taken its match up again
	D2.account.partyGone();
	check("partyGone does not withdraw a start kept from before a reload and not taken up again", !calls.some((c) => c.startsWith("DELETE")), calls.join(" | "));
	D2.account.matchStart("p", { room: room(), seats: ["me", "pal"], kind: "duel", match: 1 });
	calls.length = 0;
	D2.account.partyGone();
	check("…but one taken up again in this page is withdrawn as before", calls.some((c) => c.startsWith("DELETE")), calls.join(" | "));
}
globalThis.fetch = realFetch;
if (failures) {
	console.error(`\n${failures} account check(s) failed`);
	process.exit(1);
}
console.log("\nall account checks passed");
process.exit(0); // heartbeat and retry timers would keep it alive
