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
/** 新会话弹层的预设：默认名、默认目录（空串 = 弹层原有默认）、建好后落进输入框的预填文案。 */
export interface ReviewSessionPreset {
  name: string;
  cwd: string;
  prefill: string;
}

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
  /** 主界面的工作区组目录（按组顺序；手动组没有目录）与最近用过的目录。 */
  workspaceDirs(): readonly string[];
  recentCwds(): readonly string[];
  /** 桥已连上、首帧 hello（含会话列表）已到：深链接手不等「已有会话」。 */
  ready(): boolean;
  /** 没有同仓库会话：按预设打开标准新会话弹层，并把预填文案登记到新会话输入框（只填不发）。 */
  openReviewSession(preset: ReviewSessionPreset): void;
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

/** 默认会话名：`RV-<原始 head 分支>`（原样保留 `/`，fork 也用它）；拿不到分支时回退 `RV-#<PR号>`。 */
export function defaultReviewSessionName(branch: string, number: number): string {
  const head = String(branch ?? "").trim();
  return head ? `RV-${head}` : `RV-#${number}`;
}

/**
 * 新会话弹层的默认工作目录：按仓库名最后一段找路径末节相同的目录（忽略大小写、尾分隔符）。
 * 优先级：工作区组目录 → 最近用过的目录 → 所有会话的 cwd（更新时间倒序，含已归档）。
 */
export function pickReviewDir(
  input: { workspaces?: readonly string[]; recentCwds?: readonly string[]; sessions: readonly HandoffSession[] },
  repo: string,
): string | null {
  const want = (
    String(repo ?? "")
      .split("/")
      .pop() ?? ""
  )
    .trim()
    .toLowerCase();
  if (!want) return null;
  const leaf = (p: string): string =>
    (
      String(p ?? "")
        .trim()
        .replace(/[\\/]+$/, "")
        .split(/[\\/]/)
        .pop() ?? ""
    ).toLowerCase();
  const hit = (dir: string | undefined): dir is string => Boolean(dir && leaf(dir) === want);
  for (const dir of input.workspaces ?? []) if (hit(dir)) return dir;
  for (const dir of input.recentCwds ?? []) if (hit(dir)) return dir;
  const byTime = [...input.sessions].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  for (const s of byTime) if (hit(s.cwd)) return s.cwd;
  return null;
}

/**
 * 建好新会话后预填进输入框的文案（只填不发）：`/skill:code-review` + 空行 + 评审抬头 + PR URL。
 * 抬头沿用右栏评审「交给 AI 修」那一套格式与 i18n 键；拿不到的字段按原规则省略或用 ? 占位。
 */
export function reviewPrefillText(req: ReviewRequest): string {
  const repo = req.repo;
  const title = (req.title ?? "").trim() ? ` ${req.title.trim()}` : "";
  const head = (req.branch || req.head || "").trim();
  const base = (req.base ?? "").trim();
  const refs = head || base ? tr("（{p1} → {p2}）", { p1: head || "?", p2: base || "?" }) : "";
  const where = [
    tr("仓库：{p1}", { p1: repo }),
    tr("PR #{p1}{p2}{p3}", { p1: String(req.number), p2: title, p3: refs }),
  ].join(tr("；"));
  return `/skill:code-review\n\n${where}\nhttps://github.com/${repo}/pull/${req.number}`;
}

/** 提示该挂多久：要人照着做的那句留久一点，成功回执短一点。 */
const TOAST_BAD_MS = 6000;
const TOAST_OK_MS = 5000;

/**
 * 接手一次「把这个 PR 交给评审」：找到同仓库会话就关弹框 → 切过去 → 开右栏「代码评审」并填好号；
 * 找不到就按预设打开标准新会话弹层（只预填，不自动发送），不硬塞给当前会话。
 */
export function takeReviewRequest(host: PeerHandoffHost, raw: Partial<ReviewRequest> | null): void {
  const req = cleanReviewRequest(raw);
  if (!req) return;
  const sessions = host.sessions();
  const target = pickReviewSession(sessions, host.currentId(), req.repo);
  if (!target) {
    const cwd = pickReviewDir({ workspaces: host.workspaceDirs(), recentCwds: host.recentCwds(), sessions }, req.repo);
    host.openReviewSession({
      name: defaultReviewSessionName(req.branch || req.head, req.number),
      cwd: cwd ?? "",
      prefill: reviewPrefillText(req),
    });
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
  title?: string;
  base?: string;
  branch?: string;
  peer?: string;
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
    takeReviewRequest(host, {
      repo: d.repo,
      number: Number(d.number ?? 0),
      head: d.head ?? "",
      title: d.title ?? "",
      base: d.base ?? "",
      branch: d.branch ?? "",
    });
  }
}

export function installPeerHandoff(host: PeerHandoffHost): void {
  window.addEventListener("message", (ev) => handlePeerFrame(host, ev));

  const pending = consumeReviewDeepLink();
  if (!pending) return;
  let tries = 0;
  const tick = (): void => {
    // 不再要求「已有会话」：桥连上、首帧 hello（含会话列表）到了就接手 —— 0 条会话也能弹窗。
    if (host.ready()) {
      takeReviewRequest(host, pending);
      return;
    }
    if (tries++ < DEEP_LINK_TRIES) {
      window.setTimeout(tick, DEEP_LINK_POLL_MS);
      return;
    }
    // 这 30 秒没等到桥连上 / 首帧：这条请求已经从地址栏抹掉了，再静默放弃就等于「点了没反应」。
    host.toast(tr("没等到桥连上：检查连接后再回内网通点一次"), true, TOAST_BAD_MS);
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
