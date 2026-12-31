// 記録から、週の数字と次の課題の案を出す。通信はしない。
// 判定の数はconfig.jsonのlimits、変えることの文はadviceで変えられる。
import { mondayOf, jstDate, addDays } from "./time.mjs";
import { CLASSES } from "./schema.mjs";

const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };
const r2 = (x) => (x === null ? null : Math.round(x * 100) / 100);
const pct = (x) => `${Math.round(x * 100)}%`;
const lostOnTime = (g) => g.終わり方 === "時間切れ" && g.結果 === "負";
const count = (rows, col, values) => values.map((v) => [v, rows.filter((r) => r[col] === v).length]).filter(([, n]) => n).sort((a, b) => b[1] - a[1]);
const toDay = (v) => (v ? (v.length === 10 ? v : jstDate(Date.parse(v))) : null);

// 「変えること」の文。config.jsonのadviceに書いたものだけが、ここの標準の文と入れ替わる
export const ADVICE = {
  時間切れ負け: "15+10を30+20に替えて指す",
  気づかなかった: "指す前に、相手の王手、取る手、脅しを毎手確かめ、守りのパズルを足す",
  見えたのにやめた: "怖くてやめた手を毎局1つ書き出し、あとで続きを読む",
  読み違えた: "パズルは相手の最善の受けまで読み切ってから指す",
  大悪手: "指す前に、相手の王手、取る手、脅しを毎手確かめ、パズルは守りの問題に絞る",
  序盤: "序盤の勉強を30分増やす",
  終盤: "終盤の勉強を週60分に増やす",
};

export function weekNumbers(key, { games, positions, studies }, L) {
  const wk = (v) => v && mondayOf(toDay(v)) === key;
  const all = games.filter((g) => wk(g.日時)), std = all.filter((g) => L.kinds.includes(g.区分)), an = std.filter((g) => g.解析済み);
  const ids = new Set(all.map((g) => g.id));
  const pos = positions.filter((p) => (p.日付 ? wk(p.日付) : p.対局?.some((id) => ids.has(id))));
  const n = (c) => pos.filter((p) => p.分類 === c).length;
  return {
    局数: std.length, 全対局: all.length, 解析済み局数: an.length, "大悪手/局": r2(mean(an.map((g) => g.大悪手 ?? 0))),
    時間切れ負け: std.filter(lostOnTime).length,
    多かった原因: count(all, "負けた原因", ["気づき", "時間", "読み", "終盤"]).map(([k, c]) => `${k} ${c}`).join("、"),
    "20手目の残り秒": median(std.map((g) => g["20手目の残り秒"]).filter((x) => typeof x === "number")),
    気づかなかった: n(CLASSES[0]), 見えたのにやめた: n(CLASSES[1]), 読み違えた: n(CLASSES[2]), 未分類: pos.filter((p) => !p.分類).length,
    勉強の分: studies.filter((s) => wk(s.日付)).reduce((a, s) => a + (s.分 ?? 0), 0),
  };
}

/** その週の終わりまでの直近40局で判定し、案を最大3つ出す。変えるのは1つだけ */
export function coach(key, data, L, advice = {}) {
  const A = { ...ADVICE, ...advice };
  const end = addDays(key, 6);
  const upTo = (v) => v && toDay(v) <= end;
  const std = data.games.filter((g) => L.kinds.includes(g.区分) && upTo(g.日時)).sort((a, b) => Date.parse(b.日時) - Date.parse(a.日時)).slice(0, L.window);
  const an = std.filter((g) => g.解析済み), ids = new Set(std.map((g) => g.id));
  const pos = data.positions.filter((p) => (p.対局?.length ? p.対局.some((id) => ids.has(id)) : false));
  const cls = pos.filter((p) => p.分類);
  const need = L.need, judge = [], change = [];
  const add = (name, have, min, unit, value, bad, evidence, task) => {
    if (have < min) { judge.push(`${name}：${value ?? "まだ数字なし"}。判定まであと${min - have}${unit}`); return; }
    judge.push(`${name}：${value}。${bad ? "変える条件に当たる" : "このまま"}`);
    if (bad) change.push(`${task}（${evidence}）`);
  };

  const tl = std.filter(lostOnTime).length, tr = std.length ? tl / std.length : null;
  add("時間切れ負け", std.length, need.time, "局", tr === null ? null : `${std.length}局中${tl}局（${pct(tr)}）`, tr > L.timeLossRate, `時間切れ負けが${std.length}局中${tl}局`, A.時間切れ負け);

  const top = count(cls, "分類", CLASSES)[0];
  add("ミスの種類", cls.length, need.class, "件", top ? `${top[0]}が${cls.length}件中${top[1]}件（${pct(top[1] / cls.length)}）` : null, top && top[1] / cls.length > L.classShare,
    top ? `「${top[0]}」が${cls.length}件中${top[1]}件` : "", top ? `${A[top[0]]}。週30分をここへ動かす` : "");

  const bl = mean(an.map((g) => g.大悪手 ?? 0));
  add("大悪手", an.length, need.blunder, "局", bl === null ? null : `1局平均${bl.toFixed(2)}回`, bl > L.blunderPerGame, `大悪手が1局平均${bl?.toFixed(2)}回`, A.大悪手);

  const op = an.slice(0, need.opening), ob = op.filter((g) => g["10手目までの最低評価"] !== null && g["10手目までの最低評価"] <= L.openingBadEval).length;
  add("序盤", op.length, need.opening, "局", op.length ? `直近${op.length}局中${ob}局で、10手目までに大きく悪い` : null, op.length && ob / op.length >= L.openingBadRate, `10手目までに大きく悪い対局が${op.length}局中${ob}局`, A.序盤);

  const eg = an.filter((g) => ["問題なし", "取りこぼし"].includes(g.終盤)), ed = eg.filter((g) => g.終盤 === "取りこぼし").length;
  add("終盤", eg.length, need.endgame, "局", eg.length ? `終盤に入った${eg.length}局中${ed}局で取りこぼし` : null, eg.length && ed / eg.length >= L.endgameDropRate, `終盤の取りこぼしが${eg.length}局中${ed}局`, A.終盤);

  // 記録の穴。ここが埋まらないと、上の判定が動かない
  const wk = data.games.filter((g) => upTo(g.日時) && toDay(g.日時) >= key);
  const unseen = wk.filter((g) => !g.見直し済み).length, raw = wk.filter((g) => g.見直し済み && !g.解析済み).length;
  const wkIds = new Set(wk.map((g) => g.id)), open = data.positions.filter((p) => !p.分類 && p.対局?.some((id) => wkIds.has(id))).length;
  const hole = unseen ? `新しく指す前に、見直していない${unseen}局を自力で見直す` : raw ? `見直しが済んだ${raw}局に、Lichessの解析をかける` : open ? `大悪手${open}件に、3分類のどれかを付ける` : null;

  const now = weekNumbers(key, data, L), prev = weekNumbers(addDays(key, -7), data, L);
  const proposals = [];
  if (hole) proposals.push(hole);
  if (change.length) proposals.push(change[0]);
  if (!wk.length) proposals.push("まず15+10を1局だけ指して、自力で見直す");
  else if (!change.length) proposals.push("やり方は変えず、予定していた来週の内容を進める");

  const trend = prev.局数 && now.局数 && prev["大悪手/局"] !== null && now["大悪手/局"] !== null ? `前の週の大悪手は1局${prev["大悪手/局"].toFixed(2)}回、今週は${now["大悪手/局"].toFixed(2)}回` : null;
  const live = std.filter((g) => g.配信中 && g.解析済み), off = std.filter((g) => !g.配信中 && g.解析済み);
  const stream = live.length >= 3 && off.length >= 3 ? `大悪手は配信中${mean(live.map((g) => g.大悪手 ?? 0)).toFixed(2)}回、配信外${mean(off.map((g) => g.大悪手 ?? 0)).toFixed(2)}回（1局あたり）` : null;
  return { numbers: now, judge: [...judge, trend, stream].filter(Boolean), proposals, later: change.slice(1) };
}
