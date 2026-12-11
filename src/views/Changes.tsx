// src/views/Changes.tsx — Recent Changes: what changed for players, newest
// first, by day (Lokesh, 2026-12-08; docs/index.md "Recent Changes").
//
// The entries are src/changes.json, written by hand in players' words as
// each change ships — never generated from commits. Since 2026-12-11
// (Lokesh: "easy to take in at a glance"): Today, Yesterday, then dates;
// each entry its subject (the game's poster and name, or Arcade) and its
// kind (New, Improved, Fixed); **bold** words as <strong>, built as text
// (lib/changes.js segments), never HTML. A filter (`&about=` in the
// address, so it can be linked): Arcade, My Games, or one game, collection
// or maker. What is shown is seen (lib/changes.js markSeen): the nav's dot
// and My Games' notes go; what was new when the page opened stays marked
// for this visit.
import { createEffect, createMemo, createSignal, For, onMount, Show } from "solid-js";
import "./changes.css";

const A = (window as any).NeonArcade;
const C = A.changes;

type Kind = "new" | "improved" | "fixed";
type Change = { date: string; game: string | null; kind?: Kind; text: string };
type About = { type: string; value: string | null } | null;

const KIND: Record<Kind, string> = { new: "New", improved: "Improved", fixed: "Fixed" };

export default function Changes() {
	// Game titles, collections and makers come with the catalogs (the community one loads after the first paint).
	const [catalogs, setCatalogs] = createSignal(0);
	const all: Change[] = C.list();
	const [about, setAbout] = createSignal<About>(C.parseAbout(new URLSearchParams(location.search).get("about")));
	// New when the page opened: marked for this visit, though seen from now on.
	const fresh = new Set(all.filter((c) => C.isNew(c)));

	const titleOf = (id: string): string => C.extOf(id)?.title ?? C.gameOf(id)?.title ?? C.gameOf(id)?.name ?? id;
	const shown = createMemo(() => {
		catalogs();
		const a = about();
		const my = C.mine();
		return all.filter((c) => C.matches(c, a, my));
	});
	const days = createMemo(() => {
		const out: [string, Change[]][] = [];
		for (const c of shown()) {
			const last = out[out.length - 1];
			if (last && last[0] === c.date) last[1].push(c);
			else out.push([c.date, [c]]);
		}
		return out;
	});
	// The select's choices: only the games, collections and makers some entry is about.
	const choices = createMemo(() => {
		catalogs();
		const games = new Map<string, string>();
		const cols = new Set<string>();
		const by = new Set<string>();
		for (const c of all) {
			const s = C.subject(c);
			if (s.game) games.set(s.game, titleOf(s.game));
			if (s.collection) cols.add(s.collection);
			if (s.by) by.add(s.by);
		}
		const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" });
		return {
			games: [...games].sort((a, b) => byName(a[1], b[1])),
			cols: [...cols].sort((a, b) => (a === "external" ? 1 : b === "external" ? -1 : byName(a, b))),
			by: [...by].sort(byName),
		};
	});
	const colName = (repo: string) => (repo === "external" ? "External Games" : repo);
	/** The select's value: a game, collection or maker filter, else "". */
	const picked = () => {
		const a = about();
		return a && ["game", "collection", "by"].includes(a.type) ? (C.aboutParam(a) as string) : "";
	};
	/** Is the filter in the address one the select lists (else it gets its own option)? */
	const listed = () => {
		const ch = choices();
		return [...ch.games.map((g) => `game:${g[0]}`), ...ch.cols.map((r) => `collection:${r}`), ...ch.by.map((b) => `by:${b}`)].includes(picked());
	};
	/** "about Ludo", for the line over a filtered list. */
	const aboutText = () => {
		const a = about();
		if (!a) return "";
		if (a.type === "platform") return "about the arcade itself";
		if (a.type === "mine") return "about games in My Games";
		if (a.type === "game") return `about ${titleOf(a.value!)}`;
		if (a.type === "collection") return `from ${colName(a.value!)}`;
		return `about games by @${a.value}`;
	};

	// What is on screen now is seen.
	const seen = () => A.nav.changesSeen?.(about() ? shown() : true);
	function choose(next: About) {
		setAbout(next);
		const u = new URL(location.href);
		const p = C.aboutParam(next);
		if (p) u.searchParams.set("about", p);
		else u.searchParams.delete("about");
		try {
			history.replaceState(history.state, "", u);
		} catch {}
		seen();
	}
	let pick!: HTMLSelectElement;
	// After its options: a value set before they exist is lost.
	createEffect(() => {
		choices();
		listed();
		pick.value = picked();
	});

	const chip = (type: "platform" | "mine", label: string) => (
		<button
			type="button"
			class="filter-chip"
			data-about={type}
			aria-pressed={about()?.type === type ? "true" : "false"}
			onClick={() => choose(about()?.type === type ? null : { type, value: null })}
		>
			{label}
		</button>
	);
	const words = (text: string) => <For each={C.segments(text)}>{(s: { text: string; bold: boolean }) => (s.bold ? <strong>{s.text}</strong> : s.text)}</For>;
	/** An entry's subject: the game's poster (or emoji) and name, a link to it; or Arcade. */
	const subjectOf = (c: Change) => {
		if (!c.game)
			return (
				<span class="changes-arcade">
					<img class="changes-thumb changes-icon" src="assets/icon.svg" alt="" />
					<span class="changes-name">Arcade</span>
				</span>
			);
		const id = c.game;
		const ext = C.extOf(id);
		const tab = ext?.mode === "tab";
		const href = ext ? (tab ? ext.url : `./?${new URLSearchParams({ page: "external", id: ext.id })}`) : `./?game=${encodeURIComponent(id)}`;
		return (
			<a class="changes-game" href={href} target={tab ? "_blank" : undefined} rel={tab ? "noopener noreferrer" : undefined}>
				<Show
					when={!ext && catalogs() >= 0 && C.gameOf(id)?.poster}
					fallback={
						<span class="changes-thumb changes-glyph" aria-hidden="true">
							{ext?.emoji ?? ([...titleOf(id)][0] ?? "?").toUpperCase()}
						</span>
					}
				>
					{(src) => <img class="changes-thumb" src={src()} alt="" loading="lazy" onError={(e) => e.currentTarget.remove()} />}
				</Show>
				<span class="changes-name">{catalogs() >= 0 && titleOf(id)}</span>
			</a>
		);
	};

	onMount(() => {
		A.nav.draw();
		seen();
		A.catalogs?.then(() => {
			setCatalogs((n) => n + 1);
			seen(); // a collection's or a maker's games may be more now
		});
	});
	return (
		<>
			<nav class="site-nav" data-nav data-page="changes" />
			<main class="view-changes">
				<h1>Recent Changes</h1>
				<p class="muted">What's new and different when you play, newest first.</p>
				<div class="changes-filter" role="group" aria-label="Show changes about">
					{chip("platform", "Arcade")}
					{chip("mine", "My Games")}
					<select ref={pick} class="filter-sort changes-pick" aria-label="Changes about a game, a collection or who made it" onChange={(e) => choose(C.parseAbout(e.currentTarget.value))}>
						<option value="">Any game</option>
						<Show when={picked() && !listed()}>
							<option value={picked()}>{aboutText()}</option>
						</Show>
						<optgroup label="Games">
							<For each={choices().games}>{([id, title]) => <option value={`game:${id}`}>{title}</option>}</For>
						</optgroup>
						<optgroup label="Collections">
							<For each={choices().cols}>{(repo) => <option value={`collection:${repo}`}>{colName(repo)}</option>}</For>
						</optgroup>
						<optgroup label="Made by">
							<For each={choices().by}>{(login) => <option value={`by:${login}`}>@{login}</option>}</For>
						</optgroup>
					</select>
					<Show when={about()}>
						<button type="button" class="filter-clear" onClick={() => choose(null)}>
							CLEAR
						</button>
					</Show>
				</div>
				<Show when={about()}>
					<p class="changes-count" aria-live="polite">
						{shown().length
							? `${shown().length} change${shown().length === 1 ? "" : "s"} ${aboutText()}.`
							: about()?.type === "mine"
								? "Nothing about your games yet. ★ a game, or play one, to follow its changes here."
								: `Nothing ${aboutText()} yet.`}
					</p>
				</Show>
				<For each={days()}>
					{([date, list]) => (
						<section class="changes-day">
							<h2>{C.dayLabel(date)}</h2>
							<ul>
								<For each={list}>
									{(c) => (
										<li class="changes-item" classList={{ "is-new": fresh.has(c) }} data-game={c.game ?? ""} data-kind={c.kind ?? ""}>
											<div class="changes-head">
												{subjectOf(c)}
												<Show when={c.kind}>
													<span class="changes-kind" data-kind={c.kind}>
														{KIND[c.kind!]}
													</span>
												</Show>
												<Show when={fresh.has(c)}>
													<span class="changes-new">New to you</span>
												</Show>
											</div>
											<p class="changes-text">{words(c.text)}</p>
										</li>
									)}
								</For>
							</ul>
						</section>
					)}
				</For>
			</main>
		</>
	);
}
