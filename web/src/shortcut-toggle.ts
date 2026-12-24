/**
 * 快捷键动作表（从 app.ts 搬出，保持 app.ts 体积棘轮）。
 *
 * - 顶栏按钮 / 斜杠命令走 `run(id)`：沿用原来的「打开 / 聚焦」，不做开关。
 * - 键盘快捷键走 `key(id)`：打开类动作按「开 ↔ 关」切换（左栏 / 右栏 / 技能面板本来就是切换）；
 *   「中断当前回复」「附加文件」是一次性动作，不走开关。
 *
 * 开关判据（用户确认过的口径）：
 * 1. 没开 → 现有打开路径。
 * 2. 开着但停在别的子页（会话管理列表 ↔ 垃圾箱、设置台 ↔ 产物列表、查看器预览/编辑 ↔ 文件管理）→ 切过去，不关。
 * 3. 开着但被别的全屏弹层／浮窗压住（或终端被最小化）→ 先关掉压在上面的层，再把它露出来；
 *    两个浮窗（预览 / 终端）互相压住时只置顶自己，不关对面。
 * 4. 非模态面板（终端 / 文件查看器 / 笔记 / 随手问）开着可见但焦点不在它上面 → 先聚焦，再按才关。
 * 5. 否则关闭，完全复用各面板自己的关闭 / 收起路径（保留现场）。
 */
import type { ArtifactsSheet } from "./artifacts-sheet.ts";
import type { DisplaySheet } from "./display-sheet.ts";
import { closeHotdeploy, openHotdeploy } from "./hotdeploy.ts";
import type { JiraMailPanels } from "./jira-mail-panels.ts";
import { closeImageLightbox } from "./lightbox.ts";
import type { NewSessionSheet } from "./new-session-sheet.ts";
import type { NotesSheet } from "./notesheet.ts";
import type { ScratchChat } from "./scratch.ts";
import type { SessionManager } from "./session-manager.ts";
import type { SheetKind } from "./sheet-host.ts";
import { isShortcutActionId, type ShortcutActionId } from "./shortcut-model.ts";
import { closeSshDialog, openSshDialog, sshDialogRoot } from "./ssh-dialog.ts";
import { closeSysmanage } from "./sysmanage.ts";
import type { TermDock } from "./term-dock.ts";

export interface ShortcutActionsHost {
  newSheet(): NewSessionSheet;
  manager(): SessionManager;
  artifacts(): ArtifactsSheet;
  scratch(): ScratchChat;
  term(): TermDock;
  display(): DisplaySheet;
  jiraMail(): JiraMailPanels;

  sheet(): HTMLElement | null;
  sheetKind(): SheetKind | null;
  closeSheet(): void;
  togglePane(side: "sessions" | "queue"): void;
  collapsed(side: "sessions" | "queue"): boolean;
  openNotes(): void;
  notesSheet(): NotesSheet | null;
  peerOpen(): void;
  openFiles(): void;
  openFileSearch(): void;
  openSkillPalette(): void;
  openFilePicker(): void;
  abort(): void;
  viewerPane(): string | null;
  viewerRoot(): HTMLElement | null;
  closeViewer(): void;
  focusViewer(): void;
  dockRoots(): HTMLElement[];
  closeDock(el: HTMLElement): void;
  send(msg: Record<string, unknown>): void;
  openPreview(path: string): Promise<boolean>;
  insertPaths(paths: string[]): void;
  syncViewerLayer(): void;
  skillsOpen(): boolean;
}

export interface ShortcutActions {
  /** 顶栏按钮 / 斜杠命令：打开 / 聚焦，不切换。 */
  run(id: ShortcutActionId): void;
  /** 键盘快捷键：打开类动作开 ↔ 关。 */
  key(id: ShortcutActionId): void;
}

type ToggleState = "closed" | "other" | "current";
type LayerKind = "window" | "float";

interface ToggleTarget {
  state(): ToggleState;
  open(): void;
  close(): void;
  root?: () => HTMLElement | null;
  /** 开着但停在对应的别的子页时切回去（不关）。 */
  switchPage?: () => void;
  /** 非模态面板 / 被浮窗压住时把焦点带回来。 */
  focus?: () => void;
  /** 不挡页面的浮窗 / 抽屉：开着但焦点不在它里面时先聚焦。 */
  nonModal?: boolean;
  /** 打开前先把当前压着页面的全屏弹层收掉（终端 / 笔记 / 随手问 / 技能面板打开路径自己不关弹层）。 */
  dismissOnOpen?: boolean;
  /** 它自己是窗口层还是浮窗层：浮窗只让全屏弹层压住时先关上层，另一个浮窗不算「盖住」。 */
  layer?: LayerKind;
}

const ART_SHEET = ".art-sheet";
const MANAGER_BIN = ".mgr-bin.on";
const NOTES_BACK = ".notes-back";
const SCRATCH_BACK = ".scratch-back";
const JIRA_BACK = ".jc-back";
const MAIL_BACK = ".mc-back:not(.mc-back--confirm)";
const SSH_BACK = ".ssh-back";
const HOT_BACK = ".sys-back.hot-back";
const SYS_BACK = ".sys-back:not(.fc-back):not(.fse-back):not(.hot-back)";
const LIGHTBOX = ".image-view";

function openSsh(host: ShortcutActionsHost): void {
  openSshDialog({
    send: (msg) => host.send(msg),
    preview: (p) => host.openPreview(p),
    quote: (text) => host.insertPaths([text]),
    onClose: () => host.syncViewerLayer(),
  });
}

function openHandlers(host: ShortcutActionsHost): Record<ShortcutActionId, () => void> {
  return {
    new: () => host.newSheet().open(),
    manage: () => void host.manager().open(),
    trash: () => void host.manager().open("trash"),
    sessions: () => host.togglePane("sessions"),
    queue: () => host.togglePane("queue"),
    artifacts: () => void host.artifacts().openArtifactsSheet(),
    interrupt: () => host.abort(),
    scratch: () => host.scratch().open(),
    notes: () => host.openNotes(),
    peer: () => host.peerOpen(),
    jira: () => host.jiraMail().openJira(),
    mail: () => host.jiraMail().openMail(),
    ssh: () => openSsh(host),
    terminal: () => host.term().openTerminal(),
    files: () => host.openFiles(),
    filesearch: () => host.openFileSearch(),
    hotdeploy: () => openHotdeploy(),
    skills: () => host.openSkillPalette(),
    attach: () => host.openFilePicker(),
    look: () => host.display().open(),
  };
}

function sheetQuery(host: ShortcutActionsHost, selector: string): HTMLElement | null {
  return host.sheet()?.querySelector<HTMLElement>(selector) ?? null;
}

function sheetIs(host: ShortcutActionsHost, kind: SheetKind): boolean {
  return host.sheetKind() === kind;
}

function isArtifactsSheet(host: ShortcutActionsHost): boolean {
  return sheetIs(host, "display") && Boolean(sheetQuery(host, ART_SHEET));
}

function sheetTargets(host: ShortcutActionsHost): Partial<Record<ShortcutActionId, ToggleTarget>> {
  const root = () => host.sheet();
  const close = () => host.closeSheet();
  const managerState = (view: "list" | "trash"): ToggleState => {
    if (!sheetIs(host, "manage")) return "closed";
    const inTrash = Boolean(sheetQuery(host, MANAGER_BIN));
    return (inTrash ? "trash" : "list") === view ? "current" : "other";
  };
  return {
    new: {
      state: () => (sheetIs(host, "new") ? "current" : "closed"),
      open: () => host.newSheet().open(),
      close,
      root,
    },
    manage: {
      state: () => managerState("list"),
      open: () => void host.manager().open(),
      switchPage: () => void host.manager().open("list"),
      close,
      root,
    },
    trash: {
      state: () => managerState("trash"),
      open: () => void host.manager().open("trash"),
      switchPage: () => void host.manager().open("trash"),
      close,
      root,
    },
    artifacts: {
      state: () => {
        if (!sheetIs(host, "display")) return "closed";
        return isArtifactsSheet(host) ? "current" : "other";
      },
      open: () => void host.artifacts().openArtifactsSheet(),
      switchPage: () => void host.artifacts().openArtifactsSheet(),
      close,
      root,
    },
    look: {
      state: () => {
        if (!sheetIs(host, "display")) return "closed";
        if (isArtifactsSheet(host)) return "other";
        return sheetQuery(host, ".st-tabs__btn.on")?.getAttribute("data-tab") === "look" ? "current" : "other";
      },
      open: () => {
        host.display().open();
        host.display().setDisplayTab("look", undefined, false);
      },
      switchPage: () => {
        if (isArtifactsSheet(host)) host.display().open();
        host.display().setDisplayTab("look", undefined, false);
      },
      close,
      root,
    },
    filesearch: {
      state: () => (sheetIs(host, "filesearch") ? "current" : "closed"),
      open: () => host.openFileSearch(),
      close,
      root,
    },
    peer: {
      state: () => (sheetIs(host, "peer") ? "current" : "closed"),
      open: () => host.peerOpen(),
      close,
      root,
    },
  };
}

function paneTargets(host: ShortcutActionsHost): Partial<Record<ShortcutActionId, ToggleTarget>> {
  const pane = (side: "sessions" | "queue"): ToggleTarget => ({
    state: () => (host.collapsed(side) ? "closed" : "current"),
    open: () => host.togglePane(side),
    close: () => host.togglePane(side),
  });
  return { sessions: pane("sessions"), queue: pane("queue") };
}

function domRoot(selector: string): () => HTMLElement | null {
  return () => document.querySelector<HTMLElement>(selector);
}

function visibleRoot(selector: string): HTMLElement | null {
  const el = document.querySelector<HTMLElement>(selector);
  return el && visibleLayer(el) ? el : null;
}

function panelTargets(host: ShortcutActionsHost): Partial<Record<ShortcutActionId, ToggleTarget>> {
  const termOpen = () => {
    const dock = host.term().termDock;
    return Boolean(dock && !dock.hidden);
  };
  return {
    scratch: {
      state: () => (host.scratch().isOpen ? "current" : "closed"),
      root: domRoot(SCRATCH_BACK),
      open: () => host.scratch().open(),
      focus: () => host.scratch().open(),
      close: () => host.scratch().close(),
      nonModal: true,
      dismissOnOpen: true,
    },
    notes: {
      state: () => (host.notesSheet() ? "current" : "closed"),
      root: domRoot(NOTES_BACK),
      open: () => host.openNotes(),
      focus: () => host.openNotes(),
      close: () => host.notesSheet()?.close(),
      nonModal: true,
      dismissOnOpen: true,
    },
    terminal: {
      state: () => (termOpen() ? "current" : "closed"),
      root: () => host.term().termDock,
      open: () => host.term().openTerminal(),
      focus: () => host.term().openTerminal(),
      close: () => host.term().collapse(),
      nonModal: true,
      dismissOnOpen: true,
      layer: "float",
    },
    files: {
      state: () => {
        const pane = host.viewerPane();
        if (!pane) return "closed";
        return pane === "browse" ? "current" : "other";
      },
      root: () => host.viewerRoot(),
      open: () => host.openFiles(),
      switchPage: () => host.openFiles(),
      focus: () => host.focusViewer(),
      close: () => host.closeViewer(),
      nonModal: true,
      layer: "float",
    },
    jira: {
      state: () => (visibleRoot(JIRA_BACK) ? "current" : "closed"),
      root: () => visibleRoot(JIRA_BACK),
      open: () => host.jiraMail().openJira(),
      close: () => host.jiraMail().closeJira(),
    },
    mail: {
      state: () => (visibleRoot(MAIL_BACK) ? "current" : "closed"),
      root: () => visibleRoot(MAIL_BACK),
      open: () => host.jiraMail().openMail(),
      close: () => host.jiraMail().closeMail(),
    },
    ssh: {
      state: () => (visibleRoot(".ssh-back") ? "current" : "closed"),
      root: sshDialogRoot,
      open: () => openSsh(host),
      close: closeSshDialog,
    },
    hotdeploy: {
      state: () => (visibleRoot(HOT_BACK) ? "current" : "closed"),
      root: () => visibleRoot(HOT_BACK),
      open: () => openHotdeploy(),
      close: closeHotdeploy,
    },
    skills: {
      state: () => (host.skillsOpen() ? "current" : "closed"),
      open: () => host.openSkillPalette(),
      close: () => host.openSkillPalette(),
      dismissOnOpen: true,
    },
  };
}

function visibleLayer(el: HTMLElement): boolean {
  if (!el.isConnected || el.hidden || el.classList.contains("mac-leaving")) return false;
  const style = getComputedStyle(el);
  return style.display !== "none" && style.visibility !== "hidden";
}

function layerZ(el: HTMLElement): number {
  const z = Number.parseInt(getComputedStyle(el).zIndex, 10);
  return Number.isFinite(z) ? z : 0;
}

function isAbove(a: HTMLElement, b: HTMLElement): boolean {
  const za = layerZ(a);
  const zb = layerZ(b);
  if (za !== zb) return za > zb;
  return Boolean(b.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING);
}

/** 当前开着的顶层面板（窗口 / 浮窗）；jira / mail / 笔记这些模块自管根节点的按类名认。 */
function layerList(host: ShortcutActionsHost): { el: HTMLElement; kind: LayerKind }[] {
  const out: { el: HTMLElement; kind: LayerKind }[] = [];
  const add = (el: HTMLElement | null | undefined, kind: LayerKind): void => {
    if (el && visibleLayer(el)) out.push({ el, kind });
  };
  add(host.sheet(), "window");
  add(domRoot(NOTES_BACK)(), "window");
  add(domRoot(SCRATCH_BACK)(), "window");
  add(domRoot(JIRA_BACK)(), "window");
  add(domRoot(MAIL_BACK)(), "window");
  add(domRoot(SSH_BACK)(), "window");
  add(domRoot(HOT_BACK)(), "window");
  add(domRoot(SYS_BACK)(), "window");
  add(domRoot(LIGHTBOX)(), "window");
  add(host.viewerRoot(), "float");
  add(host.term().termDock, "float");
  for (const el of host.dockRoots()) add(el, "float");
  return out;
}

/** 压在 root 上面、需要先关掉的层；浮窗目标只认全屏弹层，另一个浮窗交给打开路径置顶。 */
function coveringLayers(host: ShortcutActionsHost, root: HTMLElement, kind: LayerKind): HTMLElement[] {
  if (!visibleLayer(root)) return [];
  return layerList(host)
    .filter(({ el, kind: otherKind }) => {
      if (el === root || root.contains(el) || el.contains(root)) return false;
      if (kind === "float" && otherKind !== "window") return false;
      return isAbove(el, root);
    })
    .map((entry) => entry.el)
    .sort((a, b) => (isAbove(a, b) ? -1 : 1));
}

function closeLayer(host: ShortcutActionsHost, el: HTMLElement): void {
  if (el === host.sheet()) return host.closeSheet();
  if (el === host.viewerRoot()) return host.closeViewer();
  if (el === host.term().termDock) return host.term().collapse();
  if (host.dockRoots().includes(el)) return host.closeDock(el);
  if (el.matches(NOTES_BACK)) return host.notesSheet()?.close();
  if (el.matches(SCRATCH_BACK)) return host.scratch().close();
  if (el.matches(JIRA_BACK)) return host.jiraMail().closeJira();
  if (el.matches(MAIL_BACK)) return host.jiraMail().closeMail();
  if (el.matches(HOT_BACK)) return closeHotdeploy();
  if (el.matches(SSH_BACK)) return closeSshDialog();
  if (el.matches(LIGHTBOX)) return closeImageLightbox();
  if (el.matches(SYS_BACK)) return closeSysmanage();
}

function floatsAbove(host: ShortcutActionsHost, root: HTMLElement): boolean {
  return layerList(host).some(({ el, kind }) => {
    if (kind !== "float" || el === root || root.contains(el) || el.contains(root)) return false;
    return isAbove(el, root);
  });
}

function focusFirst(target: ToggleTarget, root: HTMLElement | null): boolean {
  if (!target.nonModal || !root || root.contains(document.activeElement)) return false;
  target.focus?.();
  return true;
}

function raiseOver(
  host: ShortcutActionsHost,
  target: ToggleTarget,
  state: ToggleState,
  root: HTMLElement | null,
  covering: HTMLElement[],
): void {
  for (const el of covering) closeLayer(host, el);
  if (state === "other") target.switchPage?.();
  else if (focusFirst(target, root)) return;
}

function dismissOpenWindows(host: ShortcutActionsHost, keep: HTMLElement | null): void {
  for (const { el, kind } of layerList(host)) {
    if (kind === "window" && el !== keep) closeLayer(host, el);
  }
}

function raiseFloatIfCovered(host: ShortcutActionsHost, target: ToggleTarget, root: HTMLElement | null): boolean {
  if (!root || target.layer !== "float" || !floatsAbove(host, root)) return false;
  target.focus?.();
  return true;
}

function finishOpenToggle(
  host: ShortcutActionsHost,
  target: ToggleTarget,
  state: ToggleState,
  root: HTMLElement | null,
): void {
  if (state === "other") {
    target.switchPage?.();
    raiseFloatIfCovered(host, target, root);
    return;
  }
  if (raiseFloatIfCovered(host, target, root)) return;
  if (focusFirst(target, root)) return;
  target.close();
}

function runToggle(host: ShortcutActionsHost, target: ToggleTarget): void {
  const state = target.state();
  if (state === "closed") {
    if (target.dismissOnOpen) dismissOpenWindows(host, target.root?.() ?? null);
    target.open();
    return;
  }
  const root = target.root?.() ?? null;
  const covering = root ? coveringLayers(host, root, target.layer ?? "window") : [];
  if (covering.length) {
    raiseOver(host, target, state, root, covering);
    return;
  }
  finishOpenToggle(host, target, state, root);
}

export function createShortcutActions(host: ShortcutActionsHost): ShortcutActions {
  const open = openHandlers(host);
  const targets: Partial<Record<ShortcutActionId, ToggleTarget>> = {
    ...sheetTargets(host),
    ...paneTargets(host),
    ...panelTargets(host),
  };
  return {
    run: (id) => {
      if (isShortcutActionId(id)) open[id]();
    },
    key: (id) => {
      if (!isShortcutActionId(id)) return;
      const target = targets[id];
      if (target) runToggle(host, target);
      else open[id]();
    },
  };
}
