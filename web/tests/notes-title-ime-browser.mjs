/**
 * 笔记标题的输入法组字：中文拼音还没选候选时按 Enter，回车属于输入法，不能抢来当「下到正文」。
 *
 * 复现方式：Chromium CDP `Input.imeSetComposition` 让标题框进入真实组字态，再发 Enter 键。
 * 修之前：标题的 keydown 监听不看 isComposing，preventDefault 后把焦点甩给正文，
 * 输入法只好把没上屏的拼音（jie）原样提交进标题 → 标题末尾变成字母。
 *
 *   node web/tests/notes-title-ime-browser.mjs
 */
import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { loadPlaywright } from "../../tools/playwright.mjs";

const bundled = await build({
  entryPoints: [fileURLToPath(new URL("../src/notesheet.ts", import.meta.url))],
  bundle: true,
  format: "iife",
  globalName: "Notes",
  platform: "browser",
  write: false,
  logLevel: "silent",
  loader: { ".css": "empty" },
});
const code = bundled.outputFiles[0]?.text ?? "";

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
const context = await browser.newContext({ locale: "zh-CN" });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (err) => errors.push(String(err)));
page.on("console", (msg) => {
  if (msg.type() === "error") errors.push(msg.text());
});
await page.route("http://notes.test/**", (route) =>
  route.fulfill({ contentType: "text/html", body: "<!doctype html><html><body><div id=app></div></body></html>" }),
);
await page.goto("http://notes.test/");
await page.addScriptTag({ content: code });

await page.evaluate(() => {
  const now = Date.now();
  const note = {
    id: "n1",
    kind: "idea",
    status: "none",
    title: "土豆",
    body: "<p>第一段</p>",
    shots: [],
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    deletedAt: null,
  };
  const notes = [note];
  const sent = [];
  window.__sent = sent;
  window.__host = {
    send: (msg) => sent.push(msg),
    notes: () => notes,
    prefill: () => {},
    newSessionWith: () => {},
    openImage: () => {},
  };
  localStorage.clear();
  const sheet = new globalThis.Notes.NotesSheet(window.__host);
  sheet.mount(document.getElementById("app"));
  sheet.openNote("n1");
});

const pressEnter = async (client) => {
  for (const type of ["rawKeyDown", "keyUp"]) {
    await client.send("Input.dispatchKeyEvent", {
      type,
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
    });
  }
};

const client = await context.newCDPSession(page);
await page.focus(".nc-title");
await page.evaluate(() => {
  const title = document.querySelector(".nc-title");
  title.setSelectionRange(title.value.length, title.value.length);
});

// 1. 拼音组字中：输入框里只是未上屏的中间态，不能 360ms 自动保存成笔记标题
await client.send("Input.imeSetComposition", { text: "jie", selectionStart: 3, selectionEnd: 3 });
await page.waitForTimeout(700);
assert.equal(
  await page.evaluate(() => window.__sent.some((m) => m.type === "notes.save" && /jie/.test(m.title ?? ""))),
  false,
  "组字中的拼音不该被当成标题存盘",
);

// 2. 组字中按 Enter：回车归输入法，焦点必须留在标题上
await pressEnter(client);
await page.waitForTimeout(80);
assert.equal(
  await page.evaluate(() => document.activeElement?.classList.contains("nc-title")),
  true,
  "组字期间按 Enter 焦点不该跳进正文",
);

// 3. 选候选上屏：最终字要进模型并自动保存
await client.send("Input.insertText", { text: "姐" });
await page.waitForTimeout(500);
assert.equal(await page.inputValue(".nc-title"), "土豆姐", "上屏后的字应写回标题输入框");
const saves = await page.evaluate(() => window.__sent.filter((m) => m.type === "notes.save"));
assert.equal(saves.at(-1)?.title, "土豆姐", "上屏后的字要进标题并存盘");

// 4. 取消组字（值没变）的 compositionend 不再触发一次保存
await page.evaluate(() => {
  window.__sent.length = 0;
  const title = document.querySelector(".nc-title");
  title.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  title.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
});
await page.waitForTimeout(700);
assert.equal(
  await page.evaluate(() => window.__sent.filter((m) => m.type === "notes.save").length),
  0,
  "取消组字（值没变）不该再存一次",
);

// 5. 不在组字时按 Enter：仍然下到正文
await pressEnter(client);
await page.waitForTimeout(80);
assert.equal(
  await page.evaluate(() => document.activeElement?.classList.contains("nc-body")),
  true,
  "不在组字时 Enter 仍应把焦点移到正文",
);

assert.deepEqual(errors, [], `页面里有报错：${errors.join(" | ")}`);
await browser.close();
console.log("notes-title-ime browser: ok");
