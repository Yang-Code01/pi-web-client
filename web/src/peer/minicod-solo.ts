import { tr } from "../i18n/index.ts";

export interface SoloMapOption {
  id: string;
  name: string;
  cn: string;
}

export interface SoloModeOption {
  id: string;
  limits: number[];
}

export interface SoloStartRequest {
  map: string;
  mode: string;
  limit: number;
  bots: number;
}

export interface SoloCardLabels {
  mapLabel: (m: SoloMapOption) => string;
  modeLabel: (id: string) => string;
}

/**
 * MiniCod 大厅顶部的「人机模式」独立入口卡片：选地图 / 模式 / 人机数量 / 击杀上限，一键开本机对战。
 * 与局域网开房卡片分开，不进入房间列表。
 */
export function fillLimitOptions(
  limitSel: HTMLSelectElement,
  modes: SoloModeOption[],
  modeId: string,
  keepCur = true,
): void {
  const m = modes.find((x) => x.id === modeId) ?? modes[0];
  const cur = keepCur ? Number(limitSel.value) : NaN;
  limitSel.replaceChildren();
  for (const lim of m.limits) {
    const o = document.createElement("option");
    o.value = String(lim);
    o.textContent = `${lim} ${m.id === "climb" ? tr("分上限") : tr("杀上限")}`;
    limitSel.append(o);
  }
  limitSel.value = String(m.limits.includes(cur) ? cur : (m.limits[2] ?? m.limits[1] ?? m.limits[0]));
}

export function buildSoloCard(opts: {
  getMaps: () => SoloMapOption[];
  getModes: () => SoloModeOption[];
  labels: SoloCardLabels;
  onStart: (req: SoloStartRequest) => void;
  makeSelect: (options: { value: string; label: string }[], cls: string) => HTMLSelectElement;
  makeBtn: (label: string, cls: string, run: () => void) => HTMLButtonElement;
}): HTMLElement {
  const card = document.createElement("section");
  card.className = "tk27-solo";
  card.dataset.role = "minicod-solo";

  const head = document.createElement("div");
  head.className = "tk27-solo-head";
  const title = document.createElement("div");
  title.className = "tk27-solo-title";
  title.textContent = tr("人机模式");
  const tag = document.createElement("span");
  tag.className = "tk27-solo-tag";
  tag.textContent = tr("单人 · 人机对战");
  head.append(title, tag);

  const desc = document.createElement("p");
  desc.className = "tk27-solo-desc";
  desc.textContent = tr("不用等人开房，马上和电脑人机房对战。人机由服务器驱动，会巡逻找掩体、瞄准射击并计入比分。");

  const row = document.createElement("div");
  row.className = "tk27-form-row";
  const mapSel = opts.makeSelect(
    opts.getMaps().map((m) => ({ value: m.id, label: opts.labels.mapLabel(m) })),
    "tk27-select tk27-solo-map",
  );
  const modeSel = opts.makeSelect(
    opts.getModes().map((m) => ({ value: m.id, label: opts.labels.modeLabel(m.id) })),
    "tk27-select tk27-solo-mode",
  );
  const botsSel = opts.makeSelect(
    [
      { value: "1", label: tr("1 个人机") },
      { value: "3", label: tr("3 个人机") },
      { value: "5", label: tr("5 个人机") },
      { value: "8", label: tr("8 个人机") },
      { value: "11", label: tr("11 个人机") },
    ],
    "tk27-select tk27-solo-bots",
  );
  botsSel.value = "5";
  const limitSel = opts.makeSelect([], "tk27-select tk27-solo-limit");

  const fillLimits = (keepCur = true): void => fillLimitOptions(limitSel, opts.getModes(), modeSel.value, keepCur);
  fillLimits(false);
  modeSel.addEventListener("change", () => fillLimits(true));

  row.append(mapSel, modeSel, botsSel, limitSel);
  const foot = document.createElement("div");
  foot.className = "tk27-create-foot";
  foot.append(
    opts.makeBtn(tr("开始人机对战"), "tk27-btn pri tk27-solo-start", () => {
      const limit = Number(limitSel.value);
      opts.onStart({
        map: mapSel.value || "switchyard",
        mode: modeSel.value || "ffa",
        limit: Number.isFinite(limit) && limit >= 5 ? limit : 20,
        bots: Math.max(1, Math.min(12, Number(botsSel.value) || 5)),
      });
    }),
  );
  card.append(head, desc, row, foot);
  return card;
}
