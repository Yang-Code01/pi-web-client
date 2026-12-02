/**
 * 子代理（D170）：输入框上方那条「子代理运行中」提示条，和点开后的详情弹层
 * （左栏运行列表 + 右栏概览 / 过程日志 / 最终输出，1.5 秒一刷）。
 *
 * 从 app.ts 拆出（docs/PLAN-app-split.md 第 3 阶段）。只搬代码不改逻辑：对 App 的依赖都在 `BgRunsHost` 里。
 */
import { type BgRunView, type SessionState } from "./types.ts";
import { tr } from "./i18n/index.ts";
import { bgBusy } from "./continue-state.ts";
import { createEl as el } from "./chat.ts";
import { attachWindowGeom } from "./dialoggeom.ts";
import { icon } from "./icons.ts";
import { FailLedgerUi } from "./fail-ledger-ui.ts";
import { type SurfaceKind, type SurfaceOpts } from "./modal.ts";
import { type SheetKind } from "./sheet-host.ts";

/** D170 详情的线上形状。见 `web/src/types.ts`（与左栏那份 `SessionState` 摆在一起）。 */
export type BgRunDto = BgRunView;

/** 详情里的一屏：左栏那一行 + 右边那一页，外加各自会变的字。 */
export interface BgRunNode {
  /** 左栏那一行（`role=tab`）。 */
  item: HTMLButtonElement;
  itemAgent: HTMLElement;
  itemTask: HTMLElement;
  itemTime: HTMLElement;
  itemDot: HTMLElement;
  /** 右边那一页（`role=tabpanel`），没被选中时整页 hidden。 */
  root: HTMLElement;
  /** 状态词（运行中 / 已完成 / 失败），颜色由 `data-state` 决定。 */
  state: HTMLElement;
  /** 「已跑 / 用了」那口钟：等宽数字，跑着的时候 1.5 秒一刷。 */
  time: HTMLElement;
  /** 页头那颗状态灯。 */
  dot: HTMLElement;
  /** 页头那个名字（`agent`）。桥的 30 秒滴答会回填，不是建好就定死。 */
  agent: HTMLElement;
  /** 任务原文：同样会回填（脚本式 workflow 的孩子清单要等 `status.json` 落盘）。 */
  task: HTMLElement;
  taskWrap: HTMLElement;
  /** 长任务折起来时那颗「展开」；内容不到四行就 hidden。 */
  taskToggle: HTMLButtonElement;
  /** 失败原因（`r.error`）与它外面那只红框。没有就 hidden。 */
  err: HTMLElement;
  errBox: HTMLElement;
  /** 「过程」整段（小标题 + 日志）：失败且压根没启动 runner 的页上要整段藏。 */
  logSec: HTMLElement;
  log: HTMLElement;
  /** 「最终输出」整段：没有 Return 块就整段藏。 */
  outSec: HTMLElement;
  out: HTMLElement;
  /** 这个 run 有没有过程记录（桥还没接上的才 false；页上直说，不装成「还没有」。） */
  hasLog: boolean;
  /**
   * 上一次可见时日志是不是贴着底。隐藏页的 `scrollHeight` 恒为 0，量不出「离底多远」，
   * 所以藏着的这段时间不动 `scrollTop`，等页显出来按这个状态把日志补到底。
   */
  stick: boolean;
  /** 「最终输出」自己的贴底线：用户在日志里跟到底、却在输出里往上翻，两块别互相拽。 */
  stickOut: boolean;
}

export function bgElapsedText(since: number, until = Date.now()): string {
  const secs = Math.max(0, Math.round((until - since) / 1000));
  const m = Math.floor(secs / 60);
  const s = String(secs % 60).padStart(2, "0");
  // 跑过一小时的子代理很少，但真跑到了也不能显示成 90:04。
  const clock = m < 60 ? `${m}:${s}` : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}:${s}`;
  return tr("已跑 {p1}", { p1: clock });
}

/**
 * 子代理提示条上那颗状态词：有在跑的就说在跑，其次说失败，都没有才是「全部结束」。
 *
 * 顺序即优先级（在跑的 + 有失败的 → 说在跑）。写成函数而不是「标签 + dataset 两条并行三元」：
 * 加一种状态时不用动那两串并列的 `?:`。
 */
export function bgChipState(running: number, failed: number): { label: string; state: "running" | "failed" | "done" } {
  if (running) return { label: tr("{p1} 个运行中", { p1: running }), state: "running" };
  if (failed) return { label: tr("{p1} 个失败", { p1: failed }), state: "failed" };
  return { label: tr("全部结束"), state: "done" };
}

/** 跑完之后的同一个钟：报「一共跑了多久」，而不是「结束至今」（D170 评审）。 */
export function bgTookText(ms: number): string {
  const secs = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(secs / 60);
  const s = String(secs % 60).padStart(2, "0");
  const clock = m < 60 ? `${m}:${s}` : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}:${s}`;
  return tr("用了 {p1}", { p1: clock });
}

export interface BgRunsHost {
  send(msg: unknown): void;
  closeSheet: () => void;
  readonly currentId: string | null;
  readonly els: Record<string, HTMLElement>;
  readonly fails: FailLedgerUi;
  overlay: (node: HTMLElement, kind?: SurfaceKind, opts?: SurfaceOpts) => void;
  readonly session: SessionState | null;
  setSheet: (back: HTMLElement) => void;
  sheetKind: SheetKind | null;
}

export class BgRuns {
  private readonly host: BgRunsHost;

  constructor(host: BgRunsHost) {
    this.host = host;
  }

  /** D170: 输入框上方那条「子代理运行中」。`syncBgBar()` 造它，重画后要重新挂。 */
  bgBar: HTMLElement | null = null;

  /** D170 详情弹层：正在看的那一屏，和它 1.5 秒一次的轮询。关掉就 null。 */
  private bgSheet: {
    sessionId: string;
    body: HTMLElement;
    /** 左栏 + 右栏那整个两栏壳（没 run 的时候整块 hidden，让位给空态）。 */
    wrap: HTMLElement;
    /** 左栏那行「运行 · N」与它下面的 tablist。 */
    navHead: HTMLElement;
    /** `role=tablist` 本体：按 ARIA，它的子元素只能是 tab，所以「运行 · N」那行在它外面。 */
    navList: HTMLElement;
    /** 右栏：每个 run 一页，只有选中的那页不 hidden。 */
    panes: HTMLElement;
    /** 抬头那颗汇总胶囊（运行中 / 失败 / 全部结束）与它上面那行「共 N 个运行」。 */
    chip: HTMLElement;
    meta: HTMLElement;
    /** 现在选中的 runId（左栏高亮 + 右栏显示哪一页）。 */
    sel: string | null;
    runs: Map<string, BgRunNode>;
  } | null = null;

  private bgTimer: number | null = null;

  /** 左栏是竖列还是横条（窄窗）：跟 CSS 的容器查询对齐，键位与 aria-orientation 按它切。 */
  private bgAxisWatch: ResizeObserver | null = null;

  /** 详情弹层正开着、看的就是这个会话。 */
  showing(sessionId: unknown): boolean {
    return this.bgSheet !== null && sessionId === this.bgSheet.sessionId;
  }

  /** 面板被关掉（App.closeSheet 里调）：D170 详情弹层关掉就停轮询，别让一个看不见的弹层一直读盘。 */
  closed(): void {
    if (this.bgTimer !== null) window.clearInterval(this.bgTimer);
    this.bgTimer = null;
    this.bgAxisWatch?.disconnect();
    this.bgAxisWatch = null;
    this.bgSheet = null;
  }

  /**
   * D170: 输入框上方那条「子代理运行中」。会话自己 settle 之后，pi 再也不会发 `running: true`，
   * 这条提示就是页面上唯一能看出「它还在后台干活」的地方（左栏同时有一枚「后台」徽标）。
   *
   * 不读 runner 的痕迹文件：桥只把「开始」与「结束」两件事折成 `state.bg` 推过来，秒数在这里滴答（
   * `startClock()`），所以不用轮询也不用整块重画。
   */
  syncBar(): void {
    const bg = this.host.session?.bg;
    const live = bgBusy(this.host.session) ? bg : null;
    // 跑完的那一档还要留几分钟：不然「最终输出」只有在弹层恰好开着时才看得到（D170 评审）。
    const done = !live && bg && (bg.recent ?? 0) > 0 ? bg : null;
    if (!live && !done) {
      this.bgBar?.remove();
      this.bgBar = null;
      this.host.fails.placeFailCta();
      return;
    }
    if (!this.bgBar || !this.bgBar.isConnected) {
      const bar = el("div", "bg-bar");
      // 时间贴着文字走，不推到最右边：那颗「总结本轮错误」在有条的时候会并到这条的最右端，
      // 再把计时也推过去，一行里就要挤三样东西。
      bar.append(el("span", "bg-dot"), el("span", "bg-text"), el("span", "bg-sep", "·"), el("span", "bg-elapsed"));
      // D170：整条都能点开详情。用 role=button 而不是 <button>：里面已经有文字与计时，语义上是一个入口。
      bar.setAttribute("role", "button");
      bar.tabIndex = 0;
      bar.onclick = () => this.open();
      bar.onkeydown = (ev) => {
        if (ev.key !== "Enter" && ev.key !== " ") return;
        ev.preventDefault();
        this.open();
      };
      const row = this.host.els.composerHost.querySelector(".row");
      this.host.els.composerHost.insertBefore(bar, row);
      this.bgBar = bar;
    }
    const bar = this.bgBar;
    bar.classList.toggle("idle", !live);
    bar.title = live
      ? tr("点开看它在干什么；pi 会在它回来时自己接着做，这时点「继续」等于插队多推一轮。")
      : tr("点开看它的过程与结果；pi 已经接着做完了。");
    const text = bar.querySelector(".bg-text") as HTMLElement | null;
    const since = bar.querySelector(".bg-elapsed") as HTMLElement | null;
    if (live && text && since) {
      text.textContent =
        live.n > 1
          ? tr("{p1} 个子代理运行中", { p1: live.n })
          : live.agent
            ? tr("子代理运行中 · {p1}", { p1: live.agent })
            : tr("子代理运行中");
      since.dataset.bgSince = String(live.since ?? Date.now());
      since.textContent = bgElapsedText(live.since ?? Date.now());
    } else if (done && text && since) {
      text.textContent = done.agent ? tr("子代理已结束 · {p1}", { p1: done.agent }) : tr("子代理已结束");
      // 不再滴答：秒数从「开始」到「结束」，由 `bgTookText` 一次性写死。
      delete since.dataset.bgSince;
      since.textContent = bgTookText(done.lastMs ?? 0);
    }
    // 条刚出现 / 刚走，pill 的落点跟着变。
    this.host.fails.placeFailCta();
  }

  /**
   * D170 详情：这条提示条背后到底在跑什么。概览（agent / 任务 / 状态 / 用时）+ 过程（runner 自己
   * 写的活动记录尾巴，1.5 秒一刷）+ 跑完之后的最终输出。桥只读 `%TEMP%\acp-delegate\` 里的痕迹，
   * 读不到（还没写、已被删、公网只读）就少一段，不当错误报。
   */
  open(sessionId?: string): void {
    const sid = sessionId ?? this.host.currentId;
    if (!sid) return;
    this.host.closeSheet();
    this.host.sheetKind = "bg";
    const back = el("div", "sheet-back");
    const sheet = el("div", "sheet bg-sheet");
    const head = el("header", "sheet-head bg-head");
    const headMain = el("div", "bg-head-main");
    const titleRow = el("div", "bg-head-title");
    titleRow.append(el("h2", "sheet-title bg-title", tr("子代理")));
    const chip = el("span", "bg-head-chip");
    chip.hidden = true;
    titleRow.append(chip);
    const meta = el("div", "bg-head-meta");
    meta.hidden = true;
    headMain.append(titleRow, meta);
    const close = el("button", "btn ghost bg-head-close", tr("关闭"));
    close.onclick = () => this.host.closeSheet();
    head.append(headMain, close);
    const body = el("div", "bg-sheet-body");
    const wrap = el("div", "bg-body");
    const nav = el("nav", "bg-nav");
    const navHead = el("div", "bg-nav-head");
    navHead.hidden = true;
    const navList = el("div", "bg-nav-list");
    navList.setAttribute("role", "tablist");
    navList.setAttribute("aria-label", tr("运行列表"));
    // 键位跟书写方向走（竖列 ↑↓、横条 ←→）：方向由 CSS 的容器查询决定，JS 只跟着量出来的结果记一笔。
    navList.dataset.axis = "y";
    navList.setAttribute("aria-orientation", "vertical");
    const axisWatch = new ResizeObserver(() => {
      // 窄窗那条规则把它从 grid 换成 flex（横向条）；竖列时是 grid。
      const x = getComputedStyle(navList).display === "flex";
      if ((navList.dataset.axis === "x") === x) return;
      navList.dataset.axis = x ? "x" : "y";
      navList.setAttribute("aria-orientation", x ? "horizontal" : "vertical");
    });
    axisWatch.observe(navList);
    // 弹层关掉就别再量了（bgSheet 置空那一刻由 closeSheet 收尾）。
    this.bgAxisWatch?.disconnect();
    this.bgAxisWatch = axisWatch;
    nav.append(navHead, navList);
    // ↑↓ 换页、Home/End 跳首尾（tablist 的惯用键位）；点也行。
    navList.onkeydown = (e: KeyboardEvent) => {
      const ids = [...(this.bgSheet?.runs.keys() ?? [])];
      if (!ids.length) return;
      let next: string | undefined;
      if (e.key === "Home") next = ids[0];
      else if (e.key === "End") next = ids[ids.length - 1];
      else if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "ArrowLeft" || e.key === "ArrowRight") {
        // 宽窗左栏是竖列（只用 ↑↓），窄窗折成横向条（只用 ←→：ARIA 对横向 tablist 的推荐键位，
        // 也是横条里的直觉）。按列表自己的书写方向认键 —— `aria-orientation` 写的是同一件事。
        const sideways = navList.dataset.axis === "x";
        const nextKey = sideways ? "ArrowRight" : "ArrowDown";
        const prevKey = sideways ? "ArrowLeft" : "ArrowUp";
        if (e.key !== nextKey && e.key !== prevKey) return;
        const at = ids.indexOf(this.bgSheet?.sel ?? "");
        // 当前选中的不在列表里（刚失效）时方向键不猜位置，交给 Home/End。
        if (at >= 0) next = ids[at + (e.key === nextKey ? 1 : -1)];
      } else return;
      if (!next) return;
      e.preventDefault();
      this.selectBgRun(next, true);
    };
    const panes = el("div", "bg-panes");
    wrap.append(nav, panes);
    wrap.hidden = true;
    body.append(wrap);
    sheet.append(head, body);
    back.append(sheet);
    attachWindowGeom("bg", {
      back,
      panel: sheet,
    });
    this.host.overlay(back, "window", { enter: "drawer" });
    this.host.setSheet(back);
    this.bgSheet = { sessionId: sid, body, wrap, navHead, navList, panes, chip, meta, sel: null, runs: new Map() };
    const tick = () => {
      if (!this.bgSheet || this.bgSheet.sessionId !== sid) return;
      this.host.send({ type: "bg.list", sessionId: sid });
    };
    tick();
    this.bgTimer = window.setInterval(tick, 1500);
  }

  /**
   * `bg.list` 回来：按 runId 建/收左栏那一行与右栏那一页，再各自要一次日志尾（内容没变就不动 DOM）。
   *
   * 一屏只看一条（左栏列表 + 右栏详情）：内容再长也只滚右半边，左栏那几行始终在原地。同一条 run 的
   * 几块字还是活的 —— 桥在后面的 `bg.list` 里才把 agent / task 补上（脚本式 workflow 的原文要等
   * `status.json` 落盘），只写建的那一次，回填永远看不到。
   */
  paint(runs: BgRunDto[], error = ""): void {
    const sheet = this.bgSheet;
    if (!sheet) return;
    const keep = new Set(runs.map((r) => r.id));
    for (const [id, node] of sheet.runs) {
      if (keep.has(id)) continue;
      node.item.remove();
      node.root.remove();
      sheet.runs.delete(id);
    }
    // 空态框每轮重建：先清掉上一轮的，不然 1.5s 一次的轮询会把它一层层堆起来。
    sheet.body.querySelector(".bg-empty")?.remove();
    const running = runs.filter((r) => r.state === "running").length;
    const failed = runs.filter((r) => r.state === "failed").length;
    sheet.chip.hidden = !runs.length;
    sheet.meta.hidden = !runs.length;
    sheet.wrap.hidden = !runs.length;
    sheet.navHead.hidden = !runs.length;
    if (runs.length) {
      const chip = bgChipState(running, failed);
      if (sheet.chip.textContent !== chip.label) sheet.chip.textContent = chip.label;
      sheet.chip.dataset.state = chip.state;
      const meta = tr("共 {p1} 个运行", { p1: runs.length });
      if (sheet.meta.textContent !== meta) sheet.meta.textContent = meta;
      const navLabel = tr("运行 · {p1}", { p1: runs.length });
      if (sheet.navHead.textContent !== navLabel) sheet.navHead.textContent = navLabel;
    }
    if (!runs.length) {
      sheet.sel = null;
      // `error` 只会在公网那只手上出现（桥不把任务原话发出去）；本地就是真的没有。
      const box = el("div", "bg-empty");
      const ic = el("div", "bg-empty-ic");
      ic.append(icon("layers", { size: 22 }));
      box.append(ic, el("div", "bg-empty-title", error || tr("这个会话没有子代理在跑。")));
      if (!error) box.append(el("div", "bg-empty-hint", tr("启动子代理后，对话上方会出现可点开的提示条。")));
      sheet.body.append(box);
      return;
    }
    for (const r of runs) {
      let node = sheet.runs.get(r.id);
      if (!node) {
        // 左栏那一行：状态灯 · 名字 · 用时 / 任务首行。一行说清「谁、活得怎么样、在干嘛」。
        const item = el("button", "bg-nav-item") as HTMLButtonElement;
        item.type = "button";
        item.dataset.id = r.id;
        item.id = `bgtab-${r.id}`;
        item.setAttribute("role", "tab");
        item.setAttribute("aria-controls", `bgpane-${r.id}`);
        item.setAttribute("aria-selected", "false");
        item.tabIndex = -1;
        const itemTop = el("span", "bg-nav-top");
        const itemDot = el("span", "bg-run-dot");
        const itemAgent = el("span", "bg-nav-agent");
        const itemTime = el("span", "bg-nav-time");
        itemTop.append(itemDot, itemAgent, itemTime);
        const itemTask = el("span", "bg-nav-task");
        item.append(itemTop, itemTask);
        item.onclick = () => this.selectBgRun(r.id);
        sheet.navList.append(item);

        // 右栏那一页：抬头（名字 / 状态 / 用时 / run id）吸顶，下面三块跟现在的详情一样。
        const root = el("article", "bg-run");
        root.id = `bgpane-${r.id}`;
        root.dataset.id = r.id;
        root.setAttribute("role", "tabpanel");
        root.setAttribute("aria-labelledby", item.id);
        // 面板自己可聚焦：从 tab 按 Tab 能走进右栏（长日志要用键盘滚），否则一下跳出弹层。
        root.tabIndex = 0;
        root.hidden = true;
        const top = el("div", "bg-run-top");
        const line = el("div", "bg-run-head");
        const dot = el("span", "bg-run-dot");
        const agentEl = el("span", "bg-run-agent");
        const stateEl = el("span", "bg-run-state");
        const timeEl = el("span", "bg-run-time");
        line.append(dot, agentEl, stateEl, timeEl);
        const metaRow = el("div", "bg-run-meta");
        const idEl = el("span", "bg-run-id", `#${r.id}`);
        idEl.title = r.id;
        metaRow.append(idEl);
        top.append(line, metaRow);

        const errBox = el("div", "bg-run-errbox");
        errBox.hidden = true;
        errBox.append(icon("alert", { size: 13 }));
        const err = el("div", "bg-run-err");
        errBox.append(err);

        const taskWrap = el("section", "bg-sec bg-task");
        const taskHead = el("div", "bg-sec-head");
        taskHead.append(el("span", "bg-sec-title", tr("任务")));
        const taskToggle = el("button", "bg-more", tr("展开")) as HTMLButtonElement;
        taskToggle.type = "button";
        taskToggle.hidden = true;
        taskHead.append(taskToggle);
        const task = el("div", "bg-run-task");
        taskWrap.append(taskHead, task);
        taskToggle.onclick = () => {
          const open = taskWrap.classList.toggle("open");
          taskToggle.textContent = open ? tr("收起") : tr("展开");
        };

        const logSec = el("section", "bg-sec");
        const logHead = el("div", "bg-sec-head");
        logHead.append(el("span", "bg-sec-title", tr("过程")));
        const logEl = el("pre", "bg-run-log");
        logSec.append(logHead, logEl);

        const outSec = el("section", "bg-sec");
        const outHead = el("div", "bg-sec-head");
        outHead.append(el("span", "bg-sec-title", tr("最终输出")));
        const outEl = el("pre", "bg-run-out");
        outSec.append(outHead, outEl);
        outSec.hidden = true;

        const paneBody = el("div", "bg-run-body");
        paneBody.append(errBox, taskWrap, logSec, outSec);
        root.append(top, paneBody);
        sheet.panes.append(root);
        node = {
          item,
          itemAgent,
          itemTask,
          itemTime,
          itemDot,
          root,
          state: stateEl,
          time: timeEl,
          dot,
          agent: agentEl,
          task,
          taskWrap,
          taskToggle,
          err,
          errBox,
          logSec,
          log: logEl,
          outSec,
          out: outEl,
          hasLog: Boolean(r.hasLog),
          stick: true,
          stickOut: true,
        };
        if (!r.hasLog) {
          logEl.dataset.empty = "1";
          logEl.textContent = tr("桥还没接上这个 runner 的过程记录。");
        }
        // 先登记再往下用：后面的回填与 rAF、selectBgRun 都按 id 找 node，不靠「同步代码已经跑完」。
        sheet.runs.set(r.id, node);
        this.bindLogStick(node);
      }
      const agentText = r.agent || tr("子代理");
      if (node.agent.textContent !== agentText) node.agent.textContent = agentText;
      if (node.itemAgent.textContent !== agentText) node.itemAgent.textContent = agentText;
      // 还在等 `status.json` 落盘时摆占位（原文随后会自己补上）；派活当场就失败的不摆 —— 原文不会再来，
      // 留一行「没有任务原文」只是给红条添乱。
      const taskText = (r.task ?? "").trim();
      const taskPending = !taskText && r.state === "running";
      node.taskWrap.hidden = !taskText && !taskPending;
      const taskShown = taskText || (taskPending ? tr("（没有任务原文）") : "");
      if (node.task.textContent !== taskShown) {
        node.task.textContent = taskShown;
        // 隐藏页量不到行高：等它被选中时 selectBgRun 自己会量，这里不排无效 rAF。
        if (!node.root.hidden) window.requestAnimationFrame(() => this.syncBgTaskMore(node));
      }
      // `hasLog` 也一样：派活那一刻文件还没写出来，`bg.log` 回来时会用它决定占位文案。
      node.hasLog = Boolean(r.hasLog);
      const errText = typeof r.error === "string" ? r.error : "";
      node.errBox.hidden = !errText;
      if (errText && node.err.textContent !== errText) node.err.textContent = errText;
      // 派活当场就失败的（没有 runner，也不会有过程）：不摆空的过程段，错误行已经说清了。
      const noLog = r.state === "failed" && !r.hasLog;
      node.logSec.hidden = noLog;
      const state = r.state === "running" ? tr("运行中") : r.state === "failed" ? tr("失败") : tr("已完成");
      if (node.state.textContent !== state) node.state.textContent = state;
      node.state.dataset.state = r.state;
      node.dot.dataset.state = r.state;
      node.itemDot.dataset.state = r.state;
      node.root.dataset.state = r.state;
      node.item.dataset.state = r.state;
      // 跑完了报总耗时（结束 − 开始）；还在跑就报「已跑多久」，两者都是「从开始起的钟」。
      const clock =
        r.state === "running"
          ? bgElapsedText(r.startedAt)
          : bgTookText(Math.max(0, (r.endedAt ?? Date.now()) - r.startedAt));
      if (node.time.textContent !== clock) node.time.textContent = clock;
      if (node.itemTime.textContent !== clock) node.itemTime.textContent = clock;
      // 左栏第二行：任务首行；没有原文（当场失败的）就退成状态词，别留一行空白。
      const snippet = (taskShown.split("\n")[0] ?? "").trim() || state;
      if (node.itemTask.textContent !== snippet) node.itemTask.textContent = snippet;
      node.itemTask.title = taskShown || state;
      this.host.send({ type: "bg.log", sessionId: sheet.sessionId, runId: r.id });
    }
    // 选中的那条没了、或者还没选过：挑一条在跑的，没有就第一条。用户手动点的选择不动。
    // 顺序以左栏（Map 插入序）为准，与 ↑↓/Home/End 一致：桥若把新 run 排在数组最前，Home 跳到的
    // 「第一条」和这里自动选的得是同一条，不能一个按数组、一个按列表。
    const listed = [...sheet.runs.keys()];
    const order = new Map(listed.map((id, at) => [id, at]));
    const ranked = [...runs].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    const want =
      sheet.sel && sheet.runs.has(sheet.sel)
        ? sheet.sel
        : (ranked.find((x) => x.state === "running") ?? ranked[0]).id;
    if (sheet.sel !== want) this.selectBgRun(want);
  }

  /** 左栏点哪条就只看哪页：列表的选中态与右栏的 hidden 一起动。 */
  private selectBgRun(id: string, focus = false): void {
    const sheet = this.bgSheet;
    const node = sheet?.runs.get(id);
    if (!sheet || !node) return;
    sheet.sel = id;
    for (const [rid, n] of sheet.runs) {
      const on = rid === id;
      n.item.setAttribute("aria-selected", String(on));
      n.item.tabIndex = on ? 0 : -1;
      n.root.hidden = !on;
    }
    if (focus) {
      node.item.focus();
      // 键盘换到屏幕外那条时把它带进视野（窄窗里左栏是横向滚的）。
      node.item.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    // 页刚显出来才量得到 scrollHeight：折行判断要等它可见之后再做。
    window.requestAnimationFrame(() => {
      // 弹层可能已经关了（closeSheet 把 bgSheet 置空）：闭包里别再碰已移除的节点。
      if (this.bgSheet !== sheet || !node.root.isConnected) return;
      this.syncBgTaskMore(node);
      // 藏着的时候攒下的日志要补到底：隐藏页量出来是 0，那时候算的「贴底」不算数。
      if (node.stick) node.log.scrollTop = node.log.scrollHeight;
      if (node.stickOut) node.out.scrollTop = node.out.scrollHeight;
    });
  }

  /**
   * 手动往上翻也算数：贴底状态跟着滚动走。否则「滚上去 → 切到别的 run → 切回来」
   * 会按上一次的贴底值把阅读位置一下子拽回底部。
   */
  private bindLogStick(node: BgRunNode): void {
    const atBottom = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    node.log.onscroll = () => {
      if (!node.root.hidden) node.stick = atBottom(node.log);
    };
    node.out.onscroll = () => {
      if (!node.root.hidden && !node.outSec.hidden) node.stickOut = atBottom(node.out);
    };
  }

  /** 任务原文超过四行才露「展开」；折起来时量的是完整 `scrollHeight`，展开后这个判断依然成立。 */
  private syncBgTaskMore(node: BgRunNode): void {
    // 没选中的页是 hidden，量出来恒为 0 —— 等它被选中时再量，别把「展开」提前说没了。
    if (!node.root.isConnected || node.root.hidden) return;
    const line = parseFloat(getComputedStyle(node.task).lineHeight) || 20;
    const over = node.task.scrollHeight > line * 4 + 1;
    node.taskToggle.hidden = !over;
    if (!over) {
      node.taskWrap.classList.remove("open");
      node.taskToggle.textContent = tr("展开");
    } else {
      node.taskToggle.textContent = node.taskWrap.classList.contains("open") ? tr("收起") : tr("展开");
    }
  }

  /** `bg.log` 回来：只换文字，不回滚用户正在读的位置（贴底时才跟到底）。 */
  fillRun(runId: string, log: unknown, out: unknown): void {
    const node = this.bgSheet?.runs.get(runId);
    if (!node) return;
    const text = typeof log === "string" ? log : "";
    const logText = text || (node.hasLog ? tr("还没有活动记录。") : tr("桥还没接上这个 runner 的过程记录。"));
    if (node.log.textContent !== logText) {
      node.log.textContent = logText;
      if (text) delete node.log.dataset.empty;
      else node.log.dataset.empty = "1";
      // 隐藏页的 scrollHeight / clientHeight 都是 0，贴底判定会恒真、写 scrollTop 只会把它冲成 0，
      // 等于把这条 run 的阅读位置往回拽；所以只在真看得见时判定与跟随，藏着的等显出来再补。
      if (!node.root.hidden && !node.logSec.hidden) {
        node.stick = node.log.scrollHeight - node.log.scrollTop - node.log.clientHeight < 24;
        if (node.stick) node.log.scrollTop = node.log.scrollHeight;
      }
    }
    const done = typeof out === "string" && out.length > 0;
    node.outSec.hidden = !done;
    if (done && node.out.textContent !== out) {
      node.out.textContent = out;
      // 输出区自己一条贴底线：跟日志分开算，别让「日志读到底」把输出拽到底。
      if (!node.root.hidden && !node.outSec.hidden) {
        node.stickOut = node.out.scrollHeight - node.out.scrollTop - node.out.clientHeight < 24;
        if (node.stickOut) node.out.scrollTop = node.out.scrollHeight;
      }
    }
  }
}
