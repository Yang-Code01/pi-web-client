/**
 * 两三颗按钮的小弹窗（原来是各处自己拼遮罩，或者干脆用原生 `confirm()`）。
 *
 * 版式沿用 `.choose` 那套（alert 形：遮罩 + 实心 `--panel` + 12px 圆角 + `--mac-shadow-window`），
 * 挂在 `#app` 里跟着外观「字号」缩放。Esc / 点遮罩外都不算「确定」；Enter 走主按钮 —— 原生
 * `confirm()` 就是这个手感，换成自家弹窗之后也别丢。
 *
 * 只放「一句话 + 两三个按钮」：要摊开收件人 / 文件清单那种，走各自的面板，别塞进这里。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { escapeTopLayer, markSurface, mountOverlay, pushEscLayer, retireOverlay } from "./modal.ts";

export interface ChooseButton {
  id: string;
  label: string;
  /** 主按钮（`.btn.primary`）；Enter 落在它身上。 */
  primary?: boolean;
  danger?: boolean;
}

/**
 * 弹一个小框，返回被点的 id；Esc / 关掉都返回 `"cancel"`。
 * `body` 是标题下面那段说明（可以有多行），不传就只有一行标题。
 */
export function askChoice(title: string, buttons: ChooseButton[], body?: string, details = false): Promise<string> {
  return new Promise((resolve) => {
    // dialog-geom: 不装抓手 —— alert 形的小确认框，几行字
    const back = markSurface(el("div", "choose-back"), "window", { enter: "alert" });
    const box = el("div", details ? "choose choose-details" : "choose");
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-label", title);
    box.append(el("div", "choose-title", title));
    if (body) box.append(el("div", "choose-note", body));

    const row = el("div", "choose-row");
    const btns: HTMLButtonElement[] = [];
    let settled = false;
    const done = (id: string): void => {
      if (settled) return;
      settled = true;
      window.removeEventListener("keydown", onWinKey, true);
      untrap();
      retireOverlay(back);
      resolve(id);
    };
    for (const b of buttons) {
      const btn = el("button", `btn${b.primary ? " primary" : ""}${b.danger ? " danger" : ""}`, b.label);
      btn.type = "button";
      btn.onclick = () => done(b.id);
      btns.push(btn);
      row.append(btn);
    }
    /**
     * Esc / Tab / Enter 在 `window` 捕获阶段截住并停掉传播（D531）：底下的浮层（热部署面板
     * `hotdeploy.ts:163` 在 document 上、模态窗外壳 `modalshell.ts:115` 在 window 上）各自也有捕获
     * 监听，注册得比这里早的会先抢走 Esc、把自己关掉。原生 `confirm()` 阻塞 JS 时没人抢，换成自家
     * 小框之后就得自己占住最上层（2026-12-05 实测热部署面板按 Esc 会连同面板一起消失）。
     * Esc 走 `escapeTopLayer()` 而不是直接 done：内网通 iframe 转发过来的 Esc 也走同一张弹层栈。
     */
    const onWinKey = (ev: KeyboardEvent): void => {
      if (ev.isComposing || settled) return;
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        if (!escapeTopLayer(ev)) done("cancel");
        return;
      }
      if (ev.key === "Tab") {
        // alert 形的小框也把 Tab 关在自己里面：挂上 `aria-modal` 却说 Tab 能跑到背景去，读屏那边就是骗人。
        ev.preventDefault();
        ev.stopPropagation();
        const live = btns.filter((btn) => btn.isConnected);
        const at = live.indexOf(document.activeElement as HTMLButtonElement);
        const next = at < 0 ? -1 : ev.shiftKey ? at - 1 : at + 1;
        live[(next + live.length) % live.length]?.focus();
        return;
      }
      if (ev.key !== "Enter") return;
      // 焦点在框里的按钮上：交给按钮自己（原生按钮的 Enter 就是点击），别把「取消」按成「确定」。
      if (ev.target instanceof Node && row.contains(ev.target)) return;
      ev.preventDefault();
      ev.stopPropagation();
      const at = buttons.findIndex((b) => b.primary);
      done(buttons[at >= 0 ? at : 0].id);
    };
    const untrap = pushEscLayer({ el: back, onEsc: () => done("cancel") });
    window.addEventListener("keydown", onWinKey, true);

    box.append(row);
    back.append(box);
    mountOverlay(back);
    const first = buttons.findIndex((b) => b.primary);
    btns[first >= 0 ? first : 0]?.focus();
  });
}

export interface ConfirmOpts {
  /** 一句话问完的事，也是读屏念的那句。 */
  title: string;
  /** 标题下面补的说明；原因、影响、会发生什么。 */
  body?: string;
  /** 确定按钮上的字，默认「确定」。 */
  ok?: string;
  /** 取消按钮上的字，默认「取消」。 */
  cancel?: string;
  /** 点了会丢东西 / 停东西：确定按钮走 danger 色。 */
  danger?: boolean;
}

/** 原生 `confirm()` 的替身：确定 `true`，取消 / Esc `false`。 */
export async function askConfirm(opts: ConfirmOpts): Promise<boolean> {
  const id = await askChoice(
    opts.title,
    [
      { id: "ok", label: opts.ok ?? tr("确定"), primary: true, danger: opts.danger },
      { id: "cancel", label: opts.cancel ?? tr("取消") },
    ],
    opts.body,
  );
  return id === "ok";
}
