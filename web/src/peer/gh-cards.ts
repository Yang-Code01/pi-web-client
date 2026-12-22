import { githubCards, type GithubCardHosts } from "../github-cards.ts";
import { ghLinksIn } from "../github-shared.ts";
import { openGhDetail, type GhSheetHost } from "./gh-sheet.ts";
import { handoffReview } from "./review-handoff.ts";

/**
 * 内网通里的 PR / issue 链接卡（#808、#961）：宿主参数与挂卡这一步只写这一份。
 *
 * 两份页面（气泡、混合消息里的文字段）走的是同一个 `githubCards()`，差别只在**挂在哪儿、要不要替换正文**：
 *
 * - 气泡：卡挂 `.bub` **外面**（折叠只折正文，卡一直露着），正文原样留着；
 * - 混合消息的一段文字：卡挂在那一段里；这一段**整段就是一个 GitHub 链接**时只留卡 ——
 *   从浏览器拖 / 复制标题过来的链接文字是整条 GitHub 页标题（「… by 某某 · Pull Request #1 · 仓库」），
 *   留着它等于把同一件事说两遍。
 *
 * 为什么单独成模块：`peer/main.ts` 顶着 D498 的行数预算，宿主参数那五样东西原本在那儿写成
 * 一整块字面量，两个调用点各写一份就只能一直长下去。
 */

/** 内网通里的卡片宿主：点开是本页的详情弹层，右缘那颗「代码评审」交给主界面。 */
export function peerCardHosts(sheet: GhSheetHost): GithubCardHosts {
  return {
    open: (repo, number, kind) => openGhDetail(sheet, kind ?? "pull", repo, number),
    review: (repo, number, head, meta) =>
      handoffReview({
        repo,
        number,
        head: head ?? "",
        title: meta?.title ?? "",
        base: meta?.base ?? "",
        branch: meta?.branch ?? "",
      }),
    where: "dialog",
    // 内网通没有「本会话仓库」可补裸号：猜出来的卡不知道是哪仓，只能靠完整 URL。
    bareRefs: false,
    max: 2,
  };
}

/** 气泡里的卡：追加在气泡外面，正文不动。 */
export function appendPeerCards(node: HTMLElement, text: string, hosts: GithubCardHosts): void {
  const cards = githubCards(text, hosts);
  if (cards.length) node.append(...cards);
}

/**
 * 混合消息里的一段文字：链接折成卡挂在段内；整段就是一个 GitHub 链接时用卡替掉文字。
 *
 * `segment` 是**已经画好**的那一段（`mixedTextNode` 的产物），判定看它的 DOM 而不是再去解析一遍
 * 原文 —— 富文本与 Markdown 两条渲染路径都已经把 `<a>` 建好了，从这里看只有一种形状。
 */
export function attachPeerTextCards(segment: HTMLElement, text: string, hosts: GithubCardHosts): void {
  const cards = githubCards(text, hosts);
  if (!cards.length) return;
  if (wholeLinkSegment(segment)) {
    segment.replaceChildren(...cards);
    segment.classList.add("card-only");
    return;
  }
  segment.append(...cards);
}

/**
 * 这一段除了那一个 GitHub 链接之外什么都没有，**而且**链接文字不是人写的话（空格、换行、`<br>` 不算东西）？
 *
 * 只认 github.com 的链接：一段只有一个外链（比如别人的博客）时不该把它整段换成 GitHub 卡。
 * 还得看链接文字：`[fix the crash](https://github.com/o/r/pull/1)` 也是「一段只有一个 GitHub 链接」，
 * 但那是**作者自己写的说明**，换成卡就等于把他的话删了（见 `linkTextIsMetadata()`）。
 */
function wholeLinkSegment(segment: HTMLElement): boolean {
  const anchors = [...segment.querySelectorAll("a")];
  if (anchors.length !== 1) return false;
  const href = anchors[0].getAttribute("href") ?? "";
  if (ghLinksIn(href).length === 0) return false;
  if (!linkTextIsMetadata(anchors[0].textContent ?? "", href)) return false;
  // 图片 / 代码块先看**原文**：`<a><img></a>`（Markdown 的 `[![badge](src)](url)`）这种形状，
  // 去掉 `a` 会连图一起删掉，克隆里就什么都不剩了 —— 那会把用户那张图换成一张卡。
  if (segment.querySelector("img, pre")) return false;
  const clone = segment.cloneNode(true) as HTMLElement;
  for (const a of [...clone.querySelectorAll("a")]) a.remove();
  // `textContent` 里 `<br>` / 空白都不算内容；别的元素要是还留着文字，这一整段就不是「只有一个链接」。
  return clone.textContent?.replace(/[\s\u00a0\u200b]+/g, "") === "";
}

/**
 * 链接文字是「网页标题 / 地址」而不是人写的一句话？
 *
 * 只有这两种形状可以把整段换成卡：
 *
 * - **地址**：复制链接地址过来的（文字就是那个 URL，允许省协议、带 `/changes` 尾巴、末尾斜杠）；
 * - **页标题**：从浏览器拖 / 复制标题过来的，GitHub 的页标题形如
 *   `… by 某某 · Pull Request #18168 · owner/repo`（issue / commit 页同理），带 `· Pull Request #` 这个记号。
 *
 * 别的文字一律当作者的话留着（`[fix the crash](url)`、`看下这个 [PR](url)`）—— 换成卡会把那句话删掉。
 */
function linkTextIsMetadata(raw: string, href: string): boolean {
  const text = raw.replace(/\s+/g, " ").trim();
  if (!text) return false;
  if (/^https?:\/\//i.test(text)) return true;
  const bare = (u: string): string =>
    u
      .replace(/^https?:\/\//i, "")
      .replace(/\/+$/, "")
      .toLowerCase();
  if (bare(text) === bare(href)) return true;
  return /·\s*(Pull Request|Issue|Commit)\b/i.test(text);
}
