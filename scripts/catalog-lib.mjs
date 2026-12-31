// scripts/catalog-lib.mjs — turning game.json manifests into the scripts the
// site loads. Shared by build-catalog.mjs (first-party, committed) and
// fetch-community.mjs (pinned outside repos, generated at deploy).

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { categoriesOf, validateContributor, validateManifest } from "./manifest.mjs";

/**
 * Catalog entries for manifest files. `owner` namespaces community ids
 * (<owner>/<id>); `root` is the site root paths are made relative to.
 * Throws with every problem listed when any manifest is invalid.
 */
/**
 * `{ poster, webm, mp4 }` beside a preview, for those that exist on disk. The
 * preview is a gif (an outside repo's preview.gif, with twins made at deploy
 * by preview-media.mjs) or the poster itself (`<name>.webp`: the arcade's
 * own games, which keep no gif since 2026-11-15).
 */
function previewTwins(file, dir, preview) {
	if (typeof preview !== "string" || !/\.(gif|webp)$/i.test(preview)) return {};
	const out = {};
	for (const [key, ext] of [["poster", ".webp"], ["webm", ".webm"], ["mp4", ".mp4"]]) {
		const rel = preview.replace(/\.(gif|webp)$/i, ext);
		if (existsSync(join(dirname(file), rel))) out[key] = dir + rel;
	}
	return out;
}

export function catalogEntries(files, root) {
	const games = [];
	const errors = [];
	for (const { file, owner, repo: registered } of files) {
		let m;
		try {
			m = JSON.parse(readFileSync(file, "utf8"));
		} catch (err) {
			errors.push(`${relative(root, file)}: ${err.message}`);
			continue;
		}
		const problems = validateManifest(m);
		if (problems.length) {
			errors.push(`${relative(root, file)}: ${problems.join("; ")}`);
			continue;
		}
		const dir = relative(root, dirname(file)).split("\\").join("/") + "/";
		games.push({
			id: owner ? `${owner}/${m.id}` : m.id,
			name: m.name,
			blurb: m.blurb ?? "",
			// The portal's card: a title in ordinary case and a longer pitch.
			title: m.title ?? m.name,
			description: m.description ?? m.blurb ?? "",
			shape: m.shape ?? "free",
			seats: m.seats,
			players: m.players ?? null,
			bots: m.bots !== false && m.kind !== "shared",
			local: m.kind === "local",
			// Bot seats may be people on the host's phone (the quick table's PERSON): true (the
			// game plays them), "open" or "private" (the platform does); omitted when not.
			...([true, "open", "private"].includes(m.sameDevice) && m.bots !== false ? { sameDevice: m.sameDevice } : {}),
			kind: m.kind,
			// No player colours, so no colour picker (lib/party.js hasColors); omitted when it has them.
			...(m.colors === false || m.kind === "shared" ? { colors: false } : {}),
			tags: m.tags ?? [],
			categories: categoriesOf(m),
			// The rules (Markdown, in the folder): shown on a first visit and behind "?".
			...(m.rules ? { rules: m.rules } : {}),
			// Achievements and records, checked on this device after each result
			// (lib/records.js; docs/platform.md "Achievements and records").
			...(m.achievements?.length ? { achievements: m.achievements } : {}),
			...(m.records?.length ? { records: m.records } : {}),
			preview: m.preview ? dir + m.preview : null,
			// Its poster and video twins (scripts/preview-media.mjs), when made.
			...previewTwins(file, dir, m.preview),
			path: dir,
			entry: m.entry,
			app: m.app ?? null,
			// SDK v2 (docs/sdk-v2.md): the protocol runtime, and a WASM game's module.
			sdk: 2,
			runtime: m.runtime ?? "js",
			...(m.wasm ? { wasm: m.wasm } : {}),
			// The host's options on the pre-game page, and the turn timer (docs/sdk-v2.md "Options").
			...(m.options?.length ? { options: m.options } : {}),
			...(m.turnTimer === true ? { turnTimer: true } : {}),
			...(m.botLevels === true ? { botLevels: true } : {}),
			...(m.state === "managed" ? { state: "managed", ...(m.tick ? { tick: m.tick, viewRate: m.viewRate ?? Math.min(15, m.tick) } : {}), ...(m.opts ? { opts: m.opts } : {}) } : {}),
			ownColours: !!m.ownColours,
			author: m.author,
			repo: registered ?? m.repo,
			community: !!owner,
		});
	}
	const seen = new Set();
	for (const g of games) {
		if (seen.has(g.id)) errors.push(`duplicate game id: ${g.id}`);
		seen.add(g.id);
	}
	if (errors.length) throw new Error(errors.join("\n"));
	return games;
}

/**
 * A contributor's card, from registry/<login>/main.json — required, with a
 * name, for a registered repo (one with a `commit`): the login is the repo
 * owner's, the rest is theirs to say. Throws when missing or invalid.
 */
export function contributorEntry(login, repo, data, commit = null, branch = null) {
	if (commit && !data) throw new Error(`no registry/${login}/main.json — every registered repo's owner has a contributor card (CONTRIBUTING.md, "Your card on the Contributors page")`);
	if (data) {
		const problems = validateContributor(data, { registered: !!commit });
		if (problems.length) throw new Error(`registry/${login}/main.json: ${problems.join("; ")}`);
	}
	return {
		login,
		repos: [repo],
		// The pinned commit of each listed repo, for "Propose update" (lib/propose.js).
		pins: commit ? { [repo]: commit } : {},
		// The branch a pin follows, when not the default (lib/propose.js branchOf).
		...(branch ? { branches: { [repo]: branch } } : {}),
		name: data?.name ?? null,
		bio: data?.bio ?? null,
		location: data?.location ?? null,
		links: data?.links ?? [],
	};
}

/**
 * The classic script that registers `games`: listed ones append to CATALOG,
 * `listed: false` ones (the SDK's other examples) to UNLISTED, playable by
 * address but on no list.
 */
export function catalogScript(games, { file, source, contributors = [] }) {
	const listed = games.filter((g) => g.listed !== false);
	const unlisted = games.filter((g) => g.listed === false);
	return `// ${file} — GENERATED by ${source}; do not edit.
// Framed games' manifests. Registering here only lists a game: its code
// loads into a sandboxed frame when picked (lib/bridge.js). CONTRIBUTORS is
// each repo owner's card (registry/<owner>/main.json), for the Contributors view.

window.NeonArcade = window.NeonArcade || {};
NeonArcade.CONTRIBUTORS = (NeonArcade.CONTRIBUTORS || []).concat(${JSON.stringify(contributors, null, "\t")});
NeonArcade.CATALOG = (NeonArcade.CATALOG || []).concat(${JSON.stringify(listed, null, "\t")});${
		unlisted.length
			? `
NeonArcade.UNLISTED = (NeonArcade.UNLISTED || []).concat(${JSON.stringify(unlisted, null, "\t")});`
			: ""
	}
// The party registers them; the portal only reads CATALOG to draw its cards.
for (const def of [...NeonArcade.CATALOG, ...(NeonArcade.UNLISTED || [])].filter((c) => ${JSON.stringify(games.map((g) => g.id))}.includes(c.id))) {
	NeonArcade.registerFramedGame?.({ ...def, base: new URL(def.path, document.baseURI).href });
}
`;
}
