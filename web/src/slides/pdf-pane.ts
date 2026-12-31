/**
 * 「纸面对照」面板（D658）：保留 D209 的 PDF 轮询/iframe 逻辑，嵌在工作台中央。
 *
 * 引擎链在桥端已改为 PowerPoint → LibreOffice 两级；两者都没有时给出明确说明，
 * 并保留「用本机程序打开」出口，左侧自绘页照常可用。
 */
import { slidesApi } from "./api.ts";
import { errText, tr } from "../i18n/index.ts";

export interface PdfPaneOpts {
  token: string;
  name: string;
  engine: boolean;
  onOpenLocal: () => void;
}

const POLL_MS = 1500;
const DEADLINE_MS = 190_000;

export class PdfPane {
  readonly el: HTMLElement;
  private readonly opts: PdfPaneOpts;
  private msg: HTMLElement;
  private frame: HTMLIFrameElement | null = null;
  private timer = 0;
  private deadline = 0;
  private started = false;
  private closed = false;

  constructor(opts: PdfPaneOpts) {
    this.opts = opts;
    this.el = document.createElement("div");
    this.el.className = "sls-paper-pane";
    this.msg = document.createElement("div");
    this.msg.className = "sls-paper-msg";
    this.el.append(this.msg);
  }

  show(): void {
    if (this.started || this.closed) return;
    this.started = true;
    if (!this.opts.engine) {
      this.renderUnavailable();
      return;
    }
    this.renderWaiting();
    void this.request(false);
  }

  private async request(retry: boolean): Promise<void> {
    window.clearTimeout(this.timer);
    this.renderWaiting();
    try {
      const res = await slidesApi.pdf(this.opts.token, retry);
      if (this.closed) return;
      if (res.status === "ready") {
        this.renderFrame(res.id);
        return;
      }
      if (res.status === "failed") {
        const msg = res.error ?? "";
        this.renderError(msg.length ? msg : tr("转换没有成功"), true);
        return;
      }
    } catch (err: unknown) {
      if (this.closed) return;
      const code = (err as { code?: string })?.code;
      if (code === "slides_pdf_powerpoint") {
        this.renderUnavailable();
        return;
      }
      this.renderError(errText(err), true);
      return;
    }
    if (!this.deadline) this.deadline = Date.now() + DEADLINE_MS;
    if (Date.now() > this.deadline) {
      this.renderError(tr("纸面对照转换超时"), true);
      return;
    }
    this.timer = window.setTimeout(() => void this.request(false), POLL_MS);
  }

  private renderFrame(id: string): void {
    this.msg.hidden = true;
    this.msg.replaceChildren();
    if (!this.frame) {
      // 不放 sandbox：浏览器内建 PDF 查看器需要它自己的 origin（D166 的同一个理由）。
      const f = document.createElement("iframe");
      f.className = "sld-frame";
      f.title = this.opts.name;
      this.frame = f;
      this.el.append(f);
    }
    const src = slidesApi.pdfUrl(id, this.opts.token);
    if (this.frame.getAttribute("src") !== src) this.frame.setAttribute("src", src);
  }

  private renderWaiting(): void {
    this.frame?.remove();
    this.frame = null;
    this.msg.hidden = false;
    const line = document.createElement("div");
    line.textContent = tr("正在把这份演示文稿转成纸面对照页面…");
    const hint = document.createElement("div");
    hint.textContent = tr("第一次打开要等几秒，之后直接读缓存");
    this.msg.replaceChildren(line, hint);
  }

  private btn(label: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "sls-paper-btn";
    b.textContent = label;
    b.onclick = onClick;
    return b;
  }

  private renderUnavailable(): void {
    window.clearTimeout(this.timer);
    this.frame?.remove();
    this.frame = null;
    this.msg.hidden = false;
    const line = document.createElement("div");
    line.textContent = tr(
      "这台机器没有检测到 PowerPoint 或 LibreOffice，纸面对照不可用；左侧自绘页可以直接看，也可以用本机程序打开。",
    );
    const acts = document.createElement("div");
    acts.className = "sls-paper-acts";
    acts.append(this.btn(tr("用本机程序打开"), () => this.opts.onOpenLocal()));
    this.msg.replaceChildren(line, acts);
  }

  private renderError(text: string, retry: boolean): void {
    window.clearTimeout(this.timer);
    this.frame?.remove();
    this.frame = null;
    this.msg.hidden = false;
    const line = document.createElement("div");
    line.textContent = text;
    const acts = document.createElement("div");
    acts.className = "sls-paper-acts";
    if (retry) {
      acts.append(
        this.btn(tr("重试"), () => {
          this.deadline = 0;
          void this.request(true);
        }),
      );
    }
    acts.append(this.btn(tr("用本机程序打开"), () => this.opts.onOpenLocal()));
    this.msg.replaceChildren(line, acts);
  }

  destroy(): void {
    this.closed = true;
    window.clearTimeout(this.timer);
    this.frame?.remove();
    this.frame = null;
  }
}
