/**
 * 左右栏分隔条（`.col-grip`）的拖拽：拖动时写 `--sessions-w` / `--queue-w`，松手记宽度、双击复位。
 *
 * 从 `app.ts` 搬出（docs/PLAN-app-split.md / D605）。几何一律用**布局 px**：`clientX` 与
 * `getBoundingClientRect()` 拿到的是**视觉 px**（`#app` 上有 `zoom: var(--ui-scale)`），
 * 写进 CSS 变量的却是布局 px —— 必须除以 `scale()`。不除的话 1.25 字号（默认）下
 * 拖 100px 会跑 125px、起手还会跳一截；宽度已经存到上限的用户会看到分隔条像钉死一样拖不动。
 * 与预览（D124）、终端（D93）、GitHub 面板用同一套换算。
 */

export type GripSide = "sessions" | "queue";

/** 把分隔条的指针拖拽挂到 `grip` 上。`host` 是挂 `--sessions-w` / `--queue-w` 的 `.main`。 */
export function wireGrip(grip: HTMLElement, side: GripSide, host: HTMLElement, scale: () => number): void {
  const key = side === "sessions" ? "pi.sessionsW" : "pi.queueW";
  const cssVar = side === "sessions" ? "--sessions-w" : "--queue-w";
  const min = side === "sessions" ? 200 : 220;
  const max = side === "sessions" ? 520 : 600;
  const clamp = (w: number) => Math.round(Math.max(min, Math.min(max, w)));
  const width = () => {
    const v = parseInt(host.style.getPropertyValue(cssVar), 10);
    return Number.isFinite(v) && v > 0 ? v : side === "sessions" ? 280 : 300;
  };
  try {
    const saved = Number(localStorage.getItem(key));
    if (Number.isFinite(saved) && saved > 0) host.style.setProperty(cssVar, `${clamp(saved)}px`);
  } catch {
    // private mode: just start from the default width
  }
  grip.onpointerdown = (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    const r = host.getBoundingClientRect();
    const s = scale();
    grip.setPointerCapture(ev.pointerId);
    grip.classList.add("dragging");
    document.body.classList.add("col-resizing");
    const move = (e: PointerEvent) => {
      const w = side === "sessions" ? e.clientX - r.left : r.right - e.clientX;
      host.style.setProperty(cssVar, `${clamp(w / s)}px`);
    };
    const done = () => {
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", done);
      grip.removeEventListener("pointercancel", done);
      grip.classList.remove("dragging");
      document.body.classList.remove("col-resizing");
      try {
        localStorage.setItem(key, String(width()));
      } catch {
        // the drag still works for this visit
      }
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", done);
    grip.addEventListener("pointercancel", done);
  };
  grip.ondblclick = () => {
    host.style.removeProperty(cssVar);
    try {
      localStorage.removeItem(key);
    } catch {
      // nothing to forget
    }
  };
}
