/**
 * 路径与文件名的纯函数：dirpicker 的跳转框、repossheet 的路径输入、附件多选的去重都从这里取。
 * 单独一个模块是为了让 `dirpicker.ts` 不再背着这些与 UI 无关的字符串处理（D498 行数棘轮）。
 */

export const IMAGE_FILES = /\.(png|jpe?g|gif|webp|bmp|avif|svg)$/i;
/** 只敲盘符（`C:`）—— 那颗盘的根，不是相对路径。 */
export const BARE_DRIVE = /^[A-Za-z]:$/;

/** Today → 18:37, this year → 11-01, older → 2025-12-31 (same idea as the composer's activity peek). */
export function formatTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, "0");
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.getFullYear() === now.getFullYear()) return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Explorer 的「复制为路径」会带上一对引号；手输时也常把整条路径括起来。 */
export function cleanPath(raw: string): string {
  let s = raw.trim();
  if (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))))
    s = s.slice(1, -1).trim();
  return s;
}

/** `wsl://<发行版>/…` 虚拟路径（#1164）：桥端把 WSL 根翻成宿主 UNC，前端只认这个前缀。 */
export function isWslPath(p: string): boolean {
  return /^wsl:\/\//i.test(p.trim());
}

const WSL_VIRTUAL_RE = /^wsl:\/\/([^/]+)(\/.*)?$/i;
const WSL_UNC_RE = /^\\\\wsl(?:\$|\.localhost)\\([^\\/]+)(?:\\(.*))?$/i;

/** Linux 路径段归一：分隔符统一成 `/`、去空段、`.` 与 `..` 在根内解决（`..` 不逃出根）。 */
function cleanLinuxPath(raw: string): string {
  const parts: string[] = [];
  for (const seg of raw.replace(/\\/g, "/").split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.length ? `/${parts.join("/")}` : "/";
}

/**
 * 跳转框收到的 WSL 输入归一（#1167）：`wsl://…`、`\\wsl.localhost\<发行版>\…`、旧的 `\\wsl$\…`
 * 都变成标准虚拟路径 `wsl://<编码发行版>/<Linux 路径>`（根带末尾斜杠）；不是 WSL 路径返回 null。
 * 规则与桥端 `bridge/src/wsl.ts` 同源：对外只认虚拟路径，UNC 只在引用 / 复制出口出现。
 */
export function normalizeWslInput(raw: string): string | null {
  const text = raw.trim();
  const virtual = WSL_VIRTUAL_RE.exec(text);
  if (virtual) {
    let distro: string;
    try {
      distro = decodeURIComponent(virtual[1]);
    } catch {
      return null;
    }
    if (!distro) return null;
    return `wsl://${encodeURIComponent(distro)}${cleanLinuxPath(virtual[2] ?? "/")}`;
  }
  const unc = WSL_UNC_RE.exec(text);
  if (!unc) return null;
  return `wsl://${encodeURIComponent(unc[1])}${cleanLinuxPath(unc[2] ?? "/")}`;
}

/**
 * 引用 / 复制路径出口（#1167）：`wsl://…` → Windows 侧能直接读的 `\\wsl.localhost\<发行版>\…`。
 * 非 WSL 路径原样返回：本机盘符与原生 UNC 的引用 / 复制行为不变。
 */
export function wslUncPath(p: string): string {
  const m = WSL_VIRTUAL_RE.exec(p.trim());
  if (!m) return p;
  let distro: string;
  try {
    distro = decodeURIComponent(m[1]);
  } catch {
    return p;
  }
  if (!distro) return p;
  const linux = cleanLinuxPath(m[2] ?? "/");
  const tail = linux === "/" ? "" : linux.split("/").filter(Boolean).join("\\");
  return tail ? `\\\\wsl.localhost\\${distro}\\${tail}` : `\\\\wsl.localhost\\${distro}`;
}

/** 「引用 / 引用当前文件夹」拼进输入框的那段文本：WSL 转 UNC；结果里有空白才包引号。 */
export function quotePathArg(p: string): string {
  const out = wslUncPath(p);
  return /\s/.test(out) ? `"${out}"` : out;
}

/** 盘符、UNC、POSIX 根、WSL 虚拟路径（`wsl://<发行版>/…`）都算绝对路径；Windows 的「无盘符根路径」另算，见 resolveTyped。 */
export function isAbsolutePath(p: string): boolean {
  return isWslPath(p) || /^[A-Za-z]:[\\/]/.test(p) || /^[\\/]{2}[^\\/]/.test(p) || p.startsWith("/");
}

export function joinPath(base: string, name: string, rel?: string): string {
  if (!base) return rel ?? name;
  const sep = base.includes("/") && !base.includes("\\") ? "/" : "\\";
  // `rel` 是子目录检索条目的真路径（桥端 `path.join(abs, rel)`，用 `/` 分），分隔符跟 base 统一。
  return `${base.replace(/[\\/]+$/, "")}${sep}${(rel ?? name).replace(/[\\/]+/g, sep)}`;
}

export function fileNameOf(p: string): string {
  // WSL 根只有发行版这一段（名字是 URL 编码的）：悬停 / 最近目录用它当标签，解成可读名字。
  const wslRoot = /^wsl:\/\/([^/]+)\/*$/i.exec(p.trim());
  if (wslRoot) {
    try {
      return decodeURIComponent(wslRoot[1]);
    } catch {
      return wslRoot[1];
    }
  }
  return (
    p
      .split(/[\\/]+/)
      .filter(Boolean)
      .pop() ?? p
  );
}

/**
 * D163: `text` 是否已经作为**一整个 token** 出现在 `hay` 里（左右只认空白、引号或字符串边缘）。
 * 边界别放宽到 `.` `,` `;` —— 输入框里写着 `F:\a.txt` 时，引用目录 `F:\a` 会被误判成「已在输入框」而
 * 插不进去，而插进去的那份带空格，本来就是空白隔开的。
 * Windows 路径不区分大小写：两边都像 Windows 路径时按小写比，否则保持原样（POSIX 上 `A` 与 `a` 是两份文件）。
 */
export function hasPathToken(hay: string, text: string): boolean {
  if (!hay || !text) return false;
  const winPath = (s: string): boolean => /^[A-Za-z]:[\\/]/.test(s) || s.includes("\\");
  const ci = winPath(hay) || winPath(text);
  const h = ci ? hay.toLowerCase() : hay;
  const t = ci ? text.toLowerCase() : text;
  const edge = (c: string): boolean => c === "" || /[\s"'`]/.test(c);
  for (let at = h.indexOf(t); at !== -1; at = h.indexOf(t, at + 1)) {
    const before = at > 0 ? h[at - 1] : "";
    const after = at + t.length < h.length ? h[at + t.length] : "";
    if (edge(before) && edge(after)) return true;
  }
  return false;
}

/**
 * 桥端会把相对路径解析到**它自己的 cwd**，那不是正在浏览的目录，所以相对路径先在这里拼好。
 * `\Users\me`（有根无盘符）落在当前盘上。
 */
export function resolveTyped(raw: string, base: string): string {
  const typed = cleanPath(raw);
  // `C:` 自己也常被敲（在盘符页跳盘）：没有 `\` 的盘符不是绝对路径，但意图就是那颗盘。先归一，
  // 免得盘符页（base 为空）在下面的早返回里把它原样交给桥端，按 bridge 自己的 cwd 解析。
  if (BARE_DRIVE.test(typed)) return `${typed}\\`;
  if (!typed || !base) return typed;
  if (/^[\\/]/.test(typed) && !/^[\\/]{2}/.test(typed) && /^[A-Za-z]:/.test(base)) return `${base.slice(0, 2)}${typed}`;
  if (isAbsolutePath(typed)) return typed;
  // `./a.txt` 拼出来是 `base/./a.txt`：桥端能 resolve，但报错里很难看。
  const rel = typed.replace(/^(\.[\\/])+/, "");
  return rel ? joinPath(base, rel) : base;
}
