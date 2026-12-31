// 解いたパズルの履歴を、「パズル(週)」の文と、「パズルのテーマ」の行にする。通信はしない。
import { jstStamp } from "./time.mjs";
const PHASES = { opening: "序盤", middlegame: "中盤", endgame: "終盤" };
// 形や狙いではない札。手数、形勢、問題の出どころなので、苦手を見る一覧からは外す
const NOT_SKILL = new Set(["oneMove", "short", "long", "veryLong", "crushing", "advantage", "equality", "master", "masterVsMaster", "superGM", "mix", "healthyMix", "playerGames"]);
const NAMES = {
  mate: "詰み", mateIn1: "1手詰め", mateIn2: "2手詰め", mateIn3: "3手詰め", mateIn4: "4手詰め", mateIn5: "5手以上の詰め", backRankMate: "最下段の詰み", smotheredMate: "窒息の詰み",
  anastasiaMate: "アナスタシアの詰み", arabianMate: "アラビアの詰み", balestraMate: "バレストラの詰み", blindSwineMate: "7段目の2ルークの詰み", bodenMate: "ボーデンの詰み", cornerMate: "隅の詰み", doubleBishopMate: "2ビショップの詰み", dovetailMate: "鳩の尾の詰み", epauletteMate: "肩章の詰み", hookMate: "フックの詰み", killBoxMate: "キルボックスの詰み", morphysMate: "モーフィーの詰み", operaMate: "オペラの詰み", pillsburysMate: "ピルズベリーの詰み", swallowstailMate: "燕の尾の詰み", triangleMate: "三角の詰み", vukovicMate: "ヴコヴィッチの詰み",
  fork: "フォーク", pin: "ピン", skewer: "串刺し", discoveredAttack: "開き攻撃", discoveredCheck: "開き王手", doubleCheck: "両王手", hangingPiece: "浮き駒", trappedPiece: "駒を捕まえる", collinearMove: "同じ線上で動く手", xRayAttack: "エックスレイ",
  sacrifice: "捨て駒", attraction: "おびき寄せ", deflection: "守りをそらす", capturingDefender: "守り駒を取る", interference: "利きを遮る", intermezzo: "間に挟む手", clearance: "場所を空ける", zugzwang: "ツークツワンク",
  quietMove: "静かな手", defensiveMove: "守りの手", exposedKing: "危ないキング", kingsideAttack: "キング側の攻め", queensideAttack: "クイーン側の攻め", attackingF2F7: "f2とf7の攻め",
  advancedPawn: "進んだポーン", promotion: "昇格", underPromotion: "クイーン以外への昇格", enPassant: "アンパッサン", castling: "キャスリング",
  pawnEndgame: "ポーンの終盤", rookEndgame: "ルークの終盤", bishopEndgame: "ビショップの終盤", knightEndgame: "ナイトの終盤", queenEndgame: "クイーンの終盤", queenRookEndgame: "クイーンとルークの終盤",
};
const pct = (win, n) => `${Math.round((win / n) * 100)}%`;
const show = ([name, { n, win }]) => `${name} ${pct(win, n)}（${n}問中${win}問）`;

export const isSkill = (t) => !NOT_SKILL.has(t);
export const isPhase = (t) => Boolean(PHASES[t]);
export const themeName = (t) => PHASES[t] ?? NAMES[t] ?? t;

/** 札ごとの、解いた数、正解数、問題の難しさの合計 */
export function tally(list) {
  const by = new Map();
  for (const x of list) for (const t of new Set(x.puzzle?.themes ?? [])) {
    const s = by.get(t) ?? { n: 0, win: 0, rating: 0 }; s.n++; s.rating += x.puzzle.rating ?? 0; if (x.win) s.win++; by.set(t, s);
  }
  return by;
}

export function bar(win, n) { const k = Math.round((win / n) * 10); return `${"█".repeat(k)}${"░".repeat(10 - k)} ${pct(win, n)}`; }

/** 「パズルのテーマ」の行。1テーマ1行で、場面も入れる */
export const themeRows = (list) => [...tally(list)].filter(([t]) => isSkill(t)).map(([t, { n, win }]) => ({
  テーマ: themeName(t), 棒: bar(win, n), "正解率(%)": Math.round((win / n) * 100), 解いた数: n, 正解数: win, 種類: isPhase(t) ? "場面" : "テーマ", キー: t,
}));

export const puzzleKey = (x) => `${x.puzzle?.id}@${x.date}`;

/** Lichessが配る盤面の絵。解く側を手前にして、相手の最後の手に色を付ける */
export function boardImage({ fen, lastMove }) {
  if (!fen) return null;
  const q = new URLSearchParams({ fen, color: fen.split(" ")[1] === "b" ? "black" : "white", ...(lastMove && { lastMove }), variant: "standard", theme: "brown", piece: "cburnett" });
  return `https://lichess1.org/export/fen.gif?${q}`;
}

/** 「パズルの履歴」の行。1問1行 */
export function historyRow(x) {
  const all = x.puzzle.themes ?? [], phase = all.find(isPhase), skills = all.filter((t) => isSkill(t) && !isPhase(t)).map(themeName);
  return {
    問題: `${x.puzzle.rating ?? ""} ${skills.slice(0, 2).join("、") || (phase ? themeName(phase) : x.puzzle.id)}`.trim(), 結果: x.win ? "正解" : "不正解", 解いた日: jstStamp(x.date), 難しさ: x.puzzle.rating ?? null,
    場面: phase ? themeName(phase) : null, テーマ: skills, リンク: `https://lichess.org/training/${x.puzzle.id}`, キー: puzzleKey(x), 盤面: boardImage(x.puzzle),
  };
}

/** min問以上解いたテーマだけを、正解率の低い順に最大top個出す。1問に札が複数付くので、合計は問題数と合わない */
export function puzzleText(list, { min = 5, top = 5 } = {}) {
  if (!list.length) return "0問";
  const by = tally(list), win = list.filter((x) => x.win).length;
  const lines = [`${list.length}問、正解${win}問（${pct(win, list.length)}）`];
  const phases = Object.entries(PHASES).filter(([t]) => by.has(t)).map(([t, name]) => show([name, by.get(t)]));
  if (phases.length) lines.push(`場面：${phases.join("、")}`);
  const low = [...by].filter(([t, s]) => !PHASES[t] && !NOT_SKILL.has(t) && s.n >= min && s.win < s.n)
    .sort(([, a], [, b]) => a.win / a.n - b.win / b.n || b.n - a.n).slice(0, top).map(([t, s]) => show([NAMES[t] ?? t, s]));
  if (low.length) lines.push(`正解率が低いテーマ（${min}問以上）：${low.join("、")}`);
  return lines.join("\n");
}
