/**
 * 中八 3D 大厅与邀请弹窗：模式入口、战绩侧栏、选联系人发邀请。
 * 只管 DOM 与选择状态；接口调用由 BilliardsPanel 注入的回调完成。
 */
import { tr } from "../i18n/index.ts";
import { difficultyLabel, type BilliardsInvite, type BilliardsScoresView } from "./billiards-shared.ts";
import { buildHelp, buildScoresSide, hallTemplate } from "./billiards-view.ts";

export interface InviteSendResult {
  ok: boolean;
  failed: number;
  error: string;
}

export interface BilliardsHallCallbacks {
  startLocal(mode: "ai" | "practice"): void;
  openTable(thenInvite: boolean): void;
  sendInvite(ids: string[]): Promise<InviteSendResult>;
  contacts(): { nodeId: string; nickname: string; online: boolean }[];
  groups(): { id: string; name: string }[];
  nameOf(nodeId: string): string;
  toast(msg: string): void;
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  return el;
}

export class BilliardsHall {
  readonly hallEl = h("div", "bl-hall");
  readonly modalEl = h("div", "bl-modal");
  private readonly cb: BilliardsHallCallbacks;
  private readonly selected = new Set<string>();
  private meId = "";

  constructor(cb: BilliardsHallCallbacks) {
    this.cb = cb;
    this.hallEl.innerHTML = hallTemplate();
    this.hallEl.addEventListener("click", (e) => {
      const act = (e.target as Element | null)?.closest("[data-act]")?.getAttribute("data-act") ?? "";
      if (act === "ai") cb.startLocal("ai");
      else if (act === "practice") cb.startLocal("practice");
      else if (act === "open") void cb.openTable(false);
      else if (act === "open-invite") void cb.openTable(true);
    });
    this.buildModal();
    this.render(null);
  }

  render(scores: BilliardsScoresView | null): void {
    const side = this.hallEl.querySelector<HTMLElement>('[data-ref="side"]');
    if (side) side.replaceChildren(buildScoresSide(scores), buildHelp());
    const diffEl = this.hallEl.querySelector<HTMLElement>('[data-ref="ai-diff"]');
    if (diffEl) diffEl.textContent = difficultyLabel(scores?.aiDifficulty ?? 1);
  }

  inviteCard(invite: BilliardsInvite, fromName: string, mine: boolean, onJoin: () => void): HTMLElement {
    const card = h("div", "bl-invite");
    const head = h("div", "bl-invite-h");
    head.append(h("span", "bl-invite-ball", "8"), h("strong", "", tr("中八 3D 邀请")));
    card.append(head);
    card.append(
      h("div", "bl-invite-t", mine ? tr("你邀请大家来打中八 3D") : tr("{p1} 邀请你来打中八 3D", { p1: fromName })),
    );
    card.append(h("div", "bl-invite-m", tr("桌号 {p1}", { p1: invite.tableId })));
    const join = h("button", "bl-btn pri", tr("加入牌桌"));
    join.type = "button";
    join.addEventListener("click", onJoin);
    card.append(join);
    return card;
  }

  openInvite(meId: string): void {
    this.meId = meId;
    this.selected.clear();
    const body = this.modalEl.querySelector<HTMLElement>(".bl-modal-body");
    if (!body) return;
    body.replaceChildren();
    const contacts = this.cb
      .contacts()
      .filter((c) => c.nodeId !== meId)
      .map((c) => ({
        id: c.nodeId,
        name: c.nickname || this.cb.nameOf(c.nodeId),
        note: c.online ? tr("在线") : tr("离线"),
        disabled: !c.online,
      }));
    this.addSection(body, tr("联系人"), contacts);
    this.addSection(
      body,
      tr("群聊"),
      this.cb.groups().map((g) => ({ id: g.id, name: g.name, note: tr("群"), disabled: false })),
    );
    this.modalEl.hidden = false;
    this.paintSend();
  }

  closeInvite(): void {
    this.modalEl.hidden = true;
    this.selected.clear();
  }

  private addSection(
    body: HTMLElement,
    title: string,
    rows: { id: string; name: string; note: string; disabled: boolean }[],
  ): void {
    body.append(h("div", "bl-pick-h", title));
    if (!rows.length) {
      body.append(h("div", "bl-recent-empty", tr("暂无可选对象")));
      return;
    }
    const list = h("div", "bl-pick-list");
    for (const row of rows) {
      const label = h("label", "bl-pick");
      const input = h("input");
      input.type = "checkbox";
      input.setAttribute("data-id", row.id);
      input.disabled = row.disabled;
      label.append(input, h("span", "", row.name), h("small", "", row.note));
      list.append(label);
    }
    body.append(list);
  }

  private buildModal(): void {
    this.modalEl.hidden = true;
    this.modalEl.innerHTML = `
      <div class="bl-modal-card">
        <div class="bl-modal-h"><span>${tr("邀请好友")}</span><button class="bl-btn sm" data-m="close" type="button">${tr("关闭")}</button></div>
        <div class="bl-modal-body"></div>
        <div class="bl-modal-foot">
          <button class="bl-btn" data-m="cancel" type="button">${tr("取消")}</button>
          <button class="bl-btn pri" data-m="send" type="button" disabled>${tr("发送邀请")}</button>
        </div>
      </div>`;
    this.modalEl.addEventListener("click", (e) => {
      const el = e.target as Element | null;
      if (el === this.modalEl) {
        this.closeInvite();
        return;
      }
      const m = el?.closest("[data-m]")?.getAttribute("data-m") ?? "";
      if (m === "close" || m === "cancel") this.closeInvite();
      else if (m === "send") void this.send();
    });
    this.modalEl.addEventListener("change", (e) => {
      const input = e.target as HTMLInputElement | null;
      if (input?.type !== "checkbox") return;
      const id = input.getAttribute("data-id") ?? "";
      if (!id) return;
      if (input.checked) this.selected.add(id);
      else this.selected.delete(id);
      this.paintSend();
    });
  }

  private paintSend(): void {
    const send = this.modalEl.querySelector<HTMLButtonElement>('[data-m="send"]');
    if (send) send.disabled = this.selected.size === 0;
  }

  private async send(): Promise<void> {
    if (!this.selected.size) return;
    const res = await this.cb.sendInvite([...this.selected]);
    if (!res.ok) {
      this.cb.toast(res.error || tr("邀请没发出去"));
      return;
    }
    this.closeInvite();
    this.cb.toast(
      res.failed ? tr("邀请发出去了，有 {p1} 个没送到", { p1: String(res.failed) }) : tr("邀请卡已经发出去了"),
    );
  }
}
