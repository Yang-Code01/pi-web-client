/**
 * 用例的便携写法（D574）：发出去的包里不带发布者机器上的绝对路径。
 *
 * 现场（2026-12，用户报）：一条用例发到局域网市场，同事装了之后点「自动执行」→ 红条
 * 「开会话失败：工作目录不存在：C:/api/.scratch/e2e-plan-create-3001/e2e」。那条用例的 `cwd` 与
 * 命令都写着发布者的本机路径，而发布 → 安装这条链只是逐字照搬，于是坏数据一路顺畅地走到执行。
 *
 * 两个占位符就是全部约定：
 *   `<cwd>`   这条用例运行时的工作目录（= 开会话用的那个目录）
 *   `<case>`  用例自己装在哪（`<state>/e2e/<组>/<用例>`）：脚本随包一起发时才引用得到
 *
 * 三处用它：发布（`market-e2e.ts`）把发布者的本机路径换成占位符、换不掉的直接拒绝发；
 * 运行（`e2e/frames.ts`）把占位符换回这台机器上的真实目录；面板只看 `cwdMissing` 标一句。
 *
 * 为什么不做「路径不存在就猜一个」：猜出来的目录会让命令在错误的地方改人家的文件。宁可落到
 * 当前会话目录、并在第一句里把「原路径是发布者机器上的」写清楚（D574）。
 */
import fs from "node:fs";

/** 运行时的工作目录。 */
export const CWD_TOKEN = "<cwd>";
/** 用例自己的安装目录。 */
export const CASE_TOKEN = "<case>";

/** 正斜杠 + 收掉重复分隔符：盘符路径在 Windows 上大小写与分隔符都不敏感，比较前先统一。 */
function flatPath(p: string): string {
  return String(p ?? "")
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/");
}

/** 两个路径指的是不是同一个目录（Windows 上大小写不敏感，分隔符两种写法都要认）。 */
export function sameDir(a: string, b: string): boolean {
  const one = flatPath(a).replace(/\/+$/, "").toLowerCase();
  return !!one && one === flatPath(b).replace(/\/+$/, "").toLowerCase();
}

/**
 * 算不算绝对路径。**不用 `path.isAbsolute`**：它在 Linux 上不认 `C:/x`，而「这条用例是在 Windows
 * 上发布的」恰恰是最常见的现场 —— 判断必须跨平台一致，否则报错的那一端会随平台变。
 */
export function looksAbsolute(p: string): boolean {
  const s = String(p ?? "").trim();
  return /^[A-Za-z]:([\\/]|$)/.test(s) || s.startsWith("/") || s.startsWith("\\\\");
}

/**
 * 同一个目录在命令里可能的几种写法：`D:/a/b`（发布者常这么写）、`D:\a\b`、git-bash 的 `/d/a/b`。
 * 太短的（`.`、`web`）不参与替换 —— 拿 `.` 去全局替换会把命令里的每个句点都吃掉。
 */
function pathForms(dir: string): string[] {
  const fwd = flatPath(dir).replace(/\/+$/, "");
  if (fwd.length < 3 || !fwd.includes("/")) return [];
  const out = [fwd, fwd.replace(/\//g, "\\")];
  const m = /^([A-Za-z]):\//.exec(fwd);
  if (m) out.push(`/${m[1].toLowerCase()}/${fwd.slice(3)}`);
  return out;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 把 `text` 里出现的 `dir` 换成占位符。后面紧跟名字字符时不算命中：`cwd` 是 `D:/a/b` 时
 * `D:/a/bc` 不能被替换成 `<cwd>c`。
 */
function replaceDir(text: string, dir: string, token: string): string {
  let out = text;
  for (const form of pathForms(dir)) {
    out = out.replace(new RegExp(`${escapeRe(form)}(?![A-Za-z0-9._~-])`, "gi"), token);
  }
  return out;
}

/** 发布前：把发布者的工作目录与用例目录换成占位符（两个都为空时原样返回）。 */
export function toPortable(text: string, dirs: { cwd?: string; caseDir?: string }): string {
  let out = text;
  if (dirs.cwd) out = replaceDir(out, dirs.cwd, CWD_TOKEN);
  if (dirs.caseDir) out = replaceDir(out, dirs.caseDir, CASE_TOKEN);
  return out;
}

/** 运行时：把占位符换成本机的真实目录。统一正斜杠 —— 发布者写的命令基本是 git-bash 那一套。 */
export function expandTokens(text: string, dirs: { cwd?: string; caseDir?: string }): string {
  let out = String(text ?? "")
    .split(CWD_TOKEN)
    .join(flatPath(dirs.cwd ?? ""));
  out = out.split(CASE_TOKEN).join(flatPath(dirs.caseDir ?? ""));
  return out;
}

/**
 * 命令里残留的「本机绝对路径」：盘符锚定（`C:/x`、`C:\x`）或 git-bash 的盘符（`/c/x`）。
 *
 * 只认这两种写法是故意的 —— URL（`http://…`）、页面路径（`/planning/plannings`）、正则里的斜杠
 * 都不是本机路径，误报会让发布变成一场猜谜。**匹配必须落在 token 的头上**（开头，或紧跟 `=` / 引号）：
 * `s/a/b/g`、`feature/a/b` 里的 `/a/` 只看“一字母一段”就会被当成盘符，而那只是一个相对路径。
 *
 * 拦下来的这些换不成占位符（它们不在工作目录之下，也不在这条用例的包里），发出去就是别人跑不了，
 * 所以发布时直接拒绝（D574）。
 */
export function foreignPaths(command: string): string[] {
  const out: string[] = [];
  for (const tok of shellTokens(command)) {
    // `\"D:/my work/x.sh\"` 这种带空格的路径必须整截留下：按空白劈开会把拒发理由截成 `D:/my`。
    if (!tok || tok.includes("://")) continue;
    const hit = pathHead(tok);
    if (!hit || out.includes(hit)) continue;
    out.push(hit);
  }
  return out;
}

/** 按 shell 的习惯切 token：引号里的空格不切，引号本身不留在 token 里（只用来算「路径从哪开始」）。 */
function shellTokens(command: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote = "";
  for (const ch of String(command ?? "")) {
    if (quote) {
      if (ch === quote) quote = "";
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur) out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/** token 里那截盘符路径（从它开头算起）；没有就返回空串。 */
function pathHead(tok: string): string {
  const m = /(?:^|[\s"'=])((?:[A-Za-z]:[\\/]|\/[A-Za-z]\/))/.exec(tok);
  if (!m) return "";
  const hit = tok.slice(m.index + m[0].length - m[1].length).replace(/[.,;:)\]}"']+$/, "");
  // `C:` 这种只剩盘符、后面没有分隔符的不算路径。
  const rest = hit.replace(/^[A-Za-z]:/, "");
  return rest.includes("/") || rest.includes("\\") ? hit : "";
}

/** 一条路径在本机是不是一个存在的目录。`cwdMissing` 与运行时的降级走同一条判据。 */
export function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** 本机的绝对路径、而这台机器上没有它（D574）：面板标一句、运行降级都用这一条判据。 */
export function missingHere(p: string): boolean {
  const s = String(p ?? "").trim();
  return !!s && looksAbsolute(s) && !isDir(s);
}
