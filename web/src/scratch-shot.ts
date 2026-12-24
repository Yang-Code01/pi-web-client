/**
 * 截屏问的设置小 dialog（#1111，原型选 A「顶栏锚定浮层」）。
 *
 * 住在随手问里：顶栏一颗「截屏自动提问」小按钮打开；内容是开启开关（默认关）、助手状态胶囊、
 * 热键录制器、默认提示词与「试一下」。所有状态由桥的 `scratch.shot` 快照驱动，
 * 页面只负责呈现与把改动发回去；暂停时的待发截图在随手问输入区上方画一条待发带。
 *
 * 帧：
 * - 下行：`scratch.shot` 快照 / `scratch.shot.ask` 截完图了（把随手问抽屉打开）/ `scratch.shot.error` 校验错误；
 * - 上行：`scratch.shot.get` / `scratch.shot.set` / `scratch.shot.test`。
 */
import "./scratch-shot.css";
import "./shot-prompt-list.css";
import { ShotPromptListBlock } from "./shot-prompt-list.ts";
import { createEl as el } from "./chat.ts";
import { icon } from "./icons.ts";
import { pushEscLayer } from "./modal.ts";
import { setKeyCaptureActive } from "./key-capture.ts";
import { tr } from "./i18n/index.ts";
import {
  DEFAULT_HOTKEY,
  MAX_PROMPT_LENGTH,
  hotkeyCandidates,
  hotkeyRecordLive,
  initialHotkeyRecord,
  normalizePrompt,
  parseScratchShotConfig,
  reduceHotkeyRecord,
  type HotkeyFailure,
  type HotkeyRecordState,
  type PromptFailure,
  type ScratchShotImage,
  type ScratchShotPendingView,
  type ScratchShotSnapshot,
  type ScratchShotStatus,
} from "../../bridge/src/scratch-shot-protocol.ts";

export interface ScratchShotHost {
  send(msg: unknown): void;
  /** 打开随手问抽屉（必要时首次建它，顺带把它的面板画出来）。 */
  openScratch(): void;
  /** 随手问的面板节点；还没建出来时是 null。 */
  sheet(): HTMLElement | null;
}

interface ShotFrame {
  type?: unknown;
  config?: unknown;
  platformSupported?: unknown;
  status?: unknown;
  pending?: unknown;
  field?: unknown;
  code?: unknown;
  queued?: unknown;
  paused?: unknown;
}

type FieldError = { field: "hotkey"; code: HotkeyFailure } | { field: "prompt" | "prompts"; code: PromptFailure };

interface DialogEls {
  root: HTMLDivElement;
  pill: HTMLElement;
  pillText: HTMLElement;
  switchBtn: HTMLButtonElement;
  switchSub: HTMLElement;
  recLine: HTMLElement;
  hotkeyErr: HTMLElement;
  hotkeyInfo: HTMLElement;
  prompt: HTMLTextAreaElement;
  promptCount: HTMLElement;
  promptErr: HTMLElement;
  notice: HTMLElement;
  tryBtn: HTMLButtonElement;
  tryMsg: HTMLElement;
  pickBlock: ShotPromptListBlock;
}

interface NoticeModel {
  tone: "danger" | "warn" | "info";
  text: string;
}

function asRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

function parseStatus(raw: unknown): ScratchShotStatus {
  const rec = asRecord(raw);
  const state = rec.state === "starting" || rec.state === "running" || rec.state === "error" ? rec.state : "off";
  return {
    state,
    actualHotkey: typeof rec.actualHotkey === "string" && rec.actualHotkey ? rec.actualHotkey : null,
    error: typeof rec.error === "string" ? rec.error : "",
  };
}

function parseImage(raw: unknown): ScratchShotImage | null {
  const rec = asRecord(raw);
  if (typeof rec.data !== "string" || !rec.data) return null;
  if (typeof rec.mimeType !== "string" || !rec.mimeType) return null;
  return { data: rec.data, mimeType: rec.mimeType };
}

function parsePending(raw: unknown): ScratchShotPendingView[] {
  if (!Array.isArray(raw)) return [];
  const out: ScratchShotPendingView[] = [];
  for (const entry of raw) {
    const rec = asRecord(entry);
    if (typeof rec.id !== "string" || !rec.id) continue;
    const images: ScratchShotImage[] = [];
    if (Array.isArray(rec.images)) {
      for (const image of rec.images) {
        const parsed = parseImage(image);
        if (parsed) images.push(parsed);
      }
    }
    out.push({ id: rec.id, text: typeof rec.text === "string" ? rec.text : "", images });
  }
  return out;
}

function snapshotFromFrame(frame: ShotFrame): ScratchShotSnapshot {
  return {
    config: parseScratchShotConfig(frame.config),
    platformSupported: frame.platformSupported === true,
    status: parseStatus(frame.status),
    pending: parsePending(frame.pending),
  };
}

const HOTKEY_FAILURES: readonly HotkeyFailure[] = ["empty", "format", "modifier", "key", "single-key", "reserved"];

function toHotkeyFailure(raw: unknown): HotkeyFailure {
  return HOTKEY_FAILURES.find((code) => code === raw) ?? "format";
}

function toPromptFailure(raw: unknown): PromptFailure {
  if (raw === "too-long") return "too-long";
  return raw === "too-many" ? "too-many" : "empty";
}

function hotkeyErrorText(code: HotkeyFailure): string {
  switch (code) {
    case "empty":
      return tr("热键不能为空");
    case "modifier":
      return tr("热键必须包含至少一个修饰键");
    case "key":
      return tr("热键还需要一个主键");
    case "single-key":
      return tr("热键只能有一个主键");
    case "reserved":
      return tr("这个组合是系统保留键，换一个");
    default:
      return tr("热键格式不对");
  }
}

function promptErrorText(code: PromptFailure): string {
  if (code === "too-long") return tr("提示词太长（最多 {p1} 字）", { p1: MAX_PROMPT_LENGTH });
  return tr("提示词不能为空");
}

function isFallback(snap: ScratchShotSnapshot | null): boolean {
  if (!snap || !snap.config.enabled || !snap.platformSupported) return false;
  if (snap.status.state !== "running") return false;
  const actual = snap.status.actualHotkey;
  return Boolean(actual && actual !== snap.config.hotkey);
}

function keycaps(combo: string): HTMLElement {
  const box = el("span", "ss-keycaps");
  const parts = combo.split("+").filter(Boolean);
  parts.forEach((part, index) => {
    if (index) box.append(el("span", "ss-ksep", "+"));
    box.append(el("kbd", "", part));
  });
  return box;
}

export class ScratchShot {
  private readonly host: ScratchShotHost;
  private readonly buttonEl: HTMLButtonElement;
  private readonly labelEl: HTMLElement;
  private snapshot: ScratchShotSnapshot | null = null;
  private dialog: DialogEls | null = null;
  private open = false;
  private escPop: (() => void) | null = null;
  private pendingEl: HTMLElement | null = null;
  private queuedEl: HTMLElement | null = null;
  private recording = false;
  private readonly recToken = Symbol("scratch-shot-rec");
  private recordLive = "";
  private recordError = "";
  private recordState: HotkeyRecordState = initialHotkeyRecord();
  private fieldError: FieldError | null = null;
  private tryTimer = 0;
  private queuedTimer = 0;
  private promptTimer = 0;
  private readonly pickBlock: ShotPromptListBlock;
  private promptDraft: string | null = null;
  private sentPromptDraft: string | null = null;
  private captureError = "";

  constructor(host: ScratchShotHost) {
    this.host = host;
    this.pickBlock = new ShotPromptListBlock({
      sendPatch: (patch) => this.host.send({ type: "scratch.shot.set", patch }),
    });
    this.labelEl = el("span", "ss-btn-label", tr("截屏自动提问"));
    this.buttonEl = el("button", "btn ghost small scratch-shot-btn");
    this.buttonEl.type = "button";
    this.buttonEl.title = tr("截屏问设置");
    this.buttonEl.append(icon("shot", { size: 14 }), this.labelEl);
    this.buttonEl.onclick = () => this.toggleDialog();
    window.addEventListener("keydown", (ev) => this.onRecordKey(ev, "down"), true);
    window.addEventListener("keyup", (ev) => this.onRecordKey(ev, "up"), true);
  }

  /** 挂进随手问顶栏的那颗小按钮。 */
  button(): HTMLButtonElement {
    return this.buttonEl;
  }

  /** 消费 `scratch.shot*` 帧；不是自己的返回 false。 */
  handle(raw: unknown): boolean {
    const msg = asRecord(raw) as ShotFrame;
    const type = typeof msg.type === "string" ? msg.type : "";
    if (type === "scratch.shot") {
      this.applySnapshot(snapshotFromFrame(msg));
      return true;
    }
    if (type === "scratch.shot.ask") {
      this.captureError = "";
      if (this.dialog) this.dialog.tryMsg.textContent = "";
      this.host.openScratch();
      this.paintPending();
      if (msg.queued === true && msg.paused !== true) this.showQueuedHint();
      return true;
    }
    if (type === "scratch.shot.error") {
      this.onShotError(msg);
      return true;
    }
    return false;
  }

  private onShotError(msg: ShotFrame): void {
    if (msg.field === "hotkey") {
      this.fieldError = { field: "hotkey", code: toHotkeyFailure(msg.code) };
    } else if (msg.field === "prompt" || msg.field === "prompts") {
      this.fieldError = { field: msg.field, code: toPromptFailure(msg.code) };
      if (msg.field === "prompt") this.sentPromptDraft = null;
      this.pickBlock.setError(msg.field === "prompts" && typeof msg.code === "string" ? msg.code : null);
    } else if (msg.field === "capture") {
      this.captureError = typeof msg.code === "string" && msg.code.trim() ? msg.code.trim() : tr("未知原因");
      window.clearTimeout(this.tryTimer);
      if (this.dialog) this.dialog.tryMsg.textContent = "";
    }
    this.paint();
  }

  /** 首次 hello / 重连：重新问桥一次，并处理 `?scratch=1` 深链。 */
  reconnect(): void {
    this.snapshot = null;
    this.fieldError = null;
    this.recording = false;
    this.recordLive = "";
    this.recordError = "";
    this.recordState = initialHotkeyRecord();
    this.promptDraft = null;
    this.sentPromptDraft = null;
    this.captureError = "";
    window.clearTimeout(this.tryTimer);
    window.clearTimeout(this.queuedTimer);
    if (this.queuedEl) this.queuedEl.hidden = true;
    window.clearTimeout(this.promptTimer);
    this.host.send({ type: "scratch.shot.get" });
    this.paint();
    const params = new URLSearchParams(location.search);
    if (!params.has("scratch")) return;
    this.host.openScratch();
    try {
      const url = new URL(location.href);
      url.searchParams.delete("scratch");
      history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    } catch {
      /* 不让改 URL 的壳：留着参数也无妨 */
    }
  }

  /** 随手问抽屉刚打开（可能比快照晚建）：把待发带挂进去并按最新快照画一遍。 */
  onScratchOpened(): void {
    this.paintPending();
  }

  /** 随手问抽屉收起：设置小 dialog 一起收起。 */
  onScratchClosed(): void {
    this.closeDialog();
  }

  /** 语言切了：重写按钮字，对话框按新语言重建（状态仍取自快照）。 */
  refreshLang(): void {
    this.buttonEl.title = tr("截屏问设置");
    this.labelEl.textContent = tr("截屏自动提问");
    this.recording = false;
    this.recordError = "";
    this.recordLive = "";
    this.recordState = initialHotkeyRecord();
    const wasOpen = this.open;
    this.escPop?.();
    this.escPop = null;
    this.dialog?.root.remove();
    this.dialog = null;
    this.open = false;
    if (wasOpen) this.openDialog();
    this.paintPending();
  }

  private applySnapshot(next: ScratchShotSnapshot): void {
    this.snapshot = next;
    if (this.promptDraft !== null && this.sentPromptDraft !== null && next.config.prompt === this.sentPromptDraft) {
      this.promptDraft = null;
      this.sentPromptDraft = null;
    }
    if (!next.platformSupported || !next.config.enabled) this.recording = false;
    this.paint();
  }

  private statusModel(): { tone: "ok" | "warn" | "danger" | "idle"; label: string } {
    const snap = this.snapshot;
    if (!snap) return { tone: "idle", label: tr("读取中") };
    if (!snap.platformSupported) return { tone: "idle", label: tr("仅 Windows") };
    if (!snap.config.enabled) return { tone: "idle", label: tr("已关闭") };
    if (snap.status.state === "error") return { tone: "danger", label: tr("启动失败") };
    if (snap.status.state === "running") {
      return isFallback(snap) ? { tone: "warn", label: tr("运行中 · 已回退") } : { tone: "ok", label: tr("运行中") };
    }
    if (snap.status.state === "starting") return { tone: "warn", label: tr("启动中") };
    return { tone: "idle", label: tr("已关闭") };
  }

  private noticeModel(): NoticeModel | null {
    const snap = this.snapshot;
    if (!snap) return null;
    if (!snap.platformSupported) {
      return { tone: "info", text: tr("截屏问首版只支持 Windows；macOS 暂缓，粘贴截图照旧可用。") };
    }
    if (snap.config.enabled && snap.status.state === "error") {
      return { tone: "danger", text: snap.status.error || tr("截屏助手启动失败") };
    }
    if (snap.config.enabled && this.captureError) {
      return { tone: "danger", text: tr("截屏失败：{p1}", { p1: this.captureError }) };
    }
    if (isFallback(snap) && snap.status.actualHotkey) {
      return {
        tone: "warn",
        text: tr("首选 {p1} 被占用，已回退到 {p2}", { p1: snap.config.hotkey, p2: snap.status.actualHotkey }),
      };
    }
    return null;
  }

  private fieldsEnabled(): boolean {
    const snap = this.snapshot;
    return Boolean(snap && snap.platformSupported && snap.config.enabled);
  }

  private toggleDialog(): void {
    if (this.open) this.closeDialog();
    else this.openDialog();
  }

  private openDialog(): void {
    if (!this.host.sheet()) this.host.openScratch();
    const sheet = this.host.sheet();
    if (!sheet) return;
    this.dialog ??= this.buildDialog();
    if (this.dialog.root.parentElement !== sheet) sheet.append(this.dialog.root);
    this.dialog.root.hidden = false;
    this.open = true;
    this.buttonEl.classList.add("on");
    this.escPop ??= pushEscLayer({ el: this.dialog.root, onEsc: () => this.closeDialog() });
    if (!this.snapshot) this.host.send({ type: "scratch.shot.get" });
    this.paint();
  }

  private closeDialog(): void {
    window.clearTimeout(this.promptTimer);
    if (this.promptDraft !== null) {
      const checked = normalizePrompt(this.promptDraft);
      this.promptDraft = null;
      if (checked.ok && checked.prompt !== this.snapshot?.config.prompt) {
        this.sentPromptDraft = checked.prompt;
        this.host.send({ type: "scratch.shot.set", patch: { prompt: checked.prompt } });
      }
    }
    this.recording = false;
    setKeyCaptureActive(this.recToken, false);
    this.recordError = "";
    this.recordLive = "";
    this.recordState = initialHotkeyRecord();
    this.open = false;
    this.buttonEl.classList.remove("on");
    if (this.dialog) this.dialog.root.hidden = true;
    this.escPop?.();
    this.escPop = null;
  }

  private paint(): void {
    setKeyCaptureActive(this.recToken, this.recording);
    const dlg = this.dialog;
    this.paintPending();
    if (!dlg) return;
    const snap = this.snapshot;
    const model = this.statusModel();
    dlg.pill.className = `ss-pill ${model.tone}`;
    dlg.pillText.textContent = model.label;
    const supported = snap?.platformSupported === true;
    const enabled = supported && snap?.config.enabled === true;
    dlg.switchBtn.classList.toggle("on", enabled);
    dlg.switchBtn.disabled = !supported;
    dlg.switchBtn.setAttribute("aria-checked", String(enabled));
    dlg.switchSub.textContent = supported ? tr("关闭时不启动助手、不注册热键") : tr("当前平台暂不支持");
    this.paintRecordLine(dlg);
    dlg.pickBlock.paint(snap?.config, enabled);
    dlg.prompt.disabled = !enabled;
    dlg.prompt.value = this.promptDraft ?? snap?.config.prompt ?? "";
    dlg.promptCount.textContent = tr("{p1} 字", { p1: dlg.prompt.value.length });
    this.paintErrors(dlg);
    const notice = this.noticeModel();
    dlg.notice.hidden = !notice;
    dlg.notice.className = `ss-notice${notice ? ` ${notice.tone}` : ""}`;
    dlg.notice.textContent = notice?.text ?? "";
    const disabledReason = this.tryDisabledReason();
    dlg.tryBtn.disabled = Boolean(disabledReason);
    dlg.tryBtn.title = disabledReason || this.tryStatusHint();
  }

  private tryDisabledReason(): string {
    const snap = this.snapshot;
    if (!snap) return tr("读取中");
    if (!snap.platformSupported) return tr("当前平台暂不支持");
    if (!snap.config.enabled) return tr("先开启截屏问");
    return "";
  }

  private tryStatusHint(): string {
    const state = this.snapshot?.status.state;
    if (state === "error") return tr("助手启动失败，点「试一下」重试");
    if (state === "starting") return tr("助手正在启动…");
    return "";
  }

  private paintRecordLine(dlg: DialogEls): void {
    const snap = this.snapshot;
    dlg.recLine.replaceChildren();
    if (this.recording) {
      dlg.recLine.append(el("span", "ss-rec-box", tr("等你按下组合键…")));
      if (this.recordLive) dlg.recLine.append(keycaps(this.recordLive));
      const cancel = el("button", "btn small ghost ss-rec-btn", tr("取消（Esc）"));
      cancel.type = "button";
      cancel.onclick = () => this.cancelRecording();
      dlg.recLine.append(cancel);
    } else {
      dlg.recLine.append(keycaps(snap?.config.hotkey ?? ""));
      const rec = el("button", "btn small ss-rec-btn", tr("录制"));
      rec.type = "button";
      rec.disabled = !this.fieldsEnabled();
      rec.onclick = () => this.startRecording();
      dlg.recLine.append(rec);
    }
  }

  private paintErrors(dlg: DialogEls): void {
    this.paintHotkeyError(dlg);
    const fallbacks = hotkeyCandidates(this.snapshot?.config.hotkey ?? DEFAULT_HOTKEY).slice(1);
    dlg.hotkeyInfo.textContent = tr("撞键回退顺序：{p1} · 改完立即重注册", {
      p1: fallbacks.join(" → "),
    });
    const promptErr = this.fieldError?.field === "prompt" ? promptErrorText(this.fieldError.code) : "";
    dlg.promptErr.hidden = !promptErr;
    dlg.promptErr.textContent = promptErr;
  }

  private paintHotkeyError(dlg: DialogEls): void {
    const snap = this.snapshot;
    const fieldErr = this.fieldError?.field === "hotkey" ? hotkeyErrorText(this.fieldError.code) : "";
    const recError = fieldErr || this.recordError;
    const actual = snap?.status.actualHotkey;
    const fallback = isFallback(snap);
    if (!recError && !fallback) {
      dlg.hotkeyErr.hidden = true;
      dlg.hotkeyErr.textContent = "";
      return;
    }
    dlg.hotkeyErr.hidden = false;
    if (recError) {
      dlg.hotkeyErr.className = "ss-hint danger";
      dlg.hotkeyErr.textContent = recError;
      return;
    }
    dlg.hotkeyErr.className = "ss-hint warn";
    dlg.hotkeyErr.textContent = tr("实际生效 {p1}（首选键被占用）", { p1: actual ?? "" });
  }

  private buildDialog(): DialogEls {
    const root = el("div", "scratch-shot-pop");
    root.hidden = true;
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-label", tr("截屏问设置"));

    const head = el("div", "ss-head");
    const title = el("div", "ss-title", tr("截屏问"));
    const pill = el("span", "ss-pill idle");
    const pillText = el("span", "ss-pill-text", "");
    pill.append(el("i", "ss-dot"), pillText);
    const grow = el("span", "ss-grow");
    const close = el("button", "ss-x", "×");
    close.type = "button";
    close.title = tr("关闭");
    close.setAttribute("aria-label", tr("关闭"));
    close.onclick = () => this.closeDialog();
    head.append(title, pill, grow, close);

    const lead = el("div", "ss-lead", tr("在任意应用里按热键框选屏幕，自动带图发进随手问。"));
    const body = el("div", "ss-body");

    const switchRow = el("div", "ss-switch-row");
    const switchText = el("span", "ss-switch-text");
    switchText.append(el("b", "", tr("开启截屏问")));
    const switchSub = el("small", "", tr("关闭时不启动助手、不注册热键"));
    switchText.append(switchSub);
    const switchBtn = el("button", "ss-switch");
    switchBtn.type = "button";
    switchBtn.setAttribute("role", "switch");
    switchBtn.append(el("span", "ss-knob"));
    switchBtn.onclick = () => this.toggleEnabled();
    switchRow.append(switchText, switchBtn);
    body.append(switchRow);

    const hotkeyRow = el("div", "ss-row");
    const hotkeyValue = el("div", "ss-val");
    const recLine = el("div", "ss-rec-line");
    const hotkeyErr = el("div", "ss-hint danger");
    hotkeyErr.hidden = true;
    const hotkeyInfo = el("div", "ss-hint");
    hotkeyValue.append(recLine, hotkeyErr, hotkeyInfo);
    hotkeyRow.append(el("span", "ss-label", tr("热键")), hotkeyValue);
    body.append(hotkeyRow);

    const promptRow = el("div", "ss-row ss-row-col");
    const labelRow = el("div", "ss-label-row");
    const promptCount = el("span", "ss-count", "");
    labelRow.append(el("span", "ss-label", tr("默认提示词")), promptCount);
    const prompt = el("textarea", "ss-prompt-input");
    prompt.rows = 2;
    prompt.spellcheck = false;
    prompt.oninput = () => this.onPromptInput(prompt);
    const promptErr = el("div", "ss-hint danger");
    promptErr.hidden = true;
    promptRow.append(labelRow, prompt, promptErr, el("div", "ss-hint", tr("改后只影响之后的新截图")));
    body.append(promptRow, this.pickBlock.root);

    const notice = el("div", "ss-notice info");
    notice.hidden = true;
    body.append(notice);

    const foot = el("div", "ss-foot");
    const tryBtn = el("button", "btn small ss-try", tr("试一下"));
    tryBtn.type = "button";
    tryBtn.onclick = () => this.onTry();
    const tryMsg = el("span", "ss-try-msg", "");
    foot.append(tryBtn, tryMsg, el("span", "ss-hint", tr("Esc 关闭")));
    root.append(head, lead, body, foot);
    return {
      root,
      pill,
      pillText,
      switchBtn,
      switchSub,
      recLine,
      hotkeyErr,
      hotkeyInfo,
      prompt,
      promptCount,
      promptErr,
      notice,
      tryBtn,
      tryMsg,
      pickBlock: this.pickBlock,
    };
  }

  private toggleEnabled(): void {
    const snap = this.snapshot;
    if (!snap?.platformSupported) return;
    const next = !snap.config.enabled;
    this.captureError = "";
    snap.config.enabled = next;
    this.fieldError = null;
    if (!next) this.recording = false;
    this.host.send({ type: "scratch.shot.set", patch: { enabled: next } });
    this.paint();
  }

  private startRecording(): void {
    if (!this.fieldsEnabled()) return;
    this.recording = true;
    this.recordError = "";
    this.recordLive = "";
    this.recordState = initialHotkeyRecord();
    this.fieldError = null;
    this.paint();
  }

  private cancelRecording(): void {
    this.recording = false;
    this.recordError = "";
    this.recordLive = "";
    this.recordState = initialHotkeyRecord();
    this.paint();
  }

  private onRecordKey(ev: KeyboardEvent, kind: "down" | "up"): void {
    if (!this.recording) return;
    ev.preventDefault();
    // 监听挂在 window capture：主界面快捷键（Ctrl+, 设置、Ctrl+K 搜索…）也挂在 window capture，
    // 同目标上的 stopPropagation 拦不住它们（会边录热键边弹出设置窗），必须用 stopImmediatePropagation。
    ev.stopImmediatePropagation();
    if (kind === "down" && ev.key === "Escape") {
      this.cancelRecording();
      return;
    }
    const step = reduceHotkeyRecord(this.recordState, {
      kind,
      key: ev.key,
      id: ev.code || ev.key,
      ctrlKey: ev.ctrlKey,
      altKey: ev.altKey,
      shiftKey: ev.shiftKey,
      metaKey: ev.metaKey,
      repeat: ev.repeat,
    });
    this.recordState = step.state;
    if (step.submit) {
      this.recording = false;
      this.recordLive = "";
      this.recordError = "";
      this.fieldError = null;
      if (this.snapshot) this.snapshot.config.hotkey = step.submit;
      this.host.send({ type: "scratch.shot.set", patch: { hotkey: step.submit } });
    } else {
      this.recordLive = hotkeyRecordLive(step.state);
      this.recordError = step.state.error ? hotkeyErrorText(step.state.error) : "";
    }
    this.paint();
  }

  private onPromptInput(prompt: HTMLTextAreaElement): void {
    this.promptDraft = prompt.value;
    if (this.fieldError?.field === "prompt") {
      this.fieldError = null;
      this.paint();
    } else if (this.dialog) {
      this.dialog.promptCount.textContent = tr("{p1} 字", { p1: prompt.value.length });
    }
    window.clearTimeout(this.promptTimer);
    this.promptTimer = window.setTimeout(() => {
      const draft = this.promptDraft;
      if (draft === null) return;
      const checked = normalizePrompt(draft);
      if (!checked.ok) {
        this.fieldError = { field: "prompt", code: checked.code };
        this.paint();
        return;
      }
      this.sentPromptDraft = checked.prompt;
      this.host.send({ type: "scratch.shot.set", patch: { prompt: draft } });
    }, 350);
  }

  private onTry(): void {
    if (!this.fieldsEnabled()) return;
    this.captureError = "";
    this.host.send({ type: "scratch.shot.test" });
    const dlg = this.dialog;
    if (!dlg) return;
    dlg.tryMsg.textContent = tr("已触发截屏，等待你框选屏幕区域…");
    window.clearTimeout(this.tryTimer);
    this.tryTimer = window.setTimeout(() => {
      if (this.dialog === dlg) dlg.tryMsg.textContent = "";
    }, 4000);
  }

  private ensureQueuedEl(): HTMLElement | null {
    const sheet = this.host.sheet();
    if (!sheet) return null;
    if (this.queuedEl?.parentElement === sheet && this.queuedEl.isConnected) return this.queuedEl;
    if (!this.queuedEl) {
      this.queuedEl = el("div", "scratch-shot-queued");
      this.queuedEl.hidden = true;
    }
    const before = this.pendingEl?.parentElement === sheet ? this.pendingEl : sheet.querySelector(".scratch-foot");
    if (before?.parentElement === sheet) sheet.insertBefore(this.queuedEl, before);
    else sheet.append(this.queuedEl);
    return this.queuedEl;
  }

  private showQueuedHint(): void {
    const box = this.ensureQueuedEl();
    if (!box) return;
    box.hidden = false;
    box.textContent = tr("随手问正在回答上一轮，已排队，等这一轮结束自动发出。");
    window.clearTimeout(this.queuedTimer);
    this.queuedTimer = window.setTimeout(() => {
      if (this.queuedEl === box) box.hidden = true;
    }, 8000);
  }

  private ensurePendingEl(): HTMLElement | null {
    const sheet = this.host.sheet();
    if (!sheet) return null;
    if (this.pendingEl?.parentElement === sheet && this.pendingEl.isConnected) return this.pendingEl;
    if (!this.pendingEl) {
      this.pendingEl = el("div", "scratch-shot-pending");
      this.pendingEl.hidden = true;
    }
    const foot = sheet.querySelector(".scratch-foot");
    if (foot?.parentElement === sheet) sheet.insertBefore(this.pendingEl, foot);
    else sheet.append(this.pendingEl);
    return this.pendingEl;
  }

  private paintPending(): void {
    const pending = this.snapshot?.pending ?? [];
    const box = this.ensurePendingEl();
    if (!box) return;
    box.hidden = pending.length === 0;
    box.replaceChildren();
    if (!pending.length) return;
    const thumbs = el("div", "ss-pending-thumbs");
    let stamped = 0;
    for (const item of pending) {
      for (const image of item.images) {
        if (stamped >= 4) break;
        stamped += 1;
        const img = el("img", "ss-pending-thumb");
        img.src = `data:${image.mimeType};base64,${image.data}`;
        img.alt = tr("待发截图 {p1}", { p1: stamped });
        thumbs.append(img);
      }
    }
    const shots = pending.reduce((sum, item) => sum + item.images.length, 0) || pending.length;
    box.append(
      thumbs,
      el("span", "ss-pending-text", tr("已暂停：有 {p1} 张截图待发，点「开始」后发送", { p1: shots })),
    );
  }
}
