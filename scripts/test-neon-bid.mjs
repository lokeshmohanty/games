#!/usr/bin/env node
/**
 * test-neon-bid.mjs — the auction rules, the commit-reveal audit, and the bot.
 *
 *   node scripts/test-neon-bid.mjs
 *
 * Three rules decide every lot and each is easy to get subtly wrong in a way
 * that still looks like a working game: the winner pays the **second**-highest
 * bid, a lone bidder pays the reserve (not nothing, not their own bid), and a
 * tie for highest refunds everyone and loses the gem. All three are pinned
 * here, along with the audit — tested by breaking it, because a commitment
 * nobody can fail is decoration — and the bot against a random bidder.
 */
import { readFileSync } from "node:fs";

globalThis.window = globalThis;
globalThis.location = { href: "file:///x", hash: "", pathname: "/x", search: "" };
globalThis.history = { replaceState() {} };
// The rules are their own file, pure functions (games/neon-bid/rules.js). The
// audit is checked against the shell's real commitments (lib/secrets.js), the
// ones the game's `commit` / `verify` requests reach.
for (const f of ["../lib/net.js", "../lib/games.js", "../lib/secrets.js", "../games/neon-bid/rules.js"]) {
	new Function(readFileSync(new URL(f, import.meta.url), "utf8"))();
}
const R = globalThis.neonBidRules;
const {
	COLOURS, LOTS, START_CREDITS, RESERVE, score, marginal, worth, validBid, resolveLot,
	newGame, applyLot, standings, auditBid, shuffledOrder, botBid, RAINBOW,
} = R;

let failures = 0;
const check = (label, ok, detail = "") => {
	console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${ok || !detail ? "" : ` — ${detail}`}`);
	if (!ok) failures++;
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** A small seeded generator, so a failing run can be replayed. */
function mulberry32(seed) {
	return () => {
		seed |= 0;
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

// ---------------------------------------------------------------------------
console.log("\nthe lots");

{
	const order = shuffledOrder(mulberry32(7));
	check("twelve lots", order.length === 12 && LOTS === 12, `${order.length}`);
	check("four colours, three of each",
		COLOURS.every((_, c) => order.filter((x) => x === c).length === 3), JSON.stringify(order));
	const g = newGame(["a", "b", "c"], mulberry32(7));
	// Masked (Lokesh, 2026-12-10): only the lot under way is drawn; the
	// state every peer receives holds no future gem.
	check("the deal draws lot 1's gem and no other", g.order.length === 1 && g.lot === 0 && g.order[0] >= 0 && g.order[0] < COLOURS.length, JSON.stringify(g.order));
	check("everybody starts with 100 credits and nothing else",
		g.players.every((p) => p.credits === START_CREDITS && p.hand.every((n) => n === 0)));
	const before = [...g.order];
	applyLot(g, { a: 5 });
	check("settling a lot neither changes the gems drawn nor draws the next", same(g.order, before) && g.lot === 1);
	check("the next gem is drawn as its lot opens", R.drawLot(g, mulberry32(3)) != null && g.order.length === 2);
	let full = true;
	for (let seed = 0; seed < 200 && full; seed++) {
		const d = newGame(["a"], mulberry32(seed));
		for (let lot = 0; lot < LOTS; lot++) {
			d.lot = lot;
			R.drawLot(d, mulberry32(seed * 31 + lot));
		}
		full = d.order.length === LOTS && COLOURS.every((_, c) => d.order.filter((x) => x === c).length === 3) && R.pool(d.order).length === 0;
	}
	check("drawn lot by lot from what is left, twelve lots are always three of each colour", full);
	const many = new Set(Array.from({ length: 50 }, (_, i) => shuffledOrder(mulberry32(i)).join("")));
	check("and it really is shuffled", many.size > 40, `${many.size} distinct of 50`);
}

// ---------------------------------------------------------------------------
console.log("\npaying");

{
	const r = resolveLot({ a: 30, b: 14, c: 9 });
	check("the highest bid wins", r.kind === "won" && r.winner === "a", JSON.stringify(r));
	check("and pays the second-highest bid", r.price === 14, `${r.price}`);
	check("not its own", r.price !== 30);

	const lone = resolveLot({ a: 40, b: 0, c: 0 });
	check("a lone bidder wins", lone.winner === "a");
	check(`and pays the reserve, ${RESERVE}`, lone.price === RESERVE && RESERVE === 1, `${lone.price}`);
	check("bidding the reserve alone still wins it", resolveLot({ a: 1 }).price === 1);

	const tie = resolveLot({ a: 20, b: 20, c: 5 });
	check("a tie for highest has no winner", tie.kind === "tie" && tie.winner === null, JSON.stringify(tie));
	check("and nobody pays", tie.price === 0);
	check("it names who tied", same([...tie.tied].sort(), ["a", "b"]));
	const lowTie = resolveLot({ a: 30, b: 10, c: 10 });
	check("a tie *below* the top does not matter", lowTie.winner === "a" && lowTie.price === 10, JSON.stringify(lowTie));

	check("0 is a pass", resolveLot({ a: 0, b: 7 }).winner === "b" && resolveLot({ a: 0, b: 7 }).price === 1);
	check("everybody passing sells nothing", resolveLot({ a: 0, b: 0 }).kind === "unsold");
	check("nobody bidding at all sells nothing", resolveLot({}).kind === "unsold");
}

{
	const g = newGame(["a", "b"], mulberry32(1));
	const colour = g.order[0];
	const res = applyLot(g, { a: 30, b: 12 });
	check("the winner is charged the second price",
		g.players[0].credits === 88 && g.players[1].credits === 100, JSON.stringify(g.players.map((p) => p.credits)));
	check("and gets the gem of that lot's colour", g.players[0].hand[colour] === 1 && res.colour === colour);
	check("the auction moves to the next lot", g.lot === 1);

	const tieColour = R.drawLot(g, mulberry32(5));
	applyLot(g, { a: 10, b: 10 });
	check("a tie refunds — credits untouched",
		g.players[0].credits === 88 && g.players[1].credits === 100);
	check("and the gem is discarded, not handed out",
		g.players.every((p) => p.hand[tieColour] === (tieColour === colour ? (p.id === "a" ? 1 : 0) : 0)));
	check("a discarded gem is recorded as such", g.results[1].kind === "tie");

	// Can't bid over credits: a bid above what you hold is a pass, so it can
	// neither win nor set somebody else's price.
	const g2 = newGame(["a", "b"], mulberry32(2));
	g2.players[0].credits = 10;
	const over = applyLot(g2, { a: 50, b: 20 });
	check("a bid over your credits counts as 0", over.bids.a === 0 && over.winner === "b", JSON.stringify(over));
	check("so it does not set the winner's price either", over.price === RESERVE, `${over.price}`);
	check("bidding exactly what you have is fine", validBid(10, 10) && !validBid(11, 10));
	check("only whole credits", !validBid(2.5, 10) && !validBid(-1, 10) && !validBid("5", 10));
	check("nobody's credits ever go below zero", g2.players.every((p) => p.credits >= 0));
}

// ---------------------------------------------------------------------------
console.log("\nscoring");

{
	check("one gem of a colour is 1", score([1, 0, 0, 0]) === 1);
	check("two is 3", score([2, 0, 0, 0]) === 3);
	check("three is 6", score([3, 0, 0, 0]) === 6);
	check("colours add up", score([3, 2, 0, 0]) === 9);
	check("one of every colour adds the rainbow 4", score([1, 1, 1, 1]) === 4 + 4, `${score([1, 1, 1, 1])}`);
	check("a full table: 6+6+3+1 + rainbow", score([3, 3, 2, 1]) === 16 + 4, `${score([3, 3, 2, 1])}`);
	check("no rainbow without the fourth colour", score([3, 3, 3, 0]) === 18);

	check("marginal: a first gem is +1", marginal([0, 0, 0, 0], 0) === 1);
	check("marginal: a pair is +2", marginal([1, 0, 0, 0], 0) === 2);
	check("marginal: the third is +3", marginal([2, 0, 0, 0], 0) === 3);
	check("marginal: the rainbow is included", marginal([1, 1, 1, 0], 3) === 1 + 4);
	const w = worth([1, 1, 1, 0], 3);
	check("'worth to you' says why", w.points === 5 && w.reasons.some((r) => r.includes("rainbow")), JSON.stringify(w));
	check("'worth to you' for a pair", same(worth([1, 0, 0, 0], 0), { points: 2, reasons: ["makes a pair"] }));
}

{
	const s = standings([
		{ id: "a", credits: 10, hand: [2, 0, 0, 0] },
		{ id: "b", credits: 40, hand: [1, 1, 0, 0] },
		{ id: "c", credits: 5, hand: [3, 0, 0, 0] },
	]);
	check("most points wins", same(s.winners, ["c"]) && s.rows[0].id === "c", JSON.stringify(s.winners));

	const t = standings([
		{ id: "a", credits: 10, hand: [2, 0, 0, 0] },
		{ id: "b", credits: 40, hand: [0, 2, 0, 0] },
	]);
	check("tied on points: more credits left wins", same(t.winners, ["b"]), JSON.stringify(t.winners));

	const u = standings([
		{ id: "a", credits: 12, hand: [2, 0, 0, 0] },
		{ id: "b", credits: 12, hand: [0, 2, 0, 0] },
		{ id: "c", credits: 90, hand: [1, 0, 0, 0] },
	]);
	check("tied on both: a shared win", same([...u.winners].sort(), ["a", "b"]), JSON.stringify(u.winners));
}

// ---------------------------------------------------------------------------
console.log("\nthe audit, broken on purpose");

{
	const room = { getMember: () => null, makeAction: () => ({ send() {} }), selfId: "me", isHost: () => true };
	const secrets = globalThis.NeonArcade.makeSecrets(room);
	await secrets.ready();
	const verify = secrets.verify;

	const c = await secrets.commit(17);
	const honest = await auditBid({ digest: c.digest, opened: { bid: c.value, nonce: c.nonce }, credits: 100 }, verify);
	check("an honest opening counts", honest.bid === 17 && honest.problem === null, JSON.stringify(honest));

	// The cheat this exists for: see the others' bids, then open a different one.
	const swapped = await auditBid({ digest: c.digest, opened: { bid: 18, nonce: c.nonce }, credits: 100 }, verify);
	check("an opening that does not match its commitment counts as 0", swapped.bid === 0 && !!swapped.problem, JSON.stringify(swapped));

	const nonce = await auditBid({ digest: c.digest, opened: { bid: 17, nonce: "0".repeat(32) }, credits: 100 }, verify);
	check("so does the right bid with the wrong nonce", nonce.bid === 0 && !!nonce.problem);

	// Committed honestly to a number it cannot pay: the digest verifies, and
	// that is exactly why the credits are a second, separate check.
	const big = await secrets.commit(60);
	const broke = await auditBid({ digest: big.digest, opened: { bid: big.value, nonce: big.nonce }, credits: 40 }, verify);
	check("an opening over the bidder's credits counts as 0", broke.bid === 0 && /credits/.test(broke.problem ?? ""), JSON.stringify(broke));

	const frac = await secrets.commit(2.5);
	const half = await auditBid({ digest: frac.digest, opened: { bid: frac.value, nonce: frac.nonce }, credits: 40 }, verify);
	check("a fractional bid counts as 0", half.bid === 0 && !!half.problem);

	const silent = await auditBid({ digest: c.digest, opened: undefined, credits: 100 }, verify);
	check("committing and never opening counts as 0", silent.bid === 0 && !!silent.problem);

	const absent = await auditBid({ digest: undefined, opened: undefined, credits: 100 }, verify);
	check("never committing is a pass, not a cheat", absent.bid === 0 && absent.problem === null);

	const late = await auditBid({ digest: undefined, opened: { bid: 50, nonce: c.nonce }, credits: 100 }, verify);
	check("an opening with no commitment behind it counts as 0", late.bid === 0);

	// The audited bids feed straight into the lot: a forfeited bid neither wins
	// nor sets the price.
	const g = newGame(["honest", "cheat"], mulberry32(3));
	applyLot(g, { honest: honest.bid, cheat: swapped.bid });
	check("a forfeited bid cannot win the lot",
		g.results[0].winner === "honest" && g.results[0].price === RESERVE, JSON.stringify(g.results[0]));
}

// ---------------------------------------------------------------------------
console.log("\nthe bot");

/** Spends at random, but not all at once: uniform up to twice its fair share. */
function randomBid(game, id, rng) {
	const me = game.players.find((p) => p.id === id);
	const left = LOTS - game.lot;
	const cap = Math.min(me.credits, Math.floor((2 * me.credits) / left));
	return Math.floor(rng() * (cap + 1));
}

/**
 * A sterner baseline than random: spends its credits evenly over the lots
 * left, with the same noise as the bot, and ignores what the gem is worth. Beating
 * this is what shows the valuation — not just pacing — is doing the work.
 */
function flatBid(game, id, rng) {
	const me = game.players.find((p) => p.id === id);
	const left = LOTS - game.lot;
	return Math.min(me.credits, Math.round((me.credits / left) * (0.85 + 0.3 * rng())));
}

/** The bot at a level (game.json botLevels): the platform gives one level per match; here one per seat, to compare them. */
const atLevel = (level) => (game, id, rng) => botBid({ ...game, rules: { ...game.rules, botLevel: level } }, id, rng);
const strategies = { bot: botBid, random: randomBid, flat: flatBid, easy: atLevel("easy"), hard: atLevel("hard"), medium: atLevel("medium") };

/** Play one game; returns each seat's share of the win (shared wins split). */
function play(kinds, rng) {
	const ids = kinds.map((k, i) => `${k}${i}`);
	const g = newGame(ids, rng);
	let illegal = 0;
	while (g.lot < LOTS) {
		R.drawLot(g, rng);
		const bids = {};
		for (const [i, id] of ids.entries()) {
			const b = strategies[kinds[i]](g, id, rng);
			if (!validBid(b, g.players[i].credits)) illegal++;
			bids[id] = b;
		}
		applyLot(g, bids);
	}
	const { winners } = standings(g.players);
	return { share: ids.map((id) => (winners.includes(id) ? 1 / winners.length : 0)), illegal, game: g };
}

{
	const rng = mulberry32(2026);
	let illegal = 0;
	const tally = (kinds, games) => {
		const wins = kinds.map(() => 0);
		for (let n = 0; n < games; n++) {
			// Rotate the seats so seat order is not what is being measured.
			const shift = n % kinds.length;
			const seated = [...kinds.slice(shift), ...kinds.slice(0, shift)];
			const r = play(seated, rng);
			illegal += r.illegal;
			r.share.forEach((s, i) => (wins[(i + shift) % kinds.length] += s));
		}
		return wins;
	};

	const GAMES = 2000;
	const duel = tally(["bot", "random"], GAMES);
	const duelRate = duel[0] / GAMES;
	console.log(`  ·    1 bot vs 1 random: bot wins ${(duelRate * 100).toFixed(1)}% of ${GAMES}`);
	check("heads up, the bot clearly beats a random bidder", duelRate >= 0.75, `${(duelRate * 100).toFixed(1)}%`);

	const crowd = tally(["bot", "random", "random", "random"], GAMES);
	const crowdRate = crowd[0] / GAMES;
	console.log(`  ·    1 bot vs 3 random: bot wins ${(crowdRate * 100).toFixed(1)}% of ${GAMES} (a fair share is 25%)`);
	check("against three random bidders, far more than its share", crowdRate >= 0.5, `${(crowdRate * 100).toFixed(1)}%`);

	const flat = tally(["bot", "flat"], GAMES);
	const flatRate = flat[0] / GAMES;
	console.log(`  ·    1 bot vs 1 even spender: bot wins ${(flatRate * 100).toFixed(1)}% of ${GAMES}`);
	check("and beats a bidder that just spends evenly", flatRate >= 0.6, `${(flatRate * 100).toFixed(1)}%`);

	const bots = tally(["bot", "bot", "bot", "bot"], 800);
	const spread = Math.max(...bots) - Math.min(...bots);
	console.log(`  ·    four bots: ${bots.map((w) => w.toFixed(0)).join(" / ")} of 800`);
	check("four bots share the wins — seat order does not decide it", spread < 800 * 0.1, `spread ${spread.toFixed(0)}`);
	check("no bot ever bid more than it had, or a non-integer", illegal === 0, `${illegal}`);

	// A bot table should be an auction, not a giveaway or a stalemate: most
	// lots sell, and credits actually get spent.
	let sold = 0;
	let spent = 0;
	for (let n = 0; n < 200; n++) {
		const { game } = play(["bot", "bot", "bot"], rng);
		sold += game.results.filter((r) => r.kind === "won").length;
		spent += game.players.reduce((s, p) => s + (START_CREDITS - p.credits), 0);
	}
	console.log(`  ·    three bots: ${(sold / 200).toFixed(1)} of 12 lots sold, ${(spent / 200 / 3).toFixed(0)} credits spent each`);
	check("most lots sell at a bot table", sold / 200 >= 9, `${(sold / 200).toFixed(1)}`);
	check("and the bots spend their credits", spent / 200 / 3 >= 40, `${(spent / 200 / 3).toFixed(0)}`);

	// Every table size the game seats, not just three. At 7–8 bots the
	// valuation ran past the balance, the bots still holding 100 all bid 100,
	// and the tie threw away every gem from about lot 4 on — in every game.
	const thin = [];
	for (let seats = 2; seats <= 8; seats++) {
		let soldHere = 0;
		let stalled = 0;
		for (let n = 0; n < 100; n++) {
			const { game } = play(Array(seats).fill("bot"), rng);
			soldHere += game.results.filter((r) => r.kind === "won").length;
			let run = 0;
			for (const r of game.results) {
				run = r.kind === "tie" ? run + 1 : 0;
				if (run >= 4) {
					stalled++;
					break;
				}
			}
		}
		if (soldHere / 100 < 9 || stalled) thin.push(`${seats} seats: ${(soldHere / 100).toFixed(1)} sold, ${stalled} stalled`);
	}
	check("at every table size, 2 to 8, most lots sell and no game stalls on ties", !thin.length, thin.join("; "));
}


// ---------------------------------------------------------------------------
console.log("\nthe hot colour (the setup's option)");
{
	// Lokesh, 2026-11-24: "Hot colour" — one colour, drawn at the deal and
	// shown from the start, whose set scores 1 more (1/3/6 → 2/4/7).
	const { HOT_BONUS } = R;
	check("the hot colour's bonus is 1 a set", HOT_BONUS === 1);
	check("a hand scores the bonus once for holding the hot colour", score([1, 0, 0, 0], 0) === 2 && score([3, 0, 0, 0], 0) === 7 && score([0, 2, 0, 0], 0) === 3, `${score([1, 0, 0, 0], 0)} ${score([3, 0, 0, 0], 0)}`);
	check("…and nothing without the option", score([1, 0, 0, 0]) === 1 && score([1, 0, 0, 0], null) === 1);
	check("…on top of the rainbow", score([1, 1, 1, 1], 2) === 4 + RAINBOW + 1);
	check("a first hot gem is worth one more to you, and says why", marginal([0, 0, 0, 0], 1, 1) === 2 && worth([0, 0, 0, 0], 1, 1).reasons.some((r) => /hot/.test(r)), JSON.stringify(worth([0, 0, 0, 0], 1, 1)));
	check("…a second one is not (the set already has its bonus)", marginal([0, 1, 0, 0], 1, 1) === marginal([0, 1, 0, 0], 1));
	const seen = new Set();
	let r = 0;
	const rng = () => ((r = (r * 9301 + 49297) % 233280) / 233280);
	for (let k = 0; k < 40; k++) seen.add(newGame(["a", "b"], rng, { hot: true }).hot);
	check("the deal draws the hot colour: each of the four turns up", seen.size === 4 && [...seen].every((c) => c >= 0 && c < COLOURS.length), [...seen].join());
	check("without the option there is none", newGame(["a", "b"]).hot === null && newGame(["a", "b"], Math.random, { hot: false }).hot === null);
	const g = newGame(["a", "b"], Math.random, { hot: true });
	g.players[0].hand = [0, 0, 0, 0];
	g.players[1].hand = [0, 0, 0, 0];
	g.players[0].hand[g.hot] = 1;
	g.players[1].hand[(g.hot + 1) % 4] = 1;
	const st = standings(g.players, g.hot);
	check("the standings count it: one hot gem beats one plain gem", st.winners.length === 1 && st.winners[0] === "a" && st.rows[0].points === 2, JSON.stringify(st));
	// The bot wants the hot colour more.
	const plain = newGame(["bot_1", "x"], () => 0.5);
	plain.order = [0];
	const hot = { ...plain, hot: 0, players: plain.players.map((p) => ({ ...p, hand: [...p.hand] })) };
	// Review, 2026-11-25: a guest leaving during the setup must not leave the
	// host a one-seat auction to win. START waits for a second seat.
	check("the setup's START waits for two seats", R.startProblem?.(["a"]) === "waiting for players" && R.startProblem(["a", "bot_1"]) === null && R.startProblem([]) === "waiting for players");
	check("a bot bids more for a hot gem than for the same gem plain", botBid(hot, "bot_1", () => 0.5) > botBid(plain, "bot_1", () => 0.5), `${botBid(hot, "bot_1", () => 0.5)} vs ${botBid(plain, "bot_1", () => 0.5)}`);
}

console.log("\nthe host's options (2026-12-10)");
{
	const R2 = R;
	check("the defaults are today's rules", JSON.stringify(R2.rulesOf({})) === JSON.stringify({ price: "second", credits: 100, tie: "none", reveal: "all", botLevel: "medium" }));
	check("anything unknown is its default", JSON.stringify(R2.rulesOf({ price: "x", credits: 7, tie: 1, reveal: null })) === JSON.stringify(R2.rulesOf({})));
	// a) the winner pays the highest bid
	const first = resolveLot({ a: 30, b: 12 }, { price: "first" });
	check("first price: the winner pays their own bid", first.winner === "a" && first.price === 30, JSON.stringify(first));
	check("…a lone bidder too", resolveLot({ a: 9 }, { price: "first" }).price === 9);
	check("second price stays the default", resolveLot({ a: 30, b: 12 }).price === 12);
	// b) starting credits
	for (const c of [60, 100, 150]) check(`${c} credits to start`, newGame(["a", "b"], mulberry32(1), { credits: c }).players.every((p) => p.credits === c));
	// c) a tie for the top: the earlier sealer wins
	const tie = resolveLot({ a: 10, b: 10, c: 4 }, { tie: "earlier" }, ["b", "c", "a"]);
	check("earlier wins: a tie at the top goes to whoever sealed first, paying the tied bid (second price)", tie.kind === "won" && tie.winner === "b" && tie.price === 10 && tie.byEarlier, JSON.stringify(tie));
	check("…paying their own under first price", resolveLot({ a: 10, b: 10 }, { tie: "earlier", price: "first" }, ["a", "b"]).price === 10);
	check("…and without the option a tie still loses the gem", resolveLot({ a: 10, b: 10 }, {}, ["a", "b"]).kind === "tie");
	const g = newGame(["a", "b"], mulberry32(4), { tie: "earlier" });
	const r = applyLot(g, { a: 20, b: 20 }, ["b", "a"]);
	check("applyLot takes the seal order", r.winner === "b" && g.players[1].credits === 80, JSON.stringify(r));
	// d) only the winner's bid shown
	const h = newGame(["a", "b", "c"], mulberry32(5), { reveal: "winner" });
	const hr = applyLot(h, { a: 20, b: 7, c: 3 });
	check("only the winner's: the result keeps no other bid, so no state sent has one", JSON.stringify(hr.bids) === JSON.stringify({ a: 20 }) && hr.hidden === true && hr.price === 7, JSON.stringify(hr));
	const hl = applyLot(h, { a: 2, b: 2 });
	check("…a lost gem keeps none", JSON.stringify(hl.bids) === "{}", JSON.stringify(hl));
	// Bots: sensible under first price and every budget.
	const bots = (opts, games = 300) => {
		const rng = mulberry32(99);
		let paid = 0, top = 0, sold = 0, illegal = 0;
		for (let k = 0; k < games; k++) {
			const ids = ["bot_1", "bot_2", "bot_3"];
			const gg = newGame(ids, rng, opts);
			while (gg.lot < LOTS) {
				R.drawLot(gg, rng);
				const bids = Object.fromEntries(ids.map((id, i) => [id, botBid(gg, id, rng)]));
				ids.forEach((id, i) => validBid(bids[id], gg.players[i].credits) || illegal++);
				const res = applyLot(gg, bids, ids);
				if (res.kind === "won") (sold++, (paid += res.price));
			}
			top += gg.players.reduce((s, p) => s + (gg.rules.credits - p.credits), 0) / ids.length;
		}
		return { sold: sold / games, spent: top / games, illegal };
	};
	const base = bots({});
	const fp = bots({ price: "first" });
	check("bots under first price still buy most lots and never bid what they lack", fp.sold >= 9 && fp.illegal === 0, JSON.stringify(fp));
	check("…and shade their bids: they spend no more than at second price", fp.spent <= base.spent * 1.1, JSON.stringify({ fp, base }));
	for (const c of [60, 150]) {
		const b = bots({ credits: c }, 150);
		check(`bots with ${c} credits: most lots sold, spending most of the budget, never over`, b.sold >= 9 && b.spent > c * 0.5 && b.spent <= c && b.illegal === 0, JSON.stringify(b));
	}
}

console.log(failures ? `\n${failures} neon bid check${failures > 1 ? "s" : ""} failed` : "\nall neon bid checks passed");
// ---------------------------------------------------------------------------
console.log("\nthe bot's levels");
{
	check("a missing or unknown level is medium", R.levelOf(undefined) === "medium" && R.levelOf("x") === "medium" && R.levelOf("hard") === "hard");
	check("the level travels with the rules, so a reload keeps it", R.newGame(["a", "b"], Math.random, { botLevel: "hard" }).rules.botLevel === "hard" && R.newGame(["a", "b"]).rules.botLevel === "medium");
	const rng = mulberry32(77);
	let illegal = 0;
	const duel = (a, b, games) => {
		let wins = 0;
		for (let n = 0; n < games; n++) {
			const flip = n % 2;
			const r = play(flip ? [b, a] : [a, b], rng);
			illegal += r.illegal;
			wins += r.share[flip ? 1 : 0];
		}
		return wins / games;
	};
	const G = 1000;
	const he = duel("hard", "easy", G);
	const hm = duel("hard", "medium", G);
	const me = duel("medium", "easy", G);
	console.log(`  ·    hard v easy ${(he * 100).toFixed(1)}%, hard v medium ${(hm * 100).toFixed(1)}%, medium v easy ${(me * 100).toFixed(1)}% (of ${G}, shared wins split)`);
	check("hard beats easy", he >= 0.6, `${(he * 100).toFixed(1)}%`);
	check("medium beats easy", me >= 0.55, `${(me * 100).toFixed(1)}%`);
	check("hard is no weaker than medium", hm >= 0.5, `${(hm * 100).toFixed(1)}%`);
	check("no level bids more than it has", illegal === 0, `${illegal}`);
}

process.exit(failures ? 1 : 0);
