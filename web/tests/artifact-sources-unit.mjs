/**
 * 产物的两个来源（D275）：write 系工具记「写过」，`open_preview` 记「交付过」。
 *
 * 只测纯函数那一层：弹窗与芯片的排布由 `web/src/chat.ts` 负责，这里管的是「哪些路径进列表、
 * 同一条路径两种来源谁说了算、次数怎么算」。这层没有 DOM，所以能单测。
 *
 * Run: node --experimental-strip-types web/tests/artifact-sources-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { artifactSources, noteArtifact, noteMentioned, toolPath } from "../src/artifact-sources.ts";
import { extractMentionedPaths, looksLikePath } from "../src/md.ts";

const map = () => new Map();
const paths = (m) => artifactSources(m).map((it) => `${it.path}:${it.tool}×${it.writes}`);

test("写入工具：记一条，并在多次写入时累加次数", () => {
  const m = map();
  assert.deepEqual(noteArtifact(m, "write", { path: "a.md" }), { path: "a.md", isWrite: true });
  assert.deepEqual(noteArtifact(m, "Edit", { file_path: "a.md" }), { path: "a.md", isWrite: true });
  assert.deepEqual(paths(m), ["a.md:edit×2"]);
});

test("交付工具：open_preview 也进列表，但不算「写过」", () => {
  const m = map();
  const hit = noteArtifact(m, "open_preview", { path: "/tmp/book.xlsx" });
  assert.deepEqual(hit, { path: "/tmp/book.xlsx", isWrite: false });
  assert.deepEqual(artifactSources(m), [{ path: "/tmp/book.xlsx", tool: "open_preview", writes: 1, delivered: true }]);
});

test("同一路径先写后开：留写入那条（它才有写入前的原文）", () => {
  const m = map();
  noteArtifact(m, "write", { path: "a.html" });
  noteArtifact(m, "open_preview", { path: "a.html" });
  assert.deepEqual(artifactSources(m), [{ path: "a.html", tool: "write", writes: 1 }]);
});

test("同一路径先开后写：升级成写入那条，次数只算写过的", () => {
  const m = map();
  noteArtifact(m, "open_preview", { path: "a.html" });
  noteArtifact(m, "open_preview", { path: "a.html" });
  noteArtifact(m, "write", { path: "a.html" });
  assert.deepEqual(artifactSources(m), [{ path: "a.html", tool: "write", writes: 1 }]);
});

test("与产物无关的工具、缺路径的参数都不进列表", () => {
  const m = map();
  assert.equal(noteArtifact(m, "bash", { command: "ls" }), null);
  assert.equal(noteArtifact(m, "read", { path: "a.md" }), null);
  assert.equal(noteArtifact(m, "write", {}), null);
  assert.equal(noteArtifact(m, "open_preview", { path: "   " }), null);
  assert.equal(m.size, 0);
});

test("顺序：最近写 / 打开的在最前，重复记一条会挪到最前", () => {
  const m = map();
  noteArtifact(m, "write", { path: "old.md" });
  noteArtifact(m, "open_preview", { path: "book.xlsx" });
  noteArtifact(m, "write", { path: "old.md" });
  assert.deepEqual(
    artifactSources(m).map((it) => it.path),
    ["old.md", "book.xlsx"],
  );
});

test("toolPath：几种参数写法都认，非字符串 / 空白不算", () => {
  assert.equal(toolPath({ path: "a" }), "a");
  assert.equal(toolPath({ file_path: " b " }), "b");
  assert.equal(toolPath({ filePath: "c" }), "c");
  assert.equal(toolPath({ file: "d" }), "d");
  assert.equal(toolPath({ filename: "e" }), "e");
  assert.equal(toolPath({ path: 1 }), "");
  assert.equal(toolPath(null), "");
});

test("noteMentioned：补收回复提及路径，且不覆盖已有写入或交付记录", () => {
  const m = map();
  noteArtifact(m, "write", { path: "a.html" });
  noteArtifact(m, "open_preview", { path: "b.html" });
  noteMentioned(m, ["a.html", "b.html", "C:\\soft\\10_計画\\report(プラン).html"]);
  assert.deepEqual(artifactSources(m), [
    { path: "C:\\soft\\10_計画\\report(プラン).html", tool: "mentioned", writes: 1, delivered: true, mentioned: true },
    { path: "b.html", tool: "open_preview", writes: 1, delivered: true },
    { path: "a.html", tool: "write", writes: 1 },
  ]);
});

test("noteMentioned：先提及后写入时，升级为写入且次数从 1 算", () => {
  const m = map();
  noteMentioned(m, ["out.html"]);
  noteArtifact(m, "write", { path: "out.html" });
  assert.deepEqual(artifactSources(m), [{ path: "out.html", tool: "write", writes: 1 }]);
});

test("extractMentionedPaths：支持反引号内带括号文件名、纯文本路径、本地链接，跳过代码块与 URL", () => {
  assert.equal(looksLikePath("C:\\soft\\10_計画\\AI駆動開発\\planning-external-report(プラン).html"), true);
  const reply = [
    "两份报告都写好了：",
    "- `C:\\soft\\10_計画\\AI駆動開発\\planning-external-report(プラン).html`",
    "- `C:\\soft\\10_計画\\AI駆動開発\\planning-internal-report(プラン).html`",
    "另见 [说明](docs/report.md) 与 C:\\api\\.jira\\impact-20261104.html 和 https://example.com/a.html",
    "```bash",
    "cat C:\\ignored\\in-code-block.html",
    "```",
  ].join("\n");
  assert.deepEqual(extractMentionedPaths(reply), [
    "C:\\soft\\10_計画\\AI駆動開発\\planning-external-report(プラン).html",
    "C:\\soft\\10_計画\\AI駆動開発\\planning-internal-report(プラン).html",
    "docs/report.md",
    "C:\\api\\.jira\\impact-20261104.html",
  ]);
});

test("反引号里整段是一个路径时，空格与全角括号都算文件名的一部分（#936）", () => {
  // 现场那份：目录带空格与括号。
  const deck = "D:\\月报\\202410 (2)\\202410\\CASPh3月報_202611_更新_20261207.pptx";
  assert.equal(looksLikePath(deck), true);
  // 全角括号是这次一起放宽的口径 —— 下面这两条**没有空格**，改之前同样点不动（旧 SPAN_NAME 也排除 【】「」）。
  assert.equal(looksLikePath("D:\\月报【终版】\\简报.pptx"), true);
  assert.equal(looksLikePath("D:\\月报【终版】\\简报 二版.pptx"), true);
  assert.equal(looksLikePath("/mnt/my dir/a.md"), true);
  assert.equal(looksLikePath("./my dir/a.md"), true);
  // 名字里面的 `/` 只是分隔符，不算「第二份路径」
  assert.equal(looksLikePath("/mnt/a b/c.md"), true);
  assert.equal(looksLikePath("D:\\Program Files\\node\\工具目录\\a.exe"), true);
  // 不带空格的老口径照旧（grammar 现在由同一个工厂生成，没有第二套手抄）
  assert.equal(looksLikePath("src/app.ts"), true);
  assert.equal(looksLikePath("问题记录.md"), false);
  // 「整段不是一个路径」的不算，三种形状分开列：
  // (a) 首词是裸命令名 / 相对路径
  assert.equal(looksLikePath("cat D:\\a\\b.md"), false);
  assert.equal(looksLikePath("npm --prefix web run build"), false);
  assert.equal(looksLikePath("my report/x.md"), false);
  // (b) 路径后面还跟着说明文字
  assert.equal(looksLikePath("D:\\a\\b.md 是原件，没动过"), false);
  assert.equal(looksLikePath("D:\\a\\b.md，还有别的"), false);
  // (c) 绝对路径 + 参数：以 `-` 开头的开关（CLI_FLAG），或可执行/脚本名后面还有参数（EXT_BEFORE_SPACE）
  assert.equal(looksLikePath("/bin/rm -rf build.log"), false);
  assert.equal(looksLikePath("C:\\Program Files\\node.exe app.js"), false);
  assert.equal(looksLikePath("C:\\Windows\\System32\\cmd.exe /c dir"), false);
  // 第一份路径已经写完了、后面又跟了另一个「带扩展名的词」（EXT_BEFORE_SPACE）
  assert.equal(looksLikePath("D:\\a\\b.md README.md"), false);
  assert.equal(looksLikePath("D:\\a\\b.md and a.txt"), false);
  assert.equal(looksLikePath("D:\\报告\\a.pptx v2.0"), false);
  // 而版本号目录的尾巴是纯数字，不算「扩展名 + 空格」，必须继续成链接（EXT_BEFORE_SPACE 只认带字母的）
  assert.equal(looksLikePath("D:\\项目\\1.0 版\\a.pptx"), true);
  assert.equal(looksLikePath("D:\\报告\\v3.1 final\\a.pptx"), true);
  assert.equal(looksLikePath("D:\\月报\\2026.12 版\\a.pptx"), true);
  // 空格后面还有分隔符 = 空格在目录名里，整段只可能是一条路径（`.Q4` / `.V2` 这种季度、版本目录）
  assert.equal(looksLikePath("D:\\月报\\2026.Q4 汇报\\月报终版.pptx"), true);
  assert.equal(looksLikePath("D:\\项目\\PPT.V2 终版\\a.pptx"), true);
  // 反过来：名字里带空格、扩展名在句尾的真文件必须继续算路径
  assert.equal(looksLikePath("D:\\月报【终版】\\简报 二版.pptx"), true);
  assert.equal(looksLikePath("D:\\Program Files\\My App.exe"), true);
  // POSIX / 相对那两侧跟盘符分支一致：扩展名不限（CODE_EXT 里没有 pptx / docx），
  // 否则 macOS / Linux 上带空格的演示文稿照样点不动
  assert.equal(looksLikePath("/Users/x/My Decks/a.pptx"), true);
  assert.equal(looksLikePath("./月报 终版/a.pptx"), true);
  assert.equal(looksLikePath("./a b/c.docx"), true);
  // 句子里裸写的那套仍走 CODE_EXT 白名单（老口径没动）：pptx 这类扩展名不会被抽进「本轮产物」
  assert.deepEqual(extractMentionedPaths("另见 docs/a.pptx 与 docs/a.md"), ["docs/a.md"]);
  // 两份路径：数「路径头」，不分盘符还是 POSIX（POSIX 那侧没有盘符可数，得数「空白/标点后的 /」）
  assert.equal(looksLikePath("/mnt/a b.md 和 /opt/c d.md"), false);
  assert.equal(looksLikePath("./a b/c.md ../d e/f.md"), false);
  assert.equal(looksLikePath("D:\\a b\\c.md 以及 D:\\d\\e.md"), false);
  // 已知盲区（D547 的「代价」）：裸命令名后面跟的东西，与「名字里带空格的真文件」完全同形 ——
  // `/usr/local/bin/node app.js` 与 `D:\\月报【终版】\\简报 二版.pptx` 都是 `A B.ext`，`python3 tools/gen.py`
  // 与 `D:\\Program Files\\x\\a.exe` 都是 `A B/C`。要挡住前者就会误杀后者，所以认输并在这里把现状钉住。
  assert.equal(looksLikePath("/usr/local/bin/node app.js"), true);
  assert.equal(looksLikePath("/usr/bin/python3 tools/gen.py"), true);
  // 抽取（聊天「本轮产物」用的就是它）：反引号里那条要抽出来，裸名字与命令行都不要
  const reply = [
    `\`${deck}\``,
    "",
    "（同目录里 `CASPh3月報_202611.pptx` 是原件。）",
    "",
    "命令：`C:\\Program Files\\node.exe app.js`",
  ].join("\n");
  assert.deepEqual(extractMentionedPaths(reply), [deck]);
});
