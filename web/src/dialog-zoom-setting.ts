/**
 * 「弹窗从触发按钮缩放展开 / 关闭缩回按钮」的设置开关（D632）。
 *
 * 开关放在 设置 → 外观 → 工作区，写进 `pi.prefs.dialogZoom`（**默认开**），存在本地设备上。
 * 开关开关切换时立即落盘、同步到 `<html data-dialog-zoom>` 并重画设置面板卡片，不动主界面其它结构。
 */
import { tr } from "./i18n/index.ts";
import { savePrefs, type Prefs } from "./prefs.ts";
import { stRow, stSwitch } from "./st-kit.ts";
import { paintDialogZoom } from "./theme.ts";
import { createEl as el } from "./chat.ts";

export interface DialogZoomSettingHost {
  prefs: Prefs;
  applyPrefs(): void;
}

/** 拼好开关行挂进「外观 → 工作区」面板。 */
export function mountDialogZoomRow(panel: HTMLElement, host: DialogZoomSettingHost, paintLookCards: () => void): void {
  const box = el("input", "");
  box.dataset.setting = "dialogZoom";
  box.checked = host.prefs.dialogZoom;
  box.onchange = () => {
    host.prefs = { ...host.prefs, dialogZoom: box.checked, dialogZoomSet: true };
    savePrefs(host.prefs);
    paintDialogZoom(box.checked);
    host.applyPrefs();
    paintLookCards();
  };
  const row = stRow(
    tr("弹窗从触发按钮弹出"),
    tr("默认开。开启后打开弹窗从点击的按钮处缩放展开、关闭缩回按钮；关闭时保持从上方落下的原版动效"),
    stSwitch(box),
  );
  row.classList.add("wide");
  panel.append(row);
}

/** 工作区子页顶部状态卡里的「弹窗缩放动效」一项。 */
export function dialogZoomCard(prefs: Prefs): { label: string; value: string; sub: string } {
  return {
    label: tr("弹窗缩放动效"),
    value: prefs.dialogZoom ? tr("开") : tr("关"),
    sub: prefs.dialogZoom ? tr("从触发按钮弹出与缩回") : tr("原版下落入场"),
  };
}
