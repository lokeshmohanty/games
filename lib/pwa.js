// lib/pwa.js — register the service worker and offer an install button.
//
// Deliberately harmless when it cannot do its job: without a secure context
// (a plain http:// LAN address) there is no service worker, so this quietly
// does nothing and the page works exactly as it did before.
//
// Nothing here is required for the games to run. Installing only changes where
// the arcade lives — its own icon, its own window, no browser chrome — and,
// through sw.js, lets a game played against bots run with no network at all.

window.NeonArcade = window.NeonArcade || {};

(() => {
	// Where this file was loaded from, so `../sw.js` resolves to the repo root
	// rather than to whatever directory the page happens to sit in. The worker
	// must be served from the root to have every page in its scope.
	// Bundled into the one-page shell (src/main.tsx) there is no <script> of
	// its own to read: the shell sits at the site's root, beside lib/.
	const here = document.currentScript?.src || new URL("lib/pwa.js", document.baseURI).href;

	/** Already running as an installed app? Then there is nothing to offer. */
	const isInstalled = () =>
		window.matchMedia?.("(display-mode: standalone)").matches ||
		window.matchMedia?.("(display-mode: fullscreen)").matches ||
		window.matchMedia?.("(display-mode: minimal-ui)").matches ||
		// iOS Safari predates display-mode and reports this instead.
		window.navigator.standalone === true;

	NeonArcade.isInstalled = isInstalled;

	// --------------------------------------------------------- registration

	if ("serviceWorker" in navigator && window.isSecureContext) {
		// After load: registration competes with the page's own requests for
		// bandwidth, and on a first visit the page is what somebody is waiting for.
		// On a loopback address sw.js serves code network-first, so an edited
		// file shows on reload; localStorage "neon.sw" = "snapshot" asks for the
		// deployed site's strategy instead (test-pwa, scripts/perf.mjs).
		let snapshot = false;
		try {
			snapshot = localStorage.getItem("neon.sw") === "snapshot";
		} catch {}
		const sw = new URL("../sw.js", here);
		if (snapshot) sw.search = "?snapshot";
		window.addEventListener("load", () => {
			navigator.serviceWorker
				.register(sw, { scope: new URL("./", sw) })
				.catch(() => {
					// A worker that will not register is not a reason to break the page.
					// Everything still works; it just will not work offline.
				});
		});
	}

	/**
	 * Load the newest deploy, not merely reload. A page told it is older than
	 * the party it joins (room-join `outdated-self`) runs a snapshot of an
	 * older deploy (sw.js), and a plain reload is served that same snapshot
	 * until the new worker has installed — on a phone, a while after the
	 * page asked — so "reload to update" could land on the same refusal.
	 * This asks for the update and waits (at most `ms`) for the new worker
	 * to take over before reloading. With no worker it is a reload.
	 */
	NeonArcade.updateApp = async (ms = 30_000) => {
		try {
			const reg = await navigator.serviceWorker?.getRegistration?.();
			if (reg) {
				await Promise.race([reg.update().catch(() => {}), new Promise((r) => setTimeout(r, ms))]);
				const next = reg.installing ?? reg.waiting;
				if (next)
					await new Promise((resolve) => {
						const timer = setTimeout(resolve, ms);
						const done = () => ["activated", "redundant"].includes(next.state) && (clearTimeout(timer), resolve());
						next.addEventListener("statechange", done);
						done();
					});
			}
		} catch {}
		location.reload();
	};

	// -------------------------------------------------------- install button
	//
	// Chrome and Edge fire `beforeinstallprompt` when they consider the app
	// installable, and suppress their own UI if we call preventDefault. Holding
	// the event lets the offer live where somebody is already looking rather than
	// behind a menu they will never open.
	//
	// That event is Chromium-only and always has been — it is not a standard,
	// and no other engine implements it. So an INSTALL APP button can only ever
	// appear in Chrome, Edge and the rest of the Chromium family. Everywhere
	// else the slot would silently stay empty, and somebody would reasonably
	// conclude the app is broken rather than that their browser has no such
	// button. Firefox and iOS Safari therefore get a sentence instead, pointing
	// at the menu item that does the job.
	//
	// None of this affects the service worker: Firefox caches and plays offline
	// exactly like Chrome. Only the install *prompt* is missing.

	let deferred = null;
	const slots = () => document.querySelectorAll("[data-install-slot]");

	const hintEl = (text) => {
		const p = document.createElement("p");
		p.className = "install-hint";
		p.textContent = text;
		return p;
	};

	/** Fill every install slot on the page with whatever is currently on offer. */
	function render() {
		for (const slot of slots()) {
			slot.replaceChildren();
			if (isInstalled()) continue;

			if (deferred) {
				const btn = document.createElement("button");
				btn.className = "neon-btn neon-btn--accent install-btn";
				btn.type = "button";
				btn.textContent = "INSTALL APP";
				btn.onclick = async () => {
					const prompt = deferred;
					// One prompt per event: the browser will not let it be shown twice,
					// so drop it either way and wait for a fresh one.
					deferred = null;
					btn.disabled = true;
					try {
						await prompt.prompt();
						await prompt.userChoice;
					} catch {
						// Dismissed, or the browser changed its mind. Nothing to do.
					}
					render();
				};
				slot.append(btn);
				continue;
			}

			// iOS has no install event and no install button — Add to Home Screen
			// lives in the share sheet, and nobody finds it without being told.
			const iOS =
				/iphone|ipad|ipod/i.test(navigator.userAgent) ||
				(navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
			if (iOS) {
				slot.append(hintEl("Install: tap Share, then Add to Home Screen."));
				continue;
			}

			// Firefox. Android can install from its own menu; desktop Firefox
			// removed installing entirely in Firefox 85 and has not brought it
			// back, so there the honest answer is that the tab is all there is —
			// and it still works offline, which is worth saying rather than
			// leaving somebody to think the page failed.
			if (/firefox\//i.test(navigator.userAgent)) {
				const android = /android/i.test(navigator.userAgent);
				slot.append(
					hintEl(
						android
							? "Install: open the Firefox menu, then Install."
							: "Firefox cannot install web apps — but this page still works offline.",
					),
				);
			}
		}
	}

	NeonArcade.renderInstallOffer = render;

	window.addEventListener("beforeinstallprompt", (e) => {
		e.preventDefault();
		deferred = e;
		render();
	});

	window.addEventListener("appinstalled", () => {
		deferred = null;
		render();
	});

	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", render, { once: true });
	} else {
		render();
	}
})();
