// 主窗口：WebView2 装着网页，关闭时可缩进托盘。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

class MainWindow : Form
{
    const int PollMs = 3000;
    /// <summary>热部署、重启会短暂断开，连着几次问不到才算停了。</summary>
    const int OfflineAfter = 4;

    readonly Label status = new Label { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter, ForeColor = Color.Gray };
    readonly System.Windows.Forms.Timer poll = new System.Windows.Forms.Timer { Interval = PollMs };
    readonly RegisteredWaitHandle showWait;
    readonly TrayIcon tray;
    WebView2 web;
    Service service;
    Dictionary<string, bool> turns = new Dictionary<string, bool>();
    int misses;
    bool starting, polling, exiting, pageReady;

    [DllImport("user32.dll")]
    static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")]
    static extern bool FlashWindow(IntPtr window, bool invert);

    public MainWindow(EventWaitHandle show)
    {
        Text = Launcher.Title;
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        var area = Screen.PrimaryScreen.WorkingArea;
        Size = new Size(Math.Min(area.Width, area.Width * 4 / 5), Math.Min(area.Height, area.Height * 9 / 10));
        status.Font = new Font("Microsoft YaHei UI", 12);
        Controls.Add(status);

        var menu = new ContextMenuStrip();
        menu.Items.Add("打开", null, (s, e) => Open());
        menu.Items.Add("关闭窗口时重新询问", null, (s, e) => SaveCloseChoice(""));
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("退出（服务继续运行）", null, (s, e) => Quit(false));
        menu.Items.Add("停止服务并退出", null, (s, e) => Quit(true));
        using (var full = Icon.ExtractAssociatedIcon(Application.ExecutablePath))
            tray = new TrayIcon((Icon)full.Clone(), menu, Open);

        IntPtr force = Handle; // 先建句柄，后面 BeginInvoke 才有得投
        showWait = ThreadPool.RegisterWaitForSingleObject(show, (s, t) => BeginInvoke(new Action(Open)), null, -1, false);
        poll.Tick += async (s, e) => await Poll();
        Load += async (s, e) => await Connect();
        Activated += (s, e) => Seen();
        Resize += (s, e) => SyncPageVisible();
    }

    // ---------------------------------------------------------------- 起服务、装页面

    async Task Connect()
    {
        if (starting) return;
        starting = true;
        status.Text = "正在启动服务…";
        status.Visible = true;
        pageReady = false;
        SyncPageVisible();
        try
        {
            service = await Task.Run(() => Service.Start(ShowProgress));
            if (web == null) await CreateWeb();
            else web.CoreWebView2.Navigate(service.Url);
            pageReady = true;
            SyncPageVisible();
            status.Visible = false;
            misses = 0;
            tray.Offline = false;
            tray.Paint();
            poll.Start();
        }
        catch (LaunchException e) { status.Text = e.Message + "\n\n从右下角图标点「打开」重试。"; }
        catch (WebView2RuntimeNotFoundException)
        {
            status.Text = "这台电脑没有 WebView2 运行时，已改用浏览器打开。\n\n" + service.Url;
            Process.Start(service.Url);
        }
        finally { starting = false; }
    }

    // 从读输出的线程上来，窗口可能已经关了。
    void ShowProgress(string text)
    {
        try { BeginInvoke(new Action(() => status.Text = text)); }
        catch (InvalidOperationException) { }
    }

    async Task CreateWeb()
    {
        CoreWebView2Environment.SetLoaderDllFolderPath(Launcher.LibDir);
        var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(service.StateDir, "webview2"),
            // 缩在托盘里页面算后台，默认几分钟后定时器降到一分钟一次，轮询类的提醒会迟到。
            new CoreWebView2EnvironmentOptions("--disable-background-timer-throttling --disable-features=IntensiveWakeUpThrottling"));
        var view = new WebView2 { Dock = DockStyle.Fill, Visible = false };
        Controls.Add(view);
        try { await view.EnsureCoreWebView2Async(env); }
        catch { Controls.Remove(view); view.Dispose(); throw; }
        web = view;
        var core = web.CoreWebView2;

        await SignIn(core);
        await core.Profile.SetPermissionStateAsync(CoreWebView2PermissionKind.Notifications, service.Url, CoreWebView2PermissionState.Allow);
        core.DocumentTitleChanged += (s, e) => TitleChanged(core.DocumentTitle);
        core.NotificationReceived += (s, e) =>
        {
            e.Handled = true;
            var note = e.Notification;
            note.ReportShown();
            // 转告网页「被点了」，由它自己打开对应的会话。
            Alert(note.Title, note.Body, () => note.ReportClicked());
        };
        // 站外链接交给默认浏览器；自己的页面（内网通等）照旧开新窗口。
        core.NewWindowRequested += (s, e) => { if (IsExternal(e.Uri)) { e.Handled = true; Process.Start(e.Uri); } };
        core.NavigationStarting += (s, e) => { if (IsExternal(e.Uri)) { e.Cancel = true; Process.Start(e.Uri); } };
        core.Navigate(service.Url);
    }

    /// <summary>口令文件就在本机、同一个用户读得到，替人登录，免得再抄一遍。</summary>
    async Task SignIn(CoreWebView2 core)
    {
        foreach (var c in await core.CookieManager.GetCookiesAsync(service.Url))
            if (c.Name.StartsWith("pwc")) return;
        string[] pair = await Task.Run(() => service.Login());
        if (pair == null) return;
        var cookie = core.CookieManager.CreateCookie(pair[0], pair[1], new Uri(service.Url).Host, "/");
        cookie.IsHttpOnly = true;
        cookie.SameSite = CoreWebView2CookieSameSiteKind.Lax;
        cookie.Expires = DateTime.Now.AddDays(30);
        core.CookieManager.AddOrUpdateCookie(cookie);
    }

    bool IsExternal(string uri)
    {
        Uri u;
        return Uri.TryCreate(uri, UriKind.Absolute, out u) && (u.Scheme == "http" || u.Scheme == "https")
            && u.GetLeftPart(UriPartial.Authority) != new Uri(service.Url).GetLeftPart(UriPartial.Authority);
    }

    // ---------------------------------------------------------------- 状态与提醒

    bool Watching { get { return Visible && WindowState != FormWindowState.Minimized && GetForegroundWindow() == Handle; } }

    // 页面标题的「(2) 」前缀就是待回答 + 待审批的件数（web/src/window-title.ts）。
    void TitleChanged(string title)
    {
        Text = title;
        var m = Regex.Match(title, @"^\((\d+)\) (.*)$");
        int count = m.Success ? int.Parse(m.Groups[1].Value) : 0;
        bool more = count > tray.Pending;
        tray.Pending = count;
        if (count == 0) tray.StopBlink();
        tray.Paint();
        if (more) Alert(count + " 件事等你处理", "有会话在等你回答或批准。");
    }

    void Alert(string title, string body, Action clicked = null)
    {
        if (Watching) return;
        tray.Notify(title, body, clicked);
        tray.StartBlink();
        if (Visible) FlashWindow(Handle, true);
    }

    void Seen()
    {
        tray.Unread = false;
        tray.StopBlink();
    }

    async Task Poll()
    {
        if (polling || starting) return;
        polling = true;
        var now = await Task.Run(() => service.Turns());
        polling = false;
        if (exiting || starting) return;
        if (now == null)
        {
            if (++misses == OfflineAfter)
            {
                tray.Offline = true;
                tray.Running = false;
                tray.StopBlink();
            }
            return;
        }
        misses = 0;
        tray.Offline = false;
        tray.Running = now.ContainsValue(true);
        bool finished = false;
        foreach (var t in turns)
        {
            bool active;
            if (t.Value && now.TryGetValue(t.Key, out active) && !active) finished = true;
        }
        turns = now;
        if (finished && !Watching)
        {
            tray.Unread = true;
            Alert("回复完成", "有一个会话跑完了，点这里查看。");
        }
        tray.Paint();
    }

    // ---------------------------------------------------------------- 打开、关闭、退出

    /// <summary>
    /// 网页拿 document.hidden 判断人在不在看（内网通的已读与提醒都靠它），所以窗口看不见时
    /// 必须把 WebView2 自己也设成不可见；只藏外层窗口它不知道，照样当成正在看。
    /// </summary>
    void SyncPageVisible()
    {
        if (web != null) web.Visible = pageReady && WindowState != FormWindowState.Minimized;
    }

    void HideToTray()
    {
        // 先藏里面的：外层先藏的话，WinForms 认为它已经不可见，不会再通知 WebView2。
        if (web != null) web.Visible = false;
        Hide();
    }

    async void Open()
    {
        if (exiting) return;
        Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        SyncPageVisible();
        Activate();
        SetForegroundWindow(Handle);
        Seen();
        if (tray.Offline || (web == null && !starting)) await Connect();
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        base.OnFormClosing(e);
        if (exiting || e.CloseReason != CloseReason.UserClosing) return;
        e.Cancel = true;
        string choice = LoadCloseChoice();
        if (choice == "")
        {
            using (var ask = new CloseDialog(Icon))
            {
                if (ask.ShowDialog(this) != DialogResult.OK) return;
                choice = ask.Choice;
                if (ask.Remember) SaveCloseChoice(choice);
            }
        }
        if (choice == "tray") HideToTray();
        // 在 FormClosing 里再 Close 会重入，等这次关闭取消完再退。
        else BeginInvoke(new Action(() => Quit(choice == "stop")));
    }

    async void Quit(bool stopService)
    {
        if (exiting) return;
        exiting = true;
        poll.Stop();
        Hide();
        try { if (stopService) await Task.Run(() => Launcher.RunNode("stop.mjs")); }
        catch (LaunchException e) { MessageBox.Show(e.Message, Launcher.Title, MessageBoxButtons.OK, MessageBoxIcon.Error); }
        Close();
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            // 不论退出原因（含关机 / WindowsShutDown 等非 UserClosing 直接关闭）都取消等待回调、释放定时器。
            showWait.Unregister(null);
            poll.Dispose();
            tray.Dispose();
        }
        base.Dispose(disposing);
    }

    string CloseChoiceFile { get { return service == null ? null : Path.Combine(service.StateDir, "launcher-close.txt"); } }

    string LoadCloseChoice()
    {
        try
        {
            string saved = CloseChoiceFile == null ? "" : File.ReadAllText(CloseChoiceFile).Trim();
            return saved == "tray" || saved == "exit" || saved == "stop" ? saved : "";
        }
        catch (IOException) { return ""; }
    }

    void SaveCloseChoice(string choice)
    {
        if (CloseChoiceFile != null) File.WriteAllText(CloseChoiceFile, choice);
    }
}

class CloseDialog : Form
{
    readonly CheckBox remember = new CheckBox { Text = "记住我的选择，不再询问", AutoSize = true, Margin = new Padding(3, 14, 3, 3) };
    readonly List<RadioButton> options = new List<RadioButton>();

    public string Choice { get { return (string)options.Find(o => o.Checked).Tag; } }
    public bool Remember { get { return remember.Checked; } }

    public CloseDialog(Icon icon)
    {
        Text = "关闭窗口";
        Icon = icon;
        Font = new Font("Microsoft YaHei UI", 9);
        AutoScaleMode = AutoScaleMode.Font;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterParent;
        MinimizeBox = MaximizeBox = ShowInTaskbar = false;
        AutoSize = true;
        AutoSizeMode = AutoSizeMode.GrowAndShrink;

        var list = new FlowLayoutPanel { FlowDirection = FlowDirection.TopDown, AutoSize = true, WrapContents = false, Padding = new Padding(18, 16, 18, 12) };
        AddOption(list, "tray", "最小化到右下角，继续接收提醒");
        AddOption(list, "exit", "退出程序，服务继续在后台运行");
        AddOption(list, "stop", "退出程序并停止服务（正在跑的会话会中断）");
        options[0].Checked = true;
        list.Controls.Add(remember);

        var ok = new Button { Text = "确定", DialogResult = DialogResult.OK, AutoSize = true };
        var cancel = new Button { Text = "取消", DialogResult = DialogResult.Cancel, AutoSize = true };
        var buttons = new FlowLayoutPanel { FlowDirection = FlowDirection.LeftToRight, AutoSize = true, Anchor = AnchorStyles.Right, Margin = new Padding(3, 12, 3, 0) };
        buttons.Controls.Add(ok);
        buttons.Controls.Add(cancel);
        list.Controls.Add(buttons);
        Controls.Add(list);
        AcceptButton = ok;
        CancelButton = cancel;
    }

    void AddOption(Control list, string value, string text)
    {
        var option = new RadioButton { Text = text, Tag = value, AutoSize = true };
        options.Add(option);
        list.Controls.Add(option);
    }
}
