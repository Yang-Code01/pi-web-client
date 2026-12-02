/**
 * 消息头那颗 ⧉ 的「原文 / 富文本」两选一（决策见 `docs/DECISIONS.md` 的 D500）。
 *
 * 主按钮保持老行为（复制整条消息的 markdown 原文，和终端里的 `/copy` 是同一份东西），右边一颗 `▾`
 * 才展开菜单：多出一项「复制为富文本」—— 把渲染后的正文（标题 / 加粗 / 列表 / 代码块 / 表格）连同
 * 样式一起拷走，贴进 Word / 飞书直接能看。
 *
 * 独立成一个模块而不是塞回 `chat.ts`：那个文件已经在 `size-budget.json` 里贴着上限，且这段逻辑与
 * 消息渲染无关，只跟剪贴板有关。
 */
import { copyAndFlash } from "./copy-flash.ts";
import { tr } from "./i18n/index.ts";
import { stickMenu } from "./menuplace.ts";
import { markSurface, pushEscLayer } from "./modal.ts";
import { markdownClip, messageHtml, writePlain, writeRich, type RichClip } from "./richcopy.ts";

/** 菜单里那一项「富文本」：正文序列化失败（比如消息还没渲染出 `.body`）就退回原文。 */
function richClipOf(text: () => string, bodyOf: () => HTMLElement | null): RichClip {
  const body = bodyOf();
  const plain = text();
  const html = body ? messageHtml(body) : "";
  return html ? { html, text: plain } : markdownClip(plain);
}

/** 现在开着的那份菜单的收尾函数（换一颗 ▾ 点开时要先把旧的连监听一起摘干净）。 */
let closeCurrent: (() => void) | null = null;

/** 菜单挂在 body 上（跟着 `#app` 的 zoom 会算错 px），落位交给全站那一份规矩。 */
function openMenu(anchor: HTMLElement, text: () => string, bodyOf: () => HTMLElement | null): void {
  closeCurrent?.();
  // 跟全站菜单同一套材质约定（`markSurface(…, "menu")`），否则 Mac 主题那套 `data-mac-surface` 规则对它失效。
  const menu = markSurface(document.createElement("div"), "menu");
  menu.className = "msg-copy-menu";
  /** 菜单项跑完复制再收起 —— 失败时先显示「复制失败」再关，不要悄悄消失。 */
  const item = (label: string, run: () => Promise<boolean>): HTMLButtonElement => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "msg-copy-item";
    btn.textContent = label;
    btn.onclick = () => {
      void (async () => {
        const ok = await run();
        btn.dataset.state = ok ? "ok" : "fail";
        btn.textContent = ok ? tr("已复制") : tr("复制失败");
        window.setTimeout(drop, 600);
      })();
    };
    return btn;
  };
  const drop = (): void => {
    // 键盘用户点开菜单后按 Esc：焦点要还给那颗 ▾，不能掉到 body 上。
    const hadFocus = menu.contains(document.activeElement);
    menu.remove();
    document.removeEventListener("mousedown", away, true);
    document.removeEventListener("scroll", drop, true);
    window.removeEventListener("resize", drop);
    watcher.disconnect();
    popEsc();
    if (closeCurrent === drop) closeCurrent = null;
    if (hadFocus) anchor.focus();
  };
  const away = (ev: MouseEvent): void => {
    if (menu.contains(ev.target as Node) || ev.target === anchor) return;
    drop();
  };
  // 消息节点被整块重建（切会话、乐观消息被桥版本替换）时 mousedown / scroll / Esc 都不会来，
  // 菜单会留在新画面上。盯一眼锚点还在不在树上，不在就收。
  const watcher = new MutationObserver(() => {
    if (!anchor.isConnected) drop();
  });
  const popEsc = pushEscLayer({ el: menu, onEsc: drop });
  closeCurrent = drop;
  menu.append(
    item(tr("复制原文"), () => writePlain(text())),
    item(tr("复制为富文本"), () => writeRich(richClipOf(text, bodyOf))),
  );
  menu.addEventListener("keydown", (ev) => {
    if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp") return;
    const items = Array.from(menu.querySelectorAll("button"));
    if (!items.length) return;
    ev.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const step = ev.key === "ArrowDown" ? 1 : -1;
    items[(at + step + items.length) % items.length].focus();
  });
  document.body.append(menu);
  stickMenu(menu, anchor.getBoundingClientRect(), { gap: 6 });
  document.addEventListener("mousedown", away, true);
  // 聊天区一滚，锚点就不在原处了，菜单不重排也不关就会钉在视口里漂到别的消息上方（`scroll`
  // 不冒泡，所以挂捕获）。这里不复刻 ws-menu 的「跟着重排」：消息头菜单活得很短，直接收掉更干脆。
  document.addEventListener("scroll", drop, true);
  // 窗口尺寸一变锚点就不在原处了，菜单���在旧坐标跟 ▾ 脱节。
  window.addEventListener("resize", drop);
  watcher.observe(document.body, { childList: true, subtree: true });
  // 焦点送进菜单：否则 Tab 会跳去下一条消息的按钮，菜单里的两项键盘根本到不了。
  menu.querySelector("button")?.focus();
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
  btn.dataset.label = tr("复制原文");
  btn.textContent = "⧉";
  btn.title = btn.dataset.label;
  btn.onclick = (ev) => {
    ev.stopPropagation();
    // 老行为原样：`writeText` 写的还是 markdown 原文（`/copy` 的网页版）。
    void copyAndFlash(btn, () => writePlain(text()));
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
