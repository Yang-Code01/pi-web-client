/**
 * 聊天里的 GitHub 链接卡（#661、#666）。
 *
 * 为什么需要它：AI 跑 `gh` 的输出落在工具卡里，那是一块纯文本 —— 唯一「第一手证据」的 URL 恰恰是
 * 页面上点不动的地方。卡片补的就是这一下：认出链接 → 挂一张能点的卡（号、标题、`+/−`、多久以前）。
 *
 * 三处输出都要挂卡，走同一个解析器、同一种卡：
 *  - 工具卡的输出（AI 自己跑的 `gh pr create` / `gh pr view`）
 *  - AI 正文（复述在回答里的链接）
 *  - **用户自己发出的消息**（别人发我一条 PR 链接，我也要能直接在面板里看）
 *
 * #666 起，PR 卡右侧多一颗「代码评审」：主区仍然点开右栏的 GitHub 面板，右边那颗把号送进右栏的
 * 「代码评审」页签。两块是**兄弟**不是嵌套 —— `button` 套 `button` 是非法 DOM，点击还会冒泡到主区。
 * 哪张卡该有这颗钮、灰不灰，问 `reviewAffordance()`（纯函数，单测盯着它）；这里只负责画。
 *
 * 两条纪律：
 * - **不阻塞渲染**：卡片先挂一个只有号的骨架，滚进视口才去问桥要标题（`IntersectionObserver`），
 *   历史消息里几十张卡不会一次性打出几十个请求。
 * - **同一条只问一次**：进程内按 `kind:repo#number` 缓存（`cardCacheKey`，PR 与 issue 同号是两条）；
 *   桥那边还有一层 60 秒缓存。
 *
 * 这个文件被 `chat.ts` import，所以**不能**反过来 import chat.ts（会成环）—— 元素自己建。
 */
import { githubApi } from "./api.ts";
import {
  cardCacheKey,
  ghAge,
  ghAgeText,
  ghCardLinks,
  ghChurn,
  ghLinksIn,
  issueLabelsShown,
  issueMetaLine,
  labelInk,
  reviewAffordance,
  type GhLink,
  type IssueLabel,
  type IssueRow,
  type PullRow,
  type ReviewAffordance,
} from "./github-shared.ts";
import { tr } from "./i18n/index.ts";
import { openExternal } from "./modal.ts";
import "./github-panel.css";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * issue 标签的 chip：聊天卡片与面板列表共用这一份，样式和折行规则不许各写一套。
 * 放在这里而不是单独一个文件：单独那份要 import chat.ts 的 `createEl`，而 chat.ts 反过来
 * import 本文件，会成环（见文件头）。颜色是 GitHub 给的十六进制（桥已去掉 `#`），
 * 字色按亮度反算；没有颜色的标签不硬编一个色，交给主题的 `--text`。
 */
export function labelChips(labels: IssueLabel[], max = 2): HTMLElement[] {
  const { shown, more } = issueLabelsShown(labels, max);
  const chips = shown.map((l) => {
    const chip = el("span", "gh-label", l.name);
    if (l.color) {
      chip.style.background = `#${l.color}`;
      chip.style.color = labelInk(l.color);
    }
    return chip;
  });
  if (more > 0) chips.push(el("span", "gh-label gh-label-more", `+${more}`));
  return chips;
}

/** 一行卡片的缓存数据：PR 与 issue 共用编号空间，键里带 kind 分开存。 */
// issue 侧的 `null` 是桥的正式回答（这个号其实是 PR，见 getCard），不是「取不到」；
// 取不到会走 hydrate 的 catch 返回 null 整体，两者在卡片上画法不同。
type CardRow = { kind: "pull"; pull: PullRow } | { kind: "issue"; issue: IssueRow | null };

/** 一行卡片缓存：重绘聊天时同一张卡不用再问一次桥。 */
const rowCache = new Map<string, CardRow>();
/** 正在飞的请求：同一条消息重绘两次时不要打两发。 */
const inFlight = new Map<string, Promise<CardRow | null>>();

/** 点评审钮时带给跨页交接的 PR 信息（卡片还没取回时为空串，主界面按缺省处理）。 */
export interface ReviewCardMeta {
  /** PR 原始 head 分支（fork 也保留），只用于默认会话名与预填文案。 */
  branch: string;
  title: string;
  base: string;
}

/** 宿主给的两个入口（应用没接上评审入口时退化成 #661 那张纯链接卡）。 */
export interface GithubCardHosts {
  /** 主区：打开这个 PR / issue 的详情（聊天里是右栏面板，内网通是弹层；`kind` 缺省当 PR）。 */
  open: (repo: string, number: number, kind?: "pull" | "issue") => void;
  /** 右缘那颗「代码评审」：把号交给右栏的评审页签（**不**自动开跑）。`head` 是这张卡的 PR 分支（fork 时为空）。 */
  review?: (repo: string, number: number, head?: string, meta?: ReviewCardMeta) => void;
  /**
   * 本会话所在仓库（`owner/repo`）；还没问回来时返回空串。
   * 卡片每次重刷都问一遍，所以判据晚到也不用重画聊天。
   */
  sessionRepo?: () => string;
  /** 一张卡最多几张（工具卡输出给 3，正文 / 用户消息给 2）。 */
  max?: number;
  /**
   * 点开之后落在哪儿：缺省 / `panel` = 聊天右栏的 GitHub 面板，`dialog` = 内网通里的详情弹层。
   * 卡片自己那几行文案得跟着改 —— 内网通里指着「右栏」说事，那边根本没有右栏。
   */
  where?: "panel" | "dialog";
  /**
   * 要不要把正文字里的裸号（`PR #669`）也画成卡：缺省要（聊天里有本会话仓库可补）。
   * 内网通传 `false`：那边没有会话仓库，猜出来的卡不知道是哪仓，只能靠完整 URL。
   */
  bareRefs?: boolean;
}

/** 卡片文案里的「落到哪儿」：内网通是弹层，其余（聊天右栏）仍是面板。 */
function whereHint(hosts: GithubCardHosts): { open: (repo: string, n: number) => string; look: string; pr: string } {
  if (hosts.where === "dialog") {
    return {
      open: (repo, n) => tr("打开 {p1}#{p2} 的详情", { p1: repo, p2: String(n) }),
      look: tr("点开看详情"),
      pr: tr("这是 PR，点开看详情"),
    };
  }
  return {
    open: (repo, n) => tr("在右栏打开 {p1}#{p2}", { p1: repo, p2: String(n) }),
    look: tr("点开在右栏里看"),
    pr: tr("这是 PR，点开在右栏看"),
  };
}

let observer: IntersectionObserver | null = null;
const waiting = new WeakMap<Element, () => void>();

function ensureObserver(): IntersectionObserver | null {
  if (observer) return observer;
  if (typeof IntersectionObserver !== "function") return null;
  observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const run = waiting.get(entry.target);
        if (run) {
          waiting.delete(entry.target);
          observer?.unobserve(entry.target);
          run();
        }
      }
    },
    { rootMargin: "200px 0px" },
  );
  return observer;
}

/** 进视口再跑一次（卡片懒加载）：没有 IntersectionObserver 就直接跑。 */
function whenVisible(card: HTMLElement, run: () => void): void {
  const io = ensureObserver();
  if (!io) {
    run();
    return;
  }
  waiting.set(card, run);
  io.observe(card);
}

function hydrate(key: string, repo: string, number: number, kind: "pull" | "issue"): Promise<CardRow | null> {
  const hit = rowCache.get(key);
  if (hit) return Promise.resolve(hit);
  const flying = inFlight.get(key);
  if (flying) return flying;
  const p = githubApi
    .card(repo, number, kind)
    .then((r): CardRow | null => {
      let row: CardRow | null = null;
      if (kind === "pull") {
        if (r.pull) row = { kind: "pull", pull: r.pull };
      } else {
        // `ok` 而没有 issue：这个号其实是 PR。也进缓存，别每次重绘都再问一遍。
        row = { kind: "issue", issue: r.issue ?? null };
      }
      if (row) rowCache.set(key, row);
      return row;
    })
    .catch(() => null)
    .finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

/**
 * 只取 PR 行：`fillIt` 与 PR 卡缓存的键都带 `pull:`，拿到 issue 记录说明键串了，当没有。
 * 单独包一层是为了让 `fillIt` 直接收 PullRow，不用在命名卡那条路上留一个永远走不到的分支。
 */
async function hydratePull(key: string, repo: string, number: number): Promise<PullRow | null> {
  const row = await hydrate(key, repo, number, "pull");
  return row?.kind === "pull" ? row.pull : null;
}

const KIND_LABEL: Record<GhLink["kind"], string> = { pull: "PR", issue: tr("Issue"), commit: tr("Commit") };

/**
 * 把一段文本里的 GitHub 链接折成卡片。`hosts` 是宿主的两个入口。
 * 没有链接时返回空数组 —— 调用方可以直接展开它。
 *
 * 两种来源：完整 URL（有依据）+ 正文里只写了号的 `PR #669`（猜测，`weak`）。
 * 猜测的那张：仓库用本会话补全；取不到真 PR 就整张拿掉，留着「取不到标题」等于把 issue 报成 PR。
 */
export function githubCards(text: string, hosts: GithubCardHosts): HTMLElement[] {
  const repo = (hosts.sessionRepo?.() ?? "").trim();
  const links = ghCardLinks(text, repo, hosts.max ?? 3, hosts.bareRefs !== false);
  if (links.length === 0) return [];
  // URL 自带仓库，给出的 `仓库#号` 是准的：同一段里已经有这个号的链接时，猜出来的那张不再画。
  // 号在 issue 与 PR 之间共用（`/issues/12` 可能是只 PR），所以键里不带 kind：一个号只画一张。
  const exact = new Set(ghLinksIn(text).map((l) => `${l.repo.toLowerCase()}#${l.id}`));
  return links.map((link) => cardFor(link, hosts, exact));
}

/** 卡片上最多显示几颗标签（spec #769：再多就折成 `+N`）。 */
const CARD_LABELS = 2;

/**
 * issue 卡：跟 PR 卡一样进视口才取一次（标题 + 标签），取不到就明说。
 * 标签插在 meta 之前 —— 卡片是 `top / labels / meta` 三行，标签空着时不占位。
 */
function issueCard(
  card: HTMLButtonElement,
  link: GhLink,
  number: number,
  title: HTMLElement,
  meta: HTMLElement,
  hosts: GithubCardHosts,
): HTMLElement {
  const hint = whereHint(hosts);
  card.title = hint.open(link.repo, number);
  const labels = el("div", "ghlink-labels");
  labels.hidden = true;
  card.insertBefore(labels, meta);
  const key = cardCacheKey("issue", link.repo, number);
  const fill = (row: IssueRow) => {
    if (row.title) title.textContent = row.title;
    meta.textContent = issueMetaLine(row);
    const chips = labelChips(row.labels, CARD_LABELS);
    labels.replaceChildren(...chips);
    labels.hidden = chips.length === 0;
  };
  /** 缓存与懒加载两条入口共用：命中就当场填，没命中就等进了视口再问桥。 */
  const cached = rowCache.get(key);
  if (cached?.kind === "issue") {
    if (cached.issue) fill(cached.issue);
    // 同一张卡的第二次绘制（切会话、重画聊天）：跟懒加载那条路一样说清「这是 PR」。
    else meta.textContent = hint.pr;
    return card;
  }
  const run = () => {
    void hydrate(key, link.repo, number, "issue").then((row) => {
      if (!card.isConnected) return;
      if (row?.kind === "issue") {
        // issue 为 null = 这号是 PR：标题留「仓库 #号」，meta 明说它是 PR（否则两行都是仓库名），
        // 点开照样落到 PR 详情，不画成失败。
        if (row.issue) fill(row.issue);
        else meta.textContent = hint.pr;
        return;
      }
      // 跟 PR 卡一样：取不到别伪装成已有内容，写明这是取不到。
      card.classList.add("ghlink-err");
      meta.textContent = tr("取不到标题，点开看");
    });
  };
  whenVisible(card, run);
  return card;
}

function cardFor(link: GhLink, hosts: GithubCardHosts, exact: Set<string>): HTMLElement {
  const card = el("button", "ghlink") as HTMLButtonElement;
  card.type = "button";
  const top = el("div", "ghlink-top");
  top.append(
    el("span", "ghlink-kind", KIND_LABEL[link.kind]),
    el("span", "ghlink-num", link.kind === "commit" ? link.id.slice(0, 7) : `#${link.id}`),
  );
  const title = el("span", "ghlink-title", link.repo);
  top.append(title);
  const meta = el("div", "ghlink-meta", link.kind === "pull" ? whereHint(hosts).look : link.repo);
  card.append(top, meta);

  const number = Number(link.id);
  const isPull = link.kind === "pull" && Number.isFinite(number) && number > 0;
  const isIssue = link.kind === "issue" && Number.isFinite(number) && number > 0;
  /** 号是正文里猜的（`PR #669`）：仓库要会话补全，也得桥确认是真 PR 才留卡。 */
  const guess = link.weak === true;
  /**
   * 判重集合（`exact`）用的键：仓库 + 号，**不带 kind**。号在 issue 与 PR 之间共用
   * （`/issues/12` 也可能返回一只 PR），所以同一个号只该有一张卡；带 kind 会让 `exact.has` 永远为假。
   * 别拿它去查 `rowCache`：那边的键带 kind，两个 key 空间不通用。
   */
  const dedupeKey = () => `${link.repo.toLowerCase()}#${number}`;
  /** 标题缓存 / 请求去重的键：带 kind，PR #12 与 issue #12 是两条记录，不能互相贴标题。 */
  const cacheKey = () => cardCacheKey(isIssue ? "issue" : "pull", link.repo, number);
  card.onclick = () => {
    // 猜测卡在会话仓库问回来之前只有号：这时点开只会把空仓库发给桥。
    if (isPull) {
      if (link.repo) hosts.open(link.repo, number);
      return;
    }
    // issue 跟 PR 走同一个面板，只是落的视图不同；commit 没有只读详情可看，还是交给 GitHub 自己。
    if (isIssue) {
      if (link.repo) hosts.open(link.repo, number, "issue");
      return;
    }
    openExternal(link.url);
  };
  if (isIssue) return issueCard(card, link, number, title, meta, hosts);
  if (!isPull) {
    card.title = link.url;
    return card;
  }

  // 仓库可能还没问回来（猜测卡先只有号）：取标题、点开都读 `link.repo` 的当时值。
  const hint = whereHint(hosts);
  const paintTitle = () => {
    card.title = hint.open(link.repo, number);
  };
  paintTitle();
  // 取过标题的卡手里就有 PR 分支：点评审时带给右栏（fork-safe）与跨页预填（原始分支 / 标题 / base）。
  const cachedRow = rowCache.get(cacheKey());
  let rowLoaded = cachedRow?.kind === "pull";
  let headBranch = cachedRow?.kind === "pull" ? (cachedRow.pull.head ?? "") : "";
  let headRepo = cachedRow?.kind === "pull" ? (cachedRow.pull.headRepo ?? "") : "";
  let titleText = cachedRow?.kind === "pull" ? (cachedRow.pull.title ?? "") : "";
  let baseBranch = cachedRow?.kind === "pull" ? (cachedRow.pull.base ?? "") : "";
  const fillIt = (row: PullRow) => {
    rowLoaded = true;
    headBranch = row.head ?? "";
    headRepo = row.headRepo ?? "";
    titleText = row.title ?? "";
    baseBranch = row.base ?? "";
    if (row.title) title.textContent = row.title;
    const age = ghAge(row.updatedAt);
    meta.textContent = [row.author, ghChurn(row.additions, row.deletions), age ? ghAgeText(age) : ""]
      .filter(Boolean)
      .join(" · ");
  };
  // 「这张卡该不该有那颗钮」的 policy 住在纯函数里；这里只问一次，后面重刷时才重新问。
  const affordance = reviewAffordance({
    kind: link.kind,
    cardRepo: link.repo,
    sessionRepo: hosts.sessionRepo?.() ?? "",
  });
  const node = withReview(card, link, number, hosts, affordance, {
    head: () => {
      // fork 的 PR：同名分支在本仓里内容可能完全不同，别拿它当「本机有对应检出」。
      const repoName = link.repo.trim().toLowerCase();
      return repoName && headRepo.trim().toLowerCase() === repoName ? headBranch : "";
    },
    meta: () => ({ branch: headBranch, title: titleText, base: baseBranch }),
    ensureInfo: () => {
      if (rowLoaded) return Promise.resolve();
      return waitAtMost(hydratePull(cacheKey(), link.repo, number), REVIEW_INFO_WAIT_MS).then((row) => {
        if (row) fillIt(row);
      });
    },
  });

  let armed = false;
  const arm = () => {
    if (armed) return;
    armed = true;
    // 判据到了才发现同一段文本里已经有这条 PR 的 URL：那张已经画了，猜的这张直接退场。
    if (guess && exact.has(dedupeKey())) {
      node.remove();
      return;
    }
    paintTitle();
    const run = () => {
      void hydratePull(cacheKey(), link.repo, number).then((row) => {
        if (!node.isConnected) return;
        if (row) {
          fillIt(row);
          return;
        }
        // 猜错就别画：留着「取不到标题」的破卡，等于把 issue 号报成 PR。URL 知道的那张照旧留。
        if (guess) {
          node.remove();
          return;
        }
        // 取不到就说取不到：吞成 null 的话卡片永远停在只有仓库名的骨架上，用户只能靠点开才发现。
        // 不在这里自动重试 —— 重挂 IntersectionObserver 对已进视口的元素会立刻再发一次回调，变成热循环。
        card.classList.add("ghlink-err");
        meta.textContent = tr("取不到标题，点开看");
      });
    };
    whenVisible(card, run);
  };

  // 猜出来的卡要先过两道关，**再**看缓存：缓存命中会直接把卡画出来，两条判据一起被绕过。
  if (guess && !link.repo) {
    // 会话仓库还没问回来：先画一张只有号的卡，`refreshGithubCards()` 到了再补仓库、取标题。
    guessSlots.add({ node, link, number, hosts, exact, arm });
    return node;
  }
  if (guess && exact.has(dedupeKey())) {
    // 仓库已经知道，而同一段文本里已经有这条 PR 的 URL：那张已经画了，猜的这张不画。
    node.remove();
    return node;
  }
  const cached = rowCache.get(cacheKey());
  if (cached?.kind === "pull") {
    fillIt(cached.pull);
    return node;
  }
  arm();
  return node;
}

// ---------------------------------------------------------------------------
// 正文里猜出来的 PR 号（`PR #669` 只有号没有链接）
// ---------------------------------------------------------------------------

/** 仓库晚到、还没开始取标题的猜测卡。 */
interface GuessSlot {
  node: HTMLElement;
  link: GhLink;
  number: number;
  hosts: GithubCardHosts;
  /** 同一段文本里 URL 给出的 `仓库#号`，用来在判据到达后去重。 */
  exact: Set<string>;
  /** 补上仓库之后才跑：挂上 IntersectionObserver 去取标题。 */
  arm: () => void;
}

const guessSlots = new Set<GuessSlot>();

// ---------------------------------------------------------------------------
// #666：右缘那颗「代码评审」
// ---------------------------------------------------------------------------

/** 画出来的评审钮：判据（会话仓库）晚到时按它重刷，不用重画聊天。 */
interface ReviewSlot {
  card: HTMLElement;
  button: HTMLButtonElement;
  /** 卡片自己的链接（不复制 `repo`：猜测卡建的时候仓库还空着，判据到了才补上）。 */
  link: GhLink;
  number: number;
  hosts: GithubCardHosts;
  /** 正在等 PR 信息：期间保持禁用，避免连点出两层弹窗。 */
  busy: boolean;
}

const reviewSlots = new Set<ReviewSlot>();

function applyReview(slot: ReviewSlot, affordance: ReviewAffordance): void {
  const session = (slot.hosts.sessionRepo?.() ?? "").trim();
  slot.button.disabled = affordance.disabled || slot.busy;
  slot.button.setAttribute("aria-label", tr("代码评审 {p1}#{p2}", { p1: slot.link.repo, p2: String(slot.number) }));
  if (affordance.reason === "foreign") {
    slot.button.title = tr("只能评本会话仓库的 PR：这张卡是 {p1}，本会话是 {p2}", {
      p1: slot.link.repo,
      p2: session,
    });
    return;
  }
  // 内网通（弹层版）没有右栏，那颗钮是把号**交给主界面**：说「右栏」等于指一条那边不存在的路。
  slot.button.title =
    slot.hosts.where === "dialog"
      ? tr("交给主界面的「代码评审」评这个 PR")
      : tr("在右栏的「代码评审」里评这个 PR（不自动开跑）");
}

/** 判据变了（会话仓库问回来了）之后重算一次。 */
function paintReview(slot: ReviewSlot): void {
  applyReview(
    slot,
    reviewAffordance({ kind: "pull", cardRepo: slot.link.repo, sessionRepo: slot.hosts.sessionRepo?.() ?? "" }),
  );
}

/** 等卡片 PR 信息（标题 / 分支 / base）的上限；超时就按已有字段照常弹窗。 */
const REVIEW_INFO_WAIT_MS = 2000;

function waitAtMost<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (v: T | null): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      resolve(v);
    };
    timer = setTimeout(() => finish(null), ms);
    p.then(finish, () => finish(null));
  });
}

/** 评审钮点下去要做的事：fork-safe head 给右栏找检出；meta 给跨页预填；dialog 那条路先等信息。 */
interface ReviewAction {
  head: () => string;
  meta: () => ReviewCardMeta;
  ensureInfo?: () => Promise<void>;
}

/** 把一张只剩主区的 PR 卡包成「主区 + 右缘评审钮」。宿主没接评审入口时原样返回。 */
function withReview(
  card: HTMLButtonElement,
  link: GhLink,
  number: number,
  hosts: GithubCardHosts,
  affordance: ReviewAffordance,
  action: ReviewAction,
): HTMLElement {
  if (!affordance.show || !hosts.review) return card;
  // 顺手清掉已经从页面上拿掉的卡：`refreshGithubCards()` 只在判据**第一次**到达时跑一次，
  // 之后不再有机会收尸，聊天重绘几十轮就会攒一堆脱离文档的 slot。
  for (const stale of reviewSlots) if (!stale.card.isConnected) reviewSlots.delete(stale);

  const review = el("button", "ghlink-review", tr("代码评审")) as HTMLButtonElement;
  review.type = "button";
  const box = el("div", "ghcard");
  box.append(card, review);
  const slot: ReviewSlot = { card: box, button: review, link, number, hosts, busy: false };
  reviewSlots.add(slot);
  // 点开读 `link.repo` 的当时值：猜测卡的仓库要等会话判据到了才补上。
  review.onclick = () => {
    if (review.disabled || slot.busy) return;
    const send = (): void => {
      hosts.review?.(link.repo, number, action.head(), action.meta());
    };
    // 只有内网通那扇弹层（跨页交给主界面）要等 PR 信息：它得用标题 / 分支 / base 算默认名与预填；
    // 聊天右栏那条老路照旧立即送号，不因为标题请求慢而卡住。
    if (hosts.where !== "dialog" || !action.ensureInfo) {
      send();
      return;
    }
    slot.busy = true;
    review.textContent = tr("等 PR 信息…");
    paintReview(slot);
    void action.ensureInfo().finally(() => {
      slot.busy = false;
      if (!review.isConnected) return;
      review.textContent = tr("代码评审");
      paintReview(slot);
      send();
    });
  };
  applyReview(slot, affordance);
  return box;
}

/**
 * 会话仓库问回来之后叫一次：猜测卡补上仓库、开始取标题，已经画出来的评审钮重刷一遍。
 * 顺手清掉已经从页面上拿掉的卡 —— 聊天重绘之后旧卡不会再回来。
 */
export function refreshGithubCards(): void {
  // 先补猜测卡的仓库：它们要有仓库才能去问桥「这个号是不是真 PR」。
  for (const slot of guessSlots) {
    if (!slot.node.isConnected) {
      guessSlots.delete(slot);
      continue;
    }
    const repo = (slot.hosts.sessionRepo?.() ?? "").trim();
    if (!repo) continue;
    guessSlots.delete(slot);
    slot.link.repo = repo;
    slot.link.url = `https://github.com/${repo}/pull/${slot.number}`;
    slot.arm();
  }
  for (const slot of reviewSlots) {
    if (!slot.card.isConnected) {
      reviewSlots.delete(slot);
      continue;
    }
    paintReview(slot);
  }
}

/** 测试用：清掉缓存（换一套假桥之后不能让上一张卡的结果留着）。 */
export function resetGithubCards(): void {
  rowCache.clear();
  inFlight.clear();
  reviewSlots.clear();
  guessSlots.clear();
}
