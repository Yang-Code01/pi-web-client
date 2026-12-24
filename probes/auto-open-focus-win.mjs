/**
 * 自动呼出 Windows 一次性置前脚本的真机探针（#1118，不进必过 CI）。
 *
 *   node --experimental-strip-types probes/auto-open-focus-win.mjs [--prefix "<窗口标题前缀>"]
 *
 * 默认不动用户桌面：用一个保证不存在的实例前缀跑真 PowerShell + Add-Type + EnumWindows，
 * 确认脚本可编译执行、正确返回 false 且不超时残留。
 * 传 `--prefix`（或环境变量 `PI_WEB_WINDOW_TITLE`）时，对真实打开的对应 pi 窗口尝试置前并断言返回 true。
 * 非 Windows、锁屏 / 无活动桌面打印 SKIP 并以退出码 2 退出。
 */
import { spawnSync } from "node:child_process";
import { focusBrowserWindow } from "../bridge/src/auto-open-focus.ts";

if (process.platform !== "win32") {
  console.log("SKIP 自动呼出置前探针只在 Windows 上跑");
  process.exit(2);
}

const lockCheck = spawnSync(
  "powershell.exe",
  [
    "-NoProfile",
    "-Command",
    "Add-Type -AssemblyName System.Windows.Forms; [void][System.Windows.Forms.SystemInformation]::MonitorCount",
  ],
  { encoding: "utf8", windowsHide: true, timeout: 10_000 },
);
if (lockCheck.error || lockCheck.status !== 0) {
  console.log(
    `SKIP 无活动 Windows 桌面或 PowerShell 不可用：${lockCheck.stderr || lockCheck.error?.message || lockCheck.status}`,
  );
  process.exit(2);
}

const argv = process.argv.slice(2);
const idx = argv.indexOf("--prefix");
const prefixArg = idx >= 0 ? argv[idx + 1] : undefined;

try {
  const t0 = Date.now();
  const miss = await focusBrowserWindow({
    windowTitlePrefix: `__pwc_probe_missing_${Date.now()}__`,
    timeoutMs: 800,
  });
  const missMs = Date.now() - t0;
  if (miss || missMs > 15_000) {
    console.error(`FAIL 不存在的前缀应返回 false 且快速收尾：miss=${miss} ${missMs}ms`);
    process.exit(1);
  }
  console.log(`ok   不存在的前缀正确返回 false（含首次 Add-Type 编译共 ${missMs}ms）`);

  const wantPrefix = prefixArg !== undefined ? prefixArg : String(process.env.PI_WEB_WINDOW_TITLE ?? "").trim();
  if (wantPrefix) {
    const hit = await focusBrowserWindow({ windowTitlePrefix: wantPrefix, timeoutMs: 2500 });
    if (!hit) {
      console.log(`SKIP 未找到前缀为「${wantPrefix}」的可见浏览器窗口（或前台锁拦截），请确认窗口已打开后重跑`);
      process.exit(2);
    }
    console.log(`ok   已把前缀为「${wantPrefix}」的浏览器窗口提到前台`);
  }
} catch (err) {
  console.error(`FAIL ${err?.stack || String(err)}`);
  process.exit(1);
}
