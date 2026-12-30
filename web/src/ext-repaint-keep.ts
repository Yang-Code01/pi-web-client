/**
 * 插件 / MCP 弹窗整页重画时保住视口状态（#308 的延伸）。
 *
 * `paintExtIfOpen` 每次都把整个弹窗（设置页则是扩展分块）重建一遍。原先只记外层 `.settings-body` /
 * `.st-pane` 的 scrollTop，但主从市场（`ext-md-fill` / `ext-lib-fill`）外层不滚、滚的是内层清单
 * （如局域网市场的 `.lan-md-items`）：新节点 scrollTop 天生是 0，点一下下方条目列表就弹回顶部。
 *
 * 内层滚动面板由渲染方挂 `data-keep-scroll="<稳定 key>"`（当前接在局域网市场的清单 `.lan-md-items`
 * 与详情 `.lan-detail-body` 上；插件市场 / MCP 市场的 `.md-list-body` 等面板需要时可按同一约定接入）：
 * 清单的 key 带上当前筛选（换筛选 / 搜索就不还原，新结果从顶部看起）；详情的 key 带上当前条目与页签
 * （换条目 / 页签从顶部看起）。同一 key 重建前后位置一致。
 */

function extHostOf(sheet: HTMLElement | null): HTMLElement | null {
  return sheet?.querySelector<HTMLElement>(".ext-host") ?? null;
}

function extScrollerOf(sheet: HTMLElement | null, dialog: boolean): HTMLElement | null {
  if (dialog) return extHostOf(sheet)?.parentElement ?? null;
  return sheet?.querySelector<HTMLElement>(".st-pane") ?? null;
}

/** 带 `data-keep-scroll` 的滚动面板：重建前记下 scrollTop，重建后按 key 还原。 */
export function captureKeepScroll(host: HTMLElement | null): Map<string, number> {
  const out = new Map<string, number>();
  if (!host) return out;
  for (const el of host.querySelectorAll<HTMLElement>("[data-keep-scroll]")) {
    const key = el.dataset.keepScroll;
    if (key && el.scrollTop > 0) out.set(key, el.scrollTop);
  }
  return out;
}

/** 按 key 把重建后的滚动面板放回原处；key 对不上（换筛选 / 条目 / 页签）的保持 0。 */
export function restoreKeepScroll(host: HTMLElement | null, saved: ReadonlyMap<string, number>): void {
  if (!host || !saved.size) return;
  for (const el of host.querySelectorAll<HTMLElement>("[data-keep-scroll]")) {
    const key = el.dataset.keepScroll;
    const top = key ? saved.get(key) : undefined;
    if (top !== undefined) el.scrollTop = top;
  }
}

function restoreFocus(scope: HTMLElement | null, placeholder: string | null, caret: number | null): void {
  if (!placeholder) return;
  const again = scope
    ? [...scope.querySelectorAll<HTMLInputElement>("input")].find((i) => i.placeholder === placeholder)
    : undefined;
  again?.focus({ preventScroll: true });
  if (again && caret !== null) again.setSelectionRange(caret, caret);
}

/**
 * 重画扩展管理界面并复原：外层滚动、内层 `data-keep-scroll` 面板、搜索框焦点与光标。
 * 设置页的 `paintSettings()` 会整块重建 `.ext-host`，所以重建后要重新 `querySelector`，不能拿旧节点。
 */
export function repaintExtKeepingView(o: { sheet: HTMLElement | null; dialog: boolean; paint: () => void }): void {
  const beforeHost = extHostOf(o.sheet);
  const beforeScroller = extScrollerOf(o.sheet, o.dialog);
  const outerTop = beforeScroller?.scrollTop ?? 0;
  const inner = captureKeepScroll(beforeHost);
  const active = document.activeElement;
  const focused = active instanceof HTMLInputElement && beforeHost?.contains(active) ? active : null;
  const placeholder = focused?.placeholder ?? null;
  const caret = focused?.selectionStart ?? null;
  o.paint();
  const afterHost = extHostOf(o.sheet);
  const afterScroller = extScrollerOf(o.sheet, o.dialog);
  // 先复原焦点：`focus()` 会把输入框滚进视口，scrollTop 必须最后写。
  restoreFocus(afterHost ?? afterScroller, placeholder, caret);
  if (afterScroller) afterScroller.scrollTop = outerTop;
  restoreKeepScroll(afterHost, inner);
}
