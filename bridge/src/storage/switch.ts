/**
 * 停机切换（D658）：逐个目录「补差量 → 旧的挪开 → 原位放链接」。
 *
 * 只在没有别的东西开着状态目录时跑（见 `mover.ts`）。每个目录各自独立：某一个被占用，就让它留在原处、
 * 接着搬下一个 —— 逻辑路径没变，搬一半也是一套能用的数据。
 *
 * **随时断电都能接着做**：走到了哪一步，看盘上的样子就知道（见 `settled()` / `retired()`），重跑一遍会从那里
 * 继续。旧数据只改名、不删，等用户自己确认。
 */
import fs from "node:fs";
import path from "node:path";
import { codeOf, linkDir, placementOf, removeTree, renameHeld, samePath, syncTree, type SyncHooks } from "./tree.ts";
import { bulkPath, storageRoots, type MoveJob, type StorageRoot } from "./layout.ts";

/** 源目录改名等多久：进程刚被结束时，Windows 放开句柄要一会儿；杀软也可能正扫着。 */
const HELD_MS = 15_000;

export interface SwitchHooks extends SyncHooks {
  onDir?: (dir: string) => void;
  log?: (line: string) => void;
  /** 被占用时等多久（测试把它压小）。 */
  heldMs?: number;
}

export interface SwitchOutcome {
  moved: number;
  stuck: { dir: string; code: string }[];
  /** 旧数据目录（每个来源一个），等用户删。 */
  old: string[];
}

/**
 * 实体现在在哪。计划时还没有的目录（`from` 是 `null`）按逻辑位置算：联机复制要好几分钟，这段时间里
 * 用户可能第一次传了附件，那个目录就是这时候长出来的，里面是真数据。
 */
function sourceOf(job: MoveJob): string {
  return job.from ?? job.logical;
}

/** 旧数据挪到同一个父目录下的 `.old-<编号>/`：同卷改名是一瞬间的事，也顺便证明没人还开着它。 */
function oldDirOf(job: MoveJob, id: string): string {
  return path.join(path.dirname(sourceOf(job)), `.old-${id}`);
}

/** 这批目录的旧数据会放在哪几处（每个来源一处，不一定都在默认位置：可能是从另一块盘搬走的）。 */
export function oldDirs(jobs: MoveJob[], id: string): string[] {
  return [...new Set(jobs.map((job) => oldDirOf(job, id)))];
}

/** 这个目录已经切过去了吗：逻辑位置上就是最终的样子。 */
function settled(job: MoveJob, target: string | null): boolean {
  const now = placementOf(job.logical);
  if (target) return now.kind === "link" && now.alive && samePath(now.to, job.staging);
  // 搬回默认位置的最后一步是把暂存目录改名过来；它还在，说明那一步没做完（逻辑位置上的是个空壳）。
  return now.kind === "dir" && !fs.existsSync(job.staging);
}

/**
 * 旧的已经挪开了：上次断在「挪开」和「放链接」之间，副本那时已经补齐，只差最后一步。
 *
 * 只看旧数据在不在，不看源位置空不空 —— 改名是原子的，它在就说明源已经走了；源位置上要是又有了东西，
 * 那是后来建的空壳，拿它再同步一遍会把完整的副本镜像成空的。
 */
function retired(job: MoveJob, id: string): boolean {
  return fs.existsSync(path.join(oldDirOf(job, id), job.dir));
}

/** 最后一步：逻辑位置换成链接（或真目录）。 */
async function install(job: MoveJob, target: string | null, id: string, heldMs: number): Promise<void> {
  const now = placementOf(job.logical);
  if (now.kind === "link") fs.unlinkSync(job.logical);
  else if (now.kind === "dir") {
    // 空壳让开就好：不当真数据，也不删。
    const old = oldDirOf(job, id);
    fs.mkdirSync(old, { recursive: true });
    await renameHeld(job.logical, path.join(old, `${job.dir}.stray-${Date.now()}`), heldMs);
  }
  if (target) linkDir(job.staging, job.logical);
  else await renameHeld(job.staging, job.logical, heldMs);
}

async function switchOne(job: MoveJob, target: string | null, id: string, hooks: SwitchHooks): Promise<void> {
  const heldMs = hooks.heldMs ?? HELD_MS;
  if (!retired(job, id)) {
    const src = sourceOf(job);
    if (placementOf(src).kind === "dir") {
      await syncTree(src, job.staging, hooks);
      const old = oldDirOf(job, id);
      fs.mkdirSync(old, { recursive: true });
      await renameHeld(src, path.join(old, job.dir), heldMs);
    } else if (job.from) {
      // 列计划时还在、现在读不到：那块盘掉线了，不是「本来就没有」。拿联机复制的那份顶上，之后的改动就悄悄丢了。
      throw Object.assign(new Error(`原来的位置读不到：${src}`), { code: "ENOENT" });
    } else fs.mkdirSync(job.staging, { recursive: true });
  }
  try {
    await install(job, target, id, heldMs);
  } catch (err) {
    await putBack(job, id, heldMs);
    throw err;
  }
}

/**
 * 最后一步没成：把挪开的那份放回去，逻辑位置照旧指着它。
 *
 * 不放回去的话逻辑位置是空的，平常的脑起来会在那儿建一套空目录 —— 看起来就是数据没了；用户这时再点「放弃」，
 * 副本也会被删掉。
 */
async function putBack(job: MoveJob, id: string, heldMs: number): Promise<void> {
  const src = sourceOf(job);
  if (!retired(job, id)) return;
  if (pointsNowhere(job)) fs.unlinkSync(job.logical);
  if (placementOf(src).kind !== "none") return;
  await renameHeld(path.join(oldDirOf(job, id), job.dir), src, heldMs);
  if (!samePath(src, job.logical) && placementOf(job.logical).kind === "none") linkDir(src, job.logical);
}

/** 依次切换。单个目录失败不影响别的；一个都没切成时由调用方按失败处理。 */
export async function runSwitch(
  jobs: MoveJob[],
  target: string | null,
  id: string,
  hooks: SwitchHooks = {},
): Promise<SwitchOutcome> {
  const out: SwitchOutcome = { moved: 0, stuck: [], old: [] };
  for (const job of jobs) {
    hooks.onDir?.(job.dir);
    try {
      if (!settled(job, target)) await switchOne(job, target, id, hooks);
      out.moved += 1;
    } catch (err) {
      const code = codeOf(err) || "ERROR";
      const why = err instanceof Error ? err.message : String(err);
      hooks.log?.(`storage: ${job.root}/${job.dir} 没搬成（${code}）：${why}`);
      out.stuck.push({ dir: job.dir, code });
    }
  }
  const olds = oldDirs(jobs, id);
  for (const dir of olds) await dropIfEmpty(dir); // 没搬成的只留下一个空壳，别当旧数据报给人看
  out.old = keptOlds(jobs, target, id);
  if (!target) for (const root of storageRoots()) await dropIfEmpty(path.join(root.home, ".incoming"));
  return out;
}

/**
 * 不再接着搬了（反复起不完）：只把断在半路的收尾，保证每个目录都指得到数据。
 *
 * 结果按全部目录算：前几次已经切过去的也是搬成了，它们的旧数据同样要登记，不然没人知道那份还占着地方。
 */
export async function wrapUp(
  jobs: MoveJob[],
  target: string | null,
  id: string,
  hooks: SwitchHooks = {},
): Promise<SwitchOutcome> {
  const { stuck } = await runSwitch(halfDone(jobs, target, id), target, id, hooks);
  const old = keptOlds(jobs, target, id);
  return { moved: jobs.filter((job) => settled(job, target)).length, stuck, old };
}

/** 真有旧数据的那几处。搬完之后那块盘才掉线的也算：现在看不见，不等于没有。 */
function keptOlds(jobs: MoveJob[], target: string | null, id: string): string[] {
  const done = new Set(jobs.filter((job) => job.from && settled(job, target)).map((job) => oldDirOf(job, id)));
  return oldDirs(jobs, id).filter((dir) => done.has(dir) || fs.existsSync(dir));
}

/** 链接已经换成指向新位置，新位置却读不到了。 */
function pointsNowhere(job: MoveJob): boolean {
  const now = placementOf(job.logical);
  return now.kind === "link" && !now.alive && samePath(now.to, job.staging);
}

/**
 * 切换没做完时，这个目录的断链说得清来历，不用等哪块盘接回来：要么只差最后一步，要么旧数据还在、退得回去。
 */
export function recoverable(job: MoveJob, target: string | null, id: string): boolean {
  if (retired(job, id)) return !settled(job, target);
  return job.from === null && pointsNowhere(job); // 本来就没有的目录，只是先链了过去
}

/**
 * 新位置读不到、没法收尾时：全部退回原样，等那块盘回来再说。
 *
 * 已经切过去的也一起退。切换期间没有别的东西在写，旧的那份就是完整的，退回去什么都不丢。
 */
export async function undoHalf(jobs: MoveJob[], target: string | null, id: string, heldMs = HELD_MS): Promise<void> {
  for (const job of jobs) {
    if (!recoverable(job, target, id)) continue;
    await putBack(job, id, heldMs);
    if (pointsNowhere(job)) fs.unlinkSync(job.logical);
  }
  for (const dir of oldDirs(jobs, id)) await dropIfEmpty(dir);
}

/** 断在半路的那几个：旧的已经挪开，链接还没放。 */
export function halfDone(jobs: MoveJob[], target: string | null, id: string): MoveJob[] {
  return jobs.filter((job) => !settled(job, target) && retired(job, id));
}

async function dropIfEmpty(dir: string): Promise<void> {
  try {
    if (!fs.readdirSync(dir).length) await removeTree(dir);
  } catch {
    /* 本来就没有 */
  }
}

/**
 * 位置已经换了之后，还没有过的目录先在新位置建好、链过去。
 *
 * 不做这一步，某个功能第一次用到时会在默认位置建出一个真目录，之后又悄悄往 C 盘里长。
 */
export function linkMissing(base: string, roots: StorageRoot[] = storageRoots()): number {
  let made = 0;
  for (const root of roots) {
    for (const dir of root.dirs) {
      const logical = path.join(root.home, dir);
      if (placementOf(logical).kind !== "none") continue;
      const real = bulkPath(base, root.id, dir);
      fs.mkdirSync(real, { recursive: true });
      linkDir(real, logical);
      made += 1;
    }
  }
  return made;
}
