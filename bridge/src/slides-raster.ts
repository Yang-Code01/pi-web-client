/**
 * .ppt 栅格化（第二阶段，2026-12）：WPS 自带 kwpsconvert.exe（wpscli）有 `ppt2photo`，
 * 用 WPS 自己的引擎把 .ppt/.pptx/.wpp 逐页渲成 PNG —— 保真度就是 WPS 本尊。web 侧解不了
 * MS-PPT 二进制（记录头对齐都因工具而异），栅格路是第一阶段放映 UX 的 .ppt 内容来源。
 *
 * 缓存：os.tmpdir()/pi-wps-raster/<abs+mtime 哈希>/page_N.png；同键复用，转换去重。
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP_ROOT = path.join(os.tmpdir(), "pi-wps-raster");
const TIMEOUT_MS = 120_000;
const DPI = 144;
/** 转换成功的标记文件：半成品（被 kill / 非 0 退出）不留缓存假象。 */
const DONE_MARKER = "done";

export class RasterError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "RasterError";
  }
}

let kwpsCache: string | undefined;

/** 找 WPS 的 kwpsconvert.exe：用户级 AppData 优先（本机实测在这），再 Program Files。 */
export function findKwpsConvert(): string | null {
  if (kwpsCache !== undefined) {
    // 命中也验存在：WPS 升级删掉旧版本目录后别一直报 wps_spawn 到重启
    if (fs.existsSync(kwpsCache)) return kwpsCache;
    kwpsCache = undefined;
  }
  const roots = [
    path.join(process.env.LOCALAPPDATA ?? "", "Kingsoft", "WPS Office"),
    path.join(process.env.APPDATA ?? "", "Kingsoft", "WPS Office"),
    "C:\\Program Files\\Kingsoft\\WPS Office",
    "C:\\Program Files (x86)\\Kingsoft\\WPS Office",
  ];
  for (const root of roots) {
    let vers: string[];
    try {
      vers = fs.readdirSync(root).filter((d) => /^\d+\.\d+/.test(d));
    } catch {
      vers = [];
    }
    vers.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const v of vers) {
      const exe = path.join(root, v, "office6", "kwpsconvert.exe");
      if (fs.existsSync(exe)) {
        kwpsCache = exe;
        return exe;
      }
    }
  }
  // null 不缓存：bridge 起来后才装 WPS、或升级后下次调用就能找到
  return null;
}

export function hashKey(abs: string, mtimeMs: number): string {
  return createHash("sha1")
    .update(abs + ":" + mtimeMs)
    .digest("hex")
    .slice(0, 16);
}

function pageFiles(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && /^page_\d+\.png$/.test(e.name))
      .map((e) => e.name)
      .sort((a, b) => Number(a.slice(5, -4)) - Number(b.slice(5, -4)))
      .map((f) => path.join(dir, f));
  } catch {
    return [];
  }
}

/** kwpsconvert 会在 --output 下再建一层以文件名为名的子目录；找到真正放 page_*.png 的那层。 */
function pagesDir(dir: string): string {
  if (pageFiles(dir).length) return dir;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) {
        const sub = pagesDir(path.join(dir, e.name));
        if (pageFiles(sub).length) return sub;
      }
    }
  } catch {
    /* 目录还没建 */
  }
  return dir;
}

const inflight = new Map<string, Promise<string[]>>();

const RASTER_KEEP = 8;

/** 清旧栅格缓存：同一 .ppt 每改一次留一整套 PNG，按 mtime 只留最近几套。 */
function pruneRasterCache(): void {
  try {
    const dirs = fs
      .readdirSync(TMP_ROOT, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => ({ name: e.name, m: fs.statSync(path.join(TMP_ROOT, e.name)).mtimeMs }))
      .sort((a, b) => b.m - a.m);
    for (const d of dirs.slice(RASTER_KEEP)) fs.rmSync(path.join(TMP_ROOT, d.name), { recursive: true, force: true });
  } catch {
    /* 清不掉不致命 */
  }
}

/** 确保栅格目录就绪，返回 page_N.png 路径列表。已转换过直接复用。 */
export function ensureRaster(abs: string, mtimeMs: number): Promise<string[]> {
  const dir = path.join(TMP_ROOT, hashKey(abs, mtimeMs));
  const pd = pagesDir(dir);
  const have = pageFiles(pd);
  // 命中缓存必须验 marker：半成品（上次被 kill / 非 0 退出）缺页也不当完整缓存。
  if (have.length && fs.existsSync(path.join(pd, DONE_MARKER))) return Promise.resolve(have);
  pruneRasterCache();
  const existing = inflight.get(dir);
  if (existing) return existing;
  const exe = findKwpsConvert();
  if (!exe) return Promise.reject(new RasterError("wps_missing", "这台机器没找到 WPS 的 kwpsconvert.exe"));
  const run = new Promise<string[]>((resolve, reject) => {
    fs.mkdirSync(dir, { recursive: true });
    const child = spawn(exe, ["ppt2photo", abs, "--output", dir, "--dpi", String(DPI)], {
      windowsHide: true,
      // stdout 不读就得忽略：写满管道缓冲区子进程会阻塞到超时被 kill
      stdio: ["ignore", "ignore", "pipe"],
    });
    let err = "";
    const killer = setTimeout(() => child.kill(), TIMEOUT_MS);
    // 累积设上限：转换器持续喷错时内存不涨，回给客户端的消息也不至于巨大
    child.stderr.on("data", (d) => {
      err += String(d).slice(0, 400);
      if (err.length > 4000) err = err.slice(-2000);
    });
    child.on("error", (e) => {
      clearTimeout(killer);
      reject(new RasterError("wps_spawn", e.message));
    });
    child.on("close", (code) => {
      clearTimeout(killer);
      const pages = pageFiles(pagesDir(dir));
      if (code === 0 && pages.length) {
        try {
          fs.writeFileSync(path.join(pagesDir(dir), DONE_MARKER), "");
        } catch {
          /* 标记写不进去下次重转，不致命 */
        }
        resolve(pages);
      } else {
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch {
          /* Windows 占用（杀软扫描/句柄未释放）删不掉就留着；无 marker 下次会重转 */
        }
        reject(new RasterError("wps_convert", `exit ${code} ${err.trim()}`));
      }
    });
  });
  inflight.set(dir, run);
  // finally 派生的 Promise 跟 reject 且无人接会炸 unhandledRejection：清理用 then 双分支挂平。
  void run.then(
    () => inflight.delete(dir),
    () => inflight.delete(dir),
  );
  return run;
}

/** 第 n 页（1 起）的文件路径；不存在返回 null。与 ensureRaster 同约定：验 marker，半成品不当完整缓存。 */
export function rasterPage(abs: string, mtimeMs: number, n: number): string | null {
  const pd = pagesDir(path.join(TMP_ROOT, hashKey(abs, mtimeMs)));
  if (!fs.existsSync(path.join(pd, DONE_MARKER))) return null;
  return pageFiles(pd)[n - 1] ?? null;
}
