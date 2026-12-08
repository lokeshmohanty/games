// Recent Changes (src/changes.json): every entry a real day, newest first, a
// game the arcade lists (worker/api/games.js) or none, and words to show.
import { readFileSync } from "node:fs";
import { GAMES } from "../worker/api/games.js";

const changes = JSON.parse(readFileSync(new URL("../src/changes.json", import.meta.url), "utf8"));
const bad = [];
let prev = "9999-12-31";
for (const [i, c] of changes.entries()) {
	const at = `entry ${i} (${c.date} ${c.game ?? "-"})`;
	if (!/^\d{4}-\d{2}-\d{2}$/.test(c.date) || Number.isNaN(Date.parse(c.date))) bad.push(`${at}: date is not YYYY-MM-DD`);
	if (c.date > prev) bad.push(`${at}: newer than the entry above it (newest first)`);
	prev = c.date;
	if (c.game !== null && !(c.game in GAMES)) bad.push(`${at}: "${c.game}" is not a game the arcade lists`);
	if (typeof c.text !== "string" || !c.text.trim()) bad.push(`${at}: no text`);
	if (Object.keys(c).some((k) => !["date", "game", "text"].includes(k))) bad.push(`${at}: only date, game and text`);
}
if (!changes.length) bad.push("no entries");
if (bad.length) {
	console.error("src/changes.json:\n  " + bad.join("\n  "));
	process.exit(1);
}
console.log(`changes: ${changes.length} entries, newest ${changes[0].date}`);
