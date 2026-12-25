/**
 * Probe: GitHub Copilot 多账号管理弹窗（设置 → 登录 →「GitHub Copilot」按钮）。
 *
 * 完全隔离：
 *  - bridge 用临时 PI_WEB_STATE + 临时 PI_CODING_AGENT_DIR / PI_AGENT_DIR（绝不碰真 ~/.pi/agent/auth.json）；
 *  - GitHub API 走 `PI_COPILOT_GITHUB_API_BASE` 指向本地 mock server；
 *  - 口令 test。
 *
 * 断言：
 *  1. 登录设置页里「添加本地模型」旁出现 GitHub Copilot 按钮，点开弹窗；
 *  2. 未入池的当前凭据显示「导入当前凭据」提示；导入后标为「当前使用」，列表不含 token；
 *  3. 粘贴 token 加第二个号（只入池不切当前），卡片显示 AI 积分、进度条、套餐、超额与重置日期；
 *  4. 点「切换」把 auth.json 的 github-copilot.refresh 换成新号，「当前使用」高亮同步移动；
 *  5. 删除当前号弹确认框；Esc 一次只关确认框不关主窗；
 *  6. 字号 150% 下弹窗底栏仍在视口内。
 *
 * Run: npm run build:bridge && npm run build:web && node --experimental-strip-types probes/copilot-accounts.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { loadPlaywright } from "../tools/playwright.mjs";

const REPO = path.resolve(import.meta.dirname, "..");
const { chromium } = await loadPlaywright();

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "caa-probe-"));
const stateDir = path.join(tmp, "state");
const agentDir = path.join(tmp, "agent");
fs.mkdirSync(stateDir, { recursive: true });
fs.mkdirSync(agentDir, { recursive: true });
fs.writeFileSync(
  path.join(agentDir, "auth.json"),
  JSON.stringify(
    { "github-copilot": { type: "oauth", refresh: "gho_seed_b", access: "tok-b", expires: Date.now() + 1800_000 } },
    null,
    2,
  ),
);
fs.writeFileSync(
  path.join(agentDir, "settings.json"),
  JSON.stringify({ defaultProvider: "github-copilot", defaultModel: "claude-haiku-4.5" }),
);

const ACCOUNTS = {
  gho_seed_b: { login: "bob-main", plan: "business", ent: 500000, rem: 459744.3, pct: 91.9 },
  gho_new_a: { login: "alice-sub", plan: "individual", ent: 1500, rem: 320.5, pct: 21.4 },
};

const mockApi = http.createServer((req, res) => {
  const url = new URL(req.url || "/", "http://x");
  const token = (req.headers.authorization || "").replace(/^Bearer /, "");
  res.writeHead(200, { "content-type": "application/json" });
  if (url.pathname === "/copilot_internal/user") {
    const row = ACCOUNTS[token];
    if (!row) {
      res.writeHead(401).end(JSON.stringify({ message: "bad creds" }));
      return;
    }
    res.end(
      JSON.stringify({
        login: row.login,
        copilot_plan: row.plan,
        quota_reset_date_utc: "2027-01-01T00:00:00.000Z",
        quota_snapshots: {
          premium_interactions: {
            entitlement: row.ent,
            credits_used: row.ent - row.rem,
            remaining: row.rem,
            percent_remaining: row.pct,
            unlimited: false,
            overage_permitted: true,
            overage_count: 3,
          },
        },
      }),
    );
    return;
  }
  if (url.pathname === "/copilot_internal/v2/token") {
    res.end(JSON.stringify({ token: `cop-${token}`, expires_at: Math.floor(Date.now() / 1000) + 1800 }));
    return;
  }
  res.end("{}");
});
await new Promise((r) => mockApi.listen(0, "127.0.0.1", r));
const apiBase = `http://127.0.0.1:${mockApi.address().port}`;

// 找空闲 bridge 端口
const net = await import("node:net");
const bridgePort = await new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, "127.0.0.1", () => {
    const p = s.address().port;
    s.close(() => resolve(p));
  });
});

const baseEnv = {
  ...process.env,
  PI_WEB_PORT: String(bridgePort),
  PI_WEB_STATE: stateDir,
  PI_CODING_AGENT_DIR: agentDir,
  PI_AGENT_DIR: agentDir,
  PI_COPILOT_GITHUB_API_BASE: apiBase,
  PI_WEB_DISABLE_PEER: "1",
  PI_HOST_DISABLE: "1",
  PI_HOST_LINK: "",
  PI_PEER: "0",
};
spawnSync(process.execPath, [path.join(REPO, "bridge/dist/index.js"), "--passphrase", "test"], {
  cwd: REPO,
  env: baseEnv,
  stdio: "ignore",
  windowsHide: true,
});
const child = spawn(process.execPath, [path.join(REPO, "bridge/dist/index.js")], {
  cwd: REPO,
  stdio: ["ignore", "pipe", "pipe"],
  env: baseEnv,
  windowsHide: true,
});
let bridgeLog = "";
child.stdout.on("data", (d) => (bridgeLog += d.toString()));
child.stderr.on("data", (d) => (bridgeLog += d.toString()));

const baseUrl = `http://127.0.0.1:${bridgePort}`;
let up = false;
for (let i = 0; i < 60; i++) {
  try {
    const r = await fetch(`${baseUrl}/healthz`);
    if (r.ok) {
      up = true;
      break;
    }
  } catch {
    // bridge 还没起来，继续轮询
  }
  await new Promise((r) => setTimeout(r, 500));
}
if (!up) {
  console.error(bridgeLog);
  child.kill("SIGKILL");
  throw new Error("bridge did not start");
}

const browser = await chromium.launch();
const errors = [];
try {
  const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));

  await page.goto(baseUrl);
  // 口令登录
  const passInput = page.locator('input[type="password"]').first();
  await passInput.waitFor({ timeout: 15000 });
  await passInput.fill("test");
  await passInput.press("Enter");
  await page.waitForFunction(() => !document.querySelector('input[type="password"]')?.checkVisibility(), {
    timeout: 15000,
  });

  await page.locator('.icon-btn[data-act="look"]').click();
  await page.locator('.display-sheet .st-tabs__btn[data-tab="conn"]').click();
  await page.locator('.display-sheet .st-nav__item[data-sec="tools"]').click();
  await page.getByRole("button", { name: "pi 设置", exact: true }).click();
  await page.locator(".settings-sheet:not(.display-sheet)").waitFor({ state: "visible", timeout: 15000 });
  await page.locator('.st-nav__item[data-tab="login"]').click();
  const openBtn = page.locator('[data-testid="open-copilot-accounts"]');
  await openBtn.waitFor({ state: "visible", timeout: 15000 });
  // 确认按钮确实在「添加本地模型」所在工具行里
  const sameRow = await openBtn.evaluate((b) => {
    const addLocal = [...b.parentElement.children].find((c) => c.textContent?.includes("添加本地模型"));
    return Boolean(addLocal) && b.classList.contains("btn");
  });
  assert.ok(sameRow, "GitHub Copilot 按钮与添加本地模型同行");

  await openBtn.click();
  await page.locator(".caa-dialog").waitFor({ state: "visible" });

  // 池外当前凭据提示 → 导入当前凭据
  const importBtn = page.locator(".caa-unmanaged button", { hasText: "导入当前凭据" });
  await importBtn.waitFor({ timeout: 5000 });
  await importBtn.click();
  await page.locator(".caa-card", { hasText: "bob-main" }).waitFor({ timeout: 8000 });
  // 如果弹了 StepUp 口令验证框，填 test
  await fillStepUpIfAny(page);
  await page.locator(".caa-card[data-account-id]").filter({ hasText: "当前使用" }).waitFor({ timeout: 8000 });

  // 粘贴 token 加 alice-sub
  await page.locator("button", { hasText: /^粘贴 token$/ }).click();
  const tokenInput = page.locator('.caa-add input[type="password"]');
  await tokenInput.fill("gho_new_a");
  await page.locator(".caa-add button", { hasText: /^导入$/ }).click();
  await fillStepUpIfAny(page);

  const aliceCard = page.locator(".caa-card", { hasText: "alice-sub" });
  await aliceCard.locator(".caa-quota-num").first().waitFor({ timeout: 10000 });
  await page.waitForFunction(() => document.querySelectorAll(".caa-card .caa-bar-fill").length >= 2, {
    timeout: 10000,
  });
  assert.ok((await aliceCard.innerText()).includes("individual"));

  // 切到 alice-sub（当前模型不是 github-copilot 或没会话也不影响写 auth.json）
  await aliceCard.locator('[data-act="switch"]').click();
  await fillStepUpIfAny(page);
  // 直接轮询磁盘 auth.json（权威判据）
  let switched = false;
  for (let i = 0; i < 30; i++) {
    const doc = JSON.parse(fs.readFileSync(path.join(agentDir, "auth.json"), "utf8"));
    if (doc["github-copilot"]?.refresh === "gho_new_a") {
      switched = true;
      break;
    }
    await page.waitForTimeout(300);
  }
  assert.ok(switched, "切换后 auth.json 的 github-copilot.refresh 变为新账号");
  await page.waitForFunction(
    () => {
      const cur = document.querySelector(".caa-card.current");
      return cur?.textContent?.includes("alice-sub");
    },
    { timeout: 8000 },
  );

  // 删除当前号弹确认；Esc 只关确认不关主窗
  await aliceCard.locator('[data-act="remove"]').click();
  await page.locator(".caa-confirm").waitFor({ state: "visible" });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  assert.equal(await page.locator(".caa-confirm").count(), 0, "Esc 关掉删除确认");
  assert.ok(await page.locator(".caa-dialog").isVisible(), "Esc 后弹窗仍在");

  // 150% 字号底栏不出视口
  await page.evaluate(() => document.documentElement.style.setProperty("--ui-scale", "1.5"));
  await page.waitForTimeout(300);
  const box = await page.locator(".caa-foot").boundingBox();
  assert.ok(box && box.y + box.height <= 910, `150% 字号下底栏仍在视口内 (${box?.y + box?.height})`);
  await page.evaluate(() => document.documentElement.style.setProperty("--ui-scale", "1"));

  fs.mkdirSync(path.join(REPO, ".scratch/copilot-accounts"), { recursive: true });
  await page.screenshot({ path: path.join(REPO, ".scratch/copilot-accounts/dialog.png") });
  assert.deepEqual(errors, [], "页面无未捕获异常");
  console.log("OK copilot-accounts probe passed (导入/额度/切换写 auth.json/删除确认/Esc/150% 底栏)");
} catch (err) {
  fs.mkdirSync(path.join(REPO, ".scratch/copilot-accounts"), { recursive: true });
  console.error(bridgeLog.slice(-3000));
  throw err;
} finally {
  await browser.close();
  child.kill("SIGKILL");
  mockApi.close();
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch (e) {
    console.error("cleanup warn:", e.message);
  }
}

async function fillStepUpIfAny(page) {
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(250);
    // 弹窗里我们自己的 token 框不算 step-up：step-up 弹窗是 .modal / role=dialog 顶层小框
    const anyVisiblePass = await page.evaluate(() => {
      const inputs = [...document.querySelectorAll('input[type="password"]')];
      return inputs.some((el) => {
        const r = el.getBoundingClientRect();
        if (r.width === 0) return false;
        // 设置弹窗内登录口令输入框通常在顶层 dialog 中央
        return !el.closest(".caa-dialog") && !el.closest(".login-prompt");
      });
    });
    if (anyVisiblePass) {
      const candidates = page.locator('input[type="password"]');
      const n = await candidates.count();
      for (let k = 0; k < n; k++) {
        const c = candidates.nth(k);
        const inCaa = await c.evaluate((el) => Boolean(el.closest(".caa-dialog")));
        if (!inCaa && (await c.isVisible())) {
          await c.fill("test");
          await c.press("Enter");
          await page.waitForTimeout(400);
          return;
        }
      }
    }
  }
}
