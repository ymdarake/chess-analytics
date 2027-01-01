// 表を作る。すでに同じ名前の表が親ページにあれば、それを使い、足りない列だけ足す。
import { TABLES, ORDER, columnConfig, titleOf } from "./schema.mjs";

/** prev: 前に使っていた { ids: 表の番号, pages: 表ごとの { キー: 行の番号 } }。force: 前と違っていても進める */
export async function setup(notion, cfg, log, prev = {}, force = false) {
  if (!cfg.parentPage) throw new Error("config.jsonのparentPageに、表を置くページの番号を入れてください");
  const ids = {};
  const here = (await notion.children(cfg.parentPage)).filter((b) => b.type === "child_database");
  const copied = await checkCopy(notion, here, prev, force);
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
      checkLinks(table, have, ids);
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
  return { ids, copied };
}

const plain = (id) => String(id ?? "").replaceAll("-", "");

/**
 * 表が全部、前と違うものに替わっていたら、別のワークスペースなどへの複製と見なす。
 * 複製の途中で取り込むと、足りない表や行を作ってしまい、あとから届いた行と二重になる。その前に止める。
 * 戻り値は、複製でなければnull。複製なら、複製に無かった行 { 表: [キー] }
 */
async function checkCopy(notion, here, { ids = {}, pages = {} }, force) {
  const had = ORDER.filter((t) => ids[t]);
  if (!had.length) return null;
  const now = {};
  for (const t of had) {
    const b = here.find((x) => [titleOf(t), t].includes(x.child_database.title));
    if (b) now[t] = (await notion.call("GET", `/v1/databases/${b.id}`)).data_sources[0].id;
  }
  const found = Object.keys(now);
  if (!found.length) {
    if (!force) throw new Error("このページには、前に使っていた表が1つもありません。表を複製したなら、parentPageが複製した先の「Lichess用」のページかを確かめてください。新しく作り直すなら node chess.mjs setup --force");
    return null;
  }
  if (found.some((t) => plain(now[t]) === plain(ids[t]))) return null;
  const lost = had.filter((t) => !now[t]), miss = {};
  if (lost.length && !force) throw new Error(`複製した先に、まだ無い表があります：${lost.join("、")}。複製が終わっていないのかもしれません。何も書いていません。数分待ってから、もう一度打ってください`);
  for (const t of found) {
    const { key, keyFrom } = TABLES[t], want = Object.keys(pages[t] ?? {}); if (!key || !want.length) continue;
    const have = new Set((await notion.rows(now[t], [key, ...(keyFrom ? [keyFrom] : [])])).map((r) => r[key] || r[keyFrom])), no = want.filter((k) => !have.has(k));
    if (no.length) miss[t] = no;
  }
  if (Object.keys(miss).length && !force) throw new Error(`複製した先に、まだ無い行があります：${Object.entries(miss).map(([t, k]) => `${t} ${k.length}行`).join("、")}。複製が終わっていないのかもしれません。何も書いていません。数分待ってから、もう一度打ってください。前に自分で捨てた行だとわかっているときだけ、node chess.mjs setup --force で進めます`);
  return miss;
}

/** つながりの列が、別の場所の表を指したままになっていないか */
function checkLinks(table, have, ids) {
  for (const [n, c] of Object.entries(TABLES[table].columns)) {
    const to = c.to && have[n]?.relation?.data_source_id;
    if (to && ids[c.to] && plain(to) !== plain(ids[c.to])) throw new Error(`表「${table}」の「${n}」の列が、このページの「${titleOf(c.to)}」ではなく、別の表につながっています。Notionで表「${table}」の「${n}」の列だけを消して、もう一度打つと、つなぎ直します`);
  }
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
