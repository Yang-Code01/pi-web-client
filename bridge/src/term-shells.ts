/**
 * 这台机器上有哪些 shell、第一个该用哪个、以及 shell 起来时的环境（D499 从 `terminal.ts` 摘出来：
 * 那份文件贴着 800 行的行数棘轮，而这几件事跟 pty 的生命周期没有关系）。
 */
import fs from "node:fs";
import path from "node:path";

export interface ShellChoice {
  /** Stable key the page sends back in `term.open`. */
  id: string;
  label: string;
  file: string;
  args: string[];
}

/**
 * Shells this machine actually has, best first (#23). Windows: PowerShell 7, Windows PowerShell,
 * Git Bash (the shell pi's own `bash` tool uses, docs/windows.md), cmd. Elsewhere: the user's
 * `$SHELL`, then zsh / bash / sh — the old list only knew Windows paths and fell back to cmd.exe.
 */
export function availableShells(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (f: string) => boolean = fs.existsSync,
): ShellChoice[] {
  const out: ShellChoice[] = [];
  const add = (id: string, label: string, file: string | undefined, args: string[]) => {
    if (!file || !exists(file) || out.some((s) => s.file === file || s.id === id)) return;
    out.push({ id, label, file, args });
  };
  if (platform === "win32") {
    const pf = env.ProgramFiles ?? "C:/Program Files";
    const pf86 = env["ProgramFiles(x86)"] ?? "C:/Program Files (x86)";
    const sys = path.join(env.SystemRoot ?? "C:/Windows", "System32");
    add("pwsh", "pwsh", path.join(pf, "PowerShell", "7", "pwsh.exe"), ["-NoLogo"]);
    add("powershell", "powershell", path.join(sys, "WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoLogo"]);
    add("git-bash", "Git Bash", path.join(pf, "Git", "bin", "bash.exe"), ["--login", "-i"]);
    add("git-bash", "Git Bash", path.join(pf86, "Git", "bin", "bash.exe"), ["--login", "-i"]);
    add("cmd", "cmd", env.ComSpec ?? path.join(sys, "cmd.exe"), []);
    return out;
  }
  const login = env.SHELL;
  if (login) add(path.basename(login), path.basename(login), login, ["-l"]);
  add("zsh", "zsh", "/bin/zsh", ["-l"]);
  add("bash", "bash", "/bin/bash", ["-l"]);
  add("sh", "sh", "/bin/sh", []);
  return out;
}

/** The best shell we have; `wanted` (an id the page sent back) wins when it still exists. */
export function pickShell(wanted?: string): ShellChoice | null {
  const all = availableShells();
  return all.find((s) => s.id === wanted) ?? all[0] ?? null;
}

/** The environment a shell starts with: the bridge's own, minus pi's private `PI_*` keys. */
export function shellEnv(): Record<string, string> {
  const env = { ...process.env } as Record<string, string>;
  for (const key of Object.keys(env)) if (key.startsWith("PI_") || env[key] === undefined) delete env[key];
  env.TERM = "xterm-256color";
  env.COLORTERM = "truecolor";
  return env;
}

/**
 * The process an AI tab runs (#815): the command itself under a non-interactive shell, still in a
 * pty (ConPTY: no window). PowerShell's own exit code for `-Command` is 0/1, so the wrapper hands
 * back the last native exit code when there is one.
 */
export function commandShell(
  command: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (f: string) => boolean = fs.existsSync,
): ShellChoice | null {
  if (platform === "win32") {
    const ps = availableShells(platform, env, exists).find((s) => s.id === "pwsh" || s.id === "powershell");
    if (!ps) return null;
    const script = `$global:LASTEXITCODE = 0\n${command}\n$__ok = $?\nif ($global:LASTEXITCODE) { exit $global:LASTEXITCODE }\nif (-not $__ok) { exit 1 }\nexit 0`;
    return {
      id: ps.id,
      label: ps.label,
      file: ps.file,
      args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
    };
  }
  const sh = env.SHELL && exists(env.SHELL) ? env.SHELL : "/bin/sh";
  return { id: "sh", label: sh.split("/").pop() ?? "sh", file: sh, args: ["-lc", command] };
}
