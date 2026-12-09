// 三人群通话：A 主持，B/C 进会；头像墙 3 人、全员静音、挂断三边都关。
import { loadPlaywright } from "../tools/playwright.mjs";

const A = Number(process.argv[2] ?? 17920);
const B = Number(process.argv[3] ?? 17932);
const C = Number(process.argv[4] ?? 17942);
const base = (p) => `http://127.0.0.1:${p}`;

async function login(port) {
  const res = await fetch(`${base(port)}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: "test" }),
  });
  const raw = res.headers.get("set-cookie") ?? "";
  const pair = raw.split(";")[0];
  const eq = pair.indexOf("=");
  return { name: pair.slice(0, eq), value: pair.slice(eq + 1), header: pair };
}
async function api(port, c, path, opt) {
  const res = await fetch(`${base(port)}${path}`, {
    ...opt,
    headers: { cookie: c.header, "content-type": "application/json", ...(opt?.headers ?? {}) },
  });
  return res.json();
}
async function waitOnline(port, c, nodes) {
  for (let i = 0; i < 30; i++) {
    const s = await api(port, c, "/api/peer");
    const online = (s.status?.online ?? []).filter((p) => p.capabilities?.includes("call-v1"));
    if (nodes.every((n) => online.some((p) => p.nodeId === n))) return online;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("等不到所有成员在线");
}

const ca = await login(A);
const cb = await login(B);
const cc = await login(C);
let online = await waitOnline(A, ca, []);
let bob = online.find((p) => p.nickname === "Bob");
let carol = online.find((p) => p.nickname === "Carol");
for (let i = 0; i < 30 && (!bob || !carol); i++) {
  await new Promise((r) => setTimeout(r, 500));
  online = await waitOnline(A, ca, []);
  bob = online.find((p) => p.nickname === "Bob");
  carol = online.find((p) => p.nickname === "Carol");
}
if (!bob || !carol) throw new Error("A 没看到 Bob/Carol");
const groupName = `群通话三人 ${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const made = await api(A, ca, "/api/peer/groups", {
  method: "POST",
  body: JSON.stringify({ action: "create", name: groupName, members: [bob.nodeId, carol.nodeId] }),
});
if (!made.ok) throw new Error(`建群失败 ${JSON.stringify(made)}`);

const { chromium } = await loadPlaywright();
const browser = await chromium.launch({
  channel: "msedge",
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
});
const page = async (port, c) => {
  const ctx = await browser.newContext({ locale: "zh-CN" });
  await ctx.addCookies([{ name: c.name, value: c.value, url: base(port) }]);
  return ctx.newPage();
};
const pa = await page(A, ca);
const pb = await page(B, cb);
const pc = await page(C, cc);
for (const [p, port] of [
  [pa, A],
  [pb, B],
  [pc, C],
])
  await p.goto(`${base(port)}/peer`, { waitUntil: "networkidle" });

let failed = 0;
const ok = (name, pass, extra = "") => {
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${extra ? `  — ${extra}` : ""}`);
  if (!pass) failed++;
};

await pa.getByText(groupName, { exact: false }).first().click();
await pa.waitForTimeout(300);
await pa.locator('.head .icon-btn[title="群语音通话"]').click();
await pa.getByText("开始通话", { exact: true }).click();
for (const p of [pb, pc]) {
  await p.locator(".call-ring .yes").waitFor({ state: "visible", timeout: 6000 });
  await p.locator(".call-ring .yes").click();
}
await pa.waitForTimeout(4000);

ok("A 头像墙 3 人", (await pa.locator(".gc-person").count()) === 3);
ok("B 头像墙 3 人", (await pb.locator(".gc-person").count()) === 3);
ok("C 头像墙 3 人", (await pc.locator(".gc-person").count()) === 3);
ok("A 群计时在走", (await pa.locator(".call-clock").innerText()) !== "00:00");

await pa.locator(".call-muteall").click();
await pa.waitForTimeout(1200);
ok("B 被全员静音", (await pb.locator(".call-mic").getAttribute("class"))?.includes("off") === true);
ok("C 被全员静音", (await pc.locator(".call-mic").getAttribute("class"))?.includes("off") === true);

await pa.locator(".call-hang").click();
await pa.waitForTimeout(2000);
const layers = await Promise.all([pa, pb, pc].map((p) => p.locator(".call-layer.on").count()));
ok(
  "挂断后三边面板都关",
  layers.every((n) => n === 0),
  layers.join("/"),
);

await browser.close();
console.log(failed ? `\n${failed} 项失败` : "\n全过");
process.exit(failed ? 1 : 0);
