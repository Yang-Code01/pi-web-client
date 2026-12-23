/**
 * 截屏问（随手问的截屏链路，#1111）：桥侧的协调器。
 *
 * 管四件事：
 * 1. 状态目录里的配置（开关 / 首选热键 / 默认提示词）—— 落盘、校验、广播快照；
 * 2. 桌面助手的生命周期 —— 开关打开时拉起隐藏的 PowerShell 常驻进程、关掉即停、状态回传；
 * 3. 回环截屏接收端 —— 只认回环 + 一次运行一份的 token；收到图后直接驱动当前随手问会话，
 *    忙时排队、暂停时进待发区、恢复后自动补发；
 * 4. 页面联动 —— 广播快照 / 截屏问推送帧；没有页面在线时走 `?scratch=1` 深链打开默认浏览器。
 *
 * 不碰 DOM、不碰系统 UI（那是助手脚本的事），也不改随手问的会话语义。
 */
import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isTunnelRequest } from "./auth.ts";
import { isLoopbackPeer, peerOf } from "./loopback.ts";
import {
  DEFAULT_CONFIG,
  hotkeyCandidates,
  normalizeHotkey,
  normalizePrompt,
  parseScratchShotConfig,
  type HotkeyFailure,
  type PromptFailure,
  type ScratchShotConfig,
  type ScratchShotImage,
  type ScratchShotPendingView,
  type ScratchShotSnapshot,
  type ScratchShotStatus,
} from "./scratch-shot-protocol.ts";
import { SCRATCH_SHOT_HELPER_SCRIPT } from "./scratch-shot-helper.ts";

export interface ScratchShotSession {
  readonly state: { id: string; paused?: boolean; running?: boolean; starting?: boolean };
  prompt(text: string, images?: ScratchShotImage[], clientId?: string, behavior?: "steer" | "followUp"): Promise<void>;
}

export interface ScratchShotHost {
  platform: NodeJS.Platform;
  configFile: string;
  broadcast: (payload: Record<string, unknown>) => void;
  log: (line: string) => void;
  /** 有没有页面连着（任何一条打开着的 WS）；没有就走深链打开浏览器。 */
  hasPage: () => boolean;
  openPage: (url: string) => void;
  scratchSession: () => Promise<ScratchShotSession>;
  isPaused: (id: string) => boolean;
  /** 桥实际监听的端口（有壳时是内部端口；直连时就是公网口）—— 给助手回环提交用。 */
  port: () => number;
  /** 浏览器打开页面用的端口（有壳时是壳的公网口，不是脑的临时内部口）。 */
  pagePort: () => number;
}

export interface ScratchShotFrame {
  type?: unknown;
  patch?: unknown;
}

export interface ScratchShotFrameCtx {
  send: (payload: Record<string, unknown>) => void;
  requireStepUp: () => Promise<boolean>;
}

interface CaptureBody {
  image?: unknown;
}

type PatchResult =
  | { ok: true }
  | { ok: false; field: "hotkey"; code: HotkeyFailure }
  | { ok: false; field: "prompt"; code: PromptFailure };

const MAX_CAPTURE_BODY = 16 * 1024 * 1024;
const MAX_IMAGE_DATA = 12 * 1024 * 1024;
const HELPER_STATUS_PREFIX = "PWC_SHOT_STATUS ";
const CAPTURE_IMAGE_TYPES = new Set(["image/jpeg", "image/png"]);

function reason(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function readRawJson(file: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function writeConfigFile(file: string, config: ScratchShotConfig, log: (line: string) => void): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  } catch (err) {
    log(`scratch-shot: 配置写不进去（${file}）：${reason(err)}`);
  }
}

function isCaptureImage(raw: unknown): raw is ScratchShotImage {
  if (!raw || typeof raw !== "object") return false;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.data !== "string" || !rec.data) return false;
  if (rec.data.length > MAX_IMAGE_DATA || !/^[A-Za-z0-9+/=\r\n]+$/.test(rec.data)) return false;
  return typeof rec.mimeType === "string" && CAPTURE_IMAGE_TYPES.has(rec.mimeType);
}

function readJsonBody(req: IncomingMessage): Promise<CaptureBody> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_CAPTURE_BODY) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const parsed: unknown = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
        const body: CaptureBody = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
        resolve(body);
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
    req.on("error", reject);
  });
}

function replyJson(res: ServerResponse, status: number, payload: Record<string, unknown>): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

function helperOverride(): string {
  return String(process.env.PI_WEB_SCRATCH_SHOT_HELPER ?? "").trim();
}

function helperEnv(config: ScratchShotConfig, port: number, token: string): NodeJS.ProcessEnv {
  const candidates = hotkeyCandidates(config.hotkey);
  return {
    ...process.env,
    PWC_SHOT_PORT: String(port),
    PWC_SHOT_TOKEN: token,
    PWC_SHOT_HOTKEY: config.hotkey,
    PWC_SHOT_FALLBACKS: JSON.stringify(candidates.slice(1)),
    PWC_SHOT_PARENT: String(process.pid),
  };
}

export class ScratchShot {
  private config: ScratchShotConfig = { ...DEFAULT_CONFIG };
  private status: ScratchShotStatus = { state: "off", actualHotkey: null, error: "" };
  private pending: ScratchShotPendingView[] = [];
  private helper: ChildProcess | null = null;
  private helperReady: Promise<void> | null = null;
  private helperGeneration = 0;
  private started = false;
  /** 每次桥运行生成一次：只有带着它的回环请求才能把图塞进来。 */
  private readonly token = randomBytes(16).toString("hex");

  private readonly host: ScratchShotHost;

  constructor(host: ScratchShotHost) {
    this.host = host;
  }

  platformSupported(): boolean {
    return this.host.platform === "win32";
  }

  snapshot(): ScratchShotSnapshot {
    return {
      config: { ...this.config },
      platformSupported: this.platformSupported(),
      status: { ...this.status },
      pending: this.pending.map((item) => ({ ...item, images: item.images.map((img) => ({ ...img })) })),
    };
  }

  private broadcastSnapshot(): void {
    this.host.broadcast({ type: "scratch.shot", ...this.snapshot() });
  }

  private persist(): void {
    writeConfigFile(this.host.configFile, this.config, this.host.log);
  }

  /** 桥监听就绪后调一次：读配置；开着就自动拉起助手。 */
  init(): void {
    if (this.started) return;
    this.started = true;
    const raw = readRawJson(this.host.configFile);
    this.config = parseScratchShotConfig(raw);
    if (raw !== null && JSON.stringify(raw) !== JSON.stringify(this.config)) {
      this.host.log("scratch-shot: 配置里有不合规字段，已按默认值兜底");
    }
    if (!this.platformSupported()) {
      this.status = { state: "off", actualHotkey: null, error: "" };
      return;
    }
    if (this.config.enabled) void this.startHelper();
  }

  /** 页面改配置：校验 → 落盘 → 视情况重启 / 启停助手 → 广播快照。 */
  applyPatch(patch: unknown): PatchResult {
    const next: ScratchShotConfig = { ...this.config };
    if (patch && typeof patch === "object" && !Array.isArray(patch)) {
      const rec = patch as Record<string, unknown>;
      if ("hotkey" in rec) {
        const res = normalizeHotkey(rec.hotkey);
        if (!res.ok) return { ok: false, field: "hotkey", code: res.code };
        next.hotkey = res.hotkey;
      }
      if ("prompt" in rec) {
        const res = normalizePrompt(rec.prompt);
        if (!res.ok) return { ok: false, field: "prompt", code: res.code };
        next.prompt = res.prompt;
      }
      if (typeof rec.enabled === "boolean") next.enabled = rec.enabled;
    }
    const prev = this.config;
    this.config = next;
    this.persist();
    const hotkeyChanged = prev.hotkey !== next.hotkey;
    const enabledChanged = prev.enabled !== next.enabled;
    if (!this.platformSupported()) {
      this.status = { state: "off", actualHotkey: null, error: "" };
      this.broadcastSnapshot();
      return { ok: true };
    }
    if (!next.enabled) {
      this.stopHelper();
      this.status = { state: "off", actualHotkey: null, error: "" };
      this.broadcastSnapshot();
      return { ok: true };
    }
    if (enabledChanged || hotkeyChanged || (!this.helper && this.status.state !== "starting")) {
      void this.startHelper();
      return { ok: true };
    }
    this.broadcastSnapshot();
    return { ok: true };
  }

  private stopHelper(): void {
    this.helperGeneration += 1;
    const child = this.helper;
    this.helper = null;
    this.helperReady = null;
    if (child && !child.killed) {
      try {
        child.kill();
      } catch {
        /* 已经走了 */
      }
    }
  }

  private setHelperError(message: string): void {
    this.status = { state: "error", actualHotkey: null, error: message };
    this.broadcastSnapshot();
    this.host.log(`scratch-shot: ${message}`);
  }

  private helperScriptFile(): string {
    const file = path.join(path.dirname(this.host.configFile), "scratch-shot-helper.ps1");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `\ufeff${SCRATCH_SHOT_HELPER_SCRIPT}`, "utf8");
    return file;
  }

  private spawnHelperProcess(mode: "resident" | "capture", rect?: string): ChildProcess {
    const extra = mode === "capture" ? ["-CaptureNow"] : rect ? ["-Rect", rect] : [];
    const env = helperEnv(this.config, this.host.port(), this.token);
    const override = helperOverride();
    if (override) {
      return spawn(process.execPath, [override, ...extra], {
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    }
    const script = this.helperScriptFile();
    return spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-STA", "-File", script, ...extra],
      { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
  }

  private handleHelperLine(gen: number, line: string, settleReady: (ok: boolean, error?: string) => void): void {
    if (gen !== this.helperGeneration || !line.startsWith(HELPER_STATUS_PREFIX)) return;
    let raw: unknown;
    try {
      raw = JSON.parse(line.slice(HELPER_STATUS_PREFIX.length));
    } catch {
      return;
    }
    if (!raw || typeof raw !== "object") return;
    const rec = raw as Record<string, unknown>;
    if (rec.ready === true) {
      const reported = typeof rec.hotkey === "string" && rec.hotkey ? rec.hotkey : this.config.hotkey;
      this.status = { state: "running", actualHotkey: reported, error: "" };
      this.broadcastSnapshot();
      settleReady(true);
      return;
    }
    const error = typeof rec.error === "string" && rec.error ? rec.error : "截屏助手启动失败";
    this.setHelperError(error);
    settleReady(false, error);
  }

  private startHelper(): Promise<void> {
    if (!this.platformSupported()) return Promise.resolve();
    this.stopHelper();
    const gen = ++this.helperGeneration;
    this.status = { state: "starting", actualHotkey: null, error: "" };
    this.broadcastSnapshot();
    let child: ChildProcess;
    try {
      child = this.spawnHelperProcess("resident");
    } catch (err) {
      this.setHelperError(`截屏助手启动失败：${reason(err)}`);
      return Promise.resolve();
    }
    this.helper = child;
    let outBuf = "";
    let errBuf = "";
    let settled = false;
    let resolveReady!: () => void;
    let rejectReady!: (err: Error) => void;
    const ready = new Promise<void>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    const settleReady = (ok: boolean, error?: string): void => {
      if (settled) return;
      settled = true;
      if (ok) resolveReady();
      else rejectReady(new Error(error ?? "截屏助手启动失败"));
    };
    ready.catch(() => {
      /* 没人 await 的那几次（自动拉起）不要变成未处理 rejection */
    });
    this.helperReady = ready;
    child.stdout?.on("data", (chunk: Buffer) => {
      if (gen !== this.helperGeneration) return;
      outBuf += chunk.toString();
      for (let at = outBuf.indexOf("\n"); at >= 0; at = outBuf.indexOf("\n")) {
        const line = outBuf.slice(0, at).trim();
        outBuf = outBuf.slice(at + 1);
        this.handleHelperLine(gen, line, settleReady);
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (gen !== this.helperGeneration) return;
      errBuf = `${errBuf}${chunk.toString()}`.slice(-2000);
    });
    child.on("error", (err) => {
      if (gen !== this.helperGeneration) return;
      this.helper = null;
      this.setHelperError(`截屏助手启动失败：${reason(err)}`);
      settleReady(false, reason(err));
    });
    child.on("exit", (code) => {
      if (gen !== this.helperGeneration) return;
      if (this.helper === child) this.helper = null;
      const tail = errBuf.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
      if (this.status.state === "error") {
        settleReady(false, this.status.error);
        return;
      }
      const message = code === 0 ? "截屏助手已退出" : `截屏助手异常退出（代码 ${code}）${tail ? `：${tail}` : ""}`;
      this.setHelperError(message);
      settleReady(false, message);
    });
    return ready;
  }

  private spawnOneShot(): void {
    let child: ChildProcess;
    try {
      child = this.spawnHelperProcess("capture");
    } catch (err) {
      this.host.log(`scratch-shot: 试一下拉起助手失败：${reason(err)}`);
      return;
    }
    let errBuf = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      errBuf = `${errBuf}${chunk.toString()}`.slice(-1000);
    });
    child.on("error", (err) => this.host.log(`scratch-shot: 一次性助手出错：${reason(err)}`));
    child.on("exit", (code) => {
      if (code && code !== 0) {
        this.host.log(`scratch-shot: 一次性助手退出（代码 ${code}）${errBuf.trim() ? `：${errBuf.trim()}` : ""}`);
      }
    });
  }

  /** 点「试一下」：助手在跑就直接触发一次截屏；没跑（刚失败过）先重新拉起再接上。 */
  async testCapture(): Promise<void> {
    if (!this.platformSupported() || !this.config.enabled) return;
    try {
      if (this.status.state === "starting" && this.helperReady) await this.helperReady;
      else if (this.status.state !== "running" || !this.helper) await this.startHelper();
      if (this.status.state !== "running") return;
      this.spawnOneShot();
    } catch (err) {
      this.host.log(`scratch-shot: 试一下失败：${reason(err)}`);
    }
  }

  /** 清空随手问时顺带清掉还没发出的截图；广播新快照。 */
  clearPending(): void {
    if (!this.pending.length) return;
    this.pending = [];
    this.broadcastSnapshot();
  }

  /** 随手问恢复后把待发区里的截图按顺序补发出去。 */
  async flushPending(): Promise<void> {
    if (!this.pending.length) return;
    const items = this.pending.splice(0, this.pending.length);
    try {
      const session = await this.host.scratchSession();
      for (const item of items) {
        await session.prompt(item.text, item.images, `scratch-shot:${item.id}`, "followUp");
      }
    } catch (err) {
      this.host.log(`scratch-shot: 待发截图发送失败：${reason(err)}`);
    }
    this.broadcastSnapshot();
  }

  private openDeepLink(): void {
    const url = `http://127.0.0.1:${this.host.pagePort()}/?scratch=1`;
    const skip = process.env.PI_WEB_SCRATCH_SHOT_OPEN === "0";
    this.host.log(`scratch-shot: ${skip ? "跳过打开浏览器" : "打开浏览器"} ${url}`);
    if (!skip) this.host.openPage(url);
  }

  private async acceptCapture(image: ScratchShotImage): Promise<{ focus: boolean }> {
    const session = await this.host.scratchSession();
    const sid = session.state.id;
    const paused = session.state.paused === true || this.host.isPaused(sid);
    const focus = this.host.hasPage();
    if (!focus) this.openDeepLink();
    if (paused) {
      this.pending.push({ id: randomUUID(), text: this.config.prompt, images: [image] });
      this.broadcastSnapshot();
      this.host.broadcast({ type: "scratch.shot.ask", sessionId: sid, paused: true, queued: false });
      return { focus };
    }
    this.host.broadcast({
      type: "scratch.shot.ask",
      sessionId: sid,
      paused: false,
      queued: session.state.running === true,
    });
    await session.prompt(this.config.prompt, [image], `scratch-shot:${randomUUID()}`, "followUp");
    return { focus };
  }

  /** 处理助手的回环截屏上传（`/api/scratch-shot/capture`）。 */
  async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (isTunnelRequest(req.headers)) {
      replyJson(res, 403, { ok: false, reason: "tunnel", text: "截屏问只接受本机回环的请求（公网隧道进不来）。" });
      return;
    }
    if (!isLoopbackPeer(peerOf(req))) {
      replyJson(res, 403, { ok: false, reason: "non-loopback", text: "截屏问只接受本机回环的请求。" });
      return;
    }
    const given = String(req.headers["x-pwc-shot-token"] ?? "");
    if (!given || given !== this.token) {
      replyJson(res, 403, { ok: false, reason: "bad-token", text: "截屏凭据不对。" });
      return;
    }
    if (req.method !== "POST") {
      replyJson(res, 405, { ok: false, reason: "method" });
      return;
    }
    const body = await readJsonBody(req).catch((): CaptureBody => ({}));
    const image = body.image;
    if (!isCaptureImage(image)) {
      replyJson(res, 400, { ok: false, reason: "bad-image", text: "截图数据不可用。" });
      return;
    }
    try {
      const outcome = await this.acceptCapture(image);
      replyJson(res, 200, { ok: true, focus: outcome.focus });
    } catch (err) {
      this.host.log(`scratch-shot: 截图发进随手问失败：${reason(err)}`);
      replyJson(res, 500, { ok: false, reason: "send-failed", text: "截图没能发进随手问。" });
    }
  }

  /** 页面发来的 `scratch.shot.*` 帧；只认自己那三个，其余返回 false。 */
  async handleFrame(rawMsg: unknown, ctx: ScratchShotFrameCtx): Promise<boolean> {
    const msg: ScratchShotFrame = rawMsg && typeof rawMsg === "object" && !Array.isArray(rawMsg) ? rawMsg : {};
    const type = typeof msg.type === "string" ? msg.type : "";
    if (type === "scratch.shot.get") {
      ctx.send({ type: "scratch.shot", ...this.snapshot() });
      return true;
    }
    if (type === "scratch.shot.set") {
      if (!(await ctx.requireStepUp())) return true;
      const result = this.applyPatch(msg.patch);
      if (!result.ok) ctx.send({ type: "scratch.shot.error", field: result.field, code: result.code });
      return true;
    }
    if (type === "scratch.shot.test") {
      if (!(await ctx.requireStepUp())) return true;
      void this.testCapture();
      return true;
    }
    return false;
  }

  /** 桥停机 / 换代收尾：杀掉助手，别留孤儿。 */
  stop(): void {
    this.stopHelper();
  }
}
