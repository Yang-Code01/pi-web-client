/**
 * 局域网市场的「发布到局域网市场」双栏工作台对话框（D248 / Variant A），
 * 从 `ext-manager.ts` 搬出来（D498 行数棘轮）。
 *
 * 遮罩保持全屏居中；内层窗体接入 `attachWindowGeom("lan-publish")` 支持拖标题栏移动、
 * 右下角抓手调整大小与双击复原；左侧为可检索来源列表（`lan-publish-picker.ts`），
 * 右侧为元数据与 Git 载体配置/跳转引导。
 */
import { createEl as el } from "./chat.ts";
import { attachWindowGeom, type WindowGeomHandle } from "./dialoggeom.ts";
import { tr } from "./i18n/index.ts";
import { icon } from "./icons.ts";
import { pushEscLayer } from "./modal.ts";
import {
  buildSourceEntries,
  isOtherProjectSource,
  PublishSourcePicker,
  sourceScopeTag,
  type SourceEntry,
} from "./lan-publish-picker.ts";
import { GitWorkbenchController, type GitPublishPayload } from "./lan-git-workbench.ts";
import type { LanMarketSource } from "./ext-manager.ts";
import type { LanGitConfigView } from "./market-git-settings.ts";

export interface LanPublishState {
  kind: "installed" | "git";
  source: string;
  sourceKind?: "skill" | "extension" | "mcp";
  sourcePath?: string;
  id: string;
  name: string;
  category: string;
  description: string;
  version: number;
  scope: "global" | "project";
  /** kind=git 时勾选的载体 id；未给时默认全部有 PAT 的载体。 */
  carrierIds?: string[];
}

export interface LanPublishSources {
  skills: LanMarketSource[];
  extensions: LanMarketSource[];
  mcp: LanMarketSource[];
}

export interface LanPublishOpts {
  /** 上一次填的内容（面板每次重画 / 跳转设置后从它恢复）。 */
  state: LanPublishState | null;
  sources: LanPublishSources;
  /** 设置页里配的 git 载体与固定组织；null = 还没读回来 / 没配。 */
  gitConfig?: LanGitConfigView | null;
  /** 当前的「装到」：表单改它时通过 `onScope` 回给调用方。 */
  scope: "global" | "project";
  /** 当前会话有 cwd 才能选「装到当前项目」。 */
  hasCwd: boolean;
  ro: boolean;
  busy: boolean;
  /** 桥接端下发的收藏 key 集合（`kind:path`）。 */
  favorites?: ReadonlySet<string>;
  /** git 仓库目录里的仓名集合（小写）。 */
  gitRepos?: ReadonlySet<string>;
  onState: (p: LanPublishState) => void;
  onScope: (s: "global" | "project") => void;
  onOpenGitSettings?: () => void;
  send?: (frame: Record<string, unknown>) => void;
  flash?: (text: string, bad?: boolean) => void;
  onGitPublish?: (payload: GitPublishPayload) => boolean;
  onToggleFavorite?: (key: string) => void;
  onChanged?: () => void;
  overlay?: (node: HTMLElement) => void;
  submit: () => boolean;
}

export interface LanPublishModalHandle {
  updateSources: (sources: LanPublishSources) => void;
  updateGitConfig: (cfg: LanGitConfigView | null) => void;
  updateFavorites: (keys: readonly string[]) => void;
  updateGitRepos: (names: ReadonlySet<string>) => void;
  handleMsg: (msg: Record<string, unknown>) => boolean;
  close: () => void;
}

function gitMissingReason(cfg: LanGitConfigView | null | undefined): string | null {
  if (!cfg?.carriers.length) return tr("还没配置 Git 载体与组织。");
  if (!cfg.org) return tr("已添加载体，但还没有填写固定组织。");
  if (!cfg.carriers.some((c) => c.hasToken)) return tr("已添加载体，但都还没有保存个人访问令牌（PAT）。");
  return null;
}

function allowedCarrierIds(cfg: LanGitConfigView | null | undefined): string[] {
  return (cfg?.carriers ?? []).filter((c) => c.hasToken).map((c) => c.id);
}

/** 按需弹出的「发布到局域网市场」双栏对话框（Variant A）。 */
export function openLanPublishModal(
  o: LanPublishOpts,
  overlay: (node: HTMLElement) => void,
  onClose?: () => void,
): LanPublishModalHandle | null {
  if (o.ro) return null;
  if (document.querySelector(".modal.lan-publish-modal")) return null;
  const modal = el("div", "modal hi lan-publish-modal");
  const panel = el("section", "lan-publish-body");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");
  panel.setAttribute("aria-label", tr("发布到局域网市场"));

  let closed = false;
  let popEsc: (() => void) | null = null;
  let geom: WindowGeomHandle | null = null;
  const close = (): void => {
    if (closed) return;
    closed = true;
    popEsc?.();
    geom?.dispose();
    modal.remove();
    onClose?.();
  };

  const form = new PublishWorkbench(o, close, panel);
  panel.append(form.head(), form.body(), form.foot());
  modal.append(panel);
  overlay(modal);
  geom = attachWindowGeom("lan-publish", {
    back: modal,
    panel,
    min: [640, 440],
  });
  popEsc = pushEscLayer({ el: modal, onEsc: close });

  return {
    updateSources: (sources) => form.updateSources(sources),
    updateGitConfig: (cfg) => form.updateGitConfig(cfg),
    updateFavorites: (keys) => form.updateFavorites(keys),
    updateGitRepos: (names) => form.updateGitRepos(names),
    handleMsg: (msg) => form.handleMsg(msg),
    close,
  };
}

class PublishWorkbench {
  private readonly o: LanPublishOpts;
  private readonly onClose: () => void;
  private readonly panel: HTMLElement;
  private sources: LanPublishSources;
  private gitConfig: LanGitConfigView | null;
  private kind: LanPublishState["kind"];
  private entries: SourceEntry[] = [];
  private selectedValue = "";
  private selectedKind: "skill" | "extension" | "mcp" | undefined;
  private selectedPath: string | undefined;
  private draftDirty = false;
  private lastAutoId = "";
  private lastAutoName = "";
  private gitCarrierIds: string[] = [];
  private favorites: Set<string>;
  private gitRepos: Set<string>;

  private readonly picker: PublishSourcePicker;
  private readonly gitWb: GitWorkbenchController;
  private readonly modeBar = el("div", "lan-pub-seg");
  private readonly rightPane = el("div", "lan-pub-right");
  private readonly footEl = el("footer", "lan-publish-foot");
  private readonly selCard = el("div", "lan-pub-sel-card");
  private readonly extraSlot = el("div", "lan-pub-extra");
  private readonly countHint = el("span", "lan-pub-foot-hint");
  private readonly submitBtn = el("button", "btn primary", tr("发布"));
  private readonly idInp = el("input", "ns-input mono");
  private readonly nameInp = el("input", "ns-input");
  private readonly categoryInp = el("input", "ns-input");
  private readonly descInp = el("input", "ns-input");
  private readonly versionInp = el("input", "ns-input");
  private readonly scopeSel = el("select", "ns-input");

  constructor(o: LanPublishOpts, onClose: () => void, panel: HTMLElement) {
    this.o = o;
    this.onClose = onClose;
    this.panel = panel;
    this.sources = o.sources;
    this.gitConfig = o.gitConfig ?? null;
    this.favorites = new Set(o.favorites ?? []);
    this.gitRepos = new Set(o.gitRepos ?? []);
    const saved = this.saved();
    this.kind = saved.kind;
    this.selectedValue = saved.source;
    this.selectedKind = saved.sourceKind;
    this.selectedPath = saved.sourcePath;
    this.draftDirty = Boolean(saved.source || saved.id || saved.name || saved.description);
    this.lastAutoId = saved.id;
    this.lastAutoName = saved.name;
    this.initCarrierIds(saved.carrierIds);
    this.initInputs(saved);
    this.gitWb = new GitWorkbenchController({
      ro: o.ro,
      busy: o.busy,
      hasGitConfig: !gitMissingReason(this.gitConfig),
      send: (f) => this.o.send?.(f),
      overlay: (n) => this.o.overlay?.(n),
      flash: (t, bad) => this.o.flash?.(t, bad),
      onOpenGitSettings: () => this.openGitSettings(),
      onPublish: (payload) => this.o.onGitPublish?.(payload) ?? false,
      onChanged: () => this.o.onChanged?.(),
      onRepaint: () => this.paintRightAndFoot(),
      onCloseModal: () => {
        this.sync();
        this.onClose();
      },
    });
    this.picker = new PublishSourcePicker({
      getEntries: () => this.entries,
      isGitMode: () => this.kind === "git",
      getSelectedValue: () => this.selectedValue,
      getFavorites: () => this.favorites,
      getGitRepos: () => this.gitRepos,
      onToggleFavorite: (key) => this.o.onToggleFavorite?.(key),
      onSelect: (entry) => this.selectEntry(entry, true),
    });
    this.rebuildEntries(true, false);
    this.paintModeBar();
    this.paintRightAndFoot();
  }

  private saved(): LanPublishState {
    return (
      this.o.state ?? {
        kind: "installed",
        source: "",
        id: "",
        name: "",
        category: tr("其他"),
        description: "",
        version: 1,
        scope: this.o.scope,
      }
    );
  }

  private initCarrierIds(saved?: string[]): void {
    const allowed = allowedCarrierIds(this.gitConfig);
    if (!allowed.length) this.gitCarrierIds = [];
    else if (saved) this.gitCarrierIds = saved.filter((id) => allowed.includes(id));
    else this.gitCarrierIds = [...allowed];
  }

  private initInputs(p: LanPublishState): void {
    this.idInp.placeholder = tr("标识（同一发布者内唯一）");
    this.nameInp.placeholder = tr("名称");
    this.categoryInp.placeholder = tr("分类（例：公司 / 项目 / 其他）");
    this.descInp.placeholder = tr("描述（可选）");
    this.versionInp.type = "number";
    this.versionInp.min = "1";
    this.versionInp.value = String(p.version);
    this.idInp.value = p.id;
    this.nameInp.value = p.name;
    this.categoryInp.value = p.category;
    this.descInp.value = p.description;
    this.scopeSel.append(new Option(tr("装到全局"), "global"), new Option(tr("装到当前项目"), "project"));
    this.scopeSel.value = p.scope;
    this.scopeSel.disabled = !this.o.hasCwd;
    this.scopeSel.onchange = () => {
      this.sync();
      this.o.onScope(this.scopeSel.value === "project" ? "project" : "global");
    };
    for (const inp of [this.idInp, this.nameInp, this.categoryInp, this.descInp, this.versionInp]) {
      inp.oninput = () => {
        this.draftDirty = true;
        this.sync();
      };
      inp.onchange = () => {
        this.draftDirty = true;
        this.sync();
      };
    }
  }

  head(): HTMLElement {
    const head = el("header", "lan-publish-head");
    head.title = tr("拖动移动位置 · 双击复原居中");
    head.append(el("h2", "lan-publish-title", tr("发布到局域网市场")));
    head.append(el("span", "spacer"));
    head.append(el("span", "lan-pub-head-hint", tr("拖标题栏移动 · 右下角调大小 · 双击复原")));
    const close = el("button", "lan-pub-close");
    close.type = "button";
    close.title = tr("关闭");
    close.setAttribute("aria-label", tr("关闭"));
    close.append(icon("close", { size: 14 }));
    close.onclick = () => {
      this.sync();
      this.onClose();
    };
    head.append(close);
    return head;
  }

  body(): HTMLElement {
    const form = el("form", "lan-publish-form");
    form.onsubmit = (ev) => {
      ev.preventDefault();
      this.handleSubmit();
    };
    const left = el("div", "lan-pub-left");
    left.append(this.modeBar, this.picker.element());
    form.append(left, this.rightPane);
    return form;
  }

  foot(): HTMLElement {
    return this.footEl;
  }

  private useGitWb(): boolean {
    return this.kind === "git" && Boolean(this.o.send) && !gitMissingReason(this.gitConfig);
  }

  private paintRightAndFoot(): void {
    const gitWb = this.useGitWb();
    this.panel.classList.toggle("is-git-wb", gitWb);
    this.rightPane.classList.toggle("is-git-wb", gitWb);
    this.rightPane.replaceChildren();
    if (gitWb) {
      this.syncGitTarget();
      this.rightPane.append(this.gitWb.renderPane());
      this.gitWb.renderFooter(this.footEl);
      return;
    }
    this.paintSelectionCard();
    this.paintExtra();
    this.rightPane.append(this.selCard, this.buildMetaGrid(), this.extraSlot);
    this.footEl.replaceChildren();
    const cancel = el("button", "btn ghost", tr("取消"));
    cancel.type = "button";
    cancel.onclick = () => {
      this.sync();
      this.onClose();
    };
    this.submitBtn.type = "button";
    this.submitBtn.onclick = () => this.handleSubmit();
    this.syncSubmitBtn();
    this.footEl.append(this.countHint, el("span", "spacer"), cancel, this.submitBtn);
  }

  private syncGitTarget(): void {
    const cur = this.entries.find((e) => e.value === this.selectedValue);
    if (cur?.kind !== "skill") return;
    this.gitWb.setTarget(cur.item.path, this.idInp.value.trim() || cur.item.id, {
      name: this.nameInp.value.trim() || cur.item.name,
      description: this.descInp.value.trim() || cur.item.description,
      category: this.categoryInp.value.trim(),
    });
  }

  handleMsg(msg: Record<string, unknown>): boolean {
    return this.gitWb.handleMsg(msg);
  }

  updateSources(sources: LanPublishSources): void {
    this.sources = sources;
    this.rebuildEntries(true, true);
    this.picker.refresh();
    this.paintCount();
    this.paintRightAndFoot();
  }

  updateFavorites(keys: readonly string[]): void {
    this.favorites = new Set(keys);
    this.picker.refresh();
  }

  updateGitRepos(names: ReadonlySet<string>): void {
    this.gitRepos = new Set(names);
    this.picker.refresh();
  }

  updateGitConfig(cfg: LanGitConfigView | null): void {
    this.gitConfig = cfg;
    const prevIds = this.gitCarrierIds.length ? this.gitCarrierIds : undefined;
    this.initCarrierIds(prevIds);
    this.paintRightAndFoot();
  }

  private paintModeBar(): void {
    this.modeBar.replaceChildren();
    const defs: [LanPublishState["kind"], string][] = [
      ["git", tr("发布技能到 Git 载体")],
      ["installed", tr("从已安装发布")],
    ];
    for (const [id, label] of defs) {
      const btn = el("button", this.kind === id ? "on" : "", label);
      btn.type = "button";
      btn.onclick = () => {
        if (this.kind === id) return;
        this.kind = id;
        this.rebuildEntries(true, false);
        this.paintModeBar();
        this.picker.refresh();
        this.paintRightAndFoot();
        this.sync();
      };
      this.modeBar.append(btn);
    }
  }

  private buildMetaGrid(): HTMLElement {
    const grid = el("div", "lan-pub-field-grid");
    const add = (label: string, node: HTMLElement): void => {
      grid.append(el("span", "lan-pub-label", label), node);
    };
    add(tr("标识"), this.idInp);
    add(tr("名称"), this.nameInp);
    add(tr("分类"), this.categoryInp);
    add(tr("描述"), this.descInp);
    return grid;
  }

  private rebuildEntries(pickFallback: boolean, isLiveRefresh: boolean): void {
    this.entries = buildSourceEntries(this.kind, this.sources);
    const hit = this.entries.find((e) => e.value === this.selectedValue);
    if (hit) {
      this.applySelectionMeta(hit);
      this.paintCount();
      return;
    }
    if (pickFallback && this.entries.length) {
      if (isLiveRefresh && (this.draftDirty || this.selectedValue)) {
        if (!this.selectedValue) {
          this.applySelectionMeta(this.entries[0]);
          this.sync();
        }
      } else {
        this.selectEntry(this.entries[0], isLiveRefresh);
      }
    } else if (!this.entries.length) {
      this.selectedValue = "";
      this.selectedKind = undefined;
      this.selectedPath = undefined;
    }
    this.paintCount();
  }

  private applySelectionMeta(entry: SourceEntry): void {
    this.selectedValue = entry.value;
    this.selectedKind = entry.kind;
    this.selectedPath = entry.item.path;
  }

  private selectEntry(entry: SourceEntry, notify: boolean): void {
    const curId = this.idInp.value.trim();
    const curName = this.nameInp.value.trim();
    this.applySelectionMeta(entry);
    if (!curName || curName === this.lastAutoName) this.nameInp.value = entry.item.name;
    if (!curId || curId === this.lastAutoId) this.idInp.value = entry.item.id;
    this.lastAutoId = entry.item.id;
    this.lastAutoName = entry.item.name;
    this.paintRightAndFoot();
    if (notify) this.sync();
  }

  private paintSelectionCard(): void {
    this.selCard.replaceChildren();
    const cur = this.entries.find((e) => e.value === this.selectedValue);
    if (!cur) {
      this.selCard.append(el("div", "lan-pub-sel-path", tr("请先从左侧选择一个来源")));
      return;
    }
    const top = el("div", "lan-pub-sel-top");
    const tag = sourceScopeTag(cur.item);
    const tagEl = el("span", `lan-pub-tag ${tag.cls}`, tag.label);
    if (isOtherProjectSource(cur.item) && cur.item.projectPath) tagEl.title = cur.item.projectPath;
    top.append(el("span", "lan-pub-row-name", cur.item.name), tagEl);
    if (cur.item.origin) top.append(el("span", "lan-pub-tag is-dir", cur.item.origin));
    const pathEl = el("div", "lan-pub-sel-path", cur.item.path);
    pathEl.title = cur.item.path;
    this.selCard.append(top, pathEl);
  }

  private paintCount(): void {
    this.countHint.textContent = tr("共 {p1} 个候选 · 同名副本全部保留", { p1: this.entries.length });
  }

  private paintExtra(): void {
    this.extraSlot.replaceChildren();
    if (this.kind === "git") {
      this.extraSlot.append(this.buildGitBox());
      return;
    }
    const box = el("div", "lan-pub-git-box");
    box.append(el("div", "lan-pub-git-head", tr("v1 局域网公告参数")));
    const grid = el("div", "lan-pub-field-grid");
    grid.append(el("span", "lan-pub-label", tr("版本")), this.versionInp);
    grid.append(el("span", "lan-pub-label", tr("装到")), this.scopeSel);
    box.append(grid);
    this.extraSlot.append(box);
  }

  private openGitSettings(): void {
    this.sync();
    this.onClose();
    this.o.onOpenGitSettings?.();
  }

  private buildGitBox(): HTMLElement {
    const reason = gitMissingReason(this.gitConfig);
    if (reason) {
      const box = el("div", "lan-pub-git-box is-warn");
      const head = el("div", "lan-pub-git-head");
      head.append(el("span", "", tr("需要先配置 Git 载体")));
      const go = el("button", "btn lan-pub-warn-btn", tr("去设置 →"));
      go.type = "button";
      go.onclick = () => this.openGitSettings();
      head.append(go);
      const msg = el("div", "lan-pub-git-msg", tr("{p1} 跳转后当前已填草稿会自动保留。", { p1: reason }));
      box.append(head, msg);
      return box;
    }
    const cfg = this.gitConfig!;
    const box = el("div", "lan-pub-git-box");
    const head = el("div", "lan-pub-git-head");
    head.append(el("span", "", tr("固定组织：{p1}", { p1: cfg.org })));
    const mng = el("button", "lan-pub-link-btn", tr("管理载体"));
    mng.type = "button";
    mng.onclick = () => this.openGitSettings();
    head.append(mng);
    box.append(head);
    for (const c of cfg.carriers) {
      const line = el("label", `git-carrier-row lan-pub-carrier${c.hasToken ? "" : " is-off"}`);
      const cb = el("input");
      cb.type = "checkbox";
      cb.checked = c.hasToken && this.gitCarrierIds.includes(c.id);
      cb.disabled = !c.hasToken;
      cb.onchange = () => {
        if (cb.checked) {
          if (!this.gitCarrierIds.includes(c.id)) this.gitCarrierIds.push(c.id);
        } else this.gitCarrierIds = this.gitCarrierIds.filter((id) => id !== c.id);
        this.sync();
      };
      line.append(cb, el("span", "", c.hasToken ? c.url : tr("{p1}（未配置 PAT）", { p1: c.url })));
      box.append(line);
    }
    return box;
  }

  private syncSubmitBtn(): void {
    const missing = this.kind === "git" ? gitMissingReason(this.gitConfig) : null;
    this.submitBtn.disabled = this.o.ro || this.o.busy || Boolean(missing);
    this.submitBtn.title = missing ?? "";
  }

  private handleSubmit(): void {
    this.sync();
    if (this.kind === "git" && gitMissingReason(this.gitConfig)) return;
    if (this.o.submit()) this.onClose();
  }

  private sync(): void {
    this.o.onState({
      kind: this.kind,
      source: this.selectedValue,
      sourceKind: this.selectedKind,
      sourcePath: this.selectedPath,
      id: this.idInp.value.trim(),
      name: this.nameInp.value.trim(),
      category: this.categoryInp.value.trim(),
      description: this.descInp.value.trim(),
      version: Number(this.versionInp.value) || 1,
      scope: this.scopeSel.value === "project" ? "project" : "global",
      ...(this.gitConfig?.carriers.length ? { carrierIds: [...this.gitCarrierIds] } : {}),
    });
  }
}
