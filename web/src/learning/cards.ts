/**
 * 追问卡片（#868）：选中一段之后在旁边长出来的那块，问也在这儿问，答也在这儿答。
 *
 * 三条区别于整页的地方（也都是验收里写着的）：
 * - **卡片里的回答比整页短**：提示词那边把「最多两句、不要 `steps`」写死了（`prompt.ts` 的
 *   `chainPrompt`），这里不再靠 CSS 夹高度 —— 夹出来的「短」是把字切掉。
 * - **对齐它引用的那段**：卡片由 `thread.ts` 插在锚点所在的那一块后面，不是浮在屏幕上跟着滚。
 * - **删要点两下**：跟主站删会话同一个手感（先问一句「删掉 / 取消」，第二下才真删）。
 *
 * 一条链 = 一条专用会话（`thread` 就是链 id），所以卡片里接着问是接着同一个上下文，不另起一条。
 */
import { fmtRelative, tr } from "../i18n/index.ts";
import { deleteChain, type QaRow } from "./api.ts";
import { askTopic, stopTopic } from "./ask.ts";
import { AnswerView, paintAnswer } from "./answer.ts";
import { button, el } from "./dom.ts";
import { modelKeyOf, type LearningModelRef } from "./frame.ts";
import { chainPrompt } from "./prompt.ts";

export interface ChainCardOpts {
  ws: () => string;
  slug: string;
  chainId: string;
  /** 从哪段话长出来（卡片顶上那句引文就是它）。 */
  anchor: { qa: string; start: number; end: number; text: string };
  /** 这条链已有的问答（新建时是空的）。 */
  qa: QaRow[];
  writable: boolean;
  model: () => LearningModelRef | null;
  draft: () => string;
  files: () => string[];
  /** 点「展开」：去整页看这一条（那里还能再选中再问）。 */
  onExpand: (chainId: string) => void;
  /** 问完 / 删完之后让页面重取（锚点下划线、卡片位置都要跟着变）。 */
  onChanged: () => void;
  /** 删掉自己之后（整页里被删的可能正是当前这一层）。 */
  onDeleted: () => void;
  /** 建卡时就带着的问题：从选文入口打的那句，卡一出现就发出去（没给就只是摆一张空卡）。 */
  first?: string;
}

/** 卡片里用得上的那几个节点（几个小函数之间传这一把，免得一路带七个参数）。 */
interface CardParts {
  opts: ChainCardOpts;
  card: HTMLElement;
  body: HTMLElement;
  input: HTMLTextAreaElement;
  send: HTMLButtonElement;
}

/** 新链的 id：`c-<时间>-<随机>`，落在桥要求的 slug 形状里（小写字母、数字、减号）。 */
export function newChainId(): string {
  return `c-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** 引文太长就截一段：卡片顶上那一行是「提醒你它指的是哪儿」，不是让人重读一遍。 */
function shortQuote(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 80 ? `${flat.slice(0, 80)}…` : flat;
}

/** 一格问答（紧凑版：卡片里没地方摆整页那一套间距）。 */
function cardTurn(row: QaRow): HTMLElement {
  const turn = el("section", "lp-card-turn");
  // 从地图点了一行落到这儿：右栏要能按问答 id 找到它（滚过去 + 闪一下）。
  turn.dataset.qa = row.id;
  turn.append(el("p", "lp-card-q", row.q));
  const body = paintAnswer(String(row.text ?? ""));
  body.classList.add("lp-card-answer");
  turn.append(body);
  if (row.interrupted) turn.append(el("p", "lp-flag", tr("中断了")));
  return turn;
}

/** 卡片：引文 + 已问过的轮次 + 一个接着问的输入框。 */
export function chainCard(opts: ChainCardOpts): HTMLElement {
  const card = el("article", "lp-card");
  card.dataset.chain = opts.chainId;
  // 卡片长在回答里面（对齐那段），但它的字不算回答正文 —— 否则插一张卡片，后面所有锚点的偏移都往后挪。
  card.dataset.nosel = "";
  const body = el("div", "lp-card-body");
  for (const row of opts.qa) body.append(cardTurn(row));
  card.append(cardHead(opts, body));
  if (opts.qa.length) {
    const meta = el(
      "p",
      "lp-card-meta",
      tr("问过 {n} 轮 · {p1}", { n: opts.qa.length, p1: fmtRelative(opts.qa[0].at) }),
    );
    card.append(meta);
  }
  card.append(body);
  const foot = cardFoot(opts, card, body);
  card.append(foot);
  return card;
}

/** 顶上那行：引文 + 展开 + 删除（删除两下才真删）。 */
function cardHead(opts: ChainCardOpts, body: HTMLElement): HTMLElement {
  const head = el("header", "lp-card-head");
  const quote = el("p", "lp-card-quote", `“${shortQuote(opts.anchor.text)}”`);
  quote.title = opts.anchor.text;
  const acts = el("div", "lp-card-acts");
  const expand = button(tr("展开"), "ln-btn lp-card-btn");
  expand.title = tr("展开成一整页，在里面还能再选中再问");
  expand.onclick = () => opts.onExpand(opts.chainId);
  // 还没问过的链展开也是空页；只读看别人的那份时也不该有这条路（那边压根没有链页）。
  expand.hidden = opts.qa.length === 0 || !opts.writable;
  const del = button(tr("删除"), "ln-btn lp-card-btn");
  del.hidden = !opts.writable;
  del.title = tr("这条链连同挂在它下面的链一起挪进回收处，能改回来");
  acts.append(expand, del);
  head.append(quote, acts);
  wireDelete(opts, del, acts, body);
  return head;
}

/** 删除：第一下只是把按钮变成「真的删掉」并给一个取消，第二下才发请求。 */
function wireDelete(opts: ChainCardOpts, del: HTMLButtonElement, acts: HTMLElement, body: HTMLElement): void {
  let confirming = false;
  del.onclick = () => {
    if (!confirming) {
      confirming = true;
      del.textContent = tr("真的删掉");
      del.classList.add("on");
      const cancel = button(tr("取消"), "ln-btn lp-card-btn");
      cancel.onclick = () => {
        confirming = false;
        cancel.remove();
        del.textContent = tr("删除");
        del.classList.remove("on");
      };
      acts.append(cancel);
      return;
    }
    del.disabled = true;
    void deleteChain({ ws: opts.ws(), slug: opts.slug, chainId: opts.chainId })
      .then(() => {
        opts.onDeleted();
        opts.onChanged();
      })
      .catch((err: Error) => {
        del.disabled = false;
        body.append(el("p", "lp-note", err.message));
      });
  };
}

/** 底下那行：接着问。回车发、Shift+回车换行，跟学习页那个输入框同一个手感。 */
function cardFoot(opts: ChainCardOpts, card: HTMLElement, body: HTMLElement): HTMLElement {
  const foot = el("footer", "lp-card-foot");
  const input = document.createElement("textarea");
  input.className = "lp-card-input";
  input.rows = 1;
  input.placeholder = tr("这一段哪里不明白？");
  input.setAttribute("aria-label", tr("追问这一段"));
  const send = button(tr("问"), "ln-go lp-card-go");
  foot.append(input, send);
  foot.hidden = !opts.writable;
  const parts: CardParts = { opts, card, body, input, send };
  let running: AbortController | null = null;
  const go = (): void => {
    // 正在回答时这颗按钮就是「停止」（跟学习页那颗一个手感）。
    // 光 abort 不够：桥看不见浏览器掐流，会把这一轮跑完并按「没中断」落盘，紧接着再问就被 409 拒掉。
    if (running) {
      stopTopic({ ws: opts.ws(), slug: opts.slug, thread: opts.chainId });
      running.abort();
      return;
    }
    if (!input.value.trim()) return;
    running = askInCard(parts, () => {
      running = null;
    });
  };
  send.onclick = go;
  input.onkeydown = (ev) => {
    if (ev.key !== "Enter" || ev.shiftKey || ev.isComposing) return;
    ev.preventDefault();
    if (!running) go();
  };
  // 从选文入口来的那句：卡片一出现就发出去，用户不用再把它抄一遍进卡片。
  if (opts.first) {
    input.value = opts.first;
    go();
  }
  return foot;
}

function setBusy(parts: CardParts, busy: boolean): void {
  parts.input.disabled = busy;
  parts.send.disabled = false;
  parts.send.textContent = busy ? tr("停止") : tr("问");
}

/**
 * 在卡片里问一轮：边收边画，答完让页面重取一次（第一轮之后这条链才真的存在、锚点才落盘）。
 *
 * 返回在途的 `AbortController`：调用方拿它当「停止」。
 */
function askInCard(parts: CardParts, done: () => void): AbortController {
  const { opts, card, body, input } = parts;
  const question = input.value.trim();
  const controller = new AbortController();
  input.value = "";
  const turn = el("section", "lp-card-turn");
  turn.append(el("p", "lp-card-q", question));
  const view = new AnswerView();
  turn.append(view.root);
  body.append(turn);
  card.scrollIntoView({ block: "nearest" });
  setBusy(parts, true);
  const ref = opts.model();
  let text = "";
  void askTopic(
    {
      ws: opts.ws(),
      slug: opts.slug,
      q: question,
      prompt: chainPrompt(opts.draft(), opts.files(), opts.anchor.text, question),
      thread: opts.chainId,
      anchor: opts.anchor,
      model: ref ? modelKeyOf(ref) : undefined,
      thinking: ref?.level,
      signal: controller.signal,
    },
    {
      onDelta: (chunk) => {
        text += chunk;
        view.update(text);
      },
      onReset: () => {
        text = "";
        view.reset();
      },
      onDone: (reply) => {
        view.update(reply.text || text);
        view.settle();
        if (reply.interrupted) turn.append(el("p", "lp-flag", tr("中断了")));
        setBusy(parts, false);
        done();
        opts.onChanged();
      },
      onFailure: (message, partial) => {
        if (partial) view.update(partial);
        view.settle();
        turn.append(el("p", "lp-note", message));
        setBusy(parts, false);
        done();
      },
    },
  );
  return controller;
}
