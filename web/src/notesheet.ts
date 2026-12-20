/**
 * 笔记系统控制台（v2）：三栏 + 按需信息抽屉 —— 左导航（智能视图 / 嵌套文件夹 / 标签 /
 * AI 出错记录 / 归档 / 垃圾箱）、中列表（置顶分组 / 筛选 / 排序 / 密度）、右块编辑器。
 *
 * 与旧版相比，这里只负责状态编排、保存与弹窗联动；导航、列表、抽屉、菜单与编辑器各自独立成模块。
 */
import { createEl as el } from "./chat.ts";
import { attachWindowGeom } from "./dialoggeom.ts";
import { FailPanel } from "./failpanel.ts";
import { ripeEntries, type FailLedger } from "./failures.ts";
import { tr } from "./i18n/index.ts";
import { icon } from "./icons.ts";
import { openImageLightbox } from "./lightbox.ts";
import { markSurface, mountOverlay, pushEscLayer, retireOverlay } from "./modal.ts";
import { RichEditor } from "./notes/editor.ts";
import { inlineImageHtml } from "./notes/editor-blocks.ts";
import { handoffSessionName } from "./notes/handoff.ts";
import { renderInfoDrawer } from "./notes/info-drawer.ts";
import { listViewTitle, renderNoteList, renderSegBar } from "./notes/list.ts";
import { readLayout, readMemory, writeLayout, writeMemory } from "./notes/memory.ts";
import {
  closeNoteMenus,
  closeOnOutsideClick,
  folderMenu,
  handoffMenu as openHandoffMenu,
  moreMenu,
  placePop,
  shutPop,
  sortMenu,
  statusMenu as openStatusMenu,
  templateMenu,
  type MenuHost,
} from "./notes/menus.ts";
import {
  activeNotesOf,
  buildNoteMarkdown,
  fallbackFolders,
  filterAndSortNotes,
  findFolder,
  folderIconName,
  folderIdToKind,
  formatKb,
  INBOX_ID,
  noteFolderId,
  noteTodoCount,
  noteWordCount,
  statusLabel,
  type NotesDensity,
  type NotesNavKey,
  type NotesSeg,
  type NotesSort,
} from "./notes/model.ts";
import { renderNav } from "./notes/nav.ts";
import { notePeerGuard } from "./notes/peer-guard.ts";
import {
  fetchPeerPeople,
  peerGuardHint,
  peerJson,
  readLastPeer,
  writeLastPeer,
  type PeerPerson,
  type PeerView,
  type ShotMeta,
} from "./notes/peer-sync.ts";
import { isRichEmpty, plainText, textToRich } from "./notes/rich.ts";
import type { NoteTemplate } from "./notes/templates.ts";
import type { RuleBook } from "./rules.ts";
import type { FolderIcon, Note, NoteAsset, NoteFolder, NoteStatus, NotesLayout } from "./types.ts";
import "./notes.css";

export interface NotesHost {
  send(msg: unknown): void;
  notes(): Note[];
  folders?(): NoteFolder[];
  prefill(text: string, name?: string): void;
  newSessionWith(text: string, name?: string): void;
}

export function noteMarkdown(note: Note): string {
  return buildNoteMarkdown(note);
}

interface PendingShot {
  dataUrl: string;
  name: string;
  inline: boolean;
}

export class NotesSheet {
  private readonly host: NotesHost;
  private back!: HTMLElement;
  private consoleEl!: HTMLElement;
  private navEl!: HTMLElement;
  private listTitleEl!: HTMLElement;
  private listCountEl!: HTMLElement;
  private segEl!: HTMLElement;
  private rowListEl!: HTMLElement;
  private infoEl!: HTMLElement;
  private failPanel!: FailPanel;
  private failWrap!: HTMLElement;
  private listToggle!: HTMLButtonElement;
  private headBadgeEl!: HTMLElement;
  private headCountEl!: HTMLElement;
  private gsearchEl!: HTMLInputElement;
  private crumbBtn!: HTMLButtonElement;
  private statusBtn!: HTMLButtonElement;
  private pinBtn!: HTMLButtonElement;
  private infoBtn!: HTMLButtonElement;
  private readonlyEl!: HTMLElement;
  private readonlyTextEl!: HTMLElement;
  private titleEl!: HTMLInputElement;
  private tagsRowEl!: HTMLElement;
  private toolbarEl!: HTMLElement;
  private bodyHost!: HTMLElement;
  private attachEl!: HTMLElement;
  private docTopEl!: HTMLElement;
  private docInnerEl!: HTMLElement;
  private docActionsEl!: HTMLElement;
  private emptyEl!: HTMLElement;
  private hintEl!: HTMLElement;
  private statsEl!: HTMLElement;
  private clearTrash!: HTMLButtonElement;
  private fileInput!: HTMLInputElement;
  private editor: RichEditor | null = null;
  private dropEsc: (() => void) | null = null;

  private folders: NoteFolder[] = [];
  private ledger: FailLedger | null = null;
  private layout: NotesLayout = readLayout();
  private nav: NotesNavKey = "all";
  private seg: NotesSeg = "all";
  private sort: NotesSort = "updated";
  private density: NotesDensity = "card";
  private infoOpen = false;
  private expanded: Record<string, boolean> = { bug: true };
  private tagFilter: string | null = null;
  private gq = "";
  private attachOpen = true;
  private editing: { note: Partial<Note>; dirty: boolean; pendingShots: PendingShot[] } | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private saveWaiters: Array<(note: Note | null) => void> = [];
  private pendingRestoreSel: string | null = null;
  private wantRestore = true;
  onClose: (() => void) | null = null;

  private readonly onKey = (ev: KeyboardEvent): void => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key === "\\") {
      ev.preventDefault();
      this.layout.list = this.layout.list === "closed" ? "open" : "closed";
      writeLayout(this.layout);
      this.applyLayout();
    }
  };

  constructor(host: NotesHost) {
    this.host = host;
    const mem = readMemory();
    this.nav = mem.nav;
    this.sort = mem.sort;
    this.density = mem.density;
    this.infoOpen = mem.infoOpen;
    this.expanded = mem.expanded;
    this.pendingRestoreSel = mem.sel;
    this.folders = host.folders?.() ?? [];
    this.build();
  }

  private getFolders(): NoteFolder[] {
    const provided = this.host.folders?.();
    if (provided?.length) return provided;
    return this.folders.length ? this.folders : fallbackFolders();
  }

  private build(): void {
    const back = el("div", "sheet-back notes-back");
    const sheet = markSurface(el("div", "sheet notes-sheet"), "window");
    sheet.dataset.geom = "notes";
    const head = this.buildHead();
    this.buildConsole();
    this.failPanel = new FailPanel({
      send: (msg) => this.host.send(msg),
      handoff: (anchor, text) => this.handoffMenu(anchor, text),
      say: (text, bad) => this.say(text, bad),
    });
    this.failWrap = el("div", "nc-fail-wrap");
    this.failPanel.mount(this.failWrap);
    this.consoleEl.append(this.failWrap);

    this.fileInput = el("input");
    this.fileInput.type = "file";
    this.fileInput.multiple = true;
    this.fileInput.hidden = true;
    this.fileInput.onchange = () => {
      const files = Array.from(this.fileInput.files ?? []);
      this.fileInput.value = "";
      if (files.length) void this.addFiles(files, true);
    };

    sheet.append(head, this.consoleEl, this.buildFoot(), this.fileInput);
    back.append(sheet);
    this.back = back;
    attachWindowGeom("notes", { back, panel: sheet, min: [560, 420] });
    this.applyLayout();
  }

  private buildHead(): HTMLElement {
    const head = el("div", "sheet-head notes-head");
    const listToggle = el("button", "icon-btn notes-list-toggle");
    listToggle.type = "button";
    listToggle.append(icon("sidebar", { size: 15 }));
    listToggle.setAttribute("aria-controls", "notes-list");
    listToggle.onclick = () => {
      this.layout.list = this.layout.list === "closed" ? "open" : "closed";
      writeLayout(this.layout);
      this.applyLayout();
    };
    this.listToggle = listToggle;

    const title = el("div", "notes-head-title");
    title.append(icon("notebook", { size: 15 }), el("span", "", tr("笔记")));
    this.headBadgeEl = el("span", "notes-head-badge", "");
    this.headCountEl = el("span", "notes-head-sub", "");

    const searchWrap = el("div", "notes-head-search-wrap");
    searchWrap.append(icon("search", { size: 13 }));
    const gsearch = el("input", "notes-head-search");
    gsearch.type = "search";
    gsearch.placeholder = tr("搜全部笔记、正文或 #标签");
    gsearch.setAttribute("aria-label", gsearch.placeholder);
    gsearch.oninput = () => {
      this.gq = gsearch.value.trim();
      if (this.gq && this.layout.list === "closed") {
        this.layout.list = "open";
        this.applyLayout();
      }
      this.paintAll();
    };
    searchWrap.append(gsearch);
    this.gsearchEl = gsearch;

    const split = el("div", "nc-new-split");
    const nb = el("button", "btn primary nc-new-main");
    nb.type = "button";
    nb.append(icon("plus", { size: 13 }), el("span", "", tr("新建笔记")));
    nb.onclick = () => this.newNote();
    const caret = el("button", "btn primary nc-new-caret");
    caret.type = "button";
    caret.title = tr("从模板新建");
    caret.append(icon("chevron", { size: 12 }));
    caret.onclick = () => templateMenu(caret, (tpl) => this.newNote(tpl));
    split.append(nb, caret);

    const closeBtn = el("button", "icon-btn");
    closeBtn.type = "button";
    closeBtn.title = tr("关闭");
    closeBtn.setAttribute("aria-label", tr("关闭"));
    closeBtn.append(icon("close", { size: 15 }));
    closeBtn.onclick = () => this.close();

    head.append(listToggle, title, this.headBadgeEl, this.headCountEl, el("div", "grow"), searchWrap, split, closeBtn);
    return head;
  }

  private buildConsole(): void {
    this.consoleEl = el("div", "notes-console");
    this.navEl = el("aside", "nc-nav");

    const list = el("section", "nc-list");
    list.id = "notes-list";
    const listHead = el("div", "nc-list-head");
    const top = el("div", "nc-list-top");
    this.listTitleEl = el("span", "nc-list-title", tr("全部笔记"));
    this.listCountEl = el("span", "nc-list-count", "");
    const sortBtn = el("button", "icon-btn nc-sm-btn");
    sortBtn.type = "button";
    sortBtn.title = tr("排序");
    sortBtn.append(icon("updown", { size: 13 }));
    sortBtn.onclick = () =>
      sortMenu(sortBtn, this.sort, (s) => {
        this.sort = s;
        this.remember();
        this.paintList();
      });
    const densBtn = el("button", "icon-btn nc-sm-btn");
    densBtn.type = "button";
    densBtn.title = tr("切换摘要 / 紧凑模式");
    densBtn.append(icon("sidebar", { size: 13 }));
    densBtn.onclick = () => {
      this.density = this.density === "card" ? "compact" : "card";
      this.remember();
      this.paintList();
    };
    top.append(this.listTitleEl, this.listCountEl, sortBtn, densBtn);
    this.segEl = el("div", "nc-seg");
    listHead.append(top, this.segEl);
    this.rowListEl = el("div", "nc-items");
    list.append(listHead, this.rowListEl);

    const doc = el("main", "nc-doc");
    doc.append(this.buildDocTop(), this.buildReadonlyBanner(), this.buildDocScroll(), this.buildDocActions());

    this.infoEl = el("aside", "nc-info");
    this.consoleEl.append(this.navEl, list, doc, this.infoEl);
  }

  private buildDocTop(): HTMLElement {
    const top = el("div", "nc-doc-top");
    this.crumbBtn = el("button", "nc-crumb-btn");
    this.crumbBtn.type = "button";
    this.crumbBtn.onclick = () => {
      if (!this.editing || this.isReadonly()) return;
      folderMenu(this.crumbBtn, this.getFolders(), noteFolderId(this.editing.note), (fid) => this.moveCurrent(fid));
    };
    this.statusBtn = el("button", "nc-status-chip");
    this.statusBtn.type = "button";
    this.statusBtn.onclick = () => openStatusMenu(this.statusBtn, this.menuHost(), this.editing?.note.status ?? "none");
    this.pinBtn = el("button", "icon-btn");
    this.pinBtn.type = "button";
    this.pinBtn.title = tr("置顶 / 取消置顶");
    this.pinBtn.append(icon("pin", { size: 14 }));
    this.pinBtn.onclick = () => {
      if (!this.editing || this.isReadonly()) return;
      this.togglePinCurrent();
    };
    this.infoBtn = el("button", "icon-btn");
    this.infoBtn.type = "button";
    this.infoBtn.title = tr("信息抽屉");
    this.infoBtn.append(icon("info", { size: 14 }));
    this.infoBtn.onclick = () => {
      this.infoOpen = !this.infoOpen;
      this.remember();
      this.applyLayout();
      this.paintInfo();
    };
    top.append(this.crumbBtn, el("div", "grow"), this.statusBtn, this.pinBtn, this.infoBtn);
    this.docTopEl = top;
    return top;
  }

  private buildReadonlyBanner(): HTMLElement {
    const bar = el("div", "nc-readonly");
    bar.hidden = true;
    bar.append(icon("alert", { size: 14 }));
    this.readonlyTextEl = el("span", "grow", "");
    const restore = el("button", "btn sm", tr("恢复"));
    restore.type = "button";
    restore.onclick = () => {
      const id = this.editing?.note.id;
      if (id) this.setLife(id, "active");
    };
    bar.append(this.readonlyTextEl, restore);
    this.readonlyEl = bar;
    return bar;
  }

  private buildDocScroll(): HTMLElement {
    const scroll = el("div", "nc-doc-scroll");
    this.emptyEl = el("div", "nc-empty", tr("选择一篇笔记，或点击右上角「新建笔记」"));
    const inner = el("div", "nc-doc-inner");

    this.titleEl = el("input", "nc-title");
    this.titleEl.placeholder = tr("无标题笔记");
    this.titleEl.oninput = () => {
      if (!this.editing || this.isReadonly()) return;
      this.editing.note.title = this.titleEl.value;
      this.markDirty();
    };
    this.titleEl.onkeydown = (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        this.bodyHost.focus();
      }
    };

    this.tagsRowEl = el("div", "nc-tags-row");
    this.toolbarEl = el("div", "nc-toolbar");
    this.bodyHost = el("div", "nc-body");
    this.bodyHost.setAttribute("aria-label", tr("正文"));
    this.bodyHost.dataset.ph = tr("输入 / 插入待办、提示块、折叠块或图片；截图直接粘进来");
    this.editor = new RichEditor({
      body: this.bodyHost,
      toolbar: this.toolbarEl,
      enableBlocks: true,
      onInsertImage: () => this.fileInput.click(),
      onChange: () => {
        if (!this.editing || this.isReadonly()) return;
        this.editing.note.body = this.editor?.html() ?? "";
        this.markDirty();
      },
      say: (text, bad) => this.say(text, bad),
      onFiles: (files) => void this.addFiles(files, true),
    });

    this.attachEl = el("div", "nc-attach");
    inner.append(this.titleEl, this.tagsRowEl, this.toolbarEl, this.bodyHost, this.attachEl);
    this.docInnerEl = inner;
    scroll.append(this.emptyEl, inner);
    return scroll;
  }

  private buildDocActions(): HTMLElement {
    const bar = el("div", "nc-doc-actions");
    const handoff = el("button", "btn");
    handoff.type = "button";
    handoff.append(icon("share", { size: 13 }), el("span", "", tr("交给 agent ▾")));
    handoff.onclick = () => {
      const full = this.fullNote();
      if (full)
        this.handoffMenu(
          handoff,
          buildNoteMarkdown(full, findFolder(this.getFolders(), noteFolderId(full)).name),
          full.title,
        );
    };
    const peer = el("button", "btn");
    peer.type = "button";
    peer.append(icon("users", { size: 13 }), el("span", "", tr("内网通 ▾")));
    peer.onclick = () => this.peerMenu(peer);
    const addFile = el("button", "btn ghost sm");
    addFile.type = "button";
    addFile.append(icon("clip", { size: 13 }), el("span", "", tr("添加附件")));
    addFile.onclick = () => this.fileInput.click();
    const more = el("button", "icon-btn");
    more.type = "button";
    more.title = tr("更多操作");
    more.append(icon("dots", { size: 15 }));
    more.onclick = () => {
      const id = this.editing?.note.id;
      moreMenu(more, {
        onCopyMd: () => this.copyMarkdown(),
        onArchive: id && !this.isReadonly() ? () => this.setLife(id, "archived") : undefined,
        onTrash: id && !this.editing?.note.deletedAt ? () => this.setLife(id, "trashed") : undefined,
      });
    };
    bar.append(handoff, peer, addFile, el("div", "grow"), more);
    this.docActionsEl = bar;
    return bar;
  }

  private buildFoot(): HTMLElement {
    const foot = el("div", "sheet-foot notes-foot");
    this.hintEl = el("span", "notes-hint", tr("已保存 · 独立文件"));
    this.statsEl = el("span", "notes-stats", "");
    const clear = el("button", "btn danger sm", tr("清空垃圾箱"));
    clear.type = "button";
    clear.onclick = () => this.host.send({ type: "notes.purge" });
    this.clearTrash = clear;
    foot.append(this.hintEl, this.statsEl, el("div", "grow"), clear);
    return foot;
  }

  // ---------------------------------------------------------------- 外部生命周期

  mount(parent: HTMLElement): void {
    parent.append(this.back);
    document.addEventListener("keydown", this.onKey);
    this.dropEsc = pushEscLayer({ el: this.back, onEsc: () => this.onEscape() });
    this.paintAll();
  }

  close(): void {
    this.flush();
    closeNoteMenus();
    this.editor?.destroy();
    document.removeEventListener("keydown", this.onKey);
    this.dropEsc?.();
    retireOverlay(this.back);
    this.onClose?.();
  }

  openNote(id: string): void {
    const hit = this.host.notes().find((n) => n.id === id);
    if (!hit) return;
    this.gq = "";
    this.gsearchEl.value = "";
    this.tagFilter = null;
    this.nav = hit.deletedAt ? "trash" : hit.archivedAt ? "archived" : `folder:${noteFolderId(hit)}`;
    this.load(hit);
    this.remember();
    this.paintAll();
  }

  focusComposer(): void {
    const existing = this.filtered()[0];
    if (!this.editing && existing) this.load(existing);
    if (!this.editing) this.newNote();
    else setTimeout(() => this.titleEl.focus(), 0);
  }

  setNotes(notes: Note[]): void {
    if (this.wantRestore && this.pendingRestoreSel) {
      const hit = notes.find((n) => n.id === this.pendingRestoreSel);
      if (hit) this.load(hit);
      this.wantRestore = false;
    } else if (this.editing?.note.id) {
      const latest = notes.find((n) => n.id === this.editing?.note.id);
      if (latest && !this.editing.dirty) this.editing.note = { ...latest };
    }
    this.paintAll();
  }

  setFolders(folders: NoteFolder[]): void {
    this.folders = folders;
    this.paintAll();
  }

  setFailures(ledger: FailLedger | null): void {
    this.ledger = ledger;
    this.failPanel.setLedger(ledger);
    this.paintNav();
  }

  setRules(book: RuleBook | null): void {
    this.failPanel.setRules(book);
  }

  attachFiles(files: File[]): void {
    if (!files.length || this.nav === "failures") return;
    if (!this.editing) this.newNote();
    void this.addFiles(files, true);
  }

  saved(msg: { note?: Note; error?: string }): void {
    if (msg.error) {
      this.say(msg.error, true);
      for (const w of this.saveWaiters.splice(0)) w(null);
      return;
    }
    if (msg.note && this.editing && (!this.editing.note.id || this.editing.note.id === msg.note.id)) {
      const prev = this.editing.note;
      this.editing.note = { ...msg.note, body: this.editing.dirty ? prev.body : msg.note.body };
      if (!this.editing.dirty) this.say(tr("已保存 · 独立文件"));
      if (this.editing.pendingShots.length) this.uploadPending(msg.note.id);
    }
    for (const w of this.saveWaiters.splice(0)) w(msg.note ?? null);
    this.paintAll();
  }

  shot(msg: { id?: string; path?: string; shots?: string[]; error?: string }): void {
    if (msg.error) {
      this.say(msg.error, true);
      return;
    }
    if (msg.id && this.editing?.note.id === msg.id && Array.isArray(msg.shots)) {
      this.editing.note.shots = msg.shots;
      this.paintAttachments();
    }
  }

  // ---------------------------------------------------------------- 状态与绘制

  private isReadonly(): boolean {
    return Boolean(this.editing?.note.archivedAt || this.editing?.note.deletedAt);
  }

  private filtered(): Note[] {
    return filterAndSortNotes({
      notes: this.host.notes(),
      folders: this.getFolders(),
      nav: this.nav,
      seg: this.seg,
      tag: this.tagFilter,
      query: this.gq,
      sort: this.sort,
    });
  }

  private remember(): void {
    writeMemory({
      nav: this.nav,
      sel: this.editing?.note.id ?? null,
      sort: this.sort,
      density: this.density,
      infoOpen: this.infoOpen,
      expanded: this.expanded,
    });
  }

  private applyLayout(): void {
    const failMode = this.nav === "failures" && !this.gq.trim();
    this.consoleEl.classList.toggle("nav-rail", this.layout.nav === "rail");
    this.consoleEl.classList.toggle("list-off", this.layout.list === "closed");
    this.consoleEl.classList.toggle("info-open", this.infoOpen && !failMode);
    this.consoleEl.classList.toggle("fail-mode", failMode);
    this.listToggle.hidden = failMode;
    this.listToggle.setAttribute("aria-pressed", String(this.layout.list === "closed"));
    this.infoBtn.setAttribute("aria-pressed", String(this.infoOpen));
  }

  private paintAll(): void {
    this.applyLayout();
    const act = activeNotesOf(this.host.notes());
    const pending = act.filter((n) => n.status === "pending").length;
    this.headBadgeEl.hidden = pending === 0;
    this.headBadgeEl.textContent = tr("{p1} 待办", { p1: pending });
    this.headCountEl.textContent = tr("· {p1} 篇", { p1: act.length });
    this.clearTrash.hidden = this.nav !== "trash" || !this.host.notes().some((n) => n.deletedAt);
    this.paintNav();
    this.paintList();
    this.paintEditor();
    this.paintInfo();
  }

  private paintNav(): void {
    renderNav(
      this.navEl,
      {
        notes: this.host.notes(),
        folders: this.getFolders(),
        nav: this.nav,
        tagFilter: this.tagFilter,
        searching: Boolean(this.gq.trim()),
        rail: this.layout.nav === "rail",
        expanded: this.expanded,
        ripeFailures: ripeEntries(this.ledger).length,
      },
      {
        selectNav: (key) => {
          this.flush();
          this.gq = "";
          this.gsearchEl.value = "";
          this.nav = key;
          if (key === "archived" || key === "trash") this.seg = "all";
          if (this.layout.nav === "rail") {
            this.layout.nav = "open";
            writeLayout(this.layout);
          }
          const list = this.filtered();
          if (key !== "failures" && (!this.editing?.note.id || !list.some((n) => n.id === this.editing?.note.id))) {
            this.load(list[0] ?? null);
          }
          this.remember();
          this.paintAll();
        },
        toggleExpand: (fid) => {
          this.expanded[fid] = this.expanded[fid] === false;
          this.remember();
          this.paintNav();
        },
        toggleTag: (tag) => {
          this.tagFilter = this.tagFilter === tag ? null : tag;
          this.paintAll();
        },
        clearTag: () => {
          this.tagFilter = null;
          this.paintAll();
        },
        toggleRail: () => {
          this.layout.nav = this.layout.nav === "rail" ? "open" : "rail";
          writeLayout(this.layout);
          this.applyLayout();
          this.paintNav();
        },
        saveFolder: (input: { id?: string; parentId?: string | null; name: string; icon?: FolderIcon }) =>
          this.host.send({ type: "notes.folder.save", ...input }),
        deleteFolder: (id) => {
          this.host.send({ type: "notes.folder.delete", id });
          if (this.nav === `folder:${id}`) this.nav = `folder:${INBOX_ID}`;
          this.paintAll();
        },
      },
    );
  }

  private paintList(): void {
    const list = this.filtered();
    this.listTitleEl.textContent = listViewTitle({
      nav: this.nav,
      query: this.gq,
      tag: this.tagFilter,
      folders: this.getFolders(),
    });
    this.listCountEl.textContent = tr("{p1} 篇", { p1: list.length });
    const actions = {
      select: (id: string) => {
        const hit = this.host.notes().find((n) => n.id === id);
        if (!hit) return;
        this.flush();
        this.load(hit);
        this.remember();
        this.paintAll();
      },
      setSeg: (seg: NotesSeg) => {
        this.seg = seg;
        this.paintList();
      },
      togglePin: (id: string, pinned: boolean) => this.host.send({ type: "notes.pin", id, pinned }),
      setLife: (id: string, life: "active" | "archived" | "trashed") => this.setLife(id, life),
      purge: (id: string) => this.host.send({ type: "notes.purge", id }),
    };
    const state = {
      notes: list,
      folders: this.getFolders(),
      nav: this.nav,
      seg: this.seg,
      sort: this.sort,
      density: this.density,
      query: this.gq,
      tag: this.tagFilter,
      selectedId: this.editing?.note.id ?? null,
    };
    renderSegBar(this.segEl, state, actions);
    renderNoteList(this.rowListEl, state, actions);
  }

  private paintEditor(): void {
    const has = Boolean(this.editing);
    this.emptyEl.hidden = has;
    this.docInnerEl.hidden = !has;
    this.docTopEl.hidden = !has;
    this.docActionsEl.hidden = !has;
    if (!this.editing) {
      this.readonlyEl.hidden = true;
      this.statsEl.textContent = "";
      return;
    }
    const n = this.editing.note;
    const ro = this.isReadonly();
    const f = findFolder(this.getFolders(), noteFolderId(n));
    this.crumbBtn.replaceChildren(icon(folderIconName(f.icon), { size: 13 }), el("span", "", f.name));
    const status = n.status ?? "none";
    this.statusBtn.className = `nc-status-chip ${status}`;
    this.statusBtn.replaceChildren(
      ...(status !== "none" ? [el("span", `nc-status-dot ${status}`)] : []),
      el("span", "", statusLabel(status)),
    );
    this.pinBtn.setAttribute("aria-pressed", String(Boolean(n.pinned)));
    this.readonlyEl.hidden = !ro;
    if (ro)
      this.readonlyTextEl.textContent = n.deletedAt
        ? tr("在垃圾箱中（只读），恢复后可继续编辑")
        : tr("已归档（只读），恢复后可继续编辑");

    this.titleEl.readOnly = ro;
    if (document.activeElement !== this.titleEl) this.titleEl.value = n.title ?? "";
    this.bodyHost.contentEditable = ro ? "false" : "true";
    this.toolbarEl.hidden = ro;
    this.paintTags();
    this.paintAttachments();
    const words = noteWordCount(n);
    const td = noteTodoCount(n);
    this.statsEl.textContent = td.total
      ? tr("{p1} 字 · {p2}/{p3} 待办", { p1: words, p2: td.done, p3: td.total })
      : tr("{p1} 字", { p1: words });
  }

  private paintTags(): void {
    const n = this.editing?.note;
    if (!n) return;
    const ro = this.isReadonly();
    const tags = n.tags ?? [];
    this.tagsRowEl.replaceChildren();
    for (const t of tags) {
      const chip = el("span", "nc-doc-tag", `#${t}`);
      if (!ro) {
        const rm = el("button", "nc-doc-tag-rm");
        rm.type = "button";
        rm.append(icon("close", { size: 10 }));
        rm.onclick = () => this.updateTags(tags.filter((x) => x !== t));
        chip.append(rm);
      }
      this.tagsRowEl.append(chip);
    }
    if (!ro) {
      const inp = el("input", "nc-doc-tag-input");
      inp.placeholder = tr("+ 添加标签");
      inp.onkeydown = (ev) => {
        if (ev.key === "Enter" || ev.key === ",") {
          ev.preventDefault();
          const v = inp.value.trim().replace(/^#+/, "");
          if (v && !tags.includes(v)) this.updateTags([...tags, v]);
          inp.value = "";
        }
      };
      this.tagsRowEl.append(inp);
    }
  }

  private paintAttachments(): void {
    const n = this.editing?.note;
    if (!n) return;
    const assets = n.assets ?? [];
    const pending = this.editing?.pendingShots ?? [];
    const total = assets.length + pending.length;
    this.attachEl.hidden = total === 0;
    if (!total) return;

    const head = el("button", "nc-attach-head");
    head.type = "button";
    head.append(icon("chevron", { size: 12 }), el("span", "", tr("附件与资源（{p1}）", { p1: total })));
    head.classList.toggle("open", this.attachOpen);
    head.onclick = () => {
      this.attachOpen = !this.attachOpen;
      this.paintAttachments();
    };
    this.attachEl.replaceChildren(head);
    if (!this.attachOpen) return;

    const grid = el("div", "nc-attach-grid");
    const ro = this.isReadonly();
    for (const a of assets) grid.append(this.assetTile(n.id ?? "", a, ro));
    for (const p of pending) {
      const tile = el("div", "nc-attach-tile");
      tile.append(icon("image", { size: 14 }), el("span", "nc-attach-name", p.name));
      grid.append(tile);
    }
    this.attachEl.append(grid);
  }

  private assetTile(noteId: string, a: NoteAsset, ro: boolean): HTMLElement {
    const url = `/api/notes/asset?note=${encodeURIComponent(noteId)}&id=${encodeURIComponent(a.id)}`;
    const tile = el("div", "nc-attach-tile");
    tile.append(icon(a.kind === "image" ? "image" : "file", { size: 14 }));
    const info = el("div", "nc-attach-info");
    const link = el("a", "nc-attach-name", a.name);
    link.href = url;
    link.target = "_blank";
    if (a.kind === "image") {
      link.onclick = (ev) => {
        ev.preventDefault();
        openImageLightbox(url, a.name);
      };
    }
    info.append(link, el("div", "nc-attach-sub", formatKb(a.size)));
    tile.append(info);
    if (!ro && a.kind === "image") {
      const embed = el("button", "btn ghost sm", tr("插入"));
      embed.type = "button";
      embed.onclick = () => this.editor?.insertBlockHtml(inlineImageHtml({ noteId, assetId: a.id, name: a.name }));
      tile.append(embed);
    }
    if (!ro) {
      const del = el("button", "icon-btn nc-sm-btn");
      del.type = "button";
      del.title = tr("删除附件");
      del.append(icon("close", { size: 12 }));
      del.onclick = () => this.host.send({ type: "notes.asset.remove", id: noteId, assetId: a.id });
      tile.append(del);
    }
    return tile;
  }

  private paintInfo(): void {
    if (!this.infoOpen) return;
    renderInfoDrawer(this.infoEl, this.fullNote(), this.getFolders(), {
      copyMarkdown: () => this.copyMarkdown(),
      exportHtml: () => this.exportHtml(),
    });
  }

  // ---------------------------------------------------------------- 编辑 / 保存 / 上传

  private load(note: Note | null): void {
    if (!note) {
      this.editing = null;
      this.editor?.setHtml("");
      return;
    }
    const body = note.body ? textToRich(note.body) : "";
    this.editing = { note: { ...note, body }, dirty: false, pendingShots: [] };
    this.editor?.setHtml(body);
  }

  private newNote(tpl?: NoteTemplate): void {
    this.flush();
    const fid = tpl?.preferFolder
      ? this.nav.startsWith("folder:")
        ? this.nav.slice(7)
        : tpl.preferFolder
      : this.nav.startsWith("folder:")
        ? this.nav.slice(7)
        : INBOX_ID;
    const body = tpl?.body ?? "<p><br></p>";
    this.editing = {
      note: {
        folderId: fid,
        kind: folderIdToKind(fid),
        status: tpl?.status ?? (fid === "bug" ? "pending" : "none"),
        title: tpl?.title ?? "",
        body,
        tags: tpl?.tags ? [...tpl.tags] : [],
        pinned: false,
        shots: [],
        assets: [],
      },
      dirty: Boolean(tpl?.title),
      pendingShots: [],
    };
    if (this.nav === "archived" || this.nav === "trash" || this.nav === "failures") this.nav = "all";
    this.editor?.setHtml(body);
    this.paintAll();
    if (tpl?.title) this.save();
    setTimeout(() => this.titleEl.focus(), 0);
  }

  private markDirty(): void {
    if (!this.editing) return;
    this.editing.dirty = true;
    this.say(tr("保存中…"));
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.save(), 360);
    const td = noteTodoCount(this.editing.note);
    const words = noteWordCount(this.editing.note);
    this.statsEl.textContent = td.total
      ? tr("{p1} 字 · {p2}/{p3} 待办", { p1: words, p2: td.done, p3: td.total })
      : tr("{p1} 字", { p1: words });
  }

  private save(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.editing) return;
    const n = this.editing.note;
    const hasContent = Boolean((n.title ?? "").trim() || !isRichEmpty(n.body ?? ""));
    if (!n.id && !hasContent) return;
    this.editing.dirty = false;
    this.host.send({
      type: "notes.save",
      id: n.id,
      folderId: noteFolderId(n),
      kind: folderIdToKind(noteFolderId(n)),
      status: n.status ?? "none",
      title: n.title ?? "",
      body: n.body ?? "",
      tags: n.tags ?? [],
      pinned: Boolean(n.pinned),
    });
  }

  private flush(): void {
    if (this.editing?.dirty) this.save();
  }

  private updateTags(tags: string[]): void {
    if (!this.editing) return;
    this.editing.note.tags = tags;
    if (this.editing.note.id) this.host.send({ type: "notes.tags", id: this.editing.note.id, tags });
    this.paintTags();
  }

  private moveCurrent(folderId: string): void {
    if (!this.editing) return;
    this.editing.note.folderId = folderId;
    this.editing.note.kind = folderIdToKind(folderId);
    if (this.editing.note.id) this.host.send({ type: "notes.move", id: this.editing.note.id, folderId });
    this.paintEditor();
  }

  private togglePinCurrent(): void {
    if (!this.editing) return;
    const next = !this.editing.note.pinned;
    this.editing.note.pinned = next;
    if (this.editing.note.id) this.host.send({ type: "notes.pin", id: this.editing.note.id, pinned: next });
    this.paintEditor();
  }

  private setStatus(status: NoteStatus): void {
    if (!this.editing) return;
    this.editing.note.status = status;
    if (this.editing.note.id) this.host.send({ type: "notes.status", id: this.editing.note.id, status });
    this.paintEditor();
  }

  private setLife(id: string, life: "active" | "archived" | "trashed"): void {
    this.host.send({ type: "notes.life", id, life });
    if (this.editing?.note.id === id) {
      if (life === "active") {
        this.editing.note.archivedAt = null;
        this.editing.note.deletedAt = null;
      } else if (life === "archived") {
        this.editing.note.archivedAt = Date.now();
        this.editing.note.deletedAt = null;
      } else {
        this.editing.note.deletedAt = Date.now();
      }
    }
    this.paintAll();
  }

  private async addFiles(files: File[], inlineIfImage: boolean): Promise<void> {
    if (!this.editing || this.isReadonly()) return;
    for (const file of files) {
      const dataUrl = await readDataUrl(file);
      const isImg = file.type.startsWith("image/");
      if (!this.editing.note.id) {
        this.editing.pendingShots.push({ dataUrl, name: file.name || "shot.png", inline: inlineIfImage && isImg });
        this.save();
        continue;
      }
      await this.uploadAsset(
        this.editing.note.id,
        dataUrl,
        file.name || "attachment",
        file.type,
        inlineIfImage && isImg,
      );
    }
    this.paintAttachments();
  }

  private uploadPending(id: string): void {
    if (!this.editing) return;
    const queue = this.editing.pendingShots.splice(0);
    for (const item of queue) void this.uploadAsset(id, item.dataUrl, item.name, undefined, item.inline);
  }

  private async uploadAsset(id: string, dataUrl: string, name: string, mime?: string, inline?: boolean): Promise<void> {
    try {
      const out = await peerJson<{ asset: NoteAsset; note?: Note }>("/api/notes/asset", {
        method: "POST",
        body: JSON.stringify({ noteId: id, name, mime, dataUrl, inline: Boolean(inline) }),
      });
      if (this.editing?.note.id === id && out.note) {
        this.editing.note.assets = out.note.assets;
        this.editing.note.shots = out.note.shots;
      }
      if (inline && out.asset.kind === "image" && this.editing?.note.id === id) {
        this.editor?.insertBlockHtml(inlineImageHtml({ noteId: id, assetId: out.asset.id, name: out.asset.name }));
      }
      this.paintAttachments();
    } catch (err) {
      this.say(String((err as Error)?.message ?? err), true);
    }
  }

  // ---------------------------------------------------------------- 菜单 / 出口 / 内网通

  private menuHost(): MenuHost {
    return {
      editingId: () => this.editing?.note.id,
      setStatus: (s) => this.setStatus(s),
      setLife: (id, life) => this.setLife(id, life),
      prefill: (text, name) => this.host.prefill(text, name),
      newSessionWith: (text, name) => this.host.newSessionWith(text, name),
      close: () => this.close(),
    };
  }

  private handoffMenu(anchor: HTMLElement, text: string, title?: string): void {
    openHandoffMenu(anchor, text, title, this.menuHost(), handoffSessionName);
  }

  private fullNote(): Note | null {
    if (!this.editing) return null;
    const n = this.editing.note;
    return {
      id: n.id ?? "",
      folderId: noteFolderId(n),
      kind: folderIdToKind(noteFolderId(n)),
      status: n.status ?? "none",
      title: n.title ?? plainText(n.body ?? "").slice(0, 60),
      body: n.body ?? "",
      tags: n.tags ?? [],
      pinned: Boolean(n.pinned),
      shots: n.shots ?? [],
      assets: n.assets ?? [],
      createdAt: n.createdAt ?? Date.now(),
      updatedAt: n.updatedAt ?? Date.now(),
      archivedAt: n.archivedAt ?? null,
      deletedAt: n.deletedAt ?? null,
      origin: n.origin,
    };
  }

  private copyMarkdown(): void {
    const n = this.fullNote();
    if (!n) return;
    const md = buildNoteMarkdown(n, findFolder(this.getFolders(), noteFolderId(n)).name);
    navigator.clipboard?.writeText(md).catch(() => {});
    this.say(tr("已复制 Markdown"));
  }

  private exportHtml(): void {
    const n = this.fullNote();
    if (!n) return;
    const blob = new Blob(
      [`<!doctype html><meta charset="utf-8"><title>${n.title}</title><h1>${n.title}</h1>${n.body}`],
      {
        type: "text/html;charset=utf-8",
      },
    );
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${(n.title || "note").replace(/[\\/:*?"<>|]/g, "_")}.html`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  private peerMenu(anchor: HTMLElement): void {
    closeNoteMenus();
    const pop = markSurface(el("div", "note-handoff note-peer-menu"), "menu");
    pop.append(el("div", "handoff-hint", tr("正在检查内网通状态…")));
    placePop(pop, anchor);
    closeOnOutsideClick(pop);
    const full = this.fullNote();
    const blank = !full || (!full.title.trim() && isRichEmpty(full.body));
    const tooBig = full ? notePeerGuard(full.title, full.body, full.shots.length) : null;
    void peerJson<PeerView>("/api/peer")
      .then((view) => {
        if (!pop.isConnected) return;
        pop.replaceChildren();
        const why = view.enabled ? "" : view.reason || tr("内网通没启用");
        const b = el("button");
        b.disabled = Boolean(why) || blank || Boolean(tooBig);
        b.append(
          el("span", "handoff-label", tr("提交给好友")),
          el(
            "span",
            "handoff-hint",
            why || (blank ? tr("先写点东西") : tooBig ? peerGuardHint(tooBig) : tr("打包发送并附带截图")),
          ),
        );
        b.onclick = () => {
          shutPop(pop);
          void this.submitToPeer();
        };
        pop.append(b);
        placePop(pop, anchor);
      })
      .catch((err: Error) => {
        if (pop.isConnected) pop.replaceChildren(el("div", "handoff-hint", err.message));
      });
  }

  private async submitToPeer(): Promise<void> {
    const saved = await this.saveAndWait();
    if (!saved) return;
    const person = await this.pickPeer(tr("提交给好友"));
    if (!person) return;
    const measured = saved.shots.length
      ? await peerJson<{ shots: ShotMeta[] }>("/api/notes/measure", {
          method: "POST",
          body: JSON.stringify({ paths: saved.shots }),
        })
      : { shots: [] };
    const mappedKind = folderIdToKind(noteFolderId(saved));
    const mappedStatus = saved.status === "none" ? "pending" : saved.status;
    const ok = await this.confirmPeerSubmit(saved, person, mappedKind, mappedStatus, measured.shots.length);
    if (!ok) return;
    writeLastPeer(person.nodeId);
    await peerJson("/api/peer/sendnote", {
      method: "POST",
      body: JSON.stringify({
        peer: person.nodeId,
        note: {
          title: saved.title,
          body: saved.body,
          kind: mappedKind,
          status: mappedStatus,
          shots: measured.shots,
          noteCreatedAt: saved.createdAt,
          noteUpdatedAt: saved.updatedAt,
        },
      }),
    });
    for (const filePath of saved.shots) {
      await peerJson("/api/peer/sendfile", {
        method: "POST",
        body: JSON.stringify({ peer: person.nodeId, path: filePath }),
      });
    }
    this.say(tr("已发送给 {p1}", { p1: person.nickname || person.hostname }));
  }

  private saveAndWait(): Promise<Note | null> {
    return new Promise((resolve) => {
      if (!this.editing?.dirty && this.editing?.note.id) {
        resolve(this.fullNote());
        return;
      }
      this.saveWaiters.push(resolve);
      this.save();
      setTimeout(() => {
        const idx = this.saveWaiters.indexOf(resolve);
        if (idx >= 0) {
          this.saveWaiters.splice(idx, 1);
          resolve(null);
        }
      }, 6000);
    });
  }

  private confirmPeerSubmit(
    note: Note,
    person: PeerPerson,
    kind: string,
    status: string,
    shotCount: number,
  ): Promise<boolean> {
    return new Promise((resolve) => {
      const back = el("div", "nc-modal-back");
      const card = markSurface(el("div", "peer-pick"), "window");
      attachWindowGeom("notes-submit", { back, panel: card, min: [380, 260] });
      const head = el("div", "nc-modal-head", tr("确认发送给好友"));
      const body = el("div", "nc-modal-body");
      const fileCount = (note.assets ?? []).filter((a) => a.kind === "file").length;
      const summary = el("div", "nc-info-path");
      summary.textContent = `${note.title}\n→ ${person.nickname || person.hostname}\n${kind} / ${status} · ${shotCount} img${fileCount ? ` · ${fileCount} file (not synced)` : ""}`;
      body.append(summary);
      const foot = el("div", "nc-modal-foot");
      const cancel = el("button", "btn", tr("取消"));
      const send = el("button", "btn primary", tr("发送"));
      const done = (v: boolean): void => {
        drop();
        retireOverlay(back);
        resolve(v);
      };
      const drop = pushEscLayer({ el: back, onEsc: () => done(false) });
      cancel.onclick = () => done(false);
      send.onclick = () => done(true);
      foot.append(cancel, send);
      card.append(head, body, foot);
      back.append(card);
      mountOverlay(back);
    });
  }

  private pickPeer(title: string): Promise<PeerPerson | null> {
    return new Promise((resolve) => {
      const back = el("div", "nc-modal-back");
      const card = markSurface(el("div", "peer-pick"), "window");
      attachWindowGeom("notes-pick", { back, panel: card, min: [380, 280] });
      const head = el("div", "nc-modal-head", title);
      const listEl = el("div", "nc-modal-body");
      listEl.append(el("div", "handoff-hint", tr("正在读取好友列表…")));
      const foot = el("div", "nc-modal-foot");
      const cancel = el("button", "btn", tr("取消"));
      cancel.type = "button";
      const done = (p: PeerPerson | null): void => {
        dropPickEsc();
        retireOverlay(back);
        resolve(p);
      };
      const dropPickEsc = pushEscLayer({ el: back, onEsc: () => done(null) });
      cancel.onclick = () => done(null);
      foot.append(cancel);
      const last = readLastPeer();
      void fetchPeerPeople().then((people) => {
        listEl.replaceChildren();
        if (!people.length) listEl.append(el("div", "handoff-hint", tr("暂无在线好友")));
        for (const p of people) {
          const b = el("button", "btn");
          b.type = "button";
          b.disabled = !p.online;
          b.textContent = `${p.nickname || p.hostname}${p.nodeId === last ? ` (${tr("上次")})` : ""}${p.online ? "" : ` (${tr("离线")})`}`;
          b.onclick = () => done(p);
          listEl.append(b);
        }
      });
      card.append(head, listEl, foot);
      back.append(card);
      mountOverlay(back);
    });
  }

  private onEscape(): void {
    if (closeNoteMenus()) return;
    if (this.gq) {
      this.gq = "";
      this.gsearchEl.value = "";
      this.paintAll();
      return;
    }
    this.close();
  }

  private say(text: string, bad = false): void {
    this.hintEl.textContent = text;
    this.hintEl.classList.toggle("bad", bad);
  }
}

function readDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result ?? ""));
    r.onerror = () => reject(r.error ?? new Error("read failed"));
    r.readAsDataURL(file);
  });
}
