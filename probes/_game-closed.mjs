import fs from "node:fs";

/**
 * 游戏入口已关闭的公共断言（`web/src/peer/game-entry.ts` 的 `GAME_ENTRY_OPEN = false`）。
 *
 * 五个游戏探针开头都调它，返回 `true` 表示入口确实关着（调用方断言完直接跳过玩法段）；
 * 返回 `false` 表示入口开着（开关被改回 `true`），探针照原来的玩法路径继续跑。
 */
function entryOpenFromSource() {
  try {
    const src = fs.readFileSync(new URL("../web/src/peer/game-entry.ts", import.meta.url), "utf8");
    const m = src.match(/export const GAME_ENTRY_OPEN\s*=\s*(true|false)/);
    return m ? m[1] === "true" : null;
  } catch {
    return null;
  }
}

export async function gameEntryClosed(page, base, check, opts = {}) {
  // 开关改回 true：入口开着。未解锁时导航还没有「游戏」按钮，不能只看按钮数（billiards3d 的 A 上下文就是真解锁流程）
  if (entryOpenFromSource() === true) return false;
  if ((await page.locator('#rail button[aria-label="游戏"]').count()) > 0) return false;

  const labels = await page.$$eval("#rail button", (els) => els.map((e) => e.getAttribute("aria-label")));
  check(
    "入口已关：导航只有 4 个基础页（没有「游戏」，旧的解锁标记也不生效）",
    labels.length === 4 && !labels.includes("游戏"),
    labels.join(" / "),
  );

  // 「我 → 更新公告」连点 5 次：不弹口令框、不写解锁标记、不跳游戏页
  await page.locator('#rail button[aria-label="我"]').click();
  await page.waitForSelector(".me-tab", { timeout: 10000 }).catch(() => {});
  await page.evaluate(() => {
    try {
      localStorage.removeItem("peer.gameUnlocked");
    } catch {
      /* 隐身模式 */
    }
  });
  const updatesTab = page.locator(".me-tab", { hasText: "更新公告" }).first();
  const hasTab = (await updatesTab.count()) > 0;
  if (hasTab) for (let i = 0; i < 5; i++) await updatesTab.click();
  await page.waitForTimeout(400);
  const after = await page.evaluate(() => {
    let flag = null;
    try {
      flag = localStorage.getItem("peer.gameUnlocked");
    } catch {
      /* 隐身模式 */
    }
    return {
      modal: document.querySelectorAll(".modal").length,
      flag,
      page: document.querySelector("#app")?.dataset.page ?? "",
    };
  });
  check(
    "入口已关：连点「更新公告」5 次不弹口令框、不写解锁标记、不跳游戏页",
    hasTab && after.modal === 0 && after.flag === null && after.page !== "game",
    JSON.stringify({ hasTab, ...after }),
  );

  // 聊天邀请卡：卡片还在，按钮置灰不可点
  const cardSel = opts.card;
  if (cardSel && opts.threadName) {
    await page.locator('#rail button[aria-label="消息"]').click();
    await page.waitForSelector("#list .row", { timeout: 10000 }).catch(() => {});
    const row = page.locator("#list .row", { hasText: opts.threadName }).first();
    if (await row.count()) await row.click();
    await page.waitForSelector(cardSel, { timeout: 10000 }).catch(() => {});
    const card = await page.evaluate((sel) => {
      const cards = [...document.querySelectorAll(sel)];
      const last = cards[cards.length - 1];
      const btn = last?.querySelector("button");
      return { cards: cards.length, disabled: btn?.disabled === true, text: btn?.textContent ?? "" };
    }, cardSel);
    check(
      "入口已关：聊天里的邀请卡还在，但「加入牌桌」按钮置灰不可点",
      card.cards > 0 && card.disabled,
      JSON.stringify(card),
    );
  }

  // 铁幕黄昏静态页不再提供（直接 Node fetch，不污染探针的页面坏请求监听）
  let status = -1;
  try {
    status = (await fetch(`${base}/fps/iron-dusk.html`)).status;
  } catch {
    /* 请求失败保持 -1 */
  }
  check("入口已关：/fps/iron-dusk.html 回 404", status === 404, `HTTP ${status}`);
  return true;
}
