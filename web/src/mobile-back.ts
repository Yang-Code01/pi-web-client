/**
 * 手机上的「返回」不是页面里的一颗键，是系统那一颗：iOS 的侧滑 / Safari 后退、安卓的返回键。
 *
 * 面板、预览、终端窗这些浮层**不是路由**（历史里只有 `#/`、`#/q`、`#/tools`、`#/s/<id>` 那几条），
 * 所以浮层开着时按后退，浏览器会直接把整页带离这个会话 —— 手机上这是最常见的「手滑后退一下，
 * 会话没了、草稿也没了」。这里的做法是：浮层开着的时候往历史里压一条**同 URL 的假记录**，
 * 后退先吃掉这一条（popstate），我们拿它关掉最上面那层（就是 Esc 关的那一层，见 modal.ts）；
 * 层还开着就再压一条，层关干净了就把那条假记录自己撤掉（`history.back()`）。
 *
 * 只在窄屏装：桌面上用户有 Esc 和每层自己的 ✕，多压历史只会让后退变迟钝。
 */
import { escapeTopLayer, hasEscLayer, onEscLayersChange } from "./modal.ts";

export function installMobileBack(isCompact: () => boolean): void {
  /** 历史里现在有没有我们那条假记录。 */
  let sentinel = false;
  /** 我们自己在撤假记录（那次 popstate 不是用户按的，别当成「返回」）。 */
  let retracting = false;

  const drop = (): void => {
    if (!sentinel) return;
    sentinel = false;
    retracting = true;
    history.back();
  };

  const sync = (): void => {
    const open = isCompact() && hasEscLayer();
    if (open && !sentinel) {
      // 同 URL：不触发 hashchange，路由（`routeFromHash`）一点没动。
      history.pushState({ piLayer: true }, "", location.href);
      sentinel = true;
    } else if (!open && sentinel) {
      drop();
    }
  };

  window.addEventListener("popstate", () => {
    if (retracting) {
      retracting = false;
      return;
    }
    if (!sentinel) return; // 普通的路由后退（`#/tools` → `#/`）照旧交给 hashchange
    // 假记录被吃掉了：这一下「返回」用来关最上面那层。
    sentinel = false;
    escapeTopLayer();
    // 还有层没关完：把盖子重新压回去，下一次后退继续关下一层。
    if (hasEscLayer()) sync();
  });

  onEscLayersChange(sync);
  sync();
}
