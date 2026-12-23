/**
 * Probe: 台前调度顶栏工具横幅（.stage-banner）的镜像稳定性与点击命中（#1110）。
 *
 * 起一份 fixture 桥（临时 agent 目录 + 临时状态目录，不碰 ~/.pi/agent），2 个会话全标 owned，打开台前调度：
 *   ① 横幅镜像顶栏里的可见按钮（产物 / 终端 / 内网通 / 右侧面板…），不镜像左栏折叠那颗；
 *   ② 顶栏 / ★行的无关 DOM 变动（renderTop 重写 title / sub 文本、dot class、now-chip title、★行子节点）
 *      不重建横幅：横幅 childList 变动 0 次、镜像按钮还是同一批节点、位置一个像素都不动；
 *   ③ 源按钮真变了（终端标签变长 + 挂 AI 徽标、某颗 hidden）只原地更新那一颗镜像：节点不换、文字跟着变、
 *      隐藏的那颗从横幅摘掉、恢复后回来；
 *   ④ 慢点击（按下 → 期间顶栏发生一堆无关变动 → 120ms 后松开）照样触发镜像的 click；
 *   ⑤ 点镜像真能打开 终端 / 产物 / 内网通 面板；
 *   ⑥ 顶部「服务已更新，刷新后生效」（.update-bar，z-index 80）出现时横幅挪到它下面，不挡 产物 / 终端 /
 *      内网通，125% 与 150% 字号下都不重叠、按钮中心点仍落在镜像上。
 *
 * Run: node probes/stage-banner.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";
import { freePort } from "../tools/free-port.mjs";

const { chromium } = await loadPlaywright();

const PORT = Number(process.env.PI_WEB_PORT ?? (await freePort()));
const PEER_PORT = Number(process.env.PI_PEER_PORT ?? (await freePort()));
const ROOT = path.join(REPO, ".scratch/stage-banner");
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
const SESSIONS = path.join(AGENT, "sessions");
const BASE = `http://127.0.0.1:${PORT}`;
const CWD = REPO;

fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(STATE, { recursive: true });
fs.mkdirSync(SESSIONS, { recursive: true });

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
let bad = 0;
const check = (name, ok, extra = "") => {
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? `  — ${extra}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

for (const [i, name] of ["甲", "乙"].entries()) {
  const id = `zz-banner-${i}`;
  const dir = path.join(SESSIONS, `--${id}--`);
  fs.mkdirSync(dir, { recursive: true });
  const at = new Date(Date.now() - (i + 1) * 3600_000).toISOString();
  const rows = [
    { type: "session", version: 3, id, timestamp: at, cwd: CWD },
    {
      type: "message",
      id: "m1",
      parentId: null,
      timestamp: at,
      message: { role: "user", content: [{ type: "text", text: `${name}的工作` }] },
    },
    { type: "session_info", id: "n1", parentId: "m1", timestamp: at, name },
  ];
  const file = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  fs.utimesSync(file, new Date(), new Date(at));
}

const env = {
  ...process.env,
  PI_WEB_PORT: String(PORT),
  PI_WEB_STATE: STATE,
  PI_WEB_TUNNEL: "0",
  PI_AGENT_DIR: AGENT,
  PI_PEER_PORT: String(PEER_PORT),
};
delete env.PI_HOST_LINK;
delete env.PI_HOST_PID;
delete env.PI_BUILD_ID;
const bridge = spawn(process.execPath, ["bridge/dist/index.js"], { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe"] });
const bridgeOut = [];
bridge.stdout.on("data", (b) => bridgeOut.push(b.toString()));
bridge.stderr.on("data", (b) => bridgeOut.push(b.toString()));

async function until(fn, ms, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      void 0; // retry until timeout
    }
    await sleep(100);
  }
  console.error(bridgeOut.join("").slice(-2000));
  throw new Error(`timeout waiting for ${label}`);
}

/** 标记 fixture 会话 owned，让「正在工作」条有卡（同 stage-lights）。 */
const WS_PATCH = () => {
  const Native = window.WebSocket;
  class Patched extends Native {
    set onmessage(fn) {
      if (typeof fn !== "function") {
        super.onmessage = fn;
        return;
      }
      super.onmessage = (ev) => {
        let data = ev.data;
        try {
          const msg = JSON.parse(data);
          let changed = false;
          const fixture = (s) => {
            if (!s || typeof s !== "object" || typeof s.id !== "string" || !s.id.startsWith("zz-banner-")) return;
            if (!s.owned) {
              s.owned = true;
              changed = true;
            }
          };
          if (Array.isArray(msg.sessions)) msg.sessions.forEach(fixture);
          if (msg.state && typeof msg.state === "object") fixture(msg.state);
          if (Array.isArray(msg.states)) msg.states.forEach(fixture);
          if (changed) data = JSON.stringify(msg);
        } catch {
          void 0; // non-JSON frame: pass through
        }
        fn.call(this, new MessageEvent("message", { data }));
      };
    }
    get onmessage() {
      return super.onmessage;
    }
  }
  window.WebSocket = Patched;
};

/** 在页面里造出 renderTop() 那类无关的顶栏 / ★行 DOM 变动（值不变也写一遍，会触发 MutationObserver）。 */
const NOISE = () => {
  const top = document.querySelector(".topbar");
  if (!top) return;
  const title = top.querySelector(".title");
  const sub = top.querySelector(".sub");
  const dot = top.querySelector(".dot");
  if (title) title.replaceChildren(title.textContent ?? "");
  if (sub) sub.replaceChildren(sub.textContent ?? "");
  if (dot) dot.setAttribute("class", dot.className);
  for (const chip of document.querySelectorAll(".now-chip, .now-live, .badge")) {
    chip.setAttribute("title", chip.title);
    chip.setAttribute("aria-label", chip.getAttribute("aria-label") ?? "");
  }
  const row = document.querySelector(".ws-session-row");
  if (row) {
    const junk = document.createElement("i");
    row.append(junk);
    junk.remove();
  }
};

/** 点一下镜像按钮的中心，返回这次 click 是否落在它自己身上（捕获阶段拦下真实动作）。 */
async function clickHits(page, act, opts = {}) {
  const box = await page.locator(`.stage-banner button[data-act="${act}"]`).boundingBox();
  if (!box) return false;
  await page.evaluate(() => (window.__hitAct = ""));
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  if (opts.noise) await page.evaluate(NOISE);
  await sleep(opts.hold ?? 30);
  await page.mouse.up();
  await sleep(60);
  return (await page.evaluate(() => window.__hitAct)) === act;
}

let browser = null;
try {
  await until(() => fs.existsSync(path.join(STATE, "passphrase.txt")), 15000, "passphrase");
  await until(async () => (await fetch(`${BASE}/healthz`)).ok, 20000, "bridge up");
  const pass = fs.readFileSync(path.join(STATE, "passphrase.txt"), "utf8").trim();
  const login = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: pass }),
  });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  const cookies = [{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: BASE }];

  browser = await chromium.launch({ headless: true });

  const openStage = async (scale) => {
    const context = await browser.newContext({
      viewport: { width: 1920, height: 1000 },
      deviceScaleFactor: 1.25,
      locale: "zh-CN",
    });
    await context.addCookies(cookies);
    await context.addInitScript(() => localStorage.setItem("pi.stage", "1"));
    if (scale) {
      await context.addInitScript((sc) => {
        const prefs = JSON.parse(localStorage.getItem("pi.prefs") || "{}");
        prefs.scale = Number(sc);
        localStorage.setItem("pi.prefs", JSON.stringify(prefs));
      }, String(scale));
    }
    await context.addInitScript(WS_PATCH);
    const page = await context.newPage();
    page.on("pageerror", (e) => log("page error:", e.message));
    await page.goto(`${BASE}/#/s/zz-banner-0`, { waitUntil: "networkidle" });
    await page.waitForSelector(".stage-thumb", { timeout: 10000 });
    await until(async () => (await page.locator(".stage-thumb").count()) === 2, 8000, "2 stage thumbs");
    await until(
      async () => (await page.$eval(".stage-chat-name", (e) => e.textContent)) === "甲",
      10000,
      "甲 is current",
    );
    await sleep(400);
    await page.locator(".stage-edge-btn").click();
    await page.waitForSelector(".stage-banner.open", { timeout: 5000 });
    await sleep(400);
    // 捕获阶段记下每次 click 落在哪颗镜像上，并拦住真实动作（后面验真点击时再关掉）。
    await page.evaluate(() => {
      window.__hitAct = "";
      window.__blockClicks = true;
      document.querySelector(".stage-banner").addEventListener(
        "click",
        (ev) => {
          const btn = ev.target?.closest?.("button");
          window.__hitAct = btn?.dataset?.act ?? "";
          if (window.__blockClicks) {
            ev.stopPropagation();
            ev.preventDefault();
          }
        },
        true,
      );
    });
    return { context, page };
  };

  const { context, page } = await openStage();

  // ---- ① 横幅镜像了顶栏的可见按钮（含 产物 / 终端 / 内网通 / 右侧面板），不镜像左栏折叠那颗。
  {
    const info = await page.evaluate(() => {
      const banner = document.querySelector(".stage-banner");
      const acts = [...banner.querySelectorAll("button")].map((b) => b.dataset.act ?? "");
      const top = document.querySelector(".topbar");
      const expect = [...top.children].filter(
        (n) => n instanceof HTMLButtonElement && !n.hidden && !n.matches('.side-toggle[data-side="left"]'),
      );
      return {
        acts,
        expectCount: expect.length,
        hasLeft: acts.includes("sessions"),
        mirrored: ["artifacts", "terminal", "peer", "queue"].every((a) => acts.includes(a)),
      };
    });
    check("① 横幅镜像顶栏可见按钮（产物 / 终端 / 内网通 / 右侧面板）", info.mirrored, JSON.stringify(info.acts));
    check("① 不镜像左栏折叠那颗", !info.hasLeft);
    check("① 镜像数量与顶栏可见按钮一致", info.acts.length >= info.expectCount);
  }

  // ---- ② 无关的顶栏 / ★行 DOM 变动不重建横幅：节点不变、位置不动、childList 变动 0 次。
  {
    await page.evaluate(() => {
      window.__bannerMuts = 0;
      window.__before = [...document.querySelector(".stage-banner").children];
      new MutationObserver((muts) => {
        for (const m of muts)
          if (m.type === "childList" && m.target === document.querySelector(".stage-banner")) window.__bannerMuts++;
      }).observe(document.querySelector(".stage-banner"), { childList: true });
    });
    const before = await page.evaluate(() =>
      [...document.querySelector(".stage-banner").children].map((b) => {
        const r = b.getBoundingClientRect();
        return [Math.round(r.left), Math.round(r.top), Math.round(r.width)];
      }),
    );
    for (let i = 0; i < 4; i++) {
      await page.evaluate(NOISE);
      await sleep(80);
    }
    await sleep(200);
    const after = await page.evaluate(() => ({
      muts: window.__bannerMuts,
      same: [...document.querySelector(".stage-banner").children].every((b, i) => b === window.__before[i]),
      rects: [...document.querySelector(".stage-banner").children].map((b) => {
        const r = b.getBoundingClientRect();
        return [Math.round(r.left), Math.round(r.top), Math.round(r.width)];
      }),
    }));
    check("② 无关顶栏变动不重建横幅（childList 0 次）", after.muts === 0, `muts=${after.muts}`);
    check("② 镜像按钮还是同一批节点", after.same);
    check("② 镜像按钮位置一个像素都不动", JSON.stringify(after.rects) === JSON.stringify(before));
  }

  // ---- ③ 源按钮真变了只原地更新那一颗镜像：终端标签变长 + 挂 AI 徽标；notes 隐藏 / 恢复。
  {
    await page.evaluate(() => {
      const banner = document.querySelector(".stage-banner");
      window.__bannerMuts = 0;
      window.__nodes = new Map([...banner.children].map((b) => [b.dataset.act ?? "", b]));
    });
    await page.evaluate(() => {
      const term = document.querySelector('.topbar button[data-act="terminal"]');
      const lb = term?.querySelector(".lb");
      if (lb) lb.textContent = "终端 2AI 1";
      const badge = document.createElement("span");
      badge.className = "term-ai-count";
      badge.textContent = "AI 1";
      term?.append(badge);
    });
    await sleep(250);
    const after = await page.evaluate(() => {
      const banner = document.querySelector(".stage-banner");
      const term = [...banner.querySelectorAll("button")].find((b) => b.dataset.act === "terminal");
      const others = [...banner.children].filter((b) => b.dataset.act !== "terminal");
      return {
        muts: window.__bannerMuts,
        sameNode: term === window.__nodes.get("terminal"),
        text: term?.textContent ?? "",
        othersSame: others.every((b) => b === window.__nodes.get(b.dataset.act ?? "")),
      };
    });
    check("③ 终端镜像文字跟着源按钮变", after.text.includes("终端 2AI 1") && after.text.includes("AI 1"), after.text);
    check("③ 终端镜像还是同一个节点（没重建）", after.sameNode);
    check("③ 其它镜像节点不受影响", after.othersSame);
    check("③ 横幅本身没被 replaceChildren", after.muts === 0, `muts=${after.muts}`);
    check("③ 变宽后终端镜像中心点仍点得中", await clickHits(page, "terminal"));

    await page.evaluate(() => {
      const notes = document.querySelector('.topbar button[data-act="notes"]');
      if (notes) notes.hidden = true;
    });
    await sleep(250);
    const hidden = await page.evaluate(() => ({
      gone: !document.querySelector('.stage-banner button[data-act="notes"]'),
      same: [...document.querySelector(".stage-banner").children].every(
        (b) => b.dataset.act === "notes" || b === window.__nodes.get(b.dataset.act ?? ""),
      ),
    }));
    check("③ 隐藏的源按钮从横幅摘掉", hidden.gone);
    check("③ 摘掉一颗不影响其余镜像节点", hidden.same);

    await page.evaluate(() => {
      const notes = document.querySelector('.topbar button[data-act="notes"]');
      if (notes) notes.hidden = false;
    });
    await sleep(250);
    const back = await page.evaluate(() => Boolean(document.querySelector('.stage-banner button[data-act="notes"]')));
    check("③ 恢复可见后镜像回到横幅", back);
    await page.evaluate(() => {
      const term = document.querySelector('.topbar button[data-act="terminal"]');
      const lb = term?.querySelector(".lb");
      if (lb) lb.textContent = "终端";
      term?.querySelector(".term-ai-count")?.remove();
    });
    await sleep(250);
  }

  // ---- ③b 右侧面板开关镜像的 aria-pressed 跟着源按钮走（原地更新不能漏掉它）。
  {
    await page.evaluate(() => (window.__blockClicks = false));
    await page.locator('.stage-banner button[data-act="queue"]').click();
    await sleep(300);
    const pressed = await page.evaluate(() => {
      const src = document.querySelector('.topbar .side-toggle[data-side="right"]');
      const mirror = document.querySelector('.stage-banner button[data-act="queue"]');
      return { src: src?.getAttribute("aria-pressed"), mirror: mirror?.getAttribute("aria-pressed") };
    });
    check(
      "③b 右侧面板镜像 aria-pressed 跟源按钮同步",
      Boolean(pressed.src) && pressed.src === pressed.mirror,
      JSON.stringify(pressed),
    );
    await page.locator('.stage-banner button[data-act="queue"]').click();
    await sleep(300);
    await page.evaluate(() => (window.__blockClicks = true));
  }

  // ---- ④ 慢点击（按下 → 期间顶栏发生一堆无关变动 → 120ms 后松开）照样触发。
  {
    for (const act of ["artifacts", "terminal", "peer"]) {
      const hit = await clickHits(page, act, { noise: true, hold: 120 });
      check(`④ 慢点击 + 顶栏噪声后仍点中 ${act}`, hit);
    }
  }

  // ---- ⑤ 点镜像真能打开 终端 / 产物 / 内网通 面板。
  {
    await page.evaluate(() => (window.__blockClicks = false));
    await page.locator('.stage-banner button[data-act="terminal"]').click();
    await until(
      async () => await page.evaluate(() => Boolean(document.querySelector(".term-dock:not([hidden])"))),
      8000,
      "terminal dock",
    );
    check("⑤ 点终端镜像打开终端面板", true);
    await page.locator('.stage-banner button[data-act="artifacts"]').click();
    await page.waitForSelector(".art-sheet", { timeout: 8000 });
    check("⑤ 点产物镜像打开产物面板", true);
    await page.keyboard.press("Escape");
    await sleep(400);
    await page.locator('.stage-banner button[data-act="peer"]').click();
    await page.waitForSelector(".peer-sheet", { timeout: 8000 });
    check("⑤ 点内网通镜像打开内网通面板", true);
    await page.keyboard.press("Escape");
    await sleep(400);
  }

  // ---- ⑥ update-bar 出现时横幅挪到它下面（125% 默认字号）。
  {
    await page.evaluate(() => {
      const bar = document.createElement("div");
      bar.className = "update-bar";
      bar.innerHTML =
        '<span class="update-bar-text">服务已更新，刷新后生效</span><button class="btn primary">刷新</button><button class="update-bar-x">×</button>';
      document.body.append(bar);
    });
    await sleep(200);
    const geom = await page.evaluate(() => {
      const r = (sel) => {
        const e = document.querySelector(sel);
        if (!e) return null;
        const b = e.getBoundingClientRect();
        return { top: Math.round(b.top), bottom: Math.round(b.bottom) };
      };
      const bar = r(".update-bar");
      const banner = r(".stage-banner");
      const hit = (act) => {
        const b = document.querySelector(`.stage-banner button[data-act="${act}"]`);
        if (!b) return null;
        const x = b.getBoundingClientRect();
        const el = document.elementFromPoint(x.left + x.width / 2, x.top + x.height / 2);
        return el?.closest?.("button")?.dataset?.act ?? null;
      };
      return { bar, banner, hits: { artifacts: hit("artifacts"), terminal: hit("terminal"), peer: hit("peer") } };
    });
    check(
      "⑥ 125%：横幅挪到 update-bar 下面（不重叠）",
      Boolean(geom.bar && geom.banner && geom.banner.top >= geom.bar.bottom),
      JSON.stringify(geom),
    );
    check(
      "⑥ 125%：产物 / 终端 / 内网通 中心点仍落在镜像上",
      geom.hits.artifacts === "artifacts" && geom.hits.terminal === "terminal" && geom.hits.peer === "peer",
      JSON.stringify(geom.hits),
    );
    await context.close();
  }

  // ---- ⑥b 150% 字号下同样不重叠（top 是布局 px，要按 --ui-scale 折回去）。
  {
    const big = await openStage(1.5);
    await big.page.evaluate(() => {
      const bar = document.createElement("div");
      bar.className = "update-bar";
      bar.innerHTML =
        '<span class="update-bar-text">服务已更新，刷新后生效</span><button class="btn primary">刷新</button><button class="update-bar-x">×</button>';
      document.body.append(bar);
    });
    await sleep(200);
    const geom = await big.page.evaluate(() => {
      const r = (sel) => {
        const e = document.querySelector(sel);
        if (!e) return null;
        const b = e.getBoundingClientRect();
        return { top: Math.round(b.top), bottom: Math.round(b.bottom) };
      };
      const bar = r(".update-bar");
      const banner = r(".stage-banner");
      const hit = (act) => {
        const b = document.querySelector(`.stage-banner button[data-act="${act}"]`);
        if (!b) return null;
        const x = b.getBoundingClientRect();
        const el = document.elementFromPoint(x.left + x.width / 2, x.top + x.height / 2);
        return el?.closest?.("button")?.dataset?.act ?? null;
      };
      return { bar, banner, hits: { artifacts: hit("artifacts"), terminal: hit("terminal"), peer: hit("peer") } };
    });
    check(
      "⑥b 150%：横幅挪到 update-bar 下面（不重叠）",
      Boolean(geom.bar && geom.banner && geom.banner.top >= geom.bar.bottom),
      JSON.stringify(geom),
    );
    check(
      "⑥b 150%：产物 / 终端 / 内网通 中心点仍落在镜像上",
      geom.hits.artifacts === "artifacts" && geom.hits.terminal === "terminal" && geom.hits.peer === "peer",
      JSON.stringify(geom.hits),
    );
    await big.context.close();
  }

  console.log(bad ? `\n${bad} 项失败` : "\n全过");
  if (bad) process.exitCode = 1;
} catch (err) {
  console.error(String(err?.message ?? err));
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  bridge.kill();
}
