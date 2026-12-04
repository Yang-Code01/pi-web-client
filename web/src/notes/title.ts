/**
 * 记录面板的标题框（D529）：一个会换行的 textarea，自己按内容长高。
 *
 * 为什么不是 `<input>`：单行输入框会把长标题从右边截掉（125% 字号下一行只放得下十六个汉字），
 * 而我们希望标题像备忘录那样自然折行。换行 / 高度这两件事全在这儿处理，面板只当普通输入框用。
 */
import { createEl as el } from "../chat.ts";

export function titleField(handlers: { onInput: () => void; onEnter: () => void }): HTMLTextAreaElement {
  const box = el("textarea", "nc-title");
  box.rows = 1;
  box.oninput = () => {
    // 标题是一行东西：粘进来的换行折成空格（它还要拿去当会话名）。
    if (/[\r\n]/.test(box.value)) {
      const at = box.selectionStart;
      const flat = box.value.replace(/\s*[\r\n]+\s*/g, " ");
      box.value = flat;
      const caret = Math.min(at, flat.length);
      box.setSelectionRange(caret, caret);
    }
    growTitle(box);
    handlers.onInput();
  };
  box.onkeydown = (ev) => {
    if (ev.key !== "Enter") return;
    ev.preventDefault();
    handlers.onEnter();
  };
  return box;
}

/** 跟着内容长高：多长都不截断，也不出内部滚动条。 */
export function growTitle(box: HTMLTextAreaElement): void {
  box.style.height = "auto";
  const h = box.scrollHeight;
  // 还没挂进文档（或藏在空态里）时量不到：清掉行内高度，让 rows=1 的默认高度接管。
  box.style.height = h ? `${h}px` : "";
}

/**
 * 面板宽度会变（拉大小 / 改字号 / 收起列表）：标题得按新宽度重新换行量高度，
 * 不然会被上一次的高度卡住、截掉一行。只看宽度 —— 设高度不会反过来改宽度，所以不会自激。
 * 返回断开函数，面板关掉时调一下。
 */
export function watchTitleWidth(box: HTMLTextAreaElement, host: HTMLElement, open: () => boolean): () => void {
  let last = 0;
  const ro = new ResizeObserver(() => {
    const w = box.clientWidth;
    if (w === last) return;
    last = w;
    if (open()) growTitle(box);
  });
  ro.observe(host);
  return () => ro.disconnect();
}
