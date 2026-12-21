/**
 * dpapi.ts 的 PowerShell 回退回归测试。
 *
 * 复现背景：没有安装 PowerShell 7（pwsh）的 Windows 机器上，保存 Git 载体 PAT
 * （或 GitHub / RMS / SSH / 考勤凭据）时 `spawn("pwsh")` 触发 ENOENT，
 * 旧实现递归调用 `runPowerShell()` 却没有切换可执行文件，无限重试卡死事件循环。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const bridgeDir = path.resolve(here, "..");
const dpapiUrl = pathToFileURL(path.join(bridgeDir, "src", "dpapi.ts")).href;
const marketGitConfigUrl = pathToFileURL(path.join(bridgeDir, "src", "market-git-config.ts")).href;

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-dpapi-unit-"));
  try {
    return fn(dir);
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 删不掉就留着 */
    }
  }
}

function makeSpawnGuard(dir, maxSpawns = 6) {
  const hook = path.join(dir, "spawn-guard.mjs");
  const logFile = path.join(dir, "spawns.json");
  fs.writeFileSync(
    hook,
    `
import cp from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const orig = cp.spawn;
const calls = [];
cp.spawn = function (cmd, ...rest) {
  calls.push(String(cmd));
  fs.writeFileSync(${JSON.stringify(logFile)}, JSON.stringify(calls));
  if (calls.length > ${maxSpawns}) {
    console.error("spawn-loop:" + JSON.stringify(calls));
    process.exit(42);
  }
  return orig.call(this, cmd, ...rest);
};
syncBuiltinESMExports();
`,
    "utf8",
  );
  return { hook, logFile };
}

function readSpawns(logFile) {
  if (!fs.existsSync(logFile)) return [];
  return JSON.parse(fs.readFileSync(logFile, "utf8"));
}

function applyEnvOverrides(base, overrides) {
  const env = { ...base };
  for (const [k, v] of Object.entries(overrides)) {
    const lk = k.toLowerCase();
    for (const existing of Object.keys(env)) {
      if (existing.toLowerCase() === lk) delete env[existing];
    }
    if (v !== undefined) env[k] = v;
  }
  return env;
}

function runInChild(dir, code, envOverrides = {}, maxSpawns = 6) {
  const { hook, logFile } = makeSpawnGuard(dir, maxSpawns);
  const env = applyEnvOverrides(process.env, envOverrides);
  const res = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "--import", pathToFileURL(hook).href, "--input-type=module", "-e", code],
    { cwd: bridgeDir, env, encoding: "utf8", timeout: 40_000 },
  );
  return { res, spawns: readSpawns(logFile) };
}

function pathWithoutPwsh() {
  return (process.env.PATH || "")
    .split(path.delimiter)
    .filter((p) => {
      const lower = p.toLowerCase();
      return !lower.includes("windowsapps") && !lower.includes("powershell\\7") && !lower.includes("powershell/7");
    })
    .join(path.delimiter);
}

test(
  "win32 缺少 pwsh（PATH 无 pwsh）时保存并读取 Git 载体 PAT 自动回退 powershell.exe",
  { skip: process.platform !== "win32" },
  () => {
    withTempDir((dir) => {
      const stateDir = path.join(dir, "state");
      const code = `
import { saveMarketGitConfig, carrierToken, carrierIdOf } from ${JSON.stringify(marketGitConfigUrl)};
const url = "https://gitea.example.com";
const view = await saveMarketGitConfig({ org: "team", carriers: [{ url, token: "unit-secret-token" }] });
const token = await carrierToken(carrierIdOf(url));
console.log(JSON.stringify({ view, ok: token === "unit-secret-token" }));
`;
      const { res, spawns } = runInChild(dir, code, {
        PI_WEB_STATE: stateDir,
        PI_WEB_PWSH: undefined,
        PATH: pathWithoutPwsh(),
      });
      assert.equal(
        res.status,
        0,
        `child failed: status=${res.status} stderr=${res.stderr} spawns=${JSON.stringify(spawns)}`,
      );
      const parsed = JSON.parse(res.stdout.trim());
      assert.equal(parsed.ok, true);
      assert.equal(parsed.view.carriers[0].hasToken, true);
      assert.equal(
        spawns.length,
        4,
        `expected pwsh->powershell fallback twice (protect+unprotect), got ${JSON.stringify(spawns)}`,
      );
      assert.equal(spawns[0], "pwsh");
      assert.match(spawns[1], /powershell(\.exe)?$/i);
      assert.equal(spawns[2], "pwsh");
      assert.match(spawns[3], /powershell(\.exe)?$/i);
    });
  },
);

test(
  "win32 PI_WEB_PWSH 指向不存在文件时只回退一次到 powershell.exe 并正常加解密",
  { skip: process.platform !== "win32" },
  () => {
    withTempDir((dir) => {
      const code = `
import { dpapiProtect, dpapiUnprotect } from ${JSON.stringify(dpapiUrl)};
const enc = await dpapiProtect("hello-dpapi");
const dec = await dpapiUnprotect(enc);
console.log(JSON.stringify({ ok: dec === "hello-dpapi" }));
`;
      const { res, spawns } = runInChild(dir, code, { PI_WEB_PWSH: "__missing_pwsh_unit__" });
      assert.equal(
        res.status,
        0,
        `child failed: status=${res.status} stderr=${res.stderr} spawns=${JSON.stringify(spawns)}`,
      );
      assert.equal(JSON.parse(res.stdout.trim()).ok, true);
      assert.equal(spawns.length, 4, `expected 2x fallback, got ${JSON.stringify(spawns)}`);
      assert.equal(spawns[0], "__missing_pwsh_unit__");
      assert.match(spawns[1], /powershell(\.exe)?$/i);
    });
  },
);

test("win32 pwsh 与 powershell 都找不到时直接报 ENOENT，不无限递归", { skip: process.platform !== "win32" }, () => {
  withTempDir((dir) => {
    const emptyRoot = path.join(dir, "empty-sysroot");
    fs.mkdirSync(emptyRoot, { recursive: true });
    const code = `
import { dpapiProtect } from ${JSON.stringify(dpapiUrl)};
try {
  await dpapiProtect("x");
  console.log(JSON.stringify({ rejected: false }));
} catch (err) {
  console.log(JSON.stringify({ rejected: true, code: err?.code ?? null }));
}
`;
    const { res, spawns } = runInChild(dir, code, {
      PI_WEB_PWSH: "__missing_pwsh_unit__",
      SystemRoot: emptyRoot,
      WINDIR: emptyRoot,
      PATH: "",
    });
    assert.equal(
      res.status,
      0,
      `child failed: status=${res.status} stderr=${res.stderr} spawns=${JSON.stringify(spawns)}`,
    );
    const parsed = JSON.parse(res.stdout.trim());
    assert.equal(parsed.rejected, true);
    assert.equal(parsed.code, "ENOENT");
    assert.equal(spawns.length, 2, `expected exactly 2 attempts, got ${JSON.stringify(spawns)}`);
  });
});
