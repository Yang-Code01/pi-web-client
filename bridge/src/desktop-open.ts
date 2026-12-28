/**
 * 桌面出口（D69 / D166 / #1168）：在文件夹中显示（reveal）与用默认程序打开（open）。
 *
 * 从 terminal.ts 拆出（D498 行数棘轮）。`wsl://<发行版>/<Linux 路径>` 在这里入口处翻译成宿主 UNC
 * （`PI_WSL_HOST_ROOT` 可换 fixture 目录）再做 fs / 命令，对外提示文案仍写虚拟路径。
 * `revealCommand` / `openCommand` 是纯函数（三平台命令形状）；`revealPlan` / `openPlan` 再带上
 * 判在不在与命令；最后一步的 spawn 留在 `revealInFileManager` / `openWithApp`。
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { formatWslPath, parseWslPath, wslHostToVirtual, wslToHost } from "./wsl.ts";

export type DesktopPlan = { ok: true; cmd: string; args: string[]; message: string } | { ok: false; message: string };

interface DesktopTarget {
  host: string;
  shown: string;
}

/** 入口翻译：`wsl://…` → 宿主路径；宿主 WSL 路径的提示文案回虚拟路径；其它路径原样。 */
function desktopTarget(file: string): DesktopTarget {
  const cut = file.trim().replace(/^["'`]+|["'`]+$/g, "");
  const w = parseWslPath(cut);
  if (w) return { host: wslToHost(w.distro, w.linuxPath), shown: formatWslPath(w.distro, w.linuxPath) };
  const host = path.resolve(cut);
  return { host, shown: wslHostToVirtual(host) ?? host };
}

/** 提示文案里显示的所在目录：虚拟路径走虚拟父级，其它照旧 `path.dirname`。 */
function shownDir(shown: string, host: string): string {
  const w = parseWslPath(shown);
  return w ? formatWslPath(w.distro, path.posix.dirname(w.linuxPath)) : path.dirname(host);
}

/**
 * Command to reveal a file in the desktop file manager: `explorer /select,<file>` on Windows,
 * `open -R <file>` on macOS (Finder reveal), and `xdg-open <dir>` on Linux, which has no portable
 * "reveal" verb.
 */
export function revealCommand(
  file: string,
  platform: NodeJS.Platform = process.platform,
): { cmd: string; args: string[] } {
  if (platform === "win32") return { cmd: "explorer.exe", args: [`/select,${file}`] };
  if (platform === "darwin") return { cmd: "open", args: ["-R", file] };
  return { cmd: "xdg-open", args: [path.dirname(file)] };
}

/**
 * D69: hand a file to the desktop's own file manager. The web viewer can only render text, markdown,
 * html and images; for everything else (xlsm, pdf, docx, a 400 MB video) the useful move is "open the
 * folder on that machine, with the file already selected" and let the user double-click it in Excel or
 * whatever owns the extension.
 */
export function revealPlan(file: string, platform: NodeJS.Platform = process.platform): DesktopPlan {
  const { host, shown } = desktopTarget(file);
  let st: fs.Stats;
  try {
    st = fs.statSync(host);
  } catch {
    return { ok: false, message: `文件不存在：${shown}` };
  }
  const isDir = st.isDirectory();
  // 目录直接用系统文件管理器打开本身（explorer <dir> / open <dir> / xdg-open <dir>），文件则定位选中。
  const { cmd, args } = isDir ? openCommand(host, platform) : revealCommand(host, platform);
  return { ok: true, cmd, args, message: `已在这台电脑的文件管理器里打开 ${isDir ? shown : shownDir(shown, host)}` };
}

/**
 * Open a directory or the folder holding `file` in the desktop file manager. Fire-and-forget:
 * `explorer.exe` exits with code 1 even on success, so the only honest report is "the command was started".
 */
export function revealInFileManager(file: string): { ok: boolean; message: string } {
  const plan = revealPlan(file);
  if (!plan.ok) return { ok: false, message: plan.message };
  try {
    // Not detached: on Windows a DETACHED_PROCESS has no desktop association, and Start-Process-style
    // launchers silently do nothing. explorer hands the window to its own process and exits at once.
    // spawn-visible-ok: 弹出的文件管理器窗口就是这次操作的结果，藏起来等于没打开。
    spawn(plan.cmd, plan.args, { stdio: "ignore", windowsHide: false }).unref();
  } catch (err) {
    return { ok: false, message: `打不开文件管理器：${(err as Error).message}` };
  }
  return { ok: true, message: plan.message };
}

/**
 * D166「出口」: the command that hands a file to whatever this desktop opens it with. Unlike
 * `revealCommand` this launches the owning app (Excel for a workbook), so the file itself is the
 * argument — no `/select,` verb.
 */
export function openCommand(
  file: string,
  platform: NodeJS.Platform = process.platform,
): { cmd: string; args: string[] } {
  if (platform === "win32") return { cmd: "explorer.exe", args: [file] };
  if (platform === "darwin") return { cmd: "open", args: [file] };
  return { cmd: "xdg-open", args: [file] };
}

/** D166「出口」的计划：判文件在不在，再给出命令；不真拉起程序（测试 / 缺文件错误用）。 */
export function openPlan(file: string, platform: NodeJS.Platform = process.platform): DesktopPlan {
  const { host, shown } = desktopTarget(file);
  try {
    if (!fs.statSync(host).isFile()) return { ok: false, message: `不是文件：${shown}` };
  } catch {
    return { ok: false, message: `文件不存在：${shown}` };
  }
  const { cmd, args } = openCommand(host, platform);
  return { ok: true, cmd, args, message: `已交给这台电脑打开 ${shown} 的程序` };
}

/**
 * Hand `file` to the desktop's own program for it. The bridge never parses or rewrites the file — it
 * only launches the shell association, which is exactly the escape hatch for formats we refuse.
 */
export function openWithApp(file: string): { ok: boolean; message: string } {
  const plan = openPlan(file);
  if (!plan.ok) return { ok: false, message: plan.message };
  try {
    // spawn-visible-ok: 用本机程序打开文件，让程序自己的窗口出现是功能本身。
    spawn(plan.cmd, plan.args, { stdio: "ignore", windowsHide: false }).unref();
  } catch (err) {
    return { ok: false, message: `打不开文件：${(err as Error).message}` };
  }
  return { ok: true, message: plan.message };
}
