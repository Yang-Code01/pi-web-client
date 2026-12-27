// 右下角图标：按状态画角标、闪烁、弹提示。
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Windows.Forms;

class TrayIcon : IDisposable
{
    const int Size = 32;
    readonly NotifyIcon icon = new NotifyIcon();
    readonly Timer blink = new Timer { Interval = 500 };
    // GetHicon 的句柄要自己还；状态就十来种，画一次留着用。
    readonly Dictionary<string, Icon> cache = new Dictionary<string, Icon>();
    readonly Icon app;
    bool blinkOff;
    Action clicked;

    public bool Offline;
    public bool Running;
    public bool Unread;
    public int Pending;

    [DllImport("user32.dll")]
    static extern bool DestroyIcon(IntPtr handle);

    public TrayIcon(Icon app, ContextMenuStrip menu, Action open)
    {
        this.app = app;
        icon.ContextMenuStrip = menu;
        icon.MouseClick += (s, e) => { if (e.Button == MouseButtons.Left) open(); };
        icon.BalloonTipClicked += (s, e) => { open(); if (clicked != null) clicked(); };
        blink.Tick += (s, e) => { blinkOff = !blinkOff; Paint(); };
        Paint();
        icon.Visible = true;
    }

    public void Notify(string title, string text, Action clicked)
    {
        this.clicked = clicked;
        icon.ShowBalloonTip(5000, Cut(title, 60), text == "" ? " " : Cut(text, 240), ToolTipIcon.None);
    }

    public void StartBlink() { blink.Start(); }

    public void StopBlink()
    {
        blink.Stop();
        blinkOff = false;
        Paint();
    }

    public string StateKey
    {
        get
        {
            if (Offline) return "offline";
            if (Pending > 0) return Pending > 9 ? "9+" : Pending.ToString();
            return Unread ? "unread" : Running ? "running" : "idle";
        }
    }

    public void Paint()
    {
        string key = StateKey;
        icon.Icon = Get(blinkOff ? "blank" : key);
        string tip = Offline ? "服务没在运行"
            : Pending > 0 ? Pending + " 件事等你处理"
            : Unread ? "有回复完成了" : Running ? "正在运行" : "";
        icon.Text = tip == "" ? Launcher.Title : Launcher.Title + " · " + tip;
    }

    static string Cut(string s, int max) { return s.Length <= max ? s : s.Substring(0, max - 1) + "…"; }

    Icon Get(string key)
    {
        Icon hit;
        if (cache.TryGetValue(key, out hit)) return hit;
        using (var bmp = Draw(key)) hit = Icon.FromHandle(bmp.GetHicon());
        cache[key] = hit;
        return hit;
    }

    Bitmap Draw(string key)
    {
        var bmp = new Bitmap(Size, Size);
        if (key == "blank") return bmp;
        using (var g = Graphics.FromImage(bmp))
        using (var sized = new Icon(app, Size, Size))
        using (var image = sized.ToBitmap())
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            if (key == "offline")
            {
                using (var gray = new ImageAttributes())
                {
                    gray.SetColorMatrix(new ColorMatrix(new[] {
                        new[] { .3f, .3f, .3f, 0, 0 }, new[] { .59f, .59f, .59f, 0, 0 }, new[] { .11f, .11f, .11f, 0, 0 },
                        new[] { 0, 0, 0, .55f, 0 }, new[] { .25f, .25f, .25f, 0, 1f } }));
                    g.DrawImage(image, new Rectangle(0, 0, Size, Size), 0, 0, image.Width, image.Height, GraphicsUnit.Pixel, gray);
                }
                return bmp;
            }
            g.DrawImage(image, 0, 0, Size, Size);
            if (key == "running") Dot(g, Color.FromArgb(52, 199, 89));
            else if (key == "unread") Dot(g, Color.FromArgb(255, 149, 0));
            else if (key != "idle") Badge(g, key);
        }
        return bmp;
    }

    static void Dot(Graphics g, Color color)
    {
        using (var edge = new SolidBrush(Color.White)) g.FillEllipse(edge, 17, 17, 15, 15);
        using (var fill = new SolidBrush(color)) g.FillEllipse(fill, 19, 19, 11, 11);
    }

    static void Badge(Graphics g, string text)
    {
        var box = new RectangleF(10, 10, 22, 22);
        using (var fill = new SolidBrush(Color.FromArgb(255, 59, 48))) g.FillEllipse(fill, box);
        using (var font = new Font("Segoe UI", text.Length > 1 ? 13 : 17, FontStyle.Bold, GraphicsUnit.Pixel))
        using (var format = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center })
            g.DrawString(text, font, Brushes.White, box, format);
    }

    public void Dispose()
    {
        icon.Visible = false;
        icon.Dispose();
        blink.Dispose();
        foreach (var i in cache.Values) DestroyIcon(i.Handle);
    }
}
