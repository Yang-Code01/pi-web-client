/**
 * 构建 Rust sheet sidecar 并放到 bridge/dist。
 * 优先本地 cargo build（改了 Rust 源码立刻生效）；没装 cargo（或构建失败）就下载 CI 发布的
 * 预编译包，按源码哈希匹配当前代码；都拿不到时只警告，表格继续走 TS 引擎。
 */
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { sidecarSourceHash } from "./sidecar-version.mjs";

const PREBUILT_BASE = "https://github.com/Yang-Code01/pi-web-client/releases/download/sheet-sidecar-prebuilt";

function hostTarget() {
  const os =
    process.platform === "win32"
      ? "windows"
      : process.platform === "darwin"
        ? "macos"
        : process.platform === "linux"
          ? "linux"
          : null;
  const arch = process.arch === "x64" || process.arch === "arm64" ? process.arch : null;
  if (!os || !arch) return null;
  return { os, arch, exe: process.platform === "win32" ? "sheet-sidecar.exe" : "sheet-sidecar" };
}

function stampFor(hash, target) {
  return `${hash} ${target.os}-${target.arch}`;
}

function upToDate(dest, stampPath, stamp) {
  try {
    return fs.statSync(dest).isFile() && fs.readFileSync(stampPath, "utf8").trim() === stamp;
  } catch {
    return false;
  }
}

function writeStamp(stampPath, stamp) {
  fs.mkdirSync(path.dirname(stampPath), { recursive: true });
  fs.writeFileSync(stampPath, `${stamp}\n`);
}

function isLocked(e) {
  return process.platform === "win32" && (e.code === "EBUSY" || e.code === "EPERM" || e.code === "EACCES");
}

function installBytes(dest, bytes) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, bytes);
  try {
    fs.renameSync(tmp, dest);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  if (process.platform !== "win32") fs.chmodSync(dest, 0o755);
}

function cargoBuild(root, env) {
  const manifest = path.join(root, "rust", "sheet-poc", "Cargo.toml");
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const child = spawn("cargo", ["build", "--release", "--manifest-path", manifest, "--bin", "sheet-sidecar"], {
      cwd: root,
      stdio: "inherit",
      env,
      windowsHide: true,
    });
    child.on("error", (e) => {
      if (e.code === "ENOENT") finish("missing");
      else {
        console.error(`✗ Rust sheet sidecar 起不来：${e.message}`);
        finish(1);
      }
    });
    child.on("exit", (code, signal) => {
      if (code === 0) finish(0);
      else {
        console.error(`✗ Rust sheet sidecar 构建失败（${code ?? signal ?? "?"}）`);
        finish(code ?? 1);
      }
    });
  });
}

async function downloadPrebuilt(env, { hash, target, dest, stampPath, stamp }) {
  const base = (env.PI_SHEET_PREBUILT_BASE || PREBUILT_BASE).replace(/\/+$/, "");
  const asset = `sheet-sidecar-${target.os}-${target.arch}-${hash}${target.os === "windows" ? ".exe" : ""}`;
  const sumsRes = await fetch(`${base}/SHA256SUMS`, { signal: AbortSignal.timeout(30000) });
  if (!sumsRes.ok) throw new Error(`SHA256SUMS HTTP ${sumsRes.status}`);
  const sums = await sumsRes.text();
  const line = sums
    .split(/\r?\n/)
    .map((s) => s.trim().split(/\s+/))
    .find((parts) => parts[1] === asset);
  if (!line) throw new Error(`SHA256SUMS 里没有 ${asset}`);
  const res = await fetch(`${base}/${asset}`, { signal: AbortSignal.timeout(120000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const actual = crypto.createHash("sha256").update(bytes).digest("hex");
  if (actual !== line[0]) throw new Error(`${asset} 校验和不符`);
  installBytes(dest, bytes);
  writeStamp(stampPath, stamp);
  console.log("✓ 已下载 Rust sheet sidecar 预编译包");
}

export async function ensureSheetSidecar(root, env = process.env) {
  const target = hostTarget();
  if (!target) {
    console.warn(`· 不支持的平台 ${process.platform}/${process.arch}，跳过 Rust sheet sidecar`);
    return 0;
  }
  const dest = path.join(root, "bridge", "dist", target.exe);
  const stampPath = path.join(root, "bridge", "dist", "sheet-sidecar.stamp");
  const stamp = stampFor(sidecarSourceHash(root), target);
  if (upToDate(dest, stampPath, stamp)) return 0;

  const built = await cargoBuild(root, env);
  if (built === 0) {
    try {
      const exe = path.join(root, "rust", "sheet-poc", "target", "release", target.exe);
      installBytes(dest, fs.readFileSync(exe));
      writeStamp(stampPath, stamp);
      console.log("✓ Rust sheet sidecar 已就位");
      return 0;
    } catch (e) {
      if (isLocked(e)) {
        console.warn("· Rust sheet sidecar 正在运行，暂不覆盖；整组重启后生效");
        return 0;
      }
      console.error(`✗ 复制 Rust sheet sidecar 失败：${e.message}`);
      return 1;
    }
  }

  try {
    const hash = stamp.split(" ")[0];
    await downloadPrebuilt(env, { hash, target, dest, stampPath, stamp });
    return 0;
  } catch (e) {
    if (isLocked(e)) {
      console.warn("· Rust sheet sidecar 正在运行，暂不覆盖；整组重启后生效");
      return 0;
    }
    const why = built === "missing" ? "未找到 cargo" : "cargo 构建失败";
    console.warn(`· ${why}，取不到 Rust sheet sidecar 预编译包（${e.message}）；表格仍走原 TS 引擎`);
    return built === "missing" ? 0 : built;
  }
}
