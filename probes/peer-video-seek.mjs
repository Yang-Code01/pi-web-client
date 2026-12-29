/**
 * 内网通里的视频能不能「快进」——端到端验一遍字节区间（Range）这条路。
 *
 * 为什么是 Range：`<video>` 拖动进度条要跳到还没缓冲的地方时，浏览器会带 `Range` 头
 * 去重新取那一段；服务端不回 `206` + `Accept-Ranges`，Chrome 就把这条流当成
 * 「不能定位」，进度条一松手就弹回原处。链路上有两跳，两跳都得会：
 *
 *   <video src="/api/peer/file?id=…">  →  bridge（透传）  →  peer 的 /files（切字节）
 *
 * 跑法（pi-web-client-test-dev 起一份实例，口令 test）：
 *   node probes/peer-video-seek.mjs 17864
 * 全过退出 0；任何一项红退出 1。
 */
import { loadPlaywright } from "../tools/playwright.mjs";

const PORT = Number(process.argv[2] ?? 0);
if (!PORT) {
  console.log("用法：node probes/peer-video-seek.mjs <bridge 端口>");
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

/** 1 秒 32x32 黑屏 mp4（H.264 baseline，浏览器能直接解码）。 */
const MP4_B64 = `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`;

const cookie = await login();
check("登录上了", cookie.includes("="), cookie.slice(0, 24));
const headers = { cookie };

const st = (await (await fetch(`${BASE}/api/peer`, { headers })).json()).status;
const self = st?.nodeId;
check("拿到自己的 nodeId", Boolean(self), String(self));

// 用带时间戳的名字，避免同名文件在历史里撞上。
const name = `seek-${Date.now().toString(36).slice(-5)}.mp4`;
const up = await fetch(`${BASE}/api/peer/upload?peer=${encodeURIComponent(self)}&name=${encodeURIComponent(name)}`, {
  method: "POST",
  headers: { ...headers, "content-type": "application/octet-stream" },
  body: Buffer.from(MP4_B64.replace(/\s+/g, ""), "base64"),
});
check("单文件上传成功", up.ok, String(up.status));

let msg = null;
for (let i = 0; i < 40 && !msg; i++) {
  const data = await (
    await fetch(`${BASE}/api/peer/messages?peer=${encodeURIComponent(self)}&limit=50`, { headers })
  ).json();
  msg = (data.entries ?? []).find((e) => e.file?.name === name);
  if (!msg) await sleep(250);
}
check("历史里能查到这条文件消息", Boolean(msg), name);
if (!msg) process.exit(1);

const fileUrl = `/api/peer/file?id=${encodeURIComponent(msg.id)}`;
const size = msg.file.size;
console.log(`     文件大小 ${size} 字节`);

// ---- 1. 裸 HTTP：Range 有没有被认（两跳都要认）
const full = await fetch(`${BASE}${fileUrl}`, { headers });
const fullBody = Buffer.from(await full.arrayBuffer());
check(
  "整份取：200 + 字节数对得上",
  full.status === 200 && fullBody.length === size,
  `${full.status} / ${fullBody.length}`,
);
check(
  "整份取：声明 Accept-Ranges: bytes",
  (full.headers.get("accept-ranges") ?? "") === "bytes",
  full.headers.get("accept-ranges") ?? "(无)",
);

const part = await fetch(`${BASE}${fileUrl}`, { headers: { ...headers, range: "bytes=0-99" } });
const partBody = Buffer.from(await part.arrayBuffer());
const cr = part.headers.get("content-range") ?? "";
check("带 Range 取 100 字节：回 206", part.status === 206, String(part.status));
check("带 Range 取 100 字节：只回 100 字节", partBody.length === 100, String(partBody.length));
check("带 Range 取 100 字节：回 content-range", cr === `bytes 0-99/${size}`, cr || "(无)");
check(
  "带 Range 的媒体响应走 connection: close（慢读时不被 keepAliveTimeout 硬关）",
  part.headers.get("connection") === "close",
  part.headers.get("connection") ?? "(无)",
);
check("切出来的字节和整份的前 100 字节一致", partBody.equals(fullBody.subarray(0, 100)));

// 从中间读一段：能定位到「快进」的位置才是真本事。
const from = Math.max(0, size - 40);
const tail = await fetch(`${BASE}${fileUrl}`, { headers: { ...headers, range: `bytes=${from}-` } });
const tailBody = Buffer.from(await tail.arrayBuffer());
check(
  "带 Range 从中间读到底：206 + 剩下的字节",
  tail.status === 206 && tailBody.equals(fullBody.subarray(from)),
  `${tail.status} / ${tailBody.length}`,
);

const unsatisfiable = await fetch(`${BASE}${fileUrl}`, { headers: { ...headers, range: `bytes=${size + 10}-` } });
check("越界的 Range 回 416", unsatisfiable.status === 416, String(unsatisfiable.status));
check(
  "416 带上 content-range: bytes */大小（代理没把它改写成「取不到」的 JSON）",
  (unsatisfiable.headers.get("content-range") ?? "") === `bytes */${size}`,
  unsatisfiable.headers.get("content-range") ?? "(无)",
);

// ---- 2. 浏览器里真的拖一次进度条
const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
const ctx = await browser.newContext({ locale: "zh-CN", viewport: { width: 1280, height: 900 } });
await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: BASE }]);
const page = await ctx.newPage();

/** 浏览器取这条媒体时发的第一个请求（Chrome 的媒体栈会带 `Range: bytes=0-`）。 */
const mediaReqs = [];
page.on("request", (req) => {
  if (req.url().includes("/api/peer/file?id=") && req.resourceType() === "media")
    mediaReqs.push({ range: req.headers()["range"] ?? "", url: req.url() });
});
const mediaRes = [];
page.on("response", (res) => {
  if (res.url().includes("/api/peer/file?id=") && res.request().resourceType() === "media")
    mediaRes.push({
      status: res.status(),
      acceptRanges: res.headers()["accept-ranges"] ?? "",
      len: res.headers()["content-length"] ?? "",
      // 带上它自己那条请求的 Range：Chrome 可能先发一条整份的 200 再发分段的 206，
      // 拿 `mediaRes[0]` 去判「认不认区间」会把「没走分段」误判成「服务端不支持」。
      range: res.request().headers()["range"] ?? "",
    });
});

await page.goto(`${BASE}/peer`);
await page.waitForSelector("#list .row", { timeout: 20000 });
await page.click("#list .row");
await page.waitForSelector(".stream .fcard", { timeout: 10000 });
await page.locator(".stream .fcard", { hasText: name }).first().click();
await page.waitForSelector(".modal.preview video", { timeout: 8000 });

// 等元数据：能播（duration 读得出来）才谈得上快进。
const meta = await page.evaluate(async () => {
  const v = document.querySelector(".modal.preview video");
  if (!v) return null;
  if (v.readyState < 1) {
    await new Promise((resolve) => {
      v.addEventListener("loadedmetadata", resolve, { once: true });
      v.addEventListener("error", resolve, { once: true });
      setTimeout(resolve, 5000);
    });
  }
  return { duration: v.duration, ready: v.readyState, seekable: v.seekable.length ? v.seekable.end(0) : -1 };
});
check(
  "视频读得出元数据（不是解不了码）",
  Boolean(meta && Number.isFinite(meta.duration) && meta.duration > 0),
  JSON.stringify(meta),
);

const mediaRange = mediaReqs.find((r) => r.range)?.range ?? "";
const ranged = mediaRes.find((r) => r.range);
check("浏览器取媒体时带了 Range", Boolean(mediaRange), mediaRange || "（没带，Chrome 这次没走分段）");
check("这条媒体请求回的是 206", ranged?.status === 206, String(ranged?.status ?? "没有带 Range 的响应"));
check("这条媒体请求声明了 Accept-Ranges", (ranged?.acceptRanges ?? "") === "bytes", ranged?.acceptRanges || "(无)");

// 真拖一次：设 currentTime，等到 seeked，位置要落在新地方而不是弹回 0。
const seek = await page.evaluate(async () => {
  const v = document.querySelector(".modal.preview video");
  if (!v) return { ok: false, why: "没有 video" };
  v.pause();
  const target = Math.max(0.05, Math.min((v.duration || 1) * 0.6, (v.duration || 1) - 0.05));
  const seeked = new Promise((resolve) => {
    v.addEventListener("seeked", () => resolve(true), { once: true });
    setTimeout(() => resolve(false), 4000);
  });
  v.currentTime = target;
  const done = await seeked;
  return {
    ok: done && Math.abs(v.currentTime - target) < 0.5,
    at: v.currentTime,
    target,
    seekableEnd: v.seekable.length ? v.seekable.end(0) : -1,
  };
});
check("拖动进度条后停在目标位置（没被弹回去）", seek.ok, JSON.stringify(seek));

await browser.close();
console.log(bad ? `\n${bad} 项红` : "\n全绿");
process.exit(bad ? 1 : 0);
