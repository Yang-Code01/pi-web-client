/**
 * 抓手贴角守卫（D502）：**入场动画演完之后，抓手必须还在面板右下角**。
 *
 * 为什么要有这条：`attachWindowGeom` 用「18 帧」去追 `.sheet` 的入场动画
 * （`mac-window-in`：`translate: 0 -26px` + `scale: .94`）。**帧数不是时间**：60Hz 上 18 帧
 * = 300ms，弹簧早已跑完，看着是贴角的；170Hz 上 18 帧只有 106ms，动画才演到 23%，
 * 抓手就冻在「窗还小一圈、还偏上」的位置 —— 之后没有任何东西再摆它（动画是纯 transform，
 * ResizeObserver 看不到位移，`animationend` 当时也没人接）。用户 2026-12-02 在 170Hz 的
 * Windows 上量到偏 (16, 27) 布局 px，Mac（60Hz）上同一条路径看不出问题。
 *
 * 怎么让它一定红（而且不靠帧率）：给入场动画加一段 `animation-delay`。延迟期间面板停在
 * 「from」态（小一圈、偏上），**尺寸不变** —— 那十几帧摆位就都落在这段静止里，怎么算都不会
 * 出偏差；延迟结束后动画真的演完，旧代码没有任何东西再摆一次，抓手就冻结在小一圈时候的位置。
 * 60Hz 机器上这条也照样红（这正是它比「拉长动画时长」强的地方：帧率快慢都不影响结论）。
 *
 * Run: npm run build:web && npm run build:bridge && node probes/win-grip-settle.mjs
 * （起自己的一份 bridge（临时 agent 目录），不碰 7864，也不花模型调用。）
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const { chromium } = await loadPlaywright();

const BRIDGE = path.join(REPO, "bridge", "dist", "index.js");
const DIST = path.join(REPO, "web", "dist");
if (!fs.existsSync(BRIDGE) || !fs.existsSync(DIST)) {
  console.error("先 npm run build:bridge && npm run build:web");
  process.exit(2);
}
const PORT = Number(process.env.PI_WEB_PORT ?? 7955);
const BASE = `http://127.0.0.1:${PORT}`;
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), "pi-grip-state-"));
const AGENT = fs.mkdtempSync(path.join(os.tmpdir(), "pi-grip-agent-"));
const OUT = path.join(REPO, ".scratch", "win-grip", "shots");
fs.mkdirSync(OUT, { recursive: true });

/**
 * 入场动画前面垫多久。**必须按时间够长，不能按帧数**：旧代码只摆 18 帧，慢机器上 18 帧
 * 能有 3.6s（headless 里玻璃面板一帧 150–190ms），60Hz 上只有 300ms。要让「18 帧摆位」
 * 在任何机器上都落在延迟这段静止里，就按最慢的 5fps 算：18 × 200ms × 1.6 ≈ 6s。
 */
const DELAY_MS = 6000;

const check = (name, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};
let failures = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await fn()) return true;
    await sleep(100);
  }
  throw new Error(`超时：${what}`);
};

const child = spawn(process.execPath, [BRIDGE], {
  cwd: REPO,
  stdio: "ignore",
  // 本机可能正跑着 7864 的桥：`PI_HOST_*` 会让这个子进程去接那台壳，握手失败后直接退出。
  env: Object.fromEntries(
    Object.entries({
      ...process.env,
      PI_WEB_PORT: String(PORT),
      PI_WEB_STATE: STATE,
      PI_AGENT_DIR: AGENT,
      PI_WEB_ROOT: DIST,
      PI_WEB_NO_EXT: "1",
    }).filter(
      ([k]) =>
        !/^PI_(HOST|SESSION|WEB_LOOPBACK|WEB_SETTINGS_FILE|WEB_ALLOW_FILE|WEB_WORKFLOW_FILE|BUILD_ID|PEER_PORT)/.test(
          k,
        ),
    ),
  ),
});
const stop = () => {
  try {
    child.kill();
  } catch {
    /* already gone */
  }
};
process.on("exit", stop);

/** 抓手 vs 面板：右/下边之差（CSS px，就是用户看见的偏移）。 */
const MEASURE = () => {
  const back = document.querySelector(".notes-back");
  const sheet = document.querySelector(".notes-sheet");
  const grip = back?.querySelector(".win-grip");
  if (!back || !sheet || !grip) return null;
  const sr = sheet.getBoundingClientRect();
  const gr = grip.getBoundingClientRect();
  const anim = (sheet.getAnimations() ?? []).find((a) => a.animationName === "mac-window-in");
  const timing = anim?.effect?.getTiming();
  return {
    sheet: { r: +sr.right.toFixed(1), b: +sr.bottom.toFixed(1) },
    grip: { r: +gr.right.toFixed(1), b: +gr.bottom.toFixed(1) },
    delta: { right: +(gr.right - sr.right).toFixed(2), bottom: +(gr.bottom - sr.bottom).toFixed(2) },
    size: grip.offsetWidth,
    timing: timing ? { delay: timing.delay, duration: timing.duration, state: anim.playState } : null,
  };
};

const near = (v) => Math.abs(v) <= 1;

/** 打开记录面板；`delayMs > 0` 时给入场动画垫一段延迟（面板先停在「from」态）。 */
async function openNotes(page, scale, delayMs) {
  await page.evaluate((s) => {
    const p = JSON.parse(localStorage.getItem("pi.prefs") ?? "{}");
    p.theme = "mac-dark";
    p.scale = s;
    localStorage.setItem("pi.prefs", JSON.stringify(p));
  }, scale);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-act="notes"]', { timeout: 20000 });
  await page.addStyleTag({ content: ".update-bar { display: none !important; }" });
  if (delayMs) {
    // 等价于「动画演得比那 18 帧慢」：延迟期间面板静止在 from 态，摆位那几帧全浪费在里面。
    await page.addStyleTag({ content: `.sheet { animation-delay: ${delayMs}ms !important; }` });
  }
  // 页内取证：抓手最后一次被摆的时刻 vs 入场动画真正开演的时刻。
  // 旧代码在动画开演前就摆完 18 帧（lastWrite < animStart）——这是这条用例「测得准」的前提；
  // 修好之后摆位要么跟着动画一路走、要么在 animationend 摆一次，lastWrite 会落在动画末尾。
  await page.evaluate(() => {
    window.__probe = { writes: 0, lastWrite: 0, animStart: 0 };
    const loop = () => {
      const g = document.querySelector(".notes-back .win-grip");
      if (g) {
        const key = `${g.style.left}|${g.style.top}`;
        if (g.dataset.gk !== key) {
          g.dataset.gk = key;
          window.__probe.writes++;
          window.__probe.lastWrite = performance.now();
        }
      }
      for (const a of document.querySelector(".notes-sheet")?.getAnimations() ?? []) {
        if (!window.__probe.animStart && a.startTime != null) window.__probe.animStart = a.startTime;
      }
      window.__probe.raf = requestAnimationFrame(loop);
    };
    window.__probe.raf = requestAnimationFrame(loop);
  });
  await page.click('[data-act="notes"]');
  await page.waitForSelector(".notes-sheet", { timeout: 5000 });
  const timing = await page.evaluate(() => {
    const a = document
      .querySelector(".notes-sheet")
      ?.getAnimations()
      .find((x) => x.animationName === "mac-window-in");
    const t = a?.effect?.getTiming();
    return t ? { delay: t.delay, duration: t.duration } : null;
  });
  // 等入场动画真的演完（含延迟那段），再静置几帧：修好之后是 animationend 那一刻摆正。
  await until(
    () =>
      page.evaluate(() =>
        (document.querySelector(".notes-sheet")?.getAnimations() ?? []).every((a) => a.playState !== "running"),
      ),
    20000,
    "入场动画结束",
  );
  await sleep(400);
  const probe = await page.evaluate(() => {
    cancelAnimationFrame(window.__probe.raf);
    return {
      writes: window.__probe.writes,
      lastWrite: +window.__probe.lastWrite.toFixed(0),
      animStart: +window.__probe.animStart.toFixed(0),
    };
  });
  return { timing, probe };
}

async function closeNotes(page) {
  await page.keyboard.press("Escape");
  await until(() => page.evaluate(() => !document.querySelector(".notes-sheet")), 5000, "关面板");
}

let browser;
try {
  await until(() => fs.existsSync(path.join(STATE, "passphrase.txt")), 20000, "passphrase");
  await until(
    async () => {
      try {
        return (await fetch(`${BASE}/healthz`)).ok;
      } catch {
        return false;
      }
    },
    20000,
    "healthz",
  );
  const passphrase = fs.readFileSync(path.join(STATE, "passphrase.txt"), "utf8").trim();

  browser = await chromium.launch();
  for (const scale of [1, 1.25]) {
    // 每个倍率一张新页面：`--ui-scale` 在启动时吃掉了 prefs，重开更干净。
    const ctx = await browser.newContext({ viewport: { width: 1638, height: 1031 }, locale: "zh-CN" });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(BASE, { waitUntil: "domcontentloaded" });
    if (await page.locator('input[type="password"]').count()) {
      await page.fill('input[type="password"]', passphrase);
      await page.click('button:has-text("进入")');
    }
    await page.waitForSelector('[data-act="notes"]', { timeout: 20000 });

    // ---- 1. 入场动画比摆位的 18 帧长：演完之后抓手必须还在角上
    const delayed = await openNotes(page, scale, DELAY_MS);
    const timing = delayed.timing;
    const s1 = await page.evaluate(MEASURE);
    const p1 = delayed.probe;
    // 只在出问题时把取证打出来：旧代码这里是「摆位收工于动画开演前」，一眼就能看出这条用例真的测到了 bug。
    // 注意 `startTime` 是动画时间轴上的 0（延迟之前），真正开演还要再加 delay。
    const activeStart = p1.animStart + (timing?.delay ?? 0);
    const stoppedEarly = p1.animStart > 0 && p1.lastWrite < activeStart - 5;
    console.log(
      `     · 摆位 ${p1.writes} 次，最后一次在 ${p1.lastWrite}ms，动画 ${p1.animStart > 0 ? `在 ${activeStart.toFixed(0)}ms 开演` : "没开演"}（${stoppedEarly ? "收工于开演前＝旧代码的形态" : "一直摆到动画末尾"}）`,
    );
    check(
      `字号 ${scale}：入场动画延迟 ${DELAY_MS}ms（摆位早就收工）后抓手贴角`,
      !!s1 && near(s1.delta.right) && near(s1.delta.bottom),
      s1
        ? `delta=${JSON.stringify(s1.delta)} 抓手=右${s1.grip.r}/下${s1.grip.b} 面板=右${s1.sheet.r}/下${s1.sheet.b}`
        : "量不到 .notes-back / .notes-sheet / .win-grip",
    );
    // 延迟没生效就说明这条根本没测到东西，别让它悄悄绿着。
    check(
      `字号 ${scale}：延迟确实加上了（≥${DELAY_MS * 0.9}ms）`,
      !!timing && timing.delay >= DELAY_MS * 0.9,
      timing ? `delay=${timing.delay} duration=${timing.duration}` : "量不到入场动画",
    );
    await page.screenshot({ path: path.join(OUT, `grip-delayed-${scale}.png`) });

    // ---- 2. 默认时长（460ms、无延迟）：不能为了修上面那条把正常路径弄坏
    await closeNotes(page);
    const plain = (await openNotes(page, scale, 0)).timing;
    const s2 = await page.evaluate(MEASURE);
    check(
      `字号 ${scale}：默认入场结束后抓手贴角`,
      !!s2 && near(s2.delta.right) && near(s2.delta.bottom),
      s2
        ? `delta=${JSON.stringify(s2.delta)} 抓手=右${s2.grip.r}/下${s2.grip.b} 面板=右${s2.sheet.r}/下${s2.sheet.b}`
        : "量不到抓手",
    );
    check(
      `字号 ${scale}：默认入场没被延迟污染`,
      !!plain && plain.delay === 0,
      plain ? `delay=${plain.delay}` : "量不到入场动画",
    );
    check(
      `字号 ${scale}：抓手还是 18px 见方`,
      !!s2 && Math.abs(s2.size - 18) <= 0.6,
      s2 ? `${s2.size}px` : "量不到抓手",
    );
    check(`字号 ${scale}：页面没报错`, errors.length === 0, errors.join(" | "));
    await ctx.close();
  }
} catch (e) {
  failures++;
  console.error("FAILED:", e.stack ?? e.message);
} finally {
  try {
    await browser?.close();
  } catch {
    /* 已经关了 */
  }
  stop();
}

console.log(failures ? `\n${failures} 项没过` : "\n全部通过");
process.exitCode = failures ? 1 : 0;
