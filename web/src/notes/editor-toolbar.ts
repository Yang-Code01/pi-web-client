/** 富文本编辑器的工具栏弹窗（字号 / 颜色 / 更多），从 `editor.ts` 拆出以控制单文件体积。 */
import { tr } from "../i18n/index.ts";

const SIZES: [string, string][] = [
  ["1em", "正常"],
  ["1.15em", "稍大"],
  ["1.3em", "大"],
  ["1.5em", "更大"],
  ["1.75em", "很大"],
  ["2em", "最大"],
];

const COLORS = [
  "#e5484d",
  "#f76b15",
  "#ffb224",
  "#30a46c",
  "#0ea5e9",
  "#3e63dd",
  "#8e4ec6",
  "#e93d82",
  "#8b8d98",
  "#f5f5f5",
];

export interface ToolbarPopHost {
  openPop(anchor: HTMLElement, node: HTMLElement): void;
  closePop(): void;
  wrapInline(prop: "color" | "background-color" | "font-size", value: string): void;
  exec(cmd: string): void;
  makeCode(): void;
  insertTable(): void;
  toggleBlock(tag: string): void;
}

export function openSizePop(anchor: HTMLElement, host: ToolbarPopHost): void {
  const pop = document.createElement("div");
  for (const [value, label] of SIZES) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "tb-size";
    b.textContent = tr(label);
    b.style.fontSize = value;
    b.onclick = () => {
      host.closePop();
      host.wrapInline("font-size", value);
    };
    pop.append(b);
  }
  host.openPop(anchor, pop);
}

export function openColorPop(anchor: HTMLElement, host: ToolbarPopHost): void {
  const pop = document.createElement("div");
  let prop: "color" | "background-color" = "color";
  const tabs = document.createElement("div");
  tabs.className = "tb-tabs";
  const grid = document.createElement("div");
  grid.className = "tb-colors";
  const tab = (id: "color" | "background-color", label: string): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `tb-tab${prop === id ? " on" : ""}`;
    b.textContent = label;
    b.onclick = () => {
      prop = id;
      for (const other of tabs.children) other.classList.toggle("on", other === b);
    };
    return b;
  };
  tabs.append(tab("color", tr("文字色")), tab("background-color", tr("底色")));
  for (const color of COLORS) {
    const sw = document.createElement("button");
    sw.type = "button";
    sw.className = "tb-swatch";
    sw.style.background = color;
    sw.title = color;
    sw.onclick = () => {
      host.closePop();
      host.wrapInline(prop, color);
    };
    grid.append(sw);
  }
  pop.append(tabs, grid);
  host.openPop(anchor, pop);
}

export function openMorePop(anchor: HTMLElement, host: ToolbarPopHost): void {
  const pop = document.createElement("div");
  pop.className = "tb-pop tb-more";
  const item = (label: string, run: () => void): HTMLElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "tb-more-item";
    b.textContent = label;
    b.onclick = () => {
      host.closePop();
      run();
    };
    return b;
  };
  pop.append(
    item(tr("字号"), () => openSizePop(anchor, host)),
    item(tr("文字颜色 / 底色"), () => openColorPop(anchor, host)),
    item(tr("符号列表"), () => host.exec("insertUnorderedList")),
    item(tr("编号列表"), () => host.exec("insertOrderedList")),
    item(tr("代码块"), () => host.makeCode()),
    item(tr("插入表格"), () => host.insertTable()),
    item(tr("分隔线"), () => host.exec("insertHorizontalRule")),
    item(tr("引用"), () => host.toggleBlock("blockquote")),
    item(tr("清除格式"), () => host.exec("removeFormat")),
  );
  host.openPop(anchor, pop);
}
