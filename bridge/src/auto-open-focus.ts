/**
 * 自动呼出的 Windows 一次性窗口置前（#1118，父规格 #1115 的 M-AO1 前置能力）。
 *
 * 只负责「把本实例 pi 页面所在的已有浏览器窗口拉到前台」这一件事：独立一次性 PowerShell 进程
 * （非常驻、无热键、不 detached），命中并拿到前台焦点输出 `OK` 退 0；找不到窗口 / 前台锁拦截超时
 * 输出 `NOT_FOUND` / `NOT_FOREGROUND` 退非 0；非 Windows 不拉起 PowerShell，直接返回 `false`。
 * 由协调器在返回 `false` 时回退 `openPage` 深链。
 *
 * 脚本内嵌为字符串（写进状态目录时加 UTF-8 BOM 供 PS 5.1 正确读中文），随 `tsc` 进 `bridge/dist`，
 * 单独部署 dist 也不丢资源。标题匹配口径与 `web/src/window-title.ts` 的 `documentTitle()` 对齐。
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { stateDir as defaultStateDir } from "./paths.ts";

const DEFAULT_TIMEOUT_MS = 2_500;
const KILL_GRACE_MS = 3_000;
const MAX_SCRIPT_OUTPUT = 8_192;

const BROWSER_SUFFIXES = [
  " - Google Chrome",
  "- Google Chrome",
  " - Microsoft Edge",
  "- Microsoft Edge",
  " — Mozilla Firefox",
  " - Mozilla Firefox",
  "- Mozilla Firefox",
  " - Brave",
  "- Brave",
  " - Chromium",
  " - Vivaldi",
  " - Opera",
  " - Arc",
];

/** 与 `PI_WEB_WINDOW_TITLE` 对齐的实例标题前缀（正式实例未设置时为空串）。 */
export function parseWindowTitlePrefix(env: NodeJS.ProcessEnv = process.env): string {
  return String(env.PI_WEB_WINDOW_TITLE ?? "").trim();
}

/** 剥离浏览器标题后缀（与下方 C# `StripBrowserSuffix` 同一列表）。 */
export function stripBrowserSuffix(raw: string): string {
  let t = raw.trim();
  for (const suffix of BROWSER_SUFFIXES) {
    if (t.toLowerCase().endsWith(suffix.toLowerCase())) {
      t = t.slice(0, t.length - suffix.length).trimEnd();
      break;
    }
  }
  return t;
}

/**
 * 剥离开头 `/^\(\d+\)\s+/` 待答数字后匹配本实例标题（与 C# `MatchPiTitle` 同一口径）：
 * - 有非 `"pi"` 的测试前缀：`title === prefix` 或 `title` 以 `${prefix} · ` 开头；
 * - 正式实例（空前缀或 `"pi"`）：`title === "pi"` 或以 `"· pi"` 结尾（含 `" · pi"`）。
 * `browserSuffixStripped` 为 true 时假定调用方已剥浏览器后缀（PS 侧如此调用）。
 */
export function matchPiWindowTitle(rawTitle: string, browserSuffixStripped = false, expectedPrefix = ""): boolean {
  const stripped = browserSuffixStripped ? rawTitle.trim() : stripBrowserSuffix(rawTitle);
  const title = stripped.replace(/^\(\d+\)\s+/, "");
  const prefix = expectedPrefix.trim();
  if (prefix && prefix !== "pi") {
    return title === prefix || title.startsWith(`${prefix} · `);
  }
  return title === "pi" || title.endsWith("· pi");
}

/** 一次性置前 PowerShell 脚本（C# user32 P/Invoke；枚举 Z 序第一个命中窗口）。 */
export const AUTO_OPEN_FOCUS_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$code = @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

public static class PwcAutoOpenFocus
{
    const int SW_RESTORE = 9;
    static readonly string[] BrowserSuffixes = {
        " - Google Chrome", "- Google Chrome",
        " - Microsoft Edge", "- Microsoft Edge",
        " — Mozilla Firefox", " - Mozilla Firefox", "- Mozilla Firefox",
        " - Brave", "- Brave", " - Chromium", " - Vivaldi", " - Opera", " - Arc"
    };

    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    public static int Run(string expectedPrefix, int budgetMs)
    {
        string want = (expectedPrefix ?? "").Trim();
        IntPtr found = IntPtr.Zero;
        EnumWindows(delegate(IntPtr hWnd, IntPtr lParam)
        {
            if (IsBrowserWindow(hWnd))
            {
                StringBuilder sb = new StringBuilder(1024);
                GetWindowText(hWnd, sb, sb.Capacity);
                if (MatchPiTitle(StripBrowserSuffix(sb.ToString()), want))
                {
                    found = hWnd;
                    return false;
                }
            }
            return true;
        }, IntPtr.Zero);

        if (found == IntPtr.Zero)
        {
            Console.WriteLine("NOT_FOUND");
            return 2;
        }

        Stopwatch sw = Stopwatch.StartNew();
        while (sw.ElapsedMilliseconds < budgetMs)
        {
            BringToFront(found);
            int slice = 0;
            while (slice < 400 && sw.ElapsedMilliseconds < budgetMs)
            {
                if (GetForegroundWindow() == found)
                {
                    Console.WriteLine("OK");
                    return 0;
                }
                Thread.Sleep(60);
                slice += 60;
            }
        }
        Console.WriteLine("NOT_FOREGROUND");
        return 2;
    }

    static void BringToFront(IntPtr target)
    {
        if (IsIconic(target)) ShowWindow(target, SW_RESTORE);
        uint targetPid = 0;
        uint targetThread = GetWindowThreadProcessId(target, out targetPid);
        IntPtr fg = GetForegroundWindow();
        uint fgPid = 0;
        uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out fgPid) : 0;
        uint curThread = GetCurrentThreadId();
        bool attachFg = fgThread != 0 && fgThread != curThread;
        bool attachTarget = targetThread != 0 && targetThread != curThread;
        try
        {
            if (attachFg) AttachThreadInput(curThread, fgThread, true);
            if (attachTarget) AttachThreadInput(curThread, targetThread, true);
            BringWindowToTop(target);
            SetForegroundWindow(target);
        }
        catch { }
        finally
        {
            if (attachTarget) { try { AttachThreadInput(curThread, targetThread, false); } catch { } }
            if (attachFg) { try { AttachThreadInput(curThread, fgThread, false); } catch { } }
        }
    }

    static bool IsBrowserWindow(IntPtr hWnd)
    {
        if (!IsWindowVisible(hWnd)) return false;
        try
        {
            uint pid = 0;
            GetWindowThreadProcessId(hWnd, out pid);
            string name = Process.GetProcessById((int)pid).ProcessName.ToLowerInvariant();
            return name.IndexOf("chrome") >= 0 || name.IndexOf("msedge") >= 0 || name.IndexOf("firefox") >= 0
                || name.IndexOf("brave") >= 0 || name.IndexOf("chromium") >= 0 || name.IndexOf("vivaldi") >= 0
                || name.IndexOf("opera") >= 0 || name == "arc";
        }
        catch { return false; }
    }

    static string StripBrowserSuffix(string raw)
    {
        string t = (raw ?? "").Trim();
        foreach (string suffix in BrowserSuffixes)
        {
            if (t.EndsWith(suffix, StringComparison.OrdinalIgnoreCase))
            {
                t = t.Substring(0, t.Length - suffix.Length).TrimEnd();
                break;
            }
        }
        return t;
    }

    static bool MatchPiTitle(string strippedTitle, string want)
    {
        string title = Regex.Replace(strippedTitle ?? "", @"^\(\d+\)\s+", "");
        if (want.Length > 0 && want != "pi")
        {
            return title == want || title.StartsWith(want + " · ", StringComparison.Ordinal);
        }
        return title == "pi" || title.EndsWith("· pi", StringComparison.Ordinal);
    }
}
'@
try {
  Add-Type -TypeDefinition $code
  $budget = ${DEFAULT_TIMEOUT_MS}
  [void][int]::TryParse([string]$env:PWC_AO_TIMEOUT_MS, [ref]$budget)
  if ($budget -lt 200) { $budget = 200 }
  if ($budget -gt 15000) { $budget = 15000 }
  $rc = [PwcAutoOpenFocus]::Run([string]$env:PWC_AO_TITLE_PREFIX, $budget)
  exit $rc
} catch {
  Write-Output ('ERROR ' + $_.Exception.Message)
  exit 1
}
`;

export interface FocusBrowserWindowOptions {
  /** 测试实例前缀（默认读 `process.env.PI_WEB_WINDOW_TITLE`）；正式实例不传或传空。 */
  windowTitlePrefix?: string;
  /** PS 侧查找并轮询验证前台焦点的预算（默认 2500ms）；Node 侧另有 `timeoutMs + 3s` 强杀兜底。 */
  timeoutMs?: number;
  /** 测试注入用的 spawn；非 Windows 传了它也可跑通 spawn 分支。 */
  spawnFn?: typeof spawn;
  /** 存放 `.ps1` 的桥状态目录（默认 `paths.ts` 的 `stateDir()`）。 */
  stateDir?: string;
}

function clampBudget(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(15_000, Math.max(200, Math.round(raw)));
}

function runFocusScript(scriptFile: string, budgetMs: number, prefix: string, spawnFn: typeof spawn): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let child: ReturnType<typeof spawn> | null = null;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(ok);
    };
    try {
      child = spawnFn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptFile], {
        env: {
          ...process.env,
          PWC_AO_TITLE_PREFIX: prefix,
          PWC_AO_TIMEOUT_MS: String(budgetMs),
        },
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      finish(false);
      return;
    }
    timer = setTimeout(() => {
      try {
        child?.kill();
      } catch {
        /* 已退出 */
      }
      finish(false);
    }, budgetMs + KILL_GRACE_MS);
    timer.unref();
    let out = "";
    child.stdout?.on("data", (chunk: Buffer | string) => {
      if (out.length < MAX_SCRIPT_OUTPUT) out += chunk.toString();
    });
    child.stderr?.on("data", () => {
      /* 丢弃错误流，避免管道缓冲写满卡住子进程 */
    });
    child.on("error", () => finish(false));
    // 用 close 而非 exit：close 在 stdout/stderr 流关闭后才触发，保证 OK 已送达
    child.on("close", (code) => finish(code === 0 && out.includes("OK")));
  });
}

/**
 * 在 Windows 上拉起一次性置前脚本；命中本实例 pi 浏览器窗口并拿到前台焦点返回 `true`，
 * 其余（非 Windows、无匹配窗口、前台锁超时、spawn 失败、超预算被强杀）一律返回 `false`，绝不 reject。
 */
export function focusBrowserWindow(opts: FocusBrowserWindowOptions = {}): Promise<boolean> {
  if (process.platform !== "win32" && !opts.spawnFn) return Promise.resolve(false);
  const budgetMs = clampBudget(opts.timeoutMs);
  const prefix = opts.windowTitlePrefix !== undefined ? opts.windowTitlePrefix.trim() : parseWindowTitlePrefix();
  const dir = opts.stateDir ?? defaultStateDir();
  let scriptFile: string;
  try {
    fs.mkdirSync(dir, { recursive: true });
    scriptFile = path.join(dir, "auto-open-focus.ps1");
    fs.writeFileSync(scriptFile, `\ufeff${AUTO_OPEN_FOCUS_SCRIPT}`, "utf8");
  } catch {
    return Promise.resolve(false);
  }
  return runFocusScript(scriptFile, budgetMs, prefix, opts.spawnFn ?? spawn);
}
