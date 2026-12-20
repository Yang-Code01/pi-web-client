/**
 * 局域网市场 · git 技能的受控同步、3-way 冲突检测与 unified diff 解析纯引擎。
 *
 * 替代过去 `clearWorktree()` 盲目清空整仓覆盖的做法：
 * - 本地源目录只读出非忽略且非符号链接的文件；
 * - 保护名单（README / LICENSE / .gitignore / .gitea/** / .github/**）在远端存在且本地缺失时标记 S（保留）；
 * - 当 base / local / remote 三方内容均存在时做 3-way 状态分类：双方修改同一文件且结果不同即标记 C（冲突）。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isIgnoredSkillFile, isProtectedRepoFile, normalizeRelPath } from "./market-git-bindings.ts";
import { runGit } from "./market-git-remote.ts";
import { updateSkillFrontmatter, type SkillMarketFields } from "./market-git-skill.ts";

export type SyncState = "untracked" | "clean" | "ahead" | "behind" | "diverged" | "archived";
export type FileChangeStatus = "A" | "M" | "D" | "C" | "S" | "I";

export interface DiffLine {
  t: "hunk" | "ctx" | "add" | "del" | "conf";
  o?: number | "";
  n?: number | "";
  txt: string;
}

export interface FileChangeItem {
  path: string;
  status: FileChangeStatus;
  ins: number;
  del: number;
  reason?: string;
  diff: DiffLine[];
}

export interface DirSnapshot {
  included: Map<string, Buffer>;
  ignored: string[];
}

const MAX_FILES = 1000;
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_DIFF_LINES = 400;

function walkDir(rootDir: string, curDir: string, snap: DirSnapshot): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(curDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const abs = path.join(curDir, entry.name);
    const rawRel = path.relative(rootDir, abs).split(path.sep).join("/");
    if (isIgnoredSkillFile(rawRel)) {
      snap.ignored.push(entry.isDirectory() ? `${rawRel}/` : rawRel);
      continue;
    }
    let st: fs.Stats;
    try {
      st = fs.lstatSync(abs);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) {
      snap.ignored.push(`${rawRel} (symlink)`);
      continue;
    }
    if (st.isDirectory()) {
      walkDir(rootDir, abs, snap);
      continue;
    }
    if (!st.isFile() || st.size > MAX_FILE_BYTES || snap.included.size >= MAX_FILES) {
      if (st.isFile()) snap.ignored.push(`${rawRel} (skipped)`);
      continue;
    }
    const norm = normalizeRelPath(rawRel);
    if (!norm) continue;
    snap.included.set(norm, fs.readFileSync(abs));
  }
}

/** 读取目录文件快照（含默认忽略项列表，用于 UI 透明提示）。 */
export function snapshotDir(rootDir: string, fields?: SkillMarketFields): DirSnapshot {
  const snap: DirSnapshot = { included: new Map(), ignored: [] };
  if (!fs.existsSync(rootDir)) return snap;
  walkDir(rootDir, rootDir, snap);
  if (fields && snap.included.has("SKILL.md")) {
    const cur = snap.included.get("SKILL.md")!.toString("utf8");
    try {
      const next = updateSkillFrontmatter(cur, fields);
      if (next !== cur) snap.included.set("SKILL.md", Buffer.from(next, "utf8"));
    } catch {
      /* frontmatter 损坏时保留原文，由发布步骤报错 */
    }
  }
  snap.ignored.sort((a, b) => a.localeCompare(b));
  return snap;
}

/** 从裸仓的指定 commit 读取树内所有普通文件到内存 Map。 */
export async function snapshotCommit(cacheDir: string, commit: string): Promise<Map<string, Buffer>> {
  const out = new Map<string, Buffer>();
  if (!commit || !fs.existsSync(path.join(cacheDir, "HEAD"))) return out;
  const listed = await runGit(["-C", cacheDir, "ls-tree", "-r", "-z", "--full-tree", commit]);
  if (listed.code !== 0 || !listed.stdout) return out;
  const rows = listed.stdout.split("\0").filter(Boolean);
  for (const row of rows) {
    if (out.size >= MAX_FILES) break;
    const tab = row.indexOf("\t");
    if (tab < 0) continue;
    const meta = row.slice(0, tab).split(/\s+/);
    const mode = meta[0];
    const objType = meta[1];
    const oid = meta[2];
    const rel = normalizeRelPath(row.slice(tab + 1));
    if (!rel || objType !== "blob" || mode === "120000" || isIgnoredSkillFile(rel)) continue;
    const blob = await runGit(["-C", cacheDir, "cat-file", "-p", oid]);
    if (blob.code !== 0) continue;
    const buf = Buffer.from(blob.stdout, "utf8");
    if (buf.length <= MAX_FILE_BYTES) out.set(rel, buf);
  }
  return out;
}

function isBinaryBuf(buf: Buffer | undefined): boolean {
  if (!buf) return false;
  const len = Math.min(buf.length, 4096);
  for (let i = 0; i < len; i++) if (buf[i] === 0) return true;
  return false;
}

/** 把 `git diff -U3` 的文本输出解析成带行号的结构化行数组。 */
export function parseUnifiedDiff(raw: string): { diff: DiffLine[]; ins: number; del: number } {
  const lines = raw.split(/\r?\n/);
  const diff: DiffLine[] = [];
  let oldNo = 0;
  let newNo = 0;
  let ins = 0;
  let del = 0;
  let inHunk = false;
  for (const line of lines) {
    if (line.startsWith("@@ ")) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
      oldNo = m ? Number(m[1]) : 1;
      newNo = m ? Number(m[2]) : 1;
      inHunk = true;
      if (diff.length < MAX_DIFF_LINES) diff.push({ t: "hunk", txt: line });
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith("\\ ")) continue;
    if (line.startsWith("+")) {
      ins += 1;
      if (diff.length < MAX_DIFF_LINES) diff.push({ t: "add", o: "", n: newNo, txt: line.slice(1) });
      newNo += 1;
    } else if (line.startsWith("-")) {
      del += 1;
      if (diff.length < MAX_DIFF_LINES) diff.push({ t: "del", o: oldNo, n: "", txt: line.slice(1) });
      oldNo += 1;
    } else if (line.startsWith(" ")) {
      if (diff.length < MAX_DIFF_LINES) diff.push({ t: "ctx", o: oldNo, n: newNo, txt: line.slice(1) });
      oldNo += 1;
      newNo += 1;
    }
  }
  return { diff, ins, del };
}

/** 用 `git diff --no-index` 生成两个内存缓冲区的 unified diff（二进制友好）。 */
export async function diffBuffers(
  oldBuf: Buffer | undefined,
  newBuf: Buffer | undefined,
): Promise<{ diff: DiffLine[]; ins: number; del: number }> {
  if (isBinaryBuf(oldBuf) || isBinaryBuf(newBuf)) {
    return {
      diff: [{ t: "hunk", txt: "@@ 二进制文件差异 @@" }],
      ins: newBuf ? 1 : 0,
      del: oldBuf ? 1 : 0,
    };
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-git-diff-"));
  try {
    const a = path.join(tmp, "a.txt");
    const b = path.join(tmp, "b.txt");
    fs.writeFileSync(a, oldBuf ?? Buffer.alloc(0));
    fs.writeFileSync(b, newBuf ?? Buffer.alloc(0));
    const res = await runGit(["diff", "--no-index", "--no-color", "-U3", "--", a, b]);
    if (!res.stdout) return { diff: [], ins: 0, del: 0 };
    return parseUnifiedDiff(res.stdout);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function bufEq(a: Buffer | undefined, b: Buffer | undefined): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.equals(b);
}

function buildConflictDiff(localBuf: Buffer | undefined, remoteBuf: Buffer | undefined): DiffLine[] {
  const localLines = (localBuf?.toString("utf8") ?? "").split(/\r?\n/).slice(0, 60);
  const remoteLines = (remoteBuf?.toString("utf8") ?? "").split(/\r?\n/).slice(0, 60);
  const out: DiffLine[] = [
    { t: "hunk", txt: "@@ 3-way 冲突：本地与远端同时修改了此文件 @@" },
    { t: "conf", o: "", n: "", txt: "<<<<<<< 本地改动" },
    ...localLines.map((txt, i): DiffLine => ({ t: "add", o: "", n: i + 1, txt })),
    { t: "conf", o: "", n: "", txt: "=======" },
    ...remoteLines.map((txt, i): DiffLine => ({ t: "del", o: i + 1, n: "", txt })),
    { t: "conf", o: "", n: "", txt: ">>>>>>> 远端 HEAD" },
  ];
  return out;
}

export interface ThreeWayInput {
  base: Map<string, Buffer>;
  local: Map<string, Buffer>;
  remote: Map<string, Buffer>;
  ignored: string[];
  hasBase: boolean;
  repoExists: boolean;
  remoteMoved: boolean;
}

interface ClassifiedFile {
  item: FileChangeItem | null;
  remoteOnlyChanged: boolean;
}

function countLines(buf: Buffer | undefined): number {
  if (!buf) return 0;
  return buf.toString("utf8").split(/\r?\n/).length;
}

async function classifyUnbound(rel: string, l: Buffer | undefined, r: Buffer | undefined): Promise<ClassifiedFile> {
  if (r && !l) {
    return {
      item: {
        path: rel,
        status: "S",
        ins: 0,
        del: 0,
        reason: "远端已有文件且本地无基线：默认保留，勾选后才会随提交删除。",
        diff: [],
      },
      remoteOnlyChanged: true,
    };
  }
  if (r) {
    return {
      item: {
        path: rel,
        status: "C",
        ins: countLines(l),
        del: countLines(r),
        reason: "本地尚无绑定基线，且远端已存在同名不同内容文件。",
        diff: buildConflictDiff(l, r),
      },
      remoteOnlyChanged: true,
    };
  }
  const d = await diffBuffers(undefined, l);
  return { item: { path: rel, status: "A", ins: d.ins, del: d.del, diff: d.diff }, remoteOnlyChanged: false };
}

function classifyConflict(rel: string, l: Buffer | undefined, r: Buffer | undefined): ClassifiedFile {
  return {
    item: {
      path: rel,
      status: "C",
      ins: countLines(l),
      del: countLines(r),
      reason: "本地与远端均相对基线修改了该文件。",
      diff: buildConflictDiff(l, r),
    },
    remoteOnlyChanged: true,
  };
}

function classifyProtected(rel: string): ClassifiedFile {
  return {
    item: {
      path: rel,
      status: "S",
      ins: 0,
      del: 0,
      reason: "仓库自有保护文件：本地源目录缺少该文件，默认保留不被删除（可显式勾选删除）。",
      diff: [],
    },
    remoteOnlyChanged: false,
  };
}

async function classifyLocalChange(
  rel: string,
  baseOrRemote: Buffer | undefined,
  l: Buffer | undefined,
): Promise<ClassifiedFile> {
  let status: FileChangeStatus = "M";
  if (!baseOrRemote && l) status = "A";
  else if (baseOrRemote && !l) status = "D";
  const d = await diffBuffers(baseOrRemote, l);
  return { item: { path: rel, status, ins: d.ins, del: d.del, diff: d.diff }, remoteOnlyChanged: false };
}

function shouldProtect(rel: string, b: Buffer | undefined, l: Buffer | undefined, r: Buffer | undefined): boolean {
  return Boolean(r) && !l && isProtectedRepoFile(rel) && (!b || bufEq(b, l));
}

function isConflictCase(hasBase: boolean, localSame: boolean, remoteSame: boolean, remoteMoved: boolean): boolean {
  return hasBase && !localSame && !remoteSame && remoteMoved;
}

async function classifyPath(rel: string, input: ThreeWayInput): Promise<ClassifiedFile> {
  const b = input.base.get(rel);
  const l = input.local.get(rel);
  const r = input.remote.get(rel);
  if (bufEq(l, r)) return { item: null, remoteOnlyChanged: false };
  if (shouldProtect(rel, b, l, r)) return classifyProtected(rel);
  if (!input.hasBase && input.repoExists) return classifyUnbound(rel, l, r);
  const localSame = bufEq(b, l);
  const remoteSame = bufEq(b, r);
  if (input.hasBase && localSame && !remoteSame) return { item: null, remoteOnlyChanged: true };
  if (isConflictCase(input.hasBase, localSame, remoteSame, input.remoteMoved)) return classifyConflict(rel, l, r);
  return classifyLocalChange(rel, input.hasBase ? b : r, l);
}

/** 计算三方文件清单与冲突/保护/忽略分类。 */
export async function computeThreeWayFiles(
  input: ThreeWayInput,
): Promise<{ files: FileChangeItem[]; hasConflicts: boolean; hasLocalChanges: boolean }> {
  const allPaths = new Set<string>([...input.base.keys(), ...input.local.keys(), ...input.remote.keys()]);
  const sorted = [...allPaths].sort((a, b) => a.localeCompare(b));
  const files: FileChangeItem[] = [];
  let hasConflicts = false;
  let hasLocalChanges = false;
  for (const rel of sorted) {
    const out = await classifyPath(rel, input);
    if (!out.item) continue;
    files.push(out.item);
    if (out.item.status === "C") hasConflicts = true;
    if (out.item.status === "A" || out.item.status === "M" || out.item.status === "D" || out.item.status === "C") {
      hasLocalChanges = true;
    }
  }
  for (const ig of input.ignored) {
    files.push({
      path: ig,
      status: "I",
      ins: 0,
      del: 0,
      reason: "默认忽略规则剔除：不会推送到技能仓库。",
      diff: [],
    });
  }
  return { files, hasConflicts, hasLocalChanges };
}

/** 计算 6 态同步状态机。 */
export function computeSyncState(p: {
  repoExists: boolean;
  archived: boolean;
  behindCount: number;
  hasLocalChanges: boolean;
  hasConflicts: boolean;
  hasBase: boolean;
}): SyncState {
  if (!p.repoExists) return "untracked";
  if (p.archived) return "archived";
  if (p.hasConflicts) return "diverged";
  if (p.behindCount > 0 && p.hasLocalChanges) return "diverged";
  if (p.behindCount > 0) return "behind";
  if (!p.hasBase && p.hasLocalChanges) return "ahead";
  if (p.hasLocalChanges) return "ahead";
  return "clean";
}
