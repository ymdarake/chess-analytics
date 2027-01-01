import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, chmodSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync, symlinkSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startMock } from "./mock.mjs";
import { deriveGame, winPercent } from "../lib/derive.mjs";
import { coach } from "../lib/coach.mjs";
import { mondayOf, jstDate, weekTitle, stormDate } from "../lib/time.mjs";
import { ADVICE } from "../lib/coach.mjs";
import { score, scoreBar, monthEnds, prevMonth } from "../lib/months.mjs";
import { puzzleText, bar, boardImage } from "../lib/puzzles.mjs";
import { redone } from "../lib/redo.mjs";
import { auto, autoEnd, plist, stableNode, takeLock, LABEL } from "../lib/auto.mjs";
import { init, pageId } from "../lib/init.mjs";
import { send, remoteDir, httpsUrl } from "../lib/send.mjs";
import { TABLES, ORDER, titleOf } from "../lib/schema.mjs";

const root = new URL("..", import.meta.url).pathname;
const sample = () => readFileSync(join(root, "test/sample-games.ndjson"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const base = { ...JSON.parse(readFileSync(join(root, "config.example.json"), "utf8")), lichess: "sample-me" };
const user = { perfs: { rapid: { games: 40, rating: 1623, rd: 71, prog: 5 }, puzzle: { games: 160, rating: 2405, rd: 80, prog: 0 } } };
const storm = { high: { allTime: 37 }, days: [{ _id: "2027/1/20", score: 34, runs: 2 }, { _id: "2027/1/12", score: 39, runs: 1 }] };
const puzzles = [{ date: Date.parse("2027-01-19T12:00:00+09:00"), win: true, puzzle: { themes: ["fork"] } }, { date: Date.parse("2027-01-20T12:00:00+09:00"), win: false, puzzle: { themes: ["quietMove"] } }, { date: Date.parse("2027-01-21T12:00:00+09:00"), win: false, puzzle: { themes: ["quietMove", "endgame"] } }];
const NOW = "2027-01-24T21:00:00+09:00", upTo = (iso) => sample().filter((g) => g.createdAt <= Date.parse(iso));

const open = [];
afterEach(() => { for (const f of open.splice(0)) f(); });
async function world(opts = {}) {
  const mock = await startMock({ games: upTo(NOW), user, storm, puzzles, ...opts });
  const dir = mkdtempSync(join(tmpdir(), "chess-")), cfg = join(dir, "config.json");
  writeFileSync(cfg, JSON.stringify({ ...base, parentPage: mock.parent }));
  const run = (args, env = {}, at = NOW) => new Promise((ok) => {
    const p = spawn(process.execPath, [join(root, "chess.mjs"), ...args, "--config", cfg, "--now", at], { env: { PATH: process.env.PATH, NOTION_BASE: mock.base, LICHESS_BASE: mock.base, NOTION_TOKEN: "test-token", ...env } });
    let out = ""; p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d)); p.on("close", (code) => ok({ code, out }));
  });
  open.push(() => { mock.close(); rmSync(dir, { recursive: true }); });
  const writes = () => mock.log.filter((l) => /^(POST \/v1\/(pages|databases$)|PATCH)/.test(l.key)).length;
  return { mock, dir, run, writes };
}
const ready = async (o) => { const w = await world(o); const r = await w.run(["setup"]); assert.equal(r.code, 0, r.out); return w; };

test("setup: 表8つ、つながりの列名、ビューができ、2回目は増えない", async () => {
  const w = await ready();
  assert.deepEqual([...w.mock.dbs.values()].map((d) => d.title), ORDER.map(titleOf));
  const week = [...w.mock.ds.values()].find((d) => d.title === "週の記録").properties;
  assert.ok(week.対局 && week.学習記録);
  assert.equal(w.mock.views.length, 12);
  const r = await w.run(["setup"]);
  assert.equal(r.code, 0, r.out); assert.match(r.out, /今ある表を使います/); assert.equal(w.mock.dbs.size, 8); assert.equal(w.mock.views.length, 12);
});

test("setup: ビューが1つ欠けていたら、もう一度動かすとそれだけ足す", async () => {
  const w = await ready();
  w.mock.views.splice(w.mock.views.findIndex((v) => v.name === "分類ごと"), 1);
  const r = await w.run(["setup"]); assert.equal(r.code, 0, r.out);
  assert.match(r.out, /足りないビュー「分類ごと」を足しました/); assert.equal(w.mock.views.length, 12); assert.equal(w.mock.dbs.size, 8);
});

test("dry-runは何も書かない。syncを2回動かしても行は増えず、2回目は書き込み0件", async () => {
  const w = await ready();
  let n = w.writes(); let r = await w.run(["sync", "--dry-run"]);
  assert.equal(r.code, 0, r.out); assert.equal(w.writes(), n);
  r = await w.run(["sync"]); assert.equal(r.code, 0, r.out);
  const games = w.mock.rows("対局"), pos = w.mock.rows("局面");
  assert.equal(games.length, 42); assert.ok(pos.length > 20); assert.equal(new Set(games.map((g) => g["Lichess ID"])).size, 42);
  assert.ok(games.every((g) => g.週.length === 1)); assert.ok(pos.every((p) => p.対局.length === 1));
  n = w.writes(); r = await w.run(["sync"]);
  assert.equal(r.code, 0, r.out); assert.equal(w.writes(), n, r.out);
  assert.equal(w.mock.rows("対局").length, 42); assert.equal(w.mock.rows("局面").length, pos.length);
  assert.equal(readdirSync(join(w.dir, "data/games")).length, 42);
  assert.ok(!r.out.includes("test-token"));
});

test("手元の記録(state.json)を消しても、行は重複しない", async () => {
  const w = await ready(); await w.run(["sync"]);
  rmSync(join(w.dir, "data/state.json")); await w.run(["setup"]);
  const r = await w.run(["sync"]); assert.equal(r.code, 0, r.out);
  assert.equal(w.mock.rows("対局").length, 42); assert.equal(w.mock.dbs.size, 8);
});

test("あとから解析が付くと数字と局面だけが更新され、本人の列は残る", async () => {
  const w = await ready(); await w.run(["sync"]);
  const g = w.mock.games.find((x) => !x.analysis), row = w.mock.rows("対局").find((r) => r["Lichess ID"] === g.id);
  const mine = w.mock.rows("局面")[0], rich = (s) => ({ rich_text: [{ type: "text", text: { content: s } }] });
  w.mock.set(row.id, { 見直し済み: { checkbox: true }, 教訓: rich("取る前に相手の返事を見る") });
  w.mock.set(mine.id, { 分類: { select: { name: "読み違えた" } }, 教訓: rich("途中の受けを飛ばした") });
  const side = g.players.white.user.id === "sample-me" ? "white" : "black", n = g.moves.split(" ").length, k = side === "white" ? 9 : 10;
  g.players[side].analysis = { inaccuracy: 0, mistake: 0, blunder: 1, acpl: 50, accuracy: 71 };
  g.analysis = Array.from({ length: n }, (_, i) => ({ eval: i + 1 < k ? 0 : side === "white" ? -500 : 500 })); g.analysis[k - 1] = { ...g.analysis[k - 1], best: "e2e4", variation: "e4 e5", judgment: { name: "Blunder", comment: "" } };
  const r = await w.run(["sync"]); assert.equal(r.code, 0, r.out);
  const after = w.mock.rows("対局").find((x) => x.id === row.id);
  assert.equal(after.大悪手, 1); assert.equal(after.解析済み, true); assert.equal(after.見直し済み, true); assert.equal(after.教訓, "取る前に相手の返事を見る"); assert.equal(after["10手目までの最低評価"], -5);
  const p = w.mock.rows("局面").find((x) => x.キー === `${g.id}#${k}`); assert.equal(p.最善手, "e4"); assert.equal(p.勝率の低下, Math.round(50 - winPercent(-500)));
  const kept = w.mock.rows("局面").find((x) => x.id === mine.id); assert.equal(kept.分類, "読み違えた"); assert.equal(kept.教訓, "途中の受けを飛ばした");
});

test("setup: 前の名前「週」の表があれば、そのまま使う。両方あれば止まる", async () => {
  const w = await ready(); const db = [...w.mock.dbs.values()].find((d) => d.title === "週の記録"); db.title = "週";
  let r = await w.run(["setup"]); assert.equal(r.code, 0, r.out); assert.equal(w.mock.dbs.size, 8); assert.equal(db.title, "週");
  w.mock.dbs.set("other", { ...db, id: "other", title: "週の記録" });
  r = await w.run(["setup"]); assert.equal(r.code, 1); assert.match(r.out, /「週の記録」か「週」という表が2つ/);
});

test("週の表を消して、キーが空の行を手で並べた表に替えても、行は重複せず、消した週も入る", async () => {
  const w = await ready(); await w.run(["sync"]);
  const weeks = new Set(w.mock.rows("週の記録").map((x) => x.開始日キー)), old = [...w.mock.dbs.values()].find((d) => d.title === "週の記録"), oldDs = old.data_sources[0].id;
  // 表ごと消えた状態: 対局と学習記録の「週」の列も、つながり先と一緒に消える
  w.mock.dbs.delete(old.id); w.mock.ds.delete(oldDs);
  for (const [id, p] of w.mock.pages) if (p.parent.data_source_id === oldDs) w.mock.pages.delete(id);
  for (const d of w.mock.ds.values()) for (const p of Object.values(d.properties)) if (p.relation?.data_source_id === oldDs) delete d.properties[p.name];
  let r = await w.run(["sync"]); assert.equal(r.code, 1); // 表の番号が古いうちは、書く前に止まる
  r = await w.run(["setup"]); assert.equal(r.code, 0, r.out);
  const now = [...w.mock.ds.values()].find((d) => d.title === "週の記録"), id = (n) => `bbbbbbb${n}-0000-4000-8000-000000000000`;
  ["2027-01-04", "2027-01-11"].forEach((day, i) => {
    w.mock.pages.set(id(i), { id: id(i), parent: { type: "data_source_id", data_source_id: now.id }, in_trash: false, vals: {} });
    w.mock.set(id(i), { 週: { title: [{ type: "text", text: { content: `第${i + 1}週` } }] }, 開始日: { date: { start: day } }, 楽しさ: { number: 4 } });
  });
  r = await w.run(["sync"]); assert.equal(r.code, 0, r.out); assert.doesNotMatch(r.out, /触らない/);
  const rows = w.mock.rows("週の記録"), first = rows.find((x) => x.id === id(0));
  assert.deepEqual(new Set(rows.map((x) => x.開始日キー)), weeks); assert.equal(rows.length, weeks.size);
  assert.equal(first.開始日キー, "2027-01-04"); assert.equal(first.楽しさ, 4); assert.ok(first.局数 > 0);
  assert.ok(w.mock.rows("対局").every((g) => g.週.length === 1)); assert.equal(w.mock.rows("対局").length, 42);
  const n = w.writes(); await w.run(["sync"]); assert.equal(w.writes(), n);
});

test("表を別のワークスペースへ複製して続ける：行は重複せず、本人の列、印、最初の結果、つながりが残る", async () => {
  const at = Date.parse("2027-01-19T12:00:00+09:00"), list = Array.from({ length: 6 }, (_, i) => ({ date: at + i * 6e4, win: i > 2, puzzle: { id: `move${i}`, rating: 2000, themes: ["fork"] } }));
  const w = await ready({ puzzles: list }), key = { LICHESS_TOKEN: "lichess-token" }, rows = (t) => w.mock.rows(t), cfg = join(w.dir, "config.json"), rich = (s) => ({ rich_text: [{ type: "text", text: { content: s } }] });
  let r = await w.run(["sync"], key); assert.equal(r.code, 0, r.out);
  const puz = (i) => rows("パズルの履歴").find((x) => x.キー.startsWith(`move${i}@`));
  w.mock.set(puz(0).id, { ミスクリック: { checkbox: true }, メモ: rich("手がすべった") }); list[1].win = true; list[2].win = true;
  await w.run(["sync"], key); w.mock.set(puz(2).id, { 解き直し済み: { checkbox: false } }); // 自動で付いた印を、本人が外した
  w.mock.set(rows("対局")[0].id, { 教訓: rich("急がない") }); w.mock.set(rows("週の記録")[0].id, { ふりかえり: rich("良い週") });
  const gone = rows("対局")[5]; w.mock.pages.get(gone.id).in_trash = true; await w.run(["sync"], key);
  const names = [...ORDER.map(titleOf)], look = () => JSON.stringify(names.map((t) => rows(t).map(({ id, 週, 対局, 局面, 学習記録, ...x }) => x))), count = () => names.map((t) => rows(t).length), before = look(), n0 = count();
  const parent = w.mock.copy(); writeFileSync(cfg, JSON.stringify({ ...JSON.parse(readFileSync(cfg, "utf8")), parentPage: parent }));
  let n = w.writes(); r = await w.run(["sync"], key); assert.equal(r.code, 1); assert.match(r.out, /前と変わっています/); assert.equal(w.writes(), n);
  // 複製の途中: 行が足りない、表が足りない。どちらも何も書かずに止まる
  const late = [...w.mock.pages].find(([, p]) => p.parent.data_source_id === [...w.mock.ds.values()].find((d) => d.title === "パズルの履歴").id); w.mock.pages.delete(late[0]);
  r = await w.run(["setup"]); assert.equal(r.code, 1); assert.match(r.out, /まだ無い行があります：対局 1行、パズルの履歴 1行/);
  const db = [...w.mock.dbs.values()].find((d) => d.title === "テーマの推移"); w.mock.dbs.delete(db.id);
  r = await w.run(["setup"]); assert.equal(r.code, 1); assert.match(r.out, /まだ無い表があります：テーマの推移/); assert.equal(w.writes(), n);
  w.mock.dbs.set(db.id, db); w.mock.pages.set(...late);
  r = await w.run(["setup"]); assert.equal(r.code, 1); assert.match(r.out, /まだ無い行があります：対局 1行。/); // 前に捨てた行だけになった
  r = await w.run(["setup", "--force"]); assert.equal(r.code, 0, r.out); assert.equal(w.mock.dbs.size, 8); assert.doesNotMatch(r.out, /作りました|足しました/); assert.equal(w.writes(), n);
  r = await w.run(["sync"], key); assert.equal(r.code, 0, r.out); assert.deepEqual(count(), n0); assert.match(r.out, /対局：作った 0、直した 0、捨てた行なので触らない 1/);
  const sorted = (s) => JSON.parse(s).map((t) => t.map((x) => JSON.stringify(x)).sort()); assert.deepEqual(sorted(look()), sorted(before)); assert.equal(w.writes(), n, r.out);
  assert.ok(!puz(2).解き直し済み); assert.equal(puz(0).メモ, "手がすべった"); assert.equal(puz(1).結果, "不正解");
  const weeks = new Set(rows("週の記録").map((x) => x.id)); assert.ok(rows("対局").every((g) => weeks.has(g.週[0])));
  // つながりが元の表を指したままなら、書く前に止まる
  const rel = [...w.mock.ds.values()].find((d) => d.title === "対局").properties.週.relation; rel.data_source_id = "elsewhere";
  r = await w.run(["setup"]); assert.equal(r.code, 1); assert.match(r.out, /別の表につながっています/);
});

test("setup：前に使っていた表が1つも無いページでは、--forceが無ければ作らない", async () => {
  const w = await ready(), dbs = [...w.mock.dbs.keys()]; for (const d of dbs) w.mock.dbs.delete(d);
  let n = w.writes(), r = await w.run(["setup"]); assert.equal(r.code, 1); assert.match(r.out, /1つもありません/); assert.equal(w.writes(), n);
  r = await w.run(["setup", "--force"]); assert.equal(r.code, 0, r.out); assert.equal(w.mock.dbs.size, 8);
  r = await w.run(["sync"]); assert.equal(r.code, 0, r.out);
});

test("init --page：置き場所を替え、前のワークスペースの鍵は新しいものに入れ替える", async () => {
  const dir = mkdtempSync(join(tmpdir(), "init-")), cfgPath = join(dir, "config.json"), A = "a".repeat(32), B = "b".repeat(32), ran = [], out = []; open.push(() => rmSync(dir, { recursive: true }));
  writeFileSync(cfgPath, JSON.stringify({ lichess: "me-1", parentPage: A, materials: ["Deadly"] })); const keys = { "chess-notion": "old", "chess-lichess": "l" }; let answers = ["y", "y", "n", "n"];
  const o = { cfgPath, data: join(dir, "data"), save: (p, v) => writeFileSync(p, v), getKey: (n) => keys[n], platform: "darwin", tty: true, log: (s) => out.push(s), ask: async (q) => { assert.ok(answers.length, q); return answers.shift(); }, add: (n) => { keys[n] = "new"; return true; }, run: async (a) => { ran.push(a.join(" ")); return 0; },
    check: { notion: async (k, p) => { assert.equal(p, B); if (k !== "new") throw Object.assign(new Error("x"), { status: 404 }); return 8; }, lichess: async () => {} } };
  await init({ ...o, page: `https://app.notion.com/p/Lichess-${B}?pvs=4` }); assert.equal(answers.length, 0); assert.deepEqual(ran, ["setup"]);
  const cfg = JSON.parse(readFileSync(cfgPath, "utf8")); assert.equal(cfg.parentPage, B); assert.deepEqual(cfg.materials, ["Deadly"]); assert.match(out.join("\n"), /新しいURLに替えます/);
  await assert.rejects(init({ ...o, page: "だめ" }), /URL/);
});

test("Notionで捨てた行は戻さない", async () => {
  const w = await ready(); await w.run(["sync"]);
  const row = w.mock.rows("対局")[0]; w.mock.pages.get(row.id).in_trash = true;
  const r = await w.run(["sync"]); assert.equal(r.code, 0, r.out);
  assert.equal(w.mock.rows("対局").length, 41); assert.match(r.out, /触らない 1/);
});

test("作成の応答だけ失敗しても重複しない。混雑(429)は待って続ける", async () => {
  const w = await ready();
  w.mock.fail.push({ on: "POST /v1/pages", after: w.mock.err(503, "service_unavailable", "maybe saved") });
  w.mock.fail.push({ on: "POST /v1/pages", before: w.mock.err(429, "rate_limited", "slow down"), headers: { "retry-after": "1" } });
  const r = await w.run(["sync"]); assert.equal(r.code, 0, r.out);
  assert.equal(w.mock.fail.length, 0); assert.equal(w.mock.rows("対局").length, 42);
  assert.equal(new Set(w.mock.rows("週の記録").map((x) => x.開始日キー)).size, w.mock.rows("週の記録").length);
});

test("途中で止まっても、次の回で続きから入る", async () => {
  const w = await ready();
  const rest = w.mock.games.splice(20); let r = await w.run(["sync"]); assert.equal(r.code, 0, r.out); assert.equal(w.mock.rows("対局").length, 20);
  w.mock.games.push(...rest); w.mock.fail.push({ on: "POST /v1/pages", before: w.mock.err(400, "validation_error", "boom") });
  r = await w.run(["sync"]); assert.equal(r.code, 1); assert.match(r.out, /止まりました/); assert.ok(!existsSync(join(w.dir, "data/lock")));
  r = await w.run(["sync"]); assert.equal(r.code, 0, r.out); assert.equal(w.mock.rows("対局").length, 42);
});

test("列名が変わっていたら、書く前に止まる", async () => {
  const w = await ready(); const d = [...w.mock.ds.values()].find((x) => x.title === "対局"); d.properties.結果2 = d.properties.結果; delete d.properties.結果;
  const n = w.writes(), r = await w.run(["sync"]); assert.equal(r.code, 1); assert.match(r.out, /「結果」が無い/); assert.equal(w.writes(), n);
});

test("学習記録は日付から週へつながり、分が合計される。レートとStormも今週の行に入る", async () => {
  const w = await ready();
  const d = [...w.mock.ds.values()].find((x) => x.title === "学習記録"), id = "aaaaaaaa-0000-4000-8000-000000000000";
  w.mock.pages.set(id, { id, parent: { type: "data_source_id", data_source_id: d.id }, in_trash: false, vals: {} });
  w.mock.set(id, { 内容: { title: [{ type: "text", text: { content: "15章" } }] }, 日付: { date: { start: "2027-01-19" } }, 分: { number: 45 } });
  const r = await w.run(["sync"], { LICHESS_TOKEN: "lichess-token" }); assert.equal(r.code, 0, r.out);
  const wk = w.mock.rows("週の記録").find((x) => x.開始日キー === "2027-01-18");
  assert.equal(wk.勉強の分, 45); assert.equal(wk.ラピッド, 1623); assert.equal(wk.偏差, 71); assert.equal(wk["Storm最高(週)"], 34); assert.equal(wk["パズル(週)"], "3問、正解1問（33%）\n場面：終盤 0%（1問中0問）");
  assert.deepEqual(w.mock.rows("学習記録")[0].週, [wk.id]);
  const next = w.mock.rows("週の記録").find((x) => x.開始日キー === "2027-01-25"); assert.match(next.課題の案, /^1\. /); assert.equal(next.今週の課題, "");
});

test("パズルはテーマごとに解いた数と正解率を出し、少ない数のテーマと、形ではない札は出さない", () => {
  const p = (win, ...themes) => ({ win, puzzle: { themes } }), many = (n, x) => Array.from({ length: n }, () => x);
  const list = [...many(6, p(true, "endgame", "fork", "crushing")), ...many(4, p(false, "endgame", "fork", "crushing")), ...many(1, p(true, "middlegame", "quietMove", "long")), ...many(4, p(false, "middlegame", "quietMove", "long")), ...many(4, p(false, "pin")), ...many(5, p(true, "mateIn2")), ...many(5, p(false, "someNewTheme"))];
  assert.equal(puzzleText(list), "29問、正解12問（41%）\n場面：中盤 20%（5問中1問）、終盤 60%（10問中6問）\n正解率が低いテーマ（5問以上）：someNewTheme 0%（5問中0問）、静かな手 20%（5問中1問）、フォーク 60%（10問中6問）");
  assert.equal(puzzleText([]), "0問"); assert.equal(puzzleText([{ win: true }]), "1問、正解1問（100%）");
});

test("パズルのテーマの表：30日ぶんを1テーマ1行で書き、週の文は今週だけ。解かなくなったテーマは0に戻す", async () => {
  const at = (d) => Date.parse(`${d}T12:00:00+09:00`), list = [...puzzles, { date: at("2027-01-10"), win: true, puzzle: { themes: ["quietMove", "crushing", "endgame"] } }];
  const w = await ready({ puzzles: list }), key = { LICHESS_TOKEN: "lichess-token" };
  let r = await w.run(["sync"], key); assert.equal(r.code, 0, r.out);
  const row = (k) => w.mock.rows("パズルのテーマ").find((x) => x.キー === k), q = row("quietMove");
  assert.deepEqual([q.テーマ, q.棒, q["正解率(%)"], q.解いた数, q.正解数, q.種類], ["静かな手", "███░░░░░░░ 33%", 33, 3, 1, "テーマ"]);
  assert.equal(row("endgame").種類, "場面"); assert.equal(row("crushing"), undefined);
  assert.match(w.mock.rows("週の記録").find((x) => x.開始日キー === "2027-01-18")["パズル(週)"], /^3問、正解1問/);
  const n = w.writes(); r = await w.run(["sync"], key); assert.equal(w.writes(), n, r.out);
  list.splice(0, list.length, puzzles[0]); r = await w.run(["sync"], key); assert.equal(r.code, 0, r.out);
  assert.equal(row("quietMove").解いた数, 0); assert.equal(row("quietMove").棒, ""); assert.equal(row("fork").解いた数, 1);
  r = await w.run(["sync"]); assert.equal(r.code, 0, r.out); assert.equal(row("fork").解いた数, 1); // 鍵が無い日は触らない
  assert.equal(bar(0, 5), "░░░░░░░░░░ 0%"); assert.equal(bar(5, 5), "██████████ 100%");
});

test("月の記録とテーマの推移：初回は過去の全部の月を書き、2回目は書き込み0件。前の月より古い行は残る", async () => {
  const at = (d) => Date.parse(`${d}T12:00:00+09:00`), many = (n, d, win, rating, ...themes) => Array.from({ length: n }, (_, i) => ({ date: at(d) + i * 6e4, win, puzzle: { id: `${themes[0]}${win ? "w" : "l"}${i}`, rating, themes } }));
  const list = [...many(4, "2025-03-31", true, 2000, "fork", "long"), ...many(6, "2025-03-31", false, 2000, "fork"), ...many(5, "2027-01-04", true, 2300, "fork"), ...many(3, "2027-01-04", true, 2300, "pin")];
  const history = [{ name: "puzzle", points: [[2025, 2, 30, 1900], [2025, 2, 31, 1950], [2027, 0, 4, 2410]] }, { name: "rapid", points: [[2027, 0, 5, 1600]] }];
  const w = await ready({ puzzles: list, history }), key = { LICHESS_TOKEN: "lichess-token" }, rows = (t) => w.mock.rows(t);
  const d = [...w.mock.ds.values()].find((x) => x.title === "学習記録"), id = "aaaaaaaa-0000-4000-8000-000000000000";
  w.mock.pages.set(id, { id, parent: { type: "data_source_id", data_source_id: d.id }, in_trash: false, vals: {} }); w.mock.set(id, { 内容: { title: [{ type: "text", text: { content: "昔の勉強" } }] }, 日付: { date: { start: "2025-03-31" } } });
  const oldWeek = () => rows("週の記録").find((x) => x.開始日キー === "2025-03-31")["パズル(週)"];
  let r = await w.run(["sync"], key); assert.equal(r.code, 0, r.out);
  const m = (k) => rows("月の記録").find((x) => x.月キー === k), t = (k) => rows("テーマの推移").find((x) => x.キー === k);
  assert.deepEqual([m("2025-03").月, m("2025-03").パズル点, m("2025-03").解いた数, m("2025-03")["正解率(%)"], m("2025-03").問題の難しさ, m("2025-03").局数], ["2025年3月", 1950, 10, 40, 2000, 0]);
  assert.equal(m("2027-01").パズル点, 2410); assert.equal(m("2027-01").ラピッドの棒, "████████░░░░░░░░ 1600"); assert.ok(m("2027-01").全対局 === 42);
  assert.deepEqual([t("2025-03:fork").点, t("2025-03:fork").テーマ, t("2025-03:fork").棒], [1900, "フォーク", "█████░░░░░░░░░░░ 1900"]);
  assert.equal(t("2027-01:fork").点, 2800); assert.equal(t("2027-01:pin"), undefined); assert.equal(t("2025-03:long"), undefined);
  const h = rows("パズルの履歴"), one = h.find((x) => x.キー.startsWith("forkl0@")); assert.equal(h.length, 18);
  assert.deepEqual([one.問題, one.結果, one.難しさ, one.テーマ, one.リンク, one.解いた日.slice(0, 10)], ["2000 フォーク", "不正解", 2000, ["フォーク"], "https://lichess.org/training/forkl0", "2025-03-31"]);
  w.mock.set(one.id, { 解き直し済み: { checkbox: true } });
  assert.match(oldWeek(), /^10問、正解4問/);
  const n = w.writes(); r = await w.run(["sync"], key); assert.equal(r.code, 0, r.out); assert.equal(w.writes(), n, r.out); assert.match(oldWeek(), /^10問/);
  assert.equal(m("2025-03").解いた数, 10); assert.equal(rows("テーマの推移").length, 2);
  r = await w.run(["sync"]); assert.equal(r.code, 0, r.out); assert.equal(m("2027-01").解いた数, 8); // 鍵が無い日は、パズルの数字を消さない
  const me = m("2027-01"); w.mock.set(me.id, { ひとこと: { rich_text: [{ type: "text", text: { content: "よくやった" } }] } });
  r = await w.run(["sync", "--all"], key); assert.equal(m("2027-01").ひとこと, "よくやった"); assert.equal(rows("月の記録").length, 2); assert.equal(rows("パズルの履歴").length, 18); assert.equal(rows("パズルの履歴").find((x) => x.id === one.id).解き直し済み, true);
});

test("ミスクリックの印を付けた問題は、数と正解率から外す。盤面の絵は解く側が手前", async () => {
  const at = Date.parse("2027-01-19T12:00:00+09:00"), list = Array.from({ length: 5 }, (_, i) => ({ date: at + i * 6e4, win: i > 0, puzzle: { id: `abcd${i}`, rating: 2000, themes: ["fork"], fen: "8/8/8/8/8/8/8/K1k5 b - - 0 1", lastMove: "a2a1" } }));
  const w = await ready({ puzzles: list }), key = { LICHESS_TOKEN: "lichess-token" }, rows = (t) => w.mock.rows(t);
  let r = await w.run(["sync"], key); assert.equal(r.code, 0, r.out); assert.match(r.out, /5問、正解4問（80%）/);
  const miss = rows("パズルの履歴").find((x) => x.結果 === "不正解"); assert.equal(miss.盤面, boardImage(list[0].puzzle));
  assert.equal(miss.盤面, "https://lichess1.org/export/fen.gif?fen=8%2F8%2F8%2F8%2F8%2F8%2F8%2FK1k5+b+-+-+0+1&color=black&lastMove=a2a1&variant=standard&theme=brown&piece=cburnett");
  w.mock.set(miss.id, { ミスクリック: { checkbox: true } });
  r = await w.run(["sync"], key); assert.equal(r.code, 0, r.out); assert.match(r.out, /4問、正解4問（100%）/);
  assert.equal(rows("パズルのテーマ")[0].解いた数, 4); assert.equal(rows("月の記録").find((x) => x.月キー === "2027-01").解いた数, 4); assert.equal(rows("テーマの推移")[0]["正解率(%)"], 100);
  assert.equal(rows("パズルの履歴").length, 5);
  const n = w.writes(); r = await w.run(["sync"], key); assert.equal(w.writes(), n, r.out);
});

test("Lichessで解き直して結果が正解に変わっても、最初の結果と数字を残す", async () => {
  const at = Date.parse("2027-01-19T12:00:00+09:00"), list = Array.from({ length: 5 }, (_, i) => ({ date: at + i * 6e4, win: i > 1, puzzle: { id: `redo${i}`, rating: 2000, themes: ["fork"] } }));
  const w = await ready({ puzzles: list }), key = { LICHESS_TOKEN: "lichess-token" }, rows = (t) => w.mock.rows(t);
  let r = await w.run(["sync"], key); assert.equal(r.code, 0, r.out); assert.match(r.out, /5問、正解3問（60%）/);
  list[0].win = true; // 解き直して正解した
  let n = w.writes(); r = await w.run(["sync"], key); assert.equal(r.code, 0, r.out); assert.match(r.out, /5問、正解3問（60%）/); assert.equal(w.writes(), n + 1, r.out); // 書くのは「解き直し済み」の印だけ
  n = w.writes(); r = await w.run(["sync"], key); assert.equal(w.writes(), n, r.out);
  for (const x of list) x.puzzle.rating += 25; // 問題の難しさは、Lichessで日々動く
  n = w.writes(); r = await w.run(["sync"], key); assert.equal(w.writes(), n, r.out); assert.ok(rows("パズルの履歴").every((x) => x.難しさ === 2000)); assert.equal(rows("月の記録").find((x) => x.月キー === "2027-01").問題の難しさ, 2000);
  r = await w.run(["sync", "--all"], key); assert.match(r.out, /5問、正解3問（60%）/);
  assert.equal(rows("パズルの履歴").filter((x) => x.結果 === "不正解").length, 2); assert.equal(rows("パズルのテーマ")[0].正解数, 3); assert.equal(rows("月の記録").find((x) => x.月キー === "2027-01")["正解率(%)"], 60);
});

test("Lichessで解き直して正解すると「解き直し済み」が付く。手で外した印とミスクリックには触らない", async () => {
  const at = Date.parse("2027-01-19T12:00:00+09:00"), list = Array.from({ length: 4 }, (_, i) => ({ date: at + i * 6e4, win: i === 3, puzzle: { id: `tick${i}`, rating: 2000, themes: ["fork"] } }));
  const w = await ready({ puzzles: list }), key = { LICHESS_TOKEN: "lichess-token" }, row = (i) => w.mock.rows("パズルの履歴").find((x) => x.キー.startsWith(`tick${i}@`)), tick = (i, on) => w.mock.set(row(i).id, { 解き直し済み: { checkbox: on } });
  let r = await w.run(["sync"], key); assert.equal(r.code, 0, r.out); assert.doesNotMatch(r.out, /解き直し済み：/); assert.ok([0, 1, 2, 3].every((i) => !row(i).解き直し済み));
  w.mock.set(row(1).id, { ミスクリック: { checkbox: true } }); list[0].win = list[1].win = true;
  const n = w.writes(); r = await w.run(["sync", "--dry-run"], key); assert.match(r.out, /解き直して正解した1問に、印を付ける予定/); assert.equal(w.writes(), n);
  r = await w.run(["sync"], key); assert.match(r.out, /解き直して正解した1問に、印を付けた/); assert.deepEqual([0, 1, 2, 3].map((i) => Boolean(row(i).解き直し済み)), [true, false, false, false]); assert.equal(row(0).結果, "不正解");
  tick(0, false); r = await w.run(["sync"], key); assert.ok(!row(0).解き直し済み, r.out); // 本人が外した
  list[0].win = false; await w.run(["sync"], key); list[0].win = true; r = await w.run(["sync"], key); assert.ok(row(0).解き直し済み, r.out); // もう一度間違え、また正解した
  // 何か月もあとに、古い問題を解き直した
  r = await w.run(["sync"], key, "2027-06-10T21:00:00+09:00"); assert.equal(r.code, 0, r.out); assert.ok(!row(2).解き直し済み);
  list[2].win = true; r = await w.run(["sync"], key, "2027-07-10T21:00:00+09:00"); assert.equal(r.code, 0, r.out); assert.ok(row(2).解き直し済み, r.out); assert.equal(w.mock.rows("月の記録").find((x) => x.月キー === "2027-01").解いた数, 3);
});

test("自動：登録、やり直し、状態、取り消し。鍵が無ければ登録しない", async () => {
  const home = mkdtempSync(join(tmpdir(), "home-")), data = join(home, "app/data"), file = join(home, `Library/LaunchAgents/${LABEL}.plist`); open.push(() => rmSync(home, { recursive: true }));
  let calls = [], out = [], busy = 2; const o = { script: join(home, "Documents/a&b/chess.mjs"), cfgPath: join(home, "c.json"), data, keys: { notion: "secret-n", lichess: "secret-l" }, log: (s) => out.push(s), home, uid: 501, platform: "darwin", wait: 1, ctl: (a) => { calls.push(a.join(" ")); return a[0] === "bootstrap" ? busy-- <= 0 : a[0] === "print" ? existsSync(file) : false; } };
  await auto("on", o);
  assert.deepEqual(calls, [`bootout gui/501/${LABEL}`, ...Array(3).fill(`bootstrap gui/501 ${file}`)]); assert.match(out.join("\n"), /注意：このフォルダはDocumentsの中/);
  const x = readFileSync(file, "utf8"); assert.match(x, /<string>sync<\/string>\n {4}<string>--auto<\/string>/); assert.match(x, /a&amp;b/); assert.match(x, /<key>StartCalendarInterval<\/key>\n {2}<dict>\n {4}<key>Minute<\/key>\n {4}<integer>7<\/integer>/); assert.ok(!x.includes("secret-"));
  out = []; await auto("status", o); assert.match(out.join("\n"), /動いています（毎時7分）\n最後に成功：まだありません/);
  autoEnd(data, null, () => {}, Date.parse("2027-01-20T12:00:00+09:00")); out = []; await auto("off", o); assert.ok(!existsSync(file)); await auto("status", o); assert.match(out.join("\n"), /止まっています.*\n最後に成功：2027-01-20 12:00/);
  await assert.rejects(auto("on", { ...o, keys: {} }), /Notionの鍵/); await assert.rejects(auto("on", { ...o, platform: "linux" }), /Macだけ/);
  busy = 99; await assert.rejects(auto("on", o), /登録できません/); assert.ok(!existsSync(file));
});

test("自動：3回続けて失敗したら知らせ、成功したら数え直す。nodeは変わらない入口を使う", () => {
  const dir = mkdtempSync(join(tmpdir(), "auto-")), told = []; open.push(() => rmSync(dir, { recursive: true }));
  const end = (e) => autoEnd(dir, e, (t) => told.push(t)), bad = new Error("つながりません");
  end(bad); end(bad); assert.equal(told.length, 0); end(bad); assert.equal(told.length, 1); assert.match(told[0], /3回続けて失敗.*つながりません/);
  for (let i = 0; i < 24; i++) end(bad); assert.equal(told.length, 2);
  end(null); end(bad); end(bad); assert.equal(told.length, 2); assert.equal(JSON.parse(readFileSync(join(dir, "auto.json"), "utf8")).fails, 2);
  const bin = join(dir, "bin"); mkdirSync(bin); symlinkSync(process.execPath, join(bin, "node"));
  assert.equal(stableNode(process.execPath, `/nowhere:${bin}`), join(bin, "node")); assert.equal(stableNode(process.execPath, "/nowhere"), process.execPath);
  assert.match(plist({ node: "/n", script: "/s", cfgPath: "/c", log: "/l" }), /<key>RunAtLoad<\/key>\n {2}<true\/>/);
});

test("強制終了で残った札は外して動く。動いている取り込みがあれば、自動は静かに休む", async () => {
  const w = await ready(), lock = join(w.dir, "data/lock"), st = () => JSON.parse(readFileSync(join(w.dir, "data/auto.json"), "utf8"));
  writeFileSync(lock, "999999999"); let r = await w.run(["sync", "--auto"]); assert.equal(r.code, 0, r.out); assert.ok(!existsSync(lock)); assert.ok(st().ok); assert.match(r.out, /^--- 20/);
  writeFileSync(lock, String(process.pid)); r = await w.run(["sync"]); assert.equal(r.code, 1); assert.match(r.out, /別の取り込みが動いています/);
  r = await w.run(["sync", "--auto"]); assert.equal(r.code, 0, r.out); assert.match(r.out, /今回は休みます/); assert.equal(st().fails, 0); assert.ok(existsSync(lock));
  const old = Date.now() / 1000 - 7 * 3600; utimesSync(lock, old, old); takeLock(lock); assert.equal(readFileSync(lock, "utf8"), String(process.pid)); rmSync(lock);
  r = await w.run(["sync", "--auto"], { NOTION_TOKEN: "wrong" }); assert.equal(r.code, 1); assert.equal(st().fails, 1);
});

test("init：足りない所だけを聞く。使えない鍵は入れ直し、見えないページは接続を足すよう伝える", async () => {
  const dir = mkdtempSync(join(tmpdir(), "init-")), cfgPath = join(dir, "config.json"), P = "0123456789abcdef0123456789abcdef"; open.push(() => rmSync(dir, { recursive: true }));
  const keys = {}, out = [], ran = []; let answers, adds = ["bad-n", "good-n", "good-l"], shared = false, tables = 8;
  const fail = (status) => { throw Object.assign(new Error("x"), { status }); };
  const o = { cfgPath, data: join(dir, "data"), example: join(root, "config.example.json"), save: (p, v) => writeFileSync(p, v), getKey: (n) => keys[n] ?? null, platform: "darwin", tty: true, log: (s) => out.push(s),
    ask: async (q) => { out.push(q); assert.ok(answers.length, `余計な質問: ${q}`); return answers.shift(); }, add: (n) => { keys[n] = adds.shift(); return true; }, run: async (a) => { ran.push(a.join(" ")); return 0; },
    check: { user: async (n) => n === "nobody" && fail(404), notion: async (k, page) => { assert.equal(page, P); if (k !== "good-n") fail(401); if (!shared) { shared = true; fail(404); } return tables; }, lichess: async (k) => k !== "good-l" && fail(401) } };
  answers = ["y", "nobody", "me-1", "だめ", `https://app.notion.com/p/Lichess-${P}?v=1`, "y", "y", "n", "y", "y", "y", "y"];
  await init(o); assert.equal(answers.length, 0);
  const cfg = JSON.parse(readFileSync(cfgPath, "utf8")); assert.equal(cfg.lichess, "me-1"); assert.equal(cfg.parentPage, P); assert.equal(cfg.refetchDays, 28);
  assert.deepEqual(ran, ["setup", "sync", "auto on"]); assert.match(out.join("\n"), /使えませんでした[\s\S]*ページが見えません[\s\S]*Lichessの鍵：まだありません/); assert.ok(!/good-|bad-/.test(out.join() + readFileSync(cfgPath, "utf8")));
  ran.length = 0; answers = ["n", "n"]; await init(o); assert.deepEqual(ran, ["setup"]); // 2回目は、取り込みと自動だけを聞く
  delete keys["chess-notion"]; answers = ["n"]; ran.length = 0; await init(o); assert.deepEqual(ran, []);
  keys["chess-notion"] = "good-n"; tables = 0; answers = ["n"]; await init(o); assert.deepEqual(ran, []); // 表の無いページには、聞いてから作る
  rmSync(cfgPath); answers = ["n"]; await init(o); assert.ok(!existsSync(cfgPath));
  await assert.rejects(init({ ...o, tty: false }), /ターミナル/); assert.equal(pageId("https://app.notion.com/p/a-01234567-89ab-cdef-0123-456789abcdef#x"), P);
});

test("send：設定と記録だけを送る。前のものは残し、断れば何も変えない", async () => {
  const top = mkdtempSync(join(tmpdir(), "send-")), A = join(top, "a b"), B = join(top, "b"), rel = "x y/repo/lichess-to-notion", app = join(A, rel), dst = join(B, rel), bin = join(top, "bin"); open.push(() => rmSync(top, { recursive: true }));
  for (const d of [join(app, "data/games"), B, bin]) mkdirSync(d, { recursive: true });
  // 本物のsshの代わりに、ホームだけ違うshで動かす
  writeFileSync(join(bin, "ssh"), `#!/bin/sh\nwhile [ "$1" = -o ]; do shift 2; done\n[ "$1" = -O ] && exit 0\n[ "$1" = studio ] || exit 255\nHOME='${B}' exec sh -c "$2"\n`); chmodSync(join(bin, "ssh"), 0o755);
  const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: join(A, "x y/repo"), stdio: "pipe" });
  writeFileSync(join(app, "chess.mjs"), "1"); writeFileSync(join(app, ".gitignore"), "data/\nconfig.json\n"); git("init", "-q"); git("add", "."); git("commit", "-qm", "x"); git("remote", "add", "origin", join(A, "x y/repo"));
  for (const [f, v] of Object.entries({ "config.json": "new", "data/state.json": "{1}", "data/games/a.json": "g", "data/lock": "1", "data/auto.json": "{}", "data/auto.log": "l" })) writeFileSync(join(app, f), v);
  let out = [], answers = [], off = 0; const o = { app, cfgPath: join(app, "config.json"), data: join(app, "data"), home: A, log: (s) => out.push(s), ask: async () => answers.shift(), stopAuto: async () => { off++; return true; }, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, stamp: "1" };
  answers = ["n"]; await send("studio", undefined, o); assert.ok(!existsSync(dst)); assert.equal(off, 0);
  answers = ["y"]; await send("studio", undefined, o);
  const got = (f) => readFileSync(join(dst, f), "utf8"); assert.equal(got("config.json"), "new"); assert.equal(got("data/games/a.json"), "g"); assert.equal(got("data/state.json"), "{1}");
  assert.deepEqual(readdirSync(join(dst, "data")).sort(), ["games", "state.json"]); assert.equal(off, 1); assert.match(out.join("\n"), /送りました[\s\S]*cd ~\/x\\ y\/repo\/lichess-to-notion && git pull && node chess.mjs init/);
  writeFileSync(join(dst, "config.json"), "theirs"); answers = ["n"]; await send("studio", undefined, { ...o, stamp: "2" }); assert.equal(got("config.json"), "theirs");
  answers = ["y"]; await send("studio", `~/${rel}`, { ...o, stamp: "2" }); assert.equal(got("config.json"), "new"); assert.equal(got("config.json.bak-2"), "theirs"); assert.equal(got("data.bak-2/state.json"), "{1}"); assert.ok(!readdirSync(dst).some((f) => f.startsWith(".incoming")));
  mkdirSync(join(B, "Library/LaunchAgents"), { recursive: true }); writeFileSync(join(B, `Library/LaunchAgents/${LABEL}.plist`), ""); await assert.rejects(send("studio", undefined, o), /auto off/);
  await assert.rejects(send("other", undefined, o), /つながりません/); await assert.rejects(send("-oProxyCommand=x", undefined, o), /送り先/); await assert.rejects(send(undefined, undefined, o), /送り先/);
  assert.equal(remoteDir("/Users/a/r", "/Users/a", "/opt/it's").sh, "'/opt/it'\\''s'"); assert.throws(() => remoteDir("/opt/r", "/Users/a"), /ホームの外/); assert.equal(httpsUrl("git@github.com:u/r.git\n"), "https://github.com/u/r.git");
});

/** Lichessのパズルダッシュボードと同じ数え方。fは解き直して正解した問題のid */
const dashOf = (list, f) => {
  const sum = (a) => ({ nb: a.length, firstWins: a.filter((x) => x.win && !f.includes(x.puzzle.id)).length, replayWins: a.filter((x) => f.includes(x.puzzle.id)).length, puzzleRatingAvg: 2000, performance: 2000 });
  return { days: 30, global: sum(list), themes: Object.fromEntries([...new Set(list.flatMap((x) => x.puzzle.themes))].filter((t) => t !== "short").map((t) => [t, { theme: t, results: sum(list.filter((x) => x.puzzle.themes.includes(t))) }])) };
};

test("取り込む前に解き直した問題を、画面に候補として出す。結果は書き換えない", async () => {
  const at = Date.parse("2027-01-19T12:00:00+09:00"), T = [["fork", "endgame", "short"], ["fork", "middlegame"], ["pin", "endgame"], ["pin", "middlegame"], ["fork", "endgame"]];
  const list = T.map((themes, i) => ({ date: at + i * 6e4, win: i !== 4, puzzle: { id: `sus${i}`, rating: 2000 + i, themes } })), dashboard = dashOf(list, ["sus2"]);
  const w = await ready({ puzzles: list, dashboard }), key = { LICHESS_TOKEN: "lichess-token" }, rows = () => w.mock.rows("パズルの履歴");
  let r = await w.run(["sync"], key); assert.equal(r.code, 0, r.out);
  assert.match(r.out, /かもしれない問題が1問あります。次の問題です\n- 2027-01-19 12:02  難しさ2002  https:\/\/lichess\.org\/training\/sus2\n/); assert.equal((r.out.match(/training\//g) ?? []).length, 1);
  const n = w.writes(); r = await w.run(["sync"], key); assert.equal(w.writes(), n, r.out);
  // 取り込んだあとに解き直した問題は、最初の結果が残っているので候補に出さない
  list[4].win = true; Object.assign(dashboard, dashOf(list, ["sus2", "sus4"]));
  r = await w.run(["sync"], key); assert.match(r.out, /1問あります。次の問題です\n- .*sus2\n/); assert.match(r.out, /5問、正解4問（80%）/);
  // 本人が結果を直すと、数字も直り、候補から消える
  w.mock.set(rows().find((x) => x.リンク.endsWith("sus2")).id, { 結果: { select: { name: "不正解" } } });
  r = await w.run(["sync"], key); assert.match(r.out, /最初の結果は、Lichessの数と合っています/); assert.match(r.out, /5問、正解3問（60%）/); assert.equal(rows().filter((x) => x.結果 === "不正解").length, 2);
});

test("解き直しの候補：絞りきれないとき、数が違うとき、印を付けたとき", () => {
  const now = Date.parse("2027-01-20T12:00:00+09:00"), mk = (id, themes, o = {}) => ({ date: now - 864e5, win: true, last: true, seen: false, puzzle: { id, themes }, ...o }), ids = (r) => r.found.map((x) => x.puzzle.id);
  const list = [mk("a", ["fork"]), mk("b", ["fork"]), mk("c", ["pin"])];
  let r = redone(list, dashOf(list, ["a"]), now); assert.equal(r.n, 1); assert.deepEqual(ids(r), ["a", "b"]);
  assert.deepEqual(redone(list.slice(1), dashOf(list, ["a"]), now), { differ: [3, 2] });
  assert.equal(redone(list, null, now), null); assert.equal(redone(list, dashOf(list, []), now).n, 0);
  assert.equal(redone([mk("a", ["fork"], { seen: true }), ...list.slice(1)], dashOf(list, ["a"]), now).n, 0);
  const old = mk("z", ["pin"], { date: now - 40 * 864e5 }); r = redone([old, ...list], dashOf(list, ["c"]), now); assert.deepEqual(ids(r), ["c"]);
  const many = Array.from({ length: 60 }, (_, i) => mk(`m${i}`, ["fork"])); r = redone(many, dashOf(many, many.slice(0, 20).map((x) => x.puzzle.id)), now); assert.equal(r.n, 20); assert.equal(r.sure, false); assert.equal(r.found.length, 60);
});

test("何か月も動かさなくても、間のパズルと対局が抜けない", async () => {
  const at = (d) => Date.parse(`${d}T12:00:00+09:00`), one = (d) => ({ date: at(d), win: true, puzzle: { id: `p${d.slice(5).replace("-", "")}`, rating: 2000, themes: ["fork"] } });
  const list = [one("2027-01-19")], games = [], w = await ready({ puzzles: list, games }), key = { LICHESS_TOKEN: "lichess-token" };
  let r = await w.run(["sync"], key); assert.equal(r.code, 0, r.out);
  list.push(one("2027-02-10"), one("2027-05-20")); games.push({ ...sample()[0], id: "gapgame1", createdAt: at("2027-02-10") });
  r = await w.run(["sync"], key, "2027-06-10T21:00:00+09:00"); assert.equal(r.code, 0, r.out);
  assert.deepEqual(w.mock.rows("パズルの履歴").map((x) => x.解いた日.slice(0, 10)), ["2027-01-19", "2027-02-10", "2027-05-20"]);
  assert.equal(w.mock.rows("対局").length, 1); assert.equal(w.mock.rows("月の記録").find((x) => x.月キー === "2027-02").解いた数, 1);
});

test("月の計算：点の式、棒、月の最後の点、年またぎ", () => {
  assert.equal(score({ n: 10, win: 5, rating: 20000 }), 2000); assert.equal(scoreBar(2412, 1400), "██████████░░░░░░ 2412");
  assert.equal(scoreBar(900, 1400), "░░░░░░░░░░░░░░░░ 900"); assert.equal(scoreBar(null, 1400), ""); assert.equal(prevMonth("2027-01"), "2026-12"); assert.equal(prevMonth("2027-10"), "2027-09");
  assert.equal(monthEnds([{ name: "Puzzles", points: [[2026, 11, 31, 2412], [2026, 11, 2, 2300]] }], "puzzle").get("2026-12"), 2412); assert.equal(monthEnds(null, "Puzzles").size, 0);
});

test("前の版から更新しても、syncだけで新しい表が足される。Notionで先に作った表は使い回す", async () => {
  const w = await ready(), p = join(w.dir, "data/state.json"), key = { LICHESS_TOKEN: "lichess-token" };
  const old = () => { const s = JSON.parse(readFileSync(p, "utf8")); delete s.ids.パズルのテーマ; writeFileSync(p, JSON.stringify(s)); };
  old(); let r = await w.run(["sync", "--dry-run"], key); assert.equal(r.code, 0, r.out); assert.doesNotMatch(r.out, /パズルのテーマ：/);
  r = await w.run(["sync"], key); assert.equal(r.code, 0, r.out); assert.match(r.out, /パズルのテーマ：今ある表を使います/); assert.equal(w.mock.dbs.size, 8); assert.equal(w.mock.rows("パズルのテーマ").length, 3);
  for (const [k, d] of w.mock.dbs) if (d.title === "パズルのテーマ") w.mock.dbs.delete(k);
  for (const [k, d] of w.mock.ds) if (d.title === "パズルのテーマ") w.mock.ds.delete(k);
  old(); r = await w.run(["sync"], key); assert.equal(r.code, 0, r.out); assert.match(r.out, /パズルのテーマ：作りました/); assert.equal(w.mock.rows("パズルのテーマ").length, 3);
});

test("100件を超えても全部読んで重複しない", async () => {
  const many = Array.from({ length: 130 }, (_, i) => ({ ...sample()[0], id: `many${String(i).padStart(4, "0")}`, createdAt: Date.parse("2027-01-05T00:00:00+09:00") + i * 36e5 }));
  const w = await ready({ games: many }); await w.run(["sync"]);
  rmSync(join(w.dir, "data/state.json")); await w.run(["setup"]); // 手元の記録に頼らず、Notionの一覧だけで見つける
  const n = w.writes(); const r = await w.run(["sync"]);
  assert.equal(r.code, 0, r.out); assert.equal(w.mock.rows("対局").length, 130); assert.equal(w.writes(), n);
});

test("対局0局でも動く。鍵が無い、接続先がおかしいときは止まる", async () => {
  const w = await ready({ games: [] });
  let r = await w.run(["sync"]); assert.equal(r.code, 0, r.out); assert.match(r.out, /1局だけ指して/);
  r = await w.run(["preview"], { NOTION_TOKEN: "" }); assert.equal(r.code, 0, r.out);
  r = await w.run(["sync"], { NOTION_TOKEN: "" }); assert.equal(r.code, 1); assert.match(r.out, /鍵がありません/);
  r = await w.run(["sync"], { NOTION_BASE: "https://evil.example" }); assert.equal(r.code, 1); assert.match(r.out, /検査用/);
});

// ---- 計算
const make = (o = {}) => ({ id: "abcd1234", rated: true, variant: "standard", speed: "rapid", createdAt: Date.parse("2027-01-10T23:59:00+09:00"), status: "resign", winner: "white", players: { white: { user: { id: "sample-me" }, rating: 1500, ratingDiff: 6 }, black: { user: { id: "x" }, rating: 1510 } }, moves: "e4 e5 Nf3 Nc6", clock: { initial: 900, increment: 10 }, ...o });
test("Lichessの公式の例と同じ形の対局(引き分け、解析あり、AI相手、不成立、変則)", () => {
  const doc = make({ speed: "blitz", status: "draw", winner: undefined, clock: { initial: 300, increment: 3, totalTime: 420 }, division: { middle: 22, end: 53 }, players: { white: { user: { id: "sample-me", name: "Sample-Me" }, rating: 2389, ratingDiff: 4, analysis: { inaccuracy: 5, mistake: 2, blunder: 1, acpl: 26, accuracy: 90, phases: { opening: 98 } } }, black: { user: { id: "y" }, rating: 2498 } }, moves: Array(125).fill("e4").join(" "), analysis: Array(125).fill({ eval: 8 }) });
  const { game } = deriveGame(doc, "SAMPLE-me");
  assert.equal(game.結果, "分"); assert.equal(game.持ち時間, "5+3"); assert.equal(game.区分, "その他"); assert.equal(game.大悪手, 1); assert.equal(game.終盤, "問題なし"); assert.equal(game["20手目の残り秒"], null);
  const ai = make({ rated: false, players: { white: { user: { id: "sample-me" }, rating: 1500 }, black: { aiLevel: 3 } } }); assert.equal(deriveGame(ai, "sample-me").game.相手のレート, null);
  assert.ok(deriveGame(make({ status: "aborted" }), "sample-me").skip); assert.ok(deriveGame(make({ variant: "chess960" }), "sample-me").skip); assert.ok(deriveGame(make(), "someone").skip);
});
test("黒番の評価の向き、詰みの評価、20手目の時計、時間切れ", () => {
  const n = 44, clocks = Array.from({ length: n }, (_, i) => (i + 1) * 100), analysis = Array.from({ length: n }, () => ({ eval: 0 }));
  analysis[9] = { mate: 3, best: "e7e5", variation: "e5", judgment: { name: "Blunder" } }; // 黒の5手目のあと、白に詰みがある
  for (let i = 10; i < n; i++) analysis[i] = { eval: 400 };
  const g = make({ status: "outoftime", winner: "white", players: { white: { user: { id: "x" }, rating: 1 }, black: { user: { id: "sample-me" }, rating: 2, analysis: { blunder: 1 } } }, moves: Array(n).fill("a6").join(" "), clocks, analysis, division: { middle: 8, end: 30 } });
  const { game, positions } = deriveGame(g, "sample-me");
  assert.equal(game.色, "黒"); assert.equal(game.結果, "負"); assert.equal(game.終わり方, "時間切れ"); assert.equal(game["20手目の残り秒"], 40); assert.equal(game["10手目までの最低評価"], -10); assert.equal(game.終盤, "問題なし");
  assert.equal(positions.length, 1); assert.equal(positions[0].局面, "5... a6"); assert.equal(positions[0].場面, "中盤"); assert.equal(positions[0].リンク, "https://lichess.org/abcd1234/black#10");
  assert.equal(deriveGame(make({ status: "outoftime", winner: undefined }), "sample-me").game.終わり方, "引き分け");
});
test("Stormの日付は、年末に年が1つ進んで返ることがある(2026-12-31に本物の応答で確認)", () => {
  const now = Date.parse("2026-12-31T18:00:00+09:00");
  assert.equal(stormDate("2027/12/30", now), "2026-12-30"); assert.equal(stormDate("2026/12/17", now), "2026-12-17"); assert.equal(stormDate("2027/1/5", Date.parse("2027-01-06T00:00:00+09:00")), "2027-01-05");
});
test("週は日本時間の月曜から。日曜の深夜は前の週", () => {
  assert.equal(mondayOf(jstDate(Date.parse("2027-01-10T23:59:00+09:00"))), "2027-01-04"); assert.equal(mondayOf(jstDate(Date.parse("2027-01-11T00:00:00+09:00"))), "2027-01-11");
  assert.equal(weekTitle("2027-01-04", "2027-01-04"), "第1週 1/4〜1/10"); assert.equal(weekTitle("2026-12-28", "2027-01-04"), "計画前 12/28〜1/3");
});
test("判定: 条件に当たると変えるのは1つだけ。局数が足りないうちは変えない", () => {
  const g = (i, o) => ({ id: `g${i}`, 日時: `2027-01-${String(5 + (i % 5)).padStart(2, "0")}T20:00:00+09:00`, 区分: "15+10レート戦", 結果: "負", 終わり方: "投了", 解析済み: true, 大悪手: 2, 見直し済み: true, "10手目までの最低評価": 0, 終盤: "入らず", "20手目の残り秒": 300, ...o });
  const pos = Array.from({ length: 10 }, (_, i) => ({ id: `p${i}`, 対局: [`g${i}`], 日付: "2027-01-05", 分類: i < 6 ? "読み違えた" : "気づかなかった" }));
  let c = coach("2027-01-04", { games: Array.from({ length: 40 }, (_, i) => g(i, i < 5 ? { 終わり方: "時間切れ" } : {})), positions: pos, studies: [] }, base.limits);
  assert.equal(c.numbers.局数, 40); assert.equal(c.numbers["大悪手/局"], 2); assert.match(c.proposals[0], /30\+20/); assert.equal(c.proposals.length, 1); assert.equal(c.later.length, 2);
  c = coach("2027-01-04", { games: Array.from({ length: 10 }, (_, i) => g(i, { 終わり方: "時間切れ", 終盤: "入らず" })), positions: [], studies: [] }, base.limits);
  assert.ok(!c.proposals.join().includes("30+20")); assert.match(c.judge[0], /あと10局/);
  c = coach("2027-01-04", { games: Array.from({ length: 40 }, (_, i) => g(i, { 大悪手: i < 26 ? 2 : 1, 結果: "勝" })), positions: [], studies: [] }, base.limits); // ちょうど1.65
  assert.ok(!c.proposals.join().includes("大悪手")); 
});
test("取り込みが書く列と本人の列は、表の定義で分かれている", () => {
  for (const t of ORDER) for (const c of Object.values(TABLES[t].columns)) assert.ok(["auto", "me"].includes(c.by));
});

test("教材の選択肢と課題の文は、config.jsonの値が使われる", async () => {
  const { setup } = await import("../lib/setup.mjs"); const { coach } = await import("../lib/coach.mjs");
  let made; const stop = new Error("stop");
  const fake = { children: async () => [], call: async (m, p, b) => { if (b.title[0].text.content === "学習記録") { made = b; throw stop; } return { id: "d", data_sources: [{ id: "s" }] }; }, dataSource: async () => ({ properties: {} }) };
  await assert.rejects(setup(fake, { parentPage: "p", materials: ["教材A"] }, () => {}), stop);
  assert.deepEqual(made.initial_data_source.properties.教材, { select: { options: [{ name: "教材A" }] } });
  const games = Array.from({ length: 20 }, (_, i) => ({ id: `g${i}`, 日時: "2027-01-05T20:00:00+09:00", 区分: "15+10レート戦", 結果: "負", 終わり方: "時間切れ", 見直し済み: true, 解析済み: false }));
  const run = (a) => coach("2027-01-04", { games, positions: [], studies: [] }, base.limits, a).proposals.join();
  assert.ok(run().includes(ADVICE.時間切れ負け)); assert.ok(run({ 時間切れ負け: "独自の文" }).includes("独自の文"));
});
