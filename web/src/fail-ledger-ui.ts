/**
 * AI 出错记录（D164）的页面一侧：按 toolCallId 收集本会话见过的失败、同类失败叫住一次、
 * 输入框旁那颗「⚡ 总结本轮错误」与它的小卡（记进账本 / 发到会话复盘）、账本与「规矩」随工作区走。
 *
 * 从 app.ts 拆出（docs/PLAN-app-split.md 第 3 阶段）。只搬代码不改逻辑：对 App 的依赖都在 `FailLedgerHost` 里；
 * 账本 / 规矩 / 复盘 / 提醒的回包由 `handleMsg` 认领。
 */
import {
  classify,
  type ComposerChild,
  ctaHost,
  entryKey,
  type FailLedger,
  normalizeSig,
  reviewClasses,
  sameFail,
  type SeenFail,
  toCommit,
} from "./failures.ts";
import { parseRules, type RuleBook } from "./rules.ts";
import { diagnose, exitCodeOf } from "./diagnose.ts";
import { createEl as el } from "./chat.ts";
import { face, icon, type IconName } from "./icons.ts";
import { tr } from "./i18n/index.ts";
import { markSurface } from "./modal.ts";
import { NotesSheet } from "./notesheet.ts";
import { type SessionState, type WorkspaceState } from "./types.ts";
import { type ServerFrameType } from "./frames.ts";

export interface FailLedgerHost {
  send(msg: unknown): void;
  readonly currentId: string | null;
  currentWs: () => string;
  readonly els: Record<string, HTMLElement>;
  flashToast: (text: string, bad: boolean, ms: number, token?: string, onUndo?: () => void) => void;
  readonly notesSheet: NotesSheet | null;
  readonly session: SessionState | null;
  readonly workspaces: WorkspaceState;
}

export class FailLedgerUi {
  private readonly host: FailLedgerHost;

  constructor(host: FailLedgerHost) {
    this.host = host;
  }

  /** D164：AI 出错记录的账本（按工作区），以及这个会话里见过的失败（按 toolCallId 去重）。 */
  failLedger: FailLedger | null = null;

  private failWs = "";

  /** 已经按这个组 id 要过账本：`syncFailWs()` 不必为同一个 id 反复发请求。 */
  failWsAsked = "";

  sessionFails = new Map<string, SeenFail>();

  /** 这个会话里已经叫住过的失败类别（keys）：同会话同一类只叫一次（桥那边还有一层节流）。 */
  failReminded = new Set<string>();

  /** 已发出、还没等到桥回执的 key：回执失败就释放，否则桥丢掉一条会让这一类永久静音。 */
  failRemindPending = new Set<string>();

  /** 右下角那颗「⚡ 总结本轮错误」；每轮结束按 pending 亮灭。 */
  failCta: HTMLButtonElement | null = null;

  /** 已经排了一次「下一拍再算 CTA」：一批失败连着来时只算一次。 */
  private failCtaQueued = false;
  /** 当前收留 ⚡ 按钮的宿主（用来在挪窝 / 隐藏时摘掉 `has-fail-cta`）。 */
  private failCtaHost: HTMLElement | null = null;

  /** 点开 CTA 的那张小卡（两个举动：记进账本 / 发到会话复盘）。 */
  private failMenu: HTMLElement | null = null;

  private failMenuAway: ((ev: Event) => void) | null = null;

  private failMenuEsc: ((ev: KeyboardEvent) => void) | null = null;

  /** 账本边上的「规矩」，与 `failLedger` 一起随 ws 走。 */
  failRules: RuleBook | null = null;

  private failRulesWs = "";

  /** 「发到会话复盘」在途：回包之前不能再点 —— 一下就是一轮 token。 */
  private failReviewPending = false;

  private wsName(ws: string): string {
    const named = this.host.workspaces.groups.find((g) => g.id === ws)?.name?.trim();
    if (named) return named;
    const cwd = String(this.host.session?.cwd ?? "").replace(/[\\/]+$/, "");
    return cwd.split(/[\\/]/).pop() || ws;
  }

  /** 换了会话：上一份「见过的失败」不能带过来，否则按钮会按别人的失败亮着。 */
  resetFailsForSession(): void {
    this.sessionFails.clear();
    this.failReminded.clear();
    this.failRemindPending.clear();
    this.failReviewPending = false;
    this.failLedger = this.failWs && this.failWs === (this.host.session?.ws ?? "") ? this.failLedger : null;
    this.failRules = this.failRulesWs && this.failRulesWs === (this.host.session?.ws ?? "") ? this.failRules : null;
  }

  /** 聊天区报来一次失败。按 toolCallId 去重：同一张卡会被 live 事件、item.replace、重放各建一次。 */
  recordFail(f: { id: string; tool: string; cmd: string; out: string; at?: string; live?: boolean }): void {
    if (!this.host.currentId || !f.id || this.sessionFails.has(f.id)) return;
    const seen: SeenFail = { callId: f.id, tool: f.tool, cmd: f.cmd, out: f.out, at: f.at || new Date().toISOString() };
    this.sessionFails.set(f.id, seen);
    // 只有刚跑完的那次才可能「当场叫住」：刷新页面回放历史时别再对着老失败念一遍。
    if (f.live) this.maybeRemind(seen);
    this.scheduleFailCta();
  }

  /**
   * 一批失败会连着来：整页重放（一次 reset 里几十张卡）和补页（`prepend` 一块）都是同步插入的，
   * 每插一条就 `syncFailCta()` 一次，等于每条都量一遍布局（`placeFailCta` 里 `getComputedStyle` +
   * `getBoundingClientRect`）—— 实测 44 条失败就吃掉 340ms。摆按钮这件事一帧一次足够，
   * 所以推到当前任务的微任务里：一批插完才量一次，而且仍在这一帧绘制之前。
   */
  private scheduleFailCta(): void {
    if (this.failCtaQueued) return;
    this.failCtaQueued = true;
    queueMicrotask(() => {
      this.failCtaQueued = false;
      this.syncFailCta();
    });
  }

  /**
   * 当场叫住（D164 延伸）：同一轮里同类第二次出现 —— 或账本里这一类已经栽过 3 次 —— 时，
   * 让桥往会话里补一条自动提醒。判节流在桥那边（同类每会话一次、整会话最多 3 次），
   * 这里只决定「值不值得叫」：benign（grep 没命中这类半正常）和用户中断不叫，它们不是毛病。
   */
  private maybeRemind(f: SeenFail): void {
    const sid = this.host.currentId;
    if (!sid) return;
    let key = "";
    let sig = "";
    let cause = "";
    try {
      const d = diagnose({ tool: f.tool, cmd: f.cmd, out: f.out });
      if (d.level !== "fail" && d.level !== "warn") return;
      cause = d.cause ?? "";
      const code = classify(f.tool, f.out, exitCodeOf(f.out));
      sig = normalizeSig(f.cmd, f.tool, f.out);
      key = entryKey(f.tool, code, sig);
    } catch {
      return; // 诊断只是锦上添花：判不出来就安静
    }
    if (this.failReminded.has(key) || this.failRemindPending.has(key)) return;
    // 同一类在这个会话里到第几次了（按同样的钥匙重算，不能拿 toolCallId 比）。
    const same = [...this.sessionFails.values()].filter((o) => sameFail(o, key)).length;
    const old = this.failLedger?.entries.find((e) => e.key === key);
    const ripe = Boolean(old && old.count >= 3 && !old.fixedAt && !old.ignoredAt);
    if (same < 2 && !ripe) return;
    this.failRemindPending.add(key);
    this.host.send({
      type: "failures.remind",
      ws: this.host.currentWs() ?? "",
      sid,
      key,
      tool: f.tool,
      sig,
      why: cause,
      n: Math.max(same, old?.count ?? 0),
    });
  }

  /**
   * 账本挂在工作区组上，而组 id 会在页面活着的时候变：桥启动后补一次 git 缓存，worktree / 子目录
   * 的「按 cwd 临时组」就换成真工程根那一组，`currentWs()` 跟着翻一次。
   *
   * 翻完如果不重取，`uncommittedFails()` 里 `failWs !== ws` 永远成立 → 「总结本轮错误」再也不亮
   * （fail-cta-ui 在机器忙时间歇失败就是这个：git 子进程慢到页面先开完）。
   */
  syncFailWs(): void {
    const ws = this.host.currentWs();
    if (!ws || !this.host.currentId || this.failWs === ws || this.failWsAsked === ws) return;
    this.failWsAsked = ws;
    this.host.send({ type: "failures.get", ws });
    this.host.send({ type: "rules.get", ws });
  }

  /** 这个会话还有几次失败没进账本：见过的条数 - 上次入账时的条数（点完按钮、账本回包后归零）。 */
  private uncommittedFails(): number {
    const ws = this.host.currentWs();
    const sid = this.host.currentId ?? "";
    if (!ws || !sid || this.failWs !== ws) return 0;
    const done = this.failLedger?.sessions[sid]?.n ?? 0;
    return Math.max(0, this.sessionFails.size - done);
  }

  /** 只在「任务结束、还有没入账的失败」时亮；跑着的时候不打扰。 */
  syncFailCta(): void {
    const btn = this.failCta;
    if (!btn) return;
    const n = this.uncommittedFails();
    const s = this.host.session;
    const show = Boolean(s) && !s?.running && !s?.starting && n > 0;
    btn.hidden = !show;
    btn.classList.toggle("busy", this.failReviewPending);
    this.placeFailCta();
    if (!show) {
      this.closeFailMenu();
      return;
    }
    if (this.failReviewPending) {
      const glyph = el("span", "fail-cta-glyph");
      glyph.append(icon("bolt", { size: 14 }));
      btn.replaceChildren(glyph, el("span", "fail-cta-text", tr("复盘进行中…")), el("span", "fail-cta-n", String(n)));
      btn.title = tr("正在把这一轮失败发给 pi 复盘");
      return;
    }
    const reviewed = this.failReviewed();
    const ctaGlyph = el("span", "fail-cta-glyph");
    ctaGlyph.append(icon("bolt", { size: 14 }));
    btn.replaceChildren(
      ctaGlyph,
      el("span", "fail-cta-text", tr("总结本轮错误")),
      el("span", "fail-cta-n", String(n)),
      el("span", "fail-cta-caret", "▾"),
    );
    btn.classList.toggle("done", reviewed >= n);
    btn.title = tr("把这次会话里的 {p1} 次失败归并进「AI 出错记录」：同类只加次数", { p1: n });
    if (this.failMenu) this.paintFailMenu();
  }

  /** 这个会话已经复盘过几条（桥落盘的数，刷新 / 换设备都还在）。 */
  private failReviewed(): number {
    const sid = this.host.currentId ?? "";
    if (!sid || this.failRulesWs !== (this.host.currentWs() ?? "")) return 0;
    return this.failRules?.reviewed?.[sid]?.n ?? 0;
  }

  /**
   * 把 ⚡ 按钮挂到该挂的地方：输入框上方只要有条（接管条、信任条、后台条、排队条…），它就走条里，
   * 和那条自己的按钮并排；没有东西时照旧浮在输入框右上角。浮着的时候它正好压住那条右端的按钮
   * （用户报的就是「接管会话」被压住一半），所以不能靠 z-index 抢，得换位置。
   */
  placeFailCta(): void {
    const btn = this.failCta;
    const host = this.host.els.composerHost;
    const row = host.querySelector(".row") as HTMLElement | null;
    if (!btn || !row) return;
    if (btn.hidden) {
      // 没东西可总结：别在条里占着位子（接管条会为它留着换行的空当）。
      btn.classList.remove("inline", "stacked");
      this.setFailCtaHost(null);
      return;
    }
    const kids = ([...host.children] as HTMLElement[]).slice(0, [...host.children].indexOf(row));
    const where = ctaHost(
      kids.map((n) => {
        const style = getComputedStyle(n);
        const child: ComposerChild = { cls: n.className, layout: "flow" };
        if (style.position === "absolute" || style.position === "fixed") child.layout = "absolute";
        else if (!n.getBoundingClientRect().height) child.layout = "hidden";
        return child;
      }),
    );
    const target = where.kind === "float" ? row : kids[where.index];
    // 条尾那颗按钮（接管会话 / 决定是否信任 / 停止后台）是那条的主动作，让它留在最右边：
    // ⚡ 按钮插到它前面，而不是把主动作挤到里面去。卡片、队列行这类尾巴不是按钮的宿主照旧接在末尾。
    const tail = target.lastElementChild;
    const before = tail && tail !== btn && tail.tagName === "BUTTON" ? tail : null;
    if (btn.parentElement !== target) {
      if (before) target.insertBefore(btn, before);
      else target.append(btn);
    }
    // inline = 不再浮着；stacked = 卡片里自成一脚。两个类都由容器决定，见 failures.ts 的 CTA_HOSTS。
    // 条自己的版式（接管条要换行）看宿主上的 `has-fail-cta`（这里夹带维护，不用 CSS `:has()`）。
    btn.classList.toggle("inline", where.kind !== "float");
    btn.classList.toggle("stacked", where.kind === "card");
    this.setFailCtaHost(target);
  }

  private setFailCtaHost(next: HTMLElement | null): void {
    if (this.failCtaHost === next) return;
    this.failCtaHost?.classList.remove("has-fail-cta");
    next?.classList.add("has-fail-cta");
    this.failCtaHost = next;
  }

  failButton(): HTMLButtonElement {
    const btn = el("button", "fail-cta") as HTMLButtonElement;
    btn.type = "button";
    btn.hidden = true;
    btn.setAttribute("aria-haspopup", "menu");
    btn.onclick = (ev) => {
      ev.stopPropagation();
      if (this.failMenu) this.closeFailMenu();
      else this.openFailMenu();
    };
    return btn;
  }

  /** 单击弹小卡：两个举动各自写清代价（记进账本花 0、复盘烧一轮 token）。 */
  private openFailMenu(): void {
    const btn = this.failCta;
    // 小卡挂在 `.row` 里（宽度对齐 composer 的右边），纵向位置则按它真正的定位包含块实测 ——
    // ⚡ 按钮并进条里以后还照旧用 `calc(100% + 46px)` 就会偏，见下。
    const row = this.host.els.composerHost.querySelector(".row");
    if (!btn || !row) return;
    this.closeFailMenu();
    const box = markSurface(el("div", "fail-menu"), "menu");
    box.setAttribute("role", "menu");
    row.append(box);
    // ⚡ 按钮在哪，菜单就在它头顶 8px 之外：固定的 `calc(100% + 46px)` 只在它浮着时对。
    // 量的是 `offsetParent`（真正的定位包含块）的底，不是 `.row` 的底：菜单挂在 `.row` 里也可能被
    // 更近的定位祖先接住（`absolute` 只看最近的 `position != static` 的祖先），按 `.row` 算会偏出一条内边。
    const block = (box.offsetParent as HTMLElement | null) ?? row;
    const b = btn.getBoundingClientRect();
    box.style.bottom = `${Math.round(block.getBoundingClientRect().bottom - b.top + 8)}px`;
    // 上方就这么多空地：菜单再长也别顶出视口，超出的自己滚。
    box.style.maxHeight = `${Math.max(120, Math.round(b.top - 8))}px`;
    this.failMenu = box;
    this.paintFailMenu();
    const away = (ev: Event) => {
      if (box.contains(ev.target as Node) || btn.contains(ev.target as Node)) return;
      this.closeFailMenu();
    };
    const esc = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      this.closeFailMenu();
    };
    this.failMenuAway = away;
    this.failMenuEsc = esc;
    // 用 pointerdown 而不是 click：点在菜单外的地方时，菜单先收起，那一下才落地。
    window.setTimeout(() => {
      if (this.failMenu !== box) return;
      document.addEventListener("pointerdown", away, true);
      document.addEventListener("keydown", esc, true);
    }, 0);
  }

  private closeFailMenu(): void {
    this.failMenu?.remove();
    this.failMenu = null;
    if (this.failMenuAway) document.removeEventListener("pointerdown", this.failMenuAway, true);
    if (this.failMenuEsc) document.removeEventListener("keydown", this.failMenuEsc, true);
    this.failMenuAway = null;
    this.failMenuEsc = null;
  }

  private paintFailMenu(): void {
    const box = this.failMenu;
    if (!box) return;
    const n = this.uncommittedFails();
    const classes = reviewClasses(this.sessionFails.values()).length;
    const reviewed = this.failReviewed();
    const head = el("div", "fail-menu-head");
    head.append(el("span", "", tr("本轮 {p1} 次失败 · 归成 {p2} 类", { p1: n, p2: classes })));
    if (reviewed > 0)
      head.append(el("span", `fail-menu-state${reviewed >= n ? " done" : ""}`, tr("已复盘 {p1}", { p1: reviewed })));

    const item = (f: IconName | string, title: string, desc: string, act: () => void): HTMLButtonElement => {
      const b = el("button", "fail-menu-item") as HTMLButtonElement;
      b.type = "button";
      b.setAttribute("role", "menuitem");
      const t = el("div", "fail-menu-t");
      const faceBox = el("span", "fail-menu-glyph");
      faceBox.append(face(f));
      t.append(faceBox, el("span", "", title));
      b.append(t, el("div", "fail-menu-d", desc));
      b.onclick = (ev) => {
        ev.stopPropagation();
        act();
      };
      return b;
    };

    const commit = item("box", tr("记进账本"), tr("同类只加次数，不花 token"), () => this.commitFails());
    const review = item(
      "bolt",
      this.failReviewPending ? tr("正在复盘…") : tr("发到会话复盘"),
      reviewed >= n && !this.failReviewPending
        ? tr("这 {p1} 次已经复盘过；再发会再烧一轮 token", { p1: reviewed })
        : tr("开一轮：{p1} 类账本视角 + 一句规矩", { p1: classes }),
      () => this.reviewFails(),
    );
    if (this.failReviewPending) review.disabled = true;
    box.replaceChildren(head, commit, review);
  }

  /**
   * 「发到会话复盘」：把这个会话的失败归并成类交给桥，由桥把**账本视角**写成一段话发进来。
   * 原文不用带:那几步就在同一个会话里，带一遍只是烧 token。
   */
  private reviewFails(): void {
    const ws = this.host.currentWs();
    const sid = this.host.currentId;
    if (!ws || !sid || this.failReviewPending) return;
    const classes = reviewClasses(this.sessionFails.values());
    const n = this.sessionFails.size;
    if (!classes.length || !n) {
      this.host.flashToast(tr("这一轮没有可复盘的失败"), true, 2600);
      return;
    }
    this.failReviewPending = true;
    this.closeFailMenu();
    this.syncFailCta();
    this.host.send({ type: "failures.review", ws, sid, n, classes: classes.slice(0, 20) });
  }

  /** 桥回不回得来都要告诉人一句：这一下动的是模型，不是账本。 */
  private reviewWhy(reason: string): string {
    if (reason === "offline") return tr("这个会话没在跑，先随便说一句话把它叫起来");
    if (reason === "empty") return tr("这一轮没有可复盘的失败");
    return reason || tr("桥那边没给理由");
  }

  /**
   * 复盘回写的规矩：把 `[pi-web:rule]` 行交给桥（同键覆盖）。
   * 已经存过的同键同文就跳过 —— 重放历史、刷新页面都会再撞`onAnswer` 一次，不能每次都写文件。
   */
  takeRules(text: string): void {
    const ws = this.host.currentWs();
    if (!ws) return;
    for (const r of parseRules(text)) {
      if (this.failRules?.rules.some((o) => o.key === r.key && o.rule === r.rule)) continue;
      this.host.send({ type: "rules.set", ws, key: r.key, rule: r.rule });
    }
  }

  private setFailRules(book: RuleBook | null): void {
    this.failRules = book;
    this.failRulesWs = book?.ws ?? "";
    this.host.notesSheet?.setRules(book);
    this.syncFailCta();
  }

  /** 点一下：每一条失败跑一遍 diagnose（拿「为什么没成」和修法），整批交给桥去归并。 */
  private commitFails(): void {
    const ws = this.host.currentWs();
    const sid = this.host.currentId;
    if (!ws || !sid || !this.sessionFails.size) return;
    // 只送还没入账的那一段：账本按 key 累加，重发旧条目会把次数翻倍（审查发现）。
    const done = this.failLedger?.sessions?.[sid]?.n ?? 0;
    const fresh = [...this.sessionFails.values()].slice(Math.min(done, this.sessionFails.size));
    const items = [];
    for (const f of fresh) {
      let why = "";
      let fix = "";
      try {
        const d = diagnose({ tool: f.tool, cmd: f.cmd, out: f.out });
        if (d.level === "fail" || d.level === "warn") why = d.cause ?? "";
        fix = d.improve || d.needsYou || "";
      } catch {
        /* 诊断只是锦上添花：判不出来也要入账 */
      }
      items.push(toCommit(f, why, fix));
    }
    if (!items.length) return;
    if (this.failCta) this.failCta.hidden = true;
    this.host.send({
      type: "failures.commit",
      ws,
      label: this.wsName(ws),
      sid,
      sname: this.host.session?.name ?? "",
      at: new Date().toISOString(),
      entries: items,
    });
  }

  private setFailLedger(ledger: FailLedger): void {
    this.failLedger = ledger;
    this.failWs = ledger.ws;
    this.host.notesSheet?.setFailures(ledger);
    this.syncFailCta();
  }

  // `msg` 是桥的原始帧，和 App.onMessage 一样没有逐帧类型（帧词表只有 `ServerFrameType` 名字表）。
  private failSaved(msg: any): void {
    if (msg.error) {
      this.host.flashToast(tr("没记进账本：{p1}", { p1: String(msg.error) }), true, 6000);
      return;
    }
    if (msg.ledger) this.setFailLedger(msg.ledger as FailLedger);
    if (msg.undone) {
      this.host.flashToast(tr("已撤销这次入账"), false, 2600);
      return;
    }
    // 标已修复 / 忽略 / 删除的回包也走这条路：账本刷新就够了，别弹「没有新的失败」。
    if (!msg.token) return;
    const n = Number(msg.added ?? 0);
    if (!n) {
      this.host.flashToast(tr("这次没有新的失败"), false, 2600);
      return;
    }
    this.host.flashToast(tr("已记进账本 · {p1} 次 · 可撤销", { p1: n }), false, 10000, String(msg.token ?? ""));
  }

  /** 账本 / 规矩 / 复盘 / 提醒的回包（从 App.onMessage 搬来，docs/PLAN-app-split.md 第 3 阶段）；认领了返回 true，否则交回 App。
   *  `msg: any` 与 App.onMessage / scratch.handle 同一约定：帧只有类型名表，字段没有逐帧类型；case 标签仍由 `ServerFrameType` 检查。 */
  handleMsg(msg: any): boolean {
    switch (msg.type as ServerFrameType) {
      case "failures":
        // 别的标签页在别的工作区入账时，广播会带着那本账过来；不能顶掉当前这本。
        if (msg.ledger && (!this.host.currentWs() || (msg.ledger as FailLedger).ws === this.host.currentWs()))
          this.setFailLedger(msg.ledger as FailLedger);
        break;
      case "failures.saved":
        if (msg.ws && this.host.currentWs() && msg.ws !== this.host.currentWs()) break;
        this.failSaved(msg);
        break;
      case "rules":
        if (msg.book && (!this.host.currentWs() || (msg.book as RuleBook).ws === this.host.currentWs()))
          this.setFailRules(msg.book as RuleBook);
        break;
      case "rules.saved":
        if (msg.error) this.host.flashToast(tr("规矩没存下：{p1}", { p1: String(msg.error) }), true, 6000);
        else if (msg.book) this.setFailRules(msg.book as RuleBook);
        break;
      case "failures.reviewed": {
        if (msg.sessionId && msg.sessionId !== this.host.currentId) break;
        this.failReviewPending = false;
        this.syncFailCta();
        if (!msg.ok) {
          this.host.flashToast(tr("没发出去：{p1}", { p1: this.reviewWhy(String(msg.reason ?? "")) }), true, 6000);
          break;
        }
        const ws = this.host.currentWs();
        const sid = this.host.currentId ?? "";
        const n = Number(msg.n ?? 0);
        // 发出去了才记「这个会话已复盘 N 条」：发失败要留着让人重试，不能先占位。
        if (ws && sid && n > 0) this.host.send({ type: "rules.reviewed", ws, sid, n });
        this.host.flashToast(tr("已发到会话 · 复盘 {p1} 类失败", { p1: Number(msg.classes ?? 0) }), false, 4000);
        break;
      }
      case "failures.reminded":
        // 桥的回执：成不成都要收回「在途」标记；成了才记成「这一类已提醒过」。
        this.failRemindPending.delete(String(msg.key ?? ""));
        if (msg.ok && msg.sessionId === this.host.currentId) this.failReminded.add(String(msg.key ?? ""));
        break;
      default:
        return false;
    }
    return true;
  }
}
