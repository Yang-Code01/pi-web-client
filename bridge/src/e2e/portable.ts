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

/** `p` 落在 `dir` 之下（含它自己）。两边都先统一分隔符再比，Windows 上大小写不敏感。 */
function underDir(p: string, dir: string): boolean {
  const one = flatPath(p).replace(/\/+$/, "").toLowerCase();
  const base = flatPath(dir).replace(/\/+$/, "").toLowerCase();
  return !!base && (one === base || one.startsWith(`${base}/`));
}

/**
 * 命令里点名的脚本文件 —— 这一类绝对路径守卫看不见。
 *
 * 现场（2026-12，用户报）：`bash .agents/skills/cas3-plan-e2e/scripts/e2e.sh …` 发出去了，
 * `foreignPaths` 一个字没报（它是相对路径，按 D574 的约定「相对本来就是便携的」），可那个脚本住在
 * 发布者工作区里、不在用例目录里，所以没进包。装到别人机器上，相对路径按**他**的工作目录解析 →
 * `No such file or directory`，exit 127。
 *
 * 判据不是「在不在本机」，而是**会不会随包发出去**：只有落在用例目录里（`<case>/…`）的那一份才在
 * zip 里。包外的引用要么拷进包，要么在 `case.json` 里声明 `repoScripts: true`（意思是「这条用例要在
 * 自带这些脚本的工作区里跑」），否则发出去就是别人跑不了。
 */
export interface ScriptRef {
  /** 命令里写的那一段（原样，报错文案要用它）。 */
  text: string;
  /** 在用例目录里 = 会随包发出去。 */
  ships: boolean;
  /** 按 `cwd` 解析后本机有没有它；解析不了（没写运行目录、又是相对路径）时为 null。 */
  exists: boolean | null;
}

const REF_EXT = /\.(sh|bash|zsh|py|js|mjs|cjs|ts|mts|ps1|bat|cmd)$/i;
/** 后面紧跟脚本名的解释器：`python run.py` 里的 `run.py` 没有分隔符，也算点名。 */
const INTERPRETERS = new Set([
  "bash",
  "sh",
  "zsh",
  "dash",
  "python",
  "python3",
  "py",
  "node",
  "deno",
  "bun",
  "tsx",
  "pwsh",
  "powershell",
  "java",
]);

/** 算不算「命令点名了一个要执行的文件」：带脚本扩展名，且要么带路径分隔符、要么紧跟在解释器后面。 */
function isRef(tok: string, prev: string): boolean {
  if (!tok || tok.startsWith("-") || !REF_EXT.test(tok)) return false;
  // `-m "改 msg.py"` 那种参数里的文件名不算点名：没有分隔符，前面也不是解释器。
  return /[/\\]/.test(tok) || INTERPRETERS.has(prev.toLowerCase());
}

/**
 * 命令里点名的脚本（相对 / 绝对 / `<case>` / `<cwd>` 写法都认）。
 * `cwd` 是解析相对路径的基准：存用例时传发布者写的工作目录，执行时传这台机器上的真实目录。
 */
export function scriptRefs(command: string, caseDirAbs: string, cwd = ""): ScriptRef[] {
  const base = looksAbsolute(cwd) ? cwd : "";
  const out: ScriptRef[] = [];
  const seen = new Set<string>();
  const toks = shellTokens(command);
  for (let i = 0; i < toks.length; i++) {
    const prev = i ? toks[i - 1] : "";
    const tok = toks[i];
    if (!isRef(tok, prev)) continue;
    const text = expandTokens(tok, { cwd: base, caseDir: caseDirAbs });
    const key = flatPath(text).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const abs = looksAbsolute(text) ? text : base ? path.resolve(base, text) : "";
    out.push({
      text: tok,
      // 随包发的只有两种写法：命令里就写了 `<case>/…`，戒它指向的就是用例目录里的一个绝对路径
      // （发布时会被换成 `<case>`）。相对写法不算：执行时它是按执行者的目录解析的。
      ships: tok.includes(CASE_TOKEN) || (!!abs && underDir(abs, caseDirAbs)),
      exists: abs ? fs.existsSync(abs) : null,
    });
  }
  return out;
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
  /** 命令点名了、但不在用例目录里的脚本（不会随包发出去）。`repoScripts: true` 才算声明过。 */
  refs: ScriptRef[];
  /** 这条用例声明了「要在自带这些脚本的工作区里跑」。 */
  declared: boolean;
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
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    for (const hit of foreignPaths(line)) if (!out.includes(hit)) out.push(hit);
    if (out.length >= 3) break;
  }
  return out;
}

/**
 * 存用例时就把发布时才会冒出来的问题说出来（D577）：用户现场是 AI 存了 11 条带本机路径的命令，
 * 直到在局域网市场点「发布」才被 D574 拒掉，而那时写命令的会话早就结束了。判据与 `publishable()`
 * 同一套（`toPortable` + `foreignPaths`），存不存照旧由调用方决定 —— 这里只体检、不拦。
 */
export function portableReport(
  meta: { command?: string; cwd?: string; repoScripts?: boolean },
  caseDirAbs: string,
): PortableReport {
  const cwd = String(meta.cwd ?? "").trim();
  const base = looksAbsolute(cwd) ? cwd : "";
  const command = toPortable(String(meta.command ?? ""), { cwd: base, caseDir: caseDirAbs });
  const foreign = foreignPaths(command);
  const scripts = scriptFiles(caseDirAbs)
    .map((file) => ({ file, paths: scriptForeign(`${caseDirAbs}/${file}`) }))
    .filter((s) => s.paths.length)
    .slice(0, 10);
  const refs = scriptRefs(command, caseDirAbs, base).filter((r) => !r.ships);
  const declared = meta.repoScripts === true;
  const ok = !foreign.length && !scripts.length && (!refs.length || declared);
  if (ok) return { ok, foreign, scripts, refs, declared };
  const refHint = refs.length
    ? `命令里点名的脚本不在用例包里（${refs.map((r) => r.text).join("、")}）：只有用例目录里的文件会随包发出去，` +
      "别人装上后这条相对路径是按**他的**工作目录解析的，必然 No such file or directory（exit 127）。" +
      "要么把脚本拷进用例目录（回包里的 dir）用 <case>/… 引用；要么这条就是「在执行者自己也有的那个仓库里跑」——"
    : "";
  const tail =
    "命令里用 <case>/… 引用脚本；运行目录写 <cwd>；解释器写 python / bash（走 PATH），不写全路径；" +
    "脚本里的 sys.path / import 用相对自己的路径。改完再 save_case 一次，直到 portable.ok 为 true。";
  const hint = refs.length
    ? `${refHint}在 case.json 里写 "repoScripts": true 声明它，并在 CASE.md 的「前置」里写清要先装什么。${tail}`
    : `这条用例换台机器跑不了，发布到局域网市场时会被拒或装了跑坏。改法：脚本拷进用例目录（回包里的 dir），${tail}`;
  return { ok, foreign, scripts, refs, declared, hint };
}

/** 本机的绝对路径、而这台机器上没有它（D574）：面板标一句、运行降级都用这一条判据。 */
export function missingHere(p: string): boolean {
  const s = String(p ?? "").trim();
  return !!s && looksAbsolute(s) && !isDir(s);
}
