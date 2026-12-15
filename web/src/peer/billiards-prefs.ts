import type { BilliardsCameraMode } from "./billiards-scene.ts";

/** 中八 3D 的本机偏好：辅助线 / 音效 / 视角，跟主题一样存 localStorage。 */
export interface BilliardsPrefs {
  guide: boolean;
  sound: boolean;
  camera: BilliardsCameraMode;
}

const KEY = "peer.billiards.prefs";

export function loadBilliardsPrefs(): BilliardsPrefs {
  const fallback: BilliardsPrefs = { guide: true, sound: true, camera: "third" };
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "{}");
    if (typeof raw !== "object" || raw === null) return fallback;
    const o = raw as Record<string, unknown>;
    return {
      guide: typeof o.guide === "boolean" ? o.guide : fallback.guide,
      sound: typeof o.sound === "boolean" ? o.sound : fallback.sound,
      camera: o.camera === "first" ? "first" : "third",
    };
  } catch {
    /* 隐身模式 / 坏 JSON：回到默认值，不影响开局 */
    return fallback;
  }
}

export function saveBilliardsPrefs(p: BilliardsPrefs): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* 隐身模式写不进去，当前会话照常生效 */
  }
}
