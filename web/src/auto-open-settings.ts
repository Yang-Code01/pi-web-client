/**
 * 自动呼出设置区块（变体 D）挂载挂点。
 *
 * `display-sheet.ts` 每次 `open()` / 切语言都会整棵重建 `.display-sheet` DOM（受 size-budget 约束不改动），
 * 这里用 MutationObserver 在新增节点里检测设置面板容器出现后补挂 `.ao-settings`；
 * 普通聊天流式文本变动只清理断连项，不做全树 querySelectorAll。
 */
import type { AutoOpenSettingsContext, AutoOpenSettingsRenderer } from "./auto-open.ts";

function hasPanelAdded(records: MutationRecord[]): boolean {
  for (const rec of records) {
    for (const n of rec.addedNodes) {
      if (!(n instanceof HTMLElement)) continue;
      if (n.matches(".display-sheet, .settings-panel") || n.querySelector(".display-sheet, .settings-panel")) {
        return true;
      }
    }
  }
  return false;
}

/** 注册变体 D 渲染器并启动自动补挂；返回注销函数。 */
export function registerAutoOpenSettingsRenderer(
  render: AutoOpenSettingsRenderer,
  context: AutoOpenSettingsContext,
): () => void {
  const mounted = new Map<HTMLElement, () => void>();

  const cleanDisconnected = () => {
    for (const [node, dispose] of [...mounted]) {
      if (!node.isConnected) {
        dispose();
        mounted.delete(node);
      }
    }
  };

  const sync = (scanPanels: boolean) => {
    cleanDisconnected();
    if (!scanPanels) return;
    for (const panel of document.querySelectorAll<HTMLElement>(
      '.display-sheet .set-sub[data-sec="chat"] > .settings-panel',
    )) {
      if (mounted.has(panel)) continue;
      const root = document.createElement("section");
      root.className = "ao-settings";
      panel.append(root);
      const cleanup = render(root, context);
      mounted.set(panel, () => {
        if (typeof cleanup === "function") cleanup();
        root.remove();
      });
    }
  };

  let scheduled = false;
  let pendingFull = false;
  const observer = new MutationObserver((records) => {
    pendingFull = hasPanelAdded(records) || pendingFull;
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      const full = pendingFull;
      pendingFull = false;
      sync(full);
    });
  });
  observer.observe(document.body, { childList: true, subtree: true });
  sync(true);

  return () => {
    observer.disconnect();
    for (const dispose of mounted.values()) dispose();
    mounted.clear();
  };
}
