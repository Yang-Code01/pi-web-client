import { githubApi } from "../api.ts";
import { issueDetailCells, pullDetailCells, type GhDetailActions } from "../gh-detail.ts";
import { tr } from "../i18n/index.ts";
import { h, iconBtn } from "./dom.ts";

/**
 * 气泡里那张 PR / issue 卡点开：**本页**弹层，不新开标签（内网通经常被嵌在别的页里，开新标签
 * 等于把对话丢在后面）。渲染跟聊天右栏是同一份（`gh-detail.ts`），只是外壳换成 `.modal.ghdetail`。
 *
 * 只给外链这一颗动作：这里没有会话 cwd，合并不该从这儿发起（见 `gh-detail.ts` 抬头）。
 *
 * 从 `main.ts` 搬出来的（D498 行数棘轮）：除了弹层宿主那三个动作（`layer` / `close` / `toast`
 * / `errorText`），它跟页面状态没有关系。
 */
export interface GhSheetHost {
  /** 挂弹层的那块（`#layer`）。 */
  layer(): HTMLElement;
  close(): void;
  toast(text: string): void;
  /** 网络错误原文翻成一句人话（主页面那份 `errorText`）。 */
  errorText(raw: string): string;
}

export function openGhDetail(host: GhSheetHost, kind: "pull" | "issue", repo: string, number: number): void {
  host.close();
  const scrim = h("div", "scrim");
  const modal = h("div", "modal ghdetail");
  const head = h("header");
  head.append(
    h("strong", "nm", `${repo}#${number}`),
    iconBtn("close", tr("关闭"), () => host.close()),
  );
  const body = h("div", "body");
  const loading = (what: "PR" | "issue"): HTMLElement =>
    h("div", "ghp-empty", what === "PR" ? tr("正在读 PR…") : tr("正在读 issue…"));
  body.append(loading(kind === "pull" ? "PR" : "issue"));
  // ESC 由全局那一层管（`layerEl` 里有东西就关掉），这儿不另装监听。
  modal.append(head, body);
  host.layer().append(scrim, modal);
  scrim.addEventListener("click", () => host.close());

  // 详情里的 URL 都是桥转述的 GitHub 响应，但不要闭着眼往外跳：只放 GitHub 自己的 http(s) 链接。
  const openExternal = (url: string): void => {
    let href = "";
    try {
      const u = new URL(url);
      if ((u.protocol === "https:" || u.protocol === "http:") && /(^|\.)github\.com$/i.test(u.hostname)) href = u.href;
    } catch {
      /* 不是 URL：下面统一提示 */
    }
    if (!href) {
      host.toast(tr("只打开 GitHub 的链接"));
      return;
    }
    // 走 `<a target=_blank rel=noopener>`：跟 window.open 同一件事，但不在「动态窗口跳转」上再添一个出口。
    const a = h("a");
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.click();
  };
  const actions: GhDetailActions = { openExternal };
  const paint = (cells: HTMLElement[]): void => {
    // 拉取途中被关掉（Esc / 点遮罩）：别再往拆掉的节点上写。
    if (!modal.isConnected) return;
    body.replaceChildren(...cells);
  };
  const run = async (): Promise<void> => {
    if (kind === "pull") {
      const d = await githubApi.pullDetail(repo, number);
      paint(pullDetailCells(d, actions));
      return;
    }
    const d = await githubApi.issueDetail(repo, number);
    if (d.kind === "pull") {
      // issue 与 PR 共用一套编号：这一号其实是 PR，改走 PR 详情，否则读起来像一张残页。
      paint([loading("PR")]);
      const pull = await githubApi.pullDetail(repo, number);
      paint(pullDetailCells(pull, actions));
      return;
    }
    paint(issueDetailCells(d, actions));
  };
  void run().catch((err: unknown) => {
    const raw = String((err as Error)?.message ?? err);
    paint([h("div", "ghp-empty", host.errorText(raw))]);
  });
}
