import { paintAttendance } from "./attendance.ts";
import { paintMeal } from "./sys-meal.ts";
import { paintRms } from "./sys-rms.ts";
import type { SysSection } from "./sysmanage-types.ts";

/** 自己管数据、画、清理的分区（`SYS_CUSTOM`）各自的入口。 */
export function paintCustom(section: SysSection, pane: HTMLElement): { dispose: () => void; refresh: () => void } {
  if (section === "rms") return paintRms(pane);
  return section === "meal" ? paintMeal(pane) : paintAttendance(pane);
}
