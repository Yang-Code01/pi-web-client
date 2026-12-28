/**
 * Probe #1169: WSL 缺环境降级——本机找不到 wsl.exe、或一个可用发行版都没有时，
 * 「此电脑」页打开 WSL 开关后不出现发行版分组、不报错，目录接口仍 200（wslDistros 为空数组）。
 *
 * 真桥 + fixture 宿主根（`PI_WSL_HOST_ROOT`）+ `PI_WSL_EXEC_HELPER` 替身：
 *   1. 找不到 wsl.exe：替身路径不存在，`wsl.exe -l -q` 起不来；
 *   2. 没有可用发行版：替身正常回一份空列表。
 * 两段都在附件弹层「此电脑」页点开关，断言根请求 200、wslDistros 为空、无分组行 / 发行版行、页面无未捕获错误。
 *
 * Run: npm run build && node probes/wsl-degrade.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { REPO } from "../tools/paths.mjs";
import { freePort } from "../tools/free-port.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const { chromium } = await loadPlaywright();

const ROOT = path.join(REPO, ".scratch/wsl-degrade");
const FAKE_WSL = path.join(REPO, "bridge/tests/fixtures/fake-wsl.mjs");
const SID = "zz-wsl-degrade";

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0;
const ok = (cond, what) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${what}`);
  if (!cond) bad += 1;
  return cond;
};
const must = (cond, what) => {
  if (!ok(cond, what)) throw new Error(what);
};
async function until(fn, ms, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      /* not yet */
    }
    await sleep(120);
  }
  throw new Error(`timeout waiting for ${label}`);
}

function makeFixture(name) {
  const dir = path.join(ROOT, name);
  const state = path.join(dir, "state");
  const agent = path.join(dir, "agent");
  const sessions = path.join(agent, "sessions");
  const work = path.join(dir, "work");
  const host = path.join(dir, "host");
  for (const d of [state, sessions, work, host]) fs.mkdirSync(d, { recursive: true });
  const at = new Date().toISOString();
  const rows = [
    { type: "session", version: 3, id: SID, timestamp: at, cwd: work },
    {
      type: "message",
      id: "m1",
      parentId: null,
      timestamp: at,
      message: { role: "user", content: [{ type: "text", text: "wsl degrade" }] },
    },
    { type: "session_info", id: "n1", parentId: "m1", timestamp: at, name: "WSL 降级" },
  ];
  const sdir = path.join(sessions, `--${SID}--`);
  fs.mkdirSync(sdir, { recursive: true });
  fs.writeFileSync(path.join(sdir, `${SID}.jsonl`), `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);
  fs.writeFileSync(path.join(work, "readme.txt"), "work\n");
  fs.mkdirSync(path.join(host, "Ubuntu-24.04", "etc"), { recursive: true });
  return { state, agent, work, host };
}

async function startBridge(fixture, extraEnv) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    PI_WEB_PORT: String(port),
    PI_WEB_HOST: "127.0.0.1",
    PI_WEB_STATE: fixture.state,
    PI_WEB_TUNNEL: "0",
    PI_AGENT_DIR: fixture.agent,
    PI_WSL_HOST_ROOT: fixture.host,
    ...extraEnv,
  };
  delete env.PI_HOST_LINK;
  delete env.PI_HOST_PID;
  delete env.PI_WEB_LOOPBACK;
  delete env.PI_WSL_DISTROS;
  for (const k of Object.keys(extraEnv)) {
    if (extraEnv[k] === undefined) delete env[k];
  }
  const child = spawn(process.execPath, ["bridge/dist/index.js"], {
    cwd: REPO,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const out = [];
  child.stdout.on("data", (b) => out.push(b.toString()));
  child.stderr.on("data", (b) => out.push(b.toString()));
  let cookie;
  try {
    await until(() => fs.existsSync(path.join(fixture.state, "passphrase.txt")), 15000, "passphrase");
    await until(async () => (await fetch(`${base}/healthz`)).ok, 20000, "bridge up");
    const pass = fs.readFileSync(path.join(fixture.state, "passphrase.txt"), "utf8").trim();
    const login = await fetch(`${base}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ passphrase: pass }),
    });
    cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  } catch (err) {
    // 启动超时 / 登录失败也要收掉已 spawn 的子进程，否则探针进程会握着管道泄漏。
    try {
      child.kill();
    } catch {
      /* gone */
    }
    throw err;
  }
  return {
    base,
    cookie,
    stop: () => {
      try {
        child.kill();
      } catch {
        /* gone */
      }
    },
    out,
  };
}

async function runScenario(browser, name, extraEnv, label) {
  const fixture = makeFixture(name);
  const bridge = await startBridge(fixture, extraEnv);
  let context = null;
  try {
    context = await browser.newContext({ viewport: { width: 1200, height: 820 }, locale: "zh-CN" });
    const [ckName, ...ckRest] = bridge.cookie.split("=");
    await context.addCookies([{ name: ckName, value: ckRest.join("="), url: bridge.base }]);
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    const dirLog = [];
    page.on("response", (res) => {
      const url = res.url();
      if (!url.includes("/api/dirs")) return;
      const rec = { url, status: res.status(), body: null };
      dirLog.push(rec);
      res
        .text()
        .then((t) => {
          try {
            rec.body = JSON.parse(t);
          } catch {
            /* 不该发生 */
          }
        })
        .catch(() => {});
    });
    const waitDir = (pred, what, from = 0, ms = 10000) =>
      until(() => dirLog.slice(from).find((r) => r.body && pred(r)), ms, what);

    await page.goto(bridge.base, { waitUntil: "networkidle" });
    await until(async () => (await page.locator(".session-card[data-id]").count()) >= 1, 12000, "session card");
    await page.locator(".session-card[data-id]").first().click();
    await page.locator(".hint-tools button", { hasText: "文件" }).waitFor({ timeout: 15000 });

    // 附件弹层打开 → 「此电脑」页 → 打开 WSL 开关
    const m0 = dirLog.length;
    await page.locator(".hint-tools button", { hasText: "文件" }).click();
    await page.locator(".fc-back .dirpicker").waitFor({ timeout: 10000 });
    await waitDir((r) => r.body && r.body.path === fixture.work, "dialog starts at cwd", m0);
    const m1 = dirLog.length;
    await page.locator(".fc-back .crumb.root").first().click();
    await waitDir((r) => r.status === 200 && r.body.path === "" && !r.url.includes("wsl=1"), "root page", m1);
    await sleep(250);
    const sw = page.locator(".fc-back .wsl-switch");
    must(await sw.isVisible(), `${label}：此电脑页 WSL 开关可见`);
    must((await sw.getAttribute("aria-checked")) === "false", `${label}：开关默认关`);

    const m2 = dirLog.length;
    const pendingRoot = waitDir(
      (r) => r.url.includes("wsl=1") && r.body.path === "" && Array.isArray(r.body.wslDistros),
      "root with wsl=1",
      m2,
    );
    await sw.click();
    const rootWsl = await pendingRoot;
    await sleep(350);
    ok(rootWsl.status === 200, `${label}：带 wsl=1 的根请求 200（不 500）`);
    ok(
      rootWsl.body.wslDistros.length === 0,
      `${label}：wslDistros 为空数组（${JSON.stringify(rootWsl.body.wslDistros)}）`,
    );
    ok(rootWsl.body.error === undefined, `${label}：根响应没有 error`);
    ok(Array.isArray(rootWsl.body.entries) && rootWsl.body.entries.length > 0, `${label}：根条目照常返回`);
    must((await page.locator(".fc-back .grp-head").count()) === 0, `${label}：不出现「WSL 发行版」分组标题`);
    must((await page.locator(".fc-back .wsl-row").count()) === 0, `${label}：不出现发行版行`);
    must((await sw.getAttribute("aria-checked")) === "true", `${label}：开关仍正常切到开（只是没有可选项）`);
    ok(pageErrors.length === 0, `${label}：页面没有未捕获的错误（${JSON.stringify(pageErrors)}）`);
    log(`${name} ${label} ok`);
  } finally {
    try {
      await context?.close();
    } catch {
      /* ignore */
    }
    bridge.stop();
  }
}

fs.rmSync(ROOT, { recursive: true, force: true });
let browser = null;
try {
  browser = await chromium.launch({ headless: true });
  // 1. 找不到 wsl.exe：替身脚本路径不存在，桥按 execFile 失败处理 → 空列表
  await runScenario(
    browser,
    "missing-wsl",
    { PI_WSL_EXEC_HELPER: path.join(ROOT, "no-such-wsl.mjs") },
    "找不到 wsl.exe",
  );
  // 2. 没有可用发行版：替身正常回一份空列表（UTF-16LE 只有 BOM）
  await runScenario(browser, "no-distros", { PI_WSL_EXEC_HELPER: FAKE_WSL, PI_WSL_FAKE_DISTROS: "" }, "没有可用发行版");
} catch (err) {
  console.error("FAIL:", err?.message ?? err);
  bad += 1;
} finally {
  try {
    await browser?.close();
  } catch {
    /* ignore */
  }
  try {
    fs.rmSync(ROOT, { recursive: true, force: true });
  } catch {
    /* Windows 偶尔占着文件 */
  }
}

console.log(bad ? `\n${bad} FAILURE(S)` : "\nall checks passed");
process.exitCode = bad ? 1 : 0;
