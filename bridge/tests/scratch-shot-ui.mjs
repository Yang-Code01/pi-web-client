/**
 * 截屏问（#1111）页面 UI 段（L 段）：真 Chromium 打开桥页面，验方案 A 设置小浮层、热键录制器、
 * 试一下链路与失败回显、待发带、忙时排队提示和 `?scratch=1` 深链。
 *
 * 由 `bridge/tests/scratch-shot.mjs` 调用；没有 Playwright 或 `web/dist` 未构建时打印 SKIP 并正常返回。
 */
import fs from "node:fs";
import path from "node:path";
import { REPO } from "../../tools/paths.mjs";
import { loadPlaywright } from "../../tools/playwright.mjs";

async function tryLoadChromium() {
  try {
    const { chromium } = await loadPlaywright();
    return chromium;
  } catch (err) {
    console.log(
      `  --   SKIP L 段：未找到可用的 Playwright / Chromium（${String(err?.message ?? err).split("\n")[0]}）`,
    );
    return null;
  }
}

async function checkPopLayout(page, check) {
  // #app 有 zoom（--ui-scale，默认 1.25），getBoundingClientRect() 是视觉 px；一律用 offsetWidth/offsetHeight
  // 与 Range（文字真实排布，不受 grid stretch 干扰）量布局尺寸，避免把 zoom 当成排版错误。
  const layout = await page.evaluate(() => {
    const textBox = (el) => {
      if (!el) return null;
      const range = document.createRange();
      range.selectNodeContents(el);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0.5 || r.height > 0.5);
      const r = range.getBoundingClientRect();
      return { count: rects.length, width: r.width, height: r.height };
    };
    const pop = document.querySelector(".scratch-shot-pop");
    const head = document.querySelector(".scratch-head");
    const btn = document.querySelector(".scratch-shot-btn");
    const btnLabel = document.querySelector(".scratch-shot-btn .ss-btn-label");
    const label = document.querySelector(".ss-row:not(.ss-row-col) .ss-label");
    const keycaps = [...document.querySelectorAll(".ss-rec-line kbd")];
    const info = [...document.querySelectorAll(".ss-val .ss-hint")].find((n) =>
      (n.textContent ?? "").includes("撞键回退顺序"),
    );
    const prompt = document.querySelector(".ss-prompt-input");
    const promptRow = prompt?.closest(".ss-row");
    const promptLabel = promptRow?.querySelector(".ss-label");
    const count = promptRow?.querySelector(".ss-count");
    const tops = keycaps.map((k) => k.getBoundingClientRect().top);
    const labelRow = promptLabel?.closest(".ss-label-row");
    return {
      btnText: (btn?.textContent ?? "").trim(),
      btnHeight: btn?.offsetHeight ?? 999,
      btnLabel: textBox(btnLabel),
      headOverflow: head ? head.scrollWidth - head.clientWidth : 999,
      popClientWidth: pop?.clientWidth ?? 0,
      labelText: (label?.textContent ?? "").trim(),
      labelTextBox: textBox(label),
      labelClipped: label ? label.scrollWidth > label.clientWidth + 1 : true,
      keycapsTopSpread: tops.length ? Math.max(...tops) - Math.min(...tops) : 999,
      infoWidth: info?.offsetWidth ?? 0,
      promptWidth: prompt?.offsetWidth ?? 0,
      promptLabelBox: textBox(promptLabel),
      countBox: textBox(count),
      countTop: count ? count.getBoundingClientRect().top : 0,
      labelRowTop: labelRow ? labelRow.getBoundingClientRect().top : 0,
      rowHeight: labelRow?.offsetHeight ?? 999,
    };
  });
  check(layout.btnText === "截屏自动提问", `顶栏按钮文案是「截屏自动提问」（实际 ${layout.btnText}）`);
  check(
    layout.btnLabel !== null && layout.btnLabel.count === 1 && layout.btnHeight <= 32,
    `顶栏「截屏自动提问」按钮单行不折行（按钮高 ${layout.btnHeight}，文本 ${JSON.stringify(layout.btnLabel)}）`,
  );
  check(layout.headOverflow <= 2, `随手问顶栏不被按钮挤出横向滚动（超出 ${layout.headOverflow}px）`);
  check(
    layout.labelText === "热键" &&
      layout.labelTextBox !== null &&
      layout.labelTextBox.count === 1 &&
      layout.labelTextBox.height <= 22 &&
      layout.labelTextBox.width >= 16 &&
      !layout.labelClipped,
    `热键行标签完整单行显示不截断（文本 ${JSON.stringify(layout.labelTextBox)} clipped=${layout.labelClipped}）`,
  );
  check(layout.keycapsTopSpread < 4, "热键键帽 Ctrl + Shift + U 在同一行不拆行");
  check(layout.infoWidth >= 180, `撞键回退说明有足够宽度（${Math.round(layout.infoWidth)}px）`);
  check(
    layout.promptLabelBox !== null &&
      layout.promptLabelBox.count === 1 &&
      layout.countBox !== null &&
      layout.countBox.count === 1 &&
      layout.countBox.height <= 18 &&
      layout.rowHeight <= 24,
    `提示词标题与字数统计单行横排、不竖排（label=${JSON.stringify(layout.promptLabelBox)} count=${JSON.stringify(layout.countBox)} rowH=${layout.rowHeight}）`,
  );
  check(
    layout.promptWidth >= layout.popClientWidth - 40,
    `提示词输入框占满浮层正文宽度（输入框 ${layout.promptWidth} / 浮层内宽 ${layout.popClientWidth}）`,
  );
}

export async function runScratchShotUi(c) {
  const { check, sleep, until, expectUntil } = c;
  if (!fs.existsSync(path.join(REPO, "web", "dist", "index.html"))) {
    console.log("  --   SKIP L 段：web/dist 尚未构建（先 npm run build:web 可启用 UI 段）");
    return;
  }
  const chromium = await tryLoadChromium();
  if (!chromium) return;

  await c.resetConfig();
  const pageErrors = [];
  const pillText = async (page) => (await page.locator(".ss-pill-text").textContent()) ?? "";

  const browser = await chromium.launch();
  try {
    const bctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "zh-CN" });
    const [ckName, ckValue] = c.cookie().split("=");
    await bctx.addCookies([{ name: ckName ?? "", value: ckValue ?? "", domain: "127.0.0.1", path: "/" }]);
    const page = await bctx.newPage();
    page.on("pageerror", (e) => pageErrors.push(String(e)));
    await page.goto(c.BASE, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".topbar", { timeout: 20000 });
    await page.locator('[data-act="scratch"]').click();
    await page.waitForSelector(".scratch-sheet", { state: "visible", timeout: 20000 });

    const shotBtn = page.locator(".scratch-shot-btn");
    check(await shotBtn.isVisible(), "随手问顶栏出现「截屏自动提问」小按钮");
    await shotBtn.click();
    await page.waitForSelector(".scratch-shot-pop", { state: "visible", timeout: 10000 });
    await expectUntil(async () => (await pillText(page)) === "已关闭", 10000, "默认关闭状态行", "小浮层默认显示已关闭");
    await checkPopLayout(page, check);
    const switchOn = () => page.locator(".ss-switch-row .ss-switch").evaluate((node) => node.classList.contains("on"));
    check(!(await switchOn()), "开关默认关闭");
    check(await page.locator(".ss-prompt-input").isDisabled(), "关闭时提示词输入禁用");
    check(await page.locator(".ss-try").isDisabled(), "关闭时试一下禁用");

    const startsUi = c.helperStarts().length;
    await page.locator(".ss-switch-row .ss-switch").click();
    await expectUntil(
      async () => (await pillText(page)) === "运行中",
      10000,
      "开启后的运行中状态",
      "页面开开关后进入运行中",
    );
    check(c.helperStarts().length > startsUi, "页面开开关后桥拉起助手");
    check(await page.locator(".ss-prompt-input").isEnabled(), "开启后提示词可编辑");

    // 录制器：缺修饰键、多主键都拒且不提交；标点热键可录
    await page.locator(".ss-rec-btn").click();
    await page.keyboard.press("a");
    await expectUntil(
      async () => ((await page.locator(".ss-val .ss-hint.danger").textContent()) ?? "").includes("至少一个修饰键"),
      5000,
      "无修饰键被拒",
      "录制器拒绝缺修饰键",
    );

    // 录制器在「松开唯一主键」时就会提交合法组合，所以多主键必须两键同时按住（按 Ctrl+U 不松再按 I）
    const startsBeforeMulti = c.helperStarts().length;
    await page.keyboard.down("Control");
    await page.keyboard.down("u");
    await page.keyboard.press("i");
    await sleep(150);
    await page.keyboard.up("u");
    await page.keyboard.up("Control");
    const multiErr =
      (await page
        .locator(".ss-val .ss-hint.danger:visible")
        .textContent()
        .catch(() => "")) ?? "";
    check(multiErr.includes("只能有一个主键"), `录制器拒绝多主键（${multiErr}）`);
    check(c.helperStarts().length === startsBeforeMulti, "多主键被拒时不重启助手、不提交配置");

    await page.keyboard.press("Control+Comma");
    await expectUntil(
      async () => (await c.fetchSnapshot()).config?.hotkey === "Ctrl+,",
      10000,
      "标点热键录制保存",
      "录制器录下标点热键 Ctrl+, 并保存到桥",
    );
    check(
      (await page.locator(".st-back:visible").count()) === 0,
      "录制 Ctrl+, 不会误触主界面「打开设置」快捷键（stopImmediatePropagation）",
    );

    const startsBeforeRec = c.helperStarts().length;
    await page.locator(".ss-rec-btn").click();
    await page.keyboard.press("Control+Shift+S");
    await expectUntil(
      () => c.helperStarts().length > startsBeforeRec && c.helperStarts().at(-1)?.hotkey === "Ctrl+Shift+S",
      10000,
      "录新热键后助手重启",
      "录 Ctrl+Shift+S 后助手以新热键重启",
    );
    await expectUntil(
      async () => (await pillText(page)) === "运行中",
      10000,
      "新热键生效状态",
      "新热键生效状态为运行中",
    );
    check((await page.locator(".scratch-shot-pop").innerText()).includes("Ctrl"), "界面显示新的热键键帽");

    // 撞键回退文案
    c.writeControl({ occupied: "Ctrl+Shift+S" });
    await page.locator(".ss-switch-row .ss-switch").click();
    await until(async () => (await pillText(page)) === "已关闭", 10000, "关闭状态");
    await page.locator(".ss-switch-row .ss-switch").click();
    await until(async () => (await pillText(page)) === "运行中 · 已回退", 10000, "撞键回退状态");
    check((await page.locator(".ss-notice").innerText()).includes("Ctrl+Alt+U"), "撞键回退提示写明实际生效键");
    c.clearControl();
    await c.restartResident();

    const promptInput = page.locator(".ss-prompt-input");
    await promptInput.fill("UI 改的提示词");
    await expectUntil(
      () => c.waitSnapshot((s) => s.config?.prompt === "UI 改的提示词", "页面改提示词保存到桥", 10000),
      10000,
      "提示词保存",
      "提示词改动保存到桥",
    );

    // 试一下：管道不可用走一次性，截图进 pi
    const tryStarts = c.helperStarts().length;
    const piBeforeUiTry = c.piLines().length;
    await page.locator(".ss-try").click();
    await expectUntil(
      () =>
        c
          .helperStarts()
          .slice(tryStarts)
          .some((s) => s.mode === "capture-now"),
      10000,
      "试一下触发一次性助手",
      "页面试一下触发一次性助手",
    );
    await expectUntil(
      () => c.piHasPrompt(piBeforeUiTry, "UI 改的提示词", "image/png"),
      20000,
      "试一下从页面走完整条链路",
      "试一下按钮走真实截图链路",
    );

    // 截屏失败事件在页面提示条显示，再次试一下成功即消
    c.writeControl({ captureFailMessage: "上传被拒绝（HTTP 403）：模拟拒绝" });
    await page.locator(".ss-try").click();
    await expectUntil(
      async () =>
        (
          (await page
            .locator(".ss-notice.danger")
            .innerText()
            .catch(() => "")) || ""
        ).includes("HTTP 403"),
      15000,
      "页面显示截屏失败原因",
      "页面提示条显示截屏/上传失败原因（HTTP 403）",
    );
    c.clearControl();
    const piBeforeUiTry2 = c.piLines().length;
    await page.locator(".ss-try").click();
    await expectUntil(
      () => c.piHasPrompt(piBeforeUiTry2, "UI 改的提示词", "image/png"),
      20000,
      "失败后再试一次成功",
      "失败后再次点试一下能成功发出",
    );

    // 常驻启动失败与页面试一下重试
    fs.writeFileSync(c.FAIL_FILE, "fail");
    await page.locator(".ss-switch-row .ss-switch").click();
    await until(async () => (await pillText(page)) === "已关闭", 10000, "失败前关闭");
    await page.locator(".ss-switch-row .ss-switch").click();
    await until(async () => (await pillText(page)) === "启动失败", 10000, "助手失败状态行");
    check((await page.locator(".ss-notice.danger").innerText()).includes("启动失败"), "助手失败原因显示在提示条");
    fs.rmSync(c.FAIL_FILE, { force: true });
    const retryUiStarts = c.helperStarts().length;
    const piBeforeUiRetry = c.piLines().length;
    await page.locator(".ss-try").click();
    await expectUntil(
      () =>
        c
          .helperStarts()
          .slice(retryUiStarts)
          .some((s) => s.mode === "capture-now"),
      20000,
      "页面试一下重试",
      "失败后页面试一下会重试",
    );
    await expectUntil(
      () => c.piHasPrompt(piBeforeUiRetry, "UI 改的提示词", "image/png"),
      20000,
      "重试后页面收到截图问",
      "重试后页面收到截图问",
    );
    await expectUntil(async () => (await pillText(page)) === "运行中", 10000, "重试恢复运行中", "重试后恢复运行中");

    // 待发带
    const uiScratchMark = c.seenLength();
    c.send({ type: "scratch.open" });
    const uiScratch = await c.waitNew((m) => m.type === "scratch", uiScratchMark, "UI 测试的随手问快照", 20000);
    const sidUi = uiScratch.sessionId;
    await c.waitScratchIdle(sidUi, "页面回合空闲");
    await page.locator(".scratch-pause").click();
    await until(async () => (await page.locator(".scratch-state").textContent()) === "已暂停", 10000, "页面暂停随手问");
    const piBeforeUiPaused = c.piLines().length;
    const pausedCap = await c.postCapture(c.helperToken());
    check(pausedCap.status === 200, "暂停时从页面截屏被接受");
    await page.waitForSelector(".scratch-shot-pending", { state: "visible", timeout: 10000 });
    const pendingText = (await page.locator(".scratch-shot-pending").innerText()).replace(/\s+/g, " ");
    check(pendingText.includes("1 张截图待发"), `待发带说明待发数量（${pendingText}）`);
    check((await page.locator(".ss-pending-thumb").count()) === 1, "待发带显示缩略图");
    await page.locator(".scratch-pause").click();
    await page.waitForSelector(".scratch-shot-pending", { state: "hidden", timeout: 15000 });
    await expectUntil(
      () => c.piHasPrompt(piBeforeUiPaused, "UI 改的提示词", "image/png"),
      20000,
      "点开始后待发截图发出",
      "页面点开始后待发截图自动发出且待发带隐藏",
    );

    // 忙时排队提示
    await c.waitScratchIdle(sidUi, "UI 排队测试前空闲");
    const uiStayMark = c.piLines().length;
    c.send({ type: "prompt", sessionId: sidUi, text: "STAY UI 忙时" });
    await until(
      () =>
        c
          .piLines()
          .slice(uiStayMark)
          .some((l) => l.t === "run-start" && String(l.text).startsWith("STAY")),
      20000,
      "UI 测试的 STAY 轮开始",
    );
    const queuedCap = await c.postCapture(c.helperToken());
    check(queuedCap.status === 200, "忙时从页面截屏被接受");
    await page.waitForSelector(".scratch-shot-queued", { state: "visible", timeout: 10000 });
    const queuedText = ((await page.locator(".scratch-shot-queued").innerText()) ?? "").replace(/\s+/g, " ");
    check(queuedText.includes("已排队"), `排队提示写明已排队（${queuedText}）`);
    await expectUntil(
      () => c.piHasPrompt(uiStayMark, "UI 改的提示词", "image/png"),
      30000,
      "排队截图在 STAY 轮结束后发出",
      "忙时页面显示排队提示，轮完自动发出",
    );
    await c.waitScratchIdle(sidUi, "UI 排队回合收尾");

    await page.goto(`${c.BASE}/?scratch=1`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".scratch-sheet", { state: "visible", timeout: 20000 });
    check(!page.url().includes("scratch="), "?scratch=1 应用后被从地址栏抹掉");
    check(await page.locator(".scratch-sheet").isVisible(), "深链 ?scratch=1 直接打开随手问抽屉");
    // #1123 功能1：「截图后选择提示词」开关与可选提示词列表管理
    await page.locator(".scratch-shot-btn").click();
    await page.waitForSelector(".scratch-shot-pop", { state: "visible", timeout: 10000 });
    const pickSw = page.locator(".ss-pick-switch-row .ss-switch");
    check(!(await pickSw.evaluate((n) => n.classList.contains("on"))), "「截图后选择提示词」默认关闭");
    await pickSw.click();
    await expectUntil(
      () => c.waitSnapshot((sn) => sn.config?.pickPrompt === true, "pickPrompt 开启落桥", 10000),
      10000,
      "pickPrompt 开启",
      "设置里打开「截图后选择提示词」保存到桥",
    );
    await expectUntil(
      () =>
        page
          .locator(".ss-pick-item")
          .first()
          .isVisible()
          .catch(() => false),
      5000,
      "可选提示词列表展示",
      "开启后展示默认附加提示词列表",
    );
    const defCount = await page.locator(".ss-pick-item").count();
    await page.locator(".ss-pick-input").fill("UI 自定义的截图提示词");
    await page.locator(".ss-pick-add .btn").click();
    await expectUntil(
      () =>
        c.waitSnapshot(
          (sn) => (sn.config?.prompts || []).includes("UI 自定义的截图提示词"),
          "附加提示词追加保存",
          10000,
        ),
      10000,
      "追加截图提示词",
      "设置里追加一条提示词保存到桥",
    );
    await expectUntil(
      async () => (await page.locator(".ss-pick-item").count()) === defCount + 1,
      5000,
      "附加列表条数 +1",
      "设置列表显示新增的一条",
    );
    await page.locator(".ss-pick-item").last().locator(".ss-pick-del").click();
    await expectUntil(
      () =>
        c.waitSnapshot(
          (sn) => !(sn.config?.prompts || []).includes("UI 自定义的截图提示词"),
          "附加提示词删除保存",
          10000,
        ),
      10000,
      "删除附加提示词",
      "点 × 可删除刚追加的提示词",
    );

    // 评审回归：开关开启状态下追加一条提示词时，列表与输入框不能因本地 paint 丢 enabled 而闪没
    const itemCountBeforeAdd = await page.locator(".ss-pick-item").count();
    await page.locator(".ss-pick-input").fill("临时追加保持列表可见");
    await page.locator(".ss-pick-add .btn").click();
    check(await page.locator(".ss-pick-list").isVisible(), "追加提示词后可选列表保持可见（未被本地 paint 隐藏）");
    await expectUntil(
      async () => (await page.locator(".ss-pick-item").count()) === itemCountBeforeAdd + 1,
      10000,
      "列表项条数 +1",
      "列表最终显示新增的提示词条数",
    );
    await expectUntil(
      () => c.waitSnapshot((sn) => (sn.config?.prompts || []).includes("临时追加保持列表可见"), "临时追加落桥", 10000),
      10000,
      "临时追加保存",
      "临时追加的提示词保存到桥",
    );
    // 输入法组字期间回车：不应提交追加
    const countBeforeIme = await page.locator(".ss-pick-item").count();
    await page.locator(".ss-pick-input").fill("组字拼音");
    await page
      .locator(".ss-pick-input")
      .dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true, bubbles: true, cancelable: true });
    await sleep(150);
    check((await page.locator(".ss-pick-item").count()) === countBeforeIme, "中文输入法组字回车不触发追加");

    await page.locator(".scratch-shot-pop .ss-x").click();

    // #1123 功能2：输入框旁「提示词」按钮打开命令面板，选中填入输入框不自动发送
    const piBeforeTpl = c.piLines().length;
    await page.locator(".sc-prompts-btn").click();
    await page.waitForSelector(".scp-panel", { state: "visible", timeout: 10000 });
    await expectUntil(
      async () => (await page.locator(".scp-row").count()) >= 10,
      10000,
      "模板默认 10 条",
      "提示词面板默认列出 10 条内置模板",
    );
    const searchBox = page.locator(".scp-input");
    await searchBox.fill("详细讲讲");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".scp-panel", { state: "detached", timeout: 5000 });
    const filledVal = await page
      .locator(".sc-input")
      .inputValue()
      .catch(() => "");
    check(filledVal.includes("请详细讲讲"), "选中「详细讲讲」后正文填入输入框（不自动发送）", filledVal.slice(0, 40));
    check(c.piLines().length === piBeforeTpl, "点选模板后没有自动发出 prompt 到 pi");

    // 自定义新建：输入未命中词按 Enter → 存进桥并填入输入框
    await page.locator(".sc-prompts-btn").click();
    await page.waitForSelector(".scp-input", { state: "visible", timeout: 10000 });
    await page.locator(".scp-input").fill("UI 新建模板：请用比喻解释");
    await page.keyboard.press("Enter");
    await expectUntil(
      async () => {
        const val = await page.locator(".sc-input").inputValue();
        return val.includes("UI 新建模板：请用比喻解释");
      },
      5000,
      "输入框包含新建模板正文",
      "新建模板正文出现在输入框",
    );
    // 评审回归：每次重新打开模板弹窗都重新向桥拉最新列表
    await page.locator(".sc-prompts-btn").click();
    await page.waitForSelector(".scp-panel", { state: "visible", timeout: 5000 });
    await page.keyboard.press("Escape");
    await page.waitForSelector(".scp-panel", { state: "detached", timeout: 5000 });
    await page.locator(".sc-prompts-btn").click();
    await page.waitForSelector(".scp-panel", { state: "visible", timeout: 5000 });
    await expectUntil(
      async () => (await page.locator(".scp-row").count()) >= 10,
      5000,
      "二次打开仍有完整模板列表",
      "模板弹窗每次打开都重新拉取列表",
    );
    await page.locator(".scp-input").fill("组字测试模板");
    await page
      .locator(".scp-input")
      .dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true, bubbles: true, cancelable: true });
    await sleep(150);
    check(await page.locator(".scp-panel").isVisible(), "输入法组字回车不会新建模板并关窗");
    await page.keyboard.press("Escape");

    check(pageErrors.length === 0, "页面无未捕获异常", pageErrors.slice(0, 2).join(" | "));
  } catch (err) {
    check(
      false,
      "L 段 UI 流程执行完成",
      String(err?.message ?? err)
        .replace(/\s+/g, " ")
        .slice(0, 900),
    );
  } finally {
    await browser.close().catch(() => {});
  }
}
