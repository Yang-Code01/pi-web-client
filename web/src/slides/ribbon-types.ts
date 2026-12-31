/** 功能区共享类型（D658）：页签/宿主/构件方法，供 ribbon.ts 与 ribbon-more.ts 共用，避免循环依赖。 */
import type { IconName } from "../icons.ts";
import type { SlidesStore } from "./store.ts";
import type { LeftTab } from "./left-panel.ts";

export type ViewMode = "normal" | "browse" | "notes" | "reading";

export interface RibbonFlags {
  grid: boolean;
  guides: boolean;
  rulers: boolean;
  notes: boolean;
  comments: boolean;
  find: boolean;
  loop: boolean;
}

export interface RibbonHost {
  readonly store: SlidesStore;
  view(): ViewMode;
  setView(v: ViewMode): void;
  flags(): RibbonFlags;
  toggle(k: "grid" | "guides" | "rulers" | "notes" | "comments" | "find"): void;
  setLoop(loop: boolean): void;
  zoom(): number;
  zoomBy(delta: number | "fit" | "reset"): void;
  startShow(fromCurrent: boolean, rehearsal?: boolean): void;
  playTransition(): void;
  playAnim(): void;
  reuse(): void;
  setLeftTab(tab: LeftTab): void;
}

export interface ButtonSpec {
  label: string | (() => string);
  icon?: IconName;
  big?: boolean;
  title?: string;
  reason?: string;
  disabled?: boolean;
  edit?: boolean;
  on?: () => boolean;
  run?: () => void;
  cls?: string;
}

export interface MenuEntry {
  label?: string;
  note?: string;
  sep?: boolean;
  disabled?: boolean;
  title?: string;
  on?: boolean;
  run?: () => void;
}

export interface RibbonBuilder {
  readonly store: SlidesStore;
  readonly host: RibbonHost;
  group(pane: HTMLElement, cap: string, build: (row: HTMLElement) => void): HTMLElement;
  addBtn(parent: HTMLElement, spec: ButtonSpec): HTMLButtonElement;
  addMenuBtn(
    parent: HTMLElement,
    label: string,
    entries: () => MenuEntry[],
    opts?: { icon?: IconName; big?: boolean; title?: string; edit?: boolean },
  ): HTMLButtonElement;
  addCheck(
    parent: HTMLElement,
    label: string,
    get: () => boolean,
    set: (v: boolean) => void,
    opts?: { edit?: boolean; title?: string },
  ): void;
  addInfo(parent: HTMLElement, lines: () => string[], maxWidth?: number): HTMLElement;
  addUpdater(fn: () => void): void;
  update(): void;
}
