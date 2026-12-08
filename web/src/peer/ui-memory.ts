/**
 * 内网通页面自己记的两件小事：上次在跟谁聊、列表滚到哪儿。
 *
 * 弹层里的内网通是一个 iframe（`app.ts` 的 `openPeerSheet`），关掉就整个卸载，下次打开
 * 是全新的一份页面 —— `S` 里的状态活不过这一下，所以这两样落进 localStorage：
 *   - 会话（`peer.lastThread`）：重开要回到刚才那个人，而不是列表第一条；
 *   - 列表滚动：4 秒一轮的 `/threads` 会让 `paintList` 整块重画，`.listbox` 一换节点
 *     scrollTop 就归零（用户看到的「拉到最下面，过一会自己跳回顶部」）。
 *
 * localStorage 读失败（隐身模式）就当没记过：功能退化成老样子，不报错。
 */
const THREAD_KEY = "peer.lastThread";

/** 记住这个会话，并原样返回 id：`S.thread = useThread(id)` 一行就把「开」和「记」都做了。 */
export function useThread(id: string): string {
  try {
    window.localStorage.setItem(THREAD_KEY, id);
  } catch {
    /* 隐身模式：记不住就记不住 */
  }
  return id;
}

/** 重开时回到谁：上次那个还在列表里就是它，否则第一个（老行为）。列表空就是 null。 */
export function bootThread(ids: string[]): string | null {
  let saved = "";
  try {
    saved = window.localStorage.getItem(THREAD_KEY) ?? "";
  } catch {
    /* 隐身模式 */
  }
  return saved && ids.includes(saved) ? saved : (ids[0] ?? null);
}

let scrollKey = "";

/**
 * 重画列表时保住滚动位置。
 *
 * `key` 是「这是哪个列表」（页 + 搜索词）：换页 / 改了搜索词就等于换了一个列表，接着
 * 上一个的位置没有意义，从顶部开始。
 */
export function keepListScroll(listEl: HTMLElement, key: string, paint: () => void): void {
  const before = key === scrollKey ? (listEl.querySelector<HTMLElement>(".listbox")?.scrollTop ?? 0) : 0;
  scrollKey = key;
  paint();
  const box = listEl.querySelector<HTMLElement>(".listbox");
  if (box && before > 0) box.scrollTop = before;
}
