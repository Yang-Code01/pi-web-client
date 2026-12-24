/**
 * 截屏问的 Windows 桌面助手脚本（PowerShell 5.1 + Add-Type 的 WinForms 小件；#1111）。
 *
 * 导出为字符串写进状态目录的临时 .ps1（带 UTF-8 BOM，PS 5.1 才不按 ANSI 读中文），
 * 这样 bridge/dist 单独部署也不会丢资源。产品运行由 `scratch-shot.ts` 拉起：
 * - 常驻模式：RegisterHotKey 注册首选 + 回退链，往 stdout 回一行 `PWC_SHOT_STATUS {...}`；
 * - `-CaptureNow`：立刻弹 overlay 截一次（「试一下」按钮用）；
 * - `-Rect x,y,w,h`：非交互截固定区域（真机探针用）。
 * 常驻模式下桥可通过命名管道（环境变量 `PWC_SHOT_PIPE`）发 `capture\n` 触发一次框选，不必另起进程。
 * 截完按长边 ≤ 2048 / JPEG 0.86 压好，POST 回桥的回环口；桥回 `focus:true` 时优先把标题前缀为
 * `PWC_SHOT_FOCUS_TITLE`（缺省 ` · pi`）的窗口拉到前台，找不到窗口则回调 `/api/scratch-shot/focus-miss` 让桥开深链。
 * 父进程（`PWC_SHOT_PARENT`）消失时 1.5 秒内强杀自身进程，不留孤儿。
 */
import { SCRATCH_PICKER_CSHARP } from "./scratch-shot-picker-csharp.ts";

export const SCRATCH_SHOT_HELPER_SCRIPT = String.raw`param(
  [switch]$CaptureNow,
  [string]$Rect = ""
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$code = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Net;
using System.IO.Pipes;
using System.Threading;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

public static class PwcShot
{
    const int WM_HOTKEY = 0x0312;
    const int HOTKEY_ID = 0x5057;
    const int SW_SHOW = 5;
    const int SW_RESTORE = 9;
    const uint MOD_ALT = 0x0001;
    const uint MOD_CONTROL = 0x0002;
    const uint MOD_SHIFT = 0x0004;
    const uint MOD_WIN = 0x0008;
    const int MAX_EDGE = 2048;
    const long JPEG_QUALITY = 86L;

    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr hWnd, int id);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hWnd);
    delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    static string port = "";
    static string token = "";
    static string pipeName = "";
    static string focusTitle = "";
    static Form uiForm = null;
    static int lastJpegW = 0;
    static int lastJpegH = 0;
    static bool capturing = false;
    static bool oneShot = false;
    static int oneShotExit = 0;
    static List<OverlayForm> overlays = new List<OverlayForm>();
    static System.Threading.Timer parentWatchTimer = null;
    static readonly string[] BrowserSuffixes = { " - Google Chrome", "- Google Chrome", " - Microsoft Edge", "- Microsoft Edge", " — Mozilla Firefox", " - Mozilla Firefox", "- Mozilla Firefox", " - Brave", "- Brave", " - Chromium", " - Vivaldi", " - Opera", " - Arc" };

    public static int Run(bool captureNow, string rect)
    {
        MakeDpiAware();
        port = Environment.GetEnvironmentVariable("PWC_SHOT_PORT") ?? "";
        token = Environment.GetEnvironmentVariable("PWC_SHOT_TOKEN") ?? "";
        pipeName = Environment.GetEnvironmentVariable("PWC_SHOT_PIPE") ?? "";
        focusTitle = Environment.GetEnvironmentVariable("PWC_SHOT_FOCUS_TITLE") ?? "";
        StartParentWatch();
        if (rect != null && rect.Trim().Length > 0) return RunRect(rect.Trim());
        if (captureNow)
        {
            oneShot = true;
            return RunInteractive(true);
        }
        return RunResident();
    }

    static void MakeDpiAware()
    {
        try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return; } catch { }
        try { SetProcessDPIAware(); } catch { }
    }

    // 桥用 windowsHide 拉起助手（隐藏控制台）：Windows 会把进程的首次 ShowWindow 换成 STARTUPINFO 的
    // SW_HIDE，WinForms 的那次显示可能被吞掉（Visible=true 却没有 WS_VISIBLE）。显示后若仍不可见，再显式 SW_SHOW 一次。
    static void EnsureFormVisible(Form f)
    {
        if (f != null && !f.IsDisposed && f.Visible && f.IsHandleCreated && !IsWindowVisible(f.Handle))
            ShowWindow(f.Handle, SW_SHOW);
    }

    static int RunResident()
    {
        string preferred = Environment.GetEnvironmentVariable("PWC_SHOT_HOTKEY");
        if (string.IsNullOrEmpty(preferred)) preferred = "Ctrl+Shift+U";
        string[] fallbacks = ParseStringArray(Environment.GetEnvironmentVariable("PWC_SHOT_FALLBACKS") ?? "[]");
        List<string> candidates = new List<string>();
        candidates.Add(preferred);
        foreach (string f in fallbacks) if (f != preferred) candidates.Add(f);

        ListenerForm listener = new ListenerForm();
        listener.FormBorderStyle = FormBorderStyle.None;
        listener.StartPosition = FormStartPosition.Manual;
        listener.Location = new Point(-32000, -32000);
        listener.Size = new Size(1, 1);
        listener.Opacity = 0;
        listener.ShowInTaskbar = false;
        listener.Show();
        listener.OnHotkey = delegate { OnHotkeyPressed(); };

        string actual = null;
        foreach (string c in candidates)
        {
            uint mods; uint vk;
            if (!TryParseHotkey(c, out mods, out vk)) continue;
            if (RegisterHotKey(listener.Handle, HOTKEY_ID, mods, vk)) { actual = c; break; }
        }
        if (actual == null)
        {
            EmitStatus(false, "热键注册失败：所有候选键都被占用");
            listener.Close();
            return 1;
        }
        uiForm = listener;
        StartPipeServer();
        EmitStatus(true, actual);
        Application.Run(listener);
        try { UnregisterHotKey(listener.Handle, HOTKEY_ID); } catch { }
        return 0;
    }

    // 用线程池 Timer 而非 WinForms Timer：即便 UI 线程卡在框选遮罩或 HTTP 上传里，父进程死了也照样自杀，不留孤儿。
    static void StartParentWatch()
    {
        int parent = 0;
        if (!int.TryParse(Environment.GetEnvironmentVariable("PWC_SHOT_PARENT") ?? "", out parent) || parent <= 0) return;
        parentWatchTimer = new System.Threading.Timer(delegate
        {
            bool alive = false;
            try { Process p = Process.GetProcessById(parent); alive = !p.HasExited; } catch { alive = false; }
            if (!alive)
            {
                try { if (parentWatchTimer != null) parentWatchTimer.Dispose(); } catch { }
                try { Application.Exit(); } catch { }
                try { Process.GetCurrentProcess().Kill(); } catch { }
                Environment.Exit(0);
            }
        }, null, 1500, 1500);
    }

    // 命名管道服务跑在独立后台 STA 线程（不卡 UI 线程上的框选窗），收到 capture 用 BeginInvoke 切回 UI 线程。
    static void StartPipeServer()
    {
        if (pipeName.Length == 0) return;
        string pipeShort = pipeName.StartsWith(@"\\.\pipe\") ? pipeName.Substring(9) : pipeName;
        Thread t = new Thread(delegate()
        {
            while (true)
            {
                try
                {
                    using (NamedPipeServerStream server = new NamedPipeServerStream(pipeShort, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.None))
                    {
                        server.WaitForConnection();
                        byte[] buf = new byte[64];
                        int n = 0;
                        try { n = server.Read(buf, 0, buf.Length); } catch { }
                        string text = n > 0 ? Encoding.UTF8.GetString(buf, 0, n) : "";
                        bool ok = true;
                        if (text.IndexOf("capture", StringComparison.OrdinalIgnoreCase) >= 0)
                        {
                            Form f = uiForm;
                            if (f == null || f.IsDisposed) ok = false;
                            else
                            {
                                try
                                {
                                    f.BeginInvoke(new MethodInvoker(delegate
                                    {
                                        try { OnHotkeyPressed(); } catch (Exception ex) { Console.Error.WriteLine("截屏问助手：" + ex.Message); }
                                    }));
                                }
                                catch { ok = false; }
                            }
                        }
                        try
                        {
                            byte[] reply = Encoding.UTF8.GetBytes(ok ? "ok" : "err");
                            if (server.IsConnected) { server.Write(reply, 0, reply.Length); server.Flush(); server.WaitForPipeDrain(); }
                        }
                        catch { }
                    }
                }
                catch { Thread.Sleep(200); }
            }
        });
        t.IsBackground = true;
        t.SetApartmentState(ApartmentState.STA);
        t.Start();
    }

    static void OnHotkeyPressed()
    {
        if (capturing) return;
        if (promptPicking) { ActivateExistingPicker(); return; }
        RunInteractive(false);
    }

    // 返回 0 表示流程正常收尾（截到并上传，或用户 Esc / 右键取消）；非 0 表示出错。
    static int RunInteractive(bool waitForExit)
    {
        if (capturing) return 0;
        capturing = true;
        overlays = new List<OverlayForm>();
        Screen[] screens = Screen.AllScreens;
        foreach (Screen s in screens)
        {
            Bitmap full = CaptureScreen(s.Bounds);
            if (full == null) continue;
            overlays.Add(new OverlayForm(s.Bounds, full));
        }
        if (overlays.Count == 0)
        {
            capturing = false;
            Console.Error.WriteLine("截屏问助手：没有可截的屏幕");
            if (waitForExit) return 1;
            EmitEvent("capture-error", "没有可截的屏幕（桌面可能已锁屏）");
            return 0;
        }
        foreach (OverlayForm f in overlays) f.Show();
        Point cur = Cursor.Position;
        foreach (OverlayForm f in overlays)
        {
            if (f.Bounds.Contains(cur)) { f.Activate(); f.Focus(); break; }
        }
        if (!waitForExit) return 0;
        Application.Run(new ApplicationContext());
        return oneShotExit;
    }

    static void CompleteCapture(OverlayForm source, Rectangle localSel)
    {
        if (!capturing) return;
        capturing = false;
        Rectangle crop = localSel;
        crop.Intersect(new Rectangle(0, 0, source.FullBitmap.Width, source.FullBitmap.Height));
        Bitmap cropped = null;
        if (crop.Width >= 1 && crop.Height >= 1)
        {
            cropped = new Bitmap(crop.Width, crop.Height, PixelFormat.Format24bppRgb);
            using (Graphics g = Graphics.FromImage(cropped))
            {
                g.DrawImage(source.FullBitmap, new Rectangle(0, 0, crop.Width, crop.Height), crop, GraphicsUnit.Pixel);
            }
        }
        CloseOverlays();
        try
        {
            if (cropped != null)
            {
                string chosenPrompt = null;
                bool pickCancelled = false;
                promptPicking = true;
                try
                {
                    PromptsReply pr = FetchPrompts();
                    if (pr.Ok && pr.PickPrompt)
                    {
                        chosenPrompt = RunPromptPicker(pr.Prompts);
                        if (chosenPrompt == null) pickCancelled = true; // 用户在选词窗取消：不上传
                    }
                }
                finally { promptPicking = false; }
                if (!pickCancelled)
                {
                    byte[] jpeg = EncodeJpeg(cropped);
                    bool focus = Upload(jpeg, chosenPrompt);
                    if (focus && !FocusBrowserWindow()) UploadFocusMiss();
                }
            }
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine("截屏问助手：" + ex.Message);
            EmitEvent("capture-error", ex.Message);
            oneShotExit = 1;
        }
        finally
        {
            if (cropped != null) cropped.Dispose();
            // 无论上传成功还是选词取消都必须释放一次性消息循环，否则残留进程吞掉后续「试一下」。
            if (oneShot) Application.ExitThread();
        }
    }

    static void CancelCapture()
    {
        if (!capturing) return;
        capturing = false;
        CloseOverlays();
        if (oneShot) { oneShotExit = 0; Application.ExitThread(); }
    }

    static void CloseOverlays()
    {
        List<OverlayForm> list = overlays;
        overlays = new List<OverlayForm>();
        foreach (OverlayForm f in list)
        {
            try { f.Close(); f.Dispose(); } catch { }
        }
    }

    static int RunRect(string rect)
    {
        string[] parts = rect.Split(',');
        if (parts.Length != 4) { Console.Error.WriteLine("截屏问助手：-Rect 需要 x,y,w,h"); return 1; }
        int x; int y; int w; int h;
        if (!int.TryParse(parts[0].Trim(), out x) || !int.TryParse(parts[1].Trim(), out y) ||
            !int.TryParse(parts[2].Trim(), out w) || !int.TryParse(parts[3].Trim(), out h) || w <= 0 || h <= 0)
        {
            Console.Error.WriteLine("截屏问助手：-Rect 参数非法");
            return 1;
        }
        using (Bitmap bmp = CaptureScreen(new Rectangle(x, y, w, h)))
        {
            if (bmp == null)
            {
                EmitEvent("capture-error", "截取屏幕失败（桌面可能已锁屏）");
                return 1;
            }
            try
            {
                byte[] jpeg = EncodeJpeg(bmp);
                bool focus = Upload(jpeg);
                if (focus && !FocusBrowserWindow()) UploadFocusMiss();
                Console.WriteLine("PWC_SHOT_RESULT {\"ok\":true,\"width\":" + lastJpegW + ",\"height\":" + lastJpegH + ",\"bytes\":" + jpeg.Length + "}");
                Console.Out.Flush();
                return 0;
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("截屏问助手：" + ex.Message);
                EmitEvent("capture-error", ex.Message);
                return 1;
            }
        }
    }

    static Bitmap CaptureScreen(Rectangle bounds)
    {
        try
        {
            Bitmap bmp = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format32bppArgb);
            using (Graphics g = Graphics.FromImage(bmp))
            {
                g.CopyFromScreen(bounds.Left, bounds.Top, 0, 0, bounds.Size, CopyPixelOperation.SourceCopy);
            }
            return bmp;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine("截屏问助手：" + ex.Message);
            return null;
        }
    }

    static byte[] EncodeJpeg(Bitmap source)
    {
        int w = source.Width;
        int h = source.Height;
        double scale = Math.Min(1.0, (double)MAX_EDGE / (double)Math.Max(w, h));
        int nw = Math.Max(1, (int)Math.Round(w * scale));
        int nh = Math.Max(1, (int)Math.Round(h * scale));
        lastJpegW = nw;
        lastJpegH = nh;
        if (nw == w && nh == h) return SaveJpeg(source);
        using (Bitmap resized = new Bitmap(nw, nh, PixelFormat.Format24bppRgb))
        {
            using (Graphics g = Graphics.FromImage(resized))
            {
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                g.DrawImage(source, new Rectangle(0, 0, nw, nh));
            }
            return SaveJpeg(resized);
        }
    }

    static byte[] SaveJpeg(Bitmap bmp)
    {
        ImageCodecInfo jpeg = null;
        foreach (ImageCodecInfo codec in ImageCodecInfo.GetImageEncoders())
        {
            if (codec.FormatID == ImageFormat.Jpeg.Guid) { jpeg = codec; break; }
        }
        EncoderParameters ep = new EncoderParameters(1);
        ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, JPEG_QUALITY);
        using (MemoryStream ms = new MemoryStream())
        {
            if (jpeg != null) bmp.Save(ms, jpeg, ep); else bmp.Save(ms, ImageFormat.Jpeg);
            return ms.ToArray();
        }
    }

    static bool Upload(byte[] jpeg, string prompt = null)
    {
        string url = "http://127.0.0.1:" + port + "/api/scratch-shot/capture";
        string payload = "{\"image\":{\"data\":\"" + Convert.ToBase64String(jpeg) + "\",\"mimeType\":\"image/jpeg\"}" +
            (prompt != null ? ",\"prompt\":\"" + JsonEscape(prompt) + "\"" : "") + "}";
        HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
        req.Method = "POST";
        req.ContentType = "application/json";
        req.Timeout = 20000;
        req.ReadWriteTimeout = 20000;
        req.Proxy = null;
        req.Headers["x-pwc-shot-token"] = token;
        byte[] body = Encoding.UTF8.GetBytes(payload);
        req.ContentLength = body.Length;
        using (Stream s = req.GetRequestStream()) s.Write(body, 0, body.Length);
        try
        {
            using (WebResponse resp = req.GetResponse())
            using (StreamReader r = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
            {
                string text = r.ReadToEnd();
                if (!System.Text.RegularExpressions.Regex.IsMatch(text, "\"ok\"\\s*:\\s*true"))
                {
                    string msg = ExtractJsonText(text);
                    throw new Exception("桥拒绝了截图" + (msg.Length > 0 ? "：" + msg : "：" + ShortBody(text)));
                }
                return System.Text.RegularExpressions.Regex.IsMatch(text, "\"focus\"\\s*:\\s*true");
            }
        }
        catch (WebException wex)
        {
            int statusCode = wex.Response is HttpWebResponse ? (int)((HttpWebResponse)wex.Response).StatusCode : 0;
            string detail = ReadWebErrorDetail(wex);
            throw new Exception("上传被拒绝（HTTP " + statusCode + "）" + (detail.Length > 0 ? "：" + detail : ""));
        }
    }

    static bool UploadFocusMiss()
    {
        try
        {
            string url = "http://127.0.0.1:" + port + "/api/scratch-shot/focus-miss";
            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
            req.Method = "POST";
            req.ContentLength = 0;
            req.Timeout = 5000;
            req.ReadWriteTimeout = 5000;
            req.Proxy = null;
            req.Headers["x-pwc-shot-token"] = token;
            using (WebResponse resp = req.GetResponse()) { return true; }
        }
        catch { return false; }
    }

    static bool IsBrowserWindow(IntPtr hWnd)
    {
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
        string t = raw.Trim();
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

    static bool IsPiPageWindow(IntPtr hWnd)
    {
        if (!IsWindowVisible(hWnd) || !IsBrowserWindow(hWnd)) return false;
        StringBuilder sb = new StringBuilder(512);
        GetWindowText(hWnd, sb, sb.Capacity);
        string want = focusTitle.Trim();
        string title = StripBrowserSuffix(sb.ToString());
        if (want.Length > 0 && title.StartsWith(want, StringComparison.OrdinalIgnoreCase)) return true;
        return title == "pi" || title.EndsWith(" · pi", StringComparison.Ordinal) || title.EndsWith("· pi", StringComparison.Ordinal);
    }

    static bool FocusBrowserWindow()
    {
        IntPtr found = IntPtr.Zero;
        EnumWindows(delegate(IntPtr hWnd, IntPtr lParam)
        {
            if (IsPiPageWindow(hWnd))
            {
                found = hWnd;
                return false;
            }
            return true;
        }, IntPtr.Zero);
        if (found == IntPtr.Zero) return false;
        return BringToFront(found);
    }

    static bool BringToFront(IntPtr found)
    {
        if (IsIconic(found)) ShowWindow(found, SW_RESTORE);
        BringWindowToTop(found);
        SetForegroundWindow(found);
        return true;
    }

    static string[] ParseStringArray(string json)
    {
        List<string> list = new List<string>();
        if (string.IsNullOrEmpty(json)) return list.ToArray();
        int i = 0;
        while (i < json.Length)
        {
            int q1 = json.IndexOf('"', i);
            if (q1 < 0) break;
            int q2 = json.IndexOf('"', q1 + 1);
            if (q2 < 0) break;
            list.Add(json.Substring(q1 + 1, q2 - q1 - 1));
            i = q2 + 1;
        }
        return list.ToArray();
    }

    static bool TryParseHotkey(string combo, out uint mods, out uint vk)
    {
        mods = 0; vk = 0;
        if (string.IsNullOrEmpty(combo)) return false;
        string[] parts = combo.Split('+');
        uint m = 0; uint key = 0; int keys = 0;
        foreach (string raw in parts)
        {
            string p = raw.Trim().ToLowerInvariant();
            if (p == "ctrl" || p == "control") m |= MOD_CONTROL;
            else if (p == "alt") m |= MOD_ALT;
            else if (p == "shift") m |= MOD_SHIFT;
            else if (p == "win" || p == "meta") m |= MOD_WIN;
            else { key = KeyToVk(p); if (key == 0) return false; keys++; }
        }
        if (keys != 1 || m == 0) return false;
        mods = m; vk = key;
        return true;
    }

    static uint KeyToVk(string p)
    {
        if (p.Length == 1)
        {
            char c = p[0];
            if (c >= 'a' && c <= 'z') return (uint)(c - 'a' + 'A');
            if (c >= '0' && c <= '9') return (uint)c;
        }
        if (p.Length == 1 && p[0] == (char)96) return 0xC0;
        if (p.Length >= 2 && p[0] == 'f')
        {
            int n;
            if (int.TryParse(p.Substring(1), out n) && n >= 1 && n <= 24) return (uint)(0x70 + n - 1);
        }
        switch (p)
        {
            case "space": return 0x20;
            case "up": return 0x26;
            case "down": return 0x28;
            case "left": return 0x25;
            case "right": return 0x27;
            case "home": return 0x24;
            case "end": return 0x23;
            case "pageup": return 0x21;
            case "pagedown": return 0x22;
            case "insert": return 0x2D;
            case "delete": return 0x2E;
            case ",": return 0xBC;
            case ".": return 0xBE;
            case "/": return 0xBF;
            case ";": return 0xBA;
            case "'": return 0xDE;
            case "[": return 0xDB;
            case "]": return 0xDD;
            case "\\": return 0xDC;
            case "-": return 0xBD;
            case "=": return 0xBB;
        }
        return 0;
    }

    static void EmitStatus(bool ready, string text)
    {
        string json = ready
            ? "{\"ready\":true,\"hotkey\":\"" + JsonEscape(text) + "\"}"
            : "{\"ready\":false,\"error\":\"" + JsonEscape(text) + "\"}";
        Console.WriteLine("PWC_SHOT_STATUS " + json);
        Console.Out.Flush();
    }

    static void EmitEvent(string kind, string message)
    {
        Console.WriteLine("PWC_SHOT_EVENT {\"type\":\"" + JsonEscape(kind) + "\",\"message\":\"" + JsonEscape(message) + "\"}");
        Console.Out.Flush();
    }

    static string ShortBody(string text)
    {
        string v = (text ?? "").Trim();
        return v.Length > 160 ? v.Substring(0, 160) : v;
    }

    static string ExtractJsonText(string json)
    {
        if (string.IsNullOrEmpty(json)) return "";
        System.Text.RegularExpressions.Match m = System.Text.RegularExpressions.Regex.Match(
            json, "\"text\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"");
        if (!m.Success) return "";
        return m.Groups[1].Value.Replace("\\\"", "\"").Replace("\\\\", "\\");
    }

    static string ReadWebErrorDetail(WebException wex)
    {
        try
        {
            if (wex.Response == null) return ShortBody(wex.Message);
            using (Stream s = wex.Response.GetResponseStream())
            {
                if (s == null) return ShortBody(wex.Message);
                using (StreamReader r = new StreamReader(s, Encoding.UTF8))
                {
                    string body = r.ReadToEnd();
                    string extracted = ExtractJsonText(body);
                    return extracted.Length > 0 ? extracted : ShortBody(body);
                }
            }
        }
        catch { return ShortBody(wex.Message); }
    }

    static string JsonEscape(string s)
    {
        string v = s ?? "";
        v = v.Replace("\\", "\\\\");
        v = v.Replace("\"", "\\\"");
        v = v.Replace("\r", " ");
        v = v.Replace("\n", " ");
        return v;
    }

    class ListenerForm : Form
    {
        public Action OnHotkey;
        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_HOTKEY && m.WParam.ToInt32() == HOTKEY_ID)
            {
                if (OnHotkey != null) OnHotkey();
                return;
            }
            base.WndProc(ref m);
        }
    }

    class OverlayForm : Form
    {
        public Bitmap FullBitmap;
        bool dragging = false;
        int anchorX = 0;
        int anchorY = 0;
        Rectangle sel = Rectangle.Empty;

        public OverlayForm(Rectangle bounds, Bitmap full)
        {
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            Bounds = bounds;
            TopMost = true;
            ShowInTaskbar = false;
            KeyPreview = true;
            Cursor = Cursors.Cross;
            DoubleBuffered = true;
            SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint, true);
            FullBitmap = full;
        }

        protected override void OnPaintBackground(PaintEventArgs e)
        {
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.DrawImage(FullBitmap, 0, 0, ClientSize.Width, ClientSize.Height);
            using (SolidBrush dim = new SolidBrush(Color.FromArgb(120, 0, 0, 0)))
            {
                g.FillRectangle(dim, ClientRectangle);
            }
            if (sel.Width > 0 && sel.Height > 0)
            {
                g.DrawImage(FullBitmap, sel, sel, GraphicsUnit.Pixel);
                using (Pen pen = new Pen(Color.FromArgb(0, 122, 255), 2))
                {
                    g.DrawRectangle(pen, sel.X, sel.Y, sel.Width, sel.Height);
                }
            }
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Right) { CancelCapture(); return; }
            if (e.Button != MouseButtons.Left) return;
            Activate();
            dragging = true;
            anchorX = Math.Min(Math.Max(0, e.X), ClientSize.Width);
            anchorY = Math.Min(Math.Max(0, e.Y), ClientSize.Height);
            sel = new Rectangle(anchorX, anchorY, 0, 0);
            Invalidate();
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            if (!dragging) return;
            int x = Math.Min(Math.Max(0, e.X), ClientSize.Width);
            int y = Math.Min(Math.Max(0, e.Y), ClientSize.Height);
            int left = Math.Min(anchorX, x);
            int top = Math.Min(anchorY, y);
            sel = new Rectangle(left, top, Math.Abs(x - anchorX), Math.Abs(y - anchorY));
            Invalidate();
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            if (!dragging) return;
            dragging = false;
            if (sel.Width >= 4 && sel.Height >= 4) CompleteCapture(this, sel);
            else { sel = Rectangle.Empty; Invalidate(); }
        }

        protected override void OnKeyDown(KeyEventArgs e)
        {
            if (e.KeyCode == Keys.Escape) { CancelCapture(); e.Handled = true; }
        }

        protected override void SetVisibleCore(bool value)
        {
            base.SetVisibleCore(value);
            if (value) EnsureFormVisible(this);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && FullBitmap != null) { FullBitmap.Dispose(); FullBitmap = null; }
            base.Dispose(disposing);
        }
    }
${SCRATCH_PICKER_CSHARP}
}
'@
try {
  Add-Type -TypeDefinition $code -ReferencedAssemblies System.Windows.Forms, System.Drawing, System.Runtime.Serialization, System.Xml
  $rc = [PwcShot]::Run([bool]$CaptureNow.IsPresent, $Rect)
  exit $rc
} catch {
  $msg = ($_.Exception.Message -replace '\s+', ' ').Trim() -replace '"', "'"
  Write-Output ('PWC_SHOT_STATUS {"ready":false,"error":"' + $msg + '"}')
  exit 1
}
`;
