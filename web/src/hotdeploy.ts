/**
 * 热部署：设置 →「工具」→ 那颗按钮打开的对话框。
 *
 * 只做一件事：选一条分支，把 7864 上的桥换成分支上那份构建。进度由 worker 写进
 * `.scratch/hot-deploy/state.json`，这里轮询 `/api/hotdeploy` 把它画出来 —— 桥被杀掉
 * 的那几十秒里轮询会连续失败，那就写「等新进程」，恢复后从 state.json 收尾。
 *
 * 版式是原型 A（单栏 880px，`.scratch/hot-deploy/prototype/a-single.html`）。
 */
import { attachWindowGeom } from "./dialoggeom.ts";
import { api } from "./api.ts";
import { createEl as el } from "./chat.ts";
import type { HotdeployBranch, HotdeployPhase, HotdeployRun, HotdeploySnapshot } from "./hotdeploy-types.ts";
import { askConfirm } from "./confirm.ts";
import { errText, tr } from "./i18n/index.ts";
import { markSurface, retireOverlay } from "./modal.ts";
import "./hotdeploy.css";

/** 步骤名与 worker 的 step 序号一一对应；中文原文就是 i18n 键。 */
const STEPS = ["检查更新", "拉取所选分支", "编译前端与桥", "恢复本地改动", "换进程", "健康检查"];
/** 步骤表里「换进程」那一行的下标：有壳时整条换脑链都落在它上面。 */
const SWAP_STEP = 4;

/**
 * 有壳时 `run.stage` 的人话（D407）：壳把换脑拆成四步，步骤表只画得出「换进程」那一格，
 * 具体卡在哪一步得靠这句说清楚，否则用户只看到「部署中」。
 */
const STAGE_TEXT: Record<string, string> = {
  running: "正在编译并拉起新脑",
  observing: "新脑就绪，观察 5 秒确认它不会立刻掉线，再切",
  switched: "已切换到新脑：会话没断，pid 不变",
  failed: "换脑失败，老脑继续服务",
  "needs-group-restart": "壳的代码也变了，这次要整组重启（会话会被切断）",
};
/** 步骤表右侧那一格很窄：同一个 stage 给一句短标签，详细说明留给横幅。 */
const STAGE_SHORT: Record<string, string> = {
  running: "编译 / 拉起新脑",
  observing: "观察新脑",
  switched: "已切换",
  failed: "失败，老脑继续",
  "needs-group-restart": "需整组重启",
};
/** 步骤行左侧的图标：中文键值表不适合翻译，按状态查表即可。 */
const STEP_ICONS: Record<string, string> = { ok: "✓", fail: "✕", run: "◐" };
const RESTORE_STEP = 3;
/** worker 写回来的 error 是稳定代号（D110），界面上得说人话。 */
const FAIL_WHY: Record<string, string> = {
  "bad-args": "参数不对：多半是端口没给或占着。",
  "bad-repo": "这个目录不是本仓库。",
  busy: "已经有一轮在跑了。",
  dirty: "主检出有未提交的改动。",
  "fetch-failed": "拉不到远端：网络或代理不通。",
  "no-branch": "远端没有这条分支。",
  occupied: "这条分支被别的 worktree 占着。",
  "switch-failed": "git switch 没成功，日志里有它的原话。",
  "merge-failed": "快进合并没有成功，日志里有它的原话。",
  "build-failed": "编译没过，日志尾部有 tsc / vite 的报错。",
  "stash-branch": "暂存只能用在当前分支；先切到那条分支再来。",
  "stash-failed": "git stash 没成功，日志里有它的原话。",
  "stash-pop-failed": "本地改动恢复失败，stash 还在；先看日志或手动 stash pop。",
  "start-failed": "新进程没起来，看那扇 pi bridge 窗口。",
  "stale-health": "新进程报的构建号不对：旧进程可能还占着端口。",
  crashed: "worker 被中途杀掉了。",
};
const POLL_MS = 1200;
/** 失败横幅只说「源码没动」当且仅当分支没换、HEAD 也没快进。 */
function sourceUnchanged(run: HotdeployRun | null): boolean {
  if (!run?.fromBranch) return true;
  if (run.fromBranch !== run.branch) return false;
  return !run.toSha || run.fromSha === run.toSha;
}
/** 结束很久的老结果不该再弹出来：超过这么久就当没跑过。 */
const RESULT_TTL_MS = 10 * 60_000;

let current: HotdeployPanel | null = null;

/**
 * 打开热部署。重复调用先关旧的，不会叠两层。
 * `onClose`：用户把它关掉之后调一次（从齿轮设置的「工具」打开时用来回到那一页）；被新开的一份顶掉时不调。
 */
export function openHotdeploy(opts: { onClose?: () => void } = {}): void {
  if (current) {
    current.onClose = null;
    current.close();
  }
  current = new HotdeployPanel();
  current.onClose = opts.onClose ?? null;
  current.mount();
}

export function closeHotdeploy(): void {
  current?.close();
}

type NoticeKind = "warn" | "err";

interface Notice {
  kind: NoticeKind;
  /** 已经翻好的句子；`acts` 里的按钮自己带处理。 */
  text: string;
  acts?: { label: string; run: () => void }[];
}

type Phase = HotdeployPhase | "idle";

class HotdeployPanel {
  /** 关掉之后回到哪里（见 openHotdeploy）。 */
  onClose: (() => void) | null = null;
  private root!: HTMLDivElement;
  private console!: HTMLElement;
  private sub!: HTMLElement;
  private nowBox!: HTMLElement;
  private branchesBox!: HTMLElement;
  private branchCap!: HTMLElement;
  private stepsBox!: HTMLElement;
  private steps: HTMLElement[] = [];
  private clock!: HTMLElement;
  private logBox!: HTMLDetailsElement;
  private logPre!: HTMLElement;
  private logCount!: HTMLElement;
  private statusBox!: HTMLElement;
  private runBtn!: HTMLButtonElement;
  private stashBtn!: HTMLButtonElement;
  private hint!: HTMLElement;

  private snap: HotdeploySnapshot | null = null;
  private selected = "";
  private poll = 0;
  private loading = false;
  private clockTimer = 0;
  private countdownTimer = 0;
  private countdown: number | null = null;
  /** 点下去那一个 worker 的 pid：只有它跑完才自动刷新，别的标签页起点的不算。 */
  private minePid = 0;
  /** 请求还在路上：先当「部署中」画出来，别让人以为按钮没反应。 */
  private pending = false;
  private notice: Notice | null = null;
  private forceTarget = "";
  private branchSig = "";
  private down = false;
  private closed = false;
  private lastPhase = "";
  /** 远端分支默认折起来：本地 24 条 + 远端 86 条铺开一屏就全是它了。 */
  private showRemote = false;
  private keyHandler = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      this.close();
    }
  };

  mount(): void {
    this.root = markSurface(el("div", "sys-back hot-back"), "window");
    this.console = el("section", "sys-console hot");
    this.console.setAttribute("role", "dialog");
    this.console.setAttribute("aria-modal", "true");
    this.console.setAttribute("aria-label", tr("热部署"));
    this.build();
    this.root.append(this.console);
    // 缩放不用在这里交代：几何模块沿祖先链实测（挂在哪儿、有没有 zoom 层都自动算进去）。
    attachWindowGeom("hotdeploy", { back: this.root, panel: this.console, min: [520, 380] });
    document.body.append(this.root);
    document.addEventListener("keydown", this.keyHandler, true);
    document.documentElement.classList.add("hot-open");
    void this.load();
    this.poll = window.setInterval(() => void this.load(), POLL_MS);
    this.clockTimer = window.setInterval(() => this.paintClock(), 1000);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    window.clearInterval(this.poll);
    window.clearInterval(this.clockTimer);
    window.clearInterval(this.countdownTimer);
    document.removeEventListener("keydown", this.keyHandler, true);
    document.documentElement.classList.remove("hot-open");
    retireOverlay(this.root);
    if (current === this) current = null;
    // 面板里可能刚收掉一个 worktree：让顶栏那颗 chip 重问一句。
    window.dispatchEvent(new CustomEvent("pi-hotdeploy-closed"));
    const back = this.onClose;
    this.onClose = null;
    back?.();
  }

  // ---------------------------------------------------------------- 骨架

  private build(): void {
    const head = el("header", "sys-head");
    const main = el("div", "sys-head__main");
    const eyebrow = el("div", "sys-eyebrow", tr("工具 · 本机"));
    const title = el("h2", "sys-title", tr("热部署"));
    this.sub = el("div", "sys-sub", "");
    main.append(eyebrow, title, this.sub);
    const actions = el("div", "sys-head__actions");
    const close = el("button", "btn ghost", tr("关闭")) as HTMLButtonElement;
    close.onclick = () => this.close();
    actions.append(close);
    head.append(main, actions);

    const body = el("div", "hot-body");

    this.nowBox = el("div", "hot-now");
    body.append(this.nowBox);

    const picker = el("section", "hot-block");
    this.branchCap = el("div", "hot-label");
    this.branchesBox = el("div", "hot-branches");
    picker.append(this.branchCap, this.branchesBox);

    const progress = el("section", "hot-block");
    const progressCap = el("div", "hot-label");
    progressCap.append(el("span", "", tr("进度")));
    this.clock = el("span", "hot-right hot-clock", "");
    progressCap.append(this.clock);
    this.stepsBox = el("div", "hot-steps");
    for (let i = 0; i < STEPS.length; i += 1) {
      const row = el("div", "hot-step");
      row.append(el("span", "hot-ico", ""), el("span", "hot-name", tr(STEPS[i])), el("span", "hot-info", ""));
      this.steps.push(row);
      this.stepsBox.append(row);
    }
    this.logBox = el("details", "hot-log") as HTMLDetailsElement;
    const summary = el("summary", "");
    summary.append(el("span", "hot-caret", "▸"), el("span", "", tr("日志尾")));
    this.logCount = el("span", "hot-right", "");
    summary.append(this.logCount);
    this.logPre = el("pre", "hot-log__pre", "");
    this.logBox.append(summary, this.logPre);
    this.logBox.addEventListener("toggle", () => {
      if (this.logBox.open) void this.loadLog();
    });
    progress.append(progressCap, this.stepsBox);
    body.append(picker, progress);

    this.statusBox = el("div", "hot-status");

    const foot = el("footer", "hot-foot");
    this.hint = el("span", "hot-hint", "");
    const grow = el("div", "hot-grow");
    this.runBtn = el("button", "btn primary hot-run", tr("热部署")) as HTMLButtonElement;
    this.runBtn.onclick = () => void this.run();
    this.stashBtn = el("button", "btn ghost hot-stash", tr("暂存后热部署")) as HTMLButtonElement;
    this.stashBtn.hidden = true;
    this.stashBtn.onclick = async () => {
      const files = (this.snap?.dirtyFiles ?? []).slice(0, 3).join(" · ");
      // 壳落后不再等于「这次会切断会话」：壳的代码变了也照样换脑，壳侧改动留给整组重启（D541）。
      const hosted = this.snap?.hosted === true;
      const stale = hosted && this.snap?.hostStale === true;
      const ok = await askConfirm({
        title: tr("先暂存主检出的改动，再热部署？"),
        body: hosted
          ? tr("主检出有未提交的改动：{files}。部署会先把它们暂存，编译完成后自动恢复 —— 这次构建不包含这些改动。", {
              files,
            }) + (stale ? tr("壳的代码也变了：这次只换脑与内网通，不会切断会话；壳侧改动要整组重启才生效。") : "")
          : tr(
              "主检出有未提交的改动：{files}。部署会先把它们暂存，编译完成后自动恢复 —— 这次构建不包含这些改动。部署会切断正在跑的会话。",
              { files },
            ),
        ok: tr("暂存后热部署"),
      });
      if (!ok) return;
      void this.run(this.selected, true);
    };
    foot.append(this.hint, grow, this.stashBtn, this.runBtn);

    // 日志尾钉在正文外面、状态条上面：正文滚起来它也一直在，份量不占正文高度。
    this.console.append(head, body, this.logBox, this.statusBox, foot);
  }

  // ---------------------------------------------------------------- 数据

  private async load(): Promise<void> {
    // 一次快照要跑几条 git（本仓库 30+ worktree，实测 3–4s）；间隔短了只会互相叠着排队。
    if (this.closed || this.loading) return;
    this.loading = true;
    try {
      const snap = await api.hotdeploy();
      this.down = false;
      this.snap = snap;
      if (!this.selected || !snap.branches.some((b) => b.name === this.selected)) {
        this.selected = snap.branch || snap.branches.find((b) => b.current)?.name || snap.branches[0]?.name || "";
      }
      this.paint();
      if (this.logBox.open) void this.loadLog();
    } catch {
      // 桥正在被换掉：继续转，等新进程
      this.down = true;
      this.paint();
    } finally {
      this.loading = false;
    }
  }

  private async loadLog(): Promise<void> {
    try {
      const { lines } = await api.hotdeployLog(160);
      if (this.closed) return;
      this.logCount.textContent = tr("{n} 行", { n: lines.length });
      this.logPre.textContent = lines.join("\n");
      this.logPre.scrollTop = this.logPre.scrollHeight;
    } catch {
      /* 桥换了就下一轮再来 */
    }
  }

  private runOf(): HotdeployRun | null {
    const run = this.snap?.run;
    if (!run || !run.phase) return null;
    if (run.phase !== "running") {
      const end = run.finishedAt ? Date.parse(run.finishedAt) : 0;
      if (!end || Date.now() - end > RESULT_TTL_MS) return null;
    }
    return run;
  }

  // ---------------------------------------------------------------- 画

  private paint(): void {
    const snap = this.snap;
    // 请求没回来之前不认旧结果：否则上一轮的 ok 横幅会一直挂着，看着像又部署了一次。
    const run = this.pending ? null : this.runOf();
    const phase = this.pending ? "running" : (run?.phase ?? "idle");
    if (phase !== this.lastPhase) {
      this.lastPhase = phase;
      // 主检出可能被留在别的分支上：让顶栏那颗提醒就着这一刻重问一次。
      if (phase === "ok" || phase === "fail") {
        window.dispatchEvent(new CustomEvent("pi-hotdeploy-done", { detail: { phase, branch: run?.branch ?? "" } }));
      }
    }
    this.paintHead(snap, run);
    this.paintBranches(snap, phase);
    this.paintSteps(run, phase);
    this.paintStatus(run, phase);
    this.paintFoot(run, phase);
    this.paintClock();
  }

  private paintHead(snap: HotdeploySnapshot | null, run: HotdeployRun | null): void {
    this.sub.textContent = tr("部署到哪条分支，{port} 就换成那份构建 —— 前端和桥一起换。", {
      port: snap?.port ?? 7864,
    });
    this.nowBox.textContent = "";
    if (!snap) {
      this.nowBox.append(el("span", "hot-k", this.down ? tr("桥正在换掉，等新进程…") : tr("正在读本机…")));
      return;
    }
    const pair = (k: string, v: string, mono = true) => {
      this.nowBox.append(el("span", "hot-k", k), el("span", mono ? "hot-mono" : "", v), el("span", "hot-sep", ""));
    };
    pair(tr("当前部署"), snap.detached ? tr("(detached)") : snap.branch || "-");
    pair("", snap.head || "-");
    pair(tr("端口"), String(snap.port));
    this.nowBox.append(el("span", "hot-k", tr("会话")), el("span", "hot-mono", tr("{n} 个在跑", { n: snap.sessions })));
    if (this.down) this.nowBox.append(el("span", "hot-down", tr("（桥已停，等新进程）")));
    if (run?.phase === "running") this.nowBox.append(el("span", "hot-down", tr("（部署中）")));
    // 壳自己的代码变了：点击前就得知道这回只换脑与内网通，壳侧改动还要整组重启（D541）。
    if (snap.hostStale)
      this.nowBox.append(
        el("span", "hot-down", tr("（壳的代码也变了：这次只换脑与内网通，壳侧改动要整组重启才生效）")),
      );
  }

  private paintBranches(snap: HotdeploySnapshot | null, phase: Phase): void {
    const all = snap?.branches ?? [];
    const locals = all.filter((b) => !b.remoteOnly);
    const remotes = all.filter((b) => b.remoteOnly);
    const shown = this.showRemote ? [...locals, ...remotes] : locals;
    this.branchCap.textContent = "";
    this.branchCap.append(el("span", "", tr("部署到哪条分支")));
    this.branchCap.append(el("span", "hot-right", tr("本地 {n} · 远端 {m}", { n: locals.length, m: remotes.length })));

    const sig = `${this.showRemote ? 1 : 0}|${shown.map((b) => `${b.name}\u0000${b.sha}\u0000${b.occupiedBy ?? ""}\u0000${b.ahead}/${b.behind}`).join("\u0001")}`;
    if (sig !== this.branchSig) {
      this.branchSig = sig;
      this.branchesBox.textContent = "";
      for (const b of shown) this.branchesBox.append(this.branchRow(b));
      if (!shown.length) this.branchesBox.append(el("div", "hot-empty", tr("本地没有分支？")));
      if (remotes.length) {
        const more = el("button", "hot-more") as HTMLButtonElement;
        more.textContent = this.showRemote ? tr("收起远端分支") : tr("展开 {n} 条远端分支", { n: remotes.length });
        more.onclick = () => {
          this.showRemote = !this.showRemote;
          this.branchSig = "";
          this.paint();
        };
        this.branchesBox.append(more);
      }
    }
    for (const row of Array.from(this.branchesBox.children) as HTMLElement[]) {
      const name = row.dataset.branch ?? "";
      row.classList.toggle("sel", name === this.selected);
      row.classList.toggle("off", Boolean(row.dataset.occupied) || phase === "running");
      const btn = row.querySelector<HTMLButtonElement>("[data-kill]");
      if (btn) {
        const target = row.dataset.occupied ?? "";
        btn.textContent = this.forceTarget && this.forceTarget === target ? tr("确认强删") : tr("收掉它");
        btn.disabled = phase === "running";
      }
    }
  }

  private branchRow(b: HotdeployBranch): HTMLElement {
    const row = el("div", "hot-brow");
    row.dataset.branch = b.name;
    if (b.occupiedBy) row.dataset.occupied = b.occupiedBy;
    row.append(el("span", "hot-radio", ""));
    const mid = el("div", "hot-mid");
    const name = el("div", "hot-bname");
    name.append(el("span", "", b.name));
    if (b.current) name.append(el("span", "hot-badge now", tr("当前")));
    if (b.remoteOnly) name.append(el("span", "hot-badge", tr("只在远端")));
    if (b.occupiedBy) name.append(el("span", "hot-badge occ", tr("已被 worktree 占用")));
    if (b.ahead > 0) name.append(el("span", "hot-badge ahead", tr("领先 {n}", { n: b.ahead })));
    if (b.behind > 0) name.append(el("span", "hot-badge lag", tr("落后 {n}", { n: b.behind })));
    const meta = el("div", "hot-bmeta");
    meta.append(el("span", "", b.sha));
    if (b.occupiedBy) meta.append(el("span", "hot-path", ` · ${b.occupiedBy}`));
    mid.append(name, meta);
    row.append(mid);
    if (b.occupiedBy) {
      const kill = el("button", "btn tiny danger", tr("收掉它")) as HTMLButtonElement;
      kill.dataset.kill = b.occupiedBy;
      kill.onclick = (e) => {
        e.stopPropagation();
        void this.removeWorktree(b.occupiedBy ?? "");
      };
      row.append(kill);
    } else {
      row.append(el("span", "", ""));
    }
    row.onclick = () => {
      if (b.occupiedBy) return;
      this.selected = b.name;
      this.paint();
    };
    return row;
  }

  private paintSteps(run: HotdeployRun | null, phase: Phase): void {
    // 有壳时整条链都在「换进程」那一步里（编译 → 拉新脑 → 观察 → 切换），别的行没真的走过。
    // 把它们画成绿的等于骗人：只点亮第 5 行，其余留空。
    if (run?.stage) {
      const short = STAGE_SHORT[run.stage];
      const stageInfo = short ? tr(short) : "";
      this.steps.forEach((row, i) => {
        let cls = "";
        if (i === SWAP_STEP) {
          if (phase === "fail") cls = "fail";
          else if (phase === "ok") cls = "ok";
          else if (phase === "running") cls = "run";
        }
        row.className = `hot-step${cls ? ` ${cls}` : ""}`;
        const [ico, , info] = Array.from(row.children) as HTMLElement[];
        ico.textContent = STEP_ICONS[cls] ?? "○";
        ico.classList.toggle("hot-spin", cls === "run");
        // 有壳时只有「换进程」这一行真的走过；把 stage 留在这一行，ok/fail 之后也能看见
        // 是切成功了还是老脑继续服务，而不是只剩横幅一句话。
        info.textContent = i === SWAP_STEP ? stageInfo : "";
      });
      return;
    }
    const step = typeof run?.step === "number" ? run.step : 0;
    const stamps = run?.stamps ?? [];
    const hasStash = Boolean(run?.stash);
    const at = (i: number) => stamps.find((s) => s.step === i)?.at ?? 0;
    this.steps.forEach((row, i) => {
      let cls = "";
      if (phase === "running") cls = i < step ? "ok" : i === step ? "run" : "";
      else if (phase === "ok") cls = "ok";
      else if (phase === "fail") cls = i < step ? "ok" : i === step ? "fail" : "skip";
      if (i === RESTORE_STEP) {
        if (!hasStash) cls = "skip";
        else if (run?.stashRestored && cls === "skip") cls = "ok";
      }
      row.className = `hot-step${cls ? ` ${cls}` : ""}`;
      const [ico, , info] = Array.from(row.children) as HTMLElement[];
      ico.textContent = cls === "ok" ? "✓" : cls === "fail" ? "✕" : cls === "run" ? "◐" : "○";
      ico.classList.toggle("hot-spin", cls === "run");
      // 每步用时：从它开工到下一步开工；最后一步算到结束时。
      const from = at(i);
      const to = at(i + 1) || (phase === "ok" || phase === "fail" ? Date.parse(run?.finishedAt ?? "") : 0);
      if (from && to && to > from && (cls === "ok" || cls === "fail"))
        info.textContent = `${((to - from) / 1000).toFixed(1)}s`;
      else if (cls === "fail") info.textContent = tr("退出码 {code}", { code: run?.exitCode ?? "?" });
      else info.textContent = "";
    });
  }

  private paintClock(): void {
    const run = this.runOf();
    if (!run?.startedAt) {
      this.clock.textContent = "";
      return;
    }
    if (run.phase === "running") {
      const ms = Date.now() - Date.parse(run.startedAt);
      this.clock.textContent = tr("用时 {s}s", { s: (ms / 1000).toFixed(0) });
      this.clock.classList.add("hot");
    } else {
      const ms = Date.parse(run.finishedAt ?? "") - Date.parse(run.startedAt);
      this.clock.textContent = Number.isFinite(ms) && ms > 0 ? tr("用时 {s}s", { s: (ms / 1000).toFixed(1) }) : "";
      this.clock.classList.remove("hot");
    }
  }

  private paintStatus(run: HotdeployRun | null, phase: Phase): void {
    this.statusBox.textContent = "";
    const banners: HTMLElement[] = [];
    if (this.notice) {
      const n = this.notice;
      const box = this.banner(n.kind);
      const body = el("div", "hot-banner__body");
      body.append(el("div", "", n.text));
      if (n.acts?.length) {
        const acts = el("div", "hot-acts");
        for (const a of n.acts) {
          const b = el("button", "btn tiny", a.label) as HTMLButtonElement;
          b.onclick = () => {
            this.notice = null;
            a.run();
          };
          acts.append(b);
        }
        body.append(acts);
      }
      box.append(body);
      banners.push(box);
    }
    if (phase === "running") {
      const box = this.banner("warn");
      box.textContent = tr("正在部署：桥会被换掉，这页稍后自己刷新。");
      if (run?.stage && STAGE_TEXT[run.stage]) box.append(el("div", "hot-why", tr(STAGE_TEXT[run.stage])));
      banners.push(box);
    } else if (phase === "ok") {
      const box = this.banner("ok");
      const body = el("div", "hot-banner__body");
      const line = el("div", "");
      if (run?.result === "nochange") {
        // 目标提交就是正在跑的那份：没编译也没换进程，不能说「已切换」。
        line.append(
          el("b", "", tr("已是最新")),
          el("span", "", tr(" —— {branch} 上没有新提交，这次没编译、也没换进程。", { branch: run.branch ?? "" })),
        );
      } else if (run?.stage === "needs-group-restart") {
        // 构建成功但壳自己也变了：不能说「已切换到新脑」，那是另一条路径的结论。
        line.append(
          el("b", "", tr("构建完成，需要整组重启")),
          el("span", "", tr(" —— 壳的代码也变了，重启后新代码才会生效，正在跑的会话会被切断。")),
        );
      } else if (run?.stage) {
        line.append(
          el("b", "", tr("已切换到新脑")),
          el("span", "", tr(" —— 正在跑的会话没有断，pid 不变，页面会自己接上。")),
        );
      } else {
        line.append(
          el("b", "", tr("已部署 {branch}", { branch: run?.branch ?? "" })),
          el("span", "hot-mono", ` · ${run?.toSha || run?.buildId || ""}`),
          el("span", "", tr(" —— {port} 上跑的就是这份构建。", { port: this.snap?.port ?? 7864 })),
        );
      }
      const acts = el("div", "hot-acts");
      const refresh = el("button", "btn tiny primary", tr("刷新页面")) as HTMLButtonElement;
      refresh.onclick = () => window.location.reload();
      acts.append(refresh);
      if (this.countdown !== null)
        acts.append(el("span", "hot-count", tr("页面将在 {n} 秒后自动刷新", { n: this.countdown })));
      body.append(line);
      // 壳的代码也变了：这一半（`bridge/dist/host*.js`）这次换不掉，得说清（D541）。
      if (run?.shellStale && run.stage !== "needs-group-restart" && run.result !== "nochange")
        body.append(el("div", "hot-why", tr("壳的代码也变了：这次只换了脑与内网通，壳侧改动要整组重启才生效。")));
      body.append(acts);
      box.append(body);
      banners.push(box);
      // 没编译也没换进程（nochange）时不需要刷新这把页面。
      if (
        this.mine() &&
        this.countdown === null &&
        run?.stage !== "needs-group-restart" &&
        run?.result !== "nochange"
      ) {
        this.startCountdown();
      }
    } else if (phase === "fail") {
      const box = this.banner("err");
      const body = el("div", "hot-banner__body");
      const stepName = tr(STEPS[Math.min(run?.step ?? 0, STEPS.length - 1)]);
      const head = el("div", "");
      head.append(el("b", "", tr("{step}失败", { step: stepName })));
      if (run?.exitCode) head.append(el("span", "", tr("（退出码 {code}）", { code: run.exitCode })));
      const same = sourceUnchanged(run);
      head.append(
        el(
          "span",
          "",
          same
            ? tr("。源码没动（还在 {branch}），{port} 上仍是 {oldSha} 的旧构建。", {
                branch: run?.branch ?? "",
                port: this.snap?.port ?? 7864,
                oldSha: run?.fromSha ?? "",
              })
            : tr("。源码已在 {branch}，但 {port} 上仍是 {oldBranch} {oldSha} 的旧构建。", {
                branch: run?.branch ?? "",
                port: this.snap?.port ?? 7864,
                oldBranch: run?.fromBranch ?? "",
                oldSha: run?.fromSha ?? "",
              }),
        ),
      );
      body.append(head);
      if (run?.error) {
        const why = FAIL_WHY[run.error];
        body.append(el("div", "hot-why", why ? tr(why) : String(run.error).slice(-900)));
      }
      const acts = el("div", "hot-acts");
      const logs = el("button", "btn tiny", tr("展开日志")) as HTMLButtonElement;
      logs.onclick = () => {
        this.logBox.open = true;
        this.logBox.scrollIntoView({ block: "nearest" });
        void this.loadLog();
      };
      acts.append(logs);
      if (run?.branch && run.branch !== "main") {
        const back = el("button", "btn tiny", tr("回 main")) as HTMLButtonElement;
        back.onclick = () => void this.run("main");
        acts.append(back);
      }
      body.append(acts);
      box.append(body);
      banners.push(box);
    } else {
      banners.push(this.warnBanner());
    }
    this.statusBox.classList.toggle("on", banners.length > 0);
    this.statusBox.append(...banners);
  }

  private warnBanner(): HTMLElement {
    const box = this.banner("warn");
    const n = this.snap?.sessions ?? 0;
    const hosted = this.snap?.hosted === true;
    box.textContent = hosted
      ? tr("{n} 个会话正在跑。换代只换桥本身，它们不会被切断，页面会自己接上。", { n })
      : tr("会切断 {n} 个正在跑的会话（含你现在这个），部署完这页要刷新一次。", { n });
    // 壳的代码也变了时要点明哪一半这次到位、哪一半要等整组重启（D541）。
    if (hosted && this.snap?.hostStale)
      box.append(el("div", "hot-why", tr("壳的代码也变了：这次只换脑与内网通，壳侧改动要整组重启才生效。")));
    return box;
  }

  private banner(kind: "warn" | "ok" | "err"): HTMLElement {
    return el("div", `hot-banner ${kind}`);
  }

  private paintFoot(run: HotdeployRun | null, phase: Phase): void {
    const snap = this.snap;
    this.stashBtn.hidden = true;
    this.stashBtn.disabled = true;
    this.hint.textContent = tr("切分支会连同 web/dist、bridge/dist 一起换");
    this.hint.classList.remove("hot-bad");
    this.runBtn.disabled = false;
    this.runBtn.classList.remove("ghost");
    if (this.down) {
      this.runBtn.disabled = true;
      this.runBtn.textContent = tr("等新进程…");
      return;
    }
    if (!snap) {
      this.runBtn.disabled = true;
      this.runBtn.textContent = tr("热部署");
      return;
    }
    if (snap.linkedWorktree) {
      this.runBtn.disabled = true;
      this.runBtn.textContent = tr("只在主检出里用");
      this.hint.textContent = tr("这个桥是从 worktree 起的（{repo}），热部署不碰它", { repo: snap.repo });
      this.hint.classList.add("hot-bad");
      return;
    }
    // 部署中优先于 dirty：worker 还没 stash 完时不能把「暂存后热部署」再露出来。
    if (phase === "running" || snap.busy) {
      this.runBtn.disabled = true;
      this.runBtn.textContent = tr("部署中…");
      return;
    }
    const picked = snap.branches.find((b) => b.name === this.selected);
    if (snap.dirty) {
      this.runBtn.disabled = true;
      this.runBtn.textContent = tr("先提交改动");
      const files = snap.dirtyFiles.slice(0, 3).join(" · ");
      const canStash = !snap.detached && Boolean(snap.branch) && this.selected === snap.branch && !picked?.occupiedBy;
      this.stashBtn.hidden = !canStash;
      this.stashBtn.disabled = !canStash;
      if (canStash) {
        this.hint.textContent = tr("主检出有未提交的改动：{files}。可先暂存，构建后自动恢复", { files });
      } else if (!snap.detached && this.selected !== snap.branch) {
        this.hint.textContent = tr("暂存只能用在当前分支 {branch}；先切到那条分支或另选一条", { branch: snap.branch });
      } else {
        this.hint.textContent = tr("主检出有未提交的改动：{files}", { files });
      }
      this.hint.classList.add("hot-bad");
      return;
    }
    if (!picked) {
      this.runBtn.disabled = true;
      this.runBtn.textContent = tr("选一条分支");
      return;
    }
    if (picked.occupiedBy) {
      this.runBtn.disabled = true;
      this.runBtn.textContent = tr("这条分支被占用");
      return;
    }
    this.runBtn.textContent = phase === "ok" && this.selected === run?.branch ? tr("再部署一次") : tr("热部署");
    this.runBtn.disabled = false;
  }

  // ---------------------------------------------------------------- 动作

  private mine(): boolean {
    return this.minePid > 0 && this.runOf()?.pid === this.minePid;
  }

  private startCountdown(): void {
    this.countdown = 5;
    // 不能在这里直接 paint()：这趟 paint 还没把横幅挂上去，重入会画出两条一样的。
    window.setTimeout(() => this.paint(), 0);
    this.countdownTimer = window.setInterval(() => {
      if (this.countdown === null) return;
      this.countdown -= 1;
      if (this.countdown <= 0) {
        window.clearInterval(this.countdownTimer);
        window.location.reload();
        return;
      }
      this.paint();
    }, 1000);
  }

  private async run(branch = this.selected, stash = false): Promise<void> {
    if (!branch) return;
    this.notice = null;
    this.countdown = null;
    window.clearInterval(this.countdownTimer);
    this.runBtn.disabled = true;
    this.pending = true;
    this.paint();
    try {
      const out = await api.hotdeployRun(branch, stash);
      this.minePid = out.run?.pid ?? 0;
      this.pending = false;
      if (out.run && this.snap) this.snap.run = out.run;
      this.paint();
      void this.load();
    } catch (err) {
      this.pending = false;
      this.minePid = 0;
      this.notice = { kind: "err", text: errText(err) };
      this.paint();
    }
  }

  private async removeWorktree(target: string): Promise<void> {
    const force = this.forceTarget === target;
    try {
      const out = await api.hotdeployRemoveWorktree(target, force);
      if (out.ok) {
        this.notice = {
          kind: out.code === 2 ? "err" : "warn",
          text:
            out.code === 2
              ? tr("{path} 已删掉，但外链里有路径不见了 —— 看日志确认一下", { path: target })
              : tr("已收掉 {path}", { path: target }),
        };
        this.forceTarget = "";
        this.branchSig = "";
        await this.load();
        this.paint();
        return;
      }
      const why = (out.stderr || out.stdout || "").trim().slice(-600);
      if (!force && out.dirty) {
        this.forceTarget = target;
        this.notice = {
          kind: "err",
          text: tr("{path} 里有未提交的改动，直接删会丢东西。确认不要了再点一次「确认强删」。", { path: target }),
          acts: [{ label: tr("看 git 怎么说"), run: () => this.showDetail(why) }],
        };
      } else {
        // 不是脏（锁着、路径不对、目标没了……）就不给强删的按钮：那把刀只切脏。
        this.forceTarget = "";
        this.notice = {
          kind: "err",
          text: tr("收 {path} 失败：{why}", { path: target, why }),
          acts: [{ label: tr("看日志"), run: () => this.showDetail(why) }],
        };
      }
      this.paint();
    } catch (err) {
      this.notice = { kind: "err", text: errText(err) };
      this.paint();
    }
  }

  private showDetail(text: string): void {
    this.notice = { kind: "err", text: text || tr("git 没说什么") };
    this.paint();
  }
}
