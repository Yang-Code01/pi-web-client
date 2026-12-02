/**
 * 会话树（#17）：`/tree` 那张表、从任意一条消息分叉（fork）、复制当前分支（clone）。
 *
 * 从 app.ts 拆出（docs/PLAN-app-split.md 第 3 阶段）。只搬代码不改逻辑：对 App 的依赖都在 `TreeSheetHost` 里。
 */
import { fmtDate, fmtTime, tr } from "./i18n/index.ts";
import { ChatView, createEl as el } from "./chat.ts";
import { attachWindowGeom } from "./dialoggeom.ts";
import { type SurfaceKind, type SurfaceOpts } from "./modal.ts";
import { type SheetKind } from "./sheet-host.ts";
import { type ServerFrameType } from "./frames.ts";

export interface TreeSheetHost {
  send(msg: unknown): void;
  act: (run: () => void) => void;
  readonly chat: ChatView;
  closeSheet: () => void;
  readonly currentId: string | null;
  overlay: (node: HTMLElement, kind?: SurfaceKind, opts?: SurfaceOpts) => void;
  setSheet: (back: HTMLElement) => void;
  readonly sheet: HTMLElement | null;
  sheetKind: SheetKind | null;
}

export class TreeSheet {
  private readonly host: TreeSheetHost;

  constructor(host: TreeSheetHost) {
    this.host = host;
  }

  /** A fork / clone is being done by pi (a throwaway child takes a second or two). */
  branching = false;

  // ---------------------------------------------------------------- tree / fork / clone (#17)
  forkAt(target: { entryId: string; index?: number; text?: string }): void {
    const sessionId = this.host.currentId;
    if (!sessionId || this.branching) return;
    this.host.act(() => {
      this.branching = true;
      this.host.chat.add({
        id: `n:${Date.now()}`,
        kind: "notice",
        text: tr("正在分叉（pi 在写新的会话文件）…"),
        level: "info",
      });
      this.host.send({ type: "fork", sessionId, ...target });
    });
  }

  clone(): void {
    const sessionId = this.host.currentId;
    if (!sessionId || this.branching) return;
    this.host.act(() => {
      this.branching = true;
      this.host.chat.add({
        id: `n:${Date.now()}`,
        kind: "notice",
        text: tr("正在复制当前分支为新会话…"),
        level: "info",
      });
      this.host.send({ type: "clone", sessionId });
    });
  }

  /** The session's user messages as a tree; every one is a fork point (#17). */
  open(): void {
    if (!this.host.currentId) return;
    this.host.closeSheet();
    this.host.sheetKind = "tree";
    const back = el("div", "sheet-back");
    const sheet = el("div", "sheet tree-sheet");
    const head = el("div", "sheet-head");
    head.append(el("div", "sheet-title", tr("会话树")));
    const clone = el("button", "btn ghost", tr("复制当前分支")) as HTMLButtonElement;
    clone.title = tr("把当前这条分支整个复制成一个新会话（/clone）");
    clone.onclick = () => this.clone();
    const close = el("button", "btn ghost", tr("关闭"));
    close.onclick = () => this.host.closeSheet();
    head.append(clone, close);
    const body = el("div", "tree-body", tr("读取中…"));
    sheet.append(head, body);
    back.append(sheet);
    attachWindowGeom("tree", {
      back,
      panel: sheet,
    });
    this.host.overlay(back, "window", { enter: "drawer" });
    this.host.setSheet(back);
    this.host.send({ type: "tree", sessionId: this.host.currentId });
  }

  private fill(
    nodes: { id: string; parent: string | null; text: string; ts: string | null; current: boolean }[],
    truncated: boolean,
  ): void {
    const body = this.host.sheet?.querySelector(".tree-body");
    if (!body) return;
    body.replaceChildren();
    if (!nodes.length) {
      body.append(el("div", "empty", tr("这个会话还没有写到磁盘的消息。")));
      return;
    }
    body.append(
      el(
        "div",
        "tree-hint",
        tr(
          "每条是你发过的一条消息，缩进表示分支。⑂ = 从这条消息之前分叉成新会话（消息放回输入框）；● = pi 会接着走的那条分支。终端里 /tree 切到的分支，要在终端里继续，或者分叉出来。",
        ),
      ),
    );
    if (truncated) body.append(el("div", "tree-hint warn", tr("会话文件太大，只读了后半段：更早的分支没有画出来。")));
    const kids = new Map<string | null, typeof nodes>();
    for (const n of nodes) {
      const key = n.parent && nodes.some((m) => m.id === n.parent) ? n.parent : null;
      if (!kids.has(key)) kids.set(key, []);
      kids.get(key)!.push(n);
    }
    const walk = (parent: string | null, depth: number) => {
      for (const n of kids.get(parent) ?? []) {
        const row = el("div", `tree-row${n.current ? " current" : ""}`);
        row.style.paddingLeft = `${8 + Math.min(depth, 12) * 16}px`;
        row.append(el("span", "tree-dot", n.current ? "●" : "○"), el("span", "tree-text", n.text));
        const when = n.ts ? new Date(n.ts) : null;
        if (when && !Number.isNaN(when.getTime()))
          row.append(el("span", "tree-ts", `${fmtDate(when)} ${fmtTime(when)}`));
        const fork = el("button", "tool-btn", tr("⑂ 分叉")) as HTMLButtonElement;
        fork.title = tr("从这条消息之前分叉成新会话，消息放回输入框");
        fork.onclick = () => this.forkAt({ entryId: n.id, text: n.text });
        row.append(fork);
        row.title = n.text;
        body.append(row);
        // Indent only where the path splits: a straight chain stays flat.
        walk(n.id, (kids.get(n.id)?.length ?? 0) > 1 ? depth + 1 : depth);
      }
    };
    walk(null, 0);
  }

  /** `tree`：桥回来的会话树节点（表开着才画）。 */
  handleMsg(msg: any): boolean {
    switch (msg.type as ServerFrameType) {
      case "tree":
        if (msg.sessionId === this.host.currentId && this.host.sheetKind === "tree")
          this.fill(Array.isArray(msg.nodes) ? msg.nodes : [], Boolean(msg.truncated));
        break;
      default:
        return false;
    }
    return true;
  }
}
