/**
 * 内网通卡片右缘那颗「代码评审」：把 PR 交给**主界面**去评。
 *
 * 评审面板在主界面的右栏，内网通是另一份文档（`peer.html`）。同一个 PR 链接在聊天里点评审
 * 是「切到右栏页签」，在这儿只能跨页 —— 两条路，看这页是被谁打开的：
 *
 * - 嵌在弹框里（`#layer` 那扇 iframe，`window.parent !== window`）：`postMessage` 喊一声，
 *   主界面自己找那个仓库的会话、开评审页签、把号填好（见 `web/src/peer-handoff.ts`）。
 * - 独立标签页（右上角「新标签页」打开的那种）：这个文档里没有任何会话可交，
 *   只能开一个新标签回主界面，把这件事写进 URL 让它落地。
 *
 * 这一层不判断「能不能评」：本机有没有那个仓库的检出、桥会不会拒（`pr_foreign_repo`），
 * 都由主界面与桥回答。这儿只负责把请求**送到**。
 */
export interface ReviewRequest {
  repo: string;
  number: number;
  /** fork-safe head 分支（fork PR 为空），只给右栏评审找本机检出用。 */
  head: string;
  /** PR 标题（卡片还没取回来时为空）。 */
  title: string;
  /** PR 的 base 分支。 */
  base: string;
  /** PR 原始 head 分支（fork 也保留），只用于默认会话名与预填文案。 */
  branch: string;
}

/** 主界面那边认的帧类型（`web/src/peer-handoff.ts` 里也写着同一个字面量，两边一起改）。 */
export const REVIEW_FRAME = "pi-review-open";
/**
 * 独立标签页那条路的深链键（`/?review=owner%2Fname&number=661&head=branch`）。
 *
 * 写与读都收在本文件里（`reviewDeepLinkHref()` / `takeReviewDeepLink()`）：键名在两边各写一遍时，
 * 改一边、另一边取到 `null`，号就变成 0 被 `cleanReviewRequest()` 静默丢掉 —— 整条「交给主界面评审」
 * 无声失效，还没有任何地方会报错。
 */
const KEYS = {
  repo: "review",
  number: "number",
  head: "head",
  title: "title",
  base: "base",
  branch: "branch",
} as const;

/** 剪掉首尾空白并限长：这些字段只做名字 / 预填，太长没必要还撑爆 URL。 */
function clip(value: string | undefined): string {
  return (value ?? "").trim().slice(0, 200);
}

/** `owner/name` 与正整数号：形状不对的一律不发（消息里的 href 是对方写的，不能闭着眼往外送）。 */
export function cleanReviewRequest(raw: Partial<ReviewRequest> | null | undefined): ReviewRequest | null {
  const repo = String(raw?.repo ?? "").trim();
  const number = Math.trunc(Number(raw?.number ?? 0));
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return null;
  if (!Number.isFinite(number) || number <= 0) return null;
  return {
    repo,
    number,
    head: clip(raw?.head),
    title: clip(raw?.title),
    base: clip(raw?.base),
    branch: clip(raw?.branch),
  };
}

/**
 * 把请求交给主界面。
 *
 * 不说话（不 `toast`）：嵌在弹框里时主界面自己会回执（切到哪个会话、去哪儿看），独立标签页时
 * 新标签就是回执。在这儿再弹一句只会跟主界面那句并排出现。
 */
export function handoffReview(raw: ReviewRequest): void {
  const req = cleanReviewRequest(raw);
  if (!req) return;
  if (window.parent === window) {
    // 独立标签页：开主界面，深链里带着这个号，主界面 boot 时自己接手。
    // 开新标签走 `<a target=_blank>`（同 `gh-sheet.ts` 的外链出口）：跟 `window.open` 同一件事，
    // 但目标已经算成同源 URL，不在「动态窗口跳转」上再添一个出口。
    const a = document.createElement("a");
    a.href = reviewDeepLinkHref(window.location.origin, req);
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.click();
    return;
  }
  window.parent.postMessage({ t: REVIEW_FRAME, ...req }, window.location.origin);
}

/** 深链：从本页 origin 现算出来，所以一定是同源的 —— 不需要再比一次 `url.origin`（那种比较恒为真）。 */
export function reviewDeepLinkHref(origin: string, req: ReviewRequest): string {
  const url = new URL("/", origin);
  url.searchParams.set(KEYS.repo, req.repo);
  url.searchParams.set(KEYS.number, String(req.number));
  if (req.head) url.searchParams.set(KEYS.head, req.head);
  if (req.title) url.searchParams.set(KEYS.title, req.title);
  if (req.base) url.searchParams.set(KEYS.base, req.base);
  if (req.branch) url.searchParams.set(KEYS.branch, req.branch);
  return url.href;
}

/**
 * 读出深链里这次要商量的 PR，并给出**抹掉它之后**的地址（调用方负责 `replaceState`：
 * 刷新不该再切一次会话）。没带这条深链就返回 `null`。
 */
export function takeReviewDeepLink(href: string): { req: Partial<ReviewRequest>; rest: string } | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    // 读不出一条完整地址（病态输入）：当没带深链，别把这一页当异常拦下来。
    return null;
  }
  const repo = url.searchParams.get(KEYS.repo);
  if (!repo) return null;
  const req: Partial<ReviewRequest> = {
    repo,
    number: Number(url.searchParams.get(KEYS.number) ?? 0),
    head: url.searchParams.get(KEYS.head) ?? "",
    title: url.searchParams.get(KEYS.title) ?? "",
    base: url.searchParams.get(KEYS.base) ?? "",
    branch: url.searchParams.get(KEYS.branch) ?? "",
  };
  for (const key of Object.values(KEYS)) url.searchParams.delete(key);
  return { req, rest: `${url.pathname}${url.search}${url.hash}` };
}
