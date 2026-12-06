/**
 * 「需要你」栏最下面那颗天气按钮（#928）。
 *
 * 只在这一栏**空着**的时候出现（没有问卷、没有审批卡）—— 见 `app.ts` 的 `renderQueue`。
 * 按钮上的温度与面板共用同一份缓存：面板每次取到数据就调 `setWeatherDock()`，
 * 所以关掉面板之后那颗温度还是刚才那次的值，不会自己再打一次接口。
 */
import { createEl as el } from "../chat.ts";
import { tr } from "../i18n/index.ts";
import { dockGlyph } from "./icons.ts";

interface DockSample {
  name: string;
  temp: number;
  code: number;
  isDay: number;
}

let sample: DockSample | null = null;
const listeners = new Set<() => void>();

/** 面板取到数据后调它；按钮在页面上就顺手重画。 */
export function setWeatherDock(next: DockSample): void {
  sample = next;
  for (const fn of listeners) fn();
}

/** 那颗按钮。点了开面板；没有数据时只写「天气」。 */
export function weatherDockButton(open: () => void): HTMLButtonElement {
  const btn = el("button", "wx-dock-btn wx");
  btn.type = "button";
  const paint = (): void => {
    btn.innerHTML = "";
    btn.append(el("span", "wx-dock-ico"));
    const ico = btn.firstElementChild;
    if (ico instanceof HTMLElement) ico.innerHTML = dockGlyph(sample?.code ?? 3, sample?.isDay ?? 1);
    if (sample) {
      btn.append(el("span", "wx-temp", `${Math.round(sample.temp)}°`));
      btn.title = tr("{city} · {v}°", { city: sample.name, v: Math.round(sample.temp) });
    }
    btn.append(el("span", "wx-label", tr("天气")));
    btn.setAttribute(
      "aria-label",
      sample ? tr("天气：{city} {v}°", { city: sample.name, v: Math.round(sample.temp) }) : tr("天气"),
    );
  };
  paint();
  listeners.add(paint);
  btn.addEventListener("click", () => open());
  return btn;
}
