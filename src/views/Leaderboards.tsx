// src/views/Leaderboards.tsx — the boards of your groups (Lokesh,
// 2026-12-11; the Daily tab, the public solo boards, 2026-12-31). The page
// is lib/leaderboards.js's vanilla DOM, drawing with lib/group-board.js (the
// same board a group's page shows) and lib/solo-boards-ui.js, styled
// as the profile is (profile.css).
import { createEffect, on, onCleanup, onMount } from "solid-js";
import { currentUrl, currentView } from "../router";
import "../../lib/board-names.js";
import "../../lib/group-board.js";
import "../../lib/solo-boards-ui.js";
import "../../lib/leaderboards.js";
import "./profile.css";
import "./leaderboards.css";

const A = (window as any).NeonArcade;

export default function Leaderboards() {
	let main!: HTMLElement;
	let stop: (() => void) | undefined;
	createEffect(
		on(
			() => currentUrl().search,
			() => {
				if (currentView() !== "leaderboards") return;
				stop?.();
				stop = A.leaderboardsPage.mount(main);
			},
		),
	);
	onMount(() => A.nav.draw());
	onCleanup(() => stop?.());
	return (
		<>
			<nav class="site-nav" data-nav data-page="leaderboards" />
			<main class="view-profile view-leaderboards" ref={main}>
				<h1>Leaderboards</h1>
				<div data-leaderboards />
			</main>
		</>
	);
}
