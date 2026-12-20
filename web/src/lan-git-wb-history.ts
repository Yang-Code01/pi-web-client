/**
 * 局域网市场 · Git 管理工作台「历史与回滚」页签渲染。
 */
import { createEl as el } from "./chat.ts";
import { fmtRelative, tr } from "./i18n/index.ts";
import { icon } from "./icons.ts";
import { giteaWebUrl, makeBadge, renderDiffCode, type DiffLine, type HistoryCommitItem } from "./lan-git-wb-types.ts";

export interface HistoryTabCtx {
  commits: HistoryCommitItem[];
  loading: boolean;
  selectedHash: string;
  diff: DiffLine[];
  diffLoading: boolean;
  repoUrl: string;
  archived: boolean;
  ro: boolean;
  busy: boolean;
  onSelect: (hash: string) => void;
  onRevert: (commit: HistoryCommitItem) => void;
  onAddTag: (commit: HistoryCommitItem) => void;
}

function buildCommitRow(
  c: HistoryCommitItem,
  active: boolean,
  isHead: boolean,
  onSelect: (h: string) => void,
): HTMLElement {
  const row = el("button", `gw-c-row${active ? " on" : ""}`);
  row.type = "button";
  const meta = el("div", "gw-c-meta");
  meta.append(
    el("span", "mono gw-c-hash", c.shortHash),
    el("span", "", c.author),
    el("span", "", c.time ? `· ${fmtRelative(c.time)}` : ""),
  );
  if (isHead) meta.append(makeBadge("HEAD", "accent", "gw-mini-badge"));
  if (c.isBase) meta.append(makeBadge(tr("本地基线"), "ok", "gw-mini-badge"));
  if (c.remoteOnly) meta.append(makeBadge(tr("远端新提交"), "warn", "gw-mini-badge"));
  for (const t of c.tags) meta.append(makeBadge(t, "lan-review", "mono gw-mini-badge"));
  row.append(el("div", "gw-c-msg", c.msg), meta);
  row.onclick = () => onSelect(c.hash);
  return row;
}

function buildCommitDetail(ctx: HistoryTabCtx, sel: HistoryCommitItem): HTMLElement {
  const pane = el("div", "gw-c-detail");
  const head = el("div", "gw-c-detail-head");
  const meta = el("div", "gw-c-meta");
  meta.append(
    el("span", "mono", sel.hash.slice(0, 12)),
    el("span", "", tr("· 作者 {p1}", { p1: sel.author })),
    el("span", "", sel.time ? `· ${fmtRelative(sel.time)}` : ""),
  );
  for (const t of sel.tags) meta.append(makeBadge(t, "lan-review", "mono gw-mini-badge"));
  const acts = el("div", "gw-c-acts");
  const rev = el("button", "btn primary gw-btn-sm", tr("回滚到此版本"));
  rev.type = "button";
  rev.disabled = ctx.archived || ctx.ro || ctx.busy;
  rev.onclick = () => ctx.onRevert(sel);
  const tag = el("button", "btn gw-btn-sm", tr("创建 Tag"));
  tag.type = "button";
  tag.disabled = ctx.archived || ctx.ro || ctx.busy;
  tag.onclick = () => ctx.onAddTag(sel);
  acts.append(rev, tag);
  const url = giteaWebUrl(ctx.repoUrl, `/commit/${encodeURIComponent(sel.hash)}`);
  if (url) {
    const link = el("a", "btn ghost gw-btn-sm");
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.append(icon("link", { size: 14 }), el("span", "", tr("在 Gitea 查看")));
    acts.append(link);
  }
  head.append(el("div", "gw-c-detail-title", sel.msg), meta, acts);

  const files = el("div", "gw-c-files");
  files.append(el("span", "gw-meta-hint", tr("涉及文件：")));
  for (const f of sel.files.slice(0, 20)) files.append(makeBadge(f, "", "mono gw-mini-badge"));

  const diff = ctx.diffLoading
    ? renderDiffCode([], tr("读取提交差异中…"))
    : renderDiffCode(ctx.diff, tr("该提交没有可显示的文本差异"));
  pane.append(head, files, diff);
  return pane;
}

/** 渲染「历史与回滚」页签。 */
export function renderGitHistoryTab(ctx: HistoryTabCtx): HTMLElement {
  const root = el("div", "gw-tab-pane");
  if (ctx.loading && !ctx.commits.length) {
    root.append(el("div", "gw-empty", tr("读取提交历史中…")));
    return root;
  }
  if (!ctx.commits.length) {
    root.append(el("div", "gw-empty", tr("尚无提交历史。首发建仓并推送后可在此查看时间线与回滚。")));
    return root;
  }
  const sel = ctx.commits.find((c) => c.hash === ctx.selectedHash) ?? ctx.commits[0];
  const split = el("div", "gw-history-split");
  const list = el("div", "gw-commit-list");
  ctx.commits.forEach((c, i) => list.append(buildCommitRow(c, c.hash === sel.hash, i === 0, ctx.onSelect)));
  split.append(list, buildCommitDetail(ctx, sel));
  root.append(split);
  return root;
}
