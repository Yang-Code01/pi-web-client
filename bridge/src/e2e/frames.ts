/**
 * 用例库的 WS 帧（D559 / D563）。
 *
 * 桥这一侧不往 `index.ts` 那条 6 千行的大 switch 里加 case：`handleE2eFrame()` 一条判据认领
 * 整族帧，实现全在这个模块里（`index.ts` 只涨一处调用）。
 *
 * 帧面故意窄：列表 / 读一条 / 存 / 删 / 改组名 / 跑 / 记结果。**没有「写 CASE.md 之外的副作用」**：
 * 跑只是建会话 + 替用户发第一句，剩下的交给 pi（D563）。
 */
import path from "node:path";
import { asText as str, caseDir, looksLikeTicket, type E2eCaseMeta } from "./model.ts";
import { CASE_TOKEN, CWD_TOKEN, expandTokens, isDir, looksAbsolute, missingHere } from "./portable.ts";
import {
  e2eRoot,
  groupSummary,
  listCases,
  readCase,
  readRuns,
  recordRun,
  removeCase,
  renameGroup,
  saveCase,
} from "./store.ts";
import { allBatchSummaries, batchSummary, readBatches } from "./batch.ts";
import { cleanAll, cleanStats } from "./clean.ts";
import { packUploadedZip } from "../market-e2e.ts";
import { prefix } from "./bundle.ts";
import {
  abortBatch,
  abortBundle,
  runBatch,
  runBundle,
  runningBatches,
  runningBundle,
  runningBundles,
} from "./runner.ts";
import { e2eMcpInfo } from "./mcp.ts";

/** 只用到两个方法，不 import `Sessions` 本体：那边 5700 行、还 import 整个桥的上下文。 */
export interface E2eSessions {
  list(): { id: string; name: string; running: boolean; starting?: boolean; cwd?: string }[];
  create(cwd: string, name?: string): Promise<{ state: { id: string }; prompt(text: string): Promise<void> }>;
}

export interface E2eFrameCtx {
  send: (payload: unknown) => void;
  /** 可选广播：用例包后台运行时把进度与结果推给所有连着这一台桥的页面。 */
  broadcast?: (payload: unknown) => void;
  sessions: E2eSessions;
  log: (line: string) => void;
  /** 连接那一格：`watching` 用来记结果，`publicReq` = 隧道（公网）来的连接。 */
  conn?: { watching?: string; publicReq?: boolean };
  /** 与 `create` / `mkdir` 那批同一道闸：口令窗口过期就回 `need-stepup`，这一帧不执行。 */
  requireStepUp?: () => Promise<boolean>;
  /** 市场发布（一条用例一个条目）。批量发布走同一道口令闸，别让页面一条一条被拒。 */
  marketPublish?: (input: unknown) => Promise<{ ok: boolean; error?: string }>;
}

/** 页面发来的字段都是 `unknown`：帧是 JSON，字符串化在 `str()` 里统一收口。 */
interface E2eFrame {
  type?: string;
  group?: unknown;
  name?: unknown;
  /** `e2e.save` 是 `{group,name}`，`e2e.group.rename` 是字符串 —— 别按一种形状声明。 */
  from?: unknown;
  create?: unknown;
  to?: unknown;
  body?: unknown;
  command?: unknown;
  cwd?: unknown;
  expect?: unknown;
  jira?: unknown;
  suite?: unknown;
  dependsOn?: unknown;
  tags?: unknown;
  result?: unknown;
  note?: unknown;
  sessionId?: unknown;
  force?: unknown;
  confirmedBundle?: unknown;
  confirmedBundles?: unknown;
  batchId?: unknown;
  names?: unknown;
  /** 批量执行范围：整组（group）或当前列表（list）。 */
  scope?: unknown;
  /** `e2e.publish` / `e2e.upload` 的分到哪个分类（D566）：jira / 其他组 / 自建的。 */
  category?: unknown;
  /** `e2e.upload`：`[{ name, b64 }]`，每个元素是一个用例包。 */
  zips?: unknown;
}

/** 这个帧归不归我们用（`index.ts` 里那一行判据）。 */
export function isE2eFrame(type: unknown): boolean {
  return typeof type === "string" && type.startsWith("e2e.");
}

/** `e2e.save` 的 `from`：帧里是 `{group,name}`；别的形状一律当没给（改名就被忽略，不会瞎搬）。 */
function fromOf(raw: unknown): { group: string; name: string } | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const one = raw as Record<string, unknown>;
  return { group: str(one.group), name: str(one.name) };
}

type Handler = (msg: E2eFrame, ctx: E2eFrameCtx) => Promise<void> | void;

/**
 * 会改盘 / 会替你开跑的帧。它们跟 `create` / `mkdir` 那批一样要口令窗口（`requireStepUp`），
 * 而且隧道来的连接一概拒 —— 用例库经公网只能看。
 */
const WRITE_FRAMES = new Set([
  "e2e.save",
  "e2e.delete",
  "e2e.group.rename",
  "e2e.run",
  "e2e.run.abort",
  "e2e.run.batch",
  "e2e.run.batch.abort",
  "e2e.run.agent",
  "e2e.record",
  "e2e.publish",
  "e2e.upload",
  "e2e.clean",
]);

const HANDLERS: Record<string, Handler> = {
  "e2e.list": (_msg, ctx) => {
    const cases = listCases();
    ctx.send({
      type: "e2e.library",
      groups: groupSummary(cases),
      cases,
      mcp: e2eMcpInfo(),
      running: runningBundles(),
      batches: runningBatches(),
      batchSummaries: allBatchSummaries(),
    });
  },

  "e2e.batches": (msg, ctx) => {
    const group = str(msg.group);
    ctx.send({ type: "e2e.batches", group, history: readBatches(group) });
  },

  "e2e.group.records": (msg, ctx) => {
    const group = str(msg.group);
    const records = group
      ? listCases()
          .filter((one) => one.group === group)
          .map((one) => ({
            group: one.group,
            name: one.name,
            suite: one.suite ?? "",
            dependsOn: one.dependsOn ?? [],
            latest: readRuns(one.group, one.name)[0] ?? null,
          }))
      : [];
    ctx.send({ type: "e2e.group.records", group, records });
  },

  "e2e.clean.stats": (_msg, ctx) => {
    ctx.send({ type: "e2e.clean.stats", stats: cleanStats() });
  },

  "e2e.clean": (_msg, ctx) => {
    if (runningBundles().length > 0 || runningBatches().length > 0) {
      ctx.send({ type: "e2e.error", op: "clean", message: "有正在运行的用例或批量任务，先结束再清理" });
      return;
    }
    const stats = cleanAll();
    ctx.send({ type: "e2e.cleaned", stats });
    ctx.log?.(`e2e.clean freed ${stats.artifactBytes} bytes`);
  },

  "e2e.read": (msg, ctx) => {
    const group = str(msg.group);
    const name = str(msg.name);
    const one = readCase(group, name);
    const dir = caseDir(e2eRoot(), group, name);
    ctx.send(
      one
        ? {
            type: "e2e.case",
            ...one,
            dir,
            // 面板据此标一句「本机没有这个目录」（D574）：市场上装来的老包会夹着发布者的绝对 cwd。
            cwdMissing: cwdMissing(one.cwd),
            running: runningBundle(dir) ?? null,
          }
        : { type: "e2e.case", group, name, error: "这条用例不在本机（别人的用例要先安装）" },
    );
  },

  "e2e.save": (msg, ctx) => {
    try {
      const one = saveCase({
        group: str(msg.group),
        name: str(msg.name),
        body: typeof msg.body === "string" ? msg.body : undefined,
        meta: {
          command: typeof msg.command === "string" ? msg.command : undefined,
          cwd: typeof msg.cwd === "string" ? msg.cwd : undefined,
          expect: typeof msg.expect === "string" ? msg.expect : undefined,
          jira: typeof msg.jira === "string" ? msg.jira : undefined,
          suite: typeof msg.suite === "string" ? msg.suite : undefined,
          dependsOn: Array.isArray(msg.dependsOn) ? msg.dependsOn.map((d) => str(d)) : undefined,
          // `map(str)` 会把下标当 `max` 传进来（第 1 个标签被截成空串），必须显式包一层。
          tags: Array.isArray(msg.tags) ? msg.tags.map((t) => str(t)) : undefined,
        },
        from: fromOf(msg.from),
        create: msg.create === true,
      });
      ctx.send({
        type: "e2e.saved",
        group: one.group,
        name: one.name,
        case: { ...one, dir: caseDir(e2eRoot(), one.group, one.name) },
      });
      ctx.log(`e2e.save ${one.group}/${one.name}`);
    } catch (err) {
      ctx.send({ type: "e2e.error", op: "save", message: (err as Error)?.message ?? String(err) });
    }
  },

  "e2e.delete": (msg, ctx) => {
    const group = str(msg.group);
    const name = str(msg.name);
    const ok = removeCase(group, name);
    ctx.send({ type: "e2e.deleted", group, name, ok });
    if (ok) ctx.log(`e2e.delete ${group}/${name}`);
  },

  "e2e.group.rename": (msg, ctx) => {
    try {
      const n = renameGroup(str(msg.from), str(msg.to));
      ctx.send({ type: "e2e.renamed", from: str(msg.from), to: str(msg.to), n });
    } catch (err) {
      ctx.send({ type: "e2e.error", op: "rename", message: (err as Error)?.message ?? String(err) });
    }
  },

  "e2e.record": (msg, ctx) => {
    try {
      const runs = recordRun(str(msg.group), str(msg.name), {
        result: str(msg.result) as "pass" | "fail" | "blocked",
        note: str(msg.note),
        sessionId: str(msg.sessionId) === "" ? (ctx.conn?.watching ?? "") : str(msg.sessionId),
      });
      ctx.send({ type: "e2e.recorded", group: str(msg.group), name: str(msg.name), runs });
    } catch (err) {
      ctx.send({ type: "e2e.error", op: "record", message: (err as Error)?.message ?? String(err) });
    }
  },

  "e2e.run": (msg, ctx) => runCase(msg, ctx),
  "e2e.run.abort": (msg, ctx) => {
    const group = str(msg.group);
    const name = str(msg.name);
    if (!abortBundle(caseDir(e2eRoot(), group, name))) {
      ctx.send({ type: "e2e.error", op: "run.abort", message: "当前没有正在运行的用例" });
    }
  },
  "e2e.run.batch": (msg, ctx) => runBatchCases(msg, ctx),
  "e2e.run.batch.abort": (msg, ctx) => {
    if (!abortBatch(str(msg.batchId))) {
      ctx.send({ type: "e2e.error", op: "run.batch.abort", message: "当前没有正在运行的批量任务" });
    }
  },
  "e2e.run.agent": (msg, ctx) => runCaseByAgent(msg, ctx),
  "e2e.publish": (msg, ctx) => publishCases(msg, ctx),
  "e2e.upload": (msg, ctx) => uploadCases(msg, ctx),
};

/**
 * 处理一帧 e2e；不认识的 `e2e.*` 也认领（回一条 `e2e.error`），免得它掉进大 switch 变成静默丢弃。
 * 返回 `true` 表示这一帧已经处理。
 */
export async function handleE2eFrame(raw: unknown, ctx: E2eFrameCtx): Promise<boolean> {
  const msg = (raw ?? {}) as E2eFrame;
  if (!isE2eFrame(msg.type)) return false;
  const type = String(msg.type ?? "");
  try {
    if (WRITE_FRAMES.has(type)) {
      if (ctx.conn?.publicReq) {
        ctx.send({ type: "e2e.error", op: type, message: "通过公网访问时用例库只能看" });
        return true;
      }
      if (ctx.requireStepUp && !(await ctx.requireStepUp())) return true;
    }
    const handler = HANDLERS[type];
    if (!handler) throw new Error("不认识这一帧");
    await handler(msg, ctx);
  } catch (err) {
    ctx.send({ type: "e2e.error", op: type, message: (err as Error)?.message ?? String(err) });
  }
  return true;
}

/**
 * 批量发布（D561）：一次口令闸、一次回包。
 * 以前页面是循环里一条一条发 `market.publish` —— 口令窗口没开时会收到 N 个 `need-stepup` 与 N 条
 * 通知，而页面先弹了「已发布」的吐司，其实一条都没发出去。
 */
async function publishCases(msg: E2eFrame, ctx: E2eFrameCtx): Promise<void> {
  const publish = ctx.marketPublish;
  if (!publish) {
    ctx.send({ type: "e2e.error", op: "publish", message: "这个版本的桥没有市场发布口" });
    return;
  }
  const group = str(msg.group);
  const names = (Array.isArray(msg.names) ? msg.names : []).map((n) => str(n)).filter(Boolean);
  if (!group || !names.length) {
    ctx.send({ type: "e2e.error", op: "publish", message: "没选中要发布的用例" });
    return;
  }
  const failed: { name: string; error: string }[] = [];
  // 页面没选分类时不能传空串：那会把 `packE2eCase` 推导的 category（组名）覆盖成空，
  // 市场里那条就落到「未分类」。不传字段，让它自己回退。
  const category = str(msg.category, 200).trim();
  for (const name of names) {
    try {
      const out = await publish({
        item: { type: "e2e", ...(category ? { category } : {}) },
        source: { kind: "e2e", group, name },
        scope: "global",
        cwd: null,
      });
      if (!out.ok) failed.push({ name, error: out.error ?? "发布失败" });
    } catch (err) {
      failed.push({ name, error: (err as Error)?.message ?? String(err) });
    }
  }
  ctx.send({ type: "e2e.published", group, total: names.length, failed });
  ctx.log(`e2e.publish ${group} ×${names.length}（失败 ${failed.length}）`);
}

/** 一个上传包的上限：base64 解码后 32 MB（与市场单文件上限呼应，但不收 400 个文件那种巨包）。 */
const MAX_UPLOAD = 32 * 1024 * 1024;

/**
 * 批量上传用例包（D566）：一次口令闸、一次回包，每一份坏包只让它自己失败。
 *
 * 上传的包**不先落库**：桥解包校验后按 `payload/<用例名>/` 重打，然后走内部 `source.kind: "zip"`
 * 的市场发布路（包根上带一份 `manifest.json`，本来就由桥生成）。
 */
async function uploadCases(msg: E2eFrame, ctx: E2eFrameCtx): Promise<void> {
  const publish = ctx.marketPublish;
  if (!publish) {
    ctx.send({ type: "e2e.error", op: "upload", message: "这个版本的桥没有市场发布口" });
    return;
  }
  const list = Array.isArray(msg.zips) ? msg.zips : [];
  if (!list.length) {
    ctx.send({ type: "e2e.error", op: "upload", message: "没选中要上传的包" });
    return;
  }
  const category = str(msg.category, 200);
  const failed: { name: string; error: string }[] = [];
  for (const raw of list) {
    const bad = await uploadOne(raw, category, publish);
    if (bad) failed.push(bad);
  }
  ctx.send({ type: "e2e.published", group: category, total: list.length, failed });
  ctx.log(`e2e.upload ×${list.length}（分类 ${category || "其他组"}，失败 ${failed.length}）`);
}

/** 传一份：成功回 `null`，失败回「包名 + 原因」（单独抽出来，别让循环那边堆分支）。 */
async function uploadOne(
  raw: unknown,
  category: string,
  publish: (input: unknown) => Promise<{ ok: boolean; error?: string }>,
): Promise<{ name: string; error: string } | null> {
  const one = (raw && typeof raw === "object" ? raw : {}) as { name?: unknown; b64?: unknown };
  const label = str(one.name, 200) || "（没有名字的包）";
  try {
    const b64 = str(one.b64);
    if (!b64) throw new Error("这个包没有内容");
    const zip = Buffer.from(b64, "base64");
    if (zip.length > MAX_UPLOAD) throw new Error(`包太大（上限 ${Math.round(MAX_UPLOAD / 1024 / 1024)} MB）`);
    const packed = packUploadedZip(zip, category);
    const out = await publish({
      item: {},
      source: { kind: "zip", zipB64: packed.zip.toString("base64") },
      scope: "global",
      cwd: null,
    });
    return out.ok ? null : { name: label, error: out.error ?? "发布失败" };
  } catch (err) {
    return { name: label, error: (err as Error)?.message ?? String(err) };
  }
}

/** `e2e.run` 开出去的会话 → 它跑的是哪一条（`组\u0000用例`）：会话名只有用例名，拦重复得靠它。 */
const runningCases = new Map<string, string>();

function caseKey(group: string, name: string): string {
  return `${group}\u0000${name}`;
}

/** 自动执行（D563）：建会话 → 自动发第一句 → 页面跳过去。 */
async function runCase(msg: E2eFrame, ctx: E2eFrameCtx): Promise<void> {
  const group = str(msg.group);
  const name = str(msg.name);
  const one = readCase(group, name);
  if (!one) {
    ctx.send({ type: "e2e.error", op: "run", message: "这条用例不在本机" });
    return;
  }
  if (!one.command.trim()) {
    // 手工用例（D559）：不替用户按发送键，页面改走「交给 agent 做」。
    ctx.send({ type: "e2e.error", op: "run", message: "这是手工用例，只能交给 agent 做" });
    return;
  }
  if (one.command.startsWith(prefix)) {
    const emit = ctx.broadcast ?? ctx.send;
    const runs = await runBundle(one, caseDir(e2eRoot(), group, name), msg.confirmedBundle, (running) => {
      emit({ type: "e2e.run.progress", group, name, running });
    });
    emit({ type: "e2e.recorded", group, name, runs });
    return;
  }
  // D563 的拦重复：同一条用例且还在跑（含正在启动）就先问，不默默开第二份。
  // 会话名只有用例名，两个组有同名用例时得靠 running 表分：表里没有的（桥重启前开的）退回按名字判。
  const key = caseKey(group, name);
  const busy = ctx.sessions.list().find((s) => {
    if (!s.running && !s.starting) return false;
    const known = runningCases.get(s.id);
    return known ? known === key : s.name === name;
  });
  if (busy && msg.force !== true) {
    ctx.send({ type: "e2e.run.blocked", group, name, sessionId: busy.id });
    return;
  }
  const abs = caseDir(e2eRoot(), group, name);
  // `resolveCwd` 一定会给一个目录（最次也是用例自己的那个），所以这里没有「没写 cwd」那个分支。
  const at = resolveCwd(one, msg, ctx, abs);
  let session: { state: { id: string }; prompt(text: string): Promise<void> };
  try {
    session = await ctx.sessions.create(at.dir, busy ? uniqueName(name, ctx) : name);
  } catch (err) {
    ctx.send({ type: "e2e.error", op: "run", message: `开会话失败：${(err as Error)?.message ?? String(err)}` });
    return;
  }
  runningCases.set(session.state.id, key);
  ctx.send({ type: "e2e.ran", group, name, sessionId: session.state.id });
  ctx.log(`e2e.run ${group}/${name} → ${session.state.id}`);
  // 降级要说出来（D574）：页面已经跳过去了，红条 / 提示都不能只活在这一帧的返回值里。
  if (at.missing) {
    ctx.send({
      type: "notice",
      text: `「${name}」写的工作目录本机没有（${at.missing}），这次在当前会话的目录里跑`,
      level: "warn",
    });
  }
  // 会话刚 live 时 pi 还在装扩展；`prompt()` 自己会进 boot 队列（D178），所以这里直接发。
  // 发不出去（比如窗口里 rpc 还没 alive）不能只进日志：页面已经跳过来了，得在会话里也有个说法。
  void session.prompt(runPrompt(one, abs, at.dir, at.missing)).catch((err: unknown) => {
    const message = `自动执行没发出去：${(err as Error)?.message ?? String(err)}`;
    ctx.log(`e2e.run prompt failed: ${message}`);
    ctx.send({ type: "e2e.error", op: "run", message });
    ctx.send({ type: "notice", text: message, level: "error" });
  });
}

/** 开会话要用的目录 + 「用例点名了、这台机器上却没有」的那一个（D574）。 */
interface RunDir {
  dir: string;
  /** 发布者机器上的路径：非空 = 已降级，第一句里要说清楚。 */
  missing: string;
}

/**
 * 跑到哪儿：用例自己写的最硬，其次页面给的当前会话目录，最后才是「这条连接正看着的会话」——
 * 页面拿不到 cwd 时（比如没开会话）桥看着的那个才算兜底（`E2eFrameCtx.conn`）。
 *
 * 用例里的 `<cwd>` / `<case>` 在这里换成本机目录（D574）。换了之后本机还是没有这个目录，就不再把
 * 「自动执行」判死：落到一个一定存在的目录（当前会话的，没有就用用例自己的），并记下那一个，
 * 让第一句去交代（用户现场就是装来的用例带着发布者的 `C:/api/...`，点一下只得到「开会话失败」）。
 *
 * 「没开会话」这条不能漏：市场页那一行的「执行」不发 `cwd`（`ext-manager.ts`），`sessions.list()` 里
 * 也找不到看着的那条，`base` 就是空串 —— 拿空串去开会话只会得到一句「工作目录不存在」的假报错。
 */
function resolveCwd(one: E2eCaseMeta, msg: E2eFrame, ctx: E2eFrameCtx, abs: string): RunDir {
  const watching = ctx.conn?.watching ?? null;
  const here = watching ? ctx.sessions.list().find((s) => s.id === watching) : undefined;
  const pageCwd = str(msg.cwd).trim();
  const base = pageCwd === "" ? (here?.cwd ?? "") : pageCwd;
  // 落脚处：当前会话的目录优先；没有（没开会话 / 刚被删 / 那个目录真不在）就用用例自己的目录。
  const fallback = isDir(base) ? base : abs;
  const raw = one.cwd.trim();
  if (!raw) return { dir: fallback, missing: "" };
  const expanded = expandTokens(raw, { cwd: fallback, caseDir: abs });
  // 用例里手填的相对路径（`.`、`web`）按落脚目录解析：`sessions.create` 会拿桥进程的
  // cwd 去 stat —— 那就把会话开在 pi-web 仓库里了，后续命令也在那儿跑。
  if (!looksAbsolute(expanded)) return { dir: path.resolve(fallback, expanded), missing: "" };
  if (isDir(expanded)) return { dir: expanded, missing: "" };
  return { dir: fallback, missing: expanded };
}

/** 用例点名的目录在不在这台机器上（D574）：多半是发布者机器上的绝对路径，装过来就带着。 */
function cwdMissing(raw: string): boolean {
  const s = raw.trim();
  if (!s || s.includes(CWD_TOKEN) || s.includes(CASE_TOKEN)) return false;
  // 相对路径按当前会话目录解析，谈不上「本机没有」。
  return missingHere(s);
}

/** 「再开一个」的名字：按已有会话往上找第一个没占的 `名字 · N`，不固定用 2。 */
function uniqueName(base: string, ctx: E2eFrameCtx): string {
  const used = new Set(ctx.sessions.list().map((s) => s.name));
  for (let i = 2; i <= 99; i++) {
    const one = `${base} · ${i}`;
    if (!used.has(one)) return one;
  }
  return `${base} · ${Date.now()}`;
}

/** D563 定的第一句：带绝对路径 + 命令 + cwd + 失败怎么贴 + 最后记账。
 *  `missing` 非空 = 用例写的工作目录本机没有（D574），这一句得把「原路径是发布者的」说清楚。 */
export function runPrompt(one: E2eCaseMeta, abs: string, cwd: string, missing = ""): string {
  const ticket = one.jira || (looksLikeTicket(one.group) ? one.group : "");
  const displaced = missing
    ? `注意：用例里写的工作目录「${missing}」在这台机器上不存在（那是发布者机器上的路径），这次改在上面那个目录里跑。` +
      `命令里的 <cwd> 已经换成了它，其它绝对路径按 CASE.md 的「环境」段自己准备。`
    : undefined;
  const lines: (string | undefined)[] = [
    `这是一条回归用例「${one.name}」（组 ${one.group}${ticket && ticket !== one.group ? `，票号 ${ticket}` : ""}）。`,
    "",
    `先读 ${path.join(abs, "CASE.md")} 与 ${path.join(abs, "case.json")}，按里面的步骤与命令跑一遍。`,
    `工作目录：${cwd}`,
    displaced,
    one.command ? `命令：${expandTokens(one.command, { cwd, caseDir: abs })}` : undefined,
    one.expect ? `期望：${one.expect}` : undefined,
    "",
    "失败就把错误原文（不要摘要）与截图路径贴回来，不要自己改写步骤或命令。",
    `跑完先用 mcp({server:"e2e"}) 发现工具，再调用 e2e_record_run 记一笔：group=${one.group}、name=${one.name}、result=pass|fail|blocked、note 一句话。`,
  ];
  return lines.filter((l) => l !== undefined).join("\n");
}

/** 批量串行执行一组用例包（按页面已排好的依赖顺序，忽略单条失败跑完；单任务互斥）。 */
async function runBatchCases(msg: E2eFrame, ctx: E2eFrameCtx): Promise<void> {
  if (runningBatches().length > 0) {
    ctx.send({ type: "e2e.error", op: "run.batch", message: "已有批量任务正在执行，请等待完成或中止后再试" });
    return;
  }
  const group = str(msg.group);
  const suite = str(msg.suite);
  const batchId = str(msg.batchId) || `batch-${Date.now()}`;
  const names = Array.isArray(msg.names) ? msg.names.map((n) => str(n)).filter(Boolean) : [];
  const confirmedMap =
    msg.confirmedBundles && typeof msg.confirmedBundles === "object" && !Array.isArray(msg.confirmedBundles)
      ? (msg.confirmedBundles as Record<string, unknown>)
      : {};
  const entries = names
    .map((name) => {
      const one = readCase(group, name);
      if (!one?.command.startsWith(prefix)) return null;
      return { one, abs: caseDir(e2eRoot(), group, name), confirmed: confirmedMap[name] };
    })
    .filter((x): x is { one: NonNullable<ReturnType<typeof readCase>>; abs: string; confirmed: unknown } => x !== null);
  if (!entries.length) {
    ctx.send({ type: "e2e.error", op: "run.batch", message: "没有可自动执行的用例包" });
    return;
  }
  const emit = ctx.broadcast ?? ctx.send;
  const scope = str(msg.scope) === "group" ? "group" : "list";
  await runBatch(
    { id: batchId, group, suite, scope, entries },
    (batch) => emit({ type: "e2e.batch.progress", batch }),
    (name, runs) => emit({ type: "e2e.recorded", group, name, runs }),
    (record) => emit({ type: "e2e.batch.recorded", group, summary: batchSummary(record) }),
  );
}

/** 交给 Agent 执行：新开会话由 AI 执行、诊断失败原因、解决并重跑直至通过。 */
async function runCaseByAgent(msg: E2eFrame, ctx: E2eFrameCtx): Promise<void> {
  const group = str(msg.group);
  const name = str(msg.name);
  const one = readCase(group, name);
  if (!one) {
    ctx.send({ type: "e2e.error", op: "run.agent", message: "这条用例不在本机" });
    return;
  }
  const abs = caseDir(e2eRoot(), group, name);
  const at = resolveCwd(one, msg, ctx, abs);
  let session: { state: { id: string }; prompt(text: string): Promise<void> };
  try {
    session = await ctx.sessions.create(at.dir, uniqueName(`${name} · Agent`, ctx));
  } catch (err) {
    ctx.send({ type: "e2e.error", op: "run.agent", message: `开会话失败：${(err as Error)?.message ?? String(err)}` });
    return;
  }
  ctx.send({ type: "e2e.ran", group, name, sessionId: session.state.id });
  ctx.log(`e2e.run.agent ${group}/${name} → ${session.state.id}`);
  const last = one.runs[0];
  const lines: (string | undefined)[] = [
    `请帮我通过 Agent 执行并跑通回归用例「${one.name}」（组：${one.group}${one.suite ? ` / 子组：${one.suite}` : ""}）。`,
    "",
    `1. 先读 ${path.join(abs, "CASE.md")} 与 ${path.join(abs, "case.json")}，了解用例步骤、依赖与脚本位置；`,
    one.dependsOn?.length
      ? `2. 注意前置依赖：${one.dependsOn.join("、")}（若前置未跑或数据被污染，请先处理前置依赖）；`
      : undefined,
    last && last.result !== "pass" ? `最近一次执行状态：${last.result}，备注/日志：${last.note}` : undefined,
    one.expect ? `期望结果：${one.expect}` : undefined,
    "",
    "请实际执行该用例并观察输出：如果执行失败，请分析根因（如前置未执行、测试数据冲突、环境或定位问题），自动解决后重新执行，直到最终执行成功；",
    `完成后先用 mcp({server:"e2e"}) 发现工具，再调用 e2e_record_run 记录结果：group=${one.group}、name=${one.name}、result=pass|fail|blocked、note 一句话总结。`,
  ];
  void session.prompt(lines.filter((l) => l !== undefined).join("\n")).catch((err: unknown) => {
    const message = `交给 Agent 执行失败：${(err as Error)?.message ?? String(err)}`;
    ctx.log(`e2e.run.agent prompt failed: ${message}`);
    ctx.send({ type: "e2e.error", op: "run.agent", message });
    ctx.send({ type: "notice", text: message, level: "error" });
  });
}
