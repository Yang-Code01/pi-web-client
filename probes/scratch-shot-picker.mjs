/**
 * 截屏问「截图后选择提示词」真机回归（#1126，不进 CI：要解锁的 Windows 交互桌面，会真实拖动鼠标）。
 *
 *   node --experimental-strip-types probes/scratch-shot-picker.mjs
 *
 * 复现 / 锁定的 bug：桥用 `windowsHide: true` 拉起隐藏控制台的 PowerShell 助手。Windows 会把进程的首次
 * ShowWindow 换成 STARTUPINFO 的 SW_HIDE，WinForms 的首次显示被吞掉：选词窗 `Visible=true` 却始终没有
 * WS_VISIBLE，模态循环已跑、`promptPicking` 锁死热键与「试一下」；一次性 `-CaptureNow` 下 `OverlayForm`
 * 也会是隐藏进程的首个窗口。另外选词窗用原生 owner-draw ListBox 时，hover 改 `hoverIndex` 调 `Invalidate()`
 * 每次都会整块擦白再重画，鼠标在行间移动会闪动；这里把同一份助手 C# 编进临时进程，创建 PromptPickerForm →
 * 模拟 WM_MOUSEMOVE 跨行 + 连续截屏采样，断言选中条（强调色）不在任何采样帧里消失。
 *
 * 验证链路（起回环假桥回 `pickPrompt: true`，跟桥一样以 `windowsHide: true` 拉起当前源码生成的 `.ps1`）：
 *   0. 进程内编译助手 C#：窗口标题匹配断言 + 选词窗 hover 闪动采样断言；
 *   1. 常驻管道 `capture` → 遮罩出现 → 按主屏 DPI 感知坐标拖选 → 选词窗可见（`WS_VISIBLE`）；
 *   2. 选词中再发一次管道 `capture` → 不叠第二个选词窗、原选词窗仍可见（覆盖 `ActivateExistingPicker`）；
 *   3. 断言选词窗在前台后按 Esc → 选词窗消失且未上传（释放 `promptPicking`）；
 *   4. 再次 `capture` → 拖选 → 选词窗可见且在前台 → 回车 → 假桥收到带第 1 项提示词的 `/capture`；
 *   5. 一次性 `-CaptureNow`（`windowsHide: true`）→ 遮罩可见 → Esc 正常退出。
 *
 * 非 Windows / 探测热键被占 / 锁屏或无活动显示时如实 SKIP（退出码 2）。
 */
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { SCRATCH_SHOT_HELPER_SCRIPT } from "../bridge/src/scratch-shot-helper.ts";

if (process.platform !== "win32") {
  console.error("真机探针只在 Windows 上跑。");
  process.exit(2);
}

const OUT = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-shot-picker-"));
const PS1 = path.join(OUT, "scratch-shot-helper.ps1");
const WINPS1 = path.join(OUT, "win.ps1");
const MATCHPS1 = path.join(OUT, "title-match.ps1");
const FLICKERPS1 = path.join(OUT, "flicker.ps1");
const TOKEN = "scratch-shot-picker-probe";
const PIPE = `\\\\.\\pipe\\pwc-shot-${TOKEN}`;
const PROMPTS = ["默认提示词", "把截图内容翻译成中文", "提取截图里的文字"];
const HOTKEY = "Ctrl+Alt+Shift+F24";
const PICKER_TITLE = "选择截图提示词";
const LOCK_RE = /没有可截的屏幕|锁屏|句柄无效|handle is invalid/i;
const DONE_MARK = "__PWC_DONE__";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (msg) => console.log(`ok   ${msg}`);
const fail = (msg) => {
  console.error(`FAIL ${msg}`);
  process.exitCode = 1;
};

fs.writeFileSync(PS1, `\ufeff${SCRATCH_SHOT_HELPER_SCRIPT}`, "utf8");

/** 窗口标题匹配（问题 2）：Edge 的 `pi - Personal - Microsoft(ZWSP) Edge` 等带了 profile 名与零宽字符，
 *  不能只做 `EndsWith(" - Microsoft Edge")`。这里编译同一份助手 C#，直接断言 IsPiWindowTitle 的各种标题。 */
function verifyTitleMatching() {
  const raw = SCRATCH_SHOT_HELPER_SCRIPT;
  const a = raw.indexOf("$code = @'");
  const start = raw.indexOf("\n", a) + 1;
  const end = raw.indexOf("\n'@", start);
  if (a < 0 || end < 0) {
    fail("无法从助手脚本里截出 C# 源码");
    return;
  }
  const csPath = path.join(OUT, "helper-match.cs");
  fs.writeFileSync(csPath, raw.slice(start, end), "utf8");
  const ps = `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$cs = [System.IO.File]::ReadAllText('${csPath.replace(/\\/g, "\\\\").replace(/'/g, "''")}', [System.Text.Encoding]::UTF8)
Add-Type -TypeDefinition $cs -ReferencedAssemblies System.Windows.Forms, System.Drawing, System.Runtime.Serialization, System.Xml
$m = [PwcShot].GetMethod('IsPiWindowTitle', [System.Reflection.BindingFlags]'NonPublic,Static')
$zw = [string][char]0x200B
$samples = @(
  @{ w=''; t='pi'; e=$true },
  @{ w=''; t='pi - Google Chrome'; e=$true },
  @{ w=''; t='会话 · pi - Google Chrome'; e=$true },
  @{ w=''; t='pi - Personal - Microsoft{ZWSP} Edge'; e=$true },
  @{ w=''; t='会话 · pi - Personal - Microsoft{ZWSP} Edge'; e=$true },
  @{ w=''; t='(2) 会话 · pi - Personal - Microsoft{ZWSP} Edge'; e=$true },
  @{ w=''; t='pi and 3 more pages - Personal - Microsoft{ZWSP} Edge'; e=$true },
  @{ w=''; t='会话 · pi 和另外 2 个页面 - Google Chrome'; e=$true },
  @{ w=''; t='pi — Mozilla Firefox'; e=$true },
  @{ w=''; t='other app - Google Chrome'; e=$false },
  @{ w=''; t='pipeline - Google Chrome'; e=$false },
  @{ w=''; t='my - pi - Google Chrome'; e=$false },
  @{ w='测试 实例'; t='测试 实例 · 会话 - Personal - Microsoft{ZWSP} Edge'; e=$true }
)
$bad = 0
foreach ($s in $samples) {
  $title = $s.t.Replace('{ZWSP}', $zw)
  $got = $m.Invoke($null, @($title, $s.w))
  if ($got -ne $s.e) { $bad++; Write-Output ('MISMATCH want=[' + $s.w + '] title=[' + $title + '] got=' + $got + ' exp=' + $s.e) }
}
if ($bad -gt 0) { exit 1 }
Write-Output ('OK ' + $samples.Count)
`;
  fs.writeFileSync(MATCHPS1, `\ufeff${ps}`, "utf8");
  const r = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", MATCHPS1], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 40000,
  });
  if (r.status === 0) ok(`窗口标题匹配全部通过（${(r.stdout || "").trim()}）`);
  else fail(`窗口标题匹配失败：${(r.stdout || "") + (r.stderr || r.error || "")}`.trim());
}

/** 常驻 Win32 小工具（一次 Add-Type，stdin/stdout 逐条响应，避免轮询反复启动 PowerShell 饿死假桥或超时）。 */
fs.writeFileSync(
  WINPS1,
  `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$sig = @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;
public class PwcProbeWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr e);
  public static void MakeDpiAware() {
    try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return; } catch { }
    try { SetProcessDPIAware(); } catch { }
  }
  public static List<string> Windows(uint want) {
    IntPtr fg = GetForegroundWindow();
    var outl = new List<string>();
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p == want) {
        var sb = new StringBuilder(512); GetWindowText(h, sb, 512);
        outl.Add((IsWindowVisible(h) ? "vis" : "hid") + "|" + (h == fg ? "fg" : "bg") + "|" + sb.ToString());
      }
      return true;
    }, IntPtr.Zero);
    return outl;
  }
  public static void DragPrimary() {
    Rectangle b = Screen.PrimaryScreen.WorkingArea;
    int x1 = b.Left + Math.Max(20, b.Width / 4);
    int y1 = b.Top + Math.Max(20, b.Height / 4);
    int x2 = Math.Min(b.Right - 20, x1 + Math.Max(80, Math.Min(260, b.Width / 4)));
    int y2 = Math.Min(b.Bottom - 20, y1 + Math.Max(60, Math.Min(180, b.Height / 4)));
    SetCursorPos(x1, y1); System.Threading.Thread.Sleep(120);
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(80);
    for (int i = 1; i <= 12; i++) {
      SetCursorPos(x1 + (x2 - x1) * i / 12, y1 + (y2 - y1) * i / 12);
      System.Threading.Thread.Sleep(25);
    }
    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
  }
  public static void Key(byte vk) {
    keybd_event(vk, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(60);
    keybd_event(vk, 0, 2, UIntPtr.Zero);
  }
}
'@
Add-Type -TypeDefinition $sig -ReferencedAssemblies System.Windows.Forms, System.Drawing
[PwcProbeWin]::MakeDpiAware()
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::WriteLine("READY")
[Console]::Out.Flush()
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $parts = $line.Trim().Split(' ')
  $cmd = $parts[0]
  if ($cmd -eq 'windows' -and $parts.Length -ge 2) {
    foreach ($w in [PwcProbeWin]::Windows([uint32]$parts[1])) { [Console]::WriteLine($w) }
  } elseif ($cmd -eq 'drag') {
    [PwcProbeWin]::DragPrimary()
  } elseif ($cmd -eq 'enter') {
    [PwcProbeWin]::Key(0x0D)
  } elseif ($cmd -eq 'esc') {
    [PwcProbeWin]::Key(0x1B)
  } elseif ($cmd -eq 'quit') {
    break
  }
  [Console]::WriteLine("${DONE_MARK}")
  [Console]::Out.Flush()
}
`,
  "utf8",
);

function startWinTool() {
  const proc = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", WINPS1], {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  let buf = "";
  let stderr = "";
  let waiter = null;
  let readyWaiter = null;
  proc.stderr.on("data", (b) => (stderr += b.toString()));
  proc.stdout.on("data", (chunk) => {
    buf += chunk.toString();
    for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (readyWaiter && line === "READY") {
        const done = readyWaiter;
        readyWaiter = null;
        done.resolve();
      } else if (waiter && line === DONE_MARK) {
        const done = waiter;
        waiter = null;
        done.resolve(done.lines);
      } else if (waiter && line) {
        waiter.lines.push(line);
      }
    }
  });
  proc.on("exit", (code) => {
    const err = new Error(`winTool exited (${code}): ${stderr.trim()}`);
    if (readyWaiter) readyWaiter.reject(err);
    if (waiter) waiter.reject(err);
  });
  const ready = new Promise((resolve, reject) => {
    readyWaiter = { resolve, reject };
  });
  const run = (cmd) =>
    new Promise((resolve, reject) => {
      waiter = { resolve, reject, lines: [] };
      proc.stdin.write(`${cmd}\n`);
    });
  const close = () => {
    try {
      proc.stdin.write("quit\n");
    } catch {
      /* 已关闭 */
    }
    try {
      proc.kill();
    } catch {
      /* 已退出 */
    }
  };
  return { ready, run, close };
}

async function until(fn, ms, what) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(60);
  }
  throw new Error(`timeout waiting for ${what}`);
}

function sendPipeCapture() {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(PIPE);
    sock.once("connect", () => sock.end("capture\n", () => resolve()));
    sock.once("error", reject);
  });
}

const parseWins = (lines) =>
  lines.map((line) => {
    const [vis, fg, ...rest] = line.split("|");
    return { vis: vis === "vis", fg: fg === "fg", title: rest.join("|") };
  });

function skipError(reason, cause) {
  const err = new Error(reason, cause ? { cause } : undefined);
  err.pwcSkip = true;
  return err;
}

function startMockBridge(requests, captures) {
  return http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      requests.push(`${req.method} ${req.url}`);
      if (req.method === "GET" && req.url.endsWith("/prompts")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, pickPrompt: true, prompts: PROMPTS }));
        return;
      }
      if (req.method === "POST" && req.url.endsWith("/prompts/add")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method === "POST" && req.url.endsWith("/capture")) {
        try {
          captures.push(JSON.parse(body || "{}"));
        } catch {
          captures.push({});
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, focus: false }));
        return;
      }
      res.writeHead(404);
      res.end("{}");
    });
  });
}

function spawnHelper(env, extra = []) {
  const proc = spawn(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-STA", "-File", PS1, ...extra],
    { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
  );
  const io = { proc, stdout: "", stderr: "" };
  proc.stdout.on("data", (c) => (io.stdout += c.toString()));
  proc.stderr.on("data", (c) => (io.stderr += c.toString()));
  return io;
}

async function listWins(wt, pid) {
  return parseWins(await wt.run(`windows ${pid}`));
}

async function triggerAndDrag(wt, helper, label) {
  const beforeVis = (await listWins(wt, helper.proc.pid)).filter((w) => w.vis).length;
  await sendPipeCapture();
  try {
    await until(
      async () => {
        if (LOCK_RE.test(`${helper.stdout}\n${helper.stderr}`)) return true;
        return (await listWins(wt, helper.proc.pid)).filter((w) => w.vis).length > beforeVis;
      },
      5000,
      `${label}遮罩弹出`,
    );
  } catch (err) {
    if (LOCK_RE.test(`${helper.stdout}\n${helper.stderr}`)) {
      throw skipError("SKIP 当前桌面锁屏或无活动显示，请在解锁的 Windows 桌面重跑", err);
    }
    throw err;
  }
  if (LOCK_RE.test(`${helper.stdout}\n${helper.stderr}`)) {
    throw skipError("SKIP 当前桌面锁屏或无活动显示，请在解锁的 Windows 桌面重跑");
  }
  await wt.run("drag");
}

async function waitPickerVisible(wt, pid, requests, captures) {
  let seenHidden = false;
  try {
    return await until(
      async () => {
        const wins = await listWins(wt, pid);
        const vis = wins.find((w) => w.vis && w.title === PICKER_TITLE);
        if (vis) return vis;
        if (wins.some((w) => !w.vis && w.title === PICKER_TITLE)) seenHidden = true;
        return null;
      },
      6000,
      "选词窗可见",
    );
  } catch {
    if (seenHidden) {
      fail(
        "「选择截图提示词」窗口已创建但不可见（IsWindowVisible=false）：模态循环跑着、promptPicking 锁死热键与「试一下」",
      );
    } else {
      fail(`框选后没等到「选择截图提示词」窗口（已请求：${requests.join(", ") || "无"}，uploads=${captures.length}）`);
    }
    return null;
  }
}

async function waitPickerForeground(wt, pid) {
  return until(
    async () => (await listWins(wt, pid)).some((w) => w.vis && w.fg && w.title === PICKER_TITLE),
    2500,
    "选词窗获得前台焦点",
  ).catch(() => false);
}

/** 选词窗 hover 闪动回归：hover 跨行 → hoverIndex 变 → list.Invalidate()；原生 ListBox 没双缓冲，
 *  Invalidate 时先整块擦白再把整列表画回来，屏幕采样能抓到选中条消失的帧。这里把助手的同一份 C#
 *  编进临时进程，创建 PromptPickerForm，模拟鼠标在行间来回移动 + 连续截屏采样，
 *  断言选中条（强调色）像素不掉到基线一半以下（旧代码稳定几十帧，修复后 0）。 */
function verifyHoverFlicker() {
  const raw = SCRATCH_SHOT_HELPER_SCRIPT;
  const a = raw.indexOf("$code = @'");
  const start = raw.indexOf("\n", a) + 1;
  const end = raw.indexOf("\n'@", start);
  if (a < 0 || end < 0) {
    fail("无法从助手脚本里截出 C# 源码");
    return;
  }
  const runner = `
public static class PwcPickerFlickerProbe
{
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

    // 选中条的强调色（PickerPalette.Accent：浅色 (0,122,255) / 深色 (10,132,255)）——蓝色通道拉满、明显偏蓝
    static int CountAccent(Bitmap bmp)
    {
        int count = 0;
        System.Drawing.Imaging.BitmapData d = bmp.LockBits(new Rectangle(0, 0, bmp.Width, bmp.Height),
            System.Drawing.Imaging.ImageLockMode.ReadOnly, System.Drawing.Imaging.PixelFormat.Format32bppArgb);
        try
        {
            int stride = d.Stride;
            byte[] buf = new byte[stride * bmp.Height];
            System.Runtime.InteropServices.Marshal.Copy(d.Scan0, buf, 0, buf.Length);
            for (int y = 0; y < bmp.Height; y += 2)
                for (int x = 0; x < bmp.Width; x += 2)
                {
                    int o = y * stride + x * 4;
                    int b = buf[o], g = buf[o + 1], r = buf[o + 2];
                    if (b > 180 && b > r + 80 && g > 70 && g < 190) count++;
                }
        }
        finally { bmp.UnlockBits(d); }
        return count;
    }

    public static string Run()
    {
        Type t = typeof(PwcShot).GetNestedType("PromptPickerForm", System.Reflection.BindingFlags.NonPublic);
        if (t == null) return "flicker error=type";
        var prompts = new List<string>();
        prompts.Add("识别截图内容，然后向用户提问下一步指定。");
        prompts.Add("把截图的内容翻译成中文，保留原有格式与代码不翻译。");
        prompts.Add("提取截图中的所有文字，按原有段落和结构原样输出，不要遗漏或自行改...");
        prompts.Add("解释报错");
        prompts.Add("整理成表格");
        prompts.Add("总结要点");
        var ctor = t.GetConstructor(new Type[] { typeof(List<string>) });
        Form form = (Form)ctor.Invoke(new object[] { prompts });
        form.Show();
        Application.DoEvents();

        ListBox list = (ListBox)t.GetField("list",
            System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance).GetValue(form);
        Point screenPt = list.PointToScreen(Point.Empty);
        int w = list.ClientSize.Width, h = list.ClientSize.Height;

        int baseline = 0;
        using (Bitmap b = new Bitmap(w, h))
        {
            using (Graphics g = Graphics.FromImage(b))
            {
                for (int k = 0; k < 5; k++)
                {
                    g.CopyFromScreen(screenPt, Point.Empty, new Size(w, h));
                    baseline = Math.Max(baseline, CountAccent(b));
                    System.Threading.Thread.Sleep(30);
                }
            }
        }
        if (baseline <= 0) { form.Close(); form.Dispose(); return "flicker error=no-accent w=" + w + " h=" + h; }

        bool stop = false;
        int frames = 0, bad = 0, min = int.MaxValue;
        object gate = new object();
        System.Threading.Thread sampler = new System.Threading.Thread(delegate()
        {
            using (Bitmap sb = new Bitmap(w, h))
            {
                using (Graphics sg = Graphics.FromImage(sb))
                {
                    while (!System.Threading.Volatile.Read(ref stop))
                    {
                        try
                        {
                            sg.CopyFromScreen(screenPt, Point.Empty, new Size(w, h));
                            int ac = CountAccent(sb);
                            lock (gate)
                            {
                                frames++;
                                if (ac < min) min = ac;
                                if (ac < baseline / 2) bad++;
                            }
                        }
                        catch { }
                    }
                }
            }
        });
        sampler.IsBackground = true;
        sampler.Start();

        int[] ys = { 20, 60, 100, 140, 20, 60, 100, 140 };
        for (int round = 0; round < 60; round++)
        {
            foreach (int y in ys)
            {
                int lparam = (y << 16) | 100;
                SendMessage(list.Handle, 0x0200, IntPtr.Zero, (IntPtr)lparam);
                Application.DoEvents();
            }
        }
        System.Threading.Volatile.Write(ref stop, true);
        sampler.Join(2000);
        form.Close();
        form.Dispose();
        lock (gate)
        {
            return "flicker frames=" + frames + " bad=" + bad + " min=" + min + " baseline=" + baseline;
        }
    }
}
`;
  const csPath = path.join(OUT, "helper-flicker.cs");
  fs.writeFileSync(csPath, raw.slice(start, end) + "\n" + runner, "utf8");
  const ps = `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$cs = [System.IO.File]::ReadAllText('${csPath.replace(/\\/g, "\\\\").replace(/'/g, "''")}', [System.Text.Encoding]::UTF8)
Add-Type -TypeDefinition $cs -ReferencedAssemblies System.Windows.Forms, System.Drawing, System.Runtime.Serialization, System.Xml
[PwcPickerFlickerProbe]::Run()
`;
  fs.writeFileSync(FLICKERPS1, `\ufeff${ps}`, "utf8");
  const r = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", FLICKERPS1], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 60000,
  });
  const line = (r.stdout || "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find((s) => s.startsWith("flicker "));
  if (r.status !== 0 || !line) {
    fail(`闪动检测失败：${((r.stdout || "") + (r.stderr || "") + (r.error || "")).trim().slice(0, 500)}`);
    return;
  }
  const kv = Object.fromEntries(
    line
      .split(" ")
      .slice(1)
      .map((s) => s.split("=")),
  );
  if (kv.error) {
    fail(`闪动检测失败：${line}`);
    return;
  }
  const frames = Number(kv.frames);
  const bad = Number(kv.bad);
  if (!(frames >= 10)) {
    fail(`闪动检测采样帧太少：${line}`);
    return;
  }
  if (bad === 0) ok(`鼠标在提示词行间移动不闪动（${frames} 帧采样，选中条始终在位）`);
  else fail(`鼠标在提示词行间移动时选词窗闪动：${bad}/${frames} 帧选中条消失（baseline=${kv.baseline} min=${kv.min}）`);
}

async function verifyReopenAndCancel(wt, helper, captures) {
  await sendPipeCapture();
  await sleep(400);
  const pickers = (await listWins(wt, helper.proc.pid)).filter((w) => w.vis && w.title === PICKER_TITLE);
  if (pickers.length === 1) ok("选词中再次触发不会叠出第二个选词窗（原窗保持可见）");
  else fail(`选词中再次触发后可见选词窗数量异常：${pickers.length}`);
  if (!(await waitPickerForeground(wt, helper.proc.pid))) {
    fail("Esc 前选词窗未取得前台焦点，跳过按键以免误发");
    return false;
  }
  await wt.run("esc");
  await until(
    async () => !(await listWins(wt, helper.proc.pid)).some((w) => w.title === PICKER_TITLE),
    5000,
    "Esc 关闭选词窗",
  );
  await sleep(250);
  if (captures.length === 0) ok("Esc 取消后选词窗关闭且未上传截图");
  else fail(`Esc 取消后仍收到 ${captures.length} 次上传`);
  return captures.length === 0;
}

async function verifyConfirmUpload(wt, helper, requests, captures) {
  await triggerAndDrag(wt, helper, "第二次");
  const picker = await waitPickerVisible(wt, helper.proc.pid, requests, captures);
  if (!picker) return;
  ok("取消后 promptPicking 已释放，第二次框选后选词窗再次可见");
  if (!(await waitPickerForeground(wt, helper.proc.pid))) {
    fail("Enter 前选词窗未取得前台焦点，拒绝盲发回车");
    return;
  }
  await wt.run("enter");
  await until(() => captures.length > 0, 8000, "上传截图");
  const prompt = captures[0]?.prompt;
  if (prompt === PROMPTS[0] && typeof captures[0]?.image?.data === "string") {
    ok(`回车确认后上传了截图，提示词为选中的第 1 项「${prompt}」`);
  } else {
    fail(`上传内容不对：prompt=${JSON.stringify(prompt)} image=${Boolean(captures[0]?.image?.data)}`);
  }
}

async function verifyOneShotOverlay(wt, env) {
  const shot = spawnHelper(env, ["-CaptureNow"]);
  try {
    await until(
      async () => {
        if (LOCK_RE.test(`${shot.stdout}\n${shot.stderr}`)) return true;
        return (await listWins(wt, shot.proc.pid)).some((w) => w.vis && w.fg);
      },
      12000,
      "一次性 -CaptureNow 遮罩可见且在前台",
    );
    if (LOCK_RE.test(`${shot.stdout}\n${shot.stderr}`)) {
      throw skipError("SKIP 一次性 -CaptureNow 检测到桌面锁屏");
    }
    ok("一次性 -CaptureNow（windowsHide:true）遮罩可见且在前台");
    await wt.run("esc");
    const code = await new Promise((resolve) => shot.proc.once("exit", resolve));
    if (code === 0) ok("一次性 -CaptureNow 按 Esc 正常退出（退出码 0）");
    else fail(`一次性 -CaptureNow 按 Esc 退出码异常：${code}`);
  } finally {
    try {
      shot.proc.kill();
    } catch {
      /* 已退出 */
    }
  }
}

const requests = [];
const captures = [];
const srv = startMockBridge(requests, captures);
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const env = {
  ...process.env,
  PWC_SHOT_PORT: String(srv.address().port),
  PWC_SHOT_TOKEN: TOKEN,
  PWC_SHOT_HOTKEY: HOTKEY,
  PWC_SHOT_FALLBACKS: "[]",
  PWC_SHOT_PARENT: String(process.pid),
  PWC_SHOT_PIPE: PIPE,
  PWC_SHOT_FOCUS_TITLE: "",
};

const wt = startWinTool();
let resident = null;
let exitCode = 0;
try {
  verifyTitleMatching();
  verifyHoverFlicker();
  await wt.ready;
  resident = spawnHelper(env);
  try {
    await until(() => resident.stdout.includes('"ready":true'), 15000, "常驻助手 ready");
  } catch (err) {
    if (/所有候选键都被占用|热键注册失败/.test(resident.stdout)) {
      throw skipError(`SKIP 探测热键 ${HOTKEY} 被占用，无法起常驻助手`, err);
    }
    throw err;
  }
  ok(`常驻助手已就绪（windowsHide:true，热键 ${HOTKEY}）`);
  await triggerAndDrag(wt, resident, "首次");
  ok("管道触发后遮罩出现");
  const firstPicker = await waitPickerVisible(wt, resident.proc.pid, requests, captures);
  if (firstPicker) {
    ok("框选后「选择截图提示词」窗口可见（WS_VISIBLE）");
    const canContinue = await verifyReopenAndCancel(wt, resident, captures);
    if (canContinue) await verifyConfirmUpload(wt, resident, requests, captures);
  }
  if (!process.exitCode) await verifyOneShotOverlay(wt, env);
} catch (err) {
  if (err?.pwcSkip) {
    console.error(err.message);
    exitCode = 2;
  } else {
    fail(err?.stack || String(err));
  }
} finally {
  try {
    resident?.proc.kill();
  } catch {
    /* 已退出 */
  }
  wt.close();
  srv.close();
  fs.rmSync(OUT, { recursive: true, force: true });
}
if (exitCode === 2) process.exit(2);
if (process.exitCode) console.error("FAIL 截屏问选词窗真机回归未通过");
