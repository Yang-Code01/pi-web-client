/**
 * 技能面板（D115 / D655）：点面板以外的地方也能关；「用了几次」按真正发出去的 `/skill:` 算，
 * 不管它是从面板里挑的、从 `/` 补全里选的，还是直接在输入框里敲的。只挑不发不算。
 *
 * 桩桥 + 真 Chromium，起的是 `web/dist` 的静态文件，不需要 pi，也不花模型调用。
 * 桩桥的 `skills` 回答里 alpha 已经是 5 次；后面在输入框里发两次，面板下次打开就该重排。
 *
 * 跑：npm --prefix web run build && node probes/skill-palette.mjs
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

const PORT = Number(process.env.PI_WEB_PORT ?? 7924);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = path.join(REPO, ".scratch", "skill-palette", "shots");
fs.rmSync(path.dirname(OUT), { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

let failures = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await sleep(80);
  }
  throw new Error(`超时：${what}`);
};

const SESSION = {
  id: "probe-skill",
  name: "技能面板探针",
  cwd: REPO,
  file: null,
  owned: true,
  origin: "web",
  running: false,
  done: false,
  updatedAt: Date.now(),
  approvals: 0,
  asks: 0,
  locked: false,
  preview: "技能面板",
  permission: "ask",
};

// Already ranked the way the bridge's rankSkills() would hand it over: uses desc, lastUsed desc, name.
const SKILLS = [
  { name: "alpha", description: "最常用的那个", source: "user", uses: 5, lastUsed: 5_000 },
  { name: "beta", description: "第二常用", source: "user", uses: 3, lastUsed: 4_000 },
  { name: "gamma", description: "第三", source: "user", uses: 2, lastUsed: 3_000 },
  { name: "delta", description: "只用过一次", source: "user", uses: 1, lastUsed: 300 },
  { name: "epsilon", description: "只用过一次（更早）", source: "user", uses: 1, lastUsed: 200 },
  { name: "zeta", description: "只用过一次（最早）", source: "user", uses: 1, lastUsed: 100 },
  { name: "eta", description: "从来没用过", source: "project", uses: 0, lastUsed: 0 },
  { name: "theta", description: "从来没用过，这次在输入框里敲", source: "project", uses: 0, lastUsed: 0 },
];

const TUNNEL = { status: "off", url: null, error: null, updatedAt: Date.now() };
const seen = { skills: [], skillUsed: [], prompts: [], updates: [] };
let sock = null;
const reply = (msg) => sock?.readyState === 1 && sock.send(JSON.stringify(msg));
let templates = [
  { id: "t1", title: "详细讲讲", text: "请详细讲讲。" },
  { id: "t2", title: "举个例子", text: "请举一个例子。" },
];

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
      ws.send(
        JSON.stringify({
          type: "session",
          sessionId: SESSION.id,
          state: { ...SESSION },
          items: [{ kind: "user", id: "u1", text: "这里是一条历史消息。" }],
          approvals: [],
          asks: [],
          budget: null,
        }),
      );
    } else if (msg.type === "skills") {
      seen.skills.push(msg.sessionId ?? null);
      reply({ type: "skills", sessionId: SESSION.id, commands: SKILLS.map((s) => ({ ...s })) });
    } else if (msg.type === "commands") {
      reply({
        type: "commands",
        sessionId: SESSION.id,
        commands: SKILLS.map((s) => ({ name: `skill:${s.name}`, description: s.description, source: "skill" })),
      });
    } else if (msg.type === "skillUsed") {
      seen.skillUsed.push({ name: msg.name, sessionId: msg.sessionId });
    } else if (msg.type.startsWith("scratch.prompts.")) {
      // 与桥侧同款校验：超长拒绝，验「弹层不静默截断、保存被拒并提示」（#1209 Story 4）
      const tooLong =
        (msg.type === "scratch.prompts.add" || msg.type === "scratch.prompts.update") &&
        (String(msg.text ?? "").length > 4000 || String(msg.title ?? "").length > 80);
      if (tooLong) {
        reply({ type: "scratch.prompts.error", code: "too-long", action: msg.type });
      } else if (msg.type === "scratch.prompts.add") {
        templates.push({ id: "new", title: msg.title || msg.text, text: msg.text });
        reply({ type: "scratch.prompts", items: templates });
      } else if (msg.type === "scratch.prompts.update") {
        seen.updates.push({ id: msg.id, title: msg.title, text: msg.text });
        templates = templates.map((t) => (t.id === msg.id ? { ...t, title: msg.title, text: msg.text } : t));
        reply({ type: "scratch.prompts", items: templates });
      } else if (msg.type === "scratch.prompts.delete") {
        templates = templates.filter((t) => t.id !== msg.id);
        reply({ type: "scratch.prompts", items: templates });
      } else if (msg.type === "scratch.prompts.get") {
        reply({ type: "scratch.prompts", items: templates });
      }
    } else if (msg.type === "prompt") {
      seen.prompts.push({ text: msg.text, sessionId: msg.sessionId });
    }
  });
  ws.send(
    JSON.stringify({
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
      sessions: [SESSION],
      manage: { pin: [], order: [], archived: [] },
      trash: [],
      tunnel: TUNNEL,
    }),
  );
});

await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
console.log(`fake bridge on ${BASE}`);

let browser;
try {
  // 无头默认带 --hide-scrollbars，第 11 段要量滚动条，关掉它。
  browser = await chromium.launch({ ignoreDefaultArgs: ["--hide-scrollbars"] });
  const context = await browser.newContext({ viewport: { width: 1180, height: 860 }, locale: "zh-CN" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${BASE}/#/s/${SESSION.id}`, { waitUntil: "networkidle" });

  const composer = page.locator(".composer");
  const textarea = composer.locator("textarea");
  const skillsBtn = composer.locator('[data-act="skills"]');
  await until(async () => (await skillsBtn.count()) === 1, 8000, "技能 button");
  const palette = page.locator(".skill-pop");
  const rowNames = async () => page.locator(".skill-row .sk-name").allInnerTexts();

  // ---- 1. 初始顺序就是桥给的顺序（uses 多的在前）
  await skillsBtn.click();
  await until(async () => (await palette.count()) === 1, 4000, "palette open");
  await until(async () => (await rowNames()).length === 8, 4000, "all skill rows");
  check(
    "默认全部列出（按次数）",
    JSON.stringify(await rowNames()) ===
      JSON.stringify(["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta"]),
    JSON.stringify(await rowNames()),
  );
  await page.screenshot({ path: path.join(OUT, "1-open.png") });

  // ---- 2. 点面板以外的地方也能关
  await page.locator(".chat-scroll").click({ position: { x: 30, y: 30 } });
  await until(async () => (await palette.count()) === 0, 2000, "palette closed by outside click");
  check("点对话区关闭面板", (await palette.count()) === 0);

  // ---- 3. 技能按钮本身仍是「开 / 关」的切换，不会被外部点击逻辑抢掉
  await skillsBtn.click();
  await until(async () => (await palette.count()) === 1, 2000, "palette reopened");
  await skillsBtn.click();
  await until(async () => (await palette.count()) === 0, 2000, "palette toggled closed");
  check("技能按钮仍是切换", (await palette.count()) === 0);

  // ---- 4. 点面板内部不关；Esc 照旧关
  await skillsBtn.click();
  await until(async () => (await palette.count()) === 1, 2000, "palette open again");
  await page.locator(".skill-search").click();
  await page.keyboard.type("the");
  await until(async () => JSON.stringify(await rowNames()) === JSON.stringify(["theta"]), 2000, "filtered rows");
  check("点搜索框不关面板", (await palette.count()) === 1);
  await page.keyboard.press("Escape");
  await until(async () => (await palette.count()) === 0, 2000, "palette closed by Esc");
  check("Esc 仍能关", (await palette.count()) === 0);

  // ---- 5. 直接在输入框里敲 /skill: 并发出：算一次使用
  check("挑技能之前没有使用记录", seen.skillUsed.length === 0, JSON.stringify(seen.skillUsed));
  await textarea.click();
  await page.keyboard.type("/skill:theta");
  // 等 `/` 补全把这条技能列出来：文本已经完整，Enter 走「已完整输入 → 直接发送」。
  await until(
    async () => (await page.locator(".complete-row .complete-label").allInnerTexts()).includes("/skill:theta"),
    3000,
    "command completion for theta",
  );
  await page.keyboard.press("Enter");
  await until(async () => seen.prompts.some((p) => p.text === "/skill:theta"), 3000, "prompt sent");
  await until(async () => seen.skillUsed.some((u) => u.name === "theta"), 2000, "theta counted");
  check(
    "输入框里敲的 /skill: 被计数",
    JSON.stringify(seen.skillUsed.filter((u) => u.name === "theta")) ===
      JSON.stringify([{ name: "theta", sessionId: SESSION.id }]),
    JSON.stringify(seen.skillUsed),
  );
  check("计数跟着 prompt 的会话走", seen.skillUsed[0]?.sessionId === SESSION.id);

  // ---- 6. 从面板里挑一个但不发：不算；发出去才算
  await until(async () => (await textarea.inputValue()) === "", 2000, "composer cleared");
  await skillsBtn.click();
  await until(async () => (await palette.count()) === 1, 2000, "palette for pick");
  await page.locator(".skill-row").filter({ hasText: "alpha" }).click();
  await until(async () => (await page.locator(".skill-pop").count()) === 0, 2000, "palette closed by pick");
  check(
    "挑选后插入的是 /skill:alpha",
    (await textarea.inputValue()) === "/skill:alpha ",
    JSON.stringify(await textarea.inputValue()),
  );
  await sleep(400);
  check("只挑不发不算使用", !seen.skillUsed.some((u) => u.name === "alpha"), JSON.stringify(seen.skillUsed));
  await page.keyboard.press("Enter");
  await until(async () => seen.skillUsed.some((u) => u.name === "alpha"), 3000, "alpha counted");
  check(
    "面板挑的、发出去了才算",
    JSON.stringify(seen.skillUsed.filter((u) => u.name === "alpha")) ===
      JSON.stringify([{ name: "alpha", sessionId: SESSION.id }]),
    JSON.stringify(seen.skillUsed),
  );

  // ---- 7. 下次打开：刚用过的 theta 排位上升，alpha 的次数涨到 6 排第一
  await until(async () => (await textarea.inputValue()) === "", 2000, "composer cleared 2");
  await skillsBtn.click();
  await until(async () => (await rowNames()).length === 8, 2000, "palette rows after use");
  const ranked = await rowNames();
  check("刚用过的 alpha 回到第一", ranked[0] === "alpha", JSON.stringify(ranked));
  check(
    "重排顺序 = 次数 → 最近 → 名字",
    JSON.stringify(ranked) === JSON.stringify(["alpha", "beta", "gamma", "theta", "delta", "epsilon", "zeta", "eta"]),
    JSON.stringify(ranked),
  );
  await page.screenshot({ path: path.join(OUT, "2-ranked.png") });

  // ---- 8. /skill: 不在开头就不是 pi 要展开的命令，不计数
  await page.keyboard.press("Escape");
  await until(async () => (await palette.count()) === 0, 2000, "palette closed before negative test");
  await textarea.click();
  await page.keyboard.type("use /skill:eta now");
  await page.keyboard.press("Enter");
  await until(async () => seen.prompts.some((p) => p.text === "use /skill:eta now"), 3000, "negative prompt sent");
  await sleep(400);
  check("不在开头的 /skill: 不计数", !seen.skillUsed.some((u) => u.name === "eta"), JSON.stringify(seen.skillUsed));

  // ---- 9. 贴着「技能」按钮上方弹出（100% 与 150% 两档字号），不出视口
  const placed = async (label) => {
    await skillsBtn.click();
    await until(async () => (await palette.count()) === 1, 2000, `palette ${label}`);
    await sleep(500); // 等开场缩放动画走完再量
    const pop = await page.locator(".skill-panel").boundingBox();
    const btn = await skillsBtn.boundingBox();
    const arrow = await page.locator(".skill-arrow").boundingBox();
    const gap = btn.y - (pop.y + pop.height);
    const off = Math.abs(arrow.x + arrow.width / 2 - (btn.x + btn.width / 2));
    check(`${label}：底边在按钮上方`, gap > 0 && gap < 30, `gap=${gap}`);
    check(`${label}：箭头对准按钮`, off < 3, `off=${off}`);
    check(`${label}：整个在视口里`, pop.x >= 0 && pop.y >= 0 && pop.x + pop.width <= 1180, JSON.stringify(pop));
    await page.screenshot({ path: path.join(OUT, `3-${label}.png`) });
    await page.keyboard.press("Escape");
  };
  await textarea.fill("");
  await placed("100");
  await page.evaluate(() => document.getElementById("app").style.setProperty("--ui-scale", "1.5"));
  await placed("150");
  await page.evaluate(() => document.getElementById("app").style.removeProperty("--ui-scale"));

  // ---- 10. 模板视图：切换、预览、填入不发送、新建、删除、记住视图
  const mode = page.locator(".skill-mode");
  await skillsBtn.click();
  await sleep(500);
  const before = await mode.boundingBox();
  await mode.click();
  await until(async () => (await rowNames()).length === 2, 2000, "template rows");
  const after = await mode.boundingBox();
  check("切换钮原地不动", Math.abs(after.x - before.x) < 2, `${before.x} → ${after.x}`);
  check("按钮变成「技能」", (await mode.innerText()) === "技能", await mode.innerText());
  check("右侧预览是正文", (await page.locator(".skill-side-text").innerText()) === "请详细讲讲。");
  await sleep(600);
  await page.screenshot({ path: path.join(OUT, "4-templates.png") });
  await page.emulateMedia({ colorScheme: "dark" });
  await sleep(400);
  await page.screenshot({ path: path.join(OUT, "5-templates-dark.png") });
  await page.emulateMedia({ colorScheme: "light" });
  const sent = seen.prompts.length;
  await page.keyboard.press("2");
  await until(async () => (await palette.count()) === 0, 2000, "closed by template pick");
  check("模板填进输入框", (await textarea.inputValue()).startsWith("请举一个例子。"), await textarea.inputValue());
  await sleep(300);
  check("填入不发送", seen.prompts.length === sent);
  await skillsBtn.click();
  check("记住上次视图", (await mode.innerText()) === "技能", await mode.innerText());
  await page.locator(".skill-search").fill("新模板内容");
  await page.keyboard.press("Enter");
  await until(async () => templates.length === 3, 2000, "template added");
  check("新建并填入", (await textarea.inputValue()).includes("新模板内容"));
  await skillsBtn.click();
  await until(async () => (await rowNames()).length === 3, 2000, "three rows");
  await page.locator(".skill-row").filter({ hasText: "新模板内容" }).locator(".sk-del").click();
  await until(async () => (await rowNames()).length === 2, 2000, "template deleted");
  check("删除模板", templates.length === 2 && (await palette.count()) === 1);
  await mode.click();
  await until(async () => (await rowNames()).length === 8, 2000, "back to skills");
  check("能切回技能", (await mode.innerText()) === "模板", await mode.innerText());
  await page.keyboard.press("Escape");

  // ---- 10b. 模板「编辑 / 追加」（issue #1209，样张 A：居中弹层）
  await skillsBtn.click();
  await until(async () => (await palette.count()) === 1, 2000, "palette for tpl edit");
  await mode.click();
  await until(async () => (await rowNames()).length === 2, 2000, "template rows for edit");
  check("每行有编辑按钮", (await page.locator(".skill-row .sk-edit").count()) === 2);
  check(
    "页脚有追加按钮",
    (await page.locator(".skill-add").innerText()) === "＋ 追加模板",
    await page.locator(".skill-add").innerText(),
  );

  // 编辑：弹层预填 → 改正文 → 保存发 update 帧，列表与预览同步刷新
  await page.locator(".skill-row").filter({ hasText: "详细讲讲" }).locator(".sk-edit").click();
  await until(async () => (await page.locator(".tpl-sheet").count()) === 1, 2000, "sheet open");
  check("弹层预填名称", (await page.locator(".tpl-sheet-input").inputValue()) === "详细讲讲");
  check("弹层预填正文", (await page.locator(".tpl-sheet-text").inputValue()) === "请详细讲讲。");
  check(
    "字数计数在",
    (await page.locator(".tpl-sheet-count").innerText()).includes("6 / 4000"),
    await page.locator(".tpl-sheet-count").innerText(),
  );
  await page.screenshot({ path: path.join(OUT, "7-edit-sheet.png") });
  await page.locator(".tpl-sheet-text").fill("改过的正文。");
  await page.locator(".tpl-sheet-foot .btn.primary").click();
  await until(async () => seen.updates.length === 1, 2000, "update frame sent");
  check(
    "update 帧字段对",
    seen.updates[0].id === "t1" && seen.updates[0].text === "改过的正文。",
    JSON.stringify(seen.updates[0]),
  );
  await until(async () => (await page.locator(".tpl-sheet").count()) === 0, 2000, "sheet closed after save");
  check(
    "保存后列表刷新",
    templates[0].text === "改过的正文." || templates[0].text === "改过的正文。",
    templates[0].text,
  );
  check(
    "保存后预览同步",
    (await page.locator(".skill-side-text").innerText()).startsWith("改过的正文。"),
    await page.locator(".skill-side-text").innerText(),
  );

  // 取消：Esc 关掉弹层，不发写帧、不改数据
  await page.locator(".skill-row").filter({ hasText: "详细讲讲" }).locator(".sk-edit").click();
  await until(async () => (await page.locator(".tpl-sheet").count()) === 1, 2000, "sheet reopen");
  await page.locator(".tpl-sheet-text").fill("不该生效。");
  await page.keyboard.press("Escape");
  await until(async () => (await page.locator(".tpl-sheet").count()) === 0, 2000, "sheet closed by Esc");
  check("Esc 取消不改数据", seen.updates.length === 1 && templates[0].text === "改过的正文。", templates[0].text);
  // 点遮罩：既不关底下弹窗，也不关弹层（表单误触不丢内容）
  await page.locator(".skill-row").filter({ hasText: "详细讲讲" }).locator(".sk-edit").click();
  await until(async () => (await page.locator(".tpl-sheet").count()) === 1, 2000, "sheet for backdrop test");
  await page.locator(".tpl-sheet-back").click({ position: { x: 10, y: 10 } });
  await sleep(300);
  check("点遮罩不关弹窗也不关弹层", (await palette.count()) === 1 && (await page.locator(".tpl-sheet").count()) === 1);
  await page.keyboard.press("Escape");
  await until(async () => (await page.locator(".tpl-sheet").count()) === 0, 2000, "sheet closed after backdrop test");

  // 追加：空白弹层 → 保存只入库，不填进输入框
  const composerBefore = await textarea.inputValue();
  await page.locator(".skill-add").click();
  await until(async () => (await page.locator(".tpl-sheet").count()) === 1, 2000, "add sheet open");
  check("追加弹层是空白新建态", (await page.locator(".tpl-sheet-input").inputValue()) === "");
  await page.locator(".tpl-sheet-input").fill("追加一");
  await page.locator(".tpl-sheet-text").fill("追加的正文。");
  await page.locator(".tpl-sheet-foot .btn.primary").click();
  await until(async () => templates.length === 3, 2000, "template appended");
  await until(async () => (await page.locator(".tpl-sheet").count()) === 0, 2000, "add sheet closed");
  check("追加后列表多一行", (await rowNames()).includes("追加一"), JSON.stringify(await rowNames()));
  check("追加不填进输入框", (await textarea.inputValue()) === composerBefore, await textarea.inputValue());
  await page.screenshot({ path: path.join(OUT, "8-append-sheet.png") });

  // 超长正文：弹层不静默截断，保存被拒并 toast「太长」（评审 P1：Story 4）
  await page.locator(".skill-add").click();
  await until(async () => (await page.locator(".tpl-sheet").count()) === 1, 2000, "long sheet open");
  await page.locator(".tpl-sheet-text").fill("a".repeat(4001));
  const longLen = (await page.locator(".tpl-sheet-text").inputValue()).length;
  check("正文没被输入框静默截断", longLen === 4001, String(longLen));
  await page.locator(".tpl-sheet-foot .btn.primary").click();
  await until(async () => (await page.locator(".fail-toast").count()) === 1, 2000, "too-long toast");
  const toastText = await page.locator(".fail-toast").innerText();
  check("超长被拒并提示", toastText.includes("太长"), toastText);
  check("超长没入库", templates.length === 3 && seen.updates.length === 1);
  await until(async () => (await page.locator(".fail-toast").count()) === 0, 5000, "toast dismissed");

  // 清场：删掉追加的那条，切回技能视图
  await page.locator(".skill-row").filter({ hasText: "追加一" }).locator(".sk-del").click();
  await until(async () => templates.length === 2, 2000, "appended removed");
  await mode.click();
  await until(async () => (await rowNames()).length === 8, 2000, "back to skills 2");
  await page.keyboard.press("Escape");

  // ---- 11. 装不下就滚动，滚动条占得出宽度
  await page.setViewportSize({ width: 1180, height: 420 });
  await skillsBtn.click();
  await until(async () => (await palette.count()) === 1, 2000, "palette short");
  await sleep(500);
  const scroll = await page
    .locator(".skill-list")
    .evaluate((e) => ({ over: e.scrollHeight - e.clientHeight, bar: e.offsetWidth - e.clientWidth }));
  check("装不下时可滚动且滚动条可见", scroll.over > 0 && scroll.bar > 0, JSON.stringify(scroll));
  await sleep(600);
  await page.screenshot({ path: path.join(OUT, "6-scroll.png") });
  const list = page.locator(".skill-list");
  // 鼠标停着不动、纯按 ↓：滚动把别的行带到指针下面，选中项不能被它抢走。
  const box = await list.boundingBox();
  await page.mouse.move(box.x + 60, box.y + box.height / 2);
  for (let i = 0; i < 7; i++) {
    await page.keyboard.press("ArrowDown");
    await sleep(120);
  }
  await page.mouse.wheel(0, 0);
  await sleep(200);
  const selected = await list.evaluate((e) => [...e.children].findIndex((c) => c.classList.contains("on")));
  check("指针停在列表上时 ↓ 不跳回", selected === 7, `selected=${selected}`);
  await list.evaluate((e) => (e.scrollTop = e.scrollHeight));
  await page.locator(".skill-search").fill("a"); // 结果仍超过一屏
  const top = await list.evaluate((e) => ({ top: e.scrollTop, over: e.scrollHeight - e.clientHeight }));
  check("改搜索词后列表回顶", top.over > 0 && top.top === 0, JSON.stringify(top));
  await page.keyboard.press("Escape");

  check("页面没有 JS 异常", errors.length === 0, errors.join(" | "));
} finally {
  await browser?.close();
  wss.close();
  server.close();
}

console.log(failures ? `\n${failures} FAILED` : "\nALL OK");
process.exitCode = failures ? 1 : 0;
