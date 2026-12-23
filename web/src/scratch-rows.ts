/**
 * 随手问的消息行渲染（#86）。
 *
 * 从 `scratch.ts` 拆出来（#1111 给随手问让行数预算）：聊天行 / 图片缩略条 / 工具提示的
 * 画法不变，只是住在一个单独的小模块里；`scratch.ts` 只 import `row`。
 */
import { createEl as el, openImage } from "./chat.ts";
import { icon } from "./icons.ts";
import { renderMarkdown } from "./md.ts";
import { fillUserBody } from "./skill.ts";
import { tr } from "./i18n/index.ts";
import type { Item } from "./types.ts";

function textOf(item: Item): string {
  if (item.kind === "user" || item.kind === "assistant") return item.text ?? "";
  return "";
}

/**
 * 一条消息里的图：缩略图 + 点开大图，画法与聊天区一致（chat.ts 的 buildUserBody）。
 * 图读不到（老会话被裁过尾）就退成一行「附 N 张图片」，至少不是一块碎图。
 */
function imageStrip(item: Item, src: (index: number) => string | null): HTMLElement | null {
  const count = item.kind === "user" ? (item.images?.length ?? 0) : 0;
  if (!count) return null;
  const box = el("div", "msg-images");
  const fallback = el("div", "sc-twoline", tr("附 {p1} 张图片", { p1: count }));
  for (let index = 0; index < count; index += 1) {
    const url = src(index);
    if (!url) continue;
    const thumb = el("img");
    thumb.src = url;
    thumb.alt = tr("消息里的图片 {p1}", { p1: index + 1 });
    thumb.loading = "lazy";
    thumb.decoding = "async";
    const btn = el("button", "msg-image");
    btn.type = "button";
    btn.title = tr("点击查看大图");
    btn.append(thumb);
    btn.onclick = () => openImage(url, thumb.alt);
    thumb.addEventListener("error", () => {
      btn.remove();
      if (!box.querySelector(".msg-image")) fallback.hidden = false;
    });
    box.append(btn);
  }
  if (!box.children.length) return fallback;
  fallback.hidden = true;
  const shots = el("div", "sc-shots");
  shots.append(box, fallback);
  return shots;
}

/** One row in the transcript. Tools and notices get a one-liner; only prose is rendered as markdown. */
export function row(item: Item, src: (index: number) => string | null = () => null): HTMLElement {
  const wrap = el("div", `sc-row sc-${item.kind}`);
  if (item.kind === "user") {
    // 与聊天区同一套画法：技能调用的命令是药丸，自己写的话跟在后面（skill.ts）。
    const text = el("div", "sc-text");
    fillUserBody(text, item);
    const shots = imageStrip(item, src);
    if (shots) text.append(shots);
    wrap.append(el("div", "sc-who", tr("我")), text);
    return wrap;
  }
  if (item.kind === "assistant") {
    const text = textOf(item);
    // pi 每调一次工具都会冒一条「文字为空、只有工具调用」的 assistant 消息：这类行不在
    // 正文里占一行，但**要留在 DOM 里**——它决定了后面工具行和正文的先后顺序。
    if (!text.trim()) wrap.classList.add("sc-step");
    const who = el("div", "sc-who", tr("随手问"));
    // 真正答这段话的模型（pi 记在这条消息上）。chip 显示的是「当前选的」，模型自己说的话
    // 不算数 —— 它只会去读 settings.json 的默认值。这里把它钉在每段开头。
    const model = (item as { model?: string }).model;
    if (model) who.append(el("span", "sc-model", ` · ${model}`));
    wrap.append(who);
    const body = el("div", "sc-text md");
    if (text.trim()) body.append(renderMarkdown(text));
    wrap.append(body);
    return wrap;
  }
  if (item.kind === "skill") {
    // 随手问里的隐式技能：一行就够（这里没有卡片的位置，也不该为它拆条），名字与“自动加载”跟聊天区同一套叫法。
    const line = el("div", "sc-twoline");
    line.append(icon("sparkle", { size: 13 }), document.createTextNode(" "));
    line.append(tr("技能"), " · ", item.name);
    wrap.append(line);
    return wrap;
  }
  if (item.kind === "tool") {
    wrap.dataset.tool = item.name;
    const toolLine = el("div", "sc-twoline");
    toolLine.append(icon("tool", { size: 13 }), document.createTextNode(` ${item.name}`));
    wrap.append(toolLine);
    return wrap;
  }
  if (item.kind === "notice") {
    wrap.append(el("div", "sc-twoline", String((item as { text?: string }).text ?? "")));
    return wrap;
  }
  return wrap;
}
