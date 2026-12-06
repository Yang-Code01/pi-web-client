/**
 * 内网通四项改造的端到端探针（D499）：
 *
 *   ① 一颗常显的「⋯」：点开就是整张菜单（含「编辑」），点气泡不再写剪贴板；
 *   ② 混合消息竖排：附件一件一行、宽度撑满气泡；
 *   ③ 编辑：菜单 → 底部输入框预填 + 「编辑消息」条 → 保存走 `/api/peer/edit`；
 *   ④ 输入框长高：空态一行，挑到上限之内自己长（上限 = min(520, 面板高 × 50%)）；
 *   ⑤ 通知认领：弹之前先 POST `/api/peer/notify-claim`，桥说「别人弹过」就不弹。
 *
 * 用假 API + 真构建产物跑（跟 `peer-compose-ime.mjs` 一个套路），快且确定：
 *   node probes/peer-message-edit.mjs        （先 npm run build:web）
 * 全过退出 0；任何一项红退出 1。
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const DIST = path.join(REPO, "web", "dist");
if (!fs.existsSync(path.join(DIST, "peer.html"))) {
  console.error(`没找到 ${path.join(DIST, "peer.html")}：先 npm run build:web`);
  process.exit(1);
}

const { chromium } = await loadPlaywright();
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const rel = url.pathname === "/" || url.pathname === "/peer" ? "peer.html" : url.pathname.slice(1);
  const file = path.join(DIST, rel);
  if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory())
    return res.writeHead(404).end("not found");
  res.writeHead(200, {
    "content-type": MIME[path.extname(file)] ?? "application/octet-stream",
    "cache-control": "no-store",
  });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}`;

let bad = 0;
const check = (name, ok, extra = "") => {
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? `  — ${extra}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ME = "99999999-8888-4777-8666-555555555555";
const ZHANG = "aaaaaaaa-1111-4111-8111-111111111111";
const at = Date.now() - 60_000;
const base = (id, from) => ({
  id,
  at,
  from: { nodeId: from, nickname: from === ME ? "我" : "小张", hostname: "probe", port: 7865 },
  to: { kind: "node", id: from === ME ? ZHANG : ME },
  ack: { id, status: "delivered" },
});
const file = (name, size) => ({ name, size, mime: "application/octet-stream" });
const entries = [
  { ...base("aaaaaaaa-0000-4000-8000-000000000001", ZHANG), kind: "text", text: "在吗？" },
  { ...base("aaaaaaaa-0000-4000-8000-000000000002", ME), kind: "text", text: "改我试试" },
  {
    ...base("aaaaaaaa-0000-4000-8000-000000000003", ZHANG),
    kind: "mixed",
    parts: [
      { kind: "text", text: "楊枭，18498 改好了，这里是 pr, evidence, impact, spec" },
      { kind: "file", fileId: "f1", file: file("plan-cancel.md", 8800) },
      { kind: "file", fileId: "f2", file: file("evidence.zip", 1_300_000) },
      { kind: "text", text: "还有第二段文字" },
    ],
  },
];
const status = {
  ok: true,
  proto: 1,
  version: "0.1.0",
  nodeId: ME,
  nickname: "我",
  hostname: "probe",
  port: 17965,
  online: [
    {
      nodeId: ZHANG,
      nickname: "小张",
      hostname: "小张-pc",
      addr: "127.0.0.1",
      port: 7865,
      lastSeen: at,
      ips: ["127.0.0.1"],
    },
  ],
  config: { hidden: false, pauseFiles: false, dnd: false, inbox: "C:/inbox", manual: [] },
};
const thread = {
  nodeId: ZHANG,
  nickname: "小张",
  hostname: "小张-pc",
  port: 7865,
  last: entries[2],
  count: 3,
  online: true,
  unread: 1,
};
const contact = {
  nodeId: ZHANG,
  nickname: "小张",
  hostname: "小张-pc",
  friend: true,
  favorite: false,
  incoming: false,
  outgoing: false,
  online: true,
  addr: "127.0.0.1",
  livePort: 7865,
  at,
};

const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ locale: "zh-CN", viewport: { width: 1240, height: 820 } });
  const page = await ctx.newPage();
  // 通知：别真弹（headless 里也没权限）。`seq` 记下「认领 / 弹」的先后 —— 第 ⑤ 段要断言
  // 先认领后弹，只看「弹过没有」的话，认领逻辑整个坏掉也能绿。
  await ctx.addInitScript(() => {
    const w = window;
    w.__notify = { seq: [], constructed: [] };
    class FakeNotification {
      static permission = "granted";
      static requestPermission = async () => "granted";
      constructor(title, options) {
        w.__notify.seq.push("notify");
        w.__notify.constructed.push({ title, options });
      }
      close() {}
    }
    Object.defineProperty(w, "Notification", { value: FakeNotification, configurable: true });
    // 点气泡复制走 `navigator.clipboard.writeText`：headless 里真写没权限，桩一下才验得了行为
    // （评审 #854-17：原来只断言 title，点击行为本身没有任何覆盖）。
    w.__copied = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text) => void w.__copied.push(text) },
    });
  });

  const edits = [];
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname;
    let body;
    if (p === "/api/peer") body = { enabled: true, running: true, reason: "", status };
    else if (p === "/api/peer/threads") body = { threads: [thread] };
    else if (p === "/api/peer/contacts") body = { contacts: [contact] };
    else if (p === "/api/peer/messages") body = { entries };
    else if (p === "/api/peer/transfers") body = { transfers: [], free: 1e12 };
    else if (p === "/api/peer/ignored") body = { ignored: [] };
    else if (p === "/api/peer/notify-claim") {
      await page.evaluate(() => window.__notify.seq.push("claim")).catch(() => {});
      body = { ok: true, claimed: true };
    } else if (p === "/api/peer/edit") {
      edits.push(JSON.parse(req.postData() ?? "{}"));
      body = { ok: true, at: Date.now(), local: false };
    } else body = { ok: true };
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) }).catch(() => {});
  });

  await page.goto(`${BASE}/peer.html`);
  await page.waitForSelector("#list [data-id]", { timeout: 15000 });
  await (await page.$(`#list [data-id="${ZHANG}"]`)).click();
  await page.waitForSelector(".stream .msg", { timeout: 10000 });

  // ---- ①「⋯」常显 + 点开整张菜单；点气泡不再复制 ----
  const more = await page.evaluate(() => {
    const btn = document.querySelector(".stream .msg .msg-more");
    const bubble = document.querySelector(".stream .msg .bub");
    if (!btn) return null;
    const r = btn.getBoundingClientRect();
    const b = bubble.getBoundingClientRect();
    return {
      opacity: getComputedStyle(btn).opacity,
      // 用户 2026-12-02 ① 之后它挪到气泡外面了：水平方向整块分开，纵向还得紧挨着气泡
      // （只看水平的话，按钮被挤到下一行或行外很远处也照样绿，评审 #854-7）。
      outsideBubble: (r.right <= b.left - 2 || r.left >= b.right + 2) && r.bottom > b.top + 2 && r.top < b.bottom - 2,
      title: bubble.getAttribute("title"),
    };
  });
  check("① 每颗气泡右上角都有一颗「⋯」", Boolean(more));
  check("① 它常显（不靠 hover）", more?.opacity === "1", `opacity=${more?.opacity}`);
  check("① 它落在气泡外面（不压内容）", more?.outsideBubble === true);
  check("① 气泡提示写着「点击复制」", more?.title === "点击复制", `title=${more?.title}`);
  // 提示得和行为一致：点一下正文真的进剪贴板（不是只看 title 就算过）。
  await page.click(".stream .msg .bub");
  await sleep(150);
  const copied = await page.evaluate(() => window.__copied ?? []);
  check("① 点气泡真的复制正文", copied.includes("在吗？"), JSON.stringify(copied));

  await page.click(".stream .msg .msg-more");
  await page.waitForSelector("#layer .menu", { timeout: 3000 });
  const menuText = await page.evaluate(() => document.querySelector("#layer .menu")?.textContent ?? "");
  check("① 点「⋯」弹出整张菜单", menuText.includes("复制文字") && menuText.includes("引用"), menuText.slice(0, 60));
  await page.keyboard.press("Escape");
  // 「编辑」只在自己发的消息上：第一条是对方发的，翻自己的那条看。
  await page.click(".stream .msg .msg-more >> nth=1");
  await page.waitForSelector("#layer .menu", { timeout: 3000 });
  const ownMenuText = await page.evaluate(() => document.querySelector("#layer .menu")?.textContent ?? "");
  check("① 自己发的消息菜单里有「编辑」", ownMenuText.includes("编辑"), ownMenuText.slice(0, 60));
  await page.keyboard.press("Escape");

  // ---- ② 混合消息竖排 ----
  const mixed = await page.evaluate(() => {
    const wrap = document.querySelector(".mixed-parts");
    if (!wrap) return null;
    const kids = [...wrap.children].map((el) => {
      const r = el.getBoundingClientRect();
      return { top: Math.round(r.top), width: Math.round(r.width) };
    });
    return { kids, bubble: Math.round(wrap.getBoundingClientRect().width) };
  });
  check("② 混合消息有 4 个片段", mixed?.kids.length === 4, JSON.stringify(mixed?.kids));
  const tops = new Set((mixed?.kids ?? []).map((k) => k.top));
  check("② 一件一行（各自不同的 top）", tops.size === 4, `tops=${[...tops].join(",")}`);
  const widest = Math.max(...(mixed?.kids ?? [{ width: 0 }]).map((k) => k.width));
  check("② 片段撑满气泡内宽", widest >= (mixed?.bubble ?? 0) - 4, `${widest} vs ${mixed?.bubble}`);

  // ---- ③ 编辑：输入框预填 + 编辑条 + 保存 ----
  await page.click(".stream .msg .msg-more >> nth=1");
  await page.waitForSelector("#layer .menu", { timeout: 3000 });
  await page.locator("#layer .menu > button", { hasText: "编辑" }).first().click();
  await sleep(200);
  const editing = await page.evaluate(() => ({
    bar: document.querySelector(".editbar")?.textContent ?? "",
    text: document.querySelector(".peer-rich")?.textContent ?? "",
    placeholder: document.querySelector(".peer-rich")?.getAttribute("data-placeholder") ?? "",
    send: document.querySelector(".compose .send")?.textContent ?? "",
    hint: document.querySelector(".hintline")?.textContent ?? "",
  }));
  check("③ 输入框上方出现「编辑消息」条", editing.bar.includes("编辑消息"), editing.bar);
  check("③ 正文预填进输入框", editing.text.includes("改我试试"), editing.text);
  // 编辑提示不能还是「发给 xxx」「发送」：用户得知道自己在改一条已经发出去的消息。
  check("③ 占位符改成编辑口径", editing.placeholder.includes("编辑"), editing.placeholder);
  check("③ 按钮改成「保存」", editing.send === "保存", editing.send);
  check("③ Enter 提示改成保存", editing.hint.includes("保存"), editing.hint);

  const input = page.locator(".peer-rich");
  await input.click();
  await page.keyboard.press("Control+A");
  await page.keyboard.type("改好了");
  await page.click(".compose .send");
  await sleep(400);
  check("③ 保存走 /api/peer/edit", edits.length === 1, JSON.stringify(edits));
  check("③ 带上原来那条的 id", edits[0]?.id === "aaaaaaaa-0000-4000-8000-000000000002", edits[0]?.id);
  check("③ patch 里是新正文", String(edits[0]?.edit?.text ?? "").includes("改好了"), JSON.stringify(edits[0]?.edit));
  const barGone = await page.evaluate(() => document.querySelector(".editbar") === null);
  check("③ 保存后编辑条收起", barGone);
  const afterSave = await page.evaluate(() => ({
    placeholder: document.querySelector(".peer-rich")?.getAttribute("data-placeholder") ?? "",
    send: document.querySelector(".compose .send")?.textContent ?? "",
    hint: document.querySelector(".hintline")?.textContent ?? "",
  }));
  check(
    "③ 保存后提示恢复成发送口径",
    afterSave.placeholder.startsWith("发给") && afterSave.send === "发送",
    JSON.stringify(afterSave),
  );
  check("③ 保存后 Enter 提示恢复", afterSave.hint.includes("发送"), afterSave.hint);

  // 取消：把「进编辑之前」的草稿还回去（不是清空输入框），提示也退回发送口径。
  await input.click();
  await page.keyboard.press("Control+A");
  await page.keyboard.type("没发出去的草稿");
  await page.click(".stream .msg .msg-more >> nth=1");
  await page.waitForSelector("#layer .menu", { timeout: 3000 });
  await page.locator("#layer .menu > button", { hasText: "编辑" }).first().click();
  await sleep(200);
  await page.click(".editbar .icon-btn");
  await sleep(150);
  const cancelled = await page.evaluate(() => ({
    text: document.querySelector(".peer-rich")?.textContent ?? "",
    bar: document.querySelector(".editbar") !== null,
    send: document.querySelector(".compose .send")?.textContent ?? "",
  }));
  check("③ 取消后草稿回来了", cancelled.text.includes("没发出去的草稿"), cancelled.text);
  check("③ 取消后编辑条收起", cancelled.bar === false);
  check("③ 取消后按钮退回「发送」", cancelled.send === "发送", cancelled.send);
  // 清空输入框，给 ④ 一个空态。
  await input.click();
  await page.keyboard.press("Control+A");
  await page.keyboard.press("Backspace");

  // ---- ④ 输入框长高 ----
  const empty = await page.evaluate(() => {
    const el = document.querySelector(".peer-rich");
    return { h: Math.round(el.getBoundingClientRect().height) };
  });
  await input.click();
  // Enter 是发送，要长高得用 Shift+Enter 换行。
  for (let i = 0; i < 20; i++) {
    await page.keyboard.type(`第 ${i + 1} 行`);
    if (i < 19) await page.keyboard.press("Shift+Enter");
  }
  const grown = await page.evaluate(() => {
    const el = document.querySelector(".peer-rich");
    const pane = document.getElementById("main").clientHeight;
    return { h: Math.round(el.getBoundingClientRect().height), cap: Math.min(520, Math.round(pane * 0.5)) };
  });
  check("④ 空态接近一行", empty.h <= 60, `${empty.h}px`);
  check("④ 敲 20 行长高了", grown.h > empty.h + 40, `${empty.h} → ${grown.h}`);
  check("④ 长高不超过 min(520, 面板高 × 50%)", grown.h <= grown.cap + 2, `${grown.h} vs ${grown.cap}`);

  // ---- ⑤ 通知认领：页面在后台时「先认领、再弹」 ----
  // `pingUnread` 只在 `document.hidden` 时弹，所以先把这一页装成后台，再把未读从 1 顶到 2，
  // 等下一轮 /threads（4 秒）自己走到认领 → 弹通知。
  thread.unread = 2;
  entries.push({ ...base("aaaaaaaa-0000-4000-8000-0000000000ff", ZHANG), kind: "text", text: "后台来的" });
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page
    .waitForFunction(() => (window.__notify?.seq ?? []).includes("notify"), undefined, { timeout: 15000 })
    .catch(() => {});
  const notify = await page.evaluate(() => window.__notify);
  check("⑤ 后台来了新消息会弹一条", notify.constructed.length === 1, String(notify.constructed.length));
  check(
    "⑤ 弹之前先认领（桥是唯一认领点）",
    notify.seq[0] === "claim" && notify.seq.includes("notify"),
    notify.seq.join("→"),
  );
} finally {
  await browser.close();
  server.close();
}

console.log(bad ? `\n${bad} 项红` : "\n全绿");
process.exit(bad ? 1 : 0);
