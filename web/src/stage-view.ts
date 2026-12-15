/**
 * 台前调度（Stage Manager）：把界面收成一列正在工作的缩略会话 + 一张聚焦的对话窗。
 * 所有开关态都落在 `<html data-stage="on|off">` 上，CSS 负责换壳，这里只画左栏缩略图与对话窗标题栏。
 */
import { createEl as el } from "./chat.ts";
import { icon } from "./icons.ts";
import { tr } from "./i18n/index.ts";
import { liveBadge } from "./session-badge.ts";
import type { LiveRow, Tree } from "./tree.ts";
import type { SessionState } from "./types.ts";

export interface StageHost {
  /** 「开新会话」所在的那块（台前调度按钮与缩略条都挂在它旁边）。 */
  buttonHost: HTMLElement;
  chatPane: HTMLElement;
  current(): SessionState | null;
  openSession(id: string): void;
  onToggle(active: boolean): void;
}

function sessionName(s: SessionState): string {
  return s.name || s.id.slice(0, 8);
}

function groupOf(tree: Tree<SessionState>, s: SessionState): string {
  for (const g of tree.groups) if (g.sessions.some((x) => x.id === s.id)) return g.name;
  if (tree.archived.some((x) => x.id === s.id)) return tr("已归档");
  return tr("未分组");
}

export class StageView {
  private readonly host: StageHost;
  private readonly btn: HTMLButtonElement;
  private readonly wrap: HTMLElement;
  private readonly strip: HTMLElement;
  private readonly count: HTMLElement;
  private readonly chatName: HTMLElement;
  private readonly chatSub: HTMLElement;

  constructor(host: StageHost) {
    this.host = host;
    document.documentElement.dataset.stage = "off";

    this.btn = el("button", "btn stage-toggle");
    this.btn.type = "button";
    this.btn.append(icon("layers", { size: 14 }));
    this.btn.append(el("span", "", tr("台前调度")));
    this.btn.onclick = () => this.toggle();
    host.buttonHost.append(this.btn);

    const head = el("div", "stage-head");
    head.append(icon("layers", { size: 12 }));
    head.append(el("span", "", tr("正在工作")));
    this.count = el("span", "n");
    head.append(this.count);
    this.strip = el("div", "stage-strip");
    this.wrap = el("div", "stage-wrap");
    this.wrap.append(head, this.strip);
    host.buttonHost.after(this.wrap);

    const chatHead = el("div", "stage-chat-head");
    const lights = el("div", "stage-lights");
    lights.setAttribute("aria-hidden", "true");
    for (let i = 0; i < 3; i++) lights.append(el("i"));
    const title = el("div", "stage-chat-title");
    this.chatName = el("div", "stage-chat-name");
    this.chatSub = el("div", "stage-chat-sub");
    title.append(this.chatName, this.chatSub);
    chatHead.append(lights, title, el("div", "stage-chat-spacer"));
    host.chatPane.prepend(chatHead);

    this.paint();
  }

  get active(): boolean {
    return document.documentElement.dataset.stage === "on";
  }

  private paint(): void {
    const on = this.active;
    this.btn.classList.toggle("on", on);
    this.btn.setAttribute("aria-pressed", String(on));
    this.btn.title = on ? tr("退出台前调度") : tr("台前调度：只留下正在工作的会话，聚焦当前内容");
    this.btn.setAttribute("aria-label", this.btn.title);
  }

  private toggle(): void {
    const next = !this.active;
    document.documentElement.dataset.stage = next ? "on" : "off";
    this.paint();
    this.host.onToggle(next);
  }

  /** 每次左栏重画后调用：把正在工作的会话（外加当前打开的会话）铺成缩略图条。 */
  render(tree: Tree<SessionState>, current: SessionState | null): void {
    const rows: LiveRow<SessionState>[] = [...tree.live];
    if (current && !rows.some((r) => r.session.id === current.id)) {
      rows.unshift({ session: current, kind: "idle", groupId: "", group: groupOf(tree, current) });
    }
    this.count.textContent = String(rows.length);
    this.strip.replaceChildren();
    let active: LiveRow<SessionState> | null = null;
    rows.forEach((row, i) => {
      const thumb = this.thumb(row, i);
      if (row.session.id === current?.id) active = row;
      this.strip.append(thumb);
    });
    if (!rows.length) this.strip.append(el("div", "stage-empty", tr("现在没有在工作的会话")));
    this.paintChat(active);
  }

  private thumb(row: LiveRow<SessionState>, index: number): HTMLElement {
    const s = row.session;
    const cur = this.host.current();
    const b = liveBadge(s, row.kind);
    const btn = el("button", "stage-thumb");
    btn.type = "button";
    btn.dataset.id = s.id;
    btn.style.setProperty("--i", String(index));
    if (s.id === cur?.id) {
      btn.classList.add("active");
      btn.setAttribute("aria-current", "true");
    }
    btn.title = `${row.group} · ${sessionName(s)} · ${b.text}`;
    btn.setAttribute("aria-label", btn.title);
    btn.onclick = () => this.host.openSession(s.id);

    const mini = el("div", "stage-mini");
    mini.setAttribute("aria-hidden", "true");
    const bar = el("div", "stage-mini-bar");
    bar.append(el("i"), el("i"), el("i"), el("span", "stage-mini-ws", row.group));
    const body = el("div", "stage-mini-body");
    body.append(el("div", "stage-mini-row"), el("div", "stage-mini-row b"), el("div", "stage-mini-row c"));
    mini.append(bar, body);

    const foot = el("div", "stage-mini-foot");
    const name = el("span", "stage-mini-name", sessionName(s));
    const state = el("span", "stage-mini-state", b.text);
    foot.append(name, state, el("span", `stage-mini-dot ${b.cls}`));
    btn.append(mini, foot);
    return btn;
  }

  private paintChat(row: LiveRow<SessionState> | null): void {
    if (!row) {
      this.chatName.textContent = "pi";
      this.chatSub.textContent = tr("还没有打开会话");
      return;
    }
    const b = liveBadge(row.session, row.kind);
    this.chatName.textContent = sessionName(row.session);
    this.chatSub.textContent = `${row.group} · ${b.text}`;
  }
}
