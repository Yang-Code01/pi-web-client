/**
 * 笔记「内网通 → 提交给好友」的两扇弹窗：选人（搜索 / 在线离线分组 / ↑↓ Enter）与发送确认。
 *
 * 选人是单选：点一行或按 Enter 立即选中；确认弹窗把要发出去的东西摊成字段行。
 * 外壳走 `attachWindowGeom`（notes-pick、notes-submit 登记在 dialoggeom-ids.ts）。
 */
import { createEl as el } from "../chat.ts";
import { attachWindowGeom } from "../dialoggeom.ts";
import { tr } from "../i18n/index.ts";
import { markSurface, mountOverlay, pushEscLayer, retireOverlay } from "../modal.ts";
import type { Note, NoteKind, NoteStatus } from "../types.ts";
import { fallbackFolders, statusLabel } from "./model.ts";
import { fetchPeerPeople, readLastPeer, type PeerPerson } from "./peer-sync.ts";
import "./peer-pick.css";

interface RowRef {
  node: HTMLButtonElement;
  person: PeerPerson;
}

interface CardParts {
  back: HTMLDivElement;
  card: HTMLDivElement;
  body: HTMLDivElement;
  foot: HTMLDivElement;
}

/** 两扇弹窗共用的外壳：遮罩 + 窗口卡片（标题 / 主体 / 底栏）。 */
function openCard(title: string, extra = ""): CardParts {
  const back = markSurface(el("div", "nc-modal-back"), "window");
  const card = el("div", extra ? `peer-pick ${extra}` : "peer-pick");
  const body = el("div", "nc-modal-body peer-pick-body");
  const foot = el("div", "nc-modal-foot peer-pick-foot");
  card.append(el("div", "nc-modal-head", title), body, foot);
  back.append(card);
  return { back, card, body, foot };
}

function fieldRow(label: string, value: string): HTMLDivElement {
  const row = el("div", "pp-row");
  row.append(el("span", "pp-label", label), el("span", "pp-value", value));
  return row;
}

function nameOf(p: PeerPerson): string {
  return p.nickname || p.hostname;
}

function hostOf(p: PeerPerson): string {
  return p.nickname ? p.hostname : "";
}

function peerLine(p: PeerPerson): string {
  return [nameOf(p), hostOf(p)].filter(Boolean).join(" · ");
}

function kindLabel(kind: NoteKind): string {
  return fallbackFolders().find((f) => f.id === kind)?.name ?? kind;
}

function shotsLine(shotCount: number): string {
  return tr("{p1} 张图片", { p1: shotCount });
}

function closeModal(view: CardParts, drop: (() => void) | null): void {
  drop?.();
  retireOverlay(view.back);
}

/** 发送前的确认页：把要发出去的标题、收件人、分类、状态、截图与附件摊开。 */
export function confirmPeerSubmit(
  note: Note,
  person: PeerPerson,
  kind: NoteKind,
  status: NoteStatus,
  shotCount: number,
): Promise<boolean> {
  return new Promise((resolve) => {
    const view = openCard(tr("确认发送给好友"), "peer-confirm");
    attachWindowGeom("notes-submit", { back: view.back, panel: view.card, min: [380, 260] });
    const fileCount = (note.assets ?? []).filter((a) => a.kind === "file").length;
    view.body.append(
      fieldRow(tr("标题"), note.title.trim() || tr("无标题笔记")),
      fieldRow(tr("接收人"), peerLine(person)),
      fieldRow(tr("分类"), kindLabel(kind)),
      fieldRow(tr("状态"), statusLabel(status)),
      fieldRow(tr("截图"), shotsLine(shotCount)),
    );
    if (fileCount) view.body.append(fieldRow(tr("附件"), tr("{p1} 个附件（非图片暂不同步）", { p1: fileCount })));
    let drop: (() => void) | null = null;
    let finished = false;
    const done = (v: boolean): void => {
      if (finished) return;
      finished = true;
      closeModal(view, drop);
      drop = null;
      resolve(v);
    };
    drop = pushEscLayer({ el: view.back, onEsc: () => done(false) });
    const cancel = el("button", "btn", tr("取消"));
    cancel.type = "button";
    cancel.onclick = () => done(false);
    const send = el("button", "btn primary", tr("发送"));
    send.type = "button";
    send.onclick = () => done(true);
    view.foot.append(cancel, send);
    mountOverlay(view.back);
    send.focus();
  });
}

/** 选人弹窗：搜索框 + 在线 / 离线分组列表，在线在上、离线置底并置灰不可点。 */
class PeerPicker {
  private readonly view: CardParts;
  private readonly search: HTMLInputElement;
  private readonly list: HTMLDivElement;
  private readonly last = readLastPeer();
  private people: PeerPerson[] = [];
  private rows: RowRef[] = [];
  private loaded = false;
  private cursor = -1;
  private drop: (() => void) | null = null;
  private resolve: ((p: PeerPerson | null) => void) | null = null;
  private finished = false;

  constructor(title: string) {
    this.view = openCard(title);
    attachWindowGeom("notes-pick", { back: this.view.back, panel: this.view.card, min: [380, 280] });
    this.search = el("input", "nc-field peer-pick-search");
    this.search.type = "search";
    this.search.placeholder = tr("按昵称或主机名搜索");
    this.list = el("div", "peer-pick-list");
    this.list.append(el("div", "handoff-hint", tr("正在读取好友列表…")));
    this.view.body.append(this.search, this.list);
    const cancel = el("button", "btn", tr("取消"));
    cancel.type = "button";
    cancel.onclick = () => this.done(null);
    this.view.foot.append(cancel);
  }

  open(): Promise<PeerPerson | null> {
    return new Promise((resolve) => {
      this.resolve = resolve;
      this.drop = pushEscLayer({ el: this.view.back, onEsc: () => this.done(null) });
      this.bindEvents();
      mountOverlay(this.view.back);
      this.search.focus();
      void this.load();
    });
  }

  private bindEvents(): void {
    this.search.addEventListener("input", (ev) => {
      if ((ev as InputEvent).isComposing) return;
      this.paint();
    });
    this.search.addEventListener("compositionend", () => this.paint());
    this.view.back.addEventListener("keydown", (ev) => this.onKey(ev));
  }

  private async load(): Promise<void> {
    try {
      const people = await fetchPeerPeople();
      if (!this.view.back.isConnected) return;
      this.people = people;
      this.loaded = true;
      this.paint();
    } catch (err) {
      if (!this.view.back.isConnected) return;
      this.paintError(err instanceof Error ? err.message : String(err));
    }
  }

  private paintError(message: string): void {
    const box = el("div", "peer-pick-load-error");
    box.append(el("div", "handoff-hint", message));
    const retry = el("button", "btn sm", tr("重试"));
    retry.type = "button";
    retry.onclick = () => {
      this.list.replaceChildren(el("div", "handoff-hint", tr("正在读取好友列表…")));
      void this.load();
    };
    box.append(retry);
    this.list.replaceChildren(box);
  }

  private paint(): void {
    if (!this.loaded) return;
    const q = this.search.value.trim().toLowerCase();
    const shown = this.people.filter((p) => !q || `${p.nickname} ${p.hostname}`.toLowerCase().includes(q));
    this.rows = [];
    this.cursor = -1;
    this.list.replaceChildren();
    if (!this.people.length) {
      this.list.append(el("div", "pp-empty", tr("内网通里还没有人")));
      return;
    }
    if (!shown.length) {
      this.list.append(el("div", "pp-empty", tr("没有匹配的人")));
      return;
    }
    const online = shown.filter((p) => p.online);
    const offline = shown.filter((p) => !p.online);
    this.list.append(
      this.renderGroup(tr("在线 ({p1})", { p1: String(online.length) }), online),
      this.renderGroup(tr("离线 ({p1})", { p1: String(offline.length) }), offline),
    );
    const first = this.rows.findIndex((r) => !r.node.disabled);
    if (first >= 0) this.highlight(first);
  }

  private renderGroup(label: string, people: PeerPerson[]): HTMLElement {
    const box = el("div", "pp-group");
    box.append(el("div", "pp-group-title", label));
    for (const p of people) {
      const row = this.makeRow(p);
      box.append(row.node);
      this.rows.push(row);
    }
    return box;
  }

  private makeRow(p: PeerPerson): RowRef {
    const node = el("button", "peer-pick-row");
    node.type = "button";
    node.disabled = !p.online;
    node.append(el("span", `pp-dot${p.online ? " on" : ""}`));
    const main = el("span", "pp-main");
    main.append(el("span", "pp-name", nameOf(p)));
    const host = hostOf(p);
    if (host) main.append(el("span", "pp-host", host));
    node.append(main);
    if (p.nodeId === this.last) node.append(el("span", "pp-tag", tr("上次")));
    node.onclick = () => {
      if (!node.disabled) this.done(p);
    };
    return { node, person: p };
  }

  private highlight(index: number): void {
    this.cursor = index;
    this.rows.forEach((r, i) => r.node.classList.toggle("on", i === index));
    this.rows[index]?.node.scrollIntoView({ block: "nearest" });
  }

  private step(dir: 1 | -1): void {
    const n = this.rows.length;
    if (!n) return;
    const start = this.cursor < 0 ? (dir > 0 ? -1 : n) : this.cursor;
    for (let i = 1; i <= n; i += 1) {
      const idx = (((start + dir * i) % n) + n) % n;
      if (!this.rows[idx].node.disabled) {
        this.highlight(idx);
        return;
      }
    }
  }

  private onKey(ev: KeyboardEvent): void {
    if (ev.isComposing || ev.keyCode === 229) return;
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      this.step(ev.key === "ArrowDown" ? 1 : -1);
      return;
    }
    if (ev.key !== "Enter") return;
    const row = this.rows[this.cursor];
    if (!row || row.node.disabled) return;
    ev.preventDefault();
    this.done(row.person);
  }

  private done(p: PeerPerson | null): void {
    if (this.finished) return;
    this.finished = true;
    closeModal(this.view, this.drop);
    this.drop = null;
    this.resolve?.(p);
    this.resolve = null;
  }
}

export function pickPeer(title: string): Promise<PeerPerson | null> {
  return new PeerPicker(title).open();
}
