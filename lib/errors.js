// lib/errors.js — error reports: their setting, and what the service worker
// says (Lokesh, 2026-12-11; docs/accounts.md "What is stored").
//
// The reporting itself is index.html's first script, so it works when the
// app's code never arrives: NeonArcade.reportError(kind, err, extra),
// NeonArcade.errorReports.on() / set(on), NeonArcade.booted() and
// NeonArcade.recover() (the boot watch). Reports go to our own Worker
// (worker/api/errors.js), never anyone else's. This file adds:
//
//   NeonArcade.errors.picker()   "Send error reports", On / Off, for the
//                                Settings sheet (lib/nav.js); per device, on
//                                unless turned off (localStorage "neon.errors")
//   sw.js's failed installs      {t:"neon-sw-error"} from the worker, reported
//                                as "sw-install"
//
// Other reports come from where things fail: App.tsx (a view's chunk),
// src/main.tsx (What's new's chunk), lib/sdk-host.js (a game's frame).

window.NeonArcade = window.NeonArcade || {};

(() => {
	const R = () => NeonArcade.errorReports;

	function picker() {
		const box = document.createElement("div");
		box.className = "theme-picker settings-picker";
		const draw = () => {
			const r = document.createElement("div");
			r.className = "theme-row settings-row-wide";
			r.setAttribute("role", "group");
			r.setAttribute("aria-label", "Send error reports");
			const name = document.createElement("span");
			name.className = "settings-label";
			name.textContent = "Send error reports";
			r.append(name);
			for (const [text, on] of [["On", true], ["Off", false]]) {
				const b = document.createElement("button");
				b.type = "button";
				b.className = "theme-choice";
				b.dataset.setting = `errors-${on ? "on" : "off"}`;
				b.textContent = text;
				b.setAttribute("aria-pressed", String((R()?.on() ?? true) === on));
				b.onclick = () => {
					R()?.set(on);
					draw();
				};
				r.append(b);
			}
			const hint = document.createElement("p");
			hint.className = "share-hint settings-hint";
			hint.textContent = "When something breaks, tell the arcade what went wrong: no name, no account, nothing you typed.";
			box.replaceChildren(r, hint);
		};
		draw();
		return box;
	}

	NeonArcade.errors = { picker };

	if ("serviceWorker" in navigator) {
		navigator.serviceWorker.addEventListener("message", (e) => {
			if (e.data?.t === "neon-sw-error") NeonArcade.reportError?.("sw-install", String(e.data.message ?? "install failed"));
		});
		// Messages wait for this (or for the page to load) before they arrive.
		navigator.serviceWorker.startMessages?.();
	}
})();
