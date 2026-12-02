/**
 * 富文本复制里的纯字符串规则（`web/src/richcopy.ts`）：转义、缩进、TSV、围栏。
 *
 * 这四个函数是「复制出来贴到别处还长得一样」的全部底层契约，也是唯一能在 node 里跑的一层
 * （浏览器那一层见 `richcopy-browser.mjs`）。钉住的是规则本身：
 *
 * - `escapeHtml`：五个字符全转，agent 输出永远是文本，不当标记解；
 * - `indentLine`：行首缩进每个空格都变 `&nbsp;`（富文本编辑器会吃掉普通空白）；
 *   行内连续空格只留第一个当可折行点 —— 全转成 nbsp 的话长行在 Word 里再也折不了；
 * - `tsvCell`：单元格里的制表符 / 换行压成空格，否则一行 TSV 会被 Excel 拆成两行；
 * - `fenceMarkdown`：右键那颗「复制本块的 Markdown」拿到的就是它，贴回聊天能重新上色。
 *
 * Run: node --experimental-strip-types --test web/tests/richcopy-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { escapeHtml, fenceMarkdown, indentLine, tsvCell } from "../src/richcopy.ts";

test("escapeHtml：< > & \" ' 全部转义", () => {
  assert.equal(escapeHtml(`<a href="x">a & b's</a>`), "&lt;a href=&quot;x&quot;&gt;a &amp; b&#39;s&lt;/a&gt;");
});

test("escapeHtml：普通文本原样返回", () => {
  assert.equal(escapeHtml("Get-NetTCPConnection -LocalPort 7865"), "Get-NetTCPConnection -LocalPort 7865");
});

test("indentLine：行首缩进每个空格转一个 &nbsp;", () => {
  assert.equal(indentLine("  Where-Object { $_ }"), "&nbsp;&nbsp;Where-Object { $_ }");
});

test("indentLine：行首制表符按 4 个空格算", () => {
  assert.equal(indentLine("\tif ($x)"), "&nbsp;&nbsp;&nbsp;&nbsp;if ($x)");
});

test("indentLine：行内单个空格不动（那是普通的词间距和折行点）", () => {
  assert.equal(indentLine("Get-NetFirewallRule -Direction Inbound"), "Get-NetFirewallRule -Direction Inbound");
});

test("indentLine：行内连续空格只留第一个普通空格，其余转 &nbsp; —— 保住对齐又不至于完全不能折行", () => {
  assert.equal(indentLine("a    b"), "a &nbsp;&nbsp;&nbsp;b");
});

test("indentLine：空行仍是空串（调用方负责补 <br>）", () => {
  assert.equal(indentLine(""), "");
});

test("indentLine：先转义再补空白，尖括号不会漏成标签", () => {
  assert.equal(indentLine("  <b>"), "&nbsp;&nbsp;&lt;b&gt;");
});

test("tsvCell：制表符与换行压成空格，一行 TSV 不会被拆行", () => {
  assert.equal(tsvCell("a\tb\nc\r\nd"), "a b c d");
});

test("tsvCell：首尾空格保留（Excel 里那是单元格内容的一部分）", () => {
  assert.equal(tsvCell("  pad  "), "  pad  ");
});

test("fenceMarkdown：带语言名围起来，末尾补一个换行", () => {
  assert.equal(fenceMarkdown("Get-Net TCPConnection", "powershell"), "```powershell\nGet-Net TCPConnection\n```");
});

test("fenceMarkdown：源码自带尾换行时不加空行", () => {
  assert.equal(fenceMarkdown("a\nb\n", "bash"), "```bash\na\nb\n```");
});

test("fenceMarkdown：源码里本来就有 ``` 时用更长的围栏，不会被自己的内容截断", () => {
  assert.equal(fenceMarkdown("```\nx\n```", "markdown"), "````markdown\n```\nx\n```\n````");
});

test("fenceMarkdown：没语言名就不写语言", () => {
  assert.equal(fenceMarkdown("x", ""), "```\nx\n```");
});
