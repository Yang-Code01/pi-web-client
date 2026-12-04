import fs from "node:fs";
import path from "node:path";

/** peer.log 单代上限：8 MB，只留一代 `.1`。和桥日志的刻度一致（D395）。 */
export const DEFAULT_PEER_LOG_MAX_BYTES = 8 * 1024 * 1024;

/**
 * peer 的日志出口。
 *
 * **为什么不能直接 `console.log` + `appendFileSync`：** peer 是桥 fork 出来的，stdout 是一条管道。
 * 桥重启 / 退出后管道另一端就没了，下一次 `console.log` 写进去会抛 `write EPIPE`。这个错误是
 * 异步 `'error'` 事件，没人接就是 `uncaughtException`；而 `uncaughtException` 处理器为了留下
 * 现场又会 `log()` → `console.log` → 再 EPIPE。一圈一圈停不下来，实测一秒几千行、每行十几行
 * 调用栈，peer.log 能长到几十 GB。
 *
 * 所以这里做两件事：
 * 1. `guardStreams()` 监听 stdout / stderr 的 `'error'`：第一个错误就把控制台这一路**永久**关掉，
 *    之后只写文件。错误本身只落一行说明，绝不再往控制台写。
 * 2. 文件按 `maxBytes` 轮转（默认 8 MB，只留一代）。即使将来有别的路径刷日志，盘也不会失控。
 */
export class PeerLogger {
  private readonly dir: string;
  private readonly file: string;
  private readonly backup: string;
  private readonly maxBytes: number;
  private readonly now: () => Date;
  private readonly out: (line: string) => void;
  private broken = false;
  /** 当前这一代已经写进去多少字节；`null` = 还没读过盘。 */
  private size: number | null = null;

  constructor(opts: {
    dir: string;
    /** `0` 关掉轮转（测试 / 特殊实例）；默认 8 MB。 */
    maxBytes?: number;
    now?: () => Date;
    /** 控制台出口。默认 `console.log`；测试用它数调用次数。 */
    out?: (line: string) => void;
  }) {
    this.dir = opts.dir;
    this.file = path.join(opts.dir, "peer.log");
    this.backup = `${this.file}.1`;
    this.maxBytes = opts.maxBytes ?? DEFAULT_PEER_LOG_MAX_BYTES;
    this.now = opts.now ?? (() => new Date());
    this.out = opts.out ?? ((line) => console.log(line));
  }

  /**
   * 挂上 stdout / stderr 的 `'error'` 监听。必须在写第一行日志之前调用 —— 晚一步，
   * 第一条 EPIPE 就已经变成 `uncaughtException` 了。
   */
  guardStreams(streams: { stdout: NodeJS.EventEmitter; stderr: NodeJS.EventEmitter } = process): void {
    const onError = (err: NodeJS.ErrnoException): void => this.consoleFailed(err);
    streams.stdout.on("error", onError);
    streams.stderr.on("error", onError);
  }

  /** 控制台这一路是否已经停了（测试 / 诊断用）。 */
  get consoleBroken(): boolean {
    return this.broken;
  }

  log = (msg: string): void => {
    const line = `${this.now().toISOString()} ${msg}`;
    if (!this.broken) {
      try {
        this.out(line);
      } catch (err) {
        // 同步抛出的写错误（流已销毁那类）也按「控制台没了」处理，别让它逃成 uncaughtException。
        this.consoleFailed(err as NodeJS.ErrnoException);
      }
    }
    this.writeFile(line);
  };

  /** 控制台不可用：先翻闸，再只写文件。顺序反了就会再写一次控制台。 */
  private consoleFailed(err: NodeJS.ErrnoException): void {
    if (this.broken) return;
    this.broken = true;
    const why = err?.code ?? err?.message ?? "写不进去";
    this.writeFile(`${this.now().toISOString()} 控制台输出不可用（${why}），之后只写 peer.log`);
  }

  private writeFile(line: string): void {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const text = `${line}\n`;
      if (this.maxBytes > 0) {
        const bytes = Buffer.byteLength(text);
        const size = this.measure();
        if (size + bytes > this.maxBytes) {
          if (size > 0) this.rotate();
          this.size = 0;
        }
        fs.appendFileSync(this.file, text);
        this.size = (this.size ?? 0) + bytes;
        return;
      }
      fs.appendFileSync(this.file, text);
    } catch {
      /* 日志写不进去不影响收发 */
    }
  }

  /** 第一次写的时候读一次盘；一开门就是巨型文件（旧版本没轮转留下的）就直接截断。 */
  private measure(): number {
    if (this.size !== null) return this.size;
    let size = 0;
    try {
      size = fs.statSync(this.file).size;
    } catch {
      // 还没有这个文件：就是 0。
    }
    if (size > this.maxBytes) {
      try {
        fs.truncateSync(this.file, 0);
        size = 0;
      } catch {
        // 截断不了（别人占着 / 没权限）：当它是满的，下一行先轮转再说。
      }
    }
    this.size = size;
    return size;
  }

  private rotate(): void {
    try {
      fs.renameSync(this.file, this.backup);
    } catch {
      // 改不了名（Windows 上被别的进程打开着就是这样）：退一步，原地截断。
      try {
        fs.truncateSync(this.file, 0);
      } catch {
        // 都不行就算了，日志写不进去不该拖垮 peer。
      }
    }
    this.size = 0;
  }
}
