// src/views/Changes.tsx — Recent Changes: what changed for players, newest
// first, by day (Lokesh, 2026-12-08; docs/index.md "Recent Changes").
//
// The entries are src/changes.json, written by hand in players' words as
// each change ships — never generated from commits. Opening the page marks
// them seen: the nav's dot goes (lib/nav.js `changesSeen`).
import { createSignal, For, onMount, Show } from "solid-js";
import changes from "../changes.json";
import "./changes.css";

const A = (window as any).NeonArcade;

type Change = { date: string; game: string | null; text: string };

/** "2026-12-08" as "8 December 2026", read as a calendar day (no time zone shift). */
const dayName = (iso: string) => {
	const [y, m, d] = iso.split("-").map(Number);
	return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
};

export default function Changes() {
	// Game titles come with the catalogs (the community one loads after the first paint).
	const [catalogs, setCatalogs] = createSignal(0);
	const titleOf = (id: string) => A.CATALOG?.find((g: any) => g.id === id)?.title ?? A.getGame?.(id)?.name ?? null;
	const days: [string, Change[]][] = [];
	for (const c of changes as Change[]) {
		const last = days[days.length - 1];
		if (last && last[0] === c.date) last[1].push(c);
		else days.push([c.date, [c]]);
	}
	onMount(() => {
		A.nav.draw();
		A.nav.changesSeen?.();
		A.catalogs?.then(() => setCatalogs((n) => n + 1));
	});
	return (
		<>
			<nav class="site-nav" data-nav data-page="changes" />
			<main class="view-changes">
				<h1>Recent Changes</h1>
				<p class="muted">What's new and different when you play, newest first.</p>
				<For each={days}>
					{([date, list]) => (
						<section class="changes-day">
							<h2>{dayName(date)}</h2>
							<ul>
								<For each={list}>
									{(c) => (
										<li data-game={c.game ?? ""}>
											<Show when={c.game && catalogs() >= 0 && titleOf(c.game)}>
												{(title) => (
													<a class="changes-game" href={`./?game=${encodeURIComponent(c.game!)}`}>
														{title()}
													</a>
												)}
											</Show>
											<span class="changes-text">{c.text}</span>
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
