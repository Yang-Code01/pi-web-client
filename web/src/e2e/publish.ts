/**
 * 把用例发到局域网市场（D561）：一条，或一整组。
 *
 * 走的是技能那条一键发布路径（`market.publish` + `source.kind: "e2e"`），不另开一套广播：
 * 协议、裁决、字节来源全是市场那一套，桥侧只多一个「装到用例库自己的目录」的分派。
 *
 * 为什么是「发这一条 / 发整组」两颗按钮、而不是勾选框多选（D561 原文写「多选」）：组本来就是
 * 发布单位（D560 一条只属一个组），而中栏每一行是 `<button>`，改成「先勾选再发布」会让「点开看」
 * 与「勾上要发」挤在同一个目标上。记在 D565。
 */
import { createEl as el } from "../chat.ts";
import { tr } from "../i18n/index.ts";
import type { E2eHost } from "./panel.ts";

export interface E2ePublishTarget {
  group: string;
  name: string;
}

/**
 * 发出发布请求：一次批量帧。
 * 桥那边一条用例一个市场条目，但只走**一次**口令闸、只回一包 —— 以前页面循环里一发一条，
 * 口令窗口没开时会收到 N 个 need-stepup 与 N 条通知，页面却先弹了「已发布」。
 */
export function publishCases(host: E2eHost, cases: E2ePublishTarget[]): void {
  if (!cases.length) return;
  host.send({ type: "e2e.publish", group: cases[0].group, names: cases.map((c) => c.name) });
  host.flash(tr("正在发布 {p1} 条用例：结果看「插件与 MCP → 局域网市场」", { p1: cases.length }));
}

/** 桥的回包：成功不打扰，失败的那几条说清楚为什么。 */
export function onPublished(host: E2eHost, raw: unknown): void {
  const msg = (raw ?? {}) as { total?: number; failed?: { name?: string; error?: string }[] };
  const failed = Array.isArray(msg.failed) ? msg.failed : [];
  const total = Number(msg.total) || 0;
  if (!failed.length) {
    host.flash(tr("已发布 {p1} 条用例", { p1: total }));
    return;
  }
  const head = failed
    .slice(0, 3)
    .map((f) => `${f.name ?? ""} - ${f.error ?? ""}`)
    .join("; ");
  host.flash(tr("{p1} 条发布失败：{p2}", { p1: failed.length, p2: head }), true);
}

/** 右栏标题行的「发布」：只发当前这一条。 */
export function publishOneButton(host: E2eHost, one: E2ePublishTarget): HTMLButtonElement {
  const btn = el("button", "btn ghost", tr("发布"));
  btn.type = "button";
  btn.title = tr("把这条用例发到局域网市场（别人装了会进他们自己的用例库）");
  btn.onclick = () => publishCases(host, [one]);
  return btn;
}

/** 中栏底部的「发布整组」：一条一条发，组里有几条就几个市场条目。 */
export function publishGroupButton(host: E2eHost, group: string, names: string[]): HTMLElement {
  const wrap = el("div", "e2e-publish-foot");
  const btn = el("button", "btn", tr("发布整组（{p1} 条）", { p1: names.length }));
  btn.type = "button";
  btn.disabled = !names.length;
  btn.title = tr("把这一组的每一条都发到局域网市场；已发布过的会加一个版本号");
  btn.onclick = () =>
    publishCases(
      host,
      names.map((name) => ({ group, name })),
    );
  wrap.append(btn);
  return wrap;
}
