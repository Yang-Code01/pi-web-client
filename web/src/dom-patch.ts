// 同形状就地更新：抽自 app.ts（体积棘轮：登记文件只许变小，不为新功能放宽）。

/**
 * 同形状就地更新：把 `next` 上的属性、文字与回调搬到 `old` 上，**节点本身留在原地**。
 *
 * 「现在」卡每个流式 delta 和每秒时钟都要重画一次，以前是整块 `replaceWith()` —— 用户按住
 * 「思考中 · 已 N 字」的那 100–200 毫秒里按钮几乎必然被换成新节点，而按下目标一旦被移出文档，
 * 浏览器连捕获阶段的 click 都不派发（`document` 上的监听同样收不到），点击就成了「点了没反应」。
 * 同样的形状只改字，按下与松开落在同一个节点上，click 照常派发（D481）。
 *
 * 回调必须跟着搬：「现在」卡里的按钮闭包捕获的是**建卡那一刻**的 view（`active.args` / 子代理的
 * `child.step` / 空闲行的上一轮正文）。节点留在原地、回调还是旧的那个，同一位置上换成另一个工具、
 * 换下一位子代理、或又跑完一轮时，点开读到的就是上一次的内容（标题说 B、弹窗里是 A）。
 *
 * 形状（节点类型 / 标签 / class / 属性个数 / 子节点个数）有一处对不上就返回 false，调用方照旧
 * 整块换掉；途中已经搬过去的属性留在原地不影响结果 —— 接下来那块整个就没影了。
 */
const PATCHED_HANDLERS = [
  "onclick",
  "ondblclick",
  "oncontextmenu",
  "onkeydown",
  "oninput",
  "onchange",
  "onmouseenter",
  "onmouseleave",
  "onfocus",
  "onblur",
] as const;

export function patchSameShape(old: Node, next: Node): boolean {
  if (old.nodeType !== next.nodeType) return false;
  if (old.nodeType === Node.TEXT_NODE) return patchText(old, next);
  if (old.nodeType !== Node.ELEMENT_NODE) return false;
  return patchElement(old as Element, next as Element);
}

/** 文字节点直接改值：带子元素的节点也可能夹着字（`<span>已 <b>3</b> 字</span>`），只递归元素会
 * 把外层那句永久留在旧值上（评审 2）。 */
function patchText(old: Node, next: Node): boolean {
  if (old.nodeValue !== next.nodeValue) old.nodeValue = next.nodeValue;
  return true;
}

function patchElement(before: Element, after: Element): boolean {
  if (before.tagName !== after.tagName || before.className !== after.className) return false;
  if (before.attributes.length !== after.attributes.length) return false;
  copyAttrs(before, after);
  copyHandlers(before, after);
  return patchChildren(before, after);
}

function copyAttrs(before: Element, after: Element): void {
  for (const attr of after.attributes) {
    if (before.getAttribute(attr.name) !== attr.value) before.setAttribute(attr.name, attr.value);
  }
}

function copyHandlers(before: Element, after: Element): void {
  const oldLive = before as unknown as Record<string, unknown>;
  const newLive = after as unknown as Record<string, unknown>;
  for (const key of PATCHED_HANDLERS) {
    const handler = newLive[key] ?? null;
    if (oldLive[key] !== handler) oldLive[key] = handler;
  }
}

function patchChildren(before: Element, after: Element): boolean {
  const kids = before.childNodes;
  if (kids.length !== after.childNodes.length) return false;
  for (let i = 0; i < kids.length; i += 1) {
    const kid = kids[i];
    const fresh = after.childNodes[i];
    if (!kid || !fresh || !patchSameShape(kid, fresh)) return false;
  }
  return true;
}
