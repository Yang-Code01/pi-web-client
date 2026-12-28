/**
 * WSL 符号链接的目标判定（#1169）：经 UNC 的 stat 不跟随目标为 POSIX 绝对路径的软链接
 * （如 Ubuntu 的 `/bin -> usr/bin`），只看 readdir + fs.stat 会把目录链接误判成文件。
 *
 * 这里用 `wsl.exe -d <发行版> -- sh -c <脚本> sh <Linux 路径...>` 在 Linux 侧批量问一遍目标类型
 * （`d` 目录 / `e` 存在的非目录 / `-` 不存在）：一次目录列表只起一次子进程，没有链接就完全不调。
 * `PI_WSL_EXEC_HELPER` 是测试缝（见 `wsl.ts` 的 `wslExecSpec`）：用 node 替身顶掉 `wsl.exe`。
 */
import { execFile, execFileSync } from "node:child_process";
import { hasWslExecHelper, wslExecSpec } from "./wsl.ts";

export type WslProbeKind = "dir" | "file" | "missing";

/** Linux 侧按参数逐个 `test`：目录打 d、其它存在打 e、不存在打 -。 */
const PROBE_SCRIPT =
  "for p do if [ -d \"$p\" ]; then printf 'd\\n'; elif [ -e \"$p\" ]; then printf 'e\\n'; else printf '-\\n'; fi; done";

/** `wsl.exe -d <发行版> -- sh -c <脚本> sh <路径...>`：路径是独立 argv，不经外层 shell 拼字符串。 */
export function buildWslProbeArgs(distro: string, linuxPaths: string[]): string[] {
  return ["-d", distro, "--", "sh", "-c", PROBE_SCRIPT, "sh", ...linuxPaths];
}

/** 输出逐行解析成目标类型；条数不对或有无法识别的行就返回 null（调用方退回本机 stat）。 */
export function parseWslProbeOutput(raw: Buffer | string | null | undefined, expected: number): WslProbeKind[] | null {
  const text = Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw ?? "");
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length !== expected) return null;
  const out: WslProbeKind[] = [];
  for (const line of lines) {
    const code = line.charAt(0);
    if (code === "d") out.push("dir");
    else if (code === "e") out.push("file");
    else if (code === "-") out.push("missing");
    else return null;
  }
  return out;
}

function canProbe(): boolean {
  return hasWslExecHelper() || process.platform === "win32";
}

/**
 * 批量判定：与 `linuxPaths` 同序返回类型；没有输入返回 `[]` 且不起进程；
 * 本机没有可用的 `wsl.exe`（或它失败 / 输出不可解析）返回 null。
 */
export function probeWslPaths(distro: string, linuxPaths: string[]): Promise<WslProbeKind[] | null> {
  if (!linuxPaths.length) return Promise.resolve([]);
  if (!canProbe()) return Promise.resolve(null);
  const spec = wslExecSpec(buildWslProbeArgs(distro, linuxPaths));
  return new Promise((resolve) => {
    try {
      execFile(
        spec.cmd,
        spec.args,
        { encoding: "utf8", timeout: 5000, windowsHide: true, maxBuffer: 1024 * 1024 },
        (err, stdout) => resolve(err ? null : parseWslProbeOutput(stdout, linuxPaths.length)),
      );
    } catch {
      resolve(null);
    }
  });
}

/** 老 `/api/dirs` 是同步接口：同一套判定，阻塞版。只在有符号链接的 WSL 目录里才走到。 */
export function probeWslPathsSync(distro: string, linuxPaths: string[]): WslProbeKind[] | null {
  if (!linuxPaths.length) return [];
  if (!canProbe()) return null;
  try {
    const spec = wslExecSpec(buildWslProbeArgs(distro, linuxPaths));
    const stdout = execFileSync(spec.cmd, spec.args, {
      encoding: "utf8",
      timeout: 5000,
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    });
    return parseWslProbeOutput(stdout, linuxPaths.length);
  } catch {
    return null;
  }
}

/**
 * 给一批符号链接条目判类：输入是 Linux 父目录 + 链接名，返回 名字 → 类型 的映射；
 * 没有链接 / 判定不可用返回 null。名字里可能有特殊字符，路径仍作为独立 argv 传给 `sh`。
 */
export function probeWslLinks(
  distro: string,
  baseLinuxPath: string,
  names: string[],
): Promise<Map<string, WslProbeKind> | null> {
  const paths = names.map((name) => posixJoin(baseLinuxPath, name));
  return probeWslPaths(distro, paths).then((kinds) => toKindMap(names, kinds));
}

/** `probeWslLinks` 的同步版（老 `/api/dirs`）。 */
export function probeWslLinksSync(
  distro: string,
  baseLinuxPath: string,
  names: string[],
): Map<string, WslProbeKind> | null {
  const paths = names.map((name) => posixJoin(baseLinuxPath, name));
  return toKindMap(names, probeWslPathsSync(distro, paths));
}

function posixJoin(base: string, name: string): string {
  const head = base.replace(/\/+$/, "");
  return `${head}/${name}`;
}

function toKindMap(names: string[], kinds: WslProbeKind[] | null): Map<string, WslProbeKind> | null {
  if (kinds?.length !== names.length) return null;
  return new Map(names.map((name, i) => [name, kinds[i]]));
}
