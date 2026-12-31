/**
 * 设置 → 全局与项目 的「默认模型」行控件：不再是内联下拉，而是主页面同一扇
 * 「模型与思考」窗（model-sheet）。点「挑模型」开那扇窗；确认时把 provider/id
 * 写回设置草稿（defaultProvider + defaultModel，仍要点「保存」才落盘）。
 *
 * 窗以**子层**压在设置页上（sheet-host 的 mountSubLayer）：设置页不拆也不重搭，
 * Esc / 关闭只收子层、露出原样的设置页；确认后设置页就地重画（模型行文字、
 * 「改过」点、保存条），没有重放一遍开窗动画的「重新打开」。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { sameModel, shortModelName, type ModelPick } from "./model-sheet.ts";
import type { ModelInfo } from "./types.ts";

export interface SettingsModelPickHost {
  /** 开模型窗（与主页面模型 chip 同一扇 ModelSheet），以子层压在设置页上。 */
  openModelSheet(opt: ModelPick): void;
  /** 挑完确认后设置页就地重画：模型行换新名字、亮「改过」点、出保存条。 */
  repaintSettings(): void;
}

export interface SettingsModelPickRowOpts {
  /** 草稿值 "provider/id"；空串 = 没设置。非 model 字段那路传进来的是 unknown，这里自己收窄。 */
  current: unknown;
  /** 空值时的灰字（继承全局 / pi 默认是什么）。 */
  empty: string;
  /** 项目未被信任等只读情形：控件禁用。 */
  locked: boolean;
  models: ModelInfo[];
  setDraft: (key: string, value: unknown) => void;
}

export class SettingsModelPick {
  private readonly host: SettingsModelPickHost;

  constructor(host: SettingsModelPickHost) {
    this.host = host;
  }

  /** 「默认模型」行的控件格：挑模型（+ 有值时的清空）。 */
  row(opts: SettingsModelPickRowOpts): HTMLElement {
    const { empty, locked, models, setDraft } = opts;
    const current = typeof opts.current === "string" ? opts.current : "";
    const ctl = el("span", "settings-ctl");
    const at = current.indexOf("/");
    const provider = at > 0 ? current.slice(0, at) : "";
    const id = at > 0 ? current.slice(at + 1) : current;
    const hit = provider && id ? models.find((m) => sameModel(m, { provider, id })) : undefined;
    const pick = el("button", "btn settings-model-pick");
    pick.type = "button";
    pick.textContent = hit ? shortModelName(hit.name) : current || empty || tr("挑一个模型…");
    pick.title = current || tr("点开挑模型");
    pick.disabled = locked;
    pick.onclick = () => this.launch(provider, id, setDraft);
    ctl.append(pick);
    if (current && !locked) {
      const clear = el("button", "btn ghost", tr("清空"));
      clear.type = "button";
      clear.onclick = () => {
        setDraft("defaultProvider", null);
        setDraft("defaultModel", null);
        // 与确认路径同一套：草稿改完就地重画，按钮文字跟着换成空态，不然看着像没清掉。
        this.host.repaintSettings();
      };
      ctl.append(clear);
    }
    return ctl;
  }

  private launch(provider: string, id: string, setDraft: (key: string, value: unknown) => void): void {
    this.host.openModelSheet({
      start: id,
      provider,
      onPick: (m) => {
        setDraft("defaultProvider", m.provider);
        setDraft("defaultModel", m.id);
        this.host.repaintSettings();
      },
    });
  }
}
