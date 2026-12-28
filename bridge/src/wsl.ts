/**
 * WSL 虚拟路径与发行版发现（#1165 / #1164）：桥端唯一认识 `wsl://` 的地方。
 *
 * - 对外（HTTP 接口）统一是 `wsl://<发行版>/<Linux 绝对路径>`，发行版名用 encodeURIComponent；
 * - 内部读写翻成宿主 UNC `\\wsl.localhost\<发行版>\<Linux 路径>`（`PI_WSL_HOST_ROOT` 可换 fixture 目录）；
 * - 发现发行版走 `wsl.exe -l -q`（UTF-16LE 输出），过滤 `docker-*` 并短时缓存 30 秒；
 *   `PI_WSL_DISTROS` 是测试缝：直接给一份逗号分隔的列表，跳过 wsl.exe。
 */
import { execFile, execFileSync } from "node:child_process";
import path from "node:path";
import { formatWslPath, parseWslPath } from "./wsl-path.ts";

export { formatWslPath, parseWslPath } from "./wsl-path.ts";
export type { WslPath } from "./wsl-path.ts";

const DISTRO_TTL_MS = 30_000;
const WSL_TIMEOUT_MS = 5000;
const WSL_MAX_BUFFER = 1024 * 1024;

/** 测试缝：`PI_WSL_HOST_ROOT` 把默认宿主根换成 fixture 目录（POSIX 上用本地临时目录也能模拟）。 */
export function wslHostRoot(): string {
  const raw = (process.env.PI_WSL_HOST_ROOT ?? "").trim();
  if (!raw) return "\\\\wsl.localhost";
  const trimmed = raw.replace(/[\\/]+$/, "");
  return /^[A-Za-z]:$/.test(trimmed) ? `${trimmed}\\` : trimmed || raw;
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

/** 本机有没有可调的 `wsl.exe`（Windows 原生，或测试缝 `PI_WSL_EXEC_HELPER` 顶替）。 */
export function canUseWsl(): boolean {
  return hasWslExecHelper() || process.platform === "win32";
}

const wslRunOpts = {
  encoding: "buffer",
  timeout: WSL_TIMEOUT_MS,
  windowsHide: true,
  maxBuffer: WSL_MAX_BUFFER,
} as const;

/** 调一次 `wsl.exe`（参数经 `wslExecSpec`）：失败 / 超时 / 起不来返回 null，不抛。 */
export function runWsl(args: string[]): Promise<Buffer | null> {
  const spec = wslExecSpec(args);
  return new Promise((resolve) => {
    try {
      execFile(spec.cmd, spec.args, wslRunOpts, (err, stdout) => {
        if (err) return resolve(null);
        resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout ?? ""), "utf8"));
      });
    } catch {
      resolve(null);
    }
  });
}

/** `runWsl` 的阻塞版（老 `/api/dirs` 同步接口用）。 */
export function runWslSync(args: string[]): Buffer | null {
  const spec = wslExecSpec(args);
  try {
    return execFileSync(spec.cmd, spec.args, wslRunOpts);
  } catch {
    return null;
  }
}

function runWslList(): Promise<string[]> {
  return runWsl(["-l", "-q"]).then((buf) => (buf ? filterDistros(parseWslOutput(buf)) : []));
}

/**
 * 本机 WSL 发行版列表（已过滤 `docker-*`）。只在「启用 WSL」的目录请求里调用，所以开关关着时
 * 这个函数根本不会被走到（不 spawn wsl.exe、不碰 UNC）。结果缓存 30 秒；同时进来的多个请求共用一次发现。
 * 找不到 `wsl.exe` / 它起不来 / 没有可用发行版都只是返回空数组，调用方据此不画分组、不报错。
 */
export async function listWslDistros(): Promise<string[]> {
  const override = overrideDistros();
  if (override !== null) return override;
  if (!canUseWsl()) return [];
  if (distroCache && Date.now() - distroCache.at < DISTRO_TTL_MS) return distroCache.list;
  const pending = (distroPending ??= runWslList().then((list) => {
    distroCache = { at: Date.now(), list };
    distroPending = null;
    return list;
  }));
  return pending;
}
