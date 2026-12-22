/**
 * 局域网市场「技能与插件」内嵌工作台（方案 A：展平顶层页签，默认停在「概览」）。
 *
 * - git 载体且本地有（已安装或本地已有同名副本）：复用 `GitWorkbenchController` 展示
 *   「变更与发布 / 历史与回滚 / 载体与运维」，未通过市场安装且存在多份同名副本时提供来源切换下拉。
 * - v1 直接上传且本地有、自己发布：提供「提交更新」表单（`id` 只读，版本自动递增为 `v+1`）。
 * - v1 直接上传且本地有、他人发布：不提供覆盖提交页签，由 `概览` 显示只读提示。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { GitWorkbenchController, type GitPublishPayload } from "./lan-git-workbench.ts";
import type { WbTab } from "./lan-git-wb-types.ts";
import type { LanMarketItem, LanMarketSource } from "./lan-market-publish-ops.ts";
import type { LanPublishSources } from "./lan-publish-form.ts";
import { resolveLocalSourcesForItem } from "./lan-publish-favorites.ts";
import { otherProjectLabel, sourceScopeTag } from "./lan-publish-picker.ts";
import type { LanGitConfigView } from "./market-git-settings.ts";

export interface LanV1UpdatePayload {
  item: LanMarketItem;
  sourcePath: string;
  name: string;
  category: string;
  description: string;
  version: number;
  scope: "global" | "project";
}

export interface LanMarketWorkbenchHost {
  ro: () => boolean;
  busy: () => boolean;
  gitConfig: () => LanGitConfigView | null;
  selfNodeId: () => string | null;
  scope: () => "global" | "project";
  send: (frame: Record<string, unknown>) => void;
  overlay: (node: HTMLElement) => void;
  flash: (text: string, bad?: boolean) => void;
  onOpenGitSettings: () => void;
  onGitPublish: (payload: GitPublishPayload) => boolean;
  onV1Update: (payload: LanV1UpdatePayload) => boolean;
  onChanged: () => void;
  onRepaint: () => void;
}

export function hasGitConfigReady(cfg: LanGitConfigView | null | undefined): boolean {
  return Boolean(cfg?.org && cfg.carriers.some((c) => c.hasToken));
}

function hasLocalCopy(it: LanMarketItem): boolean {
  return it.installed || Boolean(it.localExists);
}

export function isGitWorkbenchItem(it: LanMarketItem): boolean {
  return it.delivery === "git" && hasLocalCopy(it);
}

function v1LocalOwner(it: LanMarketItem, selfNodeId: string | null): "self" | "other" | null {
  if (it.delivery === "git" || !hasLocalCopy(it) || !selfNodeId) return null;
  return selfNodeId === it.publisher ? "self" : "other";
}

export function isSelfV1LocalItem(it: LanMarketItem, selfNodeId: string | null): boolean {
  return v1LocalOwner(it, selfNodeId) === "self";
}

export function isOtherV1LocalItem(it: LanMarketItem, selfNodeId: string | null): boolean {
  return v1LocalOwner(it, selfNodeId) === "other";
}

interface V1Draft {
  name: string;
  category: string;
  description: string;
}

function copyOptionLabel(src: LanMarketSource): string {
  const tag = sourceScopeTag(src);
  const scopeText = src.scope === "other" ? otherProjectLabel(src) : tag.label;
  return `${scopeText} · ${src.path}`;
}

export class LanMarketWorkbench {
  private readonly h: LanMarketWorkbenchHost;
  private gitWb: GitWorkbenchController | null = null;
  private gitWbCfgReady = false;
  private activeItemKey = "";
  private onSwitchTab: ((tab: WbTab) => void) | null = null;
  private readonly copyByItem = new Map<string, string>();
  private readonly v1Drafts = new Map<string, V1Draft>();

  constructor(h: LanMarketWorkbenchHost) {
    this.h = h;
  }

  /** 由详情视图登记回写 `detailTab` 的入口（如安全回滚「仅恢复到本地目录预览」切回变更页签）。 */
  setTabSync(fn: (tab: WbTab) => void): void {
    this.onSwitchTab = fn;
  }

  private ensureGitWb(): GitWorkbenchController {
    const ready = hasGitConfigReady(this.h.gitConfig());
    if (!this.gitWb || this.gitWbCfgReady !== ready) {
      this.gitWbCfgReady = ready;
      this.gitWb = new GitWorkbenchController({
        ro: this.h.ro(),
        busy: this.h.busy(),
        isRo: () => this.h.ro(),
        isBusy: () => this.h.busy(),
        hasGitConfig: ready,
        send: (f) => this.h.send(f),
        overlay: (n) => this.h.overlay(n), // dialog-geom: 转发 —— 确认子弹窗在 lan-git-workbench.ts 里处理
        flash: (t, bad) => this.h.flash(t, bad),
        onOpenGitSettings: () => this.h.onOpenGitSettings(),
        onPublish: (p) => this.h.onGitPublish(p),
        onChanged: () => this.h.onChanged(),
        onRepaint: () => this.h.onRepaint(),
        onSwitchTab: (tab) => this.onSwitchTab?.(tab),
      });
      this.activeItemKey = "";
    }
    return this.gitWb;
  }

  /** 将 `market.git.res`（及对应的 `market.op`）路由给内嵌 Git 工作台；只认领自己发出的 reqId。 */
  handleMsg(msg: Record<string, unknown>): boolean {
    return this.gitWb ? this.gitWb.handleMsg(msg) : false;
  }

  /** 选中的本地副本（默认按 当前项目 > 全局 > 其他项目 取第一份）。 */
  selectedCopy(it: LanMarketItem, sources: LanPublishSources): LanMarketSource | null {
    const copies = resolveLocalSourcesForItem(it, sources);
    if (!copies.length) return null;
    const saved = this.copyByItem.get(it.key);
    return copies.find((c) => c.path === saved) ?? copies[0];
  }

  syncGitTarget(it: LanMarketItem, sources: LanPublishSources, deferInspect = false): void {
    if (!isGitWorkbenchItem(it)) return;
    const copy = this.selectedCopy(it, sources);
    if (!copy) return;
    const wb = this.ensureGitWb();
    this.activeItemKey = `${it.key}\u0000${copy.path}`;
    wb.setTarget(
      copy.path,
      it.id,
      {
        name: it.name || copy.name,
        description: it.description || copy.description,
        category: it.category || "",
        dependencies: it.dependencies ?? "",
        notes: it.notes ?? "",
      },
      deferInspect,
    );
  }

  openGitTab(tab: WbTab, it: LanMarketItem, sources: LanPublishSources): void {
    this.syncGitTarget(it, sources, false);
    this.gitWb?.openTab(tab);
  }

  tabBadges(
    it: LanMarketItem,
    sources: LanPublishSources,
  ): {
    changes: string;
    changesTone: string;
    history: string;
    carriers: string;
    carriersTone: string;
  } {
    const copy = this.selectedCopy(it, sources);
    if (!this.gitWb || !copy || this.activeItemKey !== `${it.key}\u0000${copy.path}`) {
      return { changes: "", changesTone: "", history: "", carriers: "", carriersTone: "" };
    }
    return this.gitWb.tabBadges();
  }

  private buildCopyBar(
    it: LanMarketItem,
    copies: LanMarketSource[],
    cur: LanMarketSource,
    onSelect: (path: string) => void,
  ): HTMLElement {
    const bar = el("div", "gw-embedded-bar");
    bar.append(el("span", "gw-embedded-label", tr("本地来源")));
    if (copies.length > 1) {
      const sel = document.createElement("select");
      sel.className = "gw-branch-sel gw-embedded-copy-sel";
      for (const c of copies) sel.append(new Option(copyOptionLabel(c), c.path));
      sel.value = cur.path;
      sel.onchange = () => {
        this.copyByItem.set(it.key, sel.value);
        onSelect(sel.value);
      };
      bar.append(sel);
    } else {
      const p = el("span", "gw-embedded-path mono", cur.path);
      p.title = cur.path;
      bar.append(p);
    }
    return bar;
  }

  renderGitTab(tab: WbTab, it: LanMarketItem, sources: LanPublishSources): HTMLElement {
    const copies = resolveLocalSourcesForItem(it, sources);
    if (!copies.length) {
      return el("div", "gw-empty", tr("未找到该技能的本地目录，请先刷新候选来源或确认本地目录存在。"));
    }
    const cur = this.selectedCopy(it, sources)!;
    this.syncGitTarget(it, sources, true);
    const wb = this.ensureGitWb();
    wb.openTab(tab);
    return wb.renderEmbeddedPane(
      tab,
      this.buildCopyBar(it, copies, cur, () => {
        this.syncGitTarget(it, sources, false);
        this.h.onRepaint();
      }),
    );
  }

  private draftFor(it: LanMarketItem): V1Draft {
    let d = this.v1Drafts.get(it.key);
    if (!d) {
      d = {
        name: it.name || it.id,
        category: it.category || "",
        description: it.description || "",
      };
      this.v1Drafts.set(it.key, d);
    }
    return d;
  }

  renderV1UpdateTab(it: LanMarketItem, sources: LanPublishSources): HTMLElement {
    const copies = resolveLocalSourcesForItem(it, sources);
    const cur = this.selectedCopy(it, sources);
    const draft = this.draftFor(it);
    const nextVer = (it.version || 1) + 1;
    const wrap = el("div", "lan-v1-update");
    const body = el("div", "lan-detail-section lan-v1-update-body");
    body.append(
      el(
        "div",
        "lan-detail-info-banner",
        tr("直接上传条目（自己发布）：提交后版本自动递增为 v{p1}，局域网节点自动收敛。", { p1: nextVer }),
      ),
    );
    if (copies.length && cur)
      body.append(
        this.buildCopyBar(it, copies, cur, () => {
          this.h.onRepaint();
        }),
      );
    else body.append(el("div", "lan-detail-warn", tr("未找到该条目的本地来源路径，暂时无法提交更新。")));

    const grid = el("div", "lan-pub-field-grid");
    const idInp = el("input", "ns-input mono");
    idInp.value = it.id;
    idInp.readOnly = true;
    const nameInp = el("input", "ns-input");
    nameInp.value = draft.name;
    nameInp.oninput = () => (draft.name = nameInp.value);
    const catInp = el("input", "ns-input");
    catInp.value = draft.category;
    catInp.oninput = () => (draft.category = catInp.value);
    const descInp = el("input", "ns-input");
    descInp.value = draft.description;
    descInp.oninput = () => (draft.description = descInp.value);
    grid.append(
      el("span", "lan-pub-label", tr("标识")),
      idInp,
      el("span", "lan-pub-label", tr("名称")),
      nameInp,
      el("span", "lan-pub-label", tr("分类")),
      catInp,
      el("span", "lan-pub-label", tr("描述")),
      descInp,
    );
    body.append(grid);

    const foot = el("div", "gw-embedded-foot");
    foot.append(el("span", "lan-pub-foot-hint", tr("将发布为 v{p1}", { p1: nextVer })), el("span", "spacer"));
    const submit = el("button", "btn primary", tr("提交更新 (v{p1})", { p1: nextVer }));
    submit.type = "button";
    submit.disabled = this.h.ro() || this.h.busy() || !cur;
    submit.onclick = () => {
      if (!cur) return;
      this.h.onV1Update({
        item: it,
        sourcePath: cur.path,
        name: draft.name.trim() || it.id,
        category: draft.category.trim(),
        description: draft.description.trim(),
        version: nextVer,
        scope: this.h.scope(),
      });
    };
    foot.append(submit);
    wrap.append(body, foot);
    return wrap;
  }
}
