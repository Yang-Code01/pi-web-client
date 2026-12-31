/**
 * 查找栏（D658）：在整个演示文稿的标题 / 大纲正文 / 备注里搜关键字，列出命中页，点一条跳过去。
 */
import { icon } from "../icons.ts";
import { tr } from "../i18n/index.ts";
import type { SlidesStore } from "./store.ts";

export interface FindHit {
  key: string;
  index: number;
  title: string;
  snippet: string;
  where: string;
}

export function searchDeck(store: SlidesStore, query: string): FindHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hits: FindHit[] = [];
  store.slides.forEach((s, index) => {
    const notes = s.notes ?? "";
    const fields: { where: string; text: string }[] = [
      { where: tr("标题"), text: s.title },
      { where: tr("正文"), text: s.outline.map((o) => o.text).join(" ") },
      { where: tr("备注"), text: notes },
    ];
    for (const f of fields) {
      const at = f.text.toLowerCase().indexOf(q);
      if (at < 0) continue;
      const from = Math.max(0, at - 12);
      const snip = f.text.slice(from, from + 48).replace(/\s+/g, " ");
      hits.push({
        key: s.key,
        index,
        title: s.title || tr("第 {p1} 张", { p1: String(index + 1) }),
        snippet: snip,
        where: f.where,
      });
    }
  });
  return hits.slice(0, 60);
}

export class FindBar {
  readonly el: HTMLElement;
  private readonly store: SlidesStore;
  private readonly onJump: (key: string) => void;
  private readonly onClose: () => void;
  private readonly input: HTMLInputElement;
  private readonly count: HTMLElement;
  private readonly results: HTMLElement;
  private hits: FindHit[] = [];

  constructor(opts: { store: SlidesStore; onJump: (key: string) => void; onClose: () => void }) {
    this.store = opts.store;
    this.onJump = opts.onJump;
    this.onClose = opts.onClose;
    this.el = document.createElement("div");
    this.el.className = "sls-find";
    this.el.hidden = true;

    this.input = document.createElement("input");
    this.input.className = "sls-find-input";
    this.input.type = "search";
    this.input.placeholder = tr("查找：标题、正文或备注");
    this.input.setAttribute("aria-label", tr("查找"));

    this.count = document.createElement("span");
    this.count.className = "sls-find-count";

    const close = document.createElement("button");
    close.type = "button";
    close.className = "sls-zbtn";
    close.title = tr("关闭查找");
    close.setAttribute("aria-label", tr("关闭查找"));
    close.append(icon("close", { size: 12 }));
    close.onclick = () => this.close();

    this.results = document.createElement("div");
    this.results.className = "sls-find-results";
    this.results.hidden = true;

    this.el.append(this.input, this.count, close, this.results);
    this.input.addEventListener("input", () => this.run());
    this.input.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Escape") {
        ev.preventDefault();
        this.close();
      } else if (ev.key === "Enter" && this.hits.length) {
        ev.preventDefault();
        this.jump(this.hits[0]);
      }
    });
  }

  open(): void {
    this.el.hidden = false;
    this.input.focus();
    this.input.select();
    void this.store.loadAll().then(() => this.run());
    this.run();
  }

  close(): void {
    this.el.hidden = true;
    this.results.hidden = true;
    this.onClose();
  }

  isOpen(): boolean {
    return !this.el.hidden;
  }

  focus(): void {
    this.input.focus();
    this.input.select();
  }

  private run(): void {
    this.hits = searchDeck(this.store, this.input.value);
    const q = this.input.value.trim();
    this.count.textContent = q ? tr("{p1} 处匹配", { p1: String(this.hits.length) }) : "";
    this.results.replaceChildren();
    if (!q || !this.hits.length) {
      this.results.hidden = true;
      return;
    }
    this.results.hidden = false;
    for (const h of this.hits.slice(0, 30)) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "sls-find-hit";
      row.textContent = `${h.index + 1}. ${h.title} — ${h.snippet}`;
      const tag = document.createElement("small");
      tag.textContent = h.where;
      row.append(tag);
      row.onclick = () => this.jump(h);
      this.results.append(row);
    }
  }

  private jump(h: FindHit): void {
    this.onJump(h.key);
  }
}
