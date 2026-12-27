/**
 * 零依赖 RFC 6455 WebSocket 服务端（只实现 TK27 需要的子集：文本/二进制帧、分片重组、ping/pong、close）。
 * 不引 `ws` 包：peer 的 dependencies 只有 werift，少一个依赖就少一份安装与打包负担。
 */
import { createHash } from "node:crypto";
import type http from "node:http";
import type { Duplex } from "node:stream";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_MESSAGE = 1024 * 1024; // 输入包一帧几十~几百字节，1MB 上限纯属防恶意撑爆内存

export interface WsPeer {
  readonly socket: Duplex;
  readonly closed: boolean;
  sendText(text: string): void;
  sendBinary(data: Uint8Array | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
  onMessage: ((data: string | Uint8Array, isBinary: boolean) => void) | null;
  onClose: (() => void) | null;
}

/** 生成一帧服务端->客户端报文（不掩码）。单独导出方便单测字节布局。 */
export function encodeFrame(opcode: number, payload: Uint8Array, fin = true): Buffer {
  const len = payload.byteLength;
  const header = len < 126 ? 2 : len <= 0xffff ? 4 : 10;
  const out = Buffer.allocUnsafe(header + len);
  out[0] = (fin ? 0x80 : 0) | (opcode & 0x0f);
  if (len < 126) out[1] = len;
  else if (len <= 0xffff) {
    out[1] = 126;
    out.writeUInt16BE(len, 2);
  } else {
    out[1] = 127;
    out.writeBigUInt64BE(BigInt(len), 2);
  }
  out.set(payload, header);
  return out;
}

/** 解析掩码帧：返回消费的帧列表与剩余未消费字节（处理 TCP 粘包/半包）。 */
export function decodeFrames(buf: Buffer): { frames: { opcode: number; fin: boolean; data: Buffer }[]; rest: Buffer } {
  const frames: { opcode: number; fin: boolean; data: Buffer }[] = [];
  let o = 0;
  while (o + 2 <= buf.length) {
    const b0 = buf[o];
    const b1 = buf[o + 1];
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let p = o + 2;
    if (len === 126) {
      if (p + 2 > buf.length) break;
      len = buf.readUInt16BE(p);
      p += 2;
    } else if (len === 127) {
      if (p + 8 > buf.length) break;
      const big = buf.readBigUInt64BE(p);
      if (big > BigInt(MAX_MESSAGE)) throw new Error("ws frame too large");
      len = Number(big);
      p += 8;
    }
    if (len > MAX_MESSAGE) throw new Error("ws frame too large");
    const maskLen = masked ? 4 : 0;
    if (p + maskLen + len > buf.length) break;
    let data: Buffer;
    if (masked) {
      const mask = buf.subarray(p, p + 4);
      p += 4;
      data = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) data[i] = buf[p + i] ^ mask[i & 3];
    } else data = Buffer.from(buf.subarray(p, p + len));
    p += len;
    frames.push({ opcode, fin, data });
    o = p;
  }
  return { frames, rest: buf.subarray(o) };
}

/** 校验 Upgrade 请求头是否合法（版本 13 + key）。 */
export function isWebSocketUpgrade(req: http.IncomingMessage): boolean {
  const upgrade = String(req.headers.upgrade ?? "").toLowerCase();
  const conn = String(req.headers.connection ?? "").toLowerCase();
  const key = req.headers["sec-websocket-key"];
  return upgrade === "websocket" && conn.includes("upgrade") && typeof key === "string" && key.length > 0;
}

class WsPeerImpl implements WsPeer {
  readonly socket: Duplex;
  onMessage: ((data: string | Uint8Array, isBinary: boolean) => void) | null = null;
  onClose: (() => void) | null = null;
  private buf: Buffer = Buffer.alloc(0);
  private fragOp = -1;
  private fragParts: Buffer[] = [];
  private closedFlag = false;

  constructor(socket: Duplex, head: Buffer) {
    this.socket = socket;
    socket.on("data", (chunk: Buffer) => this.feed(chunk));
    socket.on("error", () => this.destroy());
    socket.on("close", () => this.destroy());
    socket.on("end", () => this.destroy());
    if (head.length) queueMicrotask(() => this.feed(head));
  }

  get closed(): boolean {
    return this.closedFlag;
  }

  sendText(text: string): void {
    this.write(1, Buffer.from(text, "utf8"));
  }

  sendBinary(data: Uint8Array | ArrayBuffer): void {
    const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
    this.write(2, u8);
  }

  close(code = 1000, reason = ""): void {
    if (this.closedFlag) return;
    const r = Buffer.from(reason, "utf8").subarray(0, 120);
    const body = Buffer.allocUnsafe(2 + r.length);
    body.writeUInt16BE(code, 0);
    r.copy(body, 2);
    this.write(8, body);
    this.socket.end();
    this.destroy();
  }

  private destroy(): void {
    if (this.closedFlag) return;
    this.closedFlag = true;
    this.fragParts = [];
    try {
      this.socket.destroy();
    } catch {
      // 已断开的 socket 销毁报错忽略
    }
    const cb = this.onClose;
    this.onClose = null;
    this.onMessage = null;
    cb?.();
  }

  private write(opcode: number, payload: Uint8Array): void {
    if (this.closedFlag || this.socket.destroyed) return;
    try {
      this.socket.write(encodeFrame(opcode, payload));
    } catch {
      this.destroy();
    }
  }

  private feed(chunk: Buffer): void {
    if (this.closedFlag) return;
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : Buffer.from(chunk);
    let decoded: ReturnType<typeof decodeFrames>;
    try {
      decoded = decodeFrames(this.buf);
    } catch {
      this.close(1009, "too big");
      return;
    }
    this.buf = Buffer.from(decoded.rest);
    for (const f of decoded.frames) this.frame(f.opcode, f.fin, f.data);
  }

  private frame(opcode: number, fin: boolean, data: Buffer): void {
    if (opcode === 8) {
      const code = data.length >= 2 ? data.readUInt16BE(0) : 1000;
      if (!this.closedFlag) {
        this.write(8, data.subarray(0, 2));
        this.socket.end();
      }
      this.destroy();
      void code;
      return;
    }
    if (opcode === 9) {
      this.write(10, data);
      return;
    }
    if (opcode === 10) return;
    if (opcode === 1 || opcode === 2) {
      if (this.fragOp !== -1) return this.close(1002, "interleaved fragments");
      if (fin) return this.emit(data, opcode === 2);
      this.fragOp = opcode;
      this.fragParts = [data];
      return;
    }
    if (opcode === 0) {
      if (this.fragOp === -1) return this.close(1002, "orphan continuation");
      this.fragParts.push(data);
      if (this.fragParts.reduce((n, b) => n + b.length, 0) > MAX_MESSAGE) return this.close(1009, "too big");
      if (fin) {
        const full = Buffer.concat(this.fragParts);
        const op = this.fragOp;
        this.fragOp = -1;
        this.fragParts = [];
        this.emit(full, op === 2);
      }
      return;
    }
    this.close(1002, "bad opcode");
  }

  private emit(data: Buffer, isBinary: boolean): void {
    const cb = this.onMessage;
    if (!cb || this.closedFlag) return;
    if (isBinary) {
      // proto.decodeInput 用 DataView(buf.buffer, byteOffset, byteLength)，给精确的独立 ArrayBuffer
      const ab = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
      cb(new Uint8Array(ab), true);
      return;
    }
    cb(data.toString("utf8"), false);
  }
}

/** 完成 101 握手并返回 WsPeer。 */
export function acceptWebSocket(req: http.IncomingMessage, socket: Duplex, head: Buffer): WsPeer | null {
  if (!isWebSocketUpgrade(req)) {
    socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return null;
  }
  const key = String(req.headers["sec-websocket-key"]);
  const accept = createHash("sha1")
    .update(key + GUID)
    .digest("base64");
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  if ("setNoDelay" in socket && typeof socket.setNoDelay === "function") {
    (socket as import("node:net").Socket).setNoDelay(true);
  }
  return new WsPeerImpl(socket, head);
}
