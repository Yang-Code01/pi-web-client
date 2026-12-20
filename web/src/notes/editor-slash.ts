/**
 * 编辑器 `/` 斜杠命令浮层：在正文里输入 `/` 弹出玻璃命令菜单，
 * 方向键 / Enter / 鼠标点击（mousedown preventDefault 不丢选区）直接插入对应块。
 */
import { icon } from "../icons.ts";
import { appZoom, markSurface, mountOverlay } from "../modal.ts";
import { tr } from "../i18n/index.ts";
import { stickMenu } from "../menuplace.ts";
import { slashCommands, type SlashCommand } from "./editor-blocks.ts";

function makeEl<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text) n.textContent = text;
  return n;
}

export interface SlashMenuHost {
  insertBlock(html: string): void;
  onImage?(): void;
}

export class SlashMenu {
  private readonly host: SlashMenuHost;
  private pop: HTMLElement | null = null;
  private activeIdx = 0;
  private items: SlashCommand[] = [];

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
    this.items = list;
    this.activeIdx = 0;
    const pop = makeEl("div", "tb-pop nc-slash-pop");
    markSurface(pop, "menu");
    pop.setAttribute("role", "menu");
    this.render(pop);
    mountOverlay(pop);
    stickMenu(pop, anchorRect, { gap: 6, scale: appZoom(), align: "start" });
    this.pop = pop;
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
      // 必须 preventDefault：否则点下去正文先失焦，前面的 `/` 删不掉、插入点也会丢。
      row.onmousedown = (ev) => ev.preventDefault();
      row.onclick = () => this.pick(idx);
      pop.append(row);
    });
  }

  handleKey(ev: KeyboardEvent): boolean {
    if (!this.isOpen()) return false;
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      this.activeIdx = (this.activeIdx + 1) % this.items.length;
      if (this.pop) this.render(this.pop);
      return true;
    }
    if (ev.key === "ArrowUp") {
      ev.preventDefault();
      this.activeIdx = (this.activeIdx - 1 + this.items.length) % this.items.length;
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
    this.close();
    return false;
  }

  private pick(idx: number): void {
    const cmd = this.items[idx];
    this.close();
    if (!cmd) return;
    // 先删掉刚刚敲下的那个 `/`
    document.execCommand("delete");
    if (cmd.id === "image") this.host.onImage?.();
    else this.host.insertBlock(cmd.html());
  }

  close(): void {
    this.pop?.remove();
    this.pop = null;
  }
}
