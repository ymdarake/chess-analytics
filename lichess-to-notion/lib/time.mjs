// 日付はすべて日本時間(UTC+9、夏時間なし)で扱う。週は月曜始まり。
const H9 = 9 * 3600e3, DAY = 864e5;
const p = (n) => String(n).padStart(2, "0");

export const jstDate = (ms) => new Date(ms + H9).toISOString().slice(0, 10);
// Notionの日時は分までなので、秒は落とす(毎回「違う」と見なして書き直すのを防ぐ)
export const jstStamp = (ms) => new Date(ms + H9).toISOString().slice(0, 16) + ":00+09:00";
export const dayMs = (ymd) => Date.parse(ymd + "T00:00:00+09:00");
export const addDays = (ymd, n) => jstDate(dayMs(ymd) + n * DAY);
export const mondayOf = (ymd) => addDays(ymd, -((new Date(ymd + "T00:00:00Z").getUTCDay() + 6) % 7));
export const md = (ymd) => `${+ymd.slice(5, 7)}/${+ymd.slice(8, 10)}`;
export const hm = (ms) => { const d = new Date(ms + H9); return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`; };

export function weekTitle(monday, planStart) {
  const n = Math.round((dayMs(monday) - dayMs(mondayOf(planStart))) / (7 * DAY)) + 1;
  const range = `${md(monday)}〜${md(addDays(monday, 6))}`;
  return n >= 1 ? `第${n}週 ${range}` : `計画前 ${range}`;
}

/** Stormの日付("2027/12/30")を直す。Lichessは年末の数日を翌年の日付で返すので、未来なら1年戻す */
export function stormDate(id, now) {
  const [y, m, d] = id.split("/").map(Number), ymd = (yy) => `${yy}-${p(m)}-${p(d)}`;
  return dayMs(ymd(y)) > now + 2 * DAY ? ymd(y - 1) : ymd(y);
}
