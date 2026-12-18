// External Games (src/external.json; docs/external-games.md): other sites'
// games listed at the bottom of All Games. Each one an id, a title, an https
// address, how it opens (framed here, or a new tab), the screen it wants, a
// one-line blurb, an optional note, an optional signin (and passkey): nothing
// else, and no id a game of the arcade's own (worker/api/games.js) already
// has. A site a party can play together declares its lobby links: `join`,
// `joinUrl`.
import { readFileSync } from "node:fs";
import { GAMES } from "../worker/api/games.js";

const list = JSON.parse(readFileSync(new URL("../src/external.json", import.meta.url), "utf8"));
const KEYS = ["id", "title", "url", "mode", "orientation", "emoji", "blurb", "note", "join", "joinUrl", "signin", "passkey"];
const bad = [];
const ids = new Set();
const line = (s, max) => typeof s === "string" && s.trim() === s && s.length > 0 && s.length <= max && !/[\n\r]/.test(s);
for (const [i, x] of list.entries()) {
	const at = `entry ${i} (${x?.id ?? "-"})`;
	if (!/^[a-z0-9][a-z0-9-]*$/.test(x.id ?? "")) bad.push(`${at}: id is not lower-case letters, digits and dashes`);
	if (ids.has(x.id)) bad.push(`${at}: id listed twice`);
	ids.add(x.id);
	if (x.id in GAMES) bad.push(`${at}: "${x.id}" is a game the arcade lists itself`);
	if (!line(x.title, 40)) bad.push(`${at}: title is not one short line`);
	let url = null;
	try {
		url = new URL(x.url);
	} catch {}
	if (url?.protocol !== "https:") bad.push(`${at}: url is not an https address`);
	if (!["frame", "tab"].includes(x.mode)) bad.push(`${at}: mode is "frame" or "tab"`);
	if (!["landscape", "any"].includes(x.orientation)) bad.push(`${at}: orientation is "landscape" or "any"`);
	if (!line(x.blurb, 90)) bad.push(`${at}: blurb is not one line of 90 characters at most`);
	if ("note" in x && !line(x.note, 60)) bad.push(`${at}: note is not one line of 60 characters at most`);
	if ("emoji" in x && !line(x.emoji, 8)) bad.push(`${at}: emoji is not one short string`);
	// A site whose sign-in works only on its own site: what it signs in with.
	if ("signin" in x && (!line(x.signin, 30) || x.mode !== "frame")) bad.push(`${at}: signin is one short line (what the site signs in with), on a framed site only`);
	if ("passkey" in x && (x.passkey !== true || !("signin" in x))) bad.push(`${at}: passkey is true, beside signin, or left out`);
	// A party lobby's link (lib/party.js joinLink): an anchored pattern on the
	// site's own https host, and the address a bare lobby id fills in, which it takes.
	if ("join" in x || "joinUrl" in x) {
		let re = null;
		try {
			re = new RegExp(x.join);
		} catch {}
		if (!re || !x.join.startsWith("^https://") || !x.join.endsWith("$")) bad.push(`${at}: join is not a pattern anchored ^https://…$`);
		else if (url && !x.join.startsWith(`^https://${url.hostname.replace(/\./g, "\\.")}/`)) bad.push(`${at}: join is not on the site's own host (${url?.hostname})`);
		if (typeof x.joinUrl !== "string" || !x.joinUrl.includes("{id}")) bad.push(`${at}: joinUrl is the join address with {id} for the lobby`);
		else if (re && !re.test(x.joinUrl.replace("{id}", "AbC123"))) bad.push(`${at}: joinUrl with a lobby id does not pass its own join pattern`);
	}
	for (const k of Object.keys(x)) if (!KEYS.includes(k)) bad.push(`${at}: unknown key "${k}" (only ${KEYS.join(", ")})`);
}
if (!list.length) bad.push("no entries");
if (bad.length) {
	console.error("src/external.json:\n  " + bad.join("\n  "));
	process.exit(1);
}
console.log(`external: ${list.length} sites, ${list.filter((x) => x.mode === "frame").length} framed, ${list.filter((x) => x.mode === "tab").length} in a new tab`);
