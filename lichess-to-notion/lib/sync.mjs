// 取り込みの本体。キーで既存の行を探し、違う列だけを書く。本人の列には書かない。
import { TABLES, ORDER } from "./schema.mjs";
import { checkTypes } from "./setup.mjs";
import { toNotion, fromNotion, same } from "./notion.mjs";
import { deriveGame } from "./derive.mjs";
import { historyRow, puzzleKey } from "./puzzles.mjs";
import { coach } from "./coach.mjs";
import { monthRow, trendRows, monthOf } from "./months.mjs";
import { jstDate, mondayOf, addDays, weekTitle } from "./time.mjs";

export class Table {
  constructor(notion, name, ds, state, dry) { Object.assign(this, { notion, name, ds, dry, made: 0, changed: 0, kept: 0, skipped: 0 }); this.cols = TABLES[name].columns; this.key = TABLES[name].key; this.keyFrom = TABLES[name].keyFrom; this.state = state[name] ??= {}; }
  async load() {
    this.rows = await this.notion.rows(this.ds, Object.keys(this.cols));
    this.byKey = new Map(); this.doubles = [];
    if (!this.key) return;
    for (const r of this.rows) {
      const k = r[this.key] || r[this.keyFrom]; if (!k) continue;
      if (this.byKey.has(k)) this.doubles.push(k); else { this.byKey.set(k, r); this.state[k] = r.id; }
    }
  }
  /** 無ければ作り、あれば違う列だけ直す。本人がNotionで捨てた行は戻さない */
  async upsert(want) {
    for (const c of Object.keys(want)) if (this.cols[c]?.by !== "auto") throw new Error(`${this.name}の「${c}」は本人の列です`);
    const k = want[this.key];
    let row = this.byKey.get(k);
    if (!row && this.state[k]) {
      row = await this.recall(this.state[k]);
      if (!row) { this.skipped++; return null; }
      this.byKey.set(k, row); this.rows.push(row);
    }
    if (!row) {
      this.made++;
      row = { id: `dry-${this.name}-${k}`, ...Object.fromEntries(Object.entries(this.cols).map(([c, d]) => [c, ["relation", "multi_select"].includes(d.type) ? [] : d.type === "checkbox" ? false : null])), ...want };
      if (!this.dry) { row.id = (await this.notion.createPage(this.ds, this.encode(want), { name: this.key, value: k })).id; this.state[k] = row.id; }
      this.byKey.set(k, row); this.rows.push(row); return row;
    }
    return this.patch(row, want);
  }
  async patch(row, want) {
    const diff = Object.fromEntries(Object.entries(want).filter(([c, v]) => !same(this.cols[c].type, row[c], v)));
    if (!Object.keys(diff).length) { this.kept++; return row; }
    this.changed++;
    if (!this.dry) await this.notion.updatePage(row.id, this.encode(diff));
    return Object.assign(row, diff);
  }
  encode(o) { return Object.fromEntries(Object.entries(o).map(([c, v]) => [c, toNotion(this.cols[c].type, v)])); }
  /** 前に作った行が一覧に無いとき、直接読む。捨ててあればnull */
  async recall(id) {
    try {
      const p = await this.notion.page(id);
      return p.in_trash ? null : { id, ...Object.fromEntries(Object.entries(p.properties).map(([c, v]) => [c, fromNotion(v)])) };
    } catch (e) { if (e.status === 404) return null; throw e; }
  }
}

export async function sync({ notion, cfg, ids, state, lichess, dry, now, log }) {
  const use = ORDER.filter((t) => ids?.[t] || !TABLES[t].optional);
  for (const t of use) {
    if (!ids?.[t]) throw new Error("表の番号がありません。先に node chess.mjs setup を動かしてください");
    checkTypes(t, (await notion.dataSource(ids[t])).properties);
  }
  const T = Object.fromEntries(use.map((t) => [t, new Table(notion, t, ids[t], state, dry)]));
  for (const t of use) await T[t].load();
  for (const t of use) if (T[t].doubles.length) log(`注意：「${t}」に同じキーの行が2つ以上あります：${T[t].doubles.slice(0, 5).join("、")}。先に見つかった行だけを直します`);

  // Lichessは、解き直すと結果を最後のもので上書きする。先に書いた行があれば、その最初の結果を使う
  // lastはLichessのいまの結果、seenは本人が見て印を付けた問題
  const before = new Map((T.パズルの履歴?.rows ?? []).map((r) => [r.キー, r]));
  for (const x of lichess.puzzles ?? []) {
    const r = before.get(puzzleKey(x)); x.last = x.win;
    if (r?.結果) x.win = r.結果 === "正解";
    // 問題の難しさは、Lichessで毎日少しずつ動く。最初に書いた値に決めて、行と過去の月の点が動き続けないようにする
    if (Number.isFinite(r?.難しさ) && x.puzzle) x.puzzle.rating = r.難しさ;
    x.seen = Boolean(r?.ミスクリック || r?.解き直し済み);
  }

  // 本人が「ミスクリック」の印を付けた問題は、数と正解率の計算から外す
  if (lichess.build) lichess = { ...lichess, ...lichess.build(new Set((T.パズルの履歴?.rows ?? []).filter((r) => r.ミスクリック).map((r) => r.キー))) };

  const week = (monday) => T.週.upsert({ 週: weekTitle(monday, cfg.planStart), 開始日キー: monday, 開始日: monday });
  const weeks = new Map(), weekId = async (m) => { if (!weeks.has(m)) weeks.set(m, await week(m)); return weeks.get(m)?.id; };
  const link = (id) => (id ? [id] : []);

  const skip = {};
  for (const g of lichess.games) {
    const d = deriveGame(g, cfg.lichess);
    if (d.skip) { skip[d.skip] = (skip[d.skip] ?? 0) + 1; continue; }
    const row = await T.対局.upsert({ ...d.game, 週: link(await weekId(d.week)) });
    if (row) for (const p of d.positions) await T.局面.upsert({ ...p, 対局: [row.id] });
  }
  // 手で書いた学習記録を、日付から週へつなぐ
  for (const r of T.学習記録.rows) if (r.日付) await T.学習記録.patch(r, { 週: link(await weekId(mondayOf(r.日付.slice(0, 10)))) });

  // 直近30日のパズル。解いていないテーマの行は消さず、数を0に戻す
  const P = T.パズルのテーマ;
  if (P && lichess.themes) {
    const seen = new Set();
    for (const row of lichess.themes) { seen.add(row.キー); await P.upsert(row); }
    for (const r of [...P.rows]) if (r.キー && !seen.has(r.キー)) await P.patch(r, { 棒: "", "正解率(%)": null, 解いた数: 0, 正解数: 0 });
  }

  const data = { games: T.対局.rows, positions: T.局面.rows, studies: T.学習記録.rows };
  const thisWeek = mondayOf(jstDate(now));
  await weekId(thisWeek);
  const touched = new Set([...weeks.keys(), addDays(thisWeek, -7), thisWeek].filter((k) => k <= thisWeek && T.週.byKey.has(k)));
  let report;
  for (const key of [...touched].sort()) {
    const c = coach(key, data, cfg.limits, cfg.advice);
    await T.週.upsert({ 開始日キー: key, ...c.numbers, 判定: c.judge.join("\n"), ...(key === thisWeek ? lichess.live(key) : lichess.week?.(key) ?? {}) });
    if (key === thisWeek) report = c;
  }
  const next = addDays(thisWeek, 7);
  await weekId(next);
  await T.週.upsert({ 開始日キー: next, 課題の案: report.proposals.map((p, i) => `${i + 1}. ${p}`).join("\n") });

  // 月の記録と、テーマの推移
  const byM = lichess.months, M = T.月の記録;
  if (M) {
    const months = new Set([monthOf(jstDate(now)), ...(byM?.keys() ?? []), ...(lichess.ends ? [...lichess.ends.puzzle.keys(), ...lichess.ends.rapid.keys()] : [])]);
    for (const x of [...data.games.map((g) => g.日時), ...data.studies.map((s) => s.日付)]) if (x) months.add(monthOf(x.length === 10 ? x : jstDate(Date.parse(x))));
    for (const m of [...months].sort()) await M.upsert(monthRow(m, data, { puzzles: byM && m >= (lichess.first ?? "") ? byM : null, ends: lichess.ends }, cfg.limits.kinds));
  }
  // 印を付けて5問を切ったテーマも、前に書いた行があれば直す
  if (T.テーマの推移 && byM) for (const row of trendRows(byM, 1)) if (row.解いた数 >= 5 || T.テーマの推移.byKey.has(row.キー)) await T.テーマの推移.upsert(row);
  let redo = 0, open;
  if (T.パズルの履歴 && lichess.puzzles) {
    const H = T.パズルの履歴, fresh = lichess.puzzles.filter((x) => x.puzzle?.id && !H.byKey.has(puzzleKey(x))).length;
    if (fresh > 50 && !dry) log(`パズルの履歴を${fresh}問書きます。終わるまで数分かかります`);
    // Lichessで解き直して正解した問題に、一度だけ「解き直し済み」を付ける。本人が外した印は付け直さない
    const ticked = (state.解き直し ??= {});
    for (const x of lichess.puzzles) {
      if (!x.puzzle?.id) continue;
      const row = await H.upsert(historyRow(x)), k = puzzleKey(x);
      if (!row || x.win || row.ミスクリック) continue;
      if (!x.last) { delete ticked[k]; continue; }
      if (!ticked[k] && !row.解き直し済み) { await H.patch(row, { 解き直し済み: true }); redo++; }
      ticked[k] = true;
    }
    // まだ解き直していない、いちばん古い問題の日。次回はここから読まないと、解き直しに気づけない
    open = H.rows.filter((r) => r.結果 === "不正解" && !r.解き直し済み && !r.ミスクリック && r.解いた日).map((r) => r.解いた日.slice(0, 10)).sort()[0] ?? null;
  }
  return { T, skip, redo, open, report, live: lichess.live, thisWeek, row: T.週.byKey.get(thisWeek) };
}
