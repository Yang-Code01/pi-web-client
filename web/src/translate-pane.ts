/**
 * 预览里的翻译（D245）：「翻译」页签的入口按钮、模型选择、发起 / 轮询进度、实时译文、
 * 保存译文、把原文改动同步进译文（先评审再应用）、记住用户选的翻译模型。
 *
 * 从 app.ts 拆出（docs/PLAN-app-split.md 第 3 阶段）。只搬代码不改逻辑：对 App 的依赖都在 `TranslateHost` 里；
 * `trModelPref` / `trDefaultModel` / `trConcurrency` 设置页的「预览」分页也读写，所以留在 App。
 */
import { type Viewer, type ViewerPane } from "./viewer-state.ts";
import {
  guessTrLang,
  openSyncReview,
  openTrPicker,
  type TrAct,
  trElapsed,
  trNote,
  trPendingHead,
  type TrView,
} from "./translateview.ts";
import { errText, tr } from "./i18n/index.ts";
import { api } from "./api.ts";
import { sameModel, shortModelName } from "./model-sheet.ts";
import { appendModelOptions } from "./modelgroups.ts";
import { type ModelInfo, type SessionState } from "./types.ts";
import { type SurfaceKind, type SurfaceOpts } from "./modal.ts";

/** 预览里的翻译：和 2 MB 的手改上限不同，翻一份只到 512 KB（桥的 `MAX_TRANSLATE_BYTES`）。 */
export const MAX_TRANSLATE_BYTES = 512 * 1024;

export interface TranslateHost {
  loadViewerText: (force?: boolean) => Promise<void>;
  readonly models: ModelInfo[];
  overlay: (node: HTMLElement, kind?: SurfaceKind, opts?: SurfaceOpts) => void;
  paintViewer: () => void;
  readonly session: SessionState | null;
  setPane: (pane: ViewerPane) => Promise<void>;
  trConcurrency: number;
  trDefaultModel: string;
  trModelPref: string;
  readonly viewer: Viewer | null;
}

export class TranslatePane {
  private readonly host: TranslateHost;

  constructor(host: TranslateHost) {
    this.host = host;
  }

  // ---------------------------------------------------------------- 翻译对照（D245）

  /** 只有 md / text 且在大小上限内能翻：跟「编辑」同一个门槛，只是卡在 512 KB。 */
  translatable(v: Viewer): boolean {
    const info = v.info;
    if (!info) return false;
    if (info.kind !== "markdown" && info.kind !== "text") return false;
    return info.size <= MAX_TRANSLATE_BYTES;
  }

  trOf(v: Viewer): TrView {
    if (!v.tr)
      v.tr = {
        lang: "",
        doc: null,
        job: null,
        busy: false,
        editing: false,
        draft: null,
        dirty: false,
        stale: false,
        error: "",
        msg: "",
      };
    return v.tr;
  }

  trAct(v: Viewer): TrAct {
    return {
      start: () => this.trPicker(v),
      update: (force) => {
        const t = this.trOf(v);
        const doc = t.doc;
        if (!doc) {
          this.trPicker(v);
          return;
        }
        void this.startTr(v, t.lang, doc.provider, doc.model, force);
      },
      cancel: () => {
        const t = this.trOf(v);
        const job = t.job;
        if (!job) return;
        void api.trCancel(job.id).catch(() => undefined);
        this.stopTrPoll(v);
        t.job = { ...job, status: "cancelled" };
        t.msg = tr("停下了，已经翻好的节留着");
        this.host.paintViewer();
      },
      edit: (on) => {
        const t = this.trOf(v);
        if (!on && t.dirty && !confirm(tr("译文还没保存，放弃这些改动？"))) return;
        t.editing = on;
        t.draft = null;
        t.dirty = false;
        this.host.paintViewer();
      },
      save: (text) => void this.saveTr(v, text),
      sync: () => void this.syncTr(v),
      picker: () => this.trPicker(v),
      back: () => void this.host.setPane("preview"),
    };
  }

  /** 进对照态：先读缓存（有就立刻显示），再把源文当前的样子跟它比一下。 */
  async openTrPane(v: Viewer, lang = ""): Promise<void> {
    const info = v.info;
    if (!info) return;
    const t = this.trOf(v);
    if (lang) t.lang = lang;
    if (!t.lang) t.lang = guessTrLang(v.text ?? "");
    v.pane = "translate";
    // 对照要宽度：进来自动全屏，但不持久化（关掉面板回到原来的宽度）。
    v.full = true;
    this.host.paintViewer();
    try {
      const res = await api.trDoc(v.sessionId, info.abs, t.lang);
      if (this.host.viewer !== v) return;
      t.doc = res.doc;
      t.stale = res.stale;
      t.job = res.job;
      t.error = "";
      this.host.trModelPref = res.prefs?.model ?? this.host.trModelPref;
      this.host.trDefaultModel = res.defaultModel ?? this.host.trDefaultModel;
      this.host.trConcurrency = res.prefs?.concurrency ?? this.host.trConcurrency;
      if (res.job?.status === "running") this.pollTr(v);
    } catch (err: any) {
      if (this.host.viewer !== v) return;
      t.error = errText(err);
    }
    this.host.paintViewer();
  }

  /** 语言 + 模型的选择器：模型目录是会话里那份（便宜的也在一起）。 */
  trPicker(v: Viewer): void {
    const t = this.trOf(v);
    // D245 / D392: 默认模型是桥那边记的偏好，没有就跟随 pi 全局设置，再没有才退到当前会话的模型。
    const sessionModel = this.host.models.find((m) =>
      sameModel(m, { provider: this.host.session?.provider, id: this.host.session?.model }),
    );
    const pref = this.host.trModelPref || (t.doc ? `${t.doc.provider}/${t.doc.model}` : "") || this.host.trDefaultModel;
    const values = this.host.models.map((m) => `${m.provider}/${m.id}`);
    openTrPicker(
      {
        lang: t.lang,
        fallbackLang: guessTrLang(v.text ?? ""),
        pref,
        models: values,
        fillModels: (sel, model) => {
          appendModelOptions(sel, this.host.models, undefined, (m) => shortModelName(m.name), tr("当前使用"));
          const guess = model || (sessionModel ? `${sessionModel.provider}/${sessionModel.id}` : "");
          const hit = guess && [...sel.options].find((o) => o.value === guess);
          if (hit) sel.value = hit.value;
          else if (sel.options.length) sel.value = sel.options[0].value;
        },
        onStart: (lang, provider, model) => void this.startTr(v, lang, provider, model, false),
      },
      // dialog-geom: 不装抓手 —— 窗由 translateview 自己的 `.choose-back` 接（见那边的 attach）
      (node) => this.host.overlay(node),
    );
  }

  private async startTr(v: Viewer, lang: string, provider: string, model: string, force: boolean): Promise<void> {
    const info = v.info;
    if (!info) return;
    // 视口在整篇的哪个位置：要在切到对照面板**之前**量，切了之后滚动容器就换了。
    const at = this.scrollRatio(v.body);
    const t = this.trOf(v);
    t.lang = lang;
    t.busy = true;
    t.error = "";
    t.msg = "";
    t.editing = false;
    v.pane = "translate";
    v.full = true;
    this.host.paintViewer();
    try {
      const { job } = await api.trStart(v.sessionId, { path: info.abs, lang, provider, model, force, at });
      // 选过一次就记住，下次直接用它（设置页里能改回去）。
      this.rememberTrModel(`${provider}/${model}`);
      if (this.host.viewer !== v) return;
      t.job = job;
      t.busy = false;
      this.pollTr(v);
    } catch (err: any) {
      if (this.host.viewer !== v) return;
      t.busy = false;
      t.error = errText(err);
    }
    this.host.paintViewer();
  }

  /**
   * 视口在整篇的 0–1 位置（D392 修订）：桥拿它决定先翻哪一节 —— 滚到中间点「译」，
   * 就先翻你正在看的那节，而不是从头开始。量不出来（不能滚 / 太短）就返回 undefined。
   */
  private scrollRatio(box: HTMLElement | null): number | undefined {
    if (!box) return undefined;
    const span = box.scrollHeight - box.clientHeight;
    if (span <= 4) return undefined;
    return Math.min(1, Math.max(0, box.scrollTop / span));
  }

  /** 进度轮询：只刷条上的字；新的一节到了才重画（重画会重建 DOM，保住滚动位置）。 */
  private pollTr(v: Viewer): void {
    this.stopTrPoll(v);
    const t = v.tr;
    if (!t?.job || t.job.status !== "running") return;
    const id = t.job.id;
    const tick = async (): Promise<void> => {
      if (this.host.viewer !== v || v.tr !== t) return;
      try {
        const { job } = await api.trJob(id);
        if (this.host.viewer !== v || v.tr !== t) return;
        const wasDone = t.job?.done ?? -1;
        const wasStatus = t.job?.status;
        t.job = job;
        if (job.status === "running") {
          if (job.done !== wasDone) await this.refreshTr(v);
          else this.paintTrLive(v);
          v.trTimer = window.setTimeout(() => void tick(), 1200);
          return;
        }
        if (job.status === "done") t.msg = tr("翻完了，可以直接改译文");
        else if (job.status === "error") t.error = job.error || tr("翻译失败了");
        if (v.pane === "translate") await this.refreshTr(v);
        else if (wasStatus === "running") this.host.paintViewer();
      } catch (err: any) {
        if (this.host.viewer !== v || v.tr !== t) return;
        t.error = errText(err);
        if (v.pane === "translate") this.host.paintViewer();
      }
    };
    v.trTimer = window.setTimeout(() => void tick(), 700);
  }

  stopTrPoll(v: Viewer): void {
    if (v.trTimer == null) return;
    window.clearTimeout(v.trTimer);
    v.trTimer = null;
  }

  /** 只把进度那几行改掉：重画整块会把滚动位置和展开的东西都弄丢。 */
  private paintTrLive(v: Viewer): void {
    const t = v.tr;
    const job = t?.job;
    if (!t || !job) return;
    const brief = v.body.querySelector(".tr-brief");
    if (brief) {
      brief.textContent =
        job.status === "running"
          ? tr("翻译中 {done}/{total}", { done: job.done, total: job.total || "?" })
          : job.note || brief.textContent;
    }
    const note = v.body.querySelector(".tr-note");
    const noteText = job.status === "running" ? trNote(job) : "";
    if (note) {
      note.textContent = noteText;
      note.setAttribute("title", noteText);
      (note as HTMLElement).hidden = !noteText;
    }
    const fill = v.body.querySelector<HTMLElement>(".tr-prog-fill");
    if (fill && job.total) fill.style.width = `${Math.round((job.done / job.total) * 100)}%`;
    const elapsed = v.body.querySelector(".tr-elapsed");
    if (elapsed) elapsed.textContent = trElapsed(job);
    // 队尾那句「还差几节 · 正在翻几块」也要跟着走，不然它停在起飞时那一刻的样子。
    const pending = v.body.querySelector(".tr-pending-head");
    if (pending && job.total) {
      const left = Math.max(0, job.total - (t.doc?.sections.length ?? 0));
      pending.textContent = trPendingHead(left, job.inflight ?? 0);
    }
  }

  /** 重画时保住滚动位置：每翻完一节都会重画一遍。 */
  private repaintKeepScroll(v: Viewer): void {
    const y = v.body.scrollTop;
    this.host.paintViewer();
    v.body.scrollTop = y;
  }

  private async refreshTr(v: Viewer): Promise<void> {
    const info = v.info;
    const t = v.tr;
    if (!info || !t) return;
    try {
      const res = await api.trDoc(v.sessionId, info.abs, t.lang);
      if (this.host.viewer !== v || v.tr !== t) return;
      t.doc = res.doc;
      t.stale = res.stale;
      if (res.job) t.job = res.job;
    } catch {
      /* 下一轮再试 */
    }
    if (v.pane === "translate") this.repaintKeepScroll(v);
  }

  /** 改译文只写缓存（`out`），不碰原文 —— 写回原文是另一颗按钮。 */
  private async saveTr(v: Viewer, text: string): Promise<void> {
    const info = v.info;
    const t = v.tr;
    if (!info || !t) return;
    t.busy = true;
    this.host.paintViewer();
    try {
      const { doc } = await api.trSave(v.sessionId, { path: info.abs, lang: t.lang, text });
      if (this.host.viewer !== v || v.tr !== t) return;
      t.doc = doc;
      t.draft = null;
      t.dirty = false;
      t.editing = false;
      t.error = "";
      t.msg = tr("译文已保存（只改缓存，原文没动）");
    } catch (err: any) {
      if (this.host.viewer !== v || v.tr !== t) return;
      t.error = errText(err);
      t.busy = false;
      this.host.paintViewer();
      return;
    }
    t.busy = false;
    this.host.paintViewer();
  }

  /** 同步回原文：先让桥算一遍（调模型把改动折回去），再把差异给人确认。 */
  private async syncTr(v: Viewer): Promise<void> {
    const info = v.info;
    const t = v.tr;
    if (!info || !t?.doc || t.busy) return;
    t.busy = true;
    t.error = "";
    t.msg = tr("正在把改动折回原文…");
    this.host.paintViewer();
    try {
      const res = await api.trSync(v.sessionId, {
        path: info.abs,
        lang: t.lang,
        provider: t.doc.provider,
        model: t.doc.model,
      });
      if (this.host.viewer !== v || v.tr !== t) return;
      t.busy = false;
      t.msg = "";
      this.host.paintViewer();
      // dialog-geom: 不装抓手 —— 窗由 review-sheet 自己接（这里只是把它挂上去）
      openSyncReview(
        res,
        info.abs,
        () => void this.applyTr(v, res.id),
        (node) => this.host.overlay(node),
      );
    } catch (err: any) {
      if (this.host.viewer !== v || v.tr !== t) return;
      t.busy = false;
      t.msg = "";
      t.error = errText(err);
      this.host.paintViewer();
    }
  }

  private async applyTr(v: Viewer, id: string): Promise<void> {
    const t = v.tr;
    try {
      const res = await api.trApply(id);
      if (this.host.viewer !== v || !t) return;
      t.error = "";
      t.msg = tr("已写回原文，备份在 {p1}", { p1: res.backup });
      if (v.info) v.info = { ...v.info, mtime: res.mtime, size: res.size };
      // 原文变了：预览正文重新读一遍，译文缓存跟着重算 stale。
      v.text = null;
      await this.host.loadViewerText();
      await this.refreshTr(v);
    } catch (err: any) {
      if (this.host.viewer !== v || !t) return;
      t.error = errText(err);
      this.host.paintViewer();
    }
  }

  /** D91: one switch for both channels; the page in front never gets pinged anyway. */
  /** D245: 记住翻译用的模型（存在桥的状态目录里，不进 settings.json）。 */
  rememberTrModel(model: string): void {
    if (!model) return;
    this.host.trModelPref = model;
    void api
      .trPrefs(model)
      .then((res) => {
        this.host.trModelPref = res.prefs.model;
        this.host.trDefaultModel = res.defaultModel;
      })
      .catch(() => {
        /* 记不住不影响这一次翻译 */
      });
  }
}
