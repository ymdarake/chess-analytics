// Notion APIの薄い包み。鍵は環境変数かmacOSのキーチェーンから読み、画面には出さない。
import { execFileSync } from "node:child_process";
import { request, baseUrl, HttpError } from "./http.mjs";

export function secret(envName, keychainName) {
  return process.env[envName] || keychain(keychainName);
}
/** キーチェーンだけを見る。自動で動くときは環境変数が無いので、準備ではこちらで確かめる */
export function keychain(keychainName) {
  if (process.platform !== "darwin") return null;
  try { return execFileSync("security", ["find-generic-password", "-s", keychainName, "-w"], { stdio: ["ignore", "pipe", "ignore"], timeout: 120_000 }).toString().trim() || null; }
  catch { return null; }
}

const text = (s) => (s ? [{ type: "text", text: { content: String(s).slice(0, 2000) } }] : []);
export function toNotion(type, v) {
  switch (type) {
    case "title": case "rich_text": return { [type]: text(v) };
    case "select": return { select: v ? { name: v } : null };
    case "files": return { files: v ? [{ type: "external", name: "盤面", external: { url: v } }] : [] };
    case "multi_select": return { multi_select: (v ?? []).map((name) => ({ name })) };
    case "date": return { date: v ? { start: v } : null };
    case "relation": return { relation: (v ?? []).map((id) => ({ id })) };
    case "checkbox": return { checkbox: Boolean(v) };
    case "url": return { url: v || null };
    default: return { [type]: v ?? null };
  }
}
export function fromNotion(p) {
  const v = p[p.type];
  switch (p.type) {
    case "title": case "rich_text": return v.map((x) => x.plain_text).join("");
    case "select": return v?.name ?? null;
    case "files": return v[0]?.external?.url ?? v[0]?.file?.url ?? null;
    case "multi_select": return v.map((x) => x.name);
    case "date": return v?.start ?? null;
    case "relation": return v.map((r) => r.id);
    default: return v ?? null;
  }
}
/** 同じ値か。日付は書き方が変わって返るので、時刻として比べる */
export function same(type, a, b) {
  if (type === "files") return Boolean(a) || !b; // 絵は一度入れたら書き直さない(Notionが住所を変えて返しても、毎回書かないため)
  if (type === "date" && a && b) return Date.parse(a) === Date.parse(b);
  if (type === "relation" || type === "multi_select") return [...(a ?? [])].sort().join() === [...(b ?? [])].sort().join();
  if (type === "title" || type === "rich_text") return (a ?? "") === String(b ?? "").slice(0, 2000);
  return (a ?? null) === (b ?? null);
}

export class Notion {
  constructor(token) { this.token = token; this.base = baseUrl("NOTION_BASE", "https://api.notion.com"); this.gap = this.base.startsWith("https") ? 350 : 0; }
  async call(method, path, body, safe) {
    const res = await request(this.base + path, {
      method, safe, gap: this.gap, body: body && JSON.stringify(body),
      headers: { Authorization: `Bearer ${this.token}`, "Notion-Version": "2026-12-01", "Content-Type": "application/json" },
    });
    return res.json();
  }
  dataSource(id) { return this.call("GET", `/v1/data_sources/${id}`); }
  page(id) { return this.call("GET", `/v1/pages/${id}`); }
  updatePage(id, properties) { return this.call("PATCH", `/v1/pages/${id}`, { properties }, true); }
  async children(id) {
    const out = [];
    for (let cursor; ;) {
      const r = await this.call("GET", `/v1/blocks/${id}/children?page_size=100${cursor ? `&start_cursor=${cursor}` : ""}`);
      out.push(...r.results); if (!r.has_more) return out; cursor = r.next_cursor;
    }
  }
  async viewNames(database_id) {
    const out = [];
    for (let cursor; ;) {
      const r = await this.call("GET", `/v1/views?database_id=${database_id}${cursor ? `&start_cursor=${cursor}` : ""}`);
      for (const v of r.results) out.push((await this.call("GET", `/v1/views/${v.id}`)).name);
      if (!r.has_more) return out; cursor = r.next_cursor;
    }
  }
  /** 全部の行を { id, 列名: 値 } で返す */
  async rows(ds, columns, filter) {
    const q = columns.map((c) => `filter_properties[]=${encodeURIComponent(c)}`).join("&");
    const out = [];
    for (let cursor; ;) {
      const r = await this.call("POST", `/v1/data_sources/${ds}/query?${q}`, { page_size: 100, ...(filter && { filter }), ...(cursor && { start_cursor: cursor }) }, true);
      for (const p of r.results) out.push({ id: p.id, ...Object.fromEntries(Object.entries(p.properties).map(([k, v]) => [k, fromNotion(v)])) });
      if (r.request_status?.type === "incomplete") throw new Error("行が多すぎて全部は読めませんでした。重複を避けるため止めます");
      if (!r.has_more) return out; cursor = r.next_cursor;
    }
  }
  /** 作る。応答が途切れたときは、作られていないかをキーで確かめてからやり直す */
  async createPage(ds, properties, key) {
    const body = { parent: { type: "data_source_id", data_source_id: ds }, properties };
    for (let attempt = 1; ; attempt++) {
      try { return await this.call("POST", "/v1/pages", body); }
      catch (e) {
        if (!(e instanceof HttpError) || !e.sent || attempt >= 3) throw e;
        const found = await this.rows(ds, [key.name], { property: key.name, rich_text: { equals: key.value } });
        if (found.length) return { id: found[0].id };
      }
    }
  }
}
