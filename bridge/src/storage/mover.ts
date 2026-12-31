/**
 * 搬家模式（D658）：脑开机的第一件事是看一眼「有没有答应过要切换」。有，这个进程就只做搬家，做完退出，
 * 壳会再拉起一个平常的脑。
 *
 * 为什么交给一个刚出生的进程：切换要给目录改名，Windows 上只要还有一个文件句柄、一个 cwd 落在里面就改不动。
 * 平常的脑开着索引库、日志流、内网通子进程……要它「先把自己收干净再动手」，漏一个就搬不成；而一个什么都
 * 还没打开的进程天然是干净的。壳不用改：它本来就会把退出的脑重新拉起来，所以热部署之后立刻能用。
 */
import fs from "node:fs";
import http from "node:http";
import { authorized } from "../auth.ts";
import { loadConfig } from "../bridge-config.ts";
import { BrainLink } from "../brainlink.ts";
import { BUILD_ID } from "../build-id.ts";
import { json } from "../http-io.ts";
import { stateDir } from "../paths.ts";
import { deadLinks, readRecord, strayDirs, updateRecord, writeRecord, type MoveState } from "./layout.ts";
import { fileIndexDb } from "./index-db.ts";
import { missingText } from "./missing.ts";
import { moverPage } from "./mover-page.ts";
import { freeBytes, surelyGone, targetAlive } from "./prepare.ts";
import type { StorageFailure, StorageProgress, StorageSnapshot } from "./protocol.ts";
import { linkMissing, oldDirs, runSwitch, undoHalf, wrapUp, type SwitchOutcome } from "./switch.ts";
import { removeTree } from "./tree.ts";

/** 起过这么多次还没走完（每次都半路死掉）就放弃：宁可留在原处，也别让服务永远起不来。 */
const MAX_ATTEMPTS = 3;
/** 数据盘没挂上时先等这么久再退：壳每秒拉一次脑，不等的话同一句话会刷一屏。 */
const MISSING_WAIT_MS = 10_000;
const CHILD_GONE_MS = 10_000;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function log(line: string): void {
  console.log(line);
}

/**
 * 脑开机先过这一关，**必须在任何东西打开状态目录之前**。返回时目录都已经就位；要搬家就在这里搬完
 * （有壳时搬完直接退出进程，不返回）。
 */
export async function storageGate(): Promise<void> {
  const missing = missingText();
  if (missing) {
    console.error(missing);
    await sleep(MISSING_WAIT_MS);
    process.exit(1);
  }
  const move = readRecord().move;
  if (move?.phase === "switching") {
    // 索引库可能还在老位置（热部署那次上一个脑开着它，没挪成）。现在没人开着，先收进子目录再搬；
    // 等 `filesearch` 换成指向别的盘的链接，跨盘就改不了名，它会一直留在原来的盘上。
    fileIndexDb();
    await runMover(move);
  }
  const base = readRecord().base;
  if (!base) return;
  const made = linkMissing(base);
  if (made) log(`storage: 给 ${made} 个新目录补了链接（${base}）`);
}

// ---------------------------------------------------------------- 搬家

interface Shell {
  link: BrainLink | null;
  close: () => void;
}

/** 监听 + 接上壳。没有壳（`PI_HOST_DISABLE=1`）就直接听公网口。 */
async function openDoor(handler: http.RequestListener): Promise<Shell> {
  const server = http.createServer(handler);
  server.on("upgrade", (_req, socket) => socket.destroy()); // 页面的 WS 会自己隔一会儿再连
  const linkPath = process.env.PI_HOST_LINK ?? "";
  const cfg = loadConfig();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(linkPath ? 0 : cfg.port, linkPath ? "127.0.0.1" : cfg.host, resolve);
  });
  const close = (): void => {
    server.closeAllConnections();
    server.close();
  };
  if (!linkPath) return { link: null, close };
  const addr = server.address();
  const link = await BrainLink.connect(linkPath);
  link.on("closed", () => process.exit(0)); // 壳走了：下次开机接着做
  link.on("shutdown", () => process.exit(0));
  // 还活着的会话列在快照里，它跟在 welcome 后面单独一帧：不等它，就会以为一个都没有。
  const listed = new Promise<void>((resolve) => link.once("snapshot", () => resolve()));
  await link.hello({ buildId: BUILD_ID, internalPort: typeof addr === "object" && addr ? addr.port : 0 });
  await listed;
  link.ready();
  return { link, close };
}

async function goneWithin(pid: number, ms: number): Promise<void> {
  for (const until = Date.now() + ms; Date.now() < until; await sleep(50)) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
  }
}

/** 上一个脑退出前已经请壳收过一遍 pi 了；还剩着的在这里结束掉，并等到进程真的没了。 */
async function stopChildren(link: BrainLink): Promise<void> {
  await Promise.all(
    link.liveSessionIds().map(async (id) => {
      const got = await link.attachSession(id).catch(() => null);
      link.kill(id, "now");
      if (got?.pid) await goneWithin(got.pid, CHILD_GONE_MS);
    }),
  );
}

function moverSnapshot(move: MoveState, progress: StorageProgress): StorageSnapshot {
  const record = readRecord();
  return {
    now: Date.now(),
    phase: "switching",
    home: stateDir(),
    base: record.base,
    target: move.target,
    progress,
    failure: null,
    usage: null,
    measuring: false,
    free: freeBytes(move.target ?? stateDir()),
    old: null,
    stray: strayDirs(record.base),
    last: record.last,
    busy: { running: 0, e2e: 0 },
    respawn: Boolean(process.env.PI_HOST_LINK),
    aclOk: move.aclOk,
  };
}

function percentOf(progress: StorageProgress): number {
  return progress.totalBytes ? Math.min(100, Math.round((progress.bytes / progress.totalBytes) * 100)) : 0;
}

/** 这时候只答三样：完整进度（登录过的页面）、一个百分数（小页自己用）、那张小页。 */
function doorman(move: MoveState, progress: StorageProgress): http.RequestListener {
  return (req, res) => {
    const p = new URL(req.url ?? "/", "http://localhost").pathname;
    if (p === "/healthz") return json(res, 200, { ok: true, buildId: BUILD_ID, moving: true });
    if (p === "/api/storage/progress") return json(res, 200, { moving: true, percent: percentOf(progress) });
    if (p === "/api/storage" && authorized(req.headers.cookie)) return json(res, 200, moverSnapshot(move, progress));
    // 别的接口与静态资源：明说「稍后再来」。拿小页去顶一个 .js，页面会把它当脚本缓存下来。
    if (p.startsWith("/api/") || (/\.\w+$/.test(p) && !p.endsWith(".html")))
      return json(res, 503, { code: "storage_moving", error: "正在切换存储位置，马上就好" });
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(moverPage(req.headers["accept-language"]));
  };
}

async function carry(
  move: MoveState,
  progress: StorageProgress,
): Promise<{ out: SwitchOutcome; why?: StorageFailure }> {
  const hooks = {
    log,
    onDir: (dir: string) => (progress.current = dir),
    onBytes: (n: number) => (progress.bytes += n),
    onFile: () => (progress.files += 1),
  };
  if (move.target && !targetAlive(move.target)) {
    await undoHalf(move.jobs, move.target, move.id);
    const why = { code: "storage_missing", error: "新位置读不到，没有切换" };
    return { out: { moved: 0, stuck: [], old: [] }, why };
  }
  if (move.attempts > MAX_ATTEMPTS) {
    // 半路的那几个只差放链接，先放好 —— 不能留下一个哪都指不到的目录。
    const out = await wrapUp(move.jobs, move.target, move.id, hooks);
    return { out, why: { code: "storage_gave_up", error: `试了 ${MAX_ATTEMPTS} 次都没走完，剩下的留在原处` } };
  }
  return { out: await runSwitch(move.jobs, move.target, move.id, hooks) };
}

/** 收尾：记下新位置、旧数据和没搬成的；一个都没动就保持原样，副本留着下次接着用。 */
function settle(move: MoveState, out: SwitchOutcome, why?: StorageFailure): void {
  const record = readRecord();
  const last = {
    at: Date.now(),
    target: move.target,
    moved: out.moved,
    stuck: out.stuck,
    ...(why ? { failure: why } : {}),
  };
  if (!out.moved) {
    writeRecord({ ...record, move: { ...move, phase: "copied", attempts: 0 }, last });
    return;
  }
  writeRecord({
    base: move.target,
    aclOk: move.target ? move.aclOk : null,
    move: null,
    old: [...new Set([...record.old, ...out.old])],
    dropped: record.dropped,
    last,
  });
}

async function runMover(move: MoveState): Promise<void> {
  const mine: MoveState = { ...move, attempts: move.attempts + 1 };
  updateRecord({ move: mine });
  log(`storage: 开始切换到 ${mine.target ?? "默认位置"}（第 ${mine.attempts} 次）`);
  const progress: StorageProgress = {
    step: "stopping",
    bytes: 0,
    totalBytes: mine.total.bytes,
    files: 0,
    totalFiles: mine.total.files,
    current: "",
    startedAt: Date.now(),
  };
  const door = await openDoor(doorman(mine, progress));
  if (door.link) await stopChildren(door.link);
  progress.step = "syncing";
  const { out, why } = await carry(mine, progress);
  settle(mine, out, why);
  log(
    `storage: 切换结束，搬了 ${out.moved} 个目录${out.stuck.length ? `，${out.stuck.map((one) => one.dir).join("、")} 留在原处` : ""}` +
      `（${((Date.now() - progress.startedAt) / 1000).toFixed(1)} 秒）`,
  );
  door.close();
  // 有壳：退出，让壳拉起平常的脑。没有壳就接着往下开机。
  if (door.link) process.exit(0);
}

/**
 * 数据盘真的没了（`--storage-default`）：拆掉断了的链接，从空的开始。设置和口令本来就不在那块盘上。
 * 返回给终端看的一句话。
 */
export async function abandonStorage(): Promise<string> {
  if (!missingText()) return "数据盘读得到，用不着这个开关。要搬回默认位置，在「设置 → 存储位置」里点。";
  const dead = deadLinks();
  for (const one of dead) await removeTree(one.logical);
  const record = readRecord();
  // 盘死在切换半路时，挪开的那几份还没登记；不记下来就没人知道它们在哪了。
  const half = record.move ? oldDirs(record.move.jobs, record.move.id).filter((dir) => fs.existsSync(dir)) : [];
  const old = [...new Set([...record.old.filter((dir) => !surelyGone(dir)), ...half])];
  writeRecord({ ...record, base: null, aclOk: null, move: null, old, last: null });
  const kept = old.length ? `\n搬走之前的旧数据还在，要找回东西先看这里，别急着删：\n${old.join("\n")}` : "";
  return `已经改回默认位置（拆掉 ${dead.length} 个断了的链接）：${stateDir()}。现在可以正常启动了。${kept}`;
}
