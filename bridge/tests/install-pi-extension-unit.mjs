/**
 * `tools/install-pi-extension.mjs`：把仓库版 github-native-catalog.ts 装进 pi 家目录的扩展目录。
 * 只碰临时 `--agent-dir`，不读写真的 `~/.pi/agent`。
 *
 *   node bridge/tests/install-pi-extension-unit.mjs
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const SCRIPT = path.join(ROOT, "tools", "install-pi-extension.mjs");
const SOURCE = fs.readFileSync(path.join(ROOT, "bridge", "ext", "github-native-catalog.ts"), "utf8");

let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`FAIL ${name} — ${err.message}`);
  }
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-install-ext-"));

function run(agentDir, ...extra) {
  const args = [SCRIPT, "--agent-dir", agentDir, ...extra];
  return spawnSync(process.execPath, args, { encoding: "utf8", windowsHide: true });
}

function freshAgent(label) {
  const dir = path.join(tmp, label);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const targetOf = (agentDir) => path.join(agentDir, "extensions", "github-native-catalog.ts");

check("家目录还没装：装一份与仓库版逐字节一致的文件", () => {
  const dir = freshAgent("missing");
  const r = run(dir);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(targetOf(dir), "utf8"), SOURCE);
  assert.match(r.stdout, /已安装/);
});

check("已一致：幂等 no-op，不动文件", () => {
  const dir = freshAgent("identical");
  run(dir);
  const before = fs.statSync(targetOf(dir)).mtimeMs;
  const r = run(dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /已是仓库版/);
  assert.equal(fs.statSync(targetOf(dir)).mtimeMs, before);
  assert.equal(fs.readdirSync(path.join(dir, "extensions")).filter((f) => f.includes(".bak-")).length, 0);
});

check("旧版/手工改过：先备份 .bak-<时间戳> 再覆盖", () => {
  const dir = freshAgent("stale");
  fs.mkdirSync(path.join(dir, "extensions"), { recursive: true });
  fs.writeFileSync(targetOf(dir), "// old simplified extension\n");
  const r = run(dir);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(targetOf(dir), "utf8"), SOURCE);
  const backups = fs.readdirSync(path.join(dir, "extensions")).filter((f) => /\.bak-\d{8}-\d{6}/.test(f));
  assert.equal(backups.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, "extensions", backups[0]), "utf8"), "// old simplified extension\n");
  assert.match(r.stdout, /已备份/);
});

check("--check：缺失 / 旧版退出 1，已一致退出 0，且都不写文件", () => {
  const missing = freshAgent("check-missing");
  const a = run(missing, "--check");
  assert.equal(a.status, 1);
  assert.equal(fs.existsSync(targetOf(missing)), false);

  const stale = freshAgent("check-stale");
  fs.mkdirSync(path.join(stale, "extensions"), { recursive: true });
  fs.writeFileSync(targetOf(stale), "old\n");
  const b = run(stale, "--check");
  assert.equal(b.status, 1);
  assert.equal(fs.readFileSync(targetOf(stale), "utf8"), "old\n");

  const ok = freshAgent("check-ok");
  run(ok);
  const c = run(ok, "--check");
  assert.equal(c.status, 0, c.stderr);
});

check("同一秒内二次覆盖不会撞备份名", () => {
  const dir = freshAgent("twice");
  fs.mkdirSync(path.join(dir, "extensions"), { recursive: true });
  fs.writeFileSync(targetOf(dir), "v1\n");
  assert.equal(run(dir).status, 0);
  fs.writeFileSync(targetOf(dir), "v2\n");
  const r = run(dir);
  assert.equal(r.status, 0, r.stderr);
  const backups = fs.readdirSync(path.join(dir, "extensions")).filter((f) => f.includes(".bak-"));
  assert.equal(backups.length, 2);
});

fs.rmSync(tmp, { recursive: true, force: true });

if (failures) {
  console.error(`\ninstall-pi-extension-unit: ${failures} 个用例失败`);
  process.exit(1);
}
console.log("\ninstall-pi-extension-unit: 全过");
