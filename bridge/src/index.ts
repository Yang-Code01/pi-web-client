import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile, execFileSync, spawn } from "node:child_process";
import { Readable } from "node:stream";
import { WebSocketServer, WebSocket } from "ws";
import {
  authorized,
  clearedCookie,
  clientIp,
  currentPassphrase,
  ensurePassphrase,
  generatePassphrase,
  isTunnelRequest,
  issueSessionToken,
  loginAllowed,
  setPassphrase,
  resetLoginAttempts,
  sessionCookie,
  verifyPassphrase,
} from "./auth.ts";
import { stateDir } from "./paths.ts";
import { noticesText } from "./notices.ts";
import { describeContextError } from "./context-policy.ts";
import { pageBefore } from "./history.ts";
import type { StateFailure } from "./statefile.ts";
import { writeLifecycle } from "./lifecycle.ts";
import { Terminals, openConsole, openWithApp, revealInFileManager } from "./terminal.ts";
import { RemoteTerminals, type TerminalsLike } from "./term-remote.ts";
import { handleTermApi, type TermAction } from "./term-api.ts";
import { BrainLink, setBrainLink } from "./brainlink.ts";
import {
  SessionManager,
  contextLogDir,
  sessionLifecycle,
  isPermissionMode,
  type AskAnswer,
  type AskQuestion,
  type RuntimeStats,
} from "./sessions.ts";
import { FRAMES_CAP, type ClientFrameType } from "./frames.ts";
import { collectContextInsight } from "./context-insight.ts";
import { resolveChildSessionFile } from "./bgruns.ts";
import { entriesToItems } from "./items.ts";
import type { Item } from "./items.ts";
import { loadEntries, type SessionEntry } from "./sessionfile.ts";
import { copilotFromEntries } from "./copilot-credits.ts";
import { planReplayFromEntries, type PlanSnapshot } from "./execplan.ts";
import { defaultPermission } from "./permissiondefault.ts";
import { bumpSkillUsage } from "./skills.ts";
import { deleteWorkflow, listWorkflows, saveWorkflow, workflowDir } from "./workflows.ts";
import {
  describeStoreSkills,
  installSkill,
  installedSkills,
  previewSource,
  removeSkill,
  searchSkillStore,
} from "./skillstore.ts";
import { Notifier } from "./notify.ts";
import { diskReminders, type Reminder, type ReminderSettings } from "./reminders.ts";
import { anyPresent, dropClient, reportPresence } from "./presence.ts";
import { Tunnel, findCloudflared, type TunnelState } from "./tunnel.ts";
import { resolvePi, readVersion } from "./pi.ts";
import {
  APP_NAME,
  VERSION,
  ensureStateDirs,
  readJson,
  resetScratchDir,
  stateDirIsDefault,
  statePath,
  sessionsRootInfo,
} from "./paths.ts";
import { BUILD_ID, WEB_BUILD_ID } from "./build-id.ts";
import { removePidFile, writePidFile } from "./pidfile.ts";
import { clipboardFiles, listDirPage, listDirs, makeDir, makeFile, statFiles, statPath } from "./dirs.ts";
import { MAX_UPLOAD_BYTES, pruneUploads, removeUpload, saveUpload } from "./uploads.ts";
import { gitFetch, gitHistory, GitHistoryError, gitInfo, probeChildren } from "./git.ts";
import {
  executeGitOp,
  gitCommitDetail,
  gitCommitFile,
  gitDiff,
  gitRefs,
  gitState,
  type GitOpParams,
} from "./gitops.ts";
import { cachedPrHeads, listPullRequests, pullRequestInfo, remotePrHeads } from "./gitpr.ts";
import {
  cancelReview,
  cleanRuns,
  effectiveReviewDir,
  gitBranchOf,
  gitRoot,
  gitShaOf,
  installOcr,
  isHeadName,
  isMark,
  localTips,
  markFinding,
  ocrStatus,
  readReviewPin,
  readReviewState,
  remoteTipTargets,
  remoteTips,
  resumeReviewJobs,
  reviewProgresses,
  reviewRunningCount,
  setReviewNotify,
  stopAllReviews,
  takeSweptCount,
  MAX_RUNS_PER_SESSION,
  setPick,
  setReviewPin,
  startReview,
  sweepStaleRuns,
  tipTargets,
  type ReviewLang,
  type ReviewMode,
} from "./review.ts";
import { listFiles, rankFiles } from "./filesearch.ts";
import {
  AUTO_MARK,
  AutoRunner,
  checksGate,
  mergeResult,
  normalizeConventions,
  redactGitError,
  type AutoHost,
  type AutoModel,
} from "./reviewauto.ts";
import { DEFAULT_REMOTE } from "./review-conv.ts";
import { writeGrant } from "./reviewgrant.ts";
import { localRepoName } from "./gitpr.ts";
import { FileIndex, autoScanOnBoot, normalizeSort } from "./fileindex.ts";
import { RotatingLog, LogStorm, logMaxBytes, logMaxLinesPerSecond } from "./logfile.ts";
import {
  changelog,
  installLockExt,
  lockExtStatus,
  readSettings,
  setTrust,
  trustInfo,
  uninstallLockExt,
  writeSettings,
} from "./pisettings.ts";
import { markWhatsnewSeen, selfChangelog, setWhatsnewPopup, takeWhatsnew, whatsnewStatus } from "./whatsnew.ts";
import { scanSubagents } from "./subagents.ts";
import { acpConfigPath, readAcpDelegate, writeAcpDelegate, writeThinkingFix } from "./acpdelegate.ts";
import { cleanLaunch } from "./launch.ts";
import { depsReport } from "./depsstatus.ts";
import { isWriteOp, runPiCli } from "./picli.ts";
import { reportBug, shareSession } from "./pishare.ts";
import {
  addShot,
  deleteNote,
  listNotes,
  importNote,
  purgeTrash,
  removeShot,
  saveNote,
  setNoteLife,
  setNoteStatus,
  describeShots,
  type NoteKind,
  type NoteLife,
  type NoteMode,
  type NoteStatus,
} from "./notes.ts";
import { decorateNotes, markAccepted, readAccepted, resolveNoteShots } from "./peer-notes.ts";
import {
  actOnFailure,
  emptyLedger,
  mergeFailures,
  readLedger,
  undoFailures,
  type CommitItem,
  type FailAction,
} from "./failures.ts";
import { allowRemind, reminderText, reviewPrompt } from "./lessons.ts";
import { deleteRule, markReviewed, readRules, setRule } from "./rules.ts";
import {
  mcpAddRequest,
  newer,
  searchMcp,
  searchPackages,
  setIndexListener,
  STORE_MAX,
  type McpInstallOption,
} from "./market.ts";
import {
  bumpMcp,
  inventory,
  mcpFilePath,
  mcpNameTaken,
  readUiPrefs,
  toggleExtension,
  toggleMcp,
  togglePackage,
  updateCount,
  writeUiPrefs,
} from "./extmgr.ts";
import { settingsScopeFor } from "./pkgs.ts";
import {
  marketDelete,
  marketInstall,
  marketList,
  marketPublish,
  marketSources,
  marketUninstall,
  type PublishInput,
} from "./market-lan.ts";
import { createWriteLock } from "./writelock.ts";
import {
  answer as answerLogin,
  cancel as cancelLogin,
  listProviders,
  login as startLogin,
  logout as logoutProvider,
} from "./pilogin.ts";
import { githubApiBase, handleGithub, sessionGhAccount, type GithubCtx } from "./github.ts";
import { autoPrFailure, readAutoPr, type AutoPrView } from "./autopr.ts";
import { ensureCheckout, mainCheckoutOf } from "./worktrees.ts";
import { cancelGhSetup, ghSetupCached, ghSetupStatus, installGh, loginGh } from "./gh-setup.ts";
import { handleJira, readAttachmentRoot } from "./jira.ts";
import { REMINDER_TAG, startReminderLoop } from "./attendance-reminder.ts";
import { handleMail, handleMailTool, type MailConfirmRequest } from "./mail.ts";
import { handleAttendance } from "./attendance.ts";
import { handleSysmanage } from "./sysmanage.ts";
import { handleHotdeploy } from "./hotdeploy.ts";
import { UpdatesLan } from "./updates-lan.ts";

/**
 * 热部署对话框上的「会话 N 个在跑」：只数有活进程、且这一轮没结束的（`liveRunning`）。
 * 旧算法数的是磁盘列表里标着 running 的条目 —— 壳模式下一个都数不到。轮询 900ms 一枪，缓存 5 秒。
 */
let sessCountCache = { at: 0, n: 0 };
function runningSessions(sessions: { liveRunning(): number }): number {
  if (Date.now() - sessCountCache.at > 5000) {
    sessCountCache = { at: Date.now(), n: sessions.liveRunning() };
  }
  return sessCountCache.n;
}
import { piLatest } from "./piupdate.ts";
import {
  isSkillPreviewPath,
  isTrustedPreviewPath,
  kindOf,
  openPreview,
  openSkillPreview,
  readAttachableImage,
  readTextFile,
  rememberEditable,
  resolvePreviewPath,
  savePreviewFile,
  serveRaw,
  writeTextFile,
} from "./preview.ts";
import {
  MAX_TRANSLATE_BYTES,
  TR_LANGS,
  applySync,
  cutSections,
  isTrLang,
  planSync,
  readDoc,
  readTrPrefs,
  runPiTranslate,
  splitSections,
  trDefaultModel,
  writeDoc,
  writeTrPrefs,
  type TrLang,
  type TrSection,
} from "./translate.ts";
import { TranslateJobs } from "./translatejob.ts";
import { diffArtifact, listArtifacts, recordSnapshot } from "./artifacts.ts";
import {
  fileGrant,
  findSheet,
  grantIsStale,
  readMeta as readSheetMeta,
  readWindow as readSheetWindow,
  readMedia as readSheetMedia,
  registerFileGrant,
} from "./sheet/index.ts";
import { saveBook as saveSheetBook, type EditOp } from "./sheet/write.ts";
import { saveStruct as saveSheetStruct, type StructOp } from "./sheet/struct.ts";
import { sheetPdfFile, sheetPdfKey, sheetPdfStatus } from "./sheet/pdf.ts";
import {
  countSlides,
  slidesAvailable,
  slidesPdfFile,
  slidesPdfKey,
  slidesPdfStatus,
  slidesProbe,
} from "./slides/index.ts";
import { PeerHost, PeerRequestError, peerEntry } from "./peer.ts";
import { openPage, shouldOpenPage } from "./openbrowser.ts";
import { injectWindowTitle, windowTitleFromEnv } from "./window-title.ts";

interface Config {
  port: number;
  host: string;
  tunnelAuto: boolean;
  /** 局域网 peer 的 HTTP 端口（#45）；`PI_PEER=0` 关掉整块功能。 */
  peerPort: number;
}

/** D186：公网写入窗口 1 天（原 D15 是 10 分钟）—— 手机上批准不该一轮对话就重输一次口令。 */
const STEP_UP_MS = 24 * 60 * 60 * 1000;
const MAX_BODY = 30 * 1024 * 1024;
/** #455 与 MAX_UPLOAD_BYTES 同一个数：readRaw 被挡和 saveUpload 自查，回的是同一句话。 */
const UPLOAD_TOO_LARGE = "文件太大了（上限 64 MB）";
/**
 * 自定义头像的**传输**上限：2 MB，只用来兜住 readRaw 的内存。
 * 真正的业务上限（512 KB）在 peer 的 MAX_AVATAR_BYTES，超了由 peer 回 413、文案从那边透传；
 * 桥这边再写一份 512 KB 只会多出一个和 peer 不同步的数字（评审 #2 / #6）。
 */
const MAX_AVATAR_UPLOAD = 2 * 1024 * 1024;

interface ChildWatch {
  sessionId: string;
  runId: string;
  timer: NodeJS.Timeout;
  file: string | null;
  size: number;
  mtime: number;
  items: Item[];
  plan: PlanSnapshot | null;
  stats: ChildSessionStats | null;
  state: string;
}

interface ChildSessionStats {
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number } | null;
  cost: number | null;
  /** Copilot 积分（真值）；会话里没有 copilot 记录时是 null。 */
  credits: number | null;
  /** 同一个会话里别的 provider 花的美元 —— 与 credits 分账，别混成一个数。 */
  otherCost: number | null;
  hasCopilot: boolean;
  contextTokens: null;
  contextWindow: null;
}

/** Child session files have no live RPC stats endpoint, so derive cumulative usage from saved assistant entries. */
function childSessionStats(entries: SessionEntry[]): ChildSessionStats {
  const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  let sawTokens = false;
  let cost = 0;
  let sawCost = false;
  for (const entry of entries) {
    if (entry.type !== "message" || entry.message?.role !== "assistant") continue;
    const usage = entry.message.usage;
    if (!usage || typeof usage !== "object") continue;
    for (const key of ["input", "output", "cacheRead", "cacheWrite"] as const) {
      const value = usage[key];
      if (typeof value !== "number" || !Number.isFinite(value)) continue;
      tokens[key] += value;
      sawTokens = true;
    }
    const total =
      typeof usage.totalTokens === "number" && Number.isFinite(usage.totalTokens)
        ? usage.totalTokens
        : tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
    if (typeof usage.totalTokens === "number" && Number.isFinite(usage.totalTokens)) sawTokens = true;
    tokens.total += total;
    const messageCost = usage.cost?.total;
    if (typeof messageCost === "number" && Number.isFinite(messageCost)) {
      cost += messageCost;
      sawCost = true;
    }
  }
  const copilot = copilotFromEntries(entries as any[]);
  return {
    tokens: sawTokens ? tokens : null,
    cost: sawCost ? cost : null,
    credits: copilot.hasCopilot ? copilot.credits : null,
    otherCost: copilot.hasCopilot ? copilot.otherCost : null,
    hasCopilot: copilot.hasCopilot,
    contextTokens: null,
    contextWindow: null,
  };
}

/**
 * 关隧道时给回包留的时间：先把响应写出去，再等这么久才杀 cloudflared。
 * 前半段是 `res.end` 的回调（数据已交给内核），剩下的留给 cloudflared 把回包转给 Cloudflare 边缘。
 */
const TUNNEL_STOP_GRACE_MS = 400;

function loadConfig(): Config {
  const cfg = readJson<Partial<Config>>(statePath("config.json"), {});
  return {
    port: Number(process.env.PI_WEB_PORT || cfg.port || 7864),
    host: process.env.PI_WEB_HOST || cfg.host || "127.0.0.1",
    tunnelAuto: process.env.PI_WEB_TUNNEL === "1" || Boolean(cfg.tunnelAuto),
    peerPort: Number(process.env.PI_PEER_PORT || 7865),
  };
}

const WEB_ROOT = (() => {
  const found: string[] = [];
  if (process.env.PI_WEB_ROOT) found.push(process.env.PI_WEB_ROOT);
  try {
    found.push(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "web", "dist"));
  } catch {
    /* import.meta.url unusable (exotic loader) — fall through to cwd */
  }
  found.push(path.resolve(process.cwd(), "web", "dist"));
  return found.find((p) => fs.existsSync(p)) ?? found[found.length - 1];
})();

const INDEX_HTML = path.join(WEB_ROOT, "index.html");
// D360：测试实例的窗口标题（`PI_WEB_WINDOW_TITLE`，由测试环境脚本设成「测试 <实例名>」）。正式实例没设。
const WINDOW_TITLE = windowTitleFromEnv();

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
};

function serveStatic(res: http.ServerResponse, rel: string): void {
  const clean = rel.split("?")[0];
  // 第二张页面：`/peer` 落到 peer.html，不能掉进 index.html 兜底（否则打开的是聊天界面）。
  const wanted = clean === "/peer" || clean === "/peer/" ? "/peer.html" : clean;
  const target = path.join(WEB_ROOT, path.normalize(wanted).replace(/^([/\\])+/, ""));
  const file =
    target.startsWith(WEB_ROOT) && fs.existsSync(target) && fs.statSync(target).isFile() ? target : INDEX_HTML;
  if (!fs.existsSync(file)) {
    res.writeHead(503, { "content-type": "text/plain; charset=utf-8" });
    res.end("web 前端还没构建：在 web/ 下跑 npm run build");
    return;
  }
  res.writeHead(200, {
    "content-type": MIME[path.extname(file)] ?? "application/octet-stream",
    // 页面入口不进缓存：bundle 带构建哈希，HTML 却会一直指向上一版的哈希。
    // peer.html 之前按「非 index.html」拿 3600 秒缓存 —— 改完页面，弹框里还是旧 JS。
    "cache-control": file.endsWith(".html") ? "no-store" : "public, max-age=3600",
  });
  // 换标题要改 HTML 正文，加不进去的时候仍然走流式（大文件、非入口页都这样）。
  if (WINDOW_TITLE && file === INDEX_HTML) {
    res.end(injectWindowTitle(fs.readFileSync(file, "utf8"), WINDOW_TITLE));
    return;
  }
  fs.createReadStream(file).pipe(res);
}

/**
 * D389：`/api/notify` 的凭据。一个本机 token 文件（首次用到时生成、600），脚本可以
 * `curl -H "X-Notify-Token: $(cat <state>/notify-token)"`。它只证明「你有本机文件系统权限」，
 * 所以回环之外一律不认（路由那边还挡了隧道）。
 */
function notifyToken(): string {
  const file = statePath("notify-token");
  try {
    const existing = fs.readFileSync(file, "utf8").trim();
    if (existing) return existing;
  } catch {
    /* 还没有：生成一份 */
  }
  const token = randomUUID().replace(/-/g, "");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, token, { mode: 0o600 });
  return token;
}

function readBody(req: http.IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {});
      } catch (err) {
        reject(err as Error);
      }
    });
    req.on("error", reject);
  });
}

/** 请求体超过上限（readRaw 的拒绝原因之一；另一种是传到一半断开）。 */
class BodyTooLargeError extends Error {}

/** 读原始字节（上传剪贴板图片）。和 readBody 的区别只有「不 JSON.parse」。 */
function readRaw(req: http.IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    let tooLarge = false;
    req.on("data", (c: Buffer) => {
      // 超限只拒一次，其余字节继续收下再丢掉：req.destroy() 会连 socket 一起销毁，
      // 调用方那句 413 就写不出去了（评审 #6）。
      if (tooLarge) return;
      size += c.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        reject(new BodyTooLargeError("body too large"));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
    req.on("close", () => {
      if (!req.complete) reject(new Error("request aborted"));
    });
  });
}

/**
 * readRaw 的请求体错误自己回响应：超限 413、传到一半断开 400。
 * 返回 null 表示已经回过响应，调用方直接 return。
 * 以前调用方统一 `.catch(() => null)` 再回 413「太大了」，断网 / 关页面也会被说成文件太大，
 * 用户会照着去改文件大小（评审 7-1）。
 */
async function readRawOr(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  limit: number,
  tooLarge: string,
): Promise<Buffer | null> {
  try {
    return await readRaw(req, limit);
  } catch (err) {
    // 客户端已经断开（传一半关页面 / 断网）时 res 也已经关了：再写响应没有意义，
    // 对已销毁的流写还会触发 ERR_STREAM_DESTROYED / 未处理的 error（评审 9-3）。
    if (res.destroyed || res.headersSent) return null;
    if (err instanceof BodyTooLargeError) json(res, 413, { error: tooLarge }, { connection: "close" });
    else json(res, 400, { error: "上传中断了，再试一次" });
    return null;
  }
}

/** 页面断开（关页面 / 取消请求）就 abort 上游，别让到 peer 的请求自己跑完。 */
function abortOnClose(res: http.ServerResponse): AbortSignal {
  const ctrl = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) ctrl.abort();
  });
  return ctrl.signal;
}

function json(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  extra: Record<string, string | string[]> = {},
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra });
  res.end(payload);
}

/**
 * D110：错误响应带**稳定错误码**。`error` 仍是中文兜底句（日志、curl、旧前端都还读它），
 * 前端拿 `code` + `params` 去查词典（`bridge.err.<code>`），查不到才显示 `error`。
 * 码一旦发出去就别改名：改名的代价是用户界面里出现一句中文兜底。
 */
function fail(
  res: http.ServerResponse,
  status: number,
  code: string,
  error: string,
  params?: Record<string, string | number>,
  extra: Record<string, unknown> = {},
): void {
  json(res, status, { ...extra, error, code, ...(params ? { params } : {}) });
}

/** 回环对端（`::1` / IPv4-mapped / `127.0.0.1`）。/api/ask、/api/preview/open 与 /api/peer 共用一份，
 *  将来放宽一处（比如局域网）不会再漏掉另一处。 */
function isLoopbackPeer(addr: string): boolean {
  // 有壳时，壳会按真实对端写 `x-pi-peer: loopback|remote`（转发之后 socket 地址永远是 127.0.0.1）。
  return addr === "loopback" || /^(::1|::ffff:127\.0\.0\.1|127\.0\.0\.1)$/.test(addr);
}

/** 对端身份：壳标过的头优先，没有头（直连模式 / 测试）才看 socket 地址。 */
function peerOf(req: http.IncomingMessage): string {
  // 只有「壳拉起来的脑」才看得见 x-pi-peer：壳建连前先剥掉客户端自带的这个头，
  // 再按真实 remoteAddress 重写。没有壳的时候信它，等于谁都能自称回环。
  const tagged = process.env.PI_HOST_LINK ? req.headers["x-pi-peer"] : undefined;
  if (typeof tagged === "string" && tagged) return tagged;
  return req.socket.remoteAddress ?? "";
}

/**
 * `preview.open` 的回执表（#224 复审）：桥把帧投出去之后要等页面说「接住了」才算打开。
 * 键是 reqId —— 一次请求可能投给多个页签，每份一个 reqId；页面在**自己那条 ws** 上回
 * `{type:"preview.open.done", reqId, ok, reason?, text?}`。
 */
/**
 * D245 「同步回原文」的待写内容：/sync 算好放在这里，/apply 只认这个 id 写盘。
 * 页面拿不到全文，也就没法把别的内容塞进写路径；10 分钟没用就丢（文件可能早被改了）。
 */
const pendingApply = new Map<
  string,
  {
    abs: string;
    lang: TrLang;
    mtime: number;
    size: number;
    text: string;
    enc: "utf8" | "gbk";
    bom: boolean;
    at: number;
  }
>();

function dropStaleApplies(): void {
  for (const [k, v] of pendingApply) if (Date.now() - v.at > 10 * 60_000) pendingApply.delete(k);
}

const pendingPageAck = new Map<string, { ws: WebSocket; settle: (ack: PageAck) => void }>();

/** 页面回执的通用形状：`preview.open.done` 与 `mail.confirm.done` 共用同一张 reqId 结算表。 */
interface PageAck {
  ok: boolean;
  reason?: string;
  text?: string;
}

type PreviewAck = PageAck;

/** 页面回执的等待上限：15 秒够一个慢标签页把弹窗画出来，也不至于让模型干等太久。 */
const PREVIEW_ACK_MS = (() => {
  const n = Number(process.env.PI_WEB_PREVIEW_ACK_MS ?? 15000);
  return Number.isFinite(n) && n > 0 ? n : 15000;
})();

/** 投一帧给一个页签，等它的回执；超时或那条 ws 关掉都算 `no-ack`（结算一次，别泄漏）。 */
function askPageAck(client: WebSocket, paint: (reqId: string) => void, timeoutMs: number): Promise<PageAck> {
  return new Promise((resolve) => {
    if (client.readyState !== WebSocket.OPEN) {
      resolve({ ok: false, reason: "no-ack" });
      return;
    }
    const reqId = randomUUID();
    const settle = (ack: PageAck) => {
      const entry = pendingPageAck.get(reqId);
      if (!entry) return;
      pendingPageAck.delete(reqId);
      clearTimeout(timer);
      resolve(ack);
    };
    const timer = setTimeout(() => settle({ ok: false, reason: "no-ack" }), timeoutMs);
    pendingPageAck.set(reqId, { ws: client, settle });
    paint(reqId);
  });
}

/** 预览的闸口：页面有 15 秒把面板画出来并回执。 */
function askPreviewAck(client: WebSocket, paint: (reqId: string) => void): Promise<PageAck> {
  return askPageAck(client, paint, PREVIEW_ACK_MS);
}

/** 邮件「发送前确认」的闸口要比预览宽松得多：用户得读收件人、主题、正文才敢点。 */
const MAIL_CONFIRM_MS = (() => {
  const n = Number(process.env.PI_WEB_MAIL_CONFIRM_MS ?? 300_000);
  return Number.isFinite(n) && n > 0 ? n : 300_000;
})();

/**
 * 问「正在看这个会话」的页面：「这封信发不发？」
 * 一个页面都没有就是 `no-page` —— 桥从不替用户点确认，也不把「没人看见」当成「发了」。
 */
async function askMailConfirm(sessionId: string, req: MailConfirmRequest, wss: WebSocketServer): Promise<PageAck> {
  const pages: WebSocket[] = [];
  for (const client of wss.clients) {
    if ((client as any).watching === sessionId && client.readyState === WebSocket.OPEN) pages.push(client);
  }
  if (!pages.length) return { ok: false, reason: "no-page" };
  return firstPreviewAck(
    pages.map((client) =>
      askPageAck(
        client,
        (reqId) => client.send(JSON.stringify({ type: "mail.confirm", sessionId, reqId, mail: req })),
        MAIL_CONFIRM_MS,
      ),
    ),
  );
}

/** 第一个「有结论」的回执说了算：`stale`（这张页签没在看）要跳过，否则它会盖掉真正接住的那页。 */
async function firstPreviewAck(acks: Promise<PreviewAck>[]): Promise<PreviewAck> {
  if (!acks.length) return { ok: false, reason: "no-ack" };
  let stale = 0;
  return new Promise((resolve) => {
    for (const ack of acks) {
      void ack.then((a) => {
        if (a.reason === "stale") {
          // 全都说「我没在看」= 没有任何页签接住，按没回执算。
          if (++stale === acks.length) resolve({ ok: false, reason: "no-ack" });
          return;
        }
        resolve(a);
      });
    }
  });
}

/**
 * 表格端点共同前置（D166/#106）：拿凭据 → stat → 判 mtime 未变。任一失败已经写好响应并返回 null；
 * 调用方 `if (!g) return;`。返回的 mtimeMs 是 stat 后的实际值（pdf 缓存键要用）。
 */
async function resolveSheetGrant(
  res: http.ServerResponse,
  token: string,
): Promise<{ abs: string; mtimeMs: number } | null> {
  const grant = fileGrant(token);
  if (!grant) {
    fail(res, 403, "sheet_grant", "预览凭据无效或已过期，请重新打开文件");
    return null;
  }
  try {
    const st = await fs.promises.stat(grant.abs);
    if (grantIsStale(grant, st.mtimeMs)) {
      fail(res, 400, "sheet_stale", "文件已改变，请重新打开");
      return null;
    }
    return { abs: grant.abs, mtimeMs: st.mtimeMs };
  } catch {
    fail(res, 404, "sheet_gone", "文件已不在原处");
    return null;
  }
}

/**
 * Whatever the child posts is untrusted input: drop questions without a prompt, invent ids and
 * labels, and accept options as bare strings (the `question` tool) or objects (the `questionnaire`).
 */
function normalizeAskQuestions(raw: unknown): AskQuestion[] {
  if (!Array.isArray(raw)) return [];
  const out: AskQuestion[] = [];
  for (const [i, q] of raw.entries()) {
    const prompt = String((q as any)?.prompt ?? (q as any)?.question ?? "").trim();
    if (!prompt) continue;
    const options = Array.isArray((q as any)?.options)
      ? ((q as any).options as any[])
          .map((o: any) =>
            typeof o === "string"
              ? { value: o, label: o }
              : {
                  value: String(o?.value ?? o?.label ?? ""),
                  label: String(o?.label ?? o?.value ?? ""),
                  description: o?.description ? String(o.description) : undefined,
                },
          )
          .filter((o) => o.label)
      : [];
    out.push({
      id: String((q as any)?.id ?? `q${i + 1}`),
      label: (q as any)?.label ? String((q as any).label) : `Q${i + 1}`,
      prompt,
      options,
      allowOther: (q as any)?.allowOther !== false,
    });
  }
  return out;
}

/**
 * `node dist/index.js --passphrase <value>` rewrites the login passphrase and exits.
 * Cookies are signed with an unrelated secret, so devices already logged in stay in.
 */
function handlePassphraseFlag(argv: string[]): boolean {
  const at = argv.indexOf("--passphrase");
  if (at < 0) return false;
  const value = (argv[at + 1] ?? "").trim();
  if (value.length < 4) {
    console.log("口令至少 4 个字符");
    process.exit(1);
  }
  ensureStateDirs();
  setPassphrase(value);
  console.log(`口令已改为：${value}`);
  console.log(`状态目录：${stateDir()}`);
  return true;
}

function autoModelSlots(raw: unknown): { a: AutoModel; b: AutoModel } {
  const models = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const pick = (slot: "a" | "b"): AutoModel => {
    const value = models[slot];
    const row = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
    return { provider: String(row.provider ?? ""), model: String(row.model ?? ""), label: String(row.label ?? "") };
  };
  return { a: pick("a"), b: pick("b") };
}

async function main(): Promise<void> {
  if (handlePassphraseFlag(process.argv.slice(2))) return;
  // #588：只有「这台机器以前跑过这个服务」才值得告知更新。全新的一份状态目录属于第一次装 ——
  // 「本服务变了什么」那时对他没有意义（顺手也让每份临时状态目录的测试不至于一开门就被弹窗盖住）。
  // 判据是口令文件：它由 `ensurePassphrase()` 在首次启动时写下，必须在 ensureStateDirs() 之前问。
  // `PI_WEB_WHATS_NEW=0` 是给测试的开关（同 `PI_PEER=0`）：临时状态目录里那些「以前跑过」的痕迹
  // 本来是给别的测试造的，不该让一张模态弹窗盖住它们要点的东西。
  const whatsnewVeteran = process.env.PI_WEB_WHATS_NEW !== "0" && fs.existsSync(statePath("passphrase.hash"));
  ensureStateDirs();
  // 随手问 (#86): nothing can be live at this point (it is created lazily), so wiping its dir is
  // unconditional — that is what makes 「桥重启 = 清空」 true, crashes included.
  resetScratchDir();
  // #651 代码评审：盘上还写着 running 的那几次（上次桥被重启 / 被杀）永远不会再有人收尾，
  // 开机时统一转成「已失效」，否则面板会一直转圈。
  sweepStaleRuns();
  const cfg = loadConfig();
  const fresh = ensurePassphrase();
  const pi = resolvePi();
  // #49: `pi update` replaces the package on disk while this process keeps running, so the version
  // the page shows is re-read after a successful self-update instead of staying frozen at boot.
  let piVersion = pi.version;
  /** #21: trust state for a cwd, or null when pi's trust module cannot be loaded / cwd is gone. */
  const trustFor = async (cwd: string) => {
    if (!cwd || !fs.existsSync(cwd)) return null;
    try {
      return await trustInfo(pi.cli, cwd);
    } catch {
      return null;
    }
  };
  const sessions = new SessionManager(pi.cli, `http://127.0.0.1:${cfg.port}`);
  const translateJobs = new TranslateJobs();
  /**
   * 「从哪一节先翻」（D392 修订）：页面只报一个 0–1 的滚动位置（`at`），切节是桥的事 ——
   * 客户端不用跟着 `cutSections` 的规则走，免得两边漂移。没传/读不懂就是 undefined（按原文顺序）。
   */
  const startFrom = (body: any, text: string): number | undefined => {
    const at = Number(body?.at);
    const n = cutSections(text).length;
    if (!Number.isFinite(at) || n <= 1) return undefined;
    return Math.min(n - 1, Math.max(0, Math.round(at * (n - 1))));
  };
  /** D113: one writer per shared resource (`npm` root, each settings scope, each mcp.json). */
  const writeLock = createWriteLock();
  /**
   * The mcp.json `pi mcp add/remove` writes: the global one, or the project's with `--local`. The
   * toggles take `mcp:<file>` as their lock, so an add has to take it too — otherwise it can land on
   * top of a toggle that read the same file a moment earlier.
   */
  const mcpFileLock = (local: boolean, cwd: string | null) => `mcp:${mcpFilePath(local, cwd)}`;
  const notifier = new Notifier();
  /* D389：提醒中心。桥一重启，上一次还挂着的审批 / 问卷已经跟着 pi 子进程一起死了 —— 先把它们
     全部转「已失效」，免得页面上一觉醒来还挂着几条永远点不动的「在等你」。 */
  const reminders = diskReminders();
  reminders.markStaleAll();
  /* 提前把 `/api/notify` 的 token 落盘：脚本 / 定时任务不用等第一次调用才看见它。 */
  notifyToken();
  /** 清单里一条非阻塞提醒的来源标签（脚本没给就用这个）。 */
  const reminderView = () => ({ type: "reminders", ...reminders.view() });
  const tunnelBin = findCloudflared();
  const tunnel = new Tunnel(cfg.port, tunnelBin ?? "");

  // 第 5 片：pi 子进程里的 peer_* 工具直连 peer 的回环端口（决定 33）。
  // rpc.ts 起子进程时是 `{...process.env, ...opts.env}`，所以这里设一次就传下去了。
  process.env.PI_PEER_PORT = String(cfg.peerPort);

  /* D396：日志有上限（默认 8 MB，保留一代 `.1`），而且一秒超过 500 行就只记一条风暴摘要。
     以前是纯 append，一份探针 / 测试桥能写到 GB 级 —— 关键是那条路是 **同步** 写，
     1500 行/秒时桥自己先卡死。 */
  const logFile = new RotatingLog(statePath("logs", "bridge.log"), logMaxBytes());
  const logOut = (line: string) => {
    console.log(line);
    try {
      logFile.write(line);
    } catch {
      /* ignore */
    }
  };
  const logStorm = new LogStorm(logOut, logMaxLinesPerSecond());
  const log = (msg: string) => logStorm.write(`${new Date().toISOString()} ${msg}`);

  log(`${APP_NAME} ${VERSION} — pi ${piVersion} @ ${pi.cli}`);
  // Q-032: 扩展丢了就只剩「模型把表单写成文字」，而那是无声的。启动时把在场情况写进日志。
  // D220 的判据是 `pi list`（用户级包），不是磁盘上的文件名 —— ask 从 D90 起是 npm 包
  // `@juicesharp/rpiv-ask-user-question`，`~/.pi/agent/extensions/question.ts` 那里永远没有它。
  void depsReport(pi.cli, piVersion)
    .then((report) => {
      const ask = report.packages.find((p) => p.id === "questionnaire");
      const state = ask?.installed
        ? `在${ask.foundVersion ? ` ${ask.foundVersion}` : ""}${ask.behind ? `（清单钉的是 ${ask.version}，该升级）` : ""}`
        : "缺";
      log(`ask 扩展：${ask?.name ?? "@juicesharp/rpiv-ask-user-question"}=${state}（缺了就只能由模型把表单写成文字）`);
    })
    .catch(() => {
      /* 只是诊断信息 */
    });

  // Last line of defence: a single stray stream error used to kill the whole bridge (and with it
  // every connected client). Log it loudly and keep serving — sessions each own their child and
  // their file tail, so the rest of the server stays consistent.
  const survive = (kind: string) => (err: unknown) => {
    const e = err as any;
    log(`${kind}: ${(e?.stack ?? e?.message ?? String(err)).toString().slice(0, 4000)}`);
  };
  process.on("uncaughtException", survive("uncaughtException"));
  process.on("unhandledRejection", survive("unhandledRejection"));

  // #45：peer 是独立子进程（自己绑 7865、要被局域网访问），bridge 只托管它并把状态转给页面。
  const peerOn = process.env.PI_PEER !== "0";
  const peer = new PeerHost({ port: cfg.peerPort, entry: peerOn ? peerEntry() : null, log });
  if (peerOn) peer.start();
  else log("peer 已禁用（PI_PEER=0）");

  // D451：局域网更新组。发布者每 30 分钟看一次自己检出的 `origin/main`，有新提交就往固定 id 的
  // 只读群里推一条公告；非发布者什么也不做（只是 announce 里带个仓库标识，等被拉进组）。
  const updates = new UpdatesLan(peer, log);
  if (peerOn) updates.start();

  /**
   * Q-032: 被拒的提问必须说出理由。
   *
   * 用户端只看到「表单没弹出来」：静默 403 让人以为是模型的毛病。这里把理由写进该会话的
   * 聊天区（找得到 token 就定向、找不到就全体广播），同时回 403 给扩展，让它也能把原因
   * 带回给模型。
   */
  const askRefused = async (req: http.IncomingMessage, res: http.ServerResponse, text: string, why: string) => {
    let body: any = null;
    try {
      body = await readBody(req);
    } catch {
      /* 理由不需要请求体，读不到就算了 */
    }
    const session = body?.token ? sessions.byLoopbackToken(String(body.token)) : null;
    log(`ask rejected (${why})${session ? ` for ${session.state.id.slice(0, 8)}` : ""}`);
    if (session) session.notice(text, "warn");
    else broadcast({ type: "notice", text, level: "warn" });
    return json(res, 403, { error: why, text });
  };

  /**
   * D209：用户自己配的「文件就在这儿」的两处根 —— Jira 附件根（D205）与内网通收件箱（#45）。
   * 每请求现读一次：改了设置，旧目录立刻不再是可信根（不缓存路径）。
   */
  const previewPins = (): string[] => {
    const jira = readAttachmentRoot();
    const inbox = peer.view().status?.config?.inbox ?? null;
    return [jira, inbox].filter((root): root is string => Boolean(root));
  };

  // ---------------------------------------------------------------- http
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const publicReq = isTunnelRequest(req.headers);
    const cookieHeader = req.headers.cookie;
    const ok = authorized(cookieHeader);

    if (url.pathname === "/healthz") {
      // pid 只回给本机：更新器靠它确认「谁在服务这个端口」（沙箱/代理下 netstat 看不到监听者）。
      // 隧道访客不需要知道，也不该拿到 —— 注意 cloudflared 是本地起的（`--url 127.0.0.1`），
      // 隧道流量的 remoteAddress 天然就是 loopback，只比地址会把 pid 漏给公网，必须连 publicReq 一起看。
      const remote = req.socket.remoteAddress;
      const loopback = (remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1") && !publicReq;
      return json(res, 200, {
        ok: true,
        version: VERSION,
        buildId: BUILD_ID,
        pi: piVersion,
        public: publicReq,
        ...(loopback ? { pid: process.pid } : {}),
      });
    }

    // Capability-token file serving for previews: no cookie needed (sandboxed iframes have none).
    if (url.pathname.startsWith("/raw/") && serveRaw(req, res, url.pathname)) return;

    // ------------------------------------------------------------ ask-user (loopback only)
    // The `question` / `questionnaire` extensions run inside our pi child; in rpc mode they cannot
    // open a dialog, so they post the question here and we hold the request open until the browser
    // answers. This route sits in front of the cookie gate on purpose (the child has no cookie) and
    // is hostile to the tunnel: public requests, non-loopback peers and unknown tokens all 403.
    if (url.pathname === "/api/ask" && req.method === "POST") {
      // Q-032: 403 不能是哑的 —— 用户看到的只是「表单没弹出来」，无从知道原因。这里把理由
      // 写进该会话的 notice（隧道 + 非回环对端都是同一个理由）。
      if (publicReq)
        return askRefused(
          req,
          res,
          "你正通过公网隧道访问，浏览器里的表单回不到本机；请用 127.0.0.1 的地址打开再提问。",
          "tunnel",
        );
      const peer = peerOf(req);
      if (!isLoopbackPeer(peer))
        return askRefused(req, res, "提问只接受本机回环的请求（扩展与网页必须在这台电脑上）。", "non-loopback");
      let body: any;
      try {
        body = await readBody(req);
      } catch {
        return json(res, 400, { error: "bad json" });
      }
      // The token is the identity: it resolves to exactly one session, so nothing in the body can
      // claim to be another one.
      const session = sessions.byLoopbackToken(String(body.token ?? ""));
      if (!session) {
        log(`ask rejected: bad token from ${peer}`);
        return json(res, 403, { error: "bad token" });
      }
      const questions = normalizeAskQuestions(body.questions);
      if (!questions.length) return json(res, 400, { error: "no questions" });
      const handle = session.ask(questions, String(body.tool ?? "question"));
      log(
        `ask ${handle.id} from ${session.state.id.slice(0, 8)} (${questions.length} question(s), ${questions.length > 1 ? "tab" : "single"})`,
      );
      let settled = false;
      // The child hung up (bridge closing it, abort): nobody can answer any more.
      res.on("close", () => {
        if (!settled) session.cancelAsk(handle.id, "发起方断开了");
      });
      const outcome = await handle.outcome;
      settled = true;
      log(`ask ${handle.id} → ${outcome.cancelled ? "cancelled" : `${outcome.answers?.length ?? 0} answer(s)`}`);
      return json(res, 200, outcome);
    }

    // ------------------------------------------------------------ 提醒中心的通用入口（D389）
    // 脚本 / 定时任务 / 构建往这里塞一句「跑完了 / 失败了」。它站在 cookie 闸**前面**（cron 没有
    // cookie），所以只认「本机回环 + state/notify-token」，公网隧道一律 403。
    if (url.pathname === "/api/notify" && req.method === "POST") {
      const remote = req.socket.remoteAddress ?? "";
      const loopback = !publicReq && (remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1");
      const token = String(req.headers["x-notify-token"] ?? "");
      /* 两条路：登录过的页面（cookie）随便塞；脚本没有 cookie，就只认「本机回环 + token」。 */
      const byCookie = ok && !publicReq;
      const byToken = loopback && !!token && token === notifyToken();
      if (!byCookie && !byToken) {
        return fail(
          res,
          403,
          "notify_denied",
          "要么用登录过的页面，要么从本机回环带上 X-Notify-Token（见状态目录的 notify-token）",
        );
      }
      const body = (await readBody(req).catch(() => null)) as any;
      const title = String(body?.title ?? "").trim();
      if (!title) return fail(res, 400, "bad_title", "title 不能为空");
      const text = String(body?.body ?? "")
        .replace(/\s+/g, " ")
        .slice(0, 140);
      const source = String(body?.source ?? body?.sessionName ?? "脚本").slice(0, 40);
      const url = typeof body?.url === "string" && body.url.startsWith("/") ? body.url.slice(0, 300) : "";
      const id = `notice_${randomUUID().slice(0, 8)}`;
      recordReminder("notice", id, undefined, source, text, title.slice(0, 80), url);
      log(`notify ${source}: ${title}`);
      return json(res, 200, { ok: true, id });
    }

    // ------------------------------------------------------------ open_preview (loopback only, #224)
    // `open_preview` 工具跑在我们的子进程里，没有 cookie，所以和 /api/ask 一样站在 cookie 闸前面，
    // 只认回环对端 + 会话级 token。它的活只有一件：把「打开这个文件」交给正在看这个会话的页面。
    // 没有这样的连接就明确失败 —— 工具不能把「没人看见」当成「打开了」（投递范围的收紧见 #225）。
    if (url.pathname === "/api/preview/open" && req.method === "POST") {
      if (publicReq)
        return json(res, 403, { ok: false, reason: "tunnel", text: "预览只接受本机回环的请求（公网隧道进不来）。" });
      const peer = peerOf(req);
      if (!isLoopbackPeer(peer))
        return json(res, 403, { ok: false, reason: "non-loopback", text: "预览只接受本机回环的请求。" });
      const body = await readBody(req).catch(() => ({}));
      const session = sessions.byLoopbackToken(String(body.token ?? ""));
      if (!session) {
        log(`preview.open rejected: bad token from ${peer}`);
        return json(res, 403, { ok: false, reason: "bad-token", text: "回环凭据不对。" });
      }
      const sess = { cwd: session.state.cwd, file: session.state.file };
      const rawPath = String(body.path ?? "");
      let abs: string;
      try {
        abs = resolvePreviewPath(sess, rawPath);
      } catch (err: any) {
        return json(res, 200, { ok: false, reason: "path", text: String(err?.message ?? err) });
      }
      // #225: 这个工具能把任意绝对路径推进预览面板，而页面上能点开的只限于会话目录（D50 的宽松规则
      // 只属于 /api/preview 与 /api/dirs）。目录外的路径，只有会话记录里真出现过才放行；拒绝时不签发凭据。
      if (!isTrustedPreviewPath(sess, abs, previewPins())) {
        log(`preview.open rejected: untrusted path for ${session.state.id.slice(0, 8)}: ${abs}`);
        return json(res, 200, {
          ok: false,
          reason: "untrusted-path",
          text: "这个路径不在会话目录里，会话记录里也没提到过，所以没有打开。把文件放到会话目录里再试，或者直接把路径写出来。",
        });
      }
      let info: ReturnType<typeof openPreview>;
      try {
        info = openPreview(sess, rawPath, previewPins());
      } catch (err: any) {
        return json(res, 200, { ok: false, reason: "path", text: String(err?.message ?? err) });
      }
      const sid = session.state.id;
      const pages: WebSocket[] = [];
      for (const client of wss.clients) {
        if ((client as any).watching === sid && client.readyState === WebSocket.OPEN) pages.push(client);
      }
      log(`preview.open ${sid.slice(0, 8)} → ${pages.length} page(s): ${info.abs}`);
      if (!pages.length)
        return json(res, 200, { ok: false, reason: "no-page", text: "没有页面在看这个会话，预览没打开。" });
      // #224 复审：发送不等于打开。页面可能刚关了会话、正在处理别的操作，或者编辑器里还有没保存的改动
      // —— 它自己会回一条 `preview.open.done`；只有真接住（ok:true）才回给模型 ok:true。
      const ack = await firstPreviewAck(
        pages.map((client) =>
          askPreviewAck(client, (reqId) =>
            client.send(JSON.stringify({ type: "preview.open", sessionId: sid, path: info.abs, reqId })),
          ),
        ),
      );
      if (ack.ok) return json(res, 200, { ok: true, path: info.abs, name: info.name });
      if (ack.reason === "declined") {
        return json(res, 200, {
          ok: false,
          reason: "declined",
          text: ack.text ?? "用户选择留在编辑器里，没有打开这个文件。",
        });
      }
      log(`preview.open ${sid.slice(0, 8)} → no ack (${ack.reason ?? "?"})`);
      return json(res, 200, {
        ok: false,
        reason: "no-ack",
        text: "页面没有回应这次打开（可能刚关掉会话或在处理别的操作）。",
      });
    }

    // ------------------------------------------------------------ term_run 的回环口（#815 B）
    // 鉴权同 /api/preview/open：只认本机回环 + 会话 token；逻辑在 term-api.ts。
    const termAction = /^\/api\/term\/(run|read|send|kill)$/.exec(url.pathname)?.[1] as TermAction | undefined;
    if (termAction && req.method === "POST") {
      if (publicReq) return json(res, 403, { ok: false, reason: "tunnel", text: "终端只接受本机回环的请求。" });
      const peer = peerOf(req);
      if (!isLoopbackPeer(peer))
        return json(res, 403, { ok: false, reason: "non-loopback", text: "终端只接受本机回环的请求。" });
      const body = await readBody(req).catch(() => ({}));
      const session = sessions.byLoopbackToken(String(body.token ?? ""));
      if (!session) {
        log(`term.${termAction} rejected: bad token from ${peer}`);
        return json(res, 403, { ok: false, reason: "bad-token", text: "回环凭据不对。" });
      }
      const sid = session.state.id;
      const reply = await handleTermApi(termAction, body, {
        terminals,
        sessionId: sid,
        sessionCwd: session.state.cwd,
        announce: (opened) => {
          broadcast({ type: "term.opened", ...opened });
          log(`terminal ${String(opened.id)} opened for AI (${sid.slice(0, 8)}) in ${String(opened.cwd)}`);
        },
      });
      return json(res, reply.status, reply.body);
    }

    // ------------------------------------------------------------ GitHub 壳的工具口 (loopback only)
    // `gh` 壳跑在子进程里，比页面更没有 cookie：和 /api/mail/tool、/api/preview/open 一样站在
    // cookie 闸**前面**，只认回环对端 + 会话级令牌（`x-pi-loopback`）。这一条很关键：哪怕只是落到
    // 闸门后面，壳的第一次调用就会拿到 `unauthorized`，于是 AI 转头去找 /usr/local/bin/gh 的真 gh ——
    // 那整套「账号由会话决定」当场作废。
    if (url.pathname.startsWith("/api/github/shim/") && req.method === "POST") {
      const peer = req.socket.remoteAddress ?? "";
      if (publicReq)
        return json(res, 403, {
          ok: false,
          code: "tunnel",
          error: "GitHub 壳的工具口只接受本机回环的请求（公网隧道进不来）。",
        });
      if (!isLoopbackPeer(peer))
        return json(res, 403, { ok: false, code: "non-loopback", error: "GitHub 壳的工具口只接受本机回环的请求。" });
      const handled = await handleGithub(req, res, url, githubCtx(false));
      if (handled) return;
    }

    // ------------------------------------------------------------ 邮箱工具口 (loopback only)
    // `mail_*` 工具跑在子进程里，没有 cookie：和 /api/ask、/api/preview/open 一样站在 cookie 闸之前，
    // 只认回环对端 + 会话级 token。策略、凭据、发送全在桥这一侧，扩展只负责转发。
    if (url.pathname.startsWith("/api/mail/tool/") && req.method === "POST") {
      if (publicReq)
        return json(res, 403, {
          ok: false,
          code: "tunnel",
          error: "邮箱工具口只接受本机回环的请求（公网隧道进不来）。",
        });
      const peer = peerOf(req);
      if (!isLoopbackPeer(peer))
        return json(res, 403, { ok: false, code: "non-loopback", error: "邮箱工具口只接受本机回环的请求。" });
      const handled = await handleMailTool(req, res, url, {
        publicReq,
        byToken: (t) => {
          const session = sessions.byLoopbackToken(t);
          return session ? { id: session.state.id } : null;
        },
        confirm: (sid, mail) => askMailConfirm(sid, mail, wss),
      });
      if (handled) return;
    }

    // ------------------------------------------------------------ 产物基线 (loopback only, D208)
    // `artifact-snapshot` 扩展在 `tool_call` 里等这个请求，回去以后 pi 才真正写文件 —— 所以这里读到的
    // 一定是写入前的字节。和 /api/ask、/api/preview/open 一样：只认回环 + 会话级 token，没有 cookie。
    // 失败一律 200：记账失败不能让一次写入失败，扩展那边也不解析错误体。
    if (url.pathname === "/api/artifacts/snapshot" && req.method === "POST") {
      if (publicReq) return json(res, 403, { ok: false, reason: "tunnel" });
      const peer = peerOf(req);
      if (!isLoopbackPeer(peer)) return json(res, 403, { ok: false, reason: "non-loopback" });
      const body = await readBody(req).catch(() => ({}));
      const session = sessions.byLoopbackToken(String(body.token ?? ""));
      if (!session) {
        log(`artifacts.snapshot rejected: bad token from ${peer}`);
        return json(res, 403, { ok: false, reason: "bad-token" });
      }
      try {
        const abs = resolvePreviewPath({ cwd: session.state.cwd }, String(body.path ?? ""));
        const out = recordSnapshot(session.state.id, abs);
        return json(res, 200, { ok: true, kept: out.kept, existed: out.snap?.existed ?? null });
      } catch (err: any) {
        log(`artifacts.snapshot failed: ${String(err?.message ?? err)}`);
        return json(res, 200, { ok: false, error: String(err?.message ?? err) });
      }
    }

    if (url.pathname === "/api/login" && req.method === "POST") {
      const ip = clientIp(req.headers, req.socket.remoteAddress);
      if (!loginAllowed(ip)) return fail(res, 429, "too_many_attempts", "试太多次了，等一分钟再试");
      const body = await readBody(req).catch(() => ({}));
      if (!verifyPassphrase(String(body.passphrase ?? ""))) {
        log(`login failed from ${ip}`);
        return fail(res, 401, "bad_passphrase", "口令不对");
      }
      resetLoginAttempts(ip);
      log(`login ok from ${ip}${publicReq ? " (tunnel)" : ""}`);
      return json(res, 200, { ok: true }, { "set-cookie": [sessionCookie(issueSessionToken(), publicReq)] });
    }

    // ---------------------------------------------------------------- peer (#45)
    // 页面要 cookie；本机回环不加 cookie 也放行，方便 e2e 与 `/api/peer` 的健康检查。
    // 隧道过来又没 cookie 的请求一律 401，否则 `/api/peer/add` 就能被公网改配置。
    //
    // 这里必须同时看 publicReq：cloudflared 由本进程本地起（tunnel.ts 的 --url 127.0.0.1），
    // 隧道请求的 remoteAddress 也是回环，只判 loopbackPeer 等于给公网开了后门。
    const loopbackPeer = isLoopbackPeer(peerOf(req));
    if (url.pathname.startsWith("/api/peer") && !ok && (publicReq || !loopbackPeer)) {
      return json(res, 401, { error: "unauthorized" });
    }
    if (url.pathname === "/api/peer") {
      const view = peer.view();
      return json(res, 200, { ...view, enabled: peerOn && view.enabled });
    }
    if (url.pathname === "/api/peer/threads" && req.method === "GET") {
      try {
        return json(res, 200, await peer.threads());
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    if (url.pathname === "/api/peer/messages" && req.method === "GET") {
      const who = url.searchParams.get("peer") ?? "";
      if (!who) return json(res, 400, { error: "缺 peer" });
      try {
        const data = (await peer.history(who, Number(url.searchParams.get("limit")) || 200)) as { entries?: unknown[] };
        return json(res, 200, { ...data, entries: decorateNotes(data.entries ?? []) });
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    // #508：把一条记录包原子导入本机记录（截图按 sha 下回来、临时目录写完再提交）。
    if (url.pathname === "/api/peer/note/accept" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      const who = String(body?.peer ?? "");
      const id = String(body?.id ?? "");
      if (!who || !id) return json(res, 400, { error: "缺 peer 或 id" });
      try {
        const done = readAccepted()[id];
        if (done) return json(res, 200, { ok: true, noteId: done.noteId, dup: true });
        const data = (await peer.history(who, 500)) as { entries?: unknown[] };
        const entries = data.entries ?? [];
        const entry = (entries as Array<Record<string, any>>).find((e) => e.id === id && e.kind === "note");
        if (!entry?.note) throw new Error("这条记录不在了（可能被对方撤回或历史被清理）");
        const meta = entry.note as {
          title?: string;
          body?: string;
          kind?: string;
          shots?: Array<{ name?: string; size?: number; sha256?: string }>;
        };
        const shots = Array.isArray(meta.shots) ? meta.shots : [];
        const slots = resolveNoteShots(entries, id);
        const missing = slots.filter((slot) => !slot).length;
        if (missing) throw new Error(`还缺 ${missing} 张图，等对方补发后再接受`);
        const files: Array<{ name: string; data: Buffer }> = [];
        for (let i = 0; i < shots.length; i += 1) {
          const shot = shots[i];
          const upstream = await peer.fileStream(slots[i] as string);
          if (!upstream.ok || !upstream.body) throw new Error(`第 ${i + 1} 张图取不到`);
          const buf = Buffer.from(await upstream.arrayBuffer());
          if (buf.length !== Number(shot.size)) throw new Error(`第 ${i + 1} 张图大小对不上`);
          const sha = createHash("sha256").update(buf).digest("hex");
          if (sha !== String(shot.sha256).toLowerCase()) throw new Error(`第 ${i + 1} 张图校验失败`);
          files.push({ name: String(shot.name ?? `shot-${i + 1}.png`), data: buf });
        }
        const note = importNote({
          title: String(meta.title ?? ""),
          body: String(meta.body ?? ""),
          kind: meta.kind,
          shots: files,
          origin: {
            peerEntryId: id,
            nodeId: String(entry.from?.nodeId ?? who),
            nickname: String(entry.from?.nickname ?? ""),
            hostname: String(entry.from?.hostname ?? ""),
            at: Number(entry.at) || Date.now(),
          },
        });
        let warning: string | undefined;
        try {
          markAccepted(id, note.id);
        } catch (err) {
          warning = `记录已导入，但「已接受」没写进 sidecar：${(err as Error).message}`;
          log(warning);
        }
        broadcast({ type: "notes", notes: listNotes() });
        return json(res, 200, { ok: true, noteId: note.id, ...(warning ? { warning } : {}) });
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    if (url.pathname === "/api/peer/sendnote" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      try {
        return json(res, 200, await peer.sendNote(String(body?.peer ?? ""), body?.note));
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    if (url.pathname === "/api/peer/send" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      try {
        const via = body?.via === "pi" ? ("pi" as const) : undefined;
        const replyTo =
          body?.replyTo && typeof body.replyTo === "object" && typeof body.replyTo.id === "string"
            ? {
                id: String(body.replyTo.id),
                from: String(body.replyTo.from ?? ""),
                excerpt: String(body.replyTo.excerpt ?? ""),
              }
            : undefined;
        return json(
          res,
          200,
          await peer.sendText(String(body?.peer ?? ""), String(body?.text ?? ""), via, replyTo, {
            priority: typeof body?.priority === "string" ? body.priority : undefined,
            topic: typeof body?.topic === "string" ? body.topic : undefined,
          }),
        );
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    if (url.pathname === "/api/peer/send/mixed" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      try {
        if (!Array.isArray(body?.parts)) return json(res, 400, { error: "混合内容格式无效" });
        return json(
          res,
          200,
          await peer.sendMixed(String(body?.peer ?? ""), body.parts, body?.replyTo, body?.priority),
        );
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    if (url.pathname === "/api/peer/files/retry-mixed" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      try {
        return json(res, 200, await peer.retryMixedFile(String(body?.peer ?? ""), String(body?.id ?? "")));
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    // 固定消息 + 群聊（create / rename / invite / leave）：原样转给 peer。
    if (url.pathname === "/api/peer/pin" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      try {
        return json(res, 200, await peer.pin(String(body?.peer ?? ""), String(body?.id ?? ""), body?.on !== false));
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    if (url.pathname === "/api/peer/groups" && req.method === "GET") {
      try {
        return json(res, 200, await peer.groups());
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    if (url.pathname === "/api/peer/groups" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      try {
        return json(res, 200, await peer.group(body && typeof body === "object" ? body : {}));
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    // P1：已读水位 / 置顶 / 静音 / 草稿（都只改本机 peer 的那份 threads.json）。
    if (url.pathname === "/api/peer/read" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      try {
        return json(res, 200, await peer.markRead(String(body?.peer ?? ""), Number(body?.at), String(body?.id ?? "")));
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    if (url.pathname === "/api/peer/thread" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      const patch: { pinned?: boolean; muted?: boolean; draft?: string; unread?: boolean } = {};
      if (typeof body?.pinned === "boolean") patch.pinned = body.pinned;
      if (typeof body?.muted === "boolean") patch.muted = body.muted;
      if (typeof body?.draft === "string") patch.draft = body.draft;
      if (body?.unread === true) patch.unread = true;
      try {
        return json(res, 200, await peer.patchThread(String(body?.peer ?? ""), patch));
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    // P2：重发同一条消息（同一个 id）。
    if (url.pathname === "/api/peer/retry" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      try {
        return json(res, 200, await peer.retrySend(String(body?.peer ?? ""), String(body?.id ?? "")));
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    // P3：撤回 / 输入中。
    if (url.pathname === "/api/peer/recall" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      try {
        return json(res, 200, await peer.recall(String(body?.peer ?? ""), String(body?.id ?? "")));
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    if (url.pathname === "/api/peer/react" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      try {
        return json(
          res,
          200,
          await peer.react(
            String(body?.peer ?? ""),
            String(body?.id ?? ""),
            String(body?.emoji ?? ""),
            body?.on !== false,
          ),
        );
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    if (url.pathname === "/api/peer/typing" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      try {
        return json(res, 200, await peer.typing(String(body?.peer ?? "")));
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    // P4：页面心跳（away 由 peer 按最后一次活动推）。
    if (url.pathname === "/api/peer/presence" && req.method === "POST") {
      try {
        return json(res, 200, await peer.presence());
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    if (url.pathname === "/api/peer/contacts" && req.method === "GET") {
      try {
        return json(res, 200, await peer.contacts());
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    if (url.pathname === "/api/peer/friend" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      const action = String(body?.action ?? "");
      const actions = ["request", "quick", "accept", "favorite", "remove", "rename"] as const;
      type FriendAction = (typeof actions)[number];
      if (!(actions as readonly string[]).includes(action)) return json(res, 400, { error: "未知动作" });
      try {
        const name = typeof body?.name === "string" ? body.name : undefined;
        return json(
          res,
          200,
          await peer.friend(String(body?.peer ?? ""), action as FriendAction, Boolean(body?.on), name),
        );
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    // 第 4 片：文件。路径版直接让 peer 读盘；字节版给剪贴板截图用。
    if (url.pathname === "/api/peer/sendfile" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      try {
        return json(
          res,
          200,
          await peer.sendFile(
            String(body?.peer ?? ""),
            String(body?.path ?? ""),
            body?.name ? String(body.name) : undefined,
          ),
        );
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    // 手工上传 zip：和 /api/peer/upload 一样走原始字节，不把 64 MB 塞进 base64 的 WS 帧。
    if (url.pathname === "/api/market/publish-zip" && req.method === "POST") {
      const raw = await readRawOr(res, req, MAX_UPLOAD_BYTES, "太大了（上限 64 MB）");
      if (!raw) return;
      if (!authorized(req.headers.cookie)) return json(res, 401, { error: "要登录" });
      if (isTunnelRequest(req.headers)) return json(res, 403, { error: "通过公网访问时局域网市场只能查看" });
      try {
        const out = await marketPublish(peer, {
          item: { type: "skill", delivery: "archive", category: "其他", description: "", name: "", version: 0 },
          source: { kind: "zip", zipB64: raw.toString("base64") },
          scope: "global",
          cwd: null,
        } as PublishInput);
        return json(res, out.ok ? 200 : 400, out);
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    // 转发一条文件消息：找到本机那份文件（收到的在收件目录，自己发的指向原路径），再发给另一个人。
    if (url.pathname === "/api/peer/forwardfile" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      try {
        const file = await peer.filePath(String(body?.id ?? ""));
        if (!file) return json(res, 404, { error: "本机找不到这个文件了" });
        return json(
          res,
          200,
          await peer.sendFile(String(body?.peer ?? ""), file, body?.name ? String(body.name) : undefined),
        );
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    // 「我的表情」：列表 / 收藏（原始字节，上限 5 MB）/ 删除 / 取图 / 发送。
    if (url.pathname === "/api/peer/stickers" && req.method === "GET") {
      try {
        return json(res, 200, await peer.stickers());
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    if (url.pathname === "/api/peer/stickers/add" && req.method === "POST") {
      const raw = await readRawOr(res, req, 5 * 1024 * 1024, "表情太大了（上限 5 MB）");
      if (!raw) return;
      try {
        return json(res, 200, await peer.addSticker(url.searchParams.get("name") || "表情.png", raw));
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    if (url.pathname === "/api/peer/stickers/remove" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      try {
        return json(res, 200, await peer.removeSticker(String(body?.id ?? "")));
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    if (url.pathname === "/api/peer/stickers/send" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      try {
        return json(res, 200, await peer.sendSticker(String(body?.peer ?? ""), String(body?.id ?? "")));
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    if (url.pathname === "/api/peer/stickers/raw" && req.method === "GET") {
      try {
        const upstream = await peer.stickerStream(url.searchParams.get("id") ?? "");
        if (!upstream.ok) return json(res, upstream.status, { error: "没有这个表情" });
        const buf = Buffer.from(await upstream.arrayBuffer());
        res.writeHead(200, {
          "content-type": upstream.headers.get("content-type") ?? "application/octet-stream",
          "content-length": buf.length,
          "cache-control": "private, max-age=86400",
        });
        return void res.end(buf);
      } catch (err) {
        return json(res, 404, { error: (err as Error).message });
      }
    }
    if (url.pathname === "/api/peer/upload" && req.method === "POST") {
      const raw = await readRawOr(res, req, MAX_UPLOAD_BYTES, "太大了（上限 64 MB）");
      if (!raw) return;
      try {
        return json(
          res,
          200,
          await peer.upload(url.searchParams.get("peer") ?? "", url.searchParams.get("name") || "粘贴的图片.png", raw),
        );
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    if (url.pathname === "/api/peer/upload/mixed" && req.method === "POST") {
      const raw = await readRawOr(res, req, MAX_UPLOAD_BYTES, "太大了（上限 64 MB）");
      if (!raw) return;
      try {
        return json(
          res,
          200,
          await peer.uploadMixed(
            url.searchParams.get("peer") ?? "",
            url.searchParams.get("name") || "粘贴的图片.png",
            raw,
          ),
        );
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    // 自定义头像：POST 是上传（页面已裁好 192×192 WebP），GET 是给 `<img>` 取图。
    // GET 走桥而不是直连 peer 的 7865：那条口子只对回环开，页面在别的机器 / 隧道里时够不着。
    if (url.pathname === "/api/peer/avatar" && req.method === "POST") {
      // 超限 / 中断的响应交给 readRawOr 统一回（评审 8-9）；上限文案从常量算，别再写死「2 MB」（评审 8-10）。
      const raw = await readRawOr(
        res,
        req,
        MAX_AVATAR_UPLOAD,
        `图片太大了（上限 ${MAX_AVATAR_UPLOAD / (1024 * 1024)} MB）`,
      );
      if (!raw) return;
      // 页面关掉 / 用户取消时别让这条到 peer 的请求自己跑完（和 /api/peer/file 一样接 res 的 close）。
      const signal = abortOnClose(res);
      try {
        return json(res, 200, await peer.uploadAvatar(raw, signal));
      } catch (err) {
        // peer 自己给的 4xx/5xx 原样透传；连不上 peer（没起、超时、连接被拒）是上游挂了，
        // 不是「请求不对」——回 502 + 一句人能看懂的，别把 "fetch failed" 甩给页面。
        if (err instanceof PeerRequestError) return json(res, err.status, { error: err.message });
        return json(res, 502, { error: "内网通暂时连不上，稍后再试" });
      }
    }
    if (url.pathname.startsWith("/api/peer/avatar/") && req.method === "GET") {
      // 非法百分号编码（/api/peer/avatar/%E0%A4%A）会让 decodeURIComponent 抛 URIError；
      // 这段必须在 try 里，否则异常冒到 createServer 回调外面，请求会悬到超时（评审 #1）。
      let who: string;
      try {
        who = decodeURIComponent(url.pathname.slice("/api/peer/avatar/".length));
      } catch {
        return json(res, 400, { error: "地址不对" });
      }
      try {
        // `<img>` 被取消（切会话、关灯箱、关页面）时立刻 abort 上游，不等 10 秒超时。
        const signal = abortOnClose(res);
        // 参数名跟 peer 的 `/avatar?h=` 一致；`v` 是旧页面的写法，留着兼容。
        const hash = url.searchParams.get("h") ?? url.searchParams.get("v") ?? "";
        const upstream = await peer.avatarStream(who, hash, signal);
        // peer 说 4xx（没这张图）照原样；5xx 是 peer 自己坏了，按「连不上」统一 502（评审 7-2）。
        if (!upstream.ok) {
          // peer 的 4xx 文案（「没有这张图片」）对页面有用，别丢了；body 不读就 cancel，
          // 否则这条连接要等 GC / 超时才释放（评审 8-12）。
          let detail: { error?: string } | null = null;
          try {
            detail = (await upstream.json()) as { error?: string };
          } catch {
            await upstream.body?.cancel().catch(() => {});
          }
          const status = upstream.status >= 500 ? 502 : upstream.status;
          return json(res, status, {
            error: status === 502 ? "内网通暂时连不上，稍后再试" : detail?.error || "取不到这张头像",
          });
        }
        const etag = upstream.headers.get("etag");
        const cache = "private, max-age=86400";
        // 内容寻址：同一个 etag 就是同一张图。浏览器带 If-None-Match 回来时直接 304，
        // 不用把 peer 的字节再搬一遍（评审 #12）。
        if (etag && req.headers["if-none-match"] === etag) {
          res.writeHead(304, { etag, "cache-control": cache, "x-content-type-options": "nosniff" });
          return void res.end();
        }
        if (!upstream.body) return json(res, 502, { error: "取不到这张头像" });
        const length = upstream.headers.get("content-length");
        res.writeHead(200, {
          "content-type": upstream.headers.get("content-type") ?? "image/webp",
          ...(length ? { "content-length": length } : {}),
          ...(etag ? { etag } : {}),
          "cache-control": cache,
          "x-content-type-options": "nosniff",
        });
        // 头像最大 512 KB，但没必要先进 Buffer 再吐一遍：直接接上上游的流。
        // undici 的 `body` 与 `node:stream/web` 的 `ReadableStream` 是同一个东西，只是两套声明打架，
        // `Readable.fromWeb` 只要求后者；这里断言一次，不把它当成运行时转换。
        Readable.fromWeb(upstream.body as import("node:stream/web").ReadableStream<Uint8Array>)
          .on("error", () => res.destroy())
          .pipe(res);
        return;
      } catch {
        // 头已经发出去（200 写完、pipe 中途上游断）就别再 json()：writeHead 会抛
        // ERR_HTTP_HEADERS_SENT，异常逃出 async 处理器变成 unhandledRejection（评审 5-5）。
        if (res.headersSent || res.destroyed) {
          res.destroy();
          return;
        }
        // 和 POST 分支一致：上游异常（fetch failed / aborted）不是给用户看的文案。
        return json(res, 502, { error: "内网通暂时连不上，稍后再试" });
      }
    }
    // 设置页「上传过的」：列表只包含用户自己传的图（对端缓存不算），删除也走这里。
    if (url.pathname === "/api/peer/custom-avatars" && req.method === "GET") {
      try {
        return json(res, 200, await peer.customAvatars());
      } catch (err) {
        // 和头像的上传 / 删除同一个口径：peer 的 4xx 原样回去，其余是「连不上」，别把 fetch failed 抛给页面。
        if (err instanceof PeerRequestError) return json(res, err.status, { error: err.message });
        return json(res, 502, { error: "内网通暂时连不上，稍后再试" });
      }
    }
    if (url.pathname === "/api/peer/custom-avatars/delete" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      try {
        return json(res, 200, await peer.deleteAvatar(String(body?.hash ?? "")));
      } catch (err) {
        // 和 POST 头像分支同一个口径：peer 自己给的 4xx/5xx 原样透传（比如「不在上传记录里」），
        // 连不上 peer 才是 502 + 人话；别把 "fetch failed" 这种英文底层文案丢给设置页（评审 6-1）。
        if (err instanceof PeerRequestError) return json(res, err.status, { error: err.message });
        return json(res, 502, { error: "内网通暂时连不上，稍后再试" });
      }
    }
    // 选择器里的预览（D304）：本机一份文件的字节，透传 peer 的 `/fs/raw`。
    if (url.pathname === "/api/peer/fs/raw" && req.method === "GET") {
      if (publicReq) return fail(res, 403, "fs_public", "通过公网访问时不能读本机文件");
      const ctrl = new AbortController();
      res.on("close", () => {
        if (!res.writableEnded) ctrl.abort();
      });
      try {
        const upstream = await fetch(
          `http://127.0.0.1:${cfg.peerPort}/fs/raw?path=${encodeURIComponent(url.searchParams.get("path") ?? "")}`,
          { signal: ctrl.signal },
        );
        if (!upstream.ok || !upstream.body) {
          const text = await upstream.text().catch(() => "");
          return json(res, upstream.status, { error: text || "取不到这个文件" });
        }
        const headers: Record<string, string> = { "cache-control": "no-store" };
        // CSP / nosniff 也要带过来：内网通的文件里网页要在沙箱里渲染（D302），
        // 少了这些头上游给了也白给。
        for (const key of [
          "content-type",
          "content-length",
          "content-disposition",
          "content-security-policy",
          "x-content-type-options",
        ]) {
          const value = upstream.headers.get(key);
          if (value) headers[key] = value;
        }
        res.writeHead(200, headers);
        const body = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
        body.on("error", () => res.destroy());
        body.pipe(res);
      } catch (err) {
        if (!res.headersSent) return json(res, 502, { error: (err as Error).message });
        res.destroy();
      }
      return;
    }

    if (url.pathname === "/api/peer/transfers" && req.method === "GET") {
      try {
        return json(res, 200, await peer.transfers());
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    if (url.pathname === "/api/peer/fs" && req.method === "GET") {
      try {
        return json(res, 200, await peer.browse(url.searchParams.get("path") ?? ""));
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    if (url.pathname === "/api/peer/file" && req.method === "GET") {
      // 浏览器取消下载 / 关掉预览时把上游也断开；否则 30 秒的「等头」计时器已经不生效，
      // 这条 stream 会一直挂在 peer 上。
      const ctrl = new AbortController();
      res.on("close", () => {
        if (!res.writableEnded) ctrl.abort();
      });
      try {
        const upstream = await peer.fileStream(url.searchParams.get("id") ?? "", ctrl.signal);
        if (!upstream.ok || !upstream.body) return json(res, upstream.status, { error: "取不到这个文件" });
        const headers: Record<string, string> = { "cache-control": "private, max-age=60" };
        // CSP / nosniff 也要带过来：内网通的文件里网页要在沙箱里渲染（D302），
        // 少了这些头上游给了也白给。
        for (const key of [
          "content-type",
          "content-length",
          "content-disposition",
          "content-security-policy",
          "x-content-type-options",
        ]) {
          const value = upstream.headers.get(key);
          if (value) headers[key] = value;
        }
        res.writeHead(200, headers);
        const body = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
        // 流断了（客户端断开 / peer 出错）要自己收尾：pipe 不转发 error，冒出去就是 uncaughtException。
        body.on("error", (err) => {
          log(`peer 文件流中断：${(err as Error).message}`);
          if (!res.writableEnded) res.destroy();
        });
        body.pipe(res);
        return;
      } catch (err) {
        // 客户端先断了（ctrl 已 abort），这条错误没人收；再写就是往 destroyed socket 上写。
        if (res.destroyed || res.writableEnded) return;
        return json(res, 404, { error: (err as Error).message });
      }
    }
    // D209：内网通收到的文件，点卡片就用本机程序打开（收件目录里的那份真文件，不是下载副本）。
    if (url.pathname === "/api/peer/open" && req.method === "POST") {
      if (publicReq) return fail(res, 403, "open_public", "公网不能打开本机程序");
      const body = await readBody(req).catch(() => ({}));
      const abs = await peer.filePath(String(body?.id ?? ""));
      if (!abs) return fail(res, 404, "peer_file", "取不到这个文件（可能已经被挪走了）");
      return json(res, 200, await openWithApp(abs));
    }
    // 内网通的表格预览（D303）：内网通页面没有会话，拿不到 `/api/preview` 发的表 grant，
    // 所以这里用 peer 的文件索引解析出路径、当场登记一张只读凭据交给它。只认 .xlsx/.xlsm
    // （和 `bridge/src/preview.ts` 的 SHEET 同一份口径），别的格式一律走页面自己的 `<pre>` / `<img>`。
    if (url.pathname === "/api/peer/sheet" && req.method === "POST") {
      if (publicReq) return fail(res, 403, "sheet_public", "通过公网访问时不提供表格内容，回本机操作");
      const body = await readBody(req).catch(() => ({}));
      // 两个入口：`id` 是内网通里的一条文件消息，`path` 是选择器里眼前这份本机文件（还没发）。
      const byPath = typeof body?.path === "string" && body.path ? path.resolve(body.path) : "";
      const abs = byPath || (await peer.filePath(String(body?.id ?? "")));
      if (!abs) return fail(res, 404, "peer_file", "取不到这个文件（可能已经被挪走了）");
      const ext = path.extname(abs).toLowerCase();
      if (ext !== ".xlsx" && ext !== ".xlsm") return fail(res, 400, "peer_sheet", "这不是表格文件");
      let mtime = 0;
      try {
        mtime = fs.statSync(abs).mtimeMs;
      } catch {
        return fail(res, 404, "peer_file", "文件已经不在原处了");
      }
      const token = randomUUID();
      registerFileGrant(token, abs, mtime);
      return json(res, 200, { ok: true, token, name: path.basename(abs), ext, path: abs });
    }

    // 内网通的「打开所在位置」：让这台机器的文件管理器把那份文件选出来（D302）。
    // 自己发的文件指向原路径、收到的在收件箱，两边都靠 peer 的文件索引解析 —— 页面递不上任意路径。
    if (url.pathname === "/api/peer/reveal" && req.method === "POST") {
      if (publicReq) return fail(res, 403, "reveal_public", "通过公网访问时不会在你的桌面上打开文件夹，回本机操作");
      const body = await readBody(req).catch(() => ({}));
      const abs = await peer.filePath(String(body?.id ?? ""));
      if (!abs) return fail(res, 404, "peer_file", "取不到这个文件（可能已经被挪走了）");
      const out = revealInFileManager(abs);
      log(`peer reveal ${abs} → ${out.ok ? "ok" : out.message}`);
      return out.ok ? json(res, 200, out) : json(res, 400, { error: out.message });
    }
    if (url.pathname === "/api/peer/add" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      try {
        return json(res, 200, await peer.addManual(String(body?.addr ?? "")));
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    if (url.pathname === "/api/peer/ignored" && req.method === "GET") {
      try {
        return json(res, 200, await peer.ignored());
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    if (url.pathname === "/api/peer/ignored/clear" && req.method === "POST") {
      try {
        return json(res, 200, await peer.clearIgnored());
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    if (url.pathname === "/api/peer/config" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      const patch: { hidden?: boolean; dnd?: boolean; pauseFiles?: boolean; nickname?: string; avatar?: string } = {};
      for (const key of ["hidden", "dnd", "pauseFiles"] as const) {
        if (typeof body?.[key] === "boolean") patch[key] = body[key];
      }
      // D303：自己的名字。空串 / 全空白由 peer 那边拒（回 400 的文案）。
      if (typeof body?.nickname === "string") patch.nickname = body.nickname;
      // 头像：只转字符串，名单外的 id 由 peer 那边拒（它才持有名单）。
      if (typeof body?.avatar === "string") patch.avatar = body.avatar;
      try {
        return json(res, 200, await peer.setConfig(patch));
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    if (url.pathname === "/api/peer/restart" && req.method === "POST") {
      // 退出码 2（端口被占）时子进程不会自己回来：这一下是真的重新 fork，不是再读一遍状态。
      return json(res, 200, peer.restart());
    }
    if (url.pathname === "/api/peer/refresh" && req.method === "POST") {
      try {
        return json(res, 200, await peer.refresh());
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }

    // #455 附件弹层「从本设备选文件」：非图片原件落到上传暂存区，回给页面一个可插进输入框的绝对路径。
    // 走原始字节（和 /api/peer/upload 一样），64 MB 不经过 base64 帧；鉴权自己判，才回得出稳定错误码。
    if (url.pathname === "/api/uploads" && req.method === "POST") {
      if (!ok) return fail(res, 401, "unauthorized", "还没登录");
      const sid = url.searchParams.get("session") ?? "";
      if (!sessions.locate(sid)) return fail(res, 404, "session", "找不到这个会话");
      const rawName = url.searchParams.get("name") ?? "";
      if (!rawName.trim()) return fail(res, 400, "bad_name", "文件名不能为空");
      let raw: Buffer;
      try {
        raw = await readRaw(req, MAX_UPLOAD_BYTES);
      } catch (err) {
        if (!(err instanceof BodyTooLargeError)) {
          log(`upload aborted ${sid.slice(0, 8)}`);
          return json(res, 400, { error: "上传中断了，再试一次" });
        }
        log(`upload too_large ${sid.slice(0, 8)}`);
        return fail(res, 413, "too_large", UPLOAD_TOO_LARGE);
      }
      try {
        const saved = saveUpload(sid, rawName, raw);
        log(`upload ${sid.slice(0, 8)} ${saved.name} ${saved.size}`);
        return json(res, 200, { ok: true, path: saved.path, name: saved.name, size: saved.size });
      } catch (err) {
        const code = (err as { code?: string }).code;
        if (code === "too_large") {
          log(`upload too_large ${sid.slice(0, 8)}`);
          return fail(res, 413, "too_large", UPLOAD_TOO_LARGE);
        }
        log(`upload failed ${sid.slice(0, 8)} write ${(err as Error).message}`);
        return fail(res, 500, "write", `写不进上传暂存区：${(err as Error).message}`);
      }
    }
    // 客户端回滚：批量上传中途失败时，把已经落盘的几份删掉，别留「看不见的垃圾」。
    if (url.pathname === "/api/uploads/remove" && req.method === "POST") {
      if (!ok) return fail(res, 401, "unauthorized", "还没登录");
      const body = await readBody(req).catch(() => null);
      const sid = String(body?.session ?? "");
      if (!sessions.locate(sid)) return fail(res, 404, "session", "找不到这个会话");
      return json(res, 200, { ok: removeUpload(sid, String(body?.path ?? "")) });
    }

    if (url.pathname === "/api/logout" && req.method === "POST") {
      return json(res, 200, { ok: true }, { "set-cookie": [clearedCookie(publicReq)] });
    }

    if (!ok) {
      if (!url.pathname.startsWith("/api/")) return serveStatic(res, url.pathname); // let the SPA show the login form
      return json(res, 401, { error: "unauthorized" });
    }

    // #266 本机管理：读本机信息；DNS 改动只有本机/局域网能发起，公网在模块里 403。
    if (await handleSysmanage(req, res, url, { publicReq, port: cfg.port, version: VERSION, log })) return;

    // D451：局域网更新组。发布者开关会写 peer 的 `config.json`，所以公网一律 403。
    if (url.pathname === "/api/updates" && req.method === "GET") {
      if (publicReq) return json(res, 403, { error: "公网不能查看本机的更新组状态" });
      try {
        return json(res, 200, await updates.view());
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    if (url.pathname === "/api/updates/publisher" && req.method === "POST") {
      if (publicReq) return json(res, 403, { error: "公网不能改本机的更新组设置" });
      // 局域网关着的时候写开关只会让前端等一个注定失败的请求（评审 #19）。
      if (!peerOn) return json(res, 409, { error: "局域网已禁用：先在设置里打开内网通" });
      let body: { on?: unknown };
      try {
        body = (await readBody(req)) as { on?: unknown };
      } catch (err) {
        // readBody 还会抛「请求体过大」等错误，别一律说成 JSON 不合法（评审 #15）。
        return json(res, 400, { error: err instanceof SyntaxError ? "请求体不是合法的 JSON" : (err as Error).message });
      }
      try {
        if (typeof body?.on !== "boolean") return json(res, 400, { error: "on 要是 true 或 false" });
        return json(res, 200, await updates.setPublisher(body.on));
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    if (url.pathname === "/api/updates/check" && req.method === "POST") {
      if (publicReq) return json(res, 403, { error: "公网不能手动触发更新检查" });
      if (!peerOn) return json(res, 409, { error: "局域网已禁用：先在设置里打开内网通" });
      try {
        return json(res, 200, await updates.checkNow());
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }

    // 热部署：换分支 → 编译 → 换进程；写接口公网 403（模块里判）。
    if (
      await handleHotdeploy(req, res, url, {
        publicReq,
        port: cfg.port,
        log,
        sessionCount: () => runningSessions(sessions),
      })
    )
      return;

    // #248 Jira 面板：单站点、只读、凭据不出桥。路由都在 jira.ts 里，这里只接线。
    if (await handleMail(req, res, url, { publicReq, confirm: (sid, mail) => askMailConfirm(sid, mail, wss) })) return;
    if (await handleJira(req, res, url, { publicReq })) return;
    // GitHub 通道：账号与凭据在桥里，壳（pi 子进程的 `gh`）与页面都只跟这组路由说话。
    // 「这台机器装没装 gh / 登录了谁 / 该跑哪条安装命令」是只读探测，面板打开时就要用（D428）。
    // 隧道访客只给已有缓存：`gh --version` / `gh auth status` 是子进程，别让匿名请求反复打。
    if (url.pathname === "/api/github/setup" && req.method === "GET") {
      try {
        const setup = ghSetupCached();
        if (publicReq) return json(res, 200, { ok: true, setup });
        return json(res, 200, { ok: true, setup: await ghSetupStatus() });
      } catch (err: any) {
        return json(res, 200, { ok: false, error: String(err?.message ?? err) });
      }
    }
    if (await handleGithub(req, res, url, githubCtx(publicReq))) return;
    // 考勤：隧道访客整页隐身（模块内 return false → 落到底部的 404）。
    if (
      await handleAttendance(req, res, url, {
        publicReq,
        notifier,
        pageUrl: publicReq ? (tunnel.state.url ?? "") : `http://127.0.0.1:${cfg.port}`,
      })
    )
      return;

    if (url.pathname === "/api/me") {
      return json(res, 200, {
        version: VERSION,
        pi: piVersion,
        public: publicReq,
        passphrase: currentPassphrase() ? null : "",
        tunnel: tunnel.state,
        pushKey: notifier.vapidPublicKey,
        pushCount: notifier.subscriptionCount(),
        notify: notifier.enabled,
        reminders: reminders.settings(),
        sessionsRoot: sessionsRootInfo().dir,
        sessionsRootSource: sessionsRootInfo().source,
      });
    }

    // D389 提醒中心：刷新 / 重连时整份取一次（平时靠 WS 的 `reminders` 帧）。
    if (url.pathname === "/api/reminders" && req.method === "GET") return json(res, 200, reminders.view());

    // 设置 → 关于 → 开源许可：MIT / BSD-3 要求分发时随附的版权与许可声明。
    // 文件在仓库根（由 tools/notices.mjs 生成），不打包进 web/dist —— 以当前安装的依赖为准。
    if (url.pathname === "/api/notices" && req.method === "GET") {
      const text = noticesText();
      if (!text) {
        return fail(res, 404, "notices-missing", "找不到 THIRD-PARTY-NOTICES.md（发行包缺了这份文件）");
      }
      res.writeHead(200, { "content-type": "text/markdown; charset=utf-8", "cache-control": "no-store" });
      return void res.end(text);
    }

    // Folder picker for new sessions: the browser cannot see this machine's absolute paths.
    // D62: `stats=1` answers file sizes/mtimes for the same directory, so the rows can paint first.
    if (url.pathname === "/api/dirs" && req.method === "GET") {
      const dir = url.searchParams.get("path") ?? "";
      if (url.searchParams.get("stats") === "1") return json(res, 200, { files: statFiles(dir) });
      // issue #499：`page=1` 走分页清单（筛选 / 排序 / 递归都在桥端做），老前端不带它就是老答案。
      if (url.searchParams.get("page") === "1") {
        const sort = url.searchParams.get("sort");
        const dirOrder = url.searchParams.get("dir");
        return json(
          res,
          200,
          await listDirPage(dir, {
            q: url.searchParams.get("q") ?? "",
            offset: Number(url.searchParams.get("offset") ?? 0),
            limit: Number(url.searchParams.get("limit") ?? 200),
            sort: sort === "size" || sort === "mtime" ? sort : "name",
            dir: dirOrder === "desc" ? "desc" : "asc",
            sub: url.searchParams.get("sub") === "1",
            files: url.searchParams.get("files") !== "0",
          }),
        );
      }
      return json(res, 200, listDirs(dir, url.searchParams.get("files") === "1"));
    }

    // 文件管理器的「输入路径」：先问这条路径是文件夹、文件还是没有，再决定是进去还是高亮那一行。
    if (url.pathname === "/api/stat" && req.method === "GET") {
      return json(res, 200, await statPath(url.searchParams.get("path") ?? ""));
    }

    // Q-021: the branch under the composer. D240: 登录口令是唯一边界，公网 / 局域网访客
    // 和本机一样能读分支名（不再按 publicReq / 回环地址分流）。
    if (url.pathname === "/api/git" && req.method === "GET") {
      const dir = (url.searchParams.get("dir") ?? "").trim();
      if (!dir) return fail(res, 400, "dir_empty", "dir 不能为空", undefined, { repo: null });
      if (!path.isAbsolute(dir))
        return fail(res, 400, "dir_not_absolute", "dir 必须是绝对路径", undefined, { repo: null });
      try {
        const info = await gitInfo(dir, url.searchParams.get("fresh") === "1");
        return json(res, 200, info ?? { repo: null });
      } catch (err: any) {
        // A missing git, a corrupt repo, a timeout: the line just keeps its key hints.
        return json(res, 200, { repo: null, error: String(err?.message ?? err).slice(0, 200) });
      }
    }

    // 分支历史弹窗（D193）：两列提交 + ahead/behind，只读。D240: 公网 / 局域网同样可读。
    if (url.pathname === "/api/git/history" && req.method === "GET") {
      const dir = (url.searchParams.get("dir") ?? "").trim();
      if (!dir) return fail(res, 400, "dir_empty", "dir 不能为空", undefined, { repo: null });
      if (!path.isAbsolute(dir))
        return fail(res, 400, "dir_not_absolute", "dir 必须是绝对路径", undefined, { repo: null });
      const n = Number(url.searchParams.get("n") ?? "") || 80;
      try {
        const history = await gitHistory(dir, {
          base: url.searchParams.get("base") ?? "",
          n,
          fresh: url.searchParams.get("fresh") === "1",
        });
        return json(res, 200, history ?? { repo: null });
      } catch (err: any) {
        const code = err instanceof GitHistoryError ? err.code : "history_failed";
        return json(res, 200, { repo: null, code, error: String(err?.message ?? err).slice(0, 200) });
      }
    }

    // #651 代码评审：状态 / 标记 / 清理走 HTTP（跑本身走 WS，因为要流进度）。
    // 与 D240 同一口径：登录后的本机 / 局域网 / 隧道访客都能用 —— 有意不设额外闸（见 D393）。
    if (url.pathname.startsWith("/api/review/") && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      const dir = String(body?.dir ?? "").trim();
      if (!dir) return fail(res, 400, "dir_empty", "dir 不能为空");
      if (!path.isAbsolute(dir)) return fail(res, 400, "dir_not_absolute", "dir 必须是绝对路径");
      try {
        const repo = gitRoot(dir);
        const session = String(body?.session ?? "");
        if (url.pathname === "/api/review/state") {
          return json(res, 200, {
            ok: true,
            state: readReviewState(repo, session),
            progresses: reviewProgresses(repo, session),
            ocr: await ocrStatus(),
          });
        }
        if (url.pathname === "/api/review/mark") {
          const key = String(body?.key ?? "").trim();
          if (!key) return fail(res, 400, "key_empty", "key 不能为空");
          const mark = String(body?.mark ?? "");
          return json(res, 200, { ok: true, state: markFinding(repo, key, isMark(mark) ? mark : "", session) });
        }
        if (url.pathname === "/api/review/clean") {
          return json(res, 200, { ok: true, state: cleanRuns(repo, session) });
        }
      } catch (err: any) {
        return json(res, 200, {
          ok: false,
          code: String(err?.code ?? "failed"),
          error: String(err?.message ?? err).slice(0, 300),
        });
      }
      return fail(res, 404, "not_found", "没有这个接口");
    }

    // 弹窗里那个「⧗ Fetch origin」。D240: 公网 / 局域网同样能发起；gitFetch 自己仍带
    // 45 秒超时与 GIT_TERMINAL_PROMPT=0 / GIT_ASKPASS=echo / credential.interactive=never 三件套。
    if (url.pathname === "/api/git/fetch" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      const dir = String(body?.dir ?? "").trim();
      if (!dir) return fail(res, 400, "dir_empty", "dir 不能为空");
      if (!path.isAbsolute(dir)) return fail(res, 400, "dir_not_absolute", "dir 必须是绝对路径");
      try {
        return json(res, 200, { ok: true, ...(await gitFetch(dir)) });
      } catch (err: any) {
        // gitFetch 的失败走 Object.assign(…, {code:"fetch_failed"})，和 GitHistoryError 是两种错，统一取 code 再兜一层。
        const code = err instanceof GitHistoryError ? err.code : (err?.code ?? "fetch_failed");
        return json(res, 200, { ok: false, code, error: String(err?.message ?? err).slice(0, 300) });
      }
    }

    // D235: 分支操作工作台。D240: 不再按 publicReq / 回环地址分流 —— cookie 闸（上面 `ok`）
    // 是唯一边界，登录后的公网隧道与局域网访客和本机同样能读状态、执行白名单动词。
    if (
      url.pathname.startsWith("/api/git/") &&
      [
        "/api/git/state",
        "/api/git/refs",
        "/api/git/diff",
        "/api/git/op",
        "/api/git/probe",
        "/api/git/commit",
        "/api/git/commit-file",
      ].includes(url.pathname) &&
      req.method === "POST"
    ) {
      const body = await readBody(req).catch(() => ({}));
      const dir = String(body?.dir ?? "").trim();
      if (!dir) return fail(res, 400, "dir_empty", "dir 不能为空");
      if (!path.isAbsolute(dir)) return fail(res, 400, "dir_not_absolute", "dir 必须是绝对路径");
      try {
        // #392 目录与仓库：展开一层时批量问「哪些直接子目录自己是仓库」。只读，公网 / 局域网同样可问。
        if (url.pathname === "/api/git/probe") {
          return json(res, 200, await probeChildren(dir, body?.names, { fresh: body?.fresh === true }));
        }
        if (url.pathname === "/api/git/state") return json(res, 200, await gitState(dir));
        if (url.pathname === "/api/git/refs") return json(res, 200, await gitRefs(dir));
        if (url.pathname === "/api/git/diff") {
          return json(
            res,
            200,
            await gitDiff(
              dir,
              String(body?.base ?? ""),
              String(body?.target ?? "HEAD"),
              String(body?.commit ?? ""),
              body?.worktree === true,
            ),
          );
        }
        // D289: 历史里点一行 → 提交详情小窗。两个都只读：一个给清单，一个给单文件并排内容。
        // 分开的理由：详情要是直接复用 gitDiff(commit)，几十个文件就是上百次 `git show ref:path`。
        if (url.pathname === "/api/git/commit") {
          return json(res, 200, await gitCommitDetail(dir, String(body?.sha ?? "")));
        }
        if (url.pathname === "/api/git/commit-file") {
          return json(
            res,
            200,
            await gitCommitFile(
              dir,
              String(body?.sha ?? ""),
              String(body?.path ?? ""),
              String(body?.old ?? ""),
              Number(body?.from ?? 0),
            ),
          );
        }
        const id = String(body?.id ?? "").trim();
        const params = (
          body?.params && typeof body.params === "object" && !Array.isArray(body.params) ? body.params : {}
        ) as GitOpParams;
        if (!id) return fail(res, 400, "op_id_empty", "操作 id 不能为空");
        return json(res, 200, await executeGitOp(dir, id, params));
      } catch (err: any) {
        const code = err?.code ?? "op_failed";
        return json(res, 200, { ok: false, code, error: String(err?.message ?? err).slice(0, 300) });
      }
    }

    // Ctrl+V of a file copied in Explorer: the page gets bytes only, so read the real path here.
    // Over the tunnel this machine's clipboard is not the visitor's, so refuse.
    if (url.pathname === "/api/clipboard-files" && req.method === "GET") {
      if (publicReq) return fail(res, 403, "clipboard_public", "通过公网访问时读不到你电脑的剪贴板");
      try {
        return json(res, 200, { paths: await clipboardFiles() });
      } catch (err: any) {
        return fail(res, 500, "clipboard_read_failed", `读不了剪贴板：${String(err?.message ?? err).slice(0, 200)}`);
      }
    }

    // An image picked in the file browser gets attached, not referenced by path.
    // #509：提交记录包之前，桥侧算截图的 name / size / sha256（浏览器不读盘、也不该把整张图读进来算哈希）。
    if (url.pathname === "/api/notes/measure" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      const paths = Array.isArray(body?.paths) ? body.paths.map((x: unknown) => String(x)) : [];
      try {
        return json(res, 200, { shots: await describeShots(paths) });
      } catch (err: any) {
        return json(res, 400, { error: String(err?.message ?? err) });
      }
    }
    if (url.pathname === "/api/image" && req.method === "GET") {
      try {
        const img = readAttachableImage(url.searchParams.get("path") ?? "");
        res.writeHead(200, {
          "content-type": img.mime,
          "content-length": String(img.data.length),
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        });
        res.end(img.data);
        return;
      } catch (err: any) {
        return json(res, 400, { error: String(err?.message ?? err) });
      }
    }

    if (url.pathname === "/api/preview" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      const sessionId = String(body.sessionId ?? "");
      const where = sessions.locate(sessionId);
      if (!where) return fail(res, 404, "session_not_found", "找不到这个会话");
      const raw = String(body.path ?? "");
      // #462：「查看技能」递过来的是名字（`skill:<名字>`），不是路径 —— 只有这个口子认这个前缀。
      // open_preview 工具口不认（它先自己 resolve 一遍去做 D190 的信任检查，认了就能绕过那道检查）。
      const bySkill = isSkillPreviewPath(raw);
      try {
        const info = bySkill ? openSkillPreview(where, raw, previewPins()) : openPreview(where, raw, previewPins());
        // 公网不读表内容（US 46）：xlsx 与 csv/tsv 的字节都不给；.xls/.ods 走二进制分支本就只给「用默认程序打开」，open 已另拒。
        const ext = path.extname(info.abs).toLowerCase();
        if (publicReq && (info.kind === "sheet" || ext === ".csv" || ext === ".tsv")) {
          return fail(res, 403, "sheet_public", "通过公网访问时不提供表格内容，回本机操作");
        }
        // D209：演示文稿内容也不从公网给（与表格同一条隐私口径，演示稿比表格更不该外泄）。
        if (publicReq && info.kind === "slides") {
          return fail(res, 403, "slides_public", "通过公网访问时不提供演示文稿内容，回本机操作");
        }
        // 页数与本机能不能转：提前告诉页面，别让它点开就开始轮询一个注定失败的转换。
        if (info.kind === "slides") info.slides = { pages: await countSlides(info.abs), engine: slidesAvailable() };
        // 公网也不泄本机绝对路径（US 46 延伸）：binary 分支（.xls/.ods/加密包）内容与 open 都已拒，路径一并抹掉。
        // PDF 现在有自己的 kind（浏览器内嵌看），路径同样不给。
        if (
          publicReq &&
          (info.kind === "binary" || info.kind === "pdf" || info.kind === "video" || info.kind === "audio")
        )
          info.abs = "";
        // #462：技能目录也不往公网递 —— abs 是 `<用户的技能根>/<名字>/SKILL.md`，root 是它所在那层；
        // 页面留着 `skill:<名字>` 就能刷新重开（`v.info.abs || path`）。
        if (publicReq && bySkill) {
          info.abs = "";
          info.root = "";
        }
        // Text files opened here become writable for this session (D50).
        rememberEditable(sessionId, info);
        return json(res, 200, info);
      } catch (err: any) {
        return json(res, 400, { error: String(err?.message ?? err) });
      }
    }

    // D208: 产物弹窗的数据。页面把自己重放历史时收到的 write/edit 路径递过来（最近写的在前），
    // 桥负责解析、查基线、算行数；路径来自已登录页面，读盘本身不超过 /api/preview 已有的能力。
    if (url.pathname === "/api/artifacts/list" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      const sessionId = String(body.sessionId ?? "");
      const where = sessions.locate(sessionId);
      if (!where) return fail(res, 404, "session_not_found", "找不到这个会话");
      const raw = Array.isArray(body.items) ? body.items : [];
      const items = raw
        .filter((it: any) => it && typeof it.path === "string")
        .slice(0, 500)
        .map((it: any) => ({
          path: String(it.path),
          tool: String(it.tool ?? "write"),
          writes: Number(it.writes) || 1,
          // D275：交付工具（open_preview）记下的行，没有基线时要说「脚本产物」而不是「桥没在运行」。
          ...(it.delivered === true ? { delivered: true } : {}),
          ...(it.mentioned === true ? { mentioned: true } : {}),
        }));
      try {
        return json(res, 200, await listArtifacts(sessionId, where.cwd, items, { startedAt: where.startedAt }));
      } catch (err: any) {
        log(`artifacts.list failed: ${String(err?.message ?? err)}`);
        return fail(res, 500, "artifacts_failed", "读不了这个会话的产物");
      }
    }

    if (url.pathname === "/api/artifacts/diff" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      const sessionId = String(body.sessionId ?? "");
      const where = sessions.locate(sessionId);
      if (!where) return fail(res, 404, "session_not_found", "找不到这个会话");
      try {
        // 没基线不是错误，是答案的一种（D208）：200 + reason，页面用 diffReasonText 说人话。
        return json(res, 200, await diffArtifact(sessionId, where.cwd, String(body.path ?? "")));
      } catch (err: any) {
        return fail(res, 400, "artifacts_diff", String(err?.message ?? err));
      }
    }

    // D166: spreadsheet reads. The page only ever sends the grant token from /api/preview; the
    // bridge resolves the path itself, refuses a file whose mtime moved, and returns one row window.
    if (url.pathname === "/api/sheet/meta" && req.method === "POST") {
      if (publicReq) return fail(res, 403, "sheet_public", "通过公网访问时不提供表格内容，回本机操作");
      const body = await readBody(req).catch(() => ({}));
      const grant = await resolveSheetGrant(res, String(body.token ?? ""));
      if (!grant) return;
      try {
        return json(res, 200, await readSheetMeta(grant.abs));
      } catch (err: any) {
        return fail(res, 400, String(err?.code ?? ""), String(err?.message ?? err));
      }
    }

    if (url.pathname === "/api/sheet/window" && req.method === "POST") {
      if (publicReq) return fail(res, 403, "sheet_public", "通过公网访问时不提供表格内容，回本机操作");
      const body = await readBody(req).catch(() => ({}));
      const num = (v: unknown): number | null => (Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : null);
      const r0 = num(body.r0);
      const r1 = num(body.r1);
      const c0 = num(body.c0);
      const c1 = num(body.c1);
      if (r0 === null || r1 === null || c0 === null || c1 === null) {
        return fail(res, 400, "sheet_range", "缺少行区间");
      }
      const grant = await resolveSheetGrant(res, String(body.token ?? ""));
      if (!grant) return;
      try {
        return json(res, 200, await readSheetWindow(grant.abs, String(body.sheet ?? ""), r0, r1, c0, c1));
      } catch (err: any) {
        return fail(res, 400, String(err?.code ?? ""), String(err?.message ?? err));
      }
    }

    // #432：把编辑过的格子写回原文件。mtime 还是预览时那一个才写，否则让用户重开。
    if (url.pathname === "/api/sheet/edit" && req.method === "POST") {
      if (publicReq) return fail(res, 403, "sheet_public", "通过公网访问时不提供表格内容，回本机操作");
      const body = await readBody(req).catch(() => ({}));
      const token = String(body.token ?? "");
      const grant = await resolveSheetGrant(res, token);
      if (!grant) return;
      const ops = Array.isArray(body.ops) ? (body.ops as EditOp[]).slice(0, 20000) : [];
      if (!ops.length) return fail(res, 400, "sheet_edit_empty", "没有要保存的改动");
      try {
        const out = await saveSheetBook(grant.abs, String(body.sheet ?? ""), ops, grant.mtimeMs);
        // 存完文件就是新版了：刷新凭据的 mtime，接着编辑/翻页都还能用。
        registerFileGrant(token, grant.abs, out.mtime);
        return json(res, 200, out);
      } catch (err: any) {
        return fail(res, 400, String(err?.code ?? "sheet_write"), String(err?.message ?? err));
      }
    }

    // #434：合并 / 插入删除行列 / 排序 —— 要动整张表的坐标，所以单独一条，立刻落盘。
    if (url.pathname === "/api/sheet/struct" && req.method === "POST") {
      if (publicReq) return fail(res, 403, "sheet_public", "通过公网访问时不提供表格内容，回本机操作");
      const body = await readBody(req).catch(() => ({}));
      const token = String(body.token ?? "");
      const grant = await resolveSheetGrant(res, token);
      if (!grant) return;
      const op = (body.op ?? null) as StructOp | null;
      const known = [
        "merge",
        "unmerge",
        "insRow",
        "delRow",
        "insCol",
        "delCol",
        "sort",
        "filter",
        "clearCf",
        "colWidth",
        "rowHeight",
      ];
      if (!op || !known.includes(String(op.t))) return fail(res, 400, "sheet_struct", "不认识的表结构改动");
      try {
        const out = await saveSheetStruct(grant.abs, String(body.sheet ?? ""), op, grant.mtimeMs);
        registerFileGrant(token, grant.abs, out.mtime);
        return json(res, 200, out);
      } catch (err: any) {
        return fail(res, 400, String(err?.code ?? "sheet_write"), String(err?.message ?? err));
      }
    }

    // #107：查找走服务端。前端只拿着一个可视窗口，整表搜不了；这里也只回坐标。
    if (url.pathname === "/api/sheet/find" && req.method === "POST") {
      if (publicReq) return fail(res, 403, "sheet_public", "通过公网访问时不提供表格内容，回本机操作");
      const body = await readBody(req).catch(() => ({}));
      const grant = await resolveSheetGrant(res, String(body.token ?? ""));
      if (!grant) return;
      try {
        return json(res, 200, await findSheet(grant.abs, String(body.sheet ?? ""), String(body.q ?? "")));
      } catch (err: any) {
        return fail(res, 400, String(err?.code ?? ""), String(err?.message ?? err));
      }
    }

    // #427: 表里的图片（drawing 锚点 + media 字节）。前端 <img src> 直接指过来，
    // 凭据还是 /api/preview 发的那一个；id 只认这张表 meta 里登记过的。
    if (url.pathname === "/api/sheet/media" && req.method === "GET") {
      if (publicReq) return fail(res, 403, "sheet_public", "通过公网访问时不提供表格内容，回本机操作");
      const grant = await resolveSheetGrant(res, url.searchParams.get("token") ?? "");
      if (!grant) return;
      try {
        const media = await readSheetMedia(
          grant.abs,
          url.searchParams.get("sheet") ?? "",
          url.searchParams.get("id") ?? "",
        );
        res.writeHead(200, {
          "content-type": media.type,
          "content-length": String(media.bytes.byteLength),
          "cache-control": "private, max-age=600",
          "x-content-type-options": "nosniff",
        });
        res.end(Buffer.from(media.bytes));
        return;
      } catch (err: any) {
        return fail(res, 404, String(err?.code ?? "sheet_media_missing"), String(err?.message ?? err));
      }
    }

    // #112: the page view is a PDF LibreOffice lays out once per path+mtime. Two-stage contract
    // (spec): POST returns a `ready` | `pending` id and kicks conversion off in the background; GET
    // streams the finished bytes. Deliberately NOT /raw — that route stamps `content-security-policy:
    // sandbox`, which blanks the browser PDF viewer. No sandbox here.
    if (url.pathname === "/api/sheet/pdf" && req.method === "POST") {
      if (publicReq) return fail(res, 403, "sheet_public", "通过公网访问时不提供表格内容，回本机操作");
      const body = await readBody(req).catch(() => ({}));
      const grant = await resolveSheetGrant(res, String(body.token ?? ""));
      if (!grant) return;
      try {
        return json(res, 200, await sheetPdfStatus(grant.abs, grant.mtimeMs, body.retry === true));
      } catch (err: any) {
        const code = String(err?.code ?? "") || "sheet_pdf_failed";
        return fail(res, code === "sheet_pdf_soffice" ? 503 : 502, code, String(err?.message ?? err));
      }
    }

    if (url.pathname === "/api/sheet/pdf" && req.method === "GET") {
      if (publicReq) return fail(res, 403, "sheet_public", "通过公网访问时不提供表格内容，回本机操作");
      const grant = await resolveSheetGrant(res, url.searchParams.get("token") ?? "");
      if (!grant) return;
      const id = url.searchParams.get("id") ?? "";
      // 只有这张凭据能换出这个 id 对应的 PDF，别人拿不到。
      if (id !== sheetPdfKey(grant.abs, grant.mtimeMs))
        return fail(res, 404, "sheet_pdf_gone", "页面视图已失效，请重新生成");
      try {
        const pdf = await sheetPdfFile(id);
        if (!pdf) {
          // 还在转：让前端继续轮询状态端点，别把这条请求吊 180 秒。
          res.writeHead(202, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
          res.end("页面视图还在生成");
          return;
        }
        const size = (await fs.promises.stat(pdf.file)).size;
        res.writeHead(200, {
          "content-type": "application/pdf",
          "content-length": String(size),
          "content-disposition": 'inline; filename="page-view.pdf"',
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        });
        fs.createReadStream(pdf.file).pipe(res);
        return;
      } catch (err: any) {
        const code = String(err?.code ?? "") || "sheet_pdf_failed";
        return fail(res, code === "sheet_pdf_soffice" ? 503 : 502, code, String(err?.message ?? err));
      }
    }

    // D209: 幻灯片翻页的 PDF（PowerPoint 无窗口导出）。和 /api/sheet/pdf 同一套两阶段契约
    // （POST 起转换/查状态，GET 拿字节），也同样**不能**走 /raw —— 那里的 `content-security-policy:
    // sandbox` 会让浏览器内建 PDF 查看器白屏（D166 踩过）。
    if (url.pathname === "/api/slides/pdf" && req.method === "POST") {
      if (publicReq) return fail(res, 403, "slides_public", "通过公网访问时不提供演示文稿内容，回本机操作");
      const body = await readBody(req).catch(() => ({}));
      const grant = await resolveSheetGrant(res, String(body.token ?? ""));
      if (!grant) return;
      try {
        return json(res, 200, await slidesPdfStatus(grant.abs, grant.mtimeMs, body.retry === true));
      } catch (err: any) {
        const code = String(err?.code ?? "") || "slides_pdf_failed";
        return fail(res, code === "slides_pdf_powerpoint" ? 503 : 502, code, String(err?.message ?? err));
      }
    }

    if (url.pathname === "/api/slides/pdf" && req.method === "GET") {
      if (publicReq) return fail(res, 403, "slides_public", "通过公网访问时不提供演示文稿内容，回本机操作");
      const grant = await resolveSheetGrant(res, url.searchParams.get("token") ?? "");
      if (!grant) return;
      const id = url.searchParams.get("id") ?? "";
      // 只有这张凭据能换出这个 id 对应的 PDF。
      if (id !== slidesPdfKey(grant.abs, grant.mtimeMs)) {
        return fail(res, 404, "slides_pdf_gone", "幻灯片视图已失效，请重新生成");
      }
      try {
        const pdf = await slidesPdfFile(id);
        if (!pdf) {
          // 还在转：让前端继续轮询状态端点，不要挂住这条请求。
          res.writeHead(202, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
          res.end("幻灯片还在生成");
          return;
        }
        const size = (await fs.promises.stat(pdf.file)).size;
        res.writeHead(200, {
          "content-type": "application/pdf",
          "content-length": String(size),
          "content-disposition": 'inline; filename="slides.pdf"',
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        });
        fs.createReadStream(pdf.file).pipe(res);
        return;
      } catch (err: any) {
        const code = String(err?.code ?? "") || "slides_pdf_failed";
        return fail(res, code === "slides_pdf_powerpoint" ? 503 : 502, code, String(err?.message ?? err));
      }
    }

    // The file explorer's save: only paths /api/preview handed out as text may be written.
    if (url.pathname === "/api/save" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      const sessionId = String(body.sessionId ?? "");
      if (!sessions.locate(sessionId)) return fail(res, 404, "session_not_found", "找不到这个会话");
      try {
        const out = savePreviewFile(sessionId, body);
        log(`save ${out.path} (${out.size} bytes) from ${sessionId.slice(0, 8)}`);
        return json(res, 200, out);
      } catch (err: any) {
        const status = Number(err?.status) || 400;
        return json(res, status, { error: String(err?.message ?? err) });
      }
    }

    /* ── D245 预览里的翻译对照 ──────────────────────────────────────────
     * 译文不进仓库：缓存在状态目录（`statePath("translate", …)`）。翻译跑在独立的 pi 子进程里，
     * 不占当前会话的上下文；写回原文必须走 /sync + /apply，且只改人改过的那几块。
     */
    const trFail = (res: http.ServerResponse, err: any) => {
      const status = Number(err?.status) || 400;
      return fail(res, status, String(err?.code ?? "translate_failed"), String(err?.message ?? err));
    };
    /** 会话 + 路径 → 可翻译的文本文件。公网一律不给：译文也是内容。 */
    const trFile = (body: any) => {
      const sessionId = String(body.sessionId ?? "");
      const where = sessions.locate(sessionId);
      if (!where) throw Object.assign(new Error("找不到这个会话"), { status: 404, code: "session_not_found" });
      const abs = resolvePreviewPath(where, String(body.path ?? ""));
      const kind = kindOf(abs);
      if (kind !== "markdown" && kind !== "text") {
        throw Object.assign(new Error("预览里的翻译只支持 Markdown 和纯文本"), { status: 400, code: "translate_kind" });
      }
      const st = fs.statSync(abs);
      if (!st.isFile()) throw Object.assign(new Error(`不是文件：${abs}`), { status: 400, code: "translate_kind" });
      if (st.size > MAX_TRANSLATE_BYTES) {
        const kb = Math.round(st.size / 1024);
        throw Object.assign(new Error(`文件 ${kb} KB，超过 ${MAX_TRANSLATE_BYTES / 1024} KB 就不在预览里翻了`), {
          status: 400,
          code: "translate_too_large",
        });
      }
      return { sessionId, where, abs, st };
    };

    if (url.pathname === "/api/translate/doc" && req.method === "POST") {
      if (publicReq) return fail(res, 403, "translate_public", "通过公网访问时不提供翻译，回本机操作");
      const body = await readBody(req).catch(() => ({}));
      try {
        const { abs, st } = trFile(body);
        const lang = isTrLang(body.lang) ? body.lang : null;
        if (!lang) return fail(res, 400, "translate_lang", `不支持的语言：${String(body.lang ?? "")}`);
        const doc = readDoc(abs, lang);
        const stale = !doc || Math.abs(doc.mtime - st.mtimeMs) > 0.5 || doc.size !== st.size;
        return json(res, 200, {
          doc,
          stale,
          langs: TR_LANGS,
          mtime: st.mtimeMs,
          size: st.size,
          job: translateJobs.active(abs, lang),
          prefs: readTrPrefs(),
          defaultModel: trDefaultModel(),
        });
      } catch (err: any) {
        return trFail(res, err);
      }
    }

    // 默认用哪个模型翻（D245）：只存本机偏好，跟具体文件无关。
    if (url.pathname === "/api/translate/prefs" && (req.method === "GET" || req.method === "POST")) {
      if (publicReq) return fail(res, 403, "translate_public", "通过公网访问时不提供翻译，回本机操作");
      try {
        // GET 只读（设置页打开时看一眼）；POST 带 `model` / `concurrency` 就写，都不带就只回显。
        const body = req.method === "POST" ? await readBody(req).catch(() => ({})) : {};
        const wants = typeof body.model === "string" || typeof body.concurrency === "number";
        const prefs = wants
          ? writeTrPrefs({
              model: typeof body.model === "string" ? body.model : undefined,
              concurrency: typeof body.concurrency === "number" ? body.concurrency : undefined,
            })
          : readTrPrefs();
        return json(res, 200, { prefs, defaultModel: trDefaultModel() });
      } catch (err: any) {
        return trFail(res, err);
      }
    }

    if (url.pathname === "/api/translate/start" && req.method === "POST") {
      if (publicReq) return fail(res, 403, "translate_public", "通过公网访问时不提供翻译，回本机操作");
      const body = await readBody(req).catch(() => ({}));
      try {
        const { where, abs, st } = trFile(body);
        const lang = isTrLang(body.lang) ? body.lang : null;
        if (!lang) return fail(res, 400, "translate_lang", `不支持的语言：${String(body.lang ?? "")}`);
        const provider = String(body.provider ?? "").trim();
        const model = String(body.model ?? "").trim();
        if (!provider || !model) return fail(res, 400, "translate_model", "先选一个模型");
        const { text } = readTextFile(abs);
        if (!text.trim()) return fail(res, 400, "translate_empty", "这个文件是空的");
        // 同一个模型下「更新」只补翻变了的节；换了模型就整篇重来（不同模型的译文不该混在一起）。
        const cached = readDoc(abs, lang);
        const reuse = !!cached && cached.provider === provider && cached.model === model && body.force !== true;
        const fast = await sessions.modelsFast().catch(() => []);
        const run = {
          cli: resolvePi().cli,
          cwd: where.cwd,
          lang,
          provider,
          model,
          fast: fast.some((m) => m.provider === provider && m.id === model),
        };
        const job = translateJobs.start({
          text,
          abs,
          rel: String(body.path ?? ""),
          lang,
          run,
          runner: runPiTranslate,
          keep: reuse ? cached.sections : [],
          // D392：同时翻几块。旋钮在设置 → 预览与翻译，存本机 prefs。
          limit: readTrPrefs().concurrency,
          // D392 修订：视口优先。页面传 `at`（0–1 的滚动位置），这里换成节号 ——
          // 客户端不需要知道桥怎么切节，只要报「我大概看到哪儿了」。
          from: startFrom(body, text),
        });
        translateJobs.stamp(job.id, st.mtimeMs, st.size);
        log(`translate ${path.basename(abs)} → ${lang} via ${provider}/${model}${reuse ? " (update)" : ""}`);
        return json(res, 200, { job });
      } catch (err: any) {
        return trFail(res, err);
      }
    }

    if (url.pathname === "/api/translate/job" && req.method === "GET") {
      const job = translateJobs.get(url.searchParams.get("id") ?? "");
      if (!job) return fail(res, 404, "translate_job", "这个翻译任务已经不在表里了");
      return json(res, 200, { job });
    }

    if (url.pathname === "/api/translate/cancel" && req.method === "POST") {
      if (publicReq) return fail(res, 403, "translate_public", "通过公网访问时不提供翻译，回本机操作");
      const body = await readBody(req).catch(() => ({}));
      return json(res, 200, { ok: translateJobs.cancel(String(body.id ?? "")) });
    }

    // 手改译文只落在缓存里（`out` 与机器基线 `gen` 分开存），所以随时能看出「哪几节是人改的」。
    if (url.pathname === "/api/translate/save" && req.method === "POST") {
      if (publicReq) return fail(res, 403, "translate_public", "通过公网访问时不提供翻译，回本机操作");
      const body = await readBody(req).catch(() => ({}));
      try {
        const { abs } = trFile(body);
        const lang = isTrLang(body.lang) ? body.lang : null;
        if (!lang) return fail(res, 400, "translate_lang", `不支持的语言：${String(body.lang ?? "")}`);
        if (typeof body.text !== "string") return fail(res, 400, "translate_text", "译文必须是字符串");
        const doc = readDoc(abs, lang);
        if (!doc) return fail(res, 404, "translate_doc", "还没有译文，先翻一次");
        const cuts = splitSections(body.text);
        if (cuts.length !== doc.sections.length) {
          return fail(
            res,
            400,
            "translate_shape",
            `译文的分节对不上了：原文 ${doc.sections.length} 节，现在 ${cuts.length} 节。标题行别删，不然同步回原文没法定位`,
          );
        }
        const next: TrSection[] = doc.sections.map((sec, i) => ({ ...sec, out: cuts[i] }));
        const out = { ...doc, sections: next };
        writeDoc(out);
        translateJobs.patch(abs, lang, next);
        return json(res, 200, { doc: out });
      } catch (err: any) {
        return trFail(res, err);
      }
    }

    /* 同步回原文分两步：/sync 只算（调模型、给差异），/apply 才写盘。
     * 中间那份待写内容留在桥的内存里，页面拿不到全文，也就没法把别的内容塞进写路径。 */

    if (url.pathname === "/api/translate/sync" && req.method === "POST") {
      if (publicReq) return fail(res, 403, "translate_public", "通过公网访问时不提供翻译，回本机操作");
      const body = await readBody(req).catch(() => ({}));
      try {
        const { where, abs, st } = trFile(body);
        const lang = isTrLang(body.lang) ? body.lang : null;
        if (!lang) return fail(res, 400, "translate_lang", `不支持的语言：${String(body.lang ?? "")}`);
        const doc = readDoc(abs, lang);
        if (!doc) return fail(res, 404, "translate_doc", "还没有译文，先翻一次");
        if (doc.sections.every((sec) => sec.out === sec.gen))
          return fail(res, 400, "translate_clean", "译文还没改过，没有要同步的内容");
        const provider = String(body.provider ?? doc.provider).trim();
        const model = String(body.model ?? doc.model).trim();
        const fast = await sessions.modelsFast().catch(() => []);
        const run = {
          cli: resolvePi().cli,
          cwd: where.cwd,
          lang,
          provider,
          model,
          fast: fast.some((m) => m.provider === provider && m.id === model),
        };
        const plan = await planSync(doc, run, runPiTranslate);
        const file = readTextFile(abs);
        const applied = applySync(file.text, plan.edits);
        if (!applied.applied.length) {
          const why = plan.warnings.slice(0, 3).join("；") || "原文已经变了，找不到要改的那一块";
          return fail(res, 400, "translate_sync_empty", `一处也没写回去：${why}`);
        }
        dropStaleApplies();
        const id = randomUUID();
        pendingApply.set(id, {
          abs,
          lang,
          mtime: st.mtimeMs,
          size: st.size,
          text: applied.text,
          enc: file.enc,
          bom: file.bom,
          at: Date.now(),
        });
        // 页面只给个「改了哪几块」的预览：整篇 before/after 可能有几百 KB，没必要来回搬。
        const clip = (t: string): string => {
          const lines = t.split("\n");
          const kept = lines.length > 8 ? [...lines.slice(0, 8), "…"] : lines;
          const one = kept.join("\n");
          return one.length > 800 ? `${one.slice(0, 800)}…` : one;
        };
        return json(res, 200, {
          id,
          edits: applied.applied.length,
          missing: applied.missing.length,
          warnings: plan.warnings,
          preview: applied.applied.slice(0, 20).map((e) => ({ before: clip(e.before), after: clip(e.after) })),
        });
      } catch (err: any) {
        return trFail(res, err);
      }
    }

    if (url.pathname === "/api/translate/apply" && req.method === "POST") {
      if (publicReq) return fail(res, 403, "translate_public", "通过公网访问时不提供翻译，回本机操作");
      const body = await readBody(req).catch(() => ({}));
      const plan = pendingApply.get(String(body.id ?? ""));
      if (!plan) return fail(res, 404, "translate_apply", "这次同步已经过期了，重新点一次「同步」");
      try {
        const st = fs.statSync(plan.abs);
        if (Math.abs(st.mtimeMs - plan.mtime) > 0.5 || st.size !== plan.size) {
          return fail(res, 409, "translate_conflict", "文件在你同步期间被改过了，重新点一次「同步」");
        }
        // 写前留一份原文备份：同步是机器改人的文件，比手动保存更该能退回去。
        const bak = statePath("translate", "backup", `${path.basename(plan.abs)}.${Date.now()}.bak`);
        fs.mkdirSync(path.dirname(bak), { recursive: true });
        fs.copyFileSync(plan.abs, bak);
        writeTextFile(plan.abs, plan.text, plan.enc, plan.bom);
        pendingApply.delete(String(body.id ?? ""));
        const after = fs.statSync(plan.abs);
        // 写回之后原文就是这份译文里「有改动的地方」了：把缓存里的 src 换成新原文，gen 归到当前
        // 译文。不更新的话对照页左边还挂着翻译那一刻的快照，用户看到的是「提示写回了，左边没变」。
        const doc = readDoc(plan.abs, plan.lang);
        if (doc) {
          const cuts = cutSections(plan.text);
          let note = "";
          if (cuts.length === doc.sections.length) {
            const next = doc.sections.map((sec, i) => ({
              heading: cuts[i].heading,
              src: cuts[i].text,
              gen: sec.out,
              out: sec.out,
            }));
            writeDoc({ ...doc, mtime: after.mtimeMs, size: after.size, sections: next });
            translateJobs.patch(plan.abs, plan.lang, next);
          } else {
            // 结构对不齐（模型在写回时多/少写了标题行）：译文按新原文重翻，别拿旧快照冒充。
            note = `写回后分节变了（${doc.sections.length} → ${cuts.length}），译文要重翻一次`;
            writeDoc({ ...doc, mtime: after.mtimeMs, size: after.size, warnings: [...doc.warnings, note] });
          }
        }
        log(`translate sync → ${plan.abs} (backup ${bak})`);
        return json(res, 200, { path: plan.abs, mtime: after.mtimeMs, size: after.size, backup: bak });
      } catch (err: any) {
        return trFail(res, err);
      }
    }

    // D69: reveal a file in the desktop's own file manager. Same trust level as /api/preview (any
    // logged-in page may ask — it can already read the whole disk), but it *acts* on the desktop, so a
    // tunnel visitor is refused outright instead of getting a step-up prompt for it.
    if (url.pathname === "/api/reveal" && req.method === "POST") {
      if (publicReq) return fail(res, 403, "reveal_public", "通过公网访问时不会在你的桌面上打开文件夹，回本机操作");
      const body = await readBody(req).catch(() => ({}));
      const out = revealInFileManager(String(body.path ?? ""));
      log(`reveal ${String(body.path ?? "")} → ${out.ok ? "ok" : out.message}`);
      // Errors carry `{error}` like every other route — api.ts's error path reads that field.
      return out.ok ? json(res, 200, out) : json(res, 400, { error: out.message });
    }

    // D166/#106 出口: hand the previewed workbook to this desktop's own program (Excel). The action
    // happens on the desktop, not in the browser, so a tunnel visitor is refused outright. The path is
    // taken from the grant alone — a page that already read the file still cannot open anything else.
    if (url.pathname === "/api/open" && req.method === "POST") {
      if (publicReq) return fail(res, 403, "open_public", "通过公网访问时不会在你电脑上打开文件，回本机操作");
      const body = await readBody(req).catch(() => ({}));
      const grant = await resolveSheetGrant(res, String(body.token ?? ""));
      if (!grant) return;
      const out = openWithApp(grant.abs);
      log(`open ${grant.abs} → ${out.ok ? "ok" : out.message}`);
      return out.ok ? json(res, 200, out) : json(res, 400, { error: out.message });
    }

    if (url.pathname === "/api/sessions") {
      return json(res, 200, { sessions: sessions.list(), tunnel: tunnel.state });
    }

    // 设置 → 工具 → 上下文洞察：跨会话的 Token / 费用 / 技能 / 工具 / 项目汇总。
    // 读取所有 ctxlog 的聚合，不把逐请求正文搬出桥；解析结果按文件 mtime/size 缓存。
    if (url.pathname === "/api/context/insights" && req.method === "GET") {
      return json(
        res,
        200,
        await collectContextInsight({
          sessions: sessions.list(),
          workspace: sessions.workspaces.snapshot(),
          root: contextLogDir(),
        }),
      );
    }

    if (url.pathname === "/api/session" && req.method === "GET") {
      const id = url.searchParams.get("id");
      if (!id) return json(res, 400, { error: "id required" });
      try {
        return json(res, 200, sessions.snapshot(id));
      } catch (err: any) {
        return json(res, 404, { error: String(err?.message ?? err) });
      }
    }

    // 会话里的一枚图片（点开缩略图）。条目正文里只有 mimeType，字节按条目 id 从会话文件流式读；
    // 刚发出、还没落盘的 `user:N` 气泡由桥内存里那份兜底。
    if (url.pathname === "/api/session/image" && req.method === "GET") {
      const id = url.searchParams.get("id") ?? "";
      const item = url.searchParams.get("item") ?? "";
      const index = Number(url.searchParams.get("n"));
      if (!Number.isInteger(index) || index < 0) return fail(res, 400, "bad_image_index", "图片序号不对");
      if (!sessions.locate(id)) return fail(res, 404, "session_not_found", "找不到这个会话");
      try {
        const img = await sessions.image(id, item, index);
        if (!img) return fail(res, 404, "image_not_found", "这张图片在会话文件里已经找不到了");
        res.writeHead(200, {
          "content-type": img.mimeType,
          "content-length": String(img.data.length),
          // 条目写进文件就不会再变；同一张图重复渲染不必再问一次桥。
          "cache-control": "private, max-age=31536000, immutable",
          "x-content-type-options": "nosniff",
        });
        res.end(img.data);
        return;
      } catch (err: any) {
        return fail(res, 500, "image_read_failed", `读不了这张图片：${String(err?.message ?? err).slice(0, 200)}`);
      }
    }

    // #24 `/export`: the session as pi's own self-contained HTML (`pi --export`, opened in a tab), or the
    // raw JSONL file as a download. Read-only on the session file; works whether or not it is live.
    if (url.pathname === "/api/export" && req.method === "GET") {
      const id = url.searchParams.get("id") ?? "";
      const format = url.searchParams.get("format") === "jsonl" ? "jsonl" : "html";
      const where = id ? sessions.locate(id) : null;
      if (!where?.file || !fs.existsSync(where.file))
        return fail(res, 404, "session_no_file", "这个会话还没有写到磁盘（发过一条消息之后才有文件）");
      const base =
        (sessions.get(id)?.state.name || path.basename(where.file, ".jsonl"))
          .replace(/[\\/:*?"<>|\s]+/g, "_")
          .slice(0, 80) || "session";
      const disposition = (name: string, inline: boolean) =>
        `${inline ? "inline" : "attachment"}; filename="session.${name.split(".").pop()}"; filename*=UTF-8''${encodeURIComponent(name)}`;
      if (format === "jsonl") {
        res.writeHead(200, {
          "content-type": "application/x-ndjson; charset=utf-8",
          "cache-control": "no-store",
          "content-disposition": disposition(`${base}.jsonl`, false),
        });
        fs.createReadStream(where.file).pipe(res);
        return;
      }
      const out = statePath("exports", `${id}.html`);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      const child = spawn(process.execPath, [pi.cli, "--export", where.file, out], {
        cwd: os.homedir(),
        stdio: ["ignore", "ignore", "pipe"],
        windowsHide: true,
      });
      let err = "";
      child.stderr.on("data", (b) => (err = (err + String(b)).slice(-2000)));
      const timer = setTimeout(() => child.kill(), 60_000);
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code !== 0 || !fs.existsSync(out))
          return fail(res, 500, "export_failed", `pi --export 失败（exit ${code}）：${err.trim()}`, { p1: code ?? -1 });
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "content-disposition": disposition(`${base}.html`, url.searchParams.get("download") !== "1"),
        });
        fs.createReadStream(out).pipe(res);
      });
      return;
    }

    // `/changelog` (#26): what is new in the installed pi; `scope=self` is this project's own
    // log (D195), read from `<检出>/CHANGELOG.md` — the two are different documents.
    // #588 `self&unread=1` 是「领取启动时要弹的那一批」：同一个进程只发一次（多标签不重复弹），
    // 领走不等于看过 —— 页面真把 dialog 打开了才 POST `/api/changelog/seen` 落盘。
    if (url.pathname === "/api/changelog" && req.method === "GET") {
      if (url.searchParams.get("scope") === "self") {
        if (url.searchParams.get("unread") === "1")
          return json(res, 200, await takeWhatsnew(Date.now(), whatsnewVeteran));
        // 设置页那一页要的两样（开关与「上次看到」）一起带上：同一个资源，不新开路由（D358）。
        const popup = whatsnewStatus();
        return json(res, 200, {
          ...(await selfChangelog()),
          whatsnewSeen: popup.seenTitle,
          whatsnewEnabled: popup.enabled,
        });
      }
      return json(res, 200, { version: piVersion, text: changelog(pi.cli) });
    }
    // #588 弹窗一打开就写「上次看到哪一批」（D358：已读 = 知道，不是确认）。
    if (url.pathname === "/api/changelog/seen" && req.method === "POST") {
      const seen = markWhatsnewSeen();
      if (!seen.ok) return fail(res, 409, "not-claimed", "这次启动没有派发过未读的更新日志批次");
      return json(res, 200, seen);
    }
    // #588 设置页「更新日志 → 本项目」那一页上的开关。
    if (url.pathname === "/api/changelog/popup" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      return json(res, 200, { ok: true, ...setWhatsnewPopup(body?.enabled !== false) });
    }

    // 本项目需要什么（pi 够不够新、三个扩展在不在）。只读、只问本地 `pi list`，页面每次打开
    // 设置都敢问一遍；真正的安装是 `npm install` 的 postinstall（scripts/bootstrap.mjs）。
    if (url.pathname === "/api/deps" && req.method === "GET") {
      return json(res, 200, await depsReport(pi.cli, piVersion));
    }

    // #25 `@` in the composer: fuzzy file search under the session's cwd (relative paths).
    if (url.pathname === "/api/files" && req.method === "GET") {
      const where = sessions.locate(url.searchParams.get("id") ?? "");
      const cwd = where?.cwd ?? "";
      try {
        if (!cwd || !fs.statSync(cwd).isDirectory())
          return fail(res, 404, "cwd_missing", "会话的工作目录不存在", undefined, { files: [] });
      } catch {
        return fail(res, 404, "cwd_missing", "会话的工作目录不存在", undefined, { files: [] });
      }
      const files = rankFiles(await listFiles(cwd), url.searchParams.get("q") ?? "");
      return json(res, 200, { cwd, files });
    }

    // #38: a bug report exported as zip, downloaded once it is written.
    if (url.pathname === "/api/bugzip" && req.method === "GET") {
      const name = url.searchParams.get("name") ?? "";
      const file = statePath("bug-reports", name);
      if (!/^pi-bug-report-[\w-]+\.zip$/.test(name) || !fs.existsSync(file))
        return fail(res, 404, "report_not_found", "没有这个报告");
      res.writeHead(200, {
        "content-type": "application/zip",
        "cache-control": "no-store",
        "content-disposition": `attachment; filename="${name}"`,
      });
      fs.createReadStream(file).pipe(res);
      return;
    }

    // Diagnostics (#24, the web stand-in for `/debug`): this session's pi stderr log kept by the bridge.
    if (url.pathname === "/api/log" && req.method === "GET") {
      const id = url.searchParams.get("id") ?? "";
      const file = statePath("logs", `${id.replace(/[^\w.-]/g, "")}.log`);
      if (!id || !fs.existsSync(file))
        return fail(res, 404, "no_process_log", "这个会话还没有 pi 进程日志（网页接管过才会有）");
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
      fs.createReadStream(file).pipe(res);
      return;
    }

    if (url.pathname === "/api/push/subscribe" && req.method === "POST") {
      const body = await readBody(req).catch(() => null);
      if (!body?.endpoint || !body?.keys?.p256dh) return json(res, 400, { error: "bad subscription" });
      notifier.addSubscription({ endpoint: body.endpoint, keys: body.keys, createdAt: Date.now(), label: body.label });
      return json(res, 200, { ok: true });
    }

    if (url.pathname === "/api/tunnel" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      if (body.action === "start") {
        if (!tunnelBin) return fail(res, 400, "cloudflared_missing", "没找到 cloudflared");
        tunnel.start();
        return json(res, 200, { tunnel: tunnel.state });
      }
      if (body.action !== "stop") return json(res, 200, { tunnel: tunnel.state });
      // 公网页面点「关掉公网隧道」时，这个请求是**穿过 cloudflared** 才到这里的：回包也得穿回去。
      // 先 stop 的话 cloudflared 当场死掉，浏览器拿到的是 Cloudflare 的 502 HTML，页面只能停在旧状态
      // ——用户看到的就是「点了没反应」。所以先把响应写出去，隔 TUNNEL_STOP_GRACE_MS 再停。
      const off: TunnelState = { ...tunnel.state, status: "off", url: null, error: null, updatedAt: Date.now() };
      json(res, 200, { tunnel: off });
      // 定时器不挂在 `res.end` 的回调上：socket 已经断了的时候那个回调根本不触发，隧道就永远不停
      // （而断掉的 socket 正是公网页面最常见的现场）。晚一点无所谓，不停才是 bug。
      setTimeout(() => tunnel.stop(), TUNNEL_STOP_GRACE_MS).unref?.();
      return;
    }

    if (url.pathname === "/api/notify-test" && req.method === "POST") {
      let test = { title: "pi-web-client 测试", body: "如果你看到这条，通知链路是通的。" };
      if (uiLang === "en") {
        test = { title: "pi-web-client test", body: "If you can read this, push notifications work." };
      } else if (uiLang === "ja") {
        test = { title: "pi-web-client テスト", body: "これが見えていれば、通知は届いています。" };
      }
      const testUrl = publicReq ? (tunnel.state.url ?? "") : `http://127.0.0.1:${cfg.port}`;
      const result = await notifier.notify(test.title, test.body, testUrl, true);
      return json(res, 200, result);
    }

    if (!url.pathname.startsWith("/api/")) return serveStatic(res, url.pathname);
    return json(res, 404, { error: "not found" });
  });

  // ---------------------------------------------------------------- websocket
  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (req, socket, head) => {
    if (!req.url?.startsWith("/ws")) {
      socket.destroy();
      return;
    }
    if (!authorized(req.headers.cookie)) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const client = ws as ClientSocket;
      client.publicReq = isTunnelRequest(req.headers);
      client.stepUntil = client.publicReq ? 0 : Number.MAX_SAFE_INTEGER;
      wss.emit("connection", ws, req);
    });
  });

  /** 升级时记在连接上的两件事：是不是从隧道来的（D215）、首帧要不要按步下发。 */
  type ClientSocket = WebSocket & { publicReq?: boolean; stepUntil?: number };

  /**
   * #218 补：分页只是**隧道上的传输优化**，不是新的存储模型。本机 / 内网连接照旧整段下发 ——
   * 切回会话立刻是完整历史，不用再一页页点「载入更早」；只有穿过 cloudflared 的连接吃分页。
   * `PI_WEB_PAGE_ALL=1` 让本机连接也分页，UI 用例靠它覆盖翻页那条路（见 history-ui / history-paths-ui）。
   */
  const pageAll = process.env.PI_WEB_PAGE_ALL === "1";
  const pagedFor = (client: WebSocket): boolean => pageAll || Boolean((client as ClientSocket).publicReq);

  /**
   * 一帧整页历史按**连接**成形：分页连接是末尾一页，其余整段。`session`（单播）与 `items`（广播）
   * 共用这一处 —— 形状跟着连接走，不跟着会话走，否则同一条会话在两个标签页里只能二选一。
   */
  const frameFor = (client: WebSocket, payload: any): any => {
    if (pagedFor(client) || !payload?.history) return payload;
    if (payload.type !== "session" && payload.type !== "items") return payload;
    const session = sessions.get(String(payload.sessionId ?? ""));
    if (!session) return payload;
    return { ...payload, ...session.frame({ full: true }) };
  };

  /**
   * 一条会话的 `session` 帧：subscribe / claim / create / reload 四条路径共用这一处，
   * `trust` 由调用方补 —— 形状（隧道一页 / 本机整段）交给 `frameFor`（D215）。
   */
  // `ws` 也一样：页面当场建出会话靠的就是这份快照（`this.session`），反查工作区要用它。
  const sessionFrameOf = (snap: { state: { id: string; cwd?: string; ws?: string } }) => ({
    type: "session",
    sessionId: snap.state.id,
    ...snap,
    state: sessions.stateWithWs(snap.state),
  });

  const broadcast = (payload: any) => {
    // 整页帧只会有两种形状（隧道一页 / 本机整段），每份只序列化一次；其余帧所有连接共用一份字节。
    const cache = new Map<"paged" | "full", string>();
    for (const client of wss.clients) {
      if (client.readyState !== WebSocket.OPEN) continue;
      const shaped = frameFor(client as WebSocket, payload);
      const key = shaped === payload ? "paged" : "full";
      let data = cache.get(key);
      if (data === undefined) {
        data = JSON.stringify(shaped);
        cache.set(key, data);
      }
      client.send(data);
    }
  };

  // 评审状态帧只在这里拼：review.get、换脑接回后的 onState 都发同一份，字段不会漏一个。
  const reviewStateFrame = (repo: string, session: string, pinned: string) => ({
    type: "review.state",
    dir: repo,
    pinned,
    // 主检出（`dir` 可能是某条分支的 worktree）：面板判「绝对路径的布局模板是不是建在主检出里」
    // 要用**同一个基准**，不然同一个模板在面板放行、在 `ensureCheckout` 被拒。
    mainCheckout: mainCheckoutOf(repo),
    sessionId: session,
    state: readReviewState(repo, session),
    progresses: reviewProgresses(repo, session),
    cap: MAX_RUNS_PER_SESSION,
  });

  // 评审的执行进程是独立的 detached worker（D446）：进度与收尾都从盘上读，脑只负责转发。
  // 换脑时新脑开机在这里接回上一代留下的 job —— 正在跑的评审不中断。
  setReviewNotify({
    onProgress: (job, progress) =>
      broadcast({ type: "review.progress", dir: job.repo, sessionId: job.session, runId: progress.runId, progress }),
    // D453：「这个会话在跑几条评审」变了就改写会话状态那一格（`touch:false`，不刷左栏时间）。
    // 只有接手过的会话有可写的状态对象；盘上发现、没接手的靠 `sessions.list()` 带上这一格。
    onActive: (session) => sessions.get(session)?.setReviewCount(reviewRunningCount(session)),
    onState: (job) => {
      // 仓库可能在评审期间被删 / 被移走：转发状态不该因此把脑带崩。
      let pinned = "";
      try {
        pinned = effectiveReviewDir(job.repo, job.session).pinned;
      } catch {
        /* 目录没了就当没钉 */
      }
      broadcast(reviewStateFrame(job.repo, job.session, pinned));
    },
  });
  resumeReviewJobs();

  // -------------------------------------------------------------------------
  // 自动评审（D462 / D477）：每一轮两家同评同一份 diff，修完再评，直到一轮里两家都签收。
  //
  // 编排在脑里、状态在盘上（`review/auto/<会话>.json`）：关页面、切会话、换脑都接着跑。
  // 这里只提供「外部世界长什么样」—— 起评审、读进度、跑 git、给会话发话、合并 —— 判定全在
  // `reviewauto.ts` 里（那一份有单测）。
  // -------------------------------------------------------------------------

  /** 一小步 git（短、同步、不碰网络）：拿 HEAD / 工作区脏不脏 / 这一轮改了多少。 */
  const gitOut = (cwd: string, args: string[]): string => {
    try {
      return execFileSync("git", args, { cwd, encoding: "utf8", timeout: 8000, windowsHide: true }).trim();
    } catch {
      return "";
    }
  };

  /**
   * 这个会话里、我们最后一次发进去的那句话之后的一条 assistant 消息（回执与「这一轮有没有报错」都读它）。
   *
   * 定锚看的是**最后一条 user 消息是不是我们发的**，不比时间戳、也不比原文：
   * - 时间戳：会话当时可能还在跑，这条 prompt 是排队 followUp，上一轮那条 assistant 的 `ts`
   *   同样比 promptAt 新 —— 只比时间会把**别人的答复**当成本轮回执；
   * - 原文：会话可能对文本做过归一（trim / 展开 /skill / 去前缀），比不上一整段。
   *
   * 自动评审注入的每一条都以 `[pi-web:auto]` 开头（`fixPrompt` / `mergePrompt` / `nudgeCommit`），
   * 而 prompt 会立刻落成一条 user item —— 换脑重启后它也在盘上，不依赖内存里的「刚发过什么」。
   * 最后一条 user 消息不是我们发的 = 人插话了：那条 assistant 是回人的，不当回执（返回空 → 暂停问人）。
   * 一条 user item 都没有（老会话 / 测试）才退回时间戳。
   */
  const lastAssistant = (sessionId: string, since: string): { text: string; error: string } => {
    const session = sessions.get(sessionId);
    if (!session) return { text: "", error: "" };
    let from = -1;
    let lastUser: { text?: string } | null = null;
    for (let i = session.items.length - 1; i >= 0; i--) {
      const item = session.items[i];
      if (item?.kind !== "user") continue;
      from = i;
      lastUser = item;
      break;
    }
    if (lastUser && !String(lastUser.text ?? "").startsWith(AUTO_MARK)) return { text: "", error: "" };
    for (let i = session.items.length - 1; i > from; i--) {
      const item = session.items[i];
      if (item?.kind !== "assistant") continue;
      if (from < 0 && since && item.ts && item.ts < since) return { text: "", error: "" };
      return { text: String(item.text ?? ""), error: String(item.errorMessage ?? "") };
    }
    return { text: "", error: "" };
  };

  /**
   * 自动评审眼里的一个 PR（判定要用的那几格，REST + checks 在 `autopr.ts`）。
   *
   * 这一层只负责桥里才做得到的两件事：按**会话的工作区**选账号（`.pi/settings.json` 里的
   * githubAccount 跟工作区走，不跟评审仓库根走 —— 会话可能开在子目录，与 `review.auto.start`
   * 里 git 用仓库根不是同一个口径，别「统一」掉），以及把「读不到」翻成一句人话（`autoPrFailure`，带上「按哪个号查的」）。
   */
  const autoPrView = async (
    repo: string,
    pr: number,
    session: string,
  ): Promise<{ view: AutoPrView | null; reason: string }> => {
    let login = "";
    try {
      const gh = await sessionGhAccount(sessions.get(session)?.state.cwd || repo, session);
      login = gh.login;
      return {
        view: await readAutoPr({ dir: repo, pr, token: gh.restToken ?? null, apiBase: githubApiBase() }),
        reason: "",
      };
    } catch (err) {
      // 以前这里是裸的 `catch { return null }`：404 被吞成「读不到」，页面只能猜「gh 没登录」。
      const reason = autoPrFailure(err, login);
      log(`auto-review: 读 PR #${pr} 失败（${repo}）：${reason}`);
      return { view: null, reason };
    }
  };

  const autoHost: AutoHost = {
    async start({ dir, scope, session, model, lang, history, twin }) {
      const gh = await sessionGhAccount(sessions.get(session)?.state.cwd || dir, session);
      const started = startReview({
        dir,
        mode: scope.mode,
        base: scope.base,
        target: scope.target,
        commit: scope.commit,
        pr: scope.pr,
        session,
        ghEnv: gh.env,
        model: model.model,
        provider: model.provider,
        lang,
        auto: true,
        history,
        twin,
      });
      return { runId: started.runId, repo: started.repo };
    },
    findings(repo, session, runId) {
      const run = readReviewState(repo, session).runs.find((r) => r.id === runId);
      return run?.findings ?? null;
    },
    coverage(repo, session, runId) {
      const run = readReviewState(repo, session).runs.find((r) => r.id === runId);
      if (!run) return null;
      const skip = Array.isArray(run.skipped) ? run.skipped : [];
      const missing = skip
        .filter((s) => s?.reason === "not_reported")
        .map((s) => String(s?.path ?? ""))
        .filter(Boolean);
      return {
        total: Number(run.totalFiles) || 0,
        reviewed: Number(run.reviewedFiles) || 0,
        notReported: skip.filter((s) => s?.reason === "not_reported").length,
        missing,
      };
    },
    progress(repo, session, runId) {
      const live = reviewProgresses(repo, session).find((p) => p.runId === runId);
      if (live) {
        return {
          status: live.status,
          findings: live.findings ?? readReviewState(repo, session).runs.find((r) => r.id === runId)?.findings ?? [],
          tokens: live.tokens,
          errorCode: live.errorCode,
          error: live.error,
        };
      }
      const run = readReviewState(repo, session).runs.find((r) => r.id === runId);
      if (!run) return null;
      // 真实 worker 的失败码 / 原文也要带出来，否则自动评审轮次里的「失败原因」永远是空的。
      return {
        status: run.status,
        findings: run.findings ?? [],
        tokens: run.tokens,
        errorCode: run.errorCode,
        error: run.error,
      };
    },
    cancel(repo, session, runId) {
      try {
        cancelReview(repo, session, runId);
      } catch (err: any) {
        log(`auto-review cancel failed: ${String(err?.message ?? err)}`);
      }
    },
    session(id) {
      const session = sessions.get(id);
      if (!session) return null;
      return {
        get running() {
          return session.state.running === true;
        },
        prompt: (text: string) => session.prompt(text, undefined, undefined, "followUp"),
        lastReply: (since: string) => lastAssistant(id, since),
      };
    },
    // 只认名册、不建对象：换脑开机时壳里的会话要过几秒才被认领进来（见 `AutoRunner.resume`）。
    known: (id) => sessions.knownId(id),
    head: (cwd) => gitOut(cwd, ["rev-parse", "HEAD"]),
    subject: (cwd, sha) => gitOut(cwd, ["log", "-1", "--format=%s", sha]),
    dirty: (cwd) => Boolean(gitOut(cwd, ["status", "--porcelain"])),
    diffstat(cwd, from) {
      const text = gitOut(cwd, ["diff", "--shortstat", `${from}..HEAD`]);
      const files = Number(/(\d+)\s+files?\s+changed/.exec(text)?.[1] ?? 0);
      const added = Number(/(\d+)\s+insertions?\(\+\)/.exec(text)?.[1] ?? 0);
      const removed = Number(/(\d+)\s+deletions?\(-\)/.exec(text)?.[1] ?? 0);
      return { files, added, removed };
    },
    async remoteHead(cwd, branch, remote) {
      // `ls-remote --heads <remote> <branch>` 走网络：和 push 同一类，异步、不堵 ws 循环。
      // `remote` 是仓库约定里的推送远端（`conv.remote`）：跟提示词里那句 `git push` 用同一个，
      // 否则「推到 upstream、桥去问 origin」会永远判成没推上去。
      //
      // 输出形如 `<sha>\trefs/heads/<branch>`。三种结果必须分得开（#783 那次误报的根源）：
      //   sha 有值      → 读到了
      //   sha 空 + 无错 → 远端确实没有这条分支
      //   error 有值    → **没读到**（DNS / 代理 / 鉴权 / 超时），不能当成「没推上去」
      // 以前第二、三种都收成空串，`completeFix` 于是拿一次网络抖动去断言「提交没推上去」。
      const res = await new Promise<{ out: string; err: string }>((resolve) => {
        execFile(
          "git",
          ["ls-remote", "--heads", remote || DEFAULT_REMOTE, branch],
          // 20s 就够：这一步只是读一行 sha；给 60s 会让上面那三次重试变成三分钟的挂起。
          { cwd, encoding: "utf8", timeout: 20_000, windowsHide: true, maxBuffer: 1 << 20 },
          (err, stdout, stderr) =>
            resolve({
              out: err ? "" : String(stdout ?? ""),
              // 只留一句，并抹掉 URL 里的凭据 —— 这段字会进面板、状态文件与桥日志。
              err: err ? redactGitError(String(stderr ?? "")) || redactGitError(String(err.message ?? "")) : "",
            }),
        );
      });
      if (res.err) return { sha: "", error: res.err };
      const want = `refs/heads/${branch}`;
      for (const line of res.out.split("\n")) {
        const [sha, ref] = line.trim().split(/\s+/);
        if (ref === want) return { sha: sha ?? "", error: "" };
      }
      return { sha: "", error: "" };
    },
    async prChecks(config, session) {
      const { view, reason } = await autoPrView(config.repo, config.pr, session);
      if (!view) return { ok: false, note: `拿不到这个 PR 的状态：${reason}` };
      return checksGate(view.checks, view.mergeable, view.checksTruncated);
    },
    async prState(config, session) {
      const { view, reason } = await autoPrView(config.repo, config.pr, session);
      if (!view) return { merged: false, note: `拿不到这个 PR 的状态，合没合看不出来：${reason}` };
      return mergeResult(view);
    },
    grant: (session, g) => {
      try {
        writeGrant(session, g);
      } catch (err: any) {
        log(`auto-review grant failed: ${String(err?.message ?? err)}`);
      }
    },
    finish(state, text, marks) {
      for (const m of marks) {
        try {
          markFinding(m.repo, m.key, m.mark, m.session);
        } catch {
          /* 标记失败不该影响结论 */
        }
      }
      try {
        broadcast(reviewStateFrame(state.config.repo, state.session, readReviewPin(state.session)));
      } catch {
        /* 仓库没了 */
      }
      sessions
        .get(state.session)
        ?.notice(text, state.status === "paused" || state.status === "failed" ? "warn" : "info");
      log(`auto-review ${state.status} · ${state.session.slice(0, 8)} · ${text}`);
    },
    emit: (state) => broadcast({ type: "review.auto", sessionId: state.session, state }),
    log: (line) => log(line),
  };

  /**
   * 页面那四颗按钮 → 编排器的一个动作（一张表，别再往下叠三元）。
   * 键是字面量联合：下面 ws 那串 case 里多写一个、这里没填，运行时说出来（以前会静默当「继续」）。
   */
  type AutoAction = "review.auto.stop" | "review.auto.handover" | "review.auto.continue" | "review.auto.skip";
  const AUTO_ACTIONS: Record<AutoAction, (runner: AutoRunner, session: string) => ReturnType<AutoRunner["continue"]>> =
    {
      "review.auto.stop": (runner, session) => runner.stop(session),
      "review.auto.handover": (runner, session) => runner.handOver(session),
      "review.auto.continue": (runner, session) => runner.continue(session),
      "review.auto.skip": (runner, session) => runner.skip(session),
    };

  const autoRunner = new AutoRunner(autoHost);
  // D462：生命周期三把刀问 AutoRunner 要豁免名单；2 倍水位也只暂停编排，不取消当前轮。
  sessions.setAutoReviewLifecycle({
    active: () => autoRunner.runningSessions(),
    pauseForMemory: () => autoRunner.pauseForMemory(),
  });
  setInterval(() => autoRunner.tick(), 800).unref?.();
  const autoResumed = autoRunner.resume();
  if (autoResumed) log(`auto-review resumed ${autoResumed} run(s)`);

  /**
   * GitHub 路由的 ctx。两个入口（回环工具口 / 常规路由）必须是**同一份**映射：壳拿到的 id/cwd
   * 与页面拿到的如果不是一个，就会出现「壳去问了 A 会话、面板读的却是 B」。
   */
  function githubCtx(forPublic: boolean): GithubCtx {
    return {
      publicReq: forPublic,
      send: (frame) => broadcast(frame),
      byLoopbackToken: (token) => {
        const session = sessions.byLoopbackToken(token);
        return session ? { id: session.state.id, cwd: session.state.cwd } : null;
      },
      sessionCwd: (id) => sessions.get(id)?.state.cwd ?? null,
    };
  }

  /** 提醒中心变了就整份广播（列表 ≤ 500 条，整份比增量省心，也不会漂）。 */
  const broadcastReminders = () => broadcast(reminderView());

  /**
   * 记一条提醒并按规则弹吐司。`title` 只给非阻塞类用（审批 / 问卷的标题由页面按界面语言拼，
   * 桥这边给空串 —— 否则英文界面里会冒出中文标题）。
   */
  const recordReminder = (
    kind: Reminder["kind"],
    id: string,
    sessionId: string | undefined,
    sessionName: string,
    body: string,
    title = "",
    url = "",
  ): void => {
    const { reminder, toast } = reminders.add({ id, kind, sessionId, sessionName, body, title, url });
    broadcastReminders();
    if (toast) broadcast({ type: "reminder.toast", reminder });
  };

  // 加班提醒：自己的定时器，不跟着 HTTP 请求走 —— 面板关着、没人点也得能提醒。
  // D349：到点同时广播给开着的本机页面（隧道访客看不到考勤，跳过），页面自己再弹一遍系统通知。
  startReminderLoop({
    notifier,
    url: () => `http://127.0.0.1:${cfg.port}/`,
    log,
    onFire: (title, body) => {
      const data = JSON.stringify({ type: "attendance.reminder", title, body, tag: REMINDER_TAG });
      for (const client of wss.clients) {
        if (client.readyState !== WebSocket.OPEN || (client as ClientSocket).publicReq) continue;
        client.send(data);
      }
    },
  });

  // D321：文件搜索索引（node:sqlite）。一个进程一份，落盘在 state 目录；页面只发查询，不碰磁盘。
  const fileIndex = new FileIndex({ dbFile: statePath("filesearch.db"), log });
  fileIndex.onChange((status) => broadcast({ type: "filesearch.status", status }));

  // D81/D171: the MCP store's ranked index is a walk over hundreds of registry pages. Tell the page
  // when it lands, so the unranked registry results it was shown get replaced without a re-search.
  setIndexListener((idx) => broadcast({ type: "mcp.index", at: idx.at, truncated: Boolean(idx.truncated) }));

  /**
   * D150 · 两段式目录：先用 `-ne` 的快清单把面板填上（1–2 s），带扩展的完整清单落地后再补一次。
   * 只发内容真变了的那一份（`catalogSig`），因为面板开着时用户可能已经在挑模型，拿同一份列表
   * 重画会把挑了一半的选项退回去。失败不再静默成空列表：记日志，并且只有一份都没拿到时才告诉
   * 前端 error（前端据此把「稍等一下」改成「没读出来，点这里重试」）。
   */
  const catalogSigOf = (list: { provider: string; id: string }[]) =>
    list.map((m) => `${m.provider}/${m.id}`).join("\n");
  /**
   * 每条连接各记一份「这条连接已经拿到哪一份目录」。用全局签名会踩一个坑：先连上来的那条（比如刚
   * 建完会话就断开的标签页）把完整清单「吃掉」，之后进来的页面就永远只剩快清单（D150 现场踩到过）。
   * 键必须是 socket 本身：广播时每条连接都会现造一个新的 send 闭包，挂在闭包上等于每次都是新的。
   */
  const sentCatalog = new WeakMap<WebSocket, { sig: string; full: boolean }>();
  /** `resend` = 这条连接明确再要一次（忽略「没变」）；`bustCache` = 连缓存一起作废（用户点了重试）。 */
  const pushCatalog = async (
    socket: WebSocket,
    opts: { resend?: boolean; bustCache?: boolean } = {},
  ): Promise<void> => {
    const target = (payload: unknown) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload));
    };
    const failed: string[] = [];
    const take = (err: unknown) => {
      const message = String((err as any)?.message ?? err);
      failed.push(message);
      log(`catalog: ${message}`);
      return [] as Awaited<ReturnType<typeof sessions.models>>;
    };
    const seen = () => sentCatalog.get(socket);
    const fast = await sessions.modelsFast(opts.bustCache).catch(take);
    const fastSig = fast.length ? catalogSigOf(fast) : "";
    // 已经拿到完整清单的连接别再降级补一份快清单：那会让面板把挑了一半的选项退回去。
    if (fastSig && !seen()?.full && (opts.resend || seen()?.sig !== fastSig)) {
      sentCatalog.set(socket, { sig: fastSig, full: false });
      target({ type: "catalog", models: fast, phase: "fast" });
    }
    const full = await sessions.models(opts.bustCache).catch(take);
    const fullSig = full.length ? catalogSigOf(full) : "";
    if (fullSig) {
      const changed = seen()?.sig !== fullSig;
      sentCatalog.set(socket, { sig: fullSig, full: true });
      if (changed) target({ type: "catalog", models: full, phase: "full" });
    }
    if (!fast.length && !full.length) {
      // 两条都空才推空态。没有异常也必须给个理由，否则面板又只剩「还没加载好」那句。
      target({ type: "catalog", models: [], error: failed[0] ?? "pi 没返回任何模型（可能还没登录任何 provider）" });
    }
    // 一行说清这趟拿到了什么：这次报障最贵的地方就是「界面空着、日志也空着」。
    log(`catalog: fast ${fast.length} / full ${full.length}${failed.length ? ` / 失败 ${failed.join("；")}` : ""}`);
  };
  /** 广播一份新目录：逐条连接各自算「变了没」，否则一次广播只有第一条能收到。 */
  const refreshCatalog = (bustCache: boolean): void => {
    for (const client of wss.clients) void pushCatalog(client as WebSocket, { bustCache });
  };

  // Terminals live in the bridge, not in a connection: a page reload re-attaches and replays output.
  // 有壳时（#813 A）真正起 shell 的是壳：脑只留一个遥控器（RemoteTerminals），换脑不丢终端。
  const terminals: TerminalsLike = process.env.PI_HOST_LINK
    ? new RemoteTerminals({
        onData: (id, data) => broadcast({ type: "term.data", id, data }),
        onExit: (id, code) => broadcast({ type: "term.exit", id, code }),
        onGone: (id) => broadcast({ type: "term.gone", id }),
      })
    : new Terminals({
        onData: (id, data) => broadcast({ type: "term.data", id, data }),
        onExit: (id, code) => broadcast({ type: "term.exit", id, code }),
        onGone: (id) => broadcast({ type: "term.gone", id }),
      });

  // 会话关了，它的管理员授权跟着作废（#816）：中转进程退出，下次要重新授权。
  sessionLifecycle.on("closed", (id: string) => terminals.dropAdmin(id));

  sessions.on("ws", broadcast);
  /**
   * 状态文件读不到：在聊天区说一句。读不到的这次改动不会落盘（见 statefile.ts），但界面上它已经生效了 ——
   * 不吭声就是假成功：用户拖完置顶、重启一看全没了。同一句错只报一次（去重在 StateFile 里）。
   */
  const stateUnreadable = (failure: StateFailure) => {
    const name = path.basename(failure.file);
    log(`state: 读不到 ${failure.file}（${failure.error}）`);
    broadcast({
      type: "notice",
      level: "error",
      code: "state_file_unreadable",
      text: `读不到状态文件 ${name}，这次的改动没有保存`,
      params: { p1: name },
    });
  };
  sessions.manage.onUnreadable = stateUnreadable;
  sessions.workspaces.onUnreadable = stateUnreadable;
  /**
   * D120: the panel stays live without a timer of its own, but only pages that actually asked for
   * the numbers get the tick's broadcast — a 60 s push to every idle tab is nobody's feature.
   */
  const broadcastRuntime = (stats: RuntimeStats) => {
    const data = JSON.stringify({ type: "runtime.stats", ...stats });
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN && (client as any).wantsRuntime) client.send(data);
    }
  };
  sessions.on("runtime", broadcastRuntime);
  /**
   * D91: no Windows / WeChat ping while somebody is looking at a page (visible tab in a focused
   * window); the page reports that over its socket. The service worker checks again on arrival.
   */
  /**
   * D110：推送标题跟界面语言。页面连上 WS 时上报一次（`{type:"lang"}`），这里只留最近一个值，
   * 不落盘 —— bridge 重启就回落中文。正文（审批描述、问题原文）是 pi 产出的，不翻译。
   */
  let uiLang: "zh-Hans" | "en" | "ja" = "zh-Hans";
  const notifyTitle = (kind: "approval" | "ask", name: string, count: number): string => {
    if (uiLang === "en")
      return kind === "approval"
        ? `Approval needed · ${name}`
        : `Answer needed${count > 1 ? ` (${count} questions)` : ""} · ${name}`;
    if (uiLang === "ja")
      return kind === "approval"
        ? `承認が必要です · ${name}`
        : `回答が必要です${count > 1 ? `（${count} 問）` : ""} · ${name}`;
    return kind === "approval" ? `需要你批准 · ${name}` : `需要你回答${count > 1 ? `（${count} 题）` : ""} · ${name}`;
  };
  const shouldNotify = (): boolean => notifier.enabled && !anyPresent();

  /**
   * D299 / P4：内网通的新消息也走同一条通知管道。
   *
   * 压制条件在 `PeerHost.pollThreads()` 里（自己发的 / 静音 / 免打扰 / 已经记过账），
   * 这里只看「人是不是在页面前」——在场就不推，跟 pi 会话的口径一致。
   */
  peer.onNew((thread) => {
    if (!shouldNotify()) return;
    const last = thread.last;
    let body = "发来一条新消息";
    if (last?.text) body = last.text.replace(/\s+/g, " ").slice(0, 140);
    else if (last?.file) body = `[文件] ${last.file.name}`;
    const link = tunnel.state.url ? `${tunnel.state.url}/peer` : `http://127.0.0.1:${cfg.port}/peer`;
    void notifier.notify(`内网通 · ${thread.nickname}`, body, link);
  });
  sessions.on("approval", (approval) => {
    const session = sessions.get(approval.sessionId);
    const name = session?.state.name ?? approval.sessionId.slice(0, 8);
    const body = approval.message.replace(/\s+/g, " ").slice(0, 140);
    recordReminder("approval", approval.id, approval.sessionId, name, body);
    if (!shouldNotify() || reminders.muted(approval.sessionId)) return;
    const link = tunnel.state.url
      ? `${tunnel.state.url}/#/s/${approval.sessionId}`
      : `http://127.0.0.1:${cfg.port}/#/s/${approval.sessionId}`;
    void notifier.notify(notifyTitle("approval", name, 1), body, link);
  });
  sessions.on("ask", (ask, tool) => {
    const session = sessions.get(ask.sessionId);
    const name = session?.state.name ?? ask.sessionId.slice(0, 8);
    const first = ask.questions[0];
    const body = (first?.prompt ?? "").replace(/\s+/g, " ").slice(0, 140);
    recordReminder("ask", ask.id, ask.sessionId, name, body);
    const link = tunnel.state.url
      ? `${tunnel.state.url}/#/s/${ask.sessionId}`
      : `http://127.0.0.1:${cfg.port}/#/s/${ask.sessionId}`;
    if (!shouldNotify() || reminders.muted(ask.sessionId)) {
      log(`ask-push skipped ${String(tool)} ${ask.id} (${notifier.enabled ? "page in front" : "notifications off"})`);
      return;
    }
    void notifier.notify(notifyTitle("ask", name, ask.questions.length), body, link);
    log(`ask-push ${String(tool)} ${ask.id} → ${name}`);
  });
  /* 归宿只认这两条流：批/拒/取消、答/取消。过期与整轮结束都会走到它们（sessions.ts 的三个调用点），
     所以这里不需要另外去猜「那条卡还在不在」。 */
  sessions.on("approval-resolved", (_sessionId, id, decision) => {
    reminders.settle(id, decision);
    broadcastReminders();
  });
  sessions.on("ask-resolved", (_sessionId, id, status) => {
    reminders.settle(id, status);
    broadcastReminders();
  });
  tunnel.on("state", (state) => {
    broadcast({ type: "tunnel", tunnel: state });
    log(`tunnel ${state.status} ${state.url ?? ""} ${state.error ?? ""}`);
  });

  wss.on("connection", (ws, req) => {
    const send = (payload: any) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
    };
    const childWatches = new Map<string, ChildWatch>();
    const childWatchKey = (sessionId: string, runId: string) => `${sessionId}\u0000${runId}`;
    const stopChildWatch = (key: string) => {
      const watch = childWatches.get(key);
      if (!watch) return;
      clearInterval(watch.timer);
      childWatches.delete(key);
    };
    const stopChildWatches = (sessionId?: string) => {
      for (const [key, watch] of childWatches) {
        if (sessionId === undefined || watch.sessionId === sessionId) stopChildWatch(key);
      }
    };
    const pollChildWatch = (watch: ChildWatch, initial = false) => {
      const session = sessions.get(watch.sessionId);
      const child = session?.bgChildSession(watch.runId);
      if (!session || !child) {
        send({ type: "exec.child.unavailable", sessionId: watch.sessionId, runId: watch.runId, error: "run" });
        stopChildWatch(childWatchKey(watch.sessionId, watch.runId));
        return;
      }
      let items = watch.items;
      let plan = watch.plan;
      let stats = watch.stats;
      let file = child.sessionFile ? (resolveChildSessionFile(child.sessionFile) ?? null) : null;
      let size = watch.size;
      let mtime = watch.mtime;
      if (!file && watch.file) {
        send({ type: "exec.child.unavailable", sessionId: watch.sessionId, runId: watch.runId, error: "session-file" });
        stopChildWatch(childWatchKey(watch.sessionId, watch.runId));
        return;
      }
      if (file) {
        try {
          const stat = fs.statSync(file);
          if (file !== watch.file || stat.size !== watch.size || stat.mtimeMs !== watch.mtime) {
            const loaded = loadEntries(file);
            const replay = planReplayFromEntries(loaded.entries);
            items = entriesToItems(loaded.entries, replay.toolResults);
            plan = replay.plan;
            stats = childSessionStats(loaded.entries);
            size = stat.size;
            mtime = stat.mtimeMs;
          }
        } catch {
          file = null;
        }
      }
      const state = child.run.state;
      const ids = watch.items.map((item) => item.id);
      const nextIds = items.map((item) => item.id);
      const reset = ids.some((id, index) => nextIds[index] !== id);
      const oldItems = new Map(watch.items.map((item) => [item.id, JSON.stringify(item)]));
      const changed = reset ? items : items.filter((item) => oldItems.get(item.id) !== JSON.stringify(item));
      const changedAnything =
        initial ||
        changed.length > 0 ||
        state !== watch.state ||
        JSON.stringify(plan) !== JSON.stringify(watch.plan) ||
        JSON.stringify(stats) !== JSON.stringify(watch.stats) ||
        file !== watch.file;
      watch.file = file;
      watch.size = size;
      watch.mtime = mtime;
      watch.items = items;
      watch.plan = plan;
      watch.stats = stats;
      watch.state = state;
      if (!changedAnything) return;
      send({
        type: initial ? "exec.child.snapshot" : "exec.child.delta",
        sessionId: watch.sessionId,
        runId: watch.runId,
        toolCallId: child.run.toolCallId,
        state,
        items: initial || reset ? items : changed,
        plan,
        stats,
        ...(reset && !initial ? { reset: true } : {}),
        pending: !file && state === "running",
      });
    };
    send({
      type: "hello",
      version: VERSION,
      buildId: BUILD_ID,
      // 页面拿这个和自己 bundle 里的 id 比：按包编译后它可能不等于 buildId（D497）。
      webBuildId: WEB_BUILD_ID,
      pi: piVersion,
      sessions: sessions.list(),
      manage: sessions.manage.snapshot(),
      workspace: sessions.workspaces.snapshot(),
      trash: sessions.trashList(),
      tunnel: tunnel.state,
      public: (ws as any).publicReq,
      ui: readUiPrefs(),
      notes: listNotes(),
      // #278：页面据此决定 ＋ 是「挑目录建组」还是退回「空壳组 + 就地改名」（旧桥没有这项）；
      // `ws.resolve.dir` = 对话框能问「这个目录折回到哪个组」（子目录 / worktree）。
      // #499：`dirs.page` = /api/dirs 认 page/q/sort/sub（旧桥只会给截断过的整目录）。
      caps: ["ws.create.dir", "ws.resolve.dir", "exec.child.subscribe", "dirs.page", FRAMES_CAP],
    });
    // 先用 1–2 s 的快清单打招呼，带扩展的完整清单十几秒后自己补上（D150）。
    void pushCatalog(ws, { resend: true });
    log(
      `ws connected from ${clientIp(req.headers, req.socket.remoteAddress)}${(ws as any).publicReq ? " (tunnel)" : ""}`,
    );

    const requireStepUp = async (): Promise<boolean> => {
      if (Date.now() < (ws as any).stepUntil) return true;
      send({ type: "need-stepup" });
      return false;
    };

    /**
     * manage 的广播一律带上工作区快照（#94）：前端拿到的会话、分组、置顶是同一时刻的一份状态，
     * 否则一次拖排之后两个列表会互相打架。
     */
    const manageSnapshot = () => sessions.manageSnapshot();

    /**
     * 补一次工作区缓存（git 是子进程，慢），有改动才广播。页面进来时跑一次：worktree 在这时候
     * 才并回主仓，于是分组从「按 cwd 暂时分的」变成真的。
     *
     * 与「新建会话之后」「ws.list」共用一份实现（`Sessions.refreshWorkspaces`，失败它自己吞）。
     */
    void sessions.refreshWorkspaces();

    // A login waiting on this page's answers (or an OAuth callback server) must not outlive it.
    ws.on("close", () => {
      stopChildWatches();
      dropClient(ws);
      // 这条链接上还没回执的投递再也不会有人接：结算成 no-ack，别把 HTTP 请求挂到超时。
      for (const entry of pendingPageAck.values()) {
        if (entry.ws === ws) entry.settle({ ok: false, reason: "no-ack" });
      }
      for (const id of ((ws as any).logins ?? []) as string[]) cancelLogin(id);
      // 页面关了就别让**自己发起的** gh 安装 / 登录在后台继续跑（一次性码也没人看了）；
      // 另一个页签的登录不归这条连接管，不能顺手杀掉（cancelGhSetup 按 owner 认领）。
      if ((ws as any).ghSetup) cancelGhSetup(ws);
    });

    ws.on("message", async (raw) => {
      let msg: any;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      try {
        // `as ClientFrameType`：case 标签不在帧词表里（拼错、已删的帧）当场 TS2678，不用等收到那一帧
        // 才发现。臂里的 `msg.foo` 仍是 any —— 见 frames.ts 文件头「怎么用它」。
        switch (msg.type as ClientFrameType) {
          case "presence": {
            reportPresence(ws, msg.active === true);
            return;
          }
          case "lang": {
            // 只有推送标题用得上，别的什么都不用动，所以不需要 step-up。
            if (msg.lang === "zh-Hans" || msg.lang === "en" || msg.lang === "ja") uiLang = msg.lang;
            return;
          }
          case "notify.set": {
            if (!(await requireStepUp())) return;
            notifier.setEnabled(msg.on === true);
            log(`notifications ${notifier.enabled ? "on" : "off"}`);
            broadcast({ type: "notify", on: notifier.enabled });
            return;
          }
          case "reminder.mute": {
            const sid = String(msg.sessionId ?? "");
            if (sid) reminders.mute(sid, msg.on === true);
            broadcastReminders();
            return;
          }
          case "reminder.read": {
            reminders.read(String(msg.id ?? ""));
            broadcastReminders();
            return;
          }
          case "reminder.set": {
            /* 与 `notify.set` 同级：这是写进状态文件的总开关，静音 / 已读才是低风险那两档。 */
            if (!(await requireStepUp())) return;
            const patch: Partial<ReminderSettings> = {};
            if (typeof msg.enabled === "boolean") patch.enabled = msg.enabled;
            if (typeof msg.blocking === "boolean") patch.blocking = msg.blocking;
            if (typeof msg.others === "boolean") patch.others = msg.others;
            reminders.setSettings(patch);
            broadcastReminders();
            return;
          }
          case "stepup": {
            const ip = clientIp(req.headers, req.socket.remoteAddress);
            if (!loginAllowed(ip)) {
              send({ type: "notice", code: "too_many_attempts", text: "试太多次了，等一分钟再试", level: "error" });
              return;
            }
            if (!verifyPassphrase(String(msg.passphrase ?? ""))) {
              log(`stepup failed from ${ip}`);
              send({ type: "notice", code: "bad_passphrase", text: "口令不对", level: "error" });
              return;
            }
            resetLoginAttempts(ip);
            (ws as any).stepUntil = Date.now() + STEP_UP_MS;
            // `ttl` 是相对时长：手机时钟偏快/偏慢时，按绝对值算的 until 会让前端提前或滞后弹窗。
            send({ type: "stepup-ok", until: (ws as any).stepUntil, ttl: STEP_UP_MS });
            return;
          }
          case "models": {
            // 面板打开时自己补问一次（只吃缓存）；点了「点这里重试」才带 force，把两段缓存一起作废。
            void pushCatalog(ws, { resend: true, bustCache: (msg as { force?: boolean }).force === true });
            return;
          }
          // ---------------------------------------------------------------- terminals (Q-007/Q-008)
          case "term.open": {
            if ((ws as any).publicReq) {
              send({ type: "term.error", message: "终端只对本机 / 局域网开放：走公网隧道时禁用" });
              return;
            }
            if (!(await requireStepUp())) return;
            const spec = {
              cols: Number(msg.cols),
              rows: Number(msg.rows),
              cwd: msg.cwd ? String(msg.cwd) : undefined,
              shell: msg.shell ? String(msg.shell) : undefined,
            };
            // 管理员标签：等 UAC 点完才有结果；提权的 shell 经管道转回来，跟普通标签一样在网页里用。
            const opened = await (msg.admin ? terminals.openAdmin(spec) : terminals.open(spec));
            if ("error" in opened) {
              send({ type: "term.error", message: opened.error });
              return;
            }
            broadcast({ type: "term.opened", ...opened });
            log(`terminal ${opened.id} opened (${opened.shell}${opened.admin ? ", admin" : ""}) in ${opened.cwd}`);
            return;
          }
          case "term.attach": {
            const id = String(msg.id ?? "");
            const history = await terminals.history(id);
            const meta = await terminals.describe(id);
            if (history === null || !meta) send({ type: "term.gone", id });
            else send({ type: "term.replay", id, data: history, ...meta });
            return;
          }
          case "term.input": {
            if ((ws as any).publicReq) return;
            terminals.write(String(msg.id ?? ""), String(msg.data ?? ""));
            return;
          }
          case "term.resize": {
            terminals.resize(String(msg.id ?? ""), Number(msg.cols), Number(msg.rows));
            return;
          }
          case "term.close": {
            terminals.close(String(msg.id ?? ""));
            return;
          }
          case "term.list": {
            send({ type: "term.list", items: await terminals.list(), shells: await terminals.shells() });
            return;
          }
          case "term.elevate":
          case "open.script": {
            if ((ws as any).publicReq) {
              send({ type: "notice", code: "window_public", text: "公网访问时不能在你电脑上开窗口", level: "error" });
              return;
            }
            if (!(await requireStepUp())) return;
            const res = openConsole({
              cwd: msg.cwd ? String(msg.cwd) : undefined,
              file: msg.type === "open.script" ? String(msg.file ?? "") : undefined,
              admin: Boolean(msg.admin),
            });
            log(`${msg.type}${msg.admin ? " (admin)" : ""}: ${res.message}`);
            send({ type: "notice", text: res.message, level: res.ok ? "info" : "error" });
            return;
          }
          case "subscribe": {
            const sid = String(msg.sessionId);
            for (const [key, watch] of childWatches) if (watch.sessionId !== sid) stopChildWatch(key);
            const snap = sessions.pagedSnapshot(sid);
            (ws as any).watching = sid;
            send(frameFor(ws, { ...sessionFrameOf(snap), trust: await trustFor(snap.state.cwd) }));
            const opened = sessions.get(String(msg.sessionId));
            void opened?.refreshStats();
            // Copilot 积分只随 boot / 轮末推 —— 订阅（重连、切会话、stepup 重同步都走这条）时
            // 补一次，否则面板要空到下一轮结束（D322）。增量读，代价是一次 stat。
            void opened?.refreshCopilot();
            // #384：ctxlog 是 per-session 文件，不跟着 session 帧走；新打开一个页面时补一次全量。
            void opened?.emitContextLog(true);
            return;
          }
          /**
           * #220：往前翻一页。纯内存切片 —— 不读盘、不碰 pi，所以点一下就能回。
           * `limit` 由 `pageBefore()` 夹在 [1, 60]；`before` 不在这个会话里就回空页 + hasMore:false。
           */
          case "history.before": {
            const session = sessions.get(String(msg.sessionId));
            const page = session
              ? pageBefore(session.items, String(msg.before ?? ""), msg.limit)
              : { items: [], hasMore: false };
            send({
              type: "history",
              sessionId: msg.sessionId,
              before: msg.before,
              items: page.items,
              hasMore: page.hasMore,
            });
            return;
          }
          case "exec.child.subscribe": {
            const sessionId = String(msg.sessionId ?? "");
            const runId = String(msg.runId ?? "").slice(0, 100);
            if ((ws as any).publicReq) {
              send({ type: "exec.child.unavailable", sessionId, runId, error: "public" });
              return;
            }
            const session = sessions.get(sessionId);
            if (!runId || !session?.bgChildSession(runId)) {
              send({ type: "exec.child.unavailable", sessionId, runId, error: "run" });
              return;
            }
            const key = childWatchKey(sessionId, runId);
            stopChildWatch(key);
            let watch: ChildWatch;
            const timer = setInterval(() => pollChildWatch(watch), 1000);
            watch = {
              sessionId,
              runId,
              timer,
              file: null,
              size: -1,
              mtime: -1,
              items: [],
              plan: null,
              stats: null,
              state: "unknown",
            };
            childWatches.set(key, watch);
            pollChildWatch(watch, true);
            return;
          }
          case "exec.child.unsubscribe": {
            stopChildWatch(childWatchKey(String(msg.sessionId ?? ""), String(msg.runId ?? "").slice(0, 100)));
            return;
          }
          case "unsubscribe": {
            // Closing the parent session view also releases its private child-session polling watches.
            const sid = String(msg.sessionId);
            stopChildWatches(sid);
            // 页面关掉会话 = 不再「在看」它（#224 复审）：只清自己这一格，同会话的其它页签照旧收投递。
            if ((ws as any).watching === sid) (ws as any).watching = null;
            return;
          }
          case "mail.confirm.done": {
            // 页面对一条「这封信发不发」的回答：只认投给**这条 ws** 的 reqId。
            const entry = pendingPageAck.get(String(msg.reqId ?? ""));
            if (!entry || entry.ws !== ws) return;
            entry.settle({
              ok: msg.ok === true,
              reason: msg.ok === true ? undefined : String(msg.reason ?? ""),
              text: msg.text ? String(msg.text) : undefined,
            });
            return;
          }
          case "preview.open.done": {
            // 页面对一条 `preview.open` 的回应（#224 复审）：只有投给**这条 ws** 的 reqId 才认。
            const entry = pendingPageAck.get(String(msg.reqId ?? ""));
            if (!entry || entry.ws !== ws) return;
            entry.settle({
              ok: msg.ok === true,
              reason: msg.ok === true ? undefined : String(msg.reason ?? ""),
              text: msg.text ? String(msg.text) : undefined,
            });
            return;
          }
          case "claim": {
            if (!(await requireStepUp())) return;
            const session = await sessions.claim(String(msg.sessionId));
            (ws as any).watching = session.state.id;
            send(
              frameFor(ws, { ...sessionFrameOf(session.pagedSnapshot()), trust: await trustFor(session.state.cwd) }),
            );
            void session.refreshCopilot();
            return;
          }
          case "workflows.list":
          case "workflows.save":
          case "workflows.delete": {
            // 自定义工作流（D492）：项目那份跟着会话的目录走。只认桥自己记的会话目录（live 或磁盘元数据），
            // 不信页面报的 cwd，否则客户端能拿任意目录读写 `.pi/workflows`。
            // 存 / 删是写盘，与别的写操作同一道 step-up；列表只读不拦。
            if (msg.type !== "workflows.list" && !(await requireStepUp())) return;
            const sid = String(msg.sessionId ?? "");
            const cwd = (sid && sessions.locate(sid)?.cwd) || null;
            const scope = msg.scope === "global" ? "global" : "project";
            let error: string | undefined;
            let saved: string | undefined;
            try {
              if (msg.type === "workflows.save") saved = saveWorkflow(scope, cwd, msg.workflow).id;
              else if (msg.type === "workflows.delete") deleteWorkflow(scope, cwd, msg.id);
            } catch (err: any) {
              error = String(err?.message ?? err);
            }
            send({
              type: "workflows",
              sessionId: sid || null,
              global: listWorkflows(workflowDir("global", cwd)),
              project: listWorkflows(workflowDir("project", cwd)),
              hasProject: !!cwd,
              ...(saved ? { saved, scope } : {}),
              ...(error ? { error } : {}),
            });
            return;
          }
          case "workflow.set": {
            // 页面每次切步骤都会自动发；没过 step-up 的公网连接静默丢掉，不弹验证框。
            if (!(Date.now() < ((ws as any).stepUntil ?? 0))) return;
            sessions.setWorkflowHint(String(msg.sessionId ?? ""), msg.workflow);
            return;
          }
          case "prompt": {
            if (!(await requireStepUp())) return;
            const sessionId = String(msg.sessionId);
            if (msg.workflow !== undefined) sessions.setWorkflowHint(sessionId, msg.workflow);
            const text = String(msg.text ?? "");
            const images = msg.images as { data: string; mimeType: string }[] | undefined;
            const clientId = typeof msg.clientId === "string" ? msg.clientId.slice(0, 80) : undefined;
            const behavior = msg.behavior === "followUp" ? "followUp" : "steer";
            if (sessions.isPausedScratch(sessionId)) {
              send({ type: "notice", sessionId, code: "scratch_paused", text: "已暂停", level: "warn" });
              return;
            }
            // #201: 只读会话发消息 = 自动接管，但气泡必须在 `openLive()`（拉起 pi、等 get_state）
            // **之前**广播出去，否则一句刚打的字要等整个握手。消息进的是会话自己的待发队列 —— 与
            // 启动窗口、接管后再打字是同一条，所以撤回/失败/连发都复用同一套。
            const queued = sessions.acceptBeforeOpen(sessionId, text, images, clientId, behavior);
            try {
              const session = await sessions.openLive(sessionId);
              // 人开口了：上一轮「⚡ 复盘」到此结束，D169 的当场叫住重新生效。
              session.reviewing = false;
              // 已经在队列里了（上面那一行），别再落一枚气泡。
              if (queued === null) await session.prompt(text, images, clientId, behavior);
            } catch (err) {
              // 自动接管没成（终端里的 pi 还开着、会话起不来）：气泡标红，原因照旧由下面那句 notice 说。
              if (queued !== null) sessions.get(sessionId)?.failBeforeBoot(queued);
              throw err;
            }
            return;
          }
          case "bash": {
            // `!cmd` / `!!cmd` from the composer (#16): runs through pi so the output joins the context.
            if (!(await requireStepUp())) return;
            const command = String(msg.command ?? "").trim();
            if (!command) return;
            const session = await sessions.openLive(msg.sessionId);
            await session.bash(command, msg.excludeFromContext === true);
            return;
          }
          case "abortBash": {
            if (!(await requireStepUp())) return;
            sessions.get(msg.sessionId)?.abortBash();
            return;
          }
          case "tree": {
            // #17: read from the session file, so read-only sessions have a tree too.
            const sessionId = String(msg.sessionId ?? "");
            send({ type: "tree", sessionId, ...sessions.tree(sessionId) });
            return;
          }
          case "fork":
          case "clone": {
            if (!(await requireStepUp())) return;
            const sessionId = String(msg.sessionId ?? "");
            const reqId = String(msg.reqId ?? "");
            try {
              const out = await sessions.branchOff(
                sessionId,
                msg.type === "clone"
                  ? "clone"
                  : {
                      entryId: typeof msg.entryId === "string" ? msg.entryId : undefined,
                      index: Number.isInteger(msg.index) ? msg.index : undefined,
                      text: typeof msg.text === "string" ? msg.text : undefined,
                    },
              );
              log(`${msg.type} ${sessionId} → ${out.sessionId}`);
              send({ type: "branch.result", reqId, from: sessionId, ...out });
            } catch (err: any) {
              send({ type: "branch.result", reqId, from: sessionId, error: String(err?.message ?? err) });
            }
            return;
          }
          case "import": {
            if (!(await requireStepUp())) return;
            try {
              const out = sessions.importFile(String(msg.path ?? ""));
              send({ type: "import.result", ...out });
            } catch (err: any) {
              send({ type: "import.result", error: String(err?.message ?? err) });
            }
            return;
          }
          case "clearQueue": {
            // The queue bar's 撤回: pi's queue back into the editor, like Alt+Up in the terminal (#14).
            if (!(await requireStepUp())) return;
            await sessions.get(msg.sessionId)?.withdrawQueue();
            return;
          }
          case "scratch.open": {
            // #86: idempotent — creates on first use, wakes it after a sleep, otherwise reuses.
            // No step-up: it creates nothing the page can steer (cwd, tools and session dir are all
            // the bridge's own choice), and `prompt` is not gated either.
            const session = await sessions.scratchSession();
            (ws as any).watching = session.state.id;
            send({ type: "scratch", sessionId: session.state.id, ...session.snapshot(), trust: null });
            return;
          }
          case "scratch.clear": {
            // Same process, fresh session: no cold start, and the token count starts over.
            const session = await sessions.clearScratch();
            (ws as any).watching = session.state.id;
            send({ type: "scratch", sessionId: session.state.id, ...session.snapshot(), trust: null });
            return;
          }
          case "scratch.pause": {
            const session = await sessions.pauseScratch();
            (ws as any).watching = session.state.id;
            send({ type: "scratch", sessionId: session.state.id, ...session.snapshot(), trust: null });
            return;
          }
          case "scratch.resume": {
            const session = await sessions.resumeScratch();
            (ws as any).watching = session.state.id;
            send({ type: "scratch", sessionId: session.state.id, ...session.snapshot(), trust: null });
            return;
          }
          case "create": {
            if (!(await requireStepUp())) return;
            const name = typeof msg.name === "string" && msg.name.trim() ? msg.name.trim().slice(0, 120) : undefined;
            // #28: CLI flags for this session, validated before anything is spawned.
            const launch = cleanLaunch(msg.options);
            const session = await sessions.create(String(msg.cwd || process.cwd()), name, launch);
            // D349: sessions.create() pins every new session at the end of the strip and broadcasts
            // the arrangement itself, whichever entry made it; an old page's `pin` flag is ignored.
            (ws as any).watching = session.state.id;
            // 只补「发给发起方」的那一帧：`session.state` 已经由 create() 广播给所有页面了
            // （`Sessions.emitState`），这里再 broadcast 一次就是同一帧发两遍（D355）。
            send(
              frameFor(ws, { ...sessionFrameOf(session.pagedSnapshot()), trust: await trustFor(session.state.cwd) }),
            );
            return;
          }
          case "mkdir": {
            // New-session folder picker + 文件管理器 / 附件弹层: one level, under a folder the user is browsing.
            if (!(await requireStepUp())) return;
            const reqId = String(msg.reqId ?? "");
            try {
              const created = makeDir(String(msg.parent ?? ""), String(msg.name ?? ""));
              log(`mkdir ${created}`);
              send({ type: "mkdir.result", reqId, path: created });
            } catch (err: any) {
              send({ type: "mkdir.result", reqId, error: String(err?.message ?? err) });
            }
            return;
          }
          case "mkfile": {
            // D167: 新文件是**空文件**；覆盖永远不会发生（makeFile 用 `wx`），同名就报「已经存在」。
            if (!(await requireStepUp())) return;
            const reqId = String(msg.reqId ?? "");
            try {
              const created = makeFile(String(msg.parent ?? ""), String(msg.name ?? ""));
              log(`mkfile ${created}`);
              send({ type: "mkfile.result", reqId, path: created });
            } catch (err: any) {
              send({ type: "mkfile.result", reqId, error: String(err?.message ?? err) });
            }
            return;
          }
          case "abort": {
            if (!(await requireStepUp())) return;
            sessions.get(msg.sessionId)?.abort();
            return;
          }
          case "compact": {
            if (!(await requireStepUp())) return;
            const instructions =
              typeof msg.instructions === "string" && msg.instructions.trim()
                ? msg.instructions.trim().slice(0, 4000)
                : undefined;
            await sessions.get(msg.sessionId)?.compact(instructions);
            return;
          }
          case "answer": {
            if (!(await requireStepUp())) return;
            const answers = Array.isArray(msg.answers) ? (msg.answers as AskAnswer[]) : [];
            if (msg.cancelled) sessions.cancelAsk(msg.sessionId, msg.askId, "用户在网页上取消了");
            else sessions.answerAsk(msg.sessionId, msg.askId, answers);
            return;
          }
          case "approve": {
            if (!(await requireStepUp())) return;
            sessions.respond(msg.sessionId, msg.approvalId, msg.decision);
            return;
          }
          case "setModel": {
            if (!(await requireStepUp())) return;
            const live = sessions.get(msg.sessionId);
            await live?.setModel(msg.provider, msg.modelId);
            // Confirmed together in the model sheet: apply the level after the switch, which may clamp it.
            if (live && typeof msg.level === "string" && msg.level) await live.setThinking(msg.level);
            return;
          }
          case "setThinking": {
            if (!(await requireStepUp())) return;
            await sessions.get(msg.sessionId)?.setThinking(String(msg.level));
            return;
          }
          case "setPermission": {
            if (!(await requireStepUp())) return;
            if (!isPermissionMode(msg.mode)) return;
            sessions.setPermission(String(msg.sessionId ?? ""), msg.mode);
            return;
          }
          // ------------------------------------------------ 默认权限（D161）
          case "permission.defaults": {
            // A bad cwd or an unreadable settings file must not take the socket handler down.
            try {
              const cwd = msg.cwd ? String(msg.cwd) : null;
              const d = await defaultPermission(pi.cli, cwd);
              send({
                type: "permission.defaults",
                cwd,
                mode: d.mode,
                source: d.source,
                path: d.path,
                ...sessions.permissionDefaultSessions(cwd),
              });
            } catch (err) {
              log(`permission.defaults failed: ${String(err)}`);
              send({
                type: "permission.defaults",
                cwd: msg.cwd ? String(msg.cwd) : null,
                mode: "ask",
                source: "fallback",
                path: null,
                total: 0,
              });
            }
            return;
          }
          case "permission.applyDefault": {
            if (!(await requireStepUp())) return;
            try {
              const cwd = msg.cwd ? String(msg.cwd) : null;
              const applied = await sessions.applyDefaultPermission(cwd);
              log(`default permission applied to ${applied} session(s)`);
              send({ type: "permission.applied", cwd, applied });
            } catch (err) {
              log(`permission.applyDefault failed: ${String(err)}`);
              send({ type: "permission.applied", cwd: msg.cwd ? String(msg.cwd) : null, applied: 0 });
            }
            return;
          }
          // D321 文件搜索：索引在 bridge 侧，页面只发查询。首次没库时才全盘扫，之后靠 fs.watch 增量。
          case "filesearch.status": {
            send({ type: "filesearch.status", status: fileIndex.status() });
            return;
          }
          case "filesearch.query": {
            const id = msg.id ?? null;
            // 排序的白名单只写在 fileindex 里一份（sort / dir 各自的脏值回落也在那里）。
            const { col: sort, dir } = normalizeSort(msg.sort, msg.dir);
            try {
              const result = fileIndex.query(String(msg.q ?? ""), {
                volumes: Array.isArray(msg.volumes) ? msg.volumes.map(String) : undefined,
                sort,
                dir,
                offset: Number.isFinite(msg.offset) ? Number(msg.offset) : 0,
                limit: Number.isFinite(msg.limit) ? Number(msg.limit) : undefined,
              });
              send({ type: "filesearch.result", id, ...result });
            } catch (err) {
              send({
                type: "filesearch.result",
                id,
                rows: [],
                ms: 0,
                truncated: false,
                error: err instanceof Error ? err.message : String(err),
              });
            }
            return;
          }
          case "filesearch.scan": {
            fileIndex.start();
            send({ type: "filesearch.status", status: fileIndex.status() });
            return;
          }
          case "filesearch.pause": {
            fileIndex.pause();
            send({ type: "filesearch.status", status: fileIndex.status() });
            return;
          }
          case "filesearch.resume": {
            fileIndex.resume();
            send({ type: "filesearch.status", status: fileIndex.status() });
            return;
          }
          case "filesearch.volumes": {
            fileIndex.setVolumes(Array.isArray(msg.volumes) ? msg.volumes.map(String) : []);
            send({ type: "filesearch.status", status: fileIndex.status() });
            return;
          }
          case "context.policy.get": {
            const id = String(msg.sessionId ?? "");
            if (!sessions.get(id)) {
              send({ type: "context.policy", sessionId: id || null, policy: null, error: "找不到这个会话" });
              return;
            }
            send({ type: "context.policy", sessionId: id, policy: await sessions.contextPolicyFor(id) });
            return;
          }
          // #484：只改会话级。项目 / 全局两份去设置台改（`web.*` 键）。
          case "context.policy.set": {
            if (!(await requireStepUp())) return;
            const id = String(msg.sessionId ?? "");
            try {
              const patch = msg.patch && typeof msg.patch === "object" && !Array.isArray(msg.patch) ? msg.patch : {};
              const { policy, error } = await sessions.setContextPolicy(id, patch);
              send({ type: "context.policy", sessionId: id, policy, error });
            } catch (err: any) {
              send({
                type: "context.policy",
                sessionId: id,
                policy: null,
                error: { code: "unknown", message: String(err?.message ?? err) },
              });
            }
            return;
          }
          // #484：手动交接。异步 —— 写文档可能好几分钟，绝不能把这条 ws 消息挂在那里等。
          case "handoff.start": {
            if (!(await requireStepUp())) return;
            const id = String(msg.sessionId ?? "");
            void sessions.startHandoff(id, { manual: true }).catch((err: any) => {
              send({
                type: "notice",
                sessionId: id,
                text: `交接没有开始：${String(err?.message ?? err)}`,
                level: "error",
              });
            });
            return;
          }
          case "skills": {
            const list = await sessions.skillsFor(String(msg.sessionId ?? ""), msg.cwd ? String(msg.cwd) : undefined);
            send({ type: "skills", sessionId: msg.sessionId ?? null, commands: list });
            return;
          }
          // ------------------------------------------------ 后台子代理的详情 (D170)
          case "bg.list": {
            const sid = String(msg.sessionId ?? "");
            // 和 `bg.log` 同一条底线：公网那只读历史的手不该看得到本机的 prompt（`task` 就是派活原话）。
            if ((ws as any).publicReq) {
              send({ type: "bg.list", sessionId: msg.sessionId ?? null, runs: [], error: "public" });
              return;
            }
            send({ type: "bg.list", sessionId: msg.sessionId ?? null, runs: sessions.get(sid)?.bgList() ?? [] });
            return;
          }
          case "bg.log": {
            // 读临时目录里的 runner 痕迹。公网那只读历史的手不该看得到本机的 prompt 与命令输出。
            const sid = String(msg.sessionId ?? "");
            const runId = String(msg.runId ?? "").slice(0, 80);
            if ((ws as any).publicReq) {
              send({ type: "bg.log", sessionId: msg.sessionId ?? null, runId });
              return;
            }
            const limit = Math.min(200_000, Math.max(1000, Number(msg.limit) || 8000));
            send({
              type: "bg.log",
              sessionId: msg.sessionId ?? null,
              runId,
              ...(sessions.get(sid)?.bgLog(runId, limit) ?? {}),
            });
            return;
          }
          // ------------------------------------------------ 技能商店 (D126)
          case "skill.store": {
            // Read-only (a search), so the tunnel may ask too: nothing is written and the bridge
            // only forwards the public directory's own answer. Two stages, like the 扩展 manager
            // (D113): the ranked list goes out immediately, the descriptions when they land.
            const limit = Math.min(50, Math.max(1, Number(msg.limit) || 20));
            const query = String(msg.query ?? "");
            try {
              const ranked = await searchSkillStore(query, limit);
              send({ type: "skill.store", query, ...ranked });
              void describeStoreSkills(ranked.items)
                .then((more) => send({ type: "skill.store.meta", query, ...more }))
                .catch(() => {});
            } catch (err: any) {
              send({
                type: "skill.store",
                query,
                items: [],
                error: String(err?.message ?? err),
                errCode: "skill_store_failed",
              });
            }
            return;
          }
          case "skill.installed": {
            const cwd = msg.cwd ? String(msg.cwd) : null;
            try {
              send({ type: "skill.installed", cwd, items: installedSkills(cwd) });
            } catch (err: any) {
              send({
                type: "skill.installed",
                cwd,
                items: [],
                error: String(err?.message ?? err),
                errCode: "skill_scan_failed",
              });
            }
            return;
          }
          case "skill.source": {
            // 按地址安装: list the skills inside a repo or a local directory (no writes).
            const source = String(msg.source ?? "");
            try {
              const preview = await previewSource(source);
              send({ type: "skill.source", ...preview, query: source });
            } catch (err: any) {
              send({
                type: "skill.source",
                source,
                items: [],
                error: String(err?.message ?? err),
                errCode: "skill_source_failed",
              });
            }
            return;
          }
          case "skill.install": {
            const reqId = typeof msg.reqId === "string" ? msg.reqId.slice(0, 60) : null;
            if ((ws as any).publicReq) {
              send({
                type: "skill.install.done",
                reqId,
                ok: false,
                error: "通过公网访问时只能查看，安装 / 卸载技能请在本机或局域网操作",
                errCode: "skill_public",
              });
              return;
            }
            if (!(await requireStepUp())) return;
            const scope: "user" | "project" = msg.scope === "project" ? "project" : "user";
            const cwd = msg.cwd ? String(msg.cwd) : null;
            const req = {
              source: msg.source ? String(msg.source) : undefined,
              dir: typeof msg.dir === "string" ? msg.dir : undefined,
              skillId: msg.skillId ? String(msg.skillId) : undefined,
              local: msg.local ? String(msg.local) : undefined,
              name: msg.name ? String(msg.name) : undefined,
              scope,
              cwd,
            };
            log(`skill install ${JSON.stringify({ ...req, reqId: undefined })}`);
            // One writer at a time: two installs into the same skill root must not interleave, and
            // neither must an install and an uninstall of the same folder.
            try {
              const out = await writeLock("skills", () => installSkill(req));
              send({ type: "skill.install.done", reqId, ok: true, ...out });
            } catch (err: any) {
              send({
                type: "skill.install.done",
                reqId,
                ok: false,
                error: String(err?.message ?? err),
                errCode: "skill_install_failed",
              });
            }
            return;
          }
          case "skill.remove": {
            const reqId = typeof msg.reqId === "string" ? msg.reqId.slice(0, 60) : null;
            if ((ws as any).publicReq) {
              send({
                type: "skill.remove.done",
                reqId,
                ok: false,
                error: "通过公网访问时只能查看，安装 / 卸载技能请在本机或局域网操作",
                errCode: "skill_public",
              });
              return;
            }
            if (!(await requireStepUp())) return;
            const target = String(msg.path ?? "");
            log(`skill remove ${target}`);
            try {
              const out = await writeLock("skills", async () => removeSkill(target));
              send({ type: "skill.remove.done", reqId, ok: true, ...out });
            } catch (err: any) {
              send({
                type: "skill.remove.done",
                reqId,
                ok: false,
                path: target,
                error: String(err?.message ?? err),
                errCode: "skill_remove_failed",
              });
            }
            return;
          }
          // ------------------------------------------------ settings / trust / reload (#26 #21)
          case "settings.get": {
            const scope = msg.scope === "project" ? "project" : "global";
            const cwd = scope === "project" ? String(msg.cwd ?? "") || null : null;
            send({ type: "settings", ...(await readSettings(pi.cli, scope, cwd)) });
            return;
          }
          case "settings.set": {
            if (!(await requireStepUp())) return;
            const scope = msg.scope === "project" ? "project" : "global";
            const cwd = scope === "project" ? String(msg.cwd ?? "") || null : null;
            try {
              const patch = msg.patch && typeof msg.patch === "object" && !Array.isArray(msg.patch) ? msg.patch : null;
              // #484：设置台写的是项目/全局那一层，保存前按「当时解析出来的两个生效值」校验。
              const bad = patch ? await sessions.validateLayerSettings(scope, cwd, patch) : null;
              if (bad) {
                send({ type: "settings.error", scope, message: describeContextError(bad) });
                return;
              }
              const view = await writeSettings(pi.cli, scope, cwd, {
                patch: msg.patch && typeof msg.patch === "object" && !Array.isArray(msg.patch) ? msg.patch : undefined,
                raw: typeof msg.raw === "string" ? msg.raw : undefined,
              });
              log(`settings ${scope} written: ${view.path}`);
              // #484：阈值就在这份文件里，改完不该再等 1.5 秒的缓存。
              sessions.dropContextCache();
              send({ type: "settings", ...view, saved: true });
            } catch (err: any) {
              send({ type: "settings.error", scope, message: String(err?.message ?? err) });
            }
            return;
          }
          // 设置 → 子代理（#212）：只读磁盘。没装包 / 目录不在都走空结果 + errors，不回 error 帧 ——
          // 这一页的「空」本身就是一种要展示的状态。
          case "subagents.agents": {
            const cwd = String(msg.cwd ?? "") || null;
            try {
              send({ type: "subagents.agents", ...scanSubagents({ cwd }) });
            } catch (err: any) {
              send({
                type: "subagents.agents",
                cwd,
                installed: false,
                agents: [],
                directories: [],
                errors: [String(err?.message ?? err)],
              });
            }
            return;
          }
          // 设置 → 子代理 → acp_delegate（#215）：这一半写的是 billion-context 自己的配置文件，
          // 和 settings.set 是两份文件、两条 RPC。读回「读不懂」也只是一种要展示的状态（带 error +
          // 路径），不阻断设置页的其它 tab；写不进去才回 `.error`。
          case "subagents.acp.get": {
            try {
              send({ type: "subagents.acp", ...readAcpDelegate() });
            } catch (err: any) {
              send({ type: "subagents.acp.error", path: acpConfigPath(), message: String(err?.message ?? err) });
            }
            return;
          }
          case "subagents.acp.set": {
            if (!(await requireStepUp())) return;
            try {
              const view = writeAcpDelegate(msg.patch);
              log(`acp_delegate written: ${view.path}`);
              send({ type: "subagents.acp", ...view, saved: true });
            } catch (err: any) {
              send({ type: "subagents.acp.error", path: acpConfigPath(), message: String(err?.message ?? err) });
            }
            return;
          }
          // #375：同一份文件里的 compress.neverPreserveRecentTools 绕法，只有应用 / 撤销两个动作。
          case "subagents.acp.thinkingFix": {
            if (!(await requireStepUp())) return;
            try {
              const view = writeThinkingFix(msg.apply);
              log(`billion-context thinking fix ${msg.apply ? "applied" : "removed"}: ${view.path}`);
              send({ type: "subagents.acp", ...view, saved: "thinkingFix" });
            } catch (err: any) {
              send({ type: "subagents.acp.error", path: acpConfigPath(), message: String(err?.message ?? err) });
            }
            return;
          }
          // ---------------------------------------------------------------- 口令（#89）
          // 明文回显也坐在 step-up 上：D15 里公网连接「能看能读」，而口令明文读一次就等于
          // 拿到全部控制权 —— 读它不能比改它便宜。本机 / 局域网没有这道负担（stepUntil 一开
          // 就是 MAX_SAFE_INTEGER，requireStepUp 直接放行）。
          case "passphrase.get": {
            if (!(await requireStepUp())) return;
            send({ type: "passphrase", value: currentPassphrase(), dir: stateDir() });
            return;
          }
          // 「随机生成一个」只把候选值递给页面，不落盘：误触不该把门锁换了，保存才是写入。
          // 词表与首次启动打印的那串同源（auth.ts 的 generatePassphrase），不在这里再抄一遍。
          case "passphrase.suggest": {
            send({ type: "passphrase.suggest", value: generatePassphrase() });
            return;
          }
          case "passphrase.set": {
            if (!(await requireStepUp())) return;
            const value = String(msg.value ?? "").trim();
            // 与 `--passphrase` 同一个门槛，不出现「命令行收、网页不收」这种两套规矩。
            if (value.length < 4) {
              send({ type: "passphrase.error", message: "口令至少 4 个字符" });
              return;
            }
            setPassphrase(value);
            log(`passphrase changed from ${clientIp(req.headers, req.socket.remoteAddress)}`);
            // 只广播「变了」，不广播明文：否则公网只读连接可以绕过上面那道 step-up。
            broadcast({ type: "passphrase.changed" });
            send({ type: "passphrase", value, dir: stateDir(), saved: true });
            return;
          }
          case "runtime": {
            if (!(await requireStepUp())) return;
            const session = sessions.get(String(msg.sessionId ?? ""));
            const done = session ? await session.applyRuntime(msg) : [];
            if (done.length)
              send({
                type: "notice",
                sessionId: msg.sessionId,
                text: `已应用到当前会话：${done.join("、")}`,
                level: "info",
              });
            return;
          }
          // D120 / #77: read-only numbers for the runtime panel. Nothing here changes a session.
          case "runtime.stats": {
            (ws as any).wantsRuntime = true;
            send({ type: "runtime.stats", ...(await sessions.runtimeStats()) });
            return;
          }
          // D120 / #78: the one write the runtime panel has — the two thresholds, into
          // `lifecycle.json` so a restarted bridge keeps them. The answer is a fresh stats frame,
          // and `saved: false` says the value was refused (a 0 or a non-number would be worse than
          // the old one).
          case "runtime.settings": {
            if (!(await requireStepUp())) return;
            const saved = writeLifecycle({
              idleMs: msg.idleMs,
              archiveIdleMs: msg.archiveIdleMs,
              watermarkBytes: msg.watermarkBytes,
              autoReviewExempt: msg.autoReviewExempt,
            });
            send({ type: "runtime.stats", ...(await sessions.runtimeStats()), saved: saved !== null });
            return;
          }
          // D120 / #80: the manual way out when memory is needed now. Only idle sessions sleep; a run
          // in flight is named in the receipt instead of being interrupted. It ends processes, so it
          // sits on the same step-up shelf as every other write: a public page must not be able to do
          // this with nothing but a socket message.
          case "runtime.sleepAll": {
            if (!(await requireStepUp())) return;
            const receipt = await sessions.sleepAll();
            send({ type: "runtime.sleepAll", ...receipt });
            // The page must see the number drop now, not on the next 60 s tick.
            broadcastRuntime(await sessions.runtimeStats());
            return;
          }
          case "reload": {
            if (!(await requireStepUp())) return;
            const session = await sessions.reload(String(msg.sessionId ?? ""));
            (ws as any).watching = session.state.id;
            send(
              frameFor(ws, { ...sessionFrameOf(session.pagedSnapshot()), trust: await trustFor(session.state.cwd) }),
            );
            void session.refreshCopilot();
            send({
              type: "notice",
              sessionId: session.state.id,
              text: "已重新加载：pi 进程重启，设置、扩展、技能、模板、AGENTS.md 都是最新的了。",
              level: "info",
            });
            return;
          }
          case "picli": {
            // #33: pi install / remove / update / list, pi mcp list / add / remove / login / logout.
            const op = String(msg.op ?? "");
            // D113: the page correlates every event with the button that started it, so several
            // operations can be in flight (queued) at once.
            const reqId = typeof msg.reqId === "string" ? msg.reqId.slice(0, 60) : null;
            // D81: from the public tunnel the extension manager is read-only.
            if (isWriteOp(op) && (ws as any).publicReq) {
              send({
                type: "picli.done",
                reqId,
                runId: null,
                op,
                code: -1,
                error: "通过公网访问时扩展与 MCP 只能查看，安装 / 卸载 / 更新请在本机或局域网操作",
                errCode: "picli_public",
              });
              return;
            }
            if (isWriteOp(op) && !(await requireStepUp())) {
              send({
                type: "picli.done",
                reqId,
                runId: null,
                op,
                code: -1,
                error: "要重新输入口令才能改扩展",
                errCode: "stepup_required",
              });
              return;
            }
            const runId = `cli_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
            const exec = async (): Promise<{ code: number | null; data?: unknown; error?: string }> => {
              let run: Awaited<ReturnType<typeof runPiCli>>;
              try {
                run = await runPiCli(pi.cli, msg, (chunk) => send({ type: "picli.out", runId, text: chunk }));
              } catch (err: any) {
                return { code: -1, error: String(err?.message ?? err) };
              }
              // Sent here, not before the queue: the page shows 「排队中」 until its own command starts.
              send({ type: "picli.start", reqId, runId, op });
              const out = await run.done;
              return { code: out.code, data: out.data };
            };
            if (isWriteOp(op))
              log(`pi ${op} ${JSON.stringify({ ...msg, type: undefined, reqId: undefined }).slice(0, 200)}`);
            // D113: installs / removals / updates share one npm prefix and each rewrites the whole
            // package list, so they take the `npm` lock and run one at a time; the page stays clickable.
            // `pi mcp add/remove` also rewrite an mcp.json, which the toggle buttons edit too.
            const fileKey =
              op === "mcp.add" || op === "mcp.remove"
                ? mcpFileLock(msg.local === true, typeof msg.cwd === "string" ? msg.cwd : null)
                : null;
            const out = isWriteOp(op)
              ? await writeLock("npm", () => (fileKey ? writeLock(fileKey, exec) : exec()))
              : await exec();
            if (out.error) {
              send({ type: "picli.done", reqId, runId, op, code: out.code, error: out.error });
              return;
            }
            send({ type: "picli.done", reqId, runId, op, code: out.code, data: out.data });
            // #49: a successful self-update replaced the package under us; re-read its version so the
            // page's 「pi x.y.z」 stops lying without a bridge restart (running sessions keep the old code).
            if (out.code === 0 && op === "pkg.update") {
              const target = msg.target === undefined ? "self" : String(msg.target);
              if (target === "self" || target === "all") {
                const from = piVersion;
                piVersion = readVersion(pi.cli);
                if (piVersion !== from) broadcast({ type: "pi.version", version: piVersion, previous: from });
              }
            }
            // A new package can bring providers, skills or extensions: refresh what the page lists.
            if (isWriteOp(op) && op.startsWith("pkg.")) refreshCatalog(true);
            return;
          }
          case "pi.update.check": {
            // #49: read-only, so the tunnel may ask too; `force` is the row's 重新检查.
            try {
              const latest = await piLatest(msg.force === true);
              send({
                type: "pi.update.status",
                current: piVersion,
                latest: latest.latest,
                source: latest.source,
                checkedAt: latest.checkedAt,
                update: newer(latest.latest, piVersion),
              });
            } catch (err: any) {
              send({
                type: "pi.update.status",
                current: piVersion,
                latest: null,
                checkedAt: Date.now(),
                error: String(err?.message ?? err),
              });
            }
            return;
          }
          // ------------------------------------------------ 扩展 manager (D81)
          case "ui.set": {
            if (!(await requireStepUp())) return;
            // #288：新报文 `{ chrome: { id: boolean|null } }`（null = 删键）；旧的 `{ showExtButton }`
            // 继续接受，映射进 chrome.ext。白名单过滤在 writeUiPrefs 里。
            // D469：`labels` 与它们同住一份文件、同一条门，`null` 也是「回默认」。
            // 右栏页签用 `panelTabs`（只认 browser/review/workflow），`null` 同样删键。
            const prefs = writeUiPrefs({
              chrome:
                msg.chrome && typeof msg.chrome === "object" && !Array.isArray(msg.chrome)
                  ? (msg.chrome as Record<string, unknown>)
                  : undefined,
              panelTabs:
                msg.panelTabs && typeof msg.panelTabs === "object" && !Array.isArray(msg.panelTabs)
                  ? (msg.panelTabs as Record<string, unknown>)
                  : undefined,
              showExtButton: typeof msg.showExtButton === "boolean" ? msg.showExtButton : undefined,
              labels:
                msg.labels === null || typeof msg.labels === "boolean" ? (msg.labels as boolean | null) : undefined,
            });
            broadcast({ type: "ui", ui: prefs });
            return;
          }
          case "ext.inventory": {
            const cwd = msg.cwd ? String(msg.cwd) : null;
            try {
              // D113: pushed in stages (`local` → `mcp` → `versions`), so the page can paint the
              // installed rows before the slow MCP connections and the registry lookups finish.
              const inv = await inventory(pi.cli, cwd, msg.check !== false, (partial) =>
                send({ type: "ext.inventory", cwd, ...partial }),
              );
              broadcast({ type: "ext.updates", count: inv.updates });
            } catch (err: any) {
              send({ type: "ext.inventory", cwd, error: String(err?.message ?? err) });
            }
            return;
          }
          case "ext.updates": {
            const cwd = msg.cwd ? String(msg.cwd) : null;
            send({ type: "ext.updates", count: await updateCount(pi.cli, cwd).catch(() => 0) });
            return;
          }
          // D248：局域网共享市场。列清单 / 列本机可发布来源只读；发布 / 安装 / 删除 / 卸载全部拒公网。
          case "market.list": {
            const cwd = msg.cwd ? String(msg.cwd) : null;
            const reqId = typeof msg.reqId === "string" ? msg.reqId.slice(0, 60) : null;
            try {
              send({ type: "market.list", reqId, ...(await marketList(peer, cwd)) });
            } catch (err: any) {
              send({ type: "market.list", reqId, items: [], peers: [], error: String(err?.message ?? err) });
            }
            return;
          }
          case "market.sources": {
            const cwd = msg.cwd ? String(msg.cwd) : null;
            const reqId = typeof msg.reqId === "string" ? msg.reqId.slice(0, 60) : null;
            try {
              send({ type: "market.sources", reqId, ...marketSources(cwd) });
            } catch (err: any) {
              send({
                type: "market.sources",
                reqId,
                skills: [],
                extensions: [],
                mcp: [],
                error: String(err?.message ?? err),
              });
            }
            return;
          }
          case "market.publish":
          case "market.delete":
          case "market.install":
          case "market.uninstall": {
            const op = String(msg.type ?? "");
            const reqId = typeof msg.reqId === "string" ? msg.reqId.slice(0, 60) : null;
            const cwd = msg.cwd ? String(msg.cwd) : null;
            const done = (out: { ok: boolean; error?: string; [k: string]: unknown }) => {
              send({ type: "market.op", reqId, op, ...out });
              if (out.ok) broadcast({ type: "market.changed" });
              else send({ type: "notice", text: String(out.error ?? "市场操作失败"), level: "error" });
            };
            if ((ws as any).publicReq) {
              done({ ok: false, error: "通过公网访问时局域网市场只能查看" });
              return;
            }
            if (!(await requireStepUp())) {
              done({ ok: false, error: "要重新输入口令才能改局域网市场" });
              return;
            }
            try {
              const publisher = String(msg.publisher ?? "");
              const id = String(msg.id ?? "");
              const scope = msg.scope === "project" ? "project" : "global";
              if (op === "market.publish") done(await marketPublish(peer, (msg.input ?? {}) as PublishInput));
              else if (op === "market.delete") done(await marketDelete(peer, cwd, publisher, id));
              else if (op === "market.uninstall") done(await marketUninstall(cwd, publisher, id));
              else {
                const vars =
                  msg.vars && typeof msg.vars === "object" && !Array.isArray(msg.vars)
                    ? Object.fromEntries(
                        Object.entries(msg.vars as Record<string, unknown>).map(([k, v]) => [k, String(v)]),
                      )
                    : {};
                send({ type: "market.progress", reqId, text: "正在读取在线节点的清单…" });
                done(
                  await marketInstall(peer, pi, cwd, publisher, id, scope, vars, (text) =>
                    send({ type: "market.progress", reqId, text }),
                  ),
                );
              }
            } catch (err: any) {
              done({ ok: false, error: String(err?.message ?? err) });
            }
            return;
          }
          case "ext.store": {
            const limit = Math.min(STORE_MAX, Math.max(1, Number(msg.limit) || 20));
            try {
              send({
                type: "ext.store",
                query: String(msg.query ?? ""),
                items: await searchPackages(String(msg.query ?? ""), limit),
              });
            } catch (err: any) {
              send({
                type: "ext.store",
                query: String(msg.query ?? ""),
                items: [],
                error: `查不到 npm：${err?.message ?? err}`,
                errCode: "npm_lookup_failed",
              });
            }
            return;
          }
          case "mcp.store": {
            const limit = Math.min(100, Math.max(1, Number(msg.limit) || 20));
            try {
              send({
                type: "mcp.store",
                query: String(msg.query ?? ""),
                ...(await searchMcp(String(msg.query ?? ""), limit)),
              });
            } catch (err: any) {
              send({
                type: "mcp.store",
                query: String(msg.query ?? ""),
                items: [],
                error: `查不到 MCP Registry：${err?.message ?? err}`,
                errCode: "registry_lookup_failed",
              });
            }
            return;
          }
          case "ext.toggle":
          case "pkg.toggle":
          case "mcp.toggle":
          case "mcp.bump":
          case "mcp.install": {
            const op = String(msg.type ?? "");
            // D113: each write reports queued / running / done for *its own* button, and takes the lock
            // of the resource it touches, so the rest of the manager stays clickable.
            const reqId = typeof msg.reqId === "string" ? msg.reqId.slice(0, 60) : null;
            const fail = (err: unknown) => {
              const text = String((err as any)?.message ?? err);
              const errCode = (err as any)?.errCode;
              send({ type: "notice", text, level: "error" });
              send({ type: "ext.error", message: text });
              send({
                type: "ext.op",
                reqId,
                op,
                state: "done",
                code: -1,
                error: text,
                ...(errCode ? { errCode: String(errCode) } : {}),
              });
            };
            if ((ws as any).publicReq) {
              send({ type: "notice", text: "通过公网访问时扩展与 MCP 只能查看", level: "warn" });
              send({ type: "ext.op", reqId, op, state: "done", code: -1, error: "公网只读", errCode: "picli_public" });
              return;
            }
            if (!(await requireStepUp())) {
              send({
                type: "ext.op",
                reqId,
                op,
                state: "done",
                code: -1,
                error: "要重新输入口令才能改扩展",
                errCode: "stepup_required",
              });
              return;
            }
            if (msg.type !== "mcp.install") send({ type: "ext.op", reqId, op, state: "running" });
            try {
              if (msg.type === "ext.toggle") {
                const scope = msg.scope === "project" || msg.scope === "builtin" ? msg.scope : "user";
                // Built-ins live in the *global* settings.json, exactly like user extensions
                // (toggleExtension maps them there), so the lock is named after the file, not the scope.
                await writeLock(`settings:${settingsScopeFor(scope)}`, () =>
                  toggleExtension(
                    pi.cli,
                    { id: String(msg.id ?? ""), scope, how: String(msg.how ?? "") },
                    msg.enable === true,
                    msg.cwd ? String(msg.cwd) : null,
                  ),
                );
                send({ type: "ext.changed", what: "extension", id: msg.id });
              } else if (msg.type === "pkg.toggle") {
                const scope = msg.scope === "project" ? "project" : "user";
                // Same file as an extension toggle when the scope is project, so the lock is named
                // after the file it writes (see the ext.toggle comment above) — one mapping, in pkgs.ts.
                await writeLock(`settings:${settingsScopeFor(scope)}`, () =>
                  togglePackage(
                    pi.cli,
                    { scope, source: String(msg.source ?? "") },
                    msg.enable === true,
                    msg.cwd ? String(msg.cwd) : null,
                  ),
                );
                send({ type: "ext.changed", what: "package", id: msg.source });
              } else if (msg.type === "mcp.toggle") {
                const file = String(msg.file ?? "");
                await writeLock(`mcp:${file}`, async () =>
                  toggleMcp(file, String(msg.name ?? ""), msg.enable === true),
                );
                send({ type: "ext.changed", what: "mcp", id: msg.name });
              } else if (msg.type === "mcp.bump") {
                const file = String(msg.file ?? "");
                await writeLock(`mcp:${file}`, async () =>
                  bumpMcp(file, String(msg.name ?? ""), String(msg.version ?? "")),
                );
                send({ type: "ext.changed", what: "mcp", id: msg.name });
              } else {
                const { req, vars } = mcpAddRequest(msg.option as McpInstallOption, {
                  name: String(msg.name ?? ""),
                  values: msg.values && typeof msg.values === "object" ? msg.values : {},
                  local: msg.local === true,
                  exposure: typeof msg.exposure === "string" ? msg.exposure : undefined,
                  description: typeof msg.description === "string" ? msg.description : undefined,
                });
                const runId = `cli_${Date.now().toString(36)}`;
                const cwd = typeof msg.cwd === "string" ? msg.cwd : null;
                const local = msg.local === true;
                const out = await writeLock("npm", () =>
                  writeLock(mcpFileLock(local, cwd), async () => {
                    // D379: `pi mcp add` on a name that already exists prints "Replaced" and exits 0 —
                    // the first server's config is gone and nobody was asked. The page prefills a free
                    // name; this refuses the silent overwrite even if the page's inventory is stale.
                    const taken = mcpNameTaken(String(req.name ?? ""), cwd);
                    const want = mcpFilePath(local, cwd);
                    const sameFile = taken !== null && path.resolve(taken) === path.resolve(want);
                    // 项目档里的同名项会盖住全局那份，pi 的解析顺序如此：往项目装是合法遮蔽，
                    // 往全局装则装完也看不见 —— 后者得当错误拦下来，前者不能报「会替换」。
                    if (taken && !sameFile && !local) {
                      throw Object.assign(
                        new Error(
                          `项目里已经有叫「${req.name}」的 MCP 服务器（${taken}）；装到全局也会被项目那份盖住，换个名字，或先改项目档。`,
                        ),
                        { errCode: "mcp_name_shadowed" },
                      );
                    }
                    if (sameFile && msg.overwrite !== true) {
                      throw Object.assign(
                        new Error(`已经有一个叫「${req.name}」的 MCP 服务器（${taken}），换个名字，或者确认替换它。`),
                        { errCode: "mcp_name_taken" },
                      );
                    }
                    send({ type: "picli.start", reqId, runId, op: "mcp.add" });
                    return (
                      await runPiCli(pi.cli, { ...req, cwd: msg.cwd ? String(msg.cwd) : undefined }, (chunk) =>
                        send({ type: "picli.out", runId, text: chunk }),
                      )
                    ).done;
                  }),
                );
                send({ type: "picli.done", reqId, runId, op: "mcp.add", code: out.code, vars });
                if (out.code === 0) send({ type: "ext.changed", what: "mcp", id: msg.name, vars });
                return;
              }
              send({ type: "ext.op", reqId, op, state: "done", code: 0 });
            } catch (err: any) {
              fail(err);
            }
            return;
          }
          // ------------------------------------------------ /share /bug (#38)
          case "share": {
            if (!(await requireStepUp())) return;
            const sessionId = String(msg.sessionId ?? "");
            const where = sessions.locate(sessionId);
            if (!where?.file || !fs.existsSync(where.file)) {
              send({
                type: "share.done",
                sessionId,
                error: "这个会话还没有写到磁盘，没有可分享的内容",
                errCode: "session_no_file",
              });
              return;
            }
            try {
              const out = await shareSession(pi.cli, where.file, where.cwd, (text) =>
                send({ type: "share.progress", sessionId, text }),
              );
              log(`share ${sessionId} via ${out.via}`);
              send({ type: "share.done", sessionId, ...out });
            } catch (err: any) {
              send({ type: "share.done", sessionId, error: String(err?.message ?? err) });
            }
            return;
          }
          case "bug": {
            if (!(await requireStepUp())) return;
            const sessionId = String(msg.sessionId ?? "");
            const where = sessions.locate(sessionId);
            if (!where?.file || !fs.existsSync(where.file)) {
              send({ type: "bug.done", sessionId, error: "这个会话还没有写到磁盘", errCode: "session_no_file" });
              return;
            }
            try {
              const out = await reportBug(pi.cli, where.file, where.cwd, {
                hint: typeof msg.hint === "string" ? msg.hint.slice(0, 4000) : undefined,
                includeSession: msg.includeSession === true,
                delivery: msg.delivery === "upload" ? "upload" : "zip",
              });
              log(`bug report ${out.id} (${out.delivery})`);
              send({
                type: "bug.done",
                sessionId,
                id: out.id,
                delivery: out.delivery,
                ...(out.zip ? { download: `/api/bugzip?name=${encodeURIComponent(path.basename(out.zip))}` } : {}),
              });
            } catch (err: any) {
              send({ type: "bug.done", sessionId, error: String(err?.message ?? err) });
            }
            return;
          }
          // ------------------------------------------------ 记录（bug / 变更 / 想法 / 杂事）
          // 用户自己的随手记，和 pi 的会话无关：不 step-up、不隧道拦截（登录进来的就是本人）。
          case "notes.list": {
            send({ type: "notes", notes: listNotes() });
            return;
          }
          case "notes.save": {
            try {
              const note = saveNote({
                id: typeof msg.id === "string" ? msg.id : undefined,
                kind: msg.kind as NoteKind | undefined,
                mode: msg.mode as NoteMode | undefined,
                title: typeof msg.title === "string" ? msg.title : undefined,
                body: typeof msg.body === "string" ? msg.body : undefined,
              });
              broadcast({ type: "notes", notes: listNotes() });
              send({ type: "notes.saved", note });
            } catch (err: any) {
              send({ type: "notes.saved", error: String(err?.message ?? err) });
            }
            return;
          }
          case "notes.status": {
            try {
              const note = setNoteStatus(String(msg.id ?? ""), msg.status as NoteStatus);
              if (note) broadcast({ type: "notes", notes: listNotes() });
              else send({ type: "notes.saved", error: "这条记录已经不在了" });
            } catch (err: any) {
              send({ type: "notes.saved", error: String(err?.message ?? err) });
            }
            return;
          }
          case "notes.delete": {
            const id = String(msg.id ?? "");
            if (deleteNote(id)) {
              log(`note deleted ${id}`);
              broadcast({ type: "notes", notes: listNotes() });
            } else send({ type: "notes.saved", error: "这条记录已经不在了" });
            return;
          }
          case "notes.shot": {
            const id = String(msg.id ?? "");
            try {
              const out = addShot(id, String(msg.dataUrl ?? msg.data ?? ""));
              broadcast({ type: "notes", notes: listNotes() });
              send({ type: "notes.shot", id, path: out.path, shots: out.shots });
            } catch (err: any) {
              send({ type: "notes.shot", id, error: String(err?.message ?? err) });
            }
            return;
          }
          case "notes.shot.remove": {
            try {
              const shots = removeShot(String(msg.id ?? ""), String(msg.path ?? ""));
              broadcast({ type: "notes", notes: listNotes() });
              send({ type: "notes.shot", id: String(msg.id ?? ""), shots });
            } catch (err: any) {
              send({ type: "notes.shot", error: String(err?.message ?? err) });
            }
            return;
          }
          case "notes.life": {
            try {
              const note = setNoteLife(String(msg.id ?? ""), String(msg.life ?? "") as NoteLife);
              broadcast({ type: "notes", notes: listNotes() });
              send({ type: "notes.saved", note });
            } catch (err: any) {
              send({ type: "notes.saved", error: String(err?.message ?? err) });
            }
            return;
          }
          case "notes.purge": {
            try {
              const ids = typeof msg.id === "string" && msg.id ? [msg.id] : undefined;
              purgeTrash(ids);
              broadcast({ type: "notes", notes: listNotes() });
            } catch (err: any) {
              send({ type: "notes.saved", error: String(err?.message ?? err) });
            }
            return;
          }
          // ------------------------------------------------ 代码评审（#651）
          // 推理跑在一次性的 `pi -p --mode json` 子进程里（只读工具、不读 AGENTS.md），
          // 这里只做三件事：开跑、停、以及把盘上的状态发回去。
          case "review.get": {
            const dir = String(msg.dir ?? "");
            const session = String(msg.sessionId ?? "");
            try {
              const { repo, pinned } = effectiveReviewDir(dir, session);
              // 面板要的那一份状态只从 `reviewStateFrame()` 来（D446 的接回路径也发同一份）。
              const frame = reviewStateFrame(repo, session, pinned);
              // #741 先画后补：第一帧就有记录本身，tips 只带**缓存里已知**的那份（读缓存、
              // 不 spawn、不发请求）；真正的核对在下面那段异步里，算完补一帧。
              const targets = tipTargets(frame.state.runs);
              // 远端那批必须跟补帧问的**同一批号**（`remoteTipTargets` 的去重 + 上限 3）：
              // 缓存 key 是「仓库 + 这一批号」，拿全量号去查永远命中不了 —— PR 记录一多，
              // 首帧就白白退化成空的，「已亮着的标先灭一下」这个毛病恰好出现在最长的那份列表上。
              const remoteTargets = remoteTipTargets(targets);
              const known = cachedPrHeads(
                repo,
                remoteTargets.map((item) => item.pr),
              );
              const remoteKnown: Record<string, string> = {};
              for (const item of remoteTargets) {
                const sha = known.heads[item.pr];
                if (sha) remoteKnown[item.ref] = sha;
              }
              // 桥重启打断过几条：只在开机后的第一次取状态时交给页面去提示一次。
              // `tipsAt` 用**缓存那一刻**，不是现在：拿「现在」去标注一份 60 秒前的值，
              // 页面的「旧快照不判」那道闸就等于没有（刚跑完的那轮会被陈旧的远端 sha 误标）。
              send({
                ...frame,
                tips: remoteKnown,
                tipsAt: known.at,
                // 首帧是同步的（拿不到分支名，`gitBranchOf` 是异步）。这里只可能带 PR 的缓存
                // tip，没有 `HEAD` 的 key，空着不会让谁误标；补帧会带上真正的分支名。
                tipsBranch: "",
                swept: takeSweptCount(),
              });
              // 真正的核对：本地 `rev-parse`（每个 ref 一次，异步）+ PR 那半一次 `ls-remote`
              // （只读、不挪本地 ref）。离线 / 超时 / 没登录就是「没标」，也不报错。
              if (targets.length) {
                const fresh = msg.fresh === true;
                // 整段包在 try 里：这是个不 await 的后台任务，抛出去会变成未处理的 rejection
                // （读状态文件 / 算账号 / 发帧都可能失败），而它失败的正确表现就是「没有标」。
                void (async () => {
                  try {
                    // tips 与 state 必须是**同一眼**：这期间可能有人标了一条意见、也可能刚跑完新一轮。
                    const liveFrame = reviewStateFrame(repo, session, pinned);
                    const liveTargets = tipTargets(liveFrame.state.runs);
                    if (!liveTargets.length) return;
                    // `gitBranchOf` 只在真有 `to: HEAD` 的记录时才跑：多一次 git 子进程就是白花。
                    const branch = liveTargets.some((item) => isHeadName(item.ref)) ? await gitBranchOf(repo) : "";
                    const local = await localTips(liveFrame.state.runs, (ref) => gitShaOf(repo, ref));
                    let remote: { tips: Record<string, string>; at: number } = { tips: {}, at: 0 };
                    if (liveTargets.some((item) => item.pr > 0)) {
                      let env: NodeJS.ProcessEnv | undefined;
                      try {
                        env = (await sessionGhAccount(sessions.get(session)?.state.cwd || repo, session)).env;
                      } catch {
                        /* 没账号也要能问公开仓库：不强求 */
                      }
                      remote = await remoteTips(liveFrame.state.runs, (prs) =>
                        remotePrHeads(repo, prs, { fresh, env }),
                      );
                    }
                    // 两个来源各带自己的时刻，快照取**最旧**那个：宁可少判（不知道），
                    // 不能拿一份旧值说成新的。
                    const at = remote.at ? Math.min(local.at, remote.at) : local.at;
                    broadcast({
                      ...liveFrame,
                      tips: { ...local.tips, ...remote.tips },
                      tipsAt: at,
                      // `HEAD` 那几条的 tip 要不要采信，由页面按**每条记录自己的**分支判
                      // （同一个 `HEAD` 底下可能躺着别的分支留下来的记录，桥这边分不出来）。
                      tipsBranch: branch,
                    });
                  } catch {
                    /* 补帧失败 = 这条没标出来，不值得惊动用户（下次打开面板再核） */
                  }
                })();
              }
              void ocrStatus().then((ocr) => send({ type: "review.ocr", dir: repo, ocr }));
            } catch (err: any) {
              send({
                type: "review.state",
                dir,
                sessionId: session,
                pinned: readReviewPin(session),
                error: String(err?.message ?? err),
                code: String(err?.code ?? "failed"),
              });
            }
            return;
          }
          case "review.pin": {
            // 「评审仓库」的钉子：把这个会话评的目录钉到 `dir`（空 = 拔掉，回到跟随会话目录）。
            // 只认仓库根：用户可能选中子目录里的某一层，`gitRoot()` 会把它收回到仓库根。
            const session = String(msg.sessionId ?? "");
            const raw = String(msg.dir ?? "").trim();
            try {
              const dir = raw ? gitRoot(raw) : "";
              setReviewPin(dir, session);
              // 发给所有页签：同一个会话可能同时开着好几个页签，钉子只有一个。
              broadcast({ type: "review.pinned", sessionId: session, dir });
            } catch (err: any) {
              send({
                type: "review.pinned",
                sessionId: session,
                dir: readReviewPin(session),
                error: String(err?.message ?? err),
                code: String(err?.code ?? "failed"),
              });
            }
            return;
          }
          case "review.prs.get": {
            const dir = String(msg.dir ?? "");
            const session = String(msg.sessionId ?? "");
            void (async () => {
              try {
                const { repo } = effectiveReviewDir(dir, session);
                // PR 列表要跟「这个会话选的账号」走：多账号机器上，机器 active 那个常常没有权限。
                const gh = await sessionGhAccount(sessions.get(session)?.state.cwd || repo, session);
                const out = await listPullRequests(repo, {
                  fresh: msg.fresh === true,
                  login: gh.login,
                  env: gh.env,
                  token: gh.restToken,
                  apiBase: githubApiBase(),
                });
                // 带上实际用的账号：面板要能显示「这次是按谁去查的」，不然又只能猜（#17545）。
                send({ type: "review.prs", dir: repo, sessionId: session, asked: dir, ...out, login: gh.login });
              } catch (err: any) {
                send({
                  type: "review.prs",
                  dir,
                  sessionId: session,
                  asked: dir,
                  ok: false,
                  prs: [],
                  error: String(err?.message ?? err),
                  code: String(err?.code ?? "failed"),
                });
              }
            })();
            return;
          }
          case "review.prinfo.get": {
            const dir = String(msg.dir ?? "");
            const session = String(msg.sessionId ?? "");
            const number = Number(msg.pr) || 0;
            void (async () => {
              try {
                const { repo } = effectiveReviewDir(dir, session);
                const gh = await sessionGhAccount(sessions.get(session)?.state.cwd || repo, session);
                const out = await pullRequestInfo(repo, number, {
                  fresh: msg.fresh === true,
                  login: gh.login,
                  env: gh.env,
                  token: gh.restToken,
                  apiBase: githubApiBase(),
                });
                send({ type: "review.prinfo", dir: repo, sessionId: session, pr: number, ...out, login: gh.login });
              } catch (err: any) {
                send({
                  type: "review.prinfo",
                  dir,
                  sessionId: session,
                  pr: number,
                  ok: false,
                  info: null,
                  error: String(err?.message ?? err),
                  code: String(err?.code ?? "failed"),
                });
              }
            })();
            return;
          }
          case "review.run": {
            const dir = String(msg.dir ?? "");
            const session = String(msg.sessionId ?? "");
            const mode = ["workspace", "range", "commit", "pr"].includes(String(msg.mode))
              ? (String(msg.mode) as ReviewMode)
              : "workspace";
            const lang: ReviewLang = ["zh", "en", "ja"].includes(String(msg.lang))
              ? (String(msg.lang) as ReviewLang)
              : "zh";
            const full = String(msg.model ?? "");
            const given = String(msg.provider ?? "");
            // 带 provider 就以它为准，不再从 model 里切：模型目录的 id 本身可能含 `/`
            // （如 OpenRouter 的 `anthropic/claude-3.5`），按第一个 `/` 切会把 provider 认错。
            const slash = given ? -1 : full.indexOf("/");
            const provider = slash > 0 ? full.slice(0, slash) : given;
            const model = slash > 0 ? full.slice(slash + 1) : full;
            // 账号要 async 算（`gh auth token`），而这条 case 是同步的：包一层，错误照旧回给页面。
            void (async () => {
              try {
                const { repo } = effectiveReviewDir(dir, session);
                // 评审自己 spawn `gh` / `git`，子进程里看不到会话：把账号的令牌在这里算好带下去。
                // 不带的话走的就是 gh 的机器 active 账号 —— 多账号机器上经常看不到目标仓库（D422）。
                const gh = await sessionGhAccount(sessions.get(session)?.state.cwd || repo, session);
                const started = startReview({
                  dir: repo,
                  mode,
                  base: String(msg.base ?? ""),
                  target: String(msg.target ?? ""),
                  commit: String(msg.commit ?? ""),
                  pr: Number(msg.pr) || 0,
                  // #666：从链接卡点过来时带的「这张卡属于哪个仓库」，桥上拿它拒掉别仓的号。
                  expectRepo: String(msg.expectRepo ?? ""),
                  session,
                  ghEnv: gh.env,
                  model,
                  provider,
                  lang,
                });
                send({ type: "review.started", dir: repo, sessionId: session, runId: started.runId });
              } catch (err: any) {
                // #666：`params` 是给英文 / 日文界面翻译用的（中文直接看上面的 `error`）。
                send({
                  type: "review.state",
                  dir,
                  sessionId: session,
                  pinned: readReviewPin(session),
                  error: String(err?.message ?? err),
                  code: String(err?.code ?? "failed"),
                  params: err?.params,
                });
              }
            })();
            return;
          }
          // ------------------------------------------------------------ 自动评审（D462）
          case "review.auto.get": {
            const session = String(msg.sessionId ?? "");
            send({ type: "review.auto", sessionId: session, state: autoRunner.read(session) });
            return;
          }
          case "review.auto.start": {
            const session = String(msg.sessionId ?? "");
            const dir = String(msg.dir ?? "");
            const mode = ["workspace", "range", "commit", "pr"].includes(String(msg.mode))
              ? (String(msg.mode) as ReviewMode)
              : "pr";
            const lang: ReviewLang = ["zh", "en", "ja"].includes(String(msg.lang))
              ? (String(msg.lang) as ReviewLang)
              : "zh";
            const models = autoModelSlots(msg.models);
            void (async () => {
              try {
                // 评审 / git 全部用**评的那个仓库根**（`effectiveReviewDir`：钉了别的仓库时它与
                // 会话目录 `dir` 不是同一个）。
                const { repo } = effectiveReviewDir(dir, session);
                const pr = Number(msg.pr) || 0;
                // 仓库约定（`conv`）：面板给的就用它，没给 / 认不出 = 默认（与以前一字不差）。
                const conv = normalizeConventions(msg.conv);
                // PR 模式：被改的是**那条 head 分支的检出**，不是会话 cwd（D462 补记）。会话开在主检出上、
                // 修改一直在 worktree 里做是本仓库的常态 —— 以前这里要求「会话目录当前分支 = PR head」，
                // 在主检出上点就永远开不了；就算把评审仓库钉到 worktree，桥记账 / 推送盯的仍是 `repo`。
                // 现在：已有的检出就复用，没有就按 AGENTS 的约定建一份（`ensureCheckout`，不碰主检出）。
                let work = repo;
                let branch = gitOut(repo, ["rev-parse", "--abbrev-ref", "HEAD"]);
                // 这份检出是不是本次新建的：只有它会交给合并那一步删（D470）。
                let created = false;
                if (mode === "pr") {
                  if (!pr) throw new Error("先选一个 PR：自动评审要知道合哪一个");
                  const { view, reason } = await autoPrView(repo, pr, session);
                  if (!view) throw new Error(`拿不到 PR #${pr} 的状态：${reason}`);
                  // 认不出 PR 的 head 就不能往下走：没有分支名就找不到该改哪份检出。
                  if (!view.headRefName) throw new Error(`读不到 PR #${pr} 的 head 分支，没法确认该改哪条分支`);
                  const checkout = ensureCheckout(repo, view.headRefName, {
                    layout: conv.worktree,
                    remote: conv.remote,
                  });
                  work = checkout.path;
                  branch = view.headRefName;
                  created = checkout.created;
                  if (checkout.created) log(`auto-review: 为 ${branch} 建了一份检出 ${work}`);
                }
                const out = autoRunner.start({
                  session,
                  config: {
                    mode,
                    base: String(msg.base ?? ""),
                    target: String(msg.target ?? ""),
                    commit: String(msg.commit ?? ""),
                    pr,
                    conv,
                    models,
                    maxRounds: Number(msg.maxRounds) || 0,
                    autoMerge: Boolean(msg.autoMerge),
                    repo,
                    // 修复轮落在这份检出里（PR 模式 = 那条分支的检出）；评审（ocr delegate）仍按 `repo` 的远端 ref 走。
                    cwd: work,
                    created,
                    branch,
                    // 限时授权拿它拒掉「同名的别的仓库」（闸门那边对显式点名的仓库逐字比）；
                    // `repo` 记**被改的那份检出**，闸门的 insideRepo 对同一仓库的 worktree 也认（见 grant-match.ts）。
                    slug: localRepoName(work),
                    // 工作区模式：记下开跑前的 HEAD，第二轮起按「起点..HEAD」评（否则提交一次就评空了）
                    baseSha: mode === "workspace" ? gitOut(work, ["rev-parse", "HEAD"]) : "",
                    lang,
                  },
                });
                send({ type: "review.auto", sessionId: session, state: out.state, error: out.error, code: out.code });
              } catch (err: any) {
                send({
                  type: "review.auto",
                  sessionId: session,
                  state: autoRunner.read(session),
                  error: String(err?.message ?? err),
                  code: String(err?.code ?? "failed"),
                });
              }
            })();
            return;
          }
          case "review.auto.update": {
            const session = String(msg.sessionId ?? "");
            const updateId = String(msg.updateId ?? "");
            const models = msg.models;
            const input: { models?: { a: AutoModel; b: AutoModel }; maxRounds?: number } = {};
            if (models && typeof models === "object") {
              input.models = autoModelSlots(models);
            }
            if (msg.maxRounds !== undefined) input.maxRounds = Number(msg.maxRounds);
            const out = autoRunner.update(session, input);
            // 回带 updateId：页面靠它认出「这是保存的回执」，而不是任意一轮的状态广播。
            send({
              type: "review.auto",
              sessionId: session,
              state: out.state,
              error: out.error,
              code: out.code,
              updateId,
            });
            return;
          }
          case "review.auto.stop":
          case "review.auto.handover":
          case "review.auto.continue":
          case "review.auto.skip": {
            const session = String(msg.sessionId ?? "");
            const type = String(msg.type);
            // 这串 case 只会是上面四种之一；真多写了一个 case 没填表，也说出来而不是静默当「继续」。
            const act = (
              AUTO_ACTIONS as Record<
                string,
                ((runner: AutoRunner, session: string) => ReturnType<AutoRunner["continue"]>) | undefined
              >
            )[type];
            if (!act) {
              // 表与上面那串 case 是同一份名单：哪天有人只加 case 不填表，这里要说出来，
              // 而不是静默当成「继续」（那会把一次误点变成接着烧 token）。
              send({
                type: "review.auto",
                sessionId: session,
                state: autoRunner.read(session),
                error: `不认识的自动评审动作：${type}`,
                code: "bad_action",
              });
              return;
            }
            const out = act(autoRunner, session);
            send({ type: "review.auto", sessionId: session, state: out.state, error: out.error, code: out.code });
            return;
          }
          case "review.cancel": {
            const dir = String(msg.dir ?? "");
            const session = String(msg.sessionId ?? "");
            try {
              const { repo } = effectiveReviewDir(dir, session);
              // 给了 runId 就只停那一条；没停到（页面拿的是一份旧状态）就把真实进度发回去。
              const stopped = cancelReview(repo, session, String(msg.runId ?? ""));
              if (!stopped) {
                send({
                  type: "review.state",
                  dir: repo,
                  pinned: readReviewPin(session),
                  sessionId: session,
                  state: readReviewState(repo, session),
                  progresses: reviewProgresses(repo, session),
                  cap: MAX_RUNS_PER_SESSION,
                });
              }
            } catch {
              /* 目录已经不是仓库了：没什么可停的 */
            }
            return;
          }
          case "review.mark": {
            const dir = String(msg.dir ?? "");
            const key = String(msg.key ?? "");
            const mark = String(msg.mark ?? "");
            const session = String(msg.sessionId ?? "");
            try {
              const { repo, pinned } = effectiveReviewDir(dir, session);
              const state = markFinding(repo, key, isMark(mark) ? mark : "", session);
              broadcast({ type: "review.state", dir: repo, pinned, sessionId: session, state });
            } catch (err: any) {
              send({ type: "review.state", dir, sessionId: session, error: String(err?.message ?? err) });
            }
            return;
          }
          case "review.clean": {
            const dir = String(msg.dir ?? "");
            const session = String(msg.sessionId ?? "");
            try {
              const { repo, pinned } = effectiveReviewDir(dir, session);
              broadcast({
                type: "review.state",
                dir: repo,
                pinned,
                sessionId: session,
                state: cleanRuns(repo, session),
              });
            } catch (err: any) {
              send({ type: "review.state", dir, sessionId: session, error: String(err?.message ?? err) });
            }
            return;
          }
          case "review.pick": {
            // 面板上「评什么」这一格的选择：只是记住它（切会话 / 刷新后要能还原），
            // 不触发评审、也不改历史。
            const dir = String(msg.dir ?? "");
            const session = String(msg.sessionId ?? "");
            const mode = ["workspace", "range", "commit", "pr"].includes(String(msg.mode))
              ? (String(msg.mode) as ReviewMode)
              : "pr";
            try {
              const { repo, pinned } = effectiveReviewDir(dir, session);
              const state = setPick(
                repo,
                {
                  mode,
                  pr: Number(msg.pr) || 0,
                  base: String(msg.base ?? ""),
                  target: String(msg.target ?? ""),
                  commit: String(msg.commit ?? ""),
                },
                session,
              );
              // 发给所有页签，由页面自己按 sessionId 筛：这里刻意不用 send()——
              // 同一个仓库的其它页签也要知道「盘上现在是什么」，只是不该拿它去重画别人的面板。
              broadcast({ type: "review.state", dir: repo, pinned, sessionId: session, state });
            } catch {
              // 不是 git 仓库 / 目录没了：记不住就不记，不打扰用户。
            }
            return;
          }
          case "review.install": {
            void installOcr((line) => broadcast({ type: "review.install.log", line })).then(async (out) => {
              broadcast({
                type: "review.install.done",
                ok: out.ok,
                error: out.error,
                ocr: await ocrStatus({ refresh: true }),
              });
            });
            return;
          }
          // ------------------------------------------------ 装 gh / 登录 gh（D428）
          // 为什么装在桥里而不是让页面给出命令：winget/brew 的输出要逐行看到（用户要知道
          // 是在下载还是卡在提权），一次性码也只能由桥从 gh 的 stdout 里读。
          case "gh.setup.status": {
            void (async () => {
              try {
                send({ type: "gh.setup.status", ok: true, setup: await ghSetupStatus() });
              } catch (err) {
                send({ type: "gh.setup.status", ok: false, error: err instanceof Error ? err.message : String(err) });
              }
            })();
            return;
          }
          case "gh.setup.install": {
            // 装了 gh 是这台机器级的事：隧道访客 step-up 后也能装，属预期功能（与新建会话同类）。
            if (!(await requireStepUp())) return;
            (ws as any).ghSetup = true;
            void installGh(
              {},
              (event) => {
                // 安装输出给发起的那条连接；其它页签只收最后的 status（要一起变「已装好」）。
                send({ type: "gh.setup.event", ...event });
                if (event.status) broadcast({ type: "gh.setup.status", ok: true, setup: event.status });
              },
              ws,
            ).finally(() => {
              (ws as any).ghSetup = false;
            });
            return;
          }
          case "gh.setup.login": {
            if (!(await requireStepUp())) return;
            (ws as any).ghSetup = true;
            void loginGh(
              {},
              (event) => {
                // 设备码是凭据级的东西：只发发起登录的那条连接，**不 broadcast**。
                send({ type: "gh.setup.event", ...event });
                if (event.status) broadcast({ type: "gh.setup.status", ok: true, setup: event.status });
              },
              ws,
            ).finally(() => {
              (ws as any).ghSetup = false;
            });
            return;
          }
          case "gh.setup.cancel": {
            if (!(await requireStepUp())) return;
            cancelGhSetup(ws);
            return;
          }
          // ------------------------------------------------ AI 出错记录（D164）
          // 账本按工作区走，条目只读：只认「已修复 / 忽略 / 删除」，正文由「总结本轮错误」写入。
          case "failures.get": {
            const ws = String(msg.ws ?? "");
            send({ type: "failures", ws, ledger: readLedger(ws) });
            return;
          }
          case "failures.commit": {
            try {
              const items = (Array.isArray(msg.entries) ? (msg.entries as CommitItem[]) : [])
                .filter((e) => Boolean(e) && typeof e === "object" && typeof e.key === "string")
                .slice(0, 500)
                .map((e) => ({
                  key: String(e.key),
                  at: String(e.at ?? msg.at ?? ""),
                  tool: String(e.tool ?? ""),
                  code: String(e.code ?? ""),
                  sig: String(e.sig ?? ""),
                  exit: typeof e.exit === "number" ? e.exit : null,
                  cmd: String(e.cmd ?? ""),
                  out: String(e.out ?? ""),
                  why: String(e.why ?? ""),
                  fix: String(e.fix ?? ""),
                }));
              if (!items.length) {
                send({ type: "failures.saved", ws: String(msg.ws ?? ""), added: 0, empty: true });
                return;
              }
              const out = mergeFailures({
                ws: String(msg.ws ?? ""),
                label: typeof msg.label === "string" ? msg.label : undefined,
                sid: String(msg.sid ?? ""),
                sname: String(msg.sname ?? ""),
                at: String(msg.at ?? new Date().toISOString()),
                items,
              });
              log(`failures +${out.added} (${out.ledger.entries.length} 类) in ${out.ledger.ws}`);
              broadcast({ type: "failures", ws: out.ledger.ws, ledger: out.ledger });
              send({
                type: "failures.saved",
                ws: out.ledger.ws,
                ledger: out.ledger,
                token: out.token,
                added: out.added,
              });
            } catch (err: any) {
              send({ type: "failures.saved", error: String(err?.message ?? err) });
            }
            return;
          }
          case "failures.act": {
            try {
              const ledger = actOnFailure(
                String(msg.ws ?? ""),
                String(msg.key ?? ""),
                String(msg.action ?? "") as FailAction,
              );
              broadcast({ type: "failures", ws: ledger.ws, ledger });
              send({ type: "failures.saved", ws: ledger.ws, ledger });
            } catch (err: any) {
              send({ type: "failures.saved", error: String(err?.message ?? err) });
            }
            return;
          }
          case "failures.undo": {
            try {
              const ledger = undoFailures(String(msg.token ?? ""));
              broadcast({ type: "failures", ws: ledger.ws, ledger });
              send({ type: "failures.saved", ws: ledger.ws, ledger, undone: true });
            } catch (err: any) {
              send({ type: "failures.saved", error: String(err?.message ?? err) });
            }
            return;
          }
          // D164 延伸：同一轮里第二次撞上同一类失败时叫住模型。前端判「这一会话里第几次」，
          // 桥这边再对一次账本（总数 ≥2 才算老毛病）与节流：不新开会话（没在跑就不提醒，
          // 否则为了一句提醒冷启一个 pi），同一类每个会话只提醒一次。
          case "failures.remind": {
            const sid = String(msg.sid ?? "");
            const key = String(msg.key ?? "");
            const ws = String(msg.ws ?? "");
            const text = reminderText({ tool: msg.tool, sig: msg.sig, why: msg.why, n: msg.n });
            const sess = sid ? sessions.get(sid) : undefined;
            // 回执（ok:false）让前端下一轮还能重试：桥丢了这条不等于「这一类此会话已提醒过」。
            if (process.env.PI_WEB_LESSONS === "0" || !sess || !sess.live || !text || !ws) return;
            let total = 0;
            try {
              total = readLedger(ws).entries.find((e) => e.key === key)?.count ?? 0;
            } catch {
              total = 0; // 读不到账本就不打断模型：这本来只是个提醒
            }
            if (total < 2 || !allowRemind(sid, key)) {
              send({ type: "failures.reminded", sessionId: sid, key, ok: false });
              return;
            }
            // 正在跑复盘那一轮：它谈的就是这些失败，再插一句「你刚又栽了」只会打断它。
            // 回 ok:false（不消费这次机会），下一轮还能再来。
            if (sess.reviewing) {
              send({ type: "failures.reminded", sessionId: sid, key, ok: false });
              return;
            }
            void sess.prompt(text, undefined, undefined, "followUp").then(
              () => send({ type: "failures.reminded", sessionId: sid, key, ok: true }),
              (err: any) => {
                log(`failures.remind failed: ${err?.message ?? err}`);
                send({ type: "failures.reminded", sessionId: sid, key, ok: false });
              },
            );
            log(`failures.remind → ${sid} (${key})`);
            return;
          }
          // ------------------------------------------------ 规矩（D164 延伸）
          // 复盘写下的「下次怎么做」，旁挂在账本边上：键与账本同一套，账本正文只读、规矩可改可删。
          case "rules.get": {
            const ws = String(msg.ws ?? "");
            send({ type: "rules", ws, book: readRules(ws) });
            return;
          }
          case "rules.set": {
            try {
              const book = setRule({
                ws: String(msg.ws ?? ""),
                key: String(msg.key ?? ""),
                rule: String(msg.rule ?? ""),
                tool: msg.tool == null ? undefined : String(msg.tool),
                code: msg.code == null ? undefined : String(msg.code),
                sig: msg.sig == null ? undefined : String(msg.sig),
              });
              log(`rules.set ${book.rules.length} 条 in ${book.ws}`);
              broadcast({ type: "rules", ws: book.ws, book });
              send({ type: "rules.saved", ws: book.ws, book });
            } catch (err: any) {
              send({ type: "rules.saved", error: String(err?.message ?? err) });
            }
            return;
          }
          case "rules.delete": {
            try {
              const book = deleteRule(String(msg.ws ?? ""), String(msg.key ?? ""));
              broadcast({ type: "rules", ws: book.ws, book });
              send({ type: "rules.saved", ws: book.ws, book });
            } catch (err: any) {
              send({ type: "rules.saved", error: String(err?.message ?? err) });
            }
            return;
          }
          // 复盘发出去了才记「这个会话已复盘 N 条」：发失败还留着让它重试，不能先占位。
          case "rules.reviewed": {
            try {
              const book = markReviewed(String(msg.ws ?? ""), String(msg.sid ?? ""), Number(msg.n) || 0);
              broadcast({ type: "rules", ws: book.ws, book });
            } catch (err: any) {
              log(`rules.reviewed failed: ${err?.message ?? err}`);
            }
            return;
          }
          // 「发到会话复盘」：把账本视角 + 提示词发进当前会话（人当场看得见，可打断）。
          // 规矩由模型按回写格式写在回答末尾，前端解析后 rules.set 落盘 —— 桥不解析模型的话。
          case "failures.review": {
            const sid = String(msg.sid ?? "");
            const ws = String(msg.ws ?? "");
            const classes = (Array.isArray(msg.classes) ? (msg.classes as any[]) : [])
              .filter((c) => Boolean(c) && typeof c === "object" && typeof c.key === "string")
              .slice(0, 50)
              .map((c) => ({
                key: String(c.key),
                tool: String(c.tool ?? ""),
                code: String(c.code ?? ""),
                sig: String(c.sig ?? ""),
                n: Math.max(1, Math.trunc(Number(c.n) || 1)),
              }));
            const failures = Math.max(1, Math.trunc(Number(msg.n) || 0));
            const sess = sid ? sessions.get(sid) : undefined;
            // 没在跑就不为一句复盘冷启 pi（和 remind 同一条理由）。
            if (!sess || !sess.live || !classes.length) {
              send({
                type: "failures.reviewed",
                sessionId: sid,
                ok: false,
                reason: !sess || !sess.live ? "offline" : "empty",
              });
              return;
            }
            let ledger = emptyLedger(ws);
            try {
              ledger = readLedger(ws);
            } catch {
              // 账本读坏了也照发：复盘里少一段累计次数，比发不出去强。
            }
            let book = null;
            try {
              book = readRules(ws);
            } catch {
              book = null;
            }
            const text = reviewPrompt({ ledger, book, classes, failures });
            // 这一轮在谈失败本身，D169 再插一句「你刚又栽了」就是噪音。
            sess.reviewing = true;
            void sess.prompt(text, undefined, undefined, "followUp").then(
              () => send({ type: "failures.reviewed", sessionId: sid, ok: true, n: failures, classes: classes.length }),
              (err: any) => {
                sess.reviewing = false;
                log(`failures.review failed: ${err?.message ?? err}`);
                send({ type: "failures.reviewed", sessionId: sid, ok: false, reason: String(err?.message ?? err) });
              },
            );
            log(`failures.review → ${sid} (${classes.length} 类 / ${failures} 次)`);
            return;
          }
          case "lockext.get": {
            send({ type: "lockext", ...(await lockExtStatus(pi.cli)) });
            return;
          }
          case "lockext.set": {
            // #30: install / remove the terminal session-lock extension in pi's global settings.
            if (!(await requireStepUp())) return;
            try {
              const status = msg.on ? await installLockExt(pi.cli) : await uninstallLockExt(pi.cli);
              log(`session-lock extension ${status.installed ? "installed" : "removed"}: ${status.path}`);
              send({ type: "lockext", ...status, saved: true });
            } catch (err: any) {
              send({ type: "settings.error", scope: "global", message: String(err?.message ?? err) });
            }
            return;
          }
          case "trust.get": {
            send({ type: "trust", cwd: String(msg.cwd ?? ""), trust: await trustFor(String(msg.cwd ?? "")) });
            return;
          }
          case "trust.set": {
            if (!(await requireStepUp())) return;
            const cwd = String(msg.cwd ?? "");
            const trust = await setTrust(pi.cli, cwd, Number(msg.option));
            const where = trust.saved
              ? `${trust.saved.decision ? "trusted" : "untrusted"} @ ${trust.saved.path}`
              : "cleared";
            log(`trust ${cwd} → ${where}`);
            send({ type: "trust", cwd, trust, saved: true });
            return;
          }
          // ------------------------------------------------ /login /logout (#27)
          case "auth.list": {
            send({ type: "auth.providers", providers: await listProviders(pi.cli) });
            return;
          }
          case "auth.login": {
            if (!(await requireStepUp())) return;
            const provider = String(msg.provider ?? "");
            const method = msg.method === "oauth" ? "oauth" : "api_key";
            try {
              const { loginId, done } = await startLogin(pi.cli, provider, method, { send });
              (ws as any).logins = [...((ws as any).logins ?? []), loginId];
              send({ type: "auth.started", loginId, provider, method });
              log(`login ${provider} (${method}) started`);
              void done
                .then(async () => {
                  log(`login ${provider} ok`);
                  send({ type: "auth.done", loginId, provider, ok: true });
                  send({ type: "auth.providers", providers: await listProviders(pi.cli) });
                  // New credentials can make new models available: refresh everyone's catalog.
                  refreshCatalog(true);
                })
                .catch((err: any) => {
                  const message = String(err?.message ?? err);
                  log(`login ${provider} failed: ${message}`);
                  send({
                    type: "auth.done",
                    loginId,
                    provider,
                    ok: false,
                    error: /cancel|abort/i.test(message) ? "已取消" : message,
                  });
                });
            } catch (err: any) {
              send({ type: "auth.done", loginId: null, provider, ok: false, error: String(err?.message ?? err) });
            }
            return;
          }
          case "auth.answer": {
            if (!(await requireStepUp())) return;
            answerLogin(
              String(msg.loginId ?? ""),
              String(msg.promptId ?? ""),
              typeof msg.value === "string" ? msg.value : null,
            );
            return;
          }
          case "auth.cancel": {
            cancelLogin(String(msg.loginId ?? ""));
            return;
          }
          case "auth.logout": {
            if (!(await requireStepUp())) return;
            const provider = String(msg.provider ?? "");
            await logoutProvider(pi.cli, provider);
            log(`logout ${provider}`);
            send({ type: "auth.providers", providers: await listProviders(pi.cli) });
            refreshCatalog(true);
            return;
          }
          case "commands": {
            // #25: the `/` menu — pi's own commands for this session (extension / template / skill).
            const sessionId = String(msg.sessionId ?? "");
            const session = sessions.get(sessionId);
            const commands = session
              ? await session.commands()
              : (await sessions.skillsFor(sessionId, msg.cwd ? String(msg.cwd) : undefined)).map((sk) => ({
                  name: `skill:${sk.name}`,
                  description: sk.description,
                  source: "skill",
                  viewable: sk.viewable !== false,
                }));
            send({ type: "commands", sessionId, commands });
            return;
          }
          case "skillUsed": {
            bumpSkillUsage(String(msg.name ?? ""));
            sessions.get(String(msg.sessionId ?? ""))?.dropSkillCache();
            return;
          }
          case "rename": {
            if (!(await requireStepUp())) return;
            await sessions.rename(String(msg.sessionId ?? ""), String(msg.name ?? ""));
            return;
          }
          case "manage": {
            // One command for the whole sidebar arrangement; delete is its own destructive action.
            if (!(await requireStepUp())) return;
            const action = String(msg.action ?? "");
            if (action === "arrange") {
              sessions.arrange(msg.pin, msg.order);
              broadcast({ type: "manage", ...manageSnapshot() });
              return;
            }
            if (action === "archive") {
              const on = msg.on !== false;
              sessions.setArchived(Array.isArray(msg.ids) ? msg.ids.map(String) : [], on);
              broadcast({ type: "manage", ...manageSnapshot() });
              return;
            }
            if (action === "opened") {
              // D146 废止了 D125：打开会话不改排列，所以这里什么也不写。仍然回一份快照，是因为
              // 旧页面（缓存里的 bundle）还会先乐观置顶再发这一条 —— 快照把它的 manage 纠正回来。
              broadcast({ type: "manage", ...manageSnapshot() });
              return;
            }
            if (action === "revive") {
              // D386：页面只在打开的是一颗**已归档**的会话时才发这条 —— 取消归档 + 置顶到最前，
              // 否则顶栏那一行与 ★ 行里都没有它（`starredRow()` 排掉归档），左栏也放不回所属工作区。
              sessions.revive(String(msg.id ?? ""));
              broadcast({ type: "manage", ...manageSnapshot() });
              return;
            }
            if (action === "trash" || action === "delete") {
              const report = await sessions.trash(Array.isArray(msg.ids) ? msg.ids.map(String) : []);
              if (report.removed.length) broadcast({ type: "session.gone", ids: report.removed });
              broadcast({ type: "manage", ...manageSnapshot() });
              broadcast({ type: "trash", items: sessions.trashList() });
              // The sheet sits above the transcript, so the outcome has to come back on its own channel.
              if (report.skipped.length || report.removed.length) send({ type: "delete.result", ...report });
              return;
            }
            if (action === "trash.list") {
              send({ type: "trash", items: sessions.trashList() });
              return;
            }
            if (action === "restore") {
              const report = sessions.restore(Array.isArray(msg.ids) ? msg.ids.map(String) : []);
              if (report.restored.length) broadcast({ type: "manage", ...manageSnapshot() });
              broadcast({ type: "trash", items: sessions.trashList() });
              if (report.restored.length)
                broadcast({
                  type: "sessions.list",
                  sessions: sessions.list(),
                  workspace: sessions.workspaces.snapshot(),
                });
              send({ type: "restore.result", ...report });
              return;
            }
            if (action === "purge") {
              // Empty ids = empty the whole bin: that is the only action here that destroys data.
              const report = sessions.purge(Array.isArray(msg.ids) ? msg.ids.map(String) : []);
              broadcast({ type: "trash", items: sessions.trashList() });
              send({ type: "purge.result", ...report });
              return;
            }
            // 工作区（一级分组 = 工程，#94 / D141）：动作都在 workspaces.ts 里，这里只做协议。
            if (action === "ws.list") {
              // 只回缓存里的快照（快）；缓存里没有的 cwd 顺手补上，补齐后会再来一条广播。
              send({ type: "workspaces", workspace: sessions.workspaces.snapshot() });
              void sessions.refreshWorkspaces();
              return;
            }
            if (action === "ws.rename") {
              sessions.workspaces.rename(String(msg.id ?? ""), String(msg.name ?? ""));
              broadcast({ type: "workspaces", workspace: sessions.workspaces.snapshot() });
              return;
            }
            if (action === "ws.resolve") {
              // #278：只读解析「这个目录折回到哪个组」—— 子目录 / worktree 用；不建组、不广播。
              const dir = typeof msg.dir === "string" ? msg.dir : "";
              const group = dir ? await sessions.workspaces.resolveDir(dir) : null;
              send({ type: "ws.resolved", dir, id: group?.id ?? null });
              return;
            }
            if (action === "ws.create") {
              // #278：带 dir = 按目录建组（目录即组身份，已在列表里就只回 id，不再建第二个）；
              // 不带 dir = 老规矩，建一个空壳手动组、由页面接着进入改名。
              const dir = typeof msg.dir === "string" ? msg.dir : "";
              if (dir) {
                // #478：建组当天按天插位（今天这一档的末尾），不看显示名。
                const result = await sessions.workspaces.createDir(dir, sessions.place());
                if (!result.ok || !result.group) {
                  send({ type: "notice", text: result.reason ?? "这个目录没能建成工作区", level: "warn" });
                  return;
                }
                broadcast({ type: "workspaces", workspace: sessions.workspaces.snapshot() });
                // 先广播快照、再回执：页面收到回执时树里已经有这一组了（也可能本来就有）。
                send({ type: "ws.created", id: result.group.id, created: result.created === true });
                return;
              }
              sessions.workspaces.create(String(msg.name ?? ""), sessions.place());
              broadcast({ type: "workspaces", workspace: sessions.workspaces.snapshot() });
              return;
            }
            if (action === "ws.move") {
              // wsId 为空 = 放回工程：删掉 override，让它重新跟着 cwd 走。
              const ids = Array.isArray(msg.ids) ? msg.ids.map(String) : [];
              const wsId = String(msg.wsId ?? "");
              if (wsId && !sessions.workspaces.group(wsId)) {
                send({ type: "notice", text: "这个工作区不在了", level: "warn" });
                return;
              }
              sessions.workspaces.move(ids, wsId);
              broadcast({ type: "workspaces", workspace: sessions.workspaces.snapshot() });
              // 会话的 ws 字段跟着变了，一起广播，免得卡片停在旧组里。
              broadcast({
                type: "sessions.list",
                sessions: sessions.list(),
                workspace: sessions.workspaces.snapshot(),
              });
              return;
            }
            if (action === "ws.row") {
              // #276：id 不存在或 inRow 不是布尔就静默忽略（旧页面 / 坏消息不该换来一条 warn）。
              if (typeof msg.id !== "string" || typeof msg.inRow !== "boolean") return;
              if (!sessions.workspaces.group(msg.id)) return;
              sessions.workspaces.setRow(msg.id, msg.inRow);
              broadcast({ type: "workspaces", workspace: sessions.workspaces.snapshot() });
              return;
            }
            if (action === "ws.delete") {
              const id = String(msg.id ?? "");
              const sessionIds = Array.isArray(msg.sessionIds) ? msg.sessionIds.map(String) : undefined;
              const result = await sessions.deleteWorkspace(id, sessionIds);
              const report = result.report;
              if (report?.removed.length) broadcast({ type: "session.gone", ids: report.removed });
              broadcast({ type: "manage", ...manageSnapshot() });
              broadcast({ type: "trash", items: sessions.trashList() });
              broadcast({ type: "workspaces", workspace: sessions.workspaces.snapshot() });
              broadcast({
                type: "sessions.list",
                sessions: sessions.list(),
                workspace: sessions.workspaces.snapshot(),
              });
              send({
                type: "ws.delete.result",
                id,
                deleted: result.deleted,
                reasonCode: result.reasonCode,
                ...(report ?? {}),
              });
              return;
            }
            if (action === "ws.drop") {
              // Legacy clients may only remove empty groups; populated-workspace deletion requires confirmation.
              const id = String(msg.id ?? "");
              const result = sessions.dropWorkspace(id);
              if (!result.ok) {
                send({ type: "notice", text: result.reason ?? "这个工作区不能删", level: "warn" });
                return;
              }
              broadcast({ type: "workspaces", workspace: sessions.workspaces.snapshot() });
              // 删组会顺手清掉还指着它的 override，会话的 `ws` 跟着挪窝 —— 一起广播，别让卡片停在死组里。
              broadcast({
                type: "sessions.list",
                sessions: sessions.list(),
                workspace: sessions.workspaces.snapshot(),
              });
              return;
            }
            if (action === "ws.tabs") {
              // #173：`order` 是全量组序（含折叠组），与 `max` 各自可缺省；缺省的那个一个字都不动。
              const result = sessions.workspaces.setTabs({ order: msg.order, max: msg.max });
              if (!result.ok) {
                send({ type: "notice", text: result.reason ?? "标签行顺序没保存", level: "warn" });
                return;
              }
              broadcast({ type: "workspaces", workspace: sessions.workspaces.snapshot() });
              return;
            }
            send({ type: "notice", text: `未知的管理操作 ${action}`, level: "warn" });
            return;
          }
          case "close": {
            if (!(await requireStepUp())) return;
            await sessions.close(msg.sessionId);
            return;
          }
          default:
            send({ type: "notice", text: `未知指令 ${msg.type}`, level: "warn" });
        }
      } catch (err: any) {
        const sessionId = typeof msg.sessionId === "string" ? msg.sessionId : "";
        const message = String(err?.message ?? err);
        if (sessionId && message === "找不到这个会话") {
          send({ type: "error", sessionId, code: "session_not_found", message });
          return;
        }
        send({ type: "notice", text: message, level: "error" });
      }
    });
  });

  // D430：`archivedAt` 是后加的字段，旧 manage.json 里归档没有时间戳。开机补一个「此刻」并落盘
  // 一次 —— 不然每次重启都从零开始算，一条常重启的桥永远收不掉已归档的会话。只在真有缺口时写。
  const backfilled = sessions.manage.backfillArchived(Date.now());
  if (backfilled) log(`manage: 给 ${backfilled} 条已归档会话补了归档时间（D430）`);

  sessions.startGc((id) => [...wss.clients].some((client) => (client as any).watching === id));

  // 有壳时（壳把 `PI_HOST_LINK` 塞进环境）：监听零号口，流量全由壳转进来；pid 文件、公网口、隧道都归壳。
  const linkedPath = process.env.PI_HOST_LINK ?? "";

  process.on("exit", () => {
    peer.stop();
    updates.stop();
    // 有壳时 pid 文件写的是壳的 pid，脑不许动它。
    if (!linkedPath) removePidFile(cfg.port);
  });

  // 主动停桥时壳可能比脑先走：shutdown() 一旦开始，link 断开就不能再把进程直接带走。
  // 否则 stopAllReviews() 的收尾和状态写回会被截断（用户关桥后仍可能留下 worker）。
  let shuttingDown = false;

  // 有壳时脑只接受壳的转发，所以只绑回环；公网面那个口子由壳来听。
  server.listen(linkedPath ? 0 : cfg.port, linkedPath ? "127.0.0.1" : cfg.host, async () => {
    let pagePort = cfg.port;
    if (linkedPath) {
      const addr = server.address();
      const internalPort = typeof addr === "object" && addr ? addr.port : 0;
      try {
        const link = await BrainLink.connect(linkedPath);
        const welcome = await link.hello({ buildId: BUILD_ID, internalPort });
        setBrainLink(link);
        // 终端推送改走新 link（#813 A）：换代之后壳发来的 term-data/term-exit 才到得了新脑。
        if (terminals instanceof RemoteTerminals) terminals.reattach();
        if (welcome.publicPort) pagePort = welcome.publicPort;
        // 壳叫停：先收会话再退，子进程的生死本来就在壳手里。
        link.on("shutdown", () => void shutdown());
        link.on("closed", () => {
          log("host: 壳断开了，脑退出");
          // 主动停桥时壳先发 shutdown、再等脑断开；这时候 shutdown() 已经在收尾了，
          // 让它把 stopAllReviews() 写完，别在这里抢着 process.exit。
          if (!shuttingDown) process.exit(0);
        });
        // 被换下的那一代：先把隧道收回来再走，不然 cloudflared 会成孤儿。
        link.on("retire", () => {
          // 换代期间收到的 SIGTERM 不能再走 shutdown()：那会把刚交接过来的评审 worker 收掉。
          // 如果 shutdown() 已经在跑，更不能抢它的 process.exit（会截断 stopAllReviews）。
          if (shuttingDown) return;
          shuttingDown = true;
          log("host: 被换下，退出");
          try {
            tunnel.stop();
            // **这里绝不能 sessions.shutdown()**（D407）：子进程的生死在壳手里，关一批会话就会把
            // 正在跑的那一轮杀掉 —— 那正是「热部署打断回话」本身。把锁交出去就好。
            sessions.releaseLocks();
          } finally {
            // 收尾失败也必须退出：壳在等这条连接关掉，挂住只会把换代拖成整组重启。
            process.exit(0);
          }
        });
        // 新脑上来之后接管壳里还活着的会话：页面不必重新点，否则它会退回「只读预览」。
        link.on("activate", () => {
          void sessions
            .adoptLinked(link.liveSessionIds())
            .catch((err) => log(`host: 接管在跑的会话失败：${(err as Error).message}`));
        });
        link.ready();
        log(`host: 接上壳 ${welcome.hostBuildId}（公网口 ${pagePort}，内部 ${internalPort}）`);
      } catch (err) {
        log(`host: 连不上壳 ${linkedPath}：${(err as Error).message}`);
        process.exit(1);
      }
    }
    // pid 文件：更新器靠它找到并重启「这一个」进程（见 pidfile.ts 的注释）。有壳时写的是壳的 pid。
    if (!linkedPath) writePidFile(cfg.port);
    // #455：上传暂存区顺手清掉 30 天没动过的会话目录与残留临时文件；失败只当没看见。
    const prunedUploads = pruneUploads();
    if (prunedUploads) log(`uploads: cleaned ${prunedUploads} stale item(s)`);
    log(`listening on http://${cfg.host}:${cfg.port}`);
    // D209：启动时探一次引擎，排错时第一眼看日志就知道「这台机器能不能站内翻页」。
    const slidesProbed = slidesProbe();
    log(
      `slides: ${slidesProbed.available ? "PowerPoint" : "no PowerPoint"}` +
        `${slidesProbed.exe ? ` (${slidesProbed.exe})` : ""}`,
    );
    // 评审面板一打开就要有答案：`ocr version` 冷的时候要好几秒到十几秒（node launcher + Go 二进制），
    // 真等到用户点开面板再探，那一屏就白等（以前还会因为超时报成「没装」）。这里只热缓存。
    void ocrStatus()
      .then((ocr) => log(`review: ocr ${ocr.installed ? ocr.version || "已装（版本读不到）" : "没装"}`))
      .catch(() => {});
    const pageUrl = `http://127.0.0.1:${pagePort}`;
    console.log(`\n  pi-web-client 已启动：${pageUrl}`);
    if (fresh) console.log(`  口令（首次生成，只显示这一次）：${fresh}\n`);
    else console.log(`  口令在 ${statePath("passphrase.txt")}\n`);
    // 人手动在终端里 `npm start` 时把页面带出来；后台重启（看门狗 / 热部署 / 测试环境）不动浏览器。
    if (shouldOpenPage()) openPage(pageUrl);
    if (cfg.tunnelAuto && tunnelBin) tunnel.start();
    // 文件搜索：开库几乎不耗时；已经有索引就直接能查，没有才起首次扫描（不堵住 listen 回调）。
    // D395：**首次扫描只给用户自己的那份状态目录**。测试 / 探针 / 第二实例都用 `PI_WEB_STATE`
    // 指到别处，它们并不会搜文件，却每一份都要扫一遍整盘（实测 313 份 1.2 GB 的索引、9 GB 磁盘、
    // 满盘 IO 把 load 顶到 20）。那种实例等面板里真按「开始」再建；要它开机就扫就 `PI_WEB_FILEINDEX=1`。
    const autoScan = autoScanOnBoot(stateDirIsDefault());
    void fileIndex
      .open()
      .then(() => {
        const st = fileIndex.status();
        log(`filesearch: ${st.state} (${st.indexed} entries)${autoScan ? "" : "，临时状态目录不自动扫描"}`);
        if (st.state === "off" && autoScan) fileIndex.start();
      })
      .catch((err) => log(`filesearch: open failed: ${String(err)}`));
    // D161: pin 「the default permission as of now」 onto sessions the bridge has never looked at.
    // Async and best-effort: a session list that is a second late costs nothing, a crash on boot costs all.
    void sessions
      .pinAll()
      .then((n) => n && log(`pinned default permission on ${n} session(s)`))
      .catch(() => {});
  });

  const shutdown = async (stopReviews = true) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log("shutting down");
    // 收尾期间壳可能已经走了：给一个上限，别让残留的脑永远挂着。
    const forceExit = setTimeout(() => {
      log("shutting down: 超时，强制退出");
      // 非零退出：更新器 / 外部监控能区分「干净停机」与「收尾超时被踢」。
      process.exit(1);
    }, 10_000);
    forceExit.unref();
    try {
      fileIndex.close();
      terminals.closeAll();
      tunnel.stop();
      // 整组停机才停评审：换脑（retire）不走这里；更新器会先显式请求 keepReviews=1，
      // 只有「真正停桥」（页面停止 / SIGTERM / SIGINT）才把 detached worker 收掉（D446）。
      if (stopReviews) await stopAllReviews();
      await sessions.shutdown();
      // Closing the bridge is closing 随手问: a clean exit leaves nothing to resume.
      resetScratchDir();
      server.close();
      clearTimeout(forceExit);
      process.exit(0);
    } catch (err) {
      // sessions.shutdown / server.close 抛错时不能把 async shutdown 变成未处理 rejection。
      log(`shutting down: 收尾失败：${String(err)}`);
      process.exit(1);
    }
  };
  process.on("SIGINT", () => void shutdown());
  // 真正停桥（systemd stop / 手工 kill -TERM）：评审要收掉。
  // 更新器要保留评审时，先显式请求 `/api/host/stop?keepReviews=1`，由壳走换代交接。
  process.on("SIGTERM", () => void shutdown());
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
