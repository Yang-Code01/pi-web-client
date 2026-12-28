/**
 * 铁幕黄昏（内网通游戏页第三个页签）端到端：真桥 + 真页面 + 桌面 Chromium 实测。
 *
 * 先起一份测试环境（名字默认 fps1；别的名字用 --name 或 FPS_BRIDGE 指桥）：
 *   node .pi/skills/pi-web-client-test-dev/bin/env.mjs start --dir <worktree> --name fps1 --no-open
 *   npm --prefix web run build     # 先构建，web/dist/fps/iron-dusk.html 随 Vite 进 dist
 *
 * 验的东西：
 *   1. 游戏页三个页签（斗地主 | 中八 3D | 铁幕黄昏）、懒加载、iframe 铺满页签区；
 *   2. 启动到主菜单（本地最佳初始暂无记录、操作说明含一局制）；
 *   3. 开始 → playing → 阵亡先播倒地再弹结算（波次 / 击杀 / 得分 / 爆头 / 连杀 / 生存时间），
 *      新纪录高亮 + localStorage 写入 + 重载后仍显示、低分不覆盖；
 *   4. 再来一局回到 playing、本局清零、武器模型恢复、结算隐藏；
 *   5. 宿主 postMessage 暂停、暂停菜单「继续游戏」、Esc 退出指针锁定自动暂停；
 *   6. 切到别的页签 iframe 隐藏、切回不重载且仍停在暂停；
 *   7. 窄屏（600×800）显示「请使用电脑键鼠」且不启动 WebGL。
 *
 * 截图落在 .scratch/iron-dusk-probe/。Run: node probes/iron-dusk.mjs [--name fps1]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";
import { gameEntryClosed } from "./_game-closed.mjs";

const OUT = path.join(REPO, ".scratch/iron-dusk-probe");
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

/** 测试环境名 → 桥端口：先查 instances.json，查不到退 FPS_BRIDGE / 17876。 */
function bridgeOf(name) {
  try {
    const dir = process.env.PI_TEST_STATE_DIR ?? path.join(os.homedir(), ".pi/agent/state/pi-web-test-dev");
    const all = JSON.parse(fs.readFileSync(path.join(dir, "instances.json"), "utf8"));
    const list = Array.isArray(all) ? all : (all.instances ?? Object.values(all));
    const it = list.find((x) => (x.id ?? x.name) === name);
    const port = it && (it.ports?.bridge ?? it.bridge);
    if (port) return `http://127.0.0.1:${port}`;
  } catch {
    /* 忽略 */
  }
  return null;
}

const argName = (() => {
  const i = process.argv.indexOf("--name");
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : "fps1";
})();
const BASE = process.env.FPS_BRIDGE || bridgeOf(argName) || "http://127.0.0.1:17876";

const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? "✔" : "✘"} ${name}${extra ? " — " + extra : ""}`);
};

const { chromium } = await loadPlaywright();
const browser = await chromium.launch({
  headless: true,
  args: [
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
    "--autoplay-policy=no-user-gesture-required",
  ],
});

const errors = [];
const badResponses = [];
function track(page, tag) {
  page.on("pageerror", (e) => errors.push(`${tag} pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error" && !m.text().includes("Failed to load resource"))
      errors.push(`${tag} console: ${m.text()}`);
  });
  page.on("response", (r) => {
    if (r.status() >= 400) badResponses.push(`${r.status()} ${new URL(r.url()).pathname}`);
  });
}

async function makeCtx({ viewport = { width: 1280, height: 820 } } = {}) {
  const ctx = await browser.newContext({ viewport, locale: "zh-CN" });
  ctx.setDefaultTimeout(20000);
  const res = await ctx.request.post(`${BASE}/api/login`, { data: { passphrase: "test" } });
  if (!res.ok()) throw new Error(`login ${res.status()}`);
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem("peer.gameUnlocked", "1");
    } catch {
      /* 忽略 */
    }
  });
  return ctx;
}

/** 等 iframe 里的游戏对象出现并返回它的帧。 */
async function waitFrame(page, timeout = 90000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const f = page.frames().find((x) => x.url().includes("/fps/iron-dusk.html"));
    if (f) {
      const st = await f
        .evaluate(() => {
          const g = window.__IRON_DUSK__ && window.__IRON_DUSK__();
          return g ? g.state : null;
        })
        .catch(() => null);
      if (st) return f;
    }
    await page.waitForTimeout(300);
  }
  throw new Error("iframe 内游戏没有启动");
}

/** 打开内网通游戏页并切到铁幕黄昏页签。 */
async function openFpsTab(page) {
  await page.locator("#rail button", { hasText: "游戏" }).click();
  await page.waitForSelector(".peer-games-tab", { timeout: 15000 });
  await page.locator(".peer-games-tab", { hasText: "铁幕黄昏" }).click();
  await page.waitForSelector("iframe.fps-frame", { timeout: 10000 });
  return waitFrame(page);
}

const ctx = await makeCtx();
const page = await ctx.newPage();
track(page, "main");
await page.goto(`${BASE}/peer`, { waitUntil: "domcontentloaded" });
await page.evaluate(() => {
  try {
    localStorage.removeItem("ironDusk.best");
  } catch {
    /* 忽略 */
  }
});
await page.waitForSelector("#rail button", { timeout: 20000 });
// 入口已关（game-entry.ts）：先断言关闭行为，原玩法段跳过；开关改回 true 时走回下面。
if (await gameEntryClosed(page, BASE, check)) {
  check("页面没有脚本异常", errors.length === 0, errors.slice(0, 3).join(" | "));
  await ctx.close();
  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(
    `\n${results.length - failed.length}/${results.length} 通过（游戏入口已关，跳过玩法段）；截图 ${path.relative(REPO, OUT)}`,
  );
  process.exit(failed.length || errors.length ? 1 : 0);
}
await page.locator('#rail button[aria-label="游戏"]').click();
await page.waitForSelector(".peer-games-tab", { timeout: 15000 });
const tabs = await page.locator(".peer-games-tab").allInnerTexts();
check(
  "游戏页有三个页签（含铁幕黄昏）",
  tabs.length === 3 && tabs.some((t) => t.includes("铁幕黄昏")),
  tabs.join(" | "),
);
check("切页签前不加载 iframe（懒加载）", (await page.locator("iframe.fps-frame").count()) === 0);
await page.locator(".peer-games-tab", { hasText: "铁幕黄昏" }).click();
await page.waitForSelector("iframe.fps-frame", { timeout: 10000 });
let frame = await waitFrame(page);
const box = await page.locator("iframe.fps-frame").boundingBox();
check(
  "iframe 铺满页签区域",
  !!box && box.width > 600 && box.height > 300,
  box ? `${Math.round(box.width)}x${Math.round(box.height)}` : "none",
);
const gstate = () =>
  frame.evaluate(() => {
    const g = window.__IRON_DUSK__();
    return { state: g.state, locked: g.locked, freeMode: g.freeMode };
  });
await page.waitForFunction(
  () => {
    const f = document.querySelector("iframe.fps-frame");
    return f && f.contentWindow && f.contentWindow.__IRON_DUSK__ && f.contentWindow.__IRON_DUSK__().state === "menu";
  },
  null,
  { timeout: 60000 },
);
check("游戏启动到主菜单", (await gstate()).state === "menu");
// 冷启动覆盖层（#cold-start 1.2s 过渡）在软件渲染下要好几秒才退净
await frame
  .waitForFunction(
    () =>
      getComputedStyle(document.getElementById("cold-start")).opacity === "0" &&
      getComputedStyle(document.getElementById("loading")).display === "none",
    null,
    { timeout: 60000 },
  )
  .catch(() => {});
const bestLine = await frame.locator("#best-line").innerText();
check("主菜单本地最佳初始为暂无记录", bestLine.includes("本地最佳") && bestLine.includes("暂无记录"), bestLine);
check("操作说明含一局制", (await frame.locator(".menu-panel").innerText()).includes("一局制"));
await page.screenshot({ path: path.join(OUT, "menu.png") });

// ---------------- 开始游戏 → 阵亡 → 结算 → 再来一局
// 软件渲染下 High 档太慢，验收逻辑用 Low（画质档位另有专项）
await frame.evaluate(() => window.__IRON_DUSK__().setQuality("low"));
await frame.locator("#btn-start").click();
await page
  .waitForFunction(
    () => {
      const f = document.querySelector("iframe.fps-frame");
      const g = f && f.contentWindow && f.contentWindow.__IRON_DUSK__ && f.contentWindow.__IRON_DUSK__();
      return g && g.state === "playing";
    },
    null,
    { timeout: 15000 },
  )
  .catch(() => {});
let st = await gstate();
check("点击开始游戏进入 playing（指针锁定成功）", st.state === "playing" && st.locked === true, JSON.stringify(st));

await frame.evaluate(() => {
  const g = window.__IRON_DUSK__();
  g.wave = 3;
  g.kills = 7;
  g.score = 1234;
  g.headshots = 4;
  g.runTime = 95.2;
  g.maxStreak = 3;
  g.onPlayerDeath("test");
});
await page.waitForTimeout(400);
const earlyShow = await frame.locator("#death-overlay").evaluate((el) => el.classList.contains("show"));
await frame
  .locator("#death-overlay.show")
  .waitFor({ state: "attached", timeout: 30000 })
  .catch(() => {});
const lateShow = await frame.locator("#death-overlay").evaluate((el) => el.classList.contains("show"));
check("阵亡先播倒地镜头、随后弹结算", !earlyShow && lateShow, `early=${earlyShow} late=${lateShow}`);
await frame
  .waitForFunction(() => getComputedStyle(document.getElementById("death-overlay")).opacity === "1", null, {
    timeout: 8000,
  })
  .catch(() => {});
const settle = await frame.evaluate(() => ({
  wave: document.getElementById("ds-wave").textContent,
  kills: document.getElementById("ds-kills").textContent,
  score: document.getElementById("ds-score").textContent,
  time: document.getElementById("ds-time").textContent,
  flags: document.getElementById("settle-flags").textContent,
  record: document.getElementById("ds-record").textContent,
  best: document.getElementById("ds-best").textContent,
  respawn: document.getElementById("btn-respawn").textContent.trim(),
  stored: localStorage.getItem("ironDusk.best"),
  overlay: getComputedStyle(document.getElementById("death-overlay")).opacity,
}));
check(
  "结算字段齐全（波次/击杀/得分/时间/爆头/连杀）",
  settle.wave === "3" &&
    settle.kills === "7" &&
    settle.score === "1,234" &&
    settle.time === "1:35" &&
    settle.flags.includes("爆头 4") &&
    settle.flags.includes("最高连杀 3"),
  JSON.stringify(settle),
);
check(
  "新纪录高亮 + 本地最佳写入 localStorage + 面板可见",
  settle.record.includes("新纪录") &&
    JSON.parse(settle.stored).score === 1234 &&
    settle.best.includes("1,234") &&
    settle.overlay === "1",
  `${settle.record} / ${settle.stored} / opacity=${settle.overlay}`,
);
check("结算按钮为「再来一局」", settle.respawn === "再来一局", settle.respawn);
await page.screenshot({ path: path.join(OUT, "death.png") });

await frame.locator("#btn-respawn").click();
await page.waitForTimeout(600);
const after = await frame.evaluate(() => {
  const g = window.__IRON_DUSK__();
  return {
    state: g.state,
    wave: g.wave,
    kills: g.kills,
    score: g.score,
    runTime: g.runTime,
    rigVisible: !!(g.G.weapons && g.G.weapons.rig && g.G.weapons.rig.visible),
    deathShow: document.getElementById("death-overlay").classList.contains("show"),
  };
});
check(
  "再来一局：回到 playing、本局数据清零、武器模型恢复、结算隐藏",
  after.state === "playing" &&
    after.wave === 0 &&
    after.kills === 0 &&
    after.score === 0 &&
    after.runTime < 1 &&
    after.rigVisible &&
    !after.deathShow,
  JSON.stringify(after),
);

// ---------------- 暂停：宿主消息 / 退出指针锁定
await frame.evaluate(() => window.postMessage("iron-dusk:pause", window.location.origin));
await page.waitForTimeout(400);
st = await gstate();
check("宿主发暂停消息 → 游戏暂停", st.state === "paused", JSON.stringify(st));

const btnText = await frame.locator("#btn-start").innerText();
check("暂停菜单按钮显示「继续游戏」", btnText.includes("继续游戏"), btnText);
await frame.locator("#btn-start").click();
await page.waitForTimeout(800);
st = await gstate();
check("点「继续游戏」恢复 playing", st.state === "playing" && st.locked === true, JSON.stringify(st));

await frame.evaluate(() => {
  if (document.pointerLockElement) document.exitPointerLock();
});
await page.waitForTimeout(500);
st = await gstate();
check("退出指针锁定（等同于按 Esc）自动暂停", st.state === "paused", JSON.stringify(st));

// ---------------- 切页签：隐藏 iframe、回来不重载
await frame.evaluate(() => {
  window.__probeMark = 42;
});
await page.locator(".peer-games-tab", { hasText: "斗地主" }).click();
await page.waitForTimeout(500);
const hidden = await page.locator("iframe.fps-frame").evaluate((el) => {
  const r = el.getBoundingClientRect();
  return r.width === 0 || r.height === 0 || getComputedStyle(el.parentElement).display === "none";
});
check("切到别的页签后 iframe 隐藏", hidden);
await page.locator(".peer-games-tab", { hasText: "铁幕黄昏" }).click();
await page.waitForTimeout(600);
const back = await page.locator("iframe.fps-frame").boundingBox();
const mark = await frame.evaluate(() => window.__probeMark).catch(() => null);
check("切回页签：iframe 复用不重载", !!back && back.width > 600 && mark === 42, `mark=${mark}`);
st = await gstate();
check("切回后仍停在暂停状态", st.state === "paused", JSON.stringify(st));
await frame.locator("#btn-start").click();
await page.waitForTimeout(800);
st = await gstate();
check("再次继续游戏进入 playing", st.state === "playing", JSON.stringify(st));

// ---------------- 刷新后读取本地最佳
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForSelector("#rail button", { timeout: 20000 });
frame = await openFpsTab(page);
await page.waitForFunction(
  () => {
    const f = document.querySelector("iframe.fps-frame");
    return f && f.contentWindow && f.contentWindow.__IRON_DUSK__ && f.contentWindow.__IRON_DUSK__().state === "menu";
  },
  null,
  { timeout: 60000 },
);
const bestLine2 = await frame.locator("#best-line").innerText();
check(
  "重载后主菜单显示本地最佳记录",
  bestLine2.includes("1,234") && bestLine2.includes("第 3 波") && bestLine2.includes("击杀 7"),
  bestLine2,
);
const second = await frame.evaluate(() => {
  const g = window.__IRON_DUSK__();
  g.wave = 1;
  g.kills = 2;
  g.score = 200;
  g.onPlayerDeath("t2");
  return {
    rec: document.getElementById("ds-record").textContent,
    stored: localStorage.getItem("ironDusk.best"),
    best: document.getElementById("ds-best").textContent,
  };
});
check(
  "低于最佳的成绩不标新纪录、不覆盖本地最佳",
  second.rec === "" && second.best.includes("1,234") && JSON.parse(second.stored).score === 1234,
  JSON.stringify(second),
);
await ctx.close();

// ---------------- 非桌面（窄屏）：提示且不启动
const narrow = await makeCtx({ viewport: { width: 600, height: 800 } });
const np = await narrow.newPage();
track(np, "narrow");
await np.goto(`${BASE}/peer`, { waitUntil: "domcontentloaded" });
await np.waitForSelector("#rail button", { timeout: 20000 });
await np.locator('#rail button[aria-label="游戏"]').click();
await np.waitForSelector(".peer-games-tab", { timeout: 15000 });
await np.locator(".peer-games-tab", { hasText: "铁幕黄昏" }).click();
await np.waitForSelector("iframe.fps-frame", { timeout: 10000 });
const nf = await (async () => {
  const t0 = Date.now();
  while (Date.now() - t0 < 30000) {
    const f = np.frames().find((x) => x.url().includes("/fps/iron-dusk.html"));
    if (f) {
      const ok = await f.evaluate(() => !!(window.__IRON_DUSK__ && window.__IRON_DUSK__())).catch(() => false);
      if (ok) return f;
    }
    await np.waitForTimeout(200);
  }
  throw new Error("narrow frame missing");
})();
await np.waitForTimeout(1200);
const ns = await nf.evaluate(() => {
  const g = window.__IRON_DUSK__();
  const u = document.getElementById("unsupported");
  return {
    state: g.state,
    renderer: !!g.renderer,
    shown: u.classList.contains("show"),
    disp: getComputedStyle(u).display,
    text: u.innerText.replace(/\s+/g, " ").slice(0, 60),
  };
});
check(
  "窄屏/触屏：显示「请使用电脑键鼠」且不启动 WebGL",
  ns.state === "boot" && !ns.renderer && ns.shown && ns.disp !== "none" && ns.text.includes("请使用电脑键鼠"),
  JSON.stringify(ns),
);
await narrow.close();

await browser.close();

const ign = badResponses.filter((x) => !x.includes("/api/peer/game/state"));
console.log(
  "\n4xx/5xx：",
  badResponses.length ? [...new Set(badResponses)].join(", ") : "无",
  "(/api/peer/game/state 为斗地主页签既有探测)",
);
console.log("脚本错误：", errors.length ? errors.slice(0, 8) : "无");
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过；截图 ${path.relative(REPO, OUT)}`);
process.exit(failed.length || errors.length || ign.length ? 1 : 0);
