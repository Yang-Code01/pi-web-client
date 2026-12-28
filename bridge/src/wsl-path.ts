/**
 * `wsl://` 虚拟路径的语法规则（#1164 / #1165）：桥端、页面与格纹行共用同一份，别各写一版。
 *
 * 纯函数、不碰 Node / DOM：共享白名单见 `eslint.config.mjs` 的 `SHARED_BRIDGE`。
 * 对外只认虚拟路径 `wsl://<发行版>/<Linux 绝对路径>`（发行版名 URL 编码）；
 * UNC（`\\wsl.localhost\<发行版>\…` / 旧的 `\\wsl$\…`）只在输入归一与引用 / 复制出口出现。
 */

export interface WslPath {
  distro: string;
  linuxPath: string;
}

const WSL_RE = /^wsl:\/\/([^/]+)(\/.*)?$/i;
const UNC_RE = /^\\\\wsl(?:\$|\.localhost)\\([^\\/]+)(?:\\(.*))?$/i;

/** `wsl://<发行版>/…` 虚拟路径（#1164）：桥端把 WSL 根翻成宿主 UNC，前端只认这个前缀。 */
export function isWslPath(p: string): boolean {
  return /^wsl:\/\//i.test(p.trim());
}

/** 输入看起来是不是一条 WSL 路径（虚拟 `wsl://…` 或 `\\wsl.localhost\…` / 旧的 `\\wsl$\…`）。 */
export function isWslInput(raw: string): boolean {
  return isWslPath(raw) || UNC_RE.test(raw.trim());
}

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

/** 发行版名是宿主根下的一级目录名：不能为空 / `.` / `..`，也不能带路径分隔符或 NUL（`..%2F` 这类会逃出宿主根）。 */
function validDistro(name: string): boolean {
  return Boolean(name) && name !== "." && name !== ".." && !/[\\/\0]/.test(name);
}

/** 识别并归一 `wsl://` 路径；不是就返回 null。`..` 会被夹在根内，不会逃出该发行版。 */
export function parseWslPath(raw: string): WslPath | null {
  const m = WSL_RE.exec(raw.trim());
  if (!m) return null;
  let distro: string;
  try {
    distro = decodeURIComponent(m[1]);
  } catch {
    return null;
  }
  if (!validDistro(distro)) return null;
  return { distro, linuxPath: cleanLinuxPath(m[2] ?? "/") };
}

/** 虚拟路径的标准形状：根带末尾斜杠（`wsl://Ubuntu-24.04/`），发行版名 URL 编码。 */
export function formatWslPath(distro: string, linuxPath = "/"): string {
  return `wsl://${encodeURIComponent(distro)}${cleanLinuxPath(linuxPath)}`;
}

/** 粘贴进来的 WSL 路径归一：`wsl://...`、`\\wsl.localhost\...`、旧的 `\\wsl$\...` 都给标准虚拟路径。 */
export function normalizeWslInput(raw: string): string | null {
  const virtual = parseWslPath(raw);
  if (virtual) return formatWslPath(virtual.distro, virtual.linuxPath);
  const m = UNC_RE.exec(raw.trim());
  if (!m) return null;
  if (!validDistro(m[1])) return null;
  return formatWslPath(m[1], `/${(m[2] ?? "").replace(/\\/g, "/")}`);
}

/** 引用 / 复制路径出口所需的 UNC 写法：`wsl://…` → `\\wsl.localhost\<发行版>\…`（非 WSL 返回 null）。 */
export function wslUncPathOf(p: string): string | null {
  const w = parseWslPath(p);
  if (!w) return null;
  const tail = w.linuxPath === "/" ? "" : w.linuxPath.split("/").filter(Boolean).join("\\");
  return tail ? `\\\\wsl.localhost\\${w.distro}\\${tail}` : `\\\\wsl.localhost\\${w.distro}`;
}
