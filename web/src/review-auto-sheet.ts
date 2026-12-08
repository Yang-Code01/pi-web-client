/**
 * 「自动评审」设置浮层怎么开：把面板字段换成 `AutoSettingsSheet` 的构造参数。
 *
 * 拆出来只为体积（`review-panel.ts` 压着预算）：这里只拼参数、挂几何，
 * 保存 / 开跑仍由面板决定（编辑模式发 update、新建走 startAutoReview）。
 */
import { attachWindowGeom } from "./dialoggeom.ts";
import {
  AutoSettingsSheet,
  type AutoModelRef,
  type AutoSettingsValues,
  type AutoStateView,
  convClean,
} from "./reviewauto.ts";
import type { AutoConventionsView } from "./reviewauto.ts";

/** 编辑模式从当前这条起手；新建时模型与轮数接上一次，约定只按这个仓库取。 */
export function autoSheetValues(
  live: AutoStateView | null,
  editing: boolean,
  prev: AutoSettingsValues | null,
  conv: AutoConventionsView,
): AutoSettingsValues {
  if (editing && live) {
    return {
      models: { a: { ...live.config.models.a }, b: { ...live.config.models.b } },
      maxRounds: live.config.maxRounds,
      autoMerge: live.config.autoMerge,
      // 编辑模式跟的是这条自己的约定（跑起来之后不能再改，这里只是把它显示成灰的）。
      conv: convClean(live.config.conv),
    };
  }
  return {
    models: prev?.models ?? { a: { provider: "", model: "", label: "" }, b: { provider: "", model: "", label: "" } },
    maxRounds: prev?.maxRounds ?? 0,
    autoMerge: Boolean(prev?.autoMerge),
    conv,
  };
}

export interface AutoSheetSpec {
  editing: boolean;
  last: AutoSettingsValues;
  where: string;
  canMerge: boolean;
  defaultModel: AutoModelRef | null;
  /** 绝对路径的布局模板要靠它判「是不是建在主检出里面」。 */
  repoRoot: string;
  /** 新建一条时不要继承旧轮号。 */
  cur: number;
  onPick: (slot: "a" | "b", choose: (m: { provider: string; id: string; name: string }) => void) => void;
  onSave: (values: AutoSettingsValues, sheet: AutoSettingsSheet) => void;
  onClose: () => void;
}

export function openAutoSheet(spec: AutoSheetSpec): AutoSettingsSheet {
  const sheet = new AutoSettingsSheet({
    defaultModel: spec.defaultModel,
    last: spec.last,
    where: spec.where,
    canMerge: spec.canMerge,
    repoRoot: spec.repoRoot,
    mode: spec.editing ? "edit" : "start",
    cur: spec.cur,
    onPick: (slot) =>
      spec.onPick(slot, (m) => sheet.setModel(slot, { provider: m.provider, model: m.id, label: m.name })),
    onStart: (values) => spec.onSave(values, sheet),
  });
  sheet.onClose = spec.onClose;
  // #755：窗口几何在这里接（`reviewauto.ts` 要能在 node 下加载，顶层不 import DOM 模块）。
  sheet.mount(document.getElementById("app") ?? document.body, (back, panel) =>
    attachWindowGeom("auto-review", { back, panel, min: [560, 420] }),
  );
  return sheet;
}
