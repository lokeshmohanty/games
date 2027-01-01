// src/views/HomeTop.tsx — the top of the home screen (Lokesh, 2026-12-31;
// docs/platform.md "The home screen's retention"):
//   the day streak   "🔥 6 days", with "❄ 1" beside it while a freeze is
//                    held, and once, "A freeze kept your streak" when one was
//                    spent (lib/stats.js nextDaily). Nothing at 0.
//   CONTINUE         "Continue Sudoku · 3 min ago": the one unfinished game
//                    this device can really resume (lib/home.js), ✕ to dismiss.
// Both are read from localStorage, synchronously, in the same pass that draws
// the page, so neither moves what is already on screen.
import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";

const A = (window as any).NeonArcade;

export default function HomeTop() {
	const [tick, setTick] = createSignal(0);
	onMount(() => {
		const off = A.stats?.onChange?.(() => setTick((n) => n + 1));
		A.catalogs?.then(() => setTick((n) => n + 1)); // the catalogs name the game
		// Another tab finished or saved a game: the tile follows its store.
		const onStorage = () => setTick((n) => n + 1);
		addEventListener("storage", onStorage);
		// A page left open: the flame reads the clock, so it is read again when the tab comes back
		// and at the next local midnight, when a missed day may have ended the streak.
		const visible = () => document.visibilityState === "visible";
		const onVisible = () => {
			if (!visible()) return;
			ackNote();
			setTick((n) => n + 1);
		};
		document.addEventListener("visibilitychange", onVisible);
		let midnight: ReturnType<typeof setTimeout>;
		const armMidnight = () => {
			const now = new Date();
			const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
			midnight = setTimeout(() => (setTick((n) => n + 1), armMidnight()), next.getTime() - now.getTime());
		};
		armMidnight();
		// The freeze note is said once, to someone looking: not consumed in a background tab.
		ackNote();
		onCleanup(() => (off?.(), removeEventListener("storage", onStorage), document.removeEventListener("visibilitychange", onVisible), clearTimeout(midnight)));
	});
	const daily = createMemo(() => (tick(), A.stats?.daily?.() ?? { cur: 0, freezes: 0, froze: false }));
	// The freeze message is said once: kept for this view, and acknowledged now.
	const [froze] = createSignal<boolean>(!!daily().froze);
	const ackNote = () => {
		if (froze() && document.visibilityState === "visible") A.stats?.ackFreeze?.();
	};
	const offer = createMemo(() => {
		tick();
		const known = (id: string) => {
			const g = A.getGame?.(id);
			return !!g && (g.local || g.bots);
		};
		const o = A.home?.current(known);
		return o ? { ...o, game: A.getGame(o.id) } : null;
	});
	const dismissed = () => (offer(), setTick((n) => n + 1));
	return (
		<>
			<Show when={daily().cur > 0}>
				<div class="home-streak" data-streak role="status">
					<span class="home-streak-flame" data-flame>
						<span aria-hidden="true">🔥</span> {daily().cur} {daily().cur === 1 ? "day" : "days"}
					</span>
					<Show when={daily().freezes > 0}>
						<span class="home-streak-freeze" data-freeze role="img" aria-label={`${daily().freezes} streak ${daily().freezes === 1 ? "freeze" : "freezes"}`} title="Streak freezes: one keeps your streak through a missed day. You earn one every 7 days in a row, and hold up to 2.">
							<span aria-hidden="true">❄</span> {daily().freezes}
						</span>
					</Show>
					<Show when={froze()}>
						<span class="home-streak-note" data-froze>
							A freeze kept your streak
						</span>
					</Show>
				</div>
			</Show>
			<Show when={offer()}>
				{(o) => (
					<div class="continue-tile" data-continue={o().id}>
						<a class="continue-open" href={A.portal.tapLink(o().game)}>
							<span class="continue-line">
								<span class="continue-title">Continue {o().game.title}</span>
								<span class="continue-ago"> · {A.home.ago(o().at)}</span>
							</span>
							<span class="continue-then" data-then>
								Then tap {o().then} in the game
							</span>
						</a>
						<button
							type="button"
							class="continue-x"
							aria-label={`Dismiss: continue ${o().game.title}`}
							onClick={() => (A.home.dismiss(o()), dismissed())}
						>
							✕
						</button>
					</div>
				)}
			</Show>
		</>
	);
}
