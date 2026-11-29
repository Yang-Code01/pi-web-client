import { getLang } from "./i18n/index.ts";

type Handler = (msg: any) => void;

/** 回前台探活的等待：超过这么久没有 pong 就当这条连接已经死了。 */
const PROBE_MS = 2500;

export class Socket {
  private ws: WebSocket | null = null;
  private handlers = new Set<Handler>();
  private statusHandlers = new Set<(s: "open" | "closed" | "connecting") => void>();
  private retry = 0;
  private probeTimer = 0;
  private queue: string[] = [];
  status: "open" | "closed" | "connecting" = "closed";

  connect(): void {
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) return;
    this.setStatus("connecting");
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    this.ws = ws;

    ws.onopen = () => {
      this.retry = 0;
      // D110：把界面语言告诉 bridge —— 它不落盘，只用来写推送标题（「需要你批准 · 会话名」）。
      ws.send(JSON.stringify({ type: "lang", lang: getLang() }));
      this.setStatus("open");
      for (const msg of this.queue.splice(0)) ws.send(msg);
    };
    ws.onmessage = (ev) => {
      let msg: any;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      // 探活的回执不往业务层送：页面没有任何一端关心 pong。
      if (msg?.type === "pong") {
        window.clearTimeout(this.probeTimer);
        return;
      }
      for (const h of this.handlers) h(msg);
    };
    ws.onclose = () => {
      window.clearTimeout(this.probeTimer);
      this.setStatus("closed");
      this.ws = null;
      const delay = Math.min(8000, 600 * 2 ** this.retry);
      this.retry += 1;
      setTimeout(() => this.connect(), delay);
    };
    ws.onerror = () => ws.close();
  }

  private setStatus(s: "open" | "closed" | "connecting"): void {
    this.status = s;
    for (const h of this.statusHandlers) h(s);
  }

  on(handler: Handler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  onStatus(handler: (s: "open" | "closed" | "connecting") => void): () => void {
    this.statusHandlers.add(handler);
    handler(this.status);
    return () => this.statusHandlers.delete(handler);
  }

  send(msg: unknown): void {
    const data = JSON.stringify(msg);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(data);
    else this.queue.push(data);
  }

  /**
   * 页面回到前台（锁屏 / 切到别的 App 再回来 / 网络恢复）：立刻探一次活。
   *
   * 手机上回来时 socket 往往「看着还开着、其实早死了」—— 浏览器不会为它发 onclose，
   * 而退避队列可能正排到 8s 之后。所以：连着的先 ping，2.5s 没 pong 就当作断了换一条；
   * 已经断掉的把退避清零、马上接。
   */
  wake(): void {
    this.retry = 0;
    if (this.status === "open") {
      this.probe();
      return;
    }
    this.connect();
  }

  /** 半开连接的自救：ping 出去，超时就当这条已经死了，摘掉它换一条新的。 */
  private probe(): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    window.clearTimeout(this.probeTimer);
    this.probeTimer = window.setTimeout(() => {
      if (this.ws !== ws) return; // 期间已经换过一条了，别误伤
      // 不能等 `onclose`：断网时 `close()` 只是发了个关闭帧，浏览器要等到服务端的回执
      // （或 TCP 超时）才派 `onclose` —— 手机上能拖上几十秒，而状态条要的是立刻。
      this.ws = null;
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      try {
        ws.close();
      } catch {
        /* 已经没了 */
      }
      this.setStatus("closed");
      this.retry = 0;
      this.connect();
    }, PROBE_MS);
    ws.send(JSON.stringify({ type: "ping" }));
  }
}
