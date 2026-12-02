/**
 * Probe: 随手问里的长回答不许左右横拉（fix/scratch-wrap）。
 *
 * 症状（用户 2026-11-29 截图）：随手问面板里的回复没有按面板宽度重排，长句整行排出去被
 * 右边缘裁掉，`.scratch-list` 底下冒一条横向滚动条。根因是列表那条隐式 auto 列按 max-content
 * 长（正文里只要有一块不可断的 pre / 宽表 / 大图，整列就跟着变宽），且 `.sc-text` 是给纯文本
 * 用的 pre-wrap，markdown 块级元素没有自己的画法。
 *
 * 桩桥：`scratch.open` 直接回一屏长文本（段落 + 列表 + 长链接 + 表格 + 代码块），之后量排版：
 *   - `.scratch-list` 的 scrollWidth 不许超过 clientWidth（横向不出滚动条）；
 *   - 每一行、代码块、表格都在列表可视区里；
 *   - 长列表项与长段落真的换行了（不止一行 rect）；
 *   - 代码块 / 表格在自己的框里横滚，不把整块撑开。
 * 100% 与 150% 字号各跑一遍（#app 有 zoom）。
 *
 * Run: npm --prefix web run build && node probes/scratch-wrap.mjs
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { REPO, DIST, wsWrapper } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";
import { freePort } from "./port.mjs";

const { chromium } = await loadPlaywright();
const { WebSocketServer } = await import(pathToFileURL(wsWrapper()).href);

const PORT = await freePort(Number(process.env.PI_WEB_PORT ?? 7927));
const OUT = path.join(REPO, ".scratch/scratch-wrap");
const BASE = `http://127.0.0.1:${PORT}`;
fs.mkdirSync(OUT, { recursive: true });

let bad = 0;
const check = (name, ok, extra = "") => {
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? `  — ${extra}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const now = Date.now();
const LONG_LINE =
  "艾伦在 2022 年拿到过英锦赛冠军。本赛季他几乎没参赛：5 月世锦赛半决赛 16-17 惜败吴宜泽，赛后他在 TNT 采访里情绪崩溃，说自己「看不到斯诺克里面的未来」，随后社交媒体又说他不会退赛，但谁也没等到一句官方口径。";
const CODE_LINE = "a-very-long-single-line-of-code-that-has-no-break-opportunities-and-must-scroll-in-its-own-box.png";
/** 26 列窄表：每一格的 min-content（字 + padding + 描边）加起来一定超过面板宽度，
 *  用来看 `.md-table` 的外壳该不该自己横滚（单元格用无需换行的汉字，撑宽靠列数而不是长句）。 */
const WIDE_COLS = Array.from({ length: 26 }, (_, i) => `C${i}`);
const WIDE_TABLE = [
  `| ${WIDE_COLS.join(" | ")} |`,
  `| ${WIDE_COLS.map(() => "---").join(" | ")} |`,
  `| ${WIDE_COLS.map((_, i) => `值${i}`).join(" | ")} |`,
].join("\n");
const ANSWER = [
  "**没有退赛 —— 至少到目前为止没有官方消息。**",
  "",
  "情况梳理：",
  "",
  `- ${LONG_LINE}`,
  `- ${LONG_LINE}`,
  "",
  "注：所有 GMT 时间 +8 即北京时间；来源：BBC Sport / Sky Sports / https://www.bbc.com/sport/snooker/articles/very-long-slug-without-any-break-opportunity-at-all 。",
  "",
  "- [ ] 确认 12 月 1 日是否出场",
  "- [x] 核对签表种子",
  "",
  "---",
  "",
  "| 选手 | 种子 | 对手 | 结果 |",
  "| --- | --- | --- | --- |",
  `| 马克·艾伦 | 11 | 袁思俊 | ${"待定 ".repeat(24)} |`,
  "",
  WIDE_TABLE,
  "",
  "```",
  CODE_LINE,
  "```",
].join("\n");

const ITEMS = [
  { id: "u0", kind: "user", images: [], ts: new Date(now - 60000).toISOString(), text: "马克艾伦没有退赛么" },
  {
    id: "a0",
    kind: "assistant",
    thinking: "",
    model: "Deepseek-V4.1-Flash · x0.11 · 1M",
    ts: new Date(now - 50000).toISOString(),
    text: ANSWER,
  },
];

const mk = (id, name) => ({
  id,
  name,
  cwd: path.join(REPO, ".scratch/probe-work"),
  file: null,
  owned: true,
  origin: "web",
  running: false,
  done: true,
  updatedAt: now,
  approvals: 0,
  asks: 0,
  locked: false,
  preview: "",
});
const SESSIONS = [mk("s-1", "随手问横拉")];
const TUNNEL = { status: "off", url: null, error: null, updatedAt: now };
const ME = {
  version: "probe",
  pi: "probe",
  public: false,
  tunnel: TUNNEL,
  pushKey: null,
  pushCount: 0,
  sessionsRoot: "probe",
};
const manage = { pin: ["s-1"], order: [], archived: [] };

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
  if (url.pathname === "/api/dirs") return json(200, { path: "", parent: "/", dirs: [], files: [], error: "" });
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
  if (!(req.url ?? "").startsWith("/ws")) return socket.destroy();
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
    if (msg.type === "scratch.open") {
      ws.send(
        JSON.stringify({
          type: "scratch",
          sessionId: "scratch-probe",
          state: { id: "scratch-probe", running: false, paused: false, scratch: true, file: "probe.jsonl" },
          items: ITEMS,
          models: [{ id: "deepseek/v4-flash", name: "Deepseek-V4.1-Flash" }],
          ctx: null,
        }),
      );
    }
    if (msg.type === "subscribe") {
      const s = SESSIONS[0];
      ws.send(
        JSON.stringify({
          type: "session",
          sessionId: s.id,
          state: s,
          items: [],
          approvals: [],
          asks: [],
          budget: null,
        }),
      );
    }
  });
  ws.send(JSON.stringify({ type: "hello", me: ME, sessions: SESSIONS, manage, trash: [], tunnel: TUNNEL }));
});
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));

/** 量整块列表与每一行的几何；行数用 Range 的 rect 数（换行了才会有多个）。 */
async function measure(page) {
  return page.evaluate(() => {
    const list = document.querySelector(".scratch-list");
    if (!list) return null;
    const lr = list.getBoundingClientRect();
    const rows = [...list.querySelectorAll(".sc-row")].map((row) => {
      const el = row.querySelector(".sc-text") ?? row;
      const r = el.getBoundingClientRect();
      return { cls: row.className, left: r.left, right: r.right, w: r.width };
    });
    const box = (elOrSel) => {
      const el = typeof elOrSel === "string" ? list.querySelector(elOrSel) : elOrSel;
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, w: r.width, scrollW: el.scrollWidth, clientW: el.clientWidth };
    };
    /** 占几行：Range 的 rect 按 top 去重（换行才会有多条） */
    const lines = (el) => {
      if (!el) return null;
      const range = document.createRange();
      range.selectNodeContents(el);
      const rects = [...range.getClientRects()].filter((r) => r.width > 2 && r.height > 2);
      return new Set(rects.map((r) => Math.round(r.top))).size;
    };
    /** 正文最右侧的像素（元素盒会被列夹住，溢出的是里面的文字）。
     *  量不到就返回 null，不给 `Math.max(...[])` 那个 -Infinity —— 它会让「不出右缘」恒真。 */
    const inkRight = (el) => {
      if (!el) return null;
      const range = document.createRange();
      range.selectNodeContents(el);
      const rights = [...range.getClientRects()].map((r) => r.right);
      return rights.length ? Math.max(...rights) : null;
    };
    const li = [...list.querySelectorAll(".sc-text.md li")].find((n) => n.textContent.includes("艾伦在 2022"));
    const note = [...list.querySelectorAll(".sc-text.md p")].find((n) => n.textContent.includes("GMT"));
    return {
      scrollW: list.scrollWidth,
      clientW: list.clientWidth,
      left: lr.left,
      right: lr.right,
      rows,
      li: box(li),
      note: box(note),
      liInkRight: inkRight(li),
      noteInkRight: inkRight(note),
      liLines: lines(li),
      noteLines: lines(note),
      pre: box(".sc-text.md pre"),
      table: box(".sc-text.md .md-table"),
      /** 26 列那张宽表的外壳：外壳该自己横滚，而不是把整块列表撑开 */
      wideTable: (() => {
        const el = [...list.querySelectorAll(".sc-text.md .md-table")].pop();
        return el
          ? { scrollW: el.scrollWidth, clientW: el.clientWidth, right: el.getBoundingClientRect().right }
          : null;
      })(),
      task: (() => {
        const el = list.querySelector(".sc-text.md li.task");
        if (!el) return null;
        const cs = getComputedStyle(el);
        return { listStyle: cs.listStyleType, marginLeft: parseFloat(cs.marginLeft) };
      })(),
      hr: (() => {
        const el = list.querySelector(".sc-text.md hr");
        if (!el) return null;
        const cs = getComputedStyle(el);
        return { top: cs.borderTopWidth, style: cs.borderTopStyle, bottom: cs.borderBottomWidth };
      })(),
    };
  });
}

let browser;
try {
  browser = await chromium.launch();
  const runs = [
    { width: 1400, scale: 1 },
    { width: 900, scale: 1 },
    { width: 900, scale: 1.5 },
  ];
  for (const { width, scale } of runs) {
    const tag = `[${width}px/${scale * 100}%]`;
    const context = await browser.newContext({ viewport: { width, height: 900 }, locale: "zh-CN" });
    await context.addInitScript((s) => {
      const p = JSON.parse(localStorage.getItem("pi.prefs") ?? "{}");
      p.scale = s;
      localStorage.setItem("pi.prefs", JSON.stringify(p));
    }, scale);
    const page = await context.newPage();
    page.on("pageerror", (e) => console.log("page error:", e.message));
    await page.goto(BASE, { waitUntil: "networkidle" });
    await page.waitForSelector(".session-card", { timeout: 8000 });
    await page.click('[data-act="scratch"]');
    await page.waitForSelector(".scratch-back:not([hidden]) .sc-text.md", { timeout: 8000 });
    await sleep(250);

    const m = await measure(page);
    check(
      `${tag} 列表没有横向溢出`,
      Boolean(m) && m.scrollW <= m.clientW + 1,
      m ? `scrollW=${m.scrollW} clientW=${m.clientW}` : "没找到 .scratch-list",
    );
    if (!m) continue;
    const outside = m.rows.filter((r) => r.right > m.right + 1 || r.left < m.left - 1);
    check(`${tag} 每一行都在列表可视区里`, outside.length === 0, JSON.stringify(outside));
    check(`${tag} 长列表项真的换行了`, (m.liLines ?? 0) > 1, `这类 li 占 ${m.liLines} 行`);
    check(
      `${tag} 列表项不出右边缘`,
      Boolean(m.li) && Number.isFinite(m.liInkRight) && m.liInkRight <= m.right + 1,
      `inkRight=${m.liInkRight} listRight=${m.right}`,
    );
    check(`${tag} 带长链接的段落换行了`, (m.noteLines ?? 0) > 1, `这类 p 占 ${m.noteLines} 行`);
    check(
      `${tag} 段落文字不出右边缘`,
      Boolean(m.note) && Number.isFinite(m.noteInkRight) && m.noteInkRight <= m.right + 1,
      `inkRight=${m.noteInkRight} listRight=${m.right}`,
    );
    check(`${tag} 段落不出右边缘`, Boolean(m.note) && m.note.right <= m.right + 1, JSON.stringify(m.note));
    check(`${tag} 代码块在自己的框里横滚`, Boolean(m.pre) && m.pre.scrollW > m.pre.clientW, JSON.stringify(m.pre));
    check(`${tag} 代码块不出右边缘`, Boolean(m.pre) && m.pre.right <= m.right + 1, JSON.stringify(m.pre));
    check(`${tag} 表格不出右边缘`, Boolean(m.table) && m.table.right <= m.right + 1, JSON.stringify(m.table));
    check(
      `${tag} 宽表在自己的框里横滚`,
      Boolean(m.wideTable) && m.wideTable.scrollW > m.wideTable.clientW + 1,
      JSON.stringify(m.wideTable),
    );
    check(
      `${tag} 宽表的外壳不出右边缘`,
      Boolean(m.wideTable) && m.wideTable.right <= m.right + 1,
      `wrapper=${m.wideTable?.right} listRight=${m.right}`,
    );
    check(`${tag} 复选框列表项不带项目符号`, m.task?.listStyle === "none", JSON.stringify(m.task));
    // 浏览器默认的 hr 是四面 inset 的 3D 槽；聊天区那条是 border:0 + 1px solid 顶边。
    // 宽度不能断言成 "1px"：`#app` 有 zoom，150% 字号下计算值是 0.667px。
    check(
      `${tag} 分隔线是 1px 细线`,
      m.hr?.style === "solid" && m.hr.bottom === "0px" && parseFloat(m.hr.top) > 0,
      JSON.stringify(m.hr),
    );
    await page.screenshot({ path: path.join(OUT, `scratch-${width}-${scale * 100}.png`) });
    await context.close();
  }
} finally {
  await browser?.close();
  server.close();
  wss.close();
}
console.log(bad ? `\n${bad} 项失败` : "\n全部通过");
process.exit(bad ? 1 : 0);
