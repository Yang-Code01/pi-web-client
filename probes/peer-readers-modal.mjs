/**
 * 探针：内网通**群里一条消息的已读 / 未读名单**弹层装不下窗口（用户 2026-12-11 截图：「查看已读按钮
 * 点击后 dialog 显示穿模」）。
 *
 * 现场：`.modal` 的规矩是 `width: min(460px, …)`、正文 `.body` 没有高度上限，`.modal` 自己也没
 * `max-height`；`.readers-modal` 一个成员一行、不封顶。群里 15 个人只读了 1 个，名单 16 行 → 弹层比
 * 视口还高，标题栏（最大化 / 关闭）被顶到屏幕上方、底部的「关闭」按钮落到屏幕下方，两头都点不到；
 * 而 mac 面把弹层画成毛玻璃（`--mac-glass-strong` 0.8 alpha + 44px 模糊），超出去的那半截就把底下的
 * 聊天读成一片糊影 —— 用户说的「穿模」。
 *
 * 不走真桥以外的东西：fixture 起一份隔离的 bridge（`PI_WEB_STATE` / `PI_AGENT_DIR` / `PI_PEER_STATE`
 * 全在 `.scratch/` 里，不碰 `~/.pi`、`~/.pi-peer`），内网通状态里写一个 1 我自己 + 15 个成员的群、
 * 一条我发的消息、一份 reads.json（只有 1 个人读了）。
 *
 * 用法：node probes/peer-readers-modal.mjs [--width 1000] [--height 700] [--scale 1]
 * 全过退出 0，红退出 1。截图落 `.scratch/peer-readers/`。
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadPlaywright } from "../tools/playwright.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(REPO, ".scratch/peer-readers");
const ROOT = path.join(OUT, "fixture");
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
const DIST = path.join(REPO, "web/dist");
// worktree 里通常没有 bridge/dist（那是构建产物）：退回**主检出**的那一份（D114：不许写死盘符 / 用户目录
// —— 主检出根从 worktree 的 `.git` 指针里推出来，`gitdir: <主检出>/.git/worktrees/<名>`）。
function mainCheckout() {
  try {
    const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(path.join(REPO, ".git"), "utf8"));
    // 普通检出的 `.git` 是目录，读不动就到此为止（那就只有 REPO 自己那份）。
    return m ? path.resolve(m[1].trim(), "..", "..", "..") : null;
  } catch {
    return null;
  }
}
const MAIN = mainCheckout();
const BRIDGE =
  process.env.BRIDGE_DIST ??
  [path.join(REPO, "bridge/dist/index.js"), ...(MAIN ? [path.join(MAIN, "bridge/dist/index.js")] : [])].find((p) =>
    fs.existsSync(p),
  );

const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const W = Number(arg("width", 1000));
const H = Number(arg("height", 700));
const SCALE = Number(arg("scale", 1));
const PORT = Number(arg("port", process.env.PI_WEB_PORT ?? 7893));

let bad = 0;
const check = (name, ok, extra = "") => {
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? `  — ${extra}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await sleep(150);
  }
  throw new Error(`等不到 ${what}`);
};

// ---------------------------------------------------------------- fixture 数据
const ME = { nodeId: "11111111-1111-7111-8111-111111111111", nickname: "我", hostname: "workstation" };
const GID = "grp-readers";
const NAMES = [
  "陈云",
  "朱芸慧",
  "邓亚文",
  "qianyx",
  "老张头",
  "tianzh",
  "易轩",
  "zhoulf",
  "zoukw",
  "liujianxiong",
  "陈雅丽",
  "nixh",
  "wuxy",
  "bd104c9c",
  "测试",
];
const MEMBERS = NAMES.map((nickname, i) => ({
  nodeId: `${String(i + 2).padStart(8, "0")}-0000-7000-8000-${String(100000000000 + i)}`,
  nickname,
  hostname: `pc-${i}`,
}));

function seedPeer(dir) {
  fs.mkdirSync(path.join(dir, "history"), { recursive: true });
  // nodeId 真源是 state 目录里的 `nodeId` 文件（`ensureNodeId()`）；写在 config.json 里会被无视 ——
  // 不写这份就每次现生成一个，消息的 from 对不上自己，页面上一条「已读」都不会出现（踩过）。
  fs.writeFileSync(path.join(dir, "nodeId"), `${ME.nodeId}\n`);
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ nodeId: ME.nodeId, nickname: "我 · 工作站" }));
  fs.writeFileSync(
    path.join(dir, "peers.json"),
    JSON.stringify(
      Object.fromEntries(
        MEMBERS.map((m, i) => [
          m.nodeId,
          {
            nickname: m.nickname,
            hostname: m.hostname,
            port: 7865,
            friend: true,
            at: Date.now() - 86400000 + i * 1000,
          },
        ]),
      ),
    ),
  );
  fs.writeFileSync(
    path.join(dir, "groups.json"),
    JSON.stringify([
      {
        id: GID,
        name: "测试大群",
        members: [ME, ...MEMBERS],
        owner: ME.nodeId,
        createdAt: Date.now() - 86400000 * 3,
        v: 1,
        at: Date.now() - 86400000 * 3,
      },
    ]),
  );
  fs.writeFileSync(path.join(dir, "threads.json"), JSON.stringify({ [GID]: {} }));
  const now = Date.now();
  const mine = {
    id: "g3",
    at: now - 600000,
    from: ME,
    to: { kind: "group", id: GID },
    kind: "text",
    text: "明天那轮发版，前端要不要跟着一起上？收到请回一下。",
    seq: 3,
  };
  fs.writeFileSync(
    path.join(dir, "history", `${GID}.jsonl`),
    [
      {
        id: "g1",
        at: now - 900000,
        from: MEMBERS[0],
        to: { kind: "group", id: GID },
        kind: "text",
        text: "跟。构建完把 buildId 发一下？",
        seq: 1,
      },
      {
        id: "g2",
        at: now - 780000,
        from: MEMBERS[1],
        to: { kind: "group", id: GID },
        kind: "text",
        text: "收到。",
        seq: 2,
      },
      mine,
    ]
      .map((r) => JSON.stringify(r) + "\n")
      .join(""),
  );
  // 只有头一个人读到了我那条：其余 14 个都是未读 —— 1 + 14 + 两条分组标题才够高。
  fs.writeFileSync(
    path.join(dir, "reads.json"),
    JSON.stringify({ [GID]: { [MEMBERS[0].nodeId]: { at: mine.at, id: mine.id } } }),
  );
}

// ---------------------------------------------------------------- 起桥
/** Windows 上 `child.kill()` 只收掉桥自己，它拉的 peer 子进程会活着占住组播组与 announce 口，
 *  下一轮就卡在「banner 之后没动静」——用 taskkill /T 连子孙一起收。 */
async function killTree(child) {
  if (process.platform === "win32")
    await new Promise((r) =>
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" }).on("exit", r),
    );
  else child.kill();
}

async function startBridge() {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(STATE, { recursive: true });
  fs.mkdirSync(AGENT, { recursive: true });
  seedPeer(path.join(STATE, "peer"));
  const child = spawn(process.execPath, [BRIDGE], {
    cwd: REPO,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      // 本会话自己可能就是某个桥拉起的子进程环境：PI_HOST_LINK 会让新桥「只绑零号口 + 去连壳」，
      // 连不上就 exit(1)（实测：日志停在 `host: 连不上壳 \\.\pipe\pi-web-brain-7864`）。
      PI_HOST_LINK: "",
      PI_WEB_PORT: String(PORT),
      PI_WEB_STATE: STATE,
      PI_AGENT_DIR: AGENT,
      PI_WEB_ROOT: DIST,
      PI_WEB_NO_EXT: "1",
      PI_PEER_STATE: path.join(STATE, "peer"),
      PI_PEER_PORT: String(PORT + 1),
      PI_PEER_GROUP: "239.255.99.98",
      PI_PEER_ANNOUNCE_PORT: String(PORT + 2),
    },
  });
  // 子进程的输出全量落盘：起不来的时候唯一能看的就是它（D 复盘：「没有证据的诊断等于猜」）。
  const logFile = path.join(OUT, "bridge.log");
  fs.writeFileSync(logFile, "");
  const relay = (tag) => (b) => {
    const text = String(b);
    fs.appendFileSync(logFile, text);
    if (process.env.PROBE_VERBOSE) for (const l of text.split(/\r?\n/)) if (l) console.log(`${tag}:`, l.slice(0, 300));
  };
  child.stdout.on("data", relay("out"));
  child.stderr.on("data", relay("err"));
  child.on("exit", (code) => fs.appendFileSync(logFile, `\n[exit ${code}]\n`));
  // 起不来时也要把这一支收掉：不然失败的探针会留下一份占着端口的桥，下一次跑就换成另一种失败。
  try {
    await until(
      async () => {
        try {
          return (await fetch(`http://127.0.0.1:${PORT}/healthz`)).ok;
        } catch {
          return false;
        }
      },
      90000,
      `bridge healthz（日志 ${path.relative(REPO, logFile)}）`,
    );
    const pass = path.join(STATE, "passphrase.txt");
    if (!fs.existsSync(pass)) throw new Error("桥没写 passphrase.txt");
    return { child, passphrase: fs.readFileSync(pass, "utf8").trim() };
  } catch (err) {
    await killTree(child);
    throw err;
  }
}

// ---------------------------------------------------------------- 跑
const has = (p) => fs.existsSync(p);
if (!has(path.join(DIST, "peer.html"))) throw new Error(`缺 ${DIST}：先跑 npm run build:web`);
if (!BRIDGE) throw new Error("缺 bridge/dist/index.js：先跑 npm run build:bridge");
fs.mkdirSync(OUT, { recursive: true });

const { child, passphrase } = await startBridge();
const BASE = `http://127.0.0.1:${PORT}`;
let browser;
try {
  const res = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase }),
  });
  const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
  if (!res.ok || !cookie) throw new Error(`登录失败 HTTP ${res.status}`);

  browser = await loadPlaywright().then(({ chromium }) => chromium.launch({ args: ["--force-device-scale-factor=1"] }));
  const ctx = await browser.newContext({
    viewport: { width: W, height: H },
    deviceScaleFactor: 1,
    locale: "zh-CN",
    colorScheme: "dark",
  });
  const url = new URL(BASE);
  await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: url.origin }]);
  if (SCALE !== 1) {
    await ctx.addInitScript(`(() => {
      const p = JSON.parse(localStorage.getItem("pi.prefs") || "{}");
      p.scale = ${SCALE};
      localStorage.setItem("pi.prefs", JSON.stringify(p));
    })();`);
  }
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log("page error:", e.message));
  await page.goto(`${BASE}/peer`, { waitUntil: "domcontentloaded" });
  await page.locator("#app").waitFor({ timeout: 20000 });

  // 点开群会话（`.row[data-id]`，认「位成员」那句才算真进去）
  const row = page.locator(`.row[data-id="${GID}"]`).first();
  await row.waitFor({ timeout: 20000 });
  await row.dispatchEvent("click");
  await until(async () => (await page.getByText("位成员").count()) > 0, 15000, "群会话抬头");
  // 消息是开放会话之后异步拉的，先等它画出来
  await until(async () => (await page.locator(".msg").count()) > 0, 15000, "会话里的消息");
  await sleep(400);

  const btn = page.locator(".msg .tm .readers").first();
  const found = await btn.count();
  check("群消息下有「N 人已读」按钮", found > 0);
  if (!found) {
    const dump = await page.evaluate(async (gid) => {
      const api = await (await fetch(`/api/peer/messages?peer=${gid}&limit=50`)).json();
      const rows = [...document.querySelectorAll(".msg")].slice(-3).map((el) => ({
        cls: el.className,
        tm: el.querySelector(".tm")?.innerHTML?.slice(0, 200) ?? null,
        text: el.textContent?.slice(0, 60),
      }));
      return { api: JSON.stringify(api).slice(0, 1200), rows, msgs: document.querySelectorAll(".msg").length };
    }, GID);
    console.log("诊断：", JSON.stringify(dump, null, 1));
    throw new Error("没有已读按钮，fixture 没生效");
  }

  await btn.click();
  const modal = page.locator(".modal.readers-modal").first();
  await modal.waitFor({ timeout: 10000 });
  // 修前的样子：反弹回旧规则，用来证明这支探针真的会红（也顺手留一张 before 截图）。
  if (process.env.PROBE_BEFORE) {
    await page.addStyleTag({
      content:
        ".modal{max-height:none!important;display:block!important}.modal>.body{overflow:visible!important;flex:none!important;min-height:0}",
    });
  }
  await sleep(600); // mac-window-in 动画（460ms）

  const box = await modal.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const head = el.querySelector("header").getBoundingClientRect();
    const foot = el.querySelector("footer")?.getBoundingClientRect() ?? null;
    const body = el.querySelector(".body");
    const br = body.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const bcs = getComputedStyle(body);
    return {
      modal: { x: r.x, y: r.y, w: r.width, h: r.height, top: r.top, bottom: r.bottom },
      head: { top: head.top, bottom: head.bottom, h: head.height },
      foot: foot && { top: foot.top, bottom: foot.bottom, h: foot.height },
      body: {
        h: br.height,
        scrollH: body.scrollHeight,
        clientH: body.clientHeight,
        overflowY: bcs.overflowY,
      },
      rows: body.querySelectorAll(".readers-row").length,
      bg: cs.backgroundColor,
      backdrop: cs.backdropFilter || cs.webkitBackdropFilter,
      maxHeight: cs.maxHeight,
      vw: window.innerWidth,
      vh: window.innerHeight,
    };
  });
  console.log("几何：", JSON.stringify(box, null, 1));

  const shot = path.join(
    OUT,
    `readers-${W}x${H}${SCALE !== 1 ? `-x${SCALE}` : ""}${process.env.PROBE_BEFORE ? "-before" : ""}.png`,
  );
  await page.screenshot({ path: shot });
  console.log("截图：", path.relative(REPO, shot));

  // --- 断言：弹层整块留在视口里，标题栏与底栏都点得到
  check("弹层左边不出界", box.modal.x >= 0, `x=${box.modal.x.toFixed(1)}`);
  // 宽一点（用户 2026-12-12）：默认弹层 460，这扇名单固定 640，窄屏才收到 `100vw - 32`。
  const wantW = Math.min(640, box.vw - 32);
  check("名单弹层宽度 = min(640, 视口 - 32)", Math.abs(box.modal.w - wantW) <= 1, `w=${box.modal.w} want=${wantW}`);
  check(
    "弹层右边不出界",
    box.modal.x + box.modal.w <= box.vw + 0.5,
    `right=${(box.modal.x + box.modal.w).toFixed(1)} / ${box.vw}`,
  );
  check("弹层顶边不出界（标题栏 / 关闭按钮看得见）", box.modal.top >= -0.5, `top=${box.modal.top.toFixed(1)}`);
  check(
    "弹层底边不出界（「关闭」按钮点得到）",
    box.modal.bottom <= box.vh + 0.5,
    `bottom=${box.modal.bottom.toFixed(1)} / ${box.vh}`,
  );
  check("标题栏整条在视口里", box.head.top >= -0.5 && box.head.bottom <= box.vh + 0.5);
  if (box.foot) check("底栏整条在视口里", box.foot.top >= -0.5 && box.foot.bottom <= box.vh + 0.5);
  // 封顶生效时正文必须自己滚（内容没到上限时不算红：那本来就是自然高度）。
  const capped = box.modal.h >= box.vh * 0.9;
  check(
    "正文是滚动容器（封顶时内容自己滚，不被裁掉）",
    box.body.overflowY === "auto" && (!capped || box.body.scrollH > box.body.clientH),
    `overflow-y=${box.body.overflowY} capped=${capped} scrollH=${box.body.scrollH} clientH=${box.body.clientH}`,
  );
  console.log(`名单行数 ${box.rows}（1 已读 + 14 未读）`);
  // 用户要的「下拉滚动条」得是**看得见的一条**：内网通这一页给 `::-webkit-scrollbar` 定了 8px，
  // Chromium 上就是实体纵向滚动条。headless 用的是 overlay 滚动条，`offsetWidth - clientWidth`
  // 恒为 0（实测，带样式也一样），所以只能查「样式在不在」——量不出来就别假报一个数字。
  const barW = await page.evaluate(() => {
    for (const sheet of document.styleSheets) {
      let rules;
      try {
        rules = sheet.cssRules;
      } catch {
        continue; // 跨源表读不到，跳过
      }
      for (const rule of rules) {
        const txt = rule.cssText ?? "";
        if (txt.startsWith("::-webkit-scrollbar") && /width:\s*([0-9.]+)px/.test(txt)) {
          return Number(/width:\s*([0-9.]+)px/.exec(txt)[1]);
        }
      }
    }
    return 0;
  });
  check("下拉滚动条是看得见的实体条（本页给了 ::-webkit-scrollbar 宽度）", barW >= 6, `scrollbar-width=${barW}px`);

  // 关掉再开一次：最大化 / 还原之后也不能出界（`.max` 那条路径本来就该铺满）。
  // PROBE_BEFORE 下不跑这段：旧规则下一整排按钮都在视口外，Playwright 点不动会直接抛。
  if (!process.env.PROBE_BEFORE) {
    await page.locator(".modal.readers-modal .modal-acts button").first().click();
    await sleep(500);
    const maxBox = await modal.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, h: r.height, vh: window.innerHeight, cls: el.className };
    });
    check("最大化之后照样在视口里", maxBox.top >= -0.5 && maxBox.bottom <= maxBox.vh + 0.5, JSON.stringify(maxBox));
  }

  // 别的弹层没被这条基类规则连坐：发起群聊那扇（`.group-modal`）仍然整块在视口里，
  // 它的名单自己封顶（`.group-pick` 的 `min(360px, 50vh)`），不是靠弹层长到屏幕外。
  await page.keyboard.press("Escape");
  await sleep(400);
  await page.locator('.listhead button[title="发起群聊"]').first().click();
  const gm = page.locator(".modal.group-modal").first();
  await gm.waitFor({ timeout: 10000 });
  await sleep(500);
  const gmBox = await gm.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const pick = el.querySelector(".group-pick");
    return {
      top: r.top,
      bottom: r.bottom,
      right: r.right,
      vh: window.innerHeight,
      vw: window.innerWidth,
      pickMax: pick ? getComputedStyle(pick).maxHeight : null,
      pickScrolls: pick ? pick.scrollHeight > pick.clientHeight : null,
    };
  });
  check(
    "发起群聊那扇也在视口里（基类规则没连坐别的弹层）",
    gmBox.top >= -0.5 && gmBox.bottom <= gmBox.vh + 0.5 && gmBox.right <= gmBox.vw + 0.5,
    JSON.stringify(gmBox),
  );
  check(
    "发起群聊的名单自己封顶（max-height 仍归 .group-pick）",
    gmBox.pickMax !== "none",
    `max-height=${gmBox.pickMax}`,
  );
} finally {
  await browser?.close().catch(() => {});
  await killTree(child);
}

console.log(bad ? `\n${bad} 项红` : "\n全绿");
process.exit(bad ? 1 : 0);
