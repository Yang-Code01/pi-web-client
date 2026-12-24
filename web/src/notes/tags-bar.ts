/** 顶栏里的标签区（信息抽屉按钮 ⓘ 右边）：已有 chips + 常驻「+ 添加标签」输入框，整块单行。 */
import { createEl as el } from "../chat.ts";
import { icon } from "../icons.ts";
import type { Note } from "../types.ts";
import { buildTagInput } from "./doc-helpers.ts";

export class TagsBar {
  readonly el: HTMLElement;
  private readonly chips: HTMLElement;
  private readonly add: HTMLElement;
  private readonly notes: () => Note[];
  private readonly onChange: (next: string[]) => void;

  constructor(notes: () => Note[], onChange: (next: string[]) => void) {
    this.notes = notes;
    this.onChange = onChange;
    this.el = el("div", "nc-tags-row");
    this.chips = el("div", "nc-tag-chips");
    this.add = el("div", "nc-tag-add");
    // 标签多时只让 chips 横向滚（不显示滚动条），鼠标滚轮不用按着 Shift 也能横着滑。
    this.chips.addEventListener(
      "wheel",
      (ev) => {
        const box = this.chips;
        if (box.scrollWidth <= box.clientWidth) return;
        ev.preventDefault();
        box.scrollLeft += ev.deltaY + ev.deltaX;
      },
      { passive: false },
    );
    this.el.append(this.chips, this.add);
  }

  paint(tags: string[], readonly: boolean): void {
    this.chips.replaceChildren();
    for (const t of tags) {
      const chip = el("span", "nc-doc-tag", `#${t}`);
      if (!readonly) {
        const rm = el("button", "nc-doc-tag-rm");
        rm.type = "button";
        rm.append(icon("close", { size: 10 }));
        rm.onclick = () => this.onChange(tags.filter((x) => x !== t));
        chip.append(rm);
      }
      this.chips.append(chip);
    }
    this.add.replaceChildren();
    if (!readonly) this.add.append(buildTagInput(tags, this.notes(), (next) => this.onChange(next)));
  }
}
