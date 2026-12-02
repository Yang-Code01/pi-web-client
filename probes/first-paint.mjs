/**
 * 首帧颜色守卫（D472）：深色主题下，页面不许先画一帧浅色再让 JS 换过来。
 *
 * 症状是「内网通有时候打开闪一下白屏」（用户报障 2026-11-29）。根因不在内网通本身：
 * `theme-tokens.css` 的 `:root` 兜底就是 Mac 浅色，深色主题要等 `bootTheme()` 才挂 `data-theme`，
 * 而这两个动作之间浏览器已经可以画一帧 —— 内网通的列表栏底色是 `--panel`（浅色下 **#ffffff**），
 * 于是整块面板先白一下。慢的时候（冷缓存、bundle 没下完）这帧能停几百毫秒，快的时候恰好被跳过，
 * 所以是「有时候」。两个页面都有这个窗口，内网通每开一次都露、主界面只在冷启 / 刷新时露。
 *
 * 这里不赌时序：把 JS bundle 卡住 `--delay`（默认 200ms）再逐帧采样，**必现**。
 * 判定用「这一帧实际画下去的颜色」—— body 底 → html 底 → 画布底色（看 color-scheme），
 * 与浏览器自己的叠层顺序一致；只看 `--bg` 不够，白的是 `.list` 的 `--panel`。
 *
 * 用法：
 *   node probes/first-paint.mjs                 # web/dist，三套主题各一遍、两个页面
 *   node probes/first-paint.mjs --dist /x/dist  # 指别处的构建（worktree）
 *   node probes/first-paint.mjs --delay 800     # 拉长「主题还没挂」的那一段
 *   node probes/first-paint.mjs --rounds 5
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { THEME_IDS, themeInfo } from "../web/src/theme.ts";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const argv = process.argv.slice(2);
/** 数字参数一律先校验：缺值 / 非数字 / 越界都当场退出，别让「一轮没跑」冒充通过。 */
const intArg = (name, def, min) => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return def;
  const raw = argv[i + 1];
  const n = Number(raw);
  if (raw === undefined || !Number.isInteger(n) || n < min) {
    console.error(`--${name} 要一个 ≥${min} 的整数，拿到 ${JSON.stringify(raw)}`);
    process.exit(2);
  }
  return n;
};
/** 路径参数同理：`--dist` 结尾缺值时不把 undefined 丢给 `path.resolve()`（那里是一整屏栈追踪）。 */
const pathArg = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return def;
  const raw = argv[i + 1];
  if (!raw) {
    console.error(`--${name} 要一个路径，拿到 ${JSON.stringify(raw)}`);
    process.exit(2);
  }
  return path.resolve(raw);
};
const DIST = pathArg("dist", path.join(REPO, "web", "dist"));
const DELAY = intArg("delay", 200, 0);
const ROUNDS = intArg("rounds", 3, 1);

if (!fs.existsSync(path.join(DIST, "peer.html"))) {
  console.error(`没找到 ${path.join(DIST, "peer.html")}：先跑 npm run build:web`);
  process.exit(1);
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
};
/** `/peer` 与 `/` 都要落到各自的 HTML（桥里的 serveStatic 也是这么干的）。 */
function htmlFor(pathname) {
  if (pathname === "/peer" || pathname === "/peer/") return "peer.html";
  if (pathname === "/" || pathname === "") return "index.html";
  return pathname.slice(1);
}
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const clean = htmlFor(url.pathname);
  const file = path.join(DIST, clean);
  if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory())
    return res.writeHead(404).end("not found");
  // 慢档只卡 JS：CSS 照常先到，于是「样式已生效、主题还没挂」这一段被拉开成必然可见。
  if (DELAY && clean.endsWith(".js")) await new Promise((r) => setTimeout(r, DELAY));
  res.writeHead(200, {
    "content-type": MIME[path.extname(file)] ?? "application/octet-stream",
    "cache-control": "no-store",
  });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}`;

/** 逐帧记录（`addInitScript`：比页面任何脚本都早）。 */
const installSampler = () => {
  window.__fp = [];
  const tick = () => {
    const html = document.documentElement;
    const hs = html ? getComputedStyle(html) : null;
    const bs = document.body ? getComputedStyle(document.body) : null;
    window.__fp.push({
      t: Math.round(performance.now() * 10) / 10,
      theme: html?.dataset.theme ?? null,
      scheme: hs?.colorScheme ?? null,
      htmlBg: hs?.backgroundColor ?? null,
      bodyBg: bs?.backgroundColor ?? null,
    });
    if (window.__fp.length < 900) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

/** 背景色的相对亮度；全透明返回 null（交给下一层）。 */
const luma = (rgb) => {
  const m = /rgba?\(([^)]+)\)/.exec(rgb ?? "");
  if (!m) return null;
  const [r, g, b, a = 1] = m[1].split(",").map((s) => parseFloat(s));
  if (a === 0) return null;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
};

/** 这一帧实际画下去的是不是浅色：body 底 → html 底 → 画布（`color-scheme` 决定，默认 light = 白）。 */
const frameLight = (f) => {
  if (!f) return false;
  const body = luma(f.bodyBg);
  if (body !== null) return body > 0.5;
  const html = luma(f.htmlBg);
  if (html !== null) return html > 0.5;
  return !/dark/.test(f.scheme ?? "");
};
const painted = (f) => {
  if (!f) return "—";
  for (const key of ["bodyBg", "htmlBg"]) {
    if (luma(f[key]) !== null) return f[key];
  }
  return `画布(${f.scheme})`;
};

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();

let fails = 0;
const ok = (msg) => console.log(`  ✓ ${msg}`);
const bad = (msg) => {
  fails++;
  console.log(`  ✗ ${msg}`);
};

/** 一轮：种好偏好 → 打开页面 → 取回逐帧记录。 */
async function paint(pageUrl, theme) {
  const context = await browser.newContext({
    locale: "zh-CN",
    viewport: { width: 1000, height: 780 },
    storageState: {
      cookies: [],
      origins: [
        {
          origin: BASE,
          localStorage: [
            { name: "pi.prefs", value: JSON.stringify({ theme, macAccent: "blue", accentTone: "vivid" }) },
          ],
        },
      ],
    },
  });
  const page = await context.newPage();
  await page.addInitScript(installSampler);
  await page.goto(`${BASE}${pageUrl}?v=${Date.now()}`, { waitUntil: "load" });
  // 等主题真正落地（bootTheme）并再画几帧，末帧用来断言「稳定态没被首帧那段兜底污染」。
  await page.waitForTimeout(300);
  const view = await page.evaluate(() => ({
    frames: window.__fp,
    theme: document.documentElement.dataset.theme ?? null,
    scheme: getComputedStyle(document.documentElement).colorScheme,
    inlineScheme: document.documentElement.style.colorScheme || null,
    bodyBg: document.body ? getComputedStyle(document.body).backgroundColor : null,
  }));
  await context.close();
  return view;
}

const PAGES = [
  { url: "/peer", name: "内网通" },
  { url: "/", name: "主界面" },
];
// 主题表不手抄：`theme.ts` 里加一套（比如以后再来一套深色），这里自动多测一遍就不会漏。
const THEMES = THEME_IDS.map((id) => ({ id, light: themeInfo(id).light }));

console.log(
  `首帧颜色守卫：dist=${DIST}  delay=${DELAY}ms  rounds=${ROUNDS}  主题=${THEMES.map((t) => t.id).join(" / ")}\n`,
);
let tested = 0;
for (const p of PAGES) {
  for (const t of THEMES) {
    const label = `${p.name} · ${t.id}`;
    console.log(`${label}`);
    for (let round = 1; round <= ROUNDS; round++) {
      const v = await paint(p.url, t.id);
      tested++;
      const frames = v.frames ?? [];
      const wrong = frames.filter((f) => frameLight(f) !== t.light);
      const first = frames[0];
      if (!frames.length) {
        bad(`第 ${round} 轮：一帧都没采到（页面没画）`);
        continue;
      }
      if (wrong.length) {
        const worst = wrong
          .slice(0, 4)
          .map((f) => `${f.t}ms theme=${f.theme ?? "-"} 画=${painted(f)}`)
          .join("；");
        const span = (wrong[wrong.length - 1].t - wrong[0].t).toFixed(1);
        bad(
          `第 ${round} 轮：${wrong.length}/${frames.length} 帧画反了（${t.light ? "浅色" : "深色"}主题下出现了${t.light ? "深底" : "浅底"}，连续≈${span}ms）` +
            ` 首帧 theme=${first.theme ?? "null"} 画=${painted(first)}；错帧：${worst}`,
        );
      }
      if (v.theme !== t.id) bad(`第 ${round} 轮：稳定态 data-theme=${v.theme}，应为 ${t.id}`);
      // 首帧那段兜底只该活到 bootTheme：之后行内 color-scheme 必须已经摘掉，否则运行中换主题会被它盖住。
      if (v.inlineScheme) bad(`第 ${round} 轮：稳定态仍留着行内 color-scheme=${v.inlineScheme}`);
      if ((v.scheme === "dark") !== !t.light) bad(`第 ${round} 轮：稳定态 color-scheme=${v.scheme}，与 ${t.id} 不符`);
      if (!wrong.length)
        ok(`第 ${round} 轮：${frames.length} 帧全部正确（首帧 theme=${first.theme ?? "null"} 画=${painted(first)}）`);
    }
  }
}

// 运行中换主题：首帧的兜底不能把新主题压住（`storage` 事件 = 主界面里改了外观）。
{
  console.log("\n运行中换主题（深 → 浅，走 storage 事件）");
  const context = await browser.newContext({
    locale: "zh-CN",
    viewport: { width: 1000, height: 780 },
    storageState: {
      cookies: [],
      origins: [
        { origin: BASE, localStorage: [{ name: "pi.prefs", value: JSON.stringify({ theme: "mac-midnight" }) }] },
      ],
    },
  });
  const page = await context.newPage();
  await page.goto(`${BASE}/peer?v=${Date.now()}`, { waitUntil: "load" });
  await page.waitForTimeout(150);
  const after = await page.evaluate(async () => {
    localStorage.setItem("pi.prefs", JSON.stringify({ theme: "mac-light" }));
    window.dispatchEvent(new StorageEvent("storage", { key: "pi.prefs" }));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return {
      theme: document.documentElement.dataset.theme ?? null,
      scheme: getComputedStyle(document.documentElement).colorScheme,
      inlineScheme: document.documentElement.style.colorScheme || null,
      bodyBg: getComputedStyle(document.body).backgroundColor,
    };
  });
  if (after.theme !== "mac-light") bad(`切主题后 data-theme=${after.theme}，应为 mac-light`);
  else if (after.inlineScheme) bad(`切主题后行内 color-scheme=${after.inlineScheme} 还压着`);
  else if (after.scheme !== "light") bad(`切主题后 color-scheme=${after.scheme}，应为 light`);
  else ok(`切主题后 theme=${after.theme} scheme=${after.scheme} 行内已清（body=${after.bodyBg}）`);
  await context.close();
}

await browser.close();
server.close();
// 一轮都没跑成 = 什么都没测，不能跟着 fails===0 一起宣布通过。
if (tested === 0) bad("一轮都没跑成：什么都没测到");
console.log(
  `\n${fails === 0 ? "GREEN" : "RED"}：${fails === 0 ? "两个页面首帧都没画错色" : `${fails} 处不对`}（dist=${DIST}）`,
);
process.exit(fails === 0 ? 0 : 1);
