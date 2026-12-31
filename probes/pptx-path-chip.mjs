/**
 * Probe: 反引号里「整段就是一个路径」的带空格 / 全角括号路径要能点，点开的 pptx 走站内翻页（D209）。
 *
 * 2026-12-07 的现场：`D:\月报\202410 (2)\202410\CASPh3月報….pptx` 在气泡里是一块灰 chip，点不动 ——
 * `md.ts` 的 `looksLikePath()` 用 `/\s/` 一票否决了带空格的整段路径。这条 probe 守两段：
 *
 *   1. **真转换**（先跑，要 Windows + PowerPoint，D209）：自己造一份 3 页 pptx 放在「目录带空格 + 文件名带
 *      全角括号」的位置，`slidesPdfStatus()` 走到 ready，首字节 `%PDF-`、页数 3。没有 PowerPoint
 *      就打印 SKIP（退出码仍 0）。这一步先跑，是因为它决定了第 2 段的假桥能不能端出真字节。
 *   2. **渲染 + 点击**（假桥，只读 web/dist）：那块 chip 是 `a.file-link.code`，点下去
 *      `POST /api/preview` 带的就是这条带空格的路径，浮窗 `.sld` 弹出、`.sd-name` 是文件名；
 *      D658 起默认进自绘工作台，点「纸面对照」后 `iframe.sld-frame` 指向 `/api/slides/pdf`，
 *      桥真的被要了那一份 PDF 字节。
 *
 * 为什么不断言像素：Playwright 自带的 Chromium 没有 PDF 插件，headless 里那个 iframe 永远是灰框
 * （D50 的 PDF 修订、D209 的验证记录）。所以断言停在「浮窗要了那份 PDF」这一层。
 *
 * Run: npm --prefix web run build && node --experimental-strip-types probes/pptx-path-chip.mjs
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { REPO, DIST, wsWrapper } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";
import { freePort } from "./port.mjs";

const { chromium } = await loadPlaywright();
const wsMod = await import(pathToFileURL(wsWrapper()).href);
const { WebSocketServer } = wsMod;

// 端口先探空再 listen（probes/port.mjs）：Windows 上刚关掉的监听端口留在 TIME_WAIT 里，写死端口连跑两次
// 会先在 listen 处 EADDRINUSE、一条 check 都跑不到；起始号也避开别的探针常用的 7941。
const PORT = Number(process.env.PPTX_CHIP_PORT ?? (await freePort(7951)));
const ROOT = path.join(REPO, ".scratch", "pptx-path-chip");
const OUT = path.join(ROOT, "shots");
const STATE = path.join(ROOT, "state");
const BASE = `http://127.0.0.1:${PORT}`;
const NAME = "CASPh3月報【终版】.pptx";
// 目录里带空格与括号、文件名里带全角括号 —— 就是现场那份的形状。
const DECK = path.join(ROOT, "月报 2026 (2)", "月报【终版】", NAME);

fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(STATE, { recursive: true });
fs.mkdirSync(path.dirname(DECK), { recursive: true });
/** 第 1 段真转出来的 PDF 有多大（0 = 没转）。第 2 段拿它分辨假桥端的是真产物还是 MINI_PDF 占位。 */
let convertedSize = 0;

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const results = [];
const skipped = [];
const skip = (name, why) => {
  skipped.push(name);
  console.log(` SKIP  ${name} — ${why}`);
};
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${detail ? ` — ${detail}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(100);
  }
  log(`timeout waiting for ${what}`);
  return false;
};

// ---------------------------------------------------------------- 第 1 段：真转换

/** 造一份 3 页 pptx。PowerShell 5.1 按 ANSI 读无 BOM 的 UTF-8，脚本里一个非 ASCII 都不能有。 */
function makeDeck() {
  const ps = path.join(ROOT, "make-deck.ps1");
  fs.writeFileSync(
    ps,
    [
      "param([string]$Out)",
      "$ErrorActionPreference = 'Stop'",
      "$pp = New-Object -ComObject PowerPoint.Application",
      "$pp.DisplayAlerts = 1",
      "$pres = $pp.Presentations.Add($false)",
      "for ($i = 0; $i -lt 3; $i++) {",
      "  $slide = $pres.Slides.Add($i + 1, 1)",
      "  $slide.Shapes.Title.TextFrame.TextRange.Text = 'Slide ' + ($i + 1)",
      "}",
      "$pres.SaveAs($Out, 24)",
      "$pres.Close()",
      "$pp.Quit()",
    ].join("\r\n"),
    "utf8",
  );
  execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ps, "-Out", DECK], {
    stdio: "ignore",
    timeout: 180_000,
  });
}

try {
  // PI_WEB_STATE 决定缓存目录（docpdf/service.ts 的 statePath），别写进用户真正的 state 里。
  process.env.PI_WEB_STATE = STATE;
  const { probePowerpoint } = await import("../bridge/src/slides/powerpoint.ts");
  const { slidesPdfFile, slidesPdfStatus } = await import("../bridge/src/slides/index.ts");
  const probe = probePowerpoint();
  if (!probe.available) {
    log(`SKIP 真转换：这台机器没有 PowerPoint（${probe.exe ?? "找不到 POWERPNT.EXE"}）`);
  } else {
    makeDeck();
    const st = fs.statSync(DECK);
    check("造出了 3 页 pptx（目录带空格与括号、文件名带【】）", st.size > 10_000, `${st.size} bytes`);
    const t0 = Date.now();
    const first = await slidesPdfStatus(DECK, st.mtimeMs);
    check("第一次问状态 → pending（转换在后台跑）", first.status === "pending", JSON.stringify(first));
    let out = null;
    // 桥自己的转换超时是 180s（slides/index.ts 的 timeoutMs），这里的轮询必须比它长：否则冷启动慢的机器会
    // 先判「转换没跑完」，而下一段又拿占位 PDF 蒙过去，一次成功但慢的转换会被记成回归。
    for (let i = 0; i < 200 && !out; i++) {
      await sleep(1000);
      out = await slidesPdfFile(first.id);
      if (!out) {
        const now = await slidesPdfStatus(DECK, st.mtimeMs);
        if (now.status === "failed") {
          check("转换失败", false, JSON.stringify(now));
          break;
        }
      }
    }
    check("真转换跑完（PowerPoint COM → PDF）", Boolean(out), `${Date.now() - t0}ms`);
    if (out) {
      const bytes = fs.readFileSync(out.file);
      convertedSize = bytes.length;
      check(
        "产物首字节是 %PDF-",
        bytes.subarray(0, 5).toString("latin1") === "%PDF-",
        bytes.subarray(0, 8).toString("latin1"),
      );
      const pages = (bytes.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;
      check("页数是 3", pages === 3, String(pages));
      const again = await slidesPdfStatus(DECK, st.mtimeMs);
      check("第二次问状态 → ready（缓存命中）", again.status === "ready", JSON.stringify(again));
    }
  }
} catch (err) {
  check("真转换没有炸", false, String(err?.message ?? err));
}

// ---------------------------------------------------------------- 第 2 段：渲染 + 点击

/** 一份能过 PDF 查看器的极简 PDF（第 2 段跳过时也用得上）。 */
const MINI_PDF = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj
trailer<</Root 1 0 R>>
%%EOF`;

const MIME = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".json": "application/json",
};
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
const SESSIONS = [
  {
    id: "probe-a",
    name: "带空格的路径",
    cwd: ROOT,
    file: null,
    owned: false,
    origin: "disk",
    running: false,
    done: false,
    updatedAt: Date.now(),
    approvals: 0,
    asks: 0,
    locked: false,
    preview: "演示文稿",
  },
];
// 现场那条消息的形状：路径整段在反引号里，前后都还有正文。
const ITEMS = [
  { kind: "user", id: "u1", ts: Date.now() - 60_000, text: "改好的 ppt 在哪" },
  {
    kind: "assistant",
    id: "a1",
    ts: Date.now() - 50_000,
    model: "pi",
    text: ["**改好的 PPT**", "", `\`${DECK}\``, "", "（改动只在 45 / 46 / 47 / 49 四页。）"].join("\n\n"),
  },
];

const asked = [];
const pdfAsked = [];
let sawPdfBytes = null;
let servedFromCache = false;
let servedSize = 0;

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", BASE);
  if (url.pathname === "/healthz") return res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
  if (url.pathname === "/api/login" && req.method === "POST") {
    return res
      .writeHead(200, { "content-type": "application/json", "set-cookie": "pwc=probe; Path=/; HttpOnly; SameSite=Lax" })
      .end('{"ok":true}');
  }
  if (url.pathname === "/api/me")
    return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(ME));
  if (url.pathname === "/api/preview" && req.method === "POST") {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      asked.push(String(body.path ?? ""));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          token: "tok",
          rel: NAME,
          name: NAME,
          abs: DECK,
          root: path.dirname(DECK),
          size: 40,
          mtime: Date.now(),
          kind: "slides",
          slides: { pages: 3, engine: true },
        }),
      );
    });
    return;
  }
  if (url.pathname === "/api/slides/meta" && req.method === "POST") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(
      JSON.stringify({
        mtime: Date.now(),
        meta: {
          format: "pptx",
          readOnly: false,
          width: 12192000,
          height: 6858000,
          title: "",
          theme: {
            name: "Office",
            colors: {
              dk1: "#000000",
              lt1: "#ffffff",
              dk2: "#1f2937",
              lt2: "#f3f4f6",
              accent1: "#2563eb",
              accent2: "#e86e25",
            },
            fonts: {},
          },
          masters: [],
          layouts: [],
          sections: [],
          slides: [1, 2, 3].map((n) => ({
            id: 255 + n,
            part: `ppt/slides/slide${n}.xml`,
            index: n - 1,
            title: `Slide ${n}`,
            hidden: false,
            transition: { kind: "none", advClick: true },
            notesPreview: "",
            outline: [],
            commentCount: 0,
          })),
          commentsEnabled: false,
          hasNotes: false,
          show: {},
          firstSlideNumber: 1,
          degraded: [],
        },
      }),
    );
  }
  if (url.pathname === "/api/slides/page" && req.method === "POST") {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      let part = "ppt/slides/slide1.xml";
      try {
        part = JSON.parse(raw || "{}").part || part;
      } catch {
        /* default */
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          slide: {
            id: 256,
            part,
            index: 0,
            hidden: false,
            transition: { kind: "none", advClick: true },
            shapes: [],
            notes: "",
            comments: [],
            anim: [],
          },
        }),
      );
    });
    return;
  }
  if (url.pathname === "/api/slides/pdf" && req.method === "POST") {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      pdfAsked.push("post");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "pdf-1", status: "ready" }));
    });
    return;
  }
  if (url.pathname === "/api/slides/pdf") {
    pdfAsked.push(url.searchParams.get("id") ?? "");
    const file = path.join(STATE, "slides-pdf");
    const pdf = (() => {
      try {
        const hit = fs.readdirSync(file).find((n) => n.endsWith(".pdf"));
        return hit ? fs.readFileSync(path.join(file, hit)) : null;
      } catch {
        return null;
      }
    })();
    const bytes = pdf ?? Buffer.from(MINI_PDF, "latin1");
    sawPdfBytes = bytes.subarray(0, 5).toString("latin1");
    servedFromCache = Boolean(pdf);
    servedSize = bytes.length;
    res.writeHead(200, {
      "content-type": "application/pdf",
      "content-disposition": "inline",
      "cache-control": "no-store",
    });
    return res.end(bytes);
  }
  const rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\//, "");
  const file = path.join(DIST, rel);
  if (!path.resolve(file).startsWith(path.resolve(DIST)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    return res.writeHead(404, { "content-type": "text/plain" }).end("nope");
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
    if (msg.type === "subscribe") {
      ws.send(
        JSON.stringify({
          type: "session",
          sessionId: "probe-a",
          state: SESSIONS[0],
          items: ITEMS,
          approvals: [],
          asks: [],
          budget: null,
        }),
      );
    }
  });
  ws.send(
    JSON.stringify({
      type: "hello",
      me: ME,
      sessions: SESSIONS,
      manage: { pin: [], order: [], archived: [] },
      trash: [],
      tunnel: TUNNEL,
    }),
  );
});

await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
log("fake bridge on", BASE);

let browser = null;
try {
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "zh-CN" });
  const page = await context.newPage();
  page.on("pageerror", (e) => log("page error:", e.message));
  await page.goto(BASE, { waitUntil: "networkidle" });
  await until(async () => (await page.locator(".session-card").count()) >= 1, 8000, "session cards");
  await page.locator(".session-card").first().click();
  await until(async () => (await page.locator(".msg").count()) >= 2, 8000, "messages");

  // 这块 chip 以前是 <code>（灰底、点不动），现在必须是链接。
  const chip = page.locator(".msg a.file-link.code").first();
  const chipCount = await page.locator(".msg a.file-link.code").count();
  check("带空格的路径渲染成了链接（不是灰 chip）", chipCount === 1, `${chipCount} 个`);
  const chipText = await chip.textContent().catch(() => null);
  check("链接文字就是那条路径", (chipText ?? "").trim() === DECK, JSON.stringify(chipText));
  const chipTitle = await chip.getAttribute("title").catch(() => null);
  check("title 原样带路径", chipTitle === `预览 ${DECK}`, JSON.stringify(chipTitle));
  await page.screenshot({ path: path.join(OUT, "1-chip.png") });

  await chip.click();
  const askedPath = await (async () => {
    await until(async () => asked.length > 0, 8000, "POST /api/preview");
    return asked[0];
  })();
  check("点下去请求体就是这条带空格的绝对路径", askedPath === DECK, JSON.stringify(askedPath));

  const dialog = page.locator(".sld").first();
  const opened = await until(async () => (await dialog.count()) > 0, 10_000, "slides dialog");
  check("浮窗弹出来了（.sld，不是 viewer 面板）", opened);
  const dlgName = await dialog
    .locator(".sd-name")
    .textContent()
    .catch(() => null);
  check("浮窗标题是文件名", dlgName === NAME, JSON.stringify(dlgName));
  check("没有走 viewer 面板（slides 不在 .viewer 里）", (await page.locator(".viewer .viewer-name").count()) === 0);

  // D658：默认进自绘工作台，切到「纸面对照」才挂 PDF iframe。
  const modeTab = dialog.locator(".sls-modetab", { hasText: "纸面对照" });
  const haveModeTab = await until(async () => (await modeTab.count()) > 0, 8000, "paper mode tab");
  check("D658 默认自绘工作台（有「纸面对照」切换）", haveModeTab);
  await modeTab.click();
  const framed = await until(async () => (await dialog.locator("iframe.sld-frame").count()) > 0, 15_000, "sld-frame");
  check("切「纸面对照」后挂上了 PDF iframe", framed);
  const src = await dialog
    .locator("iframe.sld-frame")
    .getAttribute("src")
    .catch(() => null);
  check("iframe 指向 /api/slides/pdf", Boolean(src && src.includes("/api/slides/pdf")), JSON.stringify(src));
  await until(async () => sawPdfBytes !== null, 10_000, "GET /api/slides/pdf");
  check("桥真被要了那份 PDF 字节", sawPdfBytes === "%PDF-", JSON.stringify(sawPdfBytes));
  // 没 PowerPoint（或真转换失败）时假桥回落到 12 字节的 MINI_PDF 占位 —— 那种情况下这一段不算验过，
  // 报 SKIP 而不是 ok（失败已经在第 1 段记过了），否则「端出真字节」这句头注就是空话。
  if (convertedSize) {
    check(
      "端出的是真转换出来的那份 PDF，不是占位",
      servedFromCache && servedSize === convertedSize,
      `fromCache=${servedFromCache} size=${servedSize} 真产物=${convertedSize}`,
    );
  } else skip("端出的是真转换出来的那份 PDF，不是占位", "没有 PowerPoint（或转换失败），假桥回落到 MINI_PDF");
  check("先 POST 状态再 GET 字节（两阶段）", pdfAsked[0] === "post", JSON.stringify(pdfAsked));
  await page.screenshot({ path: path.join(OUT, "2-dialog.png") });

  fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify(results, null, 2), "utf8");
  const bad = results.filter((r) => !r.ok).length;
  log(
    bad ? `${bad} FAILED` : `ALL OK (${results.length} 项 pass${skipped.length ? `, ${skipped.length} 项 skip` : ""})`,
  );
  process.exitCode = bad ? 1 : 0;
} finally {
  await browser?.close();
  server.close();
  wss.close();
}
