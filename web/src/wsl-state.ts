/**
 * WSL 开关的状态与拨杆（#1165）：附件弹层和文件管理器共用同一颗开关。
 *
 * 状态按浏览器记在 localStorage（默认关），不存桥配置；关着时目录请求不带 `wsl=1`，
 * 桥也不会去调 wsl.exe 或碰 UNC。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";

export const WSL_ON_KEY = "pi.web.wsl";

export function isWslOn(): boolean {
  try {
    return localStorage.getItem(WSL_ON_KEY) === "1";
  } catch {
    return false;
  }
}

export function setWslOn(on: boolean): void {
  try {
    localStorage.setItem(WSL_ON_KEY, on ? "1" : "0");
  } catch {
    // 隐私模式 / 沙箱里存不下：这一次照样生效，刷新后回到默认关。
  }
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
