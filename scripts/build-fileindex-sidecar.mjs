#!/usr/bin/env node
// 构建 Rust 文件索引 sidecar 并把产物 + manifest.json 放进 bridge/vendor/。
// 用法：
//   node scripts/build-fileindex-sidecar.mjs          构建、复制、写 manifest
//   node scripts/build-fileindex-sidecar.mjs --check  只校验 manifest 与二进制是否一致
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..");
const CRATE = path.join(ROOT, "rust", "fileindex-sidecar");
const CARGO_TOML = path.join(CRATE, "Cargo.toml");
const VENDOR = path.join(ROOT, "bridge", "vendor", "filesearch-sidecar");
const MANIFEST = path.join(VENDOR, "manifest.json");
const TARGET = "win32-x64";
const REL = "win32-x64/fileindex-sidecar.exe";
const BINARY = path.join(VENDOR, ...REL.split("/"));

function fail(message) {
  console.error(`build-fileindex-sidecar: ${message}`);
  process.exit(1);
}

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function readManifest() {
  if (!fs.existsSync(MANIFEST)) fail(`缺少 manifest：${MANIFEST}`);
  try {
    return JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
  } catch (error) {
    fail(`manifest.json 无法解析：${error instanceof Error ? error.message : String(error)}`);
  }
}

function crateVersion() {
  const toml = fs.readFileSync(CARGO_TOML, "utf8");
  const pkg = /\[package\]([\s\S]*?)(?:\n\[|$)/.exec(toml)?.[1] ?? "";
  const version = /^\s*version\s*=\s*"([^"]+)"/m.exec(pkg)?.[1];
  if (!version) fail("Cargo.toml 里找不到 package.version");
  return version;
}

function validateManifest(manifest) {
  if (manifest.schema !== 1) fail(`不支持的 manifest.schema：${String(manifest.schema)}`);
  if (manifest.target !== TARGET) fail(`manifest.target 不是 ${TARGET}：${String(manifest.target)}`);
  if (manifest.file !== REL) fail(`manifest.file 不是 ${REL}：${String(manifest.file)}`);
  if (typeof manifest.sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(manifest.sha256)) {
    fail("manifest.sha256 无效");
  }
  const version = crateVersion();
  if (manifest.version !== version) {
    fail(`manifest.version ${String(manifest.version)} 与 Cargo.toml ${version} 不一致`);
  }
  if (!fs.existsSync(BINARY)) fail(`sidecar 二进制不存在：${BINARY}`);
  const actual = sha256(BINARY);
  if (actual !== manifest.sha256.toLowerCase()) {
    fail(`sha256 不一致：manifest=${String(manifest.sha256)} 实际=${actual}`);
  }
  return manifest;
}

function check() {
  const manifest = validateManifest(readManifest());
  console.log(`sidecar --check ok：v${manifest.version} ${manifest.file} ${manifest.sha256}`);
}

function build() {
  const result = spawnSync("cargo", ["build", "--release", "--locked", "--manifest-path", CARGO_TOML], {
    cwd: ROOT,
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.error) fail(`启动 cargo 失败：${result.error.message}`);
  if (result.status !== 0) fail(`cargo build 失败（退出码 ${String(result.status)}）`);
  const source = path.join(
    CRATE,
    "target",
    "release",
    process.platform === "win32" ? "fileindex-sidecar.exe" : "fileindex-sidecar",
  );
  if (!fs.existsSync(source)) fail(`找不到构建产物：${source}`);
  fs.mkdirSync(path.dirname(BINARY), { recursive: true });
  fs.copyFileSync(source, BINARY);
  const version = crateVersion();
  const manifest = {
    schema: 1,
    version,
    target: TARGET,
    file: REL,
    sha256: sha256(BINARY),
  };
  fs.writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`已写入 ${MANIFEST}`);
  console.log(`sidecar v${version} ${manifest.sha256}`);
}

if (process.argv.includes("--check")) check();
else build();
