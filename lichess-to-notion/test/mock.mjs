// 検査用の模擬サーバー。Notion(2026-12-01版)とLichessの、公開されている応答の形と決まりをまねる。本物ではない。
import http from "node:http";
const uuid = (n) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const err = (status, code, message, extra = {}) => ({ status, body: { object: "error", status, code, message, ...extra } });
const TYPES = ["title", "rich_text", "number", "select", "date", "checkbox", "url", "relation", "multi_select", "files"];

export function startMock({ games = [], user = null, storm = null, puzzles = null, history = [], dashboard = null } = {}) {
  let seq = 1; const dbs = new Map(), ds = new Map(), pages = new Map(), views = [], log = [], fail = [];
  const PARENT = uuid(1); seq = 2;
  const rt = (a) => a.map((x) => { if ((x.text?.content ?? "").length > 2000) throw err(400, "validation_error", "text too long"); return { type: "text", plain_text: x.text.content, text: x.text }; });
  const addProp = (d, name, conf) => {
    const type = Object.keys(conf).find((k) => TYPES.includes(k)); if (!type) throw err(400, "validation_error", `bad property ${name}`);
    const p = { id: `p${seq++}`, name, type, [type]: structuredClone(conf[type]) };
    if (type === "select") for (const o of p.select.options) if (o.name.includes(",")) throw err(400, "validation_error", "commas not allowed in select options");
    if (type === "relation") {
      const target = ds.get(conf.relation.data_source_id); if (!target) throw err(404, "object_not_found", "relation target");
      if (conf.relation.type === "dual_property") {
        const back = { id: `p${seq++}`, name: `Related to ${d.title} (${name})`, type: "relation", relation: { data_source_id: d.id, type: "dual_property", dual_property: { synced_property_id: p.id, synced_property_name: name } } };
        target.properties[back.name] = back; p.relation.dual_property = { synced_property_id: back.id, synced_property_name: back.name };
      }
    }
    d.properties[name] = p;
  };
  const find = (d, k) => d.properties[k] ?? Object.values(d.properties).find((p) => p.id === k);
  const setVals = (page, d, props) => {
    for (const [k, v] of Object.entries(props)) {
      const p = find(d, k); if (!p) throw err(400, "validation_error", `${k} is not a property that exists.`);
      if (!(p.type in v)) throw err(400, "validation_error", `${k} is expected to be ${p.type}.`);
      let x = v[p.type];
      if (p.type === "title" || p.type === "rich_text") x = rt(x);
      if (p.type === "number" && x !== null && typeof x !== "number") throw err(400, "validation_error", `${k} should be a number`);
      if (p.type === "date" && x) { if (Number.isNaN(Date.parse(x.start))) throw err(400, "validation_error", "bad date"); x = { start: x.start.length > 10 ? x.start.replace(/:\d\d\+09:00$/, ":00.000+09:00") : x.start, end: null }; }
      if (p.type === "select" && x) { if (!p.select.options.some((o) => o.name === x.name)) p.select.options.push({ name: x.name }); x = { name: x.name, id: "o" }; }
      if (p.type === "multi_select") for (const o of x) if (o.name.includes(",")) throw err(400, "validation_error", "commas not allowed");
      if (p.type === "relation") {
        for (const r of x) if (pages.get(r.id)?.parent.data_source_id !== p.relation.data_source_id) throw err(400, "validation_error", "relation page not found");
        const td = ds.get(p.relation.data_source_id), bp = Object.values(td.properties).find((q) => q.id === p.relation.dual_property.synced_property_id);
        for (const q of pages.values()) if (q.parent.data_source_id === td.id) { const cur = (q.vals[bp.id] ?? []).filter((r) => r.id !== page.id); if (x.some((r) => r.id === q.id)) cur.push({ id: page.id }); q.vals[bp.id] = cur; }
      }
      page.vals[p.id] = x;
    }
  };
  const empty = { title: [], rich_text: [], relation: [], multi_select: [], files: [], checkbox: false };
  const out = (page, only) => {
    const d = ds.get(page.parent.data_source_id), properties = {};
    for (const p of Object.values(d.properties)) if (!only || p.type === "title" || only.has(p.name) || only.has(p.id)) properties[p.name] = { id: p.id, type: p.type, [p.type]: page.vals[p.id] ?? empty[p.type] ?? null };
    return { object: "page", id: page.id, parent: page.parent, in_trash: page.in_trash, properties };
  };
  const match = (page, f) => {
    if (!f) return true; const d = ds.get(page.parent.data_source_id), p = find(d, f.property);
    if (!p || !f[p.type]) throw err(400, "validation_error", "bad filter");
    const v = p.type === "rich_text" ? (page.vals[p.id] ?? []).map((x) => x.plain_text).join("") : page.vals[p.id];
    return v === f[p.type].equals;
  };

  const notion = (m, url, b, H) => {
    if (H["notion-version"] !== "2026-12-01") throw err(400, "missing_version", "version");
    if (H.authorization !== "Bearer test-token") throw err(401, "unauthorized", "API token is invalid.");
    const P = url.pathname; let r;
    if ((r = /^\/v1\/blocks\/([^/]+)\/children$/.exec(P))) return { results: [...dbs.values()].filter((d) => (d.parent ?? PARENT).replaceAll("-", "") === r[1].replaceAll("-", "")).map((d) => ({ object: "block", id: d.id, type: "child_database", child_database: { title: d.title } })), has_more: false, next_cursor: null };
    if (P === "/v1/databases" && m === "POST") {
      if (b.parent.page_id.replaceAll("-", "") !== PARENT.replaceAll("-", "")) throw err(404, "object_not_found", "Could not find page");
      const t = b.title[0].text.content, props = b.initial_data_source.properties;
      if (Object.values(props).filter((c) => c.title).length !== 1) throw err(400, "validation_error", "exactly one title");
      const db = { id: uuid(seq++), title: t }, d = { id: uuid(seq++), title: t, properties: {} };
      ds.set(d.id, d); for (const [n, c] of Object.entries(props)) addProp(d, n, c);
      db.data_sources = [{ id: d.id, name: t }]; dbs.set(db.id, db); return { object: "database", ...db };
    }
    if ((r = /^\/v1\/databases\/([^/]+)$/.exec(P))) return dbs.get(r[1]);
    if ((r = /^\/v1\/data_sources\/([^/]+)\/query$/.exec(P))) {
      const only = new Set([...url.searchParams.getAll("filter_properties[]"), ...url.searchParams.getAll("filter_properties")]); const d = ds.get(r[1]);
      for (const o of only) if (!find(d, o)) throw err(400, "validation_error", `Could not find property ${o}`);
      const all = [...pages.values()].filter((p) => p.parent.data_source_id === d.id && !p.in_trash && match(p, b.filter)), at = Number(b.start_cursor ?? 0), n = Math.min(b.page_size ?? 100, 100);
      return { object: "list", results: all.slice(at, at + n).map((p) => out(p, only)), has_more: at + n < all.length, next_cursor: at + n < all.length ? String(at + n) : null };
    }
    if ((r = /^\/v1\/data_sources\/([^/]+)$/.exec(P))) {
      const d = ds.get(r[1]); if (!d) throw err(404, "object_not_found", "data source");
      if (m === "PATCH") for (const [k, c] of Object.entries(b.properties)) {
        const p = find(d, k); if (!p) addProp(d, k, c);
        else if (c.name) { delete d.properties[p.name]; const old = p.name; p.name = c.name; d.properties[c.name] = p; for (const x of ds.values()) for (const q of Object.values(x.properties)) if (q.relation?.dual_property?.synced_property_id === p.id && q.relation.dual_property.synced_property_name === old) q.relation.dual_property.synced_property_name = c.name; }
      }
      return { object: "data_source", id: d.id, properties: d.properties, in_trash: false };
    }
    if (P === "/v1/pages" && m === "POST") { const d = ds.get(b.parent.data_source_id); const p = { id: uuid(seq++), parent: { type: "data_source_id", data_source_id: d.id }, in_trash: false, vals: {} }; setVals(p, d, b.properties); pages.set(p.id, p); return out(p); }
    if ((r = /^\/v1\/pages\/([^/]+)$/.exec(P))) { const p = pages.get(r[1]); if (!p) throw err(404, "object_not_found", "page"); if (m === "PATCH") { if ("in_trash" in b) p.in_trash = b.in_trash; if (b.properties) setVals(p, ds.get(p.parent.data_source_id), b.properties); } return out(p); }
    if (P === "/v1/views" && m === "GET") return { object: "list", results: views.filter((v) => v.database_id === url.searchParams.get("database_id")).map((v) => ({ object: "view", id: v.id })), has_more: false, next_cursor: null };
    if ((r = /^\/v1\/views\/([^/]+)$/.exec(P))) return views.find((v) => v.id === r[1]);
    if (P === "/v1/views") { const d = ds.get(b.data_source_id); for (const c of b.configuration.properties) if (!find(d, c.property_id)) throw err(400, "validation_error", `view property ${c.property_id}`); const gb = b.configuration.group_by; if (gb && !Object.values(d.properties).some((p) => p.id === gb.property_id)) throw err(400, "validation_error", `Group-by property "${gb.property_id}" not found.`); const v = { ...b, id: uuid(seq++) }; views.push(v); return { object: "view", id: v.id }; }
    throw err(400, "invalid_request_url", P);
  };
  const lichess = (url, H) => {
    if (!H["user-agent"]?.startsWith("chess-notion-importer")) throw err(400, "ua", "User-Agent");
    const P = url.pathname;
    if (P.startsWith("/api/games/user/")) return games.filter((g) => g.createdAt >= Number(url.searchParams.get("since"))).map((g) => JSON.stringify(g)).join("\n") + "\n";
    if (P.endsWith("/rating-history")) return history;
    if (P.startsWith("/api/user/")) return user; if (P.startsWith("/api/storm/")) return storm;
    if (P === "/api/puzzle/activity") { if (H.authorization !== "Bearer lichess-token") throw err(401, "", "No such token"); return puzzles.filter((x) => x.date >= Number(url.searchParams.get("since") ?? 0)).map((x) => JSON.stringify(x)).join("\n"); }
    if (P.startsWith("/api/puzzle/dashboard/") && dashboard) { if (H.authorization !== "Bearer lichess-token") throw err(401, "", "No such token"); return dashboard; }
    throw err(404, "", P);
  };
  const server = http.createServer((req, res) => {
    let raw = ""; req.on("data", (d) => (raw += d)).on("end", () => {
      const url = new URL(req.url, "http://x"), key = `${req.method} ${url.pathname}`;
      const f = fail.findIndex((x) => key.startsWith(x.on)), hit = f >= 0 ? fail.splice(f, 1)[0] : null;
      let status = 200, body;
      try {
        if (hit?.before) throw hit.before;
        body = url.pathname.startsWith("/v1/") ? notion(req.method, url, raw ? JSON.parse(raw) : {}, req.headers) : lichess(url, req.headers);
        if (hit?.after) throw hit.after; // 書いたあとで応答だけ失敗する場合
      } catch (e) { if (!e.body) { status = 500; body = { message: String(e.stack) }; } else { status = e.status; body = e.body; } }
      log.push({ key, status }); res.writeHead(status, { "content-type": "application/json", ...(hit?.headers ?? {}) }); res.end(typeof body === "string" ? body : JSON.stringify(body));
    });
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok({
    base: `http://127.0.0.1:${server.address().port}`, parent: PARENT, log, fail, views, pages, dbs, ds, err, games,
    rows: (t) => { const d = [...ds.values()].find((x) => x.title === t); return [...pages.values()].filter((p) => p.parent.data_source_id === d.id && !p.in_trash).map((p) => ({ id: p.id, ...Object.fromEntries(Object.entries(out(p).properties).map(([k, v]) => [k, Array.isArray(v[v.type]) ? (v.type === "relation" ? v.relation.map((r) => r.id) : v.type === "multi_select" ? v.multi_select.map((o) => o.name) : v.type === "files" ? v.files[0]?.external.url ?? "" : v[v.type].map((x) => x.plain_text).join("")) : v[v.type]?.name ?? v[v.type]?.start ?? v[v.type]])) })); },
    set: (id, props) => { const p = pages.get(id); setVals(p, ds.get(p.parent.data_source_id), props); },
    /** 別のワークスペースへの複製。表、列、行の番号は全部変わり、つながりは複製どうしになる。元は、新しい鍵からは見えない */
    copy: () => {
      const parent = uuid(seq++), m = new Map(), id = (x) => { if (!m.has(x)) m.set(x, x.startsWith("p") ? `p${seq++}` : uuid(seq++)); return m.get(x); };
      const moved = { dbs: [...dbs.values()], ds: [...ds.values()], pages: [...pages.values()] }; dbs.clear(); ds.clear(); pages.clear();
      for (const d of moved.ds) { const n = structuredClone(d); n.id = id(d.id); for (const p of Object.values(n.properties)) { p.id = id(p.id); if (p.relation) { p.relation.data_source_id = id(p.relation.data_source_id); p.relation.dual_property.synced_property_id = id(p.relation.dual_property.synced_property_id); } } ds.set(n.id, n); }
      for (const d of moved.dbs) { const n = { ...d, id: id(d.id), parent, data_sources: d.data_sources.map((s) => ({ ...s, id: id(s.id) })) }; dbs.set(n.id, n); }
      for (const v of [...views]) views.push({ ...v, id: uuid(seq++), database_id: id(v.database_id) });
      for (const p of moved.pages) if (!p.in_trash) { const n = { id: id(p.id), parent: { ...p.parent, data_source_id: id(p.parent.data_source_id) }, in_trash: false, vals: {} }; for (const [k, v] of Object.entries(p.vals)) n.vals[id(k)] = Array.isArray(v) && v[0]?.id && !v[0].type ? v.map((r) => ({ id: id(r.id) })) : structuredClone(v); pages.set(n.id, n); }
      return parent;
    },
    close: () => server.close(),
  })));
}
