/**
 * 预览浮窗头部（#1157）：左列箭头 + 文件名，中间 浏览/预览/编辑/对照，右列工具，全部压在一行里。
 * 面板窄下来时按「复制路径 → 新标签页 → 默认程序 → 引用到输入框 → 刷新 → 翻译 → 渲染/源码 → 后退/前进」
 * 的顺序往右列尾部收进「⋯」菜单，关闭与全屏永远留着。
 */
import { createEl as el } from "./chat.ts";
import { MAX_EDIT_BYTES } from "./file-editor.ts";
import { fmtSize } from "./fmtsize.ts";
import { tr } from "./i18n/index.ts";
import { face, fileIcon, icon, isIconName } from "./icons.ts";
import type { PreviewInfo } from "./types.ts";
import type { Viewer, ViewerPane } from "./viewer-state.ts";

export interface ViewerHeaderHost {
  /** 浏览态没记住目录时的兜底（当前会话的 cwd）。 */
  cwd: string | undefined;
  hist: { at: number; steps: readonly unknown[] };
  atParentEntry: boolean;
  canEdit: boolean;
  canTranslate: boolean;
  desktopOpen: boolean;
  onStep(delta: number): void;
  onPane(pane: ViewerPane): void;
  onTranslate(): void;
  onMode(mode: "render" | "source"): void;
  onRefresh(): void;
  onOpenInApp(info: PreviewInfo): void;
  onOpenRaw(info: PreviewInfo): void;
  onCopyPath(path: string): void;
  onInsertPath(path: string): void;
  onFull(full: boolean): void;
  onClose(): void;
}

interface MenuTile {
  order: number;
  label: string;
  icon: string;
  disabled?: boolean;
  action: () => void;
}

interface Collapsible {
  el: HTMLElement;
  tiles: MenuTile[];
}

const CLEANUPS = new WeakMap<HTMLElement, () => void>();

function toolBtn(faceNode: Node, tip: string, fn: () => void): HTMLButtonElement {
  const b = el("button", "viewer-btn");
  b.append(faceNode);
  b.title = tip;
  b.onclick = fn;
  return b;
}

function editReason(info: PreviewInfo | null): string {
  if (!info) return tr("先预览一个文本文件");
  if (info.kind === "binary") return tr("二进制文件改不了");
  if (info.size > MAX_EDIT_BYTES) return tr("超过 2 MB，浏览器里改不了");
  return tr("只有 md / text 能编辑");
}

function translateReason(info: PreviewInfo | null): string {
  if (!info) return tr("先预览一个文本文件");
  if (info.kind !== "markdown" && info.kind !== "text") return tr("只有 md / text 能翻译");
  return tr("超过 512 KB，不在预览里翻");
}

function paneButton(
  pane: ViewerPane,
  label: string,
  active: boolean,
  disabled: boolean,
  reason: string,
  host: ViewerHeaderHost,
): HTMLButtonElement {
  const b = el("button", active ? "on" : "", label);
  b.disabled = disabled;
  if (disabled) b.title = reason;
  b.onclick = () => host.onPane(pane);
  return b;
}

function viewerName(v: Viewer, info: PreviewInfo | null, browsing: boolean): string {
  if (info?.name) return info.name;
  if (v.ext) return v.ext.label;
  if (browsing) return tr("浏览本机文件");
  return v.path.split(/[\\/]/).filter(Boolean).pop() ?? v.path;
}

function viewerSubText(v: Viewer, host: ViewerHeaderHost, info: PreviewInfo | null, browsing: boolean): string {
  if (info) return `${info.abs} · ${fmtSize(info.size)}`;
  if (v.ext) return v.ext.url;
  if (!browsing) return v.path;
  return v.lastDir ? v.lastDir : (host.cwd ?? tr("此电脑"));
}

function buildLeft(
  v: Viewer,
  host: ViewerHeaderHost,
  info: PreviewInfo | null,
  collapsibles: Collapsible[],
): HTMLElement {
  const browsing = v.pane === "browse";
  const name = viewerName(v, info, browsing);
  const subText = viewerSubText(v, host, info, browsing);
  const left = el("div", "viewer-left");

  const nav = el("div", "viewer-nav");
  const back = toolBtn(icon("back", { size: 16 }), "", () => host.onStep(-1));
  back.title = host.atParentEntry ? tr("返回上一个面板（Esc）") : tr("后退（Alt+←）");
  back.disabled = host.hist.at <= 0 && !host.atParentEntry;
  const fwd = toolBtn(icon("forward", { size: 16 }), tr("前进（Alt+→）"), () => host.onStep(1));
  fwd.disabled = host.hist.at >= host.hist.steps.length - 1;
  nav.append(back, fwd);
  collapsibles.push({
    el: nav,
    tiles: [
      { order: 70, label: tr("后退"), icon: "back", action: () => host.onStep(-1), disabled: back.disabled },
      { order: 71, label: tr("前进"), icon: "forward", action: () => host.onStep(1), disabled: fwd.disabled },
    ],
  });

  const titles = el("div", "viewer-titles");
  const title = el("div", "viewer-title");
  title.title = info?.abs ?? subText;
  const viewerFace = el("span", "viewer-ico");
  viewerFace.append(icon(browsing && !info ? "folder" : v.ext ? "link" : fileIcon(name), { size: 14 }));
  title.append(viewerFace, el("span", "viewer-name", name));
  // `.viewer-path` 留给探针读原文，视觉上交给 tooltip（sr-only 不能 display:none，innerText 会空）。
  const sub = el("div", "viewer-path", subText);
  sub.title = info?.abs ?? subText;
  titles.append(title, sub);

  left.append(nav, titles);
  return left;
}

function buildPanes(v: Viewer, host: ViewerHeaderHost, info: PreviewInfo | null): HTMLElement {
  const panes = el("div", "viewer-seg pane-seg");
  const items: [ViewerPane, string][] = [
    ["browse", tr("浏览")],
    ["preview", tr("预览")],
    ["edit", tr("编辑")],
    ["translate", tr("对照")],
  ];
  for (const [pane, label] of items) {
    const disabled =
      (pane === "edit" && !host.canEdit) ||
      (pane === "preview" && !info) ||
      (pane === "translate" && !host.canTranslate);
    const reason = pane === "edit" ? editReason(info) : translateReason(info);
    panes.append(paneButton(pane, label, v.pane === pane, disabled, reason, host));
  }
  return panes;
}

function buildCenter(
  v: Viewer,
  host: ViewerHeaderHost,
  info: PreviewInfo | null,
  collapsibles: Collapsible[],
): HTMLElement {
  const center = el("div", "viewer-center");
  center.append(buildPanes(v, host, info));
  if (info && (info.kind === "markdown" || info.kind === "html") && v.pane === "preview") {
    const seg = el("div", "viewer-seg viewer-mode-seg");
    const tiles: MenuTile[] = [];
    for (const [mode, label] of [
      ["render", tr("渲染")],
      ["source", tr("源码")],
    ] as const) {
      const b = el("button", v.mode === mode ? "on" : "", label);
      b.title = label;
      b.onclick = () => host.onMode(mode);
      seg.append(b);
      tiles.push({
        order: mode === "render" ? 60 : 61,
        label,
        icon: mode === "render" ? "eye" : "fileCode",
        action: () => host.onMode(mode),
      });
    }
    center.append(seg);
    collapsibles.push({ el: seg, tiles });
  }
  return center;
}

function buildRight(
  v: Viewer,
  host: ViewerHeaderHost,
  info: PreviewInfo | null,
  collapsibles: Collapsible[],
  more: HTMLButtonElement,
): HTMLElement {
  const right = el("div", "viewer-right");
  const add = (el: HTMLElement) => right.append(el);

  const refresh = toolBtn(icon("refresh", { size: 16 }), tr("刷新（重新读取文件）"), () => host.onRefresh());
  add(refresh);
  collapsibles.push({
    el: refresh,
    tiles: [{ order: 50, label: tr("刷新"), icon: "refresh", action: () => host.onRefresh() }],
  });

  if (host.canTranslate) {
    const translate = toolBtn(face(tr("译")), tr("翻译对照：翻成别的语言，左右对着看"), () => host.onTranslate());
    if (v.pane === "translate") translate.classList.add("on");
    add(translate);
    collapsibles.push({
      el: translate,
      tiles: [{ order: 55, label: tr("翻译对照"), icon: tr("译"), action: () => host.onTranslate() }],
    });
  }

  if (info) {
    const insert = toolBtn(icon("clip", { size: 16 }), tr("把这个路径引用到输入框"), () => host.onInsertPath(info.abs));
    add(insert);
    collapsibles.push({
      el: insert,
      tiles: [{ order: 40, label: tr("引用到输入框"), icon: "clip", action: () => host.onInsertPath(info.abs) }],
    });

    if (info.kind !== "binary" && host.desktopOpen) {
      const openInApp = toolBtn(icon("monitor", { size: 16 }), tr("用默认程序打开"), () => host.onOpenInApp(info));
      add(openInApp);
      collapsibles.push({
        el: openInApp,
        tiles: [{ order: 30, label: tr("用默认程序打开"), icon: "monitor", action: () => host.onOpenInApp(info) }],
      });
    }
    const open = toolBtn(icon("external", { size: 16 }), tr("在新标签页打开"), () => host.onOpenRaw(info));
    add(open);
    collapsibles.push({
      el: open,
      tiles: [{ order: 20, label: tr("在新标签页打开"), icon: "external", action: () => host.onOpenRaw(info) }],
    });
    const copy = toolBtn(icon("copy", { size: 16 }), tr("复制路径"), () => host.onCopyPath(info.abs));
    add(copy);
    collapsibles.push({
      el: copy,
      tiles: [{ order: 10, label: tr("复制路径"), icon: "copy", action: () => host.onCopyPath(info.abs) }],
    });
  }

  add(more);
  const full = toolBtn(icon(v.full ? "collapse" : "expand", { size: 16 }), v.full ? tr("退出全屏") : tr("全屏"), () =>
    host.onFull(!v.full),
  );
  if (v.full) full.classList.add("on");
  add(full);
  add(toolBtn(icon("close", { size: 16 }), tr("关闭（Esc）"), () => host.onClose()));
  return right;
}

function buildMenu(menu: HTMLElement, collapsibles: Collapsible[], hiddenCount: number, close: () => void): void {
  menu.replaceChildren();
  const caption = el("div", "ov-caption", tr("已收起的操作"));
  menu.append(caption);
  const tiles = collapsibles
    .slice(0, hiddenCount)
    .flatMap((c) => c.tiles)
    .sort((a, b) => a.order - b.order);
  for (const tile of tiles) {
    const b = el("button", "ov-item");
    const ic = el("span", "ov-ico");
    if (isIconName(tile.icon)) ic.append(icon(tile.icon, { size: 15 }));
    else ic.textContent = tile.icon;
    b.append(ic, el("span", "ov-label", tile.label));
    b.disabled = Boolean(tile.disabled);
    b.onclick = () => {
      close();
      tile.action();
    };
    menu.append(b);
  }
}

function hasHeaderRoom(head: HTMLElement, left: HTMLElement, center: HTMLElement, right: HTMLElement): boolean {
  const cs = getComputedStyle(head);
  const pad = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
  const gap = parseFloat(cs.columnGap) || 0;
  const room = head.clientWidth - pad - gap * 2 - center.offsetWidth - right.offsetWidth;
  const navHidden = Boolean(left.querySelector(".viewer-nav")?.hasAttribute("hidden"));
  return room >= (navHidden ? 60 : 112);
}

/** 画一遍预览头部；重复调用会先拆掉上一次的 ResizeObserver 与菜单监听。 */
export function paintViewerHeader(v: Viewer, host: ViewerHeaderHost): void {
  const head = v.head;
  CLEANUPS.get(head)?.();
  head.replaceChildren();
  const info = v.info;
  const collapsibles: Collapsible[] = [];
  const left = buildLeft(v, host, info, collapsibles);

  const menu = el("div", "viewer-menu");
  menu.hidden = true;
  const more = el("button", "viewer-btn viewer-more");
  more.append(icon("dots", { size: 16 }));
  more.title = tr("更多操作");
  more.setAttribute("aria-haspopup", "menu");
  more.setAttribute("aria-expanded", "false");
  more.hidden = true;

  const tools = el("div", "viewer-tools");
  const center = buildCenter(v, host, info, collapsibles);
  const right = buildRight(v, host, info, collapsibles, more);
  right.append(menu);
  tools.append(center, right);
  head.append(left, tools);
  collapsibles.sort((a, b) => Math.min(...a.tiles.map((t) => t.order)) - Math.min(...b.tiles.map((t) => t.order)));

  let hiddenCount = 0;
  let menuOpen = false;

  const close = () => {
    if (!menuOpen) return;
    menuOpen = false;
    menu.hidden = true;
    more.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", onOutside, true);
    document.removeEventListener("keydown", onKey, true);
  };
  const onOutside = (ev: Event) => {
    if (!right.contains(ev.target as Node)) close();
  };
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key !== "Escape") return;
    ev.preventDefault();
    ev.stopPropagation();
    close();
  };
  const openMenu = () => {
    buildMenu(menu, collapsibles, hiddenCount, close);
    menu.hidden = false;
    menuOpen = true;
    more.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", onOutside, true);
    document.addEventListener("keydown", onKey, true);
  };
  more.onclick = () => {
    if (menuOpen) close();
    else openMenu();
  };

  const applyCount = (n: number) => {
    collapsibles.forEach((c, i) => {
      c.el.hidden = i < n;
    });
    hiddenCount = n;
    more.hidden = n === 0;
  };
  const fits = () => hasHeaderRoom(head, left, center, right);
  const sync = () => {
    if (!head.isConnected || head.clientWidth <= 0) return;
    close();
    applyCount(0);
    if (fits()) return;
    for (let n = 1; n <= collapsibles.length; n++) {
      applyCount(n);
      if (fits()) return;
    }
  };

  const ro = new ResizeObserver(() => sync());
  ro.observe(head);
  CLEANUPS.set(head, () => {
    ro.disconnect();
    close();
  });
  sync();
}
