/**
 * 台前调度的设置（D499）：缩略图大小、动画速度、倾斜角度、说明行里显示什么。
 *
 * 只是左栏的一种画法，不进 `pi.prefs`（那张表有自己的读写与「恢复默认」）：单独一个 `localStorage` 键，
 * 读的时候逐项校验，乱值回默认。面板是条上方 ⚙ 打开的小浮层，改一项立刻生效（`onChange`）。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";

export type StageSpeed = "off" | "fast" | "normal" | "slow";

export interface StagePrefs {
  /** 缩略图宽（布局 px），高按中栏的宽高比算。 */
  size: number;
  speed: StageSpeed;
  /** 倾斜角度（度）：0 = 不倾斜。 */
  tilt: number;
  /** 说明行里的「几分钟前」。 */
  ago: boolean;
  /** 卡片左下角的工作区图标。 */
  icon: boolean;
}

export const STAGE_DEFAULTS: StagePrefs = { size: 150, speed: "normal", tilt: 26, ago: true, icon: true };
export const SIZE_MIN = 90;
export const SIZE_MAX = 260;
export const TILT_MAX = 40;
/** 换台飞行与条目换位的时长：关 = 0（直接换，不飞）。 */
export const SPEED_MS: Record<StageSpeed, number> = { off: 0, fast: 300, normal: 480, slow: 800 };
const SPEEDS: [StageSpeed, string][] = [
  ["off", "关"],
  ["fast", "快"],
  ["normal", "标准"],
  ["slow", "慢"],
];
const KEY = "pi.stage.prefs";

const clamp = (v: unknown, lo: number, hi: number, dflt: number): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.round(Math.min(hi, Math.max(lo, v))) : dflt;

export function readStagePrefs(): StagePrefs {
  let raw: Partial<Record<keyof StagePrefs, unknown>> = {};
  try {
    raw = (JSON.parse(localStorage.getItem(KEY) ?? "{}") as typeof raw | null) ?? {};
  } catch {
    raw = {};
  }
  const d = STAGE_DEFAULTS;
  const speed = SPEEDS.some(([k]) => k === raw.speed) ? (raw.speed as StageSpeed) : d.speed;
  return {
    size: clamp(raw.size, SIZE_MIN, SIZE_MAX, d.size),
    speed,
    tilt: clamp(raw.tilt, 0, TILT_MAX, d.tilt),
    ago: typeof raw.ago === "boolean" ? raw.ago : d.ago,
    icon: typeof raw.icon === "boolean" ? raw.icon : d.icon,
  };
}

function save(p: StagePrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    // 隐私模式 / 存满：这次只在内存里生效
    return;
  }
}

function slider(
  label: string,
  min: number,
  max: number,
  step: number,
  unit: string,
): {
  row: HTMLElement;
  input: HTMLInputElement;
  sync: (v: number) => void;
} {
  const row = el("label", "stage-set-row");
  const input = el("input");
  Object.assign(input, { type: "range", min: String(min), max: String(max), step: String(step) });
  const out = el("span", "stage-set-val");
  row.append(el("span", "stage-set-label", label), input, out);
  const sync = (v: number) => {
    input.value = String(v);
    out.textContent = `${v}${unit}`;
  };
  return { row, input, sync };
}

function toggle(label: string): { row: HTMLElement; input: HTMLInputElement } {
  const row = el("label", "stage-set-row stage-set-check");
  const input = el("input");
  input.type = "checkbox";
  row.append(input, el("span", "stage-set-label", label));
  return { row, input };
}

/**
 * ⚙ 按钮 + 浮层。`get` 取当前值，`onChange` 收到改好的整份（已经存好了）。
 * 点外面 / Esc 收起；键盘能走完所有控件。
 */
export function stageSettings(get: () => StagePrefs, onChange: (p: StagePrefs) => void): HTMLElement {
  const head = el("div", "stage-head");
  const btn = el("button", "stage-gear", tr("设置"));
  btn.type = "button";
  btn.title = tr("台前调度设置：缩略图大小、动画速度、倾斜角度");
  btn.setAttribute("aria-haspopup", "dialog");
  btn.setAttribute("aria-expanded", "false");
  const pop = el("div", "stage-pop");
  pop.hidden = true;
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", tr("台前调度设置"));

  const size = slider(tr("缩略图大小"), SIZE_MIN, SIZE_MAX, 10, "px");
  const tilt = slider(tr("倾斜角度"), 0, TILT_MAX, 1, "°");
  const speedRow = el("div", "stage-set-row");
  const seg = el("div", "stage-seg");
  seg.setAttribute("role", "radiogroup");
  speedRow.append(el("span", "stage-set-label", tr("动画速度")), seg);
  const ago = toggle(tr("显示最后活跃时间"));
  const icon = toggle(tr("显示工作区图标"));
  const reset = el("button", "stage-set-reset", tr("恢复默认"));
  reset.type = "button";
  pop.append(size.row, speedRow, tilt.row, ago.row, icon.row, reset);

  const set = (patch: Partial<StagePrefs>) => {
    const next = { ...get(), ...patch };
    save(next);
    onChange(next);
    paint();
  };
  const segBtns = SPEEDS.map(([k, label]) => {
    const b = el("button", "", tr(label));
    b.type = "button";
    b.setAttribute("role", "radio");
    b.onclick = () => set({ speed: k });
    seg.append(b);
    return [k, b] as const;
  });
  const paint = () => {
    const p = get();
    size.sync(p.size);
    tilt.sync(p.tilt);
    ago.input.checked = p.ago;
    icon.input.checked = p.icon;
    for (const [k, b] of segBtns) b.setAttribute("aria-checked", String(k === p.speed));
  };
  size.input.oninput = () => set({ size: Number(size.input.value) });
  tilt.input.oninput = () => set({ tilt: Number(tilt.input.value) });
  ago.input.onchange = () => set({ ago: ago.input.checked });
  icon.input.onchange = () => set({ icon: icon.input.checked });
  reset.onclick = () => set({ ...STAGE_DEFAULTS });

  const close = () => {
    pop.hidden = true;
    btn.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("keydown", esc, true);
  };
  const outside = (ev: Event) => {
    if (!head.contains(ev.target as Node)) close();
  };
  const esc = (ev: KeyboardEvent) => {
    if (ev.key !== "Escape") return;
    ev.stopPropagation();
    close();
    btn.focus();
  };
  btn.onclick = () => {
    if (!pop.hidden) return close();
    paint();
    pop.hidden = false;
    btn.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", esc, true);
  };
  head.append(btn, pop);
  return head;
}
