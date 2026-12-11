// src/views/ChangeEntry.tsx — one Recent Changes entry as players see it:
// its subject (the game's poster and name, a link to it; or Arcade), its
// kind (New, Improved, Fixed), "New to you" when asked, and its words with
// **bold** as <strong>, built as text (lib/changes.js segments), never HTML.
// Shared by Recent Changes (src/views/Changes.tsx) and the What's new sheet
// (src/WhatsNew.tsx), so the two never drift apart.
import { For, Show, type Accessor } from "solid-js";
import "./changes.css";

const A = (window as any).NeonArcade;
const C = A.changes;

export type Kind = "new" | "improved" | "fixed";
export type Change = { date: string; game: string | null; kind?: Kind; text: string };

export const KIND: Record<Kind, string> = { new: "New", improved: "Improved", fixed: "Fixed" };

/** A game's name: an External Game's title, the catalog's, its manifest's, else its id. */
export const titleOf = (id: string): string => C.extOf(id)?.title ?? C.gameOf(id)?.title ?? C.gameOf(id)?.name ?? id;

const words = (text: string) => <For each={C.segments(text)}>{(s: { text: string; bold: boolean }) => (s.bold ? <strong>{s.text}</strong> : s.text)}</For>;

/** An entry's subject: the game's poster (or emoji) and name, a link to it; or Arcade. `catalogs` ticks as they load. */
function Subject(props: { c: Change; catalogs: Accessor<number> }) {
	const c = props.c;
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
				when={!ext && props.catalogs() >= 0 && C.gameOf(id)?.poster}
				fallback={
					<span class="changes-thumb changes-glyph" aria-hidden="true">
						{ext?.emoji ?? ([...titleOf(id)][0] ?? "?").toUpperCase()}
					</span>
				}
			>
				{(src) => <img class="changes-thumb" src={src()} alt="" loading="lazy" onError={(e) => e.currentTarget.remove()} />}
			</Show>
			<span class="changes-name">{props.catalogs() >= 0 && titleOf(id)}</span>
		</a>
	);
}

/** The inside of an entry's <li class="changes-item">: subject and kind over the words. */
export function ChangeEntry(props: { c: Change; catalogs: Accessor<number>; fresh?: boolean }) {
	return (
		<>
			<div class="changes-head">
				<Subject c={props.c} catalogs={props.catalogs} />
				<Show when={props.c.kind}>
					<span class="changes-kind" data-kind={props.c.kind}>
						{KIND[props.c.kind!]}
					</span>
				</Show>
				<Show when={props.fresh}>
					<span class="changes-new">New to you</span>
				</Show>
			</div>
			<p class="changes-text">{words(props.c.text)}</p>
		</>
	);
}
