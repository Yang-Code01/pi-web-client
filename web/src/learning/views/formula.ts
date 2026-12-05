/**
 * 公式（#876）：TeX 排出来的样子 + 每个符号的一句话 + 一句大白话怎么读。
 *
 * 两条硬约束：
 * - **排版依赖只有公式用**：`katex`（连同它的样式表与字体）在这里 `import()` 进来，Vite 拆成独立
 *   chunk —— 一个没有任何公式的学习台不会下载它。这与 `mermaid-view.ts` 是同一套做法。
 * - **加载失败 / 排不出来都不白屏**：退回等宽文本原样给你看，并在下面写一句为什么（模型写的 TeX
 *   读得懂，总比空白强）。
 */
import { tr } from "../../i18n/index.ts";
import { el } from "../dom.ts";
import type { Block } from "../stream.ts";
import type { Formula } from "../validate.ts";
import { readFormula } from "../validate.ts";
import { drawFigure } from "./shared.ts";

/** katex 自己的类型（不从包里抄一份，改版不会对不上）。 */
type KatexApi = typeof import("katex");

let loader: Promise<KatexApi> | null = null;

/** 文案与字体一起按需加载；失败不缓存，下次那张公式再试。 */
function loadKatex(): Promise<KatexApi> {
  loader ??= Promise.all([import("katex"), import("katex/dist/katex.min.css")])
    .then(([katex]) => katex)
    .catch((err: unknown) => {
      loader = null;
      throw err;
    });
  return loader;
}

/** 排不出来（或者根本没加载上）时：原文照给，外加一句为什么。 */
function plain(value: Formula, holder: HTMLElement, why: string): void {
  const code = el("pre", "lp-formula-plain", value.tex);
  holder.replaceChildren(code, el("p", "lp-note", why));
}

/** 那句公式：先占位，加载好之后换成长得像公式的样子（失败就留着原文）。 */
function mathEl(value: Formula): HTMLElement {
  const holder = el("div", "lp-formula-math");
  void loadKatex()
    .then((katex) => {
      const target = el("span", "lp-formula-rendered");
      // `render` 直接写进节点，不自己拼 HTML；`trust: false` 关掉 `\href` 这类外链命令。
      // 排版出错（模型写坏了 TeX）与「依赖没加载上」是两回事，各说各的。
      try {
        katex.render(value.tex, target, { displayMode: true, throwOnError: true, trust: false, strict: "ignore" });
      } catch {
        plain(value, holder, tr("这串 TeX 排不出来，先按原文给你看"));
        return;
      }
      holder.replaceChildren(target);
    })
    .catch(() => plain(value, holder, tr("排版没加载出来，先按原文给你看")));
  return holder;
}

function paintFormula(value: Formula, fig: HTMLElement): void {
  fig.append(mathEl(value));
  const parts = el("dl", "lp-formula-parts");
  for (const part of value.parts) {
    parts.append(el("dt", "lp-formula-sym", part.sym));
    parts.append(el("dd", "lp-formula-means", part.means));
  }
  fig.append(parts);
  fig.append(el("p", "lp-formula-read", value.read));
}

/** `{"t":"view","kind":"formula","tex":…,"parts":[{sym,means}],"read":…}` → 一个 `<figure>`。 */
export function drawFormula(block: Block, live = false): HTMLElement | null {
  return drawFigure(block, readFormula(block), live, "lp-formula", paintFormula);
}
