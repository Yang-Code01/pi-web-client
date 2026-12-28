/**
 * #1161 笔记搜索定位与高亮浏览器集成测试：esbuild 打包 NotesSheet + Playwright Chromium（假 host，不连 bridge）。
 *
 *   node --experimental-strip-types web/tests/notes-search-browser.mjs
 */
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

import { loadPlaywright } from "../../tools/playwright.mjs";

const bundled = await build({
  entryPoints: [fileURLToPath(new URL("../src/notesheet.ts", import.meta.url))],
  bundle: true,
  format: "iife",
  globalName: "Notes",
  platform: "browser",
  outfile: "notes-sheet.js",
  write: false,
  logLevel: "silent",
});
const code = bundled.outputFiles.find((f) => f.text.includes("var Notes"))?.text ?? "";
const css = bundled.outputFiles.find((f) => f.path.endsWith(".css"))?.text ?? "";
assert.ok(code, "esbuild 没产出 JS bundle");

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
  route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><html><head><style>:root{--vh1:7.68px;--vw1:12.8px;--ui-scale:1}html,body,#app{height:768px;margin:0}</style><style>${css}</style></head><body><div id=app></div></body></html>`,
  }),
);
await page.goto("http://notes.test/");
await page.addScriptTag({ content: code });

try {
  const result = await page.evaluate(async () => {
    const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
    const now = Date.now();
    let uid = 0;
    const note = (over) => {
      uid += 1;
      return {
        id: `s${uid}`,
        kind: "chore",
        status: "none",
        title: "",
        body: "<p>空白</p>",
        tags: [],
        shots: [],
        createdAt: now,
        updatedAt: now + uid,
        archivedAt: null,
        deletedAt: null,
        ...over,
      };
    };
    const filler = Array.from({ length: 40 }, (_, i) => `<p>第 ${i} 行常规巡检内容，网络链路正常，延迟稳定。</p>`).join(
      "",
    );
    const longBody =
      `<p>sid-aws-root205 weichen.jiang 开头没有关键词只有账号记录</p>${filler}` +
      `<p>老陈说内网 DNS 走 223.5.5.5</p>${filler}<p>陈经理确认验收，DNS 复核完成。</p>`;
    const n1 = note({ id: "s1", title: "note", body: longBody });
    const n2 = note({ id: "s2", title: "只有陈", body: "<p>这里是陈的关键词命中。</p>" });
    const n3 = note({ id: "s3", title: "只有dns", body: "<p>这里只有 dns 配置检查。</p>" });
    const nTitle = note({ id: "s4", title: "陈旧的标题命中", body: "<p>正文里完全没有那个字。</p>" });
    const nTag = note({ id: "s5", title: "标签笔记", tags: ["调研"], body: "<p>正文没有标签词。</p>" });
    const overlap = note({ id: "s6", title: "重叠", body: "<p>陈经理和陈</p>" });
    const notes = [n1, n2, n3, nTitle, nTag, overlap];

    const sent = [];
    const host = {
      send: (msg) => sent.push(msg),
      notes: () => notes,
      prefill: () => {},
      newSessionWith: () => {},
      openImage: () => {},
    };
    const q = (sel) => document.querySelector(sel);
    const qa = (sel) => [...document.querySelectorAll(sel)];
    localStorage.clear();
    const sheet = new globalThis.Notes.NotesSheet(host);
    sheet.mount(document.getElementById("app"));

    const input = q(".notes-head-search");
    const typeSearch = async (value) => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await tick(60);
    };
    const hlInfo = () => {
      const all = CSS.highlights.get("note-search");
      const cur = CSS.highlights.get("note-search-current");
      const texts = (h) => (h ? [...h].map((r) => `${r.startOffset}:${r.endOffset}@${r.toString()}`) : []);
      return { all: texts(all), cur: texts(cur) };
    };

    // 0. IME 组字期间的 input（isComposing=true）不触发搜索与换篇，compositionend 后才搜索
    input.value = "chen";
    input.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
    await tick(30);
    const composingDidNotSearch = document.querySelector(".nc-search-nav").hidden === true;
    input.value = "陈";
    input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    await tick(60);
    const compositionEndSearched = !document.querySelector(".nc-search-nav").hidden;
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await tick(30);

    // 1. 初始无高亮、跳转控件隐藏
    const initial = {
      navHidden: q(".nc-search-nav").hidden,
      hl: hlInfo(),
      htmlBefore: q(".nc-body").innerHTML,
    };

    // 2. 搜索正文深处的词 → 上下文摘要；手动点 s1 行 → 正文全部高亮 + 滚到第一处 + 计数
    await typeSearch("陈");
    q('.nc-row[data-id="s1"]').click();
    await tick(40);
    const row1 = q(`.nc-row[data-id="s1"] .nc-row-excerpt`);
    const firstHl = hlInfo();
    const scroll1 = q(".nc-doc-scroll").scrollTop;
    const bodyHtmlDuring = q(".nc-body").innerHTML;
    const navText1 = q(".nc-search-count").textContent;

    // 3. Enter 下一处、Shift+Enter 上一处、按钮点击
    input.focus();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await tick(40);
    const afterEnter = {
      count: q(".nc-search-count").textContent,
      cur: hlInfo().cur,
      scroll: q(".nc-doc-scroll").scrollTop,
    };
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true }),
    );
    await tick(40);
    const afterShiftEnter = { count: q(".nc-search-count").textContent, cur: hlInfo().cur };

    // 按钮点击不丢搜索框焦点
    const nextBtn = q(".nc-search-step.next");
    nextBtn.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    nextBtn.click();
    await tick(40);
    const afterNextBtn = { count: q(".nc-search-count").textContent, activeIsInput: document.activeElement === input };

    // 4. 同篇内改搜索词不重滚：先手动滚到 500px，再改词（仍命中 s1）
    q(".nc-doc-scroll").scrollTop = 500;
    await typeSearch("陈经"); // s1 含陈经理，仍在 s1；把滚动位置设为 500
    q(".nc-doc-scroll").scrollTop = 500;
    input.value = "陈 验收";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await tick(60);
    const sameNoteScroll = q(".nc-doc-scroll").scrollTop;
    const stillS1 = q(".nc-row.on")?.dataset.id === "s1";

    // 5. 多关键词 OR：两篇各只含一个词的笔记都进列表
    await typeSearch("陈 dns");
    const orRowIds = qa(".nc-row")
      .map((r) => r.dataset.id)
      .sort();
    const orHlCount = hlInfo().all.length;

    // 6. 重叠词长词优先：在 s6「陈经理和陈」里搜「陈经理 陈」，正文应只计 2 处（0-3 与 4-5），不是 3 处
    await typeSearch("陈经理 陈");
    q('.nc-row[data-id="s6"]').click();
    await typeSearch("陈经理 陈");
    q('.nc-row[data-id="s6"]').click();
    await tick(40);
    const overlapForS6 = { all: hlInfo().all, count: q(".nc-search-count").textContent };

    // 6b. 搜索无结果时保留当前打开的笔记不清空；清空搜索后正文仍然可读
    q('.nc-row[data-id="s1"]').click();
    await tick(30);
    await typeSearch("绝对不存在的词xyz123");
    const emptySearchKept = Boolean(q(".nc-body")?.textContent?.includes("sid-aws-root205"));
    await typeSearch("");
    const afterClearBodyKept = Boolean(q(".nc-body")?.textContent?.includes("sid-aws-root205"));

    // 7. 只命中标题/标签时正文无高亮且给出提示
    await typeSearch("陈旧");
    const hintEl = q(".nc-search-hint");
    const titleOnly = {
      hl: hlInfo(),
      hint: hintEl?.textContent ?? "",
      hintHidden: hintEl ? hintEl.hidden : true,
    };

    // 8. #标签搜索不高亮正文
    await typeSearch("#调研");
    const tagHintEl = q(".nc-search-hint");
    const tagSearch = {
      hl: hlInfo(),
      hint: tagHintEl?.textContent ?? "",
      navHidden: q(".nc-search-nav")?.hidden ?? true,
    };

    // 8.5 自动换篇前会 flush 当前脏笔记：先改标题触发 dirty 但不等自动保存，输入新词切到另一篇
    const noteN1 = notes.find((n) => n.id === "s1");
    if (noteN1) noteN1.title = "note";
    const prevTitle = q(".nc-title").value;
    q(".nc-title").value = "未存的新标题";
    q(".nc-title").dispatchEvent(new Event("input", { bubbles: true }));
    await typeSearch("dns"); // 当前 s6 标题「重叠」不含 dns，自动换到 s2/s3
    const flushedSave = sent.filter((m) => m.type === "notes.save").at(-1);
    const flushOk = Boolean(flushedSave && flushedSave.title === "未存的新标题");
    q(".nc-title").value = prevTitle;

    // 9. 清搜索清高亮：直接清空 input 触发 oninput
    await typeSearch("陈");
    const beforeEsc = hlInfo().all.length;
    await typeSearch("");
    const afterEsc = { gq: input.value, hl: hlInfo(), navHidden: q(".nc-search-nav").hidden };

    // 10. 再输入并手动调用面板 Esc（onEscape 在清搜索分支只清高亮、不关面板）
    await typeSearch("陈");
    const escKey = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    document.dispatchEvent(escKey);
    await tick(40);
    const afterDocEsc = { gq: input.value, hl: hlInfo(), backAlive: !!document.querySelector(".notes-back") };

    return {
      composingDidNotSearch,
      compositionEndSearched,
      initial,
      row1Excerpt: row1?.textContent,
      row1Marks: row1 ? [...row1.querySelectorAll("mark.nc-hl")].map((m) => m.textContent) : [],
      firstHl,
      scroll1,
      bodyHtmlDuring,
      bodyTextClean: !bodyHtmlDuring.includes("mark"),
      navText1,
      afterEnter,
      afterShiftEnter,
      afterNextBtn,
      sameNoteScroll,
      stillS1,
      orRowIds,
      orHlCount,
      overlapForS6,
      emptySearchKept,
      afterClearBodyKept,
      titleOnly,
      tagSearch,
      beforeEsc,
      afterEsc,
      afterDocEsc,
      dirtyAfterSearch: sheet.editing?.dirty,
      flushOk,
      savedCount: sent.filter((m) => m.type === "notes.save").length,
    };
  });

  assert.ok(result.composingDidNotSearch, "IME 组字中间态不应触发搜索");
  assert.ok(result.compositionEndSearched, "IME compositionend 上屏后应触发搜索");
  assert.equal(result.initial.navHidden, true, "初始跳转控件应隐藏");
  assert.deepEqual(result.initial.hl, { all: [], cur: [] }, "初始不应有正文高亮");
  assert.ok(result.row1Excerpt.startsWith("…") && result.row1Excerpt.includes("陈"), "列表摘要应截到命中上下文");
  assert.ok(result.row1Marks.includes("陈"), "摘要里命中词应包 mark.nc-hl");
  assert.ok(result.firstHl.all.length >= 2, `正文应高亮全部命中词（至少 2 处）：${JSON.stringify(result.firstHl)}`);
  assert.ok(result.firstHl.cur.length === 1, "当前命中应恰好 1 处");
  assert.ok(result.scroll1 > 0, "打开正文深处命中应自动滚动");
  assert.ok(result.bodyTextClean, "正文 DOM 内不应插入 <mark> 标签");
  assert.ok(result.navText1.endsWith(`/${result.firstHl.all.length}`), `计数应为 1/m：${result.navText1}`);

  assert.notDeepEqual(result.afterEnter.cur, result.firstHl.cur, "Enter 后当前命中应移到下一处");
  assert.equal(result.afterShiftEnter.cur[0], result.firstHl.cur[0], "Shift+Enter 应回到上一处");
  assert.equal(result.afterNextBtn.activeIsInput, true, "点击下一处按钮不应抢走搜索框焦点");
  assert.ok(result.sameNoteScroll > 400, "同一篇笔记里改搜索词不应把滚动位置拽回第一处");
  assert.equal(result.stillS1, true, "当前篇仍在结果里时不应换篇");

  assert.ok(
    result.orRowIds.includes("s2") && result.orRowIds.includes("s3"),
    "多关键词 OR 应同时命中只含陈和只含 dns 的笔记",
  );
  assert.ok(result.orHlCount >= 2, "多关键词应在正文分别高亮");

  assert.equal(result.titleOnly.hl.all.length, 0, "只命中标题时正文不高亮");
  assert.equal(result.titleOnly.hintHidden, false, "只命中标题时提示条应可见");
  assert.equal(result.tagSearch.hl.all.length, 0, "#标签搜索时正文不高亮");
  assert.equal(result.tagSearch.navHidden, false, "#标签搜索时计数条显示 0/0、按钮置灰");

  assert.ok(result.beforeEsc > 0, "Esc 前应有高亮");
  assert.deepEqual(result.afterEsc.hl, { all: [], cur: [] }, "Esc 清空搜索后正文高亮必须清空");
  assert.equal(result.afterEsc.navHidden, true);
  assert.equal(result.overlapForS6.all.length, 2, `重叠词应合并为 2 处：${JSON.stringify(result.overlapForS6)}`);
  assert.ok(result.emptySearchKept, "搜索无结果时应保留当前打开的笔记，不清成空白");
  assert.ok(result.afterClearBodyKept, "清空搜索后正文应仍然可读");
  assert.ok(result.afterDocEsc.backAlive, "搜索框按 Esc 清搜索时不应关掉笔记面板");
  assert.equal(result.afterDocEsc.gq, "", "Esc 后搜索框应清空");
  assert.deepEqual(result.afterDocEsc.hl, { all: [], cur: [] }, "Esc 后高亮应清空");
  assert.equal(result.dirtyAfterSearch, false, "高亮不能触发编辑脏标记");
  assert.equal(result.flushOk, true, "自动换篇前应 flush 保存脏笔记");
  assert.equal(result.savedCount, 1, "除 flush 外高亮本身不能触发自动保存");
  assert.deepEqual(errors, [], `页面不应报错：${errors.join("; ")}`);

  console.log("notes-search-browser: ok — 笔记搜索高亮 / 上下文摘要 / 逐个跳转 / 清理 全部通过");
} finally {
  await browser.close();
}
