/** 预览的返回 / 前进（D63）：Alt+← / Alt+→ 顺手，但浏览器的默认后退要挡掉。 */
export function installViewerStepKeys(viewer: { isOpen(): boolean; step(by: -1 | 1): void }): void {
  window.addEventListener(
    "keydown",
    (ev) => {
      if (!viewer.isOpen() || !ev.altKey || ev.ctrlKey || ev.metaKey) return;
      if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
      ev.preventDefault();
      viewer.step(ev.key === "ArrowLeft" ? -1 : 1);
    },
    true,
  );
}
