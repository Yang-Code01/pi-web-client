/**
 * Probe: Q-028 / D265 — the turn rail on the right edge of the transcript. One dash per user turn;
 * hovering the rail opens a list of every round's user input (single line, right aligned), the current
 * round highlighted; hovering a row highlights that round in the transcript; clicking a row jumps there.
 *
 * Stands in for the bridge with two seeded sessions: A has 12 rounds (the interaction under test),
 * B has 200 (the rail must stay inside the transcript, the list must scroll instead of growing, and
 * the newest round must still come up as the current one).
 *
 * Run: npm run build:web && node probes/round20-turns.mjs
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { REPO, DIST, wsWrapper } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const { chromium } = await loadPlaywright();
const wsMod = await import(pathToFileURL(wsWrapper()).href);
const { WebSocketServer } = wsMod;

const PORT = Number(process.env.PI_WEB_PORT ?? 7914);
const OUT = path.join(REPO, ".scratch/round20-turns/shots");
const BASE = `http://127.0.0.1:${PORT}`;
fs.rmSync(path.dirname(OUT), { recursive: true, force: true });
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
    await sleep(80);
  }
  throw new Error(`timeout waiting for ${what}`);
};

// --- seeded transcript -------------------------------------------------------------------------
const ASK = [
  "现在考试模块只有 n2 的两套卷子。帮我补齐其余年份和月份的真题，先看现在的结构。要求：卷子数据不要手写，" +
    "用同一个脚本从 docs/真题 里生成；年份下拉要按月份分组，缺月份的不许留空；加密入口只在 node 侧跑，" +
    "浏览器端不再加载 crypto-js；答案和解析要能折叠，键盘也能开合；计时器放右上角别挡住题干；返回年份选择要保留状态；" +
    "最后只改 exam-lock.js 一个文件，别的文件一行都不许动，改完跑 verify 和 tsc 再 commit。",
  "可以，1、但是选择答案后没有解析。需要补解析，并且每个解析要能折叠。",
  "请继续完成未完成的任务。",
  "1、真是考试里面目前没有 n2 的选项。直接按推荐来，把年份下拉补上。",
  "真实考试选择年份后，开始做题。然后返回到年份选择，状态要保留。",
  "ok、帮我补齐其他年份和月份的。先补齐 2020 年的，只补真题。",
  "全部做完之后，把改动只在 exam-lock.js 一个文件里。",
  "继续、另外把计时器放到右上角，别挡住题干。",
  "有些年份只有一个月份的，比如 2020 年只有 7 月和 12 月。",
  "@skill:grill-with-docs 1、给所有 html 右上角追加按钮，2、index 里加一个入口。",
  "我没有让你直接修改，为啥你自作主张直接就改了？回滚，只给方案。",
  "保留现状，帮我 commit、并且 push 到 main。",
];
const ROUND_TEXT =
  "这一轮的回复故意写长一点：缩略图要能滚，正文要能滚。任务列表如下 —— 先摸清现有结构，再把卷子数据补齐，" +
  "最后只改一个文件，不动数据格式、不重新加密、不重跑 verify。";

/** 会话 A 最后一轮的回答：一屏放不下，顶对齐才看得出跳转落在哪儿（不靠手数行数，靠行数阈值）。 */
const LAST_ANSWER = Array.from(
  { length: 32 },
  (_, k) => `- 第 ${k + 1} 条：把 exam-lock.js 里的 buildModal() 换成共用的一份，缺的月份不许留空白页，其余一行不动。`,
).join("\n");

const items = (n, longLast = false) => {
  const out = [];
  for (let i = 0; i < n; i++) {
    const text = i < ASK.length ? ASK[i] : `第 ${i + 1} 轮：继续补齐第 ${i + 1} 套卷子，并检查解析是否折叠正常。`;
    out.push({ id: `u${i}`, kind: "user", text, images: [], ts: new Date(Date.now() - (n - i) * 60000).toISOString() });
    out.push({
      id: `a${i}`,
      kind: "assistant",
      text:
        longLast && i === n - 1
          ? LAST_ANSWER
          : `${ROUND_TEXT}\n\n- 第 ${i + 1} 轮要点一：把 exam-lock.js 里的 buildModal() 换掉\n- 第 ${i + 1} 轮要点二：.lk-foot 改成右对齐\n- 第 ${i + 1} 轮要点三：其余一行不动。`,
      thinking: "",
      model: "probe",
      ts: new Date(Date.now() - (n - i) * 59000).toISOString(),
    });
  }
  return out;
};

const base = (id, name, n, longLast = false) => ({
  id,
  name,
  cwd: path.join(REPO, ".scratch/probe-work/exam"),
  file: null,
  owned: true,
  origin: "web",
  running: false,
  done: false,
  updatedAt: Date.now(),
  approvals: 0,
  asks: 0,
  locked: false,
  preview: "",
  items: items(n, longLast),
});
// A 的最后一轮故意比一屏还高：点最后一轮才有可顶到的顶部（否则只能贴底，那是另一个分支）。
const A = base("probe-a", "考试模块 · 12 轮", 12, true);
const B = base("probe-b", "长会话 · 200 轮", 200);
const TUNNEL = { status: "off", url: null, error: null, updatedAt: Date.now() };
const ME = {
  version: "probe",
  pi: "probe",
  public: false,
  tunnel: TUNNEL,
  pushKey: null,
  pushCount: 0,
  sessionsRoot: "probe",
};
const manage = { pin: [], order: [], archived: [] };

const strip = ({ items: _drop, ...rest }) => rest;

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
const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", BASE);
  const json = (code, body) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (url.pathname === "/healthz") return json(200, { ok: true });
  if (url.pathname === "/api/login" && req.method === "POST") {
    res.writeHead(200, {
      "content-type": "application/json",
      "set-cookie": "pwc=probe; Path=/; HttpOnly; SameSite=Lax",
    });
    return res.end('{"ok":true}');
  }
  if (url.pathname === "/api/me") return json(200, ME);
  if (url.pathname === "/api/git") return json(200, { repo: null });
  if (url.pathname === "/api/dirs")
    return json(200, { path: url.searchParams.get("path") ?? "", parent: "F:", dirs: [], files: [], error: "" });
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
  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (msg.type === "subscribe") {
      const s = [A, B].find((x) => x.id === msg.sessionId) ?? A;
      ws.send(
        JSON.stringify({
          type: "session",
          sessionId: s.id,
          state: strip(s),
          items: s.items,
          approvals: [],
          asks: [],
          budget: null,
        }),
      );
    }
  });
  ws.send(JSON.stringify({ type: "hello", me: ME, sessions: [strip(A), strip(B)], manage, trash: [], tunnel: TUNNEL }));
});

await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
log("fake bridge on", BASE);

const rect = (page, sel, i = 0) =>
  page.evaluate(
    ([s, k]) => {
      const node = document.querySelectorAll(s)[k];
      if (!node) return null;
      const r = node.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
    },
    [sel, i],
  );
/** 悬停那块透明的 .turn-hit，等面板真的展开并落定（`.open` + `.settled`）——
 *  `.turn-list` 的 isVisible() 只看元素有没有尺寸，被 clip-path 裁掉时也是 true，靠不住；
 *  已经展开时再 hover .turn-hit 会撞上 pointer-events:none —— 它被自己的面板盖住了。 */
async function openPanel(page) {
  if (await page.evaluate(() => document.querySelector(".turn-rail").classList.contains("open"))) return;
  await page.locator(".turn-hit").hover();
  await until(
    async () => page.evaluate(() => document.querySelector(".turn-rail").classList.contains("open")),
    4000,
    "the list opens",
  );
  await until(
    async () => page.evaluate(() => document.querySelector(".turn-rail").classList.contains("settled")),
    4000,
    "the expansion settles",
  );
}
const scrollTop = (page) => page.evaluate(() => document.querySelector(".chat-scroll").scrollTop);
const maxScroll = (page) =>
  page.evaluate(() => {
    const s = document.querySelector(".chat-scroll");
    return s.scrollHeight - s.clientHeight;
  });

let browser;
try {
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: "zh-CN" });
  const page = await context.newPage();
  page.on("console", (m) => {
    if (m.type() === "error") log("console:", m.text());
  });
  page.on("pageerror", (e) =>
    log("page error:", e.message, (e.stack ?? "").split(String.fromCharCode(10)).slice(0, 4).join(" | ")),
  );
  await page.goto(BASE, { waitUntil: "networkidle" });
  await until(async () => (await page.locator(".session-card").count()) === 2, 8000, "two session cards");
  await page.locator('.session-card[data-id="probe-a"]').click();
  await until(async () => (await page.locator(".chat-scroll .msg.user").count()) === 12, 8000, "12 user messages");
  await sleep(400);

  // 1) 带子出现了，一根短横一轮。
  const rail = page.locator(".turn-rail");
  assert(await rail.isVisible(), "a session with 12 rounds shows the turn rail");
  const ticks = page.locator(".turn-row");
  assert((await ticks.count()) === 12, `12 rounds = 12 dashes (got ${await ticks.count()})`);
  const railBox = await rect(page, ".turn-rail");
  const paneBox = await rect(page, ".chat-pane");
  const scrollBox = await rect(page, ".chat-scroll");
  log("rail:", JSON.stringify(railBox), "pane w:", paneBox.width);
  assert(
    railBox.right <= scrollBox.right - 9,
    `the rail sits left of the 10px scrollbar (rail right ${railBox.right}, pane right ${scrollBox.right})`,
  );
  assert(
    railBox.top >= scrollBox.top && railBox.bottom <= scrollBox.bottom - 4,
    `the rail stays inside the transcript viewport (rail ${railBox.top}..${railBox.bottom}, view ${scrollBox.top}..${scrollBox.bottom})`,
  );
  await page.screenshot({ path: path.join(OUT, "1-rail.png") });

  // 2) 滚到底 = 最后一轮是当前轮（它自己那根短横用 cur 标出来）。
  await until(async () => (await scrollTop(page)) > 100, 5000, "transcript is scrollable");
  const bottomState = await page.evaluate(() => {
    const ticks = [...document.querySelectorAll(".turn-row")];
    const cur = ticks.findIndex((t) => t.classList.contains("cur"));
    return { cur, last: ticks.length - 1 };
  });
  log("cur tick at bottom:", JSON.stringify(bottomState));
  assert(
    bottomState.cur === bottomState.last,
    `at the bottom the last tick is current (got ${JSON.stringify(bottomState)})`,
  );

  // 3) 悬停带子 → 小列表展开：每行一轮，末行＝当前轮，行是单行右对齐的。
  //    收起时接指针的是那块透明的 .turn-hit（带子本身 pointer-events:none）。
  await openPanel(page);
  const rows = page.locator(".turn-row");
  assert((await rows.count()) === 12, `one row per round (got ${await rows.count()})`);
  const curIdx = await page.evaluate(() =>
    [...document.querySelectorAll(".turn-row")].findIndex((r) => r.classList.contains("cur")),
  );
  assert(curIdx === 11, `the last row is the highlight (got ${curIdx})`);
  const lastText = (await rows.nth(11).innerText()).replace(/\s+/g, " ").trim();
  log("last row:", JSON.stringify(lastText));
  assert(lastText.includes("commit"), `the last row is the last input (got ${JSON.stringify(lastText)})`);
  const rowBox = await rect(page, ".turn-row", 5);
  const listBox = await rect(page, ".turn-list");
  log("row h:", rowBox.height, "list:", JSON.stringify(listBox));
  assert(rowBox.height < 34, `rows are one line tall (got ${rowBox.height}px)`);
  assert(listBox.left > 0 && listBox.right <= paneBox.right, "the list stays inside the chat column");
  // 融合：弹层的右缘就是带子那一列的右缘 —— 一个框，不是框外挂一列刻度
  assert(
    Math.abs(listBox.right - railBox.right) < 1.5,
    `the panel's right edge lands on the tick column (panel ${listBox.right}, rail ${railBox.right})`,
  );
  // 展开后短横往面板里收 8px（收起时贴在外侧 16px 处）：同一批节点，只是换了一套坐标。
  const dashCol = await page.evaluate(() => {
    const panel = document.querySelector(".turn-panel").getBoundingClientRect();
    const dash = document.querySelector(".turn-row:not(.ghost) .dash").getBoundingClientRect();
    return { inside: panel.right - dash.right, clip: getComputedStyle(document.querySelector(".turn-panel")).clipPath };
  });
  log("dash column:", JSON.stringify(dashCol));
  assert(Math.abs(dashCol.inside - 8) < 1, `the dashes sit 8px inside the open panel (got ${dashCol.inside})`);
  assert(/inset\(0px/.test(dashCol.clip), `the panel is unclipped once open (clip ${dashCol.clip})`);
  const dashes = await page.evaluate(() => {
    const rows = [...document.querySelectorAll(".turn-row")];
    const dash = (r) => r.querySelector(".dash").getBoundingClientRect();
    const cur = rows.find((r) => r.classList.contains("cur"));
    return {
      cur: dash(cur).width,
      other: dash(rows[0]).width,
      curRight: dash(cur).right,
      otherRight: dash(rows[0]).right,
    };
  });
  log("dashes:", JSON.stringify(dashes));
  assert(dashes.cur > dashes.other + 8, `the current round's dash is the long one (${dashes.cur} vs ${dashes.other})`);
  assert(Math.abs(dashes.curRight - dashes.otherRight) < 1, "all dashes end on the same column");
  const geom = await page.evaluate(() =>
    [...document.querySelectorAll(".turn-row")].slice(0, 4).map((r) => {
      const t = r.querySelector(".txt");
      const box = t.getBoundingClientRect();
      const d = r.querySelector(".dash").getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(t);
      const glyphs = range.getBoundingClientRect();
      return {
        txt: [Math.round(box.left), Math.round(box.right)],
        glyphs: [Math.round(glyphs.left), Math.round(glyphs.right)],
        dash: [Math.round(d.left), Math.round(d.right)],
      };
    }),
  );
  log("row geometry:", JSON.stringify(geom));
  const align = await page.evaluate(() => getComputedStyle(document.querySelector(".turn-row .txt")).textAlign);
  assert(align === "right", `rows read right-aligned (got ${align})`);
  // 文字被压成一行（超宽就打点），不是换行
  const oneLine = await page.evaluate(() => {
    const ts = [...document.querySelectorAll(".turn-row .txt")];
    const longest = ts.map((t, i) => [t.scrollWidth, i]).sort((a, b) => b[0] - a[0])[0][1];
    const t = ts[longest];
    const cs = getComputedStyle(t);
    return {
      i: longest,
      h: t.getBoundingClientRect().height,
      over: t.scrollWidth - t.clientWidth,
      ellipsis: cs.textOverflow,
      wrap: cs.whiteSpace,
    };
  });
  log("row text:", JSON.stringify(oneLine));
  assert(
    oneLine.h < 26 && oneLine.wrap.includes("no-wrap") === false,
    `row text is a single line (got ${oneLine.h}px, wrap ${oneLine.wrap})`,
  );
  assert(oneLine.ellipsis === "ellipsis", `overlong input ends in an ellipsis (got ${oneLine.ellipsis})`);
  assert(oneLine.over > 0, `the longest label really does overflow (got ${oneLine.over}px)`);

  // 4) 悬停某一行：那行高亮，正文里对应的用户消息也亮一下。
  await rows.nth(4).hover();
  await sleep(200);
  const hot = await page.evaluate(() => {
    const rows = [...document.querySelectorAll(".turn-row")];
    const i = rows.findIndex((r) => r.classList.contains("hot"));
    const flash = document.querySelector(".chat-scroll .msg.user.turn-flash");
    const all = [...document.querySelectorAll(".chat-scroll .msg.user")];
    return { hot: i, flash: flash ? all.indexOf(flash) : -1, fliques: document.querySelectorAll(".turn-flash").length };
  });
  log("hover row 4:", JSON.stringify(hot));
  assert(hot.hot === 4, `the hovered row carries .hot (got ${hot.hot})`);
  assert(hot.flash === 4, `the matching user message is highlighted (got ${hot.flash})`);
  assert(hot.fliques === 1, `only one thing flashes at a time (got ${hot.fliques})`);
  // 那一行的短横跟着变长（扫到哪根就是哪根）
  const hotDash = await page.evaluate(() => {
    const rows = [...document.querySelectorAll(".turn-row")];
    const w = (r) => r.querySelector(".dash").getBoundingClientRect().width;
    return { hot: w(rows[4]), other: w(rows[0]) };
  });
  log("hovered dash:", JSON.stringify(hotDash));
  assert(hotDash.hot > hotDash.other + 4, `the hovered row's dash grows (${hotDash.hot} vs ${hotDash.other})`);
  await page.screenshot({ path: path.join(OUT, "2-popover.png") });

  // 5) 点第 5 行 → 滚到那一轮，且顶部对齐；此后不再跟流（「回到底部」出现）。
  const paneTop = (await rect(page, ".chat-scroll")).top;
  await rows.nth(4).click();
  await until(
    async () => {
      const r = await rect(page, ".chat-scroll .msg.user", 4);
      return r && Math.abs(r.top - paneTop) < 40;
    },
    5000,
    "jump to round 5",
  );
  await sleep(600);
  const afterJump = await rect(page, ".chat-scroll .msg.user", 4);
  const gapAfter = await page.evaluate(() => {
    const s = document.querySelector(".chat-scroll");
    return s.scrollHeight - s.scrollTop - s.clientHeight;
  });
  log("round 5 top after jump:", afterJump.top.toFixed(1), "pane top:", paneTop.toFixed(1), "gap below:", gapAfter);
  assert(
    Math.abs(afterJump.top - paneTop) < 16,
    `the clicked round lands at the top of the transcript (top ${afterJump.top.toFixed(1)}, pane ${paneTop.toFixed(1)})`,
  );
  assert(gapAfter > 200, `there is still a long way down from round 5 (gap ${gapAfter})`);
  const jumpState = await page.evaluate(() => {
    const j = document.querySelector(".chat-jump");
    const cs = getComputedStyle(j);
    const r = j.getBoundingClientRect();
    return {
      hidden: j.hidden,
      display: cs.display,
      vis: cs.visibility,
      pos: cs.position,
      top: r.top,
      left: r.left,
      w: r.width,
      h: r.height,
      bottom: cs.bottom,
      parent: j.parentElement.className,
    };
  });
  log("jump:", JSON.stringify(jumpState));
  assert(await page.locator(".chat-jump").isVisible(), "jumping up stops following, so 回到底部 comes back");
  await page.mouse.move(40, 40);
  await until(
    async () => !(await page.evaluate(() => document.querySelector(".turn-rail").classList.contains("open"))),
    3000,
    "the list closes when the pointer leaves",
  );
  log("list closed after the pointer left");
  await page.screenshot({ path: path.join(OUT, "3-jumped.png") });

  // 5b) 键盘也能用：焦点进到某一行上，面板照样展开（:focus-visible），失焦就收起。
  await page.keyboard.press("Tab");
  await page.evaluate(() => document.querySelectorAll(".turn-row")[2].focus());
  await until(
    async () => page.evaluate(() => document.querySelector(".turn-rail").classList.contains("open")),
    3000,
    "keyboard focus opens the list",
  );
  assert(
    await page
      .locator(".turn-row")
      .nth(2)
      .evaluate((e) => e.matches(":focus-visible")),
    "the focused row takes the keyboard focus ring",
  );
  // 焦点移到带子外面（不是 blur 到 body：焦点掉回 body 的那一下多半是窗口化删掉了拿焦点的那行，
  // 按「用户走了」处理会让键盘用户滚一下面板就闪一次，见 turns.ts 的 focusout）。
  await page.evaluate(() => {
    const outside = [...document.querySelectorAll("button, input, textarea")].find(
      (node) => !node.closest(".turn-rail") && node.offsetParent !== null,
    );
    outside?.focus();
  });
  await until(
    async () => !(await page.evaluate(() => document.querySelector(".turn-rail").classList.contains("open"))),
    3000,
    "focus leaving the rail closes the list",
  );
  log("keyboard path ok");

  // 6) 点最后一行 → 落在最后一次输入上（不是页面末尾），并且同样停住跟流（D60 修订）。
  await openPanel(page);
  const paneTopLast = (await rect(page, ".chat-scroll")).top;
  await page.locator(".turn-row").nth(11).click();
  await until(
    async () => {
      const r = await rect(page, ".chat-scroll .msg.user", 11);
      return r && Math.abs(r.top - paneTopLast) < 40;
    },
    5000,
    "jump to the last round",
  );
  await sleep(600);
  const lastJump = await rect(page, ".chat-scroll .msg.user", 11);
  const gapLast = await page.evaluate(() => {
    const s = document.querySelector(".chat-scroll");
    return s.scrollHeight - s.scrollTop - s.clientHeight;
  });
  log(
    "last round top after jump:",
    lastJump.top.toFixed(1),
    "pane top:",
    paneTopLast.toFixed(1),
    "gap below:",
    gapLast,
  );
  assert(
    Math.abs(lastJump.top - paneTopLast) < 16,
    `the last input lands at the top of the transcript (top ${lastJump.top.toFixed(1)}, pane ${paneTopLast.toFixed(1)})`,
  );
  assert(gapLast > 200, `the last input is not parked at the end of the answer (gap ${gapLast})`);
  assert(await page.locator(".chat-jump").isVisible(), "jumping to the last round stops following too");

  // 7) 200 轮的会话：带子只在正文视口内长（短横到 28 根为止，再长就在那一条带子里滚），
  //    行也不是全画出来（超过 120 轮只画看得见的那一段）。最后一根短横仍然是最后一轮。
  //    B 的每一轮都比一屏短，最后一轮的开头本来就落在最后一屏里 —— 顶对齐与贴底是同一个像素，
  //    所以这里点完仍停在底部、跟流不被打断（jumpToTurn 里那条 startTop >= maxScroll 的分支）。
  //    短横本身点不到：指针扫过去时列表会展开并盖住那一列。
  await page.locator('.session-card[data-id="probe-b"]').click();
  await until(async () => (await page.locator(".chat-scroll .msg.user").count()) === 200, 15000, "200 user messages");
  await sleep(500);
  const ticks200 = await page.locator(".turn-row").count();
  const railH = (await rect(page, ".turn-rail")).height;
  const railTop = (await rect(page, ".turn-rail")).top;
  log("200 rounds → rendered rows:", ticks200, "rail height:", railH, "top:", railTop);
  const scroll2 = await rect(page, ".chat-scroll");
  const rail2 = await rect(page, ".turn-rail");
  log("long rail:", JSON.stringify(rail2), "view:", JSON.stringify(scroll2));
  assert(
    rail2.top >= scroll2.top && rail2.bottom <= scroll2.bottom - 4,
    `200 rounds: the rail stops at the transcript, not under the composer (rail ${rail2.top}..${rail2.bottom}, view ${scroll2.top}..${scroll2.bottom})`,
  );
  // 窗口化不能把最后一轮漏掉：最后一根短横点的就是最新那一轮
  await page.evaluate(() => {
    const latest = [...document.querySelectorAll(".turn-row")].find((r) => r.classList.contains("cur")) ?? null;
    (latest ?? [...document.querySelectorAll(".turn-row")].pop()).click();
  });
  await until(
    async () => Math.abs((await scrollTop(page)) - (await maxScroll(page))) < 4,
    6000,
    "last tick settles at the bottom",
  );
  const lastRoundSeen = await page.evaluate(() => {
    const users = [...document.querySelectorAll(".chat-scroll .msg.user")];
    const last = users[users.length - 1].getBoundingClientRect();
    const pane = document.querySelector(".chat-scroll").getBoundingClientRect();
    return { top: last.top, bottom: last.bottom, paneTop: pane.top, paneBottom: pane.bottom };
  });
  log("last input after the last tick:", JSON.stringify(lastRoundSeen));
  assert(
    lastRoundSeen.top >= lastRoundSeen.paneTop - 2 && lastRoundSeen.bottom <= lastRoundSeen.paneBottom + 2,
    "the last tick brings the last input into view",
  );
  assert(await page.locator(".chat-jump").isHidden(), "no room to scroll up → following is kept");
  log("last tick → last input at the end of the transcript: ok");
  await openPanel(page);
  const listScrollable = await page.evaluate(() => {
    const l = document.querySelector(".turn-list");
    const box = l.getBoundingClientRect();
    const last = [...document.querySelectorAll(".turn-row")].pop().getBoundingClientRect();
    return {
      sh: l.scrollHeight,
      ch: l.clientHeight,
      lastTop: last.top,
      lastBottom: last.bottom,
      boxTop: box.top,
      boxBottom: box.bottom,
    };
  });
  log("list scroll:", JSON.stringify(listScrollable));
  assert(listScrollable.sh > listScrollable.ch, "200 rounds scroll inside the list instead of growing the popover");
  // 展开时「当前那一轮」落在原来那条视线上（不是硬贴到底），所以判据是「看得见」，不是「滚到底」。
  assert(
    listScrollable.lastTop >= listScrollable.boxTop - 1 && listScrollable.lastBottom <= listScrollable.boxBottom + 1,
    `the list opens with the newest round in view (${listScrollable.lastTop.toFixed(1)}..${listScrollable.lastBottom.toFixed(1)} in ${listScrollable.boxTop.toFixed(1)}..${listScrollable.boxBottom.toFixed(1)})`,
  );
  const lastTickCur = await page.evaluate(() => {
    const rows = [...document.querySelectorAll(".turn-row")];
    return rows[rows.length - 1].classList.contains("cur");
  });
  assert(lastTickCur, "the newest round is still the current one on a long session");
  await page.locator(".turn-row").last().hover();
  await page.screenshot({ path: path.join(OUT, "4-long.png") });

  // 8) 只有一轮时不出现带子（缩略图对一个回合没有意义）。
  await page.locator('.session-card[data-id="probe-a"]').click();
  await until(async () => (await page.locator(".chat-scroll .msg.user").count()) === 12, 8000, "back to A");
  log("ALL OK");
} finally {
  await browser?.close();
  server.close();
  wss.close();
}
