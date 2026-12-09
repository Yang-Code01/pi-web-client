/**
 * #975：群语音通话最小闭环（A 发起 → B 响铃 → B 进会头像墙 → 挂断）。
 *
 * 跑法（两份隔离实例共用组播，口令 test）：
 *   node probes/peer-call-group.mjs 17920 17932
 */
import { loadPlaywright } from "../tools/playwright.mjs";

const A = Number(process.argv[2] ?? 0);
const B = Number(process.argv[3] ?? 0);
if (!A || !B) {
  console.log("用法：node probes/peer-call-group.mjs <A bridge> <B bridge>");
  process.exit(2);
}
const base = (p) => `http://127.0.0.1:${p}`;
let bad = 0;
const check = (name, ok, extra = "") => {
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? `  — ${extra}` : ""}`);
};

/** 前置检查失败时页面可能没有这个按钮：没渲染就跳过，别让 30 秒默认超时把探针崩掉。 */
const tap = async (loc) => {
  if (await loc.count()) await loc.click().catch(() => undefined);
};

async function login(port) {
  const res = await fetch(`${base(port)}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: "test" }),
  });
  const [pair] = (res.headers.get("set-cookie") ?? "").split(";");
  const [name, ...rest] = pair.split("=");
  return { name, value: rest.join("="), header: pair };
}
async function json(port, cookie, path) {
  const res = await fetch(`${base(port)}${path}`, { headers: { cookie: cookie.header } });
  return res.json();
}

const ca = await login(A);
const cb = await login(B);
let sa = await json(A, ca, "/api/peer");
let bob = sa.status?.online?.find((p) => p.capabilities?.includes("call-v1") && p.nickname === "Bob");
for (let i = 0; i < 20 && !bob; i++) {
  await new Promise((r) => setTimeout(r, 500));
  sa = await json(A, ca, "/api/peer");
  bob = sa.status?.online?.find((p) => p.capabilities?.includes("call-v1") && p.nickname === "Bob");
}
check("A 能看到 B 在线且支持通话", Boolean(bob), bob?.nickname);
if (!bob) {
  console.log("B 不在线，后续群通话步骤无法进行");
  process.exit(1);
}
const groupName = `群通话探针 ${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const made = await (
  await fetch(`${base(A)}/api/peer/groups`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: ca.header },
    body: JSON.stringify({
      action: "create",
      name: groupName,
      members: [bob.nodeId],
    }),
  })
).json();
check("建群成功", Boolean(made.group?.id), made.error);

// 50 人上限：49 个被邀 + 自己 = 50 可以；50 个被邀 = 51 应被拒。
const over = await fetch(`${base(A)}/api/peer/call/group-start`, {
  method: "POST",
  headers: { "content-type": "application/json", cookie: ca.header },
  body: JSON.stringify({
    group: "probe-overflow",
    title: "overflow",
    members: Array.from({ length: 50 }, (_, i) => `fake-${i}`),
  }),
});
const overText = await over.text();
check(
  "51 人被明确拒绝",
  over.status === 400 && overText.includes("最多 50 人"),
  `${over.status} ${overText.slice(0, 120)}`,
);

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
  await page.addInitScript(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 360;
    const ctx2d = canvas.getContext("2d");
    let tick = 0;
    setInterval(() => {
      ctx2d.fillStyle = tick++ % 2 ? "#25465f" : "#41708f";
      ctx2d.fillRect(0, 0, canvas.width, canvas.height);
    }, 120);
    Object.defineProperty(navigator.mediaDevices, "getDisplayMedia", {
      configurable: true,
      value: async () => {
        const ac = new AudioContext();
        const dest = ac.createMediaStreamDestination();
        const osc = ac.createOscillator();
        osc.connect(dest);
        osc.start();
        const stream = canvas.captureStream(10);
        stream.addTrack(dest.stream.getAudioTracks()[0]);
        return stream;
      },
    });
  });
  page.on("pageerror", (e) => errors.push(`${port}: ${e}`));
  page.on("console", (m) => {
    if (m.type() === "error" && !m.text().includes("404")) errors.push(`${port} console: ${m.text()}`);
  });
  return page;
};
const pa = await mk(A, ca);
const pb = await mk(B, cb);
await pa.goto(`${base(A)}/peer`, { waitUntil: "networkidle" });
await pb.goto(`${base(B)}/peer`, { waitUntil: "networkidle" });

await tap(pa.getByText(groupName, { exact: false }).first());
await pa.waitForTimeout(400);
const groupBtn = pa.locator('.head .icon-btn[title="群语音通话"]');
check("A 群标题栏有群通话按钮", (await groupBtn.count()) === 1);
if (await groupBtn.count()) await groupBtn.click();
const startBtn = pa.getByText("开始通话", { exact: true });
if (await startBtn.count()) await startBtn.click();

const ring = pb.locator(".call-ring");
await ring.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
check("B 收到群来电", await ring.isVisible());
check("B 来电标题是群名", (await ring.innerText().catch(() => "")).includes(groupName));
if (await pb.locator(".call-ring .yes").count()) await pb.locator(".call-ring .yes").click();
await pb
  .locator(".group-call")
  .waitFor({ state: "visible", timeout: 6000 })
  .catch(() => {});
check("B 进入群通话面板", await pb.locator(".group-call").isVisible());
check(
  "B 头像墙有 2 人",
  (await pb.locator(".gc-person").count()) === 2,
  String(await pb.locator(".gc-person").count()),
);

await pa
  .locator(".group-call")
  .waitFor({ state: "visible", timeout: 4000 })
  .catch(() => {});
check("A 进入群通话面板", await pa.locator(".group-call").isVisible());
check(
  "A 头像墙有 2 人",
  (await pa.locator(".gc-person").count()) === 2,
  String(await pa.locator(".gc-person").count()),
);
await pa.waitForTimeout(2500);
const clockA = await pa
  .locator(".call-clock")
  .innerText()
  .catch(() => "00:00");
check("A 群通话计时在走", clockA !== "00:00", clockA);

// 主持人关标签页：SFU 在 peer 进程里，B 不该断；新页面能从会议卡片回到会议。
await pa.close();
await pb.waitForTimeout(3000);
check("A 关标签页后 B 仍在会议", await pb.locator(".group-call").isVisible());
check(
  "A 关标签页后 B 仍看到 2 人",
  (await pb.locator(".gc-person").count()) === 2,
  String(await pb.locator(".gc-person").count()),
);
const pa2 = await mk(A, ca);
await pa2.goto(`${base(A)}/peer`, { waitUntil: "networkidle" });
await pa2.waitForTimeout(3200);
const autoBack = await pa2.locator(".group-call").isVisible();
check("A 新页面自动回到会议", autoBack);
if (!autoBack) {
  const enter = pa2.getByText("进入会议", { exact: true }).first();
  if (await enter.count()) await enter.click();
  await pa2
    .locator(".group-call")
    .waitFor({ state: "visible", timeout: 5000 })
    .catch(() => {});
}
check(
  "A 新页面头像墙 2 人",
  (await pa2.locator(".gc-person").count()) === 2,
  String(await pa2.locator(".gc-person").count()),
);
check("B 没有因为 A 换页被踢出", await pb.locator(".group-call").isVisible());

// #979 屏幕共享：A 共享 → B 收到视频帧；第二人被拒；A 停止；B 共享 → 主持人强制停止。
await tap(pa2.locator(".call-share:not(.force)"));
await pa2
  .locator(".gc-screen")
  .waitFor({ state: "visible", timeout: 4000 })
  .catch(() => {});
await pb
  .locator(".gc-screen")
  .waitFor({ state: "visible", timeout: 4000 })
  .catch(() => {});
check("A 共享后出现舞台", await pa2.locator(".gc-screen").isVisible());
check("B 看到共享舞台", await pb.locator(".gc-screen").isVisible());
await pb.waitForTimeout(1800);
const frames = await pb
  .locator(".gc-screen video")
  .evaluate((v) => v.videoWidth)
  .catch(() => 0);
check("B 收到共享视频帧", frames > 0, String(frames));
const q = await pa2
  .locator(".gc-quality")
  .innerText()
  .catch(() => "");
check("共享档位可见", q.includes("1080p30"), q);
check(
  "观看者看到同一档位",
  (
    await pb
      .locator(".gc-quality")
      .innerText()
      .catch(() => "")
  ).includes("1080p30"),
);
check("B 收到共享声轨", (await pb.locator("audio.call-screen-audio").count()) > 0);
const sound = pa2.locator(".call-share-audio");
check("共享者能单独静音共享声", (await sound.count()) === 1);
await tap(sound);
check("共享声已静音", (await sound.getAttribute("class"))?.includes("off") === true);
await tap(sound);
check("共享声可恢复", !(await sound.getAttribute("class"))?.includes("off"));
await tap(pb.locator(".call-share:not(.force)"));
await pb.waitForTimeout(350);
check(
  "第二人共享被拒并提示",
  (
    await pb
      .locator("#toast")
      .innerText()
      .catch(() => "")
  ).includes("有人正在共享"),
);
await tap(pa2.locator(".call-share:not(.force)"));
await pb
  .locator(".gc-screen")
  .waitFor({ state: "detached", timeout: 4000 })
  .catch(() => {});
check("A 停止后 B 回墙", (await pb.locator(".gc-screen").count()) === 0);
check("停止后共享声轨消失", (await pb.locator("audio.call-screen-audio").count()) === 0);
await tap(pb.locator(".call-share:not(.force)"));
await pa2
  .locator(".gc-screen")
  .waitFor({ state: "visible", timeout: 4000 })
  .catch(() => {});
check("B 也能共享给 A", await pa2.locator(".gc-screen").isVisible());
await tap(pa2.locator(".call-share.force"));
await pb
  .locator(".gc-screen")
  .waitFor({ state: "detached", timeout: 4000 })
  .catch(() => {});
check("主持人强制停止后 B 回墙", (await pb.locator(".gc-screen").count()) === 0);
check(
  "共享者看到主持人停止提示",
  (
    await pb
      .locator("#toast")
      .innerText()
      .catch(() => "")
  ).includes("主持人停止了共享"),
  await pb
    .locator("#toast")
    .innerText()
    .catch(() => ""),
);

// 主持人全员静音。
if (await pa2.locator(".call-muteall").count()) {
  await pa2.locator(".call-muteall").click();
  await pb.waitForTimeout(800);
  check(
    "B 收到全员静音并进入静音态",
    await pb
      .locator(".call-mic")
      .evaluate((el) => el.classList.contains("off"))
      .catch(() => false),
  );
} else {
  check("A 有全员静音按钮", false);
}

const aState = await json(A, ca, "/api/peer/call/state");
check("主持人会议进行中", Boolean(aState.call?.callId));
await tap(pa2.locator(".call-hang"));
await pb.waitForTimeout(1200);
check("主持人挂断后会议继续", await pb.locator(".group-call").isVisible());
check(
  "B 看到主持人已离开",
  (
    await pb
      .locator(".call-status")
      .innerText()
      .catch(() => "")
  ).includes("主持人已离开"),
);
// 新页面打开时停在「我」页，先回到群聊，卡片才会出现在消息流里。
await tap(pa2.getByText(groupName, { exact: true }).first());
await pa2.waitForTimeout(400);
const back = pa2.getByText("进入会议", { exact: true }).first();
if (await back.count()) await back.click();
await pa2.waitForTimeout(1500);
check("主持人从卡片重进恢复操作", await pa2.locator(".call-muteall").isVisible());
if (aState.call?.callId)
  await fetch(`${base(A)}/api/peer/call/group-end`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: ca.header },
    body: JSON.stringify({ callId: aState.call.callId }),
  });
await pb.waitForTimeout(1200);
check("主持人结束会议后 B 面板关闭", (await pb.locator(".group-call").count()) === 0);
check("没有页面错误", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(bad ? `\n${bad} 项失败` : "\n全部通过");
process.exit(bad ? 1 : 0);
