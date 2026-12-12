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
import { askChoice } from "../confirm.ts";
import { tr } from "../i18n/index.ts";
import { E2E_DEFAULT_CATS, e2eCatLabel } from "../lan-market-query.ts";
import { pushEscLayer } from "../modal.ts";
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
  // D566：发布前选分类（默认 jira）。分类是条目自己的属性，市场上按它聚合；不选就落到 jira。
  askCategory(host, (category) => {
    host.send({ type: "e2e.publish", group: cases[0].group, names: cases.map((c) => c.name), category });
    host.flash(tr("正在发布 {p1} 条用例：结果看「插件与 MCP → 局域网市场」", { p1: cases.length }));
  });
}

/** 发布 / 上传前选分类：默认 jira，可以选「其他组」，也可以现输一个新的。 */
export function askCategory(host: E2eHost, done: (category: string) => void): void {
  if (document.querySelector(".modal.e2e-cat")) return;
  const modal = el("div", "modal hi e2e-cat");
  const form = el("form");
  const title = el("h2", "", tr("发到哪个分类？"));
  title.style.margin = "0";
  title.style.fontSize = "16px";
  const cats = [...E2E_DEFAULT_CATS];
  const sel = el("select", "ns-input");
  for (const name of cats) sel.append(new Option(e2eCatLabel(name), name));
  sel.append(new Option(tr("＋ 新建分类…"), "__new"));
  const input = el("input", "ns-input");
  input.placeholder = tr("新分类的名字");
  input.style.display = "none";
  sel.onchange = () => {
    const isNew = sel.value === "__new";
    input.style.display = isNew ? "" : "none";
    if (isNew) input.focus();
  };
  const err = el("div", "settings-hint err");
  const cancel = el("button", "btn", tr("取消"));
  cancel.type = "button";
  cancel.onclick = () => modal.remove();
  const go = el("button", "btn primary", tr("发布"));
  go.type = "submit";
  const foot = el("div", "settings-foot");
  foot.append(err, el("span", "spacer"), cancel, go);
  form.append(
    title,
    el(
      "div",
      "settings-hint",
      tr("分类决定别人在「局域网市场 → 回归用例」里在哪一格看到它。默认 jira；不是票号就选其他组。"),
    ),
    sel,
    input,
    foot,
  );
  form.onsubmit = (ev) => {
    ev.preventDefault();
    const category = sel.value === "__new" ? input.value.trim() : sel.value;
    if (!category) {
      err.textContent = tr("给新分类起个名字");
      input.focus();
      return;
    }
    modal.remove();
    done(category);
  };
  modal.append(form);
  // dialog-geom: 不装抓手 —— alert 形确认（选分类），与「确认安装」同一形制。
  host.sheet.overlay(modal);
  pushEscLayer({ el: modal, onEsc: () => modal.remove() });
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
  showPublishErrors(failed, total);
}

export function showPublishErrors(failed: { name?: string; error?: string }[], total = failed.length): void {
  const groups = new Map<string, string[]>();
  for (const f of failed) {
    const reason = f.error?.trim() ? f.error.trim() : tr("操作失败");
    const names = groups.get(reason) ?? [];
    if (f.name) names.push(f.name);
    groups.set(reason, names);
  }
  const details = Array.from(groups, ([reason, names]) =>
    [reason, ...names.map((name) => `• ${name}`)].join("\n"),
  ).join("\n\n");
  const title = tr("用例发布失败（{p1}/{p2}）", { p1: failed.length, p2: Math.max(total, failed.length) });
  void askChoice(title, [{ id: "ok", label: tr("知道了"), primary: true }], details, true);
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
