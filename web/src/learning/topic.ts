/**
 * 占位学习页（#865）：`#/t/<slug>`。
 *
 * 真的学习页（左目录 / 中问答 / 右追问链）是 #866 的事；这一页只把「写一句就跳进来」做实 ——
 * 标题、用户当初那句话、几个问答、什么时候建的，再加一条回列表。等 #866 落地时把 `body` 换掉，
 * 路由与 `readTopic` 不用动。
 */
import { fmtRelative, tr } from "../i18n/index.ts";
import { readTopic, type LearningLocation, type TopicDetail } from "./api.ts";
import { button, el } from "./dom.ts";

export interface TopicHost {
  /** 当前工作区 key。 */
  ws(): string;
  /** 回列表。 */
  back(): void;
  /** 只读看另一套根时给那个根的名字；看现在用的这份时是 `null`。 */
  readonly: LearningLocation | null;
}

/** 打开某个学习台：先画骨架，再拿详情填进去。 */
export function mountTopic(root: HTMLElement, slug: string, host: TopicHost): void {
  const head = el("header", "ln-head");
  const back = button(tr("返回"), "ln-btn");
  back.onclick = () => host.back();
  const title = el("h1", "ln-title", "");
  head.append(back, title);
  if (host.readonly) head.append(el("span", "ln-badge", tr("只读")));
  const body = el("div", "ln-topic");
  body.append(el("p", "ln-muted", tr("正在读取…")));
  root.replaceChildren(head, body);

  readTopic({ ws: host.ws(), slug, location: host.readonly ?? undefined })
    .then((detail: TopicDetail) => {
      title.textContent = detail.meta.title;
      const parts: HTMLElement[] = [];
      parts.push(el("p", "ln-topic-ask", detail.meta.ask));
      const bits = [
        tr("建了 {when}", { when: fmtRelative(detail.meta.createdAt) }),
        tr("{n} 个问答", { n: detail.qa.length }),
      ];
      parts.push(el("p", "ln-row-meta", bits.join(" · ")));
      parts.push(
        el("p", "ln-muted", tr("学习页（左侧目录、中间问答、右边追问链）随后就到；这一份的内容已经存在磁盘上了。")),
      );
      body.replaceChildren(...parts);
    })
    .catch((err: unknown) => {
      body.replaceChildren(el("p", "ln-note err", tr("读不出这一份：{why}", { why: (err as Error).message })));
    });
}
