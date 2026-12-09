/** 当前标签页的稳定 id：同一页刷新后不变，多标签各有一个。 */
export function tabId(): string {
  try {
    const key = "pi-web.peer.call.tab";
    const old = sessionStorage.getItem(key);
    if (old) return old;
    const id = crypto.randomUUID();
    sessionStorage.setItem(key, id);
    return id;
  } catch {
    return Math.random().toString(36).slice(2);
  }
}
