// 最初は間違えたのに「正解」になっているかもしれない問題を探す。通信も書き込みもしない。
// Lichessの履歴には最後の結果しか無いが、パズルダッシュボードは「解き直して正解した数」をテーマごとに持つ。その差から絞る。
export const DAYS = 30;

/** 名簿の中から、テーマごとの数がちょうど合うk問の組み合わせを探し、使われた問題を集める。広すぎるときはnull */
function exact(cands, need, k, limit = 200000) {
  const left = new Map(need), hit = new Set(); let steps = 0;
  const total = () => [...left.values()].reduce((a, n) => a + n, 0);
  const walk = (i, rest, pick) => {
    if (++steps > limit) return false;
    if (rest === 0) { if (total() === 0) for (const c of pick) hit.add(c); return true; }
    for (let j = i; j <= cands.length - rest; j++) {
      const c = cands[j]; if (c.tags.some((t) => left.get(t) < 1)) continue;
      for (const t of c.tags) left.set(t, left.get(t) - 1);
      const ok = walk(j + 1, rest - 1, [...pick, c]);
      for (const t of c.tags) left.set(t, left.get(t) + 1);
      if (!ok) return false;
    }
    return true;
  };
  return walk(0, k, []) ? hit : null;
}

/**
 * list: パズルの履歴。winは手元に残した最初の結果、lastはLichessのいまの結果、seenは本人が印を付けた問題
 * dash: Lichessのパズルダッシュボード。戻り値は { n: 説明の付かない解き直しの数, found: 候補, sure: 数がちょうど合ったか }
 */
export function redone(list, dash, now) {
  const mine = list.filter((x) => x.date > now - DAYS * 864e5), g = dash?.global;
  if (!g) return null;
  if (g.nb !== mine.length) return { differ: [g.nb, mine.length] };
  const known = mine.filter((x) => (x.last ?? x.win) && (!x.win || x.seen)), rest = mine.filter((x) => (x.last ?? x.win) && x.win && !x.seen);
  const n = g.replayWins - known.length;
  if (n <= 0) return { n: 0, found: [], sure: true };
  const themes = Object.entries(dash.themes ?? {}), tagsOf = (x) => [...new Set(x.puzzle?.themes ?? [])].filter((t) => dash.themes?.[t]);
  const need = new Map(themes.map(([t, v]) => [t, v.results.replayWins - known.filter((x) => tagsOf(x).includes(t)).length]));
  const cands = rest.map((x) => ({ x, tags: tagsOf(x) })).filter((c) => c.tags.every((t) => need.get(t) > 0));
  const hit = exact(cands, need, n), sure = Boolean(hit?.size);
  return { n, found: (sure ? [...hit] : cands).map((c) => c.x).sort((a, b) => a.date - b.date), sure };
}
