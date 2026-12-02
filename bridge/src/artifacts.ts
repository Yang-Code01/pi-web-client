/**
 * D208: 「这个会话的产物里，哪些是新建的、哪些改过、改了多少」。
 *
 * 一个文件的新增 / 修改不是工具能回答的问题 —— `write` 覆盖一个已有文件时和新建一个文件长得一模一样，
 * 所以判定必须拿「会话开始前的那份原文」去比。这份原文由 `bridge/ext/artifact-snapshot.ts` 在
 * `tool_call` 钩子里抓：钩子被 pi await，桥在这段时间里读完磁盘，写入还没发生，零竞态。
 *
 * 抓不到基线的情况（桥重启过、扩展被关、文件在会话前就改过）不猜：能问 git 就标「按 git 估算」，
 * 问不到就老实说「未知」。界面上的徽章宁可少一个，也不能把「我猜的」画成「事实」。
 *
 * 存的东西很小：每个会话一个目录（statePath('artifacts', sessionId)），
 * index.json 记元数据，`<sha256(abs)>.orig` 存第一次被写之前的字节（仅文本、≤2 MB）。
 * 删会话时整目录删掉，不额外维护生命周期。
 */

import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { countLines, diffTexts, looksBinary, type DiffHunk } from "./diff.ts";
import { statePath } from "./paths.ts";
import { resolvePreviewPath } from "./preview.ts";
import { utf8Bytes } from "./sheet/gbk.ts";

const run = promisify(execFile);

export type ArtifactStatus = "new" | "modified" | "same" | "deleted" | "unknown";

export interface ArtifactInput {
  path: string;
  tool: string;
  writes: number;
  /** 这条来自交付工具（`open_preview`）而不是写入工具：没有写入前基线时换一种说法（D275）。 */
  delivered?: boolean;
  /** 这条来自 AI 回复正文提及的路径：桥会校验文件存在且 mtime 晚于会话开始后才收录。 */
  mentioned?: boolean;
}

export interface ArtifactRow {
  /** 模型写的那个路径（行里显示它，点开时也用它）。 */
  path: string;
  abs: string;
  status: ArtifactStatus;
  tool: string;
  writes: number;
  added: number;
  removed: number;
  /** 基线来自 git（会话开始时没有快照）。 */
  estimate: boolean;
  binary: boolean;
  diffable: boolean;
  sizeBefore: number | null;
  sizeAfter: number | null;
  /** 为什么是未知 / 为什么只能给统计。是码不是句子：文案在页面的 tr() 里（D208）。 */
  why?: ArtifactWhy;
}

/** `why` 的取值。桥不拼中文，页面按码取译文。 */
export type ArtifactWhy =
  | "no-baseline"
  | "delivered-only"
  | "mentioned-only"
  | "git-head-missing"
  | "snapshot-too-big"
  | "size-only"
  | "binary-size-only"
  | "built-then-deleted"
  | "diff-too-large"
  | "diff-rewrite";

export interface ArtifactSummary {
  new: number;
  modified: number;
  same: number;
  deleted: number;
  unknown: number;
  added: number;
  removed: number;
}

export interface ArtifactList {
  items: ArtifactRow[];
  summary: ArtifactSummary;
  /** exact = 每个文件都有写入前的原文；partial = 一部分；none = 一个都没有。 */
  baseline: "exact" | "partial" | "none";
}

export interface ArtifactDiff {
  path: string;
  abs: string;
  status: ArtifactStatus;
  estimate: boolean;
  binary: boolean;
  added: number;
  removed: number;
  hunks: DiffHunk[];
  truncated: boolean;
  reason?: string;
  sizeBefore: number | null;
  sizeAfter: number | null;
}

/** 与预览编辑同一个上限：超过它就只记元数据。 */
const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024;
const MAX_FILES = 500;
const MAX_STORAGE_BYTES = 50 * 1024 * 1024;
const isWin = process.platform === "win32";

interface Snap {
  /** 抓基线的那个绝对路径（Windows 上按大小写不敏感比，但存原样给人看）。 */
  abs: string;
  existed: boolean;
  size: number;
  mtime: number;
  /** 字节存在 `<sha256(abs)>.orig` 里。 */
  stored: boolean;
  binary: boolean;
  at: number;
}

interface SnapIndex {
  v: 1;
  bytes: number;
  files: Record<string, Snap>;
}

function safeId(sessionId: string): string {
  return (
    String(sessionId || "")
      .replace(/[^A-Za-z0-9._-]/g, "_")
      .slice(0, 80) || "unknown"
  );
}

export function snapshotDir(sessionId: string): string {
  return statePath("artifacts", safeId(sessionId));
}

function indexFile(dir: string): string {
  return path.join(dir, "index.json");
}

function keyOf(abs: string): string {
  return isWin ? abs.toLowerCase() : abs;
}

function origFile(dir: string, abs: string): string {
  return path.join(dir, `${crypto.createHash("sha256").update(keyOf(abs)).digest("hex")}.orig`);
}

function readIndex(dir: string): SnapIndex {
  try {
    const raw = JSON.parse(fs.readFileSync(indexFile(dir), "utf8"));
    if (raw && raw.v === 1 && raw.files && typeof raw.files === "object") {
      return { v: 1, bytes: Number(raw.bytes) || 0, files: raw.files as Record<string, Snap> };
    }
  } catch {
    /* 没索引 / 坏了：当成空的重来，别让一次坏写挡住整个弹窗 */
  }
  return { v: 1, bytes: 0, files: {} };
}

function writeIndex(dir: string, idx: SnapIndex): void {
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${indexFile(dir)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(idx));
  fs.renameSync(tmp, indexFile(dir));
}

function decode(buf: Buffer): string {
  return utf8Bytes(buf) ? buf.toString("utf8") : new TextDecoder("gbk").decode(buf);
}

function readOrNull(abs: string): Buffer | null {
  try {
    return fs.readFileSync(abs);
  } catch {
    return null;
  }
}

function statOrNull(abs: string): fs.Stats | null {
  try {
    const st = fs.statSync(abs);
    return st.isFile() ? st : null;
  } catch {
    return null;
  }
}

/**
 * 记下这个文件「现在」的样子 —— 只在第一次见到它时真写盘。之后同一个文件被改多少次都不再采，
 * 基线永远是会话开始前那一份。
 */
export function recordSnapshot(sessionId: string, abs: string): { kept: boolean; snap: Snap | null } {
  const dir = snapshotDir(sessionId);
  const idx = readIndex(dir);
  const key = keyOf(abs);
  const seen = idx.files[key];
  if (seen) return { kept: true, snap: seen };
  if (Object.keys(idx.files).length >= MAX_FILES) return { kept: false, snap: null };

  const st = statOrNull(abs);
  const snap: Snap = {
    abs,
    existed: Boolean(st),
    size: st?.size ?? 0,
    mtime: st?.mtimeMs ?? 0,
    stored: false,
    binary: false,
    at: Date.now(),
  };
  if (st && st.size <= MAX_SNAPSHOT_BYTES) {
    const buf = readOrNull(abs);
    if (buf) {
      snap.binary = looksBinary(buf);
      if (!snap.binary) {
        if (idx.bytes + buf.length <= MAX_STORAGE_BYTES) {
          try {
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(origFile(dir, abs), buf);
            snap.stored = true;
            idx.bytes += buf.length;
          } catch {
            /* 写不进就不存字节：状态会退化成「按大小猜」，比崩掉强 */
          }
        }
      }
    }
  }
  idx.files[key] = snap;
  writeIndex(dir, idx);
  return { kept: false, snap };
}

/** 基线字节：stored 时读 .orig，existed=false 时是空文件，没基线时 null。 */
function baselineBytes(dir: string, snap: Snap): Buffer | null {
  if (!snap.existed) return Buffer.alloc(0);
  if (!snap.stored) return null;
  return readOrNull(origFile(dir, snap.abs));
}

// ------------------------------------------------------------------ git 兜底
async function gitBytes(cwd: string, args: string[]): Promise<Buffer | null> {
  try {
    const { stdout } = await run("git", ["-C", cwd, "-c", "core.fsmonitor=false", ...args], {
      timeout: 4000,
      windowsHide: true,
      encoding: "buffer",
      maxBuffer: 8 * 1024 * 1024,
    });
    return Buffer.isBuffer(stdout) ? stdout : null;
  } catch {
    return null;
  }
}

async function gitRoot(cwd: string): Promise<string | null> {
  const out = await gitBytes(cwd, ["rev-parse", "--show-toplevel"]);
  const text = out ? out.toString("utf8").trim() : "";
  return text ? path.resolve(text) : null;
}

function realOr(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

/**
 * 文件相对仓库根的路径（git 命令都在仓库根跑）。cwd 可能是子目录，也可能是 Windows 的 8.3 短名
 * （`YANGQM~1`），而 `rev-parse --show-toplevel` 给的是长名 —— 两边都走 realpath 再比。
 * 文件本身可能已经删了，所以只 realpath cwd，再把「相对 cwd 的那段」接上去。
 */
function gitRel(root: string, cwd: string, abs: string): string {
  return path.relative(realOr(root), path.resolve(realOr(cwd), path.relative(cwd, abs)));
}

async function gitTracked(root: string, rel: string): Promise<boolean> {
  const out = await gitBytes(root, ["ls-files", "--error-unmatch", "--", rel]);
  return out !== null;
}

/** HEAD 里那份内容。空仓库 / 没这个路径 → null。 */
async function gitHeadBytes(root: string, rel: string): Promise<Buffer | null> {
  return gitBytes(root, ["show", `HEAD:${rel.split(path.sep).join("/")}`]);
}

interface Resolved {
  input: ArtifactInput;
  abs: string;
}

// ------------------------------------------------------------------ 列表
function emptySummary(): ArtifactSummary {
  return { new: 0, modified: 0, same: 0, deleted: 0, unknown: 0, added: 0, removed: 0 };
}

function parseTimeMs(v?: string | number): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim()) {
    const ms = Date.parse(v);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

/**
 * 把「这个会话写过的路径」和「写入前的原文」对上，给出每一行的状态。
 *
 * `inputs` 由页面给（它重放历史时就在收集 write/edit，按最近写的在前）。桥只负责解析路径、
 * 查基线、算行数 —— 路径来自已登录页面，读盘这件事它本来就能通过 /api/preview 做，没有新权限。
 */
export async function listArtifacts(
  sessionId: string,
  cwd: string,
  inputs: ArtifactInput[],
  opts: { startedAt?: string | number } = {},
): Promise<ArtifactList> {
  const dir = snapshotDir(sessionId);
  const idx = readIndex(dir);
  const startedAtMs = parseTimeMs(opts.startedAt);
  const byKey = new Map<string, Resolved>();
  for (const input of inputs) {
    let abs: string;
    try {
      abs = resolvePreviewPath({ cwd }, String(input.path || ""));
    } catch {
      continue;
    }
    const key = keyOf(abs);
    const prev = byKey.get(key);
    const next: Resolved = {
      input: { ...input, writes: Math.max(1, Number(input.writes) || 1) },
      abs,
    };
    if (!prev) {
      byKey.set(key, next);
    } else if (prev.input.mentioned && !input.mentioned) {
      // 真实写入 / 交付记录优先于回复正文提及（不同写法如相对路径 vs 绝对路径可能撞到同一个 abs）。
      byKey.set(key, next);
    }
  }
  const resolved = [...byKey.values()];

  const root = resolved.some((r) => !idx.files[keyOf(r.abs)]) ? await gitRoot(cwd) : null;
  const items: ArtifactRow[] = [];
  let exact = 0;

  for (const r of resolved) {
    const st = statOrNull(r.abs);
    if (r.input.mentioned) {
      // 回复提及的路径只作补收：必须是本会话开始后写过 / 改过的真实文件，过滤掉旧参考文件与不存在的路径。
      if (!st || !st.isFile()) continue;
      if (startedAtMs !== null && st.mtimeMs < startedAtMs - 1000) continue;
    }
    const now = st && st.size <= MAX_SNAPSHOT_BYTES ? readOrNull(r.abs) : null;
    const snap = idx.files[keyOf(r.abs)];
    let before: Buffer | null = null;
    let known = false;
    let estimate = false;
    // HEAD 里没有、又没有快照：按 git 估算就是「新增」，不能拿空基线算成「修改 +N −0」。
    let gitNew = false;
    let why: ArtifactWhy | undefined;
    // git 命令在仓库根跑，路径就得按仓库根算；cwd 是子目录时 r.rel（相对 cwd）会对不上。
    const rel = root ? gitRel(root, cwd, r.abs) : "";

    if (snap) {
      before = baselineBytes(dir, snap);
      known = before !== null;
      if (!known && !snap.binary) why = "snapshot-too-big";
      if (before !== null) exact++;
    } else if (root && rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
      if (await gitTracked(root, rel)) {
        before = await gitHeadBytes(root, rel);
        known = before !== null;
        estimate = known;
        if (!known) why = "git-head-missing";
      } else if (st) {
        before = Buffer.alloc(0);
        known = true;
        estimate = true;
        gitNew = true;
      }
    }
    // 脚本 / 程序生成的交付文件本来就没有写入前原文（D275）：别把「桥没在运行」这句错话扣在它头上。
    if (!known && !why) {
      if (r.input.mentioned) why = "mentioned-only";
      else if (r.input.delivered) why = "delivered-only";
      else why = "no-baseline";
    }

    const binary =
      Boolean(snap?.binary) || Boolean(now && looksBinary(now)) || Boolean(!now && before && looksBinary(before));
    const sizeBefore = snap ? (snap.existed ? snap.size : null) : before && !gitNew ? before.length : null;
    const sizeAfter = st ? st.size : null;

    let status: ArtifactStatus = "unknown";
    let added = 0;
    let removed = 0;
    let diffable = false;

    if (known && before) {
      if ((snap && !snap.existed) || gitNew) {
        // 基线明确「当时不存在」。
        if (st) {
          status = "new";
          added = binary ? 0 : countLines(now ? decode(now) : "");
          diffable = !binary;
        } else {
          status = "same";
          why = "built-then-deleted";
        }
      } else if (!st) {
        status = "deleted";
        removed = binary ? 0 : countLines(decode(before));
        diffable = !binary;
      } else if (binary) {
        status = before.length === st.size && now && before.equals(now) ? "same" : "modified";
      } else if (!now) {
        // 没取到内容（超过 2 MB / 读不了）：只能证明「大小变了」，不能拿空文本当真去 diff。
        // 以前 `now` 为 null 时按空串比，报成「删掉了全部行」，跟详情页的 too-large 自相矛盾。
        status = "modified";
        diffable = false;
        why = "diff-too-large";
      } else if (before.equals(now)) {
        status = "same";
      } else {
        // 不直接比字节：CRLF ↔ LF 在 diff 里会被归一，比字节会把它算成「整个文件重写」。
        const text = now ? decode(now) : "";
        const d = diffTexts(decode(before), text);
        const unchanged = d.added === 0 && d.removed === 0;
        // too-large 时 diffTexts 回 0/0 —— 那是「没比」，不是「没变」；写成「未变」就是编事实。
        const tooLarge = d.reason === "too-large";
        status = tooLarge ? "unknown" : unchanged ? "same" : "modified";
        added = d.added;
        removed = d.removed;
        diffable = !unchanged && !tooLarge;
        if (tooLarge) why = "diff-too-large";
        else if (d.reason === "rewrite") why = "diff-rewrite";
      }
    } else if (snap && snap.existed && st) {
      // 没存字节但知道当时存在：只能比大小，说清楚这是猜的。
      status = st.size === snap.size && st.mtimeMs === snap.mtime ? "same" : "modified";
      why = snap.binary ? "binary-size-only" : "size-only";
    }

    items.push({
      path: r.input.path,
      abs: r.abs,
      status,
      tool: r.input.tool || "write",
      writes: r.input.writes,
      added,
      removed,
      estimate,
      binary,
      diffable,
      sizeBefore,
      sizeAfter,
      why,
    });
  }

  const summary = emptySummary();
  for (const it of items) {
    summary[it.status]++;
    summary.added += it.added;
    summary.removed += it.removed;
  }
  const baseline = items.length === 0 ? "none" : exact === items.length ? "exact" : exact === 0 ? "none" : "partial";
  return { items, summary, baseline };
}

// ------------------------------------------------------------------ 单个文件的差异
export async function diffArtifact(sessionId: string, cwd: string, rawPath: string): Promise<ArtifactDiff> {
  const abs = resolvePreviewPath({ cwd }, rawPath);
  const dir = snapshotDir(sessionId);
  const idx = readIndex(dir);
  const snap = idx.files[keyOf(abs)];
  const st = statOrNull(abs);
  const now = st && st.size <= MAX_SNAPSHOT_BYTES ? readOrNull(abs) : null;

  let before: Buffer | null = null;
  let estimate = false;
  let status: ArtifactStatus = "unknown";
  if (snap) {
    before = baselineBytes(dir, snap);
    status = !snap.existed ? "new" : st ? "modified" : "deleted";
    if (!snap.existed) before = Buffer.alloc(0);
  } else {
    const root = await gitRoot(cwd);
    const rel = root ? gitRel(root, cwd, abs) : "";
    if (root && rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
      if (await gitTracked(root, rel)) {
        before = await gitHeadBytes(root, rel);
        estimate = true;
        status = st ? "modified" : "deleted";
      } else if (st) {
        // 跟列表一致：HEAD 里没有的文件按 git 估算是新增，全文都算加的行。
        before = Buffer.alloc(0);
        estimate = true;
        status = "new";
      }
    }
  }

  const binary =
    Boolean(snap?.binary) || Boolean(now && looksBinary(now)) || Boolean(!now && before && looksBinary(before));
  const base: ArtifactDiff = {
    path: rawPath,
    abs,
    status,
    estimate,
    binary,
    added: 0,
    removed: 0,
    hunks: [],
    truncated: false,
    sizeBefore: before ? before.length : null,
    sizeAfter: st ? st.size : null,
  };
  // 二进制只报大小变化，没有字节也没什么可说的 —— 先于 no-baseline 判断。
  if (binary) return { ...base, reason: "binary" };
  if (before === null) {
    return { ...base, reason: "no-baseline" };
  }

  const beforeText = decode(before);
  const afterText = !st ? "" : now ? decode(now) : "";
  if (!st) {
    const d = diffTexts(beforeText, "");
    return {
      ...base,
      status: "deleted",
      added: d.added,
      removed: d.removed,
      hunks: d.hunks,
      truncated: d.truncated,
      reason: d.reason,
    };
  }
  if (!now && st.size > MAX_SNAPSHOT_BYTES) {
    return { ...base, status: "modified", reason: "too-large" };
  }
  const d = diffTexts(beforeText, afterText);
  const same = d.added === 0 && d.removed === 0;
  return {
    ...base,
    status: same ? "same" : (snap && !snap.existed) || status === "new" ? "new" : "modified",
    added: d.added,
    removed: d.removed,
    hunks: d.hunks,
    truncated: d.truncated,
    reason: d.reason,
  };
}

/** 删会话时一起清掉（跟 trash / logs 一样的生命周期，D208）。 */
export function forgetSession(sessionId: string): void {
  try {
    fs.rmSync(snapshotDir(sessionId), { recursive: true, force: true });
  } catch {
    /* 删不掉只是留垃圾，不影响会话本身 */
  }
}
