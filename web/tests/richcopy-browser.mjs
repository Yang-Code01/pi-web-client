/**
 * 富文本复制的 DOM 那一半（`web/src/richcopy.ts`）：代码块 / 表格 / 整条消息 → 自带内联样式的 HTML，
 * 以及写剪贴板 + `navigator.clipboard` 不存在时的降级。
 *
 * `RichCopy` 是 esbuild 把模块打进来时挂的全局（`globalName`），只在页面里存在。
 *
 * 为什么要在真 browser 里跑：颜色只能从 `getComputedStyle()` 取（高亮的 `.hl .hljs-*` 是 CSS 变量
 * 算出来的），剪贴板的两份载荷也只有真 Chromium 读得回来。页面不能是 `setContent()` 的
 * `about:blank` —— 那不是安全上下文，`navigator.clipboard` 压根不存在 —— 所以起一个只服务这份
 * harness 的 http 服务器，走 `127.0.0.1`。
 *
 * 钉住的契约：
 * - `text` 逐字符等于源码（软折行、行号、角标都不许污染）；
 * - `html` 逐行一个 `<div>`、行首缩进是 `&nbsp;`、高亮色已内联、**不含** `<button>`；
 * - 表格的 TSV 一一对应，HTML 里 `th` / `td` 数量对得上；
 * - 整条消息序列化前把按钮剔掉，标题 / 加粗 / 代码块 / 表格的样式都留着；
 * - 没有 `navigator.clipboard` 时走 `execCommand` 降级，内容照样进剪贴板；两条路都不通才返回 false。
 *
 * Run: node web/tests/richcopy-browser.mjs
 */
/* global RichCopy -- esbuild 的 globalName，只在 page.evaluate 里可见 */
import http from "node:http";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { loadPlaywright } from "../../tools/playwright.mjs";

const bundle = await build({
  entryPoints: [fileURLToPath(new URL("../src/richcopy.ts", import.meta.url))],
  bundle: true,
  format: "iife",
  globalName: "RichCopy",
  platform: "browser",
  write: false,
  logLevel: "silent",
});
const BUNDLE = bundle.outputFiles[0].text;

/** 一页「最小可用的聊天渲染结果」：主题色 + 高亮色 + 代码块 + 表格 + 一条消息正文。 */
const page = (extra = "") => `<!doctype html><html><head><meta charset="utf-8"><style>
  body { color: rgb(205, 214, 244); background: rgb(17, 17, 27) }
  pre { background: rgb(30, 30, 46); border: 1px solid rgb(69, 71, 90); border-radius: 8px;
        padding: 8px 12px; font: 12px/1.5 Consolas, monospace; color: rgb(205, 214, 244) }
  .hl .hljs-keyword { color: rgb(198, 120, 221) }
  .hl .hljs-string { color: rgb(152, 195, 121) }
  .hl .hljs-comment { color: rgb(88, 91, 112) }
</style></head><body>
  <div class="msg"><div class="body" id="body">
    <h3>请他用管理员 PowerShell 跑：</h3>
    <div class="md-code"><pre data-lang="powershell" id="pre"><code class="hl"><span class="hljs-comment"># 停用 node.exe 的阻止规则</span>
<span class="hljs-keyword">Get-NetFirewallRule</span> <span class="hljs-string">'-Direction'</span>
  <span class="hljs-keyword">Where-Object</span> { <span class="hljs-string">'node'</span> }

<span class="hljs-comment"># 空行下面的那一行</span>
Get-NetConnectionProfile</code></pre><button type="button" class="md-copy">⧉</button></div>
    <div class="md-table" id="table"><table>
      <thead><tr><th>A</th><th>B</th></tr></thead>
      <tbody><tr><td>1</td><td>带<b>粗</b>体</td></tr>
      <tr><td>tab\there</td><td>换\n行</td></tr></tbody>
    </table></div>
    <ul><li>第一条<ul><li>子项 A</li><li>子项 B</li></ul></li><li>第二条</li></ul>
    <p>他说 <strong>10.6.2.227:7865</strong> 通了。</p>
    <!-- D462 自动评审回执：折起来的那份机器原文（hidden），复制时不该被带走 -->
    <div class="rc-card"><div class="rc-sub">2 条意见</div><pre class="rc-raw" hidden>{&quot;raw&quot;:&quot;机器 JSON 原文&quot;}</pre></div>
    <button class="msg-copy">⧉</button>
    <button class="md-copy">⧉</button>
  </div></div>
  ${extra}
  <script src="/bundle.js"></script>
</body></html>`;

const server = http.createServer((req, res) => {
  if (req.url === "/bundle.js") {
    res.writeHead(200, { "content-type": "text/javascript" });
    res.end(BUNDLE);
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(
    page(
      req.url.startsWith("/sink")
        ? `<div id="sink" contenteditable="true" style="min-height:40px"></div><textarea id="plain-sink" style="width:400px;height:80px"></textarea>`
        : "",
    ),
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const BASE = `http://127.0.0.1:${server.address().port}`;

let bad = 0;
const ok = (cond, what, extra) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${what}`);
  if (!cond) {
    bad += 1;
    if (extra !== undefined) console.log(`     ${String(extra).slice(0, 500)}`);
  }
};

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
const ctx = await browser.newContext({ locale: "zh-CN" });
await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE });
const tab = await ctx.newPage();
await tab.goto(`${BASE}/`);

// --- 代码块 --------------------------------------------------------------------------------------
const code = await tab.evaluate(() => {
  const pre = document.getElementById("pre");
  const clip = RichCopy.codeClip(pre);
  return {
    text: clip.text,
    html: clip.html,
    source: pre.querySelector("code").textContent,
    fence: RichCopy.fenceFor(pre),
    lines: clip.html.match(/<div style="[^"]*white-space:pre[^"]*">/g)?.length ?? 0,
    // 每行渲染出来的文字（`textContent` 里 `<br>` 是空串，空行 / 缩进都不会被算错）
    texts: Array.from(
      new DOMParser().parseFromString(clip.html, "text/html").querySelectorAll('div[style*="white-space:pre"]'),
    ).map((d) => (d.textContent ?? "").replace(/\u00a0/g, " ")),
  };
});

ok(code.text === code.source, "codeClip.text 逐字符等于源码", JSON.stringify(code.text.slice(0, 120)));
ok(
  code.lines === code.source.split("\n").length,
  "逐行一个 div：行数与源码一致",
  `${code.lines} vs ${code.source.split("\n").length}`,
);
const rendered = code.texts;
ok(
  rendered.length === code.source.split("\n").length,
  "空行也在（行数与源码一致）",
  `${rendered.length} vs ${code.source.split("\n").length}`,
);
ok(rendered[2].startsWith("  Where-Object"), "行首缩进是 &nbsp;（渲染出来仍缩进两格）", JSON.stringify(rendered[2]));
ok(rendered[3] === "", "中间的空行没被吃掉", JSON.stringify(rendered[3]));
ok(code.html.includes("rgb(198, 120, 221)"), "高亮色已内联（keyword 的紫）", code.html.slice(0, 400));
ok(code.html.includes("rgb(152, 195, 121)"), "高亮色已内联（string 的绿）");
ok(code.html.includes("rgb(30, 30, 46)"), "外壳底色取的是 pre 的计算背景色");
ok(code.html.includes("border-radius"), "外壳带圆角（贴到 Word 里还是一块代码）");
ok(code.fence === "```powershell\n" + code.source + "\n```", "fenceFor：带语言名的围栏版", code.fence.slice(0, 80));

// --- 超长块：不逐段取色（几百次 getComputedStyle 会卡住主线程） ----------------------------------
const big = await tab.evaluate(() => {
  const pre = document.createElement("pre");
  const code = document.createElement("code");
  for (let i = 0; i < 4000; i += 1) {
    const span = document.createElement("span");
    span.className = "hljs-keyword";
    span.textContent = `第 ${i} 行：一段够长够无聊的日志文本，用来把整块推到 64KB 以上`;
    code.append(span, document.createTextNode("\n"));
  }
  pre.append(code);
  const clip = RichCopy.codeClip(pre);
  return { chars: clip.text.length, colored: /<span style="color:/.test(clip.html), text: clip.text };
});
ok(big.chars > 64 * 1024, "测试前置：这一块确实超过 64KB", String(big.chars));
ok(big.colored === false, "超长块不逐段上色（还能复制，只是不涂色）", String(big.colored));

// --- 表格 ----------------------------------------------------------------------------------------
const table = await tab.evaluate(() => {
  const wrap = document.getElementById("table");
  const clip = RichCopy.tableClip(wrap);
  return {
    text: clip.text,
    html: clip.html,
    heads: wrap.querySelectorAll("th").length,
    cells: wrap.querySelectorAll("td").length,
  };
});

const rows = table.text.split("\n");
ok(rows.length === 3, "TSV 三行（表头 + 两行数据）", table.text);
ok(
  rows.every((r) => r.split("\t").length === 2),
  "每行两列",
  table.text,
);
ok(rows[2].includes("tab here") && rows[2].includes("换 行"), "单元格里的 tab / 换行压成空格", rows[2]);
ok(table.html.includes("<th") && table.html.includes("background"), "表头带底色");
ok(
  !/background:s*(rgba(0, 0, 0, 0)|transparent)/.test(table.html),
  "表头底色不是透明的（计算值 rgba(0,0,0,0) 当没取到）",
  table.html.slice(0, 160),
);
ok(table.html.includes("<strong>"), "单元格里的加粗没丢成纯文本", table.html.slice(0, 300));
const thCount = (table.html.match(/<th/g) ?? []).length;
const tdCount = (table.html.match(/<td/g) ?? []).length;
ok(
  thCount === table.heads && tdCount === table.cells,
  "HTML 的 th / td 数量与 DOM 一致",
  `${thCount}/${tdCount} vs ${table.heads}/${table.cells}`,
);

// --- 整条消息 ------------------------------------------------------------------------------------
const msg = await tab.evaluate(() => RichCopy.messageHtml(document.getElementById("body")));
ok(!msg.includes("⧉") && !/<button/i.test(msg), "整条消息里没有 ⧉ 按钮");
ok(msg.includes("<strong>"), "加粗保留");
ok(msg.includes("<h3"), "标题保留（降成可贴的层级）");
ok(/<div style="[^"]*font-family/.test(msg), "代码块仍然是代码块（不是裸文本）");
ok(msg.includes("<table"), "表格仍然是表格");
ok(msg.includes("rgb(198, 120, 221)"), "整条富文本里的代码块保留了高亮色（没有被压成一行 <p>）", msg.slice(0, 240));
ok(msg.includes("&nbsp;"), "整条富文本里的代码块保留了缩进");
ok(msg.includes("请他用管理员 PowerShell 跑"), "正文文字没丢", msg.slice(0, 300));
ok(!msg.includes("机器 JSON 原文"), "折起来的回执原文（hidden）没被吞进复制结果");
ok(
  (msg.match(/<ul/g) ?? []).length === 2,
  "嵌套列表保留了两层 <ul>（没被拍平成一段文字）",
  String((msg.match(/<ul/g) ?? []).length),
);
ok(msg.includes("子项 A"), "嵌套列表的文字没丢");

// --- 写剪贴板（正常路径） -----------------------------------------------------------------------
const wrote = await tab.evaluate(async () => {
  const clip = RichCopy.codeClip(document.getElementById("pre"));
  const done = await RichCopy.writeRich(clip);
  const items = await navigator.clipboard.read();
  const types = items[0].types;
  const text = await (await items[0].getType("text/plain")).text();
  const html = items[0].types.includes("text/html") ? await (await items[0].getType("text/html")).text() : "";
  return { done, types, text, html };
});
ok(wrote.done === true, "writeRich 返回 true");
ok(
  wrote.types.includes("text/plain") && wrote.types.includes("text/html"),
  "剪贴板里两份载荷都在",
  wrote.types.join(","),
);
ok(wrote.text.replace(/\r\n/g, "\n") === code.source, "text/plain 是裸代码", JSON.stringify(wrote.text.slice(0, 80)));
ok(wrote.html.includes("&nbsp;"), "text/html 带缩进");
ok(wrote.html.includes("rgb(198, 120, 221)"), "text/html 带高亮色");

// --- 只写纯文本（消息头主按钮的老行为） -------------------------------------------------------
const plainWrote = await tab.evaluate(async () => {
  const done = await RichCopy.writePlain("**粗** 与 `代码`");
  const items = await navigator.clipboard.read();
  const text = await (await items[0].getType("text/plain")).text();
  return { done, types: items[0].types, text };
});
ok(plainWrote.done === true, "writePlain 返回 true");
ok(
  plainWrote.text === "**粗** 与 `代码`",
  "writePlain 写进去的是原文（markdown 不转义）",
  JSON.stringify(plainWrote.text),
);

// --- 降级（非安全上下文：navigator.clipboard 不存在） -------------------------------------------
const fallbackTab = await ctx.newPage();
await fallbackTab.addInitScript(() => {
  Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
});
await fallbackTab.goto(`${BASE}/sink`);
const fellBack = await fallbackTab.evaluate(async () => {
  const clip = RichCopy.codeClip(document.getElementById("pre"));
  return { had: RichCopy.hasClipboardApi(), done: await RichCopy.writeRich(clip) };
});
ok(fellBack.had === false, "测试前置：这一页确实没有 navigator.clipboard");
ok(fellBack.done === true, "没有 clipboard API 时 writeRich 仍然成功（execCommand 降级）");

await fallbackTab.click("#sink");
await fallbackTab.keyboard.press("ControlOrMeta+V");
const pasted = await fallbackTab.evaluate(() => document.getElementById("sink").innerText);
ok(
  pasted.includes("Get-NetFirewallRule"),
  "降级后真的粘得回来（内容进剪贴板了）",
  JSON.stringify(pasted.slice(0, 200)),
);
// 降级那条路的 `text/plain` 是 `execCommand` 从 DOM 推的 —— 确认它没有被 `&nbsp;` 带成 U+00A0。
await fallbackTab.click("#plain-sink");
await fallbackTab.keyboard.press("ControlOrMeta+V");
const plainPasted = await fallbackTab.evaluate(() => document.getElementById("plain-sink").value);
ok(!plainPasted.includes("\u00a0"), "降级后纯文本里没有不换行空格（U+00A0）", JSON.stringify(plainPasted.slice(0, 80)));
ok(
  plainPasted.replace(/\r\n/g, "\n") === code.source,
  "降级后纯文本逐字符等于源码",
  JSON.stringify(plainPasted.slice(0, 80)),
);
// 这条会改写剪贴板，所以放在「粘得回来」之后。
const plainFallback = await fallbackTab.evaluate(async () => RichCopy.writePlain("Get-Net TCPConnection"));
ok(plainFallback === true, "没有 clipboard API 时 writePlain 也走降级并成功");

// --- execCommand 也失败时要说失败，不许假装成功 --------------------------------------------------
const failTab = await ctx.newPage();
await failTab.addInitScript(() => {
  Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
  document.execCommand = () => false;
});
await failTab.goto(`${BASE}/`);
const gave = await failTab.evaluate(() => RichCopy.writeRich(RichCopy.codeClip(document.getElementById("pre"))));
ok(gave === false, "两条路都不通时返回 false（按钮该显示失败，而不是 ✓）");

await browser.close();
server.close();
console.log(bad === 0 ? "\n全部通过" : `\n${bad} 条失败`);
process.exit(bad === 0 ? 0 : 1);
