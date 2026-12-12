/**
 * 热部署：设置 →「工具」里那颗按钮的后端。
 *
 * 和前身 `.pi/skills/bridge-update/bin/restart.mjs` 的区别：那个是给 agent 自己把 **main** 拉到最新用的，
 * 这个是给用户用的 —— 分支可选、进度要能看见、失败要说清「源码在哪、线上是哪份」。
 * 流程本身（先 build 再杀、可见窗口、只按 pid 杀）沿用 D154 的结论。
 *
 * 状态文件放在 `<repo>/.scratch/hot-deploy/`：worker 写，桥只读。桥被杀掉的那几十秒里
 * 页面照样能读到「跑到哪一步」，重连后从 state.json 收尾。
 */
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import type * as http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readJsonChecked } from "./paths.ts";
import { brainLink, type DeployState } from "./brainlink.ts";
import { BUILD_ID } from "./build-id.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** `bridge/dist/hotdeploy.js` → 仓库根。桥在哪个检出里跑，热部署就管哪个检出。 */
export const REPO = path.resolve(HERE, "..", "..");
export const WORK = path.join(REPO, ".scratch", "hot-deploy");
const STATE = path.join(WORK, "state.json");
const LOG = path.join(WORK, "worker.log");
const WORKER = path.join(REPO, "scripts", "hotdeploy.mjs");

export interface HotdeployCtx {
  publicReq: boolean;
  port: number;
  log?: (line: string) => void;
  /** 正在跑的会话数：用来提示「会切断 N 个会话」。 */
  sessionCount?: () => number;
}

export interface WorktreeRow {
  path: string;
  branch: string | null;
  detached: boolean;
}

export interface BranchRow {
  name: string;
  sha: string;
  ahead: number;
  behind: number;
  current: boolean;
  /** 被另一个 worktree 检出时是那个目录；主检出自己不算占用。 */
  occupiedBy: string | null;
  remoteOnly: boolean;
  lastCommitAt: string | null;
}

export interface RunState {
  pid?: number;
  branch?: string;
  step?: number;
  phase?: "running" | "ok" | "fail";
  /** 这一轮的实际结果：`ok` 部署并换了进程；`nochange` 目标提交已经在跑（什么都没动，但算成功）。 */
  result?: string;
  startedAt?: string;
  finishedAt?: string | null;
  fromBranch?: string;
  fromSha?: string;
  toSha?: string;
  buildId?: string;
  exitCode?: number | null;
  error?: string | null;
  port?: number;
  stash?: string;
  stashRestored?: boolean;
  docsOnly?: boolean;
  stamps?: { step: number; at: number }[];
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(payload);
}

function fail(res: http.ServerResponse, status: number, code: string, error: string): void {
  json(res, status, { error, code });
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown> | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > 256 * 1024) {
        reject(new Error("请求体太大"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve(null);
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
        resolve(parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null);
      } catch {
        resolve(null);
      }
    });
    req.on("error", reject);
  });
}

function git(args: string[], cwd = REPO): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["-C", cwd, ...args],
      { encoding: "utf8", maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      (err, out, errOut) => {
        resolve({ ok: !err, out: String(out ?? ""), err: String(errOut ?? "") });
      },
    );
  });
}

const TAB = String.fromCharCode(9);

/** `git worktree list --porcelain` → 行。空行分隔，「branch refs/heads/x」是检出引用。 */
export function parseWorktrees(porcelain: string): WorktreeRow[] {
  const rows: WorktreeRow[] = [];
  let cur: WorktreeRow | null = null;
  for (const raw of porcelain.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      if (cur) rows.push(cur);
      cur = null;
      continue;
    }
    if (line.startsWith("worktree ")) {
      if (cur) rows.push(cur);
      cur = { path: line.slice("worktree ".length), branch: null, detached: false };
    } else if (cur && line.startsWith("branch ")) {
      const ref = line.slice("branch ".length);
      cur.branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
    } else if (cur && line === "detached") {
      cur.detached = true;
    }
  }
  if (cur) rows.push(cur);
  return rows;
}

/** `%(upstream:track)` → `[ahead 2, behind 3]` / `[gone]` / 空。 */
export function parseTrack(text: string): { ahead: number; behind: number; gone: boolean } {
  const gone = /gone/.test(text);
  const ahead = Number((/ahead (\d+)/.exec(text) ?? [])[1] ?? 0);
  const behind = Number((/behind (\d+)/.exec(text) ?? [])[1] ?? 0);
  return { ahead: Number.isFinite(ahead) ? ahead : 0, behind: Number.isFinite(behind) ? behind : 0, gone };
}

export interface RefLine {
  /** 已去掉 refs/heads/ 或 refs/remotes/origin/ 前缀 */
  name: string;
  sha: string;
  track: string;
  at: string | null;
  remote: boolean;
}

/** `git for-each-ref --format=%refname%09%objectname:short%09%upstream:track%09%committerdate:iso-strict` */
export function parseRefLines(out: string): RefLine[] {
  const rows: RefLine[] = [];
  for (const line of out.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [ref, sha, track = "", at = ""] = line.split(TAB);
    if (!ref || !sha) continue;
    if (ref.startsWith("refs/heads/")) {
      rows.push({ name: ref.slice("refs/heads/".length), sha, track, at: at || null, remote: false });
    } else if (ref.startsWith("refs/remotes/origin/")) {
      const name = ref.slice("refs/remotes/origin/".length);
      if (name === "HEAD") continue;
      rows.push({ name, sha, track, at: at || null, remote: true });
    }
  }
  return rows;
}

/**
 * 本地分支在前，只在远端存在过的补在后；被别的 worktree 检出的标出来。
 * `self` 是跑这个桥的主检出的路径 —— 它自己也出现在 worktree 列表里，不算占用。
 */
export function buildBranchRows(refs: RefLine[], worktrees: WorktreeRow[], current: string, self: string): BranchRow[] {
  const mine = (p: string) => path.resolve(p).toLowerCase();
  const occupied = new Map<string, string>();
  for (const w of worktrees) {
    if (!w.branch || mine(w.path) === mine(self)) continue;
    occupied.set(w.branch, w.path);
  }
  const locals = refs.filter((r) => !r.remote);
  const localNames = new Set(locals.map((r) => r.name));
  const rows: BranchRow[] = [];
  for (const r of locals) {
    const t = parseTrack(r.track);
    rows.push({
      name: r.name,
      sha: r.sha,
      ahead: t.ahead,
      behind: t.behind,
      current: r.name === current,
      occupiedBy: occupied.get(r.name) ?? null,
      remoteOnly: false,
      lastCommitAt: r.at,
    });
  }
  for (const r of refs) {
    if (!r.remote || localNames.has(r.name)) continue;
    rows.push({
      name: r.name,
      sha: r.sha,
      ahead: 0,
      behind: 0,
      current: r.name === current,
      occupiedBy: occupied.get(r.name) ?? null,
      remoteOnly: true,
      lastCommitAt: r.at,
    });
  }
  const rank = (r: BranchRow) => {
    if (r.current) return 0;
    return r.name === "main" ? 1 : 2;
  };
  rows.sort((a, b) => rank(a) - rank(b) || (b.lastCommitAt ?? "").localeCompare(a.lastCommitAt ?? ""));
  return rows;
}

export function readState(): RunState | null {
  const { ok, value, error } = readJsonChecked<RunState | null>(STATE, null);
  if (!ok) return { phase: "fail", error: `state.json 读不出来：${error ?? ""}` } as RunState;
  return value && typeof value === "object" ? value : null;
}

/**
 * 壳看到 worker 非零退出时给用户看的那句话。
 *
 * 退出码只说「失败」，原因（tsc / vite 的报错）在 worker 写的 state.json 里。但 state.json 是
 * 「最后一轮」的：worker 起不来、半路崩掉时它还是上一轮的记录，直接读会把旧报错当成这一轮的
 * —— 所以只在 finishedAt 晚于本轮开跑的毫秒数时才信它，否则退回退出码。
 */
export function failureReasonFromRun(run: RunState | null, code: number, since: number): string {
  const at = Date.parse(String(run?.finishedAt ?? ""));
  const error = typeof run?.error === "string" ? run.error : "";
  if (!Number.isFinite(at) || at < since || !error.trim()) return `构建失败（退出码 ${code}）`;
  // worker 写进 state.json 的 error 已经被 failureLines 剥过 ANSI，这里只按行拆开。
  const lines = error
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  // 前 4 行给报错；「本地改动恢复失败（stash: …）」是 failAfterStash 接在最后的，不能被截掉。
  const kept = [...lines.slice(0, 4), ...lines.slice(4).filter((line) => line.includes("本地改动"))];
  const head = kept.join(" / ").slice(0, 600);
  const what = run?.result === "build-failed" ? "构建失败" : `部署失败（${run?.result ?? "unknown"}）`;
  return `${what}：${head}`;
}

/** 壳侧入口：子进程都没起来时说子进程，否则读「本轮」的 state.json。 */
export function deployFailReason(spawnError: Error | null, code: number, since: number): string {
  if (spawnError) return `部署子进程起不来：${spawnError.message}`;
  return failureReasonFromRun(readState(), code, since);
}

export function pidAlive(pid: number | undefined): boolean {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function tailLines(file: string, max = 160): string[] {
  try {
    const text = fs.readFileSync(file, "utf8");
    const lines = text.split(/\r?\n/);
    if (lines.length && lines[lines.length - 1] === "") lines.pop();
    // vite 把 ✓/✗ 染成 ANSI 色再写进日志；<pre> 里会变成一堆 [32m。
    return lines.slice(-max).map((line) => line.replace(/\x1b\[[0-9;]*m/g, ""));
  } catch {
    return [];
  }
}

/**
 * 测试 / 自动化用的逃生口：worktree 里的 bridge 默认拒绝换进程（那个检出正被 agent 改着），
 * UI 测试要驱动一次真跑时才把它设成 1。正常部署永远别设。
 */
const ALLOW_WORKTREE = process.env.PI_HOTDEPLOY_ALLOW_WORKTREE === "1";

/**
 * worker 被外部杀掉时它会停在 phase=running（自己没机会写结尾）。这里把「说自己在跑、pid 却没了」的
 * 状态翻成失败，否则界面会一直转圈、按钮也永远禁用。
 */
function stomped(state: RunState | null): RunState | null {
  if (!state || state.phase !== "running" || pidAlive(state.pid)) return state;
  return { ...state, phase: "fail", error: "crashed", finishedAt: state.finishedAt ?? new Date().toISOString() };
}

/** 主检出 vs 链接进去的 worktree：后者不归这颗按钮管（agent 正在里面改东西）。 */
async function inLinkedWorktree(): Promise<{ linked: boolean; dir: string | null }> {
  const gitDir = await git(["rev-parse", "--git-dir"]);
  if (!gitDir.ok) return { linked: false, dir: null };
  const common = await git(["rev-parse", "--git-common-dir"]);
  const a = path.resolve(REPO, gitDir.out.trim()).toLowerCase();
  const b = path.resolve(REPO, common.out.trim()).toLowerCase();
  if (a === b || ALLOW_WORKTREE) return { linked: false, dir: null };
  return { linked: true, dir: REPO };
}

/** 刚起、state.json 还没落盘的那几秒：桥在内存里记一份，别让界面闪回上一轮的结果。 */
let spawned: RunState | null = null;

/**
 * 这里只读 worker 写的状态：桥自己写 state.json 会把 worker 抢先记下的 step/失败盖掉。
 * 唯一例外是刚 spawn 完、worker 还没来得及落盘的空窗。
 */
function currentRun(): RunState | null {
  const state = stomped(readState());
  if (!spawned) return state;
  if (state && state.pid === spawned.pid) {
    if (state.phase !== "running") spawned = null;
    return state;
  }
  if (pidAlive(spawned.pid)) return spawned;
  spawned = null;
  return state;
}

export async function snapshot(ctx: HotdeployCtx): Promise<Record<string, unknown>> {
  const [branchRes, headRes, statusRes, refsRes, wtRes] = await Promise.all([
    git(["rev-parse", "--abbrev-ref", "HEAD"]),
    git(["rev-parse", "--short", "HEAD"]),
    git(["status", "--porcelain", "--untracked-files=normal"]),
    git([
      "for-each-ref",
      "--format=%(refname)%09%(objectname:short)%09%(upstream:track)%09%(committerdate:iso-strict)",
      "refs/heads",
      "refs/remotes/origin",
    ]),
    git(["worktree", "list", "--porcelain"]),
  ]);
  const branch = branchRes.out.trim();
  const detached = branch === "HEAD";
  const dirtyFiles = statusRes.out
    .split(/\r?\n/)
    .map((l) => l.slice(3).trim())
    .filter(Boolean);
  const refs = parseRefLines(refsRes.out);
  const rows = buildBranchRows(refs, parseWorktrees(wtRes.out), detached ? "" : branch, REPO);
  const state = currentRun();
  const worktree = await inLinkedWorktree();
  return {
    repo: REPO,
    branch: detached ? "" : branch,
    detached,
    head: headRes.out.trim(),
    buildId: process.env.PI_BUILD_ID ?? "",
    port: ctx.port,
    sessions: ctx.sessionCount?.() ?? 0,
    dirty: dirtyFiles.length > 0,
    dirtyFiles: dirtyFiles.slice(0, 8),
    busy: Boolean(state?.phase === "running" && pidAlive(state.pid)),
    run: state,
    linkedWorktree: worktree.linked,
    log: LOG,
    branches: rows,
  };
}

/** /run 的参数校验：有壳与无壳两条路必须问同一组问题，否则面板会把必然失败的请求显示成已启动。 */
function runInputError(
  snap: Record<string, unknown>,
  branch: string,
  stash: boolean,
): { status: number; code: string; message: string } | null {
  if (!branch) return { status: 400, code: "hotdeploy_branch", message: "没说要部署哪条分支" };
  const branches = snap.branches as BranchRow[];
  const row = branches.find((b) => b.name === branch);
  if (!row) return { status: 400, code: "hotdeploy_branch", message: `本地没有这条分支：${branch}` };
  if (row.occupiedBy) {
    return {
      status: 409,
      code: "hotdeploy_occupied",
      message: `${branch} 被另一个 worktree 检出：${row.occupiedBy}；先在那儿收掉它`,
    };
  }
  if (stash) {
    if (snap.detached || !snap.branch) {
      return {
        status: 409,
        code: "hotdeploy_stash_branch",
        message: "当前是 detached HEAD，暂存只能用在一条本地分支上",
      };
    }
    if (branch !== snap.branch) {
      return {
        status: 409,
        code: "hotdeploy_stash_branch",
        message: `暂存只能部署当前分支 ${snap.branch}；先切到 ${branch} 再来`,
      };
    }
  }
  if (snap.dirty && !stash) {
    const list = (snap.dirtyFiles as string[]).slice(0, 3).join("、");
    return { status: 409, code: "hotdeploy_dirty", message: `主检出有未提交的改动（${list}…），先提交或还原再来` };
  }
  return null;
}

async function startRun(req: http.IncomingMessage, res: http.ServerResponse, ctx: HotdeployCtx): Promise<void> {
  if (ctx.publicReq) return fail(res, 403, "hotdeploy_public", "公网不能换本机进程；请回本机操作");
  const link = await inLinkedWorktree();
  if (link.linked) return fail(res, 409, "hotdeploy_worktree", "这个 bridge 是从 worktree 起的，热部署只在主检出里用");
  const body = await readJsonBody(req).catch(() => null);
  const branch = typeof body?.branch === "string" ? body.branch.trim() : "";
  const stash = body?.stash === true;
  if (!branch) return fail(res, 400, "hotdeploy_branch", "没说要部署哪条分支");
  if (!fs.existsSync(WORKER)) return fail(res, 500, "hotdeploy_worker", `缺少 ${WORKER}`);

  const snap = await snapshot(ctx);
  const bad = runInputError(snap, branch, stash);
  if (bad) return fail(res, bad.status, bad.code, bad.message);
  if (snap.busy) return fail(res, 409, "hotdeploy_busy", "上一轮热部署还没结束");

  const run: RunState = {
    pid: 0,
    branch,
    step: 0,
    phase: "running",
    startedAt: new Date().toISOString(),
    fromBranch: String(snap.branch || "(detached)"),
    fromSha: String(snap.head ?? ""),
    toSha: "",
    port: ctx.port,
  };
  fs.mkdirSync(WORK, { recursive: true });
  try {
    const fd = fs.openSync(LOG, "a");
    const args = [WORKER, "--dir", REPO, "--branch", branch, "--port", String(ctx.port)];
    if (stash) args.push("--stash");
    // 「已是最新」比的是本进程的 build id，不只是磁盘上的：编好但没换上去时两者不同。
    args.push("--running", BUILD_ID);
    const child = spawn(process.execPath, args, {
      cwd: REPO,
      detached: true,
      stdio: ["ignore", fd, fd],
      windowsHide: true,
      env: { ...process.env, PI_WEB_PORT: String(ctx.port) },
    });
    child.unref();
    fs.closeSync(fd);
    run.pid = child.pid ?? 0;
    ctx.log?.(`hotdeploy: 起 worker pid ${run.pid}，目标 ${branch}`);
  } catch (err) {
    return fail(res, 500, "hotdeploy_spawn", `起不来 worker：${(err as Error).message}`);
  }
  spawned = run;
  return json(res, 202, { ok: true, run });
}

async function removeWorktree(req: http.IncomingMessage, res: http.ServerResponse, ctx: HotdeployCtx): Promise<void> {
  if (ctx.publicReq) return fail(res, 403, "hotdeploy_public", "公网不能删本机目录；请回本机操作");
  const body = await readJsonBody(req).catch(() => null);
  const target = typeof body?.path === "string" ? body.path.trim() : "";
  const force = body?.force === true;
  if (!target) return fail(res, 400, "hotdeploy_path", "没说收哪一个 worktree");
  const wt = parseWorktrees((await git(["worktree", "list", "--porcelain"])).out);
  const known = wt.find((w) => path.resolve(w.path).toLowerCase() === path.resolve(target).toLowerCase());
  if (!known) return fail(res, 400, "hotdeploy_path", `git 的工作树列表里没有 ${target}`);
  const tool = path.join(REPO, "tools", "worktree-remove.mjs");
  if (!fs.existsSync(tool)) return fail(res, 500, "hotdeploy_tool", `缺少 ${tool}`);
  const args = [tool, known.path, ...(force ? ["--force"] : [])];
  const out = await new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    execFile(process.execPath, args, { cwd: REPO, encoding: "utf8", windowsHide: true }, (err, stdout, stderr) => {
      const rawCode =
        err && typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : null;
      const code = rawCode ?? (err ? 1 : 0);
      resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });
  const removed = !fs.existsSync(known.path);
  // 退出码只能说「失败」，说不清为什么：脏是唯一值得让用户再点一次强删的那种。
  let dirty = false;
  if (out.code !== 0 && !removed) {
    const st = await git(["-C", known.path, "status", "--porcelain", "--untracked-files=normal"]);
    dirty = st.ok && st.out.trim().length > 0;
  }
  return json(res, 200, {
    ok: out.code === 0 || (out.code === 2 && removed),
    code: out.code,
    removed,
    dirty,
    stdout: out.stdout.slice(-4000),
    stderr: out.stderr.slice(-4000),
  });
}

/**
 * 壳那边的部署阶段 → 页面认的 run 形状。页面的步骤表只认 `running|ok|fail`，而壳还会停在
 * `observing`（观察期、还没切）与 `needs-group-restart`（壳自己也变了）。不给映射的话，
 * 切成功与构建失败都会从面板上掉下去（D407 的 story 6 / 7）。
 * `stage` 原样带上：面板用它说明「正在观察」「已切换」。
 */
function shellPhase(st: DeployState): RunState["phase"] {
  if (st.phase === "running" || st.phase === "observing") return "running";
  return st.phase === "needs-group-restart" || st.ok ? "ok" : "fail";
}

function shellRun(st: DeployState, hostBuildId: string, port: number, worker: RunState = {}): Record<string, unknown> {
  const at = new Date(st.at ?? Date.now()).toISOString();
  const phase = shellPhase(st);
  const stamps = [...(worker.stamps ?? [])];
  if (st.observingAt) stamps.push({ step: 5, at: st.observingAt });
  return {
    pid: 0,
    branch: "",
    ...worker,
    stamps,
    step: hostedStep(st, worker),
    phase,
    // 壳知道这一轮其实什么都没换（worker 报 nochange）：面板据此说「已是最新」。
    result: st.nochange ? "nochange" : undefined,
    startedAt: st.startedAt ? new Date(st.startedAt).toISOString() : at,
    finishedAt: phase === "running" ? null : at,
    updatedAt: at,
    buildId: st.buildId ?? worker.buildId ?? hostBuildId,
    // 整组重启不是「构建失败」：构建已经成功，只是要换壳本身；原因由 stage 文案说明。
    error: phase === "fail" ? (st.reason ?? worker.error ?? null) : null,
    port,
    stage: st.phase,
    // 壳的代码也变了：这次换的只是脑与内网通，壳侧改动要整组重启才生效（D541）。
    shellStale: Boolean(st.shellStale),
  };
}

function hostedStep(st: DeployState, worker?: RunState): number {
  if (st.observingAt || st.phase === "observing" || (st.phase === "switched" && !st.nochange)) return 5;
  if (worker?.step !== undefined) return worker.step;
  if (st.nochange) return 1;
  return st.swapOnly || st.phase !== "running" ? 4 : 0;
}

export function pickRun(
  workerRun: RunState | null,
  deploy: DeployState,
  hostBuildId: string,
  port: number,
): Record<string, unknown> | null {
  if (deploy.phase === "idle") return (workerRun ?? null) as Record<string, unknown> | null;
  // 「已是最新」那一轮 worker 在换脑之前就退了，壳那边压根不知道，还会留着上一轮的
  // switched。这时看壳的记录会让面板说「已切换到新脑」—— 拿 worker 那份说「已是最新」。
  const finished = Date.parse(String(workerRun?.finishedAt ?? ""));
  const live = shellPhase(deploy) === "running";
  if (!live && workerRun?.result === "nochange" && Number.isFinite(finished) && finished > Number(deploy.at ?? 0)) {
    return workerRun as Record<string, unknown>;
  }
  return shellRun(deploy, hostBuildId, port, matchingWorker(workerRun, deploy, port));
}

/** state.json 在新 worker 落盘之前仍属于上一轮；旧壳仅在运行/观察期保留起点。 */
function matchingWorker(run: RunState | null, deploy: DeployState, port: number): RunState | undefined {
  if (!run?.startedAt || deploy.swapOnly || (run.port && run.port !== port)) return;
  const live = shellPhase(deploy) === "running";
  const since = deploy.startedAt ?? (live ? deploy.at : undefined);
  const started = Date.parse(run.startedAt);
  if (since && started >= since && (live || started <= Number(deploy.at))) return run;
}

export async function handleHotdeploy(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  ctx: HotdeployCtx,
): Promise<boolean> {
  const p = url.pathname;
  if (p !== "/api/hotdeploy" && !p.startsWith("/api/hotdeploy/")) return false;
  // 有壳时真干活的是壳 —— 脑自己会被换掉，进程必须由活过这一次的东西来杀。
  const host = brainLink();
  if (host) {
    if (ctx.publicReq) return (fail(res, 403, "hotdeploy_public", "公网不能换本机进程；请回本机操作"), true);
    try {
      if (p === "/api/hotdeploy" && req.method === "GET") {
        // 运行中只取进度，避免每轮轮询都启动一批 git 并与 stash/checkout 争用索引。
        const snap = url.searchParams.has("progress") ? { run: currentRun() } : await snapshot(ctx);
        json(res, 200, {
          ...snap,
          hosted: true,
          port: host.publicPort || ctx.port,
          hostBuildId: host.hostBuildId,
          hostStale: host.hostStale,
          busy: host.deployState.phase === "running" || host.deployState.phase === "observing",
          run: pickRun(snap.run as RunState | null, host.deployState, host.hostBuildId, host.publicPort || ctx.port),
        });
        return true;
      }
      if (p === "/api/hotdeploy/log" && req.method === "GET") {
        // 壳把 deploy 子进程的日志转到自己的控制台，脑拿不到；页面仍有 worker.log 可读。
        // 只回一行阶段摘要会让有壳模式的日志区在构建失败时看不到任何编译错误。
        const n = Math.max(20, Math.min(400, Number(url.searchParams.get("lines") ?? 160) || 160));
        const summary = `deploy|${host.deployState.phase}${host.deployState.reason ? ` ${host.deployState.reason}` : ""}`;
        json(res, 200, { lines: [summary, ...tailLines(LOG, n)] });
        return true;
      }
      if (p === "/api/hotdeploy/run" && req.method === "POST") {
        const body = await readJsonBody(req).catch(() => null);
        const branch = typeof body?.branch === "string" ? body.branch.trim() : "";
        const stash = body?.stash === true;
        if (!branch) return (fail(res, 400, "hotdeploy_branch", "没说要部署哪条分支"), true);
        if (!fs.existsSync(WORKER)) return (fail(res, 500, "hotdeploy_worker", `缺少 ${WORKER}`), true);
        // 有壳也必须走和无壳同一组分支/占用/dirty 校验，不能只查非空就交给壳。
        const snap = await snapshot(ctx);
        const bad = runInputError(snap, branch, stash);
        if (bad) return (fail(res, bad.status, bad.code, bad.message), true);
        // 壳对重复请求是「已有一轮部署在跑，忽略这次」；这里若还回 202，面板会显示新一
        // 轮已经开始，实际什么都没发生。先把壳的忙碌态翻译成同一个 409。
        if (host.deployState.phase === "running" || host.deployState.phase === "observing") {
          fail(res, 409, "hotdeploy_busy", "上一轮热部署还没结束");
          return true;
        }
        host.deploy(branch, stash);
        return (
          json(res, 202, {
            ok: true,
            run: {
              pid: 0,
              branch,
              step: 0,
              phase: "running",
              startedAt: new Date().toISOString(),
              port: host.publicPort,
            },
          }),
          true
        );
      }
      // 删工作树不换进程，脑自己就能干；有壳时不能掉进下面的 405，否则这个功能会悄悄消失。
      if (p === "/api/hotdeploy/remove-worktree" && req.method === "POST") {
        await removeWorktree(req, res, ctx);
        return true;
      }
      fail(res, 405, "hotdeploy_method", "这个接口不支持这个请求方法");
      return true;
    } catch (err) {
      ctx.log?.(`hotdeploy: ${(err as Error)?.stack ?? err}`);
      fail(res, 500, "hotdeploy_failed", `热部署接口挂了：${(err as Error).message}`);
      return true;
    }
  }
  try {
    if (p === "/api/hotdeploy" && req.method === "GET") {
      // 快照里有仓库路径、分支表、会话数：跟 /run 一样只给本机看。
      if (ctx.publicReq) return (fail(res, 403, "hotdeploy_public", "公网不能看本机的部署状态；请回本机操作"), true);
      json(res, 200, await snapshot(ctx));
      return true;
    }
    if (p === "/api/hotdeploy/log" && req.method === "GET") {
      if (ctx.publicReq) return (fail(res, 403, "hotdeploy_public", "公网不能看本机的部署日志；请回本机操作"), true);
      const n = Math.max(20, Math.min(400, Number(url.searchParams.get("lines") ?? 160) || 160));
      json(res, 200, { lines: tailLines(LOG, n) });
      return true;
    }
    if (p === "/api/hotdeploy/run" && req.method === "POST") {
      await startRun(req, res, ctx);
      return true;
    }
    if (p === "/api/hotdeploy/remove-worktree" && req.method === "POST") {
      await removeWorktree(req, res, ctx);
      return true;
    }
    fail(res, 405, "hotdeploy_method", "这个接口不支持这个请求方法");
    return true;
  } catch (err) {
    ctx.log?.(`hotdeploy: ${(err as Error)?.stack ?? err}`);
    fail(res, 500, "hotdeploy_failed", `热部署接口挂了：${(err as Error).message}`);
    return true;
  }
}
