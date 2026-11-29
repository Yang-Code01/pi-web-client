/**
 * issue 标签的 chip：聊天卡片与面板列表共用这一份，样式和折行规则不许各写一套。
 *
 * 颜色是 GitHub 给的十六进制（桥已经去掉了 `#`），字色按亮度反算 —— 浅底白字在 `#d4c5f9`
 * 上读不出来。没有颜色的标签不硬编一个色，交给主题的 `--text`。
 */
import { createEl as el } from "./chat.ts";
import { issueLabelsShown, labelInk, type IssueLabel } from "./github-shared.ts";

/** 最多显示 `max` 颗，剩下的折成 `+N`。 */
export function labelChips(labels: IssueLabel[], max = 2): HTMLElement[] {
  const { shown, more } = issueLabelsShown(labels, max);
  const chips = shown.map((l) => {
    const chip = el("span", "gh-label", l.name);
    if (l.color) {
      chip.style.background = `#${l.color}`;
      chip.style.color = labelInk(l.color);
    }
    return chip;
  });
  if (more > 0) chips.push(el("span", "gh-label gh-label-more", `+${more}`));
  return chips;
}
