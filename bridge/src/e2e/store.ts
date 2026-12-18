/**
 * e2e 用例库的存储层（D559 / D560 / D563）。
 *
 * 落盘：
 *   `<state>/e2e/<组>/<用例>/CASE.md`     正文（前置 / 步骤 / 期望），人可以读、可以进 git
 *   `<state>/e2e/<组>/<用例>/case.json`   元数据（命令 / cwd / 期望摘要 / 票号 / 时间）
 *   `<state>/e2e-runs/<组>/<用例>.json`   本机回归账本（最近 5 次），**故意放在用例目录之外**：
 *                                         用例目录将来要能整包发布或进 git，跑的结果是「这台机器 +
 *                                         这个人当时的环境」，跨机会互相污染（D563）。
 *
 * 目录名就是身份（D560）：组名 / 用例名都不做 slug 化，校验不过就直接拒绝（见 `checkName`）——
 * 一旦 slug 化，页面上的名字与盘上的目录就对不上，别人装下来更对不上。
 */
import fs from "node:fs";
import path from "node:path";
import { ensureDir, quarantineStateFile, readJson, readJsonChecked, statePath, writeJson } from "../paths.ts";
import {
  caseTemplate,
  checkName,
  normalizeMeta,
  RUN_KEEP,
  type E2eCase,
  type E2eCaseMeta,
  type E2eRun,
} from "./model.ts";
import { dropBatches, moveBatches } from "./batch.ts";

export function e2eRoot(): string {
  return statePath("e2e");
}

export function runsRoot(): string {
  return statePath("e2e-runs");
}

/**
 * 目录空了没有：读不动时一律当「没空」。
 * 不能拿 `dirs()` 的空数组当判据 —— 一次 EMFILE / 句柄占用就会把整组当成空的删掉。
 */
function isEmptyDir(dir: string): boolean {
  try {
    return fs.readdirSync(dir).length === 0;
  } catch {
    return false;
  }
}

function dirs(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith("."))
      .map((e) => e.name);
  } catch {
    return [];
  }
}

/** 目录名 → 绝对路径，顺手确认它真的落在根下面（防 `..` 之类的拼接）。 */
function inside(root: string, ...parts: string[]): string {
  const abs = path.resolve(root, ...parts);
  const rel = path.relative(root, abs);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("路径越界");
  return abs;
}

/**
 * 读元数据。`strict` 给列表用：读不动（坏 JSON / 被占用）就抛，好让调用方跳过这一条 ——
 * 非 strict 的 `readJson` 会把坏文件收成一条命令 / 期望全空的空壳用例摆进左栏。
 */
function readMeta(abs: string, group: string, name: string, strict = false): E2eCaseMeta {
  const file = path.join(abs, "case.json");
  if (!strict) return normalizeMeta(readJson<unknown>(file, null), group, name);
  const one = readJsonChecked<unknown>(file, null);
  if (!one.ok) throw new Error(one.error ?? "case.json 读不出来");
  return normalizeMeta(one.value, group, name);
}

/** 回写要检查的那一份：改名看旧位置，否则看目标位置。 */
function fromDir(root: string, from: { group: string; name: string } | null, abs: string): string {
  return from ? inside(root, from.group, from.name) : abs;
}

/**
 * 回写前先确认旧文件读得出来。
 * `saveCase` 是覆盖写：`case.json` 读不动时 `normalizeMeta` 会把命令 / cwd / 期望 / 票号收成空值
 * 再写回去；`CASE.md` 读不动时正文会退化成模板。两种情况都是「用户只想改一处，别的全没了」。
 */
function assertReadable(dir: string): void {
  const metaFile = path.join(dir, "case.json");
  if (fs.existsSync(metaFile)) {
    const one = readJsonChecked<unknown>(metaFile, null);
    if (!one.ok) throw new Error(`case.json 读不出来（被占用或坏了），先别保存：${one.error ?? ""}`.trim());
  }
  try {
    fs.readFileSync(path.join(dir, "CASE.md"), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT")
      throw new Error(`CASE.md 读不出来，先别保存：${(err as Error).message}`, { cause: err });
  }
}

function writeMeta(abs: string, meta: E2eCaseMeta): void {
  writeJson(path.join(abs, "case.json"), meta);
}

/** 全部用例的元数据（不含正文与账本）。读不动的那一条跳过，不让一颗坏文件拖垮整栏。 */
export function listCases(): E2eCaseMeta[] {
  const root = e2eRoot();
  const out: E2eCaseMeta[] = [];
  for (const group of dirs(root)) {
    for (const name of dirs(path.join(root, group))) {
      try {
        const abs = inside(root, group, name);
        if (!fs.existsSync(path.join(abs, "case.json")) && !fs.existsSync(path.join(abs, "CASE.md"))) continue;
        out.push(readMeta(abs, group, name, true));
      } catch {
        /* 读不了的一条：跳过 */
      }
    }
  }
  out.sort((a, b) => b.updatedAt - a.updatedAt || a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
  return out;
}

export function readRuns(group: string, name: string): E2eRun[] {
  const file = path.join(runsRoot(), group, `${name}.json`);
  const raw = readJson<{ runs?: unknown }>(file, {});
  const list = Array.isArray(raw?.runs) ? raw.runs : [];
  return list
    .map((r) => {
      const o = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
      const result: E2eRun["result"] =
        o.result === "pass" || o.result === "fail" || o.result === "blocked" ? o.result : "blocked";
      const entry: E2eRun = {
        at: Number(o.at) || 0,
        result,
        sessionId: typeof o.sessionId === "string" ? o.sessionId : "",
        note: typeof o.note === "string" ? o.note : "",
      };
      if (o.snapshot && typeof o.snapshot === "object" && !Array.isArray(o.snapshot)) {
        entry.snapshot = o.snapshot;
      }
      return entry;
    })
    .filter((r) => r.at > 0)
    .slice(0, RUN_KEEP);
}

/** 读一条用例：正文 + 元数据 + 最近几次结果。目录不在时返回 null（页面显示「还没装」）。 */
export function readCase(group: string, name: string): E2eCase | null {
  if (checkName("组", group) || checkName("用例", name)) return null;
  let abs: string;
  try {
    abs = inside(e2eRoot(), group, name);
  } catch {
    return null;
  }
  if (!fs.existsSync(abs)) return null;
  const meta = readMeta(abs, group, name);
  let body: string;
  try {
    body = fs.readFileSync(path.join(abs, "CASE.md"), "utf8");
  } catch (err) {
    // 只有「文件不在」才是新用例；读不动（句柄占用 / 杀软锁）就抛给调用方 ——
    // 拿模板顶上去，下一次不带正文的保存会把用户的步骤永久覆盖掉。
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    body = caseTemplate(meta);
  }
  return { ...meta, body, runs: readRuns(group, name) };
}

import { saveBundle, type encodeBundle } from "./bundle.ts";
export interface SaveCaseInput {
  bundle?: ReturnType<typeof encodeBundle>;
  group: string;
  name: string;
  /** 新建（页面上的「新建用例」）：目标已存在就报错，不许当成原地覆盖。 */
  create?: boolean;
  /** 不给就保留盘上的原正文；新建时给模板。 */
  body?: string;
  meta?: Partial<Pick<E2eCaseMeta, "command" | "cwd" | "expect" | "jira" | "suite" | "dependsOn" | "tags">>;
  /** 改名前的位置（重命名用例；留空 = 新建或原地保存）。 */
  from?: { group: string; name: string };
}

/** 旧位置（改名前的名字）也来自页面帧：照样过名字校验，别让它拿 `../..` 去拼路径。 */
function cleanFrom(from: SaveCaseInput["from"]): { group: string; name: string } | null {
  if (!from?.group) return null;
  const one = { group: String(from.group).trim(), name: String(from.name ?? "").trim() };
  const bad = checkName("组", one.group) ?? checkName("用例", one.name);
  if (bad) throw new Error(bad);
  return one;
}

/** 落盘：元数据 + 正文（目录先建好）。 */
function writeCase(abs: string, meta: E2eCaseMeta, body: string): void {
  ensureDir(abs);
  writeMeta(abs, meta);
  fs.writeFileSync(path.join(abs, "CASE.md"), body, "utf8");
}

/** 新建（页面上的「新建用例」）：目标已存在就报错，不许当成「原地覆盖」把已有那条的字段冲掉。 */
function assertNew(input: SaveCaseInput, abs: string, group: string, name: string): void {
  if (!input.create || !fs.existsSync(abs)) return;
  throw new Error(`「${group}」里已经有叫「${name}」的用例了：换个名字，或打开那条改`);
}

/** 这次保存是不是改名（旧位置与新位置不同）。 */
function isRename(from: { group: string; name: string } | null, group: string, name: string): boolean {
  return from !== null && (from.group !== group || from.name !== name);
}

/** 改名时先看旧位置（那里的正文 / createdAt 才是原件），否则看目标位置。 */
function baseOf(from: { group: string; name: string } | null, group: string, name: string): E2eCase | null {
  return (from ? readCase(from.group, from.name) : null) ?? readCase(group, name);
}

/**
 * 改名：旧目录整块搬过去（`shots/` 这类附带文件跟着走）+ 账本跟过去 + 旧组空了收掉。
 * **搬不动就抛**：以前这里返回 false、由调用方 `rm -rf` 旧目录，Windows 上文件被占用时
 * 用户看到「改名成功」，截图却全没了。旧位置本来就不存在时只搬账本。
 */
function moveOld(
  root: string,
  from: { group: string; name: string },
  to: { group: string; name: string; abs: string },
): void {
  const old = inside(root, from.group, from.name);
  if (fs.existsSync(old)) {
    ensureDir(path.dirname(to.abs));
    fs.renameSync(old, to.abs);
  }
  moveRuns(from.group, from.name, to.group, to.name);
  const oldGroup = path.join(root, from.group);
  if (oldGroup !== path.dirname(to.abs) && isEmptyDir(oldGroup)) fs.rmSync(oldGroup, { recursive: true, force: true });
}

/**
 * 新建 / 覆盖保存一条用例，返回落盘后的完整用例。
 * 校验不过抛错（文案直接给页面），不做静默纠正 —— 名字就是身份，纠正了就对不上。
 */
export function saveCase(input: SaveCaseInput): E2eCase {
  const group = String(input.group ?? "").trim();
  const name = String(input.name ?? "").trim();
  const err = checkName("组", group) ?? checkName("用例", name);
  if (err) throw new Error(err);
  const from = cleanFrom(input.from);
  const root = ensureDir(e2eRoot());
  const abs = inside(root, group, name);
  assertNew(input, abs, group, name);
  // 覆盖写之前挡一道：读不动就别存（否则正文 / 元数据会被空值与模板静默覆盖）。
  assertReadable(fromDir(root, from, abs));
  const renaming = isRename(from, group, name);
  // 只改大小写时 existsSync 会命中自己（Windows / macOS 不区分大小写），那不是撞名。
  const samePath = from ? fromDir(root, from, abs).toLowerCase() === abs.toLowerCase() : false;
  // 改名的目标已经有东西就不能静默覆盖（renameGroup 撞名也是报「已经存在」）：面板弹错，盘上不动。
  if (renaming && !samePath && fs.existsSync(abs)) throw new Error(`「${group}」里已经有叫「${name}」的用例了`);
  const base = baseOf(from, group, name);
  const meta = mergeMeta(input, base, group, name, Date.now());
  const body = typeof input.body === "string" ? input.body : (base?.body ?? caseTemplate(meta));
  // 改名：整块搬过去（搬不动会抛，旧目录原样留着）。
  if (from && renaming) moveOld(root, from, { group, name, abs });
  if (input.bundle) saveBundle(abs, input.bundle);
  writeCase(abs, meta, body);
  return { ...meta, body, runs: readRuns(group, name) };
}

/** 新旧字段合并成一份完整元数据（`input.meta` 优先，其次盘上那份，都没有就给空）。 */
function mergeMeta(input: SaveCaseInput, base: E2eCase | null, group: string, name: string, now: number): E2eCaseMeta {
  // 缺的字段交给 `normalizeMeta` 收口（空串 / 空数组），这里只负责「新值优先，其次盘上那份」。
  const next: Partial<E2eCaseMeta> = input.meta ?? {};
  const prev: Partial<E2eCaseMeta> = base ?? {};
  return normalizeMeta(
    {
      command: next.command ?? prev.command,
      cwd: next.cwd ?? prev.cwd,
      expect: next.expect ?? prev.expect,
      jira: next.jira ?? prev.jira,
      suite: next.suite ?? prev.suite,
      dependsOn: next.dependsOn ?? prev.dependsOn,
      tags: next.tags ?? prev.tags,
      createdAt: prev.createdAt ?? now,
      updatedAt: now,
    },
    group,
    name,
  );
}

export function removeCase(group: string, name: string): boolean {
  try {
    if (checkName("组", group) || checkName("用例", name)) return false;
    const abs = inside(e2eRoot(), group, name);
    // 本来就不在就别报成功：删除回包里的 ok 页面是要看的（另一个标签页可能已经删掉了）。
    if (!fs.existsSync(abs)) return false;
    fs.rmSync(abs, { recursive: true, force: true });
    dropRuns(group, name);
    // 组空了就不存在了（D560：没有空组）；该组的批量记录一起收掉。
    const groupDir = path.join(e2eRoot(), group);
    if (isEmptyDir(groupDir)) {
      fs.rmSync(groupDir, { recursive: true, force: true });
      dropBatches(group);
    }
    return true;
  } catch {
    return false;
  }
}

/** 组改名 = 批量改这一组里每条用例的 `case.json`（D560 的代价段）。返回搬动的条数。 */
export function renameGroup(from: string, to: string): number {
  if (checkName("组", from)) throw new Error(`组名不合法：${from}`);
  const err = checkName("组", to);
  if (err) throw new Error(err);
  const src = path.join(e2eRoot(), from);
  const dst = inside(e2eRoot(), to);
  if (!fs.existsSync(src)) throw new Error(`没有这个组：${from}`);
  // 只改大小写时 dst 就是 src 自己（Windows / macOS 不区分大小写），别报「已经存在」。
  if (dst.toLowerCase() !== src.toLowerCase() && fs.existsSync(dst)) throw new Error(`组「${to}」已经存在`);
  ensureDir(path.dirname(dst));
  fs.renameSync(src, dst);
  moveBatches(from, to);
  let n = 0;
  for (const name of dirs(dst)) {
    try {
      const abs = path.join(dst, name);
      // 与 saveCase 同一道闸：读不动的 case.json 就别回写（否则命令 / 期望被空值覆盖）。
      assertReadable(abs);
      const meta = readMeta(abs, to, name);
      writeMeta(abs, { ...meta, group: to, updatedAt: Date.now() });
      moveRuns(from, name, to, name);
      n++;
    } catch {
      /* 单条读不动就跳过，盘上那份原样留着 */
    }
  }
  return n;
}

// ------------------------------------------------------------------ 账本（本机最近 5 次）

function moveRuns(fromGroup: string, fromName: string, group: string, name: string): void {
  const runs = readRuns(fromGroup, fromName);
  if (!runs.length) return;
  dropRuns(fromGroup, fromName);
  writeRuns(group, name, runs);
}

function writeRuns(group: string, name: string, runs: E2eRun[]): void {
  // 账本路径同样过 `inside()`：组名 / 用例名来自帧，裸 `path.join` 就是一条越界写的路。
  const file = inside(ensureDir(runsRoot()), group, `${name}.json`);
  ensureDir(path.dirname(file));
  writeJson(file, { runs: runs.slice(0, RUN_KEEP) });
}

function dropRuns(group: string, name: string): void {
  try {
    fs.rmSync(inside(runsRoot(), group, `${name}.json`), { force: true });
    const dir = inside(runsRoot(), group);
    if (!fs.readdirSync(dir).length) fs.rmdirSync(dir);
  } catch {
    /* 没有就没有 */
  }
}

/** 记一笔结果：追加到最前，只留最近 `RUN_KEEP` 次（D563）。返回记完的账本。 */
export function recordRun(group: string, name: string, run: Partial<E2eRun>): E2eRun[] {
  if (checkName("组", group) || checkName("用例", name)) throw new Error("用例位置不合法");
  const result = run.result === "pass" || run.result === "fail" ? run.result : "blocked";
  const entry: E2eRun = {
    at: Number(run.at) || Date.now(),
    result,
    sessionId: typeof run.sessionId === "string" ? run.sessionId : "",
    note: typeof run.note === "string" ? run.note.slice(0, 2000) : "",
    ...(run.snapshot && typeof run.snapshot === "object" && !Array.isArray(run.snapshot)
      ? { snapshot: run.snapshot }
      : {}),
  };
  // 读坏了先留档；留档失败（目录只读 / 被独占）就**别写** —— 否则一条新结果会把以往 5 次全覆盖掉
  // （paths.ts 对 quarantineStateFile 的约定就是「失败要暂停落盘」）。
  const file = path.join(runsRoot(), group, `${name}.json`);
  if (fs.existsSync(file) && !readJsonChecked<unknown>(file, null).ok && quarantineStateFile(file) === null) {
    throw new Error("账本能读坏也能留档才敢继续：现在留不了档，先别记这一笔");
  }
  const runs = [entry, ...readRuns(group, name)].slice(0, RUN_KEEP);
  writeRuns(group, name, runs);
  return runs;
}

/** 给面板用的组摘要：组名 / 条数 / 最近活动（D560：左栏按「组的最近活动」排）。 */
export function groupSummary(cases: E2eCaseMeta[]): { name: string; n: number; lastAt: number }[] {
  const map = new Map<string, { name: string; n: number; lastAt: number }>();
  for (const c of cases) {
    const g = map.get(c.group) ?? { name: c.group, n: 0, lastAt: 0 };
    g.n++;
    g.lastAt = Math.max(g.lastAt, c.updatedAt || c.createdAt);
    map.set(c.group, g);
  }
  return [...map.values()].sort((a, b) => b.lastAt - a.lastAt || a.name.localeCompare(b.name));
}
