/**
 * 上下文面板的 DOM 小工具：缓存、按结构标类（代替 CSS `:has()`）。
 *
 * 拆出来是为了让 `context-panel.ts` 这份巨石文件不再变长（size-budget）。
 */

/**
 * 按内容缓存的小表：面板每来一行日志就整块重画，解析 XML / 建 Markdown DOM 不能每次都重来。
 * 同一 key 的 src 变了就地重算；超过上限整表清空（面板里活着的条目本来就有限）。
 */
export function memo<V>(cap: number) {
  const map = new Map<string, { src: string; value: V }>();
  return (key: string, src: string, make: (src: string) => V): V => {
    const hit = map.get(key);
    if (hit?.src === src) return hit.value;
    if (map.size > cap) map.clear();
    const value = make(src);
    map.set(key, { src, value });
    return value;
  };
}

/** 只有一条带链接的粗体路径的段落 = 文件分界（见 context-viz.ts 的 ctxSectionMarkdown）。 */
export function markCtxSections(box: HTMLElement): void {
  for (const p of box.querySelectorAll<HTMLElement>("p")) {
    if (p.children.length !== 1) continue;
    const strong = p.children[0];
    if (strong.tagName !== "STRONG" || strong.children.length !== 1) continue;
    if (strong.children[0].classList.contains("file-link")) p.classList.add("ctx-sec");
  }
}

/** 折叠区里有可视化时给容器挂类（CSS 不再用 `:has(.cx-viz)`）。 */
export function markAccViz(acc: HTMLElement): void {
  acc.classList.toggle("has-viz", Boolean(acc.querySelector(".cx-viz")));
}
