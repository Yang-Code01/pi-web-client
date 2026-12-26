/** 订餐分区共用的类型与 HTTP / DOM 小工具；账号设置表单在 `sys-meal-sheet.ts`。 */
import { req } from "./api.ts";
import { createEl as el } from "./chat.ts";

export interface MealStatus {
  url: string;
  userCode: string;
  hasPassword: boolean;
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
