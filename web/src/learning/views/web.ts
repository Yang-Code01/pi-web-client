/**
 * 关联图（#874）：中心那样东西连到哪些、分别是什么关系。
 *
 * 用「一个中心 + 一条脊线挂下来的几行」，不用放射状辐条：十条线从一个点散开时，外圈的名字
 * 一定会互相压住（字号 200% 或窄弹窗下更糟），而且关系词没处写。脊线版每一行是
 * 「关系词 · 名字 · 一句大白话」，横着读一遍就是全部关联，窄到 320px 也只是换行。
 */
import { tr } from "../../i18n/index.ts";
import { el } from "../dom.ts";
import type { Block } from "../stream.ts";
import type { Rel, Web } from "../validate.ts";
import { readWeb } from "../validate.ts";
import { drawFigure } from "./shared.ts";

/**
 * 11 个关系词 id → 中文（英文 / 日文在 `i18n/en.ts` / `ja.ts`）。
 *
 * 白名单在 `validate.ts` 的 `RELS`；这里只管怎么念。类型钉成 `Record<Rel, string>`：`RELS` 里
 * 加了第 12 个词而这里没跟上，`tsc` 当场报错，不会把裸 id 印给用户。
 * 模型写了个不在表里的词时 **原样显示**（它写的字比「未知关系」有用），只是测试与 `warns` 会记一笔。
 */
const REL_LABEL: Record<Rel, string> = {
  "part-of": "组成",
  has: "包含",
  uses: "用到",
  "depends-on": "依赖",
  causes: "导致",
  prevents: "防止",
  "similar-to": "像",
  contrast: "对比",
  before: "先于",
  "instance-of": "例子",
  replaces: "代替",
};

/** 关系词念成一句话：认识的走词典（三语），不认识的照抄模型写的。 */
function relLabel(rel: string): string {
  const known = Object.hasOwn(REL_LABEL, rel) ? REL_LABEL[rel as Rel] : "";
  return known ? tr(known) : rel;
}

function paintWeb(web: Web, fig: HTMLElement): void {
  const body = el("div", "lp-web-body");
  const center = el("p", "lp-web-center");
  center.append(el("span", "lp-web-name", web.center));
  body.append(center);

  const list = el("ul", "lp-web-links");
  for (const link of web.links) {
    const row = el("li", "lp-web-link");
    // `rel` 缺失时 validate 只记一条警告、链路照样放行：别给一个只有背景色与内边距的空胶囊。
    const label = relLabel(link.rel);
    if (label) row.append(el("span", "lp-web-rel", label));
    row.append(el("span", "lp-web-name", link.name));
    if (link.note) row.append(el("span", "lp-web-note", link.note));
    list.append(row);
  }
  body.append(list);
  fig.append(body);
}

/** `{"t":"view","kind":"web","center":{name},"links":[{name,note,rel}]}` → 一个 `<figure>`。 */
export function drawWeb(block: Block, live = false): HTMLElement | null {
  return drawFigure(block, readWeb(block), live, "lp-web", paintWeb);
}
