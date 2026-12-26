// pi-web-client.exe：双击启动。这里只有「找仓库、跑 node、弹错误框、开窗口」，
// 端口 / 配置 / 等就绪都在 scripts/launch.mjs，停机在 scripts/stop.mjs。
// 用系统自带的 csc（C# 5）编译，别写更新的语法。编译：npm run build:exe
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;
using System.Windows.Forms;

static class Launcher
{
    const string Title = "pi-web-client";

    [STAThread]
    static int Main(string[] args)
    {
        bool stop = Array.IndexOf(args, "--stop") >= 0;
        // 连点两下时让第二个等第一个起完，再走「已经在跑」那条路，免得两份抢端口。
        using (var mutex = new Mutex(false, "Local\\pi-web-client-launcher"))
        {
            try { mutex.WaitOne(TimeSpan.FromSeconds(90)); }
            catch (AbandonedMutexException) { }
            try
            {
                string root = FindRoot();
                if (root == null)
                    return Fail("找不到 scripts\\launch.mjs。\n\n这个 exe 要放在 pi-web-client 仓库目录里；想从桌面启动，请建快捷方式。");
                string output;
                int code = RunNode(root, stop ? "stop.mjs" : "launch.mjs", args, out output);
                if (code != 0) return Fail(output);
                if (stop) return 0;
                // 第一行是网址，第二行（可能没有）是要给人看的口令。
                string[] lines = output.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries);
                if (lines.Length > 1) ShowPassphrase(lines[1]);
                else if (Array.IndexOf(args, "--passphrase") >= 0)
                    return Fail("状态目录里没有 passphrase.txt，读不到口令。");
                if (Array.IndexOf(args, "--no-window") < 0) OpenWindow(lines[0]);
                return 0;
            }
            catch (Win32Exception)
            {
                return Fail("找不到 node.exe。\n\n请先安装 Node.js 22.19 或更高版本，并确认它在 PATH 里。");
            }
        }
    }

    static int Fail(string message)
    {
        MessageBox.Show(message, Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
        return 1;
    }

    // 先弹框再开窗口：反过来的话框会被浏览器盖住。
    static void ShowPassphrase(string pass)
    {
        var answer = MessageBox.Show(
            "登录口令：\n\n" + pass + "\n\n点「确定」复制，然后在登录页粘贴。\n以后想再看：pi-web-client.exe --passphrase",
            Title, MessageBoxButtons.OKCancel, MessageBoxIcon.Information);
        if (answer == DialogResult.OK) Clipboard.SetText(pass);
    }

    static string FindRoot()
    {
        for (var dir = new DirectoryInfo(AppDomain.CurrentDomain.BaseDirectory); dir != null; dir = dir.Parent)
            if (File.Exists(Path.Combine(dir.FullName, "scripts", "launch.mjs"))) return dir.FullName;
        return null;
    }

    static int RunNode(string root, string script, string[] args, out string output)
    {
        var info = new ProcessStartInfo("node.exe", "\"" + Path.Combine(root, "scripts", script) + "\" " + string.Join(" ", args));
        info.WorkingDirectory = root;
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        info.RedirectStandardOutput = true;
        info.RedirectStandardError = true;
        info.StandardOutputEncoding = Encoding.UTF8;
        info.StandardErrorEncoding = Encoding.UTF8;
        using (var p = new Process())
        {
            var text = new StringBuilder();
            DataReceivedEventHandler add = (s, e) => { if (e.Data != null) lock (text) text.AppendLine(e.Data); };
            p.StartInfo = info;
            p.OutputDataReceived += add;
            p.ErrorDataReceived += add;
            p.Start();
            p.BeginOutputReadLine();
            p.BeginErrorReadLine();
            p.WaitForExit();
            output = text.ToString().Trim();
            return p.ExitCode;
        }
    }

    // Edge 的 --app 窗口没有地址栏和标签页；没装 Edge 就交给默认浏览器。
    static void OpenWindow(string url)
    {
        try { Process.Start("msedge.exe", "--app=" + url); }
        catch (Win32Exception) { Process.Start(url); }
    }
}
