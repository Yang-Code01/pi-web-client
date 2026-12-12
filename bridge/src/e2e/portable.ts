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
import path from "node:path";
import { bundleFile, checkLegacy, decodeBundle, prefix, type Bundle } from "./bundle.ts";
import { localProfile } from "./environment.ts";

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
export function foreignPaths(command: string, depth = 0): string[] {
  const out: string[] = [];
  const add = (hit: string) => {
    if (hit && !out.includes(hit)) out.push(hit);
  };
  for (const tok of shellTokens(command)) {
    // `\"D:/my work/x.sh\"` 这种带空格的路径必须整截留下：按空白劈开会把拒发理由截成 `D:/my`。
    if (!tok) continue;
    // `bash -lc 'cd /c/x && "C:/py.exe" run.py'`：引号里是一整条命令，不是一个路径。不拆开就会把
    // 「/c/x && … run.py」整段当成一个路径报出来，里面第二个本机路径还被藏住（D577 用户现场）。
    if (depth < 3 && isNestedCommand(tok)) {
      for (const hit of foreignPaths(tok, depth + 1)) add(hit);
      continue;
    }
    if (tok.includes("://")) continue;
    add(pathHead(tok));
  }
  return out;
}

/** 引号里包着的是一整条命令（`-c` 的参数）：有空白，且带内层引号或 shell 连接符。 */
function isNestedCommand(tok: string): boolean {
  return /\s/.test(tok) && (/["']/.test(tok) || /&&|\|\||;|\|/.test(tok));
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

/** `save_case` 当场的便携体检（D577）。`ok:false` 时发布一定会被拒，或者装到别人机器上跑不起来。 */
export interface PortableReport {
  ok: boolean;
  /** 命令里换不成 `<cwd>` / `<case>` 的本机绝对路径（发布时就拒在这几个上）。 */
  foreign: string[];
  /** 用例目录里的脚本写死的本机绝对路径（发布不拦，但装到别人机器上会跑坏）。 */
  scripts: { file: string; paths: string[] }[];
  configuration?: { mode: "embedded" | "local-profile" | "none"; publisherReady: boolean; profile?: string };
  hint?: string;
}

const SCRIPT_EXT = /\.(py|sh|bash|js|mjs|cjs|ts|ps1|bat|cmd|json|ya?ml|toml|ini|cfg)$/i;
const SKIP_DIRS = new Set(["node_modules", "__pycache__", ".git", ".venv", "venv"]);
const SCAN_MAX_FILES = 200;
const SCAN_MAX_BYTES = 256 * 1024;

/** 用例目录里会被随包发出去的脚本（不含 `case.json` —— 它的命令与 cwd 单独查）。 */
function scriptFiles(dir: string, rel = "", out: string[] = []): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (out.length >= SCAN_MAX_FILES) break;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) scriptFiles(`${dir}/${e.name}`, r, out);
    } else if (e.isFile() && r !== "case.json" && SCRIPT_EXT.test(e.name)) out.push(r);
  }
  return out;
}

/** 一个脚本里写死的本机绝对路径（逐行查，注释也算 —— 宁可多报一句，提示不拦发布）。 */
function scriptForeign(abs: string): string[] {
  let text: string;
  try {
    if (fs.statSync(abs).size > SCAN_MAX_BYTES) return [];
    text = fs.readFileSync(abs, "utf8");
  } catch {
    return [];
  }
  return textForeign(text);
}
function textForeign(text: string) {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    for (const hit of foreignPaths(line)) if (!out.includes(hit)) out.push(hit);
    if (out.length >= 3) break;
  }
  return out;
}

export function bundleReport(b: Bundle): PortableReport {
  const scripts = Object.entries(b.files)
    .filter(([file]) => SCRIPT_EXT.test(file))
    .map(([file, text]) => ({ file, paths: textForeign(text) }))
    .filter((s) => s.paths.length)
    .slice(0, 10);
  let profileError = "";
  if (b.profile) {
    try {
      localProfile(b.profile, b.environment);
    } catch (err) {
      profileError = err instanceof Error ? err.message : "本机授权配置不可用";
    }
  }
  const publisherReady = !profileError;
  const configuration: PortableReport["configuration"] = {
    mode: b.profile ? "local-profile" : b.environment ? "embedded" : "none",
    publisherReady,
    profile: b.profile,
  };
  const ok = publisherReady && !scripts.length;
  const hint = [
    scripts.length ? "请移除脚本中的本机路径。" : "",
    profileError ? `${profileError}\n当前仅保存草稿。` : "",
    b.profile ? "接收方也必须已有匹配授权，不能视为免配置用例。" : "",
  ].join("");
  return { ok, foreign: [], scripts, configuration, ...(hint ? { hint } : {}) };
}
/**
 * 存用例时就把发布时才会冒出来的问题说出来（D577）：用户现场是 AI 存了 11 条带本机路径的命令，
 * 直到在局域网市场点「发布」才被 D574 拒掉，而那时写命令的会话早就结束了。判据与 `publishable()`
 * 同一套（`toPortable` + `foreignPaths`），存不存照旧由调用方决定 —— 这里只体检、不拦。
 */
function legacyReason(command: string): string {
  try {
    checkLegacy(command);
    return "";
  } catch (err) {
    return err instanceof Error ? err.message : "命令依赖项目工作区，请改用 bundle";
  }
}

export function portableReport(meta: { command?: string; cwd?: string }, caseDirAbs: string): PortableReport {
  const id = meta.command?.trim();
  if (id?.startsWith(prefix)) {
    try {
      return bundleReport(decodeBundle(id, fs.readFileSync(path.join(caseDirAbs, bundleFile(id)), "utf8")));
    } catch {
      return { ok: false, foreign: [], scripts: [], hint: "无法校验当前用例包，请重新提交 bundle" };
    }
  }
  const cwd = String(meta.cwd ?? "").trim();
  const command = toPortable(String(meta.command ?? ""), {
    cwd: looksAbsolute(cwd) ? cwd : "",
    caseDir: caseDirAbs,
  });
  const legacyError = legacyReason(command);
  const foreign = foreignPaths(command);
  const scripts = scriptFiles(caseDirAbs)
    .map((file) => ({ file, paths: scriptForeign(`${caseDirAbs}/${file}`) }))
    .filter((s) => s.paths.length)
    .slice(0, 10);
  const ok = !legacyError && !foreign.length && !scripts.length;
  if (ok) return { ok, foreign, scripts };
  const baseHint =
    "这条用例换台机器跑不了，发布到局域网市场时会被拒或装了跑坏。改法：脚本拷进用例目录（回包里的 dir），" +
    "命令里用 <case>/… 引用；运行目录写 <cwd>；解释器写 python / bash（走 PATH），不写全路径；" +
    "脚本里的 sys.path / import 用相对自己的路径。改完再 save_case 一次，直到 portable.ok 为 true。";
  const hint = legacyError ? `${legacyError}。${foreign.length || scripts.length ? baseHint : ""}` : baseHint;
  return { ok, foreign, scripts, hint };
}

/** 本机的绝对路径、而这台机器上没有它（D574）：面板标一句、运行降级都用这一条判据。 */
export function missingHere(p: string): boolean {
  const s = String(p ?? "").trim();
  return !!s && looksAbsolute(s) && !isDir(s);
}
