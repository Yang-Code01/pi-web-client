/**
 * #438 页内超链接解析：`#表名!A1` → { sheet, ref }，外链不进来。
 *
 *   node --experimental-strip-types web/tests/sheet-links-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { fileUriToPath, isExternalLink, matchSheetName, parseHyperlink, parseSheetLink } from "../src/sheet/links.ts";

test("带引号的中文表名 + 单元格", () => {
  assert.deepEqual(parseSheetLink("#'01 基础格式'!A1"), { sheet: "01 基础格式", ref: "A1" });
});

test("区域、绝对引用、反向区域都归一成左上:右下", () => {
  assert.deepEqual(parseSheetLink("#Sheet1!$A$1:$B$2"), { sheet: "Sheet1", ref: "A1:B2" });
  assert.deepEqual(parseSheetLink("#'排序'!B2:A1"), { sheet: "排序", ref: "A1:B2" });
});

test("表名里的单引号用两个单引号转义", () => {
  assert.deepEqual(parseSheetLink("#'A''B'!C3"), { sheet: "A'B", ref: "C3" });
});

test("百分号转义的链接还原成中文", () => {
  assert.deepEqual(parseSheetLink("#%E8%AF%B4%E6%98%8E!B2"), { sheet: "说明", ref: "B2" });
});

test("只给表名落到 A1（Excel 的行为）", () => {
  assert.deepEqual(parseSheetLink("#'说明'!"), { sheet: "说明", ref: "A1" });
});

test("没有表名的格子留在当前表；命名区域不硬跳", () => {
  assert.deepEqual(parseSheetLink("#A1"), { sheet: null, ref: "A1" });
  assert.equal(parseSheetLink("#税率"), null);
});

test("外链与外部工作簿不当作页内跳转", () => {
  assert.equal(parseSheetLink("https://example.com/a#b"), null);
  assert.equal(parseSheetLink("mailto:a@b?subject=x"), null);
  assert.equal(parseSheetLink("#'[book.xlsx]Sheet1'!A1"), null);
  assert.equal(isExternalLink("https://example.com"), true);
  assert.equal(isExternalLink("#'说明'!A1"), false);
});

test("表名匹配先精确再忽略大小写", () => {
  const sheets = [{ name: "说明" }, { name: "Sheet1" }];
  assert.equal(matchSheetName(sheets, "说明"), "说明");
  assert.equal(matchSheetName(sheets, "sheet1"), "Sheet1");
  assert.equal(matchSheetName(sheets, "不存在"), null);
});

test("本地文件超链接：相对路径按文档目录解析，百分号转义还原", () => {
  assert.deepEqual(parseHyperlink("clip%20one.mp4", "E:/work/x.xlsx"), {
    kind: "file",
    path: "E:/work/clip one.mp4",
  });
  assert.deepEqual(parseHyperlink("sub/clip%20two.mp4", "E:\\work\\x.xlsx"), {
    kind: "file",
    path: "E:\\work\\sub\\clip two.mp4",
  });
  assert.deepEqual(parseHyperlink("..\\videos\\a.mp4", "E:\\work\\x.xlsx"), {
    kind: "file",
    path: "E:\\work\\..\\videos\\a.mp4",
  });
});

test("本地文件超链接：绝对路径与 file: 地址", () => {
  assert.deepEqual(parseHyperlink("E:\\work\\a.mp4", "E:/work/x.xlsx"), {
    kind: "file",
    path: "E:\\work\\a.mp4",
  });
  assert.deepEqual(parseHyperlink("E:/work/a.mp4", "E:/work/x.xlsx"), { kind: "file", path: "E:/work/a.mp4" });
  assert.deepEqual(parseHyperlink("file:///E:/work/clip%20three.mp4", "E:/work/x.xlsx"), {
    kind: "file",
    path: "E:/work/clip three.mp4",
  });
  assert.deepEqual(parseHyperlink("file://localhost/E:/%E8%B0%83%E6%9F%A5/a.mp4", "E:/work/x.xlsx"), {
    kind: "file",
    path: "E:/调查/a.mp4",
  });
});

test("远程主机路径（UNC / file://主机）一律不当本机文件打开", () => {
  // 链接串来自不可信的 xlsx：桥端 openPreview 会先 fs.stat 它，Windows 上会向对方 SMB 发认证（NTLM）。
  assert.deepEqual(parseHyperlink("file://server/share/a.mp4", "E:/work/x.xlsx"), { kind: "none" });
  assert.deepEqual(parseHyperlink("file://192.168.1.9/share/a.mp4", "E:/work/x.xlsx"), { kind: "none" });
  assert.deepEqual(parseHyperlink("\\\\server\\share\\a.mp4", "E:/work/x.xlsx"), { kind: "none" });
  assert.deepEqual(parseHyperlink("//server/share/a.mp4", "E:/work/x.xlsx"), { kind: "none" });
  // 编码 / file: 多一层分隔符 / 解完才露出的 UNC 也不能绕过。
  assert.deepEqual(parseHyperlink("file:////server/share/a.mp4", "E:/work/x.xlsx"), { kind: "none" });
  assert.deepEqual(parseHyperlink("file:///%5C%5Cserver/share/a.mp4", "E:/work/x.xlsx"), { kind: "none" });
  assert.deepEqual(parseHyperlink("file:///%2F%2Fserver/share/a.mp4", "E:/work/x.xlsx"), { kind: "none" });
  assert.deepEqual(parseHyperlink("%5C%5Cserver%5Cshare%5Ca.mp4", "E:/work/x.xlsx"), { kind: "none" });
  assert.deepEqual(parseHyperlink("%2F%2Fserver/share/a.mp4", "E:/work/x.xlsx"), { kind: "none" });
  assert.deepEqual(parseHyperlink("/%2Fserver/share/a.mp4", "E:/work/x.xlsx"), { kind: "none" });
  // fileUriToPath 自己也必须把解码后的 UNC 挡住了。
  assert.equal(fileUriToPath("file:////server/share/a.mp4"), null);
  assert.equal(fileUriToPath("file:///%5C%5Cserver/share/a.mp4"), null);
});

test("超链接归类：外链、页内跳转、认不出各归各的", () => {
  assert.deepEqual(parseHyperlink("https://example.com/a%20b?x=1#top", "E:/work/x.xlsx"), {
    kind: "url",
    url: "https://example.com/a%20b?x=1#top",
  });
  assert.deepEqual(parseHyperlink("mailto:a@b?subject=x", "E:/work/x.xlsx"), {
    kind: "url",
    url: "mailto:a@b?subject=x",
  });
  assert.deepEqual(parseHyperlink("#'说明'!A1", "E:/work/x.xlsx"), {
    kind: "sheet",
    link: { sheet: "说明", ref: "A1" },
  });
  assert.deepEqual(parseHyperlink("", "E:/work/x.xlsx"), { kind: "none" });
  // `#` 开头但认不出的页内目标（命名区域等）不能落到相对路径当本机文件打开。
  assert.deepEqual(parseHyperlink("#MyName", "E:/work/x.xlsx"), { kind: "none" });
  assert.deepEqual(parseHyperlink("#税率", "E:/work/x.xlsx"), { kind: "none" });
  // 没有文档目录就解析不了相对路径，交给调用方当「打不开」。
  assert.deepEqual(parseHyperlink("clip.mp4", ""), { kind: "none" });
});
