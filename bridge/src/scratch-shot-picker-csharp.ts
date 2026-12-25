/**
 * 截屏问桌面助手里「截图后选择提示词」命令面板（原型方案 C）的 C# 代码段。
 *
 * 这段代码被拼进 `PwcShot` 类的内部（与 `port` / `token` / `JsonEscape` 同一作用域），
 * 编译在常驻 PowerShell 5.1 进程里，选完提示词后 `CompleteCapture` 把 `prompt` 一起 POST 给桥。
 * 单独成文件是为了不让 `scratch-shot-helper.ts` 超过 800 行 ESLint 上限。
 *
 * 行为约定（issue #1123 + PR #1124 评审修复）：
 * - 一个搜索输入框 + 一个两行显示的列表：输入过滤已有提示词；输入内容未完全命中已有项时（忽略大小写），
 *   底部多一行「＋ 新追加并使用」，选中回车先 POST `/api/scratch-shot/prompts/add` 存进桥侧列表，再立即发送。
 * - ↑↓ 在列表移动（输入框或列表有焦点都能选），Enter 执行选中项，双击列表项也执行；Esc / 窗口 × 取消本次截图。
 * - IME 组字期间回车（KeyValue 229 / ProcessKey）不触发确认，避免中文拼音上屏时误发。
 * - 不设超时；`promptPicking` 从拉列表起一直锁到选词结束，选词期间再按热键把已有选词窗提到前台。
 */
export const SCRATCH_PICKER_CSHARP = String.raw`
    static bool promptPicking = false;
    static Form activePickerForm = null;

    class PromptsReply
    {
        public bool Ok;
        public bool PickPrompt;
        public List<string> Prompts = new List<string>();
    }

    [System.Runtime.Serialization.DataContract]
    class PromptsDto
    {
        [System.Runtime.Serialization.DataMember(Name = "ok")]
        public bool Ok = false;
        [System.Runtime.Serialization.DataMember(Name = "pickPrompt")]
        public bool PickPrompt = false;
        [System.Runtime.Serialization.DataMember(Name = "prompts")]
        public List<string> Prompts = new List<string>();
    }

    static bool ContainsIgnoreCase(List<string> list, string needle)
    {
        foreach (string item in list) if (string.Equals(item, needle, StringComparison.OrdinalIgnoreCase)) return true;
        return false;
    }

    static PromptsReply FetchPrompts()
    {
        PromptsReply r = new PromptsReply();
        try
        {
            string url = "http://127.0.0.1:" + port + "/api/scratch-shot/prompts";
            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
            req.Method = "GET";
            req.Timeout = 3000;
            req.ReadWriteTimeout = 3000;
            req.Proxy = null;
            req.Headers["x-pwc-shot-token"] = token;
            using (WebResponse resp = req.GetResponse())
            using (Stream sr = resp.GetResponseStream())
            {
                var ser = new System.Runtime.Serialization.Json.DataContractJsonSerializer(typeof(PromptsDto));
                PromptsDto dto = ser.ReadObject(sr) as PromptsDto;
                if (dto != null)
                {
                    r.Ok = dto.Ok;
                    r.PickPrompt = dto.PickPrompt;
                    if (dto.Prompts != null)
                    {
                        foreach (string s in dto.Prompts) if (!string.IsNullOrWhiteSpace(s)) r.Prompts.Add(s);
                    }
                }
            }
        }
        catch { r.Ok = false; }
        return r;
    }

    static bool AddShotPromptRemote(string text)
    {
        try
        {
            string url = "http://127.0.0.1:" + port + "/api/scratch-shot/prompts/add";
            string payload = "{\"text\":\"" + JsonEscape(text) + "\"}";
            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
            req.Method = "POST";
            req.ContentType = "application/json";
            req.Timeout = 5000;
            req.ReadWriteTimeout = 5000;
            req.Proxy = null;
            req.Headers["x-pwc-shot-token"] = token;
            byte[] body = Encoding.UTF8.GetBytes(payload);
            req.ContentLength = body.Length;
            using (Stream s = req.GetRequestStream()) s.Write(body, 0, body.Length);
            using (WebResponse resp = req.GetResponse()) { return true; }
        }
        catch (Exception ex)
        {
            EmitEvent("capture-error", "提示词已发送，但追加进列表失败：" + ex.Message);
            MessageBox.Show("提示词未能保存进列表（列表可能已满 50 条），本次截图仍会发送。\n\n" + ex.Message, "追加提示词", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return false;
        }
    }

    // 调用方负责设置/复位 promptPicking 锁；返回选中的提示词，用户取消返回 null。
    static string RunPromptPicker(List<string> prompts)
    {
        using (PromptPickerForm dlg = new PromptPickerForm(prompts))
        {
            activePickerForm = dlg;
            try
            {
                if (dlg.ShowDialog() != DialogResult.OK) return null;
                string chosen = dlg.ChosenPrompt.Trim();
                return chosen.Length == 0 ? null : chosen;
            }
            finally { activePickerForm = null; }
        }
    }

    static void ActivateExistingPicker()
    {
        Form f = activePickerForm;
        if (f == null || f.IsDisposed) return;
        try
        {
            if (f.WindowState == FormWindowState.Minimized) f.WindowState = FormWindowState.Normal;
            EnsureFormVisible(f);
            f.TopMost = true;
            if (f.IsHandleCreated) BringToFront(f.Handle);
            f.Activate();
        }
        catch { }
    }

    class PromptPickerForm : Form
    {
        // 配色取项目 mac-light / mac-dark token；桌面助手读 Windows 的「应用使用浅色主题」跟随深浅。
        class PickerPalette
        {
            public Color Panel, Panel2, LineSoft, Border, Text, Dim, Faint, Accent, AccentInk, Hover;

            public static PickerPalette Current()
            {
                bool dark = false;
                try
                {
                    using (Microsoft.Win32.RegistryKey key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(
                        @"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"))
                    {
                        if (key != null)
                        {
                            object v = key.GetValue("AppsUseLightTheme");
                            if (v is int) dark = ((int)v) == 0;
                        }
                    }
                }
                catch { }
                PickerPalette p = new PickerPalette();
                if (dark)
                {
                    p.Panel = Color.FromArgb(35, 35, 37);
                    p.Panel2 = Color.FromArgb(44, 44, 46);
                    p.LineSoft = Color.FromArgb(46, 46, 48);
                    p.Border = Color.FromArgb(56, 56, 58);
                    p.Text = Color.FromArgb(245, 245, 247);
                    p.Dim = Color.FromArgb(184, 184, 189);
                    p.Faint = Color.FromArgb(161, 161, 166);
                    p.Accent = Color.FromArgb(10, 132, 255);
                    p.AccentInk = Color.White;
                    p.Hover = Color.FromArgb(44, 44, 46);
                }
                else
                {
                    p.Panel = Color.FromArgb(255, 255, 255);
                    p.Panel2 = Color.FromArgb(242, 242, 244);
                    p.LineSoft = Color.FromArgb(235, 235, 239);
                    p.Border = Color.FromArgb(222, 222, 227);
                    p.Text = Color.FromArgb(29, 29, 31);
                    p.Dim = Color.FromArgb(81, 81, 84);
                    p.Faint = Color.FromArgb(99, 99, 102);
                    p.Accent = Color.FromArgb(0, 122, 255);
                    p.AccentInk = Color.White;
                    p.Hover = Color.FromArgb(242, 242, 244);
                }
                return p;
            }
        }

        class PickerSearchRow : Panel
        {
            readonly PickerPalette pal;
            readonly float s;
            readonly Font kbdFont;
            public readonly TextBox Input;
            readonly Label placeholder;

            public PickerSearchRow(PickerPalette p, float scale, Font inputFont, Font kbd, int height)
            {
                pal = p; s = scale; kbdFont = kbd;
                DoubleBuffered = true;
                BackColor = pal.Panel;
                Height = height;
                Input = new TextBox
                {
                    BorderStyle = BorderStyle.None,
                    BackColor = pal.Panel,
                    ForeColor = pal.Text,
                    Font = inputFont
                };
                placeholder = new Label
                {
                    AutoSize = false,
                    BackColor = pal.Panel,
                    ForeColor = pal.Faint,
                    Font = inputFont,
                    Text = "搜索提示词，或直接输入新提示词回车发送…",
                    TextAlign = ContentAlignment.MiddleLeft,
                    Cursor = Cursors.IBeam
                };
                placeholder.MouseDown += delegate { Input.Focus(); };
                Input.TextChanged += delegate { SyncPlaceholder(); };
                Controls.Add(Input);
                Controls.Add(placeholder);
                placeholder.BringToFront();
            }

            int S(int px) { return (int)Math.Round(px * s); }

            void SyncPlaceholder()
            {
                bool empty = Input.Text.Length == 0;
                placeholder.Visible = empty;
                if (empty) placeholder.BringToFront();
            }

            protected override void OnResize(EventArgs e)
            {
                base.OnResize(e);
                if (Input == null) return;
                Input.Left = S(42);
                Input.Width = Math.Max(S(60), ClientSize.Width - S(42) - S(96));
                int ph = Math.Max(Input.Height, S(22));
                Input.Top = Math.Max(0, (ClientSize.Height - Input.Height) / 2);
                if (placeholder != null)
                {
                    placeholder.Left = Input.Left;
                    placeholder.Width = Input.Width;
                    placeholder.Top = Math.Max(0, (ClientSize.Height - ph) / 2);
                    placeholder.Height = ph;
                    SyncPlaceholder();
                }
            }

            protected override void OnPaint(PaintEventArgs e)
            {
                base.OnPaint(e);
                Graphics g = e.Graphics;
                g.SmoothingMode = SmoothingMode.AntiAlias;
                using (SolidBrush bg = new SolidBrush(pal.Panel)) g.FillRectangle(bg, ClientRectangle);
                int cy = ClientSize.Height / 2;
                using (Pen pen = new Pen(pal.Faint, Math.Max(1f, 1.4f * s)))
                {
                    pen.StartCap = LineCap.Round;
                    pen.EndCap = LineCap.Round;
                    int r = S(5);
                    Rectangle circle = new Rectangle(S(16), cy - r, r * 2, r * 2);
                    g.DrawEllipse(pen, circle);
                    g.DrawLine(pen, circle.Right - S(2), circle.Bottom - S(2), S(16) + r * 2 + S(3), cy + r + S(3));
                }
                using (Pen sep = new Pen(pal.LineSoft, Math.Max(1f, s)))
                    g.DrawLine(sep, 0, ClientSize.Height - 1, ClientSize.Width, ClientSize.Height - 1);
                string key = "Esc";
                Size ksz = TextRenderer.MeasureText(g, key, kbdFont);
                int chipW = ksz.Width + S(10);
                int chipH = S(20);
                Rectangle chip = new Rectangle(ClientSize.Width - S(14) - chipW, cy - chipH / 2, chipW, chipH);
                using (GraphicsPath path = PromptPickerForm.RoundedRect(chip, S(4)))
                {
                    using (SolidBrush fill = new SolidBrush(pal.Panel2)) g.FillPath(fill, path);
                    using (Pen border = new Pen(pal.Border, Math.Max(1f, s))) g.DrawPath(border, path);
                }
                TextRenderer.DrawText(g, key, kbdFont, chip, pal.Faint,
                    TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
            }
        }

        class PickerFooter : Panel
        {
            readonly PickerPalette pal;
            readonly float s;
            readonly Font font;
            string countText = "";

            public string CountText
            {
                get { return countText; }
                set { countText = value; Invalidate(); }
            }

            public PickerFooter(PickerPalette p, float scale, Font f, int height)
            {
                pal = p; s = scale; font = f;
                DoubleBuffered = true;
                BackColor = pal.Panel;
                Height = height;
            }

            int S(int px) { return (int)Math.Round(px * s); }

            protected override void OnPaint(PaintEventArgs e)
            {
                base.OnPaint(e);
                Graphics g = e.Graphics;
                using (SolidBrush bg = new SolidBrush(pal.Panel)) g.FillRectangle(bg, ClientRectangle);
                using (Pen sep = new Pen(pal.LineSoft, Math.Max(1f, s)))
                    g.DrawLine(sep, 0, 0, ClientSize.Width, 0);
                string hint = "↑↓ 选择 · Enter 执行 · Esc 取消本次截图";
                TextRenderer.DrawText(g, hint, font,
                    new Rectangle(S(16), 0, ClientSize.Width - S(120), ClientSize.Height), pal.Faint,
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine);
                TextRenderer.DrawText(g, countText, font,
                    new Rectangle(0, 0, ClientSize.Width - S(16), ClientSize.Height), pal.Faint,
                    TextFormatFlags.Right | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine);
            }
        }

        class PickerCloseGlyph : Control
        {
            readonly PickerPalette pal;
            readonly float s;
            bool hover;

            public PickerCloseGlyph(PickerPalette p, float scale, int size)
            {
                pal = p; s = scale;
                Size = new Size(size, size);
                BackColor = pal.Panel;
                Cursor = Cursors.Hand;
                TabStop = false;
                SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer, true);
            }

            int S(int px) { return (int)Math.Round(px * s); }

            protected override void OnMouseEnter(EventArgs e) { hover = true; Invalidate(); base.OnMouseEnter(e); }
            protected override void OnMouseLeave(EventArgs e) { hover = false; Invalidate(); base.OnMouseLeave(e); }

            protected override void OnPaint(PaintEventArgs e)
            {
                Graphics g = e.Graphics;
                g.SmoothingMode = SmoothingMode.AntiAlias;
                using (SolidBrush bg = new SolidBrush(pal.Panel)) g.FillRectangle(bg, ClientRectangle);
                if (hover)
                {
                    using (GraphicsPath path = PromptPickerForm.RoundedRect(
                        new Rectangle(S(3), S(3), Width - S(6), Height - S(6)), S(6)))
                    using (SolidBrush fill = new SolidBrush(pal.Panel2))
                        g.FillPath(fill, path);
                }
                int pad = S(10);
                using (Pen pen = new Pen(hover ? pal.Text : pal.Dim, Math.Max(1.2f, 1.5f * s)))
                {
                    pen.StartCap = LineCap.Round;
                    pen.EndCap = LineCap.Round;
                    g.DrawLine(pen, pad, pad, Width - pad, Height - pad);
                    g.DrawLine(pen, Width - pad, pad, pad, Height - pad);
                }
            }
        }

        // 原生 ListBox 没有双缓冲：hover 每次变化调 Invalidate 都会整块擦白再重画，
        // 鼠标在行间移动时整个选词窗闪动。改成 WinForms 自绘（UserPaint + OptimizedDoubleBuffer），
        // 绘制走 OnListPaint，原生 ListBox 的键盘 / 滚动 / 点选行为保持不变。
        class PickerListBox : ListBox
        {
            public PickerListBox()
            {
                SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer, true);
            }
        }

        PickerPalette pal;
        float scale = 1f;
        Panel header;
        PickerCloseGlyph closeGlyph;
        PickerSearchRow searchRow;
        TextBox input;
        ListBox list;
        Label emptyLabel;
        PickerFooter footer;
        Font titleFont, inputFont, rowFont, rowBoldFont, smallFont, kbdFont;
        int headerH, searchH, footerH, rowH;
        List<string> all;
        List<string> filtered = new List<string>();
        bool createMode = false;
        int hoverIndex = -1;
        bool dragging = false;
        Point dragStart;
        Point dragOrigin;

        public string ChosenPrompt = "";

        public PromptPickerForm(List<string> items)
        {
            all = items != null ? items : new List<string>();
            pal = PickerPalette.Current();
            using (Graphics g = Graphics.FromHwnd(IntPtr.Zero))
                scale = g.DpiX > 0 ? g.DpiX / 96f : 1f;

            Text = "选择截图提示词";
            FormBorderStyle = FormBorderStyle.None;
            MaximizeBox = false;
            MinimizeBox = false;
            StartPosition = FormStartPosition.Manual;
            TopMost = true;
            ShowInTaskbar = true;
            KeyPreview = true;
            AutoScaleMode = AutoScaleMode.None;
            BackColor = pal.Panel;
            ForeColor = pal.Text;
            Font = new Font("Microsoft YaHei UI", 9.5f);
            DoubleBuffered = true;

            titleFont = new Font("Microsoft YaHei UI", 10f, FontStyle.Bold);
            inputFont = new Font("Microsoft YaHei UI", 10f);
            rowFont = new Font("Microsoft YaHei UI", 9.5f);
            rowBoldFont = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Bold);
            smallFont = new Font("Microsoft YaHei UI", 8.5f);
            kbdFont = new Font("Microsoft YaHei UI", 8f);

            headerH = S(42);
            searchH = S(54);
            footerH = S(34);
            rowH = S(34);
            int width = S(468);
            Width = width;

            header = new Panel { BackColor = pal.Panel };
            header.SetBounds(0, 0, width, headerH);
            header.Paint += delegate(object s2, PaintEventArgs e)
            {
                TextRenderer.DrawText(e.Graphics, "选择截图提示词", titleFont,
                    new Rectangle(S(16), 0, width - S(60), headerH), pal.Text,
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine);
            };
            header.MouseDown += delegate(object s2, MouseEventArgs e)
            {
                if (e.Button == MouseButtons.Left)
                {
                    dragging = true;
                    dragStart = Cursor.Position;
                    dragOrigin = Location;
                    header.Capture = true;
                }
            };
            header.MouseMove += delegate
            {
                if (!dragging) return;
                Point cur = Cursor.Position;
                Location = new Point(dragOrigin.X + cur.X - dragStart.X, dragOrigin.Y + cur.Y - dragStart.Y);
            };
            header.MouseUp += delegate { dragging = false; header.Capture = false; };
            header.MouseCaptureChanged += delegate { dragging = false; };

            closeGlyph = new PickerCloseGlyph(pal, scale, S(30));
            closeGlyph.Location = new Point(width - S(10) - closeGlyph.Width, (headerH - closeGlyph.Height) / 2);
            closeGlyph.Click += delegate { DialogResult = DialogResult.Cancel; Close(); };
            header.Controls.Add(closeGlyph);

            searchRow = new PickerSearchRow(pal, scale, inputFont, kbdFont, searchH);
            searchRow.SetBounds(0, headerH, width, searchH);
            input = searchRow.Input;
            input.TextChanged += delegate { Refilter(); };
            input.KeyDown += OnInputKeyDown;

            list = new PickerListBox
            {
                BorderStyle = BorderStyle.None,
                DrawMode = DrawMode.OwnerDrawFixed,
                ItemHeight = rowH,
                IntegralHeight = false,
                SelectionMode = SelectionMode.One,
                BackColor = pal.Panel,
                ForeColor = pal.Text,
                Font = rowFont
            };
            list.Paint += OnListPaint;
            list.KeyDown += OnListKeyDown;
            list.MouseMove += delegate(object s2, MouseEventArgs e)
            {
                int idx = list.IndexFromPoint(e.Location);
                if (idx != hoverIndex) { hoverIndex = idx; list.Invalidate(); }
            };
            list.MouseLeave += delegate { if (hoverIndex != -1) { hoverIndex = -1; list.Invalidate(); } };
            list.MouseClick += delegate(object s2, MouseEventArgs e)
            {
                if (e.Button != MouseButtons.Left) return;
                bool hasBar = list.Items.Count * rowH > list.ClientSize.Height;
                int barW = SystemInformation.VerticalScrollBarWidth;
                if (hasBar && e.X >= list.ClientSize.Width - barW) return;
                int idx = list.IndexFromPoint(e.Location);
                if (idx >= 0 && idx < filtered.Count)
                {
                    list.SelectedIndex = idx;
                    Confirm();
                }
            };

            emptyLabel = new Label
            {
                BackColor = pal.Panel,
                ForeColor = pal.Faint,
                Font = smallFont,
                TextAlign = ContentAlignment.MiddleCenter,
                Text = "输入要发送给截图的提示词，回车即追加并发送"
            };

            footer = new PickerFooter(pal, scale, smallFont, footerH);

            Controls.AddRange(new Control[] { header, searchRow, list, emptyLabel, footer });

            Refilter();
            Rectangle wa = Screen.FromPoint(Cursor.Position).WorkingArea;
            Left = wa.Left + Math.Max(0, (wa.Width - Width) / 2);
            Top = wa.Top + Math.Max(S(40), (wa.Height - Height) / 3);

            Shown += delegate
            {
                Activate();
                input.Focus();
            };
            KeyDown += delegate(object s2, KeyEventArgs e)
            {
                if (e.KeyCode == Keys.Escape)
                {
                    DialogResult = DialogResult.Cancel;
                    Close();
                    e.Handled = true;
                    e.SuppressKeyPress = true;
                }
            };
        }

        int S(int px) { return (int)Math.Round(px * scale); }

        static GraphicsPath RoundedRect(Rectangle r, int radius)
        {
            GraphicsPath path = new GraphicsPath();
            if (r.Width <= 0 || r.Height <= 0) return path;
            int d = Math.Min(radius * 2, Math.Min(r.Width, r.Height));
            if (d <= 0) { path.AddRectangle(r); return path; }
            path.AddArc(r.X, r.Y, d, d, 180, 90);
            path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }

        bool IsImeEnter(KeyEventArgs e)
        {
            return e.KeyCode == Keys.ProcessKey || e.KeyValue == 229;
        }

        void Refilter()
        {
            string q = input.Text.Trim();
            filtered = new List<string>();
            foreach (string p in all)
            {
                if (q.Length == 0 || p.IndexOf(q, StringComparison.OrdinalIgnoreCase) >= 0) filtered.Add(p);
            }
            createMode = q.Length > 0 && !ContainsIgnoreCase(all, q);
            if (createMode) filtered.Add(q);
            list.BeginUpdate();
            list.Items.Clear();
            foreach (string p in filtered) list.Items.Add(p);
            list.EndUpdate();
            list.SelectedIndex = list.Items.Count > 0 ? 0 : -1;
            hoverIndex = -1;
            UpdateLayout();
            list.Invalidate();
        }

        void UpdateLayout()
        {
            int width = ClientSize.Width;
            int listH = Math.Min(S(300), Math.Max(1, list.Items.Count) * rowH);
            int listY = headerH + searchH + S(6);
            list.SetBounds(S(6), listY, width - S(12), listH);
            emptyLabel.SetBounds(S(6), listY, width - S(12), listH);
            emptyLabel.Visible = list.Items.Count == 0;
            if (emptyLabel.Visible) emptyLabel.BringToFront();
            header.SetBounds(0, 0, width, headerH);
            searchRow.SetBounds(0, headerH, width, searchH);
            int totalH = headerH + searchH + S(6) + listH + S(6) + footerH;
            footer.SetBounds(0, totalH - footerH, width, footerH);
            footer.CountText = "共 " + all.Count + " 条";
            if (Height != totalH) Height = totalH;
        }

        void OnInputKeyDown(object sender, KeyEventArgs e)
        {
            if (e.KeyCode == Keys.Down && list.Items.Count > 0)
            {
                list.SelectedIndex = Math.Min(list.Items.Count - 1, (list.SelectedIndex < 0 ? -1 : list.SelectedIndex) + 1);
                e.SuppressKeyPress = true; e.Handled = true;
            }
            else if (e.KeyCode == Keys.Up && list.Items.Count > 0)
            {
                list.SelectedIndex = Math.Max(0, list.SelectedIndex - 1);
                e.SuppressKeyPress = true; e.Handled = true;
            }
            else if (e.KeyCode == Keys.Return && !IsImeEnter(e))
            {
                Confirm();
                e.SuppressKeyPress = true; e.Handled = true;
            }
        }

        void OnListKeyDown(object sender, KeyEventArgs e)
        {
            if (e.KeyCode == Keys.Return && !IsImeEnter(e))
            {
                Confirm();
                e.SuppressKeyPress = true; e.Handled = true;
            }
            else if (e.KeyCode == Keys.Escape)
            {
                DialogResult = DialogResult.Cancel;
                Close();
                e.SuppressKeyPress = true; e.Handled = true;
            }
        }

        void Confirm()
        {
            int idx = list.SelectedIndex;
            if (idx < 0 || idx >= filtered.Count)
            {
                string typed = input.Text.Trim();
                if (typed.Length == 0) return;
                ChosenPrompt = typed;
                DialogResult = DialogResult.OK;
                Close();
                return;
            }
            string chosen = filtered[idx];
            bool isNewEntry = createMode && idx == filtered.Count - 1;
            if (isNewEntry) AddShotPromptRemote(chosen);
            ChosenPrompt = chosen;
            DialogResult = DialogResult.OK;
            Close();
        }

        protected override void SetVisibleCore(bool value)
        {
            base.SetVisibleCore(value);
            if (value) EnsureFormVisible(this);
        }

        protected override void OnResize(EventArgs e)
        {
            base.OnResize(e);
            if (Width > 0 && Height > 0)
                Region = new Region(RoundedRect(new Rectangle(0, 0, Width, Height), S(12)));
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            using (GraphicsPath path = RoundedRect(new Rectangle(0, 0, Width - 1, Height - 1), S(12)))
            using (Pen pen = new Pen(pal.Border, Math.Max(1f, scale)))
                e.Graphics.DrawPath(pen, path);
        }

        void OnListPaint(object sender, PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            using (SolidBrush bg = new SolidBrush(pal.Panel)) g.FillRectangle(bg, list.ClientRectangle);
            int count = Math.Min(list.Items.Count, filtered.Count);
            for (int i = 0; i < count; i++)
            {
                Rectangle bounds = list.GetItemRectangle(i);
                if (!bounds.IntersectsWith(e.ClipRectangle)) continue;
                DrawRow(g, i, bounds, i == list.SelectedIndex);
            }
        }

        void DrawRow(Graphics g, int index, Rectangle bounds, bool selected)
        {
            bool hover = !selected && index == hoverIndex;
            bool isCreate = createMode && index == filtered.Count - 1;
            Rectangle row = new Rectangle(bounds.X + S(6), bounds.Y + S(2), bounds.Width - S(12), bounds.Height - S(4));
            if (selected || hover)
            {
                using (GraphicsPath path = RoundedRect(row, S(8)))
                using (SolidBrush fill = new SolidBrush(selected ? pal.Accent : pal.Hover))
                    g.FillPath(fill, path);
            }
            string text = isCreate ? "＋ 新追加并使用：" + filtered[index] : filtered[index];
            Font f = isCreate ? rowBoldFont : rowFont;
            Color fg = selected ? pal.AccentInk : (isCreate ? pal.Accent : pal.Text);
            int textRight = row.Right - S(10);
            if (isCreate)
            {
                string key = "Enter";
                Size ksz = TextRenderer.MeasureText(g, key, kbdFont);
                int chipW = ksz.Width + S(10);
                int chipH = Math.Min(row.Height - S(8), S(20));
                Rectangle chip = new Rectangle(row.Right - S(10) - chipW, row.Top + (row.Height - chipH) / 2, chipW, chipH);
                using (GraphicsPath path = RoundedRect(chip, S(4)))
                {
                    Color chipFill = selected ? Color.FromArgb(56, 255, 255, 255) : pal.Panel2;
                    using (SolidBrush fill = new SolidBrush(chipFill)) g.FillPath(fill, path);
                    if (!selected)
                    {
                        using (Pen border = new Pen(pal.Border, Math.Max(1f, scale))) g.DrawPath(border, path);
                    }
                }
                TextRenderer.DrawText(g, key, kbdFont, chip, selected ? pal.AccentInk : pal.Dim,
                    TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
                textRight = chip.Left - S(8);
            }
            Rectangle textRect = new Rectangle(row.X + S(10), row.Y,
                Math.Max(S(20), textRight - (row.X + S(10))), row.Height);
            TextRenderer.DrawText(g, text, f, textRect, fg,
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis
                | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine);
        }

        protected override void Dispose(bool disposing)
        {
            base.Dispose(disposing);
            if (disposing)
            {
                if (titleFont != null) titleFont.Dispose();
                if (inputFont != null) inputFont.Dispose();
                if (rowFont != null) rowFont.Dispose();
                if (rowBoldFont != null) rowBoldFont.Dispose();
                if (smallFont != null) smallFont.Dispose();
                if (kbdFont != null) kbdFont.Dispose();
            }
        }
    }
`;
