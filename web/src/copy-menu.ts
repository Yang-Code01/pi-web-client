/**
 * 消息头那颗 ⧉ 的「原文 / 富文本」两选一（决策见 `.scratch/rich-copy-spec.md`）。
 *
 * 主按钮保持老行为（复制整条消息的 markdown 原文，和终端里的 `/copy` 是同一份东西），右边一颗 `▾`
 * 才展开菜单：多出一项「复制为富文本」—— 把渲染后的正文（标题 / 加粗 / 列表 / 代码块 / 表格）连同
 * 样式一起拷走，贴进 Word / 飞书直接能看。
 *
 * 独立成一个模块而不是塞回 `chat.ts`：那个文件已经在 `size-budget.json` 里贴着上限，且这段逻辑与
 * 消息渲染无关，只跟剪贴板有关。
 */
import { tr } from "./i18n/index.ts";
import { stickMenu } from "./menuplace.ts";
import { pushEscLayer } from "./modal.ts";
import { markdownClip, messageHtml, writePlain, writeRich, type RichClip } from "./richcopy.ts";

/** 复制结果就地反馈：成功 ✓ 一秒，失败 ✕ 并说明原因（和角标同一套手感）。 */
async function flash(btn: HTMLButtonElement, run: () => Promise<boolean>): Promise<void> {
  const ok = await run();
  btn.textContent = ok ? "✓" : "✕";
  btn.title = ok ? tr("已复制") : tr("复制失败：这个地址拿不到剪贴板");
  window.setTimeout(
    () => {
      btn.textContent = "⧉";
      btn.title = tr("复制原文");
    },
    ok ? 900 : 1600,
  );
}

function menuItem(label: string, run: () => void): HTMLButtonElement {
  const item = document.createElement("button");
  item.type = "button";
  item.className = "msg-copy-item";
  item.textContent = label;
  item.onclick = () => run();
  return item;
}

/** 菜单里那一项「富文本」：正文序列化失败（比如消息还没渲染出 `.body`）就退回原文。 */
function richClipOf(text: () => string, bodyOf: () => HTMLElement | null): RichClip {
  const body = bodyOf();
  const plain = text();
  const html = body ? messageHtml(body) : "";
  return html ? { html, text: plain } : markdownClip(plain);
}

/** 菜单挂在 body 上（跟着 `#app` 的 zoom 会算错 px），落位交给全站那一份规矩。 */
function openMenu(anchor: HTMLElement, text: () => string, bodyOf: () => HTMLElement | null): void {
  document.querySelector(".msg-copy-menu")?.remove();
  const menu = document.createElement("div");
  menu.className = "msg-copy-menu";
  const drop = (): void => {
    menu.remove();
    document.removeEventListener("mousedown", away, true);
    popEsc();
  };
  const away = (ev: MouseEvent): void => {
    if (menu.contains(ev.target as Node) || ev.target === anchor) return;
    drop();
  };
  const popEsc = pushEscLayer({ el: menu, onEsc: drop });
  menu.append(
    menuItem(tr("复制原文"), () => {
      drop();
      void writePlain(text());
    }),
    menuItem(tr("复制为富文本"), () => {
      drop();
      void writeRich(richClipOf(text, bodyOf));
    }),
  );
  document.body.append(menu);
  stickMenu(menu, anchor.getBoundingClientRect(), { gap: 6 });
  document.addEventListener("mousedown", away, true);
}

/**
 * 消息头那组按钮：主 ⧉（复制 markdown 原文）+ ▾（展开「原文 / 富文本」）。
 *
 * `bodyOf` 延迟取正文节点 —— 调用它的地方，消息头先于气泡正文建出来，点的时候才拿得到。
 */
export function copyHeader(text: () => string, bodyOf: () => HTMLElement | null): HTMLElement {
  const box = document.createElement("span");
  box.className = "msg-copy-group";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "msg-copy";
  btn.textContent = "⧉";
  btn.title = tr("复制原文");
  btn.onclick = (ev) => {
    ev.stopPropagation();
    // 老行为原样：`writeText` 写的还是 markdown 原文（`/copy` 的网页版）。
    void flash(btn, () => writePlain(text()));
  };
  const more = document.createElement("button");
  more.type = "button";
  more.className = "msg-copy msg-copy-more";
  more.textContent = "▾";
  more.title = tr("复制原文 / 复制为富文本");
  more.setAttribute("aria-label", more.title);
  more.onclick = (ev) => {
    ev.stopPropagation();
    // 每次点都重新定位：同一颗 ▾ 会被反复点开，菜单落下后再弹要按新的锚点算。
    openMenu(more, text, bodyOf);
  };
  box.append(btn, more);
  return box;
}
