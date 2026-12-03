/**
 * 锚点菜单的公用脚手架（D501）：卡片右键菜单与 ＋ 的 shell 菜单是同一套 —— 挂到 body、交给
 * `menuplace` 落位、Esc 关、点外面关，再开一个时把上一个连同它的监听与 Esc 层一起拆掉。
 *
 * 为什么要单独一份：两份手写的版本各自记着自己的 `away` 监听，谁也不知道对方存在，于是同一个
 * 位置能叠两个菜单，被 `remove()` 掉的那个还留着 mousedown 监听与 Esc 层。
 */
import { createEl as el } from "./chat.ts";
import { markSurface, pushEscLayer } from "./modal.ts";
import { stickMenu } from "./menuplace.ts";

export interface AnchorMenuItem {
  label: string;
  run: () => void;
}

export interface AnchorMenuSpec {
  /** 菜单贴着谁开；点它自己不算「点外面」（那颗按钮自己负责开 / 关）。 */
  anchor: HTMLElement;
  /** 给「同一处只开一个」用的名字：开之前先关掉同名的那一个。 */
  kind: string;
  /** 菜单自己的类名（皮肤照 `.term-menu`）。 */
  cls: string;
  items: AnchorMenuItem[];
}

interface OpenMenu {
  kind: string;
  close(): void;
}

let current: OpenMenu | null = null;

/** 关掉开着的那一个；给了 `kind` 就只关同名的。返回是否真的关掉了一个。 */
export function closeAnchorMenu(kind?: string): boolean {
  if (!current || (kind && current.kind !== kind)) return false;
  current.close();
  return true;
}

export function openAnchorMenu(spec: AnchorMenuSpec): void {
  closeAnchorMenu(spec.kind);
  const menu = markSurface(el("div", spec.cls), "menu");
  let popEsc: (() => void) | null = null;
  let entry: OpenMenu | null = null;

  function close(): void {
    menu.remove();
    document.removeEventListener("mousedown", away, true);
    popEsc?.();
    if (current === entry) current = null;
  }

  function away(ev: MouseEvent): void {
    const target = ev.target as Node;
    if (menu.contains(target) || spec.anchor.contains(target)) return;
    close();
  }

  for (const item of spec.items) {
    const btn = el("button", "term-menu-item", item.label);
    btn.type = "button";
    btn.onclick = () => {
      close();
      item.run();
    };
    menu.append(btn);
  }
  document.body.append(menu);
  // 挂上 body 之后才量得准；落位交给全站那一份规矩（#756）：下方放得下就往下开，放不下才翻上去。
  stickMenu(menu, spec.anchor.getBoundingClientRect(), { gap: 6 });
  popEsc = pushEscLayer({ el: menu, onEsc: () => close() });
  document.addEventListener("mousedown", away, true);
  entry = { kind: spec.kind, close };
  current = entry;
}
