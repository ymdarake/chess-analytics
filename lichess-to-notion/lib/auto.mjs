// syncを1時間ごとに動かす(macOSのlaunchd)。登録、取り消し、状態の表示と、自動で動いたときの記録。
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { jstStamp } from "./time.mjs";

export const LABEL = "chess-analytics.lichess-to-notion";
const MINUTE = 7, NOTIFY = 3, MAX_LOG = 1e6, STALE = 6 * 36e5;
const xml = (s) => String(s).replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c]);
const read = (p, d) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return d; } };
const when = (ms) => jstStamp(ms).slice(0, 16).replace("T", " ");

/** Homebrewは更新のたびに本体の場所が変わる。変わらない入口(/opt/homebrew/bin/nodeなど)があれば、そちらを使う */
export function stableNode(exec = process.execPath, path = process.env.PATH ?? "") {
  const real = (p) => { try { return realpathSync(p); } catch { return null; } };
  return path.split(delimiter).filter((d) => d.startsWith("/")).map((d) => join(d, "node")).find((p) => real(p) === real(exec)) ?? exec;
}

/** 毎時7分。間隔の指定(StartInterval)と違い、スリープで過ぎた回は、起きたときに1回動く */
export function plist({ node, script, cfgPath, log }) {
  const args = [node, script, "sync", "--auto", "--config", cfgPath].map((a) => `    <string>${xml(a)}</string>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Minute</key>
    <integer>${MINUTE}</integer>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardOutPath</key>
  <string>${xml(log)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(log)}</string>
</dict>
</plist>
`;
}

const launchctl = (args) => { try { execFileSync("launchctl", args, { stdio: "ignore", timeout: 30_000 }); return true; } catch { return false; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const autoFile = (home = process.env.HOME) => join(home, "Library/LaunchAgents", `${LABEL}.plist`);

/** sub: on / off / status。home、uid、ctl、platformは検査で差し替える */
export async function auto(sub, { script, cfgPath, data, keys, log, home = process.env.HOME, uid = process.getuid?.(), ctl = launchctl, platform = process.platform, wait = 1000 }) {
  if (platform !== "darwin") throw new Error("自動で動かす命令は、Macだけで使えます");
  const file = autoFile(home), target = `gui/${uid}`, out = join(data, "auto.log");
  if (sub === "off") {
    ctl(["bootout", `${target}/${LABEL}`]); rmSync(file, { force: true });
    log("自動の取り込みを止めました。手で打つsyncはそのまま使えます"); return;
  }
  if (sub === "on") {
    if (!keys.notion) throw new Error("Notionの鍵がありません。node chess.mjs init を打つと、入れられます");
    const guarded = ["Desktop", "Documents", "Downloads"].find((d) => script.startsWith(join(home, d) + "/"));
    if (guarded) log(`注意：このフォルダは${guarded}の中にあり、Macが自動の読み書きを止めることがあります。動かないときは、ホームのすぐ下などへ移して、もう一度onを打ってください`);
    if (!keys.lichess) log("注意：Lichessの鍵が無いので、パズルの履歴は入りません");
    mkdirSync(dirname(file), { recursive: true }); mkdirSync(data, { recursive: true });
    ctl(["bootout", `${target}/${LABEL}`]);
    writeFileSync(file, plist({ node: stableNode(), script, cfgPath, log: out }));
    let ok = false;
    for (let i = 0; i < 5 && !ok; i++) { if (i) await sleep(wait); ok = ctl(["bootstrap", target, file]); } // 止めた直後は登録できないことがある
    if (!ok) { rmSync(file, { force: true }); throw new Error("launchdに登録できませんでした。Macの画面でログインしたターミナルから打ってください"); }
    log("1時間ごとに自動で取り込みます。1回目はいま動いています。1、2分たったら node chess.mjs auto status で結果を見てください"); return;
  }
  const loaded = ctl(["print", `${target}/${LABEL}`]), s = read(join(data, "auto.json"), {});
  log(loaded ? "自動の取り込み：動いています（毎時7分）" : "自動の取り込み：止まっています。始めるときは node chess.mjs auto on");
  log(`最後に成功：${s.ok ? when(s.ok) : "まだありません"}`);
  if (s.fails) log(`そのあと${s.fails}回続けて失敗：${s.why}`);
  if (existsSync(out)) log(`くわしい記録：${out}`);
}

const notify = (text) => { try { execFileSync("osascript", ["-e", "on run a", "-e", 'display notification (item 1 of a) with title "チェスの取り込み"', "-e", "end run", text], { stdio: "ignore", timeout: 10_000 }); } catch { /* 知らせが出せなくても続ける */ } };

/** 自動で動く前に、時刻を書き、大きくなった記録を空にする */
export function autoStart(data, log, now = Date.now()) {
  const out = join(data, "auto.log");
  if (existsSync(out) && statSync(out).size > MAX_LOG) truncateSync(out, 0);
  log(`--- ${when(now)}`);
}
/** 自動で動いた結果を残す。3回続けて失敗したとき、そのあとは24回ごとに知らせる */
export function autoEnd(data, error, tell = notify, now = Date.now()) {
  const p = join(data, "auto.json"), s = read(p, {});
  if (!error) { s.ok = now; s.fails = 0; delete s.why; } else {
    s.fails = (s.fails ?? 0) + 1; s.why = String(error.message).slice(0, 300);
    if (s.fails === NOTIFY || (s.fails > NOTIFY && (s.fails - NOTIFY) % 24 === 0)) tell(`${s.fails}回続けて失敗しました。${s.why.slice(0, 120)}`);
  }
  mkdirSync(data, { recursive: true }); writeFileSync(p, JSON.stringify(s, null, 1));
}

/** 取り込みを1つだけにする。強制終了などで残った古い札は外す。取れなければ、busyの付いたエラー */
export function takeLock(path, now = Date.now()) {
  for (let i = 0; i < 2; i++) {
    try { writeFileSync(path, String(process.pid), { flag: "wx" }); return; }
    catch (e) { if (e.code !== "EEXIST") throw e; }
    let live = true;
    try {
      const pid = Number(readFileSync(path, "utf8")), age = now - statSync(path).mtimeMs;
      if (Number.isInteger(pid) && pid > 0) { try { process.kill(pid, 0); } catch (e) { live = e.code !== "ESRCH"; } }
      if (age > STALE) live = false;
    } catch { live = false; } // 見ている間に消えた
    if (live) break;
    rmSync(path, { force: true });
  }
  throw Object.assign(new Error("別の取り込みが動いています。終わってから、もう一度打ってください"), { busy: true });
}
