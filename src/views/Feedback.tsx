// src/views/Feedback.tsx — Feedback & Suggestions: to GitHub, pre-filled
// (Lokesh, 2026-12-11). The page is lib/feedback-page.js's vanilla DOM,
// styled as the profile is (profile.css).
import { createEffect, on, onCleanup, onMount } from "solid-js";
import { currentUrl, currentView } from "../router";
import "../../lib/feedback-page.js";
import "./profile.css";
import "./feedback.css";

const A = (window as any).NeonArcade;

export default function Feedback() {
	let main!: HTMLElement;
	let stop: (() => void) | undefined;
	createEffect(
		on(
			() => currentUrl().search,
			() => {
				if (currentView() !== "feedback") return;
				stop?.();
				stop = A.feedbackPage.mount(main);
			},
		),
	);
	onMount(() => A.nav.draw());
	onCleanup(() => stop?.());
	return (
		<>
			<nav class="site-nav" data-nav data-page="feedback" />
			<main class="view-profile view-feedback" ref={main}>
				<h1>Feedback &amp; Suggestions</h1>
				<div data-feedback />
			</main>
		</>
	);
}
