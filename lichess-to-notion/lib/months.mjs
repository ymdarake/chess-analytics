// 月ごとのまとめと、テーマごとの移り変わりを作る。通信はしない。
import { jstDate } from "./time.mjs";
import { tally, isSkill, themeName, isPhase } from "./puzzles.mjs";

export const monthOf = (ymd) => ymd.slice(0, 7);
export const monthTitle = (m) => `${+m.slice(0, 4)}年${+m.slice(5)}月`;
export const prevMonth = (m) => (m.endsWith("-01") ? `${+m.slice(0, 4) - 1}-12` : `${m.slice(0, 5)}${String(+m.slice(5) - 1).padStart(2, "0")}`);
const pct = (a, n) => (n ? Math.round((a / n) * 100) : null);
const r2 = (x) => Math.round(x * 100) / 100;

/** 難しさ込みの点。Lichessのパズルダッシュボードの「performance」と同じ式 */
export const score = ({ n, win, rating }) => Math.round(rating / n - 500 + (1000 * win) / n);
/** 1マス100点、16マスの棒。fromより下は空、上は全部埋まる */
export function scoreBar(v, from) {
  if (v === null || v === undefined) return "";
  const k = Math.max(0, Math.min(16, Math.round((v - from) / 100)));
  return `${"█".repeat(k)}${"░".repeat(16 - k)} ${v}`;
}
export const PUZZLE_FROM = 1400, RAPID_FROM = 800;

/** Lichessの点の履歴 [年, 月(0始まり), 日, 点] から、月の最後の点を取り出す。名前は「puzzle」と「Puzzles」のどちらでもよい */
export function monthEnds(history, name) {
  const plain = (x) => String(x).toLowerCase().replace(/s$/, ""), out = new Map(), pts = history?.find((h) => plain(h.name) === plain(name))?.points ?? [];
  for (const [y, m, , r] of [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2])) out.set(`${y}-${String(m + 1).padStart(2, "0")}`, r);
  return out;
}

/** パズルを月ごとに分ける。全部そろっている月(first以降)だけ */
export function byMonth(puzzles, first) {
  const out = new Map();
  for (const x of puzzles) { const m = monthOf(jstDate(x.date)); if (first && m < first) continue; if (!out.has(m)) out.set(m, []); out.get(m).push(x); }
  return out;
}

/** 「テーマの推移」の行。1か月にmin問以上解いたテーマだけ。前の月との差は、前に書いた行も見て出す */
export function trendRows(months, min = 5) {
  const rows = [];
  for (const [m, list] of [...months].sort(([a], [b]) => (a < b ? -1 : 1))) for (const [t, s] of tally(list)) {
    if (!isSkill(t) || s.n < min) continue;
    const v = score(s);
    rows.push({ 月とテーマ: `${monthTitle(m)} ${themeName(t)}`, テーマ: themeName(t), 月: `${m}-01`, 棒: scoreBar(v, PUZZLE_FROM), 点: v, 解いた数: s.n, 正解数: s.win, "正解率(%)": pct(s.win, s.n), 種類: isPhase(t) ? "場面" : "テーマ", キー: `${m}:${t}` });
  }
  return rows;
}

/** 得意と苦手。min問以上のテーマが4つ以上あるときだけ、上と下を最大3つずつ */
function strongWeak(list, min = 10) {
  const all = [...tally(list)].filter(([t, s]) => isSkill(t) && !isPhase(t) && s.n >= min).map(([t, s]) => [themeName(t), score(s), s.n]).sort((a, b) => b[1] - a[1]);
  if (all.length < 4) return { 得意: "", 苦手: "" };
  const k = Math.min(3, all.length >> 1), show = (a) => a.map(([t, v, n]) => `${t} ${v}（${n}問）`).join("、");
  return { 得意: show(all.slice(0, k)), 苦手: show(all.slice(-k).reverse()) };
}

/** 「月の記録」の1行。取れなかった項目は書かず、前の値を残す */
export function monthRow(m, { games, studies }, { puzzles, ends }, kinds) {
  const inM = (v) => v && monthOf(v.length === 10 ? v : jstDate(Date.parse(v))) === m;
  const all = games.filter((g) => inM(g.日時)), std = all.filter((g) => kinds.includes(g.区分)), an = std.filter((g) => g.解析済み);
  const row = {
    月キー: m, 月: monthTitle(m), 開始日: `${m}-01`,
    局数: std.length, 全対局: all.length, "勝率(%)": pct(std.filter((g) => g.結果 === "勝").length + std.filter((g) => g.結果 === "分").length / 2, std.length),
    "大悪手/局": an.length ? r2(an.reduce((a, g) => a + (g.大悪手 ?? 0), 0) / an.length) : null,
    勉強の分: studies.filter((s) => inM(s.日付)).reduce((a, s) => a + (s.分 ?? 0), 0),
  };
  const p = ends?.puzzle.get(m), r = ends?.rapid.get(m);
  if (p !== undefined) Object.assign(row, { パズル点: p, パズルの棒: scoreBar(p, PUZZLE_FROM) });
  if (r !== undefined) Object.assign(row, { ラピッド: r, ラピッドの棒: scoreBar(r, RAPID_FROM) });
  if (puzzles) {
    const list = puzzles.get(m) ?? [], win = list.filter((x) => x.win).length;
    Object.assign(row, { 解いた数: list.length, "正解率(%)": pct(win, list.length), 問題の難しさ: list.length ? Math.round(list.reduce((a, x) => a + (x.puzzle?.rating ?? 0), 0) / list.length) : null, ...strongWeak(list) });
  }
  return row;
}
