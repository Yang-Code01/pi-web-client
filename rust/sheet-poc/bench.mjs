// TS 引擎 vs Rust sheet-poc 的对口基准。
// 用法：node rust/sheet-poc/bench.mjs [--no-build] [--json]
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { ensureFixtures, ROOT, stressFixtures } from "./fixtures.mjs";

const args = new Set(process.argv.slice(2));
const bin = path.join(
  ROOT,
  "rust/sheet-poc/target/release",
  process.platform === "win32" ? "sheet-poc.exe" : "sheet-poc",
);

if (!args.has("--no-build")) {
  const res = spawnSync("cargo", ["build", "--release", "--manifest-path", "rust/sheet-poc/Cargo.toml"], {
    cwd: ROOT,
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (res.status !== 0) process.exit(res.status ?? 1);
}

function runJson(cmd, argv) {
  const res = spawnSync(cmd, argv, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (res.status !== 0) {
    console.error(`${cmd} ${argv.join(" ")}\n${res.stderr || res.stdout}`);
    process.exit(1);
  }
  const lines = res.stdout.trim().split(/\r?\n/);
  return JSON.parse(lines[lines.length - 1]);
}

await ensureFixtures();
const results = [];
for (const fx of stressFixtures()) {
  if (!fs.existsSync(fx.file)) continue;
  const ts = runJson(process.execPath, [
    "--experimental-strip-types",
    path.join(ROOT, "rust/sheet-poc/ts-baseline.mjs"),
    fx.file,
  ]);
  const rust = runJson(bin, ["bench", fx.file, "0", "87", "0", "99"]);
  results.push({ file: path.basename(fx.file), lean: fx.lean, ts, rust });
}

if (args.has("--json")) {
  console.log(JSON.stringify(results, null, 2));
  process.exit(0);
}

const pair = (a, b, digits = 1) => {
  const ratio = a > 0 && b > 0 ? `${(a / b).toFixed(1)}×` : "-";
  return `${a.toFixed(digits)} → ${b.toFixed(digits)} (${ratio})`;
};
console.log("| 夹具 | tier | 读表 book ms | 首窗 0-87 ms | 滚动 400-487 ms | JSON ms | 峰值 RSS MB |");
console.log("| --- | --- | --- | --- | --- | --- | --- |");
for (const r of results) {
  const { ts, rust } = r;
  console.log(
    `| ${r.file} | ${ts.tier} | ${pair(ts.msBook, rust.msBook)} | ${pair(ts.msWindow, rust.msWindow)} | ${pair(ts.msScroll, rust.msScroll)} | ${pair(ts.msJson, rust.msJson)} | ${pair(ts.maxRssMB, rust.peakRssMB)} |`,
  );
}
console.log(
  "\n每格为 TS → Rust (TS/Rust 倍数)。stress-* 带整表 CF；lean-* 去掉了 CF（Rust 未实现 CF，公平对比看 lean）。",
);
console.log("TS 的 peak RSS 是整进程（含 Node 基准 ~70MB），Rust 是独立的 sheet-poc 进程。");
