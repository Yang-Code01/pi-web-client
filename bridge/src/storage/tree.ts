/**
 * 搬家用到的纯文件操作（D658）：统计、增量复制、不跟随链接的删除、目录链接、带重试的改名。
 *
 * 为什么不用现成的：
 * - `fs.cp` 没有进度，也不做「只补差量」—— 联机复制之后停机再同步一遍，靠的就是第二遍几乎不写盘。
 * - `fs.rm({ recursive })` 对目录链接的行为随 Node 版本变过；这里删的是用户十几 GB 的旧数据，旁边就躺着
 *   指向新位置的链接，所以自己走一遍、见到链接只拆链接。
 */
import fs from "node:fs";
import path from "node:path";

const fsp = fs.promises;

/** 同时进行多少个文件操作。再大对机械盘反而慢，也会把 libuv 的线程池占满。 */
const PARALLEL = 16;
/** 大过这个就分块复制：`copyFile` 中途不报进度，几 GB 的索引库会让进度条看起来卡死。 */
const CHUNKED_FROM = 32 * 1024 * 1024;
const CHUNK = 4 * 1024 * 1024;

export interface TreeSize {
  bytes: number;
  files: number;
}

export interface SyncHooks {
  /** 处理完一段字节（含「一样，跳过」的）：进度条据此走。 */
  onBytes?: (bytes: number) => void;
  onFile?: () => void;
  /**
   * 联机复制（`true`）时，单个文件读不了 / 半路没了只跳过、留给停机那一遍；
   * 停机同步（缺省）时一个都不许漏，直接抛。
   */
  lenient?: boolean;
}

/** 这些错误跟「这一个文件」无关，联机复制也必须停下来。 */
const FATAL = new Set(["ENOSPC", "EROFS", "EIO", "EDQUOT", "ENODEV"]);
/** 被别的进程占着 / 只读：Windows 上三种都见过。 */
const HELD = new Set(["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"]);

export function codeOf(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "";
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** 有上限地并发跑一批活；任何一个抛错就整体抛，后面的不再开始。 */
async function eachLimit<T>(items: T[], run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < items.length) await run(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, lane));
}

async function entriesOf(dir: string): Promise<fs.Dirent[]> {
  try {
    return await fsp.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (codeOf(err) === "ENOENT") return [];
    throw err;
  }
}

// ---------------------------------------------------------------- 统计

/** 目录里一共多少字节、多少个文件。链接不进去也不算；读不到的跳过（统计不该因为一个文件失败）。 */
export async function measureTree(dir: string): Promise<TreeSize> {
  const total: TreeSize = { bytes: 0, files: 0 };
  const walk = async (at: string): Promise<void> => {
    const entries = await entriesOf(at).catch(() => [] as fs.Dirent[]);
    const dirs: string[] = [];
    const files: string[] = [];
    for (const ent of entries) {
      if (ent.isDirectory()) dirs.push(path.join(at, ent.name));
      else if (ent.isFile()) files.push(path.join(at, ent.name));
    }
    await eachLimit(files, async (file) => {
      try {
        total.bytes += (await fsp.lstat(file)).size;
        total.files += 1;
      } catch {
        /* 统计途中没了 */
      }
    });
    for (const sub of dirs) await walk(sub);
  };
  await walk(dir);
  return total;
}

// ---------------------------------------------------------------- 增量复制

/**
 * 联机复制时，离上次修改不到这么久的文件不算复制好。
 *
 * Windows 的修改时间按时钟节拍走，同一拍里再写一次，时间一点不变（本机实测一半的概率）：大小也没变的话，
 * 停机那一遍就认不出它改过。要比 `timeSlack()` 最粗的那档（2 秒）长，不然放宽比较时会漏。
 */
const FRESH_MS = 5_000;
/** 盖在「不算复制好」的副本上的时间。不用 1970：FAT / exFAT 记不了 1980 年以前。 */
const STALE_SECONDS = Date.UTC(1990, 0, 2) / 1000;

/**
 * 这块盘记下来的修改时间最多差多少毫秒：真写一个文件试出来，不靠猜文件系统类型。
 *
 * NTFS / ext4 只差浮点误差；exFAT 按 10 毫秒记，FAT32 按 2 秒记。照 1 毫秒去比，那两种盘上几乎每个文件都会被
 * 当成改过，停机那一遍就成了全量重拷。
 */
async function timeSlack(dir: string): Promise<number> {
  const file = path.join(dir, `.time-probe-${process.pid}`);
  const seconds = 1_000_000_001.987; // 单数秒、带零头：哪一档都会露馅
  try {
    await fsp.writeFile(file, "");
    await fsp.utimes(file, seconds, seconds);
    const off = Math.abs((await fsp.stat(file)).mtimeMs - seconds * 1000);
    if (off < 1) return 1;
    return off <= 10 ? 10.5 : 2_000;
  } catch {
    return 1;
  } finally {
    await fsp.unlink(file).catch(() => undefined);
  }
}

/** 大小一样、修改时间差不到 `slack` 毫秒 = 同一份。 */
function sameFile(a: fs.Stats, b: fs.Stats, slack: number): boolean {
  return a.size === b.size && Math.abs(a.mtimeMs - b.mtimeMs) < slack;
}

async function copyChunked(
  src: string,
  dst: string,
  { size, mode }: fs.Stats,
  onBytes?: (n: number) => void,
): Promise<void> {
  const from = await fsp.open(src, "r");
  try {
    const to = await fsp.open(dst, "w");
    try {
      const buf = Buffer.allocUnsafe(CHUNK);
      let done = 0;
      for (;;) {
        const { bytesRead } = await from.read(buf, 0, CHUNK, done);
        if (!bytesRead) break;
        let written = 0;
        while (written < bytesRead) {
          written += (await to.write(buf, written, bytesRead - written, done + written)).bytesWritten;
        }
        done += bytesRead;
        // 复制途中文件变大了，多出来的不计进度（总数是开始时定的）。
        onBytes?.(Math.max(0, Math.min(done, size) - Math.min(done - bytesRead, size)));
      }
      // `copyFile` 会带上权限，自己分块写的要补：不然大的可执行文件搬过去就跑不起来了。
      if (process.platform !== "win32") await to.chmod(mode & 0o777);
    } finally {
      await to.close();
    }
  } finally {
    await from.close();
  }
}

/**
 * 复制一个文件，并把目标的修改时间写成**复制之前**读到的那一刻。
 *
 * 顺序是刻意的：联机复制时源文件可能正被改。用复制之后的时间戳，就会把「内容是半旧半新、时间却是最新」的
 * 副本当成同一份，停机那一遍就不再补它了。
 */
async function copyFile(src: string, dst: string, st: fs.Stats, hooks: SyncHooks): Promise<void> {
  const { onBytes } = hooks;
  // 要在复制之前判断：大文件复制好几秒，复制完再看时间，途中被改的就漏了。
  const fresh = hooks.lenient && Date.now() - st.mtimeMs < FRESH_MS;
  const run = async (): Promise<void> => {
    if (st.size >= CHUNKED_FROM) await copyChunked(src, dst, st, onBytes);
    else await fsp.copyFile(src, dst);
  };
  try {
    await run();
  } catch (err) {
    // git 的对象文件是只读的，`copyFile` 会把只读属性一起带过来；再盖一次就 EPERM。
    if (!HELD.has(codeOf(err)) || !fs.existsSync(dst)) throw err;
    await fsp.chmod(dst, 0o666);
    await run();
  }
  if (st.size < CHUNKED_FROM) onBytes?.(st.size);
  // 刚被写过的盖一个很早的时间，停机那一遍必定重新复制它。
  await fsp.utimes(dst, st.atimeMs / 1000, fresh ? STALE_SECONDS : st.mtimeMs / 1000);
}

/**
 * 这个链接该按哪种重建（只有 Windows 分种类）。
 *
 * 能用目录链接（junction）就用它：不要管理员或开发者模式。但它只能指向目录、只能写绝对路径，指向文件的和
 * 写相对路径的只好照原样建符号链接；没有权限就报错，那个目录会留在原处，不会搬过去一个打不开的链接。
 */
async function linkType(src: string, target: string): Promise<"file" | "dir" | "junction"> {
  const st = await fsp.stat(src).catch(() => null);
  if (st?.isFile()) return "file";
  return path.isAbsolute(target) ? "junction" : "dir";
}

/** 目录里的链接照原样重建（目标字符串不改）：指向状态目录里面的那些，切换后经目录链接仍然走得通。 */
async function copyLink(src: string, dst: string): Promise<void> {
  const target = await fsp.readlink(src);
  const now = await fsp.readlink(dst).catch(() => null);
  if (now === target) return;
  await removeTree(dst);
  await fsp.symlink(target, dst, await linkType(src, target));
}

/**
 * 让 `dst` 变得和 `src` 一模一样：新的复制、变了的重复制、没了的删掉、一样的跳过。
 * 可以反复跑，第二遍只补差量。
 */
export async function syncTree(src: string, dst: string, hooks: SyncHooks = {}): Promise<void> {
  const forgive = (err: unknown): void => {
    if (!hooks.lenient || FATAL.has(codeOf(err))) throw err;
  };

  const syncFile = async (from: string, to: string, known: fs.Dirent | undefined): Promise<void> => {
    try {
      const st = await fsp.lstat(from);
      if (known && !known.isFile()) await removeTree(to);
      const old = known?.isFile() ? await fsp.lstat(to).catch(() => null) : null;
      if (old && sameFile(st, old, slack)) hooks.onBytes?.(st.size);
      else await copyFile(from, to, st, hooks);
    } catch (err) {
      forgive(err);
    }
    hooks.onFile?.();
  };

  const syncDir = async (from: string, to: string): Promise<void> => {
    const [entries, existing] = await Promise.all([entriesOf(from), entriesOf(to)]);
    await fsp.mkdir(to, { recursive: true });
    const have = new Map(existing.map((ent) => [ent.name, ent]));
    const want = new Set(entries.map((ent) => ent.name));
    for (const ent of existing) if (!want.has(ent.name)) await removeTree(path.join(to, ent.name));

    const files = entries.filter((ent) => ent.isFile());
    await eachLimit(files, (ent) => syncFile(path.join(from, ent.name), path.join(to, ent.name), have.get(ent.name)));
    for (const ent of entries) {
      const a = path.join(from, ent.name);
      const b = path.join(to, ent.name);
      try {
        if (ent.isSymbolicLink()) await copyLink(a, b);
        else if (ent.isDirectory()) {
          const old = have.get(ent.name);
          if (old && !old.isDirectory()) await removeTree(b);
          await syncDir(a, b);
        }
      } catch (err) {
        forgive(err);
      }
    }
  };

  await fsp.mkdir(dst, { recursive: true });
  const slack = await timeSlack(dst);
  await syncDir(src, dst);
}

// ---------------------------------------------------------------- 删除

/** 删一个文件或链接；只读的先放开再删。 */
async function unlinkOne(file: string): Promise<void> {
  try {
    await fsp.unlink(file);
  } catch (err) {
    if (codeOf(err) === "ENOENT") return;
    if (!HELD.has(codeOf(err))) throw err;
    await fsp.chmod(file, 0o666).catch(() => undefined);
    // 刚被结束的进程（取消复制时的子进程）放开句柄要一小会儿。
    await retryHeld(() => fsp.unlink(file), 3_000);
  }
}

/** 整棵删掉。**遇到链接只拆链接，绝不进去** —— 链接的另一头可能就是搬过去的那份真数据。 */
export async function removeTree(target: string, hooks: Pick<SyncHooks, "onBytes" | "onFile"> = {}): Promise<void> {
  const st = await fsp.lstat(target).catch((err: unknown) => {
    if (codeOf(err) === "ENOENT") return null;
    throw err;
  });
  if (!st) return;
  if (!st.isDirectory()) {
    await unlinkOne(target);
    hooks.onBytes?.(st.isFile() ? st.size : 0);
    hooks.onFile?.();
    return;
  }
  const entries = await entriesOf(target);
  const dirs = entries.filter((ent) => ent.isDirectory());
  const rest = entries.filter((ent) => !ent.isDirectory());
  await eachLimit(rest, (ent) => removeTree(path.join(target, ent.name), hooks));
  for (const ent of dirs) await removeTree(path.join(target, ent.name), hooks);
  // 杀软 / 索引器可能刚扫过里面的文件，Windows 上 rmdir 会短暂报 ENOTEMPTY。
  await retryHeld(() => fsp.rmdir(target), 2_000);
}

// ---------------------------------------------------------------- 改名与链接

/** 被占用就等一会儿再试，直到 `forMs` 用完；别的错误当场抛。 */
export async function retryHeld(run: () => Promise<void>, forMs: number): Promise<void> {
  const until = Date.now() + forMs;
  for (let wait = 50; ; wait = Math.min(wait * 2, 1_000)) {
    try {
      await run();
      return;
    } catch (err) {
      if (!HELD.has(codeOf(err)) || Date.now() + wait > until) throw err;
      await sleep(wait);
    }
  }
}

/** 改名；被占用就等。源已经不在、目标已经在，视为上一次做完了。 */
export async function renameHeld(from: string, to: string, forMs: number): Promise<void> {
  await retryHeld(async () => {
    if (!fs.existsSync(from) && fs.existsSync(to)) return;
    await fsp.rename(from, to);
  }, forMs);
}

export type Placement = { kind: "none" } | { kind: "dir" } | { kind: "link"; to: string; alive: boolean };

/** 这个位置上现在是什么：没有 / 真目录 / 指向别处的链接（以及那一头还在不在）。 */
export function placementOf(target: string): Placement {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(target);
  } catch (err) {
    if (codeOf(err) === "ENOENT") return { kind: "none" };
    throw err;
  }
  if (!st.isSymbolicLink()) return { kind: "dir" };
  const to = path.resolve(path.dirname(target), fs.readlinkSync(target).replace(/^\\\\\?\\/, ""));
  return { kind: "link", to, alive: fs.existsSync(target) };
}

/** 在 `link` 放一个指向 `target` 的目录链接。Windows 用 junction：不要管理员权限，也能跨盘。 */
export function linkDir(target: string, link: string): void {
  fs.symlinkSync(path.resolve(target), link, "junction");
}

/** 同一个位置吗（Windows 不分大小写）。 */
export function samePath(a: string, b: string): boolean {
  const norm = (p: string): string => {
    const abs = path.resolve(p);
    return process.platform === "win32" ? abs.toLowerCase() : abs;
  };
  return norm(a) === norm(b);
}

/** `child` 在 `parent` 里面（或者就是它）吗。 */
export function isInside(child: string, parent: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
}
