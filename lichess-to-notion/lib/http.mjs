// 通信の共通部分。1件ずつ送り、混んでいたら待ってやり直す。
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 接続先を変えられるのは、検査用に手元(127.0.0.1)へ向けるときだけ。鍵が外へ出ないようにする。
export function baseUrl(envName, official) {
  const v = process.env[envName];
  if (!v) return official;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(v)) throw new Error(`${envName} は検査用です。http://127.0.0.1:番号 だけが使えます`);
  return v;
}

export class HttpError extends Error { constructor(status, code, message, sent) { super(message); this.status = status; this.code = code; this.sent = sent; } }

/** safe: 同じ要求を送り直しても害が無いか(読むだけ、または上書き) */
export async function request(url, { method = "GET", headers = {}, body, safe = method === "GET", gap = 0 } = {}) {
  for (let attempt = 1; ; attempt++) {
    if (gap) await sleep(gap);
    let res;
    try {
      res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(60_000) });
    } catch (e) {
      if (safe && attempt < 4) { await sleep(500 * 2 ** attempt); continue; }
      throw new HttpError(0, "network", `通信できませんでした: ${e.cause?.code ?? e.message}`, true);
    }
    if (res.ok) return res;
    const text = await res.text();
    let info = {}; try { info = JSON.parse(text); } catch { /* JSONでない応答 */ }
    const busy = res.status === 429 || res.status === 529;
    if (busy && info.additional_data?.rate_limit_reason !== "public_api_request_blocked" && attempt < 5) {
      const after = Number(res.headers.get("retry-after"));
      const wait = Number.isFinite(after) && after > 0 ? after * 1000 : url.startsWith("https://lichess.org") ? 60_000 : 1000 * 2 ** attempt;
      if (wait > 5000) console.error(`混んでいるので${Math.round(wait / 1000)}秒待ちます`);
      await sleep(wait); continue;
    }
    if (res.status >= 500 && !busy && safe && attempt < 4) { await sleep(500 * 2 ** attempt); continue; }
    throw new HttpError(res.status, info.code ?? "", info.message ?? text.slice(0, 200), res.status >= 500 && !busy);
  }
}
