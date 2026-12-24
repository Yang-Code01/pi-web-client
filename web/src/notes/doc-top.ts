/** 编辑区顶栏：面包屑（文件夹） · 状态 chip · 置顶 · 信息抽屉，最右接标签区。 */
import { createEl as el } from "../chat.ts";
import { tr } from "../i18n/index.ts";
import { icon } from "../icons.ts";

export interface DocTopHandlers {
  onCrumb(anchor: HTMLElement): void;
  onStatus(anchor: HTMLElement): void;
  onPin(): void;
  onInfo(): void;
}

export interface DocTop {
  el: HTMLElement;
  crumbBtn: HTMLButtonElement;
  statusBtn: HTMLButtonElement;
  pinBtn: HTMLButtonElement;
  infoBtn: HTMLButtonElement;
}

export function buildDocTop(tagsEl: HTMLElement, h: DocTopHandlers): DocTop {
  const top = el("div", "nc-doc-top");
  const crumbBtn = el("button", "nc-crumb-btn");
  crumbBtn.type = "button";
  crumbBtn.onclick = () => h.onCrumb(crumbBtn);
  const statusBtn = el("button", "nc-status-chip");
  statusBtn.type = "button";
  statusBtn.onclick = () => h.onStatus(statusBtn);
  const pinBtn = el("button", "icon-btn");
  pinBtn.type = "button";
  pinBtn.title = tr("置顶 / 取消置顶");
  pinBtn.append(icon("pin", { size: 14 }));
  pinBtn.onclick = () => h.onPin();
  const infoBtn = el("button", "icon-btn");
  infoBtn.type = "button";
  infoBtn.title = tr("信息抽屉");
  infoBtn.append(icon("info", { size: 14 }));
  infoBtn.onclick = () => h.onInfo();
  top.append(crumbBtn, el("div", "grow"), statusBtn, pinBtn, infoBtn, tagsEl);
  return { el: top, crumbBtn, statusBtn, pinBtn, infoBtn };
}
