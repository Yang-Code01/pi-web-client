/** 订餐分区的账号设置表单，以及订餐页共用的几个小零件。 */
import { req } from "./api.ts";
import { createEl as el } from "./chat.ts";
import { errText, tr } from "./i18n/index.ts";

export interface MealStatus {
  url: string;
  userCode: string;
  hasPassword: boolean;
}

export interface MealSetupHost {
  status: MealStatus | null;
  /** 存好了（登录也成功了）。 */
  saved(status: MealStatus): void;
  cancel(): void;
  fail(text: string): void;
}

export function postMeal<T>(action: string, body: unknown): Promise<T> {
  return req<T>(`/api/sys/meal/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function button(cls: string, text: string): HTMLButtonElement {
  const b = el("button", cls, text);
  b.type = "button";
  return b;
}

export function input(type: "text" | "password" | "date", value: string): HTMLInputElement {
  const node = el("input", "sys-input");
  node.type = type;
  node.value = value;
  node.spellcheck = false;
  return node;
}

function field(label: string, node: HTMLInputElement): HTMLElement {
  const wrap = el("label", "sys-rms-field");
  wrap.append(el("span", "sys-rms-field__label", label), node);
  return wrap;
}

export function mealSetupForm(host: MealSetupHost): HTMLElement {
  const url = input("text", host.status?.url ?? "");
  const userCode = input("text", host.status?.userCode ?? "");
  const password = input("password", "");
  // 与 RMS 分区同口径：别让浏览器把本站口令填进来。
  password.autocomplete = "new-password";
  if (host.status?.hasPassword) password.placeholder = tr("密码已存；留空表示不改");
  const form = el("form", "");
  const fields = el("div", "sys-rms-form");
  fields.append(field(tr("MCP 地址"), url), field(tr("工号"), userCode), field(tr("密码"), password));
  const save = button("btn primary", tr("保存并登录"));
  save.type = "submit";
  const bar = el("div", "sys-toolbar");
  bar.append(save);
  if (host.status?.userCode && host.status.hasPassword) {
    const back = button("btn ghost", tr("取消"));
    back.onclick = () => host.cancel();
    bar.append(back);
  }
  form.append(fields, bar, el("div", "sys-hint", tr("密码只存在这台电脑上，只用来登录订餐系统。")));
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    if (save.disabled) return;
    save.disabled = true;
    save.textContent = tr("登录中…");
    try {
      const body = { url: url.value, userCode: userCode.value, password: password.value };
      host.saved(await postMeal<MealStatus>("config", body));
    } catch (err) {
      host.fail(errText(err));
    } finally {
      save.disabled = false;
      save.textContent = tr("保存并登录");
    }
  };
  return form;
}
