/**
 * #974：被叫在通话中刷新页面（从主页面直接进独立 `/peer`），30 秒内自动重连。
 *
 * 跑法：node probes/peer-call-reconnect.mjs 17931 17934
 */
import { loadPlaywright } from "../tools/playwright.mjs";

const A = Number(process.argv[2] ?? 0);
const B = Number(process.argv[3] ?? 0);
if (!A || !B) {
  console.log("用法：node probes/peer-call-reconnect.mjs <A bridge> <B bridge>");
  process.exit(2);
}
const base = (p) => `http://127.0.0.1:${p}`;
let bad = 0;
const check = (name, ok, extra = "") => {
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? `  — ${extra}` : ""}`);
};

async function login(port) {
  const res = await fetch(`${base(port)}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: "test" }),
  });
  const raw = res.headers.get("set-cookie") ?? "";
  if (!res.ok || !raw) throw new Error(`登录失败 :${port} HTTP ${res.status}`);
  const [pair] = raw.split(";");
  const [name, ...rest] = pair.split("=");
  return { name, value: rest.join("=") };
}

const ca = await login(A);
const cb = await login(B);
const { chromium } = await loadPlaywright();
const browser = await chromium.launch({
  channel: "msedge",
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
});
const errors = [];
const mk = async (port, cookie) => {
  const ctx = await browser.newContext({ locale: "zh-CN", viewport: { width: 1280, height: 820 } });
  await ctx.addCookies([{ name: cookie.name, value: cookie.value, url: base(port) }]);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`${port}: ${e}`));
  return page;
};

const pa = await mk(A, ca);
const pb = await mk(B, cb);
await pa.goto(`${base(A)}/peer`, { waitUntil: "networkidle" });
await pb.goto(`${base(B)}/`, { waitUntil: "networkidle" });

await pa
  .getByText("Bob", { exact: false })
  .first()
  .click()
  .catch(() => {});
await pa.waitForTimeout(400);
const callBtn = pa.locator('.head .icon-btn[title="语音通话"]');
if (await callBtn.count()) await callBtn.click();
const ring = pb.locator(".peer-call-ring");
await ring.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
check("B 主页面响铃", await ring.isVisible());
if (await ring.isVisible()) await pb.locator(".pcr-btn.yes").click();
const frame = pb.frameLocator(".peer-frame");
await frame
  .locator(".call-layer")
  .waitFor({ state: "visible", timeout: 5000 })
  .catch(() => {});
check("B 接听后进通话层", await frame.locator(".call-layer").isVisible());
await pa
  .locator(".call-layer")
  .waitFor({ state: "visible", timeout: 3000 })
  .catch(() => {});
check("A 进入通话层", await pa.locator(".call-layer").isVisible());

// 刷新 B：主页面直接导航到独立 /peer，旧 iframe 与旧 PeerConnection 全没了。
await pb.goto(`${base(B)}/peer`, { waitUntil: "networkidle" });
await pb
  .locator(".call-layer")
  .waitFor({ state: "visible", timeout: 30_000 })
  .catch(() => {});
check("B 刷新后重新进入通话层", await pb.locator(".call-layer").isVisible());
await pb.waitForTimeout(3500);
const clockA = await pa
  .locator(".call-clock")
  .innerText()
  .catch(() => "00:00");
check("A 侧没有掉线（计时继续）", clockA !== "00:00", clockA);
check("A 没有收到新来电横幅", (await pa.locator(".call-ring").count()) === 0);
check("B 刷新后收得到远端音轨", (await pb.locator("audio.call-audio").count()) > 0);

// 收尾：A 挂断。
if (await pa.locator(".call-hang").count()) await pa.locator(".call-hang").click();
await pa.waitForTimeout(800);
check("A 通话层消失", (await pa.locator(".call-layer").count()) === 0);
check("B 通话层消失", (await pb.locator(".call-layer").count()) === 0);
check("没有未捕获异常", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(bad ? `\n${bad} 项不合格` : "\n全过");
process.exit(bad ? 1 : 0);
