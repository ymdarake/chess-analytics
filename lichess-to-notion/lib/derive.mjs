// Lichessの対局1件(JSON)を、Notionに入れる値へ直す。通信はしない。
import { jstDate, jstStamp, mondayOf, md, hm } from "./time.mjs";

const SKIP = new Set(["created", "started", "aborted", "noStart"]);
const ENDING = { mate: "詰み", resign: "投了", outoftime: "時間切れ", draw: "引き分け", stalemate: "引き分け", insufficientMaterialClaim: "引き分け" };
const round1 = (x) => Math.round(x * 10) / 10;

// Lichessの公開式。評価は±10点で頭打ちにする。
export const winPercent = (cp) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * Math.max(-1000, Math.min(1000, cp)))) - 1);

/** ply手目(1始まり)のあとの評価。自分から見た値(100=歩1枚)。解析が無ければnull */
function evalAfter(game, ply, sign) {
  if (ply === 0) return 0;
  const a = game.analysis?.[ply - 1];
  if (!a) return null;
  if (typeof a.eval === "number") return a.eval * sign;
  if (typeof a.mate === "number") {
    if (a.mate !== 0) return (a.mate > 0 ? 1000 : -1000) * sign;
    return (ply % 2 === 1 ? 1000 : -1000) * sign; // 詰ました側が指した直後
  }
  return null;
}

const phaseOf = (d, ply) => (d?.end && ply >= d.end ? "終盤" : d?.middle && ply >= d.middle ? "中盤" : "序盤");

/** 対象外なら { skip: 理由 }、対象なら { game, positions } */
export function deriveGame(g, username) {
  if (SKIP.has(g.status)) return { skip: "終わっていない、または不成立" };
  if (g.variant !== "standard") return { skip: "変則ルール" };
  const me = username.toLowerCase();
  const color = ["white", "black"].find((c) => g.players?.[c]?.user?.id?.toLowerCase() === me);
  if (!color) return { skip: "自分の対局ではない" };
  const mine = g.players[color], other = g.players[color === "white" ? "black" : "white"];
  const sign = color === "white" ? 1 : -1;
  const moves = (g.moves ?? "").split(" ").filter(Boolean);
  const date = jstDate(g.createdAt);
  const result = g.winner ? (g.winner === color ? "勝" : "負") : "分";
  const c = g.clock;
  const control = c ? `${c.initial % 60 ? round1(c.initial / 60) : c.initial / 60}+${c.increment}` : "通信戦";
  const kind = g.rated && control === "15+10" ? "15+10レート戦" : g.rated && g.speed === "classical" ? "クラシカル" : "その他";
  const analysed = Boolean(mine.analysis);

  // 20手目を指したあとの自分の残り時間。clocksは1手ごと、単位は1/100秒。
  const clockAt = (ply) => (typeof g.clocks?.[ply - 1] === "number" && ply <= moves.length ? Math.round(g.clocks[ply - 1] / 100) : null);
  const ply20 = color === "white" ? 39 : 40;

  const early = [];
  for (let ply = 1; ply <= Math.min(20, moves.length); ply++) { const e = evalAfter(g, ply, sign); if (e !== null) early.push(e); }

  const endPly = g.division?.end;
  let endgame = "入らず";
  if (endPly) {
    const e = analysed ? evalAfter(g, Math.min(endPly, g.analysis?.length ?? 0), sign) : null;
    if (e === null) endgame = "不明";
    else endgame = (e >= 150 && result !== "勝") || (e > -150 && result === "負") ? "取りこぼし" : "問題なし";
  }

  const game = {
    対局: `${md(date)} ${hm(g.createdAt)} ${color === "white" ? "白" : "黒"}・${result}`,
    "Lichess ID": g.id,
    リンク: `https://lichess.org/${g.id}/${color}`,
    日時: jstStamp(g.createdAt),
    区分: kind,
    持ち時間: control,
    色: color === "white" ? "白" : "黒",
    結果: result,
    終わり方: g.winner || g.status !== "outoftime" ? ENDING[g.status] ?? "その他" : "引き分け",
    自分のレート: mine.rating ?? null,
    レート増減: mine.ratingDiff ?? null,
    相手のレート: other.rating ?? null,
    序盤名: g.opening ? `${g.opening.eco} ${g.opening.name}` : "",
    手数: Math.ceil(moves.length / 2),
    解析済み: analysed,
    大悪手: analysed ? mine.analysis.blunder : null,
    正確さ: mine.analysis?.accuracy ?? null,
    "20手目の残り秒": clockAt(ply20),
    "10手目までの最低評価": analysed && early.length ? round1(Math.min(...early) / 100) : null,
    終盤: endgame,
  };

  // 自分の大悪手のうち、勝率を大きく落とした順に3つまで
  const positions = [];
  if (analysed) for (let ply = color === "white" ? 1 : 2; ply <= moves.length; ply += 2) {
    const a = g.analysis?.[ply - 1];
    if (a?.judgment?.name !== "Blunder") continue;
    const before = evalAfter(g, ply - 1, sign), after = evalAfter(g, ply, sign);
    const n = `${Math.ceil(ply / 2)}${color === "white" ? "." : "..."}`;
    positions.push({
      局面: `${n} ${moves[ply - 1]}`,
      キー: `${g.id}#${ply}`,
      リンク: `https://lichess.org/${g.id}/${color}#${ply}`,
      日付: date,
      由来: "解析の大悪手",
      場面: phaseOf(g.division, ply),
      手数: Math.ceil(ply / 2),
      残り秒: clockAt(ply),
      勝率の低下: before === null || after === null ? null : Math.max(0, Math.round(winPercent(before) - winPercent(after))),
      最善手: a.variation?.split(" ")[0] ?? a.best ?? "",
    });
  }
  positions.sort((x, y) => (y.勝率の低下 ?? 0) - (x.勝率の低下 ?? 0));
  return { game, positions: positions.slice(0, 3), week: mondayOf(date) };
}
