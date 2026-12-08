/**
 * 评审面板里「评什么」那几块的纯渲染：磁贴表、记录卡抬头、以及 worktree 模式的目标行。
 *
 * 单独一个叶子：`review.ts` 已经是 1300+ 行的巨石（`size-budget.json` 只许变小），
 * 新增的第五种范围不该再往它里面堆；这里只依赖 DOM 小工具与 i18n，不反向 import。
 */
import type { ReviewMode, ReviewRun } from "./frames.ts";
import { tr } from "./i18n/index.ts";
import type { IconName } from "./icons.ts";

/** 这个文件自己的小 `el`：不引 `chat.ts`（那会把整套聊天画法拽进来，也容易成环）。 */
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** 四块「评什么」的标签与说明：面板磁贴与自动评审卡共用一份（抄两份会漂）。 */
export function modeBoardItems(): { value: ReviewMode; label: string; hint: string; icon: IconName }[] {
  return [
    { value: "workspace", label: tr("工作区改动"), hint: tr("HEAD 之前的改动"), icon: "pencil" },
    { value: "range", label: tr("分支 vs 主干"), hint: tr("两条分支之间"), icon: "branch" },
    { value: "worktree", label: tr("本地检出"), hint: tr("本机 worktree 的提交"), icon: "worktree" },
    { value: "pr", label: tr("GitHub PR"), hint: tr("GitHub 上 open 的 PR"), icon: "pr" },
  ];
}

/** 路径最后一段（`F:/x/y` → `y`），只够在卡片上认人；盘根原样返回。 */
function baseName(dir: string): string {
  const raw = (dir || "").trim();
  const text = raw.replace(/[\\/]+$/, "");
  if (!text) return "";
  if (/^[a-zA-Z]:$/.test(text)) return raw || text;
  return text.split(/[\\/]/).pop() ?? "";
}

/** 去掉 `origin/` 前缀：卡片只容得下一句短名，跨远程的分支交给详情看。 */
const shortRef = (ref: string): string => (ref || "").trim().replace(/^origin\//, "");

/**
 * 五种范围的人话名字（自动评审卡抬头 / 面板共用）。
 *
 * 写成一张表直接查：以前每次调用都把四格磁贴整张重建（4 次 `tr()`）再 `find`。
 * 值仍然每次走 `tr()`，切语言即时生效。
 */
const MODE_LABEL: Record<ReviewMode, string> = {
  workspace: "工作区改动",
  range: "分支 vs 主干",
  commit: "单个提交",
  worktree: "本地检出",
  pr: "GitHub PR",
};

export function modeLabel(mode: string): string {
  const key = MODE_LABEL[mode as ReviewMode];
  return key ? tr(key) : tr("工作区改动");
}

/** 这次评审「评的是什么」——记录卡第一行与详情抬头都用它，而不是面板上现在还选着的目标。 */
export function runTarget(run: ReviewRun): string {
  if (run.mode === "pr") return run.pr > 0 ? `PR #${run.pr}` : tr("GitHub PR");
  if (run.mode === "commit") return tr("提交 {p1}", { p1: (run.to || "?").slice(0, 7) });
  if (run.mode === "worktree") return tr("本地检出 {p1}", { p1: baseName(run.worktree) || shortRef(run.to) || "?" });
  if (run.mode === "range") return `${shortRef(run.to) || "HEAD"} ← ${shortRef(run.from) || "?"}`;
  return tr("工作区改动");
}

/** 磁贴副标题要读的字段（不引 `ReviewView`：那会把 `review.ts` 拽成环）。 */
export interface TileValueView {
  mode: string;
  target: string;
  base: string;
  commit: string;
  pr: string;
  worktree: string;
  checkouts: { path: string; branch: string }[];
}

/** 磁贴副标题：选中的那块写「现在评的是什么」，没选中的写这块是干什么的。 */
export function tileValue(view: TileValueView): string {
  if (view.mode === "range") return `${shortRef(view.target) || "HEAD"} ← ${shortRef(view.base) || "main"}`;
  if (view.mode === "commit") return (view.commit || "").slice(0, 7);
  if (view.mode === "worktree") {
    const hit = view.checkouts.find((c) => c.path === view.worktree);
    return hit ? hit.branch || baseName(hit.path) : baseName(view.worktree);
  }
  if (view.mode === "pr") return view.pr ? `#${view.pr}` : "";
  return "";
}

export interface WorktreeTargetInit {
  checkouts: { path: string; branch: string }[];
  worktree: string;
  base: string;
  target: string;
  /** 页面自己的 `refSelect`（HEAD + 分支名册那一套）——不在这里再抄一份。 */
  refSelect: (label: string, value: string, onPick: (v: string) => void) => HTMLElement;
  onWorktree: (value: string) => void;
  onBase: (value: string) => void;
  onTarget: (value: string) => void;
}

/**
 * worktree 模式的目标行：先选检出，再选「目标分支 / 对照分支」。
 *
 * 检出的下拉列**全部**本地检出（主检出也在里面：想评主检出就直接选它）。
 * 盘上记着的那份已经不在名单里时照样画出来 —— 让人看见自己选的是什么，桥会拒并说明原因。
 */
export function renderWorktreeTarget(init: WorktreeTargetInit): HTMLElement[] {
  const row = el("div", "rv-field");
  row.append(el("span", "rv-lab", tr("本地检出")));
  const pick = el("select", "rv-ref");
  if (!init.checkouts.length) {
    const none = el("option", "", tr("这个仓库没有 worktree"));
    none.value = "";
    pick.append(none);
  }
  for (const c of init.checkouts) {
    const opt = el("option", "", c.branch || baseName(c.path) || c.path);
    opt.value = c.path;
    opt.title = c.path;
    if (c.path === init.worktree) opt.selected = true;
    pick.append(opt);
  }
  if (init.worktree && !init.checkouts.some((c) => c.path === init.worktree)) {
    const opt = el("option", "", baseName(init.worktree) || init.worktree);
    opt.value = init.worktree;
    opt.selected = true;
    pick.append(opt);
  }
  pick.onchange = () => init.onWorktree(pick.value);
  row.append(pick);

  const out = [
    row,
    init.refSelect(tr("目标分支"), init.target, init.onTarget),
    init.refSelect(tr("对照分支"), init.base, init.onBase),
  ];
  if (init.worktree) out.push(el("div", "rv-lab rv-wtpath", init.worktree));
  return out;
}
