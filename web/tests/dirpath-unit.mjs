/**
 * 文件管理器的「输入路径就跳」：路径怎么读（引号、相对/绝对、Windows 有根无盘符）。
 *
 * 只测这一层纯函数。输入框 → /api/stat → 进目录或高亮一行，由 `probes/fs-path-jump.mjs` 的
 * 浏览器探针把关 —— 那才是它的公开缝。
 *
 * Run: node --experimental-transform-types web/tests/dirpath-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  cleanPath,
  fileNameOf,
  hasPathToken,
  isAbsolutePath,
  isWslInput,
  isWslPath,
  joinPath,
  normalizeWslInput,
  quotePathArg,
  resolveTyped,
  showsWslSwitch,
  wslUncPath,
} from "../src/paths.ts";

// ---------------------------------------------------------------- 引号与空白

test("首尾空白和 Explorer 自带的那对引号都去掉", () => {
  assert.equal(cleanPath("  C:\\work  "), "C:\\work");
  assert.equal(cleanPath('"C:\\Program Files\\a.txt"'), "C:\\Program Files\\a.txt");
  assert.equal(cleanPath("'D:/x'"), "D:/x");
  assert.equal(cleanPath(""), "");
});

test("只有配对才去引号：TypeScript 的 `'a'` 那种半截引号留着", () => {
  assert.equal(cleanPath('"C:\\x'), '"C:\\x');
  assert.equal(cleanPath("'"), "'");
});

// ---------------------------------------------------------------- 绝对路径的三种长相

test("盘符、UNC、POSIX 根都是绝对路径", () => {
  assert.equal(isAbsolutePath("C:\\work"), true);
  assert.equal(isAbsolutePath("c:/work"), true);
  assert.equal(isAbsolutePath("\\\\srv\\share\\x"), true);
  assert.equal(isAbsolutePath("/home/me"), true);
  assert.equal(isAbsolutePath("work"), false);
  assert.equal(isAbsolutePath(".\\work"), false);
  assert.equal(isAbsolutePath("C:"), false);
  assert.equal(isAbsolutePath(""), false);
});

test("拼接按已有路径的分隔符走，盘符根不会粘出反斜杠", () => {
  assert.equal(joinPath("C:\\work", "a.txt"), "C:\\work\\a.txt");
  assert.equal(joinPath("C:\\work\\", "a.txt"), "C:\\work\\a.txt");
  assert.equal(joinPath("C:/work/", "a.txt"), "C:/work/a.txt");
  assert.equal(joinPath("/home/me", "a.txt"), "/home/me/a.txt");
  assert.equal(joinPath("", "a.txt"), "a.txt");
});

// ---------------------------------------------------------------- 文件名

test("文件名取最后一段，尾部分隔符不算一段", () => {
  assert.equal(fileNameOf("C:\\work\\a.txt"), "a.txt");
  assert.equal(fileNameOf("C:/work/a.txt"), "a.txt");
  assert.equal(fileNameOf("C:\\work\\"), "work");
  assert.equal(fileNameOf("/"), "/");
});

// ---------------------------------------------------------------- 相对路径落在「当前目录」

test("相对路径按当前目录拼，不交给桥端的 cwd", () => {
  // joinPath 把相对段里的分隔符统一成 base 的那一种（Windows base 用 \）。
  assert.equal(resolveTyped("notes/today.md", "C:\\work"), "C:\\work\\notes\\today.md");
  assert.equal(resolveTyped("./a.txt", "F:/pi-web-client"), "F:/pi-web-client/a.txt");
});

test("绝对路径原样通过，相对路径才拼", () => {
  assert.equal(resolveTyped("D:\\other\\a.txt", "C:\\work"), "D:\\other\\a.txt");
  assert.equal(resolveTyped('"C:\\Program Files\\x"', "C:\\work"), "C:\\Program Files\\x");
  assert.equal(resolveTyped("\\\\srv\\share\\x", "C:\\work"), "\\\\srv\\share\\x");
  assert.equal(resolveTyped("/home/me/x", "/home/me"), "/home/me/x");
});

test("Windows 的有根无盘符路径落在当前盘上（\\Users\\me 不是相对路径）", () => {
  assert.equal(resolveTyped("\\Users\\me", "C:\\work"), "C:\\Users\\me");
  assert.equal(resolveTyped("/Users/me", "D:/work"), "D:/Users/me");
});

test("只敲盘符 `C:` 就是那颗盘，不是拼成 `C:\work\C:`", () => {
  assert.equal(resolveTyped("C:", "C:\\work"), "C:\\");
  assert.equal(resolveTyped("d:", "C:\\work"), "d:\\");
  // 盘符页没有 base：早返回会把裸盘符原样交给桥端，按 bridge 自己的 cwd 解析。
  assert.equal(resolveTyped("C:", ""), "C:\\");
  assert.equal(resolveTyped("d:", ""), "d:\\");
});

test("空输入原样返回空，别拼出一个「当前目录」去 stat", () => {
  assert.equal(resolveTyped("", "C:\\work"), "");
  assert.equal(resolveTyped("   ", "C:\\work"), "");
});

test("还没有当前目录（盘符页）时不做相对拼接", () => {
  assert.equal(resolveTyped("work", ""), "work");
  assert.equal(resolveTyped("\\Users\\me", ""), "\\Users\\me");
});

// ---------------------------------------------------------------- 路径是不是已经在输入框里

test("按整个 token 判重：F:\\a 不会被 F:\\a.txt 或 F:\\ab 冒充", () => {
  assert.equal(hasPathToken("看下 F:\\a.txt", "F:\\a"), false);
  assert.equal(hasPathToken("看下 F:\\ab", "F:\\a"), false);
  assert.equal(hasPathToken("看下 F:\\a 里的东西", "F:\\a"), true);
  assert.equal(hasPathToken("F:\\a", "F:\\a"), true);
});

test("引号也算边界（含空格的路径是带着引号插进去的）", () => {
  assert.equal(hasPathToken('"C:\\Program Files\\x"', "C:\\Program Files\\x"), true);
  assert.equal(hasPathToken("看下C:\\Program Files\\x", "C:\\Program Files\\x"), false);
  assert.equal(hasPathToken("", "F:\\a"), false);
});

test("Windows 路径不区分大小写，POSIX 路径照旧", () => {
  assert.equal(hasPathToken("看下 f:\\A.txt", "F:\\a.TXT"), true);
  assert.equal(hasPathToken("/tmp/A.txt", "/tmp/a.txt"), false);
});

// ---------------------------------------------------------------- WSL 虚拟路径（#1166）

test("wsl:// 本身算绝对路径，不是要按当前目录拼的相对路径", () => {
  assert.equal(isWslPath("wsl://Ubuntu-24.04/home"), true);
  assert.equal(isWslPath("WSL://Debian%2012/"), true);
  assert.equal(isWslPath("C:\\work"), false);
  assert.equal(isAbsolutePath("wsl://Ubuntu-24.04/"), true);
  assert.equal(isAbsolutePath("wsl://Ubuntu-24.04/home/me"), true);
  assert.equal(isAbsolutePath("WSL://Debian%2012/etc/hosts"), true);
  assert.equal(isAbsolutePath("wsl:Ubuntu"), false);
  assert.equal(resolveTyped("wsl://Ubuntu-24.04/home/me", "C:\\work"), "wsl://Ubuntu-24.04/home/me");
  assert.equal(resolveTyped("wsl://Debian%2012/", ""), "wsl://Debian%2012/");
});

test("wsl:// 按 / 拼接，发行版根不留双斜杠、编码过的发行版名原样保留", () => {
  assert.equal(joinPath("wsl://Ubuntu-24.04/", "home"), "wsl://Ubuntu-24.04/home");
  assert.equal(joinPath("wsl://Ubuntu-24.04/home", "me"), "wsl://Ubuntu-24.04/home/me");
  assert.equal(joinPath("wsl://Ubuntu-24.04/home", "sub/notes.md"), "wsl://Ubuntu-24.04/home/sub/notes.md");
  assert.equal(joinPath("wsl://Debian%2012/", "etc"), "wsl://Debian%2012/etc");
  assert.equal(joinPath("wsl://Ubuntu-24.04/home", ".bashrc"), "wsl://Ubuntu-24.04/home/.bashrc");
});

test("wsl:// 的文件名取最后一段；编码的发行版根解出可读名字", () => {
  assert.equal(fileNameOf("wsl://Ubuntu-24.04/home/me/proj"), "proj");
  assert.equal(fileNameOf("wsl://Ubuntu-24.04/home/me/proj/"), "proj");
  assert.equal(fileNameOf("wsl://Ubuntu-24.04/"), "Ubuntu-24.04");
  assert.equal(fileNameOf("wsl://Debian%2012/"), "Debian 12");
  assert.equal(fileNameOf("wsl://Debian%2012"), "Debian 12");
  assert.equal(fileNameOf("wsl://Debian%2012/home"), "home");
});

test("wsl:// 下的相对路径按当前 WSL 目录拼，编码的发行版名往返不变", () => {
  assert.equal(resolveTyped("notes/today.md", "wsl://Ubuntu-24.04/home"), "wsl://Ubuntu-24.04/home/notes/today.md");
  assert.equal(resolveTyped("./a.txt", "wsl://Debian%2012/"), "wsl://Debian%2012/a.txt");
  // 根上拼一层：仍是绝对路径，再拼一层还认得发行版
  const one = joinPath("wsl://Debian%2012/", "home");
  assert.equal(isAbsolutePath(one), true);
  assert.equal(joinPath(one, "me"), "wsl://Debian%2012/home/me");
});

// ---------------------------------------------------------------- WSL 的 UNC 与跳转框归一（#1167）

test("wsl:// 与 \\\\wsl.localhost / \\\\wsl$ 的 UNC 都归一成标准虚拟路径", () => {
  assert.equal(normalizeWslInput("\\\\wsl.localhost\\Ubuntu-24.04\\home\\me"), "wsl://Ubuntu-24.04/home/me");
  assert.equal(normalizeWslInput("\\\\wsl$\\Ubuntu-24.04\\home\\me\\"), "wsl://Ubuntu-24.04/home/me");
  assert.equal(normalizeWslInput("\\\\wsl$\\Ubuntu-24.04\\"), "wsl://Ubuntu-24.04/");
  assert.equal(normalizeWslInput("\\\\wsl.localhost\\Debian 12\\root"), "wsl://Debian%2012/root");
  assert.equal(normalizeWslInput("\\\\WSL$\\Ubuntu-24.04\\etc\\hosts"), "wsl://Ubuntu-24.04/etc/hosts");
  assert.equal(normalizeWslInput("wsl://Ubuntu-24.04"), "wsl://Ubuntu-24.04/");
  assert.equal(normalizeWslInput("wsl://Debian%2012/"), "wsl://Debian%2012/");
  assert.equal(normalizeWslInput("wsl://Debian%2012/home/me"), "wsl://Debian%2012/home/me");
  assert.equal(normalizeWslInput("C:\\work"), null);
  assert.equal(normalizeWslInput("\\\\srv\\share\\x"), null);
  assert.equal(normalizeWslInput(""), null);
});

test("WSL 虚拟路径转 UNC：发行版解码、Linux 段用反斜杠、根不带尾巴", () => {
  assert.equal(wslUncPath("wsl://Ubuntu-24.04/home/me/a.txt"), "\\\\wsl.localhost\\Ubuntu-24.04\\home\\me\\a.txt");
  assert.equal(wslUncPath("wsl://Ubuntu-24.04/"), "\\\\wsl.localhost\\Ubuntu-24.04");
  assert.equal(wslUncPath("wsl://Ubuntu-24.04"), "\\\\wsl.localhost\\Ubuntu-24.04");
  assert.equal(wslUncPath("wsl://Debian%2012/root/x"), "\\\\wsl.localhost\\Debian 12\\root\\x");
  // 非 WSL 路径原样通过（本机路径与 UNC 复制引用不变）
  assert.equal(wslUncPath("C:\\work\\a.txt"), "C:\\work\\a.txt");
  assert.equal(wslUncPath("\\\\srv\\share\\x"), "\\\\srv\\share\\x");
  assert.equal(wslUncPath(""), "");
});

test("WSL 虚拟 ↔ UNC 往返：编码过的发行版名与目录层级保持不变", () => {
  for (const v of [
    "wsl://Ubuntu-24.04/",
    "wsl://Ubuntu-24.04/home/me",
    "wsl://Ubuntu-24.04/home/me/proj/a.txt",
    "wsl://Debian%2012/",
    "wsl://Debian%2012/root/x",
  ]) {
    assert.equal(normalizeWslInput(wslUncPath(v)), v);
  }
});

test("引用路径的引号规则按 UNC 结果判断（发行版名带空格也要括起来）", () => {
  assert.equal(quotePathArg("wsl://Ubuntu-24.04/home/me/a.txt"), "\\\\wsl.localhost\\Ubuntu-24.04\\home\\me\\a.txt");
  assert.equal(quotePathArg("wsl://Debian%2012/root/x"), '"\\\\wsl.localhost\\Debian 12\\root\\x"');
  assert.equal(quotePathArg("C:\\Program Files\\x"), '"C:\\Program Files\\x"');
  assert.equal(quotePathArg("C:\\work\\a.txt"), "C:\\work\\a.txt");
});

// ---------------------------------------------------------------- 非 WSL 入口拒收 / 开关露出的位置（#1170 review）

test("isWslInput：wsl:// 虚拟路径与 wsl.localhost / wsl$ 的 UNC 都认，普通路径不认", () => {
  assert.equal(isWslInput("wsl://Ubuntu-24.04/home/me"), true);
  assert.equal(isWslInput("  WSL://Debian%2012/  "), true);
  assert.equal(isWslInput("\\\\wsl.localhost\\Ubuntu-24.04\\home\\me"), true);
  assert.equal(isWslInput("\\\\wsl$\\Ubuntu-24.04\\"), true);
  assert.equal(isWslInput("C:\\work"), false);
  assert.equal(isWslInput("\\\\srv\\share\\x"), false);
  assert.equal(isWslInput("/home/me"), false);
  assert.equal(isWslInput(""), false);
});

test("showsWslSwitch：只在「此电脑」（空串）与 WSL 目录露出，POSIX 根页 / 普通目录不露", () => {
  assert.equal(showsWslSwitch(""), true);
  assert.equal(showsWslSwitch("wsl://Ubuntu-24.04/"), true);
  assert.equal(showsWslSwitch("wsl://Ubuntu-24.04/home/me"), true);
  assert.equal(showsWslSwitch("/"), false);
  assert.equal(showsWslSwitch("/home/me"), false);
  assert.equal(showsWslSwitch("C:\\work"), false);
});

test("WSL 路径里的 .. 夹在发行版根内，不逃出发行版", () => {
  assert.equal(normalizeWslInput("wsl://Ubuntu-24.04/../../../etc"), "wsl://Ubuntu-24.04/etc");
  assert.equal(normalizeWslInput("\\\\wsl.localhost\\Ubuntu-24.04\\home\\..\\..\\..\\root"), "wsl://Ubuntu-24.04/root");
});

test("发行版名带分隔符 / .. 的输入被拒收，不逃出宿主根", () => {
  assert.equal(normalizeWslInput("wsl://..%2F..%2Fetc/passwd"), null);
  assert.equal(normalizeWslInput("wsl://..%5Cwin/x"), null);
  assert.equal(normalizeWslInput("\\\\wsl.localhost\\..\\etc"), null);
});
