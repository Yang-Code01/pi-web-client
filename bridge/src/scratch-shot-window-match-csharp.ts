/**
 * 截屏问桌面助手的窗口标题匹配片段（拼进 `PwcShot` 类内部，由 `scratch-shot-helper.ts` 引用）。
 *
 * 单独成文件是为了不让 `scratch-shot-helper.ts` 超过 ESLint 的 800 行上限。
 *
 * 浏览器窗口标题不是裸的页签标题，而是「<页签标题> - <浏览器 profile?> - <浏览器名>」：
 * - Edge 是 `pi - Personal - Microsoft Edge`（`Microsoft` 与 `Edge` 之间还夹着 U+200B 零宽字符）；
 * - Chrome 是 `<页签标题> - Google Chrome`（有时还会带 profile 名）。
 * 早期只做 `EndsWith(" - Microsoft Edge")` 精确比较，带 profile 名与零宽字符的窗口一个都认不出来，
 * 于是 `FocusBrowserWindow()` 失败 → 回调 `/api/scratch-shot/focus-miss` → 桥再开一个 `?scratch=1`
 * 的新标签，原标签却已经收到推送帧打开了随手问：同一张截图弹出两个 tab（2026-12 实测）。
 *
 * 现在的做法：规范化不可见字符与空白 → 先比完整串 → 从后往前逐段剥掉窗口后缀（最多剥两段）再比页签标题。
 * 页签标题的判定规则：去掉待答数前缀 `(n) ` 后是 `pi`、以 ` · pi` / `· pi` 结尾，或以测试实例的
 * `PI_WEB_WINDOW_TITLE` 前缀开头。
 */
export const SCRATCH_WINDOW_MATCH_CSHARP = String.raw`
    static string NormalizeWindowTitle(string raw)
    {
        if (string.IsNullOrEmpty(raw)) return "";
        StringBuilder sb = new StringBuilder(raw.Length);
        bool lastSpace = true;
        foreach (char c in raw)
        {
            // 零宽字符（Edge 标题的 "Microsoft\u200B Edge" 就夹着一个 U+200B）
            if (c == '\u200B' || c == '\u200C' || c == '\u200D' || c == '\u200E' || c == '\u200F'
                || c == '\u2060' || c == '\uFEFF') continue;
            bool ws = char.IsWhiteSpace(c) || c == '\u00A0';
            if (ws)
            {
                if (!lastSpace) sb.Append(' ');
                lastSpace = true;
                continue;
            }
            sb.Append(c);
            lastSpace = false;
        }
        return sb.ToString().Trim();
    }

    static bool MatchesPiPageTitle(string title, string want)
    {
        // Edge 在多标签页时会把窗口标题写成「<页签标题> and N more pages」（中文版「和另外 N 个页面」）。
        string s = System.Text.RegularExpressions.Regex.Replace(title.Trim(),
            @"\s+(?:and\s+\d+\s+(?:more|other)\s+(?:pages?|tabs?)|(?:和|以及)?另外\s*\d+\s*个(?:页面|标签页))\s*$",
            "", System.Text.RegularExpressions.RegexOptions.IgnoreCase).Trim();
        if (s.Length == 0) return false;
        if (s.StartsWith("("))
        {
            int close = s.IndexOf(')');
            if (close > 1)
            {
                bool digits = true;
                for (int i = 1; i < close; i++) if (!char.IsDigit(s[i])) { digits = false; break; }
                if (digits) s = s.Substring(close + 1).Trim();
            }
        }
        if (want.Length > 0 && s.StartsWith(want, StringComparison.OrdinalIgnoreCase)) return true;
        return s == "pi" || s.EndsWith(" \u00B7 pi", StringComparison.Ordinal)
            || s.EndsWith("\u00B7 pi", StringComparison.Ordinal);
    }

    static int LastTitleSeparator(string s)
    {
        for (int i = s.Length - 2; i > 0; i--)
        {
            char c = s[i];
            if ((c == '-' || c == '\u2014' || c == '\u2013') && char.IsWhiteSpace(s[i - 1]) && char.IsWhiteSpace(s[i + 1]))
                return i;
        }
        return -1;
    }

    static bool IsPiWindowTitle(string rawTitle, string want)
    {
        string title = NormalizeWindowTitle(rawTitle);
        string w = NormalizeWindowTitle(want);
        for (int i = 0; i < 3; i++)
        {
            if (MatchesPiPageTitle(title, w)) return true;
            int cut = LastTitleSeparator(title);
            if (cut <= 0) break;
            title = title.Substring(0, cut).TrimEnd();
        }
        return false;
    }
`;
