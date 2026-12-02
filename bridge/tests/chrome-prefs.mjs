/**
 * 按钮可见性（#281 / #288）与「显示名称」（D469）：桥端那份 `ui.json` 的 `chrome` 三态 + `labels`。
 *
 * 覆盖：旧 `showExtButton` 的迁移、白名单过滤、`null`/`undefined` 删键、写盘只留 `chrome` 与 `labels`
 * （`labels` 只在关掉时落盘，`true`/`null` 都把键删掉）、
 * `hello` 带回、`ui.set` 落盘并广播、公网连接先 step-up。裸 `undefined` 走不了 JSON，所以线上
 * 用 `null` 表达「删掉这个键」，两者在 `writeUiPrefs` 里同义。
 *
 *   npm run build:bridge && node bridge/tests/chrome-prefs.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { freePort } from "../../tools/free-port.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = await freePort();
const ROOT = path.join(REPO, ".scratch", "chrome-prefs");
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
const BASE = `http://127.0.0.1:${PORT}`;
const UI = path.join(STATE, "ui.json");

fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(STATE, { recursive: true });
fs.mkdirSync(path.join(AGENT, "sessions"), { recursive: true });

process.env.PI_WEB_STATE = STATE;
const extmgr = await import("../dist/extmgr.js");

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
let failed = false;
const check = (cond, msg) => {
  if (cond) log("  ok  ", msg);
  else {
    failed = true;
    console.error("  FAIL", msg);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const disk = () => JSON.parse(fs.readFileSync(UI, "utf8"));
const put = (obj) => fs.writeFileSync(UI, JSON.stringify(obj));

// ------------------------------------------------------------------ A. 读盘 / 迁移 / 写盘
log("A. ui.json 的三态与迁移");
put({ showExtButton: false });
let p = extmgr.readUiPrefs();
check(
  p.chrome.ext === false && p.showExtButton === false,
  `旧文件只有 showExtButton:false → chrome.ext 被认下来 (${JSON.stringify(p.chrome)})`,
);

put({ showExtButton: true });
p = extmgr.readUiPrefs();
check(p.chrome.ext === undefined && p.showExtButton === true, "旧文件 showExtButton:true → 不落 ext 键");

put({ chrome: { terminal: false }, showExtButton: false });
p = extmgr.readUiPrefs();
check(
  p.chrome.terminal === false && p.chrome.ext === undefined && p.showExtButton === true,
  `chrome 一旦出现，showExtButton 不再是数据源 (${JSON.stringify(p.chrome)})`,
);

put({ chrome: {}, showExtButton: false });
p = extmgr.readUiPrefs();
check(p.showExtButton === true, "chrome 是空对象也算「新字典已出现」，旧字段不再影响扩展按钮");

put({});
extmgr.writeUiPrefs({ chrome: { terminal: false, look: false, peer: "yes", nonsense: true } });
check(
  JSON.stringify(disk()) === JSON.stringify({ chrome: { terminal: false } }),
  `白名单过滤未知 id 与非布尔，只写 chrome (${JSON.stringify(disk())})`,
);
check(disk().showExtButton === undefined, "派生值 showExtButton 不落盘");

p = extmgr.writeUiPrefs({ chrome: { terminal: undefined } });
check(p.chrome.terminal === undefined && JSON.stringify(disk().chrome) === "{}", "写入 undefined 删除该键（回到默认）");

extmgr.writeUiPrefs({ chrome: { files: true, notes: false } });
p = extmgr.writeUiPrefs({ showExtButton: false });
check(
  p.chrome.ext === false && p.chrome.files === true && p.chrome.notes === false,
  `旧报文 showExtButton 映射进 chrome.ext，其余键不动 (${JSON.stringify(p.chrome)})`,
);
check(
  JSON.stringify(disk()) === JSON.stringify({ chrome: { files: true, notes: false, ext: false } }),
  `写盘只有 chrome (${JSON.stringify(disk())})`,
);
p = extmgr.writeUiPrefs({ chrome: { ext: true } });
check(p.chrome.ext === true && p.showExtButton === true, "chrome.ext = true → 派生值 true");

// ---------------------------------------------------------------- A2. labels（D469）
log("A2. labels：缺省即开、只认布尔、关掉才落盘");
fs.rmSync(UI, { force: true });
check(extmgr.readUiPrefs().labels === true, "空文件 → labels 默认是开");
put({ chrome: { terminal: false } });
check(extmgr.readUiPrefs().labels === true, "只有 chrome 的文件 → labels 仍是开");
put({ labels: "false" });
check(extmgr.readUiPrefs().labels === true, `labels 非布尔（字符串）当开 (${extmgr.readUiPrefs().labels})`);
put({ labels: false, chrome: {} });
check(extmgr.readUiPrefs().labels === false, "labels:false 读回来是关");

fs.rmSync(UI, { force: true });
p = extmgr.writeUiPrefs({ labels: false });
check(p.labels === false, "写 labels:false 立刻生效");
check(
  JSON.stringify(disk()) === JSON.stringify({ chrome: {}, labels: false }),
  `关掉时落盘带 labels:false (${JSON.stringify(disk())})`,
);
check(JSON.stringify(disk().chrome) === "{}", "labels 不进 chrome 字典（否则会被「全部显示」当成一颗按钮）");

p = extmgr.writeUiPrefs({ chrome: { terminal: false } });
check(p.labels === false && disk().labels === false, "只改 chrome 不会把 labels 冲掉");
check(
  JSON.stringify(disk()) === JSON.stringify({ chrome: { terminal: false }, labels: false }),
  `两份偏好同住一份文件 (${JSON.stringify(disk())})`,
);

p = extmgr.writeUiPrefs({ labels: true });
check(p.labels === true && disk().labels === undefined, "写 true 等于回默认：键从文件里消失");
// null 这条要先让文件里真有 `labels:false`，否则「键不见了」是上一步留下的、断的是空条件。
p = extmgr.writeUiPrefs({ labels: false });
check(p.labels === false && disk().labels === false, "（为下一条铺路）先写回 false");
p = extmgr.writeUiPrefs({ labels: null });
check(p.labels === true && disk().labels === undefined, "null 把已经写下的 false 删掉（线上表达回默认）");
// 非布尔同理：先写回 false，再发一个字符串，键必须原样留着。
p = extmgr.writeUiPrefs({ labels: false });
check(p.labels === false && disk().labels === false, "（为下一条铺路）再写回 false");
p = extmgr.writeUiPrefs({ labels: "false" });
check(
  p.labels === false && disk().labels === false,
  `非布尔 patch 被忽略（既不改值、也不删键）(${JSON.stringify(disk())})`,
);

// ---------------------------------------------------------------- A3. panelTabs
log("A3. panelTabs：右栏页签只认 browser/review/workflow，空字典不落盘");
fs.rmSync(UI, { force: true });
check(JSON.stringify(extmgr.readUiPrefs().panelTabs) === "{}", "空文件 → 没有右栏页签偏好");
put({ chrome: {}, panelTabs: { browser: false, review: true, workflow: "yes", nonsense: true } });
check(
  JSON.stringify(extmgr.readUiPrefs().panelTabs) === JSON.stringify({ browser: false, review: true }),
  `白名单过滤未知 id 与非布尔 (${JSON.stringify(extmgr.readUiPrefs().panelTabs)})`,
);

fs.rmSync(UI, { force: true });
p = extmgr.writeUiPrefs({ panelTabs: { browser: true } });
check(p.panelTabs.browser === true, "写 browser:true 立刻生效");
check(
  JSON.stringify(disk()) === JSON.stringify({ chrome: {}, panelTabs: { browser: true } }),
  `写过才落盘 panelTabs (${JSON.stringify(disk())})`,
);
check(disk().panelTabs.review === undefined, "没写过的页签不凭空出现");

p = extmgr.writeUiPrefs({ chrome: { terminal: false } });
check(p.panelTabs.browser === true && disk().panelTabs.browser === true, "只改 chrome 不会把 panelTabs 冲掉");
check(
  JSON.stringify(disk()) === JSON.stringify({ chrome: { terminal: false }, panelTabs: { browser: true } }),
  `两份偏好同住一份文件 (${JSON.stringify(disk())})`,
);

p = extmgr.writeUiPrefs({ panelTabs: { browser: null } });
check(p.panelTabs.browser === undefined && disk().panelTabs === undefined, "null 删掉最后一个页签键，空字典不落盘");
check(
  JSON.stringify(disk()) === JSON.stringify({ chrome: { terminal: false } }),
  `回到旧文件形状 (${JSON.stringify(disk())})`,
);

put({ chrome: {}, panelTabs: { browser: false } });
p = extmgr.writeUiPrefs({ panelTabs: { browser: "false" } });
check(
  p.panelTabs.browser === false && disk().panelTabs.browser === false,
  `非布尔 patch 被忽略（既不改值、也不删键）(${JSON.stringify(disk())})`,
);

// ------------------------------------------------------------------ B. WS 协议
log("B. hello / ui.set / 广播");
fs.rmSync(UI, { force: true });
delete process.env.PI_BIN;
const env = {
  ...process.env,
  PI_WEB_PORT: String(PORT),
  PI_WEB_STATE: STATE,
  PI_WEB_TUNNEL: "0",
  PI_AGENT_DIR: AGENT,
  PI_CODING_AGENT_DIR: AGENT,
};
const bridgeOut = [];
const bridge = spawn(process.execPath, ["bridge/dist/index.js"], { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe"] });
bridge.stdout.on("data", (b) => bridgeOut.push(b.toString()));
bridge.stderr.on("data", (b) => bridgeOut.push(b.toString()));
const until = async (fn, ms, label) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      if (await fn()) return;
    } catch {}
    await sleep(150);
  }
  throw new Error(`timeout: ${label}`);
};
const pages = [];
async function page(cookie, headers = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie, ...headers } });
  const seen = [];
  const waits = [];
  ws.on("message", (buf) => {
    const m = JSON.parse(buf.toString());
    seen.push(m);
    for (const w of [...waits]) {
      if (w.pred(m)) {
        waits.splice(waits.indexOf(w), 1);
        clearTimeout(w.timer);
        w.resolve(m);
      }
    }
  });
  await new Promise((r) => ws.on("open", r));
  const waitFor = (pred, ms, what, from = 0) => {
    const hit = seen.slice(from).find(pred);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const w = { pred, resolve };
      w.timer = setTimeout(() => {
        waits.splice(waits.indexOf(w), 1);
        reject(new Error(`timeout: ${what}`));
      }, ms);
      waits.push(w);
    });
  };
  const ask = async (m, pred, what, ms = 10000) => {
    const mark = seen.length;
    ws.send(JSON.stringify(m));
    return waitFor(pred, ms, what, mark);
  };
  pages.push(ws);
  return { ws, seen, waitFor, ask };
}
try {
  await until(() => fs.existsSync(path.join(STATE, "passphrase.txt")), 20000, "passphrase");
  await until(async () => (await fetch(`${BASE}/healthz`)).ok, 20000, "bridge up");
  const pass = fs.readFileSync(path.join(STATE, "passphrase.txt"), "utf8").trim();
  const login = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: pass }),
  });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  const a = await page(cookie);
  const hello = await a.waitFor((m) => m.type === "hello", 5000, "hello");
  check(
    hello.ui?.chrome && JSON.stringify(hello.ui.chrome) === "{}",
    `hello 带 chrome（默认空字典）(${JSON.stringify(hello.ui?.chrome)})`,
  );
  check(hello.ui?.showExtButton === true, "hello 仍带派生值 showExtButton");
  check(hello.ui?.labels === true, `hello 带 labels（默认开）(${JSON.stringify(hello.ui?.labels)})`);
  check(
    hello.ui?.panelTabs && JSON.stringify(hello.ui.panelTabs) === "{}",
    `hello 带 panelTabs（默认空字典）(${JSON.stringify(hello.ui?.panelTabs)})`,
  );

  let ui = await a.ask({ type: "ui.set", chrome: { terminal: false } }, (m) => m.type === "ui", "ui.set off");
  check(
    ui.ui.chrome.terminal === false && ui.ui.showExtButton === true,
    `ui.set 写入 terminal:false 并回 ui (${JSON.stringify(ui.ui.chrome)})`,
  );
  check(
    JSON.stringify(disk()) === JSON.stringify({ chrome: { terminal: false } }),
    `落盘只有 chrome (${JSON.stringify(disk())})`,
  );

  const b = await page(cookie);
  const helloB = await b.waitFor((m) => m.type === "hello", 5000, "hello b");
  check(helloB.ui?.chrome.terminal === false, "另一台连上来，hello 带回同一份");

  const onB = b.waitFor((m) => m.type === "ui" && m.ui.chrome.terminal === true, 5000, "broadcast");
  ui = await a.ask({ type: "ui.set", chrome: { terminal: true } }, (m) => m.type === "ui", "ui.set on");
  await onB;
  check(ui.ui.chrome.terminal === true, "改成 true 后广播给所有连接");

  ui = await a.ask({ type: "ui.set", chrome: { terminal: null } }, (m) => m.type === "ui", "ui.set delete");
  check(!Object.prototype.hasOwnProperty.call(ui.ui.chrome, "terminal"), "null（线上表达 undefined）删掉该键");
  check(JSON.stringify(disk()) === JSON.stringify({ chrome: {} }), `磁盘同步删除 (${JSON.stringify(disk())})`);

  ui = await a.ask(
    { type: "ui.set", chrome: { look: false, nonsense: false, peer: "yes" } },
    (m) => m.type === "ui",
    "ui.set whitelist",
  );
  check(
    JSON.stringify(ui.ui.chrome) === "{}" && JSON.stringify(disk()) === JSON.stringify({ chrome: {} }),
    "白名单外的 id 与非布尔值都不会写进文件",
  );

  ui = await a.ask(
    { type: "ui.set", panelTabs: { browser: true, needs: false, nonsense: true } },
    (m) => m.type === "ui",
    "ui.set panel tabs",
  );
  check(
    JSON.stringify(ui.ui.panelTabs) === JSON.stringify({ browser: true }),
    `ui.set 写入右栏页签 (${JSON.stringify(ui.ui.panelTabs)})`,
  );
  check(
    JSON.stringify(disk()) === JSON.stringify({ chrome: {}, panelTabs: { browser: true } }),
    `panelTabs 落盘 (${JSON.stringify(disk())})`,
  );

  const onPanel = b.waitFor((m) => m.type === "ui" && m.ui.panelTabs?.browser === true, 5000, "panel broadcast");
  ui = await a.ask({ type: "ui.set", panelTabs: { browser: true } }, (m) => m.type === "ui", "ui.set panel again");
  await onPanel;
  check(ui.ui.panelTabs.browser === true, "panelTabs 也广播给所有连接");

  ui = await a.ask({ type: "ui.set", panelTabs: { browser: null } }, (m) => m.type === "ui", "ui.set panel delete");
  check(!Object.prototype.hasOwnProperty.call(ui.ui.panelTabs, "browser"), "panelTabs 的 null 也删键");
  check(
    JSON.stringify(disk()) === JSON.stringify({ chrome: {} }),
    `磁盘同步删除 panelTabs (${JSON.stringify(disk())})`,
  );

  ui = await a.ask({ type: "ui.set", showExtButton: false }, (m) => m.type === "ui", "ui.set legacy");
  check(
    ui.ui.chrome.ext === false && ui.ui.showExtButton === false,
    `旧报文写进 chrome.ext (${JSON.stringify(ui.ui.chrome)})`,
  );
  check(
    disk().showExtButton === undefined && JSON.stringify(disk()) === JSON.stringify({ chrome: { ext: false } }),
    "写盘不再出现旧字段",
  );

  ui = await a.ask({ type: "ui.set", chrome: { ext: true } }, (m) => m.type === "ui", "ui.set ext");
  check(ui.ui.chrome.ext === true && ui.ui.showExtButton === true, "chrome.ext 恢复后派生值跟着变");

  const pub = await page(cookie, { "cf-connecting-ip": "203.0.113.9" });
  await pub.waitFor((m) => m.type === "hello", 5000, "hello pub");
  // ---- D469：labels 走同一条协议
  ui = await a.ask({ type: "ui.set", labels: false }, (m) => m.type === "ui", "ui.set labels off");
  check(ui.ui.labels === false, `ui.set 关掉名称并回 ui (${JSON.stringify(ui.ui.labels)})`);
  check(
    JSON.stringify(disk()) === JSON.stringify({ chrome: { ext: true }, labels: false }),
    `labels:false 与 chrome 同住一份文件 (${JSON.stringify(disk())})`,
  );

  const c = await page(cookie);
  const helloC = await c.waitFor((m) => m.type === "hello", 5000, "hello c");
  check(helloC.ui?.labels === false, "另一台连上来，hello 带回 labels:false");

  const onC = c.waitFor((m) => m.type === "ui" && m.ui.labels === true, 5000, "labels broadcast");
  ui = await a.ask({ type: "ui.set", labels: true }, (m) => m.type === "ui", "ui.set labels on");
  await onC;
  check(
    ui.ui.labels === true && disk().labels === undefined,
    `打开回到默认：键删掉、广播给所有连接 (${JSON.stringify(disk())})`,
  );

  ui = await a.ask({ type: "ui.set", labels: false }, (m) => m.type === "ui", "ui.set labels off again");
  check(ui.ui.labels === false && disk().labels === false, "再关一次：广播与文件都回到 false（为下一条铺路）");
  ui = await a.ask({ type: "ui.set", labels: null }, (m) => m.type === "ui", "ui.set labels delete");
  check(
    ui.ui.labels === true && disk().labels === undefined,
    "null 把已经写下的 false 删掉：广播回默认、文件里没有该键",
  );

  const before = fs.readFileSync(UI, "utf8");
  const refused = await pub.ask(
    { type: "ui.set", chrome: { terminal: false } },
    (m) => m.type === "need-stepup",
    "public ui.set",
  );
  check(refused.type === "need-stepup" && fs.readFileSync(UI, "utf8") === before, "公网连接先要 step-up，文件不动");
  const refusedLabels = await pub.ask(
    { type: "ui.set", labels: false },
    (m) => m.type === "need-stepup",
    "public labels",
  );
  check(
    refusedLabels.type === "need-stepup" && fs.readFileSync(UI, "utf8") === before,
    "labels 走同一条 step-up 门，公网连接也拦",
  );
} catch (e) {
  failed = true;
  console.error("ERROR", e.message);
  console.error(bridgeOut.join("").slice(-3000));
} finally {
  for (const w of pages) {
    try {
      w.close();
    } catch {}
  }
  bridge.kill();
}
log(failed ? "FAILED" : "PASS");
process.exit(failed ? 1 : 0);
