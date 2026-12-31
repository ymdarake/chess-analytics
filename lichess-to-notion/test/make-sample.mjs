// 見本の対局を作る。本物の対局ではなく、指し手も棋譜として正しくない。数字の検査だけに使う。
import { writeFileSync } from "node:fs";
let s = 20270104; const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff), int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const ME = { name: "sample-me", id: "sample-me" }, SAN = ["e4", "c6", "d4", "d5", "Nc3", "dxe4", "Nxe4", "Nf6", "Bd3", "e6", "O-O", "Be7", "Re1", "Nbd7"];
const out = []; let rating = 1500;
for (let i = 0; i < 44; i++) {
  const createdAt = Date.parse("2027-01-04T19:00:33+09:00") + Math.floor(i / 2) * 864e5 + (i % 2) * 3600e3; // 1日2局
  const white = i % 2 === 0, n = int(30, 110), status = i % 9 === 4 ? "outoftime" : i % 13 === 7 ? "draw" : i % 3 ? "resign" : "mate";
  const winner = status === "draw" ? undefined : rnd() < 0.5 ? "white" : "black", analysed = i % 5 !== 2;
  const moves = Array.from({ length: n }, (_, k) => SAN[k % SAN.length]), analysis = []; let ev = 20; const cnt = { white: { inaccuracy: 0, mistake: 0, blunder: 0 }, black: { inaccuracy: 0, mistake: 0, blunder: 0 } };
  for (let p = 1; p <= n; p++) { const side = p % 2 ? "white" : "black", bad = p > 6 && rnd() < 0.045, d = bad ? int(250, 600) : int(-15, 15); ev = Math.max(-900, Math.min(900, ev + (bad ? (side === "white" ? -d : d) : d))); const a = { eval: ev }; if (bad) { a.best = "g1f3"; a.variation = "Nf3 Nc6 O-O"; a.judgment = { name: "Blunder", comment: "Blunder. Nf3 was best." }; cnt[side].blunder++; } analysis.push(a); }
  const clocks = []; const left = [90000, 90000]; for (let p = 0; p < n; p++) { left[p % 2] = Math.max(100, left[p % 2] + 1000 - int(500, 4200)); clocks.push(left[p % 2]); }
  const diff = winner === undefined ? 0 : (winner === "white") === white ? int(5, 12) : -int(5, 12);
  const pl = (c, u, r, rd) => ({ user: u, rating: r, ratingDiff: rd, ...(analysed && { analysis: { ...cnt[c], acpl: 40, accuracy: int(65, 92) } }) }), foe = { name: `sample${i}`, id: `sample${i}` };
  out.push({ id: `smpl${String(i).padStart(4, "0")}`, rated: true, variant: "standard", speed: "rapid", perf: "rapid", createdAt, lastMoveAt: createdAt + 15e5, status, source: "pool", players: { white: white ? pl("white", ME, rating, diff) : pl("white", foe, rating + int(-60, 60), -diff), black: white ? pl("black", foe, rating + int(-60, 60), -diff) : pl("black", ME, rating, diff) }, ...(winner && { winner }), opening: white ? { eco: "D00", name: "Queen's Pawn Game: Chigorin Variation", ply: 3 } : { eco: "B12", name: "Caro-Kann Defense", ply: 4 }, moves: moves.join(" "), clocks, ...(analysed && { analysis }), clock: { initial: 900, increment: 10, totalTime: 1300 }, division: { middle: int(18, 28), ...(n > 70 && { end: int(50, 68) }) } });
  rating += diff;
}
writeFileSync(new URL("./sample-games.ndjson", import.meta.url), out.map((g) => JSON.stringify(g)).join("\n") + "\n");
