import { h } from "./dom.ts";
import { tr } from "../i18n/index.ts";
import type { RingingCall } from "./call-types.ts";

/** 来电卡（固定贴底）：1:1 与群来电共用。 */
export function renderIncoming(call: RingingCall, onAccept: () => void, onDecline: () => void): HTMLElement {
  const card = h("div", "call-ring");
  const av = h("div", "call-ring-av", call.from.nickname.slice(0, 1));
  const text = h("div", "call-ring-text");
  text.append(h("div", "call-ring-name", call.from.nickname), h("div", "call-ring-sub", tr("语音通话")));
  const acts = h("div", "call-ring-acts");
  const no = h("button", "call-round no", tr("拒绝"));
  no.type = "button";
  no.addEventListener("click", onDecline);
  const yes = h("button", "call-round yes", tr("接听"));
  yes.type = "button";
  yes.addEventListener("click", onAccept);
  acts.append(no, yes);
  card.append(av, text, acts);
  return card;
}
