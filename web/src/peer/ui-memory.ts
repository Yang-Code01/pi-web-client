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
  write(id);
  return id;
}

/**
 * 主动离开这个会话（「标为未读」）—— 记成「一个都没选」，重开时别把人又拽回来。
 * 不写一个空字符串的话，重开还原到那条会话、2.5 秒的轮询又把它标成已读，刚标的未读等于白标。
 */
export function forgetThread(): null {
  write("");
  return null;
}

function write(id: string): void {
  try {
    window.localStorage.setItem(THREAD_KEY, id);
  } catch {
    /* 隐身模式：记不住就记不住 */
  }
}

/** 重开时回到谁：上次那个还在列表里就是它，否则第一个（老行为）。列表空就是 null。 */
export function bootThread(ids: string[]): string | null {
  let saved: string | null = null;
  try {
    saved = window.localStorage.getItem(THREAD_KEY);
  } catch {
    /* 隐身模式 */
  }
  // `""` 是「上次自己离开了会话」，不是没记过：不要退回第一个。
  if (saved === "") return null;
  return saved && ids.includes(saved) ? saved : (ids[0] ?? null);
}

let scrollKey = "";
let scrollTop = 0;
/** 记下的位置还没地方放（列表正被 display:none 藏着）：等它重新有布局再落下去。 */
let pending: number | null = null;
let watched: HTMLElement | null = null;

/**
 * 重画列表时保住滚动位置。
 *
 * `key` 是「这是哪个列表」（页 + 搜索词）：换页 / 改了搜索词就等于换了一个列表，接着
 * 上一个的位置没有意义，从顶部开始。
 */
export function keepListScroll(listEl: HTMLElement, key: string, paint: () => void): void {
  if (watched !== listEl) {
    watched = listEl;
    // 位置得趁列表还看得见时记：窄版点开会话时 `app[data-mview="chat"] .list` 已经 display:none，
    // 那一刻再去读 scrollTop 只能读到 0，位置就丢了。`scroll` 不冒泡，但捕获阶段照样经过祖先。
    listEl.addEventListener(
      "scroll",
      (ev) => {
        const box = ev.target as HTMLElement;
        if (!box.classList.contains("listbox")) return;
        // 隐藏 / 被换下来的旧节点在布局塌缩（display:none）时也会发一条 scrollTop=0 的 scroll：
        // 那不是用户在滚，记下来就把刚存的位置抹掉了。
        if (!box.isConnected || box.clientHeight === 0) return;
        scrollTop = box.scrollTop;
      },
      true,
    );
  }
  const box = listEl.querySelector<HTMLElement>(".listbox");
  // 隐藏节点没有布局盒，scrollTop 恒为 0；刚从隐藏变回可见的那个节点也是 0（它从没被滚过）。
  // 所以：有「还没落下去的位置」时以它为准，否则才信 DOM。
  const live = box && box.clientHeight > 0 && pending === null ? box.scrollTop : null;
  const before = key === scrollKey ? (live ?? pending ?? scrollTop) : 0;
  scrollKey = key;
  scrollTop = before;
  paint();
  const next = listEl.querySelector<HTMLElement>(".listbox");
  if (next && next.clientHeight > 0) {
    if (before > 0) next.scrollTop = before;
    pending = null;
  } else {
    // 列表现在看不见（窄版在聊天页）：位置先存着，等它重新有布局的那一次再落下。
    pending = before;
  }
}
