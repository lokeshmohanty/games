// src/main.tsx — the arcade's one page (docs/spa.md).
//
// The shell's libraries are the same framework-free files they always were
// (lib/*.js hang off window.NeonArcade; the game frames inline lib/theme.css
// and lib/styles.css),
// imported here in the order the old pages loaded them. theme.js and the
// shared CSS are not among them: index.html links them as-is, so the saved
// theme applies before the first paint and the frames share the same files. The community catalog is fetched at
// deploy (scripts/fetch-community.mjs), so it is loaded at run time, after
// the libraries it registers its games with.
import "../lib/pwa.js";
import "../lib/errors.js";
import "../lib/load.js";
import "../lib/qr.js";
import "../lib/names.js";
import "../lib/net.js";
import "../lib/room-join.js";
import "../lib/games.js";
import "../lib/game-filter.js";
import "../lib/lobby.js";
import "../lib/stats.js";
import "../lib/account.js";
import "../lib/solo-boards.js";
import "../lib/records.js";
import "../lib/history.js";
import "../lib/retention.js";
import "../lib/account-ui.js";
import "../lib/push.js";
import "../lib/daily-ping.js";
import "../lib/markdown.js";
import "../lib/rules.js";
import "../lib/party.js";
import "../lib/bridge.js";
import "../lib/sdk-managed.js";
import "../lib/sdk-host.js";
import "../lib/catalog.js";
import "../lib/changes.js";
import "../lib/home.js";
import "../lib/nav.js";
import { render } from "solid-js/web";
import App from "./App";
import { navigate, plainVisit, viewOf } from "./router";
import changes from "./changes.json";
import released from "../registry/released.json";
import external from "./external.json";

// For the shell's vanilla code: it is one page now (lib/lobby.js, party.js,
// portal.js).
const NA = (window as any).NeonArcade;
NA.shell = true;
NA.shellView = (href: string) => viewOf(new URL(href, location.href));
NA.navigate = (href: string) => navigate(href);
// Recent Changes' entries: the nav's dot, My Games' notes, the page
// (lib/changes.js). The newest date as before, for anything reading it.
NA.CHANGES = changes;
NA.changesLatest = changes[0]?.date ?? null;
// The day each game joined the arcade: All Games' New Games (lib/portal.js).
NA.RELEASED = released;
// Other sites' games: All Games' External Games and their player (lib/portal.js,
// lib/external.js; docs/external-games.md).
NA.EXTERNAL = external;

/** A classic script, once (the community catalog: generated, not bundled). */
const script = (src: string) =>
	new Promise<void>((done) => {
		const s = document.createElement("script");
		s.src = src;
		s.onload = s.onerror = () => done(); // absent until fetched: nothing breaks
		document.head.append(s);
	});

// Drawn at once, the catalogs behind: holding the first paint for the
// community catalog (and a lazy portal chunk) took cold FCP from 0.47 s to
// 1.21 s (perf, 2026-11-15). The party waits for them (App: `catalogs`): it
// needs every game registered. ?dev= (lib/bridge.js) registers its game first.
// The first render paints before the catalogs count as in: index.html
// preloads the community catalog, so it is often here at once, and the party
// then mounted and built the game's frame in one run of already-settled
// promises, holding the first paint back to ~1.1 s (perf, 2026-11-16). One
// frame, or 100 ms at most (a hidden tab draws none).
const painted = () =>
	new Promise<void>((done) => {
		requestAnimationFrame(() => setTimeout(done, 0));
		setTimeout(done, 100);
	});
export const catalogs: Promise<void> = Promise.all([script("community/catalog.js"), painted()])
	.then(() => NA.devGame)
	.then(() => {
		NA.portal?.draw?.(); // the community games' cards, on a portal already drawn
	});
NA.catalogs = catalogs;
// What's new (src/WhatsNew.tsx): after the first paint and the catalogs,
// and its chunk only when this page load landed on a plain visit with the
// setting on and something unseen.
// The welcome-back sheet (lib/home.js: 7+ days since the last visit) is the
// same sheet with What's new's entries in it, so the two never stack.
const visit = NA.home.visit();
const plain = plainVisit(new URL(NA.landing ?? location.href));
if (plain) NA.home.stamp(); // only a plain home visit counts as a visit (a deep link does not use up the welcome)
catalogs.then(() => {
	const C = NA.changes;
	const plan = NA.home.sheetPlan({ plain, away: visit.away, popup: C?.popup(), unseen: C?.unseen().length ?? 0 });
	if (!plan.open) return;
	import("./WhatsNew")
		.then((m) => m.openWhatsNew({ welcome: plan.welcome, last: visit.last }))
		.catch((err) => NA.reportError?.("chunk", err)); // a chunk gone since a deploy: next time
});
const app = document.getElementById("app")!;
app.replaceChildren(); // the static first frame (index.html) goes
render(() => <App />, app);
// The boot watch (index.html): the app started.
NA.booted?.();
