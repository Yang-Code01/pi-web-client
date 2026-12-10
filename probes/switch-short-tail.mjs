/**
 * Probe: 切到「正在执行」的会话，第一帧尾部不满一屏时，正文不许先贴在顶上、再整体跳到底部。
 *
 * 用户 2026-12-10「如果是正在执行的会话，还是会抖」。跑着的会话最后几十条多半是工具调用（全折进
 * 「N 个操作」一行，或者只有思考、没有正文的 assistant —— `display: none`），`hydratedReset` 同步画的
 * 那 60 条尾部高度不到一屏：第一帧内容贴在顶上，补页第一块一到，最后几条整体往下跳（真会话
 * fcfd38d6 实测 99–443px，窗口越高越大）。
 *
 * 不起 bridge：真 `ChatView` + `hydratedReset` 打进静态页，造「尾部几乎全是隐藏条目」的会话，
 * 在排在 ChatView 之后的 ResizeObserver 里逐个绘制帧采样（量的是画面，不是 rAF 里的中间态）。守：
 *
 *  1. 第一帧有内容时就贴着底（离底 ≤ 1px）；
 *  2. 从第一帧起，最后一条可见消息的 bottom 不动（≤ 2px）。
 *
 * 跑两档：700px 窗口（尾部只有首尾可见）与 2560×1500 + 尾部 200 条全折叠 ——
 * 后者考的是「首帧补页不按固定块数截断」，按块数截断时往回 96 条仍在隐藏行里，照样跳一屏。
 *
 * Run: node probes/switch-short-tail.mjs
 */
import { srcOf, sampleFrames, withChatPage } from "./_chat-page.mjs";

const entryTs = `import ${srcOf("styles.css")};
import { ChatView } from ${srcOf("chat.ts")};
import { hydratedReset } from ${srcOf("chat-hydrate.ts")};
import type { Item } from ${srcOf("types.ts")};

/** 前 240 条是正常对话；最后 60 条是一轮正在跑的工具链：一个用户输入 + 一串只有思考的 assistant + 一句话。 */
function shortTail(): Item[] {
  const out: Item[] = [];
  for (let i = 0; i < 300; i++) {
    const id = "it-" + i;
    if (i === 240 || (i < 240 && i % 4 === 0)) {
      out.push({ id, kind: "user", text: "第 " + i + " 条：继续。", images: [] } as Item);
    } else if (i < 240 || i === 299) {
      out.push({ id, kind: "assistant", text: "第 " + i + " 条回答。" + "正文会换行，占几行高度。".repeat(4), thinking: "" });
    } else {
      out.push({ id, kind: "assistant", text: "", thinking: "想了一下。" });
    }
  }
  return out;
}

/** 更长的工具链：最后 200 条全是折叠 / 隐藏行，再往前才是正文（高窗口要翻很久才够一屏）。 */
function collapsedTail(): Item[] {
  const out: Item[] = [];
  for (let i = 0; i < 300; i++) {
    const id = "it-" + i;
    if (i === 0 || i % 5 === 0) out.push({ id, kind: "user", text: "第 " + i + " 条：继续。", images: [] } as Item);
    else out.push({ id, kind: "assistant", text: "第 " + i + " 条回答。" + "正文会换行，占几行高度。".repeat(4), thinking: "" });
  }
  for (let i = 300; i < 500; i++) out.push({ id: "it-" + i, kind: "assistant", text: "", thinking: "想了一下。" });
  out.push({ id: "it-500", kind: "assistant", text: "最后一句。", thinking: "" });
  return out;
}

const host = document.querySelector(".pane.chat-scroll") as HTMLElement;
const chat = new ChatView(host);
(window as any).__run = (mode?: string) => {
  const items = mode === "collapsed" ? collapsedTail() : shortTail();
  hydratedReset(chat, items, { hasMore: false, total: items.length });
};
(window as any).__sample = () => {
  const root = document.querySelector(".pane.chat-scroll") as HTMLElement;
  const shown = [...root.querySelectorAll(".msg")].filter((m) => m.getBoundingClientRect().height > 0);
  const last = shown[shown.length - 1] as HTMLElement | undefined;
  return {
    gap: root.scrollHeight - root.clientHeight - root.scrollTop,
    n: shown.length,
    bot: last ? last.getBoundingClientRect().bottom : null,
  };
};
`;

const CASES = [
  {
    label: "700px 窗口，尾部只有首尾可见",
    mode: "short",
    paneStyle: "height: 700px",
    viewport: { width: 1200, height: 900 },
  },
  {
    label: "2560×1500 + 尾部 200 条全折叠",
    mode: "collapsed",
    paneStyle: "height: 1400px",
    viewport: { width: 2560, height: 1500 },
  },
];

let failed = 0;
for (const c of CASES) {
  console.log(`\n# ${c.label}`);
  failed += await withChatPage(
    { name: "switch-short-tail", entryTs, paneStyle: c.paneStyle, viewport: c.viewport },
    async ({ page, check }) => {
      const frames = await sampleFrames(page, 2500, [c.mode]);
      const body = frames.filter((f) => f.n > 0);
      const first = body[0];
      const bots = body.map((f) => f.bot);
      const drift = bots.length ? Math.max(...bots) - Math.min(...bots) : Infinity;
      const end = body.at(-1);

      check(end && end.n > 20, `补页确实补上来了（可见消息 ${first?.n} → ${end?.n}）`);
      check(first && first.gap <= 1, `第一帧就贴着底：离底 ${Math.round(first?.gap ?? -1)}px（<=1）`);
      check(drift <= 2, `最后一条消息从第一帧起不上下跳：bottom 变动 ${Math.round(drift)}px（<=2）`);
    },
  );
}
console.log(failed ? `\n${failed} 项失败` : "\n全部通过");
process.exitCode = failed ? 1 : 0;
