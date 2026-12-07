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

/** 盘符、UNC、POSIX 根都算绝对路径；Windows 的「无盘符根路径」另算，见 resolveTyped。 */
export function isAbsolutePath(p: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(p) || /^[\\/]{2}[^\\/]/.test(p) || p.startsWith("/");
}

export function joinPath(base: string, name: string): string {
  if (!base) return name;
  const sep = base.includes("/") && !base.includes("\\") ? "/" : "\\";
  return `${base.replace(/[\\/]+$/, "")}${sep}${name}`;
}

export function fileNameOf(p: string): string {
  return (
    p
      .split(/[\\/]+/)
      .filter(Boolean)
      .pop() ?? p
  );
}

/**
 * 桥端会把相对路径解析到**它自己的 cwd**，那不是正在浏览的目录，所以相对路径先在这里拼好。
 * `\Users\me`（有根无盘符）落在当前盘上。
 */
/**
 * D163: `text` 是否已经作为**一整个 token** 出现在 `hay` 里（左右只认空白、引号或字符串边缘）。
 * 边界别放宽到 `.` `,` `;` —— 输入框里写着 `F:\a.txt` 时，引用目录 `F:\a` 会被误判成「已在输入框」而
 * 插不进去，而插进去的那份带空格，本来就是空白隔开的。
 */
export function hasPathToken(hay: string, text: string): boolean {
  if (!hay || !text) return false;
  const edge = (c: string): boolean => c === "" || /[\s"'`]/.test(c);
  for (let at = hay.indexOf(text); at !== -1; at = hay.indexOf(text, at + 1)) {
    const before = at > 0 ? hay[at - 1] : "";
    const after = at + text.length < hay.length ? hay[at + text.length] : "";
    if (edge(before) && edge(after)) return true;
  }
  return false;
}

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
