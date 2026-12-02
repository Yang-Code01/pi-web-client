/**
 * PR / issue 详情的**渲染**：右栏的 GitHub 面板与内网通的详情弹层共用这一份。
 *
 * 为什么单独一个模块：同一只 PR 在两处要长得一模一样（kicker、署名行、描述、文件清单、讨论、
 * 底栏出口）。各写一遍的话，改一处漏一处，用户会看到「面板里说 8 个文件、弹层里说 7 个」。
 *
 * 这里只**画**不**取**：数据由调用方拉好传进来，动作由调用方按自己的能力给。
 * - 右栏面板给全套（外链 / 交给当前会话 / 新会话 / 合并）；
 * - 内网通只给外链 —— 它没有会话 cwd，合并不该从那里发起。
 * 可选动作没给就不画对应那颗钮（不是画一颗点了没反应的）。
 *
 * 不要 import `chat.ts`（拿它的 `createEl`）：`github-cards.ts` 抬头记过同一条教训 —— 面板被
 * chat 反着引，绕回来就成了环。这里自己的 `el` 只有三行。
 */
import { labelChips } from "./github-cards.ts";
import {
  commentCountText,
  ghAge,
  ghAgeText,
  ghChurn,
  issuePrompt,
  type IssueDetailView,
  type PullDetailView,
} from "./github-shared.ts";
import { tr } from "./i18n/index.ts";
import { renderMarkdown } from "./md.ts";

/** 文件状态 → 清单里那枚字母（GitHub 的 A/D/R/M 口径）；不认识的状态按 M 画。 */
const FILE_LETTER: Record<string, string> = {
  added: "A",
  removed: "D",
  renamed: "R",
  modified: "M",
  copied: "C",
  changed: "M",
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * 宿主能给的动作，全部可选（除了外链那颗）。
 *
 * 为什么合并不在这里：合并是把一句话交给 agent（`gh pr merge`），于是它照样过 `approval-gate.ts`
 * 那道闸 —— 和终端里手敲是同一条路，不是第二条。所以面板把 `askAgent` 接上，弹层不接。
 */
export interface GhDetailActions {
  /** 外链出口：应用里所有 https 链接都要经过宿主那一份 `safeExternalUrl`。 */
  openExternal(url: string): void;
  /** 把一句话当成下一条用户消息发给当前会话（合并走这里，于是要过审批闸）。 */
  askAgent?(text: string): void;
  /** 交接：只填进输入框，不发送（与 branchsheet 的「交给 agent」同一语义）。 */
  prefill?(text: string, name?: string): void;
  /** 交接：新开一扇会话面板并预填首句。 */
  newSessionWith?(text: string, name?: string): void;
}

/**
 * 两种详情共用的头部开头：`#号 · 状态`。PR 后面接 checks、issue 后面接标签，
 * 但这一段必须只写一次 —— 同一个面板里两套详情的头部样式不能各长各的。
 */
function kickerHead(number: number, stateLabel: string, stateClass: string): HTMLElement {
  const kicker = el("div", "ghp-kicker");
  kicker.append(el("span", "ghp-kicker-num", `#${number}`), el("span", "ghp-kicker-sep", "·"));
  kicker.append(el("span", `ghp-kicker-state ${stateClass}`, stateLabel));
  return kicker;
}

/**
 * PR 详情：一篇短报告 —— kicker、大标题、署名行、描述全文、文件清单、讨论，最后是出口。
 *
 * 为什么不是「四格数字 + 卡片」：560px 里四格数字吃掉约四分之一高度，只说了「8 文件 +226 −11」
 * 这种署名行一行能说完的事；而真正要读的描述被塞进 150px 的滚动框，正好切在半行字上。
 * 现在描述按 markdown 全文排开，文件压成两列清单，注释与讨论同一条阅读流。
 */
export function pullDetailCells(d: PullDetailView, actions: GhDetailActions): HTMLElement[] {
  const cells: HTMLElement[] = [];

  // kicker：号、状态、checks —— 用小字一行说完，不占一张卡。
  // 判「已合并」看 `merged` 而不是 `state`：GitHub 上合并之后 state 仍是 closed，只看 state 会把
  // 每一个合掉的 PR 都说成「已关闭」。
  const stateLabel = d.merged ? tr("已合并") : d.state === "open" ? tr("打开") : tr("已关闭");
  const kicker = kickerHead(d.pull.number, stateLabel, d.merged ? "merged" : d.state);
  // 分子是**通过**的条数：两边都填 length 永远渲染成 N/N，有失败也读起来像全绿。
  // 一个检查都没有（没开 CI 的仓库）就不画这一段 —— 「0/0 checks 通过」是一句没有信息的话。
  const checks = d.checks ?? [];
  const comments = d.comments ?? [];
  const passing = checks.filter((c) => c.state === "success").length;
  if (checks.length) {
    kicker.append(el("span", "ghp-kicker-sep", "·"));
    kicker.append(
      el(
        "span",
        passing === checks.length ? "ghp-kicker-checks ok" : "ghp-kicker-checks",
        tr("{p1}/{p2} checks 通过", { p1: passing, p2: checks.length }),
      ),
    );
    // 没读全时分子分母都不是全貌：紧跟一句「还有更多」，别让「2/2 通过」冒充全绿。
    if (d.checksTruncated) kicker.append(el("span", "ghp-kicker-more", tr("还有更多")));
  }
  cells.push(kicker);

  cells.push(el("h2", "ghp-doc-title", d.pull.title));

  const age = ghAge(d.pull.updatedAt);
  const by = el("div", "ghp-doc-by");
  by.append(el("span", undefined, d.pull.author || "—"), el("span", "ghp-kicker-sep", "·"));
  by.append(el("code", undefined, `${d.pull.head} → ${d.pull.base}`), el("span", "ghp-kicker-sep", "·"));
  if (age) by.append(el("span", undefined, tr("{p1}更新", { p1: ghAgeText(age) })), el("span", "ghp-kicker-sep", "·"));
  by.append(
    el(
      "span",
      "ghp-doc-churn",
      [tr("{p1} 个文件", { p1: d.pull.changedFiles || d.files.length }), ghChurn(d.pull.additions, d.pull.deletions)]
        .filter(Boolean)
        .join(" "),
    ),
  );
  cells.push(by, el("div", "ghp-rule"));

  if (d.body.trim()) {
    // PR 描述就是 Markdown（标题、列表、```代码）：按文档模式渲染，软换行合成段，和 GitHub 上读一样。
    const doc = el("div", "ghp-doc");
    doc.append(renderMarkdown(d.body, { doc: true }));
    cells.push(doc);
  } else {
    cells.push(el("div", "ghp-hint", tr("这个 PR 没有写描述")));
  }

  const files = el("section", "ghp-filesec");
  const fh = el("div", "ghp-h");
  fh.append(el("span", "ghp-h-t", tr("改了哪 {p1} 个文件", { p1: d.files.length })));
  files.append(fh);
  // 两列清单：文件多时不再一屏只放得下五六行。路径截断，悬浮看全名。
  const grid = el("div", "ghp-filegrid");
  for (const f of d.files) {
    const row = el("button", "ghp-frow") as HTMLButtonElement;
    row.type = "button";
    // GitHub 的文件状态 → 一枚字母。未知状态（`changed` 之类）按 M 画，不抛错也不留空。
    const letter = FILE_LETTER[f.status] ?? "M";
    row.append(
      el("span", `ghp-f-label ${f.status}`, letter),
      el("span", "ghp-f-path", f.path),
      el("span", "ghp-f-churn", ghChurn(f.additions, f.deletions)),
    );
    row.title = f.path;
    row.setAttribute("aria-label", tr("在 GitHub 看 {p1} 的差异", { p1: f.path }));
    // 锚点由桥算好（`#diff-<sha256(路径)>`）：点一行就落到**这个文件**的差异，而不是整页顶部。
    row.onclick = () => actions.openExternal(`${d.pull.url}/files${f.anchor ? `#${f.anchor}` : ""}`);
    grid.append(row);
  }
  files.append(grid);
  cells.push(files);

  // 讨论：整串列出来（之前只露最后一条，「还有 N 条」还是死的）。一条竖线串起来，谁说的比说了什么轻。
  // 评论请求失败时桥给的是空数组 + commentsTruncated：只看 length 会把「没取到」画成「没人讨论」。
  if (comments.length || d.commentsTruncated)
    cells.push(commentSection({ items: comments, count: comments.length, truncated: d.commentsTruncated }));

  const foot = el("div", "ghp-foot");
  if (d.state === "open" && actions.askAgent) {
    const merge = el("button", "ghp-merge", tr("合并 PR")) as HTMLButtonElement;
    merge.onclick = () => {
      actions.askAgent?.(
        tr("合并这个 PR：用 gh pr merge {p1} —— 先看一遍 checks 与差异，然后合并。", { p1: String(d.pull.number) }),
      );
    };
    foot.append(merge);
  }
  const openDiff = el("button", "ghp-btn", tr("在 GitHub 看差异 ↗")) as HTMLButtonElement;
  openDiff.onclick = () => actions.openExternal(`${d.pull.url}/files`);
  foot.append(openDiff, el("span", "ghp-foot-note", tr("合并会走审批闸")));
  cells.push(foot);
  return cells;
}

/**
 * issue 详情：同一套报告版式（kicker → 标题 → 署名 → 正文 → 讨论 → 出口），
 * 但没有文件清单、没有 checks —— issue 说的是一件事，不是一串改动。
 *
 * 底部两颗交接钮**只预填不发送**：这里交出去的是读与打算改什么，不是已经想好的动作；
 * 直接发一条 steer 进去等于替用户开了口，而合并那颗敢直接发是因为它本来就是一条命令。
 *
 * 调用方保证 `d.issue` 非空（加载中 / 取不到那两种态是调用方自己的事：面板画「正在读」和错误横幅，
 * 弹层画自己的加载骨架）。
 */
export function issueDetailCells(d: IssueDetailView, actions: GhDetailActions): HTMLElement[] {
  const it = d.issue;
  if (!it) return [];
  const cells: HTMLElement[] = [];

  const kicker = kickerHead(it.number, d.state === "open" ? tr("打开") : tr("已关闭"), d.state);
  const chips = labelChips(it.labels, 4);
  if (chips.length) kicker.append(el("span", "ghp-kicker-sep", "·"), ...chips);
  cells.push(kicker);

  cells.push(el("h2", "ghp-doc-title", it.title));

  const by = el("div", "ghp-doc-by");
  by.append(el("span", undefined, it.author || "—"));
  const age = ghAge(it.updatedAt);
  if (age) by.append(el("span", "ghp-kicker-sep", "·"), el("span", undefined, tr("{p1}更新", { p1: ghAgeText(age) })));
  const n = it.comments;
  if (n) by.append(el("span", "ghp-kicker-sep", "·"), el("span", undefined, commentCountText(n)));
  cells.push(by, el("div", "ghp-rule"));

  if (d.body.trim()) {
    const doc = el("div", "ghp-doc");
    doc.append(renderMarkdown(d.body, { doc: true }));
    cells.push(doc);
  } else {
    cells.push(el("div", "ghp-hint", tr("这个 issue 没有写描述")));
  }

  // 有没有评论区看的是 issue 自己的条数，不是拉到手的数组长度：取评论失败时数组是空的，
  // 但「拿不到」不能画成「没人讨论」（D465），那条路要让「没取到」的提示自己露出来。
  if (n || d.commentsTruncated)
    cells.push(commentSection({ items: d.comments, count: n, truncated: d.commentsTruncated }));

  const foot = el("div", "ghp-foot");
  // 宿主可能没接交接（两颗都是可选的）：那时底部只剩外链，脚注就成了没有对应动作的假承诺。
  let handoff = false;
  if (d.state === "open") {
    // 已关闭的 issue 不接交棒：「去改这个已关闭的东西」是一道要人先想清楚的题，不靠一颗钮代答。
    const text = issuePrompt(it.url);
    if (actions.prefill) {
      const mine = el("button", "ghp-merge", tr("交给当前会话")) as HTMLButtonElement;
      mine.onclick = () => actions.prefill?.(text, `issue-${it.number}`);
      foot.append(mine);
      handoff = true;
    }
    if (actions.newSessionWith) {
      const fresh = el("button", "ghp-btn", tr("新会话")) as HTMLButtonElement;
      fresh.onclick = () => actions.newSessionWith?.(text, `issue-${it.number}`);
      foot.append(fresh);
      handoff = true;
    }
  }
  const out = el("button", "ghp-btn", tr("在 GitHub 打开 ↗")) as HTMLButtonElement;
  out.onclick = () => actions.openExternal(it.url);
  foot.append(out);
  if (handoff) foot.append(el("span", "ghp-foot-note", tr("只填进输入框，不自动发送")));
  cells.push(foot);
  return cells;
}

/** PR 评论与 issue 评论共有的形状：PR 的行内评论多一个位置（path / line）。 */
interface CommentLike {
  author: string;
  body: string;
  at: string;
  path?: string;
  line?: number | null;
}

/**
 * 讨论区：PR 详情与 issue 详情共用这一份，样式、时间戳、markdown 选项不会各走各的。
 * 条数单独传：issue 那边要的是接口给的条数 —— 评论没取到时数组是空的，但「没取到」
 * 不能画成「没人讨论」。
 */
function commentSection(opts: { items: CommentLike[]; count: number; truncated?: boolean }): HTMLElement {
  const sec = el("section", "ghp-commentsec");
  const ch = el("div", "ghp-h");
  ch.append(el("span", "ghp-h-t", tr("评论 · {p1}", { p1: String(opts.count) })));
  // 没读全时这个条数只是下限：在标题里就说出来，不等人翻到底才怀疑。
  if (opts.truncated) ch.append(el("span", "ghp-h-more", tr("后面的没取到，列表不全")));
  sec.append(ch);
  if (opts.items.length === 0) {
    sec.append(el("div", "ghp-hint", tr("评论没取到，去 GitHub 上看")));
    return sec;
  }
  const thread = el("div", "ghp-thread");
  for (const c of opts.items) {
    const when = ghAge(c.at);
    const post = el("div", "ghp-post");
    const head = el("div", "ghp-post-head");
    head.append(el("b", undefined, c.author || "—"));
    // 行内评论带上「文件:行」，一眼知道它说的是哪一处；评审意见正文没有位置，不编一个。
    if (c.path) head.append(el("span", "ghp-post-where", c.line ? `${c.path}:${c.line}` : c.path));
    if (when) head.append(el("span", undefined, ghAgeText(when)));
    const body = el("div", "ghp-post-body");
    // 评论也是 markdown（引用、代码块、列表），和描述走同一个渲染器。
    body.append(renderMarkdown(c.body));
    post.append(head, body);
    thread.append(post);
  }
  sec.append(thread);
  return sec;
}
