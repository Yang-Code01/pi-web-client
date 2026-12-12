/**
 * Probe D556 / D582: 切到长会话，只画尾部；**不自动补页**，所以正文不会上下抖。
 *
 * 背景：本机连接会把整段历史一次性发给前端；以前 `chat-hydrate.ts` 把尾部之外的内容按 24 条一块
 * 在空闲时段自动 `prepend`，每块都 `follow()` 贴底。125% 缩放下 `scrollTop` 取整到设备像素，
 * 最后一张卡片会在 0.3–0.9px 之间反复翻方向；用户看到的就是「切到已接管的长会话后，卡片连续
 * 快速颤约 5 秒」。
 *
 * 现在只同步画尾部（再补到溢出），其余留在 `pending`，等用户点「载入更早」才取。这个探针守：
 *
 *  1. 切过去 3 秒内消息数不增长（没有后台自动补页）；
 *  2. 第一帧起就贴着底，最后一条消息的 bottom 不上下跳（≤ 2px）；
 *  3. 点「载入更早」在本地插入一页，锚点不漂。
 *
 * 不起 bridge：真 `ChatView` + `hydratedReset` 打进静态页，喂 400 条合成消息。
 *
 * Run: node probes/hydrate-scroll.mjs
 */
import { srcOf, withChatPage } from "./_chat-page.mjs";

const entryTs = `import ${srcOf("styles.css")};
import { ChatView } from ${srcOf("chat.ts")};
import { hydratedReset } from ${srcOf("chat-hydrate.ts")};
import type { Item } from ${srcOf("types.ts")};

function makeItems(seed: number, n: number): Item[] {
  const out: Item[] = [];
  for (let i = 0; i < n; i++) {
    const id = seed + "-" + i;
    if (i % 2 === 0) {
      out.push({ id, kind: "user", text: "第 " + i + " 条用户消息：这一段用来把气泡撑到一两行，看滚动。", images: [] });
    } else {
      out.push({
        id,
        kind: "assistant",
        text: "第 " + i + " 条回答。" + "正文会换行，占三行左右的高度，用来模拟真实会话里长短不一的气泡。".repeat(2),
        thinking: "",
      });
    }
  }
  return out;
}

const host = document.querySelector(".pane.chat-scroll") as HTMLElement;
const chat = new ChatView(host);
(window as any).__chat = chat;
(window as any).__run = (seed: number) => {
  hydratedReset(chat, makeItems(seed, 400), { hasMore: true, total: 400 });
};
(window as any).__prepend = (seed: number) => {
  chat.prepend("", makeItems(seed, 24), true, true);
};
(window as any).__sample = () => {
  const root = document.querySelector(".pane.chat-scroll") as HTMLElement;
  const msgs = root.querySelectorAll(".msg");
  const last = msgs[msgs.length - 1] as HTMLElement | undefined;
  const r = last ? last.getBoundingClientRect() : null;
  return {
    st: root.scrollTop,
    max: root.scrollHeight - root.clientHeight,
    n: msgs.length,
    top: r ? r.top : null,
    bot: r ? r.bottom : null,
  };
};
`;

await withChatPage({ name: "hydrate-scroll", entryTs }, async ({ page, check }) => {
  const frames = await page.evaluate(async () => {
    const w = window;
    const out = [];
    let running = true;
    const tick = () => {
      out.push({ t: performance.now(), ...w.__sample() });
      if (running) requestAnimationFrame(tick);
    };
    w.__run(1);
    requestAnimationFrame(tick);
    await new Promise((r) => setTimeout(r, 3000));
    running = false;
    return out;
  });
  check(frames.length > 30, `采到 ${frames.length} 帧（要有足够帧才能量）`);

  const body = frames.slice(2).filter((f) => f.n > 0);
  const first = body[0];
  const lastFrame = body[body.length - 1];
  check(lastFrame.n === first.n, `3 秒内没有自动补页（消息数 ${first.n} → ${lastFrame.n}）`);

  const gaps = body.map((f) => f.max - f.st);
  const worst = Math.max(...gaps);
  const bots = body.map((f) => f.bot).filter((x) => x !== null);
  const botDrift = Math.max(...bots) - Math.min(...bots);
  check(worst <= 1, `第一帧起就贴着底：最远离底 ${worst.toFixed(1)}px（<=1）`);
  check(botDrift <= 2, `最后一条消息不上下跳：bottom 变动 ${botDrift.toFixed(1)}px（<=2）`);

  // 滚到顶即加载一页：本地取，不碰桥；插在顶部，锚点不漂。
  const before = await page.evaluate(() => window.__sample());
  const after = await page.evaluate(async () => {
    const root = document.querySelector(".pane.chat-scroll");
    // 真滚轮一下才算「用户自己往上翻」：ChatView 只在 wheel / 触摸 / 键盘时关跟流。
    root.dispatchEvent(new WheelEvent("wheel", { deltaY: -200, bubbles: true }));
    root.scrollTop = 0;
    root.dispatchEvent(new Event("scroll"));
    await new Promise((r) => setTimeout(r, 300));
    return window.__sample();
  });
  check(after.n > before.n, `滚到顶自动插进一页（${before.n} → ${after.n}）`);
  check(after.st >= 0, "载入后滚动位置有效");

  // 反向：用户自己滚上去了，插块必须钉住他正在看的那一条（不许被贴底逻辑顶走）。
  const pinned = await page.evaluate(async () => {
    const root = document.querySelector(".pane.chat-scroll");
    root.dispatchEvent(new WheelEvent("wheel", { deltaY: -160, bubbles: true }));
    root.scrollTop = Math.round((root.scrollHeight - root.clientHeight) * 0.5);
    await new Promise((r) => setTimeout(r, 120));
    const box = root.getBoundingClientRect();
    let anchor = null;
    for (const node of root.children) {
      if (node.getBoundingClientRect().bottom > box.top + 4) {
        anchor = node;
        break;
      }
    }
    const before = anchor ? anchor.getBoundingClientRect().top : null;
    const stBefore = root.scrollTop;
    window.__prepend(9);
    await new Promise((r) => setTimeout(r, 400));
    const after = anchor ? anchor.getBoundingClientRect().top : null;
    return { before, after, stBefore, stAfter: root.scrollTop, max: root.scrollHeight - root.clientHeight };
  });
  const drift = Math.abs(pinned.after - pinned.before);
  check(drift <= 3, `往上翻时插块钉住锚点：位移 ${drift.toFixed(1)}px（<=3）`);
  check(pinned.stAfter < pinned.max - 1, "往上翻之后没有被「贴底」拽回最下面");
});
