/**
 * #972：1:1 语音通话闭环（从 A 的标题栏电话按钮到双方音频、历史卡片）。
 *
 * 跑法（两份隔离实例共用组播，口令 test）：
 *   node probes/peer-call-1to1.mjs 17931 17934
 * A 主页面 /peer，B 主页面（面板关着，验主页面响铃）。没有麦克风时用 Chromium 的假设备。
 */
import { loadPlaywright } from "../tools/playwright.mjs";

const A = Number(process.argv[2] ?? 0);
const B = Number(process.argv[3] ?? 0);
if (!A || !B) {
  console.log("用法：node probes/peer-call-1to1.mjs <A bridge> <B bridge>");
  process.exit(2);
}
const base = (p) => `http://127.0.0.1:${p}`;
let bad = 0;
const check = (name, ok, extra = "") => {
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? `  — ${extra}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function login(port) {
  const res = await fetch(`${base(port)}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: "test" }),
  });
  const raw = res.headers.get("set-cookie") ?? "";
  const [pair] = raw.split(";");
  const [name, ...rest] = pair.split("=");
  return { name, value: rest.join("="), header: pair };
}
async function idOf(port) {
  const res = await fetch(`${base(port)}/api/peer`);
  const data = await res.json();
  return data.status?.nodeId ?? "";
}
async function send(port, cookie, peer, text) {
  await fetch(`${base(port)}/api/peer/send`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ peer, text }),
  });
}

const ca = await login(A);
const cb = await login(B);
const aid = await idOf(A);
const bid = await idOf(B);
check("两边 peer 都起来了", Boolean(aid && bid), `${aid.slice(0, 8)} / ${bid.slice(0, 8)}`);
await send(A, ca.header, bid, "通话探针 A→B");
await send(B, cb.header, aid, "通话探针 B→A");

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
    if (m.text().startsWith("[call]")) console.log(port, m.text());
    if (m.type() === "error" && !m.text().includes("404")) errors.push(`${port} console: ${m.text()}`);
  });
  return page;
};

const pa = await mk(A, ca);
const pb = await mk(B, cb);
await pa.goto(`${base(A)}/peer`, { waitUntil: "networkidle" });
await pb.goto(`${base(B)}/`, { waitUntil: "networkidle" });

// A 打开与 B 的会话，点电话。
await pa
  .getByText("Bob", { exact: false })
  .first()
  .click()
  .catch(() => {});
await pa.waitForTimeout(400);
const callBtn = pa.locator('.head .icon-btn[title="语音通话"]');
check("A 标题栏有电话按钮", (await callBtn.count()) === 1);
if (await callBtn.count()) await callBtn.click({ timeout: 5000 }).catch(() => {});

// B 主页面响铃；接听后自动打开面板。
const ring = pb.locator(".peer-call-ring");
await ring.waitFor({ state: "visible", timeout: 4000 }).catch(() => {});
check(
  "B 主页面出现来电横幅",
  await ring.isVisible(),
  await pb
    .locator("body")
    .innerText()
    .catch(() => ""),
);
const yes = pb.locator(".pcr-btn.yes");
if (await yes.count()) await yes.click({ timeout: 5000 }).catch(() => {});
const frame = pb.frameLocator(".peer-frame");
const layerB = frame.locator(".call-layer");
await layerB.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
check("B 接听后面板打开并进入通话层", await layerB.isVisible());

const layerA = pa.locator(".call-layer");
await layerA.waitFor({ state: "visible", timeout: 3000 }).catch(() => {});
check("A 进入通话层", await layerA.isVisible());

// 音频连接上之后计时开始走。
await pa.waitForTimeout(3500);
console.log(
  "A layer:",
  await pa.locator(".call-layer").count(),
  (
    await pa
      .locator(".call-layer")
      .innerText()
      .catch(() => "")
  )
    .split("\n")
    .join(" | "),
);
console.log(
  "A toasts:",
  (
    await pa
      .locator(".toast")
      .allInnerTexts()
      .catch(() => [])
  ).join(" / "),
);
const clockA = await pa
  .locator(".call-clock")
  .innerText()
  .catch(() => "00:00");
const clockB = await frame
  .locator(".call-clock")
  .innerText()
  .catch(() => "00:00");
console.log(
  "B layer:",
  await frame.locator(".call-layer").count(),
  (
    await frame
      .locator(".call-layer")
      .innerText()
      .catch(() => "")
  )
    .split("\n")
    .join(" | "),
);
check("A 计时在走", clockA !== "00:00", clockA);
check("B 计时在走", clockB !== "00:00", clockB);
check("A 有远端音轨", (await pa.locator("audio.call-audio").count()) > 0);
console.log(
  "A audios:",
  await pa.evaluate(() =>
    [...document.querySelectorAll("audio")].map((a) => ({
      cls: a.className,
      src: Boolean(a.srcObject),
      n: a.srcObject?.getAudioTracks().length ?? 0,
    })),
  ),
);
check("B 有远端音轨", (await frame.locator("audio.call-audio").count()) > 0);

// 静音只改本地音轨，按钮进 off 态。
if (await pa.locator(".call-mic").count()) await pa.locator(".call-mic").click();
check("A 有静音按钮", (await pa.locator(".call-mic").count()) > 0);
if (await pa.locator(".call-mic").count())
  check("A 静音按钮进入 off", await pa.locator(".call-mic").evaluate((el) => el.classList.contains("off")));
if (await pa.locator(".call-mic").count()) await pa.locator(".call-mic").click();
if (await pa.locator(".call-mic").count())
  check("A 再点静音回到 on", !(await pa.locator(".call-mic").evaluate((el) => el.classList.contains("off"))));

// #980：1:1 共享屏幕；共享与停止都不重新协商，语音不断。
const shareBtnA = pa.locator(".call-layer .call-share");
const canShare = (await shareBtnA.count()) === 1;
check("A 有共享按钮", canShare);
if (canShare) {
  await shareBtnA.click();
  const stageB = frame.locator(".call-screen");
  await stageB.waitFor({ state: "visible", timeout: 3000 }).catch(() => {});
  check("B 看到 1:1 共享舞台", await stageB.isVisible());
  await pa.waitForTimeout(800);
  const vB = await frame
    .locator(".call-screen video")
    .evaluate((v) => ({ w: v.videoWidth, h: v.videoHeight }))
    .catch(() => ({ w: 0, h: 0 }));
  check("B 收到共享视频帧", vB.w > 1 && vB.h > 1, JSON.stringify(vB));
  check("共享期间 B 仍有远端音轨", (await frame.locator("audio.call-audio").count()) > 0);
  check("B 收到共享声轨", (await frame.locator("audio.call-screen-audio").count()) > 0);
  const soundBtn = pa.locator(".call-layer .call-share-audio");
  check("共享者能单独静音共享声", (await soundBtn.count()) === 1);
  if (await soundBtn.count()) {
    await soundBtn.click();
    check("共享声已静音", (await soundBtn.getAttribute("class")).includes("off"));
    await soundBtn.click();
    check("共享声可恢复", !(await soundBtn.getAttribute("class")).includes("off"));
  }
  // 字号 150% 与三套主题下舞台仍在视口内、按钮可见。
  for (const theme of ["mac-light", "mac-dark", "mac-midnight"]) {
    await frame.locator("html").evaluate((el, t) => (el.dataset.theme = t), theme);
    await pa.waitForTimeout(120);
    const box = await frame.locator(".call-surface").boundingBox();
    check(
      `主题 ${theme} 下舞台不越界`,
      Boolean(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 1280),
      JSON.stringify(box),
    );
  }
  const uiScale = await frame.locator("html").evaluate((el) => el.style.getPropertyValue("--ui-scale") || "1.25");
  await frame.locator("html").evaluate((el) => el.style.setProperty("--ui-scale", "1.5"));
  await pa.waitForTimeout(150);
  const zoomBox = await frame.locator(".call-surface").boundingBox();
  check(
    "150% 字号下舞台不越界",
    Boolean(zoomBox && zoomBox.x >= 0 && zoomBox.x + zoomBox.width <= 1280),
    JSON.stringify(zoomBox),
  );
  await frame.locator("html").evaluate((el, v) => el.style.setProperty("--ui-scale", v), uiScale);
  await pa.locator(".call-layer .call-share").click();
  await stageB.waitFor({ state: "hidden", timeout: 2200 }).catch(() => {});
  check("停止共享后 B 2 秒内回头像界面", !(await stageB.isVisible()));
  check("停止共享后 B 仍在通话", await frame.locator(".call-layer").isVisible());
  check("停止共享后共享声轨消失", (await frame.locator("audio.call-screen-audio").count()) === 0);
}

// #974：关掉面板，通话继续，主页面出现浮条；浮条可静音、展开。
const closePanelB = pb.locator(".peer-head-acts button").filter({ hasText: "关闭" });
if (await closePanelB.count()) await closePanelB.first().click();
const barB = pb.locator(".peer-call-bar");
await barB.waitFor({ state: "visible", timeout: 3000 }).catch(() => {});
check("关面板后主页面出现通话浮条", await barB.isVisible());
check("浮条里有对方名字", (await barB.innerText().catch(() => "")).includes("Alice"));
check("浮条出现后子页音轨还在", (await frame.locator("audio.call-audio").count()) > 0);
const barClock1 = await pb
  .locator(".peer-call-bar-clock")
  .innerText()
  .catch(() => "00:00");
await pb.waitForTimeout(2200);
const barClock2 = await pb
  .locator(".peer-call-bar-clock")
  .innerText()
  .catch(() => "00:00");
check("浮条计时在走", barClock2 !== barClock1, barClock1 + " → " + barClock2);
const barMute = pb.locator(".peer-call-bar-mute");
if (await barMute.count()) await barMute.click();
check(
  "浮条静音变成开麦",
  (
    await pb
      .locator(".peer-call-bar-mute")
      .innerText()
      .catch(() => "")
  ).includes("开麦"),
);
if (await barMute.count()) await barMute.click();
const barOpen = pb.locator(".peer-call-bar-open");
if (await barOpen.count()) await barOpen.click();
await pb.waitForTimeout(400);
check("点展开回到通话层", await frame.locator(".call-layer").isVisible());
check("展开后浮条隐藏", !(await barB.isVisible()));

// A 挂断，两边结束并落历史卡片。
if (await pa.locator(".call-hang").count()) await pa.locator(".call-hang").click();
else console.log("no hang button");
await sleep(800);
check("A 通话层消失", (await pa.locator(".call-layer").count()) === 0);
check("B 通话层消失", (await frame.locator(".call-layer").count()) === 0);
await pa.waitForTimeout(1200);
const cardA = await pa
  .locator(".call-card")
  .last()
  .innerText()
  .catch(() => "");
const cardB = await frame
  .locator(".call-card")
  .last()
  .innerText()
  .catch(() => "");
console.log(
  "B cards:",
  await frame.locator(".call-card").count(),
  "entries:",
  (await frame.locator(".msg").count()).toString(),
);
check("A 历史出现通话卡", cardA.includes("语音通话"), cardA);
check("B 历史出现通话卡", cardB.includes("语音通话"), cardB);
// 拒接：A 再打一次，B 点拒绝；A 看到未接听，B 落一张「已拒绝」卡。
const cardsBefore = await frame.locator(".call-card").count();
// 先把 B 的面板关掉，来电才会回到主页面横幅；A 保持已打开的话题。
const closeB = pb.locator(".peer-head-acts button").filter({ hasText: "关闭" });
if (await closeB.count()) await closeB.first().click();
await pa.waitForTimeout(300);
check("A 挂断后电话按钮还在", (await callBtn.count()) === 1);
// #973：同一对节点 10 秒内不能重拨，探针等过限流窗口。
await sleep(11_000);
if (await callBtn.count()) await callBtn.click({ timeout: 5000 }).catch(() => {});
await ring.waitFor({ state: "visible", timeout: 4000 }).catch(() => {});
check("B 第二次来电横幅", await ring.isVisible());
await pb
  .locator(".pcr-btn.no")
  .click({ timeout: 5000 })
  .catch(() => {});
await pa.waitForTimeout(900);
const toastText = (
  await pa
    .locator(".toast")
    .allInnerTexts()
    .catch(() => [])
).join(" / ");
check("A 看到对方未接听", /未接听|已拒绝/.test(toastText), toastText);
await pa.waitForTimeout(600);
const bPage = await mk(B, cb);
await bPage.goto(`${base(B)}/peer`, { waitUntil: "networkidle" });
await bPage.waitForTimeout(700);
const cardsAfter = await bPage.locator(".call-card").count();
check("B 拒接后新增一张通话卡", cardsAfter === cardsBefore + 1, `${cardsBefore} → ${cardsAfter}`);
await bPage.close();
await pa.waitForTimeout(800);
check("页面没有未捕获异常", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(bad ? `\n${bad} 项不合格` : "\n全过");
process.exit(bad ? 1 : 0);
