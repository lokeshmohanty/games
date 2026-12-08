// Tic Tac Toe in Python: the view, on every phone. The rules are game.py;
// arcade-python.js (vendored from sdk/v2/adapters/python by build.sh) runs
// them. This file is ../tic-tac-toe-js's draw code, unchanged.

// -- the view, on every phone ------------------------------------------------

const hud = document.getElementById("hud");
const grid = document.getElementById("ttt");
const cells = Array.from({ length: 9 }, (_, i) => {
	const b = document.createElement("button");
	b.setAttribute("aria-label", `square ${i + 1}`);
	b.onclick = () => arcade.act({ i });
	grid.append(b);
	return b;
});
const nameOf = (id) => arcade.party.members.find((m) => m.id === id)?.name ?? "Player";

arcade.on("view", ({ state: v }) => {
	v.board.forEach((m, i) => {
		cells[i].textContent = m === 1 ? "X" : m === 2 ? "O" : "";
		cells[i].className = m === 2 ? "o" : "";
	});
	const mover = v.turn === 1 ? v.x : v.o;
	// One phone, two people (a PERSON seat; "sameDevice": "open"): the mover by name, not "YOUR TURN".
	const shared = (arcade.shared?.length ?? 0) > 1;
	hud.textContent = v.winner !== null ? "" : !v.you ? "SPECTATING" : shared ? `${nameOf(mover).toUpperCase()}'S TURN` : v.turn === v.you ? "YOUR TURN" : `${nameOf(mover)} TO MOVE`;
});
arcade.on("rejected", (m) => arcade.toast(m.reason, "warn"));
arcade.debug = () => arcade.view; // for tests: { board, turn, winner, x, o, you }
