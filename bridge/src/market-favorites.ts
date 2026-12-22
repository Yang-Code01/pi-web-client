/**
 * 局域网市场 · 发布弹窗候选来源的收藏（按来源物理路径，每个来源副本各收各的）。
 *
 * 落 `<state>/market/favorites.json`，存页面 `SourceEntry.value` 拼出的 key（`kind:path`，
 * path 是桥下发的来源绝对路径原样）。目录被移走 / 删除后旧 key 留着不清，下次出现还能认回来。
 * 只给本机页面读写：不广播、不参与局域网同步，公网隧道只读（写帧直接拒）。
 */
import { readJson, statePath, writeJson } from "./paths.ts";

const MAX_KEY_LEN = 1200;
const MAX_ITEMS = 2000;

const favoritesPath = (): string => statePath("market", "favorites.json");

function cleanKey(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const key = raw.trim();
  if (!key || key.length > MAX_KEY_LEN || key.includes("\0")) return null;
  return key;
}

/** 读收藏名单（去重、丢脏数据）；文件不在 / 坏掉一律当空名单。 */
export function readMarketFavorites(): string[] {
  const raw = readJson<unknown>(favoritesPath(), []);
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const key = cleanKey(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
    if (out.length >= MAX_ITEMS) break;
  }
  return out;
}

function cleanLinkedKeys(raw: unknown, primary: string): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>([primary]);
  for (const item of raw) {
    const key = cleanKey(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
    if (out.length >= 16) break;
  }
  return out;
}

/** 切换一条收藏并返回更新后的全量名单；`on` 给了就按它设定（幂等），没给就取反。 */
export function toggleMarketFavorite(rawKey: unknown, on?: unknown, rawLinkedKeys?: unknown): string[] {
  const key = cleanKey(rawKey);
  const cur = readMarketFavorites();
  if (!key) return cur;
  const targets = [key, ...cleanLinkedKeys(rawLinkedKeys, key)];
  const has = cur.includes(key);
  const want = typeof on === "boolean" ? on : !has;
  const next = want
    ? [...cur, ...targets.filter((t) => !cur.includes(t))].slice(-MAX_ITEMS)
    : cur.filter((k) => !targets.includes(k));
  if (next.length !== cur.length || next.some((k, i) => k !== cur[i])) writeJson(favoritesPath(), next);
  return next;
}
