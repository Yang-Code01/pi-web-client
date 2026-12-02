/**
 * 代码块 / 表格右上角那颗复制角标（决策见 `.scratch/rich-copy-spec.md`）。
 *
 * 为什么挂在 `md.ts` 里而不是每个面板各接一次：`renderMarkdown()` 被聊天、随手问、内网通、PR 详情、
 * md 预览十几个地方共用，围栏与表格只有一处渲染 —— 在那里造角标，一处生效到处都有，也不会有
 * 「内网通里忘了接」这种漏网。
 *
 * 两种命中：左键 = 富文本（`richcopy.writeRich`，两份载荷），右键 / ⌥ 左键 = markdown 围栏（贴回聊天
 * 还能重新上色）。复制从**源码**取，不从选区取 —— 所以软折行、行号、角标本身都进不去。
 */
import { tr } from "./i18n/index.ts";
import { codeClip, fenceClip, tableClip, writeRich, type RichClip } from "./richcopy.ts";

type ChipKind = "code" | "table";

/** 每颗角标自己的恢复定时器（连点时别让前一个 timeout 把新的 ✓ 提前抹掉）。 */
const timers = new WeakMap<HTMLButtonElement, number>();

const LABEL: Record<ChipKind, string> = { code: "复制代码", table: "复制表格" };

/** 角标归属的那块：代码块是 `.md-code > pre`，表格是 `.md-table`。 */
function ownerOf(btn: HTMLButtonElement, kind: ChipKind): HTMLElement | null {
  return kind === "code" ? (btn.closest(".md-code")?.querySelector("pre") ?? null) : (btn.closest(".md-table") ?? null);
}

function clipOf(btn: HTMLButtonElement, kind: ChipKind): RichClip | null {
  const owner = ownerOf(btn, kind);
  if (!owner) return null;
  return kind === "code" ? codeClip(owner) : tableClip(owner);
}

/** 复制结果就地反馈：成功变 ✓，两条路都不通才变 ✕ 并把原因写进 tooltip。 */
function flash(btn: HTMLButtonElement, ok: boolean): void {
  window.clearTimeout(timers.get(btn));
  btn.dataset.state = ok ? "ok" : "fail";
  btn.textContent = ok ? "✓" : "✕";
  btn.title = ok ? tr("已复制") : tr("复制失败：这个地址拿不到剪贴板");
  const restore = window.setTimeout(
    () => {
      btn.dataset.state = "";
      btn.textContent = "⧉";
      btn.title = btn.dataset.label ?? btn.title;
    },
    ok ? 900 : 1600,
  );
  timers.set(btn, restore);
}

async function run(btn: HTMLButtonElement, get: () => RichClip | null): Promise<void> {
  const clip = get();
  if (!clip) return;
  btn.dataset.state = "busy";
  flash(btn, await writeRich(clip));
}

/** 造一颗角标。`md.ts` 只负责把它 append 进 `.md-code` / `.md-table`。 */
export function copyChip(kind: ChipKind): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "md-copy";
  btn.dataset.copy = kind;
  btn.dataset.label = tr(LABEL[kind]);
  btn.textContent = "⧉";
  btn.title = btn.dataset.label;
  btn.setAttribute("aria-label", btn.dataset.label);
  btn.onclick = (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    // ⌥ 左键在触控板上比右键顺手，也顺手给代码块留一条「要 Markdown 不要富文本」的路。
    if (kind === "code" && ev.altKey) {
      const pre = ownerOf(btn, "code");
      void run(btn, () => (pre ? fenceClip(pre) : null));
      return;
    }
    void run(btn, () => clipOf(btn, kind));
  };
  if (kind === "code") {
    btn.oncontextmenu = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const pre = ownerOf(btn, "code");
      // 围栏版：贴回聊天能重新上色，所以 text/plain 就是带 ``` 的那一段。
      void run(btn, () => (pre ? fenceClip(pre) : null));
    };
  }
  return btn;
}
