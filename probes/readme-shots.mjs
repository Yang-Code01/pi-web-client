/**
 * Probe: regenerate the README screenshots this probe owns (docs/shots/*.png) from a *fixture*, so
 * the images can be refreshed without touching the real ~/.pi/agent, the real ~/.pi-peer and without
 * spending a model call.
 *
 * 它管 8 张：desktop / files / terminal / peer / learning / mobile-chat（真桥）+ mobile-approval /
 * ask-drawer（桩）。另外两张 **不在这里**：
 *   docs/shots/review.png  ← node probes/review-cards.mjs（写 .scratch/review-cards/cards.png）
 *   docs/shots/weather.png ← node probes/weather.mjs（写 .scratch/weather/shots/2-window.png）
 * 那两支各自要真数据 / 真联网，所以不塞进这个探针；重拍后把图 copy 进 docs/shots（README 里写了出处）。
 *
 * Two phases, because those eight pictures need two different kinds of truth:
 *
 *   1) Real bridge, temp dirs. A hand-written session jsonl (fake but realistic conversation, 3 turns,
 *      ok/error tool cards, one `write` + two `edit` calls so the 产物 sheet has rows) is served by a
 *      throwaway `bridge/dist/index.js` with PI_STATE / PI_AGENT_DIR / PI_PEER_STATE / cwd all pointed
 *      inside `.scratch/readme-shots/`. Everything in these six shots is the real thing: real fs
 *      browsing, real preview, real PowerShell through node-pty; the LAN and Learning panes are fed
 *      by fake contacts/messages/study desks written into that same isolated state. → desktop.png,
 *      files.png, terminal.png, peer.png, learning.png, mobile-chat.png
 *
 *   2) Local stub, no bridge. The approval card and the ask panel only exist while a live pi process
 *      is waiting on the user; parking one there would mean a real model call and a real session in
 *      ~/.pi/agent. So those two are driven off a stub WS server that sends the same `session`
 *      snapshot shape with `approvals` / `asks` filled in (web/src/app.ts:600-601 reads exactly those
 *      two fields). → mobile-approval.png, ask-drawer.png
 *
 * Run: npm run build:web && node probes/readme-shots.mjs
 *      (needs `bridge/dist/` too: npm run build:bridge)
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPlaywright } from "../tools/playwright.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(REPO, "docs/shots");
const ROOT = path.join(REPO, ".scratch/readme-shots");
const AGENT = path.join(ROOT, "agent");
const STATE = path.join(ROOT, "state");
const DIST = path.join(REPO, "web/dist");
const BRIDGE = path.join(REPO, "bridge/dist/index.js");
const PORT = 7886;
const BASE = `http://127.0.0.1:${PORT}`;

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await sleep(100);
  }
  throw new Error(`timeout waiting for ${what}`);
};

// --- playwright 统一走 tools/playwright.mjs（D114）--------------------------------------------
async function launchBrowser() {
  const { chromium } = await loadPlaywright();
  return chromium.launch();
}

/** pi's session dir naming: every `:` / `\` / `/` becomes `-`, wrapped in `--…--`. */
const enc = (p) => `--${p.replace(/[\\/:]/g, "-")}--`;

/** Entries are written in the exact shape bridge/src/items.ts reads back. */
function sessionFile({ id, cwd, at, turns }) {
  fs.mkdirSync(path.join(AGENT, "sessions", enc(cwd)), { recursive: true });
  const lines = [];
  let parent = null;
  const t0 = at;
  let n = 0;
  const stamp = () => {
    n += 7;
    return new Date(t0 + n * 1000).toISOString();
  };
  const push = (entry) => {
    lines.push(JSON.stringify(entry));
    parent = entry.id;
  };
  push({ type: "session", version: 3, id, timestamp: new Date(t0).toISOString(), cwd });
  push({
    type: "model_change",
    id: `mc-${id}`,
    parentId: null,
    timestamp: stamp(),
    provider: "anthropic",
    modelId: "claude-sonnet-4-5",
  });
  push({
    type: "thinking_level_change",
    id: `tl-${id}`,
    parentId: `mc-${id}`,
    timestamp: stamp(),
    thinkingLevel: "medium",
  });
  let seq = 0;
  const idOf = (tag) => `${id.slice(-4)}-${String(++seq).padStart(2, "0")}-${tag}`;
  const user = (text) =>
    push({
      type: "message",
      id: idOf("u"),
      parentId: parent,
      timestamp: stamp(),
      message: { role: "user", content: [{ type: "text", text }], timestamp: t0 + n * 1000 },
    });
  const say = (text, thinking = "") => {
    const content = [];
    if (thinking) content.push({ type: "thinking", thinking });
    content.push({ type: "text", text });
    push({
      type: "message",
      id: idOf("a"),
      parentId: parent,
      timestamp: stamp(),
      message: { role: "assistant", content, model: "claude-sonnet-4-5", stopReason: "stop", timestamp: t0 + n * 1000 },
    });
  };
  const call = (name, args, thinking = "") => {
    const callId = `call_${id.slice(-4)}_${++seq}`;
    const content = [];
    if (thinking) content.push({ type: "thinking", thinking });
    content.push({ type: "toolCall", id: callId, name, arguments: args });
    push({
      type: "message",
      id: idOf("t"),
      parentId: parent,
      timestamp: stamp(),
      message: {
        role: "assistant",
        content,
        model: "claude-sonnet-4-5",
        stopReason: "toolUse",
        timestamp: t0 + n * 1000,
      },
    });
    return callId;
  };
  const result = (callId, text, isError = false) =>
    push({
      type: "message",
      id: idOf("r"),
      parentId: parent,
      timestamp: stamp(),
      message: {
        role: "toolResult",
        toolCallId: callId,
        toolName: "bash",
        content: [{ type: "text", text }],
        isError,
        timestamp: t0 + n * 1000,
      },
    });

  for (const turn of turns) turn({ user, say, call, result });

  const file = path.join(
    AGENT,
    "sessions",
    enc(cwd),
    `${new Date(t0).toISOString().replace(/[:.]/g, "-")}_${id}.jsonl`,
  );
  fs.writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}

function seedSessions() {
  // A rerun must not stack a second copy of every fixture session next to the first one.
  fs.rmSync(AGENT, { recursive: true, force: true });
  fs.rmSync(STATE, { recursive: true, force: true });
  fs.mkdirSync(path.join(AGENT, "sessions"), { recursive: true });
  const now = Date.now();
  const EXT = "bridge/ext/approval-gate.ts";

  // The demo session talks about this repo's own code, and its cwd *is* the repo — so the sidebar,
  // the terminal title and the viewer path all read like a real project instead of a fixture path.
  sessionFile({
    id: "01a2f1c4-0000-7000-8000-00000000d0d1",
    cwd: REPO,
    at: now - 26 * 60_000,
    turns: [
      ({ user, call, result, say }) => {
        user("审批超时现在是 5 分钟，改成 8 分钟；先看看这个值写在哪几个地方");
        const c1 = call(
          "bash",
          { command: 'rg -n "timeout: 5 \* 60|审批超时" bridge/ext bridge/src docs/DECISIONS.md' },
          "先确认有几个落点，别只改一处留下不一致的注释。",
        );
        result(
          c1,
          `${EXT}:134:    const ok = await ctx.ui.confirm(…, { timeout: 5 * 60 * 1000 });\ndocs/DECISIONS.md:31:- 审批超时 \`5 分钟\`；长任务推送阈值 \`> 5 分钟\`\n`,
        );
        const c2 = call("read", { path: EXT });
        result(
          c2,
          "…\n  // Timeout is the user's friend: an unanswered prompt must not hang the tool forever.\n  const ok = await ctx.ui.confirm(`需要确认：${risk.why}`, `${toolName} → ${detail}`, { timeout: 5 * 60 * 1000 });\n…",
        );
        say(
          "落点只有两个：`bridge/ext/approval-gate.ts:134` 的 `timeout: 5 * 60 * 1000`，和 `docs/DECISIONS.md` 里 D14 的默认值表。前端不写死这个数——审批卡上的倒计时读的是 bridge 发过去的 `deadline`，所以只改这两处就够，别的一行动。",
        );
      },
      ({ user, call, result, say }) => {
        user("改吧，D14 那张表也一起更新");
        const e1 = call("edit", {
          path: EXT,
          oldText: "{ timeout: 5 * 60 * 1000 }",
          newText: "{ timeout: 8 * 60 * 1000 }",
        });
        result(e1, `已修改 ${EXT}`);
        const e2 = call("edit", {
          path: "docs/DECISIONS.md",
          oldText: "- 审批超时 `5 分钟`",
          newText: "- 审批超时 `8 分钟`",
        });
        result(e2, "已修改 docs/DECISIONS.md");
        const t1 = call("bash", { command: "npm run typecheck" });
        result(
          t1,
          "bridge/src/index.ts(214,9): error TS2322: Type 'number' is not assignable to type 'string | undefined'.\n\n1 error",
          true,
        );
        const e3 = call("edit", {
          path: EXT,
          oldText: "const APPROVAL_TIMEOUT_MIN = 8;",
          newText: 'const APPROVAL_TIMEOUT_MIN = "8";',
        });
        result(e3, `已修改 ${EXT}`);
        const t2 = call("bash", { command: "npm run typecheck && npm test" });
        result(t2, "bridge tsc --noEmit: ok\nweb tsc --noEmit: ok\n\ne2e: 12 passed\n");
        say(
          "两处都改了（`approval-gate.ts` 的 8 分钟 + D14 的表）。中间那次 `npm run typecheck` 挂了一下：我把超时改成常量时顺手写成了 `8`（数字），`ui.confirm` 的 `timeout` 要的是 `number | undefined` 但那个位置期望字符串——改成带引号的写法就过了。`npm test` 12 passed。",
        );
      },
      ({ user, say }) => {
        user("一句话总结，我贴到 PR 描述里");
        say(
          "把审批超时从 5 分钟放宽到 8 分钟（`bridge/ext/approval-gate.ts`），并同步 D14 的默认值表；前端不受影响，倒计时一直读 bridge 下发的 `deadline`。",
        );
      },
    ],
  });

  sessionFile({
    id: "01a2f1c4-0000-7000-8000-00000000d0d2",
    cwd: path.join(REPO, "web"),
    at: now - 3 * 3600_000,
    turns: [
      ({ user, call, result, say }) => {
        user("手机上打字时输入框被键盘顶飞了，帮我看下 100vh 那套");
        const c = call("bash", { command: 'rg -n "100vh|dvh|visualViewport" web/src/styles.css web/src/app.ts' });
        result(
          c,
          'web/src/styles.css:22:  height: 100vh;\nweb/src/app.ts:1141:    visualViewport?.addEventListener("resize", …);\n',
        );
        say(
          "`100vh` 在移动端是「键盘没弹起时」的高度，键盘一弹浏览器不重排它，所以整列被顶上去。`visualViewport` 的监听已经有了，问题在根节点：把 `height: 100vh` 换成 `100dvh`，再让 `visualViewport.resize` 时写 `--vvh` 兜旧 Safari。",
        );
      },
    ],
  });

  sessionFile({
    id: "01a2f1c4-0000-7000-8000-00000000d0d3",
    cwd: path.join(REPO, "docs"),
    at: now - 9 * 3600_000,
    turns: [
      ({ user, say }) => {
        user("GLOSSARY 还是空表，把已经定下来的词补三五个进去");
        say(
          "先只补有争议的词，别铺全：`会话`（进程，不是文件）、`接管`（写者换成网页）、`审批`（危险模式被门禁拦下的那一次）、`产物`（本会话写/改过的文件列表）。这四个都在代码里各有一套叫法，写清楚能省掉后面每次的重新解释。",
        );
      },
    ],
  });

  sessionFile({
    id: "01a2f1c4-0000-7000-8000-00000000d0d4",
    cwd: path.join(REPO, "bridge"),
    at: now - 26 * 3600_000,
    turns: [
      ({ user, call, result, say }) => {
        user("列表里有些会话永远显示「运行中」，是不是死锁没清掉");
        const c = call("bash", { command: 'ls "$LOCALAPPDATA/pi-web-client/locks" | wc -l' });
        result(c, "13\n");
        say(
          "13 个锁文件全都没有对应进程——死进程留下的锁没人清，列表就按「有锁 = 在跑」渲染了。修法是 `pidAlive()` 用 `process.kill(pid, 0)` 判活（`EPERM` 算活着），读到就删，再加一个 60 秒扫一遍的 `sweepLocks()`。",
        );
      },
    ],
  });
}

// ---------------------------------------------------------------- real bridge phase
/** 登录：首次进来要输口令。已经在里面就什么也不做。 */
async function login(page, pass) {
  // 冷启动时口令框还没渲染出来：等它出现，或者直接进了首页，别拿一次 count 当结论。
  await page.waitForSelector('input[type="password"], .session-list', { timeout: 20000 }).catch(() => {});
  if (!(await page.locator('input[type="password"]').count())) return;
  await page.fill('input[type="password"]', pass);
  await page.click('button:has-text("进入")');
}

/** 等首页真的起来：fixture 桥首启有时要十几秒，一次不成就重载、**重新登录**、再等。 */
async function waitHome(page, pass) {
  try {
    await page.waitForSelector(".session-list", { timeout: 45000 });
    return;
  } catch {
    /* 重载一次再试 */
  }
  await page.reload({ waitUntil: "domcontentloaded" });
  await login(page, pass);
  await page.waitForSelector(".session-list", { timeout: 60000 });
}

/**
 * 关掉「本服务更新了什么」。选择器写在一处：`addLocatorHandler` 与拍照前的清理都用它，
 * 免得弹层改结构时只改了一边（出现「手动关不掉、handler 能关」）。
 * 用结构选择器而不是 `aria-label="关闭"`：那颗 × 的文案跟着界面语言走。
 */
async function dismissWhatsnew(overlay) {
  await overlay
    .locator(".whatsnew-head button")
    .first()
    .click()
    .catch(() => {});
}

/** 拍照前把弹层清掉（handler 只在下一次动作时触发，可能还没轮到）。 */
async function closeWhatsnew(page) {
  const fresh = page.locator(".whatsnew-back");
  if (!(await fresh.count())) return;
  await dismissWhatsnew(fresh);
}
/** 展开「人」那一段再新建一台终端（D506：入口在展开条里，而且先弹选 shell 的菜单）。 */
async function openSecondTerminal(page) {
  await page.locator('.term-grp[data-group="mine"] .term-gbtn').click();
  await page.locator(".term-tray .term-tray-new").first().click();
  const menu = page.locator(".term-menu");
  if (await menu.count()) await menu.locator("button").first().click();
}

async function shootRealBridge() {
  const pass = fs.readFileSync(path.join(STATE, "passphrase.txt"), "utf8").trim();
  const browser = await launchBrowser();
  const open = async (width, height) => {
    const ctx = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 2,
      locale: "zh-CN",
      colorScheme: "dark",
    });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => log("page error:", e.message));
    page.on("console", (m) => m.type() === "error" && log("console:", m.text().slice(0, 160)));
    await page.goto(BASE, { waitUntil: "domcontentloaded" });
    await login(page, pass);
    // 首次打开会弹「本服务更新了什么」（CHANGELOG 变了就再来一次）。它是**首屏之后**才挂上去的，
    // 所以不能在这里 count 一次就算：交给 addLocatorHandler，它一出现、下一次动作要穿过去时自动关掉。
    await page.addLocatorHandler(page.locator(".whatsnew-back"), dismissWhatsnew);
    await waitHome(page, pass);
    await closeWhatsnew(page); // handler 只在下一次动作时触发，拍之前先把画面清干净
    return { ctx, page };
  };
  const openDemo = async (page) => {
    await until(async () => (await page.locator(".session-card").count()) >= 1, 30000, "session cards");
    await page.locator(".session-card").first().click();
    await until(async () => (await page.locator(".chat-scroll .msg.user").count()) >= 1, 15000, "first user message");
    await sleep(900); // git chip + turn rail settle
  };
  const shots = [];

  // 1) 桌面：三栏 + 轮次刻度带。滚到第二轮的失败卡那一段，工具卡与失败标红都在画面里。
  {
    const { page, ctx } = await open(1440, 900);
    await openDemo(page);
    await page.evaluate(() => {
      const rows = [...document.querySelectorAll(".chat-scroll .msg.user")];
      rows[1]?.scrollIntoView({ block: "start" });
    });
    await sleep(700);
    shots.push(path.join(OUT, "desktop.png"));
    await page.screenshot({ path: path.join(OUT, "desktop.png") });
    await ctx.close();
  }

  // 2) 文件管理器：顶栏 📁 打开浏览态，落在这个仓库，进 bridge/ext 打开 conversation 里那个文件。
  //    （不预览 README.md：它自己贴了一张截图，会出现「图里的图」套娃。）
  {
    const { page, ctx } = await open(1440, 900);
    await openDemo(page);
    await page.click('[data-act="files"]');
    const into = async (name) => {
      await until(async () => (await page.locator(".dir-row").count()) > 0, 10000, `rows in ${name}`);
      await page
        // 目录行的文字是「名字 + 文件夹 + 时间」——认名字那一格（.nm），别按整行结尾匹配。
        .locator(".dir-row")
        .filter({ has: page.locator(".nm", { hasText: new RegExp(`^${name}$`) }) })
        .first()
        .click();
      await sleep(700);
    };
    await into("bridge");
    await into("ext");
    await page.locator(".file-row", { hasText: "approval-gate.ts" }).first().click();
    await until(
      async () => (await page.locator(".viewer .viewer-name").textContent()) === "approval-gate.ts",
      10000,
      "approval-gate.ts preview",
    );
    await sleep(900);
    // Q-031: a .ts preview must actually be coloured (main's highlight.js, not my old lexer), not just line-numbered.
    const toks = await page.evaluate(() => {
      const count = (sel) => document.querySelectorAll(sel).length;
      const first = document.querySelector(".viewer-src code .hljs-keyword")?.textContent ?? "";
      return {
        kw: count(".viewer-src .hljs-keyword"),
        comment: count(".viewer-src .hljs-comment"),
        str: count(".viewer-src .hljs-string"),
        first,
      };
    });
    log("highlight tokens in approval-gate.ts:", JSON.stringify(toks));
    if (!toks.kw || !toks.comment) throw new Error("预览没有高亮：.ts 文件应当有 keyword / comment token");
    shots.push(path.join(OUT, "files.png"));
    await page.screenshot({ path: path.join(OUT, "files.png") });
    await ctx.close();
  }

  // 3) 真终端 + 多开（D68·D92）：顶栏「>_ 终端」起一个 PowerShell，再点「＋」开第二个，两个标签各跑一条命令。
  {
    const { page, ctx } = await open(1440, 900);
    await openDemo(page);
    await page.click('[data-act="terminal"]');
    await until(async () => (await page.locator(".term-dock").count()) > 0, 15000, "terminal dock");
    const typeIn = async (cmd) => {
      await page
        .locator(".term-body:not([hidden]) .xterm-helper-textarea")
        .click()
        .catch(() => {});
      await page.keyboard.type(cmd, { delay: 12 });
      await page.keyboard.press("Enter");
    };
    await typeIn("git log --oneline -3");
    await sleep(1800);
    const before = await page.locator(".term-blk.on").first().getAttribute("data-id");
    // D506：头部是「人 / AI」两段，叠块只画当前那台；新建在展开条里，而且先弹选 shell 的菜单。
    await openSecondTerminal(page);
    await until(async () => (await page.locator(".term-tray .term-blk").count()) === 2, 20000, "两台终端");
    // 托盘行不管哪台是当前的都会画：得确认新建的真的成了当前那台，不然 ls 会输进第一台。
    await until(
      async () => {
        const now = await page.locator(".term-blk.on").first().getAttribute("data-id");
        return Boolean(now) && now !== before;
      },
      20000,
      "新终端成为当前那台",
    );
    await typeIn("ls bridge/ext");
    await sleep(2500); // let the shell actually print: a shot of an empty pty is a lie
    shots.push(path.join(OUT, "terminal.png"));
    await page.screenshot({ path: path.join(OUT, "terminal.png") });
    await ctx.close();
  }

  // 4) 内网通：会话列表 + 一个群。数据全是 fixture（假昵称 / 假历史），不碰 ~/.pi-peer。
  {
    const { page, ctx } = await open(1440, 900);
    await openDemo(page);
    const peer = await openFrameSheet(page, "peer");
    // 会话行被「已固定」那条折叠标题叠着，force 跳过命中测试 —— 这里只是要把它打开来拍。
    await openGroupRow(peer, "grp-frontdesk", "前端值班群");
    await sleep(1500);
    shots.push(path.join(OUT, "peer.png"));
    await page.screenshot({ path: path.join(OUT, "peer.png") });
    await ctx.close();
  }

  // 5) Learning：一个 fixture 学习台（标题 + 底稿），不调模型。
  {
    const { page, ctx } = await open(1440, 900);
    await openDemo(page);
    const learn = await openFrameSheet(page, "learning");
    await openLearningTopic(learn, "为什么 TCP 要三次握手");
    await sleep(1800);
    shots.push(path.join(OUT, "learning.png"));
    await page.screenshot({ path: path.join(OUT, "learning.png") });
    await ctx.close();
  }

  // 3b) markdown 内联渲染的两处回归（D65）：嵌套图片链接 + 链接标签里的行内代码。
  //     只断言 DOM，不截图 —— 借这个已经起好的桥，省一个探针。
  {
    const { page } = await open(1440, 900);
    await openDemo(page);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("pi-preview", { detail: { path: "README.md" } })));
    await until(async () => (await page.locator(".md-doc").count()) > 0, 15000, "markdown preview");
    await sleep(600);
    const md = await page.evaluate(() => {
      const doc = document.querySelector(".md-doc");
      const text = doc?.textContent ?? "";
      return {
        rawImageSyntax: (text.match(/!\[/g) ?? []).length,
        rawBracketTail: (text.match(/\]\(LICENSE\)/g) ?? []).length,
        badges: doc.querySelectorAll("a img, span img").length,
        codeInLink: doc.querySelectorAll("a.file-link code").length,
        fenceTokens: doc.querySelectorAll("pre code [class^=hljs-]").length,
      };
    });
    log("markdown inline render:", JSON.stringify(md));
    if (md.rawImageSyntax || md.rawBracketTail)
      throw new Error("markdown 里留下了原始 ![...] / ](...) 文本（D67 回归）");
    if (!md.codeInLink) throw new Error("链接标签里的行内代码又变成字面反引号了（D67 回归）");
  }

  // 3c) 工具卡上的命令行也吃同一套 hljs 颜色（本 PR 在 main 之外多做的那一处接入）。
  {
    const { page } = await open(1440, 900);
    await openDemo(page);
    await page.evaluate(() => {
      for (const d of document.querySelectorAll("details.ops")) d.open = true;
    });
    await sleep(600);
    const card = await page.evaluate(() => ({
      colored: document.querySelectorAll(".tool .cmd.hl").length,
      spans: document.querySelectorAll(".tool .cmd.hl span").length,
      firstText: document.querySelector(".tool .cmd.hl")?.textContent?.slice(0, 40) ?? "",
    }));
    log("tool card highlight:", JSON.stringify(card));
    if (!card.colored || !card.spans) throw new Error("工具卡命令行没有上色（highlightAs 没生效）");
  }

  // 4) 手机：同一段对话，底部三标签 + 折叠的工具栏。
  {
    const { page, ctx } = await open(390, 844);
    await openDemo(page);
    await page.evaluate(() => {
      const rows = [...document.querySelectorAll(".chat-scroll .msg.user")];
      rows[1]?.scrollIntoView({ block: "start" });
    });
    await sleep(700);
    // 顺手当一次回归检查：390px 下任何元素比视口宽，README 图就会被裁掉一截。
    const over = await page.evaluate(() => {
      const w = document.documentElement.clientWidth;
      const bad = [];
      for (const node of document.querySelectorAll("body *")) {
        const r = node.getBoundingClientRect();
        if (r.width < 1) continue;
        if (r.right <= w + 1 && node.scrollWidth <= w + 1) continue;
        const cs = getComputedStyle(node);
        bad.push({
          tag: node.tagName.toLowerCase(),
          cls: String(node.className ?? "").slice(0, 40),
          x: Math.round(r.left),
          w: Math.round(r.width),
          sw: node.scrollWidth,
          ws: cs.whiteSpace,
          shrink: cs.flexShrink,
          leaf: ![...node.children].some((c) => c.getBoundingClientRect().right > w + 1),
        });
      }
      return {
        viewport: w,
        doc: document.documentElement.scrollWidth,
        n: bad.length,
        worst: bad.filter((b) => b.leaf).slice(0, 6),
        all: bad.map((b) => `${b.tag}.${b.cls}[x${b.x} w${b.w} sw${b.sw}${b.leaf ? " LEAF" : ""}]`),
      };
    });
    const dims = `mobile: viewport ${over.viewport}, documentElement.scrollWidth ${over.doc}`;
    log(over.doc > over.viewport + 1 ? `${dims}  ← 横向溢出！` : `${dims} (no horizontal overflow)`);
    if (over.worst.length) log("  clipped inside panes:", JSON.stringify(over.worst));
    shots.push(path.join(OUT, "mobile-chat.png"));
    await page.screenshot({ path: path.join(OUT, "mobile-chat.png") });
    await ctx.close();
  }

  await browser.close();
  return shots;
}

// ---------------------------------------------------------------- stub phase (drawers)
function stubSession(kind) {
  const now = Date.now();
  const at = (secAgo) => new Date(now - secAgo * 1000).toISOString();
  // Same story as the fixture conversation: commit the 8-minute change, then (approval) push it —
  // or (ask) check whether the long-task push threshold should move with it.
  const items = [
    { id: "s1", kind: "user", text: "顺手 commit 一下，message 写清为什么是 8 分钟", images: [], ts: at(210) },
    {
      id: "s2",
      kind: "assistant",
      text: "",
      thinking: "先看 diff，确认只有那两处改动再提交。",
      model: "claude-sonnet-4-5",
      ts: at(206),
    },
    {
      id: "s3",
      kind: "tool",
      toolCallId: "call_demo_1",
      name: "bash",
      args: { command: "git diff --stat" },
      result:
        " bridge/ext/approval-gate.ts | 2 +-\n docs/DECISIONS.md          | 2 +-\n 2 files changed, 2 insertions(+), 2 deletions(-)",
      status: "ok",
      ts: at(202),
    },
    {
      id: "s4",
      kind: "tool",
      toolCallId: "call_demo_2",
      name: "bash",
      args: { command: 'git commit -am "fix: 审批超时 5 → 8 分钟（D14 同步）"' },
      result: "[main 3f19ac2] fix: 审批超时 5 → 8 分钟（D14 同步）\n 2 files changed, 2 insertions(+), 2 deletions(-)",
      status: "ok",
      ts: at(190),
    },
    {
      id: "s5",
      kind: "assistant",
      text: "提交好了：`3f19ac2`，两个文件、两行。前端没动，因为审批卡上的倒计时读的是 bridge 下发的 `deadline`，放宽只是让 bridge 多等三分钟。",
      thinking: "",
      model: "claude-sonnet-4-5",
      ts: at(186),
    },
    {
      id: "s6",
      kind: "user",
      text: kind === "approval" ? "推开吧，推到 main" : "长任务推送的阈值要不要跟着改？",
      images: [],
      ts: at(60),
    },
    {
      id: "s7",
      kind: "assistant",
      text: "",
      thinking:
        kind === "approval"
          ? "推到 main 是不可逆的外发动作，门禁会拦。"
          : "这个得问，D4 的阈值和审批超时是两条独立的线。",
      model: "claude-sonnet-4-5",
      ts: at(56),
    },
  ];
  items.push(
    kind === "approval"
      ? {
          id: "s8",
          kind: "tool",
          toolCallId: "call_demo_3",
          name: "bash",
          args: { command: "git push origin main" },
          status: "running",
          ts: at(4),
        }
      : {
          id: "s8",
          kind: "tool",
          toolCallId: "call_demo_3",
          name: "ask_user_question",
          args: { questions: [{ header: "阈值", question: "长任务推送阈值调到几分钟？" }] },
          status: "running",
          ts: at(4),
        },
  );
  const state = {
    id: "stub-demo",
    name: "审批超时 5 → 8 分钟",
    cwd: REPO,
    file: null,
    owned: true,
    origin: "web",
    running: true,
    done: false,
    model: "claude-sonnet-4-5",
    modelName: "claude-sonnet-4-5",
    thinkingLevel: "medium",
    updatedAt: now,
    approvals: kind === "approval" ? 1 : 0,
    asks: kind === "ask" ? 1 : 0,
    preview: "",
    locked: false,
    items,
  };
  const approvals =
    kind === "approval"
      ? [
          {
            id: "ap-demo",
            sessionId: "stub-demo",
            title: "危险操作：推送到远端",
            message: "bash → git push origin main",
            createdAt: now - 4000,
            deadline: now + 476_000,
          },
        ]
      : [];
  const asks =
    kind === "ask"
      ? [
          {
            id: "ask-demo",
            sessionId: "stub-demo",
            sessionName: "审批超时 5 → 8 分钟",
            createdAt: now - 4000,
            questions: [
              {
                id: "q1",
                header: "阈值",
                prompt: "长任务推送阈值（现在是 5 分钟）要不要一起放宽到 8 分钟？",
                options: [
                  {
                    value: "5",
                    label: "保持 5 分钟（推荐）",
                    description: "它是「一条命令跑多久才值得推手机」，和等审批的耐心不是一回事",
                  },
                  { value: "8", label: "也改成 8 分钟", description: "两条线对齐，少一个要记的数字" },
                ],
                allowOther: true,
              },
              {
                id: "q2",
                header: "D14",
                prompt: "那 D14 那张默认值表还拆成两条写吗？",
                options: [
                  { value: "split", label: "保持两条", description: "审批超时 / 长任务阈值各自一行，语义不混" },
                  { value: "merge", label: "合成一条", description: "「等你的时间统一 8 分钟」，读起来更短" },
                ],
              },
            ],
          },
        ]
      : [];
  return { state, approvals, asks };
}

async function shootStub() {
  const sets = { approval: stubSession("approval"), ask: stubSession("ask") };
  // web/src/ws.ts connects to a bare `/ws`, so the page's `?stub=` never reaches the upgrade request.
  // The two passes are sequential, so a mutable pointer is enough.
  let mode = sets.approval;
  const TUNNEL = { status: "off", url: null, error: null, updatedAt: Date.now() };
  const ME = {
    version: "0.1.0",
    pi: "1.4.0",
    public: false,
    tunnel: TUNNEL,
    pushKey: null,
    pushCount: 0,
    sessionsRoot: path.join(AGENT, "sessions"),
  };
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
  const strip = ({ items: _drop, ...rest }) => rest;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", BASE);
    const json = (code, body) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/healthz") return json(200, { ok: true });
    if (url.pathname === "/api/login") {
      res.writeHead(200, {
        "content-type": "application/json",
        "set-cookie": "pwc=probe; Path=/; HttpOnly; SameSite=Lax",
      });
      return res.end('{"ok":true}');
    }
    if (url.pathname === "/api/me") return json(200, ME);
    if (url.pathname === "/api/git")
      return json(200, { repo: "alpha-cache", branch: "main", detached: false, empty: false, dirty: 1 });
    const rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\//, "");
    const file = path.join(DIST, rel);
    if (!path.resolve(file).startsWith(path.resolve(DIST)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404, { "content-type": "text/plain" }).end("nope");
      return;
    }
    res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });

  const { WebSocketServer } = await import(pathToFileURL(path.join(REPO, "bridge/node_modules/ws/wrapper.mjs")).href);
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    if (!(req.url ?? "").startsWith("/ws")) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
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
              sessionId: mode.state.id,
              state: mode.state,
              items: mode.state.items,
              approvals: mode.approvals,
              asks: mode.asks,
              budget: null,
            }),
          );
        }
      });
      ws.send(
        JSON.stringify({
          type: "hello",
          me: ME,
          sessions: [strip(mode.state)],
          manage: { pin: [], order: [], archived: [] },
          trash: [],
          tunnel: TUNNEL,
        }),
      );
    });
  });

  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  const browser = await launchBrowser();
  const shots = [];
  const open = async (stub, width, height) => {
    mode = sets[stub];
    const ctx = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 2,
      locale: "zh-CN",
      colorScheme: "dark",
    });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => log("page error:", e.message));
    await page.goto(`${BASE}/?stub=${stub}`, { waitUntil: "networkidle" });
    if (await page.locator('input[type="password"]').count()) {
      await page.fill('input[type="password"]', "probe");
      await page.click('button:has-text("进入")');
    }
    await page.waitForSelector(".session-card", { timeout: 15000 });
    await page.locator(".session-card").first().click();
    await sleep(900);
    return { page, ctx };
  };

  // 5) 手机：危险命令的审批卡（单击批准 / 单击拒绝，无弹窗），键盘收起后贴在输入框下方。
  {
    const { page, ctx } = await open("approval", 390, 844);
    await until(async () => (await page.locator(".approval").count()) > 0, 10000, "approval card");
    await sleep(500);
    shots.push(path.join(OUT, "mobile-approval.png"));
    await page.screenshot({ path: path.join(OUT, "mobile-approval.png") });
    await ctx.close();
  }

  // 6) 手机：提问面板（多题 tab + 选项 + 自己写）——和上面两张手机图同一尺寸，三者并排才对齐。
  {
    const { page, ctx } = await open("ask", 390, 844);
    await until(async () => (await page.locator(".ask-slot").count()) > 0, 10000, "ask panel");
    await sleep(700);
    shots.push(path.join(OUT, "ask-drawer.png"));
    await page.screenshot({ path: path.join(OUT, "ask-drawer.png") });
    await ctx.close();
  }

  await browser.close();
  await new Promise((r) => server.close(r));
  return shots;
}

/**
 * 内网通的 fixture：一份假的通讯录 / 群 / 历史，写进隔离的 `PI_PEER_STATE`。
 *
 * 为什么要写：探针以前只隔离 `PI_WEB_STATE` 与 `PI_AGENT_DIR`，peer 却读的是 `~/.pi-peer` ——
 * 拍出来的图里是真实同事的名字与聊天记录。现在 peer 也隔到 `.scratch` 下，图里只有假人。
 */
function seedPeer(dir) {
  const me = { nodeId: "11111111-1111-7111-8111-111111111111", nickname: "我", hostname: "workstation" };
  const lin = { nodeId: "22222222-2222-7222-8222-222222222222", nickname: "小林", hostname: "lin-pc", avatar: "cat" };
  const zhe = { nodeId: "33333333-3333-7333-8333-333333333333", nickname: "阿哲", hostname: "azhe-pc", avatar: "dino" };
  const gid = "grp-frontdesk";
  const now = Date.now();
  fs.mkdirSync(path.join(dir, "history"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "config.json"),
    JSON.stringify({ nodeId: me.nodeId, nickname: "我 · 工作站" }, null, 2),
  );
  const contact = (p, at) => ({
    nickname: p.nickname,
    hostname: p.hostname,
    port: 7865,
    avatar: p.avatar,
    friend: true,
    favorite: false,
    incoming: false,
    outgoing: false,
    at,
  });
  fs.writeFileSync(
    path.join(dir, "peers.json"),
    JSON.stringify({ [lin.nodeId]: contact(lin, now - 86400000), [zhe.nodeId]: contact(zhe, now - 7200000) }, null, 2),
  );
  fs.writeFileSync(
    path.join(dir, "groups.json"),
    JSON.stringify(
      [
        {
          id: gid,
          name: "前端值班群",
          members: [me, lin, zhe],
          owner: me.nodeId,
          createdAt: now - 172800000,
          v: 1,
          at: now - 172800000,
        },
      ],
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(dir, "threads.json"),
    JSON.stringify({ [gid]: { pinned: true }, [lin.nodeId]: {} }, null, 2),
  );
  const to = (kind, id) => ({ kind, id });
  const text = (id, at, from, target, body, seq) => ({
    id,
    at,
    from,
    ...{ to: target },
    kind: "text",
    text: body,
    seq,
  });
  const dump = (rows) => rows.map((r) => JSON.stringify(r) + "\n").join("");
  fs.writeFileSync(
    path.join(dir, "history", `${lin.nodeId}.jsonl`),
    dump([
      text(
        "m1",
        now - 5400000,
        me,
        to("node", lin.nodeId),
        "README 那条探针修好了：文件管理器和 Learning 现在默认不占顶栏，得先把它写进 fixture 的 ui.json。",
        1,
      ),
      text(
        "m2",
        now - 5220000,
        lin,
        to("node", me.nodeId),
        "跑通了。但它会把整个页面都截进去，右栏那几个页签也在。",
        2,
      ),
      text(
        "m3",
        now - 5100000,
        me,
        to("node", lin.nodeId),
        "正好，README 要的就是整页 —— 单拍一块界面反而看不出这三栏的关系。",
        3,
      ),
      text("m4", now - 4980000, lin, to("node", me.nodeId), "那就这么办。顺手把 @ 也带上，别只拍列表。", 4),
    ]),
  );
  fs.writeFileSync(
    path.join(dir, "history", `${gid}.jsonl`),
    dump([
      text("g1", now - 3600000, zhe, to("group", gid), "明天那轮发版，前端要不要跟着一起上？", 1),
      text("g2", now - 3480000, lin, to("group", gid), "跟。@我 · 工作站 你那边构建完把 buildId 发一下？", 2),
      text("g3", now - 3300000, me, to("group", gid), "好，热部署换完就把 buildId 贴出来，顺便把评审记录也导出来。", 3),
    ]),
  );
}

/** Learning 的 fixture：一个学习台（标题 + 底稿），写进隔离的状态目录，不调模型。 */
function seedLearning(state) {
  const root = path.join(state, "learning");
  const slug = "tcp-three-way";
  fs.mkdirSync(path.join(root, "all", "topics", slug), { recursive: true });
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({ location: "global" }, null, 2));
  const draft = [
    "三次握手不是为了「建立连接」这句话好听，它要同时确认三件事：双方都能发、都能收，而且各自的初始序号对方已经知道。",
    "",
    "1. 客户端发 SYN，带上自己的初始序号 x —— 这条能到，说明「客户端的发送」和「服务端的接收」是通的。",
    "2. 服务端回 SYN+ACK，带上自己的序号 y 和 x+1 —— 说明「服务端的发送」和「客户端的接收」也是通的。",
    "3. 客户端再回一个 ACK —— 服务端由此确认自己刚才那条没丢在延迟的路上。",
    "",
    "两次为什么不够：网络里迟到的旧 SYN 会让服务端以为这是一次新连接，于是单方面建好连接、占着资源等一个不会来的客户端。第三步让「你现在还想连」这件事必须由客户端再说一遍。",
  ].join("\n");
  const now = Date.now();
  fs.writeFileSync(
    path.join(root, "all", "topics", slug, "topic.json"),
    JSON.stringify(
      {
        schema: 1,
        slug,
        title: "为什么 TCP 要三次握手，两次不行吗",
        ask: "为什么 TCP 要三次握手，两次不行吗",
        draft,
        createdAt: now - 3600000,
        updatedAt: now - 900000,
      },
      null,
      2,
    ),
  );
}

/** 打开 Learning 的一个学习台，看到「底稿」才算真进去了。行上真正的点击目标是 `.ln-row-hit`。 */
async function openLearningTopic(frame, title) {
  for (let i = 0; i < 8; i++) {
    // 行被删除按钮那一列压着，force 点也可能落到别的元素上；直接派一个 DOM click 给行本身。
    await frame
      .locator(".ln-row-hit")
      .filter({ hasText: title })
      .first()
      .dispatchEvent("click")
      .catch(() => {});
    await sleep(600);
    if ((await frame.getByText("底稿").count()) > 0) return;
  }
  throw new Error(`点不开学习台 ${title}`);
}

/** 点开内网通的群会话，并确认真的切过去了（「N 位成员」出现才算）。 */
async function openGroupRow(frame, id, name) {
  const row = frame.locator(`.row[data-id="${id}"]`).first();
  for (let i = 0; i < 8; i++) {
    await row.dispatchEvent("click").catch(() => {});
    await sleep(500);
    // 群聊的抬头写「N 位成员」；1:1 会话没有这句，用它区分打开了哪个会话。
    if ((await frame.getByText("位成员").count()) > 0) return;
  }
  const body = await frame
    .locator("body")
    .textContent()
    .catch(() => "");
  throw new Error(`点不开群会话 ${name}；当前面板：${body.slice(0, 300).replace(/\s+/g, " ")}`);
}

/** 打开顶栏那扇 iframe 弹层（内网通 / Learning），返回 iframe 的 frameLocator。 */
async function openFrameSheet(page, act) {
  await page.click(`[data-act="${act}"]`);
  const frame = page.frameLocator("iframe");
  await frame.locator("body").waitFor({ timeout: 20000 });
  return frame;
}

// ---------------------------------------------------------------- run
async function main() {
  for (const need of [path.join(DIST, "index.html"), BRIDGE]) {
    if (!fs.existsSync(need)) throw new Error(`缺 ${need}：先跑 npm run build（或 npm start 一次）`);
  }
  fs.mkdirSync(OUT, { recursive: true });

  log("seeding a fixture session tree into", AGENT);
  seedSessions();

  // D332：文件管理器与 Learning 默认不占顶栏。README 要拍它们，先在这份 fixture 的偏好里
  // 显式打开（写 ui.json，桥按需读 —— 不经过页面开关，省掉一段脆弱的三次点击）。
  fs.mkdirSync(STATE, { recursive: true });
  const uiFile = path.join(STATE, "ui.json");
  const uiPrefs = fs.existsSync(uiFile) ? JSON.parse(fs.readFileSync(uiFile, "utf8")) : {};
  uiPrefs.chrome = { ...(uiPrefs.chrome ?? {}), files: true, learning: true };
  fs.writeFileSync(uiFile, JSON.stringify(uiPrefs, null, 2));

  seedPeer(path.join(STATE, "peer"));
  seedLearning(STATE);

  log("starting a throwaway bridge on", BASE);
  const child = spawn(process.execPath, [BRIDGE], {
    cwd: REPO,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      PI_WEB_PORT: String(PORT),
      PI_WEB_STATE: STATE,
      PI_AGENT_DIR: AGENT,
      PI_WEB_ROOT: DIST,
      PI_WEB_NO_EXT: "1",
      // peer 也隔到 fixture 里：不然拍出来的内网通是真实同事的通讯录与聊天记录。
      PI_PEER_STATE: path.join(STATE, "peer"),
      PI_PEER_PORT: String(PORT + 1),
      // 组播换一个谁都不用的组 + 端口：同一台机器上跑着的正式 peer 会把它拉进更新组，
      // 那张图里就会冒出真实同事的名字（实测过一次）。
      PI_PEER_GROUP: "239.255.99.99",
      PI_PEER_ANNOUNCE_PORT: String(PORT + 2),
    },
  });
  child.stderr.on("data", (b) => log("bridge:", String(b).trim().slice(0, 200)));
  const stop = () => {
    try {
      child.kill();
    } catch {
      /* already gone */
    }
  };
  process.on("exit", stop);
  await until(() => fs.existsSync(path.join(STATE, "passphrase.txt")), 20000, "bridge passphrase");
  await until(
    async () => {
      try {
        return (await fetch(`${BASE}/healthz`)).ok;
      } catch {
        return false;
      }
    },
    20000,
    "bridge health",
  );
  log("bridge up");

  const real = await shootRealBridge();
  log("real-bridge shots:", real.map((p) => path.basename(p)).join(", "));
  stop();
  await sleep(1200);

  const stub = await shootStub();
  log("stub shots:", stub.map((p) => path.basename(p)).join(", "));

  for (const file of [...real, ...stub]) {
    const stat = fs.statSync(file);
    log(`✓ ${path.relative(REPO, file)}  ${(stat.size / 1024).toFixed(0)} KB`);
  }
}

await main();
