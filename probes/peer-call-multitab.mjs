/**
 * #974：同一台机器开两个内网通标签，正在通话时第二个标签不能抢答。
 *
 * 跑法：node probes/peer-call-multitab.mjs 17931 17934
 */
import { loadPlaywright } from "../tools/playwright.mjs";

const A = Number(process.argv[2] ?? 0);
const B = Number(process.argv[3] ?? 0);
if (!A || !B) {
  console.log("用法：node probes/peer-call-multitab.mjs <A bridge> <B bridge>");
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
  const [pair] = (res.headers.get("set-cookie") ?? "").split(";");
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
const mkCtx = async (port, cookie) => {
  const ctx = await browser.newContext({ locale: "zh-CN", viewport: { width: 1280, height: 820 } });
  await ctx.addCookies([{ name: cookie.name, value: cookie.value, url: base(port) }]);
  return ctx;
};
const ctxA = await mkCtx(A, ca);
const ctxB = await mkCtx(B, cb);
const pa = await ctxA.newPage();
const pb = await ctxB.newPage();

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
if (await ring.isVisible()) await pb.locator(".pcr-btn.yes").click();
const frame = pb.frameLocator(".peer-frame");
await frame
  .locator(".call-layer")
  .waitFor({ state: "visible", timeout: 5000 })
  .catch(() => {});
check("第一个标签在通话中", await frame.locator(".call-layer").isVisible());

// 同源第二个标签：通话状态还在，但不能接走。
const pb2 = await ctxB.newPage();
await pb2.goto(`${base(B)}/peer`, { waitUntil: "networkidle" });
await pb2
  .waitForFunction(() => document.querySelector(".call-layer") || document.querySelector(".toast.on"), null, {
    timeout: 5000,
  })
  .catch(() => undefined);
check("第二个标签没有抢占通话层", (await pb2.locator(".call-layer").count()) === 0);
const toast = (
  await pb2
    .locator(".toast")
    .allInnerTexts()
    .catch(() => [])
).join(" / ");
check("第二个标签提示已在另一标签接听", /另一标签/.test(toast), toast);
check("第一个标签仍在通话中", await frame.locator(".call-layer").isVisible());

if (await pa.locator(".call-hang").count()) await pa.locator(".call-hang").click();
await pa.waitForTimeout(800);
check("挂断后第一个标签通话层消失", (await frame.locator(".call-layer").count()) === 0);

await browser.close();
console.log(bad ? `\n${bad} 项不合格` : "\n全过");
process.exit(bad ? 1 : 0);
