/**
 * 局域网市场 · Git 管理工作台「变更与发布」页签渲染。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { icon } from "./icons.ts";
import {
  isChangedFileStatus,
  makeBadge,
  renderDiffCode,
  type CarrierRepoStatus,
  type ConflictResolution,
  type FileChangeItem,
  type SyncState,
  type WorkbenchInspectData,
} from "./lan-git-wb-types.ts";

export type FileFilter = "all" | "changed" | "protected" | "ignored";

export interface ChangesMetaDraft {
  name: string;
  description: string;
  category: string;
  dependencies: string;
  notes: string;
}

export interface ChangesTabCtx {
  data: WorkbenchInspectData;
  fileFilter: FileFilter;
  selectedPath: string;
  checked: Set<string>;
  resolutions: Map<string, ConflictResolution>;
  meta: ChangesMetaDraft;
  metaOpen: boolean;
  message: string;
  tag: string;
  selectedCarrierIds: Set<string>;
  busy: boolean;
  ro: boolean;
  onFileFilter: (f: FileFilter) => void;
  onSelectFile: (p: string) => void;
  onToggleFile: (p: string, on: boolean) => void;
  onToggleCarrier: (id: string, on: boolean) => void;
  onResolve: (p: string, mode: ConflictResolution | null) => void;
  onResolveAllRemote: () => void;
  onPull: () => void;
  onViewHistory: () => void;
  onUnarchive: () => void;
  onMetaChange: (k: keyof ChangesMetaDraft, v: string) => void;
  onMetaToggle: (open: boolean) => void;
  onMessageChange: (v: string) => void;
  onTagChange: (v: string) => void;
  onAutoMessage: () => void;
  onGoCarriers: () => void;
}

function unresolvedCount(ctx: ChangesTabCtx): number {
  return (ctx.data.files ?? []).filter((f) => f.status === "C" && !ctx.resolutions.has(f.path)).length;
}

function buildBanner(ctx: ChangesTabCtx): HTMLElement | null {
  const st: SyncState | undefined = ctx.data.state;
  const conf = unresolvedCount(ctx);
  if (st === "diverged") return buildDivergedBanner(ctx, conf);
  if (st === "behind") {
    const b = bannerShell(
      "warn",
      tr("远端有 {p1} 个新提交，本地尚未修改", { p1: ctx.data.behindCount ?? 1 }),
      tr("建议先拉取更新到本地源目录，避免基于旧基线继续编辑。"),
    );
    const act = el("button", "btn gw-btn-sm", tr("快进拉取到本地"));
    act.type = "button";
    act.disabled = ctx.busy || ctx.ro;
    act.onclick = () => ctx.onPull();
    b.querySelector(".gw-banner-acts")?.append(act);
    return b;
  }
  if (st === "untracked") {
    return bannerShell(
      "lan-review",
      tr("首发建仓：远端组织中尚无此仓库"),
      tr("提交后将自动在主载体创建仓库、推送首版，并在已勾选的从载体建 pull-mirror。"),
    );
  }
  if (st === "archived") {
    const b = bannerShell(
      "",
      tr("该仓库已归档下架，市场列表已隐藏"),
      tr("历史提交完整保留，已安装同事不受影响。维护者可一键恢复上架。"),
    );
    const act = el("button", "btn gw-btn-sm", tr("恢复上架"));
    act.type = "button";
    act.disabled = ctx.busy || ctx.ro;
    act.onclick = () => ctx.onUnarchive();
    b.querySelector(".gw-banner-acts")?.append(act);
    return b;
  }
  if (st === "clean") {
    return bannerShell(
      "ok",
      tr("本地源与远端完全一致"),
      tr("当前无文件变更；仍可在下方补打 Tag 或前往「载体与运维」同步镜像。"),
    );
  }
  return null;
}

function buildDivergedBanner(ctx: ChangesTabCtx, conf: number): HTMLElement {
  if (conf === 0) {
    return bannerShell(
      "ok",
      tr("冲突已全部标记解决，已解锁发布"),
      tr("发布时将以当前远端 HEAD 为父提交生成新提交，保留双方历史。"),
    );
  }
  const b = bannerShell(
    "danger",
    tr("已拦截覆盖推送：存在 {p1} 处分歧冲突", { p1: conf }),
    tr("远端领先 {p1} 个提交或无共同基线，请先查看远端提交并在下方逐文件解决冲突。", { p1: ctx.data.behindCount ?? 0 }),
  );
  const acts = b.querySelector(".gw-banner-acts");
  const hist = el("button", "btn gw-btn-sm", tr("查看远端提交"));
  hist.type = "button";
  hist.onclick = () => ctx.onViewHistory();
  const all = el("button", "btn gw-btn-sm", tr("冲突全采远端"));
  all.type = "button";
  all.onclick = () => ctx.onResolveAllRemote();
  acts?.append(hist, all);
  return b;
}

function bannerShell(tone: string, title: string, desc: string): HTMLElement {
  const b = el("div", `gw-banner${tone ? ` ${tone}` : ""}`);
  const ico = icon(tone === "danger" || tone === "warn" ? "alert" : "shield", { size: 16 });
  ico.classList.add("gw-banner-ico");
  const main = el("div", "gw-banner-main");
  main.append(el("div", "gw-banner-title", title), el("div", "gw-banner-desc", desc));
  b.append(ico, main, el("div", "gw-banner-acts"));
  return b;
}

function filterFiles(files: FileChangeItem[], filter: FileFilter): FileChangeItem[] {
  if (filter === "changed") return files.filter((f) => isChangedFileStatus(f.status));
  if (filter === "protected") return files.filter((f) => f.status === "S");
  if (filter === "ignored") return files.filter((f) => f.status === "I");
  return files;
}

function buildFilePane(ctx: ChangesTabCtx, all: FileChangeItem[], cur: FileChangeItem | null): HTMLElement {
  const pane = el("div", "gw-file-pane");
  const head = el("div", "gw-file-head");
  const defs: [FileFilter, string, number][] = [
    ["all", tr("全部"), all.length],
    ["changed", tr("变更"), filterFiles(all, "changed").length],
    ["protected", tr("保护"), filterFiles(all, "protected").length],
    ["ignored", tr("忽略"), filterFiles(all, "ignored").length],
  ];
  for (const [id, label, count] of defs) {
    const b = el("button", `gw-ff${ctx.fileFilter === id ? " on" : ""}`, `${label} ${count}`);
    b.type = "button";
    b.onclick = () => ctx.onFileFilter(id);
    head.append(b);
  }
  const list = el("div", "gw-file-list");
  const shown = filterFiles(all, ctx.fileFilter);
  if (!shown.length) list.append(el("div", "gw-empty", tr("此筛选下无文件")));
  for (const f of shown) list.append(buildFileRow(ctx, f, cur?.path === f.path));
  pane.append(head, list);
  return pane;
}

function buildFileRow(ctx: ChangesTabCtx, f: FileChangeItem, active: boolean): HTMLElement {
  const row = el("div", `gw-file-item${active ? " on" : ""}`);
  const cb = document.createElement("input");
  cb.type = "checkbox";
  cb.checked = ctx.checked.has(f.path);
  cb.disabled = f.status === "I" || ctx.data.state === "archived" || ctx.ro;
  cb.onclick = (ev) => ev.stopPropagation();
  cb.onchange = () => ctx.onToggleFile(f.path, cb.checked);
  const resolved = ctx.resolutions.get(f.path);
  const st = el("span", `gw-fst ${resolved ? "A" : f.status}`, resolved ? "✓" : f.status);
  const name = el("span", "gw-fpath", f.path);
  name.title = f.path;
  let statText = "";
  if (f.ins || f.del) statText = `+${f.ins} -${f.del}`;
  else if (f.status === "S") statText = tr("保留");
  else if (f.status === "I") statText = tr("忽略");
  row.append(cb, st, name, el("span", "gw-fstat", statText));
  row.onclick = () => ctx.onSelectFile(f.path);
  return row;
}

function buildConflictBar(ctx: ChangesTabCtx, cur: FileChangeItem): HTMLElement | null {
  if (cur.status !== "C") return null;
  const resolved = ctx.resolutions.get(cur.path);
  if (resolved) return null;
  const bar = el("div", "gw-conflict-bar");
  bar.append(el("strong", "", tr("冲突处理：")), el("span", "", tr("选择此文件采用哪一侧内容")), el("span", "spacer"));
  const btns: [ConflictResolution, string, string][] = [
    ["ours", tr("保留本地"), "btn gw-btn-sm"],
    ["theirs", tr("采用远端"), "btn gw-btn-sm"],
    ["manual", tr("合并双方"), "btn primary gw-btn-sm"],
  ];
  for (const [id, label, cls] of btns) {
    const b = el("button", cls, label);
    b.type = "button";
    b.onclick = () => ctx.onResolve(cur.path, id);
    bar.append(b);
  }
  return bar;
}

function resolutionHint(mode: ConflictResolution): string {
  if (mode === "ours") return tr("已选择：保留本地版本（提交时写入本地内容）");
  if (mode === "theirs") return tr("已选择：采用远端版本（保留远端文件不变）");
  return tr("已标记手工合并完成（提交时写入本地已合并内容）");
}

function appendDiffHeadBadges(
  head: HTMLElement,
  cur: FileChangeItem | null,
  resolved: ConflictResolution | undefined,
): void {
  if (!cur) return;
  if (cur.status === "S") head.append(makeBadge(tr("受保护"), "lan-review"));
  if (cur.status === "I") head.append(makeBadge(tr("已忽略")));
  if (cur.status === "C" && !resolved) head.append(makeBadge(tr("冲突"), "danger"));
  if (resolved) head.append(makeBadge(tr("已解决"), "ok"));
}

function buildDiffBody(cur: FileChangeItem | null, resolved: ConflictResolution | undefined): HTMLElement {
  if (!cur) return renderDiffCode([], tr("从左侧选择一个文件查看差异"));
  if (resolved) return renderDiffCode([], resolutionHint(resolved));
  if (cur.status === "S" || cur.status === "I") return renderDiffCode([], cur.reason);
  return renderDiffCode(cur.diff);
}

function buildDiffPane(ctx: ChangesTabCtx, cur: FileChangeItem | null): HTMLElement {
  const pane = el("div", "gw-diff-pane");
  const head = el("div", "gw-diff-head");
  const resolved = cur ? ctx.resolutions.get(cur.path) : undefined;
  head.append(el("span", "gw-diff-path", cur ? cur.path : tr("未选择文件")));
  appendDiffHeadBadges(head, cur, resolved);
  head.append(el("span", "spacer"));
  if (cur?.status === "C" && resolved) {
    const undo = el("button", "btn ghost gw-btn-sm", tr("撤销选择"));
    undo.type = "button";
    undo.onclick = () => ctx.onResolve(cur.path, null);
    head.append(undo);
  }
  pane.append(head);
  const cbar = cur ? buildConflictBar(ctx, cur) : null;
  if (cbar) pane.append(cbar);
  pane.append(buildDiffBody(cur, resolved));
  return pane;
}

function buildMetaFold(ctx: ChangesTabCtx): HTMLElement {
  const det = document.createElement("details");
  det.className = "gw-meta-fold";
  det.open = ctx.metaOpen;
  det.ontoggle = () => ctx.onMetaToggle(det.open);
  const sum = el("summary", "");
  sum.append(
    icon("book", { size: 14 }),
    el("span", "", tr("SKILL.md Frontmatter 元数据（随提交写入）")),
    el("span", "spacer"),
    el(
      "span",
      "gw-meta-hint",
      tr("分类: {p1} · 依赖: {p2}", { p1: ctx.meta.category || tr("未填"), p2: ctx.meta.dependencies || tr("无") }),
    ),
  );
  const grid = el("div", "gw-meta-grid");
  const addField = (label: string, key: keyof ChangesMetaDraft, placeholder: string, full = false): void => {
    const wrap = el("div", `gw-field${full ? " full" : ""}`);
    const inp = el("input", "ns-input");
    inp.type = "text";
    inp.value = ctx.meta[key];
    inp.placeholder = placeholder;
    inp.oninput = () => ctx.onMetaChange(key, inp.value);
    wrap.append(el("label", "", label), inp);
    grid.append(wrap);
  };
  addField(tr("显示名称"), "name", tr("名称"));
  addField(tr("分类"), "category", tr("分类（例：公司 / 项目 / 其他）"));
  addField(tr("依赖说明"), "dependencies", tr("例：Node >= 22，需 JIRA_TOKEN"));
  addField(tr("发布备注"), "notes", tr("可选备注"));
  addField(tr("简介"), "description", tr("描述（可选）"), true);
  det.append(sum, grid);
  return det;
}

function carrierLabel(c: CarrierRepoStatus): string {
  if (c.role === "primary") return tr("主");
  if (c.status === "missing") return tr("未建镜像");
  if (c.status === "offline") return tr("离线");
  if (c.lag > 0) return tr("滞后 {p1}", { p1: c.lag });
  return tr("已同步");
}

function buildCommitArea(ctx: ChangesTabCtx): HTMLElement {
  const area = el("div", "gw-commit-area");
  area.append(buildMetaFold(ctx));
  const row = el("div", "gw-commit-row");
  const msgWrap = el("div", "gw-msg-wrap");
  const msgInp = el("input", "ns-input");
  msgInp.type = "text";
  msgInp.placeholder = tr("Commit message（记录本次改动意图）");
  msgInp.value = ctx.message;
  msgInp.disabled = ctx.data.state === "archived" || ctx.ro;
  msgInp.oninput = () => ctx.onMessageChange(msgInp.value);
  const auto = el("button", "gw-auto-btn", tr("自动生成"));
  auto.type = "button";
  auto.disabled = ctx.data.state === "archived" || ctx.ro;
  auto.onclick = () => ctx.onAutoMessage();
  msgWrap.append(msgInp, auto);

  const tagInp = el("input", "ns-input mono");
  tagInp.type = "text";
  tagInp.placeholder = tr("可选 Tag，如 v1.4.0");
  tagInp.value = ctx.tag;
  tagInp.disabled = ctx.data.state === "archived" || ctx.ro;
  tagInp.oninput = () => ctx.onTagChange(tagInp.value);
  row.append(msgWrap, tagInp);

  const chips = el("div", "gw-carrier-chips");
  chips.append(el("span", "", tr("目标载体：")));
  for (const c of ctx.data.carriers ?? []) {
    const lbl = el("label", "gw-carrier-chip");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = c.hasToken && ctx.selectedCarrierIds.has(c.id);
    cb.disabled = !c.hasToken || ctx.ro;
    cb.onchange = () => ctx.onToggleCarrier(c.id, cb.checked);
    let dot = "ok";
    if (c.status === "lag") dot = "warn";
    else if (c.status === "offline") dot = "danger";
    else if (c.status === "missing") dot = "lan-review";
    lbl.append(
      cb,
      el("span", `lan-dot ${dot}`),
      el("span", "mono", c.url.replace(/^https?:\/\//, "")),
      el("span", "", `· ${carrierLabel(c)}`),
    );
    chips.append(lbl);
  }
  const mng = el("button", "btn ghost gw-btn-sm", tr("载体与运维"));
  mng.type = "button";
  mng.onclick = () => ctx.onGoCarriers();
  chips.append(mng);
  area.append(row, chips);
  return area;
}

/** 渲染「变更与发布」页签。 */
export function renderGitChangesTab(ctx: ChangesTabCtx): HTMLElement {
  const root = el("div", "gw-tab-pane");
  const banner = buildBanner(ctx);
  if (banner) root.append(banner);
  const all = ctx.data.files ?? [];
  const shown = filterFiles(all, ctx.fileFilter);
  const cur =
    shown.find((f) => f.path === ctx.selectedPath) ?? all.find((f) => f.path === ctx.selectedPath) ?? shown[0] ?? null;
  const split = el("div", "gw-diff-split");
  split.append(buildFilePane(ctx, all, cur), buildDiffPane(ctx, cur));
  root.append(split, buildCommitArea(ctx));
  return root;
}
