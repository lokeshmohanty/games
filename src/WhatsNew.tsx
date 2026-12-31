// src/WhatsNew.tsx — "What's new": the Recent Changes this device has not
// seen, in a sheet, when the arcade is opened (Lokesh, 2026-12-11: "When a
// user opens the website, show a popup of the recent changes (if any), and
// don't show it to first-time users. On by default, can be turned off in
// settings."; docs/index.md "Recent Changes").
//
// src/main.tsx decides whether to open it, cheaply, once the first paint and
// the catalogs are in: the setting is on (lib/changes.js popup), this page
// load landed on a plain visit (src/router.ts plainVisit: a tabbed page, no
// game, party, invite, sign-in or search in the address), and something is
// unseen. Only then is this chunk loaded. A first visit has seen everything
// so far (lib/changes.js), so a first-time player never gets it.
//
// The entries are drawn as on Recent Changes (src/views/ChangeEntry.tsx),
// those about a game in My Games first, at most SHOW of them and "+N more".
// GOT IT, ✕, Esc, a tap outside or following a game's link: everything is
// seen, as when Recent Changes is opened, so it does not come back. SEE ALL
// opens Recent Changes, which marks them seen itself (and marks them "New
// to you" for that visit).
//
// The welcome-back sheet (Lokesh, 2026-12-31; lib/home.js welcomeDue: 7 or
// more days since the last visit) is this same sheet, never a second one:
// "Welcome back!", the daily puzzles waiting, your best day streak, and the
// top 3 changes since the last visit (the unseen ones, else those dated since
// it). When both would show, this is the one sheet.
import { For, Show } from "solid-js";
import { render } from "solid-js/web";
import { currentView, navigate, PLAIN_VIEWS } from "./router";
import { ChangeEntry, type Change } from "./views/ChangeEntry";

const A = (window as any).NeonArcade;
const SHOW = 6;
const WELCOME_SHOW = 3;
/** The games with a daily puzzle (their ids), in the order they are listed. */
export const DAILY_GAMES = ["lokeshmohanty/sudoku", "lokeshmohanty/five-letters", "lokeshmohanty/pixel-logic", "lokeshmohanty/tile-trail", "lokeshmohanty/defuse"];

/** A local date as the changes' ISO day. */
const isoDay = (ms: number) => {
	const d = new Date(ms);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/**
 * Open the sheet, unless the page moved on, or another sheet or dialog, or
 * a friend request or group invitation waiting for an answer (lib/account-ui.js
 * .neon-invite: a tapped group-invite notification opens ./?page=profile),
 * is up meanwhile.
 */
export function openWhatsNew({ welcome = false, last = null as number | null } = {}) {
	if (!PLAIN_VIEWS.includes(currentView()) || document.querySelector("dialog[open], .neon-invite")) return;
	let all: Change[] = A.changes.unseen();
	// A welcome-back sheet with nothing unseen still tells what changed since the last visit.
	if (welcome && !all.length && last != null) all = (A.changes.list() as Change[]).filter((c) => c.date >= isoDay(last));
	if (!all.length && !welcome) return;
	const shown = all.slice(0, welcome ? WELCOME_SHOW : SHOW);
	const more = all.length - shown.length;
	const daily = welcome
		? DAILY_GAMES.map((id) => A.getGame?.(id) ?? (A.CATALOG ?? []).find((g: any) => g.id === id)).filter(Boolean)
		: [];
	const best: number = welcome ? (A.stats?.daily?.().best ?? 0) : 0;

	const { dialog, body } = A.accountUi.sheet(welcome ? "Welcome back!" : "What's new");
	if (welcome) dialog.classList.add("welcome-sheet");
	dialog.classList.add("whatsnew-sheet");
	const title = dialog.querySelector(".neon-sheet-head h2");
	title.id = "whatsnew-title";
	dialog.setAttribute("aria-labelledby", title.id);
	let leaving = false;
	let gotIt!: HTMLButtonElement;
	const foot = document.createElement("div");
	foot.className = "whatsnew-foot";
	dialog.append(foot);

	const disposeBody = render(
		() => (
			<>
				<Show when={welcome}>
					<Show when={daily.length}>
						<p class="neon-sheet-text whatsnew-lead">Today's daily puzzles are waiting:</p>
						<div class="welcome-dailies" onClick={() => dialog.close()}>
							<For each={daily}>
								{(g: any) => (
									<a class="welcome-daily" data-daily={g.id} href={A.portal.tapLink(g)}>
										{g.title}
									</a>
								)}
							</For>
						</div>
					</Show>
					<Show when={best > 0}>
						<p class="neon-sheet-text welcome-best" data-welcome="best">
							Your best streak: 🔥 {best} {best === 1 ? "day" : "days"}
						</p>
					</Show>
				</Show>
				<Show when={shown.length}>
					<p class="neon-sheet-text whatsnew-lead">Since you were last here:</p>
					{/* A game's link goes to its table: the sheet goes with it. */}
					<ul class="whatsnew-list" onClick={(e) => (e.target as Element).closest("a") && dialog.close()}>
						<For each={shown}>
							{(c) => (
								<li class="changes-item" data-game={c.game ?? ""} data-kind={c.kind ?? ""}>
									<ChangeEntry c={c} catalogs={() => 1} />
								</li>
							)}
						</For>
					</ul>
					<Show when={more > 0}>
						<p class="whatsnew-more">+{more} more</p>
					</Show>
				</Show>
			</>
		),
		body,
	);
	const disposeFoot = render(
		() => (
			<>
				<Show when={shown.length}>
					<button
						type="button"
						class="neon-btn neon-btn--accent"
						data-whatsnew="all"
						onClick={() => {
							leaving = true;
							dialog.close();
							navigate("./?page=changes");
						}}
					>
						SEE ALL
					</button>
				</Show>
				<button ref={gotIt} type="button" class="neon-btn" data-whatsnew="ok" onClick={() => dialog.close()}>
					GOT IT
				</button>
			</>
		),
		foot,
	);
	dialog.addEventListener("close", () => {
		if (!leaving) A.nav.changesSeen?.(true);
		disposeBody();
		disposeFoot();
	});
	gotIt.focus();
}
