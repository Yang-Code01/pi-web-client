/**
 * Probe: 右栏第五颗「工作流」页签 + 可配置可见性（浏览器默认关，代码评审 / 工作流默认开）。
 *
 * 用 stub 桥把右栏画出来（一颗批准卡就够），不碰真的 pi。它守的是：
 * 1. 默认五颗里只有浏览器不画；工作流页签按方案 A 画选择器、进度、步骤。
 * 2. 点步骤圆点能手动完成，进度与当前步当场变；刷新后还在（localStorage 按会话存）。
 * 3. 设置里开浏览器 → 第二颗出现；关代码评审且当前停在评审 → 回落「需要你」。
 * 4. 220px 最窄时页签换行、不横向溢出；工作流面板不裁字。
 *
 * Run: npm --prefix web run build && node probes/workflow-panel.mjs
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { REPO, DIST as DIST_RAW, wsWrapper } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";
import { freePort } from "./port.mjs";

const { chromium } = await loadPlaywright();
const wsMod = await import(pathToFileURL(wsWrapper()).href);
const { WebSocketServer } = wsMod;

const PORT = await freePort(Number(process.env.PI_WEB_PORT ?? 7958));
const DIST = path.resolve(DIST_RAW);
const OUT = path.join(REPO, ".scratch/workflow-panel/shots");
const BASE = `http://127.0.0.1:${PORT}`;
fs.rmSync(path.dirname(OUT), { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

let bad = 0;
const ok = (cond, what) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${what}`);
  if (!cond) bad += 1;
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

const MIME = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".json": "application/json",
};
const APPROVALS = [
  { id: "ap-1", sessionId: "probe-workflow", title: "一条批准", message: "只为让右栏画出来。", createdAt: Date.now() },
];
const ITEMS = [
  {
    id: "u1",
    kind: "user",
    text: "/skill:grill-with-docs 先把需求问清楚",
    skill: "grill-with-docs",
    images: [],
    ts: "2026-11-30T03:00:00.000Z",
  },
  {
    id: "s1",
    kind: "skill",
    name: "to-spec",
    description: "写一份规格",
    why: "需求问完了",
    path: "C:/skills/to-spec/SKILL.md",
    ts: "2026-11-30T05:00:00.000Z",
  },
  {
    id: "t1",
    kind: "tool",
    name: "write",
    args: { path: "docs/spec.md" },
    result: "wrote docs/spec.md",
    status: "ok",
    ts: "2026-11-30T05:30:00.000Z",
  },
];
const SESSION = {
  id: "probe-workflow",
  name: "工作流页签探针",
  cwd: REPO,
  file: null,
  owned: true,
  origin: "disk",
  running: false,
  done: false,
  updatedAt: Date.now(),
  approvals: APPROVALS.length,
  asks: 0,
  locked: false,
  preview: "验工作流页签",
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
const PREFS = { chrome: {}, labels: true, panelTabs: {} };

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
    return res.end(JSON.stringify(ME));
  }
  if (url.pathname === "/api/artifacts/list" && req.method === "POST") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(
      JSON.stringify({
        items: [
          {
            path: "docs/spec.md",
            abs: path.join(REPO, "docs/spec.md"),
            status: "new",
            tool: "write",
            writes: 1,
            added: 42,
            removed: 0,
            estimate: false,
            binary: false,
            diffable: true,
            sizeBefore: 0,
            sizeAfter: 1200,
          },
        ],
        summary: { new: 1, modified: 0, same: 0, deleted: 0, unknown: 0, added: 42, removed: 0 },
        baseline: "exact",
      }),
    );
  }
  const rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\//, "");
  const file = path.resolve(DIST, rel);
  const inside = file === DIST || file.startsWith(DIST + path.sep);
  if (!inside || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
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
/** 页面发给桥的工作流 hint（workflow.set 与 prompt 携带的都记）：最后一份是什么。 */
const HINTS = [];
/** 自定义工作流（D492）：桥那边的两处存储，用内存假装。 */
const STORE = { global: [], project: [] };
const SAVES = [];
const SKILLS = [
  { name: "diagnose", description: "排查 bug", source: "user", uses: 3, lastUsed: 0, viewable: true },
  { name: "tdd", description: "测试先行", source: "user", uses: 1, lastUsed: 0, viewable: true },
];
wss.on("connection", (ws) => {
  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (msg.type === "workflow.set") HINTS.push(msg.workflow ?? null);
    if (msg.type === "skills") {
      ws.send(JSON.stringify({ type: "skills", sessionId: SESSION.id, commands: SKILLS }));
    }
    if (typeof msg.type === "string" && msg.type.startsWith("workflows.")) {
      const scope = msg.scope === "global" ? "global" : "project";
      const reply = { type: "workflows", sessionId: SESSION.id };
      if (msg.type === "workflows.save" && msg.workflow) {
        SAVES.push({ scope, workflow: msg.workflow });
        STORE[scope] = [...STORE[scope].filter((w) => w.id !== msg.workflow.id), msg.workflow];
        Object.assign(reply, { saved: msg.workflow.id, scope });
      }
      if (msg.type === "workflows.delete") STORE[scope] = STORE[scope].filter((w) => w.id !== msg.id);
      ws.send(JSON.stringify({ ...reply, global: STORE.global, project: STORE.project, hasProject: true }));
    }
    if (msg.type === "subscribe") {
      ws.send(
        JSON.stringify({
          type: "session",
          sessionId: SESSION.id,
          state: SESSION,
          items: ITEMS,
          approvals: APPROVALS,
          asks: [],
          budget: null,
        }),
      );
    }
    if (msg.type === "ui.set" && msg.panelTabs && typeof msg.panelTabs === "object") {
      for (const [id, on] of Object.entries(msg.panelTabs)) {
        if (on === null) delete PREFS.panelTabs[id];
        else if (typeof on === "boolean") PREFS.panelTabs[id] = on;
      }
      for (const client of wss.clients)
        if (client.readyState === 1) client.send(JSON.stringify({ type: "ui", ui: PREFS }));
    }
  });
  ws.send(
    JSON.stringify({
      type: "hello",
      me: ME,
      sessions: [SESSION],
      manage: { pin: [], order: [], archived: [] },
      trash: [],
      tunnel: TUNNEL,
      ui: PREFS,
    }),
  );
});

await new Promise((r) => server.listen(PORT, "127.0.0.1", r));

let page;
const labels = () =>
  page
    .locator(".pane[data-region='queue'] .exec-tabs button")
    .evaluateAll((els) => els.map((el) => el.dataset.execTab));
const openRail = async () => {
  const tab = page.locator('.tabs button[data-tab="queue"]');
  if (await page.evaluate(() => document.documentElement.dataset.compact === "true")) await tab.click();
  await until(
    async () => (await page.locator(".pane[data-region='queue'] .exec-tabs button").count()) >= 4,
    8000,
    "tab bar",
  );
};
const clickTab = async (id) => {
  const btn = page.locator(`.pane[data-region='queue'] .exec-tabs button[data-exec-tab="${id}"]`);
  if (!(await btn.count())) return false;
  await btn.click();
  await sleep(80);
  return (await btn.getAttribute("class"))?.includes("on") ?? false;
};
const openSettings = async () => {
  await page.locator("button.set-btn").click();
  await until(async () => (await page.locator(".st-console").count()) === 1, 8000, "settings sheet");
  await page.locator('.st-tabs__btn[data-tab="look"]').click();
  await page.locator(".st-nav button", { hasText: "界面元素" }).click();
  await until(async () => (await page.locator(".panel-tabs-group").count()) === 1, 8000, "panel tabs group");
};
const closeSettings = async () => {
  await page.locator(".st-head__actions button", { hasText: "关闭" }).click();
  await until(async () => (await page.locator(".st-console").count()) === 0, 8000, "settings closed");
};
const togglePanelTab = async (id, on) => {
  const input = page.locator(`input[data-act="pt-${id}"]`);
  if ((await input.isChecked()) !== on) await input.click({ force: true });
  await sleep(250);
};

let browser;
try {
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
  page = await context.newPage();
  page.on("pageerror", (e) => console.log("page error:", e.message));
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.evaluate(() => {
    const prefs = JSON.parse(localStorage.getItem("pi.prefs") ?? "{}");
    localStorage.setItem("pi.prefs", JSON.stringify({ ...prefs, scale: 1, theme: "mac-light" }));
    localStorage.removeItem("pi.queueW");
  });
  await page.reload({ waitUntil: "networkidle" });
  await openRail();
  await page
    .locator(".session-card")
    .first()
    .click()
    .catch(() => {});
  await sleep(120);

  console.log("\n— 默认可见性");
  ok(
    JSON.stringify(await labels()) === JSON.stringify(["needs", "exec", "review", "workflow"]),
    `默认四颗：${(await labels()).join(" / ")}（浏览器不画）`,
  );

  console.log("\n— 工作流页签");
  ok(await clickTab("workflow"), "点得到工作流页签");
  ok((await page.locator(".pane[data-region='queue'] .wf-panel").count()) === 1, "画出了工作流面板");
  ok((await page.locator(".pane[data-region='queue'] .wf-step").count()) === 7, "主流程七步都在");

  console.log("\n— 合约开关");
  ok((await page.locator('[data-act="wf-active"]').isChecked()) === false, "合约开关缺省关");
  ok(HINTS.length > 0 && HINTS.every((h) => h === null), `没开合约时只发 null（${JSON.stringify(HINTS)}）`);
  await page.locator('[data-act="wf-active"]').check();
  await until(async () => HINTS.at(-1) !== null && HINTS.at(-1) !== undefined, 8000, "hint after active");
  ok(HINTS.at(-1)?.workflow === "matt-main", `开了合约才发当前步（${JSON.stringify(HINTS.at(-1))}）`);

  console.log("\n— 分叉");
  ok((await page.locator('[data-act="wf-next-implement-spec"]').count()) === 1, "拆票步给「并行实现」分叉");
  await page.locator('[data-act="wf-next-implement-spec"]').click();
  ok((await page.locator('.wf-title:has-text("并行实现")').count()) === 1, "选并行实现后路径里出现并行实现");
  ok((await page.locator(".pane[data-region='queue'] .wf-step").count()) === 7, "并行路径替换实现步，仍是七步");
  await page.locator(".pane[data-region='queue']").screenshot({ path: path.join(OUT, "workflow-branch.png") });
  await page.locator('[data-act="wf-next-implement"]').click();
  ok((await page.locator('.wf-title:has-text("并行实现")').count()) === 0, "切回逐票后并行实现从路径里消失");
  ok((await page.locator(".pane[data-region='queue'] .wf-step").count()) === 7, "逐票路径回到七步");

  console.log("\n— 步骤产物");
  await page.locator('.wf-step:has-text("写规格") .wf-art').click();
  await page.waitForSelector(".wf-sheet");
  ok((await page.locator(".wf-sheet").count()) === 1, "产物弹窗打开");
  await until(
    async () => (await page.locator('.wf-sheet .art-row:has-text("spec.md")').count()) === 1,
    8000,
    "artifact row",
  );
  ok((await page.locator('.wf-sheet .art-row:has-text("spec.md")').count()) === 1, "弹窗列出这一步的文件");
  ok((await page.locator('.wf-sheet .wf-sec-title:has-text("这一步的文件")').count()) === 1, "有文件分区");
  ok((await page.locator('.wf-sheet .wf-sec-title:has-text("对话摘要")').count()) === 1, "有对话摘要分区");
  await page.locator(".wf-sheet").screenshot({ path: path.join(OUT, "workflow-step.png") });
  await page.locator(".wf-sheet .sheet-head .btn").click();
  await until(async () => (await page.locator(".wf-sheet").count()) === 0, 8000, "wf sheet closed");

  console.log("\n— 说明 · 流程图");
  await page.locator('[data-act="wf-explain"]').click();
  await page.waitForSelector(".wf-graph-sheet");
  ok(
    (await page.locator(".wf-graph-sheet .wf-g-node").count()) === 8,
    "流程图列出主流程的全部 8 步（含不在当前路线上的）",
  );
  ok(
    (await page.locator('.wf-graph-sheet .wf-g-node.off[data-step="implement-spec"]').count()) === 1,
    "没选的并行实现标成「不在当前路线」",
  );
  ok((await page.locator('.wf-graph-sheet .wf-g-node.cur[data-step="tickets"]').count()) === 1, "当前步高亮在拆成票");
  ok(
    (await page.locator('.wf-graph-sheet path.wf-g-edge.on[data-edge="tickets>implement"]').count()) === 1,
    "当前路线的边是实线",
  );
  ok(
    (await page.locator('.wf-graph-sheet path.wf-g-edge:not(.on)[data-edge="tickets>implement-spec"]').count()) === 1,
    "另一条路是虚线",
  );
  ok((await page.locator(".wf-graph-sheet .wf-g-name").innerText()).includes("拆成票"), "打开时右侧是当前步");
  await page.locator('.wf-graph-sheet .wf-g-node[data-step="review"]').click();
  const from = await page.locator(".wf-graph-sheet .wf-g-info").innerText();
  ok(from.includes("实现") && from.includes("并行实现"), `点汇合点：来自两条路 ${JSON.stringify(from)}`);
  await page.locator('.wf-graph-sheet .wf-g-node[data-step="spec"]').click();
  const skillCard = page.locator(".wf-graph-sheet .wf-g-skill-desc");
  ok((await skillCard.count()) === 1, "有技能说明的步在右栏画出一张卡片");
  const cardText = (await skillCard.count()) ? await skillCard.innerText() : "";
  ok(
    cardText.includes("to-spec") && cardText.includes("把当前对话里已经谈定"),
    `卡片含技能名与说明：${JSON.stringify(cardText)}`,
  );
  const cardOrder = await page.locator(".wf-graph-sheet .wf-g-detail").evaluate((detail) => {
    const info = detail.querySelector(".wf-g-info");
    const card = detail.querySelector(".wf-g-skill-desc");
    const about = detail.parentElement?.querySelector(".wf-g-about");
    if (!info || !card || !about) return false;
    const after = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    return after(info, card) && after(card, about);
  });
  ok(cardOrder, "技能说明卡片在信息表下方、「关于流程」上方");
  const boxes = await page.$$eval(".wf-graph-sheet .wf-g-node", (nodes) =>
    nodes.map((n) => {
      const r = n.getBoundingClientRect();
      return [r.left, r.top, r.right, r.bottom];
    }),
  );
  const overlap = boxes.some((a, i) =>
    boxes.some((b, j) => j > i && a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]),
  );
  ok(!overlap, "节点互不重叠");
  await page.locator(".wf-graph-sheet").screenshot({ path: path.join(OUT, "workflow-graph.png") });
  await page.locator(".wf-graph-sheet .sheet-head .btn").click();
  await until(async () => (await page.locator(".wf-graph-sheet").count()) === 0, 8000, "graph sheet closed");

  console.log("\n— 自定义工作流：在流程里插入 skill");
  await page.locator('[data-act="wf-edit"]').click();
  await page.waitForSelector(".wf-graph-sheet");
  ok(
    (await page.locator('.wf-graph-sheet [data-act="wf-mode-edit"][aria-checked="true"]').count()) === 1,
    "「编辑流程」直接进编辑模式",
  );
  ok((await page.locator(".wf-graph-sheet .wf-g-plus").count()) > 0, "连线上有「+」");
  ok(await page.locator('.wf-graph-sheet [data-act="wf-save"]').isDisabled(), "没改动时保存是灰的");
  await page.locator('.wf-graph-sheet [data-act="wf-plus-tickets>implement"]').click();
  await page.waitForSelector(".wf-skill-menu");
  await until(async () => (await page.locator(".wf-skill-menu .wf-skill-item.skill").count()) >= 2, 8000, "skill list");
  await page.locator(".wf-skill-menu .wf-skill-search").fill("tdd");
  await sleep(80);
  ok((await page.locator(".wf-skill-menu .wf-skill-item.skill").count()) === 1, "搜索能筛 skill");
  await page.locator(".wf-graph-sheet").screenshot({ path: path.join(OUT, "workflow-edit-menu.png") });
  await page.locator(".wf-skill-menu .wf-skill-item.skill").first().click();
  await sleep(120);
  ok((await page.locator(".wf-skill-menu").count()) === 0, "选完菜单收起");
  ok((await page.locator(".wf-graph-sheet .wf-g-node").count()) === 9, "多了一步");
  const skillSel = await page.locator('.wf-graph-sheet [data-act="wf-ed-skill"]').inputValue();
  ok(skillSel === "tdd", `新步选中、skill 是 tdd：${skillSel}`);
  await page.locator('.wf-graph-sheet [data-act="wf-ed-label"]').fill("测试先行");
  await page.locator('.wf-graph-sheet [data-act="wf-ed-label"]').blur();
  const noteInput = page.locator('.wf-graph-sheet [data-act="wf-ed-skilldesc"]');
  ok((await noteInput.count()) === 1, "编辑器有技能说明输入框");
  const NOTE_TEXT = "测试先行的技能说明：先写失败的测试，再让它变绿。";
  await noteInput.fill(NOTE_TEXT);
  await noteInput.blur();
  ok((await page.locator('.wf-graph-sheet [data-act="wf-restore"]').count()) === 0, "内置还没存，不出现「还原内置」");
  await page.locator(".wf-graph-sheet").screenshot({ path: path.join(OUT, "workflow-edit.png") });
  const saveBtn = page.locator('.wf-graph-sheet [data-act="wf-save"]');
  ok(!(await saveBtn.isDisabled()), "改动后保存可点");
  await saveBtn.click();
  await until(async () => SAVES.length === 1, 8000, "save frame");
  const saved = SAVES[0].workflow;
  ok(
    SAVES[0].scope === "project" && saved.id === "matt-main",
    `默认存到项目、覆盖内置 id：${SAVES[0].scope} ${saved.id}`,
  );
  const ins = saved.steps.find((s) => s.skill === "tdd");
  const tk = saved.steps.find((s) => s.id === "tickets");
  ok(
    !!ins && ins.label === "测试先行" && ins.next?.[0] === "implement",
    `新步在拆成票与实现之间：${JSON.stringify(ins)}`,
  );
  ok(ins?.skillDesc === NOTE_TEXT, `保存带上技能说明：${JSON.stringify(ins?.skillDesc)}`);
  ok(tk?.next?.includes(ins?.id) && !tk?.next?.includes("implement"), `拆成票改指向新步：${JSON.stringify(tk?.next)}`);
  await until(
    async () => (await page.locator('.wf-graph-sheet [data-act="wf-mode-view"][aria-checked="true"]').count()) === 1,
    8000,
    "back to view",
  );
  ok((await page.locator(".wf-graph-sheet .wf-g-badge").innerText()).includes("已改"), "徽标变成「内置·已改」");
  await page.locator(`.wf-graph-sheet .wf-g-node[data-step="${ins?.id}"]`).click();
  const savedCardCount = await page.locator(".wf-graph-sheet .wf-g-skill-desc").count();
  const savedCard = savedCardCount ? await page.locator(".wf-graph-sheet .wf-g-skill-desc").innerText() : "";
  ok(savedCard.includes("测试先行的技能说明"), `保存后查看态显示新技能说明：${JSON.stringify(savedCard)}`);
  await page.locator(".wf-graph-sheet .sheet-head .btn").click();
  await until(async () => (await page.locator(".wf-graph-sheet").count()) === 0, 8000, "graph sheet closed 2");
  ok((await page.locator(".pane[data-region='queue'] .wf-step").count()) === 8, "面板按改过的流程画（多出一步）");
  const optText = await page
    .locator(".pane[data-region='queue'] .wf-picker select")
    .evaluate((s) => s.options[s.selectedIndex].text);
  ok(optText.includes("已改"), `选择器标出已改：${optText}`);

  // 还原内置：删项目里的覆盖，回到 7 步
  await page.locator('[data-act="wf-edit"]').click();
  await page.waitForSelector('.wf-graph-sheet [data-act="wf-restore"]');
  // 空步骤（没写技能说明）：查看态不画技能说明卡片。
  await page.locator('.wf-graph-sheet [data-act="wf-plus-spec>tickets"]').click();
  await page.waitForSelector(".wf-skill-menu .wf-skill-item.blank");
  await page.locator(".wf-skill-menu .wf-skill-item.blank").click();
  await sleep(120);
  const saveBtn2 = page.locator('.wf-graph-sheet [data-act="wf-save"]');
  ok(!(await saveBtn2.isDisabled()), "插空步骤后保存可点");
  await saveBtn2.click();
  await until(async () => SAVES.length === 2, 8000, "save blank step");
  const blank = SAVES[1].workflow.steps.find((s) => s.label === "新步骤");
  ok(!!blank && !("skillDesc" in blank), `空步骤默认不带技能说明：${JSON.stringify(blank)}`);
  await until(
    async () => (await page.locator('.wf-graph-sheet [data-act="wf-mode-view"][aria-checked="true"]').count()) === 1,
    8000,
    "back to view after blank",
  );
  await page.locator(`.wf-graph-sheet .wf-g-node[data-step="${blank?.id}"]`).click();
  ok((await page.locator(".wf-graph-sheet .wf-g-skill-desc").count()) === 0, "没写技能说明的步不画卡片");
  await page.locator('.wf-graph-sheet [data-act="wf-mode-edit"]').click();
  await page.waitForSelector('.wf-graph-sheet [data-act="wf-restore"]');
  page.once("dialog", (d) => void d.accept());
  await page.locator('.wf-graph-sheet [data-act="wf-restore"]').click();
  await until(async () => STORE.project.length === 0, 8000, "restore");
  await page.locator(".wf-graph-sheet .sheet-head .btn").click();
  await until(
    async () => (await page.locator(".pane[data-region='queue'] .wf-step").count()) === 7,
    8000,
    "restored steps",
  );
  ok(true, "还原内置后回到 7 步");
  const count0 = (await page.locator(".pane[data-region='queue'] .wf-count").innerText()).trim();
  ok(count0.includes("2 / 6"), `自动证据算进进度：${count0}`);
  const cur0 = (await page.locator(".pane[data-region='queue'] .wf-step.cur .wf-title").innerText()).trim();
  ok(cur0.includes("拆成票"), `当前步是拆成票：${cur0}`);

  await page.locator(".pane[data-region='queue'] .wf-step.cur .wf-acts .wf-btn.primary").click();
  const draft = await page.locator(".composer textarea").inputValue();
  ok(draft.startsWith("/skill:to-tickets "), `插入命令落在光标处：${JSON.stringify(draft)}`);

  await page.locator(".pane[data-region='queue'] .wf-step.cur .wf-dot").click();
  await sleep(120);
  const count1 = (await page.locator(".pane[data-region='queue'] .wf-count").innerText()).trim();
  ok(count1.includes("3 / 6"), `点圆点手动完成，进度前进：${count1}`);
  const cur1 = (await page.locator(".pane[data-region='queue'] .wf-step.cur .wf-title").innerText()).trim();
  ok(cur1.includes("实现"), `当前步前进到实现：${cur1}`);
  ok(
    (
      await page.locator('.pane[data-region="queue"] .wf-step:has([data-act="wf-tickets"]) .wf-manual').innerText()
    ).includes("手动"),
    "手动覆盖有标记",
  );

  console.log("\n— 可选步（原型）");
  const proto = '.pane[data-region="queue"] .wf-step:has([data-act="wf-prototype"])';
  ok((await page.locator(`${proto} .wf-acts`).count()) === 1, "可运行原型（可跳过）有动作按钮");
  ok((await page.locator(`${proto} .wf-desc`).count()) === 1, "可运行原型展开说明");
  ok((await page.locator(`${proto} [data-act="wf-skip-step"]`).count()) === 1, "可运行原型给一个明说的「跳过这步」");
  await page.locator(".composer textarea").fill("");
  await page
    .locator(`${proto} .wf-btn.primary`)
    .click({ timeout: 2000 })
    .catch(() => {});
  const protoDraft = await page.locator(".composer textarea").inputValue();
  ok(protoDraft.startsWith("/skill:prototype "), `插进来的是 prototype：${JSON.stringify(protoDraft)}`);
  await page.locator(".composer textarea").fill("");

  console.log("\n— 实现路线（拆票已完成，仍要能改）");
  ok((await page.locator('[data-act="wf-next-implement-spec"]').count()) === 1, "拆票做完后仍能切到并行实现");
  await page
    .locator('[data-act="wf-next-implement-spec"]')
    .click({ timeout: 2000 })
    .catch(() => {});
  await sleep(120);
  ok(
    (await page.locator('.pane[data-region="queue"] .wf-step:has([data-act="wf-implement"])').count()) === 0,
    "切走之后逐票实现离开路线",
  );
  const cur2 = (await page.locator(".pane[data-region='queue'] .wf-step.cur .wf-title").innerText()).trim();
  ok(cur2.includes("并行实现"), `当前步换成并行实现：${cur2}`);
  await until(async () => HINTS.at(-1)?.stepId === "implement-spec", 2000, "hint implement-spec").catch(() => {});
  ok(HINTS.at(-1)?.stepId === "implement-spec", `合约跟着换成并行实现：${JSON.stringify(HINTS.at(-1))}`);
  await page
    .locator('[data-act="wf-next-implement"]')
    .click({ timeout: 2000 })
    .catch(() => {});
  await sleep(120);
  ok(
    (await page.locator('.pane[data-region="queue"] .wf-step:has([data-act="wf-implement"])').count()) === 1,
    "切回逐票实现",
  );
  await page
    .locator('.pane[data-region="queue"] .wf-panel')
    .screenshot({ path: path.join(OUT, "workflow-optional.png") });
  await page.locator(`${proto} [data-act="wf-skip-step"]`).click();
  await sleep(120);
  ok(
    (await page.locator(`.pane[data-region="queue"] .wf-step.done:has([data-act="wf-prototype"])`).count()) === 1,
    "点「跳过这步」把可选步标成完成",
  );
  ok(
    (await page.locator('.pane[data-region="queue"] .wf-count').innerText()).includes("3 / 6"),
    "跳过可选步不改进度分母",
  );

  await page.locator(".pane[data-region='queue'] .wf-picker select").selectOption("matt-bug");
  await sleep(120);
  ok((await page.locator(".pane[data-region='queue'] .wf-step").count()) === 4, "切到修 bug 流程，四步");
  ok(
    (await page.locator(".pane[data-region='queue'] .wf-count").innerText()).includes("0 / 4"),
    "另一套流程各记各的进度",
  );
  await page.locator(".pane[data-region='queue'] .wf-picker select").selectOption("matt-main");
  await sleep(120);
  ok((await page.locator(".pane[data-region='queue'] .wf-count").innerText()).includes("3 / 6"), "切回来手动进度还在");

  console.log("\n— 设置开关");
  await openSettings();
  ok((await page.locator(".panel-tab-row").count()) === 5, "设置里五行页签");
  ok(!(await page.locator('input[data-act="pt-browser"]').isChecked()), "浏览器默认关");
  ok(await page.locator('input[data-act="pt-review"]').isChecked(), "代码评审默认开");
  ok(await page.locator('input[data-act="pt-workflow"]').isChecked(), "工作流默认开");
  ok((await page.locator(".panel-tab-lock").count()) === 2, "需要你 / 执行两颗标常驻");

  await togglePanelTab("browser", true);
  await closeSettings();
  await sleep(200);
  ok((await labels()).includes("browser"), `开浏览器后页签出现：${(await labels()).join(" / ")}`);

  await clickTab("review");
  await openSettings();
  await togglePanelTab("review", false);
  await closeSettings();
  await sleep(200);
  const on = await page
    .locator(".pane[data-region='queue'] .exec-tabs button.on")
    .getAttribute("data-exec-tab")
    .catch(() => "");
  ok(on === "needs", `关掉当前评审页签回落需要你：${on}`);
  ok(!(await labels()).includes("review"), "代码评审页签消失");

  await openSettings();
  await togglePanelTab("browser", true);
  await togglePanelTab("review", true);
  await closeSettings();
  await sleep(200);
  ok((await labels()).length === 5, "五颗页签都开着，再压到 220");

  console.log("\n— 220px 最窄");
  await page.evaluate(() => document.querySelector(".main")?.style.setProperty("--queue-w", "220px"));
  await sleep(200);
  const metrics = await page.evaluate(() => {
    const bar = document.querySelector(".pane[data-region='queue'] .exec-tabs");
    const queue = document.querySelector(".pane[data-region='queue']");
    const tabs = [...document.querySelectorAll(".pane[data-region='queue'] .exec-tabs button")].map((b) => ({
      label: b.textContent.trim(),
      w: Math.round(b.getBoundingClientRect().width),
      clipped: b.scrollWidth > b.clientWidth + 1,
    }));
    return { barH: bar?.getBoundingClientRect().height ?? 0, queueW: queue?.clientWidth ?? 0, tabs };
  });
  console.log("   ", JSON.stringify(metrics));
  ok(metrics.queueW >= 200 && metrics.queueW <= 240, `右栏真的压到 220：内容宽 ${metrics.queueW}px`);
  ok(
    metrics.tabs.every((t) => !t.clipped),
    "五颗页签没有横向裁字",
  );
  ok(metrics.barH > 40, `五颗页签换行了（条高 ${Math.round(metrics.barH)}px）`);
  await clickTab("workflow");
  await sleep(150);
  await page.locator(".pane[data-region='queue']").screenshot({ path: path.join(OUT, "workflow-220.png") });

  await page.evaluate(() => document.querySelector(".main")?.style.setProperty("--queue-w", "300px"));
  await sleep(150);
  await page.locator(".pane[data-region='queue']").screenshot({ path: path.join(OUT, "workflow-300.png") });

  await openSettings();
  await page.locator(".st-console").screenshot({ path: path.join(OUT, "workflow-settings.png") });
  await closeSettings();

  console.log("\n— 刷新后状态");
  await page.reload({ waitUntil: "networkidle" });
  await openRail();
  await clickTab("workflow");
  ok((await page.locator(".pane[data-region='queue'] .wf-count").innerText()).includes("3 / 6"), "手动进度按会话存住");

  console.log(bad ? `\n${bad} FAIL` : "\nall ok");
  if (bad) process.exitCode = 1;
} finally {
  await browser?.close();
  await new Promise((r) => wss.close(r));
  await new Promise((r) => server.close(r));
}
