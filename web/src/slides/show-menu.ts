/**
 * 全屏放映右键菜单（对齐逆向出的 WPP `Slide Show Popup Menu`）：
 * 导航、定位至幻灯片、黑屏/白屏、暂停计时、计时器、演讲者备注、指针选项（激光笔/圆珠笔/水彩笔/荧光笔/橡皮擦/墨迹擦除/颜色）、结束放映。
 */
import { tr } from "../i18n/index.ts";
import type { SlidesSlide } from "../../../bridge/src/slides/protocol.ts";

export const SHOW_PEN_COLORS = [
  { label: "红色", hex: "#e53935" },
  { label: "蓝色", hex: "#1e88e5" },
  { label: "绿色", hex: "#43a047" },
  { label: "橙色", hex: "#fb8c00" },
  { label: "黑色", hex: "#1d1d1f" },
  { label: "紫色", hex: "#8e24aa" },
];

export interface ShowMenuHost {
  slides: SlidesSlide[];
  currentIndex: number;
  screenMode: "normal" | "black" | "white";
  showClock: boolean;
  showNotes: boolean;
  paused: boolean;
  tool: "none" | "laser" | "pen" | "marker" | "highlighter" | "eraser";
  next: () => void;
  prev: () => void;
  showSlide: (idx: number) => void;
  setScreenMode: (m: "normal" | "black" | "white") => void;
  togglePause: () => void;
  toggleClock: () => void;
  toggleNotes: () => void;
  setTool: (tool: ShowMenuHost["tool"], color?: string) => void;
  clearInk: (slideOnly: boolean) => void;
  exit: () => void;
}

export class ShowContextMenu {
  private menu: HTMLElement | null = null;

  open(root: HTMLElement, x: number, y: number, scale: number, host: ShowMenuHost): void {
    this.close();
    const menu = document.createElement("div");
    menu.className = "sls-ctx";
    menu.setAttribute("role", "menu");

    this.buildNavItems(menu, host);
    sepInto(menu);
    rowInto(
      menu,
      tr("黑屏"),
      "B",
      () => host.setScreenMode(host.screenMode === "black" ? "normal" : "black"),
      host.screenMode === "black",
    );
    rowInto(
      menu,
      tr("白屏"),
      "W",
      () => host.setScreenMode(host.screenMode === "white" ? "normal" : "white"),
      host.screenMode === "white",
    );
    rowInto(menu, host.paused ? tr("继续计时") : tr("暂停计时"), "", () => host.togglePause());
    rowInto(menu, tr("计时器"), "T", () => host.toggleClock(), host.showClock);
    rowInto(menu, tr("显示演讲者备注"), "A", () => host.toggleNotes(), host.showNotes);
    sepInto(menu);
    rowInto(
      menu,
      tr("指针选项"),
      "›",
      () => undefined,
      false,
      () => this.penSubmenu(host),
    );
    sepInto(menu);
    rowInto(menu, tr("结束放映"), "Esc", () => host.exit());

    root.append(menu);
    this.menu = menu;
    const mw = menu.offsetWidth || 220;
    const mh = menu.offsetHeight || 300;
    // style.left/top 在 #app 的 zoom 下是布局 px；clientX/clientY 是视觉 px，需要除以 scale
    const visualMw = mw * scale;
    const visualMh = mh * scale;
    const visualW = root.parentElement?.clientWidth ? root.parentElement.clientWidth * scale : window.innerWidth;
    const visualH = root.parentElement?.clientHeight ? root.parentElement.clientHeight * scale : window.innerHeight;
    menu.style.left = `${Math.max(4, Math.min(visualW - visualMw - 8, x - root.getBoundingClientRect().left)) / scale}px`;
    menu.style.top = `${Math.max(4, Math.min(visualH - visualMh - 8, y - root.getBoundingClientRect().top)) / scale}px`;
  }

  close(): void {
    this.menu?.remove();
    this.menu = null;
  }

  isOpen(): boolean {
    return this.menu !== null;
  }

  private buildNavItems(menu: HTMLElement, host: ShowMenuHost): void {
    rowInto(menu, tr("下一张"), "→", () => host.next());
    rowInto(menu, tr("上一张"), "←", () => host.prev());
    rowInto(menu, tr("第一张幻灯片"), "Home", () => host.showSlide(0));
    rowInto(menu, tr("最后一张幻灯片"), "End", () => host.showSlide(host.slides.length - 1));
    rowInto(
      menu,
      tr("定位至幻灯片"),
      "›",
      () => undefined,
      false,
      () => this.jumpSubmenu(host),
    );
  }

  private jumpSubmenu(host: ShowMenuHost): HTMLElement {
    const box = document.createElement("div");
    host.slides.forEach((s, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `sls-ctx-subitem${i === host.currentIndex ? " on" : ""}`;
      b.textContent = `${i + 1}. ${titleOfSlide(s, i)}`;
      b.onclick = (ev) => {
        ev.stopPropagation();
        this.close();
        host.showSlide(i);
      };
      box.append(b);
    });
    return box;
  }

  private penSubmenu(host: ShowMenuHost): HTMLElement {
    const box = document.createElement("div");
    const subBtn = (label: string, run: () => void, on = false) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `sls-ctx-subitem${on ? " on" : ""}`;
      b.textContent = label;
      b.onclick = (ev) => {
        ev.stopPropagation();
        this.close();
        run();
      };
      box.append(b);
    };
    subBtn(tr("激光笔"), () => host.setTool(host.tool === "laser" ? "none" : "laser"), host.tool === "laser");
    subBtn(tr("圆珠笔"), () => host.setTool(host.tool === "pen" ? "none" : "pen"), host.tool === "pen");
    subBtn(tr("水彩笔"), () => host.setTool(host.tool === "marker" ? "none" : "marker"), host.tool === "marker");
    subBtn(
      tr("荧光笔"),
      () => host.setTool(host.tool === "highlighter" ? "none" : "highlighter"),
      host.tool === "highlighter",
    );
    subBtn(tr("橡皮擦"), () => host.setTool(host.tool === "eraser" ? "none" : "eraser"), host.tool === "eraser");
    subBtn(tr("箭头"), () => host.setTool("none"), host.tool === "none");
    sepInto(box);
    subBtn(tr("擦除幻灯片上的所有墨迹"), () => host.clearInk(true));
    subBtn(tr("擦除所有幻灯片上的墨迹"), () => host.clearInk(false));
    const cwrap = document.createElement("div");
    cwrap.className = "sls-ctx-colors";
    for (const c of SHOW_PEN_COLORS) {
      const cb = document.createElement("button");
      cb.type = "button";
      cb.className = "sls-swatch";
      cb.style.background = c.hex;
      cb.title = tr(c.label);
      cb.onclick = (ev) => {
        ev.stopPropagation();
        this.close();
        host.setTool("pen", c.hex);
      };
      cwrap.append(cb);
    }
    box.append(cwrap);
    return box;
  }

  attachHostClose(menu?: HTMLElement): void {
    void menu;
  }
}

function rowInto(
  menu: HTMLElement,
  label: string,
  shortcut: string,
  run: () => void,
  checked = false,
  sub?: () => HTMLElement,
): void {
  const row = document.createElement("button");
  row.type = "button";
  row.className = `sls-ctx-item${checked ? " on" : ""}`;
  const c = document.createElement("span");
  c.className = "sls-ctx-check";
  c.textContent = checked ? "✓" : "";
  const n = document.createElement("span");
  n.className = "sls-ctx-name";
  n.textContent = label;
  const k = document.createElement("span");
  k.className = "sls-ctx-key";
  k.textContent = shortcut;
  row.append(c, n, k);

  const toggleSub = () => {
    const parent = row.parentElement;
    if (!parent) return;
    const prev = parent.querySelector(".sls-ctx-sub");
    const wasOpen = row.dataset.subOpen === "1";
    prev?.remove();
    parent.querySelectorAll("[data-sub-open]").forEach((el) => delete (el as HTMLElement).dataset.subOpen);
    if (wasOpen || !sub) return;
    const s = sub();
    s.classList.add("sls-ctx", "sls-ctx-sub");
    parent.append(s);
    const mr = row.getBoundingClientRect();
    const br = parent.getBoundingClientRect();
    s.style.top = `${mr.top - br.top}px`;
    s.style.left = `${parent.offsetWidth - 2}px`;
    row.dataset.subOpen = "1";
  };

  row.onclick = (ev) => {
    ev.stopPropagation();
    if (sub) {
      // 只有直接点击本行才切换子菜单（不处理子菜单点击冒泡）
      if ((ev.target as HTMLElement).closest(".sls-ctx-sub")) return;
      toggleSub();
      return;
    }
    const rootMenu = menu.closest(".sls-ctx") ?? menu;
    rootMenu.querySelectorAll(".sls-ctx").forEach((el) => el.remove());
    run();
  };
  // 子菜单按钮自身点击不要触发 rootMenu 关闭两次
  row.addEventListener("pointerdown", (ev) => {
    if ((ev.target as HTMLElement).closest(".sls-ctx-sub")) ev.stopPropagation();
  });
  menu.append(row);
}

function sepInto(parent: HTMLElement): void {
  const s = document.createElement("div");
  s.className = "sls-ctx-sep";
  parent.append(s);
}

function titleOfSlide(s: SlidesSlide, idx: number): string {
  for (const sh of s.shapes) {
    if (sh.phType === "title" || sh.phType === "ctrTitle") {
      const t = sh.text?.paras
        .map((p) => p.runs.map((r) => r.t).join(""))
        .join(" ")
        .trim();
      if (t) return t.slice(0, 40);
    }
  }
  return `${idx + 1}`;
}
