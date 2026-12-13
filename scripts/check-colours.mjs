// scripts/check-colours.mjs — no colour is named outside lib/theme.css.
//
// Every page, the shared styles, the SDK's helpers and every game read the
// theme's tokens (CSS var(--…)) or NeonArcade.palette() (canvas), so a theme
// change reaches all of it and the arcade looks like one thing (Lokesh,
// 2026-11-13: "make them uniform"). A literal — #hex, rgb(), hsl(), oklch() —
// anywhere else fails this check, unless its line says `theme-exempt` and why
// (a QR code stays black on white for the camera).
//
// And the theme's own pairs read: in every block of lib/theme.css that sets
// them, text on a fill (--on-accent on --accent, --on-accent-2 on
// --accent-2: the buttons) and the inks on the page and its surface hold
// WCAG's 4.5:1. Neon's white on magenta was 3.14:1 (2026-12-13, the
// TODAY'S PUZZLE button).
//
//   node scripts/check-colours.mjs [extra dirs…]   e.g. ../web-games

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(import.meta.url), "../..");
const COLOUR = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch)\(\s*\d/;
const SKIP = new Set(["lib/theme.css", "lib/catalog.js"]);

function* files(dir) {
	for (const name of readdirSync(dir)) {
		if (name.startsWith(".") || name === "node_modules" || name === "dist" || name.startsWith("dist-") || name === "community" || name === "worker" || name === "scripts" || name === "assets") continue;
		const p = join(dir, name);
		if (statSync(p).isDirectory()) yield* files(p);
		else if (/\.(css|html|js)$/.test(name) && !/^test-/.test(name)) yield p;
	}
}

const roots = [ROOT, ...process.argv.slice(2).map((d) => resolve(d))];
const found = [];
for (const root of roots) {
	for (const f of files(root)) {
		const rel = relative(root, f);
		if (root === ROOT && SKIP.has(rel)) continue;
		readFileSync(f, "utf8")
			.split("\n")
			.forEach((line, i) => {
				if (line.includes("theme-exempt")) return;
				// The browser-chrome colour before the theme script runs.
				if (/<meta name="theme-color"/.test(line)) return;
				// HTML entities (&#8592;) are characters, not colours.
				const text = line.replace(/&#\d+;/g, "");
				if (COLOUR.test(text)) found.push(`${relative(ROOT, f)}:${i + 1}: ${line.trim().slice(0, 100)}`);
			});
	}
}
if (found.length) {
	console.error(`colours named outside lib/theme.css (use a token, or mark the line theme-exempt):\n  ${found.join("\n  ")}`);
	process.exit(1);
}
console.log(`no stray colours in ${roots.length} tree(s)`);

// ------------------------------------------------- the theme's pairs, 4.5:1

/** WCAG relative luminance of a #rrggbb or an oklch(L C H) token; null for anything else. */
function luminance(v) {
	const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
	let rgb;
	let m = /^#([0-9a-f]{6})$/i.exec(v.trim());
	if (m) rgb = [0, 2, 4].map((i) => lin(parseInt(m[1].slice(i, i + 2), 16) / 255));
	else if ((m = /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/.exec(v.trim()))) {
		// OKLCH → OKLab → linear sRGB (Björn Ottosson's matrices), clipped to the gamut.
		const [L, C, H] = m.slice(1).map(Number);
		const a = C * Math.cos((H * Math.PI) / 180);
		const b = C * Math.sin((H * Math.PI) / 180);
		const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
		const n = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
		const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
		rgb = [4.0767416621 * l - 3.3077115913 * n + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * n - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * n + 1.707614701 * s].map((x) => Math.min(1, Math.max(0, x)));
	} else return null;
	return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}
const contrast = (x, y) => {
	const [hi, lo] = [luminance(x), luminance(y)].sort((p, q) => q - p);
	return (hi + 0.05) / (lo + 0.05);
};

const PAIRS = [["on-accent", "accent"], ["on-accent-2", "accent-2"], ["ink", "bg"], ["ink", "surface"], ["ink-2", "bg"], ["ink-2", "surface"]];
const theme = readFileSync(join(ROOT, "lib/theme.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const weak = [];
let blocks = 0;
for (const [, sel, body] of theme.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
	const tokens = Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((x) => [x[1], x[2]]));
	if (!PAIRS.every(([f, g]) => tokens[f] && tokens[g])) continue;
	blocks++;
	for (const [f, g] of PAIRS) {
		if (luminance(tokens[f]) == null || luminance(tokens[g]) == null) weak.push(`${sel.trim()}: --${f} on --${g} is not a colour this check reads (${tokens[f]} / ${tokens[g]})`);
		else if (contrast(tokens[f], tokens[g]) < 4.5) weak.push(`${sel.trim().replace(/\s+/g, " ")}: --${f} on --${g} is ${contrast(tokens[f], tokens[g]).toFixed(2)}:1`);
	}
}
if (!blocks || weak.length) {
	console.error(blocks ? `theme pairs under 4.5:1 (lib/theme.css):\n  ${weak.join("\n  ")}` : "no theme block in lib/theme.css sets the pairs");
	process.exit(1);
}
console.log(`every theme's pairs at 4.5:1 or more (${blocks} blocks, ${PAIRS.length} pairs each)`);
