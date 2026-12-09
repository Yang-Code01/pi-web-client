/**
 * #971：内网通 iframe 的保活地基。
 *
 * 验四件事：
 *   1. 默认关闭仍然销毁 iframe；
 *   2. 子页报 `active: true` 后关闭只把弹层藏起来，重开是同一份 document、不再请求 `/peer`；
 *   3. 隐藏期间消息 / 线程 / 联系人轮询暂停，恢复时立刻刷一轮；藏起来的面板不挡点击/焦点；
 *   4. 150% 字号与三套 mac 主题下，面板开关不破版。
 *
 * 跑法（`pi-web-client-test-dev` 起一份隔离实例，口令 test）：
 *   node probes/peer-call-frame.mjs 17864
 * 全过退出 0；任何一项红退出 1。
 */
import { loadPlaywright } from "../tools/playwright.mjs";

const PORT = Number(process.argv[2] ?? 0);
if (!PORT) {
  console.log("用法：node probes/peer-call-frame.mjs <bridge 端口>");
  process.exit(2);
}
const BASE = `http://127.0.0.1:${PORT}`;

let bad = 0;
const check = (name, ok, extra = "") => {
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? `  — ${extra}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function login() {
  const res = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: "test" }),
  });
  return (res.headers.get("set-cookie") ?? "").split(";")[0];
}

const cookie = await login();
check("登录上了", cookie.includes("="), cookie.slice(0, 24));
if (!cookie.includes("=")) {
  console.log(`登录失败：${BASE}`);
  process.exit(1);
}

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
const ctx = await browser.newContext({ locale: "zh-CN", viewport: { width: 1280, height: 820 } });
await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: BASE }]);
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));

let peerDocs = 0;
let peerApi = 0;
page.on("request", (req) => {
  const url = new URL(req.url());
  if (url.origin !== BASE) return;
  if (url.pathname === "/peer") peerDocs++;
  // 只数 iframe 里的轮询；主页面自己的 PeerWatch 每 12 秒也会拉一次。
  if (url.pathname.startsWith("/api/peer/") && (req.frame()?.url() ?? "").includes("/peer")) peerApi++;
});

const openPanel = async () => {
  await page.locator('[data-act="peer"]').click();
  await page.waitForSelector(".peer-sheet .peer-frame", { timeout: 10000 });
  await page.waitForSelector(".peer-sheet", { state: "visible", timeout: 10000 });
  await page.waitForFunction(
    () => {
      const f = document.querySelector(".peer-frame");
      return Boolean(
        f &&
        f.contentWindow &&
        f.contentWindow.location.href.includes("/peer") &&
        f.contentDocument &&
        f.contentDocument.readyState === "complete",
      );
    },
    null,
    { timeout: 15000 },
  );
  const frame = page.frames().find((f) => f.url().includes("/peer"));
  if (!frame) throw new Error("没找到 /peer 的 frame");
  return frame;
};
const closePanel = async () => {
  await page.locator(".peer-sheet .sheet-head button", { hasText: "关闭" }).click();
  await page.waitForFunction(
    () => {
      const sheet = document.querySelector(".peer-sheet");
      return !sheet || (sheet.closest(".sheet-back")?.classList.contains("peer-parked") ?? false);
    },
    null,
    { timeout: 5000 },
  );
};
const setActive = async (frame, active) => {
  await frame.evaluate((on) => {
    window.parent.postMessage(
      {
        type: "peer-call-state",
        active: on,
        muted: false,
        sharing: false,
        participants: on ? 2 : 0,
        durationSec: on ? 6 : 0,
        title: on ? "测试通话" : "",
      },
      location.origin,
    );
  }, active);
  await sleep(120);
};

await page.goto(`${BASE}/`);
await page.waitForSelector('[data-act="peer"]', { timeout: 20000 });
check("主页面有 peer 根节点", (await page.locator('[data-act="peer"]').count()) > 0);

// ---------------------------------------------------------------- 1. 默认关闭：销毁
let frame = await openPanel();
check("第一次打开加载了 /peer", peerDocs === 1, `${peerDocs} 次`);
await frame.evaluate(() => {
  window.__keepMarker = "first";
  window.__keepLoads = (window.__keepLoads ?? 0) + 1;
});
await closePanel();
check("默认关闭后 iframe 被销毁", (await page.locator(".peer-frame").count()) === 0);
check("默认关闭后没有残留的隐藏面板", (await page.locator(".peer-parked").count()) === 0);

// ---------------------------------------------------------------- 2. active 时保活
frame = await openPanel();
const docsBefore = peerDocs;
await frame.evaluate(() => {
  window.__keepMarker = "alive";
  window.__keepLoads = (window.__keepLoads ?? 0) + 1;
});
await setActive(frame, true);
await closePanel();
check("通话中关闭，iframe 还在", (await page.locator(".peer-sheet .peer-frame").count()) === 1);
check("通话中关闭，整张面板藏起来", (await page.locator(".sheet-back.peer-parked").count()) === 1);

// 隐藏容器不挡指针
const topmost = await page.evaluate(() => {
  const el = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
  return el?.closest(".sheet-back.peer-parked") ? "parked" : "page";
});
check("隐藏容器不挡页面点击", topmost === "page", topmost);

// 轮询暂停：等 300ms 让在飞请求落地，再数 2.2 秒
await sleep(300);
const apiBefore = peerApi;
await sleep(2200);
check("隐藏期间不再拉 /api/peer/*", peerApi === apiBefore, `${peerApi - apiBefore} 次`);

// 焦点不在隐藏 iframe 上：显式尝试聚焦，隐藏 + inert 应该拒绝。
await page.evaluate(() => document.querySelector(".peer-frame")?.focus());
const focusInFrame = await page.evaluate(() => document.activeElement?.classList.contains("peer-frame") === true);
check("隐藏时 iframe 拿不到焦点", !focusInFrame);

// ---------------------------------------------------------------- 3. 重开复用 document + 立即刷新
const apiBeforeOpen = peerApi;
frame = await openPanel();
check("重开没有重新请求 /peer", peerDocs === docsBefore, `${peerDocs - docsBefore} 次`);
const marker = await frame.evaluate(() => ({ marker: window.__keepMarker, loads: window.__keepLoads }));
check("重开还是同一份 document", marker.marker === "alive", JSON.stringify(marker));
check("重开后立即刷了一轮", peerApi > apiBeforeOpen, `${peerApi - apiBeforeOpen} 次`);

// ---------------------------------------------------------------- 4. 通话结束：恢复默认销毁
await setActive(frame, false);
await closePanel();
check("通话结束后关闭恢复销毁", (await page.locator(".peer-frame").count()) === 0);
check("通话结束后没有残留的隐藏面板", (await page.locator(".peer-parked").count()) === 0);

// ---------------------------------------------------------------- 5. 150% 字号 + 三套主题不破版
for (const theme of ["mac-light", "mac-dark", "mac-midnight"]) {
  await page.evaluate(
    ({ t }) => {
      const prefs = JSON.parse(localStorage.getItem("pi.prefs") ?? "{}");
      prefs.theme = t;
      prefs.scale = 1.5;
      localStorage.setItem("pi.prefs", JSON.stringify(prefs));
    },
    { t: theme },
  );
  await page.reload();
  await page.waitForSelector('[data-act="peer"]', { timeout: 20000 });
  await openPanel();
  const box = await page.evaluate(() => {
    const el = document.querySelector(".peer-sheet");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
      vw: window.innerWidth,
      vh: window.innerHeight,
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    };
  });
  check(
    `${theme} @150%：面板在窗口内、不横向溢出`,
    Boolean(
      box && box.left >= -1 && box.top >= -1 && box.right <= box.vw + 1 && box.bottom <= box.vh + 1 && !box.overflow,
    ),
    JSON.stringify(box),
  );
  await closePanel();
}

check("没有页面脚本错误", errors.length === 0, errors.slice(0, 2).join(" | "));

await browser.close();
console.log(bad ? `\n${bad} 项失败` : "\n全部通过");
process.exit(bad ? 1 : 0);
