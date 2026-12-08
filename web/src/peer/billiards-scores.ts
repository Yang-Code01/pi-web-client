import { tr } from "../i18n/index.ts";
import { billiardsResultReason } from "./billiards-reasons.ts";
import type { BilliardsScoreBook, BilliardsScoreRecord } from "./billiards-types.ts";
import { h } from "./dom.ts";

/** 页面只画最近 10 场（SPEC §2.6）；服务端留 20 条。 */
const RECENT_SHOWN = 10;
/** 两次拉取之间的最短间隔：大厅每次重画都会问一次，不节流就成了轮询战绩。 */
const REFRESH_MS = 2000;

function isRecord(raw: unknown): raw is BilliardsScoreRecord {
  if (!raw || typeof raw !== "object") return false;
  const rec = raw as Partial<BilliardsScoreRecord>;
  return (
    typeof rec.at === "number" &&
    (rec.seat === 0 || rec.seat === 1) &&
    (rec.winner === 0 || rec.winner === 1) &&
    Array.isArray(rec.seatNames) &&
    Array.isArray(rec.score) &&
    typeof rec.reason === "string"
  );
}

function bookOf(raw: unknown): BilliardsScoreBook | null {
  if (!raw || typeof raw !== "object") return null;
  const book = raw as Partial<BilliardsScoreBook>;
  if (typeof book.wins !== "number" || typeof book.losses !== "number" || !Array.isArray(book.recent)) return null;
  return {
    nodeId: typeof book.nodeId === "string" ? book.nodeId : "",
    wins: book.wins,
    losses: book.losses,
    recent: book.recent.filter(isRecord).slice(0, RECENT_SHOWN),
    updatedAt: typeof book.updatedAt === "number" ? book.updatedAt : 0,
  };
}

/**
 * 大厅里的「战绩」（#946，D548）：胜 / 负 / 局数 / 胜率 + 最近 10 场。
 *
 * 单独成文件是为了让 `billiards-panel.ts` 停在 800 行的棘轮线以内（D498）。
 * 拉取失败不动已经画好的内容（stale-while-revalidate，D316）：战绩不该因为一次网络抖动变空。
 */
export class BilliardsScores {
  readonly el: HTMLElement;
  private readonly total = h("div", "bl-scores-total");
  private readonly rate = h("div", "bl-scores-rate");
  private readonly list = h("div", "bl-scores-list");
  private loading = false;
  private loadedAt = 0;

  constructor() {
    this.el = h("section", "bl-scores");
    const head = h("div", "bl-scores-h");
    head.append(h("strong", "bl-scores-title", tr("战绩")), this.rate);
    this.el.append(head, this.total, this.list);
    this.paint(null);
  }

  /** 大厅每次显示出来时问一次（两秒内不重复）。 */
  refresh(): void {
    const now = Date.now();
    if (this.loading || now - this.loadedAt < REFRESH_MS) return;
    this.loadedAt = now;
    void this.load();
  }

  private async load(): Promise<void> {
    this.loading = true;
    try {
      const res = await fetch("/api/peer/billiards/scores");
      const data: unknown = await res.json().catch(() => null);
      const book = res.ok ? bookOf(data) : null;
      if (book) this.paint(book);
    } catch {
      /* 桥不在 / 网络抖动：已经画出来的战绩留着不动 */
    } finally {
      this.loading = false;
    }
  }

  private paint(book: BilliardsScoreBook | null): void {
    if (!book) {
      this.total.textContent = tr("还没有战绩，打完一整场就记在这里");
      return;
    }
    const games = book.wins + book.losses;
    const rate = games ? Math.round((book.wins / games) * 100) : 0;
    this.rate.textContent = games ? tr("胜率 {p1}%", { p1: String(rate) }) : "";
    this.total.textContent = games
      ? tr("胜 {p1} · 负 {p2} · 局数 {p3}", {
          p1: String(book.wins),
          p2: String(book.losses),
          p3: String(games),
        })
      : tr("还没有战绩，打完一整场就记在这里");
    if (!book.recent.length) {
      this.list.replaceChildren();
      return;
    }
    this.list.replaceChildren(h("div", "bl-scores-sub", tr("最近 10 场")), ...book.recent.map((rec) => this.row(rec)));
  }

  private row(rec: BilliardsScoreRecord): HTMLElement {
    const win = rec.winner === rec.seat;
    const other = rec.seatNames[rec.seat === 0 ? 1 : 0] || tr("对方");
    const [my, their] = rec.seat === 0 ? rec.score : [rec.score[1], rec.score[0]];
    const row = h("div", `bl-scores-row ${win ? "win" : "lose"}`);
    row.append(
      h("span", "bl-scores-chip", win ? tr("胜") : tr("负")),
      h("span", "bl-scores-who", other),
      h("span", "bl-scores-score", rec.reason === "left" || rec.reason === "abandon" ? "—" : `${my} : ${their}`),
      h("span", "bl-scores-why", billiardsResultReason(rec.reason, rec.seat)),
      h("span", "bl-scores-at", new Date(rec.at).toLocaleString()),
    );
    return row;
  }
}
