/**
 * 选区块上的两枚小浮层（#870）：点标记时的菜单、页颜色的 18 档色盘。
 *
 * 都用 `position: fixed` 挂在 `body` 上（这一页没有 `#app` 的 zoom，量到的就是布局 px），
 * 贴在锚点下面、放不下就翻到上面；点别处 / Esc / 滚动就收起 —— 浮层自己不记状态，点完就没了。
 */
import { tr } from "../i18n/index.ts";
import { el } from "./dom.ts";

/** 与选区之间留的缝。 */
const GAP = 6;
/** 离窗口边缘至少留这么多。 */
const EDGE = 8;

/**
 * 开一个浮层：`build` 拿 `close` 造内容（按钮点完自己调它）。
 * 返回 `close`，调用方一般不用管（点外面就收）。
 */
export function openPopover(at: DOMRect, build: (close: () => void) => HTMLElement): () => void {
  const node = el("div", "lp-pop");
  const close = (): void => {
    node.remove();
    document.removeEventListener("mousedown", onDown, true);
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("scroll", close, true);
    window.removeEventListener("resize", close);
  };
  const onDown = (ev: MouseEvent): void => {
    if (ev.target instanceof Node && node.contains(ev.target)) return;
    close();
  };
  const onKey = (ev: KeyboardEvent): void => {
    if (ev.key !== "Escape") return;
    ev.preventDefault();
    ev.stopPropagation();
    close();
  };
  node.append(build(close));
  document.body.append(node);

  // 摆位：先按「贴左下」量一次，再夹回窗口；底下放不下就翻到上面。
  const w = node.offsetWidth;
  const h = node.offsetHeight;
  const left = Math.min(Math.max(at.left, EDGE), Math.max(EDGE, window.innerWidth - w - EDGE));
  let top = at.bottom + GAP;
  if (top + h > window.innerHeight - EDGE) top = Math.max(EDGE, at.top - h - GAP);
  node.style.left = `${left}px`;
  node.style.top = `${top}px`;

  // 捕获阶段听：回答里的图与卡片自己也会处理点击，别被它们的 stopPropagation 吞掉。
  document.addEventListener("mousedown", onDown, true);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("scroll", close, true);
  window.addEventListener("resize", close);
  return close;
}

/** 点一处标记（或点划线）之后那两颗：取消它 / 拿它接着问。 */
export function openMarkMenu(at: DOMRect, actions: { label: string; run: () => void }[]): void {
  openPopover(at, (close) => {
    const box = el("div", "lp-pop-menu");
    for (const action of actions) {
      const btn = el("button", "lp-pop-item", action.label);
      btn.type = "button";
      btn.onclick = () => {
        close();
        action.run();
      };
      box.append(btn);
    }
    return box;
  });
}

/** 18 档页颜色：每颗一个色块，最后加一个「不标颜色」。 */
export function openPalette(
  at: DOMRect,
  count: number,
  current: number | null,
  onPick: (tone: number | null) => void,
): void {
  openPopover(at, (close) => {
    const box = el("div", "lp-pop-palette");
    for (let tone = 0; tone < count; tone += 1) {
      const swatch = el("button", "lp-swatch has-tone");
      swatch.classList.add(`tone-${tone}`);
      swatch.type = "button";
      swatch.dataset.tone = String(tone);
      swatch.title = tr("第 {n} 档", { n: tone + 1 });
      swatch.setAttribute("aria-label", swatch.title);
      swatch.classList.toggle("on", tone === current);
      swatch.onclick = () => {
        close();
        onPick(tone);
      };
      box.append(swatch);
    }
    const none = el("button", "lp-pop-item lp-swatch-none", tr("不标颜色"));
    none.type = "button";
    none.onclick = () => {
      close();
      onPick(null);
    };
    box.append(none);
    return box;
  });
}
