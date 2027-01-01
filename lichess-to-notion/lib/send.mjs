// config.jsonとdataフォルダを、sshでつながる別のMacへ移す。鍵は送らない(向こうのinitで入れる)。
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { LABEL } from "./auto.mjs";

const q = (s) => `'${String(s).replaceAll("'", `'\\''`)}'`;
const KEEP = ["data/lock", "data/auto.log", "data/auto.json"]; // このMacだけのもの

/** 向こうのフォルダ。ホームからの場所が同じものとして扱う。指定は、~/で始まるか/で始まる形 */
export function remoteDir(app, home, given) {
  const rel = given ? (given.startsWith("~/") ? given.slice(2) : given === "~" ? "" : null) : relative(home, app);
  if (rel === null) { if (!given.startsWith("/")) throw new Error("相手のフォルダは ~/ か / で始めてください"); return { sh: q(given.replace(/\/+$/, "")), show: given }; }
  if (rel.startsWith("..")) throw new Error("このフォルダはホームの外にあります。相手のフォルダを2つ目に書いてください。例：node chess.mjs send mac-studio ~/chess-analytics/lichess-to-notion");
  return { sh: `"$HOME"/${q(rel.replace(/\/+$/, ""))}`, show: `~/${rel}` };
}
/** 公開の場所からhttpsで取れる形にする */
export const httpsUrl = (u) => u.trim().replace(/^(?:ssh:\/\/)?git@github\.com[:/]/, "https://github.com/");

export async function send(host, given, { app, cfgPath, data, home = process.env.HOME, log, ask, stopAuto, env = process.env, stamp }) {
  if (!host || !/^[A-Za-z0-9_][\w.@-]*$/.test(host)) throw new Error("送り先を書いてください。例：node chess.mjs send mac-studio（いつも ssh のあとに打っている名前です）");
  if (!existsSync(cfgPath)) throw new Error("このMacに config.json がありません。これまで使っていたMacで打ってください");
  if (resolve(dirname(cfgPath)) !== resolve(app)) throw new Error("sendは、chess.mjsと同じフォルダの config.json だけを送れます");
  const dir = remoteDir(app, home, given), yes = async (s) => /^(y|yes|はい)$/i.test(await ask(`${s} [y/n] `));
  // 1本のつながりを使い回し、パスワードを聞かれるのを1回にする
  const ctl = mkdtempSync("/tmp/chess-send-"), opt = ["-o", "ControlMaster=auto", "-o", `ControlPath=${ctl}/s`, "-o", "ControlPersist=120"];
  const ssh = (cmd) => execFileSync("ssh", [...opt, host, cmd], { env, encoding: "utf8", stdio: ["inherit", "pipe", "inherit"] });
  const local = (cmd, args) => execFileSync(cmd, args, { cwd: app, env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  try {
    const probe = () => {
      let out;
      try { out = ssh(`d=${dir.sh}; t() { if [ -e "$1" ]; then echo "$2"; fi; }; t "$d/chess.mjs" app; t "$d/lib/init.mjs" new; t "$d/config.json" cfg; t "$d/data" data; t "$HOME/Library/LaunchAgents/${LABEL}.plist" auto; echo reached`); }
      catch { throw new Error(`${host} につながりませんでした。ssh ${host} でつながるか確かめてください`); }
      return new Set(out.split("\n").map((l) => l.trim()));
    };
    let has = probe();
    if (!has.has("reached")) throw new Error(`${host} から返事がありませんでした`);
    if (has.has("auto")) throw new Error(`${host} で自動の取り込みが動いています。先に ${host} で node chess.mjs auto off を打ってください`);
    if (!has.has("app")) {
      let url, top;
      try { url = httpsUrl(local("git", ["remote", "get-url", "origin"])); top = local("git", ["rev-parse", "--show-prefix"]).trim().replace(/\/$/, ""); } catch { /* gitで取ったものではない */ }
      if (!url || !top || !dir.show.endsWith(`/${top}`)) throw new Error(`${host} の ${dir.show} にプログラムがありません。先に git clone してください`);
      if (!await yes(`${host} の ${dir.show} にプログラムがありません。GitHubから取ってきますか？`)) { log("何も送らずにやめました"); return; }
      try { ssh(`d=${dir.sh}; r=\${d%${q(`/${top}`)}}; mkdir -p "$(dirname "$r")" && git clone -q ${q(url)} "$r"`); }
      catch { throw new Error(`${host} で git clone ができませんでした。上の文を見てください`); }
      has = probe();
    }
    const old = ["cfg", "data"].filter((k) => has.has(k)).map((k) => ({ cfg: "config.json", data: "data" })[k]);
    if (old.length && !await yes(`${host} には、もう ${old.join(" と ")} があります。別の名前で残して、このMacのものに替えますか？`)) { log("何も送らずにやめました"); return; }

    const items = ["config.json", ...(existsSync(data) ? ["data"] : [])], tmp = `.incoming-${stamp}`;
    const tar = spawn("tar", [...KEEP.flatMap((k) => ["--exclude", k]), "-cf", "-", ...items], { cwd: app, env: { ...env, COPYFILE_DISABLE: "1" }, stdio: ["ignore", "pipe", "inherit"] });
    // 全部届いてから置き換える。途中で切れても、向こうの今のものは変わらない
    const put = items.map((i) => `if [ -e ${i} ]; then mv ${i} ${i}.bak-${stamp}; fi && mv ${tmp}/${i} ${i}`).join(" && ");
    const peer = spawn("ssh", [...opt, host, `cd ${dir.sh} && mkdir ${tmp} && tar -xf - -C ${tmp} && [ -f ${tmp}/config.json ] && ${put} && rmdir ${tmp}`], { env, stdio: [tar.stdout, "inherit", "inherit"] });
    const code = (p) => new Promise((ok) => { p.on("error", () => ok(1)); p.on("exit", (c) => ok(c ?? 1)); });
    tar.stdout.destroy(); // こちらの口は閉じる。向こうが途中で切れたとき、tarも止まる
    const [a, b] = await Promise.all([code(tar), code(peer)]);
    if (a || b) throw new Error(`送れませんでした。${host} のこれまでのものは、消していません`);
    const check = ["config.json", ...(existsSync(join(data, "state.json")) ? ["data/state.json"] : [])];
    if (ssh(`cd ${dir.sh} && cksum ${check.join(" ")}`).trim() !== local("cksum", check).trim()) throw new Error("送ったあとの中身が合いません。もう一度打ってください");

    log(`送りました：${items.join(" と ")} を ${host} の ${dir.show} へ`);
    if (old.length) log(`${host} の前のものは、名前の終わりに .bak-${stamp} を付けて残しました`);
    if (await stopAuto()) log("このMacの自動の取り込みは止めました。動かすのは1台だけにします");
    log(`\n次は、${host} の画面のターミナルで打ってください。鍵は送っていないので、initが聞きます（sshごしでは、キーチェーンに入らないことがあります）`);
    log(`cd ${dir.show.replaceAll(" ", "\\ ")}${has.has("new") ? "" : " && git pull"} && node chess.mjs init`);
  } finally {
    spawnSync("ssh", [...opt, "-O", "exit", host], { env, stdio: "ignore" });
    rmSync(ctl, { recursive: true, force: true });
  }
}
