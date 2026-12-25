/**
 * 设置 → 外观 → 工作区 子页的面板构建（布局 chip、标签行名额、弹窗缩放开关）。
 * 从 `display-sheet.ts` 拆出，避免巨石文件继续涨行数；`wsPane` 交给调用方存着供标签名额刷新复用。
 */
import { activeLayout, type LayoutId, LAYOUTS, layoutSupported } from "./layout.ts";
import { savePrefs, type Prefs } from "./prefs.ts";
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { stRow } from "./st-kit.ts";
import { mountDialogZoomRow } from "./dialog-zoom-setting.ts";

/** 每颗布局 chip 的 46×30 纯 CSS 小示意图（离线可开，不引图片）。 */
function layoutDemo(id: LayoutId): HTMLElement {
  const box = el("span", `layout-demo layout-${id}`);
  box.setAttribute("aria-hidden", "true");
  const bar = (cls: string, cells = 0): HTMLElement => {
    const node = el("span", cls);
    for (let i = 0; i < cells; i += 1) node.append(el("span", "ld-cell"));
    box.append(node);
    return node;
  };
  bar("ld-top");
  if (id === "a") {
    bar("ld-row ld-row-tabs", 3);
    bar("ld-row ld-row-chips", 4);
    bar("ld-body");
  } else if (id === "b") {
    bar("ld-row ld-row-one", 4);
    bar("ld-body");
  } else if (id === "c") {
    bar("ld-rail", 3);
    bar("ld-body-wide");
  } else {
    bar("ld-icons", 4);
    for (let i = 0; i < 3; i += 1) box.append(el("span", "ld-line"));
    bar("ld-body-wide");
  }
  return box;
}

export interface LayoutPaneHost {
  prefs: Prefs;
  applyPrefs(): void;
}

export function mountDisplayLayoutPane(
  panel: HTMLElement,
  host: LayoutPaneHost,
  hooks: { paintWsTabs: () => void; paintLookCards: () => void },
): HTMLElement {
  const layoutChips = el("div", "chips layout-chips");
  const shown = activeLayout(host.prefs);
  for (const { id, label } of LAYOUTS) {
    const supported = layoutSupported(id);
    const chip = el("button", `chip layout-chip${shown === id ? " on" : ""}${supported ? "" : " off"}`);
    chip.dataset.layout = id;
    chip.append(layoutDemo(id), el("span", "layout-chip-label", tr(label)));
    if (supported) {
      chip.title = tr(label);
      chip.onclick = () => {
        host.prefs = { ...host.prefs, layout: id };
        savePrefs(host.prefs);
        host.applyPrefs();
        for (const other of layoutChips.querySelectorAll(".chip")) other.classList.toggle("on", other === chip);
      };
    } else {
      chip.disabled = true;
      chip.title = tr("{p1}：下一步补上", { p1: tr(label) });
      chip.setAttribute("aria-label", chip.title);
    }
    layoutChips.append(chip);
  }
  const layoutRow = stRow(tr("工作区布局"), tr("会话列表、对话与侧栏怎么摆；灰的几种还没做好"), layoutChips);
  layoutRow.classList.add("wide");
  panel.append(layoutRow);

  const wsPane = el("div", "ws-tabs-pane");
  const wsRow = stRow(tr("标签行"), tr("存在桥上：换浏览器打开还是同一套"), wsPane);
  wsRow.classList.add("wide");
  panel.append(wsRow);
  hooks.paintWsTabs();

  mountDialogZoomRow(panel, { ...host, paintLookCards: hooks.paintLookCards });
  return wsPane;
}
