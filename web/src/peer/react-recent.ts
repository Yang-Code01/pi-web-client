/**
 * 表情回应「最近用过的」那一份记录（展开面板里的「常用」组读它）。
 *
 * 为什么单独一份（D549）：`emoji.ts` 里的 `peer.emoji.recent` 记的是「插进输入框」的表情，
 * 那是写作习惯；回应是表态习惯，混在一起就会「你最近拼字拼了一堆冷门的，回应面板的常用也全变冷门」
 * 所以回应用 `peer.react.recent`，两边互不相干。
 *
 * 只有展开面板里的「常用」那一组读它；菜单里那 8 格是固定 `QUICK_REACTIONS`，不跟这里走。
 *
 * 这里只有纯粹的读写，不碰 DOM、不碰网络：`web/tests/react-recent-unit.mjs` 直接盯它，
 * 浏览器那侧（真实菜单、真实回应）由 `probes/peer-chat-extras.mjs` 把关。
 */

/** 回应专用键。改名等于把所有人的「最近用过」清空。 */
export const REACT_RECENT_KEY = "peer.react.recent";
/** 记多少条：跟插入那份一样 24，够回滚也比 localStorage 的 5MB 便宜。 */
export const REACT_RECENT_MAX = 24;

/** 只要能读写一个键就够（单测传假的，不碰真 localStorage）。 */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** 把 localStorage 里读到的东西收拾成「非空、去重、限长」的字符串数组。 */
export function normalizeReactRecent(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !item) continue;
    if (out.includes(item)) continue;
    if (out.length >= REACT_RECENT_MAX) break;
    out.push(item);
  }
  return out;
}

/**
 * 真实浏览器那份存储。**读这个属性本身就会抛**（禁站点数据、沙箱 iframe 里的 `SecurityError`），
 * 所以取存储也得包在 try 里 —— 不然「隐私模式下退化成空数组」这句话只在读到之后才成立。
 */
function browserStore(): KeyValueStore | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** 读最近用过的回应（降序，最新在最前）。坏数据、隐私模式下都退化成空数组，不抛。 */
export function readReactRecent(store: KeyValueStore | null = browserStore()): string[] {
  if (!store) return [];
  try {
    return normalizeReactRecent(JSON.parse(store.getItem(REACT_RECENT_KEY) ?? "[]"));
  } catch {
    return [];
  }
}

/** 记一条「用这个表情回应了」。只有真的加上了才调；取消回应不进来（不然取消会把冷门表情顶到最前）。 */
export function pushReactRecent(emoji: string, store: KeyValueStore | null = browserStore()): string[] {
  const next = [emoji, ...readReactRecent(store).filter((x) => x !== emoji)].slice(0, REACT_RECENT_MAX);
  try {
    store?.setItem(REACT_RECENT_KEY, JSON.stringify(next));
  } catch {
    /* 隐私模式：记不住最近用过的，不该因此发不出回应 */
  }
  return next;
}
