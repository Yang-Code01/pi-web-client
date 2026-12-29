/**
 * AI 标签的完整输出落盘（#815）：`term_run` 只把末尾 ~8KB 交给模型，完整的写进一个文件，路径随结果给出。
 *
 * 跑的时候按原样追加（含 ANSI 控制码）；命令退出后整份换成去控制码的纯文本，模型 `read` 它时读得懂。
 * 文件放系统临时目录下的 `pi-web-term/`（`PI_WEB_TERM_LOG_DIR` 可改），7 天前的启动时顺手清掉。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { plainTerminalText } from "./terminal-plain-text.ts";

export { plainTerminalText };

/** 超过这个大小就不在退出时整份转纯文本（一次读进内存不划算），留原样。 */
const PLAIN_MAX_BYTES = 20 * 1024 * 1024;
const KEEP_DAYS = 7;

export function termLogDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.PI_WEB_TERM_LOG_DIR || path.join(os.tmpdir(), "pi-web-term");
}

let pruned = false;
function pruneOld(dir: string): void {
  if (pruned) return;
  pruned = true;
  const cutoff = Date.now() - KEEP_DAYS * 24 * 3600 * 1000;
  fs.readdir(dir, (err, names) => {
    if (err) return;
    for (const name of names) {
      if (!name.endsWith(".log")) continue;
      const f = path.join(dir, name);
      fs.stat(f, (e, st) => {
        if (!e && st.mtimeMs < cutoff) fs.unlink(f, () => {});
      });
    }
  });
}

/** 一个 AI 标签的日志文件。写失败（磁盘满、没权限）只是没有日志，不影响命令本身。 */
export class TermLog {
  readonly path: string;
  private out: fs.WriteStream | null;

  constructor(id: string, dir: string = termLogDir()) {
    this.path = path.join(dir, `${id}.log`);
    try {
      fs.mkdirSync(dir, { recursive: true });
      pruneOld(dir);
      this.out = fs.createWriteStream(this.path, { flags: "a" });
      this.out.on("error", () => {
        this.out = null;
      });
    } catch {
      this.out = null;
    }
  }

  append(data: string): void {
    if (this.out && !this.out.writableEnded) this.out.write(data);
  }

  /** 命令退出：关文件，再把它换成纯文本。返回的 promise 只给测试等。 */
  finish(): Promise<void> {
    const out = this.out;
    this.out = null;
    if (!out) return Promise.resolve();
    return new Promise<void>((resolve) => {
      out.end(() => {
        fs.stat(this.path, (err, st) => {
          if (err || st.size > PLAIN_MAX_BYTES) return resolve();
          fs.readFile(this.path, "utf8", (e, raw) => {
            if (e) return resolve();
            fs.writeFile(this.path, plainTerminalText(raw), () => resolve());
          });
        });
      });
    });
  }
}
