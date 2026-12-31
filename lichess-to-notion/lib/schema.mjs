// 5つの表の定義。by: "auto" は取り込みが書く列、"me" は本人が書く列。
// 取り込みは "me" の列に決して書かない。
// title はNotionでの表の名前。無ければ項目名と同じ。
const sel = (...names) => ({ type: "select", names });
const t = (type, by = "auto") => ({ type, by });
const s = (by, ...names) => ({ ...sel(...names), by });
export const CLASSES = ["気づかなかった", "見えたのにやめた", "読み違えた"];

export const TABLES = {
  週: {
    title: "週の記録",
    key: "開始日キー", keyFrom: "開始日", // キーが空の行は、開始日で見つける(先に手で作った行を二重にしない)
    columns: {
      週: t("title"), 開始日キー: t("rich_text"), 開始日: t("date"),
      今週の課題: t("rich_text", "me"), 課題の結果: s("me", "できた", "途中", "できなかった"), 楽しさ: t("number", "me"), ふりかえり: t("rich_text", "me"),
      課題の案: t("rich_text"), 判定: t("rich_text"),
      局数: t("number"), 全対局: t("number"), ラピッド: t("number"), 偏差: t("number"),
      解析済み局数: t("number"), "大悪手/局": t("number"), 時間切れ負け: t("number"), 多かった原因: t("rich_text"),
      "20手目の残り秒": t("number"), 気づかなかった: t("number"), 見えたのにやめた: t("number"), 読み違えた: t("number"), 未分類: t("number"),
      勉強の分: t("number"), パズル点: t("number"), パズル累計: t("number"), "パズル(週)": t("rich_text"), "Storm最高(週)": t("number"),
    },
    views: [
      { name: "週のまとめ", type: "table", show: ["今週の課題", "課題の結果", "課題の案", "判定", "楽しさ", "ふりかえり"], sorts: [["開始日", "descending"]] },
      { name: "記録表", type: "table", show: ["局数", "ラピッド", "偏差", "大悪手/局", "時間切れ負け", "多かった原因", "楽しさ"], sorts: [["開始日", "ascending"]] },
    ],
  },
  対局: {
    key: "Lichess ID",
    columns: {
      対局: t("title"), 見直し済み: t("checkbox", "me"), 負けた原因: s("me", "気づき", "時間", "読み", "終盤"), 教訓: t("rich_text", "me"), 配信中: t("checkbox", "me"),
      日時: t("date"), 週: { type: "relation", to: "週", by: "auto", back: "対局" }, 区分: s("auto", "15+10レート戦", "クラシカル", "その他"), 持ち時間: t("rich_text"),
      色: s("auto", "白", "黒"), 結果: s("auto", "勝", "負", "分"), 終わり方: s("auto", "詰み", "投了", "時間切れ", "引き分け", "その他"),
      自分のレート: t("number"), レート増減: t("number"), 相手のレート: t("number"), 序盤名: t("rich_text"), 手数: t("number"),
      解析済み: t("checkbox"), 大悪手: t("number"), 正確さ: t("number"), "20手目の残り秒": t("number"), "10手目までの最低評価": t("number"), 終盤: s("auto", "入らず", "問題なし", "取りこぼし", "不明"),
      リンク: t("url"), "Lichess ID": t("rich_text"),
    },
    views: [
      { name: "見直し待ち", type: "table", show: ["リンク", "見直し済み", "負けた原因", "教訓", "解析済み", "大悪手"], filter: { property: "見直し済み", checkbox: { equals: false } }, sorts: [["日時", "descending"]] },
      { name: "負けた対局", type: "table", show: ["日時", "負けた原因", "教訓", "序盤名", "大悪手", "20手目の残り秒", "リンク"], filter: { property: "結果", select: { equals: "負" } }, sorts: [["日時", "descending"]] },
    ],
  },
  局面: {
    key: "キー",
    columns: {
      局面: t("title"), 分類: s("me", ...CLASSES), 教訓: t("rich_text", "me"),
      対局: { type: "relation", to: "対局", by: "auto", back: "局面" }, 日付: t("date"), 由来: s("auto", "解析の大悪手", "自分で選んだ"), 場面: s("auto", "序盤", "中盤", "終盤"),
      手数: t("number"), 残り秒: t("number"), 勝率の低下: t("number"), 最善手: t("rich_text"), リンク: t("url"), キー: t("rich_text"),
    },
    views: [
      { name: "分類待ち", type: "table", show: ["リンク", "分類", "教訓", "場面", "残り秒"], filter: { property: "分類", select: { is_empty: true } }, sorts: [["日付", "descending"]] },
      { name: "分類ごと", type: "board", group: "分類", show: ["教訓", "場面", "日付"] },
    ],
  },
  学習記録: {
    key: null,
    columns: {
      内容: t("title", "me"), 日付: t("date", "me"), 種類: s("me", "本", "序盤", "終盤", "パズル", "対局の見直し", "その他"),
      教材: s("me"), 範囲: t("rich_text", "me"), 分: t("number", "me"),
      狙い: s("me", ...CLASSES, "時間", "序盤", "終盤"), 学び: t("rich_text", "me"), 結果: s("me", "できた", "もう一度"), 解き直す日: t("date", "me"),
      週: { type: "relation", to: "週", by: "auto", back: "学習記録" },
    },
    views: [
      { name: "最近の勉強", type: "table", show: ["日付", "種類", "範囲", "分", "狙い", "学び"], sorts: [["日付", "descending"]] },
      { name: "解き直し", type: "table", show: ["解き直す日", "範囲", "結果"], filter: { and: [{ property: "解き直す日", date: { is_not_empty: true } }, { property: "結果", select: { does_not_equal: "できた" } }] }, sorts: [["解き直す日", "ascending"]] },
    ],
  },
  パズルのテーマ: {
    key: "キー", optional: true, // あとから足した表。まだ無くても、ほかの表の取り込みは止めない
    columns: {
      テーマ: t("title"), 棒: t("rich_text"), "正解率(%)": t("number"), 解いた数: t("number"), 正解数: t("number"), 種類: s("auto", "場面", "テーマ"), キー: t("rich_text"),
    },
    views: [
      { name: "正解率が低い順", type: "table", show: ["棒", "解いた数", "正解数", "種類"], filter: { property: "解いた数", number: { greater_than_or_equal_to: 5 } }, sorts: [["正解率(%)", "ascending"]] },
    ],
  },
};
export const ORDER = ["週", "対局", "局面", "学習記録", "パズルのテーマ"];
export const titleOf = (table) => TABLES[table].title ?? table;

export function columnConfig(col, ids) {
  if (col.type === "select") return { select: { options: col.names.map((name) => ({ name })) } };
  if (col.type === "number") return { number: { format: "number" } };
  if (col.type === "relation") return { relation: { data_source_id: ids[col.to], type: "dual_property", dual_property: {} } };
  return { [col.type]: {} };
}
