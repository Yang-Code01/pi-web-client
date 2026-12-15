/**
 * Probe: 本机整段下发历史（`hydratedReset` 只先画尾部、其余留在本地 `pending`）时，
 * 点刻度带里还没载入的早期轮次，必须能一路把本地块补进来找到它并跳过去 —— 不能只补一块就判「没翻到」。
 *
 * 背景（2026-12-16）：`jumpToTurnId` 在 `loadOlder()` 返回后看 `loadingOlder` 决定要不要当场判失败。
 * 分页连接（隧道 / 外网）的 `loadOlder` 发请求后 `loadingOlder` 保持 true 到回包，所以没事；
 * 本机连接的 `chat-hydrate.wrapLoadOlder` 是**同步**插一块并在 `prepend` 里把 `loadingOlder` 归零的，
 * 于是第一块刚插完就被判成「没翻到第 N 轮」，后续 `afterOlderPage` 排的续页也全被掐掉。
 *
 * 真 `ChatView` + `hydratedReset` 打进静态页，160 轮（第 2 轮是一张问答卡，对齐截图里的失败那条）：
 *  1. 初始只载入尾部；第 2 轮是 ghost 行；
 *  2. 点它 → 本地续页直到把第 2 轮补进来，跳过去闪一下、`cur` 落在它上面；
 *  3. 全程不出现「没翻到第 N 轮」的失败提示，刻度带不卡 busy。
 *
 * Run: node probes/rail-ghost-local.mjs
 */
import { srcOf, withChatPage } from "./_chat-page.mjs";

const entryTs = `import ${srcOf("styles.css")};
import { ChatView } from ${srcOf("chat.ts")};
import { hydratedReset } from ${srcOf("chat-hydrate.ts")};
import type { Item, SessionHistory } from ${srcOf("types.ts")};

/** 第 1 轮 user；第 2 轮是一张 ask_user_question 卡（刻度带上的「问卷概况：打开原型」）；之后是普通轮次。 */
function makeItems(): Item[] {
  const out: Item[] = [];
  out.push({ id: "u0", kind: "user", text: "第 1 轮：给左侧开新会话。", images: [] });
  out.push({
    id: "ask-1",
    kind: "tool",
    toolCallId: "call-ask",
    name: "ask_user_question",
    args: { questions: [{ header: "打开原型", question: "要打开哪个原型？", options: [] }] },
    result: "User has answered your questions.",
  } as Item);
  for (let i = 1; i < 160; i++) {
    out.push({ id: "u" + i, kind: "user", text: "第 " + (i + 1) + " 轮：继续把解析补齐。", images: [] });
    out.push({ id: "a" + i, kind: "assistant", text: "第 " + (i + 1) + " 轮做完了。", thinking: "" });
  }
  return out;
}

/** 与 bridge history.turnIndex 同形状：user 每条一轮，ask 工具每次一张卡占一轮。 */
function turnIndex(items: Item[]): NonNullable<SessionHistory["turns"]> {
  const turns: NonNullable<SessionHistory["turns"]> = [];
  for (const item of items) {
    if (item.kind === "user") {
      turns.push({ id: item.id, kind: "user", text: item.text, images: item.images.length });
    } else if (item.kind === "tool" && /^(question|questionnaire|ask_user_question)$/.test(item.name)) {
      const qs = ((item.args as any)?.questions ?? []) as any[];
      turns.push({
        id: item.id,
        kind: "ask",
        text: String(qs[0]?.header ?? qs[0]?.question ?? ""),
        images: 0,
        questions: qs.length,
      });
    }
  }
  return turns;
}

const items = makeItems();
const history: SessionHistory = { hasMore: false, total: items.length, turns: turnIndex(items) };
const host = document.querySelector(".pane.chat-scroll") as HTMLElement;
const chat = new ChatView(host);
(window as any).__run = () => hydratedReset(chat, items, history);
(window as any).__sample = () => {
  const root = document.querySelector(".pane.chat-scroll") as HTMLElement;
  const note = document.querySelector(".turn-note") as HTMLElement | null;
  const flash = document.querySelector(".turn-flash") as HTMLElement | null;
  const cur = document.querySelector(".turn-row.cur") as HTMLElement | null;
  const ghost = document.querySelector('.turn-row[data-i="1"]') as HTMLElement | null;
  return {
    messages: root.querySelectorAll(".msg, .ask-card").length,
    users: root.querySelectorAll(".msg.user").length,
    note: note && !note.hidden ? note.textContent.trim() : null,
    flash: flash ? flash.textContent.trim().slice(0, 30) : null,
    cur: cur ? cur.textContent.trim().slice(0, 40) : null,
    busy: Boolean(document.querySelector(".turn-rail.busy")),
    ghost: ghost ? { ghost: ghost.classList.contains("ghost"), text: ghost.textContent.trim().slice(0, 40) } : null,
  };
};
`;

async function until(predicate, ms, interval) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, interval));
  }
}

await withChatPage({ name: "rail-ghost-local", entryTs }, async ({ page, check }) => {
  const init = await page.evaluate(() => {
    window.__run();
    return window.__sample();
  });
  check(init.users < 160, `初始只画了尾部（${init.users} / 160 轮）`);

  // 展开刻度带（hover 带子，等展开落定）：行只在面板展开时渲染。
  await page.locator(".turn-hit").hover();
  await page.waitForFunction(() => document.querySelector(".turn-rail.open.settled") !== null);
  // 总轮次超过 120 会窗口化：把面板滚到最上面，第 2 轮那行才在 DOM 里。
  await page.evaluate(() => {
    document.querySelector(".turn-list").scrollTop = 0;
  });
  await new Promise((r) => setTimeout(r, 250));
  const opened = await page.evaluate(() => window.__sample());
  check(
    opened.ghost !== null && opened.ghost.ghost && opened.ghost.text.includes("问卷概况：打开原型"),
    `第 2 轮是未载入的 ghost 行（got ${JSON.stringify(opened.ghost)}）`,
  );
  await page.locator('.turn-row[data-i="1"]').click();

  // 本机续页是同步 setTimeout(0) 一块一块插的：等跳转落定（flash 亮起）最多几秒。
  let landed = null;
  let seenNote = null;
  await until(
    async () => {
      const s = await page.evaluate(() => window.__sample());
      if (s.note) seenNote = seenNote ?? s.note;
      if (s.note || (s.flash && s.flash.includes("要打开哪个原型"))) {
        landed = s;
        return true;
      }
      return false;
    },
    8000,
    60,
  );
  // 平滑滚动要飞一阵：等当前轮那一行真的落到第 2 轮（最多 6 秒）。
  let after = null;
  await until(
    async () => {
      after = await page.evaluate(() => window.__sample());
      return Boolean(after.cur && after.cur.includes("问卷概况"));
    },
    6000,
    120,
  );
  check(
    landed !== null && landed.flash !== null && landed.flash.includes("要打开哪个原型"),
    "点早期 ghost 后跳到那张问卷卡并闪了一下",
  );
  check(seenNote === null, `没有「没翻到第 N 轮」提示（got ${JSON.stringify(seenNote)}）`);
  check(
    after && after.cur !== null && after.cur.includes("问卷概况"),
    `当前轮落在第 2 轮（got ${JSON.stringify(after.cur)}）`,
  );
  check(after && !after.busy, "刻度带没有卡在 busy");
  check(after && after.users === 160, `本地续页把更早的轮次都补了进来（users ${init.users} → ${after.users}）`);
});
