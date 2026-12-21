/**
 * 局域网市场发布弹窗 · 左侧可检索来源列表（Variant A）。
 *
 * 从 `lan-publish-form.ts` 拆出来保持单文件简短清晰；支持关键词过滤、六颗互斥范围胶囊
 * （全部 / 当前项目 / 其他项目 / 全局 / git 发布 / 收藏，判据在 `lan-publish-filter.ts`）、
 * 每行右侧常显星标收藏、来源目录标签（如 `.pi/skills` / `.claude/skills` / `.codex/skills`）
 * 以及跨目录同名副本提示。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { icon } from "./icons.ts";
import { countPublishSources, filterPublishSources, type PublishScopeFilter } from "./lan-publish-filter.ts";
import type { LanMarketSource } from "./ext-manager.ts";
import type { LanPublishSources } from "./lan-publish-form.ts";

export type { PublishScopeFilter };

export interface SourceEntry {
  kind: "skill" | "extension" | "mcp";
  label: string;
  value: string;
  item: LanMarketSource;
}

export function buildSourceEntries(kind: "installed" | "git", sources: LanPublishSources): SourceEntry[] {
  const groups: [SourceEntry["kind"], string, LanMarketSource[]][] =
    kind === "git"
      ? [["skill", tr("技能"), sources.skills]]
      : [
          ["skill", tr("技能"), sources.skills],
          ["extension", tr("扩展"), sources.extensions],
          ["mcp", tr("MCP 服务"), sources.mcp],
        ];
  const out: SourceEntry[] = [];
  for (const [k, label, list] of groups) {
    for (const item of list) {
      out.push({ kind: k, label, value: `${k}:${item.path}`, item });
    }
  }
  return out;
}

export function isProjectSource(item: LanMarketSource): boolean {
  return item.scope === "project";
}

export function isOtherProjectSource(item: LanMarketSource): boolean {
  return item.scope === "other";
}

/** 其他项目在标签里显示的短名字：优先桥下发的 project，退回 projectPath 的末级目录。 */
export function otherProjectLabel(item: LanMarketSource): string {
  const name = item.project?.trim();
  if (name) return name;
  const parts = (item.projectPath ?? "").split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? tr("其他项目");
}

export function sourceScopeTag(item: LanMarketSource): { label: string; cls: string } {
  if (isProjectSource(item)) return { label: tr("当前项目"), cls: "is-project" };
  if (isOtherProjectSource(item)) return { label: otherProjectLabel(item), cls: "is-other" };
  return { label: tr("全局"), cls: "is-user" };
}

function duplicateNames(entries: SourceEntry[]): Set<string> {
  const counts = new Map<string, number>();
  for (const e of entries) {
    const key = `${e.kind}:${e.item.name}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const dups = new Set<string>();
  for (const [key, count] of counts) {
    if (count > 1) dups.add(key);
  }
  return dups;
}

export interface PublishPickerOpts {
  getEntries: () => SourceEntry[];
  isGitMode: () => boolean;
  getSelectedValue: () => string;
  /** 桥接端下发的收藏 key 集合（`kind:path`）。 */
  getFavorites: () => ReadonlySet<string>;
  /** git 仓库目录里的仓名集合（小写）。 */
  getGitRepos: () => ReadonlySet<string>;
  onToggleFavorite: (key: string) => void;
  onSelect: (entry: SourceEntry) => void;
}

export class PublishSourcePicker {
  private readonly o: PublishPickerOpts;
  private query = "";
  private scopeFilter: PublishScopeFilter = "all";
  private readonly root = el("div", "lan-pub-picker");
  private readonly searchInput = el("input", "ns-input lan-pub-search");
  private readonly clearBtn = el("button", "lan-pub-search-clear");
  private readonly scopeBar = el("div", "lan-pub-scopes");
  private readonly list = el("div", "lan-pub-list");

  constructor(o: PublishPickerOpts) {
    this.o = o;
    this.build();
  }

  element(): HTMLElement {
    return this.root;
  }

  refresh(): void {
    this.searchInput.placeholder = this.o.isGitMode() ? tr("搜索技能名称、目录或描述…") : tr("搜索技能、扩展或 MCP…");
    this.clearBtn.hidden = !this.query;
    this.paintScopes();
    this.paintList();
  }

  private build(): void {
    const searchWrap = el("div", "lan-pub-search-wrap");
    const searchIcon = icon("search", { size: 14 });
    searchIcon.classList.add("lan-pub-search-icon");
    this.searchInput.type = "text";
    this.searchInput.oninput = () => {
      this.query = this.searchInput.value;
      this.clearBtn.hidden = !this.query;
      this.paintList();
    };
    this.clearBtn.type = "button";
    this.clearBtn.title = tr("清空筛选");
    this.clearBtn.setAttribute("aria-label", tr("清空筛选"));
    this.clearBtn.append(icon("close", { size: 14 }));
    this.clearBtn.hidden = true;
    this.clearBtn.onclick = () => {
      this.query = "";
      this.searchInput.value = "";
      this.clearBtn.hidden = true;
      this.paintList();
      this.searchInput.focus();
    };
    searchWrap.append(searchIcon, this.searchInput, this.clearBtn);
    this.root.append(searchWrap, this.scopeBar, this.list);
    this.refresh();
  }

  private paintScopes(): void {
    const entries = this.o.getEntries();
    const counts = countPublishSources(entries, this.o.getFavorites(), this.o.getGitRepos());
    const defs: [PublishScopeFilter, string, number][] = [
      ["all", tr("全部"), counts.all],
      ["project", tr("当前项目"), counts.project],
      ["other", tr("其他项目"), counts.other],
      ["user", tr("全局"), counts.user],
      ["git", tr("git 发布"), counts.git],
      ["favorite", tr("收藏"), counts.favorite],
    ];
    this.scopeBar.replaceChildren();
    for (const [id, label, count] of defs) {
      const btn = el("button", `chip lan-pub-scope-chip${this.scopeFilter === id ? " on" : ""}`);
      btn.type = "button";
      btn.append(el("span", "", label), el("span", "lan-pub-cnt", String(count)));
      btn.onclick = () => {
        this.scopeFilter = id;
        this.paintScopes();
        this.paintList();
      };
      this.scopeBar.append(btn);
    }
  }

  private filtered(entries: SourceEntry[]): SourceEntry[] {
    return filterPublishSources(entries, {
      scope: this.scopeFilter,
      query: this.query,
      favorites: this.o.getFavorites(),
      gitRepos: this.o.getGitRepos(),
    });
  }

  private paintList(): void {
    const all = this.o.getEntries();
    const dups = duplicateNames(all);
    const items = this.filtered(all);
    const selected = this.o.getSelectedValue();
    this.list.replaceChildren();
    if (!items.length) {
      this.list.append(this.buildEmpty(all.length > 0));
      return;
    }
    for (const entry of items) {
      this.list.append(this.buildRow(entry, selected, dups));
    }
  }

  private buildEmpty(hasAny: boolean): HTMLElement {
    const box = el("div", "lan-pub-empty");
    const msg = hasAny ? tr("没有找到匹配的来源") : tr("没有找到");
    box.append(el("span", "", msg));
    if (hasAny && (this.query || this.scopeFilter !== "all")) {
      const reset = el("button", "btn ghost lan-pub-reset-btn", tr("清空筛选"));
      reset.type = "button";
      reset.onclick = () => {
        this.query = "";
        this.searchInput.value = "";
        this.scopeFilter = "all";
        this.clearBtn.hidden = true;
        this.paintScopes();
        this.paintList();
      };
      box.append(reset);
    }
    return box;
  }

  private buildRow(entry: SourceEntry, selected: string, dups: Set<string>): HTMLElement {
    const s = entry.item;
    const isSel = entry.value === selected;
    const favOn = this.o.getFavorites().has(entry.value);
    const row = el("div", `lan-pub-row${isSel ? " sel" : ""}`);
    row.setAttribute("role", "button");
    row.tabIndex = 0;
    row.onclick = () => {
      this.o.onSelect(entry);
      this.paintList();
    };
    row.onkeydown = (ev) => {
      if (ev.key !== "Enter" && ev.key !== " ") return;
      ev.preventDefault();
      this.o.onSelect(entry);
      this.paintList();
    };
    const main = el("div", "lan-pub-row-main");
    const top = el("div", "lan-pub-row-top");
    top.append(el("span", "lan-pub-row-name", s.name));
    if (!this.o.isGitMode()) {
      top.append(el("span", "lan-pub-tag is-kind", entry.label));
    }
    const tag = sourceScopeTag(s);
    const tagEl = el("span", `lan-pub-tag ${tag.cls}`, tag.label);
    if (isOtherProjectSource(s) && s.projectPath) tagEl.title = s.projectPath;
    top.append(tagEl);
    if (s.origin) {
      top.append(el("span", "lan-pub-tag is-dir", s.origin));
    }
    if (dups.has(`${entry.kind}:${s.name}`)) {
      top.append(el("span", "lan-pub-tag is-dup", tr("同名")));
    }
    main.append(top);
    if (s.description) {
      main.append(el("div", "lan-pub-row-desc", s.description));
    }
    const fav = el("button", `lan-pub-fav${favOn ? " on" : ""}`);
    fav.type = "button";
    const favLabel = favOn ? tr("取消收藏") : tr("收藏");
    fav.title = favLabel;
    fav.setAttribute("aria-label", favLabel);
    fav.setAttribute("aria-pressed", String(favOn));
    fav.append(icon("star", { size: 14 }));
    fav.onkeydown = (ev) => ev.stopPropagation();
    fav.onclick = (ev) => {
      ev.stopPropagation();
      this.o.onToggleFavorite(entry.value);
    };
    row.append(main, fav);
    return row;
  }
}
