/**
 * 自动呼出设置区块（变体 D）挂载挂点（#1119 预留，T4 填充渲染器）。
 *
 * `display-sheet.ts` 每次 `open()` / 切语言都会整棵重建 `.display-sheet` DOM，且它自身受
 * size-budget 约束不宜改动，所以这里用 MutationObserver 盯
 * `.display-sheet .set-sub[data-sec="chat"] > .settings-panel`：
 * 一旦容器出现且还没挂 `.ao-settings`，就交给已注册的渲染器渲染并订阅 `auto.open.state`。
 */
import type { AutoOpenSettingsContext, AutoOpenSettingsRenderer } from "./auto-open.ts";

let renderer: AutoOpenSettingsRenderer | null = null;

/** T4 调用此函数注册变体 D 渲染器并启动自动补挂；返回注销函数。 */
export function registerAutoOpenSettingsRenderer(
  render: AutoOpenSettingsRenderer,
  context: AutoOpenSettingsContext,
): () => void {
  renderer = render;
  const mounted = new Map<HTMLElement, () => void>();

  const sync = () => {
    for (const [node, dispose] of [...mounted]) {
      if (!node.isConnected) {
        dispose();
        mounted.delete(node);
      }
    }
    const current = renderer;
    if (!current) return;
    for (const panel of document.querySelectorAll<HTMLElement>(
      '.display-sheet .set-sub[data-sec="chat"] > .settings-panel',
    )) {
      if (mounted.has(panel)) continue;
      const root = document.createElement("section");
      root.className = "ao-settings";
      panel.append(root);
      const cleanup = current(root, context);
      mounted.set(panel, () => {
        if (typeof cleanup === "function") cleanup();
        root.remove();
      });
    }
  };

  const observer = new MutationObserver(sync);
  observer.observe(document.body, { childList: true, subtree: true });
  sync();

  return () => {
    observer.disconnect();
    for (const dispose of mounted.values()) dispose();
    mounted.clear();
    renderer = null;
  };
}
