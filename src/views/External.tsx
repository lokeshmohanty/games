// src/views/External.tsx — another site's game, framed over the whole screen
// (./?page=external&id=<id>; External Games, Lokesh 2026-12-10;
// docs/external-games.md).
//
// lib/external.js draws and runs it (the frame, the control pill, Fit / 1:1,
// full screen, the offline word); this view mounts it, and again for another
// id. No site nav: the pill's ← Arcade is the way back.
import { createEffect, on, onCleanup, onMount } from "solid-js";
import "../../lib/external.js";
import { currentUrl, viewOf } from "../router";
import "./external.css";

const A = (window as any).NeonArcade;

export default function External() {
	let main!: HTMLElement;
	let off: () => void = () => {};
	// The site, and a party lobby's link to open it at (lib/party.js; checked there again).
	const id = () => {
		const u = currentUrl();
		return viewOf(u) === "external" ? `${u.searchParams.get("id") ?? ""}\n${u.searchParams.get("join") ?? ""}` : null;
	};
	const open = (key: string) => {
		const [site, join] = key.split("\n");
		off = A.external.mount(main, site, join || null);
	};
	onMount(() => open(id() ?? "\n"));
	// Another site named while this one shows (Back, a link): the same view, mounted again.
	createEffect(
		on(
			id,
			(next, prev) => {
				if (next === null || next === prev) return;
				off();
				open(next);
			},
			{ defer: true },
		),
	);
	onCleanup(() => off());
	return <main class="view-external" ref={main} />;
}
