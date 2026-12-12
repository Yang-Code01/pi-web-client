import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { unzipSync } from "fflate";
import { statePath } from "../paths.ts";
import { localProfile, writeEnvironment } from "./environment.ts";
import { digest, type Bundle } from "./bundle.ts";

const windows = process.platform === "win32";
const uvHash = "515dc53d7553f1357d0abc1f70acd921fbb9e30230b1d9a08737236daa6ee920";
const uvUrl = "https://github.com/astral-sh/uv/releases/download/0.9.5/uv-x86_64-pc-windows-msvc.zip";
function locate(name: string, extra: string[] = []) {
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter((p) => path.isAbsolute(p));
  return [...extra, ...dirs.map((p) => path.join(p, name + (windows ? ".exe" : "")))].find((p) =>
    fs.statSync(p, { throwIfNoEntry: false })?.isFile(),
  );
}
async function bootstrap() {
  const existing = locate("uv");
  if (existing) return existing;
  if (!windows || process.arch !== "x64") throw new Error("请先安装 uv 并加入 PATH");
  const dir = statePath("runtimes", "uv", "0.9.5");
  const file = path.join(dir, "uv.exe");
  if (fs.existsSync(file)) return file;
  const response = await fetch(uvUrl, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error(`下载 uv 失败 (${response.status})，可自行安装到 PATH`);
  const data = new Uint8Array(await response.arrayBuffer());
  if (digest(data) !== uvHash) throw new Error("uv 下载校验失败");
  const exe = unzipSync(data)["uv.exe"];
  if (!exe) throw new Error("未找到 uv.exe");
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `${process.pid}.tmp`);
  fs.writeFileSync(tmp, exe);
  fs.renameSync(tmp, file);
  return file;
}
let downloading: Promise<string> | undefined;
async function uv() {
  downloading ??= bootstrap().finally(() => {
    downloading = undefined;
  });
  return downloading;
}

export type BundleStage = "prepare" | "install" | "run";

export interface RuntimeHooks {
  onStage?: (stage: BundleStage) => void;
  onOutput?: (chunk: string) => void;
  onCacheHit?: () => void;
  signal?: AbortSignal;
}

export function execute(
  bin: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  log: string,
  onOutput?: (chunk: string) => void,
  signal?: AbortSignal,
) {
  return new Promise<number>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("已中止执行"));
      return;
    }
    const stream = fs.createWriteStream(log, { flags: "a", mode: 0o600 });
    const proc = spawn(bin, args, { cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], timeout: 900000 });
    const onAbort = () => {
      try {
        proc.kill();
      } catch {
        /* ignore */
      }
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    const pipe = (buf: Buffer) => {
      stream.write(buf);
      onOutput?.(buf.toString("utf8"));
    };
    proc.stdout?.on("data", pipe);
    proc.stderr?.on("data", pipe);
    proc.once("error", (err) => {
      signal?.removeEventListener("abort", onAbort);
      stream.end();
      reject(err);
    });
    proc.once("close", (code, signalName) => {
      signal?.removeEventListener("abort", onAbort);
      stream.end(() => {
        if (signal?.aborted) reject(new Error("已中止执行"));
        else if (code === null) reject(new Error(`进程终止：${signalName}`));
        else resolve(code);
      });
    });
  });
}
const pending = new Map<string, Promise<string>>();
async function prepare(b: Bundle, dir: string, log: string, hooks: RuntimeHooks = {}) {
  const python = path.join(dir, windows ? "Scripts/python.exe" : "bin/python");
  const ready = path.join(dir, ".ready");
  if (fs.existsSync(ready) && fs.existsSync(python)) {
    hooks.onCacheHit?.();
    return python;
  }
  hooks.onStage?.("prepare");
  const bin = await uv();
  const base = statePath("runtimes");
  fs.mkdirSync(base, { recursive: true });
  const env = {
    ...process.env,
    UV_PYTHON_INSTALL_DIR: path.join(base, "python"),
    UV_CACHE_DIR: path.join(base, "cache"),
  };
  const run = async (args: string[]) => {
    if ((await execute(bin, ["--no-config", ...args], base, env, log, hooks.onOutput, hooks.signal)) !== 0)
      throw new Error(`uv ${args[0]} 失败，检查网络、Python 版本和依赖锁`);
  };
  const create = ["venv", "--clear", "--python", String(b.python), dir];
  try {
    await run(create);
  } catch (err) {
    // Windows 文件索引器短暂占用解压目录时，uv 最后的 rename 会失败。只重试环境准备，不重跑用例。
    if (!windows || hooks.signal?.aborted || !fs.readFileSync(log, "utf8").includes("os error 5")) throw err;
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await run(create);
  }
  if (b.requirements?.length) {
    hooks.onStage?.("install");
    const lock = path.join(dir, "requirements.lock");
    fs.writeFileSync(lock, b.requirements.join("\n") + "\n");
    await run([
      "pip",
      "install",
      "--python",
      python,
      "--only-binary",
      ":all:",
      "--require-hashes",
      "--strict",
      "-r",
      lock,
    ]);
  }
  fs.writeFileSync(ready, "1");
  return python;
}
export function pythonFor(b: Bundle, log: string, hooks: RuntimeHooks = {}) {
  const key = digest(JSON.stringify([process.platform, process.arch, b.python, b.requirements ?? []]));
  const dir = statePath("runtimes", "envs", key);
  const current = pending.get(dir);
  if (current) return current;
  const task = prepare(b, dir, log, hooks).finally(() => pending.delete(dir));
  pending.set(dir, task);
  return task;
}
function apps(relative: string) {
  return ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"].flatMap((key) => {
    const root = process.env[key];
    return root ? [path.join(root, relative)] : [];
  });
}
function bash() {
  const exe = locate("bash", windows ? [...apps("Git/bin/bash.exe"), ...apps("Programs/Git/bin/bash.exe")] : []);
  if (!exe || /\\system32\\bash.exe$/i.test(exe)) throw new Error("需要 Git Bash");
  return exe;
}
function chrome() {
  const exe =
    locate("google-chrome", [
      ...apps("Google/Chrome/Application/chrome.exe"),
      ...apps("Microsoft/Edge/Application/msedge.exe"),
    ]) ?? locate("chromium");
  if (!exe) throw new Error("需要 Chrome / Edge / Chromium");
  return exe;
}
function localEnv() {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env))
    if (
      /^(?:path|systemroot|windir|comspec|pathext|home|userprofile|localappdata|appdata|tmp|temp|lang|tz|programfiles(?:\(x86\))?)$/i.test(
        k,
      )
    )
      env[k] = v;
  return env;
}
export async function runtime(b: Bundle, log: string, hooks: RuntimeHooks = {}) {
  const env = localEnv();
  let bin = b.engine === "bash" ? bash() : process.execPath;
  if (b.environment) {
    env.E2E_ENVIRONMENT = writeEnvironment(path.dirname(log), b.environment);
    env.E2E_PROFILE = env.E2E_ENVIRONMENT;
  }
  if (b.profile) env.E2E_PROFILE = localProfile(b.profile, b.environment);
  if (b.browser) env.E2E_BROWSER = chrome();
  if (b.python) {
    const python = await pythonFor(b, log, hooks);
    env.E2E_PYTHON = python;
    const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
    env[key] = path.dirname(python) + path.delimiter + (env[key] ?? "");
    if (b.engine === "python") bin = python;
  }
  return { bin, env };
}
