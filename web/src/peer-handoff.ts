import { tr } from "./i18n/index.ts";
import { cleanReviewRequest, REVIEW_FRAME, takeReviewDeepLink, type ReviewRequest } from "./peer/review-handoff.ts";

/**
 * 主界面这一侧的跨页动作：内网通（`/peer` 那份文档）喊话，主界面接住。
 *
 * 两条来路：
 *
 * - **弹框里的 iframe**：`postMessage`（同源 + 发话的那个 iframe 确实是 `/peer`）。
 * - **独立标签页里的内网通**：那边开不出主界面的 API，只能开一个新标签把请求塞进 URL
 *   （`?review=owner%2Fname&number=661`），这边 boot 时接手（`consumeReviewDeepLink`）。
 *
 * 「代码评审」在聊天里是同一页的右栏页签，跨页时得先找到**那个仓库**的会话：评审只在会话目录里跑
 * （桥的 `pr_foreign_repo` 会拒掉别仓的号，D399 记过同类错数据）。所以这里只按仓库名挑会话，
 * 挑不到就明说，不硬塞给当前会话 —— 评到别的仓库，比不评更难发现。
 *
 * 为什么单独成模块：`app.ts` 顶着 D498 的行数预算（`size-budget.json`），跨页这套逻辑搬进来就超。
 */
export interface PeerHandoffHost {
  /** 记录包里有没有这一条（#508）。 */
  hasNote(id: string): boolean;
  /** 打开记录面板并选中那一条。 */
  openNote(id: string): void;
  /** #994：内网通里点「基于它新建会话」——带 peer / 卡片 id / 标题 / 来源目录。 */
  openSessionShare(peer: string, id: string, title: string, cwd: string): void;
  /** 主界面手上的会话（含已归档的：归档的也能打开）。 */
  sessions(): readonly HandoffSession[];
  currentId(): string;
  /** 切到某个会话（`App.openSession`）。 */
  openSession(id: string): void;
  /** 右栏「代码评审」：填好仓库 / 号 / 分支，**不**自动开跑（`ReviewPanel.openReviewForPull`）。 */
  openReview(repo: string, number: number, head: string): void;
  /** 关掉内网通那扇弹框（评审页签在它后面，不关就看不见）。 */
  closeSheet(): void;
  /** `bad` = 红色警示；`ms` 缺省交给主界面的默认时长。 */
  toast(text: string, bad?: boolean, ms?: number): void;
}

export interface HandoffSession {
  id: string;
  name?: string;
  cwd: string;
  updatedAt?: number;
  /** 随手问不进评审：它不是某个仓库的活儿。 */
  scratch?: boolean;
}

/**
 * 挑一个能评这个 PR 的会话：目录名（`cwd` 的最后一节）跟仓库名对得上，`acme/widgets` → `…/widgets`。
 *
 * 为什么认目录名而不是去问桥每个会话的远端：点一下卡片要等 N 个 HTTP 往返，而且会话一多就是
 * 几十个。对不上的时候桥会当场拒（`pr_foreign_repo`）并说清是哪两个仓库 —— 那比猜错强。
 * 同一个仓库开了好几个会话时，当前这个优先，其次最近动过的那个。
 */
export function pickReviewSession(
  sessions: readonly HandoffSession[],
  currentId: string,
  repo: string,
): HandoffSession | null {
  const name = (repo.split("/").at(-1) ?? "").trim().toLowerCase();
  if (!name) return null;
  const base = (cwd: string): string =>
    (
      cwd
        .trim()
        .replace(/[\\/]+$/, "")
        .split(/[\\/]/)
        .at(-1) ?? ""
    ).toLowerCase();
  const hits = sessions.filter((s) => s.cwd && !s.scratch && base(s.cwd) === name);
  if (hits.length === 0) return null;
  const current = hits.find((s) => s.id === currentId);
  if (current) return current;
  return hits.reduce((a, b) => ((b.updatedAt ?? 0) > (a.updatedAt ?? 0) ? b : a));
}

/** 提示该挂多久：要人照着做的那句留久一点，成功回执短一点。 */
const TOAST_BAD_MS = 6000;
const TOAST_OK_MS = 5000;

/**
 * 接手一次「把这个 PR 交给评审」：关弹框 → 切到那个仓库的会话 → 开右栏「代码评审」并填好号。
 * 挑不到会话就只弹一句原因（要人自己去开一条），不硬塞给当前会话。
 */
export function takeReviewRequest(host: PeerHandoffHost, raw: Partial<ReviewRequest> | null): void {
  const req = cleanReviewRequest(raw);
  if (!req) return;
  const target = pickReviewSession(host.sessions(), host.currentId(), req.repo);
  if (!target) {
    host.toast(
      tr("没有 {p1} 的会话：在它的检出里开一个会话，才能把这张卡交给评审", { p1: req.repo }),
      true,
      TOAST_BAD_MS,
    );
    return;
  }
  host.closeSheet();
  host.openSession(target.id);
  host.openReview(req.repo, req.number, req.head);
  host.toast(
    tr("已切到「{p1}」，在右栏「代码评审」里评 {p2}#{p3}", {
      p1: target.name ?? req.repo,
      p2: req.repo,
      p3: String(req.number),
    }),
    false,
    TOAST_OK_MS,
  );
}
/**
 * 发话的那个窗口是不是本页的内网通？同源之外再核一遍它的路径：同源别的 iframe 也能喊
 * 这一声，而这件事会切会话、开评审。
 */
function fromPeerFrame(ev: MessageEvent): boolean {
  if (ev.origin !== window.location.origin) return false;
  try {
    const win = ev.source as Window | null;
    return Boolean(win && win !== window && win.location.pathname.startsWith("/peer"));
  } catch {
    // 跨源（理论上已经被 origin 检查挡掉）读 `location` 会抛：当成不是。
    return false;
  }
}

const DEEP_LINK_POLL_MS = 400;
const DEEP_LINK_TRIES = 75; // ≈30 秒：连上桥要几秒，会话列表回来之后就停

/** 独立标签页那条路：从 URL 里取出这次要商量的 PR，取完就抹掉（刷新不该再切一次会话）。 */
export function consumeReviewDeepLink(): Partial<ReviewRequest> | null {
  const got = takeReviewDeepLink(window.location.href);
  if (!got) return null;
  window.history.replaceState(null, "", got.rest);
  return got.req;
}

/**
 * 装上监听：记录包（#508）、交给评审（#961），以及独立标签页带来的深链。
 * 深链要等会话列表回来才能挑会话，所以是轮询，不是当场就做。
 */
interface PeerMessageData {
  t?: string;
  id?: string;
  repo?: string;
  number?: number;
  head?: string;
  peer?: string;
  title?: string;
  cwd?: string;
}

function takeNoteFrame(host: PeerHandoffHost, d: PeerMessageData): boolean {
  if (d.t !== "pi-note-open" || typeof d.id !== "string") return false;
  if (host.hasNote(d.id)) host.openNote(d.id);
  return true;
}

function takeShareFrame(host: PeerHandoffHost, ev: MessageEvent, d: PeerMessageData): boolean {
  if (d.t !== "pi-session-share-open" || !fromPeerFrame(ev)) return false;
  if (typeof d.peer !== "string" || typeof d.id !== "string") return true;
  const title = typeof d.title === "string" ? d.title : "";
  const cwd = typeof d.cwd === "string" ? d.cwd : "";
  host.openSessionShare(d.peer, d.id, title, cwd);
  return true;
}

function handlePeerFrame(host: PeerHandoffHost, ev: MessageEvent): void {
  if (ev.origin !== window.location.origin) return;
  const d = ev.data as PeerMessageData | null;
  if (!d) return;
  if (takeNoteFrame(host, d)) return;
  if (takeShareFrame(host, ev, d)) return;
  if (d.t === REVIEW_FRAME && fromPeerFrame(ev)) {
    takeReviewRequest(host, { repo: d.repo, number: Number(d.number ?? 0), head: d.head ?? "" });
  }
}

export function installPeerHandoff(host: PeerHandoffHost): void {
  window.addEventListener("message", (ev) => handlePeerFrame(host, ev));

  const pending = consumeReviewDeepLink();
  if (!pending) return;
  let tries = 0;
  const tick = (): void => {
    if (host.sessions().length > 0) {
      takeReviewRequest(host, pending);
      return;
    }
    if (tries++ < DEEP_LINK_TRIES) {
      window.setTimeout(tick, DEEP_LINK_POLL_MS);
      return;
    }
    // 这 30 秒没等到会话列表（桥没连上、或者一条会话都没有）：这条请求已经从地址栏抹掉了，
    // 再静默放弃就等于「点了没反应」，而且刷新也找不回来 —— 说清下一步。
    host.toast(
      tr("没等到会话列表：连上桥、在 {p1} 的检出里开一条会话，再回内网通点一次", { p1: String(pending.repo ?? "") }),
      true,
      TOAST_BAD_MS,
    );
  };
  tick();
}

/**
 * 内网通页面里没人接的 Esc（`peer/main.ts` 的 `peer-esc`）：交给外层 Esc 栈，关的是这扇弹框。
 * 绑定跟着那扇 iframe 走 —— 它被拆掉之后这一声就不再处理。
 */
export function installPeerEsc(frame: HTMLIFrameElement, onEsc: () => void): void {
  const handler = (ev: MessageEvent): void => {
    if (!frame.isConnected) {
      window.removeEventListener("message", handler);
      return;
    }
    if (ev.source !== frame.contentWindow || (ev.data as { type?: string } | null)?.type !== "peer-esc") return;
    onEsc();
  };
  window.addEventListener("message", handler);
}
