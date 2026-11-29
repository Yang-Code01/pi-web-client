/**
 * D464：菜单 / 浮层一行的悬停底色是强调色实底（mac.css 那条 `.menu :is(button):hover`），
 * 行内的副标题、元信息却各自写着 `--dim` / `--faint` / `--ok` —— 它们在强调色上几乎是隐形的。
 * 用户看到的是「选中后，字内容看不清」：Jira「交给 agent」菜单的两行文、右栏「等你的事」的整行。
 *
 * 这份探针把两处都真的 hover 起来，量**每个自带文字的元素**在它自己那层底色上的 WCAG 对比：
 *  - Jira 交接菜单：`.jira-handoff-pop` 的第一项（两行：标题 + 提示）；
 *  - 提醒清单：`.remind-pop` 里未结算的一行，以及 `.remind-row.settled`（已读，通常带 opacity）。
 * 三套主题 × 绿色（用户截图那颗，深字 ink）+ 深色主题的默认蓝（白字 ink）都要过。
 *
 * 量法：底色从 body 往下把各层 `backgroundColor` 按 src-over 叠出来（浮层是毛玻璃，实色叠上去就够近），
 * 字色取 computed `color`，把祖先（含自己）的 `opacity` 乘进字色 alpha（`settled` 的 .62 就在这里），
 * 再算对比。这样偏保守：真实底色会更暗一些、真实对比反而更高。
 *
 *   node probes/menu-hover-ink.mjs      # 先 npm run build:bridge && npm run build:web
 *
 * 截图（裁剪到浮层）落在 `.scratch/shots/menu-hover-ink-*.png`。
 */
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";
import { freePort } from "../tools/free-port.mjs";

const { chromium } = await loadPlaywright();

const BRIDGE = path.join(REPO, "bridge", "dist", "index.js");
const PORT = Number(process.env.MENU_HOVER_PORT ?? (await freePort()));
const BASE = `http://127.0.0.1:${PORT}`;
const STATE_DIR = path.join(REPO, ".scratch");
// 干净检出里 `.scratch/` 还不存在（被 .gitignore 忽略），`mkdtempSync` 不会自己建父目录，
// 所以先补一道 —— 否则探针在模块顶层就 ENOENT。
fs.mkdirSync(STATE_DIR, { recursive: true });
const STATE = fs.mkdtempSync(path.join(STATE_DIR, "menu-hover-ink-state-"));
const AGENT = fs.mkdtempSync(path.join(STATE_DIR, "menu-hover-ink-agent-"));
const OUT = path.join(STATE_DIR, "shots");
const PASS = "menu-hover-ink-pass";
const FLOOR = 3; // 大字号/次要信息的地板；两行小字在 3:1 以下就是「看不清」

fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await fn()) return true;
    await sleep(120);
  }
  throw new Error(`超时：${what}`);
};

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${detail ? ` — ${detail}` : ""}`);
};

/* 从网页客户端里跑探针时，环境里带着壳自己的 `PI_HOST_LINK` / `PI_WEB_LOOPBACK`：
   桥会以为自己是热部署上来的「脑」、去连壳的管道，连不上就 exit 1。探针要的是独立的一只桥。 */
const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !/^PI_(HOST_LINK|WEB_LOOPBACK)/.test(k)),
);
const env = {
  ...cleanEnv,
  // 空 agent 目录：页面开场那条「最近会话」读的是它，指到真的 ~/.pi 会读到一堆无关会话。
  PI_AGENT_DIR: AGENT,
  PI_WEB_NO_EXT: "1",
  PI_WEB_STATE: STATE,
  PI_WEB_WHATS_NEW: "0",
  PI_WEB_PORT: String(PORT),
  PI_WEB_HOST: "127.0.0.1",
  PI_WEB_TUNNEL: "0",
  PI_WEB_ROOT: path.join(REPO, "web", "dist"),
};
execFileSync(process.execPath, [BRIDGE, "--passphrase", PASS], { env, stdio: "ignore" });
const bridge = spawn(process.execPath, [BRIDGE], { env, stdio: ["ignore", "pipe", "pipe"] });
let bridgeLog = "";
bridge.stdout.on("data", (b) => (bridgeLog += b.toString()));
bridge.stderr.on("data", (b) => (bridgeLog += b.toString()));

/* Jira 那几个 HTTP 口拦成假数据（和 probes/jira-handoff-name.mjs 同一份），不连真站点。 */
const ISSUE = { key: "CASPH30INC-17967", summary: "探针用的票", type: "Bug", priority: "High", status: "In Progress", assignee: "Probe", updated: "2026-11-17T10:00:00.000+0800" };
const JIRA_ROUTES = {
  "/api/jira/config": () => ({ configured: true, siteUrl: "https://acme.atlassian.net", email: "me@acme.dev", keyMask: "…9f2c", readonly: false }),
  "/api/jira/me": () => ({ accountId: "acc-probe", displayName: "Probe", email: "me@acme.dev", timezone: "Asia/Shanghai", avatarUrl: "" }),
  "/api/jira/issues": () => ({ issues: [ISSUE] }),
  "/api/jira/projects": () => ({ projects: [{ key: "CASPH30INC", name: "CASPH30" }] }),
  "/api/jira/attachments/root": () => ({ root: null }),
  // 「最近消息」两个口要给真形状：漏成 `{}` 时 `out.items` 是 undefined，jira.ts:1555 的
  // `recent.mentions.items.filter` 会直接抛，面板停在半画状态（这一点跟本探针要验的东西无关）。
  "/api/jira/recent": (u) => ({ kind: new URL(u).searchParams.get("kind") ?? "mentions", items: [], skipped: 0 }),
};

/**
 * 在页面里量 root 内「自带文字」的每个元素：底色 = body→元素逐层 src-over，
 * 字色 alpha 乘上祖先 opacity，返回比例最小的几条。
 */
const audit = (page, rootSel) =>
  page.evaluate(
    ({ rootSel }) => {
      const parse = (s) => {
        const m = String(s).match(/rgba?\(([^)]+)\)/);
        if (!m) return null;
        const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
        return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
      };
      const over = (src, dst) => {
        const a = src[3];
        return [src[0] * a + dst[0] * (1 - a), src[1] * a + dst[1] * (1 - a), src[2] * a + dst[2] * (1 - a), 1];
      };
      const rel = (c) => {
        const f = c.slice(0, 3).map((v) => {
          const x = v / 255;
          return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2];
      };
      const ratio = (a, b) => {
        const l1 = rel(a);
        const l2 = rel(b);
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      };
      const hex = (c) => "#" + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
      const root = document.querySelector(rootSel);
      if (!root) return { missing: true, items: [] };
      const dark = document.documentElement.dataset.theme !== "mac-light";
      const base = [dark ? 22 : 250, dark ? 22 : 250, dark ? 24 : 252, 1];
      const items = [];
      for (const el of root.querySelectorAll("*")) {
        const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
        if (!own) continue;
        const chain = [];
        for (let n = el; n; n = n.parentElement) chain.push(n);
        let bg = base;
        for (const n of chain.reverse()) {
          const c = parse(getComputedStyle(n).backgroundColor);
          if (c && c[3] > 0) bg = over(c, bg);
        }
        let op = 1;
        for (const n of chain) op *= Number(getComputedStyle(n).opacity) || 1;
        const fg = parse(getComputedStyle(el).color) ?? [255, 255, 255, 1];
        const ink = over([fg[0], fg[1], fg[2], fg[3] * op], bg);
        items.push({
          text: (el.textContent ?? "").trim().slice(0, 20),
          cls: el.className && typeof el.className === "string" ? "." + el.className.split(" ")[0] : el.tagName.toLowerCase(),
          color: hex(ink),
          bg: hex(bg),
          opacity: Number(op.toFixed(2)),
          ratio: Number(ratio(ink, bg).toFixed(2)),
        });
      }
      const btn = root.matches("button") ? root : root.querySelector("button");
      return { items, hoverBg: btn ? getComputedStyle(btn).backgroundColor : "" };
    },
    { rootSel },
  );

const worst = (items) => items.slice().sort((a, b) => a.ratio - b.ratio)[0];
const describe = (items) => items.map((i) => `${i.cls}「${i.text}」${i.ratio}`).join(" / ");

/** 主题的强调色算成 rgb：`--accent` 可能是 hex / `color-mix()`，借一个隐藏元素让浏览器解析。 */
const accentOf = (page) =>
  page.evaluate(() => {
    const host = document.querySelector("#app") ?? document.body;
    const s = document.createElement("span");
    s.style.color = "var(--accent)";
    s.style.display = "none";
    host.append(s);
    const c = getComputedStyle(s).color;
    s.remove();
    return c;
  });
/** `rgb(48, 209, 88)` / `rgba(48,209,88,.9)` → `48,209,88`：hover 底色都是实色，比颜色不看 alpha。 */
const rgbKey = (c) =>
  (String(c).match(/rgba?\(([^)]+)\)/)?.[1] ?? "")
    .split(/[\s,/]+/)
    .filter(Boolean)
    .slice(0, 3)
    .map((n) => Math.round(Number(n)))
    .join(",");

/** 三套主题 × 强调色：绿色（用户截图那颗，深字 ink）+ 深色主题的默认蓝（白字 ink）。 */
const CASES = [
  { theme: "mac-dark", accent: "green", why: "用户截图" },
  { theme: "mac-midnight", accent: "green", why: "" },
  { theme: "mac-light", accent: "green", why: "" },
  { theme: "mac-dark", accent: "blue", why: "白字 ink 的一侧" },
];

let browser;
try {
  await until(async () => {
    try {
      return (await fetch(`${BASE}/healthz`)).ok;
    } catch {
      return false;
    }
  }, 25000, "healthz");

  const login = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: PASS }),
  });
  const [cookieName, cookieValue] = (login.headers.get("set-cookie") ?? "").split(";")[0].split("=");
  const token = fs.readFileSync(path.join(STATE, "notify-token"), "utf8").trim();
  const push = (title, body) =>
    fetch(`${BASE}/api/notify`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-notify-token": token },
      body: JSON.stringify({ title, body, source: "构建" }),
    });
  // 提醒是全局状态（点过就读了），所以每一轮主题都现推几条新的，别指望上一轮剩下的。
  let batch = 0;

  browser = await chromium.launch();
  for (const { theme, accent, why } of CASES) {
    const label = `${theme} + ${accent}${why ? `（${why}）` : ""}`;
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: "zh-CN" });
    await ctx.addCookies([{ name: cookieName, value: cookieValue, domain: "127.0.0.1", path: "/" }]);
    await ctx.addInitScript(
      ({ theme, accent }) => {
        const p = JSON.parse(localStorage.getItem("pi.prefs") ?? "{}");
        p.theme = theme;
        p.macAccent = accent;
        p.accentTone = "vivid";
        localStorage.setItem("pi.prefs", JSON.stringify(p));
      },
      { theme, accent },
    );
    const page = await ctx.newPage();
    page.on("pageerror", (e) => console.log("  page error:", e.stack ?? e.message));
    await page.route("**/api/jira/**", async (route) => {
      const p = new URL(route.request().url()).pathname;
      const body = JIRA_ROUTES[p] ? JIRA_ROUTES[p](route.request().url()) : p.endsWith("/download") || p.endsWith("/downloaded") ? { dir: "", items: [] } : {};
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    });
    await page.goto(BASE, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-act="jira"]', { timeout: 20000 });
    const got = await page.evaluate(() => document.documentElement.dataset.theme);
    check(`${label}：主题真的切过去了`, got === theme, got);
    const accentRgb = await accentOf(page);

    /* ---- 1. Jira「交给 agent」菜单 ---- */
    await page.click('[data-act="jira"]');
    await page.waitForSelector(".jira-issue", { timeout: 15000 });
    const row = page.locator(".jira-issue").first();
    await row.hover();
    await row.locator("button.jira-handoff").click();
    await page.waitForSelector(".jira-handoff-pop", { timeout: 5000 });
    const item = page.locator(".jira-handoff-pop button").first();
    await item.hover();
    await sleep(180);
    const menu = await audit(page, ".jira-handoff-pop button:first-of-type");
    check(
      `${label}：交接菜单 hover 的底色是强调色`,
      rgbKey(menu.hoverBg) === rgbKey(accentRgb),
      `${menu.hoverBg} vs --accent ${accentRgb}`,
    );
    check(`${label}：交接菜单 hover 后有两行字可量`, menu.items.length >= 2, describe(menu.items));
    for (const it of menu.items) check(`${label}：交接菜单 ${it.cls}「${it.text}」对比度 ≥ ${FLOOR}`, it.ratio >= FLOOR, `${it.ratio}（字 ${it.color} / 底 ${it.bg}）`);
    /* 截图裁到浮层本身：给人看「hover 之后这一行长什么样」。 */
    const shotOf = async (sel, name) => {
      const clip = await page.locator(sel).evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.x - 6, y: r.y - 6, width: r.width + 12, height: r.height + 12 };
      });
      await page.screenshot({ path: path.join(OUT, `menu-hover-ink-${name}-${theme}-${accent}.png`), clip });
    };
    await shotOf(".jira-handoff-pop", "jira");
    await page.keyboard.press("Escape");
    // Jira 面板是一整扇窗口（`.jc-back`），不关掉会盖住右上角的提醒角标。
    if (await page.locator(".jc-close").count()) await page.locator(".jc-close").click();
    await until(async () => (await page.locator(".jc-back").count()) === 0, 6000, "Jira 面板关掉");

    /* ---- 2. 提醒清单：未结算的一行 ---- */
    batch += 1;
    await push(`需要你回答 · 修改bug ${batch}`, "这次要连服务一起重启吗？（新接口 /api/…）");
    await push(`需要你回答 · 自动评审修改 ${batch}`, "「处于自动 Review 开启状态」按哪个窗口…");
    await page.waitForSelector(".remind-bell:not([hidden])", { timeout: 10000 });
    await page.waitForFunction(() => Number(document.querySelector(".remind-bell")?.dataset.count ?? 0) >= 2, null, { timeout: 8000 });
    await page.click(".remind-bell");
    await page.waitForSelector(".remind-pop .remind-row:not(.settled)", { timeout: 5000 });
    const live = page.locator(".remind-pop .remind-row:not(.settled)").first();
    await live.hover();
    await sleep(180);
    const liveAudit = await audit(page, ".remind-pop .remind-row:not(.settled)");
    check(
      `${label}：提醒行 hover 的底色是强调色`,
      rgbKey(liveAudit.hoverBg) === rgbKey(accentRgb),
      `${liveAudit.hoverBg} vs --accent ${accentRgb}`,
    );
    check(`${label}：提醒行 hover 后有三处字可量`, liveAudit.items.length >= 3, describe(liveAudit.items));
    const liveWorst = worst(liveAudit.items);
    for (const it of liveAudit.items) check(`${label}：提醒行 ${it.cls}「${it.text}」对比度 ≥ ${FLOOR}`, it.ratio >= FLOOR, `${it.ratio}（字 ${it.color} / 底 ${it.bg}）`);
    if (liveWorst) console.log(`       最差的一条：${liveWorst.cls} ${liveWorst.ratio}:1`);
    else console.log(`       没有量到任何一行字（${describe(liveAudit.items)}）`);
    await shotOf(".remind-pop", "remind");

    /* ---- 3. 点成已读（.settled，带 opacity）再 hover ---- */
    await live.click();
    await page.waitForSelector(".remind-pop .remind-row.settled", { timeout: 5000 });
    const settled = page.locator(".remind-pop .remind-row.settled").first();
    await settled.hover();
    await sleep(180);
    const settledAudit = await audit(page, ".remind-pop .remind-row.settled");
    for (const it of settledAudit.items) check(`${label}：已读行 ${it.cls}「${it.text}」对比度 ≥ ${FLOOR}`, it.ratio >= FLOOR, `${it.ratio}（字 ${it.color} / 底 ${it.bg} / 不透明度 ${it.opacity}）`);
    await shotOf(".remind-pop", "remind-settled");

    /* ---- 4. 笔记 / 出错记录里的「交给 agent」（`.note-handoff`，notesheet.ts 的 handoffMenu）----
       真面板要桥里先有一条笔记或一条失败账本，按钮才存在，太重；这里把 notesheet.ts:1313 那段标记
       **逐字照抄**成静态节点注入真页面，量的是真 dist 上的层叠：`.note-handoff button:hover`
       （notes.css:471 `background: var(--line-soft)`）会不会盖掉 mac 那条强调色 hover。 */
    await page.evaluate(() => {
      document.querySelectorAll("[data-probe-note-handoff]").forEach((n) => n.remove());
      const pop = document.createElement("div");
      pop.className = "note-handoff";
      pop.setAttribute("data-mac-surface", "menu"); // = markSurface(el("div", "note-handoff"), "menu")
      pop.dataset.probeNoteHandoff = "1";
      pop.style.position = "fixed";
      pop.style.left = "40px";
      pop.style.top = "160px";
      pop.style.zIndex = "9999";
      const add = (label, hint) => {
        const b = document.createElement("button");
        const l = document.createElement("span");
        l.className = "handoff-label";
        l.textContent = label;
        const h = document.createElement("span");
        h.className = "handoff-hint";
        h.textContent = hint;
        b.append(l, h);
        pop.append(b);
      };
      add("预填到当前会话", "写进输入框，Enter 才发");
      add("新开一个会话", "建好后填进那个会话的输入框，不自动发送");
      (document.querySelector("#app") ?? document.body).append(pop);
    });
    const noteFirst = page.locator("[data-probe-note-handoff] button").first();
    await noteFirst.hover();
    await sleep(180);
    const noteAudit = await audit(page, "[data-probe-note-handoff] button:first-of-type");
    check(
      `${label}：笔记「交给 agent」hover 的底色是强调色（没被 notes.css 的 --line-soft 盖掉）`,
      rgbKey(noteAudit.hoverBg) === rgbKey(accentRgb),
      `${noteAudit.hoverBg} vs --accent ${accentRgb}`,
    );
    for (const it of noteAudit.items)
      check(
        `${label}：笔记交接菜单 ${it.cls}「${it.text}」对比度 ≥ ${FLOOR}`,
        it.ratio >= FLOOR,
        `${it.ratio}（字 ${it.color} / 底 ${it.bg}）`,
      );
    await shotOf("[data-probe-note-handoff]", "note-handoff");
    await page.evaluate(() => document.querySelectorAll("[data-probe-note-handoff]").forEach((n) => n.remove()));
    await ctx.close();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  if (failed.length) {
    console.log(`失败：${failed.map((f) => f.name).join(" / ")}`);
    console.log("\n桥日志尾部：\n" + bridgeLog.split("\n").slice(-20).join("\n"));
    process.exitCode = 1;
  }
} finally {
  try {
    bridge.kill();
  } catch {
    /* already gone */
  }
  if (browser) await browser.close();
}
