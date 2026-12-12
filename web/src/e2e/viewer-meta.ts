/**
 * 右栏元数据区与「同名会话已在跑」拦截提示（从 `panel.ts` 拆出，保持其在 800 行内）。
 */
import { createEl as el } from "../chat.ts";
import { tr } from "../i18n/index.ts";
import type { E2eCaseData } from "./panel.ts";

function metaRow(label: string, value: string): HTMLElement {
  const row = el("div", "e2e-meta-row");
  row.append(el("span", "e2e-meta-k", label), el("span", "e2e-meta-v", value));
  return row;
}

export function viewerMetaBox(one: E2eCaseData, onPickDep: (group: string, dep: string) => void): HTMLElement {
  const meta = el("div", "e2e-meta");
  meta.append(metaRow(tr("命令"), one.command || tr("（无：手工用例）")));
  meta.append(metaRow(tr("工作目录"), one.cwd || tr("（不填 = 当前会话的 cwd）")));
  if (one.suite) meta.append(metaRow(tr("子组"), one.suite));
  if (one.dependsOn?.length) {
    const row = el("div", "e2e-meta-row");
    const val = el("span", "e2e-meta-v e2e-dep-links");
    for (const dep of one.dependsOn) {
      const btn = el("button", "e2e-dep-link", dep);
      btn.type = "button";
      btn.onclick = () => onPickDep(one.group, dep);
      val.append(btn);
    }
    row.append(el("span", "e2e-meta-k", tr("前置依赖")), val);
    meta.append(row);
  }
  if (one.expect) meta.append(metaRow(tr("期望"), one.expect));
  if (one.jira) meta.append(metaRow(tr("票号"), one.jira));
  if (one.tags?.length) meta.append(metaRow(tr("标签"), one.tags.join(" · ")));
  if (one.dir) meta.append(metaRow(tr("位置"), one.dir));
  if (one.cwdMissing) {
    meta.append(
      el(
        "div",
        "e2e-warn",
        tr("这台机器上没有「{p1}」：那是发布者机器上的路径；执行时会落在当前会话的目录里。", { p1: one.cwd }),
      ),
    );
  }
  return meta;
}

export function blockedNoticeBox(
  name: string,
  o: { onSwitch: () => void; onForce: () => void; onCancel: () => void },
): HTMLElement {
  const box = el("div", "e2e-blocked");
  box.append(el("div", "", tr("这条用例已经有一个会话在跑（名字 = {p1}）。", { p1: name })));
  const go = el("button", "btn primary", tr("切过去"));
  go.type = "button";
  go.onclick = o.onSwitch;
  const again = el("button", "btn", tr("再开一个"));
  again.type = "button";
  again.onclick = o.onForce;
  const no = el("button", "btn ghost", tr("取消"));
  no.type = "button";
  no.onclick = o.onCancel;
  const acts = el("div", "e2e-acts");
  acts.append(go, again, no);
  box.append(acts);
  return box;
}
