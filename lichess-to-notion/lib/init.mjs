// はじめの準備を、順に聞きながら済ませる。何度打ってもよく、済んでいる所は飛ばす。
// 鍵は、キーチェーンの入力(securityの画面)へ直接貼ってもらう。このプログラムは、入力中の鍵を受け取らない。
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";

export const pageId = (s) => String(s ?? "").trim().split(/[?#]/)[0].replaceAll("-", "").match(/[0-9a-f]{32}$/i)?.[0] ?? null;

export async function askTty(q) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await Promise.race([rl.question(q), new Promise((_, no) => rl.once("close", () => no(new Error("途中でやめました。もう一度 node chess.mjs init を打つと、続きからできます"))))])).trim(); }
  finally { rl.close(); }
}
/** 鍵はsecurityが画面で聞く。同じ名前があれば入れ替える */
const addKey = (name) => spawnSync("security", ["add-generic-password", "-U", "-s", name, "-a", userInfo().username, "-w"], { stdio: "inherit" }).status === 0;

const KEYS = {
  notion: { name: "chess-notion", label: "Notionの鍵", how: "Notionの設定で、前に作った内部接続を開き、鍵をコピーしてください。まだ無ければ、READMEの「手で1つずつ進めるとき」の2のとおりに作ります" },
  lichess: { name: "chess-lichess", label: "Lichessの鍵", how: "Lichessの設定の「APIアクセストークン」で、puzzle:read だけを付けて新しく作り、コピーしてください。作ったときにしか表示されません" },
};

/** check: { user(名前), notion(鍵, ページ)→そこにある表の数, lichess(鍵) }。だめならstatusの付いたエラー。run: このプログラムの別の命令を動かす */
export async function init({ cfgPath, example, data, page, save, getKey, check, run, log, ask = askTty, add = addKey, platform = process.platform, tty = process.stdin.isTTY }) {
  if (platform !== "darwin") throw new Error("initは、Macだけで使えます。ほかでは、READMEの「手で1つずつ進めるとき」を見てください");
  if (!tty) throw new Error("initは、質問に答えながら進めます。ターミナルで直接打ってください");
  const yes = async (q) => { for (;;) { const a = (await ask(`${q} [y/n] `)).toLowerCase(); if (["y", "yes", "はい"].includes(a)) return true; if (["n", "no", "いいえ"].includes(a)) return false; } };

  if (process.env.SSH_CONNECTION) log("注意：sshごしでは、鍵がキーチェーンに入らないことがあります。うまくいかないときは、このMacの画面のターミナルで打ってください\n");
  if (page !== undefined && !pageId(page)) throw new Error("--page のあとには、NotionのページのURLを、'' で囲んで貼ってください");
  log("1/4 設定");
  let cfg = existsSync(cfgPath) ? JSON.parse(readFileSync(cfgPath, "utf8")) : null, dirty = false;
  if (!cfg) {
    log("config.jsonがありません。前に別のMacで使っていたなら、そのMacの 設定と記録を移すと、本の名前なども引き継げます。前のMacで node chess.mjs send このMacのsshの名前 を打ちます");
    if (!await yes("移さずに、新しく作りますか？")) { log("移してから、もう一度 node chess.mjs init を打ってください"); return; }
    cfg = JSON.parse(readFileSync(example, "utf8")); dirty = true;
  } else if (!existsSync(join(data, "state.json"))) log("注意：dataフォルダがまだありません。別のMacで使っていたなら、写しておくと、消した行や外した印の記録も引き継げます。無くても行は重複しません");
  while (!cfg.lichess || cfg.lichess === "your-lichess-name") {
    const name = await ask("Lichessのユーザー名: ");
    if (!/^[\w-]{2,30}$/.test(name)) { log("英数字の名前を入れてください"); continue; }
    try { await check.user(name); } catch (e) { if (e.status !== 404) throw e; log(`Lichessに${name}が見つかりません`); continue; }
    cfg.lichess = name; dirty = true;
  }
  if (page !== undefined && pageId(page) !== pageId(cfg.parentPage)) {
    if (pageId(cfg.parentPage)) log("表を置くページを、新しいURLに替えます。前のページには、もう書き込みません");
    cfg.parentPage = pageId(page); dirty = true;
  }
  while (!pageId(cfg.parentPage)) {
    const id = pageId(await ask("表を置くNotionのページのURL（いまの表があるなら「Lichess用」のページ）: "));
    if (!id) { log("NotionのページのURLを、そのまま貼ってください"); continue; }
    cfg.parentPage = id; dirty = true;
  }
  if (dirty) save(cfgPath, JSON.stringify(cfg, null, 2) + "\n");
  log(`できています：Lichessは${cfg.lichess}`);

  log("\n2/4 鍵");
  let tables = 0;
  for (const [k, { name, label, how }] of Object.entries(KEYS)) {
    for (;;) {
      const key = getKey(name);
      if (key) {
        try { const n = await check[k](key, pageId(cfg.parentPage)); if (k === "notion") tables = n; log(`${label}：入っていて、使えます`); break; }
        catch (e) {
          if (k === "notion" && [403, 404].includes(e.status)) { // 鍵は正しいが、ページが見えない
            log("Notionの鍵は入っていますが、表を置くページが見えません。鍵は、ワークスペースごとに別のものです");
            if (await yes("別のワークスペースへ移したところですか？（yなら、移した先の鍵に入れ替えます）")) {
              log("移した先のワークスペースで内部接続を作り、「Lichess用」のページの右上のメニューの「接続」で足してから、その鍵をコピーしてください");
              if (!await yes("用意できましたか？（nでやめます）")) return;
              log("次に出る所へ新しい鍵を貼り、Enterを押します。貼っても何も表示されません。確認のため、2回聞かれます");
              if (!add(name)) log("キーチェーンに入りませんでした。2回とも同じ鍵を貼ったか、確かめてください");
              continue;
            }
            log("Notionでそのページを開き、右上のメニューの「接続」で、この鍵の接続を足してください。ページのURLが違っていたときは、nでやめて、node chess.mjs init --page '正しいURL' を打ってください");
            if (!await yes("足しましたか？（nでやめます）")) return;
            continue;
          }
          if (![401, 403].includes(e.status)) throw e;
          log(`${label}：入っていますが、使えませんでした`);
        }
      } else log(`${label}：まだありません`);
      log(how);
      const go = await yes(k === "lichess" ? "いま入れますか？（無くても動きますが、パズルの履歴は入りません）" : "いま入れますか？");
      if (!go) { if (k === "lichess") break; log("Notionの鍵が無いと進めません。用意できたら、もう一度 node chess.mjs init を打ってください"); return; }
      log("次に出る所へ鍵を貼り、Enterを押します。貼っても何も表示されません。確認のため、2回聞かれます");
      if (!add(name)) log("キーチェーンに入りませんでした。2回とも同じ鍵を貼ったか、確かめてください");
    }
  }

  log("\n3/4 Notionの表");
  // 違うページのURLを入れたときに、表をもう1組作ってしまわないようにする
  if (!tables && !await yes("このページには、取り込みの表がまだ1つもありません。ここに新しく作りますか？")) { log("いまの表がある「Lichess用」のページのURLで、node chess.mjs init --page 'URL' を打ってください"); return; }
  if (await run(tables ? ["setup"] : ["setup", "--force"]) !== 0) throw new Error("表の準備ができませんでした。上の文を見てください");

  log("\n4/4 取り込み");
  if (await yes("いま1回取り込みますか？") && await run(["sync"]) !== 0) throw new Error("取り込めませんでした。上の文を見てください");
  log("自動にすると、このMacで1時間ごとに取り込みます。別のMacで自動にしているなら、先にそちらで node chess.mjs auto off を打ってください");
  if (await yes("1時間ごとの自動の取り込みを始めますか？")) { if (await run(["auto", "on"]) !== 0) throw new Error("自動にできませんでした。上の文を見てください"); }
  else log("あとで始めるときは node chess.mjs auto on を打ってください");
  log("\n準備は終わりです");
}
