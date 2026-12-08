import type http from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";

/**
 * 中八滚球帧的 WS 通道（#943）。
 *
 * 主页那条 `/ws` 是会话总线，内网通页（中八面板住在那儿）压根没连它；这里另开一条只送帧的
 * `/peer-ws`：桥向本机 peer 拉一条 NDJSON 帧流，转成 `{type:"gameFrame", frame}` 推给页面。
 *
 * 桥只做搬运：帧的权威、`rev`、胜负全在房主 peer 那台，桥不解释球位、不落盘、重连就重开流。
 * **没有人连着就不拉** —— 页面关掉、面板切走、桥空闲时本机 peer 的帧泵应当自己停下。
 */
export const PEER_WS_PATH = "/peer-ws";

export interface PeerFramesHubOptions {
  /** 向本机 peer 打开发往房主的帧流；`signal` abort 就断。 */
  open: (signal: AbortSignal) => Promise<Response>;
  authorized: (cookieHeader: string | undefined) => boolean;
  log?: (msg: string) => void;
  /** 断流之后多久再连，默认 1s。 */
  retryMs?: number;
}

/** 单条连接积压超过这个量就先丢帧：帧可丢，别把内存堆在慢连接上。 */
const MAX_BUFFERED = 256 * 1024;

export class PeerFramesHub {
  private readonly wss = new WebSocketServer({ noServer: true });
  private readonly opts: PeerFramesHubOptions;
  private ctrl: AbortController | null = null;

  constructor(opts: PeerFramesHubOptions) {
    this.opts = opts;
    this.wss.on("connection", (ws: WebSocket) => this.attach(ws));
  }

  /**
   * 在 `server.on("upgrade")` 的最前面调：认领 `/peer-ws` 就返回 true（响应已处理），
   * 别的路径原样交还给会话总线。401 就地回，与 `/ws` 同一张 cookie。
   */
  claim(req: http.IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const url = req.url ?? "";
    if (url !== PEER_WS_PATH && !url.startsWith(`${PEER_WS_PATH}?`)) return false;
    if (!this.opts.authorized(req.headers.cookie)) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return true;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => this.wss.emit("connection", ws, req));
    return true;
  }

  close(): void {
    this.pumpStop();
    for (const client of this.wss.clients) client.close();
    this.wss.close();
  }

  private attach(ws: WebSocket): void {
    if (this.wss.clients.size === 1) this.pumpStart();
    ws.on("close", () => {
      if (this.wss.clients.size === 0) this.pumpStop();
    });
    ws.on("error", () => ws.close());
  }

  private pumpStart(): void {
    if (this.ctrl) return;
    this.ctrl = new AbortController();
    void this.pump(this.ctrl.signal);
  }

  private pumpStop(): void {
    this.ctrl?.abort();
    this.ctrl = null;
  }

  private async pump(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        const res = await this.opts.open(signal);
        if (!res.body) throw new Error(`本机 peer 回了 ${res.status}，没有帧流`);
        await this.pipe(res.body, signal);
      } catch (err) {
        if (signal.aborted) return;
        this.opts.log?.(`中八帧流断了：${(err as Error).message}`);
      }
      if (signal.aborted) return;
      await sleep(this.opts.retryMs ?? 1000);
    }
  }

  /** 一帧一行（NDJSON），空行是保活；坏行跳过，绝不让一帧解析失败打断整条流。 */
  private async pipe(body: ReadableStream<Uint8Array>, signal: AbortSignal): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let rest = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      if (signal.aborted) {
        await reader.cancel().catch(() => undefined);
        return;
      }
      rest += decoder.decode(value, { stream: true });
      let breakAt = rest.indexOf("\n");
      while (breakAt >= 0) {
        this.forward(rest.slice(0, breakAt));
        rest = rest.slice(breakAt + 1);
        breakAt = rest.indexOf("\n");
      }
    }
  }

  private forward(line: string): void {
    if (!line.trim()) return;
    let frame: unknown;
    try {
      frame = JSON.parse(line);
    } catch {
      return;
    }
    if (!frame || typeof frame !== "object") return;
    const payload = JSON.stringify({ type: "gameFrame", frame });
    for (const client of this.wss.clients) {
      if (client.readyState !== WebSocket.OPEN || client.bufferedAmount > MAX_BUFFERED) continue;
      client.send(payload);
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref?.());
}
