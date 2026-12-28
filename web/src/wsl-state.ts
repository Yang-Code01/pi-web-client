/**
 * WSL 开关的状态与拨杆（#1165）：附件弹层和文件管理器共用同一颗开关。
 *
 * 状态按浏览器记在 localStorage（默认关），不存桥配置；关着时目录请求不带 `wsl=1`，
 * 桥也不会去调 wsl.exe 或碰 UNC。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { isWslPath } from "./paths.ts";

export const WSL_ON_KEY = "pi.web.wsl";

/** 内存兜底：localStorage 写不进去（隐私模式 / 沙箱）时这一轮的开关状态仍要生效。 */
let memOn: boolean | null = null;

export function isWslOn(): boolean {
  if (memOn !== null) return memOn;
  try {
    memOn = localStorage.getItem(WSL_ON_KEY) === "1";
  } catch {
    memOn = false;
  }
  return memOn;
}

export function setWslOn(on: boolean): void {
  memOn = on;
  try {
    localStorage.setItem(WSL_ON_KEY, on ? "1" : "0");
  } catch {
    // 隐私模式 / 沙箱里存不下：内存值照样生效，刷新后回到默认关。
  }
}

/** #1169：WSL 开关关着时，记着的 `wsl://` 目录不该被列进「最近」（列表过滤）。 */
export function visibleRecent(paths: string[]): string[] {
  return isWslOn() ? paths : paths.filter((p) => !isWslPath(p));
}

/**
 * #1169：重开面板时记住的 WSL 起始目录（文件管理器 pi.fsDir / 附件弹层记忆）在开关关着时不静默进入，
 * 退回「此电脑」；开着或不是 WSL 路径就原样返回。
 */
export function startWithoutDisabledWsl(start: string): string {
  return !isWslOn() && isWslPath(start) ? "" : start;
}

/** 拨杆外观按当前 localStorage 状态重画：跳转框「打开并进入」直接改状态后用它同步。 */
export function syncWslSwitch(button: HTMLButtonElement): void {
  const on = isWslOn();
  button.setAttribute("aria-checked", String(on));
  button.classList.toggle("on", on);
}

/** 工具条右侧的「WSL」拨杆（role=switch），点一下翻转状态并回调。 */
export function createWslSwitch(onChange: (on: boolean) => void): HTMLButtonElement {
  const button = el("button", "wsl-switch");
  button.type = "button";
  button.setAttribute("role", "switch");
  button.setAttribute("aria-label", tr("WSL 开关"));
  button.title = tr("默认关闭；打开后才调用 wsl.exe 列出发行版");
  button.append(el("span", "lab", "WSL"), el("span", "sw"));
  button.onclick = () => {
    const next = !isWslOn();
    setWslOn(next);
    syncWslSwitch(button);
    onChange(next);
  };
  syncWslSwitch(button);
  return button;
}
