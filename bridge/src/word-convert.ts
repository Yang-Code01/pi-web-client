/**
 * WPS 文字预览 · 桥端转换：老格式（.doc/.wps/.rtf/.wpt/.dot）走 WPS COM
 * （KWPS.Application → Documents.Open → SaveAs2(16)）转成 docx，按 abs+mtime 缓存；
 * .docx 本身由 web 端直解、不经过这里。取证见 .scratch/wps-doc-preview/PLAN.md：
 * kwpsconvert.exe 是薄壳（REA：子命令字符串不在 exe 里），COM 层是 KyWpsDocument::SaveAs2，
 * 实测 .doc → docx 3.2s（含 wps.exe 冷启），产物 parts 齐全。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { hashKey } from "./slides-raster.ts";

const TMP_ROOT = path.join(os.tmpdir(), "pi-word-convert");
const DONE_MARKER = "done";
const TIMEOUT_MS = 90_000;
const inflight = new Map<string, Promise<string>>();

export class WordConvertError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

// 路径走环境变量传：PS 5.1 把智能单引号（’ ‚ ‛）也当字符串定界符（实测 'a’b' 在 ’ 处断串），
// 脚本文本里怎么转义路径都可能被跳出；env 完全绕开解析。
const PS_BODY = `
$ErrorActionPreference = 'Stop'
$before = @(Get-Process -Name wps -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
$w = New-Object -ComObject KWPS.Application
# 把激活出来的新 wps.exe pid 写进 pidfile：COM server 的父进程是 svchost、不在 powershell 进程树里，
# 桥端超时 kill 不到它，只能按 pid 精确杀（别误伤用户开着的 WPS）
Start-Sleep -Milliseconds 300
$new = @(Get-Process -Name wps -ErrorAction SilentlyContinue | ForEach-Object { $_.Id }) | Where-Object { $before -notcontains $_ }
if ($new -and $env:WORDCONV_PIDFILE) { Set-Content -Path $env:WORDCONV_PIDFILE -Value ($new -join ",") }
# 只有本次激活真起了新 wps 进程才 Quit；附着到用户已开实例时只释放 COM 引用，别关用户窗口
$own = @($new).Count -gt 0
# 只在本次自己起的实例上设不可见：附着到用户已开实例时不动用户窗口可见性
if ($own) { $w.Visible = $false }
try {
  $d = $w.Documents.Open($env:WORDCONV_SRC, $false, $true)
  $d.SaveAs2($env:WORDCONV_OUT, 16)
} finally {
  # Close 进 finally：SaveAs2 抛错时文档也要关，否则残留在用户实例里
  if ($d) { $d.Close(0) }
  if ($own) { $w.Quit() }
  [System.Runtime.Interopservices.Marshal]::ReleaseComObject($w) | Out-Null
}
`;

/** taskkill /F（可选 /T 连子进程树）；spawn 挂 error 监听，启动失败只记日志不抛未捕获。 */
function taskkill(pid: number, tree = false): void {
  const k = spawn("taskkill.exe", tree ? ["/F", "/T", "/PID", String(pid)] : ["/F", "/PID", String(pid)], {
    windowsHide: true,
  });
  k.on("error", (err) => console.error("[word] taskkill 失败:", err));
}

/** 超时连 powershell 子进程树一起结束（ps.kill() 杀不到子进程）。 */
function killTree(pid: number | undefined): void {
  if (pid) taskkill(pid, true);
}

/** 超时按 pidfile 里脚本记下的 WPS 进程 pid 杀；只杀不可见的 COM server 进程——
 *  超时那一刻用户手动开的 WPS 必然已有主窗口，按 MainWindowHandle 过滤避免误伤。 */
function killPidFileRecord(file: string): void {
  fs.promises
    .readFile(file, "utf8")
    .then((s) => {
      const pids = s
        .split(/[,\s]+/)
        .map(Number)
        .filter((n) => Number.isInteger(n) && n > 0);
      if (!pids.length) return undefined;
      const ps = spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          `Get-Process -Id ${pids.join(",")} -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -eq 0 } | ForEach-Object { $_.Id }`,
        ],
        { windowsHide: true },
      );
      let out = "";
      ps.stdout.on("data", (d: Buffer) => (out += d.toString()));
      ps.on("error", (err) => console.error("[word] WPS 进程过滤失败:", err));
      ps.on("close", () => {
        for (const pid of out.split(/\s+/).map(Number)) {
          if (Number.isInteger(pid) && pid > 0) taskkill(pid);
        }
        fs.promises.rm(file, { force: true }).catch(() => undefined);
      });
    })
    .catch(() => undefined);
}

/** 转一份 docx 出来（缓存命中即返回）；并发同键去重，失败不缓存。 */
export function ensureWordDocx(abs: string, mtimeMs: number): Promise<string> {
  const dir = path.join(TMP_ROOT, hashKey(abs, mtimeMs));
  const out = path.join(dir, "doc.docx");
  if (fs.existsSync(out) && fs.existsSync(path.join(dir, DONE_MARKER))) return Promise.resolve(out);
  let run = inflight.get(dir);
  if (!run) {
    run = convert(abs, out, dir).finally(() => inflight.delete(dir));
    inflight.set(dir, run);
  }
  return run;
}

async function convert(abs: string, out: string, dir: string): Promise<string> {
  await fs.promises.mkdir(dir, { recursive: true });
  const pidFile = path.join(dir, "wps.pid");
  await new Promise<void>((resolve, reject) => {
    const ps = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", PS_BODY], {
      windowsHide: true,
      env: { ...process.env, WORDCONV_SRC: abs, WORDCONV_OUT: out, WORDCONV_PIDFILE: pidFile },
    });
    let stderr = "";
    ps.stderr.on("data", (d: Buffer) => {
      stderr += d.toString();
    });
    const timer = setTimeout(() => {
      // ps.kill() 只杀 powershell 自己：子进程树走 taskkill /T，COM server 走 pidfile 精确杀
      killTree(ps.pid);
      killPidFileRecord(pidFile);
      // 失败路径清缓存目录，不留空 dir
      fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
      reject(new WordConvertError("word_convert_timeout", "WPS 转换超时"));
    }, TIMEOUT_MS);
    ps.on("error", (err) => {
      clearTimeout(timer);
      // spawn 错误细节（errno 等）只写日志；客户端给通用文案，与 stderr 处理同一口径
      console.error("[word] WPS 转换进程启动失败:", err);
      fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
      reject(new WordConvertError("word_convert_spawn", "WPS 转换环境不可用（细节见桥日志）"));
    });
    ps.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else {
        // stderr 常带服务端绝对路径：细节只写日志，客户端给通用文案
        console.error("[word] WPS 转换失败:", stderr.trim().slice(0, 300) || `exit ${code}`);
        fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
        reject(new WordConvertError("word_convert_failed", "WPS 转换失败（细节见桥日志）"));
      }
    });
  });
  // WPS 对坏文件也「成功」出 PDF（取证实测）——这里同样不能只看退出码：产物必须存在且非空
  const size = fs.existsSync(out) ? fs.statSync(out).size : 0;
  if (!size) {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    throw new WordConvertError("word_convert_empty", "WPS 没有产出文档");
  }
  await fs.promises.writeFile(path.join(dir, DONE_MARKER), "");
  return out;
}
