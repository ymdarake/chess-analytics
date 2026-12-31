// Lichessの公式APIから読む。書き込みはしない。
import { request, baseUrl } from "./http.mjs";

const base = () => baseUrl("LICHESS_BASE", "https://lichess.org");
const head = (accept, token) => ({ Accept: accept, "User-Agent": "chess-notion-importer/1.0", ...(token ? { Authorization: `Bearer ${token}` } : {}) });

async function ndjson(path, token) {
  const res = await request(base() + path, { headers: head("application/x-ndjson", token) });
  return (await res.text()).split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
}
const json = async (path, token) => (await request(base() + path, { headers: head("application/json", token) })).json();
const u = encodeURIComponent;

export const fetchGames = (user, sinceMs, token) => ndjson(`/api/games/user/${u(user)}?since=${sinceMs}&moves=true&clocks=true&evals=true&accuracy=true&opening=true&division=true&sort=dateAsc`, token);
export const fetchUser = (user) => json(`/api/user/${u(user)}`);
export const fetchStorm = (user) => json(`/api/storm/dashboard/${u(user)}?days=30`);
/** 点の履歴。1日1点で、登録した日から */
export const fetchHistory = (user, token) => json(`/api/user/${u(user)}/rating-history`, token);
/** 自分の鍵(puzzle:read)が要る。sinceMsがnullなら、登録した日から全部 */
export const fetchPuzzles = (sinceMs, token) => ndjson(`/api/puzzle/activity${sinceMs === null ? "" : `?since=${sinceMs}`}`, token);
/** 自分のパズルダッシュボード。最初に正解した数と、解き直して正解した数が、テーマごとに入っている */
export const fetchPuzzleDashboard = (days, token) => json(`/api/puzzle/dashboard/${days}`, token);
