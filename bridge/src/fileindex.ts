import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

/**
 * 全盘文件索引（#未编号 · D321）。
 *
 * 为什么是这儿的一套而不是抄 Everything：Everything 快是因为拿管理员权限 `FSCTL_ENUM_USN_DATA`
 * 直读 NTFS 的 MFT。那套在非 Windows、没有管理员权限的机器上直接不存在，所以这里退一步 ——
 * 首次全盘遍历一次（30–90 s，后台、可暂停），之后 `fs.watch` 增量，模糊查询 ~100 ms（100 万行实测）。
 *
 * 三条硬约束（都是实测出来的，改之前先读 `.scratch/filesearch/bench.mjs` 的数字）：
 * 1. **不上 FTS5 / trigram**：库翻倍。前缀走 `nlow` 区间、名字子串走 `nlow` 覆盖扫描，2M 行 ~0.3 s；
 *    每条 SQL 的计划都钉死了，见 `query()` 上的注释（D324）。
 * 2. **SQLite 只开一个连接、同步 API**：`node:sqlite` 没有异步版本，靠「500 行一个事务 + 让出事件循环」
 *    把单次阻塞压在 1–3 ms，不让一份索引拖慢正在跑的会话。
 * 3. **`node:sqlite` 用动态 import**：Node 22.5–22.12 需要 `--experimental-sqlite`，静态 import 会让
 *    那些机器上的 bridge 直接起不来。拿不到就把 `state` 留在 `error`，面板显示原因，其余功能照常。
 */

type SqliteDB = import("node:sqlite").DatabaseSync;
type SqliteStatement = import("node:sqlite").StatementSync;

export type IndexState = "off" | "scanning" | "paused" | "ready" | "error";

export interface VolumeInfo {
  id: string;
  count: number;
  enabled: boolean;
}

export interface IndexStatus {
  state: IndexState;
  /** 库里的行数。 */
  indexed: number;
  /** 本轮扫描已经访问过的条目（进度用，扫完等于 indexed 附近）。 */
  scanned: number;
  /** 正在读的目录，扫描时给面板当「进度条」的说明。 */
  currentPath: string;
  volumes: VolumeInfo[];
  dbBytes: number;
  lastScanAt: number;
  message: string;
  /** 目录 mtime 的后台补数进度（#777）；没在补时是 null。 */
  dirBackfill: { done: number; total: number } | null;
}

export interface FileRow {
  path: string;
  name: string;
  dir: string;
  size: number;
  mtime: number;
  isDir: boolean;
  vol: string;
}

/** 查询那几段 SELECT 出来的原始行（`cols` 里的六列；`toResult()` 才折成 `FileRow`）。 */
interface RawRow {
  path: string;
  nlow: string;
  size: number;
  mtime: number;
  is_dir: number;
  vol: string;
}

export type SortKey = "name" | "size" | "mtime";
export type SortDir = "asc" | "desc";

/**
 * 排序常态化：脏值回落 —— 列回落 `name`，方向按列给默认（名称升序，大小 / 修改时间降序：
 * 点「大小」的人不是要看最小文件）。桥的入口与 SQL 只认这一份判断，别在别处再写一遍。
 */
export function normalizeSort(sort: unknown, dir: unknown): { col: SortKey; dir: SortDir } {
  let col: SortKey = "name";
  if (sort === "size" || sort === "mtime") col = sort;
  if (dir === "asc" || dir === "desc") return { col, dir };
  return { col, dir: col === "name" ? "asc" : "desc" };
}

export interface QueryOptions {
  volumes?: string[];
  sort?: SortKey;
  dir?: SortDir;
  offset?: number;
  limit?: number;
}

export interface QueryResult {
  rows: FileRow[];
  ms: number;
  /** 还有更多（`offset + rows.length` 之后）。 */
  truncated: boolean;
}

/** 不进入的目录：都是「几万个文件但用户从不按名字找」的。`WinSxS` 单个就有 20 万条硬链接。 */
const SKIP = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "__pycache__",
  ".venv",
  "venv",
  "target",
  "$Recycle.Bin",
  "System Volume Information",
  "WinSxS",
  "Windows.old",
]);

const BATCH = 500;
const LIMIT_DEFAULT = 200;
const LIMIT_MAX = 1000;
// 每段 SQL 都取 `limit + offset + 1` 行再合并（见 query()），offset 没有上限的话，
// 一个 `offset: 1e9` 就把 2M 行全 `.all()` 进内存、同步阻塞桥（D324）。翻页本身没有 UI，
// 5000 够任何人用它取一页。
const OFFSET_MAX = 5000;
/** 补目录时间一批 stat 多少行。再大就一次性占住事件循环太久，查询要等。 */
const BACKFILL_BATCH = 200;
/** 老库「目录 mtime 还是 0」的补数做完了没（#777）；有这一行就不再补。 */
const DIR_MTIME_META = "dir_mtime_v1";

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * D395: boot 时要不要自己去扫一遍全盘。只有在「用户自己的状态目录」默认扫：测试、探针、第二实例都用
 * `PI_WEB_STATE` 指到别处，它们不搜文件，却每份都扫一次整盘（实测 313 份 1.2 GB 索引）。
 * `PI_WEB_FILEINDEX=1` / `0` 是无条件的两头；没设就看状态目录是不是默认那个。
 */
export function autoScanOnBoot(stateIsDefault: boolean, env: NodeJS.ProcessEnv = process.env): boolean {
  const flag = (env.PI_WEB_FILEINDEX ?? "").trim();
  if (flag === "1") return true;
  if (flag === "0") return false;
  return stateIsDefault;
}

/** `LIKE` 的通配符转义（`%` `_` 与转义符本身）。 */
export function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** 根目录 → 卷标识：Windows 是 `C:`，其余平台统一 `/`。 */
export function volumeOf(root: string): string {
  return process.platform === "win32" && /^[A-Za-z]:/.test(root) ? root.slice(0, 2).toUpperCase() : "/";
}

/** 本机可扫的根：Windows 枚举 A–Z 里能读的盘，其余平台只 `/`。测试用 `PI_WEB_FILEINDEX_ROOTS` 顶掉。 */
export function defaultRoots(): string[] {
  const configured = (process.env.PI_WEB_FILEINDEX_ROOTS ?? "").trim();
  if (configured)
    return configured
      .split(path.delimiter)
      .map((p) => p.trim())
      .filter(Boolean);
  if (process.platform !== "win32") return ["/"];
  const roots: string[] = [];
  for (let c = 65; c <= 90; c++) {
    const root = `${String.fromCharCode(c)}:\\`;
    try {
      if (fs.statSync(root).isDirectory()) roots.push(root);
    } catch {
      // 没插的盘、没权限的盘：跳过。
    }
  }
  return roots;
}

function basenameOf(abs: string): string {
  const i = Math.max(abs.lastIndexOf("/"), abs.lastIndexOf("\\"));
  return i >= 0 ? abs.slice(i + 1) : abs;
}

/**
 * 码位序比较（= UTF-8 字节序 = SQLite 的 `ORDER BY nlow` 那把尺子）。
 * JS 的 `a < b` 比的是 UTF-16 码元：碰到补充平面字符（emoji）会把它排到 U+E000–U+FFFF
 * 那些汉字之后面，而库里排的是前面。两边尺子不一致时，每段 SQL 取 `limit + offset + 1` 行
 * 截掉的那行，就跟这里认为该进第一页的不是同一行 —— 结果页会漏行。
 */
function compareCodePoints(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const ca = a.codePointAt(i) ?? 0;
    const cb = b.codePointAt(j) ?? 0;
    if (ca !== cb) return ca < cb ? -1 : 1;
    i += ca > 0xffff ? 2 : 1;
    j += cb > 0xffff ? 2 : 1;
  }
  if (i < a.length) return 1;
  if (j < b.length) return -1;
  return 0;
}

function dirOf(abs: string): string {
  const i = Math.max(abs.lastIndexOf("/"), abs.lastIndexOf("\\"));
  return i > 0 ? abs.slice(0, i) : abs;
}

export class FileIndex {
  private db: SqliteDB | null = null;
  private dbFile: string;
  private roots: string[];
  private enabled: Set<string> | null = null;
  private gen = 0;
  private scanGen = 0;
  private stateValue: IndexState = "off";
  private indexed = 0;
  private scanned = 0;
  private currentPath = "";
  private message = "";
  private paused = false;
  private cancelled = false;
  private scanning: Promise<void> | null = null;
  private watchers: fs.FSWatcher[] = [];
  private watchTimers = new Map<string, NodeJS.Timeout>();
  private listeners = new Set<(status: IndexStatus) => void>();
  private lastScanAt = 0;
  /** 分卷计数：只在扫描收尾 / 开库时查一次，`status()` 不再扫表（100 万行的 GROUP BY 是 100 ms 量级）。 */
  private volCounts = new Map<string, number>();
  private upsert: SqliteStatement | null = null;
  private remove: SqliteStatement | null = null;
  /** 目录 mtime 的后台补数进度（#777），null = 没在补 / 早就补过了。 */
  private dirBackfill: { done: number; total: number } | null = null;
  private readonly log: (line: string) => void;

  constructor(opts: { dbFile: string; roots?: string[]; log?: (line: string) => void }) {
    this.dbFile = opts.dbFile;
    this.roots = opts.roots ?? defaultRoots();
    this.log = opts.log ?? (() => {});
  }

  // ---------------------------------------------------------------- lifecycle

  async open(): Promise<void> {
    if (process.env.PI_WEB_FILEINDEX === "0") {
      this.stateValue = "off";
      this.message = "索引已关闭（PI_WEB_FILEINDEX=0）";
      return;
    }
    try {
      const { DatabaseSync } = await import("node:sqlite");
      fs.mkdirSync(path.dirname(this.dbFile), { recursive: true });
      const db = new DatabaseSync(this.dbFile);
      db.exec("PRAGMA journal_mode=WAL");
      db.exec("PRAGMA synchronous=NORMAL");
      db.exec("PRAGMA cache_size=-64000");
      db.exec(`
        CREATE TABLE IF NOT EXISTS files(
          path TEXT PRIMARY KEY,
          nlow TEXT NOT NULL,
          size INTEGER NOT NULL DEFAULT 0,
          mtime INTEGER NOT NULL DEFAULT 0,
          is_dir INTEGER NOT NULL DEFAULT 0,
          vol TEXT NOT NULL,
          gen INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_files_nlow ON files(nlow);
        CREATE INDEX IF NOT EXISTS idx_files_vol ON files(vol);
        CREATE INDEX IF NOT EXISTS idx_files_gen ON files(gen);
        CREATE INDEX IF NOT EXISTS idx_files_mtime ON files(mtime);
        CREATE INDEX IF NOT EXISTS idx_files_size ON files(size);
        CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT NOT NULL);
      `);
      this.upsert = db.prepare(
        `INSERT INTO files(path,nlow,size,mtime,is_dir,vol,gen) VALUES(?,?,?,?,?,?,?)
         ON CONFLICT(path) DO UPDATE SET nlow=excluded.nlow, size=excluded.size, mtime=excluded.mtime,
           is_dir=excluded.is_dir, vol=excluded.vol, gen=excluded.gen`,
      );
      this.remove = db.prepare("DELETE FROM files WHERE path = ?");
      this.db = db;
      this.gen = Number(db.prepare("SELECT COALESCE(MAX(gen), 0) g FROM files").get()?.g ?? 0);
      this.indexed = Number(db.prepare("SELECT COUNT(*) c FROM files").get()?.c ?? 0);
      const stored = db.prepare("SELECT v FROM meta WHERE k = 'volumes'").get()?.v;
      if (typeof stored === "string" && stored) {
        try {
          const ids: unknown = JSON.parse(stored);
          if (Array.isArray(ids)) this.enabled = new Set(ids.filter((v): v is string => typeof v === "string"));
        } catch {
          // 存坏了就当没设置过：全部卷都扫。
        }
      }
      const last = db.prepare("SELECT v FROM meta WHERE k = 'lastScanAt'").get()?.v;
      if (typeof last === "string") this.lastScanAt = Number(last) || 0;
      // 上次扫描没走完（库里只有前半截）：告诉调用方需要重扫，别把半套索引当就绪。
      const interrupted = db.prepare("SELECT v FROM meta WHERE k = 'scanStartedAt'").get()?.v;
      this.refreshCounts();
      this.stateValue = this.indexed > 0 && !interrupted ? "ready" : "off";
      if (interrupted) this.message = "上次扫描没扫完，重新扫一遍";
    } catch (ex) {
      this.stateValue = "error";
      this.message = `索引不可用：${ex instanceof Error ? ex.message : String(ex)}`;
      return;
    }
    this.watchAll();
    // 老库（#777 之前）的目录只记了 mtime = 0：开库后在后台补真值，不挡查询、不挡就绪。
    void this.backfillDirTimes();
  }

  close(): void {
    this.cancelled = true;
    for (const timer of this.watchTimers.values()) clearTimeout(timer);
    this.watchTimers.clear();
    for (const w of this.watchers) {
      try {
        w.close();
      } catch {
        // 已经关掉的 watcher 再关一次会抛，忽略。
      }
    }
    this.watchers = [];
    try {
      this.db?.close();
    } catch {
      // 同上：退出路径上不该因为一句 close 失败而卡住进程。
    }
    this.db = null;
    this.listeners.clear();
  }

  onChange(fn: (status: IndexStatus) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private publish(): void {
    const status = this.status();
    for (const fn of this.listeners) {
      try {
        fn(status);
      } catch {
        // 监听者（一次 ws 广播）出错不该把扫描带停。
      }
    }
  }

  // ---------------------------------------------------------------- status

  status(): IndexStatus {
    const volumes: VolumeInfo[] = this.roots.map((root) => {
      const id = volumeOf(root);
      return { id, count: this.volCounts.get(id) ?? 0, enabled: this.isEnabled(id) };
    });
    let dbBytes = 0;
    try {
      dbBytes = fs.statSync(this.dbFile).size;
    } catch {
      dbBytes = 0;
    }
    return {
      state: this.stateValue,
      indexed: this.indexed,
      scanned: this.scanned,
      currentPath: this.currentPath,
      volumes,
      dbBytes,
      lastScanAt: this.lastScanAt,
      message: this.message,
      dirBackfill: this.dirBackfill ? { ...this.dirBackfill } : null,
    };
  }

  // ---------------------------------------------------------------- scan

  /**
   * 开一轮扫描。已经在扫就什么都不做（面板按钮可以安心连点）。
   * 重建也走这里，不清表：边扫边覆盖，扫完按 gen 删掉本轮没见到的行。重建期间照样能搜；
   * 先 `DELETE FROM files` 在 2M 行上同步卡了 17 s，还让面板空了一个小时（D324）。
   */
  start(): void {
    if (!this.db || this.stateValue === "error" || this.scanning) return;
    this.cancelled = false;
    this.paused = false;
    this.scanning = this.runScan()
      .catch((ex: any) => {
        this.stateValue = "error";
        this.message = `扫描失败：${String(ex?.message ?? ex)}`;
      })
      .finally(() => {
        this.scanning = null;
        this.currentPath = "";
        this.publish();
      });
  }

  pause(): void {
    if (this.stateValue !== "scanning") return;
    this.paused = true;
    this.stateValue = "paused";
    this.publish();
  }

  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    if (this.scanning) this.stateValue = "scanning";
    this.publish();
  }

  private async runScan(): Promise<void> {
    const db = this.db;
    if (!db) return;
    // gen 每轮 +1：本轮见过的高过它，扫完把旧 gen 的行删掉 —— 关机期间被删的文件就是这样消失的。
    this.scanGen = ++this.gen;
    this.scanned = 0;
    this.stateValue = "scanning";
    // 扫到一半进程被杀（bridge 重启、关窗口）时库里只落了一半的行，而 lastScanAt 不会写。
    // 留个 scanStartedAt：下次 open() 看见它就知道「该重扫」，否则半套索引会被当成已经就绪。
    db.prepare("INSERT INTO meta(k, v) VALUES('scanStartedAt', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(
      String(Date.now()),
    );
    this.publish();

    const started = performance.now();
    const stack = [...this.roots];
    let batch: Array<[string, string, number, number, number, string, number]> = [];
    let sincePublish = 0;
    // 有没有目录的 lstat 失败（EPERM / EBUSY）：有的话它那行的 mtime 还是 0，这一轮要重扫才有的真值。
    let dirStatFailed = false;

    const flush = (): void => {
      if (!batch.length || !this.upsert) return;
      db.exec("BEGIN");
      try {
        for (const row of batch) this.upsert.run(...row);
        db.exec("COMMIT");
      } catch (ex) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // 事务已经不在：忽略。
        }
        throw ex;
      }
      batch = [];
    };

    try {
      while (stack.length) {
        if (this.cancelled) return;
        if (this.paused) {
          flush();
          await sleep(200);
          continue;
        }
        const dir = stack.pop() ?? "";
        if (!dir) continue;
        let dh: fs.Dir;
        try {
          dh = await fsp.opendir(dir);
        } catch {
          continue;
        }
        this.currentPath = dir;
        try {
          for await (const ent of dh) {
            if (this.paused || this.cancelled) break;
            const abs = path.join(dir, ent.name);
            if (ent.isDirectory() && SKIP.has(ent.name)) continue;
            // 目录的**体积**没人看，仍然记 0（列表里画「—」）；但**修改时间**要真值 ——
            // 表头按大小 / 时间排是文件和目录混排的，时间全为 0 的那堆目录会整块沉到最底（#777）。
            // 目录只占几十分之一，多出来的这一次 lstat 换的是「时间列排得动」。
            let size = 0;
            let mtime = 0;
            // lstat 失败（Windows 的受保护目录、杀软正占着）不能让这棵子树整个消失：
            // 按 readdir 的 Dirent 先决定它是不是目录、要不要继续往下走，时间留 0 等下次重扫。
            let isDir = ent.isDirectory();
            try {
              const st = await fsp.lstat(abs);
              isDir = st.isDirectory();
              size = isDir ? 0 : st.size;
              mtime = st.mtimeMs;
            } catch {
              if (!isDir) continue;
              dirStatFailed = true;
            }
            if (isDir) stack.push(abs);
            batch.push([
              abs,
              ent.name.toLowerCase(),
              size,
              Math.round(mtime),
              isDir ? 1 : 0,
              volumeOf(dir),
              this.scanGen,
            ]);
            this.scanned += 1;
            if (batch.length >= BATCH) {
              flush();
              await tick();
              sincePublish += BATCH;
              if (sincePublish >= 5000) {
                sincePublish = 0;
                // 扫描期用已扫条数近似「库里有几条」——再跑一次 COUNT(*) 只是把扫描拖慢一倍。
                this.indexed = this.scanned;
                this.publish();
              }
            }
          }
        } finally {
          await dh.close().catch(() => undefined);
        }
      }
      flush();
      // 本轮没再见的行：删。再顺手把库里现有行数采一次，state 转 ready 之前一定是真值。
      // `gen < ?` 而不是 `!=`：区间能走 idx_files_gen，`!=` 在 2M 行上是一次全表扫（同步）。
      db.prepare("DELETE FROM files WHERE gen < ?").run(this.scanGen);
      db.prepare("DELETE FROM meta WHERE k = 'scanStartedAt'").run();
      db.prepare("INSERT INTO meta(k, v) VALUES('lastScanAt', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(
        String(Date.now()),
      );
      // 这一轮已经把每个目录都 lstat 过一遍了：标一句「目录时间是真值」，老库的补数就不必再跑。
      // 有目录 lstat 失败时不能标：那些行的 mtime 还停在 0，标上去 backfillDirTimes() 以后每次都直接 return，
      // 它们就永远缺时间（跟补数里「EPERM/EBUSY 不写完成标记」同一口径）。没标就一次重扫才修好。
      if (!dirStatFailed) {
        db.prepare("INSERT INTO meta(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(
          DIR_MTIME_META,
          String(Date.now()),
        );
      }
      this.lastScanAt = Date.now();
      this.refreshCounts();
      this.stateValue = "ready";
      this.message = "";
      this.reportScan(started);
      // 开库那次补数碰上扫描会当场收手（backfillDirTimes 的第一条 guard），这里扫完再叫一次：
      // 这一轮没写完成标记（目录 lstat 失败）的话，缺时间的那几行就不会拖到下次重启才补。
      void this.backfillDirTimes();
    } catch (ex) {
      flush();
      throw ex;
    }
  }

  // ---------------------------------------------------------------- dir mtime 补数

  /**
   * #777：老库对目录只记了 mtime = 0（当年的扫描跳过目录 lstat）。开着库的时候在后台把
   * `is_dir = 1 AND mtime = 0` 的行逐批 lstat 补成真值，一批 200 行就让出事件循环，
   * 查询全程照旧。补完写 meta 标记，下次不再跑；干扰到扫描 / 被关库就停下，下次开库再试。
   */
  private async backfillDirTimes(): Promise<void> {
    const db = this.db;
    if (!db || this.cancelled) return;
    if (this.dirBackfill) return;
    try {
      if (db.prepare("SELECT v FROM meta WHERE k = ?").get(DIR_MTIME_META)) return;
    } catch {
      return;
    }
    // 扫描自己会给每个目录写真值（扫完也会补标记）：扫描期间不抢事件循环。
    if (this.stateValue === "scanning" || this.stateValue === "paused") return;
    let total = 0;
    try {
      total = Number(db.prepare("SELECT COUNT(*) c FROM files WHERE is_dir = 1 AND mtime = 0").get()?.c ?? 0);
    } catch {
      return;
    }
    this.dirBackfill = { done: 0, total };
    this.publish();
    let floor = "";
    // 锁住开库那一刻的 gen：补数期间用户点了重建索引的话，this.gen 已经被抬到本轮 scanGen，
    // 再拿它写进去，这批目录就落到了新代数上、扫描收尾的 `DELETE ... WHERE gen < scanGen` 删不掉，
    // 已删除的目录会赖在库里。用旧代数写，宁被清掉（扫描自己会给目录写真值）。
    const gen = this.gen;
    // 有 lstat 报的是「读不成」而不是「不在了」（EPERM / EBUSY 之类）：那几行的 mtime 还停在 0，
    // 不能把完成标记写上 —— 写了下一次开库就不再重试，它们永远缺时间。
    let retry = false;
    try {
      for (;;) {
        // 只在本库「就绪」时补：扫描 / 暂停期间不抢事件循环（扫描自己会给目录写真值）。
        if (this.cancelled || !this.db || this.stateValue !== "ready") return;
        const rows = db
          .prepare("SELECT path FROM files WHERE is_dir = 1 AND mtime = 0 AND path > ? ORDER BY path LIMIT ?")
          .all(floor, BACKFILL_BATCH) as Array<{ path: string }>;
        if (!rows.length) break;
        floor = rows[rows.length - 1]?.path ?? floor;
        // 批内各目录互不相干，一次并发 stat（串行的话每批墙钟时间 = 200 次 lstat 之和）。
        // 报错原样留着：ENOENT / ENOTDIR = 已经没了，跳过就行（下一次扫描按 gen 清）；
        // 其它错误（EPERM / EBUSY）是临时的，记一笔、这一轮不写完成标记。
        const stats = await Promise.all(
          rows.map((row) => fsp.lstat(row.path).catch((err: NodeJS.ErrnoException) => err)),
        );
        // 算完再确认代数：扫描在补数期间开始了（`this.gen` 被抬到本轮 scanGen），它会自己给目录写真值，
        // 这批再写就是拿旧代数覆盖扫描刚写的新行，扫描收尾的 gen 清理会把那行删掉、
        // 目录从而从结果里消失到下一次全量扫描。就此收手。
        if (this.gen !== gen || this.cancelled) return;
        // 一批写进一个事务里：upsert 每行都是一次自动提交（一次 fsync），老库上几万个目录就是几万个事务，
        // 补数被拖成很久、还一直跟查询抢同一个主线程。扫描循环也是这么包的（runScan 的 flush）。
        db.exec("BEGIN");
        try {
          for (let i = 0; i < rows.length; i += 1) {
            const got = stats[i];
            const abs = rows[i]?.path ?? "";
            if (!abs || !got) continue;
            if (got instanceof Error) {
              const code = (got as NodeJS.ErrnoException).code;
              if (code === "ENOENT" || code === "ENOTDIR") {
                // 目录已经没了：留着它就会以「时间空白、永远排在末尾」的样子在搜索里呆到下次全量扫描；
                // 也不该因为一行不存在而置 retry（下次开库再试也只会再报一次 ENOENT）。
                try {
                  this.remove?.run(abs);
                } catch {
                  // 已经不在库里：无事可做。
                }
                continue;
              }
              retry = true;
              continue;
            }
            // 库停期间目录可能被换成了普通文件：按 lstat 的真实类型写回去，不然它会被当成文件夹
            // 显示、走「打开目录」，且要等下一次全量扫描才纠正。体积也按真类型给（目录仍是 0）。
            const isDir = got.isDirectory();
            this.upsert?.run(
              abs,
              basenameOf(abs).toLowerCase(),
              isDir ? 0 : got.size,
              Math.round(got.mtimeMs),
              isDir ? 1 : 0,
              volumeOf(abs),
              gen,
            );
            if (this.dirBackfill) this.dirBackfill = { done: this.dirBackfill.done + 1, total: this.dirBackfill.total };
          }
        } catch (ex) {
          try {
            db.exec("ROLLBACK");
          } catch {
            // 事务已经不在：忽略。
          }
          throw ex;
        }
        db.exec("COMMIT");
        this.publish();
        await tick();
      }
      if (retry) return;
      db.prepare("INSERT INTO meta(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(
        DIR_MTIME_META,
        String(Date.now()),
      );
    } catch {
      // 补不上不算故障：标记没写，下一次开库再试。
    } finally {
      this.dirBackfill = null;
      this.publish();
    }
  }

  // ---------------------------------------------------------------- volumes

  private isEnabled(id: string): boolean {
    // null = 从没设过（全开）；空集合 = 用户把卷全勾掉了（全关）—— 两种状态不能混成一个。
    if (!this.enabled) return true;
    return this.enabled.has(id);
  }

  private activeRoots(): string[] {
    return this.roots.filter((root) => this.isEnabled(volumeOf(root)));
  }

  setVolumes(ids: string[]): void {
    const known = new Set(this.roots.map((root) => volumeOf(root)));
    this.enabled = new Set(ids.filter((id) => known.has(id)));
    const db = this.db;
    if (db) {
      try {
        db.prepare("INSERT INTO meta(k, v) VALUES('volumes', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(
          JSON.stringify([...this.enabled]),
        );
      } catch {
        // 落盘失败只是下次启动要重设一次，不该让这次勾选失败。
      }
    }
    this.watchAll();
    this.publish();
  }

  // ---------------------------------------------------------------- watch

  private watchAll(): void {
    for (const w of this.watchers) {
      try {
        w.close();
      } catch {
        // 见 close()。
      }
    }
    this.watchers = [];
    for (const root of this.activeRoots()) {
      try {
        const w = fs.watch(root, { recursive: true }, (_ev, filename) => {
          if (!filename) return;
          const abs = path.join(root, filename.toString());
          this.noteChange(abs);
        });
        w.on("error", () => {
          // 根被拔掉 / 没权限：这一卷退回「只能靠下次重扫」。
        });
        this.watchers.push(w);
      } catch {
        // `recursive` 在某些平台上不支持：没有它也能搜，只是不实时。
      }
    }
  }

  private noteChange(abs: string): void {
    const existing = this.watchTimers.get(abs);
    if (existing) clearTimeout(existing);
    this.watchTimers.set(
      abs,
      setTimeout(() => {
        this.watchTimers.delete(abs);
        void this.syncPath(abs);
        this.refreshParent(abs);
      }, 800),
    );
  }

  /**
   * 子项增删会改父目录的 mtime，而 watch 只报子项本身（#777 之前目录的时间全是 0，所以看不出来）。
   * 只刷已经在库里的那一行：不往库里塞根本没建过索引的上级目录。
   */
  private refreshParent(abs: string): void {
    if (!this.upsert || !this.db) return;
    const parent = dirOf(abs);
    if (!parent || parent === abs) return;
    let known = false;
    try {
      known = Boolean(this.db.prepare("SELECT 1 FROM files WHERE path = ?").get(parent));
    } catch {
      return;
    }
    if (known) void this.syncPath(parent);
  }

  /** 把总数与分卷计数从库里采一次（扫完、开库、删库后各一次，不进热路径）。 */
  private refreshCounts(): void {
    const db = this.db;
    if (!db) return;
    const counts = new Map<string, number>();
    try {
      for (const row of db.prepare("SELECT vol, COUNT(*) c FROM files GROUP BY vol").all()) {
        counts.set(String(row.vol), Number(row.c));
      }
      this.indexed = Number(db.prepare("SELECT COUNT(*) c FROM files").get()?.c ?? 0);
    } catch {
      return;
    }
    this.volCounts = counts;
  }

  /** 扫描收尾的一行日志（bridge 的 log 在 index.ts，这里只回状态；耗时给状态对象外的日志用）。 */
  private reportScan(started: number): void {
    const seconds = (performance.now() - started) / 1000;
    for (const fn of this.listeners) {
      try {
        fn(this.status());
      } catch {
        // 同 publish()：监听者出错不该影响扫描收尾。
      }
    }
    if (process.env.PI_WEB_FILEINDEX_VERBOSE === "1") {
      this.log(`fileindex: scanned ${this.indexed} entries in ${seconds.toFixed(1)}s`);
    }
  }

  /** 一次 watch 事件的落地：还在就 upsert，没了就删（整棵子树被删时只删这一个，靠下次重扫收尾）。 */
  private async syncPath(abs: string): Promise<void> {
    if (!this.upsert || !this.remove) return;
    const name = basenameOf(abs);
    if (SKIP.has(name)) return;
    if (this.stateValue === "scanning" || this.stateValue === "paused") return;
    try {
      const st = await fsp.lstat(abs);
      const isDir = st.isDirectory();
      // 目录的体积一律记 0（跟全盘扫描同一口径）：库里混着两种值的话，「按大小排」会把某个目录
      // 排到文件中间，而面板上那一格显示的是「—」。
      this.upsert.run(
        abs,
        name.toLowerCase(),
        isDir ? 0 : st.size,
        Math.round(st.mtimeMs),
        isDir ? 1 : 0,
        volumeOf(abs),
        this.gen,
      );
    } catch {
      try {
        this.remove.run(abs);
      } catch {
        // 已经不在库里：无事可做。
      }
    }
    this.publish();
  }

  // ---------------------------------------------------------------- query
  //
  // 每条 SQL 的执行计划都是被钉死的（`explain()` 给测试看，bridge/tests/fileindex.mjs 断言）：
  // 2.06M 行的真库上，计划一走歪就是单次 20 s 的同步阻塞，整个 bridge 跟着停（D324）。
  // - 卷过滤写成 `+vol IN (...)`：一元 `+` 让它不能用 idx_files_vol。否则 SQLite 会挑 vol 索引
  //   拿出几乎整张表再临时排序 —— 三个卷就是全部行。
  // - 前缀用 `nlow >= ? AND nlow < ?` 的区间，不用 `LIKE 'x%'`：默认的 LIKE 不分大小写，
  //   BINARY 的 idx_files_nlow 用不上。
  // - 名字子串先在 idx_files_nlow 上做覆盖扫描（只读索引，不回表）拿 rowid，再回表取那几行；
  //   顺着索引逐行回表找子串，碰上不存在的词要读完整张表的随机页。
  // - 路径子串只在搜索词带 `\` 或 `/` 时跑（和 Everything 一样），它必须顺序读完整张表（~1 s）。

  query(rawq: string, opts: QueryOptions = {}): QueryResult {
    const started = performance.now();
    const db = this.db;
    if (!db) return { rows: [], ms: 0, truncated: false };
    const plan = this.plan(rawq, opts);
    if (!plan) return this.toResult([], false, started);
    const seen = new Set<string>();
    const out: RawRow[] = [];
    // 每段都查完、不提前 break：前缀段一旦凑满 need 行就收工的话，参与排序的只剩前缀命中的那个
    // 子集，「按大小 / 时间该进第一页的子串命中」根本不会出现 —— 全局有序就不成立了。
    for (const stage of plan.stages) {
      // node:sqlite 的 `.all()` 只给 Record<string, SQLOutputValue>：在入库处转一道，下游就能按 RawRow 检查。
      const stageRows = db.prepare(stage.sql).all(...stage.args) as unknown as RawRow[];
      for (const row of stageRows) {
        const key = String(row.path);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(row);
      }
    }
    // 带词时三段是「前缀 → 名字子串 → 路径子串」的优先级拼接，段内各排各的；合并后不重排，
    // 200 行里就会出现「从新到旧、某几格跳回旧、再从新到旧」（#777）。这里按同一把尺子重排。
    // 同值再按路径兜一层：但只在**取回来的这一窗**里成立 —— 每段只取 limit+offset+1 行，
    // 同值行（比如体积全是 0 的目录）跨窗的先后由库里索引顺序决定，两个方向取到的是不同的
    // 那一批。要真的全局定序，得在 SQL 里 ORDER BY 列, path，而那需要 (列, path) 复合索引
    // ——2M 行上为这点 tie-break 多三个索引（磁盘 + 打开时重建）不值，取舍见 D468。
    const { sort, dir } = plan;
    const sign = dir === "asc" ? 1 : -1;
    // 名字排的是 nlow，跟库里 `ORDER BY nlow` 同一把尺子（码位序）—— 不能用 JS 的 `<`，
    // 那把尺子在补充平面字符上跟 SQLite 相反（见 compareCodePoints）。
    out.sort((a, b) => {
      if (sort === "name") {
        const c = compareCodePoints(String(a.nlow ?? ""), String(b.nlow ?? ""));
        if (c !== 0) return c * sign;
      } else {
        const ka = Number((sort === "size" ? a.size : a.mtime) ?? 0);
        const kb = Number((sort === "size" ? b.size : b.mtime) ?? 0);
        if (ka !== kb) return ka < kb ? -sign : sign;
      }
      return compareCodePoints(String(a.path), String(b.path));
    });
    const page = out.slice(plan.offset, plan.offset + plan.limit);
    return this.toResult(page, out.length > plan.offset + plan.limit, started);
  }

  /** 测试用：`query()` 会跑的每条 SQL 的 `EXPLAIN QUERY PLAN`（每段一行，`|` 分隔）。 */
  explain(rawq: string, opts: QueryOptions = {}): string[] {
    const db = this.db;
    const plan = db ? this.plan(rawq, opts) : null;
    if (!db || !plan) return [];
    return plan.stages.map((stage) =>
      db
        .prepare(`EXPLAIN QUERY PLAN ${stage.sql}`)
        .all(...stage.args)
        .map((row) => String(row.detail))
        .join(" | "),
    );
  }

  /**
   * 查询拆成按优先级排的几段 SQL；`null` = 没库，`undefined` = 范围是空集（卷全被勾掉）。
   * 拼进 SQL 的只有排序键与占位符个数：`orderSql()` 只回白名单字面量，其余全是绑定值。
   * 每段都取 `limit + offset + 1` 行，合并、去重、重排之后再切页（见 query()）。
   */
  private plan(
    rawq: string,
    opts: QueryOptions,
  ):
    | {
        limit: number;
        offset: number;
        sort: SortKey;
        dir: SortDir;
        stages: Array<{ sql: string; args: Array<string | number> }>;
      }
    | null
    | undefined {
    if (!this.db) return null;
    const limit = Math.min(LIMIT_MAX, Math.max(1, Math.round(opts.limit ?? LIMIT_DEFAULT)));
    const offset = Math.min(OFFSET_MAX, Math.max(0, Math.round(opts.offset ?? 0)));
    const { col: sort, dir } = normalizeSort(opts.sort, opts.dir);
    const filter = this.volFilter(opts.volumes);
    // 范围是空集，不是「不限范围」。
    if (!filter) return undefined;
    const { sql: volSql, args: volArgs } = filter;
    const cols = "SELECT path, nlow, size, mtime, is_dir, vol FROM files";
    const q = rawq.trim();
    const order = this.orderSql(sort, dir);
    const fetch = limit + offset + 1;
    const bounds = { limit, offset, sort, dir };

    if (!q) {
      const sql = `${cols} WHERE 1=1${volSql} ORDER BY ${order} LIMIT ?`;
      return { ...bounds, stages: [{ sql, args: [...volArgs, fetch] }] };
    }

    const low = q.toLowerCase();
    const glob = escapeLike(low);
    const stages: Array<{ sql: string; args: Array<string | number> }> = [
      // 第一段：名字前缀，idx_files_nlow 上的区间。U+10FFFF 是 UTF-8 里最大的码位，区间恰好盖住所有以 low 开头的名字。
      {
        sql: `${cols} WHERE nlow >= ? AND nlow < ?${volSql} ORDER BY ${order} LIMIT ?`,
        args: [low, `${low}\u{10FFFF}`, ...volArgs, fetch],
      },
      // 第二段：名字子串。
      {
        sql: `${cols} WHERE rowid IN (SELECT rowid FROM files INDEXED BY idx_files_nlow WHERE nlow LIKE ? ESCAPE '\\')${volSql} ORDER BY ${order} LIMIT ?`,
        args: [`%${glob}%`, ...volArgs, fetch],
      },
    ];
    if (/[\\/]/.test(q)) {
      // 第三段：路径子串。Windows 上库里存的是 `\`，用户敲 `/` 也算。
      const pathGlob = escapeLike(process.platform === "win32" ? q.replace(/\//g, "\\") : q);
      stages.push({
        sql: `${cols} NOT INDEXED WHERE path LIKE ? ESCAPE '\\'${volSql} ORDER BY ${order} LIMIT ?`,
        args: [`%${pathGlob}%`, ...volArgs, fetch],
      });
    }
    return { ...bounds, stages };
  }

  /**
   * 卷过滤片段。调用方显式给范围就用它，没给就服从「这台机器上勾掉的卷」；
   * 返回 null 表示范围是个空集 —— 调用方必须当场回空，不能退化成「不过滤」。
   */
  private volFilter(optsVolumes?: string[]): { sql: string; args: string[] } | null {
    const wanted = optsVolumes ?? (this.enabled ? [...this.enabled] : null);
    if (!wanted) return { sql: "", args: [] };
    const vols = wanted.filter((v) => this.roots.some((root) => volumeOf(root) === v));
    if (!vols.length) return null;
    // `+vol`：别让 SQLite 拿 idx_files_vol 走查询（见 query() 上的注释）。
    return { sql: ` AND +vol IN (${vols.map(() => "?").join(",")})`, args: vols };
  }

  /**
   * 排序子句：只认白名单里的列与方向，别的一律回落「名字 / 倒序」。
   * **只排一列**，不拼同值兜底：`ORDER BY size DESC, path` 的第二项会让 SQLite 退化成
   * `USE TEMP B-TREE FOR LAST TERM`，2M 行上就是一次全表排序。同值的先后在 query() 里合并后补。
   */
  private orderSql(sort: SortKey, dir: SortDir): string {
    const desc = dir === "desc";
    if (sort === "size") return desc ? "size DESC" : "size ASC";
    if (sort === "mtime") return desc ? "mtime DESC" : "mtime ASC";
    return desc ? "nlow DESC" : "nlow";
  }

  private toResult(rows: RawRow[], truncated: boolean, started: number): QueryResult {
    return {
      rows: rows.map((row) => {
        const abs = String(row.path);
        return {
          path: abs,
          name: basenameOf(abs),
          dir: dirOf(abs),
          size: Number(row.size ?? 0),
          mtime: Number(row.mtime ?? 0),
          isDir: Number(row.is_dir ?? 0) === 1,
          vol: String(row.vol ?? ""),
        };
      }),
      ms: Math.round((performance.now() - started) * 10) / 10,
      truncated,
    };
  }
}
