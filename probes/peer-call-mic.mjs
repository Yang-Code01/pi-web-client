/**
 * 1:1 语音通话的「对方到底听不听得见」探针（D578）。
 *
 * 与 `peer-call-1to1.mjs` 的差别：那个只断言 `audio.call-audio` 元素存在，所以麦克风静音、
 * 中转没转发、接收端元素挂在一条 ended 轨上……它全都看不出来。这里量的是**真实音频能量**：
 * 页面里合成一路 440Hz 当麦克风，接收端把远端轨道接进 AnalyserNode 算 RMS。
 *
 * 跑法（两份测试实例，口令 test）：
 *   node probes/peer-call-mic.mjs 17864 17870
 *
 * 两个 peer 必须能互相看见。测试实例各自的组播端口不同，发现不了对方时先给两边写 manual：
 *   node .pi/skills/pi-web-client-test-dev/bin/env.mjs start --dir <仓库> --name ca --manual 127.0.0.1:17871 --no-open
 *   node .pi/skills/pi-web-client-test-dev/bin/env.mjs start --dir <仓库> --name cb --manual 127.0.0.1:17865 --no-open
 */
import { loadPlaywright } from "../tools/playwright.mjs";

const A = Number(process.argv[2] ?? 0);
const B = Number(process.argv[3] ?? 0);
if (!A || !B) {
  console.log("用法：node probes/peer-call-mic.mjs <A bridge> <B bridge>");
  process.exit(2);
}
const base = (p) => `http://127.0.0.1:${p}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
  return { name, value: rest.join("="), header: pair };
}
const cord = (port, cookie, path, body) =>
  fetch(`${base(port)}/api/peer/call/${path}`, {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json", cookie },
    body: body ? JSON.stringify(body) : undefined,
  }).then(async (res) => ({ status: res.status, json: await res.json().catch(() => null) }));

const ca = await login(A);
const cb = await login(B);
const peerA = await (await fetch(`${base(A)}/api/peer`, { headers: { cookie: ca.header } })).json();
const peerB = await (await fetch(`${base(B)}/api/peer`, { headers: { cookie: cb.header } })).json();
const aid = peerA.status?.nodeId ?? "";
const bid = peerB.status?.nodeId ?? "";
check("两边 peer 都起来了", Boolean(aid && bid), `${aid.slice(0, 8)} / ${bid.slice(0, 8)}`);
check(
  "两个 peer 互相看得见",
  (peerA.status?.online ?? []).some((p) => p.nodeId === bid) &&
    (peerB.status?.online ?? []).some((p) => p.nodeId === aid),
  "看不见时按文件头的 --manual 起实例",
);
if (bad) {
  console.log("\n先让两个 peer 互相发现再跑。");
  process.exit(2);
}
// 清掉上一次留下的通话
for (const [port, cookie] of [
  [A, ca.header],
  [B, cb.header],
]) {
  const st = await cord(port, cookie, "state");
  const c = st.json?.call;
  if (c) await cord(port, cookie, "rtc", { callId: c.callId, token: c.token, nodeId: c.nodeId, kind: "bye" });
}

const { chromium } = await loadPlaywright();
/** 虚拟麦克风（440Hz，RMS ≈ 0.14）+ 共享屏幕的假 getDisplayMedia。不依赖 Chromium 的假设备。 */
const INIT = () => {
  const w = window;
  w.__pcs = [];
  const Orig = w.RTCPeerConnection;
  w.RTCPeerConnection = class extends Orig {
    constructor(...args) {
      super(...args);
      w.__pcs.push(this);
    }
  };
  const ctx = new AudioContext();
  const dest = ctx.createMediaStreamDestination();
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.value = 440;
  gain.gain.value = 0.2;
  osc.connect(gain).connect(dest);
  osc.start();
  const origFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    if (url.includes("/api/peer/call/start") && init?.body) console.log("[callstart] " + String(init.body));
    return origFetch(input, init);
  };
  const md = navigator.mediaDevices;
  const real = md.getUserMedia?.bind(md);
  md.getUserMedia = async (c) =>
    c?.audio ? (void ctx.resume(), new MediaStream(dest.stream.getAudioTracks())) : real(c);
  Object.defineProperty(md, "getDisplayMedia", {
    configurable: true,
    value: async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 640;
      canvas.height = 360;
      const g2 = canvas.getContext("2d");
      setInterval(() => {
        g2.fillStyle = "#25465f";
        g2.fillRect(0, 0, 640, 360);
      }, 120);
      return canvas.captureStream(8);
    },
  });
};

const errors = [];
const open = async (port, cookie, path) => {
  const browser = await chromium.launch({ channel: "msedge" });
  const ctx = await browser.newContext({ locale: "zh-CN", viewport: { width: 1280, height: 820 } });
  await ctx.addCookies([{ name: cookie.name, value: cookie.value, url: base(port) }]);
  const page = await ctx.newPage();
  await page.addInitScript(INIT);
  page.on("console", (m) => {
    if (m.text().includes("DEBUG-a4f2") || m.text().includes("[callstart]"))
      console.log("PAGELOG", port, m.text().slice(0, 500));
  });
  page.on("pageerror", (e) => {
    // 通话结束后还会有一两个迟到的信令请求带着旧 token 回来（`bad token`）：既有噪声，
    // 和本探针要管的音频链路无关，别让它把断言染红。
    if (/bad token/.test(e.message)) return;
    errors.push(`${port}: ${e.message} @ ${String(e.stack ?? "").split("\n")[1] ?? ""}`);
  });
  await page.goto(`${base(port)}${path}`, { waitUntil: "domcontentloaded" });
  return { browser, page };
};

/** 远端音轨的能量 + 麦克风那几处界面状态。 */
const REPORT = () =>
  (async () => {
    const rmsOf = async (track, ms) => {
      if (!track || track.readyState !== "live") return 0;
      const ac = new AudioContext();
      await ac.resume();
      const an = ac.createAnalyser();
      an.fftSize = 2048;
      ac.createMediaStreamSource(new MediaStream([track])).connect(an);
      const buf = new Float32Array(an.fftSize);
      let sum = 0;
      let n = 0;
      const t0 = performance.now();
      while (performance.now() - t0 < ms) {
        await new Promise((r) => setTimeout(r, 40));
        an.getFloatTimeDomainData(buf);
        for (const v of buf) {
          sum += v * v;
          n++;
        }
      }
      await ac.close();
      return Math.sqrt(sum / Math.max(1, n));
    };
    const out = {
      status: document.querySelector(".call-status")?.textContent?.trim() ?? "",
      micOff: document.querySelector(".call-mic")?.classList.contains("off") ?? null,
      wave: Number(document.querySelector(".call-mic-wave")?.dataset.level ?? -1),
      hint: (() => {
        const el = document.querySelector(".call-mic-hint");
        return el && !el.hidden ? el.textContent : "";
      })(),
      remote: 0,
      staleAudio: false,
    };
    let best = 0;
    for (const pc of window.__pcs ?? []) {
      if (pc.connectionState === "closed") continue;
      for (const rx of pc.getReceivers()) {
        const track = rx.track;
        if (track?.kind !== "audio") continue;
        const rms = await rmsOf(track, 420);
        if (rms > best) best = rms;
      }
    }
    out.remote = Number(best.toFixed(4));
    // 每个带轨的 audio sender 到底有没有在发（区分「没采集」与「没发出去」）
    out.senders = [];
    for (const pc of window.__pcs ?? []) {
      if (pc.connectionState === "closed") continue;
      for (const sender of pc.getSenders()) {
        if (sender.track?.kind !== "audio") continue;
        const rep = await sender.getStats().catch(() => null);
        let pkts = 0;
        rep?.forEach((r) => {
          if (r.type === "outbound-rtp" && r.kind === "audio") pkts += r.packetsSent ?? 0;
        });
        out.senders.push({
          enabled: sender.track.enabled,
          ready: sender.track.readyState,
          pkts,
          pc: pc.connectionState,
          rms: Number((await rmsOf(sender.track, 320)).toFixed(4)),
        });
      }
    }
    out.toasts = [...document.querySelectorAll(".toast")].map((t) => t.textContent).join(" / ");
    try {
      const probeCtx = new AudioContext();
      out.ctxState = probeCtx.state;
      await probeCtx.close();
    } catch {
      out.ctxState = "err";
    }
    // 直连那个 <audio> 在中转之后会留着一条 ended 轨：不能再被当成「远端音频」。
    const el = document.querySelector("audio.call-audio");
    const track = el?.srcObject?.getAudioTracks?.()[0];
    out.staleAudio = Boolean(track && track.readyState === "ended");
    out.audioPaused = el?.paused ?? null;
    return out;
  })();

const waitFor = async (fn, ms, step = 400) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await fn();
    if (v) return v;
    await sleep(step);
  }
  return null;
};

const a1 = await open(A, ca, "/peer");
const b1 = await open(B, cb, "/peer");
// 给两个文档各一次用户手势：没有手势时内部的 AudioContext 会是 suspended，
// 合成麦克风与电平表都只能读到 0（真实使用里就是「在父页面点接听」那条路）。
await a1.page.mouse.click(640, 10);
await b1.page.mouse.click(640, 10);
await sleep(1200);

// 起呼 / 接听走 API：页面自己 tick 到 `state.call` 就会进通话层。不按钮走一遍是因为
// 「点联系人 → 点电话」还要等 presence 刷新，而本探针要报的是音频链路，不是 UI 反应速度。
const nickB = (peerA.status?.online ?? []).find((p) => p.nodeId === bid)?.nickname ?? "";
const started = await cord(A, ca.header, "start", { peer: bid, title: nickB });
check("A 起呼成功", started.status === 200 && Boolean(started.json?.callId), `HTTP ${started.status}`);
await sleep(900);
const accepted = await cord(B, cb.header, "accept", { callId: started.json?.callId ?? "" });
check("B 接听成功", accepted.status === 200, `HTTP ${accepted.status}`);
await a1.page
  .locator(".call-layer")
  .waitFor({ state: "visible", timeout: 20000 })
  .catch(() => {});
await b1.page
  .locator(".call-layer")
  .waitFor({ state: "visible", timeout: 20000 })
  .catch(() => {});
check("A 进入通话层", (await a1.page.locator(".call-layer").count()) === 1);
check("B 进入通话层", (await b1.page.locator(".call-layer").count()) === 1);
const bHtml = b1.page.locator("html");

// 直连 8 秒没成会切中转；等到两边都有远端声音（最多 30 秒，中转本身还要建连接）。
const heard = await waitFor(
  async () => {
    const ra = await a1.page.evaluate(REPORT);
    const rb = await bHtml.evaluate(REPORT).catch(() => null);
    if (ra.remote > 0.02 && rb && rb.remote > 0.02) return { ra, rb };
    return null;
  },
  30_000,
  1200,
);
const ra = heard?.ra ?? (await a1.page.evaluate(REPORT));
const rb = heard?.rb ?? (await bHtml.evaluate(REPORT).catch(() => ({ remote: 0 })));
console.log(`状态：A「${ra.status}」/ B「${rb.status}」`);
check("A 收到 B 的麦克风", ra.remote > 0.02, `rms=${ra.remote}`);
check("B 收到 A 的麦克风", rb.remote > 0.02, `rms=${rb.remote}`);
check("A 麦克风没有被静默关掉", ra.micOff === false, String(ra.micOff));
check("B 麦克风没有被静默关掉", rb.micOff === false, String(rb.micOff));
check("A 的音浪有电平", ra.wave > 0.1, `level=${ra.wave}`);
check("B 的音浪有电平", rb.wave > 0.1, `level=${rb.wave}`);
check("A 没有「没收到声音」提示", ra.hint === "", ra.hint);
check("B 没有「没收到声音」提示", rb.hint === "", rb.hint);
check("A 没有残留的 ended 音频元素", ra.staleAudio === false);

// 静音：只改本地轨，音浪归零，对方能量跟着掉下去。
await a1.page
  .locator(".call-mic")
  .click({ timeout: 4000 })
  .catch(() => {});
await a1.page.waitForTimeout(1500);
const mutedA = await a1.page.evaluate(REPORT);
const afterMuteB = await bHtml.evaluate(REPORT);
check("A 静音后按钮进 off", mutedA.micOff === true);
check("A 静音后音浪归零", mutedA.wave < 0.05, `level=${mutedA.wave}`);
check("A 静音后 B 听不到", afterMuteB.remote < 0.01, `rms=${afterMuteB.remote}`);
await a1.page
  .locator(".call-mic")
  .click({ timeout: 4000 })
  .catch(() => {});
const backB = await waitFor(
  async () => {
    const r = await bHtml.evaluate(REPORT);
    return r.remote > 0.02 ? r : null;
  },
  8000,
  800,
);
check("A 取消静音后 B 又听得到", Boolean(backB), backB ? `rms=${backB.remote}` : "8 秒内没恢复");

// 共享舞台的全屏按钮：点一下进全屏，再点退出（全屏的是通话层，重画面板不会把它弄掉）。
await a1.page.evaluate(() => document.querySelector(".call-share")?.click());
await a1.page
  .locator(".call-screen")
  .waitFor({ state: "visible", timeout: 8000 })
  .catch(() => {});
check("A 出现共享舞台", (await a1.page.locator(".call-screen").count()) === 1);
check("舞台上有全屏按钮", (await a1.page.locator(".call-screen-fs").count()) === 1);
await a1.page
  .locator(".call-screen-fs")
  .click({ timeout: 4000 })
  .catch(() => {});
await a1.page.waitForTimeout(600);
const fsOn = await a1.page.evaluate(() => Boolean(document.fullscreenElement));
check("点全屏后进入全屏", fsOn);
const fsStage = await a1.page.evaluate(() => document.querySelector(".call-layer")?.classList.contains("fs-stage"));
check("全屏时舞台放大（.fs-stage）", fsStage === true);
await a1.page.evaluate(() => (document.fullscreenElement ? document.exitFullscreen() : null));
await a1.page.waitForTimeout(500);
check("退出全屏", (await a1.page.evaluate(() => Boolean(document.fullscreenElement))) === false);

// 挂断，两边都收掉通话层。
await a1.page
  .locator(".call-hang")
  .click({ timeout: 4000 })
  .catch(() => {});
await sleep(1200);
// 挂断要经过对端 peer → 页面轮询才落到另一头，别拿 1 秒的现场去断言。
await waitFor(async () => (await a1.page.locator(".call-layer").count()) === 0, 12000, 400);
check("A 通话层消失", (await a1.page.locator(".call-layer").count()) === 0);
await waitFor(
  async () => (await bHtml.evaluate(() => Boolean(document.querySelector(".call-layer")))) === false,
  15000,
  400,
);
check("B 通话层消失", (await bHtml.evaluate(() => Boolean(document.querySelector(".call-layer")))) === false);
check("页面没有未捕获异常", errors.length === 0, errors.join(" | "));
// 兜底：万一 A 的挂断没送到，直接用 peer 状态收尾。
const leftover = (await cord(A, ca.header, "state")).json?.call;
if (leftover)
  await cord(A, ca.header, "rtc", {
    callId: leftover.callId,
    token: leftover.token,
    nodeId: leftover.nodeId,
    kind: "bye",
  });
await a1.browser.close();
await b1.browser.close();
console.log(bad ? `\n${bad} 项不合格` : "\n全过");
process.exit(bad ? 1 : 0);
