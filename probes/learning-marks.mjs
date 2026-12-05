/**
 * Probe: 荧光笔标记与页颜色（#870）—— 画在哪儿、100% 与 150% 是不是同一段字、刷新后还在、
 * 偏移写错按原文回退、找不到就不画、点标记能取消也能拿去追问、页颜色 18 档与目录色点一致。
 *
 * 桥是假的（`/api/learning/*` 全在内存里）：不碰 pi、不花模型调用，也不会动这台机器上的学习记录。
 * 标记的定位/合并规则由 `web/tests/learning-marks-unit.mjs` 在纯函数那层钉，这里只看真页面。
 *
 * Run: npm run build:web && PW_PATH=… node probes/learning-marks.mjs
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPlaywright } from "../tools/playwright.mjs";
import { freePort } from "./port.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = process.env.LEARNING_DIST ? path.resolve(process.env.LEARNING_DIST) : path.join(REPO, "web/dist");
const PORT = await freePort(Number(process.env.PI_WEB_PORT ?? 7949));
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NL = String.fromCharCode(10);

let bad = 0;
const ok = (cond, what) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${what}`);
  if (!cond) bad += 1;
};
const until = async (fn, ms, what) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(60);
  }
  console.log(`     （超时：${what}）`);
  return false;
};

const TUNNEL = { status: "off", url: null, error: null, updatedAt: Date.now() };
const ME = {
  version: "stub",
  pi: "stub",
  public: false,
  tunnel: TUNNEL,
  pushKey: null,
  pushCount: 0,
  sessionsRoot: "stub",
};
const CWD = "F:/proj-05";
const GROUP = { id: "f:/proj-05", name: "proj-05", key: CWD, manual: false };
const SESSION = {
  id: "s-5",
  name: "标记探针",
  cwd: CWD,
  ws: GROUP.id,
  origin: "disk",
  running: false,
  done: false,
  updatedAt: Date.now(),
  approvals: 0,
  asks: 0,
  preview: "",
  locked: false,
  owned: true,
};
const workspace = () => ({ groups: [GROUP], overrides: {}, keys: { [GROUP.id]: GROUP.id } });
const MODELS = [{ id: "glm-5.4", name: "GLM 5.4", provider: "wb2api", levels: ["low", "medium", "high"] }];
const uiPayload = () => ({ showExtButton: true, chrome: { learning: true }, labels: true });

// ---------------------------------------------------------------- 假学习台

const SLUG = "db-index";
const BODY_1 = "索引之所以快，是因为它跳过了大部分行。就像查字典不用从头翻。";
const BODY_2 = "第二页讲哈希表：它把键算成一个位置，直接放过去。";
const BODY_3 = "第三页这一句里没有那个词，标记只能留数据不画。";

const textOf = (body) => JSON.stringify({ t: "text", md: body }) + NL;
const at = (body, needle) => body.indexOf(needle);

/** 状态：三条主干问答，各带一处有讲究的标记。 */
const state = {
  qa: [
    {
      id: "m1",
      at: 1_700_000_001_000,
      q: "索引为什么快",
      thread: "main",
      text: textOf(BODY_1),
      color: 5,
      marks: [{ start: at(BODY_1, "跳过了大部分行"), end: at(BODY_1, "跳过了大部分行") + 7, text: "跳过了大部分行" }],
      qmarks: [{ start: 0, end: 2, text: "索引" }],
    },
    {
      id: "m2",
      at: 1_700_000_002_000,
      q: "哈希表怎么放东西",
      thread: "main",
      text: textOf(BODY_2),
      // 偏移对不上（end-start 只有 2，原文有 5 个字）→ 按原文回退找一次。
      marks: [{ start: 0, end: 2, text: "第二页讲" }],
    },
    {
      id: "m3",
      at: 1_700_000_003_000,
      q: "第三页",
      thread: "main",
      text: textOf(BODY_3),
      color: 17,
      // 原文里根本没有这五个字 → 数据留着，页面上不画。
      marks: [{ start: 0, end: 5, text: "根本不存在的词" }],
    },
  ],
  posts: [],
};

const meta = () => ({
  slug: SLUG,
  title: "索引与页颜色",
  ask: "索引为什么快",
  draft: JSON.stringify({ t: "text", md: "底稿：索引是一张排好序的目录。" }) + NL,
  createdAt: Date.now() - 60000,
  updatedAt: Date.now(),
});

// ---------------------------------------------------------------- HTTP

const MIME = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
};

async function readJson(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    return {};
  }
}

/** `/qa/<id>`：与真桥同一个口径 —— 三项各记各的，`null` 清颜色、空数组全删。 */
function patchQa(id, body) {
  const row = state.qa.find((item) => item.id === id);
  if (!row) return null;
  if (body.color !== undefined) {
    if (body.color === null) delete row.color;
    else row.color = body.color;
  }
  if (body.marks !== undefined) row.marks = body.marks;
  if (body.qmarks !== undefined) row.qmarks = body.qmarks;
  return row;
}

async function learningApi(req, res, url, json) {
  const method = req.method ?? "GET";
  const pathname = url.pathname;
  if (pathname === "/api/learning/settings") return json(200, { ok: true, settings: { location: "workspace" } });
  if (pathname === "/api/learning/topics" && method === "GET") {
    return json(200, {
      ok: true,
      location: "workspace",
      topics: [
        {
          slug: SLUG,
          title: meta().title,
          asks: meta().ask,
          lastQuestion: "第三页",
          qaCount: 3,
          updatedAt: Date.now(),
        },
      ],
      other: { location: "global", count: 0 },
    });
  }
  const qa = /^\/api\/learning\/topics\/([^/]+)\/qa\/([^/]+)$/.exec(pathname);
  if (qa && method === "POST") {
    const body = await readJson(req);
    state.posts.push({ id: decodeURIComponent(qa[2]), body });
    const row = patchQa(decodeURIComponent(qa[2]), body);
    if (!row) return json(404, { ok: false, error: "没有这条问答" });
    return json(200, { ok: true, qa: row });
  }
  const one = /^\/api\/learning\/topics\/([^/]+)$/.exec(pathname);
  if (one && method === "GET") return json(200, { ok: true, meta: meta(), qa: state.qa, chains: [] });
  if (pathname === "/api/learning/deleted") return json(200, { ok: true, items: [] });
  return json(404, { ok: false, error: "no route" });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", BASE);
  const json = (code, body) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (url.pathname.startsWith("/api/learning")) {
    void learningApi(req, res, url, json);
    return;
  }
  if (url.pathname === "/healthz") return json(200, { ok: true });
  if (url.pathname === "/api/me") return json(200, ME);
  if (url.pathname === "/api/git") return json(200, { repo: null });
  const clean = url.pathname === "/learning" || url.pathname === "/learning/" ? "/learning.html" : url.pathname;
  const rel = clean === "/" ? "index.html" : clean.replace(/^\//, "");
  const file = path.join(DIST, rel);
  if (!path.resolve(file).startsWith(path.resolve(DIST)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404).end("nope");
    return;
  }
  res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});

const { WebSocketServer } = await import(pathToFileURL(path.join(REPO, "bridge/node_modules/ws/wrapper.mjs")).href);
const wss = new WebSocketServer({ noServer: true });
const clients = new Set();
const broadcast = (msg) => {
  const raw = JSON.stringify(msg);
  for (const ws of clients) ws.send(raw);
};

server.on("upgrade", (req, socket, head) => {
  if (!(req.url ?? "").startsWith("/ws")) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => {
    clients.add(ws);
    ws.on("close", () => clients.delete(ws));
    ws.on("message", (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (msg.type === "subscribe") {
        ws.send(
          JSON.stringify({
            type: "session",
            sessionId: SESSION.id,
            state: SESSION,
            items: [],
            approvals: [],
            asks: [],
            budget: null,
          }),
        );
      }
      if (msg.type === "ui.get") ws.send(JSON.stringify({ type: "ui", ui: uiPayload() }));
      if (msg.type === "models") ws.send(JSON.stringify({ type: "catalog", models: MODELS }));
    });
    ws.send(
      JSON.stringify({
        type: "hello",
        me: ME,
        sessions: [SESSION],
        manage: { pin: [], order: [SESSION.id], archived: [] },
        trash: [],
        tunnel: TUNNEL,
        workspace: workspace(),
        ui: uiPayload(),
      }),
    );
  });
});
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));

// ---------------------------------------------------------------- 跑

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 1280, height: 900 } });
await context.addInitScript(() => {
  try {
    const prefs = JSON.parse(localStorage.getItem("pi.prefs") ?? "null") ?? {};
    localStorage.setItem("pi.prefs", JSON.stringify({ ...prefs, scale: 1 }));
  } catch {
    /* 隐私模式 */
  }
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => {
  errors.push(String(e));
  console.log(`     [pageerror] ${e}`);
});
await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
await page.waitForSelector(".topbar", { timeout: 15000 });
await sleep(400);
broadcast({ type: "ui", ui: uiPayload() });
broadcast({ type: "catalog", models: MODELS });
await sleep(300);
await page.locator(".session-card").first().click();
await sleep(400);
await page.click('.topbar [data-act="learning"]');
await until(async () => (await page.locator(".learning-frame").count()) === 1, 5000, "弹窗起来");
const frame = page.frameLocator(".learning-frame");
const inner = await (await page.locator(".learning-frame").elementHandle()).contentFrame();
inner.on("pageerror", (e) => console.log(`     [iframe pageerror] ${e}`));
await inner.evaluate(() => {
  location.hash = "#/t/db-index";
});
ok(await until(async () => (await frame.locator('[data-qa="m1"]').count()) === 1, 8000, "学习页"), "学习页画出来了");

/** 在真页面上拖选一段（造 Range + 补一次 mouseup，胶囊就是听这个事件）。 */
async function selectIn(selector, from, to) {
  return inner.evaluate(
    ({ selector, from, to }) => {
      const root = document.querySelector(selector);
      if (!root) return null;
      const nodes = [];
      const walk = (node) => {
        for (const child of node.childNodes) {
          if (child.nodeType === 3) nodes.push(child);
          else if (child.nodeType === 1 && !child.hasAttribute("data-nosel")) walk(child);
        }
      };
      walk(root);
      const flat = nodes.map((n) => n.data).join("");
      const a = flat.indexOf(from);
      // to 没找到时 indexOf 回 -1，b 会退化成 to.length - 1 —— 只判 b <= a 挡不住，造出的是错位区间。
      const b = a < 0 ? -1 : flat.indexOf(to, a);
      if (a < 0 || b < a) return null;
      const point = (offset) => {
        let acc = 0;
        for (const node of nodes) {
          if (offset <= acc + node.data.length) return [node, offset - acc];
          acc += node.data.length;
        }
        return null;
      };
      const startPoint = point(a);
      const endPoint = point(b + to.length);
      if (!startPoint || !endPoint) return null;
      const range = document.createRange();
      range.setStart(startPoint[0], startPoint[1]);
      range.setEnd(endPoint[0], endPoint[1]);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
      return { start: a, end: b + to.length, text: flat.slice(a, b + to.length) };
    },
    { selector, from, to },
  );
}

// ---------------------------------------------------------------- 标记画在哪儿

const marks = () =>
  inner.evaluate(() =>
    Array.from(document.querySelectorAll(".lp-mark")).map((mark) => ({
      qa: mark.closest("[data-qa]")?.dataset.qa ?? mark.closest("[data-q]")?.dataset.q ?? "",
      where: mark.closest("[data-q]") ? "question" : "answer",
      text: mark.textContent,
      start: Number(mark.dataset.markStart),
      end: Number(mark.dataset.markEnd),
      bg: getComputedStyle(mark).backgroundColor,
    })),
  );
const drawn = await marks();
ok(drawn.length === 3, `画出来三处（m1 回答 / m1 问题 / m2 回退）——实际 ${drawn.length}`);
const inAnswer = drawn.find((mark) => mark.qa === "m1" && mark.where === "answer");
ok(inAnswer?.text === "跳过了大部分行", `回答里的标记落在原句上（${inAnswer?.text}）`);
ok(
  inAnswer?.bg && inAnswer.bg !== "rgba(0, 0, 0, 0)" && inAnswer.bg !== "transparent",
  `黄底真的铺上了（${inAnswer?.bg}）`,
);
const inQuestion = drawn.find((mark) => mark.where === "question");
ok(inQuestion?.qa === "m1" && inQuestion.text === "索引", `问题里也能标（${inQuestion?.qa} / ${inQuestion?.text}）`);
const relocated = drawn.find((mark) => mark.qa === "m2");
ok(relocated?.text === "第二页讲", `偏移写错时按原文回退（${relocated?.text}）`);
ok(
  drawn.every((mark) => mark.qa !== "m3"),
  "找不到原文的那处不画（数据还留在磁盘上）",
);

// ---------------------------------------------------------------- 100% 与 150%：同一段字

async function measureMarks() {
  return inner.evaluate(() =>
    Array.from(document.querySelectorAll('[data-qa="m1"] .lp-mark')).map((mark) => ({
      text: mark.textContent,
      width: mark.getBoundingClientRect().width,
      start: Number(mark.dataset.markStart),
    })),
  );
}
const at100 = await measureMarks();
await inner.evaluate(() => {
  document.documentElement.style.zoom = "1.5";
});
await sleep(200);
const at150 = await measureMarks();
await inner.evaluate(() => {
  document.documentElement.style.zoom = "";
});
await sleep(150);
ok(at100[0]?.text === at150[0]?.text, `字号 150% 下还是同一段字（${at100[0]?.text} ⇄ ${at150[0]?.text}）`);
ok(
  at150[0]?.width > at100[0]?.width * 1.3,
  `几何跟着字号变（${Math.round(at100[0]?.width)} → ${Math.round(at150[0]?.width)}）`,
);
ok(at100[0]?.start === at150[0]?.start, "锚的还是同一个字符位置");

// ---------------------------------------------------------------- 页颜色：色点、淡色底、18 档

const dots = await inner.evaluate(() =>
  Array.from(document.querySelectorAll(".tp-toc .toc-dot")).map((dot) => ({
    key: dot.dataset.key,
    tone: Array.from(dot.classList).find((name) => /^tone-\d+$/.test(name)) ?? "",
    bg: getComputedStyle(dot).backgroundColor,
  })),
);
ok(dots.length === 3, `每一页（底稿不算）行末都有一颗色点（${dots.length}）`);
ok(
  dots.find((dot) => dot.key === "m1")?.tone === "tone-5",
  `m1 的色点是它的第 5 档（${dots.find((d) => d.key === "m1")?.tone}）`,
);
ok(dots.find((dot) => dot.key === "m3")?.tone === "tone-17", "第 18 档也在（tone-17）");
ok(dots.find((dot) => dot.key === "m2")?.tone === "", "没标颜色的那一页是空心点");
const tint = await inner.evaluate(() => {
  const turn = document.querySelector('[data-qa="m1"]').closest(".lp-turn");
  return {
    tone: Array.from(turn.classList).find((name) => /^tone-\d+$/.test(name)) ?? "",
    bg: getComputedStyle(turn).backgroundColor,
  };
});
ok(tint.tone === "tone-5" && tint.bg !== "rgba(0, 0, 0, 0)", `那一页自己也铺了同一档的淡色（${tint.bg}）`);

// 点色点：18 档 + 「不标颜色」；挑一档就存下来，回来变。
await frame.locator('.tp-toc .toc-dot[data-key="m2"]').click();
ok(
  await until(async () => (await frame.locator(".lp-pop-palette").count()) === 1, 3000, "色盘"),
  "点色点开出 18 档色盘",
);
const swatches = await frame.locator(".lp-swatch.has-tone").count();
ok(swatches === 18, `18 档都在（${swatches}）`);
await frame.locator('.lp-swatch[data-tone="9"]').click();
ok(
  await until(async () => state.posts.some((post) => post.id === "m2" && post.body.color === 9), 4000, "存颜色"),
  "挑一档就存进这条问答",
);
ok(
  await until(
    async () =>
      (await inner.evaluate(
        () =>
          Array.from(document.querySelectorAll('.tp-toc .toc-dot[data-key="m2"]')[0].classList).find((n) =>
            /^tone-\d+$/.test(n),
          ) ?? "",
      )) === "tone-9",
    4000,
    "色点跟着变",
  ),
  "回来之后目录色点换成了刚挑的那一档",
);

// ---------------------------------------------------------------- 选中 → 标黄（回答里 / 问题里）

const picked = await selectIn('[data-qa="m1"]', "就像查字典", "不用从头翻");
ok(!!picked, `选中了一段（${picked?.text ?? ""}）`);
await until(async () => await frame.locator(".lp-pick").isVisible(), 3000, "胶囊");
ok((await frame.locator(".lp-pick-btn").count()) === 2, "回答里两个动作都在（标黄 / 追问）");
await frame.locator('.lp-pick-btn[data-act="mark"]').click();
ok(
  await until(
    async () => {
      const posts = state.posts.filter((post) => post.id === "m1" && post.body.marks);
      return posts.length > 0 && posts.at(-1).body.marks.some((mark) => mark.text.includes("就像查字典"));
    },
    4000,
    "存标记",
  ),
  "标黄存进了 marks",
);
ok(
  await until(
    async () => (await frame.locator('[data-qa="m1"] .lp-mark', { hasText: "就像查字典" }).count()) >= 1,
    4000,
    "新标记出现",
  ),
  "重画之后新标记就在页面上",
);

const asked = await selectIn('[data-q="m1"]', "为什么快", "为什么快");
ok(!!asked, "问题里也能选中");
await until(async () => await frame.locator(".lp-pick").isVisible(), 3000, "胶囊");
ok((await frame.locator(".lp-pick-input").isVisible()) === false, "问题里只给「标黄」，不给输入框");
await frame.locator('.lp-pick-btn[data-act="mark"]').click();
ok(
  await until(
    async () => {
      const posts = state.posts.filter((post) => post.id === "m1" && post.body.qmarks);
      return posts.length > 0 && posts.at(-1).body.qmarks.some((mark) => mark.text === "为什么快");
    },
    4000,
    "存问题里的标记",
  ),
  "问题里的标记存进了 qmarks（不是 marks）",
);

// ---------------------------------------------------------------- 点标记：取消 / 用它追问

await frame.locator('[data-qa="m1"] .lp-mark', { hasText: "跳过了大部分行" }).click();
ok(await until(async () => (await frame.locator(".lp-pop-menu").count()) === 1, 3000, "标记菜单"), "点标记弹出菜单");
const actions = await frame.locator(".lp-pop-item").allInnerTexts();
ok(
  actions.length === 2 && actions[0].includes("取消标记") && actions[1].includes("用它追问"),
  `两颗按钮（${actions.join(" / ")}）`,
);
await frame.locator(".lp-pop-item", { hasText: "用它追问" }).click();
ok(await until(async () => await frame.locator(".tp-side").isVisible(), 4000, "右栏"), "「用它追问」在右边开了那一栏");
const quote = await frame.locator(".tp-side .tp-side-cap").innerText();
ok(quote.includes("跳过了大部分行"), `栏顶引的就是标黄的那一段（${quote}）`);
await frame.locator(".tp-side .tp-side-close").click();

// 取消那一处
await frame.locator('[data-qa="m1"] .lp-mark', { hasText: "跳过了大部分行" }).click();
await frame.locator(".lp-pop-item", { hasText: "取消标记" }).click();
ok(
  await until(
    async () => {
      const posts = state.posts.filter((post) => post.id === "m1" && post.body.marks);
      const last = posts.at(-1)?.body.marks ?? [];
      return posts.length > 0 && !last.some((mark) => mark.text.includes("跳过了大部分行"));
    },
    4000,
    "存取消",
  ),
  "取消标记存下去了（marks 里没有那一处了）",
);
ok(
  await until(
    async () => (await frame.locator('[data-qa="m1"] .lp-mark', { hasText: "跳过了大部分行" }).count()) === 0,
    4000,
    "那一处不再画",
  ),
  "重画之后那一处黄底没了",
);
ok((await frame.locator('[data-qa="m1"] .lp-mark').count()) >= 1, "同一页上别的标记（「就像查字典」）还在");

// ---------------------------------------------------------------- 刷新：标记还在（换主题也不丢）

await inner.evaluate(() => {
  location.hash = "#/";
});
await inner.evaluate(() => {
  location.hash = "#/t/db-index";
});
ok(
  await until(
    async () => (await frame.locator('[data-qa="m1"] .lp-mark', { hasText: "就像查字典" }).count()) >= 1,
    8000,
    "刷新后标记还在",
  ),
  "离开再回来：标记按字符区间重新落回同一句",
);
ok(errors.length === 0, `页面没有抛错（${errors.join(" | ") || "0"}）`);

await browser.close();
server.close();
console.log(bad === 0 ? `${NL}learning-marks: 全部通过` : `${NL}learning-marks: ${bad} 处不符`);
process.exit(bad === 0 ? 0 : 1);
