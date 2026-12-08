// scripts/fixtures/pass-game — a managed game for scripts/test-managed.mjs
// with people on the host's phone ("sameDevice": "private"): the platform
// plays their seats, acting for the one on turn and covering the frame
// between two of them.
//
// Two phases. "seal": everyone on turn at once (a sealed bid); each seals a
// secret number, and a seat's view shows only its own. "turns": one seat at
// a time steps; the first to GOAL steps wins. A bot seals 7 and steps.

const GOAL = 3;
let s = null;
const winner = () => (s.phase === "turns" ? (s.order.find((id) => s.score[id] >= GOAL) ?? null) : null);
arcade.managed({
	init({ seats }) {
		s = { seats, order: seats.map((p) => p.id), phase: "seal", secret: {}, at: 0, score: Object.fromEntries(seats.map((p) => [p.id, 0])), applied: [], asked: {} };
	},
	apply({ action, by }) {
		if (winner()) return "the game is over";
		if (s.phase === "seal") {
			if (action?.t !== "seal" || !Number.isInteger(action.n)) return "seal a number";
			if (!s.order.includes(by) || by in s.secret) return "not yours to seal";
			s.secret[by] = action.n;
			s.applied.push({ by, t: "seal" });
			if (s.order.every((id) => id in s.secret)) s.phase = "turns";
			return;
		}
		if (by !== s.order[s.at]) return "not your turn";
		if (action?.t !== "step") return "unknown move";
		s.score[by] += 1;
		s.applied.push({ by, t: "step" });
		s.at = (s.at + 1) % s.order.length;
	},
	view: ({ seat }) => ({
		phase: s.phase,
		you: seat,
		mine: seat && seat in s.secret ? s.secret[seat] : null,
		sealed: Object.keys(s.secret),
		at: s.order[s.at],
		score: s.score,
	}),
	turn: () => (winner() ? [] : s.phase === "seal" ? s.order.filter((id) => !(id in s.secret)) : [s.order[s.at]]),
	bot({ seat }) {
		s.asked[seat] = (s.asked[seat] ?? 0) + 1;
		return s.phase === "seal" ? { t: "seal", n: 7 } : { t: "step" };
	},
	result() {
		const w = winner();
		if (!w) return null;
		return { kind: "ffa", ranking: [[w], ...s.order.filter((id) => id !== w).map((id) => [id])], scores: s.score };
	},
	snapshot: () => s,
	restore({ snapshot }) {
		s = snapshot;
	},
});
// Every view this frame was sent, with its envelope (seat, shared).
window.views = [];
arcade.on("view", (m) => {
	window.views.push({ state: m.state, seat: m.seat ?? null, shared: m.shared ?? null });
	document.getElementById("out").textContent = JSON.stringify(m.state, null, 1);
});
// The live rules, on the host: the seats from init, every apply's `by`, the bots' asks.
window.rules = () => s;
