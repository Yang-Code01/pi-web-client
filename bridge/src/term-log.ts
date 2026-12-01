/**
 * AI 标签的完整输出落盘（#815）：`term_run` 只把末尾 ~8KB 交给模型，完整的写进一个文件，路径随结果给出。
 *
 * 跑的时候按原样追加（含 ANSI 控制码）；命令退出后整份换成去控制码的纯文本，模型 `read` 它时读得懂。
 * 文件放系统临时目录下的 `pi-web-term/`（`PI_WEB_TERM_LOG_DIR` 可改），7 天前的启动时顺手清掉。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** 超过这个大小就不在退出时整份转纯文本（一次读进内存不划算），留原样。 */
const PLAIN_MAX_BYTES = 20 * 1024 * 1024;
const KEEP_DAYS = 7;

// 控制字符用字符串里的 \u 转义拼正则（字面正则里写控制字符会被 lint 拦）。
const OSC = new RegExp("\u001b\\][^\u0007\u001b]*(?:\u0007|\u001b\\\\)", "g");
const CSI = new RegExp("\u001b\\[[0-9;?]*[ -/]*[@-~]", "g");
const CHARSET = new RegExp("\u001b[()][0-9A-Za-z]", "g");
const SHORT_ESC = new RegExp("\u001b[=>78MDEc]", "g");
const CONTROL = new RegExp("[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]", "g");

/**
 * 终端输出 → 给模型看的纯文本：去掉 CSI / OSC 控制序列，`\r\n` 归一，
 * 行内的 `\r`（进度条重画）只留最后一段。
 */
export function plainTerminalText(raw: string): string {
  const noEsc = raw.replace(OSC, "").replace(CSI, "").replace(CHARSET, "").replace(SHORT_ESC, "");
  return noEsc
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => {
      const parts = line.split("\r");
      // 末尾的空段是「回车后还没写东西」，取最后一段有内容的。
      for (let i = parts.length - 1; i >= 0; i--) if (parts[i]) return parts[i];
      return "";
    })
    .join("\n")
    .replace(CONTROL, "");
}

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
