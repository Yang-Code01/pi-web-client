import { tr } from "../i18n/index.ts";
import { CALL_CAPABILITY } from "./capabilities.ts";
import { h, iconBtn } from "./dom.ts";
import type { CallUi } from "./call-ui.ts";
import { openPeerDialog, type PeerDialog } from "./dialog-shell.ts";

export interface GroupCallMember {
  nodeId: string;
  nickname?: string;
}

export interface GroupCallTarget {
  groupId: string;
  title: string;
  selfId: string;
  members: GroupCallMember[];
}

export interface GroupCallHost {
  online: readonly { nodeId: string; capabilities?: string[] }[];
  layer: HTMLElement;
  start: (groupId: string, title: string, members: string[]) => void;
  close: () => void;
}

/** 群语音通话确认框：默认静音、只邀在线且支持通话的成员，主持人可一键全员静音。 */
export function buildGroupCallModal(target: GroupCallTarget, host: GroupCallHost): PeerDialog {
  const members = target.members.filter((m) => m.nodeId !== target.selfId);
  const online = new Map(host.online.map((p) => [p.nodeId, p]));
  const supports = (nodeId: string): boolean => online.get(nodeId)?.capabilities?.includes(CALL_CAPABILITY) === true;
  const callable = members.filter((m) => supports(m.nodeId)).slice(0, 49);
  const unsupported = members.filter((m) => online.has(m.nodeId) && !supports(m.nodeId));

  const ui = openPeerDialog({ layer: host.layer, close: host.close, title: tr("群语音通话"), cls: "group-modal" });
  const { body, foot } = ui;
  body.append(
    h("div", "field", tr("将呼叫 {p1} 位在线成员", { p1: String(callable.length) })),
    ...(unsupported.length
      ? [h("div", "empty", tr("{p1} 人版本不支持通话，未邀请", { p1: String(unsupported.length) }))]
      : []),
    h("div", "empty", tr("进会后默认静音；主持人可以一键全员静音。")),
    h("div", "empty", tr("最多 50 人。")),
    ...(navigator.userAgent.includes("Windows")
      ? [h("div", "empty", tr("Windows 首次使用若听不到声音，请在防火墙里允许 node.exe 的「专用网络」。"))]
      : []),
  );
  const cancel = h("button", "btn", tr("取消"));
  cancel.type = "button";
  cancel.addEventListener("click", host.close);
  const go = h("button", "btn pri", tr("开始通话"));
  go.type = "button";
  go.disabled = !callable.length;
  go.addEventListener("click", () => {
    if (!callable.length) return;
    host.close();
    host.start(
      target.groupId,
      target.title || tr("群通话"),
      callable.map((m) => m.nodeId),
    );
  });
  foot.append(cancel, go);
  return ui;
}

export function groupCallButton(
  t: { nodeId: string; nickname?: string; group?: { members: GroupCallMember[] } },
  selfId: string,
  online: readonly { nodeId: string; capabilities?: string[] }[],
  calls: CallUi,
  mount: HTMLElement,
  close: () => void,
): HTMLElement | null {
  if (!t.group || t.group.members.length < 2) return null;
  const btn = iconBtn("phone", tr("群语音通话"), () => {
    const ui = buildGroupCallModal(
      {
        groupId: t.nodeId,
        title: t.nickname ?? tr("群通话"),
        selfId,
        members: t.group?.members ?? [],
      },
      {
        online,
        layer: mount,
        close,
        start: (groupId, title, members) => void calls.startGroup(groupId, title, members),
      },
    );
    ui.mount();
  });
  return btn;
}
