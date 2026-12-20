/** 选区文本偏移 ↔ DOM Range 计算（从 `editor.ts` 拆出，控制单文件体积）。 */

export function textOffset(block: Element, node: Node, offset: number): number | null {
  if (!block.contains(node)) return null;
  if (node.nodeType === Node.TEXT_NODE) {
    let total = 0;
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const t = walker.currentNode as Text;
      if (t === node) return total + offset;
      total += t.data.length;
    }
    return null;
  }
  if (node === block) {
    let total = 0;
    for (let i = 0; i < offset && i < block.childNodes.length; i++) {
      total += block.childNodes[i].textContent?.length ?? 0;
    }
    return total;
  }
  return null;
}

export function rangeAtOffsets(block: Element, range: Range, from: number, to: number): boolean {
  let total = 0;
  let start: { node: Text; offset: number } | null = null;
  let end: { node: Text; offset: number } | null = null;
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const t = walker.currentNode as Text;
    const next = total + t.data.length;
    if (!start && from >= total && from <= next) start = { node: t, offset: from - total };
    if (!end && to >= total && to <= next) end = { node: t, offset: to - total };
    total = next;
    if (start && end) break;
  }
  if (!start || !end) return false;
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return true;
}
