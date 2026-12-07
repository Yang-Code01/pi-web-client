/**
 * Probe: 天气面板（#925 规格 / #929 验收）——「需要你」栏底部按钮 → macOS 天气样式的居中窗。
 *
 * 真 Chromium + 丢弃式 bridge（不碰 7864、不花模型 turn）+ 脚本化 pi；天气数据在页面层拦成
 * 固定夹具，所以五个上游一个都不打。七段：
 *   1. 入口：栏里空着才有按钮；起一份问卷消失、答完回来；有审批卡也不出现；按钮温度与面板一致。
 *   2. 开窗：`data-mac-surface="window"` 的居中窗、页脚「数据更新于」、Esc 逐层（浮层 → 大地图 → 窗口）。
 *   3. 模块：12 张带 `data-detail` 的卡逐个点开浮层（标题对得上）；周条换天留在同一个模块；
 *      ‹ › 前后一天；点 10 天列表任意一行进那一天。
 *   4. 大地图：缩放后多边形个数不变；AQI / PM2.5 切换会改填充色。
 *   5. 字号 150%：窗口与底栏不跑出屏幕、浮层不越出内容区（量的是视觉 px，不是布局 px）。
 *   6. 窄窗 900：两列、卡片不塌陷、内容区可滚。
 *   7. IP 兜底定位：浏览器定位失败时按出口 IP 粗定，不显示「无法定位」、我的位置换城市。
 *
 * Run: npm --prefix web run build && npm --prefix bridge run build && node probes/weather.mjs
 * （没装 playwright 时按 tools/playwright.mjs 的说明装一份，或 `PW_PATH=` 指过去。）
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { WebSocket } from "ws";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";
import { freePort } from "../tools/free-port.mjs";

const { chromium } = await loadPlaywright();

const DIST = path.join(REPO, "bridge", "dist", "index.js");
const PORT = Number(process.env.WEATHER_PORT ?? (await freePort()));
const ROOT = path.join(REPO, ".scratch", "weather");
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
const WORK = path.join(ROOT, "work");
const OUT = path.join(ROOT, "shots");
const BASE = `http://127.0.0.1:${PORT}`;
const PI_LOG = path.join(ROOT, "fake-pi.jsonl");
const PASS = "weather-pass";
const VIEW = { width: 1440, height: 900 };
const NARROW = { width: 900, height: 800 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${detail ? ` — ${detail}` : ""}`);
};
/** 轮询到条件成立；超时返回 false（交给 check 报红，别让异常打断后面的段）。 */
async function until(fn, ms, what = "condition") {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(80);
  }
  console.log(`  …    等不到：${what}`);
  return false;
}

fs.rmSync(ROOT, { recursive: true, force: true });
for (const d of [STATE, AGENT, WORK, OUT]) fs.mkdirSync(d, { recursive: true });

// ---------------------------------------------------------------- 假上游

/** 固定到 2026-12-06 14:30（「现在」），前后共 11 天；量级照着真实上游编。 */
const NOW = "2026-12-06T14:30";
const DAYS = 11;
const HOURS = DAYS * 24;
const T0 = Date.UTC(2026, 11, 5);
const pad2 = (n) => String(n).padStart(2, "0");
const isoHour = (i) => {
  const d = new Date(T0 + i * 3_600_000);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}T${pad2(d.getUTCHours())}:00`;
};
const hours = Array.from({ length: HOURS }, (_, i) => isoHour(i));
const days = Array.from({ length: DAYS }, (_, d) => hours[d * 24].slice(0, 10));
const CODES = [3, 61, 80, 2, 0, 45, 63, 71, 95, 3, 1];
const PROB = [8, 65, 82, 14, 4, 31, 70, 55, 88, 20, 9];
const r1 = (v) => Math.round(v * 10) / 10;
/** 一天里按正弦走，再让每天整体偏一点 —— 否则「换天」看不出大数值差别。 */
const temp = hours.map((_, i) =>
  r1(9.4 + 5.2 * Math.sin((((i % 24) - 9) / 24) * Math.PI * 2) + ((i % 24) * 0.04 + (Math.floor(i / 24) - 5) * 0.9)),
);
const slice = (arr, d) => arr.slice(d * 24, d * 24 + 24);
const mean = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;

const hourly = {
  time: hours,
  temperature_2m: temp,
  apparent_temperature: temp.map((v) => r1(v - 1.6)),
  precipitation_probability: hours.map((_, i) => PROB[Math.floor(i / 24)]),
  precipitation: hours.map((_, i) => (i % 5 === 0 ? 0.4 : 0)),
  weather_code: hours.map((_, i) => CODES[Math.floor(i / 24)]),
  cloud_cover: hours.map((_, i) => 45 + ((i * 7) % 50)),
  wind_speed_10m: hours.map((_, i) => r1(2.4 + ((i * 3) % 11) * 0.6)),
  wind_direction_10m: hours.map((_, i) => (i * 29) % 360),
  wind_gusts_10m: hours.map((_, i) => r1(4 + ((i * 5) % 13) * 0.9)),
  visibility: hours.map((_, i) => 12000 + ((i * 3) % 6) * 2500),
  relative_humidity_2m: hours.map((_, i) => 58 + ((i * 11) % 30)),
  dew_point_2m: temp.map((v) => r1(v - 5)),
  pressure_msl: hours.map((_, i) => 1012 + Math.round(Math.sin(i / 9) * 6)),
  uv_index: hours.map((_, i) => {
    const s = Math.sin((((i % 24) - 6) / 12) * Math.PI);
    return s > 0 ? r1(s * 6) : 0;
  }),
};

const daily = {
  time: days,
  weather_code: CODES,
  temperature_2m_max: days.map((_, d) => r1(Math.max(...slice(temp, d)))),
  temperature_2m_min: days.map((_, d) => r1(Math.min(...slice(temp, d)))),
  temperature_2m_mean: days.map((_, d) => r1(mean(slice(temp, d)))),
  precipitation_sum: days.map((_, d) => (d % 3 === 0 ? 0.6 : 0)),
  precipitation_probability_max: PROB,
  uv_index_max: days.map(() => 4.2),
  sunrise: days.map((d) => `${d}T06:47`),
  sunset: days.map((d) => `${d}T17:02`),
  daylight_duration: days.map(() => 37_200),
  moon_phase: days.map((_, d) => r1(((0.78 + d * 0.07) % 1) * 100) / 100),
  moonrise: days.map((d) => `${d}T21:14`),
  moonset: days.map((d) => `${d}T08:36`),
  wind_gusts_10m_max: days.map(() => 9.4),
};

const HERO_TEMP = Math.round(temp[24 + 14]);
const forecastBody = {
  latitude: 31.9955,
  longitude: 118.7446,
  timezone: "Asia/Shanghai",
  current: {
    time: NOW,
    temperature_2m: temp[24 + 14],
    apparent_temperature: r1(temp[24 + 14] - 2),
    relative_humidity_2m: 64,
    precipitation: 0,
    weather_code: 61,
    cloud_cover: 82,
    pressure_msl: 1009,
    wind_speed_10m: 3.6,
    wind_direction_10m: 128,
    wind_gusts_10m: 7.4,
    visibility: 14500,
    is_day: 1,
  },
  hourly,
  daily,
};

/** 六个方块（DataV 的形状：中心是 [lon, lat]，多边形是 [lon, lat] 环）。 */
const SPOTS = [
  ["雨花台区", 31.98, 118.75],
  ["秦淮区", 32.02, 118.79],
  ["鼓楼区", 32.07, 118.77],
  ["建邺区", 31.99, 118.72],
  ["江宁区", 31.93, 118.86],
  ["玄武区", 32.06, 118.82],
];
const square = (lat, lon) => ({
  type: "Polygon",
  coordinates: [
    [
      [lon - 0.045, lat - 0.03],
      [lon + 0.045, lat - 0.03],
      [lon + 0.045, lat + 0.03],
      [lon - 0.045, lat + 0.03],
      [lon - 0.045, lat - 0.03],
    ],
  ],
});
const districtsBody = {
  type: "FeatureCollection",
  features: SPOTS.map(([name, lat, lon], i) => ({
    type: "Feature",
    properties: { adcode: 320100 + i, name, center: [lon, lat], level: "district" },
    geometry: square(lat, lon),
  })),
};
/** 第 i 片：pm2_5 越大，AQI 与 PM2.5 两档色都该不一样（图层切换才测得出差别）。 */
const airAt = (i) => ({
  pm2_5: 15 + i * 18,
  pm10: 30 + i * 22,
  nitrogen_dioxide: 20 + i * 3,
  sulphur_dioxide: 4 + i,
  carbon_monoxide: 400 + i * 40,
  ozone: 60 + i * 6,
  us_aqi: 40 + i * 20,
});
const geocodeBody = {
  results: [
    { id: 1799962, name: "南京", latitude: 32.06, longitude: 118.8, admin1: "江苏省", country: "中国" },
    { id: 1808926, name: "南平", latitude: 26.64, longitude: 118.17, admin1: "福建省", country: "中国" },
  ],
};

// ---------------------------------------------------------------- 桥 + 页面

const env = {
  ...process.env,
  PI_WEB_PORT: String(PORT),
  PI_WEB_STATE: STATE,
  PI_WEB_TUNNEL: "0",
  PI_WEB_HOST: "127.0.0.1",
  PI_WEB_ROOT: path.join(REPO, "web", "dist"),
  PI_AGENT_DIR: AGENT,
  PI_BIN: path.join(REPO, "bridge", "tests", "fixtures", "fake-pi.mjs"),
  FAKE_PI_LOG: PI_LOG,
};
// 从正在跑的桥里跑探针时，环境里带着它自己的 `PI_HOST_LINK` / `PI_WEB_LOOPBACK`：
// 不清掉的话这份丢弃式桥会以为自己是别人的「脑」，去连真壳，一行都起不来。
for (const key of ["PI_HOST_LINK", "PI_HOST_PID", "PI_WEB_LOOPBACK", "PI_WEB_LOOPBACK_TOKEN", "PI_SESSION_ID"]) {
  delete env[key];
}
execFileSync(process.execPath, [DIST, "--passphrase", PASS], { env, stdio: "ignore" });
const bridge = spawn(process.execPath, [DIST], { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe"] });
const bridgeOut = [];
bridge.stdout.on("data", (b) => bridgeOut.push(b.toString()));
bridge.stderr.on("data", (b) => bridgeOut.push(b.toString()));

let browser = null;
try {
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(`${BASE}/healthz`)).ok) break;
    } catch {
      /* 还没起来 */
    }
    await sleep(200);
  }
  const login = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: PASS }),
  });
  const [cookieName, cookieValue] = (login.headers.get("set-cookie") ?? "").split(";")[0].split("=");

  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie: `${cookieName}=${cookieValue}` } });
  const seen = [];
  ws.on("message", (b) => seen.push(JSON.parse(b.toString())));
  await new Promise((r) => ws.on("open", r));
  ws.send(JSON.stringify({ type: "create", cwd: WORK, name: "weather" }));
  let sid = null;
  for (let i = 0; i < 300 && !sid; i++) {
    sid = seen.find((m) => m.type === "session" && m.state?.id)?.state.id ?? null;
    if (!sid) await sleep(100);
  }
  if (!sid) throw new Error(`no session:\n${bridgeOut.join("").slice(-2000)}`);
  // 问卷走 `/api/ask` 要这只进程自己的 loopback 票：脚本化 pi 启动那一行里带着它。
  const piLog = () =>
    fs.existsSync(PI_LOG)
      ? fs
          .readFileSync(PI_LOG, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
  const spawnLine = (id) => piLog().find((l) => l.t === "argv" && (l.argv ?? []).includes(id) && l.loopback);
  for (let i = 0; i < 100 && !spawnLine(sid); i++) await sleep(100);
  const token = spawnLine(sid)?.loopbackToken;
  if (!token) throw new Error("no loopback credential");

  browser = await chromium.launch({ headless: !process.env.PW_HEADFUL });
  const context = await browser.newContext({ viewport: VIEW, locale: "zh-CN", reducedMotion: "reduce" });
  await context.addCookies([{ name: cookieName, value: cookieValue, url: BASE }]);
  // 定位一律失败：无头浏览器里本来也没有位置，钉死之后「选地点」那条路才是确定的。
  await context.addInitScript(() => {
    navigator.geolocation.getCurrentPosition = (_ok, err) =>
      setTimeout(() => err?.({ code: 1, message: "probe: denied" }), 20);
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("page error:", e.message, "\n", e.stack));
  // IP 兜底定位：默认关着（第 2 段要验「定位失败」），最后一段再打开。
  let ipFixOn = false;
  // 有坐标没城市名：坐标能用，但名字换不上，不能把旧名字配新坐标。
  let ipFixNameless = false;
  await page.route("**/api/weather/**", (route) => {
    const url = new URL(route.request().url());
    const kind = url.pathname.split("/").pop();
    if (kind === "forecast") return route.fulfill({ json: forecastBody });
    if (kind === "districts") {
      // 夹具的区县是南京的；福建（南平 118.17°E）故意返回空，用来验「没有边界」那条降级。
      const lon = Number(url.searchParams.get("lon"));
      const blank = Math.abs(lon - 118.17) < 0.4;
      return route.fulfill({ json: blank ? { type: "FeatureCollection", features: [] } : districtsBody });
    }
    if (kind === "geocode") {
      const q = url.searchParams.get("q") ?? "";
      if (q === "没有这个地方") return route.fulfill({ json: { results: [] } });
      if (q === "搜不到") return route.fulfill({ status: 502, json: { error: "probe" } });
      return route.fulfill({ json: geocodeBody });
    }
    if (kind === "reverse") return route.fulfill({ json: { city: "南京", region: "江苏省", locality: "" } });
    if (kind === "locate") {
      return route.fulfill(
        ipFixOn
          ? {
              json: ipFixNameless
                ? { lat: 32.043, lon: 118.784, city: "", region: "" }
                : { lat: 32.043, lon: 118.784, city: "南京市", region: "江苏省" },
            }
          : { status: 502, json: { error: "probe" } },
      );
    }
    if (kind === "air") {
      const points = (url.searchParams.get("points") ?? "").split(";").filter(Boolean);
      return route.fulfill({
        json: points.map((p, i) => {
          const [lat, lon] = p.split(",").map(Number);
          return { latitude: lat, longitude: lon, current: airAt(i) };
        }),
      });
    }
    return route.fulfill({ status: 404, json: { error: "probe" } });
  });
  // 不用 networkidle：页面上有长连接时它可能一直等不到（实测偶发 30s 超时）。
  await page.goto(`${BASE}/#/s/${sid}`, { waitUntil: "domcontentloaded" });
  await page.locator("textarea").first().waitFor({ timeout: 20000 });
  // 全新的 state 上会弹「更新内容」：不关掉会抓住点下去的鼠标。它可能晚一拍才出来，
  // 所以每个交互前都再清一次（Esc 它不认，得点「知道了」）。
  const clearOverlays = async () => {
    for (let i = 0; i < 25; i += 1) {
      const back = page.locator(".whatsnew-back");
      if (!(await back.count())) return true;
      if (i === 0)
        await page
          .locator(".whatsnew-back .btn.primary")
          .first()
          .click({ timeout: 3000 })
          .catch(() => {});
      else await page.keyboard.press("Escape");
      await sleep(200);
    }
    return (await page.locator(".whatsnew-back").count()) === 0;
  };
  await sleep(1200);
  await clearOverlays();

  const dock = page.locator(".wx-dock-btn");
  const win = page.locator(".wx-window");
  const pop = page.locator(".wx-pop:not([hidden])");
  const map = page.locator(".wx-mapview:not([hidden])");
  const heroTemp = page.locator(".wx-hero-temp");
  const isOpen = async () => (await win.count()) > 0 && (await win.first().isVisible());
  const openPanel = async () => {
    await clearOverlays();
    if (await isOpen()) return;
    await dock.first().click();
    await until(isOpen, 5000, "面板打开");
    await until(async () => ((await heroTemp.textContent()) ?? "").includes("°"), 8000, "hero 数据");
  };
  const closePanel = async () => {
    await page.keyboard.press("Escape");
    await until(async () => !(await isOpen()), 5000, "面板关闭");
  };
  // 不传 `animations: "disabled"`：它会把文档的动画时钟冻住，之后所有 transition 停在 t=0
  // （实测浮层 top 永远停在上一档）。无限动画早被 `reducedMotion: "reduce"` 关掉了。
  const shot = (name) => page.screenshot({ path: path.join(OUT, name) });
  /** 浮层自己也有个开场（wx-pop-in）：要量边界就等它停住，否则量到的是演到一半的位置。 */
  const settledBox = async (locator) => {
    await sleep(450);
    let last = "";
    for (let i = 0; i < 30; i += 1) {
      const box = await locator.boundingBox();
      const key = box ? `${box.x},${box.y},${box.width},${box.height}` : "";
      if (key && key === last) return box;
      last = key;
      await sleep(120);
    }
    return locator.boundingBox();
  };
  /** 开场那下弹簧（mac-window-in）演完再量：动画途中的 boundingBox 不是最终尺寸。 */
  const settled = async () => {
    await sleep(800);
    let last = "";
    for (let i = 0; i < 40; i += 1) {
      const box = await win.boundingBox();
      const key = box ? `${box.x},${box.y},${box.width},${box.height}` : "";
      if (key && key === last) return box;
      last = key;
      await sleep(100);
    }
    return win.boundingBox();
  };

  // ---------------------------------------------------------------- 1. 入口

  const dockSeen = await until(async () => (await dock.count()) > 0, 20000, "天气按钮");
  check("「需要你」栏空着时，底部有天气按钮", dockSeen && (await dock.first().isVisible()));
  check("按钮上写着「天气」", ((await dock.first().textContent()) ?? "").includes("天气"));
  check("没取到天气之前按钮上只有图标 + 天气，没有温度", (await dock.locator(".wx-temp").count()) === 0);
  const dockBox = await dock.first().boundingBox();
  const uiScale = await page.evaluate(
    () => Number(getComputedStyle(document.documentElement).getPropertyValue("--ui-scale")) || 1,
  );
  check(
    "按钮是一条 40px 高的横条（不被右栏那格拉高、图标也没撑大）",
    Boolean(dockBox && Math.abs(dockBox.height - 40 * uiScale) <= 2 && dockBox.width > 200),
    JSON.stringify(dockBox),
  );
  await shot("1-dock.png");

  // 起一份问卷：按钮该消失。
  const asked = fetch(`${BASE}/api/ask`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      token,
      tool: "ask_user_question",
      questions: [
        { label: "方向", prompt: "接下来做哪一块？", options: [{ label: "先做天气" }, { label: "先做别的" }] },
      ],
    }),
  }).then((r) => r.json());
  const askSlot = page.locator(".ask-slot").first();
  const askShown = await until(async () => (await page.locator(".ask-slot").count()) > 0, 15000, "问卷");
  check("问卷到了", askShown);
  check("有问卷时按钮消失", await until(async () => (await dock.count()) === 0, 5000, "按钮随问卷消失"));
  await clearOverlays();
  await askSlot.locator(".ask-opt", { hasText: "先做天气" }).click();
  // 单选题点完就答，没有提交按钮；多题才有（这里留一手，免得选项数变了探针跟着坏）。
  if (await askSlot.locator(".ask-foot .btn.primary").count()) await askSlot.locator(".ask-foot .btn.primary").click();
  await Promise.race([asked, sleep(8000)]);
  check("答完问卷按钮回来", await until(async () => (await dock.count()) > 0, 10000, "按钮回来"));

  // 审批卡：同样不该出现按钮。
  const box = page.locator("textarea").first();
  await box.fill("APPROVAL 天气按钮");
  await box.press("Enter");
  const approval = page.locator(".approval").first();
  const approvalShown = await until(async () => (await page.locator(".approval").count()) > 0, 15000, "审批卡");
  check("审批卡到了", approvalShown);
  check(
    "有审批卡时按钮也不出现",
    await until(async () => (await dock.count()) === 0, 5000, "按钮随审批卡消失"),
    `count=${await dock.count()}`,
  );
  if (approvalShown) {
    await approval.locator(".btn.primary").click();
    check("批完按钮回来", await until(async () => (await dock.count()) > 0, 10000, "按钮回来（审批）"));
  }

  // ---------------------------------------------------------------- 2. 开窗与 Esc 逐层

  await dock.first().click();
  const opened = await until(isOpen, 8000, "开窗");
  check("点按钮开出面板", opened);
  const surface = await page.locator(".wx-back").first().getAttribute("data-mac-surface");
  check("是 data-mac-surface=window 的遮罩", surface === "window", String(surface));
  // 左上三颗灯：红/绿是 <button>（只给 i 写尺寸时它们会是方块），三颗必须一样大、都是圆的。
  check("标题栏不再有左上那三颗灯", (await page.locator(".wx-lights").count()) === 0);
  check("右上还有一颗 ✕ 关窗", (await page.locator(".wx-x").count()) === 1);
  const loaded = await until(async () => ((await heroTemp.textContent()) ?? "").includes("°"), 10000, "hero 温度");
  check("hero 显示当前温度", loaded, await heroTemp.textContent());
  const winBox = await settled();
  check(
    "窗口居中",
    Boolean(
      winBox &&
      Math.abs(winBox.x + winBox.width / 2 - VIEW.width / 2) <= 2 &&
      Math.abs(winBox.y + winBox.height / 2 - VIEW.height / 2) <= 2,
    ),
    JSON.stringify(winBox),
  );
  const footText = (await page.locator(".wx-footer").textContent()) ?? "";
  check(
    "页脚有「附近天气」与「数据更新于」",
    footText.includes("附近天气") && footText.includes("数据更新于"),
    footText,
  );
  check(
    "侧栏先给「无法定位，请选一座城市」",
    ((await page.locator(".wx-side").textContent()) ?? "").includes("无法定位"),
  );
  const noteTop = await page.locator(".wx-cities > :first-child").evaluate((node) => node.className);
  check("定位提示在城市卡上面（侧栏顶部）", noteTop.includes("wx-geo-note"), noteTop);
  check(
    "定位失败后光标就在搜索框里",
    await page.evaluate(() => document.activeElement?.classList.contains("wx-q") === true),
  );
  check("hero 用家里那枚图标", (await page.locator(".wx-hero-loc .wx-mini").count()) === 1);
  check(
    "按钮温度与面板 hero 一致",
    (await dock.first().locator(".wx-temp").textContent()) === `${HERO_TEMP}°`,
    `${await dock.first().locator(".wx-temp").textContent()} vs ${HERO_TEMP}°`,
  );
  const cardText = (await page.locator('.wx-city[data-city="0"]').textContent()) ?? "";
  check(
    "城市卡跟着数据更新（温度 / 明天降水 / 今天最高最低）",
    cardText.includes(`${HERO_TEMP}°`) && cardText.includes("降雨") && cardText.includes("最高"),
    cardText.replace(/\s+/g, " ").trim(),
  );
  await shot("2-window.png");

  // Esc 第一层：浮层。
  await page.locator('.wx-card[data-detail="wind"]').focus();
  await page.keyboard.press("Enter");
  const popShown = await until(async () => (await pop.count()) > 0, 5000, "浮层");
  check("卡片聚焦后按 Enter 也能开出浮层", popShown);
  await page.keyboard.press("Escape");
  check("Esc 关浮层、窗口还在", await until(async () => (await pop.count()) === 0, 5000, "浮层关掉"));
  check("关浮层后窗口没跟着关", await isOpen());
  // Esc 第二层：大地图。
  await page.locator('.wx-card[data-detail="map"]').click();
  const mapShown = await until(async () => (await map.count()) > 0, 5000, "大地图");
  check("点空气质量卡开出大地图", mapShown);
  await page.keyboard.press("Escape");
  check(
    "Esc 关大地图、窗口还在",
    (await until(async () => (await map.count()) === 0, 5000, "地图关掉")) && (await isOpen()),
  );
  // Esc 第三层：窗口。
  await page.keyboard.press("Escape");
  check("Esc 关窗口", await until(async () => !(await isOpen()), 5000, "窗口关闭"));

  // ---------------------------------------------------------------- 3. 模块可点

  await openPanel();
  // 宽档：把字号归一，内容区 1008 布局 px ≥ 900 → 宽版（容器查询的上半档）。
  // 字号是 `:root` 上的行内变量（`app.ts` 的 `applyPrefs` 写的），量完要写回原值 ——
  // `removeProperty` 会把应用自己那一份一起删掉。
  const baseZoom = await page.evaluate(
    () => getComputedStyle(document.documentElement).getPropertyValue("--ui-scale").trim() || "1",
  );
  const setZoom = (value) =>
    page.evaluate((scale) => document.documentElement.style.setProperty("--ui-scale", String(scale)), value);
  await setZoom("1");
  await settled();
  const wide = await page.locator(".wx-board").evaluate((node) => {
    const zoom = Number(getComputedStyle(document.getElementById("app")).zoom) || 1;
    const box = document.querySelector(".wx-content").getBoundingClientRect();
    const areas = getComputedStyle(node).gridTemplateAreas.replace(/"/g, "").split(" ").filter(Boolean);
    return {
      cols: getComputedStyle(node).gridTemplateColumns.split(" ").length,
      areas: areas.length,
      content: box.width / zoom,
    };
  });
  // 宽版是 5 条轨道（天气状况横跨 3 格），窄版 2 条、单列 1 条。
  check(
    "内容区 ≥ 900 时是宽版五轨网格",
    wide.cols === 5 && wide.areas === 20 && wide.content >= 900,
    `${wide.cols} 轨 · ${wide.areas} 个区域 · ${Math.round(wide.content)}px · --ui-scale ${wide.uiScale}`,
  );
  await setZoom(baseZoom);
  await sleep(400);

  const cards = page.locator(".wx-card[data-detail]");
  check(
    "仪表盘有 12 张带 data-detail 的卡（11 个模块 + 空气质量地图）",
    (await cards.count()) === 12,
    String(await cards.count()),
  );
  const TITLES = [
    ["wind", "风"],
    ["moon", "月相"],
    ["conditions", "天气状况"],
    ["sunrise", "日出"],
    ["uv", "紫外线指数"],
    ["feels", "体感温度"],
    ["average", "平均"],
    ["precip", "降水"],
    ["visibility", "能见度"],
    ["humidity", "湿度"],
    ["pressure", "气压"],
  ];
  const wrong = [];
  for (const [kind, title] of TITLES) {
    await page.locator(`.wx-card[data-detail="${kind}"]`).click();
    const shown = await until(async () => (await pop.count()) > 0, 5000, `${title} 浮层`);
    const head = shown ? ((await page.locator(".wx-pop-head span").textContent()) ?? "").trim() : "";
    if (!shown || head !== title) wrong.push(`${kind}: ${shown ? head : "没开"}`);
    await page.keyboard.press("Escape");
    await until(async () => (await pop.count()) === 0, 3000, `${title} 浮层关掉`);
  }
  check("11 个模块逐个点开，浮层标题都对得上", wrong.length === 0, wrong.join(" / "));
  await page.locator('.wx-card[data-detail="conditions"]').click();
  await until(async () => (await pop.count()) > 0, 5000, "天气状况浮层");
  await shot("3-popover.png");

  // 分段切换：天气状况的「实际 / 体感」是真的能切（以前是两颗死按钮）。
  await page.locator(".wx-pop .wx-seg button", { hasText: "体感温度" }).click();
  await sleep(250);
  const segNote = ((await page.locator(".wx-pop .wx-note").first().textContent()) ?? "").trim();
  check("天气状况能切到「体感温度」", segNote === "体感温度。", segNote);
  await page.locator(".wx-pop .wx-seg button", { hasText: "实际气温" }).click();
  await sleep(250);

  // 日出浮层：五条时间行（规格「太阳弧 + 五条时间行」）。
  await page.keyboard.press("Escape");
  await page.locator('.wx-card[data-detail="sunrise"]').click();
  await until(async () => (await pop.count()) > 0, 5000, "日出浮层");
  const sunRows = await page.locator(".wx-pop .wx-row").count();
  check("日出浮层有五行数据", sunRows === 5, String(sunRows));
  await page.keyboard.press("Escape");

  // 平均浮层：「气温 / 降水」也是真的能切。
  await page.locator('.wx-card[data-detail="average"]').click();
  await until(async () => (await pop.count()) > 0, 5000, "平均浮层");
  const avgTemp = (await page.locator(".wx-pop .wx-big b").first().textContent()) ?? "";
  await page.locator('.wx-pop [data-seg="precip"]').click();
  await sleep(250);
  const avgWet = (await page.locator(".wx-pop .wx-big b").first().textContent()) ?? "";
  check("平均能切到「降水」", avgWet.includes("毫米") && avgWet !== avgTemp, `${avgTemp} → ${avgWet}`);
  await page.keyboard.press("Escape");

  await page.locator('.wx-card[data-detail="conditions"]').click();
  await until(async () => (await pop.count()) > 0, 5000, "天气状况浮层");

  // 周条换天：留在「天气状况」，大数值与日期都要换。
  const bigOf = async () => ((await page.locator(".wx-pop .wx-big b").first().textContent()) ?? "").trim();
  const dateOf = async () => ((await page.locator(".wx-datenav > span").textContent()) ?? "").trim();
  const big0 = await bigOf();
  const date0 = await dateOf();
  const otherDay = page.locator(".wx-pop .wx-wd:not(.on)").nth(2);
  const otherIso = days[Number(await otherDay.getAttribute("data-wd"))];
  await otherDay.click();
  await sleep(250);
  const headAfter = ((await page.locator(".wx-pop-head span").textContent()) ?? "").trim();
  const dateAfter = await dateOf();
  check("周条换天：还是「天气状况」", headAfter === "天气状况", headAfter);
  check(
    "周条换天：日期换到那一天",
    dateAfter !== date0 && dateAfter.includes(`${Number(otherIso.slice(8))}日`),
    `${date0} → ${dateAfter}`,
  );
  check("周条换天：大数值跟着换", (await bigOf()) !== big0, `${big0} → ${await bigOf()}`);

  // ‹ › 前后一天。
  const beforeNav = await dateOf();
  await page.locator(".wx-pop [data-nav='1']").click();
  await sleep(250);
  check("› 前进一天", (await dateOf()) !== beforeNav, `${beforeNav} → ${await dateOf()}`);
  const beforeBack = await dateOf();
  await page.locator(".wx-pop [data-nav='-1']").click();
  await sleep(250);
  check("‹ 退回一天", (await dateOf()) === beforeNav && beforeBack !== beforeNav);
  await page.keyboard.press("Escape");

  // 10 天列表：点哪一行就是那一天。
  const rows = page.locator(".wx-day");
  check("10 天列表有 10 行（从今天起）", (await rows.count()) === 10, String(await rows.count()));
  await page.locator('.wx-day[data-day="6"]').scrollIntoViewIfNeeded();
  await page.locator('.wx-day[data-day="6"]').click();
  await until(async () => (await pop.count()) > 0, 5000, "第 6 天浮层");
  const dayHead = ((await page.locator(".wx-pop-head span").textContent()) ?? "").trim();
  const dayDate = await dateOf();
  check(
    "点 10 天列表第 6 行进那一天",
    dayHead === "天气状况" && dayDate.includes(`${Number(days[6].slice(8))}日`),
    `${dayHead} · ${dayDate}`,
  );
  await page.keyboard.press("Escape");

  // ---------------------------------------------------------------- 3b. 城市栏（搜索 / 删除 / 拖排序）

  const cardsText = async () =>
    page.locator(".wx-city").evaluateAll((nodes) => nodes.map((n) => n.querySelector("b")?.textContent ?? ""));
  const mineCard = page.locator('.wx-city[data-city="0"]');
  check(
    "「我的位置」是第一条、没有删除键",
    (await cardsText())[0] === "雨花台区" && (await mineCard.locator(".wx-city-del").count()) === 0,
  );

  // 搜索 → 命中 → 加一张卡并切过去。
  const query = page.locator(".wx-q");
  await query.fill("南京");
  const hitShown = await until(async () => (await page.locator(".wx-hit").count()) > 0, 6000, "搜索命中");
  check("打字后出搜索命中", hitShown, String(await page.locator(".wx-hit").count()));
  await page.locator(".wx-hit", { hasText: "南京" }).first().click();
  const added = await until(async () => (await page.locator(".wx-city").count()) === 2, 6000, "加城市");
  const names = await cardsText();
  check("点命中加了一张城市卡", added && names[1] === "南京", names.join(" / "));
  check(
    "加完就切过去（卡片 on + hero 城市名）",
    (await page.locator(".wx-city.on").first().locator("b").textContent()) === "南京",
  );
  check(
    "hero 跟着换成新城市",
    ((await page.locator(".wx-hero-loc").textContent()) ?? "").includes("南京"),
    await page.locator(".wx-hero-loc").textContent(),
  );
  check("搜索框清空、命中收起", (await query.inputValue()) === "" && (await page.locator(".wx-hit").count()) === 0);

  // 搜索的三种「没有结果」以前都是一片空白：现在每种都说一句。
  await query.fill("没有这个地方");
  check(
    "零结果会说「没搜到」",
    await until(
      async () => ((await page.locator(".wx-hit-note").first().textContent()) ?? "").includes("没搜到"),
      6000,
      "零结果提示",
    ),
  );
  await query.fill("搜不到");
  check(
    "请求失败会说「搜索失败」",
    await until(
      async () => ((await page.locator(".wx-hit-note").first().textContent()) ?? "").includes("搜索失败"),
      6000,
      "失败提示",
    ),
  );
  await query.fill("");
  await until(async () => (await page.locator(".wx-hit-note").count()) === 0, 4000, "状态行收起");

  // 再加一座，留着测拖排序。
  await query.fill("南平");
  await until(async () => (await page.locator(".wx-hit").count()) > 0, 6000, "第二次命中");
  await page.locator(".wx-hit", { hasText: "南平" }).first().click();
  await until(async () => (await page.locator(".wx-city").count()) === 3, 6000, "第三张卡");

  // 拖排序：把最后一张拖到第 2 位。
  const before = await cardsText();
  await page.locator('.wx-city[data-city="2"]').dragTo(page.locator('.wx-city[data-city="1"]'));
  const moved = await until(async () => (await cardsText()).join() !== before.join(), 5000, "拖排序");
  const after = await cardsText();
  check(
    "拖到第 2 位（我的位置留在第一条）",
    moved && after[0] === "雨花台区" && after[1] === "南平",
    after.join(" / "),
  );

  // 「我的位置」拖不动。
  const pinned = await cardsText();
  await page
    .locator('.wx-city[data-city="0"]')
    .dragTo(page.locator('.wx-city[data-city="2"]'))
    .catch(() => {});
  await sleep(400);
  check("「我的位置」拖不走", (await cardsText()).join() === pinned.join());

  // 删除：删掉刚加的那张。
  const target = page.locator(".wx-city").last();
  const lastName = await target.locator("b").textContent();
  await target.hover();
  await target.locator(".wx-city-del").click();
  const removed = await until(async () => (await page.locator(".wx-city").count()) === 2, 6000, "删城市");
  check("删掉一张城市卡", removed && !(await cardsText()).includes(lastName), (await cardsText()).join(" / "));

  // 列表进了 localStorage（下次打开还在）。
  // 没有区县边界的城市（夹具里福建返回空 features）：大地图仍要能开，给城市点 + 一句话。
  await page.locator('.wx-city[data-city="1"]').click();
  await until(
    async () => ((await page.locator(".wx-hero-loc").textContent()) ?? "").includes("南平"),
    6000,
    "切到南平",
  );
  const noBoundary = await until(
    async () => (await page.locator('.wx-card[data-detail="map"] .wx-map-empty').count()) > 0,
    8000,
    "空地图卡片",
  );
  check("没有边界的城市，卡上写「这里还没有区县边界」", noBoundary);
  if (noBoundary) {
    await page.locator('.wx-card[data-detail="map"]').click();
    check(
      "这种城市大地图也能开（不是点不动）",
      await until(async () => (await map.locator(".wx-map-blank").count()) > 0, 5000, "空大地图"),
    );
    check(
      "空大地图给城市点 + 提示",
      (await page.locator(".wx-map-blank .wx-map-pin b").textContent()) === "南平" &&
        ((await page.locator(".wx-map-blank p").textContent()) ?? "").includes("还没有区县边界"),
    );
    await page.keyboard.press("Escape");
  }

  // 切回「我的位置」：顺手验「回切已取过的城市」当场就有数据（以前会卡在「正在取天气…」）。
  await page.locator('.wx-city[data-city="0"]').click();
  check(
    "切回已取过的城市：当场有数据，不是骨架",
    await until(
      async () =>
        ((await page.locator(".wx-hero-loc").textContent()) ?? "").includes("雨花台区") &&
        ((await heroTemp.textContent()) ?? "").includes("°"),
      4000,
      "切回城市",
    ),
    await page.locator(".wx-hero-loc").textContent(),
  );

  const stored = await page.evaluate(() => localStorage.getItem("pi.weather.cities") ?? "");
  check("城市列表存进 pi.weather.cities", stored.includes("南平") || stored.includes("句容"), stored.slice(0, 120));

  // ---------------------------------------------------------------- 4. 大地图

  await page.locator('.wx-card[data-detail="map"]').click();
  const mapReady = await until(async () => (await map.count()) > 0, 5000, "大地图");
  check("空气质量卡开出大地图", mapReady);
  const mapPaths = page.locator(".wx-mapview path.wx-district");
  check("区县多边形按夹具画了 6 片", (await mapPaths.count()) === 6, String(await mapPaths.count()));
  const fillOf = async () => mapPaths.first().getAttribute("fill");
  const fillAqi = await fillOf();
  await page.locator('[data-zoom="1"]').click();
  await sleep(200);
  check("放大后多边形个数不变", (await mapPaths.count()) === 6);
  check(
    "放大真的生效（transform 里的 scale > 1）",
    /scale\(1\.[1-9]|scale\([2-3]/.test(
      (await page.locator(".wx-mapview svg g").first().getAttribute("transform")) ?? "",
    ),
  );
  await page.locator('[data-layer="pm25"]').click();
  await sleep(200);
  const fillPm = await fillOf();
  check("AQI / PM2.5 切换改变填充色", fillAqi !== fillPm, `${fillAqi} → ${fillPm}`);
  check("图例跟着写成 PM2.5", ((await page.locator(".wx-map-legend span").textContent()) ?? "").includes("PM2.5"));
  check("读数卡给最近区县的 AQI", (await page.locator(".wx-map-readout b").count()) === 1);
  await shot("4-map.png");
  await page.locator("[data-map-close]").click();
  check("左上 ✕ 退出大地图", await until(async () => (await map.count()) === 0, 5000, "地图关掉"));

  // ---------------------------------------------------------------- 5. 字号 150%

  // 字号写在 `:root` 上（跟 `app.ts` 的 `applyPrefs` 一样）：`--vh1` / `--vw1` 也在那儿按它除，
  // 只改 `#app` 上的话 zoom 变了、这两只尺子还是旧倍率，量出来会比真实大一圈。
  await closePanel();
  await setZoom("1.5");
  await sleep(300);
  await openPanel();
  const zBox = await settled();
  check(
    "字号 150%：窗口不出屏",
    Boolean(
      zBox &&
      zBox.x >= -1 &&
      zBox.y >= -1 &&
      zBox.x + zBox.width <= VIEW.width + 1 &&
      zBox.y + zBox.height <= VIEW.height + 1,
    ),
    JSON.stringify(zBox),
  );
  await page
    .locator(".wx-scroll")
    .first()
    .evaluate((node) => node.scrollTo(0, node.scrollHeight));
  await sleep(200);
  const contentBox = await page.locator(".wx-content").boundingBox();
  const footBox = await page.locator(".wx-footer").boundingBox();
  check(
    "字号 150%：底栏不出窗口",
    Boolean(contentBox && footBox && footBox.y + footBox.height <= contentBox.y + contentBox.height + 1),
    JSON.stringify({ contentBox, footBox }),
  );
  await page.locator('.wx-card[data-detail="wind"]').scrollIntoViewIfNeeded();
  await page.locator('.wx-card[data-detail="wind"]').click();
  const zPop = await until(async () => (await pop.count()) > 0, 5000, "150% 浮层");
  const popBox = await settledBox(page.locator(".wx-pop-inner"));
  check(
    "字号 150%：浮层不越出内容区",
    Boolean(
      zPop &&
      popBox &&
      contentBox &&
      popBox.x >= contentBox.x - 1 &&
      popBox.y >= contentBox.y - 1 &&
      popBox.x + popBox.width <= contentBox.x + contentBox.width + 1 &&
      popBox.y + popBox.height <= contentBox.y + contentBox.height + 1,
    ),
    JSON.stringify({ popBox, contentBox }),
  );
  await shot("5-zoom150.png");
  await page.keyboard.press("Escape");
  await setZoom(baseZoom);
  await sleep(300);

  // ---------------------------------------------------------------- 6. 窄窗 900

  // `@container` 判的是**布局** px（除过 zoom 之后的面板宽）：默认 125% 字号下 900 的视口
  // 只剩 459px 内容区，本来就该是单列。这一段的「900 两列」说的是布局宽，所以先把字号归一。
  await setZoom("1");
  await page.setViewportSize(NARROW);
  await sleep(300);
  await openPanel();
  await settled();
  const narrowInfo = await page
    .locator(".wx-board")
    .first()
    .evaluate((node) => {
      const zoom = Number(getComputedStyle(document.getElementById("app")).zoom) || 1;
      const box = document.querySelector(".wx-content").getBoundingClientRect();
      return {
        cols: getComputedStyle(node).gridTemplateColumns.split(" ").filter(Boolean).length,
        content: Math.round(box.width / zoom),
        side: Math.round((document.querySelector(".wx-side")?.getBoundingClientRect().width ?? 0) / zoom),
        body: getComputedStyle(document.querySelector(".wx-body")).gridTemplateColumns,
        winW: Math.round((document.querySelector(".wx-window")?.getBoundingClientRect().width ?? 0) / zoom),
        uiScale: getComputedStyle(document.documentElement).getPropertyValue("--ui-scale").trim(),
      };
    });
  check("窄窗 900：两列", narrowInfo.cols === 2, JSON.stringify(narrowInfo));
  const narrowBox = await settled();
  check(
    "窄窗 900：窗口铺满（规格「窄屏铺满」）",
    Boolean(narrowBox && narrowBox.x <= 0.5 && narrowBox.y <= 0.5 && narrowBox.width >= NARROW.width - 1),
    JSON.stringify(narrowBox),
  );
  const squashed = await page
    .locator(".wx-card")
    .evaluateAll((nodes) =>
      nodes
        .filter((n) => n.scrollHeight > n.clientHeight + 1)
        .map((n) => `${n.className}: ${n.scrollHeight}>${n.clientHeight}`),
    );
  check("窄窗 900：卡片不塌陷（内容装得下）", squashed.length === 0, squashed.join(" / "));
  const canScroll = await page
    .locator(".wx-scroll")
    .first()
    .evaluate((node) => node.scrollHeight > node.clientHeight + 1);
  check("窄窗 900：内容区可滚", canScroll);
  await shot("6-narrow900.png");
  await page.locator(".wx-x").click();
  check("点 ✕ 关窗", await until(async () => !(await isOpen()), 5000, "✕ 关窗"));
  await setZoom(baseZoom);

  // ---------------------------------------------------------------- 7. IP 兜底定位

  // 浏览器定位在这台网络里可能永远回不来（Chromium 走 Google 的网络定位，连不上就只会
  // timeout）。这时桥按出口 IP 粗定到城市，面板不该再挂一道「无法定位」。
  ipFixOn = true;
  ipFixNameless = true;
  await setZoom("1");
  await page.setViewportSize(VIEW);
  // 有坐标但没城市名：宁可退成「选一座城市」，也不能把旧名字配上新坐标。
  await openPanel();
  const noteBack = await until(async () => (await page.locator(".wx-geo-note").count()) >= 1, 5000, "定位提示");
  check("没城市名的 IP 结果仍给「无法定位」提示", noteBack);
  const keptText = (await page.locator('.wx-city[data-city="0"]').textContent()) ?? "";
  check(
    "没城市名就不改我的位置（名字与数据不错配）",
    keptText.includes("雨花台区"),
    keptText.replace(/\s+/g, " ").trim(),
  );
  await page.locator(".wx-x").click();
  await until(async () => !(await isOpen()), 5000, "关窗");
  ipFixNameless = false;
  await openPanel();
  check("IP 兜底后不再显示「无法定位」", (await page.locator(".wx-geo-note").count()) === 0);
  const mineText = (await page.locator('.wx-city[data-city="0"]').textContent()) ?? "";
  check(
    "我的位置换成 IP 定的城市",
    mineText.includes("南京市") && mineText.includes("江苏省"),
    mineText.replace(/\s+/g, " ").trim(),
  );
  check(
    "有兜底定位就不抢搜索框焦点",
    await page.evaluate(() => document.activeElement?.classList.contains("wx-q") !== true),
  );
  await shot("7-ip-locate.png");
  await page.locator(".wx-x").click();
  await until(async () => !(await isOpen()), 5000, "关窗");
  await setZoom(baseZoom);

  ws.close();
} catch (err) {
  console.error(bridgeOut.join("").slice(-4000));
  check(`unexpected: ${err?.message ?? String(err)}`, false);
} finally {
  await browser?.close();
  bridge.kill();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed · shots in ${OUT}`);
  if (failed) process.exitCode = 1;
}
