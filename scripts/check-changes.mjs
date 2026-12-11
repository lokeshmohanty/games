// Recent Changes (src/changes.json): every entry a real day, newest first, a
// game the arcade lists (worker/api/games.js), an External Game
// ("ext:<id>", src/external.json) or none, a kind if any (new | improved |
// fixed), and words to show — **bold** in pairs, and nothing that looks
// like HTML (the page builds text, never markup: lib/changes.js segments).
import { readFileSync } from "node:fs";
import { GAMES } from "../worker/api/games.js";

const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const changes = read("../src/changes.json");
const EXTERNAL = new Set(read("../src/external.json").map((x) => x.id));
const KINDS = ["new", "improved", "fixed"];
const KEYS = ["date", "game", "kind", "text"];

/** What is wrong with an entry's words, or null. Pure; checked itself below. */
function textProblem(text) {
	if (typeof text !== "string" || !text.trim()) return "no text";
	if (/<\/?[a-z!]/i.test(text)) return "looks like HTML (write plain words; **bold** is the only mark)";
	const marks = text.match(/\*\*/g)?.length ?? 0;
	if (marks % 2) return "a ** without its pair";
	if (/\*\*\*|\*\*\s*\*\*/.test(text)) return "empty or nested ** marks";
	if ([...text.matchAll(/\*\*([^*]+)\*\*/g)].some((m) => m[1].trim() !== m[1])) return "bold that starts or ends with a space";
	if (/(^|[^*])\*([^*]|$)/.test(text.replace(/\*\*[^*]+\*\*/g, ""))) return "a single * (only **bold** is a mark)";
	return null;
}

const bad = [];
let prev = "9999-12-31";
for (const [i, c] of changes.entries()) {
	const at = `entry ${i} (${c.date} ${c.game ?? "-"})`;
	if (!/^\d{4}-\d{2}-\d{2}$/.test(c.date) || Number.isNaN(Date.parse(c.date))) bad.push(`${at}: date is not YYYY-MM-DD`);
	if (c.date > prev) bad.push(`${at}: newer than the entry above it (newest first)`);
	prev = c.date;
	const ext = typeof c.game === "string" && c.game.match(/^ext:(.+)$/);
	if (ext ? !EXTERNAL.has(ext[1]) : c.game !== null && !(c.game in GAMES)) bad.push(`${at}: "${c.game}" is not a game the arcade lists (or ext:<id> of src/external.json)`);
	if ("kind" in c && !KINDS.includes(c.kind)) bad.push(`${at}: kind is one of ${KINDS.join(", ")}`);
	const why = textProblem(c.text);
	if (why) bad.push(`${at}: ${why}`);
	if (Object.keys(c).some((k) => !KEYS.includes(k))) bad.push(`${at}: only ${KEYS.join(", ")}`);
}
if (!changes.length) bad.push("no entries");

// The checker itself: what it must refuse, and what it must let through.
const refuse = ["<img src=x onerror=alert(1)>", "a **b", "***x***", "** x**", "a *b* c", "</b>"];
const allow = ["plain", "**ADD A GAME** on My Games", "5 < 6 and 7 > 3", "**a** and **b c**"];
for (const t of refuse) if (!textProblem(t)) bad.push(`check-changes: should refuse ${JSON.stringify(t)}`);
for (const t of allow) if (textProblem(t)) bad.push(`check-changes: should allow ${JSON.stringify(t)} (${textProblem(t)})`);

if (bad.length) {
	console.error("src/changes.json:\n  " + bad.join("\n  "));
	process.exit(1);
}
console.log(`changes: ${changes.length} entries, newest ${changes[0].date}`);
