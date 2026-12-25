/**
 * 截屏问（随手问的截屏链路，#1111）：桥侧的协调器。
 *
 * 管四件事：
 * 1. 状态目录里的配置（开关 / 首选热键 / 默认提示词）与待发区落盘 —— 持久化、校验、广播快照；
 * 2. 桌面助手的生命周期 —— 开关打开时拉起隐藏的 PowerShell 常驻进程、关掉即停（含一次性 `-CaptureNow`），
 *    重启前等旧进程退出避免热键未释放；父进程死亡时助手自己也退出；
 * 3. 回环截屏接收端 —— 只认开关开启时 + 回环 + 一次运行一份的 token；收到图后直接驱动当前随手问会话，
 *    忙时排队、暂停时进待发区（落盘、逐项补发、失败保留剩余）；
 * 4. 页面联动 —— 快照只广播给本机页面、公网连接禁止改设置/触发；没有本机页面在线时走 `?scratch=1` 深链，
 *    助手找不到浏览器窗口时通过 `/api/scratch-shot/focus-miss` 回调——只在没有本机页面连着时才开深链，
 *    有页面时推送帧已经把随手问打开了，再开只会多弹一个新 tab。
 *
 * 不碰 DOM、不碰系统 UI（那是助手脚本的事），也不改随手问的会话语义。
 */
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isTunnelRequest } from "./auth.ts";
import { isLoopbackPeer, peerOf } from "./loopback.ts";
import {
  DEFAULT_CONFIG,
  hotkeyCandidates,
  normalizeHotkey,
  normalizePrompt,
  normalizeShotPrompts,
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
import { ScratchPromptTemplates } from "./scratch-prompts.ts";
import { isScratchShotImage, readPendingFile, shotPipePath, writePendingFile } from "./scratch-shot-pending.ts";

export interface ScratchShotSession {
  readonly state: { id: string; paused?: boolean; running?: boolean; starting?: boolean };
  prompt(text: string, images?: ScratchShotImage[], clientId?: string, behavior?: "steer" | "followUp"): Promise<void>;
}

export interface ScratchShotHost {
  platform: NodeJS.Platform;
  configFile: string;
  /** 当前所有 WS 连接；`ScratchShot` 内部自己筛 `OPEN` 且非 `publicReq` 的本机页面。 */
  clients: () => readonly { readyState: number; send(data: string): void; publicReq?: boolean }[];
  log: (line: string) => void;
  /** 有没有本机页面连着（`OPEN` 且非 `publicReq`）；没有就走深链打开浏览器。 */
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
  /** 来自公网隧道的 WS：只允许 `get`（且脱敏），`set`/`test` 一律拒绝，即便刚 stepup 过。 */
  publicReq?: boolean;
}

interface CaptureBody {
  image?: unknown;
  /** 选词弹窗选好后助手一并带上来的提示词；缺省仍用配置的默认提示词。 */
  prompt?: unknown;
  /** `/prompts/add` 里助手新追加的提示词正文。 */
  text?: unknown;
}

export type PatchResult =
  | { ok: true }
  | { ok: false; field: "hotkey"; code: HotkeyFailure }
  | { ok: false; field: "prompt" | "prompts"; code: PromptFailure };

const MAX_CAPTURE_BODY = 16 * 1024 * 1024;
const HELPER_STATUS_PREFIX = "PWC_SHOT_STATUS ";
const HELPER_EVENT_PREFIX = "PWC_SHOT_EVENT ";
const HELPER_START_TIMEOUT_MS = 15_000;
const HELPER_STOP_TIMEOUT_MS = 2_500;
const PIPE_TRIGGER_TIMEOUT_MS = 1_200;
const PUBLIC_FORBIDDEN_TEXT = "截屏问只对本机开放：公网连接不能修改设置或触发截屏。";
const DISABLED_TEXT = "截屏问当前已关闭，忽略本次截图。";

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

function readJsonBody(req: IncomingMessage): Promise<{ body: CaptureBody; tooLarge: boolean }> {
  return new Promise((resolve, reject) => {
    let size = 0;
    let overflow = false;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      if (overflow) return;
      size += chunk.length;
      if (size > MAX_CAPTURE_BODY) {
        overflow = true;
        chunks.length = 0;
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (overflow) {
        resolve({ body: {}, tooLarge: true });
        return;
      }
      try {
        const parsed: unknown = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
        const body: CaptureBody = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
        resolve({ body, tooLarge: false });
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
    req.on("error", reject);
  });
}

function replyJson(res: ServerResponse, status: number, payload: Record<string, unknown>): void {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

function tokenEquals(given: string, expected: string): boolean {
  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

function parseHelperEventLine(line: string): string | null {
  if (!line.startsWith(HELPER_EVENT_PREFIX)) return null;
  try {
    const raw: unknown = JSON.parse(line.slice(HELPER_EVENT_PREFIX.length));
    if (!raw || typeof raw !== "object") return null;
    const rec = raw as { type?: unknown; message?: unknown };
    if (rec.type !== "capture-error") return null;
    const msg = typeof rec.message === "string" ? rec.message.trim() : "";
    return msg ? msg.slice(0, 300) : "截屏或上传失败（助手未给出原因）";
  } catch {
    return null;
  }
}

function helperOverride(): string {
  return String(process.env.PI_WEB_SCRATCH_SHOT_HELPER ?? "").trim();
}

function helperEnv(config: ScratchShotConfig, port: number, token: string, pipe: string): NodeJS.ProcessEnv {
  const candidates = hotkeyCandidates(config.hotkey);
  return {
    ...process.env,
    PWC_SHOT_PORT: String(port),
    PWC_SHOT_TOKEN: token,
    PWC_SHOT_HOTKEY: config.hotkey,
    PWC_SHOT_FALLBACKS: JSON.stringify(candidates.slice(1)),
    PWC_SHOT_PARENT: String(process.pid),
    PWC_SHOT_PIPE: pipe,
    PWC_SHOT_FOCUS_TITLE: String(process.env.PI_WEB_WINDOW_TITLE ?? "").trim(),
  };
}

export function applyConfigPatch(
  current: ScratchShotConfig,
  patch: unknown,
): { ok: true; config: ScratchShotConfig } | Exclude<PatchResult, { ok: true }> {
  const next: ScratchShotConfig = { ...current, prompts: [...current.prompts] };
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
    if (typeof rec.pickPrompt === "boolean") next.pickPrompt = rec.pickPrompt;
    if ("prompts" in rec) {
      const res = normalizeShotPrompts(rec.prompts);
      if (!res.ok) return { ok: false, field: "prompts", code: res.code };
      next.prompts = res.prompts;
    }
  }
  return { ok: true, config: next };
}

export class ScratchShot {
  private config: ScratchShotConfig = { ...DEFAULT_CONFIG };
  private status: ScratchShotStatus = { state: "off", actualHotkey: null, error: "" };
  private pending: ScratchShotPendingView[] = [];
  private helper: ChildProcess | null = null;
  private helperReady: Promise<void> | null = null;
  private settleHelperReady: ((ok: boolean, error?: string) => void) | null = null;
  private helperGeneration = 0;
  private lifecycle = 0;
  private started = false;
  private flushing = false;
  private testInFlight: Promise<void> | null = null;
  private readonly promptTemplates: ScratchPromptTemplates;
  private readonly oneShotChildren = new Set<ChildProcess>();
  /** 每次桥运行生成一次：只有带着它的回环请求才能把图塞进来（可用 `PI_WEB_SCRATCH_SHOT_TOKEN` 指定供探针直连）。 */
  private readonly token =
    String(process.env.PI_WEB_SCRATCH_SHOT_TOKEN ?? "").trim() || randomBytes(16).toString("hex");

  private readonly host: ScratchShotHost;

  constructor(host: ScratchShotHost) {
    this.host = host;
    this.promptTemplates = new ScratchPromptTemplates({
      file: path.join(path.dirname(host.configFile), "scratch-prompts.json"),
      log: host.log,
      broadcastLocal: (payload) => this.sendToLocal(payload),
    });
  }

  platformSupported(): boolean {
    const override = String(process.env.PI_WEB_SCRATCH_SHOT_PLATFORM ?? "")
      .trim()
      .toLowerCase();
    if (override) return override === "win32";
    return this.host.platform === "win32";
  }

  snapshot(redactForPublic = false): ScratchShotSnapshot {
    return {
      config: { ...this.config },
      platformSupported: this.platformSupported(),
      status: { ...this.status },
      pending: redactForPublic
        ? []
        : this.pending.map((item) => ({ ...item, images: item.images.map((img) => ({ ...img })) })),
    };
  }

  private pendingFile(): string {
    return path.join(path.dirname(this.host.configFile), "scratch-shot-pending.json");
  }

  private isLocalOpen(client: { readyState: number; publicReq?: boolean }): boolean {
    return client.readyState === 1 && !client.publicReq;
  }

  private hasLocalPage(): boolean {
    return this.host.clients().some((c) => this.isLocalOpen(c));
  }

  private sendToLocal(payload: Record<string, unknown>): void {
    const data = JSON.stringify(payload);
    for (const client of this.host.clients()) if (this.isLocalOpen(client)) client.send(data);
  }

  private broadcastSnapshot(): void {
    this.sendToLocal({ type: "scratch.shot", ...this.snapshot() });
  }

  private persist(): void {
    writeConfigFile(this.host.configFile, this.config, this.host.log);
  }

  private persistPending(): void {
    writePendingFile(this.pendingFile(), this.pending, this.host.log);
  }

  /** 桥监听就绪后调一次：读配置与待发区；开着就自动拉起助手。 */
  init(): void {
    if (this.started) return;
    this.started = true;
    const raw = readRawJson(this.host.configFile);
    this.config = parseScratchShotConfig(raw);
    this.pending = readPendingFile(this.pendingFile());
    if (raw !== null && JSON.stringify(raw) !== JSON.stringify(this.config)) {
      this.host.log("scratch-shot: 配置里有不合规字段，已按默认值兜底");
    }
    if (!this.platformSupported()) {
      this.status = { state: "off", actualHotkey: null, error: "" };
      return;
    }
    // 启动时就把带 BOM 的 .ps1 备好：真机探针直接拿桥写的这份跑 -Rect，保证与线上跑的是同一文件。
    this.helperScriptFile();
    if (this.config.enabled) void this.startHelper();
  }

  /** 页面改配置：校验 → 落盘 → 视情况重启 / 启停助手 → 广播快照。 */
  applyPatch(patch: unknown): PatchResult {
    const parsed = applyConfigPatch(this.config, patch);
    if (!parsed.ok) return parsed;
    const next = parsed.config;
    const prev = this.config;
    this.config = next;
    this.persist();
    if (!this.platformSupported()) {
      this.status = { state: "off", actualHotkey: null, error: "" };
      void this.stopHelperAsync();
      this.broadcastSnapshot();
      return { ok: true };
    }
    if (!next.enabled) {
      this.status = { state: "off", actualHotkey: null, error: "" };
      void this.stopHelperAsync();
      this.broadcastSnapshot();
      return { ok: true };
    }
    if (prev.enabled !== next.enabled || prev.hotkey !== next.hotkey || !this.helper) {
      void this.startHelper(true);
      return { ok: true };
    }
    this.broadcastSnapshot();
    return { ok: true };
  }

  private killOneShotChildren(): void {
    for (const child of this.oneShotChildren) {
      try {
        child.kill();
      } catch {
        /* 已经退出 */
      }
    }
  }

  private stopChildProcess(child: ChildProcess | null): Promise<void> {
    if (!child) return Promise.resolve();
    if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, HELPER_STOP_TIMEOUT_MS);
      child.once("exit", finish);
      try {
        child.kill();
      } catch {
        finish();
      }
    });
  }

  /** 停掉常驻助手与所有一次性 `-CaptureNow` 进程；返回的 Promise 在常驻助手退出后兑现。 */
  private stopHelperAsync(): Promise<void> {
    this.lifecycle += 1;
    this.helperGeneration += 1;
    const child = this.helper;
    this.helper = null;
    this.helperReady = null;
    const settle = this.settleHelperReady;
    this.settleHelperReady = null;
    settle?.(false, "截屏助手已停止");
    this.killOneShotChildren();
    return this.stopChildProcess(child);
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
    const pipe = shotPipePath(this.token);
    const env = helperEnv(this.config, this.host.port(), this.token, pipe);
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

  private reportCaptureError(message: string): void {
    const text = message.trim() || "未知原因";
    this.host.log(`scratch-shot: 截屏失败：${text}`);
    this.sendToLocal({ type: "scratch.shot.error", field: "capture", code: text });
  }

  private handleHelperLine(gen: number, line: string, settleReady: (ok: boolean, error?: string) => void): void {
    if (gen !== this.helperGeneration) return;
    const eventMessage = parseHelperEventLine(line);
    if (eventMessage !== null) {
      this.reportCaptureError(eventMessage);
      return;
    }
    if (!line.startsWith(HELPER_STATUS_PREFIX)) return;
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

  private attachHelperStreams(
    gen: number,
    child: ChildProcess,
    settleReady: (ok: boolean, error?: string) => void,
  ): void {
    let outBuf = "";
    let errBuf = "";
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
      if (this.helper === child) this.helper = null;
      this.setHelperError(`截屏助手启动失败：${reason(err)}`);
      settleReady(false, reason(err));
    });
    child.on("exit", (code) => {
      if (gen !== this.helperGeneration) return;
      if (this.helper === child) this.helper = null;
      if (this.status.state === "error") {
        settleReady(false, this.status.error);
        return;
      }
      const tail = errBuf.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
      const message = code === 0 ? "截屏助手已退出" : `截屏助手异常退出（代码 ${code}）${tail ? `：${tail}` : ""}`;
      this.setHelperError(message);
      settleReady(false, message);
    });
  }

  private makeResidentProcess(): Promise<void> {
    const gen = ++this.helperGeneration;
    this.status = { state: "starting", actualHotkey: null, error: "" };
    this.broadcastSnapshot();
    let child: ChildProcess;
    try {
      child = this.spawnHelperProcess("resident");
    } catch (err) {
      this.setHelperError(`截屏助手启动失败：${reason(err)}`);
      return Promise.reject(new Error(reason(err)));
    }
    this.helper = child;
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
      clearTimeout(timer);
      if (this.settleHelperReady === settleReady) this.settleHelperReady = null;
      if (ok) resolveReady();
      else rejectReady(new Error(error ?? "截屏助手启动失败"));
    };
    this.settleHelperReady = settleReady;
    const timer = setTimeout(() => {
      if (settled) return;
      this.setHelperError("截屏助手启动超时（15 秒未就绪），已停止");
      void this.stopHelperAsync();
      settleReady(false, "截屏助手启动超时");
    }, HELPER_START_TIMEOUT_MS);
    ready.catch(() => {
      /* 自动拉起时没人 await，不要变成未处理 rejection */
    });
    this.helperReady = ready;
    this.attachHelperStreams(gen, child, settleReady);
    return ready;
  }

  private startHelper(force = false): Promise<void> {
    if (!this.platformSupported() || !this.config.enabled) return Promise.resolve();
    if (!force && this.helper) {
      if (this.status.state === "running") return Promise.resolve();
      if (this.status.state === "starting" && this.helperReady) return this.helperReady;
    }
    const stopping = this.stopHelperAsync();
    const life = this.lifecycle;
    // 吞掉拒绝并只记日志：状态已经由 setHelperError 广播，不能让 `void this.startHelper()` 变成未处理拒绝把桥弄崩。
    return stopping
      .then(async () => {
        // 等待旧进程退出期间如果又被关开关或发起了另一次重启，本次请求作废，避免起孤儿进程抢热键。
        if (life !== this.lifecycle || !this.config.enabled) return;
        await this.makeResidentProcess();
      })
      .catch((err: unknown) => {
        this.host.log(`scratch-shot: 拉起截屏助手失败：${reason(err)}`);
      });
  }

  private triggerViaPipe(): Promise<boolean> {
    return new Promise((resolve) => {
      const pipePath = shotPipePath(this.token);
      const socket = net.createConnection(pipePath);
      let settled = false;
      const finish = (ok: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (ok) socket.unref();
        else socket.destroy();
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), PIPE_TRIGGER_TIMEOUT_MS);
      socket.once("connect", () => {
        socket.end("capture\n", (err?: Error | null) => finish(!err));
      });
      socket.once("error", () => finish(false));
    });
  }

  private spawnOneShot(): void {
    if (!this.config.enabled || !this.platformSupported()) return;
    if (this.oneShotChildren.size > 0) {
      this.host.log("scratch-shot: 上一次框选还在进行，忽略重复的试一下");
      return;
    }
    let child: ChildProcess;
    try {
      child = this.spawnHelperProcess("capture");
    } catch (err) {
      this.host.log(`scratch-shot: 试一下拉起助手失败：${reason(err)}`);
      return;
    }
    this.oneShotChildren.add(child);
    let errBuf = "";
    let outBuf = "";
    let eventReported = false;
    child.stdout?.on("data", (chunk: Buffer) => {
      outBuf += chunk.toString();
      for (let at = outBuf.indexOf("\n"); at >= 0; at = outBuf.indexOf("\n")) {
        const line = outBuf.slice(0, at).trim();
        outBuf = outBuf.slice(at + 1);
        const msg = parseHelperEventLine(line);
        if (msg !== null && !eventReported) {
          eventReported = true;
          this.reportCaptureError(msg);
        }
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      errBuf = `${errBuf}${chunk.toString()}`.slice(-1000);
    });
    child.on("error", (err) => {
      this.oneShotChildren.delete(child);
      this.reportCaptureError(`截屏助手出错：${reason(err)}`);
    });
    child.on("exit", (code) => {
      this.oneShotChildren.delete(child);
      if (code && code !== 0) {
        if (!eventReported) {
          const tail = errBuf.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
          this.reportCaptureError(`截屏失败（退出码 ${code}）${tail ? `：${tail}` : ""}`);
        }
      }
    });
  }

  /**
   * 点「试一下」：优先通过命名管道让**已在跑的常驻助手**弹框选（单实例、自带 capturing 防重入、关开关即停）；
   * 常驻助手不支持管道（例如旧脚本或测试替身）时回退一次性 `-CaptureNow`（同样纳入进程跟踪，关开关必杀）。
   */
  async testCapture(): Promise<void> {
    if (!this.platformSupported() || !this.config.enabled) return;
    if (this.testInFlight) return this.testInFlight;
    this.testInFlight = this.runTestCapture().finally(() => {
      this.testInFlight = null;
    });
    return this.testInFlight;
  }

  private async runTestCapture(): Promise<void> {
    try {
      if (this.status.state === "starting" && this.helperReady) await this.helperReady;
      else if (this.status.state !== "running" || !this.helper) await this.startHelper(true);
      if (this.status.state !== "running" || !this.config.enabled) return;
      if (await this.triggerViaPipe()) {
        if (this.config.enabled) this.host.log("scratch-shot: 已通过常驻助手触发截屏");
        return;
      }
      if (!this.config.enabled) return;
      this.spawnOneShot();
    } catch (err) {
      this.reportCaptureError(`试一下失败：${reason(err)}`);
    }
  }

  /** 清空随手问时顺带清掉还没发出的截图；广播新快照并同步落盘。 */
  clearPending(): void {
    if (!this.pending.length) return;
    this.pending = [];
    this.persistPending();
    this.broadcastSnapshot();
  }

  /** 随手问恢复后把待发区里的截图按顺序补发：逐条成功后移除，任一失败即停、保留剩余项。 */
  async flushPending(): Promise<void> {
    if (!this.pending.length || this.flushing) return;
    this.flushing = true;
    try {
      const session = await this.host.scratchSession();
      if (session.state.paused || this.host.isPaused(session.state.id)) return;
      while (this.pending.length > 0) {
        if (session.state.paused || this.host.isPaused(session.state.id)) break;
        const item = this.pending[0];
        try {
          await session.prompt(item.text, item.images, `scratch-shot:${item.id}`, "followUp");
        } catch (err) {
          this.host.log(`scratch-shot: 待发截图发送失败，已保留剩余 ${this.pending.length} 条：${reason(err)}`);
          break;
        }
        this.pending = this.pending.filter((entry) => entry.id !== item.id);
        this.persistPending();
        this.broadcastSnapshot();
      }
    } catch (err) {
      this.host.log(`scratch-shot: 获取随手问会话失败，待发截图保留：${reason(err)}`);
    } finally {
      this.flushing = false;
      this.broadcastSnapshot();
    }
  }

  private openDeepLink(): void {
    const url = `http://127.0.0.1:${this.host.pagePort()}/?scratch=1`;
    const skip = process.env.PI_WEB_SCRATCH_SHOT_OPEN === "0";
    this.host.log(`scratch-shot: ${skip ? "跳过打开浏览器" : "打开浏览器"} ${url}`);
    if (!skip) this.host.openPage(url);
  }

  /** 桌面选词窗里「新追加」：把新提示词存进附加列表（不占默认词位置）并立即广播给本机页面。 */
  private appendPromptFromHelper(raw: unknown): { ok: boolean; status: number } {
    const checked = normalizePrompt(raw);
    if (!checked.ok) return { ok: false, status: 400 };
    const lower = checked.prompt.toLowerCase();
    const exists =
      this.config.prompts.some((p) => p.toLowerCase() === lower) || this.config.prompt.toLowerCase() === lower;
    if (!exists) {
      const next = [...this.config.prompts, checked.prompt];
      const checkedAll = normalizeShotPrompts(next);
      if (!checkedAll.ok) return { ok: false, status: 400 };
      this.config = { ...this.config, prompts: checkedAll.prompts };
      this.persist();
      this.broadcastSnapshot();
    }
    return { ok: true, status: 200 };
  }

  private async acceptCapture(image: ScratchShotImage, prompt?: string): Promise<{ focus: boolean }> {
    if (!this.config.enabled || !this.platformSupported()) return { focus: false };
    const text = prompt ?? this.config.prompt;
    const session = await this.host.scratchSession();
    if (!this.config.enabled) return { focus: false };
    const sid = session.state.id;
    const paused = session.state.paused === true || this.host.isPaused(sid);
    const focus = this.hasLocalPage();
    if (!focus) this.openDeepLink();
    if (paused) {
      this.pending.push({ id: randomUUID(), text, images: [image] });
      this.persistPending();
      this.broadcastSnapshot();
      this.sendToLocal({ type: "scratch.shot.ask", sessionId: sid, paused: true, queued: false });
      return { focus };
    }
    this.sendToLocal({
      type: "scratch.shot.ask",
      sessionId: sid,
      paused: false,
      queued: session.state.running === true,
    });
    await session.prompt(text, [image], `scratch-shot:${randomUUID()}`, "followUp");
    return { focus };
  }

  private httpAllowed(req: IncomingMessage): { ok: true } | { ok: false; status: number; reason: string } {
    if (isTunnelRequest(req.headers)) return { ok: false, status: 403, reason: "tunnel" };
    if (!isLoopbackPeer(peerOf(req))) return { ok: false, status: 403, reason: "non-loopback" };
    if (!tokenEquals(String(req.headers["x-pwc-shot-token"] ?? ""), this.token)) {
      return { ok: false, status: 403, reason: "bad-token" };
    }
    if (!this.platformSupported() || !this.config.enabled) return { ok: false, status: 409, reason: "disabled" };
    return { ok: true };
  }

  /** 处理助手的回环请求（`POST /api/scratch-shot/capture` 与 `/api/scratch-shot/focus-miss`）。 */
  async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const gate = this.httpAllowed(req);
    if (!gate.ok) {
      replyJson(res, gate.status, {
        ok: false,
        reason: gate.reason,
        text: gate.reason === "disabled" ? DISABLED_TEXT : "截屏请求被拒绝。",
      });
      return;
    }
    const pathOnly = (req.url ?? "").split("?")[0];
    // 桌面选词命令面板在弹窗前拉一次最新开关与提示词列表：改配置不重启常驻助手即生效。
    if (pathOnly.endsWith("/prompts") && req.method === "GET") {
      replyJson(res, 200, {
        ok: true,
        pickPrompt: this.config.pickPrompt,
        prompts: [
          this.config.prompt,
          ...this.config.prompts.filter((p) => p.toLowerCase() !== this.config.prompt.toLowerCase()),
        ],
      });
      return;
    }
    if (req.method !== "POST") {
      replyJson(res, 405, { ok: false, reason: "method" });
      return;
    }
    if (pathOnly.endsWith("/focus-miss")) {
      // 有本机页面连着时推送帧已经把它那边的随手问打开了；助手只是没认出浏览器窗口（例如 Edge 标题带
      // profile 名），这时再开 ?scratch=1 深链只会多弹一个新 tab。只在确实没有页面时才兜底开页面。
      if (!this.hasLocalPage()) this.openDeepLink();
      replyJson(res, 200, { ok: true });
      return;
    }
    if (pathOnly.endsWith("/prompts/add")) {
      await this.handleAddPromptHttp(req, res);
      return;
    }
    await this.handleCaptureHttp(req, res);
  }

  private async handleAddPromptHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const parsed = await readJsonBody(req).catch((): { body: CaptureBody; tooLarge: boolean } => ({
      body: {},
      tooLarge: false,
    }));
    if (parsed.tooLarge) {
      replyJson(res, 413, { ok: false, reason: "too-large" });
      return;
    }
    const result = this.appendPromptFromHelper(parsed.body.text);
    replyJson(res, result.status, { ok: result.ok });
  }

  private async handleCaptureHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const parsed = await readJsonBody(req).catch((): { body: CaptureBody; tooLarge: boolean } => ({
      body: {},
      tooLarge: false,
    }));
    if (parsed.tooLarge) {
      replyJson(res, 413, { ok: false, reason: "too-large", text: "截图体积过大。" });
      return;
    }
    const image = parsed.body.image;
    if (!isScratchShotImage(image)) {
      replyJson(res, 400, { ok: false, reason: "bad-image", text: "截图数据不可用。" });
      return;
    }
    let promptOverride: string | undefined;
    if (parsed.body.prompt !== undefined) {
      const checked = normalizePrompt(parsed.body.prompt);
      if (!checked.ok) {
        replyJson(res, 400, { ok: false, reason: "bad-prompt", text: "截图提示词无效。" });
        return;
      }
      promptOverride = checked.prompt;
    }
    try {
      const outcome = await this.acceptCapture(image, promptOverride);
      replyJson(res, 200, { ok: true, focus: outcome.focus });
    } catch (err) {
      this.host.log(`scratch-shot: 截图发进随手问失败：${reason(err)}`);
      replyJson(res, 500, { ok: false, reason: "send-failed", text: "截图没能发进随手问。" });
    }
  }

  /** 页面发来的 `scratch.shot.*` 帧；只认自己那三个，其余返回 false。 */
  async handleFrame(rawMsg: unknown, ctx: ScratchShotFrameCtx): Promise<boolean> {
    if (await this.promptTemplates.handleFrame(rawMsg, ctx)) return true;
    const msg: ScratchShotFrame = rawMsg && typeof rawMsg === "object" && !Array.isArray(rawMsg) ? rawMsg : {};
    const type = typeof msg.type === "string" ? msg.type : "";
    if (type === "scratch.shot.get") {
      ctx.send({ type: "scratch.shot", ...this.snapshot(ctx.publicReq === true) });
      return true;
    }
    if (type === "scratch.shot.set") {
      if (ctx.publicReq) {
        ctx.send({ type: "notice", text: PUBLIC_FORBIDDEN_TEXT, level: "warn" });
        // 补一份真实快照，让本端若做了乐观显示也能被纠正。
        ctx.send({ type: "scratch.shot", ...this.snapshot(false) });
        return true;
      }
      if (!(await ctx.requireStepUp())) return true;
      const result = this.applyPatch(msg.patch);
      if (!result.ok) {
        ctx.send({ type: "scratch.shot.error", field: result.field, code: result.code });
        this.broadcastSnapshot();
      }
      return true;
    }
    if (type === "scratch.shot.test") {
      if (ctx.publicReq) {
        ctx.send({ type: "notice", text: PUBLIC_FORBIDDEN_TEXT, level: "warn" });
        return true;
      }
      if (!(await ctx.requireStepUp())) return true;
      void this.testCapture();
      return true;
    }
    return false;
  }

  /** 桥停机 / 换代收尾：杀掉常驻与一次性助手，别留孤儿；调用方应 await 再退出进程。 */
  stop(): Promise<void> {
    return this.stopHelperAsync();
  }
}
