/** 标签页崩溃时留下的 owner 键，最多认 6 小时；正常关闭由 pagehide 清掉。 */
const OWNER_TTL_MS = 6 * 60 * 60_000;

function ownerKey(callId: string): string {
  return `pi-web.peer.call.owner.${callId}`;
}

/** 同一次通话只允许一个标签页接听：localStorage 里记 `tabId|时间戳`。 */
export class CallOwner {
  private readonly tabId: string;

  constructor(tabId: string) {
    this.tabId = tabId;
  }

  ownedByOther(callId: string): boolean {
    try {
      const raw = localStorage.getItem(ownerKey(callId));
      if (!raw) return false;
      const [tab, at] = raw.split("|");
      return tab !== this.tabId && Date.now() - Number(at || 0) < OWNER_TTL_MS;
    } catch {
      return false;
    }
  }

  claim(callId: string): boolean {
    try {
      const key = ownerKey(callId);
      const raw = localStorage.getItem(key);
      if (raw) {
        const [tab, at] = raw.split("|");
        if (tab !== this.tabId && Date.now() - Number(at || 0) < OWNER_TTL_MS) return false;
      }
      localStorage.setItem(key, `${this.tabId}|${Date.now()}`);
      return true;
    } catch {
      return true;
    }
  }

  release(callId: string): void {
    try {
      const key = ownerKey(callId);
      const raw = localStorage.getItem(key);
      if (raw?.split("|")[0] === this.tabId) localStorage.removeItem(key);
    } catch {
      /* 隐私模式：删不掉只是留个旧键，下一次 claim 会覆盖 */
    }
  }
}
