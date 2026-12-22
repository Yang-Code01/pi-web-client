/**
 * Probe: the session-management UI — pin, drag, manage sheet archive/restore, two-step delete,
 * filter, plus the stage-manager entry buttons and left thumbnail-card actions (#1047).
 *
 * Runs a throwaway bridge on its own port with a temp agent dir, so it never touches
 * the real ~/.pi/agent sessions. The page's WebSocket is wrapped only to mark the fixture
 * sessions as owned/locked so the "正在工作" strip has live cards without spawning a real pi.
 *
 * Run: node probes/manage-ui.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const { chromium } = await loadPlaywright();

const PORT = Number(process.env.PI_WEB_PORT ?? 7877);
const ROOT = path.join(REPO, ".scratch/manage-ui");
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
const SESSIONS = path.join(AGENT, "sessions");
const OUT = path.join(ROOT, "shots");
const BASE = `http://127.0.0.1:${PORT}`;
const CWD = REPO;

fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(STATE, { recursive: true });
fs.mkdirSync(SESSIONS, { recursive: true });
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

/** Four sessions; 甲 is the newest. Files and names must both show up in the sidebar. */
const names = ["甲", "乙", "丙", "丁", "戊"];
const files = {};
for (const [i, name] of names.entries()) {
  const id = `zz-manage-ui-${i}`;
  const dir = path.join(SESSIONS, `--${id}--`);
  fs.mkdirSync(dir, { recursive: true });
  const at = new Date(Date.now() - (i + 1) * 3600_000).toISOString();
  const rows = [
    { type: "session", version: 3, id, timestamp: at, cwd: CWD },
    {
      type: "message",
      id: "m1",
      parentId: null,
      timestamp: at,
      message: { role: "user", content: [{ type: "text", text: `${name}的工作` }] },
    },
    { type: "session_info", id: "n1", parentId: "m1", timestamp: at, name },
  ];
  files[name] = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(files[name], rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  fs.utimesSync(files[name], new Date(), new Date(at));
}

const env = {
  ...process.env,
  PI_WEB_PORT: String(PORT),
  PI_WEB_STATE: STATE,
  PI_WEB_TUNNEL: "0",
  PI_AGENT_DIR: AGENT,
  PI_PEER_PORT: process.env.PI_PEER_PORT || "17865",
};
delete env.PI_HOST_LINK;
delete env.PI_HOST_PID;
delete env.PI_BUILD_ID;
const bridge = spawn(process.execPath, ["bridge/dist/index.js"], { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe"] });
const bridgeOut = [];
bridge.stdout.on("data", (b) => bridgeOut.push(b.toString()));
bridge.stderr.on("data", (b) => bridgeOut.push(b.toString()));

async function until(fn, ms, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      void 0; // retry until timeout
    }
    await sleep(100);
  }
  console.error(bridgeOut.join("").slice(-2000));
  assert(false, `timeout waiting for ${label}`);
}

const manage = () => {
  try {
    return JSON.parse(fs.readFileSync(path.join(STATE, "manage.json"), "utf8"));
  } catch {
    return { pin: [], order: [], archived: [] };
  }
};

let browser = null;
try {
  await until(() => fs.existsSync(path.join(STATE, "passphrase.txt")), 15000, "passphrase");
  await until(async () => (await fetch(`${BASE}/healthz`)).ok, 20000, "bridge up");
  const pass = fs.readFileSync(path.join(STATE, "passphrase.txt"), "utf8").trim();
  const login = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: pass }),
  });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];

  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1180, height: 860 }, locale: "zh-CN" });
  await context.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: BASE }]);
  await context.addInitScript(() => {
    const Native = window.WebSocket;
    class Patched extends Native {
      set onmessage(fn) {
        if (typeof fn !== "function") {
          super.onmessage = fn;
          return;
        }
        super.onmessage = (ev) => {
          let data = ev.data;
          try {
            const msg = JSON.parse(data);
            let changed = false;
            const fixture = (s) => {
              if (!s || typeof s !== "object" || typeof s.id !== "string" || !s.id.startsWith("zz-manage-ui-")) return;
              if (!s.owned) {
                s.owned = true;
                changed = true;
              }
              if (s.id === "zz-manage-ui-3" && !s.locked) {
                s.locked = true;
                changed = true;
              }
            };
            if (Array.isArray(msg.sessions)) msg.sessions.forEach(fixture);
            if (msg.state && typeof msg.state === "object") fixture(msg.state);
            if (Array.isArray(msg.states)) msg.states.forEach(fixture);
            if (changed) data = JSON.stringify(msg);
          } catch {
            void 0; // non-JSON frame: pass through
          }
          fn.call(this, new MessageEvent("message", { data }));
        };
      }
      get onmessage() {
        return super.onmessage;
      }
    }
    window.WebSocket = Patched;
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => log("page error:", e.message));
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForSelector(".session-card", { timeout: 10000 });

  const card = (name) => page.locator(".session-card", { has: page.locator(`.name:text-is("${name}")`) });
  const sectionNames = async (sec) =>
    page.$$eval(`.session-sec[data-sec="${sec}"] .session-card .name`, (els) => els.map((e) => e.textContent));
  const waitCards = (min = 4) =>
    until(async () => (await page.locator(".session-card").count()) >= min, 10000, `${min} cards`);

  await waitCards(5);
  let order = await sectionNames("rest");
  assert(order.join() === names.join(), `newest first (got ${order.join()})`);
  log("initial order:", order.join(" → "));

  // 1. ☆ turns into pinned (stays in its workspace group, ahead of the rest).
  await card("丙").hover();
  await card("丙").locator(".pin-btn").click();
  await until(async () => (await sectionNames("rest"))[0] === "丙", 5000, "丙 pinned first");
  await until(() => manage().pin[0] === "zz-manage-ui-2", 5000, "pin persisted");
  assert(
    (await sectionNames("rest")).join() === "丙,甲,乙,丁,戊",
    `rest with pinned 丙 (got ${(await sectionNames("rest")).join()})`,
  );
  await page.screenshot({ path: path.join(OUT, "1-pinned.png") });
  log("pinned 丙");

  // 2. Drag 戊 onto the lower half of 乙.
  await page.dragAndDrop(`.session-card[data-id="zz-manage-ui-4"]`, `.session-card[data-id="zz-manage-ui-1"]`, {
    targetPosition: { x: 40, y: 60 },
  });
  await until(async () => (await sectionNames("rest")).join() === "丙,甲,乙,戊,丁", 5000, "drag reorder");
  await until(() => manage().order.includes("zz-manage-ui-4"), 5000, "order persisted");
  await page.screenshot({ path: path.join(OUT, "2-dragged.png") });
  log("dragged 戊 after 乙");

  // 3. Manage sheet: pick two, archive them, restore them.
  await page.locator('.manage-bar .tool-btn[data-act="manage"]').click();
  await page.waitForSelector(".mgr-sheet", { timeout: 5000 });
  const mgrRow = (name) => page.locator(".mgr-sheet .mgr-row", { has: page.locator(".mgr-name", { hasText: name }) });
  const closeManager = async () => {
    await page.locator(".mgr-sheet:not(.mac-leaving) .sheet-head .btn", { hasText: "关闭" }).click();
    await until(async () => (await page.locator(".mgr-sheet").count()) === 0, 3000, "manager sheet closed");
  };
  await mgrRow("甲").click();
  await mgrRow("丁").click();
  await until(
    async () => ((await page.locator(".mgr-sheet .mgr-count").textContent()) ?? "").includes("已选 2"),
    3000,
    "picked 2",
  );
  await page.screenshot({ path: path.join(OUT, "3-managing.png") });
  await page.locator(".mgr-foot .btn", { hasText: /^归档$/ }).click();
  await until(async () => manage().archived.length === 2, 5000, "archived two");
  await until(async () => (await page.locator(".mgr-sheet .mgr-row.archived").count()) === 2, 5000, "archived rows");
  await page.waitForTimeout(200);
  assert((await sectionNames("rest")).join() === "丙,乙,戊", "archived cards left the left tree");
  await page.locator(".mgr-foot .btn", { hasText: /^恢复$/ }).click();
  await until(async () => manage().archived.length === 0, 5000, "restored two");
  await until(
    async () => {
      const list = await sectionNames("rest");
      return list.length === 5 && list.includes("甲") && list.includes("丁");
    },
    5000,
    "restored cards back",
  );
  const sorted = async () => [...(await sectionNames("rest"))].sort().join();
  const expected = (arr) => [...arr].sort().join();
  log("archive / restore ok");

  // Reopen the manager sheet with a clean selection before the delete test.
  await closeManager();
  await waitCards(5);
  await page.locator('.manage-bar .tool-btn[data-act="manage"]').click();
  await page.waitForSelector(".mgr-sheet", { timeout: 5000 });

  // 4. Delete via the manager sheet is two-step and really moves the file to the bin.
  await mgrRow("戊").click();
  const bulkDel = page.locator(".mgr-foot .btn.danger");
  await bulkDel.click();
  assert(((await bulkDel.textContent()) ?? "").includes("再点一次：移入垃圾箱"), "first click only arms the delete");
  assert(fs.existsSync(files["戊"]), "file still there after the first click");
  await bulkDel.click();
  await until(() => !fs.existsSync(files["戊"]), 5000, "戊 deleted");
  assert(fs.existsSync(path.join(STATE, "trash", "zz-manage-ui-4.jsonl")), "session file landed in the bin");
  assert(!manage().order.includes("zz-manage-ui-4"), "manage entry cleaned up");
  await closeManager();
  await waitCards(4);
  assert((await sorted()) === expected(["甲", "乙", "丙", "丁"]), "deleted card left the tree");
  await page.screenshot({ path: path.join(OUT, "5-deleted.png") });
  log("two-step delete ok");

  // 5. Filter narrows the list, and cards are not draggable while filtering.
  await page.locator(".session-filter").fill("乙");
  await until(async () => (await sectionNames("rest")).join() === "乙", 5000, "filter");
  assert((await page.locator(".session-card[draggable='true']").count()) === 0, "no drag while filtered");
  await page.locator(".session-filter").fill("");
  await waitCards(4);
  log("filter ok");

  // 6. #1047: stage manager head entries + left thumbnail-card archive/delete.
  await page.locator('.session-card[data-id="zz-manage-ui-3"]').click(); // locked current card
  await page.waitForTimeout(400);
  await page.locator(".stage-toggle").click();
  await page.waitForSelector(".stage-thumb", { timeout: 5000 });
  assert((await page.getAttribute("html", "data-stage")) === "on", "stage mode on");
  assert((await page.locator(".stage-thumb").count()) === 4, "3 live cards + the current locked card");
  const headBox = await page.locator(".stage-head").boundingBox();
  const colBox = await page.locator('.pane[data-region="sessions"]').boundingBox();
  assert(
    headBox && colBox && headBox.x + headBox.width <= colBox.x + colBox.width + 1,
    "stage head fits in the column",
  );
  assert((await page.locator('.stage-head-btn[data-act="trash"]').textContent()) === "垃圾箱", "stage head has 垃圾箱");
  assert((await page.locator('.stage-head-btn[data-act="manage"]').textContent()) === "管理", "stage head has 管理");

  const thumb = (id) => page.locator(`.stage-thumb[data-id="${id}"]`);
  const locked = thumb("zz-manage-ui-3");
  assert((await locked.getAttribute("class"))?.includes("active"), "locked session is the current card");
  assert(await locked.locator(".stage-thumb-act.del").isDisabled(), "locked delete is disabled");
  const lockedWhy = (await locked.locator(".stage-thumb-act.del").getAttribute("title")) ?? "";
  assert(lockedWhy.includes("终端正在使用这个会话"), `locked tooltip (got ${lockedWhy})`);

  const nonCur = thumb("zz-manage-ui-1");
  const acts = nonCur.locator(".stage-thumb-acts");
  assert((await acts.evaluate((e) => getComputedStyle(e).opacity)) === "0", "non-current actions hidden at rest");
  await nonCur.locator(".stage-thumb-main").focus();
  await until(
    async () => (await acts.evaluate((e) => getComputedStyle(e).opacity)) === "1",
    2000,
    "keyboard focus reveals actions",
  );
  await page.keyboard.press("Tab");
  const ring = await page.evaluate(() => {
    const e = document.activeElement;
    if (!(e instanceof HTMLElement)) return null;
    const s = getComputedStyle(e);
    return { cls: e.className, style: s.outlineStyle, width: s.outlineWidth };
  });
  assert(
    ring && ring.cls.includes("stage-thumb-act") && ring.style === "solid" && parseFloat(ring.width) > 0,
    `keyboard focus keeps the unified focus ring (got ${JSON.stringify(ring)})`,
  );
  await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : null));
  await page.mouse.move(1, 1);
  await until(
    async () => (await acts.evaluate((e) => getComputedStyle(e).opacity)) === "0",
    2000,
    "actions hide again without hover/focus",
  );
  const before = await nonCur.boundingBox();
  await nonCur.hover();
  await until(
    async () => (await acts.evaluate((e) => getComputedStyle(e).opacity)) === "1",
    2000,
    "hover reveals actions",
  );
  const after = await nonCur.boundingBox();
  assert(
    before && after && Math.abs(before.width - after.width) < 0.5 && Math.abs(before.height - after.height) < 0.5,
    "actions do not change card size",
  );
  await nonCur.locator(".stage-thumb-act.archive").click();
  await until(() => manage().archived.includes("zz-manage-ui-1"), 5000, "stage archive persisted");
  await until(async () => (await thumb("zz-manage-ui-1").count()) === 0, 5000, "archived thumb gone");
  assert((await locked.getAttribute("class"))?.includes("active"), "archiving another card keeps current");

  // Archive the current card (next card on the strip is 甲), then delete a non-current card in two steps.
  await locked.hover();
  await locked.locator(".stage-thumb-act.archive").click();
  await until(() => manage().archived.includes("zz-manage-ui-3"), 5000, "archived current");
  await until(
    async () => (await thumb("zz-manage-ui-0").getAttribute("class"))?.includes("active"),
    5000,
    "neighbor current",
  );
  assert((await page.getAttribute("html", "data-stage")) === "on", "stage stays on after archiving current");

  // Clicking the card body still switches sessions.
  await thumb("zz-manage-ui-0").locator(".stage-thumb-main").click();
  await until(
    async () => (await thumb("zz-manage-ui-0").getAttribute("class"))?.includes("active"),
    3000,
    "card body switches session",
  );
  await thumb("zz-manage-ui-2").locator(".stage-thumb-main").click();
  await until(
    async () => (await thumb("zz-manage-ui-2").getAttribute("class"))?.includes("active"),
    3000,
    "switch back to pinned session",
  );

  const target = thumb("zz-manage-ui-0");
  await target.hover();
  const del = target.locator(".stage-thumb-act.del");
  await del.click();
  assert(fs.existsSync(files["甲"]), "first delete click only arms");
  assert(((await del.textContent()) ?? "").trim() === "删除?", "armed stage delete says 删除?");
  await sleep(4300);
  assert(fs.existsSync(files["甲"]), "file still there after armed timeout");
  assert(((await del.textContent()) ?? "").trim() !== "删除?", "armed state clears after 4s");
  await del.click();
  assert(((await del.textContent()) ?? "").trim() === "删除?", "re-armed on next click");
  await del.click();
  await until(() => !fs.existsSync(files["甲"]), 5000, "stage delete moved file");
  assert(fs.existsSync(path.join(STATE, "trash", "zz-manage-ui-0.jsonl")), "stage delete landed in trash");
  await until(async () => (await thumb("zz-manage-ui-0").count()) === 0, 5000, "deleted thumb gone");

  // Deleting the current session falls to the empty state without leaving stage mode.
  const curCard = thumb("zz-manage-ui-2");
  await curCard.hover();
  const curDel = curCard.locator(".stage-thumb-act.del");
  await curDel.click();
  assert(((await curDel.textContent()) ?? "").trim() === "删除?", "current delete first click arms");
  await curDel.click();
  await until(() => !fs.existsSync(files["丙"]), 5000, "current delete moved file");
  assert(fs.existsSync(path.join(STATE, "trash", "zz-manage-ui-2.jsonl")), "current delete landed in trash");
  await until(async () => (await page.locator(".stage-thumb").count()) === 0, 5000, "no thumbs after deleting current");
  assert(await page.locator(".stage-empty").isVisible(), "empty state shown after deleting current");
  assert((await page.getAttribute("html", "data-stage")) === "on", "stage stays on after deleting current");

  // Both stage-head entries open the shared manager sheet without leaving stage mode.
  await page.locator('.stage-head-btn[data-act="manage"]').click();
  await page.waitForSelector(".mgr-sheet", { timeout: 5000 });
  assert((await page.locator(".mgr-sheet .mgr-row").count()) === 2, "manager lists the two archived sessions");
  await closeManager();
  assert((await page.getAttribute("html", "data-stage")) === "on", "still in stage after closing manager");
  await page.locator('.stage-head-btn[data-act="trash"]').click();
  await page.waitForSelector(".mgr-sheet", { timeout: 5000 });
  assert((await page.locator(".mgr-sheet .trash-row").count()) === 3, "trash shows the three deleted sessions");
  await closeManager();
  assert((await page.getAttribute("html", "data-stage")) === "on", "still in stage after closing trash");
  await page.screenshot({ path: path.join(OUT, "7-stage.png") });
  log("stage manager entries / card actions ok");

  // Reload keeps stage mode and the persisted archive/delete results.
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForSelector(".stage-empty", { timeout: 8000 });
  assert((await page.getAttribute("html", "data-stage")) === "on", "stage mode persisted across reload");
  assert((await page.locator(".stage-thumb").count()) === 0, "only archived sessions left after reload");
  assert(await page.locator(".stage-empty").isVisible(), "empty state persisted after reload");

  // Narrowing past the stage breakpoint falls back to the ordinary layout; widening returns.
  await page.setViewportSize({ width: 880, height: 860 });
  await until(async () => (await page.getAttribute("html", "data-compact")) === "true", 3000, "compact");
  assert(!(await page.locator(".stage-head").isVisible()), "stage head hidden in compact layout");
  assert(!(await page.locator(".stage-toggle").isVisible()), "stage toggle hidden in compact layout");
  await page.setViewportSize({ width: 1180, height: 860 });
  await page.waitForSelector(".stage-head", { state: "visible", timeout: 5000 });
  assert((await page.getAttribute("html", "data-stage")) === "on", "stage returns after widening");

  console.log("ALL OK");
} catch (err) {
  console.error(String(err?.message ?? err));
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  bridge.kill();
}
