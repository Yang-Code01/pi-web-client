/**
 * 代码块 / 表格右上角那颗复制角标（决策见 `docs/DECISIONS.md` 的 D499）。
 *
 * 为什么挂在 `md.ts` 里而不是每个面板各接一次：`renderMarkdown()` 被聊天、随手问、内网通、PR 详情、
 * md 预览十几个地方共用，围栏与表格只有一处渲染 —— 在那里造角标，一处生效到处都有，也不会有
 * 「内网通里忘了接」这种漏网。
 *
 * 两种命中：左键 = 富文本（`richcopy.writeRich`，两份载荷），右键 / ⌥ 左键 = markdown 围栏（贴回聊天
 * 还能重新上色）。复制从**源码**取，不从选区取 —— 所以软折行、行号、角标本身都进不去。
 */
import { copyAndFlash } from "./copy-flash.ts";
import { tr } from "./i18n/index.ts";
import { codeClip, fenceClip, tableClip, writeRich, type RichClip } from "./richcopy.ts";

type ChipKind = "code" | "table";

const LABEL: Record<ChipKind, string> = { code: "复制代码", table: "复制表格" };

/** 角标归属的那块：代码块是 `.md-code > pre`，表格是 `.md-table-wrap` 里那个可横滚的 `.md-table`。 */
function ownerOf(btn: HTMLButtonElement, kind: ChipKind): HTMLElement | null {
  if (kind === "code") return btn.closest<HTMLElement>(".md-code")?.querySelector<HTMLElement>("pre") ?? null;
  const wrap = btn.closest<HTMLElement>(".md-table-wrap");
  return wrap?.querySelector<HTMLElement>(".md-table") ?? wrap;
}

function clipOf(btn: HTMLButtonElement, kind: ChipKind): RichClip | null {
  const owner = ownerOf(btn, kind);
  if (!owner) return null;
  return kind === "code" ? codeClip(owner) : tableClip(owner);
}

async function run(btn: HTMLButtonElement, get: () => RichClip | null): Promise<void> {
  const clip = get();
  if (!clip) return;
  await copyAndFlash(btn, () => writeRich(clip));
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
