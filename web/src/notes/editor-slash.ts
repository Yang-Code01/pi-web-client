/**
 * 编辑器 `/` 斜杠命令浮层：在空行或空白后输入 `/` 弹出玻璃命令菜单，
 * 支持继续键入英文/中文关键字过滤，方向键 / Enter / 鼠标点击（mousedown preventDefault 不丢选区）插入对应块。
 */
import { icon } from "../icons.ts";
import { appZoom, markSurface, mountOverlay } from "../modal.ts";
import { tr } from "../i18n/index.ts";
import { stickMenu } from "../menuplace.ts";
import { slashCommands, type SlashCommand } from "./editor-blocks.ts";
import { makeEl } from "./editor-dom.ts";

export interface SlashMenuHost {
  insertBlock: (html: string) => void;
  onImage?: () => void;
  /** 菜单浮层挂在外面时，用来判断「焦点 / 点击是否离开了正文」。 */
  body?: HTMLElement;
}

export class SlashMenu {
  private readonly host: SlashMenuHost;
  private pop: HTMLElement | null = null;
  private activeIdx = 0;
  private query = "";
  private allItems: SlashCommand[] = [];
  private items: SlashCommand[] = [];
  private readonly onOutsideDown = (ev: MouseEvent): void => {
    const t = ev.target;
    if (!(t instanceof Node) || !this.pop) return;
    if (this.pop.contains(t) || this.host.body?.contains(t)) return;
    // 点到正文和菜单以外（其它面板、遮罩、标题栏）：收起菜单，别让它以 z-index 220 漂在上层面板上面。
    this.close();
  };
  private readonly onFocusIn = (ev: FocusEvent): void => {
    const t = ev.target;
    if (!this.pop || !(t instanceof Node)) return;
    if (this.pop.contains(t) || this.host.body?.contains(t)) return;
    this.close();
  };

  constructor(host: SlashMenuHost) {
    this.host = host;
  }

  isOpen(): boolean {
    return Boolean(this.pop?.isConnected);
  }

  open(anchorRect: DOMRect, withImage: boolean): void {
    this.close();
    const list = slashCommands();
    if (withImage && this.host.onImage) {
      list.push({
        id: "image",
        keywords: "image shot photo pic",
        icon: "image",
        label: tr("插入图片"),
        hint: tr("选择本地图片内嵌到正文"),
        html: () => "",
      });
    }
    this.allItems = list;
    this.items = list;
    this.query = "";
    this.activeIdx = 0;
    const pop = makeEl("div", "tb-pop nc-slash-pop");
    markSurface(pop, "menu");
    pop.setAttribute("role", "menu");
    this.render(pop);
    mountOverlay(pop);
    stickMenu(pop, anchorRect, { gap: 6, scale: appZoom(), align: "start" });
    this.pop = pop;
    document.addEventListener("mousedown", this.onOutsideDown, true);
    document.addEventListener("focusin", this.onFocusIn);
  }

  private applyFilter(): void {
    const q = this.query.trim().toLowerCase();
    this.items = q
      ? this.allItems.filter(
          (c) =>
            c.keywords.toLowerCase().includes(q) ||
            c.label.toLowerCase().includes(q) ||
            c.hint.toLowerCase().includes(q),
        )
      : this.allItems;
    this.activeIdx = 0;
    if (!this.items.length) {
      this.close();
      return;
    }
    if (this.pop) this.render(this.pop);
  }

  private render(pop: HTMLElement): void {
    pop.replaceChildren();
    this.items.forEach((cmd, idx) => {
      const row = makeEl("button", `nc-slash-item${idx === this.activeIdx ? " on" : ""}`);
      row.type = "button";
      row.append(icon(cmd.icon, { size: 14 }));
      const txt = makeEl("span", "nc-slash-text");
      txt.append(makeEl("span", "nc-slash-label", cmd.label), makeEl("span", "nc-slash-hint", cmd.hint));
      row.append(txt);
      // 必须 preventDefault：否则点下去正文先失焦，前面的 `/` 与关键字删不掉、插入点也会丢。
      row.onmousedown = (ev) => ev.preventDefault();
      row.onclick = () => this.pick(idx);
      pop.append(row);
    });
  }

  private handleTypingKey(ev: KeyboardEvent): void {
    if (ev.key === "Backspace") {
      if (!this.query) this.close();
      else {
        this.query = this.query.slice(0, -1);
        this.applyFilter();
      }
      return;
    }
    if (ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey && ev.key !== " ") {
      this.query += ev.key;
      this.applyFilter();
      return;
    }
    this.close();
  }

  handleKey(ev: KeyboardEvent): boolean {
    if (!this.isOpen()) return false;
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      const step = ev.key === "ArrowDown" ? 1 : -1;
      this.activeIdx = (this.activeIdx + step + this.items.length) % this.items.length;
      if (this.pop) this.render(this.pop);
      return true;
    }
    if (ev.key === "Enter") {
      ev.preventDefault();
      this.pick(this.activeIdx);
      return true;
    }
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      this.close();
      return true;
    }
    this.handleTypingKey(ev);
    return false;
  }

  private pick(idx: number): void {
    const cmd = this.items[idx];
    const delCount = this.query.length + 1;
    this.close();
    if (!cmd) return;
    // 删掉 `/` 与后续过滤关键字
    for (let i = 0; i < delCount; i++) document.execCommand("delete");
    if (cmd.id === "image") this.host.onImage?.();
    else this.host.insertBlock(cmd.html());
  }

  close(): void {
    this.pop?.remove();
    this.pop = null;
    this.query = "";
    document.removeEventListener("mousedown", this.onOutsideDown, true);
    document.removeEventListener("focusin", this.onFocusIn);
  }
}
