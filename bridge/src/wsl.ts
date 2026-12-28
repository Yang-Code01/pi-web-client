/**
 * WSL 虚拟路径与发行版发现（#1165 / #1164）：桥端唯一认识 `wsl://` 的地方。
 *
 * - 对外（HTTP 接口）统一是 `wsl://<发行版>/<Linux 绝对路径>`，发行版名用 encodeURIComponent；
 * - 内部读写翻成宿主 UNC `\\wsl.localhost\<发行版>\<Linux 路径>`（`PI_WSL_HOST_ROOT` 可换 fixture 目录）；
 * - 发现发行版走 `wsl.exe -l -q`（UTF-16LE 输出），过滤 `docker-*` 并短时缓存 30 秒；
 *   `PI_WSL_DISTROS` 是测试缝：直接给一份逗号分隔的列表，跳过 wsl.exe。
 */
import { execFile } from "node:child_process";
import path from "node:path";

export interface WslPath {
  distro: string;
  linuxPath: string;
}

const WSL_RE = /^wsl:\/\/([^/]+)(\/.*)?$/i;
const UNC_RE = /^\\\\wsl(?:\$|\.localhost)\\([^\\/]+)(?:\\(.*))?$/i;
const DISTRO_TTL_MS = 30_000;

/** 测试缝：`PI_WSL_HOST_ROOT` 把默认宿主根换成 fixture 目录（POSIX 上用本地临时目录也能模拟）。 */
export function wslHostRoot(): string {
  const raw = (process.env.PI_WSL_HOST_ROOT ?? "").trim();
  if (!raw) return "\\\\wsl.localhost";
  const trimmed = raw.replace(/[\\/]+$/, "");
  return /^[A-Za-z]:$/.test(trimmed) ? `${trimmed}\\` : trimmed || raw;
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
  if (!distro) return null;
  let linuxPath = path.posix.normalize((m[2] ?? "/").replace(/\\/g, "/"));
  if (!linuxPath.startsWith("/")) linuxPath = `/${linuxPath}`;
  if (linuxPath.length > 1) linuxPath = linuxPath.replace(/\/+$/, "");
  return { distro, linuxPath: linuxPath || "/" };
}

/** 虚拟路径的标准形状：根带末尾斜杠（`wsl://Ubuntu-24.04/`），发行版名 URL 编码。 */
export function formatWslPath(distro: string, linuxPath = "/"): string {
  const clean = (linuxPath || "/").replace(/\/+$/, "");
  const tail = clean && clean !== "/" ? `/${clean.replace(/^\/+/, "")}` : "/";
  return `wsl://${encodeURIComponent(distro)}${tail}`;
}

/** 虚拟路径 → 宿主路径（默认 UNC，`PI_WSL_HOST_ROOT` 可指向 fixture 目录）。 */
export function wslToHost(distro: string, linuxPath = "/"): string {
  const root = wslHostRoot();
  const parts = linuxPath.split("/").filter(Boolean);
  return parts.length ? path.join(root, distro, ...parts) : path.join(root, distro);
}

/** `wsl://…` → 宿主路径；其它（盘符 / UNC / POSIX）原样返回（#1168 入口翻译）。 */
export function wslHostPathOf(raw: string): string {
  const w = parseWslPath(raw);
  return w ? wslToHost(w.distro, w.linuxPath) : raw;
}

/**
 * 宿主路径 → 虚拟路径（`wslHostToVirtual`）；不在 WSL 宿主根下就返回 null。
 * 用前缀比对而不是 `path.resolve`：默认根 `\\wsl.localhost` 没有共享名，Node 的 win32 `resolve`
 * 会把它错当成驱动器相对路径。
 */
export function wslHostToVirtual(hostPath: string): string | null {
  const root = wslHostRoot().replace(/[\\/]+$/, "");
  const candidate = hostPath.replace(/[\\/]+$/, "");
  const compare = (s: string): string => (process.platform === "win32" ? s.toLowerCase() : s);
  const foldedRoot = compare(root);
  const folded = compare(candidate);
  if (!folded.startsWith(foldedRoot) || folded.length <= foldedRoot.length) return null;
  const next = folded.charAt(foldedRoot.length);
  if (next !== "/" && next !== "\\") return null;
  const rest = hostPath
    .slice(root.length + 1)
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "");
  const parts = rest.split("/").filter(Boolean);
  if (!parts.length) return null;
  const distro = parts[0];
  const linuxPath = `/${parts.slice(1).join("/")}`;
  return formatWslPath(distro, linuxPath);
}

/** 虚拟路径的上一级：发行版根之上是「此电脑」（空串）。 */
export function wslParent(distro: string, linuxPath: string): string {
  if (linuxPath === "/") return "";
  return formatWslPath(distro, path.posix.dirname(linuxPath) || "/");
}

/** 粘贴进来的 WSL 路径归一：`wsl://...`、`\\wsl.localhost\...`、旧的 `\\wsl$\...` 都给标准虚拟路径。 */
export function normalizeWslInput(raw: string): string | null {
  const virtual = parseWslPath(raw);
  if (virtual) return formatWslPath(virtual.distro, virtual.linuxPath);
  const m = UNC_RE.exec(raw.trim());
  if (!m) return null;
  const rest = (m[2] ?? "").replace(/\\/g, "/");
  const linuxPath = rest ? `/${rest}` : "/";
  return formatWslPath(m[1], linuxPath);
}

/** `wsl.exe -l -q` 的输出是 UTF-16LE（可能带 BOM、CRLF、尾部 NUL）；按字节特征解码成一行一个名字。 */
export function parseWslOutput(raw: Buffer | string): string[] {
  let text: string;
  if (typeof raw === "string") text = raw;
  else {
    const bom = raw.length >= 2 && raw[0] === 0xff && raw[1] === 0xfe;
    const utf16le = bom || (raw.length % 2 === 0 && raw.includes(0));
    text = raw.toString(utf16le ? "utf16le" : "utf8");
  }
  return text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.replaceAll("\u0000", "").trim())
    .filter(Boolean);
}

/** 过滤 `docker-*` 发行版（大小写不敏感）、去空去重，保持发现顺序。 */
export function filterDistros(list: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    const name = raw.trim();
    if (!name || /^docker-/i.test(name) || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

interface DiscoveryCache {
  at: number;
  list: string[];
}
let distroCache: DiscoveryCache | null = null;
let distroPending: Promise<string[]> | null = null;

/** 仅测试用：让下一次 `listWslDistros()` 重新发现（环境变量覆盖不缓存）。 */
export function clearWslDistroCache(): void {
  distroCache = null;
  distroPending = null;
}

/** `PI_WSL_EXEC_HELPER`：测试缝，用一支 node 脚本顶掉 `wsl.exe`（同一条 argv 协议）。 */
export function hasWslExecHelper(): boolean {
  return (process.env.PI_WSL_EXEC_HELPER ?? "").trim() !== "";
}

/** 调 `wsl.exe` 的命令与参数；设了 `PI_WSL_EXEC_HELPER` 时改为 `node <脚本>`。 */
export function wslExecSpec(args: string[]): { cmd: string; args: string[] } {
  const helper = (process.env.PI_WSL_EXEC_HELPER ?? "").trim();
  if (helper) return { cmd: process.execPath, args: [helper, ...args] };
  return { cmd: "wsl.exe", args };
}

function overrideDistros(): string[] | null {
  const raw = process.env.PI_WSL_DISTROS;
  if (raw === undefined) return null;
  return filterDistros(raw.split(/[,\r\n]/));
}

function runWslList(): Promise<string[]> {
  return new Promise((resolve) => {
    try {
      const spec = wslExecSpec(["-l", "-q"]);
      execFile(
        spec.cmd,
        spec.args,
        { encoding: "buffer", timeout: 5000, windowsHide: true, maxBuffer: 1024 * 1024 },
        (err, stdout) => {
          if (err) return resolve([]);
          const buf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout ?? ""), "utf8");
          resolve(filterDistros(parseWslOutput(buf)));
        },
      );
    } catch {
      resolve([]);
    }
  });
}

/**
 * 本机 WSL 发行版列表（已过滤 `docker-*`）。只在「启用 WSL」的目录请求里调用，所以开关关着时
 * 这个函数根本不会被走到（不 spawn wsl.exe、不碰 UNC）。结果缓存 30 秒；同时进来的多个请求共用一次发现。
 * 找不到 `wsl.exe` / 它起不来 / 没有可用发行版都只是返回空数组，调用方据此不画分组、不报错。
 */
export async function listWslDistros(): Promise<string[]> {
  const override = overrideDistros();
  if (override !== null) return override;
  if (!hasWslExecHelper() && process.platform !== "win32") return [];
  if (distroCache && Date.now() - distroCache.at < DISTRO_TTL_MS) return distroCache.list;
  const pending = (distroPending ??= runWslList().then((list) => {
    distroCache = { at: Date.now(), list };
    distroPending = null;
    return list;
  }));
  return pending;
}
