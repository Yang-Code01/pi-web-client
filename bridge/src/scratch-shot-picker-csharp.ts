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
        TextBox input;
        ListBox list;
        Button okBtn;
        List<string> all;
        List<string> filtered = new List<string>();
        bool createMode = false;

        public string ChosenPrompt = "";

        public PromptPickerForm(List<string> items)
        {
            all = items != null ? items : new List<string>();
            Text = "选择截图提示词";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            StartPosition = FormStartPosition.Manual;
            Rectangle wa = Screen.FromPoint(Cursor.Position).WorkingArea;
            Width = 580;
            Height = 480;
            Left = wa.Left + Math.Max(0, (wa.Width - Width) / 2);
            Top = wa.Top + Math.Max(40, (wa.Height - Height) / 3);
            TopMost = true;
            ShowInTaskbar = true;
            Font = new Font("Microsoft YaHei UI", 9.5f);
            BackColor = Color.FromArgb(248, 249, 252);
            KeyPreview = true;

            Label topHint = new Label
            {
                Left = 16, Top = 12, Width = 544, Height = 22,
                Text = "搜索提示词，或直接输入新提示词（回车即追加并使用）：",
                ForeColor = Color.FromArgb(70, 70, 80)
            };
            input = new TextBox
            {
                Left = 16, Top = 38, Width = 544, Height = 30,
                Font = new Font("Microsoft YaHei UI", 11f),
                BorderStyle = BorderStyle.FixedSingle
            };
            input.TextChanged += delegate { Refilter(); };
            input.KeyDown += OnInputKeyDown;

            list = new ListBox
            {
                Left = 16, Top = 80, Width = 544, Height = 304,
                DrawMode = DrawMode.OwnerDrawFixed,
                ItemHeight = 38,
                BorderStyle = BorderStyle.FixedSingle,
                BackColor = Color.White,
                IntegralHeight = false
            };
            list.DrawItem += OnDrawItem;
            list.KeyDown += OnListKeyDown;
            list.MouseDoubleClick += delegate { Confirm(); };

            Label hintLbl = new Label
            {
                Left = 16, Top = 392, Width = 340, Height = 26,
                Text = "↑↓ 选择 · Enter 执行 · Esc 取消本次截图",
                ForeColor = Color.FromArgb(120, 120, 130),
                Font = new Font("Microsoft YaHei UI", 8.5f)
            };
            okBtn = new Button
            {
                Left = 434, Top = 388, Width = 126, Height = 32,
                Text = "发送 (Enter)",
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(0, 122, 255),
                ForeColor = Color.White
            };
            okBtn.FlatAppearance.BorderSize = 0;
            okBtn.Click += delegate { Confirm(); };

            Controls.AddRange(new Control[] { topHint, input, list, hintLbl, okBtn });
            Refilter();
            Shown += delegate
            {
                Activate();
                input.Focus();
            };
            KeyDown += delegate(object s, KeyEventArgs e)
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

        bool IsImeEnter(KeyEventArgs e)
        {
            return e.KeyCode == Keys.ProcessKey || e.KeyValue == 229;
        }

        void UpdateOkButton()
        {
            bool onCreate = createMode && list.SelectedIndex >= 0 && list.SelectedIndex == list.Items.Count - 1;
            okBtn.Text = onCreate ? "追加并使用" : "发送 (Enter)";
            okBtn.Enabled = list.Items.Count > 0;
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
            UpdateOkButton();
        }

        void OnInputKeyDown(object sender, KeyEventArgs e)
        {
            if (e.KeyCode == Keys.Down && list.Items.Count > 0)
            {
                list.SelectedIndex = Math.Min(list.Items.Count - 1, (list.SelectedIndex < 0 ? -1 : list.SelectedIndex) + 1);
                UpdateOkButton();
                e.SuppressKeyPress = true; e.Handled = true;
            }
            else if (e.KeyCode == Keys.Up && list.Items.Count > 0)
            {
                list.SelectedIndex = Math.Max(0, list.SelectedIndex - 1);
                UpdateOkButton();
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

        void OnDrawItem(object sender, DrawItemEventArgs e)
        {
            if (e.Index < 0 || e.Index >= filtered.Count) return;
            bool isCreate = createMode && e.Index == filtered.Count - 1;
            bool selected = (e.State & DrawItemState.Selected) == DrawItemState.Selected;
            Color bg = selected ? Color.FromArgb(0, 122, 255) : (e.Index % 2 == 0 ? Color.White : Color.FromArgb(246, 247, 250));
            using (SolidBrush brush = new SolidBrush(bg)) e.Graphics.FillRectangle(brush, e.Bounds);
            string text = isCreate ? "＋ 新追加并使用：" + filtered[e.Index] : filtered[e.Index];
            using (Font font = new Font("Microsoft YaHei UI", isCreate ? 9f : 9.5f, isCreate ? FontStyle.Bold : FontStyle.Regular))
            {
                Color fg = selected ? Color.White : (isCreate ? Color.FromArgb(0, 105, 220) : Color.FromArgb(35, 35, 40));
                TextRenderer.DrawText(e.Graphics, text, font, new Rectangle(e.Bounds.X + 10, e.Bounds.Y + 3, e.Bounds.Width - 20, e.Bounds.Height - 6),
                    fg, TextFormatFlags.EndEllipsis | TextFormatFlags.WordBreak | TextFormatFlags.Top);
            }
        }
    }
`;
