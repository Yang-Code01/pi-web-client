/**
 * #978：直连被阻断后，1:1 通话约 8 秒切到发起者 SFU 中转。
 *
 * 跑法：
 *   node probes/peer-call-relay.mjs <A bridge> <B bridge> [B 口令]
 * A 口令固定 test；B 可传口令。两份实例必须共用组播 announce。
 */
import { loadPlaywright } from "../tools/playwright.mjs";

const A = Number(process.argv[2] ?? 0);
const B = Number(process.argv[3] ?? 0);
const BPASS = process.argv[4] ?? "test";
if (!A || !B) {
  console.log("用法：node probes/peer-call-relay.mjs <A bridge> <B bridge> [B 口令]");
  process.exit(2);
}
const base = (p) => `http://127.0.0.1:${p}`;
let bad = 0;
const check = (name, ok, extra = "") => {
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? `  — ${extra}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function login(port, passphrase) {
  const res = await fetch(`${base(port)}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase }),
  });
  const raw = res.headers.get("set-cookie") ?? "";
  const [pair] = raw.split(";");
  const [name, ...rest] = pair.split("=");
  return { name, value: rest.join("="), header: pair };
}
async function idOf(port) {
  const res = await fetch(`${base(port)}/api/peer`);
  const st = (await res.json()).status ?? {};
  return { id: st.nodeId ?? "", nick: st.nickname ?? "" };
}
async function text(port, cookie, peer, body) {
  await fetch(`${base(port)}/api/peer/send`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ peer, text: body }),
  });
}

const ca = await login(A, "test");
const cb = await login(B, BPASS);
await sleep(1500);
const a = await idOf(A);
const b = await idOf(B);
const aid = a.id;
const bid = b.id;
const bnick = b.nick;
check("两边 peer 都起来了", Boolean(aid && bid), `${aid.slice(0, 8)} / ${bid.slice(0, 8)}`);
await text(A, ca.header, bid, "中转探针 A→B");
await text(B, cb.header, aid, "中转探针 B→A");

const { chromium } = await loadPlaywright();
const browser = await chromium.launch({
  channel: "msedge",
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
});
const errors = [];
const blockDirect = () => {
  const Orig = window.RTCPeerConnection;
  let count = 0;
  window.RTCPeerConnection = class extends Orig {
    constructor(...args) {
      super(...args);
      if (++count === 1) {
        console.log("[block] blocked pc");
        // 第 1 个连接就是直连那一条：远端候选一律丢掉，让它永远连不上。
        this.addIceCandidate = () => {
          console.log("[block] dropped remote candidate");
          return Promise.resolve();
        };
        const setLocal = this.setLocalDescription.bind(this);
        this.setLocalDescription = (desc) => {
          if (desc && "sdp" in desc) desc = { ...desc, sdp: desc.sdp.replace(/^a=candidate:.*$/gm, "") };
          return setLocal(desc);
        };
        this.setRemoteDescription = () => Promise.reject(new Error("blocked direct"));
      }
    }
  };
};
const mk = async (port, cookie, block) => {
  const ctx = await browser.newContext({ locale: "zh-CN", viewport: { width: 1280, height: 820 } });
  await ctx.addCookies([{ name: cookie.name, value: cookie.value, url: base(port) }]);
  if (block) await ctx.addInitScript(blockDirect);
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
      value: async () => canvas.captureStream(10),
    });
  });
  page.on("pageerror", (e) => errors.push(`${port}: ${e}`));
  page.on("console", (m) => {
    if (m.text().startsWith("[call]") || m.text().startsWith("[block]")) console.log(port, m.text());
  });
  return page;
};
const pa = await mk(A, ca, true);
const pb = await mk(B, cb, true);
pa.setDefaultTimeout(5000);
pb.setDefaultTimeout(5000);
await pa.goto(`${base(A)}/peer`, { waitUntil: "networkidle" });
await pb.goto(`${base(B)}/`, { waitUntil: "networkidle" });

// A 找 B，发起直拨。
await pa
  .getByText(bnick, { exact: false })
  .first()
  .click()
  .catch(() => {});
await pa.waitForTimeout(400);
const btn = pa.locator('.head .icon-btn[title="语音通话"]');
const btnCount = await btn.count();
if (btnCount !== 1)
  console.log(
    "A diag:",
    await pa.evaluate(() => ({
      head: document.querySelector(".head")?.innerText,
      titles: [...document.querySelectorAll(".head .icon-btn")].map((b) => b.getAttribute("title")),
      side: document.querySelector(".side, .list, .threads")?.innerText?.slice(0, 300),
    })),
  );
check("A 有电话按钮", btnCount === 1);
if (btnCount !== 1) {
  await browser.close();
  process.exit(bad ? 1 : 0);
}
await btn.click();
const ring = pb.locator(".peer-call-ring");
await ring.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
check("B 主页面响铃", await ring.isVisible());
if (await ring.isVisible()) await pb.locator(".pcr-btn.yes").click();
const frame = pb.frameLocator(".peer-frame");
const layerB = frame.locator(".call-layer");
await layerB.waitFor({ state: "visible", timeout: 6000 }).catch(() => {});
const layerA = pa.locator(".call-layer");
await layerA.waitFor({ state: "visible", timeout: 6000 }).catch(() => {});
check("双方进入通话层", (await layerA.isVisible()) && (await layerB.isVisible()));

// 直连被阻断，8 秒后走中转；状态应明确说「已切换到中转」。
await pa.waitForTimeout(14000);
const statusA = await pa
  .locator(".call-status")
  .innerText()
  .catch(() => "");
const statusB = await frame
  .locator(".call-status")
  .innerText()
  .catch(() => "");
console.log("status A:", statusA, "| B:", statusB);
check("A 显示已切换到中转", statusA.includes("已切换到中转"), statusA);
check("B 显示已切换到中转", statusB.includes("已切换到中转"), statusB);
const clockA = await pa
  .locator(".call-clock")
  .innerText()
  .catch(() => "00:00");
const clockB = await frame
  .locator(".call-clock")
  .innerText()
  .catch(() => "00:00");
check("中转后计时在走", clockA !== "00:00" && clockB !== "00:00", `${clockA} / ${clockB}`);

// #980：中转后的共享走群 SFU 同一套路径，也要能出舞台并收到视频帧。
await pa.locator(".call-share").click();
await pa
  .locator(".call-screen")
  .waitFor({ state: "visible", timeout: 5000 })
  .catch(() => {});
await frame
  .locator(".call-screen")
  .waitFor({ state: "visible", timeout: 5000 })
  .catch(() => {});
check("中转后 A 出现共享舞台", await pa.locator(".call-screen").isVisible());
check("中转后 B 看到共享舞台", await frame.locator(".call-screen").isVisible());
await pb.waitForTimeout(1800);
const relayFrames = await frame
  .locator(".call-screen video")
  .evaluate((v) => v.videoWidth)
  .catch(() => 0);
check("中转后 B 收到共享视频帧", relayFrames > 0, String(relayFrames));
const relayQuality = await frame
  .locator(".gc-quality")
  .innerText()
  .catch(() => "");
check("中转共享显示画质档位", relayQuality.includes("1080p30"), relayQuality);
await pa.locator(".call-share").click();
await sleep(1000);
check("中转共享停止后 B 回语音界面", (await frame.locator(".call-screen").count()) === 0);

// 挂断后两边结束，历史仍是一条 call 卡片。
if (await pa.locator(".call-hang").count()) await pa.locator(".call-hang").click();
await sleep(900);
check("A 通话层消失", (await pa.locator(".call-layer").count()) === 0);
check("B 通话层消失", (await frame.locator(".call-layer").count()) === 0);
await pa.waitForTimeout(800);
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
console.log("cards:", cardA, "|", cardB);
check("A 历史只有一条语音通话", (await pa.locator(".call-card").count()) === 1, cardA);
check("B 历史只有一条语音通话", (await frame.locator(".call-card").count()) === 1, cardB);
check("页面没有脚本错误", errors.length === 0, errors.join(" / "));

await browser.close();
console.log(bad ? `\n${bad} 项失败` : "\n全部通过");
process.exit(bad ? 1 : 0);
