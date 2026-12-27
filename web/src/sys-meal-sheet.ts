/**
 * 订餐分区的 macOS 小窗：账号设置、提交前确认。
 *
 * 跟 `confirm.ts` 同一套外壳与键盘约定：挂在 `#app` 里跟着外观「字号」缩放，
 * Esc / Tab / Enter 在 window 捕获阶段截住（别把底下的本机管理窗一起关掉）。
 */
import { createEl as el } from "./chat.ts";
import { errText, tr } from "./i18n/index.ts";
import { icon } from "./icons.ts";
import { escapeTopLayer, markSurface, mountOverlay, pushEscLayer, retireOverlay } from "./modal.ts";
import { button, input, postMeal, type MealStatus } from "./sys-meal-setup.ts";

interface SheetHandle {
  box: HTMLElement;
  body: HTMLElement;
  row: HTMLElement;
  close(): void;
}

/** 画一个 alert 形小窗并接管 Esc / Tab / Enter；`canClose` 为 false 时不许 Esc / 取消关窗。 */
function openSheet(
  title: string,
  onClose: () => void,
  canClose: () => boolean = () => true,
  onEnter?: (ev: KeyboardEvent) => void,
): SheetHandle {
  // dialog-geom: 不装抓手 —— alert 形的小确认框，几行字
  const back = markSurface(el("div", "meal-sheet-back"), "window", { enter: "alert" });
  const box = el("div", "meal-sheet");
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-label", title);
  const body = el("div", "meal-sheet__body");
  const row = el("div", "meal-sheet__row");
  let closed = false;
  const close = (): void => {
    if (closed || !canClose()) return;
    closed = true;
    window.removeEventListener("keydown", onWinKey, true);
    untrap();
    retireOverlay(back);
    onClose();
  };
  const onWinKey = (ev: KeyboardEvent): void => {
    if (ev.isComposing || closed) return;
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      if (!escapeTopLayer(ev)) close();
      return;
    }
    if (ev.key === "Tab") {
      ev.preventDefault();
      ev.stopPropagation();
      const live = [...box.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled)")];
      const at = live.indexOf(document.activeElement as HTMLElement);
      let next = 0;
      if (at >= 0) next = ev.shiftKey ? at - 1 : at + 1;
      live[(next + live.length) % live.length]?.focus();
      return;
    }
    if (ev.key === "Enter" && onEnter && !(ev.target instanceof HTMLButtonElement)) {
      ev.preventDefault();
      ev.stopPropagation();
      onEnter(ev);
    }
  };
  const untrap = pushEscLayer({ el: back, onEsc: close });
  window.addEventListener("keydown", onWinKey, true);
  box.append(body, row);
  back.append(box);
  mountOverlay(back);
  return { box, body, row, close };
}

function sheetHead(title: string, sub: string, iconName: "calendar" | "gear"): HTMLElement {
  const head = el("div", "meal-sheet__head");
  const badge = el("span", "meal-sheet__icon");
  badge.append(icon(iconName, { size: 20 }));
  const text = el("div", "meal-sheet__titles");
  text.append(el("div", "meal-sheet__title", title), el("div", "meal-sheet__sub", sub));
  head.append(badge, text);
  return head;
}

// ---------------------------------------------------------------- 账号设置

export interface MealSetupSheetOpts {
  status: MealStatus | null;
  /** 登录并保存成功（窗已关掉之后回调）。 */
  saved(status: MealStatus): void;
  /** 用户取消（仅已配置过账号时出现「取消」时可能触发）。 */
  cancelled(): void;
}

/** 账号设置小窗：登录失败的原因画在窗里（不丢到被遮罩盖住的背景提示条）。 */
export function openMealSetupSheet(opts: MealSetupSheetOpts): () => void {
  const st = opts.status;
  const canCancel = Boolean(st?.userCode && st.hasPassword);
  let saving = false;
  let done = false;
  const form = el("form", "meal-sheet__form");
  form.id = "meal-setup-form";
  const url = fieldInput("text", st?.url ?? "");
  const userCode = fieldInput("text", st?.userCode ?? "");
  const password = fieldInput("password", "");
  // 与 RMS 分区同口径：别让浏览器把本站口令填进来。
  password.autocomplete = "new-password";
  if (st?.hasPassword) password.placeholder = tr("密码已存；留空表示不改");
  const error = el("div", "meal-sheet__error");
  error.hidden = true;
  const note = el("div", "meal-sheet__note");
  note.append(icon("lock", { size: 14 }), el("span", "", tr("密码只存在这台电脑上，只用来登录订餐系统。")));
  form.append(
    fieldWrap(tr("MCP 地址"), url),
    fieldWrap(tr("工号"), userCode),
    fieldWrap(tr("密码"), password),
    note,
    error,
  );

  const handle = openSheet(
    tr("账号设置"),
    () => {
      if (!done) opts.cancelled();
    },
    () => !saving,
    () => form.requestSubmit(),
  );
  handle.body.append(sheetHead(tr("账号设置"), tr("先登录验证，成功后才保存到这台电脑。"), "gear"), form);

  const cancel = button("btn", tr("取消"));
  cancel.onclick = () => handle.close();
  const save = button("btn primary", tr("保存并登录"));
  save.type = "submit";
  save.setAttribute("form", form.id);
  if (canCancel) handle.row.append(cancel);
  handle.row.append(save);

  form.onsubmit = async (ev) => {
    ev.preventDefault();
    if (saving) return;
    saving = true;
    save.disabled = true;
    cancel.disabled = true;
    url.disabled = userCode.disabled = password.disabled = true;
    save.textContent = tr("登录中…");
    error.hidden = true;
    try {
      const body = { url: url.value, userCode: userCode.value, password: password.value };
      const next = await postMeal<MealStatus>("config", body);
      saving = false;
      done = true;
      handle.close();
      opts.saved(next);
    } catch (err) {
      error.textContent = errText(err);
      error.hidden = false;
      saving = false;
      save.disabled = false;
      cancel.disabled = false;
      url.disabled = userCode.disabled = password.disabled = false;
      save.textContent = tr("保存并登录");
    }
  };
  queueMicrotask(() => (userCode.value ? password : userCode).focus());
  return () => {
    done = true;
    saving = false;
    handle.close();
  };
}

function fieldInput(type: "text" | "password", value: string): HTMLInputElement {
  const node = input(type, value);
  node.classList.add("meal-input");
  return node;
}

function fieldWrap(label: string, node: HTMLInputElement): HTMLElement {
  const wrap = el("label", "meal-field");
  wrap.append(el("span", "meal-field__label", label), node);
  return wrap;
}

// ---------------------------------------------------------------- 提交确认

export interface MealSubmitSummary {
  add: string[];
  drop: string[];
}

/** 提交前二次确认：分组列出新增与取消的日期，确认返回 true。 */
export function confirmMealSubmit(summary: MealSubmitSummary): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      handle.close();
      resolve(ok);
    };
    const handle = openSheet(
      tr("确认订餐"),
      () => finish(false),
      () => true,
      () => finish(true),
    );
    handle.body.append(
      sheetHead(tr("确认订餐"), tr("本次提交，将产生下列的更新变化，请确认。"), "calendar"),
      ...[
        changeGroup(tr("新增订餐：{p1} 天", { p1: summary.add.length }), summary.add, "add"),
        changeGroup(tr("取消订餐：{p1} 天", { p1: summary.drop.length }), summary.drop, "drop"),
      ].filter((n): n is HTMLElement => n !== null),
    );
    const cancel = button("btn", tr("取消"));
    cancel.onclick = () => finish(false);
    const ok = button("btn primary", tr("确认提交"));
    ok.onclick = () => finish(true);
    handle.row.append(cancel, ok);
    ok.focus();
  });
}

function changeGroup(label: string, dates: string[], tone: "add" | "drop"): HTMLElement | null {
  if (!dates.length) return null;
  const group = el("div", "meal-diff");
  group.dataset.tone = tone;
  group.append(el("div", "meal-diff__label", label));
  const chips = el("div", "meal-diff__chips");
  for (const d of dates) chips.append(el("span", "meal-diff__chip", d.slice(5).replace("-", "/")));
  group.append(chips);
  return group;
}
