/**
 * 用例库批量执行记录、组记录与产物弹窗、清理确认（D585）的静态页真 Chromium 探针。
 *
 * 不起桥：用 `_chat-page` 把前端源码打成一张静态页，直接挂中栏批量栏与三个新弹窗/确认框。
 * 断言：
 *   - 中栏批量栏：整组按钮 + 缩小列表时的「仅跑当前列表」、有/无批量记录时的「显示记录」、
 *     「组记录与产物」常驻、当前组运行中可点进度、别组运行中禁用且提示组名；
 *   - 批量完成弹窗底栏有「显示记录」并派回；
 *   - 批量执行重放弹窗：历次切换、点用例切日志、产物预览回调、交给 Agent 修复/组记录与总产物回调；
 *   - 组记录与产物弹窗：整组按依赖排序、「未执行」行、点行展开日志、总产物分组与预览回调、无历次切换；
 *   - 清理确认弹窗：写出统计数字与释放空间，确认/取消分别返回 true/false。
 *
 *   node probes/e2e-records.mjs
 */
import { buildPage, srcOf } from "./_chat-page.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const fails = [];
const check = (name, ok, extra = "") => {
  if (!ok) fails.push(name);
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? ` — ${extra}` : ""}`);
};

const entryTs = `
import ${srcOf("theme-tokens.css")};
import ${srcOf("mac-base.css")};
import ${srcOf("e2e/e2e.css")};
import { paintCaseSlot } from ${srcOf("e2e/cases-column.ts")};
import { E2eBatchDialog } from ${srcOf("e2e/batch-dialog.ts")};
import { E2eBatchRecordDialog } from ${srcOf("e2e/batch-record-dialog.ts")};
import { E2eGroupRecordsDialog } from ${srcOf("e2e/group-records-dialog.ts")};
import { askCleanConfirm } from ${srcOf("e2e/clean.ts")};

document.documentElement.dataset.theme = "mac-light";
window.__hits = [];
const snap = (over = {}) => ({
  group: "G1",
  name: "case-a",
  stage: "run",
  status: "pass",
  startedAt: 1000,
  endedAt: 3500,
  log: "C:/tmp/run.log",
  tail: "tail-log",
  steps: [{ id: "run", status: "done", log: "step-log-ok", startedAt: 1000, endedAt: 3500 }],
  artifacts: [
    { name: "shot.png", rel: "output/shot.png", path: "C:/tmp/output/shot.png", size: 2048, kind: "image" },
  ],
  ...over,
});
const latestRun = {
  at: 1797175416506,
  result: "pass",
  sessionId: "",
  note: "ok",
  snapshot: snap(),
};

const host = document.querySelector(".pane");
host.style.cssText = "width: 520px; padding: 10px";
const slot = document.createElement("div");
slot.id = "slot";
host.append(slot);

const runnable = { group: "G1", name: "case-a", command: "pi-e2e:v1:aaa", suite: "S1" };
const opts = {
  host,
  filter: "",
  group: "G1",
  suite: "S1",
  current: "case-a",
  loaded: true,
  rows: [runnable],
  runningKeys: new Set(),
  activeBatch: null,
  whole: ["case-a", "case-b", "case-c"],
  groupRunnableCount: 3,
  hasBatchRecords: true,
  lastBatch: {
    group: "G1",
    id: "b1",
    startedAt: 1797175416506,
    endedAt: 1797175421506,
    scope: "group",
    suite: "S1",
    status: "done",
    total: 5,
    pass: 4,
    fail: 1,
    blocked: 0,
  },
  onFilter() {},
  onPick() {},
  onRunAllGroup: () => window.__hits.push("run-group"),
  onRunList: (rows) => window.__hits.push("run-list:" + rows.length),
  onOpenBatch: () => window.__hits.push("open-batch"),
  onOpenBatchRecord: () => window.__hits.push("open-record"),
  onOpenGroupRecords: () => window.__hits.push("open-group-records"),
  publishFoot: () => document.createElement("div"),
};
window.__paintSlot = (patch = {}) => paintCaseSlot(slot, { ...opts, ...patch });
window.__paintSlot();

window.__openBatchDone = () => {
  const dlg = new E2eBatchDialog({
    onAbort() {},
    onAgentFix: (g, n) => window.__hits.push("batch-fix:" + g + "/" + n),
    onShowRecord: (g) => window.__hits.push("batch-show:" + g),
  });
  dlg.open({
    id: "b1",
    group: "G1",
    suite: "",
    status: "done",
    startedAt: Date.now() - 1200,
    endedAt: Date.now(),
    items: [
      { name: "case-a", status: "pass" },
      { name: "case-b", status: "fail", error: "boom" },
    ],
  });
};

const record1 = {
  id: "b1",
  group: "G1",
  suite: "S1",
  scope: "group",
  status: "done",
  startedAt: 1797175416506,
  endedAt: 1797175421506,
  items: [
    { name: "case-a", status: "pass", run: snap() },
    { name: "case-b", status: "fail", error: "AssertionError", run: snap({ name: "case-b", steps: [{ id: "run", status: "error", log: "boom-log" }] }) },
  ],
};
const record2 = {
  id: "b2",
  group: "G1",
  suite: "S1",
  scope: "list",
  status: "aborted",
  startedAt: 1797175000000,
  endedAt: 1797175004000,
  items: [
    { name: "case-a", status: "pass", run: snap() },
    { name: "case-b", status: "blocked", error: "已中止执行" },
  ],
};
const longItems = Array.from({ length: 12 }, (_, i) => {
  const name = "case-" + String(i).padStart(2, "0");
  const failed = i === 5 || i === 8;
  return failed
    ? {
        name,
        status: "fail",
        error: "boom-05",
        run: snap({ name, steps: [{ id: "run", status: "error", log: "log-05" }] }),
      }
    : { name, status: "pass", run: snap({ name }) };
});
const recordLong = {
  id: "b3",
  group: "G1",
  suite: "S1",
  scope: "group",
  status: "done",
  startedAt: 1797175500000,
  endedAt: 1797175505000,
  items: longItems,
};
window.__openRecord = (records = [record1, record2]) => {
  const dlg = new E2eBatchRecordDialog({
    onAgentFix: (g, n) => window.__hits.push("rec-fix:" + g + "/" + n),
    onOpenGroupRecords: (g) => window.__hits.push("rec-summary:" + g),
    openPreview: (p) => window.__hits.push("rec-preview:" + p),
  });
  dlg.open("G1", records);
};
window.__openRecordLong = () => window.__openRecord([recordLong]);

window.__openGroupRecords = () => {
  const dlg = new E2eGroupRecordsDialog({ openPreview: (p) => window.__hits.push("grp-preview:" + p) });
  dlg.open("G1", [
    { group: "G1", name: "case-b", suite: "S1", dependsOn: ["case-a"], latest: null },
    { group: "G1", name: "case-a", suite: "S1", latest: latestRun },
  ]);
};

window.__cleanStats = { groups: 2, cases: 5, runs: 12, batches: 3, artifactDirs: 7, artifactBytes: 2048 * 1024 };
window.__clean = async () => {
  window.__cleanResult = await askCleanConfirm(window.__cleanStats);
};
`;

const page0 = await buildPage({ name: "e2e-records", entryTs });
const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 900 }, locale: "zh-CN" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(page0.url);
  await page.waitForFunction(() => typeof window.__openGroupRecords === "function", null, { timeout: 20000 });

  // ── 中栏批量栏 ──
  const slot = page.locator("#slot");
  check("整组按钮带整组数量", (await slot.getByRole("button", { name: "一键全部执行（整组 3）" }).count()) === 1);
  check("列表缩小时出现仅跑当前列表", (await slot.getByRole("button", { name: "仅跑当前列表（1）" }).count()) === 1);
  check("有记录时出现显示记录", (await slot.getByRole("button", { name: "显示记录" }).count()) === 1);
  check("组记录与产物常驻", (await slot.getByRole("button", { name: "组记录与产物" }).count()) === 1);
  check(
    "中栏显示最近一次批量概要",
    ((await slot.locator(".e2e-last-batch").textContent()) ?? "").includes("上次批量：4 通过 · 1 失败"),
    (await slot.locator(".e2e-last-batch").textContent()) ?? "",
  );
  await slot.getByRole("button", { name: "一键全部执行（整组 3）" }).click();
  await slot.getByRole("button", { name: "仅跑当前列表（1）" }).click();
  await slot.getByRole("button", { name: "显示记录" }).click();
  await slot.getByRole("button", { name: "组记录与产物" }).click();
  let hits = await page.evaluate(() => window.__hits);
  check(
    "中栏按钮派回正确回调",
    hits.join(",") === "run-group,run-list:1,open-record,open-group-records",
    hits.join(","),
  );

  await page.evaluate(() => {
    window.__hits = [];
    window.__paintSlot({ hasBatchRecords: false });
  });
  check("无批量记录时隐藏显示记录", (await slot.getByRole("button", { name: "显示记录" }).count()) === 0);
  check("无批量记录时组记录与产物仍在", (await slot.getByRole("button", { name: "组记录与产物" }).count()) === 1);
  await page.evaluate(() => {
    window.__paintSlot({ hasBatchRecords: false, lastBatch: null, whole: [], groupRunnableCount: 0, rows: [] });
  });
  check("空组不显示组记录与产物", (await slot.getByRole("button", { name: "组记录与产物" }).count()) === 0);

  await page.evaluate(() => {
    window.__paintSlot({
      hasBatchRecords: true,
      activeBatch: {
        id: "b",
        group: "G1",
        suite: "S1",
        status: "running",
        startedAt: Date.now(),
        items: [
          { name: "a", status: "pass" },
          { name: "b", status: "running" },
          { name: "c", status: "pending" },
        ],
      },
    });
  });
  check(
    "当前组运行中显示进度按钮",
    (await slot.getByRole("button", { name: "执行中（1/3）· 查看进度" }).count()) === 1,
  );
  check("当前组运行中不显示新的批量按钮", (await slot.getByRole("button", { name: /一键全部执行/ }).count()) === 0);
  await slot.getByRole("button", { name: "执行中（1/3）· 查看进度" }).click();
  hits = await page.evaluate(() => window.__hits);
  check("进度按钮派回打开批量弹窗", hits.includes("open-batch"), hits.join(","));

  await page.evaluate(() => {
    window.__hits = [];
    window.__paintSlot({
      activeBatch: {
        id: "b2",
        group: "G2",
        suite: "",
        status: "running",
        startedAt: Date.now(),
        items: [{ name: "x", status: "running" }],
      },
    });
  });
  const blockedMain = slot.getByRole("button", { name: "一键全部执行（整组 3）" });
  check("别组运行中整组按钮禁用", await blockedMain.isDisabled());
  check("别组运行中提示组名", ((await blockedMain.getAttribute("title")) ?? "").includes("G2"));
  await page.evaluate(() => window.__paintSlot());

  // ── 批量完成弹窗底栏 ──
  await page.evaluate(() => window.__openBatchDone());
  const showBtn = page.locator(".e2e-run-dlg .e2e-rd-foot").getByRole("button", { name: "显示记录" });
  check("批量完成弹窗底栏有显示记录", (await showBtn.count()) === 1);
  await showBtn.click();
  hits = await page.evaluate(() => window.__hits);
  check(
    "完成弹窗显示记录派回组",
    hits.some((h) => h === "batch-show:G1"),
    hits.join(","),
  );
  await page.locator(".e2e-run-dlg .e2e-rd-foot").getByRole("button", { name: "完成" }).click();

  // ── 批量执行重放弹窗 ──
  await page.evaluate(() => {
    window.__hits = [];
    window.__openRecord();
  });
  const recDlg = page.locator(".e2e-record-dlg");
  check("重放弹窗显示组与子组", ((await recDlg.locator(".e2e-rd-title").textContent()) ?? "").includes("G1 / S1"));
  check("重放弹窗有历次批量选择器", (await recDlg.locator(".e2e-rec-select option").count()) === 2);
  check("重放弹窗左栏列出两条用例", (await recDlg.locator(".e2e-rd-left .e2e-rd-step").count()) === 2);
  await recDlg.locator(".e2e-rd-left .e2e-rd-step").nth(1).click();
  check("点用例切到该条日志", ((await recDlg.locator(".e2e-rd-log-pre").textContent()) ?? "").includes("boom-log"));
  check("有产物时画出产物按钮", (await recDlg.locator(".e2e-rec-arts .e2e-rd-art-open").count()) === 1);
  await recDlg.locator(".e2e-rec-arts .e2e-rd-art-open").click();
  await recDlg.getByRole("button", { name: "组记录与总产物" }).click();
  hits = await page.evaluate(() => window.__hits);
  check("产物点击派回预览路径", hits.includes("rec-preview:C:/tmp/output/shot.png"), hits.join(","));
  check("组记录与总产物派回组名", hits.includes("rec-summary:G1"), hits.join(","));
  await recDlg.locator(".e2e-rec-select").selectOption("1");
  check("切历次记录后显示已中止", ((await recDlg.locator(".e2e-rd-pill").textContent()) ?? "") === "已中止");
  check(
    "中止记录保留已跑完条目与受阻条目",
    (await recDlg.locator(".e2e-rd-left .e2e-badge").allTextContents()).join(",") === "通过,受阻",
  );
  check(
    "切历次记录保留同名选中（停在 case-b）",
    ((await recDlg.locator(".e2e-rd-left .e2e-rd-step.selected").textContent()) ?? "").includes("case-b") &&
      ((await recDlg.locator(".e2e-rd-log-pre").textContent()) ?? "").includes("已中止执行"),
  );
  await recDlg.locator(".e2e-rec-select").selectOption("0");
  check(
    "切回历次记录仍停在 case-b 的失败日志",
    ((await recDlg.locator(".e2e-rd-log-pre").textContent()) ?? "").includes("boom-log"),
  );
  await recDlg.getByRole("button", { name: "交给 Agent 修复" }).click();
  hits = await page.evaluate(() => window.__hits);
  check("交给 Agent 修复派回失败用例", hits.includes("rec-fix:G1/case-b"), hits.join(","));
  check("点修复后重放弹窗关闭", (await page.locator(".e2e-record-dlg").count()) === 0);

  // ── 重放弹窗：选择时滚动保持 / 双击不落到别的条 / 失败条选中可辨 ──
  await page.evaluate(() => window.__openRecordLong());
  const longDlg = page.locator(".e2e-record-dlg");
  const longLeft = longDlg.locator(".e2e-rd-left");
  const longStep = (name) => longLeft.locator(".e2e-rd-step", { hasText: name });
  await longStep("case-10").scrollIntoViewIfNeeded();
  const topBeforeClick = await longLeft.evaluate((el) => el.scrollTop);
  await longStep("case-10").click();
  const topAfterClick = await longLeft.evaluate((el) => el.scrollTop);
  check(
    "点用例后左栏滚动位置不跳",
    topBeforeClick > 0 && topAfterClick === topBeforeClick,
    `${topBeforeClick} → ${topAfterClick}`,
  );
  check(
    "滚到底点用例切到该条日志",
    ((await longDlg.locator(".e2e-rd-log-head span").first().textContent()) ?? "").includes("case-10"),
  );

  await longStep("case-05").scrollIntoViewIfNeeded();
  await longStep("case-05").click();
  const vis = await page.evaluate(() => {
    const sel = document.querySelector(".e2e-rd-step.selected");
    const other = [...document.querySelectorAll(".e2e-rd-step.error")].find((n) => !n.classList.contains("selected"));
    const style = (n) =>
      n
        ? `${getComputedStyle(n).backgroundColor}|${getComputedStyle(n).borderColor}|${getComputedStyle(n).boxShadow}`
        : "";
    return { sel: style(sel), other: style(other), selText: sel?.textContent ?? "" };
  });
  check(
    "选中的失败条与未选中的失败条样式不同",
    vis.selText.includes("case-05") && vis.sel !== vis.other,
    JSON.stringify(vis),
  );

  await longStep("case-11").scrollIntoViewIfNeeded();
  const topForDblClick = await longLeft.evaluate((el) => el.scrollTop);
  await longStep("case-11").dblclick();
  const afterDblClick = await page.evaluate(() => ({
    sel: document.querySelector(".e2e-rd-step.selected")?.textContent ?? "",
    head: document.querySelector(".e2e-rd-log-head span")?.textContent ?? "",
    top: document.querySelector(".e2e-rd-left").scrollTop,
  }));
  check(
    "双击用例后仍停在它",
    afterDblClick.sel.includes("case-11") && afterDblClick.head.includes("case-11"),
    JSON.stringify(afterDblClick),
  );
  check("双击后左栏滚动位置仍保持", afterDblClick.top === topForDblClick, `${topForDblClick} → ${afterDblClick.top}`);
  await longDlg.locator(".e2e-rec-close").click();

  // ── 组记录与产物弹窗 ──
  await page.evaluate(() => {
    window.__hits = [];
    window.__openGroupRecords();
  });
  const grpDlg = page.locator(".e2e-group-rec-dlg");
  const rowTexts = await grpDlg.locator(".e2e-rec-row").allTextContents();
  check(
    "汇总按依赖顺序列出整组 case",
    rowTexts.length === 2 && rowTexts[0].includes("case-a") && rowTexts[1].includes("case-b"),
    rowTexts.join(" | "),
  );
  check("没跑过的 case 标未执行", rowTexts[1].includes("未执行"), rowTexts[1] ?? "");
  check("汇总弹窗没有历次批量选择器", (await grpDlg.locator(".e2e-rec-select").count()) === 0);
  await grpDlg.locator(".e2e-rec-row").first().click();
  check(
    "点行展开最近一次日志",
    ((await grpDlg.locator(".e2e-rec-log-row .e2e-rd-log-pre").textContent()) ?? "").includes("step-log-ok"),
  );
  check(
    "总产物按 case 分组并显示数量",
    (await grpDlg.locator(".e2e-rec-art-group").count()) === 1 &&
      ((await grpDlg.locator(".e2e-rec-art-count").textContent()) ?? "").includes("1 个"),
  );
  check(
    "总产物显示全组合计",
    ((await grpDlg.locator(".e2e-rec-total").textContent()) ?? "").includes("1 个文件 · 2.0 KB"),
  );
  await grpDlg.locator(".e2e-rec-art-group .e2e-rd-art-open").click();
  hits = await page.evaluate(() => window.__hits);
  check("汇总产物点击派回预览路径", hits.includes("grp-preview:C:/tmp/output/shot.png"), hits.join(","));
  await grpDlg.locator(".e2e-rd-foot").getByRole("button", { name: "关闭" }).click();

  // ── 清理确认 ──
  await page.evaluate(() => {
    void window.__clean();
  });
  const choose = page.locator(".choose");
  await choose.waitFor({ state: "visible", timeout: 5000 });
  const chooseText = (await choose.locator(".choose-note").textContent()) ?? "";
  check("清理确认写出记录统计", chooseText.includes("2 个组 · 5 条用例 · 12 条回归记录 · 3 条批量记录"), chooseText);
  check("清理确认写出版目录数与释放空间", chooseText.includes("7 个 · 预计释放 2.0 MB"), chooseText);
  await choose.getByRole("button", { name: "确认清理" }).click();
  await page.waitForFunction(() => window.__cleanResult === true, null, { timeout: 5000 });
  check("清理确认返回 true", (await page.evaluate(() => window.__cleanResult)) === true);
  await page.evaluate(() => {
    window.__cleanResult = null;
    void window.__clean();
  });
  await page.locator(".choose").waitFor({ state: "visible", timeout: 5000 });
  await page.locator(".choose").getByRole("button", { name: "取消" }).click();
  await page.waitForFunction(() => window.__cleanResult === false, null, { timeout: 5000 });
  check("清理取消返回 false", (await page.evaluate(() => window.__cleanResult)) === false);

  check("没有 JS 报错", errors.length === 0, errors.join(" | "));
} finally {
  await browser.close();
  page0.cleanup();
}
if (fails.length) {
  console.log(`\n${fails.length} 项不通过`);
  process.exit(1);
}
console.log("\n全部通过");
