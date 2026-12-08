/**
 * 内网通的「记性」与「列表位置」：
 *
 *   1. 关掉弹层再打开（= iframe 重新加载 `/peer`），要回到刚才那个会话，而不是列表里的第一个；
 *   2. 记住的那个会话已经不在了 → 退回第一个，不要空白；
 *   3. 会话列表拉到最底下之后，4 秒一轮的 `/threads` 轮询不许把滚动条弹回顶部。
 *
 * 会话列表用 `page.route` 注入四十条假会话：真起四十个朋友太慢，而这两条症状都只跟
 * 「列表里有很多行 + 当前选的是第几条」有关。
 *
 * 跑法（pi-web-client-test-dev 起一份实例，口令 test）：
 *   node probes/peer-restore-state.mjs 17864
 * 全过退出 0；任何一项红退出 1。
 */
import { loadPlaywright } from "../tools/playwright.mjs";

const PORT = Number(process.argv[2] ?? 0);
if (!PORT) {
  console.log("用法：node probes/peer-restore-state.mjs <bridge 端口>");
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

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** 四十条假会话：假 id 不会被真 peer 认领，点进去消息流空着就够验状态了。 */
function fakeThreads(count) {
  const now = Date.now();
  return Array.from({ length: count }, (_, i) => {
    const nodeId = uuid(i + 1);
    return {
      nodeId,
      nickname: `测试用户${i + 1}号`,
      hostname: `PC-${i + 1}`,
      port: 17900 + i,
      last: {
        id: `m-${i + 1}`,
        at: now - i * 60_000,
        from: { nodeId, nickname: `测试用户${i + 1}号` },
        to: { kind: "node", id: "me" },
        kind: "text",
        text: `第 ${i + 1} 条会话`,
      },
      count: 1,
      online: i % 2 === 0,
      status: "online",
      lastSeen: now,
      unread: 0,
      pinned: false,
      muted: false,
      draft: "",
      lastMine: false,
      sending: false,
      typing: false,
    };
  });
}

const cookie = await login();
check("登录上了", cookie.includes("="), cookie.slice(0, 24));

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
const ctx = await browser.newContext({ locale: "zh-CN", viewport: { width: 1280, height: 760 } });
await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: BASE }]);
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));

const THREADS = fakeThreads(40);
let served = THREADS;
const route = async (r) => {
  if (!r.request().url().includes("/api/peer/threads")) return r.fallback();
  return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ threads: served }) });
};
await page.route("**/api/peer/*", route);

const rows = () =>
  page.$$eval("#list .row", (ns) => ns.map((n) => ({ id: n.dataset.id ?? "", on: n.classList.contains("on") })));

// ---------------------------------------------------------------- 1. 重开要回到刚才那个会话
await page.goto(`${BASE}/peer`);
await page.waitForSelector("#list .row", { timeout: 20000 });
let list = await rows();
check("会话列表画出来了（40 条）", list.length >= 40, `${list.length} 条`);
const target = list[9];
check("默认停在第一条（还没聊过）", list[0]?.on === true && list[9]?.on === false, JSON.stringify(list.slice(0, 10)));

await page.locator(`#list .row[data-id="${target.id}"]`).click();
await sleep(300);
list = await rows();
check("点了第十条，它变成当前会话", list[9]?.on === true, JSON.stringify(list[9] ?? null));

// 从页面自己写进去的那条拿 key（不硬抄 `peer.lastThread`）：改个 key 名本项就不该继续假绿。
const threadKey = await page.evaluate((id) => {
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && localStorage.getItem(k) === id) return k;
  }
  return "";
}, target.id);
check("页面把「正在跟谁聊」记进了本地存储", Boolean(threadKey), threadKey || "(没找到)");

// 关掉再打开 = iframe 重新加载这个页面。localStorage 跟着 origin 走，所以这里 reload 等价。
await page.reload();
await page.waitForSelector("#list .row", { timeout: 20000 });
await sleep(600);
list = await rows();
check("重开后回到的是刚才那个会话", list[9]?.on === true, `选中的是第 ${list.findIndex((r) => r.on) + 1} 条`);
const headName = (await page.$eval(".main .head .nm", (el) => el.textContent ?? "").catch(() => "")) ?? "";
check("主区标题就是那个会话", headName.includes("测试用户10号"), headName || "(读不到)");

// ---------------------------------------------------------------- 2. 记住的会话没了 → 退回第一条
await page.evaluate((k) => localStorage.setItem(k, "00000000-0000-4000-8000-ffffffffffff"), threadKey);
await page.reload();
await page.waitForSelector("#list .row", { timeout: 20000 });
await sleep(600);
list = await rows();
check(
  "记住的会话已经不在了：退回第一条，不是空白",
  list[0]?.on === true,
  `选中的是第 ${list.findIndex((r) => r.on) + 1} 条`,
);

// ---------------------------------------------------------------- 3. 「标为未读」之后重开，别把人又拽回去
// 修前：标未读只是把 S.thread 置空、本地存储里的 id 还在，重开还原到那条会话，
// 2.5 秒的轮询又把它标成已读，刚标的未读等于白标。
await page.locator(`#list .row[data-id="${target.id}"]`).click();
await sleep(200);
await page.locator(`#list .row[data-id="${target.id}"]`).click({ button: "right" });
await page.locator(".menu button", { hasText: "标为未读" }).first().click();
await sleep(300);
list = await rows();
check(
  "标为未读之后页面上一个会话都不选中",
  list.every((r) => !r.on),
  `选中的是第 ${list.findIndex((r) => r.on) + 1} 条`,
);
await page.reload();
await page.waitForSelector("#list .row", { timeout: 20000 });
await sleep(600);
list = await rows();
check(
  "重开后仍然是「没在聊」的状态（未读不会被悄悄清掉）",
  list.every((r) => !r.on),
  `选中的是第 ${list.findIndex((r) => r.on) + 1} 条`,
);

// ---------------------------------------------------------------- 4. 拉到底之后不许弹回顶部
await page.locator(`#list .row[data-id="${target.id}"]`).click();
await sleep(200);
const geom = await page.evaluate(() => {
  const box = document.querySelector("#list .listbox");
  if (!box) return null;
  box.scrollTop = box.scrollHeight;
  return { top: box.scrollTop, h: box.scrollHeight, client: box.clientHeight };
});
check("列表真的能滚（内容比视口高）", Boolean(geom && geom.h > geom.client + 50), JSON.stringify(geom));
check("已经拉到底了", Boolean(geom && geom.top > 100), JSON.stringify(geom));

// 4 秒一轮的 /threads 轮询跑一轮以上：修好之前这里会把 .listbox 整个换掉，scrollTop 归零。
await sleep(5200);
const after = await page.evaluate(() => {
  const box = document.querySelector("#list .listbox");
  return box ? { top: box.scrollTop, h: box.scrollHeight } : null;
});
check(
  "一轮轮询过去，滚动条还停在底部",
  Boolean(after && after.top > 100 && Math.abs(after.top - (geom?.top ?? 0)) < 8),
  JSON.stringify(after),
);

// 到底那一行还看得见（滚动位置不只是个数字，画面也真的没动）。
const visible = await page.evaluate(() => {
  const box = document.querySelector("#list .listbox");
  if (!box) return false;
  const last = box.querySelector(".row:last-of-type");
  if (!last) return false;
  const b = box.getBoundingClientRect();
  const r = last.getBoundingClientRect();
  return r.top >= b.top - 2 && r.bottom <= b.bottom + 2;
});
check("最后一行还在视口里", visible);

// ---------------------------------------------------------------- 5. 窄版钻取（列表被 display:none）也要记住位置
// 窄容器里进聊天后 `.list` 整个隐藏，隐藏节点没有布局盒、scrollTop 恒为 0：
// 只看 DOM 的话，聊完退回列表就又到顶了。
await page.setViewportSize({ width: 640, height: 760 });
await sleep(300);
// 上一段点过会话，窄版这时在聊天页（列表 display:none）：先退回列表再看它能不能滚。
if (
  await page
    .locator(".main .back-btn")
    .first()
    .isVisible()
    .catch(() => false)
)
  await page.locator(".main .back-btn").first().click();
await sleep(300);
const narrow = await page.evaluate(() => {
  const box = document.querySelector("#list .listbox");
  if (!box) return null;
  box.scrollTop = box.scrollHeight;
  return { top: box.scrollTop, visible: box.clientHeight };
});
check("窄版列表也能滚", Boolean(narrow && narrow.visible > 0 && narrow.top > 100), JSON.stringify(narrow));
await page.locator(`#list .row[data-id="${target.id}"]`).click();
await sleep(5200);
// 回来：窄版的返回按钮在聊天标题栏里（`.back-btn`）。
await page.locator(".main .back-btn").first().click();
await sleep(400);
const narrowBack = await page.evaluate(() => {
  const box = document.querySelector("#list .listbox");
  return box ? { top: box.scrollTop, h: box.scrollHeight } : null;
});
check("窄版聊完退回列表，滚动条还在刚才那儿", Boolean(narrowBack && narrowBack.top > 100), JSON.stringify(narrowBack));

check("页面没有抛错", errors.length === 0, errors.slice(0, 2).join(" | "));

await browser.close();
console.log(bad ? `\n${bad} 项红` : "\n全绿");
process.exit(bad ? 1 : 0);
