// 表を作る。すでに同じ名前の表が親ページにあれば、それを使い、足りない列だけ足す。
import { TABLES, ORDER, columnConfig, titleOf } from "./schema.mjs";

export async function setup(notion, cfg, log) {
  if (!cfg.parentPage) throw new Error("config.jsonのparentPageに、表を置くページの番号を入れてください");
  const ids = {};
  const here = (await notion.children(cfg.parentPage)).filter((b) => b.type === "child_database");
  for (const table of ORDER) {
    const { columns, views } = TABLES[table];
    const conf = Object.fromEntries(Object.entries(columns).map(([n, c]) => [n, () => columnConfig(n === "教材" ? { ...c, names: cfg.materials ?? [] } : c, ids)]));
    // 名前を変える前に作った表(「週」など)も、そのまま使う
    const names = [...new Set([titleOf(table), table])], found = here.filter((b) => names.includes(b.child_database.title));
    if (found.length > 1) throw new Error(`${names.map((n) => `「${n}」`).join("か")}という表が${found.length}つあります。使わないほうの名前を変えてください`);
    let db;
    if (found.length) {
      db = await notion.call("GET", `/v1/databases/${found[0].id}`);
      ids[table] = db.data_sources[0].id;
      const have = (await notion.dataSource(ids[table])).properties;
      checkTypes(table, have, false);
      const missing = Object.keys(conf).filter((n) => !have[n]);
      if (missing.length) await notion.call("PATCH", `/v1/data_sources/${ids[table]}`, { properties: Object.fromEntries(missing.map((n) => [n, conf[n]()])) }, true);
      log(`${table}：今ある表を使います${missing.length ? `。足した列：${missing.join("、")}` : ""}`);
    } else {
      db = await notion.call("POST", "/v1/databases", {
        parent: { type: "page_id", page_id: cfg.parentPage }, title: [{ type: "text", text: { content: titleOf(table) } }],
        initial_data_source: { properties: Object.fromEntries(Object.entries(conf).map(([n, f]) => [n, f()])) },
      });
      ids[table] = db.data_sources[0].id;
      log(`${table}：作りました`);
    }
    await nameBackLinks(notion, table, ids, log);
    const missing = found.length ? await missingViews(notion, db.id, table, views, log) : views;
    if (missing.length) {
      const props = (await notion.dataSource(ids[table])).properties;
      for (const v of missing) if (await makeView(notion, db.id, ids[table], v, props, log) && found.length) log(`${table}：足りないビュー「${v.name}」を足しました`);
    }
  }
  return ids;
}

/** 反対側に自動でできるつながりの列に、読める名前を付ける。失敗しても使うのに困らない */
async function nameBackLinks(notion, table, ids, log) {
  const links = Object.entries(TABLES[table].columns).filter(([, c]) => c.back);
  if (!links.length) return;
  const props = (await notion.dataSource(ids[table])).properties;
  for (const [name, c] of links) {
    const dual = props[name]?.relation?.dual_property;
    if (!dual?.synced_property_id || dual.synced_property_name === c.back) continue;
    try { await notion.call("PATCH", `/v1/data_sources/${ids[c.to]}`, { properties: { [dual.synced_property_id]: { name: c.back } } }, true); }
    catch (e) { log(`注意：「${c.to}」側の列名を変えられませんでした（${e.message}）。そのままで使えます`); }
  }
}

/** 今ある表に無いビューだけを返す。読めないときは、重複を避けて何も足さない */
async function missingViews(notion, database_id, table, views, log) {
  try { const have = new Set(await notion.viewNames(database_id)); return views.filter((v) => !have.has(v.name)); }
  catch (e) { log(`注意：「${table}」のビューを読めませんでした（${e.message}）。ビューは足しません`); return []; }
}

// 並べる列や絞り込みは列名で指定できるが、ボードを分ける列だけは番号(ID)でないと断られる
async function makeView(notion, database_id, data_source_id, v, props, log) {
  const properties = v.show.map((property_id) => ({ property_id, visible: true }));
  const configuration = { type: v.type, properties, ...(v.group && { group_by: { type: "select", property_id: props[v.group]?.id, sort: { type: "manual" } } }) };
  try {
    await notion.call("POST", "/v1/views", {
      database_id, data_source_id, name: v.name, type: v.type, configuration,
      ...(v.filter && { filter: v.filter }), ...(v.sorts && { sorts: v.sorts.map(([property, direction]) => ({ property, direction })) }),
    });
    return true;
  } catch (e) { log(`注意：ビュー「${v.name}」を作れませんでした（${e.message}）。READMEの表を見て手で作ってください`); return false; }
}

export function checkTypes(table, have, strict = true) {
  const bad = [];
  for (const [n, c] of Object.entries(TABLES[table].columns)) {
    if (!have[n]) { if (strict) bad.push(`「${n}」が無い`); }
    else if (have[n].type !== c.type) bad.push(`「${n}」の型が${have[n].type}（必要なのは${c.type}）`);
  }
  if (bad.length) throw new Error(`表「${table}」の列が合いません：${bad.join("、")}。Notionで列名を戻すか、node chess.mjs setup で足してください`);
}
