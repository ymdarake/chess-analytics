#!/usr/bin/env node
// Lichessの記録をNotionへ取り込む。使い方は node chess.mjs help
import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Notion, secret, keychain } from "./lib/notion.mjs";
import { fetchGames, fetchUser, fetchStorm, fetchPuzzles, fetchHistory, fetchPuzzleDashboard } from "./lib/lichess.mjs";
import { deriveGame } from "./lib/derive.mjs";
import { setup } from "./lib/setup.mjs";
import { sync } from "./lib/sync.mjs";
import { ORDER, titleOf } from "./lib/schema.mjs";
import { coach } from "./lib/coach.mjs";
import { puzzleText, themeRows, puzzleKey } from "./lib/puzzles.mjs";
import { byMonth, monthEnds, monthOf, prevMonth } from "./lib/months.mjs";
import { redone, DAYS } from "./lib/redo.mjs";
import { auto, autoStart, autoEnd, takeLock, autoFile } from "./lib/auto.mjs";
import { init, askTty } from "./lib/init.mjs";
import { send } from "./lib/send.mjs";
import { dayMs, jstDate, jstStamp, addDays, weekTitle, mondayOf, stormDate } from "./lib/time.mjs";

const HELP = `使い方: node chess.mjs <命令> [--dry-run] [--all] [--file 対局.ndjson] [--config 設定.json]
  init     はじめの準備。設定、鍵、表、自動の取り込みを、順に聞きながら済ませる(Macだけ)
           表を別のページやワークスペースへ複製したあとは、init --page 複製した「Lichess用」のURL
  preview  Lichessから読んで画面に出すだけ。Notionの鍵は要らない
  setup    Notionに表を8つ作る(今ある表は使い回す)
  sync     取り込んで、週の数字と来週の課題の案を書く
  week     今週の数字、判定、来週の課題の案を画面に出す(書き込まない)
  auto     syncを1時間ごとに自動で動かす(Macだけ)。auto on で始め、auto off で止め、auto status で様子を見る
  send     設定と記録を、sshでつながる別のMacへ移す。send 送り先 [相手のフォルダ]
  --dry-run  syncで、書かずに件数だけ出す
  --all      直近28日だけでなく、config.jsonのsinceから全部見直す
  --force    setupで、前に使っていた表や行が見つからなくても進める
  --file     Lichessの代わりに、保存した対局を読む`;

const { values: o, positionals: [cmd, sub, third] } = parseArgs({ allowPositionals: true, options: { "dry-run": { type: "boolean" }, all: { type: "boolean" }, file: { type: "string" }, config: { type: "string" }, now: { type: "string" }, auto: { type: "boolean" }, page: { type: "string" }, force: { type: "boolean" } } });
const cfgPath = resolve(o.config ?? join(dirname(fileURLToPath(import.meta.url)), "config.json"));
const data = join(dirname(cfgPath), "data");
const now = o.now ? Date.parse(o.now) : Date.now();
const log = (s) => console.log(s);
const readJson = (p, d) => (existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : d);
const save = (p, v) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p + ".tmp", v); renameSync(p + ".tmp", p); };
const statePath = join(data, "state.json");

/** 生の対局は1局1ファイルで手元にも残す。Notionをやめても、サイトを作るときも、ここから作り直せる */
function keepRaw(games) { for (const g of games) if (/^[A-Za-z0-9]{1,16}$/.test(g.id)) save(join(data, "games", `${g.id}.json`), JSON.stringify(g)); }

async function loadGames(cfg, state = {}) {
  if (o.file) return readFileSync(o.file, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
  // 長く動かさなかったときに間が抜けないよう、前に動かした日からさかのぼる
  const last = [state.last ?? cfg.since, jstDate(now)].sort()[0];
  const since = o.all ? dayMs(cfg.since) : Math.max(dayMs(cfg.since), dayMs(addDays(last, -cfg.refetchDays)));
  const games = await fetchGames(cfg.lichess, since, secret("LICHESS_TOKEN", "chess-lichess"));
  keepRaw(games); return games;
}

/** 今のレートなど、週の行に書く「いま」の値。取れない項目は書かない(前の値を残す) */
async function loadLive(cfg, state = {}) {
  if (o.file) return () => ({});
  const token = secret("LICHESS_TOKEN", "chess-lichess"), miss = (n) => (e) => { log(`注意：${n}を取れませんでした（${e.message}）`); return null; };
  const user = await fetchUser(cfg.lichess).catch(miss("レート")), storm = await fetchStorm(cfg.lichess).catch(miss("Storm"));
  const history = await fetchHistory(cfg.lichess, token).catch(miss("点の履歴"));
  // 初めて(または--all)は登録した日から全部。2回目からは、前に動かした日の前の月から。30日前のほうが古ければ、そこから
  const today = jstDate(now), d30 = addDays(today, -29), first = typeof state.history === "string" && !o.all ? prevMonth(monthOf([state.history, today].sort()[0])) : null;
  // まだ解き直していない古い問題があれば、その日から。解き直しても、Lichessの日付は最初に解いた日のまま
  const from = first === null ? null : dayMs([addDays(today, -DAYS), `${first}-01`, state.open ?? today].sort()[0]);
  const puz = token ? await fetchPuzzles(from, token).catch(miss("パズルの履歴")) : null;
  const dash = puz ? await fetchPuzzleDashboard(DAYS, token).catch(miss("解き直しの数")) : null;
  // 読んだ範囲より前の週は、数が欠けるので書かない
  const weekOf = (list) => (key) => (list && (from === null || key >= jstDate(from)) ? { "パズル(週)": puzzleText(list.filter((x) => { const d = jstDate(x.date); return d >= key && d <= addDays(key, 6); })) } : {});
  const liveOf = (list) => (key) => {
    const out = {}, r = user?.perfs?.rapid, p = user?.perfs?.puzzle;
    if (r?.games) Object.assign(out, { ラピッド: r.rating, 偏差: r.rd });
    if (p?.games) Object.assign(out, { パズル点: p.rating, パズル累計: p.games });
    const days = (storm?.days ?? []).filter((d) => { const s = stormDate(d._id, now); return s >= key && s <= addDays(key, 6); });
    if (days.length) out["Storm最高(週)"] = Math.max(...days.map((d) => d.score));
    return Object.assign(out, weekOf(list)(key));
  };
  const ends = history?.length ? { puzzle: monthEnds(history, "puzzle"), rapid: monthEnds(history, "rapid") } : null;
  if (user?.perfs?.puzzle?.games && !ends?.puzzle.size) log("注意：パズルの点の履歴が空でした。月の記録の点は空のままです");
  // badは、計算から外す問題のキー
  const build = (bad = new Set()) => {
    const list = puz && puz.filter((x) => !bad.has(puzzleKey(x)));
    return { live: liveOf(list), week: weekOf(list), themes: list && themeRows(list.filter((x) => jstDate(x.date) >= d30)), months: list && byMonth(list, first) };
  };
  return Object.assign(liveOf(puz), build(), { build, puzzles: puz, first, ends, dash });
}

/** 最初は間違えたのに「正解」になっているかもしれない問題を、画面に出す。書き込みはしない */
function printRedone(r) {
  if (!r) return;
  if (r.differ) { log(`解き直しの確認：Lichessは${r.differ[0]}問、こちらは${r.differ[1]}問で数が違うため、比べられませんでした`); return; }
  if (!r.n) { log("解き直しの確認：最初の結果は、Lichessの数と合っています"); return; }
  const max = 15;
  log(`解き直しの確認：最初は間違えたのに「正解」になっているかもしれない問題が${r.n}問あります。${r.found.length ? (r.sure && r.found.length === r.n ? "次の問題です" : `候補は次の${r.found.length}問です`) : "候補は絞れませんでした"}`);
  for (const x of r.found.slice(0, max)) log(`- ${jstStamp(x.date).slice(0, 16).replace("T", " ")}  難しさ${x.puzzle.rating ?? "-"}  https://lichess.org/training/${x.puzzle.id}`);
  if (r.found.length > max) log(`  ほか${r.found.length - max}問`);
  if (r.found.length) log("  最初に正解した問題をもう一度解いたときも、ここに出ます。間違えていた問題は、Notionの「パズルの履歴」で結果を「不正解」に直してください");
}

function needNotion() {
  const token = secret("NOTION_TOKEN", "chess-notion");
  if (!token) throw new Error("Notionの鍵がありません。node chess.mjs init を打つと、入れられます");
  return new Notion(token);
}

function printWeek(key, cfg, c, live = {}) {
  const n = c.numbers;
  log(`${weekTitle(key, cfg.planStart)}`);
  log(`局数 ${n.局数}（全対局 ${n.全対局}、解析済み ${n.解析済み局数}）／大悪手 ${n["大悪手/局"] ?? "数字なし"}回/局／時間切れ負け ${n.時間切れ負け}${live.ラピッド ? `／ラピッド ${live.ラピッド}（偏差 ${live.偏差}）` : ""}`);
  log(`ミス 気づかなかった ${n.気づかなかった}、見えたのにやめた ${n.見えたのにやめた}、読み違えた ${n.読み違えた}、未分類 ${n.未分類}${n.多かった原因 ? `／負けた原因 ${n.多かった原因}` : ""}`);
  if (live["パズル(週)"]) log(`パズル ${live["パズル(週)"]}`);
  log("判定"); for (const j of c.judge) log(`- ${j}`);
  if (!c.proposals.length) { log("来週の課題の案は、見直しと分類の記録も使うので、syncのあとに出ます"); return; }
  log("来週の課題の案"); c.proposals.forEach((p, i) => log(`${i + 1}. ${p}`));
  for (const l of c.later) log(`   次の候補: ${l}`);
}

async function main() {
  if (!["init", "preview", "setup", "sync", "week", "auto", "send"].includes(cmd) || (cmd === "auto" && !["on", "off", "status", undefined].includes(sub))) { log(HELP); process.exitCode = cmd && cmd !== "help" ? 2 : 0; return; }
  if (cmd === "init") {
    const me = fileURLToPath(import.meta.url);
    await init({
      cfgPath, data, save, log, page: o.page, example: join(dirname(me), "config.example.json"), getKey: keychain,
      check: { user: fetchUser, notion: async (key, page) => (await new Notion(key).children(page)).filter((b) => b.type === "child_database" && ORDER.some((t) => [t, titleOf(t)].includes(b.child_database.title))).length, lichess: (key) => fetchPuzzles(Date.now(), key) },
      run: (args) => spawnSync(process.execPath, [me, ...args, "--config", cfgPath], { stdio: "inherit" }).status,
    });
    return;
  }
  if (cmd === "send") {
    const me = fileURLToPath(import.meta.url), lock = join(data, "lock");
    const stopAuto = async () => { if (process.platform !== "darwin" || !existsSync(autoFile())) return false; await auto("off", { script: me, cfgPath, data, keys: {}, log: () => {} }); return true; };
    const hold = existsSync(data); if (hold) takeLock(lock); // 送っている間に取り込みが動いて、中身が変わらないようにする
    try { await send(sub, third, { app: dirname(me), cfgPath, data, log, ask: askTty, stopAuto, stamp: jstStamp(Date.now()).slice(0, 19).replace(/\D/g, "") }); }
    finally { if (hold) rmSync(lock, { force: true }); }
    return;
  }
  const cfg = readJson(cfgPath);
  if (!cfg) throw new Error(`設定がありません: ${cfgPath}。node chess.mjs init を打つと、順に聞きながら作ります`);
  // ページのURLをそのまま貼っても、番号だけを取り出す
  if (cfg.parentPage) cfg.parentPage = cfg.parentPage.split("?")[0].replaceAll("-", "").match(/[0-9a-f]{32}$/i)?.[0] ?? cfg.parentPage;

  if (cmd === "auto") {
    await auto(sub ?? "status", { script: fileURLToPath(import.meta.url), cfgPath, data, keys: { notion: keychain("chess-notion"), lichess: keychain("chess-lichess") }, log });
    return;
  }

  if (cmd === "preview") {
    const live = await loadLive(cfg), games = await loadGames(cfg), key = mondayOf(jstDate(now));
    const rows = games.map((g) => deriveGame(g, cfg.lichess)), ok = rows.filter((r) => r.game);
    log(`Lichessの${cfg.lichess}：${games.length}局を読み、${ok.length}局が取り込みの対象`);
    for (const r of ok) log(`${r.game.対局}  ${r.game.区分}  ${r.game.終わり方}  大悪手${r.game.大悪手 ?? "-"}  20手目残り${r.game["20手目の残り秒"] ?? "-"}秒  ${r.game.序盤名}`);
    const gs = ok.map((r) => ({ ...r.game, id: r.game["Lichess ID"], 見直し済み: false })), ps = ok.flatMap((r) => r.positions.map((p) => ({ ...p, 分類: null, 対局: [r.game["Lichess ID"]] })));
    const lv = live(key); if (Object.keys(lv).length) log(`いま：${Object.entries(lv).filter(([k]) => k !== "パズル(週)").map(([k, v]) => `${k} ${v}`).join("、")}`);
    const c = coach(key, { games: gs, positions: ps, studies: [] }, cfg.limits, cfg.advice);
    printWeek(key, cfg, { ...c, proposals: [], later: [] }, lv);
    return;
  }

  const notion = needNotion(), lock = join(data, "lock");
  const state = readJson(statePath, { ids: {}, pages: {} });
  mkdirSync(data, { recursive: true });
  takeLock(lock);
  try {
    const prepare = async () => {
      const before = state.ids, { ids, copied } = await setup(notion, cfg, log, state, o.force); state.ids = ids; state.parent = cfg.parentPage;
      // 表が別のものに替わったら、前の表の行の記録は捨てる。残すと「本人が捨てた行」と見なし、新しい表に書かない
      // 複製したときは、前に捨てた行の分だけを残す
      for (const t of ORDER) if (before[t] !== state.ids[t]) {
        const old = state.pages[t] ?? {}; delete state.pages[t];
        if (copied?.[t]) state.pages[t] = Object.fromEntries(copied[t].map((k) => [k, old[k]]));
      }
      if (["月の記録", "テーマの推移", "パズルの履歴"].some((t) => before[t] !== state.ids[t])) delete state.history;
      if (before.パズルの履歴 !== state.ids.パズルの履歴) { if (!copied) delete state.pages.解き直し; delete state.open; }
      save(statePath, JSON.stringify(state, null, 1));
    };
    if (cmd === "setup") {
      await prepare();
      log("できました。次は node chess.mjs sync --dry-run"); return;
    }
    if (state.parent && state.parent !== cfg.parentPage) throw new Error("表を置くページが、前と変わっています。先に node chess.mjs init を打ってください");
    const dry = cmd === "week" || Boolean(o["dry-run"]);
    // 更新で表が増えたときは、setupを打ち直さなくても足す
    if (!dry && ORDER.some((t) => state.ids[t]) && ORDER.some((t) => !state.ids[t])) await prepare();
    const live = await loadLive(cfg, state), games = await loadGames(cfg, state);
    try {
      const r = await sync({ notion, cfg, ids: state.ids, state: state.pages, lichess: { games, live, ...live }, dry, now, log });
      if (!dry && live.months && r.T.月の記録 && r.T.テーマの推移 && r.T.パズルの履歴) state.history = jstDate(now); // ここまでのパズルは書き終えた
      if (!dry && !o.file) state.last = jstDate(now);
      if (!dry && r.open !== undefined) state.open = r.open;
      if (cmd === "sync") {
        for (const [t, x] of Object.entries(r.T)) if (x.key) log(`${t}：${dry ? "作る予定" : "作った"} ${x.made}、${dry ? "直す予定" : "直した"} ${x.changed}${x.skipped ? `、捨てた行なので触らない ${x.skipped}` : ""}`);
        if (r.redo) log(`解き直し済み：Lichessで解き直して正解した${r.redo}問に、印を${dry ? "付ける予定" : "付けた"}`);
        for (const [why, n] of Object.entries(r.skip)) log(`対象外 ${n}局：${why}`);
      }
      printWeek(r.thisWeek, cfg, r.report, r.live(r.thisWeek));
      if (cmd === "sync" && live.puzzles && r.T.パズルの履歴) printRedone(redone(live.puzzles, live.dash, now));
    } finally { if (!dry) save(statePath, JSON.stringify(state, null, 1)); }
  } finally { rmSync(lock, { force: true }); }
}
const byAuto = cmd === "sync" && o.auto;
if (byAuto) autoStart(data, log);
main().then(() => { if (byAuto) autoEnd(data); }, (e) => {
  if (byAuto && e.busy) { log("手で打った取り込みが動いているので、今回は休みます"); return; }
  console.error(`止まりました：${e.message}`); process.exitCode = 1;
  if (byAuto) autoEnd(data, e);
});
