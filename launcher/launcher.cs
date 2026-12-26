// pi-web-client.exe 的入口：找仓库、跑 node 脚本、单实例。窗口与托盘在 window.cs，图标在 tray-icon.cs。
// 端口 / 配置 / 等就绪都在 scripts/launch.mjs，停机在 scripts/stop.mjs。
// 用系统自带的 csc（C# 5）编译，别写更新的语法。编译：npm run build:exe
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;

static class Launcher
{
    public const string Title = "pi-web-client";
    public static string Root;

    [DllImport("user32.dll")]
    static extern bool SetProcessDPIAware();

    [STAThread]
    static int Main(string[] args)
    {
        SetProcessDPIAware();
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Root = FindRoot();
        if (Root == null)
            return Fail("找不到 scripts\\launch.mjs。\n\n这个 exe 要放在 pi-web-client 仓库目录里；想从桌面启动，请建快捷方式。");
        // WebView2 的托管 DLL 放在 launcher\lib，不在 exe 旁边。
        AppDomain.CurrentDomain.AssemblyResolve += (s, e) =>
        {
            string file = Path.Combine(LibDir, new AssemblyName(e.Name).Name + ".dll");
            return File.Exists(file) ? Assembly.LoadFrom(file) : null;
        };

        try
        {
            if (Has(args, "--stop")) { RunNode("stop.mjs"); return 0; }
            if (Has(args, "--passphrase")) return ShowPassphrase();
            if (Has(args, "--no-window")) { Service.Start(); return 0; }
        }
        catch (LaunchException e) { return Fail(e.Message); }

        bool first;
        using (var mutex = new Mutex(true, InstanceName("window"), out first))
        using (var show = new EventWaitHandle(false, EventResetMode.AutoReset, InstanceName("show")))
        {
            // 已经有一份在（可能缩在托盘里）：叫它出来，自己退。
            if (!first) { show.Set(); return 0; }
            Application.Run(new MainWindow(show));
            GC.KeepAlive(mutex);
        }
        return 0;
    }

    public static string LibDir { get { return Path.Combine(Root, "launcher", "lib"); } }

    static bool Has(string[] args, string name) { return Array.IndexOf(args, name) >= 0; }

    static int Fail(string message)
    {
        MessageBox.Show(message, Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
        return 1;
    }

    // 换了端口或状态目录就是另一个实例，不该互相顶掉。
    static string InstanceName(string kind)
    {
        string key = Environment.GetEnvironmentVariable("PI_WEB_PORT") + "|" + Environment.GetEnvironmentVariable("PI_WEB_STATE");
        using (var sha = SHA256.Create())
            return "Local\\pi-web-client-" + kind + "-" + BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(key)), 0, 6);
    }

    static string FindRoot()
    {
        for (var dir = new DirectoryInfo(AppDomain.CurrentDomain.BaseDirectory); dir != null; dir = dir.Parent)
            if (File.Exists(Path.Combine(dir.FullName, "scripts", "launch.mjs"))) return dir.FullName;
        return null;
    }

    static int ShowPassphrase()
    {
        string pass = Service.Start().Passphrase;
        if (pass == "") return Fail("状态目录里没有 passphrase.txt，读不到口令。");
        var answer = MessageBox.Show("登录口令：\n\n" + pass + "\n\n点「确定」复制。", Title,
            MessageBoxButtons.OKCancel, MessageBoxIcon.Information);
        if (answer == DialogResult.OK) Clipboard.SetText(pass);
        return 0;
    }

    /// <summary>跑 scripts 下的脚本，返回输出；失败时把输出当错误原因抛出来。`@ ` 开头的行是进度，只交给 progress。</summary>
    public static string RunNode(string script, Action<string> progress = null)
    {
        var info = new ProcessStartInfo("node.exe", "\"" + Path.Combine(Root, "scripts", script) + "\"");
        info.WorkingDirectory = Root;
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        info.RedirectStandardOutput = true;
        info.RedirectStandardError = true;
        info.StandardOutputEncoding = Encoding.UTF8;
        info.StandardErrorEncoding = Encoding.UTF8;
        // 同时起两份会抢端口：后来的等前一份起完，再走「已经在跑」那条路。
        using (var mutex = new Mutex(false, InstanceName("node")))
        using (var p = new Process())
        {
            try { mutex.WaitOne(TimeSpan.FromMinutes(30)); }
            catch (AbandonedMutexException) { }
            try
            {
                var text = new StringBuilder();
                DataReceivedEventHandler add = (s, e) =>
                {
                    if (e.Data == null) return;
                    if (!e.Data.StartsWith("@ ")) lock (text) text.AppendLine(e.Data);
                    else if (progress != null) progress(e.Data.Substring(2));
                };
                p.StartInfo = info;
                p.OutputDataReceived += add;
                p.ErrorDataReceived += add;
                p.Start();
                p.BeginOutputReadLine();
                p.BeginErrorReadLine();
                p.WaitForExit();
                string output = text.ToString().Trim();
                if (p.ExitCode != 0) throw new LaunchException(output);
                return output;
            }
            catch (Win32Exception)
            {
                throw new LaunchException("找不到 node.exe。\n\n请先安装 Node.js 22.19 或更高版本，并确认它在 PATH 里。");
            }
            finally
            {
                try { mutex.ReleaseMutex(); } catch (ApplicationException) { }
            }
        }
    }
}

class LaunchException : Exception
{
    public LaunchException(string message) : base(message) { }
}
