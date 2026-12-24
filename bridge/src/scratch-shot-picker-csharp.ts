/**
 * 截屏问桌面助手里「截图后选择提示词」命令面板（原型方案 C）的 C# 代码段。
 *
 * 这段代码被拼进 `PwcShot` 类的内部（与 `port` / `token` / `JsonEscape` 同一作用域），
 * 编译在常驻 PowerShell 5.1 进程里，选完提示词后 `CompleteCapture` 把 `prompt` 一起 POST 给桥。
 * 单独成文件是为了不让 `scratch-shot-helper.ts` 超过 800 行 ESLint 上限。
 *
 * 行为约定（与 issue #1123 一致）：
 * - 一个搜索输入框 + 一个两行显示的列表：输入过滤已有提示词；输入内容未完全命中已有项时，
 *   底部多一行「＋ 新追加并使用」，选中回车（或点「追加并使用」）先 POST `/api/scratch-shot/prompts/add`
 *   存进桥侧附加列表，再立即作为本次截图提示词发出去。
 * - ↑↓ 在列表移动，Enter 执行选中项，双击列表项也执行；Esc / 窗口 × 取消本次截图（不上传）。
 * - 不设超时：人离开回来选词窗还在。弹窗期间不占用 `capturing` 锁的问题由 `promptPicking` 单独把守，
 *   避免选词期间再按热键又弹一个窗。
 */
export const SCRATCH_PICKER_CSHARP = String.raw`
    static bool promptPicking = false;

    class PromptsReply
    {
        public bool Ok;
        public bool PickPrompt;
        public List<string> Prompts = new List<string>();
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
            using (StreamReader sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
            {
                string body = sr.ReadToEnd();
                r.Ok = body.Contains("\"ok\":true");
                r.PickPrompt = body.Contains("\"pickPrompt\":true");
                int pIdx = body.IndexOf("\"prompts\"", StringComparison.Ordinal);
                if (pIdx >= 0)
                {
                    int lb = body.IndexOf('[', pIdx);
                    if (lb >= 0)
                    {
                        string tail = body.Substring(lb + 1);
                        foreach (string s in ParseJsonStrings(tail)) r.Prompts.Add(s);
                    }
                }
            }
        }
        catch { r.Ok = false; }
        return r;
    }

    static List<string> ParseJsonStrings(string arr)
    {
        List<string> list = new List<string>();
        int i = 0;
        while (i < arr.Length)
        {
            int nextQuote = arr.IndexOf('"', i);
            int nextBracket = arr.IndexOf(']', i);
            if (nextBracket >= 0 && (nextQuote < 0 || nextBracket < nextQuote)) break;
            int start = nextQuote;
            if (start < 0) break;
            StringBuilder sb = new StringBuilder();
            int j = start + 1;
            bool closed = false;
            while (j < arr.Length)
            {
                char c = arr[j];
                if (c == '\\' && j + 1 < arr.Length)
                {
                    char nx = arr[j + 1];
                    if (nx == 'n') sb.Append('\n');
                    else if (nx == 'r') sb.Append(' ');
                    else if (nx == 't') sb.Append('\t');
                    else if (nx == 'u' && j + 5 < arr.Length)
                    {
                        int cp;
                        if (int.TryParse(arr.Substring(j + 2, 4), System.Globalization.NumberStyles.HexNumber, System.Globalization.CultureInfo.InvariantCulture, out cp))
                            sb.Append((char)cp);
                        j += 4;
                    }
                    else sb.Append(nx);
                    j += 2;
                    continue;
                }
                if (c == '"') { closed = true; j++; break; }
                sb.Append(c);
                j++;
            }
            if (!closed) break;
            list.Add(sb.ToString());
            i = j;
        }
        return list;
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
            EmitEvent("capture-error", "追加提示词保存失败（仍发送本次截图）：" + ex.Message);
            return false;
        }
    }

    // 返回选中的提示词；用户取消（Esc / ×）返回 null。
    static string RunPromptPicker(List<string> prompts)
    {
        promptPicking = true;
        try
        {
            using (PromptPickerForm dlg = new PromptPickerForm(prompts))
            {
                if (dlg.ShowDialog() != DialogResult.OK) return null;
                string chosen = dlg.ChosenPrompt.Trim();
                if (chosen.Length == 0) return null;
                return chosen;
            }
        }
        finally { promptPicking = false; }
    }

    class PromptPickerForm : Form
    {
        TextBox input;
        ListBox list;
        Button okBtn;
        Label hintLbl;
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
            ShowInTaskbar = false;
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
            list.MouseDoubleClick += delegate { Confirm(); };

            hintLbl = new Label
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

        void Refilter()
        {
            string q = input.Text.Trim();
            filtered = new List<string>();
            foreach (string p in all)
            {
                if (q.Length == 0 || p.IndexOf(q, StringComparison.OrdinalIgnoreCase) >= 0) filtered.Add(p);
            }
            createMode = q.Length > 0 && !all.Contains(q);
            if (createMode) filtered.Add(q);
            list.BeginUpdate();
            list.Items.Clear();
            foreach (string p in filtered) list.Items.Add(p);
            list.EndUpdate();
            list.SelectedIndex = list.Items.Count > 0 ? 0 : -1;
            okBtn.Text = createMode && list.SelectedIndex == list.Items.Count - 1 ? "追加并使用" : "发送 (Enter)";
            okBtn.Enabled = list.Items.Count > 0;
        }

        void OnInputKeyDown(object sender, KeyEventArgs e)
        {
            if (e.KeyCode == Keys.Down && list.Items.Count > 0)
            {
                list.SelectedIndex = Math.Min(list.Items.Count - 1, (list.SelectedIndex < 0 ? -1 : list.SelectedIndex) + 1);
                okBtn.Text = createMode && list.SelectedIndex == list.Items.Count - 1 ? "追加并使用" : "发送 (Enter)";
                e.SuppressKeyPress = true; e.Handled = true;
            }
            else if (e.KeyCode == Keys.Up && list.Items.Count > 0)
            {
                list.SelectedIndex = Math.Max(0, list.SelectedIndex - 1);
                okBtn.Text = createMode && list.SelectedIndex == list.Items.Count - 1 ? "追加并使用" : "发送 (Enter)";
                e.SuppressKeyPress = true; e.Handled = true;
            }
            else if (e.KeyCode == Keys.Return)
            {
                Confirm();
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

        void OnDrawItem(object sender, DrawItemEventArgs e)
        {
            if (e.Index < 0 || e.Index >= filtered.Count) return;
            bool isCreate = createMode && e.Index == filtered.Count - 1;
            bool selected = (e.State & DrawItemState.Selected) == DrawItemState.Selected;
            Color bg = selected ? Color.FromArgb(0, 122, 255) : (e.Index % 2 == 0 ? Color.White : Color.FromArgb(246, 247, 250));
            e.Graphics.FillRectangle(new SolidBrush(bg), e.Bounds);
            string text = isCreate ? "＋ 新追加并使用：" + filtered[e.Index] : filtered[e.Index];
            Font font = new Font("Microsoft YaHei UI", isCreate ? 9f : 9.5f, isCreate ? FontStyle.Bold : FontStyle.Regular);
            Color fg = selected ? Color.White : (isCreate ? Color.FromArgb(0, 105, 220) : Color.FromArgb(35, 35, 40));
            TextRenderer.DrawText(e.Graphics, text, font, new Rectangle(e.Bounds.X + 10, e.Bounds.Y + 3, e.Bounds.Width - 20, e.Bounds.Height - 6),
                fg, TextFormatFlags.EndEllipsis | TextFormatFlags.WordBreak | TextFormatFlags.Top);
            font.Dispose();
        }
    }
`;
