/**
 * Probe: 台前调度缩略卡与左栏「正在工作」行按工作区加左侧色条（#1061）。
 *
 * 起一个假桥（只发事件、不点桥，html 从 web/dist 静态服务；不碰 ~/.pi/agent），5 个 owned 会话进「正在工作」：
 *   同一 cwd 两个会话（/proj/alpha → s-a1 / s-a2）+ /proj/beta（s-b1，挂问卷）+ /proj/gamma（s-c1）
 *   + cwd 为空的「未分组」会话（s-u1）；另有一个 owned:false 的 s-off（cwd 也在 /proj/beta，不在 live）。
 *   四个工作区哈希后分别落到绿 / 橙 / 石墨 / 黄（夹具先自检四色互不相同、未分组落黄）。
 * 独立期望值：探针自己复刻 wsAccent() 的 FNV-1a，调色板直接 import web/src/palette.ts（不另抄一份），
 *   不读被测元素上的 --ws-color；主题的 --panel / --line / --line-soft 从根元素 token 取，
 *   混色用探针自己的通道换算（±2 舍入容差）。
 *
 * 台前调度（localStorage pi.stage=1，#/s/s-a1）：
 *   1. 排序保持急迫优先（挂问卷的 s-b1 排第一）；5 张卡顺序 s-b1, s-a1, s-a2, s-c1, s-u1；
 *      待回答徽标仍在，会话名 / 工作区名文字不变（未分组卡第二行写「未分组」）。
 *   2. 每张卡根节点 --ws-color 正确：同工作区两张卡同色、不同工作区异色，未分组等于 wsColor("") 黄。
 *   3. 普通卡：卡面 = 主题 --panel、描边 = --line-soft；::before 是 4px 满高色条、左缘贴边、背景 = --ws-color、不挡点击。
 *   4. 当前卡：18% 工作区色混 --panel 淡底 + 70% 工作区色混 --line 描边，色条仍 4px 不变；高 108（普通卡 86）。
 *   5. 三套主题（mac-light / mac-dark / mac-midnight）下色条仍是工作区色、普通卡底跟着各主题 --panel 变、
 *      当前卡混色按各主题 --panel / --line 算对。
 *   6. 当前会话不在 live（owned:false 的 s-off，#/s/s-off）：合成当前卡仍按它真实工作区取色（橙，不是未分组黄），
 *      第二行工作区名仍是 beta，18% 淡底 + 70% 同色描边同样成立。
 * 常态左栏（localStorage pi.stage=0，#/s/s-a1）：
 *   7. .live-card 同样 --ws-color 正确（含未分组黄）、::before 4px 满高色条、普通行中性底（--panel / --line）。
 *   8. 当前行：18% 淡底 + 70% 同色描边，boxShadow 不再有原强调色 inset 左条；hover 不盖掉当前行样式。
 *   9. 三套主题下同样成立；点另一行仍能切到对应会话（当前行跟着换）。
 *
 * Run: npm run build:web && node probes/workspace-color-bar.mjs
 * 端口自动分配（PI_WEB_PORT 可覆盖）。
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { freePort } from "../tools/free-port.mjs";
import { DIST, scratch, wsWrapper } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";
import { MAC_ACCENTS, MAC_ACCENT_IDS } from "../web/src/palette.ts";

const { chromium } = await loadPlaywright();
const wsMod = await import(pathToFileURL(wsWrapper()).href);
const { WebSocketServer } = wsMod;

const PORT = Number(process.env.PI_WEB_PORT ?? (await freePort()));
const OUT = scratch("workspace-color-bar");
const BASE = `http://127.0.0.1:${PORT}`;
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const assert = (cond, msg) => {
  if (!cond) {
    console.error("FAIL:", msg);
    process.exitCode = 1;
    throw new Error(msg);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await sleep(100);
  }
  throw new Error(`timeout waiting for ${what}`);
};

// ---------------------------------------------------------------- 独立期望值
/** 与 web/src/nowchip.ts 的 wsAccent 同一套 FNV-1a；调色板直接读 palette.ts，探针不另抄八色表。 */
function wsHex(groupId) {
  let h = 0x811c9dc5;
  for (let i = 0; i < groupId.length; i += 1) {
    h ^= groupId.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return MAC_ACCENTS[MAC_ACCENT_IDS[(h >>> 0) % MAC_ACCENT_IDS.length]].accent;
}

function parseColor(str) {
  const s = String(str ?? "").trim();
  let m = /^#([0-9a-f]{6})$/i.exec(s);
  if (m) {
    const n = Number.parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  m = /^#([0-9a-f]{3})$/i.exec(s);
  if (m) return [...m[1]].map((ch) => Number.parseInt(ch + ch, 16));
  m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(s);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
  m = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/i.exec(s);
  if (m) return [Number(m[1]) * 255, Number(m[2]) * 255, Number(m[3]) * 255];
  return null;
}
const mustColor = (str, what) => {
  const c = parseColor(str);
  assert(c, `${what}：解析不了颜色 ${JSON.stringify(str)}`);
  return c;
};
/** 两色在每通道容差内相等（color-mix 的计算值可能 ±1~2 舍入）。 */
const rgbNear = (a, b, tol = 2) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
/** 独立换算 color-mix(in srgb, a pctA%, b)：按通道线性插值。 */
const mix = (a, b, pctA) => a.map((v, i) => (v * pctA + b[i] * (100 - pctA)) / 100);
const fmt = (rgb) => `rgb(${rgb.map((v) => Math.round(v)).join(",")})`;

// ---------------------------------------------------------------- 夹具
const cwdA = "/proj/alpha";
const cwdB = "/proj/beta";
const cwdC = "/proj/gamma";
{
  const uniq = new Set([cwdA, cwdB, cwdC, ""].map(wsHex));
  assert(uniq.size === 4, `夹具自检：三个目录与未分组哈希色必须互不相同（${[...uniq].join(",")}）`);
  assert(wsHex("").toLowerCase() === "#ffd60a", `夹具自检：未分组应落到黄色 #ffd60a，实际 ${wsHex("")}`);
}
const now = Date.now();
const base = {
  owned: true,
  origin: "disk",
  file: null,
  preview: "",
  locked: false,
  done: false,
  running: true,
  approvals: 0,
  asks: 0,
};
const SESSIONS = [
  { ...base, id: "s-a1", name: "正在跑的甲", cwd: cwdA, updatedAt: now - 1000 },
  { ...base, id: "s-a2", name: "同组的乙", cwd: cwdA, updatedAt: now - 2000 },
  { ...base, id: "s-b1", name: "等你回答的丙", cwd: cwdB, updatedAt: now - 3000 },
  { ...base, id: "s-c1", name: "另一组的丁", cwd: cwdC, updatedAt: now - 4000 },
  { ...base, id: "s-u1", name: "未分组的事", cwd: "", updatedAt: now - 5000 },
  { ...base, id: "s-off", name: "锁在终端的戊", cwd: cwdB, owned: false, updatedAt: now - 6000 },
];
const wsOf = {
  "s-a1": wsHex(cwdA),
  "s-a2": wsHex(cwdA),
  "s-b1": wsHex(cwdB),
  "s-c1": wsHex(cwdC),
  "s-u1": wsHex(""),
  "s-off": wsHex(cwdB),
};
const TUNNEL = { status: "off", url: null, error: null, updatedAt: now };
const ASK = {
  id: "ask_probe_color",
  sessionId: "s-b1",
  sessionName: "等你回答的丙",
  createdAt: now,
  questions: [
    {
      id: "q1",
      label: "Q1",
      prompt: "这题怎么选？",
      options: [
        { value: "a", label: "甲" },
        { value: "b", label: "乙" },
      ],
      allowOther: true,
    },
  ],
};
const pendingBox = Object.fromEntries(SESSIONS.map((s) => [s.id, { approvals: [], asks: [] }]));
let sock = null;
const send = (msg) => sock && sock.readyState === 1 && sock.send(JSON.stringify(msg));
const snapshot = (id) => {
  const s = SESSIONS.find((x) => x.id === id);
  const box = pendingBox[id] ?? { approvals: [], asks: [] };
  return {
    type: "session",
    sessionId: id,
    state: { ...s, approvals: box.approvals.length, asks: box.asks.length },
    items: [{ kind: "user", id: "u1", text: "先看看这个。" }],
    approvals: box.approvals,
    asks: box.asks,
    budget: null,
  };
};

const MIME = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".json": "application/json",
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", BASE);
  if (url.pathname === "/healthz") return res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
  if (url.pathname === "/api/login" && req.method === "POST") {
    res.writeHead(200, {
      "content-type": "application/json",
      "set-cookie": "pwc=probe; Path=/; HttpOnly; SameSite=Lax",
    });
    return res.end('{"ok":true}');
  }
  if (url.pathname === "/api/me") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(
      JSON.stringify({
        version: "probe",
        pi: "probe",
        public: false,
        tunnel: TUNNEL,
        pushKey: null,
        pushCount: 0,
        sessionsRoot: "probe",
      }),
    );
  }
  const rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\//, "");
  const file = path.join(DIST, rel);
  if (!path.resolve(file).startsWith(path.resolve(DIST)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { "content-type": "text/plain" }).end("nope");
    return;
  }
  res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});

const wss = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
  if (!(req.url ?? "").startsWith("/ws")) {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
});
wss.on("connection", (ws) => {
  sock = ws;
  ws.on("close", () => {
    if (sock === ws) sock = null;
  });
  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (msg.type === "subscribe") {
      send(snapshot(String(msg.sessionId)));
    }
  });
  send({
    type: "hello",
    me: {
      version: "probe",
      pi: "probe",
      public: false,
      tunnel: TUNNEL,
      pushKey: null,
      pushCount: 0,
      sessionsRoot: "probe",
    },
    sessions: SESSIONS.map((s) => ({ ...s })),
    manage: { pin: SESSIONS.map((s) => s.id), order: [], archived: [] },
    trash: [],
    tunnel: TUNNEL,
  });
});

await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
log("fake bridge on", BASE);

// ---------------------------------------------------------------- 页面读取助手
/** 读根元素上的主题 token（--panel / --line / --line-soft），混色期望值由探针自己算。 */
async function readTokens(page) {
  return page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    return {
      panel: cs.getPropertyValue("--panel").trim(),
      line: cs.getPropertyValue("--line").trim(),
      lineSoft: cs.getPropertyValue("--line-soft").trim(),
    };
  });
}

async function setTheme(page, theme) {
  await page.evaluate((t) => {
    document.documentElement.dataset.theme = t;
  }, theme);
  // .live-card 的底色 / 描边有 --dur-1 过渡：等它跑完再量，别量到中间帧。
  await sleep(400);
}

/** 读一张卡 / 一行的计算样式：自身底色 / 描边 / 阴影 / 高 / --ws-color，以及 ::before 色条。 */
async function readEl(page, selector) {
  return page.locator(selector).evaluate((el) => {
    const cs = getComputedStyle(el);
    const b = getComputedStyle(el, "::before");
    return {
      ws: cs.getPropertyValue("--ws-color").trim(),
      bg: cs.backgroundColor,
      border: cs.borderTopColor,
      shadow: cs.boxShadow,
      height: el.offsetHeight,
      clientHeight: el.clientHeight,
      active: el.classList.contains("active"),
      before: {
        content: b.content,
        width: b.width,
        height: b.height,
        left: b.left,
        bg: b.backgroundColor,
        pe: b.pointerEvents,
      },
    };
  });
}

/** 断言 4px 满高、贴左缘、背景等于该工作区色、不挡点击的 ::before 色条。 */
function checkBar(st, label) {
  const ws = mustColor(wsOf[label], `${label} 期望工作区色`);
  assert(st.before.content !== "none", `${label}：缺少 ::before 色条（content=${st.before.content}）`);
  assert(st.before.width === "4px", `${label}：色条宽应为 4px，实际 ${st.before.width}`);
  const barRgb = mustColor(st.before.bg, `${label} 色条背景`);
  assert(rgbNear(barRgb, ws, 0), `${label}：色条颜色应为工作区色 ${fmt(ws)}，实际 ${fmt(barRgb)}`);
  assert(parseFloat(st.before.left) === 0, `${label}：色条应贴左缘（left=0），实际 ${st.before.left}`);
  const barH = parseFloat(st.before.height);
  assert(
    Number.isFinite(barH) && Math.abs(barH - st.clientHeight) <= 1,
    `${label}：色条应满高（内高 ${st.clientHeight}px，色条 ${st.before.height}）`,
  );
  assert(st.before.pe === "none", `${label}：色条应 pointer-events: none，实际 ${st.before.pe}`);
}

/** 断言普通卡 / 普通行的中性底 + 中性描边。 */
function checkNeutral(st, tokens, label, borderToken) {
  const panel = mustColor(tokens.panel, `${label} 主题 --panel`);
  const line = mustColor(tokens[borderToken], `${label} 主题 ${borderToken}`);
  const bg = mustColor(st.bg, `${label} 背景`);
  const border = mustColor(st.border, `${label} 描边`);
  assert(rgbNear(bg, panel, 0), `${label}：普通卡面应是中性 --panel ${fmt(panel)}，实际 ${fmt(bg)}`);
  assert(rgbNear(border, line, 0), `${label}：普通描边应是 ${borderToken} ${fmt(line)}，实际 ${fmt(border)}`);
}

/** 断言当前卡 / 当前行的 18% 淡底 + 70% 同色描边。`where` 只用于报错定位。 */
function checkActive(st, tokens, id, where = id) {
  const ws = mustColor(wsOf[id], `${where} 期望工作区色`);
  const panel = mustColor(tokens.panel, `${where} 主题 --panel`);
  const line = mustColor(tokens.line, `${where} 主题 --line`);
  const wantBg = mix(ws, panel, 18);
  const wantBorder = mix(ws, line, 70);
  const bg = mustColor(st.bg, `${where} 背景`);
  const border = mustColor(st.border, `${where} 描边`);
  assert(rgbNear(bg, wantBg, 2), `${where}：当前卡底应是 18% 工作区色混 --panel ${fmt(wantBg)}，实际 ${fmt(bg)}`);
  assert(
    rgbNear(border, wantBorder, 2),
    `${where}：当前卡描边应是 70% 工作区色混 --line ${fmt(wantBorder)}，实际 ${fmt(border)}`,
  );
}

async function checkWsAttr(st, label) {
  assert(st.ws !== "", `${label}：根节点缺少 --ws-color 自定义属性`);
  const got = mustColor(st.ws, `${label} --ws-color`);
  const want = mustColor(wsOf[label], `${label} 期望工作区色`);
  assert(rgbNear(got, want, 0), `${label}：--ws-color 应为工作区色 ${fmt(want)}，实际 ${fmt(got)}`);
}

/** 正在工作 / 缩略条里 owned 的 5 张卡（跨 4 个工作区，含未分组）。 */
const rowIds = ["s-a1", "s-a2", "s-b1", "s-c1", "s-u1"];

// ---------------------------------------------------------------- 浏览器断言
let browser;
try {
  browser = await chromium.launch();

  // ===== 台前调度 =====
  const stageCtx = await browser.newContext({ viewport: { width: 1600, height: 900 }, locale: "zh-CN" });
  await stageCtx.addInitScript(() => localStorage.setItem("pi.stage", "1"));
  const page = await stageCtx.newPage();
  page.on("pageerror", (e) => log("page error:", e.message));
  await page.goto(`${BASE}/#/s/s-a1`, { waitUntil: "networkidle" });
  await until(async () => (await page.locator(".stage-thumb").count()) === 5, 8000, "5 stage thumbs");

  // 给 s-b1 挂问卷：它应排到最前，且待回答徽标仍在。
  pendingBox["s-b1"].asks = [{ ...ASK }];
  send({ type: "ask.add", sessionId: "s-b1", ask: ASK, tool: "question", toolCallId: "t-stage" });
  await until(
    async () => {
      const b = page.locator('.stage-thumb[data-id="s-b1"] .stage-thumb-badge');
      return (await b.count()) > 0 && (await b.first().innerText()).trim() === "待回答";
    },
    5000,
    "s-b1 待回答徽标",
  );
  await sleep(600);

  // 1. 排序保持急迫优先（s-b1 第一），徽标可见；会话名 / 工作区名文字不变（含未分组卡）。
  {
    const ids = await page.$$eval(".stage-thumb", (els) => els.map((e) => e.dataset.id));
    assert(ids.join(",") === "s-b1,s-a1,s-a2,s-c1,s-u1", `缩略卡顺序应保持急迫优先，实际 ${ids.join(",")}`);
    const badge = page.locator('.stage-thumb[data-id="s-b1"] .stage-thumb-badge');
    assert((await badge.innerText()).trim() === "待回答", "待回答徽标文案应保持「待回答」");
    assert(await badge.isVisible(), "待回答徽标应仍可见");
    const labelOf = async (id) => {
      const name = (await page.locator(`.stage-thumb[data-id="${id}"] .stage-thumb-name`).innerText()).trim();
      const ws = (await page.locator(`.stage-thumb[data-id="${id}"] .stage-thumb-ws`).innerText()).trim();
      return `${ws}/${name}`;
    };
    const labels = { a1: await labelOf("s-a1"), b1: await labelOf("s-b1"), u1: await labelOf("s-u1") };
    assert(labels.a1 === "alpha/正在跑的甲", `s-a1 卡片文字应保持 alpha/正在跑的甲，实际 ${labels.a1}`);
    assert(labels.b1 === "beta/等你回答的丙", `s-b1 卡片文字应保持 beta/等你回答的丙，实际 ${labels.b1}`);
    assert(labels.u1 === "未分组/未分组的事", `未分组卡文字应为 未分组/未分组的事，实际 ${labels.u1}`);
    log("1 OK 排序急迫优先、待回答徽标仍在、卡片文字未变（未分组卡写「未分组」）");
  }

  let stageStyles = {};
  for (const id of rowIds) stageStyles[id] = await readEl(page, `.stage-thumb[data-id="${id}"]`);
  let tokens = await readTokens(page);

  // 2. --ws-color 正确：同工作区同色、不同工作区异色，未分组按 wsColor("") 落黄。
  {
    for (const id of rowIds) await checkWsAttr(stageStyles[id], id);
    const a1 = mustColor(stageStyles["s-a1"].ws, "s-a1 --ws-color");
    const a2 = mustColor(stageStyles["s-a2"].ws, "s-a2 --ws-color");
    const b1 = mustColor(stageStyles["s-b1"].ws, "s-b1 --ws-color");
    const c1 = mustColor(stageStyles["s-c1"].ws, "s-c1 --ws-color");
    const u1 = mustColor(stageStyles["s-u1"].ws, "s-u1 --ws-color");
    assert(rgbNear(a1, a2, 0), `同工作区两张卡 --ws-color 应同色：a1=${fmt(a1)} a2=${fmt(a2)}`);
    assert(!rgbNear(a1, b1, 2) && !rgbNear(a1, c1, 2) && !rgbNear(b1, c1, 2), "不同工作区 --ws-color 应互不相同");
    assert(!rgbNear(u1, a1, 2) && !rgbNear(u1, b1, 2) && !rgbNear(u1, c1, 2), "未分组色应与三个工作区色互不相同");
    log('2 OK 缩略卡 --ws-color 同组同色、异组异色，未分组等于 wsColor("") 黄');
  }

  // 3. 普通卡：中性底 / 中性描边 + 4px 满高色条；高 86。
  {
    for (const id of ["s-b1", "s-a2", "s-c1", "s-u1"]) {
      const st = stageStyles[id];
      assert(!st.active, `${id} 不应是当前卡`);
      checkBar(st, id);
      checkNeutral(st, tokens, id, "lineSoft");
      assert(st.height === 86, `${id}：普通卡高应保持 86，实际 ${st.height}`);
    }
    log("3 OK 普通缩略卡：中性底 + 4px 满高工作区色条，高 86");
  }

  // 4. 当前卡：18% 淡底 + 70% 同色描边、色条仍在、高 108。
  {
    const cur = stageStyles["s-a1"];
    assert(cur.active, "s-a1 应是当前卡");
    checkBar(cur, "s-a1");
    checkActive(cur, tokens, "s-a1");
    assert(cur.height === 108, `s-a1：当前卡高应保持 108，实际 ${cur.height}`);
    log("4 OK 当前缩略卡：18% 工作区色淡底 + 70% 同色描边，色条仍在，高 108");
  }

  // 5. 三套主题。
  {
    for (const theme of ["mac-light", "mac-dark", "mac-midnight"]) {
      await setTheme(page, theme);
      const t = await readTokens(page);
      for (const id of ["s-b1", "s-a2", "s-c1", "s-u1"]) {
        const st = await readEl(page, `.stage-thumb[data-id="${id}"]`);
        checkBar(st, id);
        checkNeutral(st, t, `${theme}/${id}`, "lineSoft");
      }
      const cur = await readEl(page, '.stage-thumb[data-id="s-a1"]');
      checkBar(cur, "s-a1");
      checkActive(cur, t, "s-a1", `${theme}/s-a1`);
    }
    await setTheme(page, "mac-light");
    log("5 OK 三套主题：色条不变、普通卡底跟 --panel、当前卡混色按主题算对");
  }

  await page.screenshot({ path: path.join(OUT, "stage-workspace-color-bar.png") });
  await stageCtx.close();

  // ===== 6. 当前会话不在 live（owned:false）仍按它自己的真实工作区取色 =====
  {
    const offCtx = await browser.newContext({ viewport: { width: 1600, height: 900 }, locale: "zh-CN" });
    await offCtx.addInitScript(() => localStorage.setItem("pi.stage", "1"));
    const off = await offCtx.newPage();
    off.on("pageerror", (e) => log("page error:", e.message));
    await off.goto(`${BASE}/#/s/s-off`, { waitUntil: "networkidle" });
    await until(async () => (await off.locator(".stage-thumb").count()) === 6, 8000, "6 stage thumbs (off)");
    const ids = await off.$$eval(".stage-thumb", (els) => els.map((e) => e.dataset.id));
    assert(
      ids.join(",") === "s-off,s-a1,s-a2,s-b1,s-c1,s-u1",
      `当前不在 live 时合成当前行应排第一，实际 ${ids.join(",")}`,
    );
    const offTokens = await readTokens(off);
    const cur = await readEl(off, '.stage-thumb[data-id="s-off"]');
    assert(cur.active, "s-off 应是当前卡");
    await checkWsAttr(cur, "s-off");
    checkBar(cur, "s-off");
    checkActive(cur, offTokens, "s-off", "s-off(owned:false)");
    const got = mustColor(cur.ws, "s-off --ws-color");
    const ungrouped = mustColor(wsOf["s-u1"], "未分组色");
    assert(!rgbNear(got, ungrouped, 2), `owned:false 的当前会话不应落到未分组黄 ${fmt(ungrouped)}，实际 ${fmt(got)}`);
    const wsName = (await off.locator('.stage-thumb[data-id="s-off"] .stage-thumb-ws').innerText()).trim();
    const name = (await off.locator('.stage-thumb[data-id="s-off"] .stage-thumb-name').innerText()).trim();
    assert(wsName === "beta", `s-off 第二行工作区名应为 beta，实际 ${wsName}`);
    assert(name === "锁在终端的戊", `s-off 会话名应保持 锁在终端的戊，实际 ${name}`);
    for (const id of rowIds) {
      const st = await readEl(off, `.stage-thumb[data-id="${id}"]`);
      checkBar(st, id);
      checkNeutral(st, offTokens, `off/${id}`, "lineSoft");
    }
    await off.screenshot({ path: path.join(OUT, "stage-current-off.png") });
    await offCtx.close();
    log("6 OK 当前会话不在 live：合成当前卡仍按真实工作区取橙、第二行写 beta、18% 淡底 + 70% 描边");
  }

  // ===== 常态左栏「正在工作」 =====
  const liveCtx = await browser.newContext({ viewport: { width: 1600, height: 900 }, locale: "zh-CN" });
  await liveCtx.addInitScript(() => localStorage.setItem("pi.stage", "0"));
  const live = await liveCtx.newPage();
  live.on("pageerror", (e) => log("page error:", e.message));
  await live.goto(`${BASE}/#/s/s-a1`, { waitUntil: "networkidle" });
  await until(async () => (await live.locator(".live-card").count()) === 5, 8000, "5 live cards");

  // 再挂一次问卷（第二个连接是新 hello，asks 仍是 0），确认「正在工作」排序也不变。
  pendingBox["s-b1"].asks = [{ ...ASK }];
  send({ type: "ask.add", sessionId: "s-b1", ask: ASK, tool: "question", toolCallId: "t-live" });
  await until(
    async () => {
      const b = live.locator('.live-card[data-id="s-b1"] .badge');
      return (await b.count()) > 0 && (await b.first().innerText()).trim() === "待回答";
    },
    5000,
    "live s-b1 待回答徽标",
  );
  await sleep(300);

  let liveStyles = {};
  for (const id of rowIds) liveStyles[id] = await readEl(live, `.live-card[data-id="${id}"]`);
  tokens = await readTokens(live);

  // 7. --ws-color + 4px 色条 + 普通行中性底，含未分组行。
  {
    const ids = await live.$$eval(".live-card", (els) => els.map((e) => e.dataset.id));
    assert(ids.join(",") === "s-b1,s-a1,s-a2,s-c1,s-u1", `「正在工作」顺序应保持急迫优先，实际 ${ids.join(",")}`);
    for (const id of rowIds) {
      const st = liveStyles[id];
      await checkWsAttr(st, id);
      checkBar(st, id);
      if (id !== "s-a1") {
        assert(!st.active, `${id} 不应是当前行`);
        checkNeutral(st, tokens, id, "line");
      }
    }
    const uWs = (await live.locator('.live-card[data-id="s-u1"] .live-ws').textContent()).trim();
    const uName = (await live.locator('.live-card[data-id="s-u1"] .live-name').textContent()).trim();
    assert(uWs === "未分组" && uName === "未分组的事", `未分组行文字应为 未分组/未分组的事，实际 ${uWs}/${uName}`);
    log("7 OK 左栏「正在工作」：--ws-color 正确、4px 满高色条、普通行中性底，未分组按黄取色");
  }

  // 8. 当前行：18% 淡底 + 70% 同色描边、无强调色 inset 左条；hover 不盖掉当前行样式。
  {
    const cur = liveStyles["s-a1"];
    assert(cur.active, "s-a1 应是当前行");
    checkActive(cur, tokens, "s-a1");
    assert(cur.shadow === "none", `当前行不应再有 inset 强调色左条，boxShadow=${cur.shadow}`);
    await live.locator('.live-card[data-id="s-a1"]').hover();
    await sleep(100);
    const hovered = await readEl(live, '.live-card[data-id="s-a1"]');
    checkActive(hovered, tokens, "s-a1");
    await live.mouse.move(0, 0);
    log("8 OK 当前「正在工作」行：18% 淡底 + 70% 同色描边、无原强调色左条、hover 不盖掉");
  }

  // 9. 三套主题 + 点击跳转。
  {
    for (const theme of ["mac-light", "mac-dark", "mac-midnight"]) {
      await setTheme(live, theme);
      const t = await readTokens(live);
      for (const id of ["s-b1", "s-a2", "s-c1", "s-u1"]) {
        const st = await readEl(live, `.live-card[data-id="${id}"]`);
        checkBar(st, id);
        checkNeutral(st, t, `${theme}/${id}`, "line");
      }
      const cur = await readEl(live, '.live-card[data-id="s-a1"]');
      checkBar(cur, "s-a1");
      checkActive(cur, t, "s-a1", `${theme}/s-a1`);
    }
    await setTheme(live, "mac-light");
    await live.locator('.live-card[data-id="s-c1"]').click();
    await until(
      async () => (await live.locator(".live-card.active").getAttribute("data-id")) === "s-c1",
      5000,
      "点击「正在工作」行切到 s-c1",
    );
    log("9 OK 三套主题成立；点击另一行仍会切到对应会话");
  }

  await live.screenshot({ path: path.join(OUT, "live-workspace-color-bar.png") });
  log("ALL OK");
} finally {
  await browser?.close();
  server.close();
  wss.close();
}
