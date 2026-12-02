/**
 * `/share` 与 `/bug` 两张小表：选通道、发出去、看进度，以及桥回来的 `share.*` / `bug.*` 帧。
 *
 * 从 app.ts 拆出（docs/PLAN-app-split.md 第 3 阶段）。只搬代码不改逻辑：对 App 的依赖都在 `ShareSheetHost` 里。
 */
import { ChatView, createEl as el } from "./chat.ts";
import { errText, tr } from "./i18n/index.ts";
import { attachWindowGeom } from "./dialoggeom.ts";
import { type SurfaceKind, type SurfaceOpts } from "./modal.ts";
import { type SheetKind } from "./sheet-host.ts";
import { type ServerFrameType } from "./frames.ts";

export interface ShareSheetHost {
  send(msg: unknown): void;
  act: (run: () => void) => void;
  readonly chat: ChatView;
  closeSheet: () => void;
  readonly currentId: string | null;
  overlay: (node: HTMLElement, kind?: SurfaceKind, opts?: SurfaceOpts) => void;
  setSheet: (back: HTMLElement) => void;
  readonly sheet: HTMLElement | null;
  sheetKind: SheetKind | null;
}

export class ShareSheet {
  private readonly host: ShareSheetHost;

  constructor(host: ShareSheetHost) {
    this.host = host;
  }

  // ---------------------------------------------------------------- /share /bug (#38)
  private flash(text: string, bad = false): void {
    const note = this.host.sheet?.querySelector<HTMLElement>(".share-note");
    if (note) {
      note.textContent = text;
      note.classList.toggle("bad", bad);
      if (bad) this.host.sheet?.querySelectorAll<HTMLButtonElement>(".share-go").forEach((b) => (b.disabled = false));
    } else if (text) this.host.chat.add({ id: `n:${Date.now()}`, kind: "notice", text, level: bad ? "error" : "info" });
  }

  private sheet(id: "share" | "bug", title: string): { back: HTMLElement; sheet: HTMLElement; body: HTMLElement } {
    this.host.closeSheet();
    this.host.sheetKind = "share";
    const back = el("div", "sheet-back");
    const sheet = el("div", "sheet settings-sheet share-sheet");
    const head = el("div", "sheet-head");
    head.append(el("div", "sheet-title", title));
    const close = el("button", "btn ghost", tr("取消"));
    close.onclick = () => this.host.closeSheet();
    head.append(close);
    const body = el("div", "settings-body");
    sheet.append(head, el("div", "settings-tabs"), el("div", "settings-note share-note"), body);
    back.append(sheet);
    // dialog-geom-ids: share bug
    attachWindowGeom(id, { back, panel: sheet, min: [520, 380] });
    this.host.overlay(back, "window", { enter: "drawer" });
    this.host.setSheet(back);
    return { back, sheet, body };
  }

  /** `/share`: pi's own order — Radius when logged in (or required by settings), else a private gist. */
  openShare(): void {
    const sessionId = this.host.currentId;
    if (!sessionId) return;
    const { body } = this.sheet("share", tr("分享会话（/share）"));
    body.append(
      el(
        "div",
        "settings-hint",
        tr(
          "会把这个会话（当前分支）上传出这台电脑，然后给你一个查看链接。会话里可能有你的提示词、工具参数、命令输出、读过的文件内容，以及对话里出现过的凭据——先确认里面没有不该给别人看的东西。",
        ),
      ),
      el(
        "div",
        "settings-hint",
        tr(
          "去向和终端的 /share 一样：登录了 Radius 就传到 Radius（组织内可见），否则用 GitHub CLI 建一个私有 gist（要先 gh auth login）。设置里的 sessionShareDestination 可以强制其中一种。",
        ),
      ),
    );
    const go = el("button", "btn primary share-go", tr("确认上传并生成链接")) as HTMLButtonElement;
    go.onclick = () => {
      go.disabled = true;
      this.flash(tr("准备中…"));
      this.host.act(() => this.host.send({ type: "share", sessionId }));
    };
    const foot = el("div", "settings-foot");
    foot.append(el("span", "spacer"), go);
    body.append(foot);
  }

  /** `/bug`: what pi's report contains (settings redacted, no keys); upload or zip. */
  openBug(hint: string): void {
    const sessionId = this.host.currentId;
    if (!sessionId) return;
    const { body } = this.sheet("bug", tr("给 pi 开发者报告 bug（/bug）"));
    body.append(
      el(
        "div",
        "settings-hint",
        tr(
          "报告会发给 pi 的开发者（Earendil），不公开。里面有 pi 版本、操作系统、这个会话用的模型和 provider 配置（不含 API key）、设置（敏感字段已去掉），以及这个会话里 provider 报过的错。",
        ),
      ),
    );
    const desc = el("textarea", "settings-json") as HTMLTextAreaElement;
    desc.style.minHeight = "110px";
    desc.placeholder = tr("出了什么问题？（可选）");
    desc.value = hint;
    body.append(desc);
    const wrap = el("label", "ns-adv-flag");
    const include = el("input") as HTMLInputElement;
    include.type = "checkbox";
    wrap.append(
      include,
      el("span", "", tr("附上这个会话的完整记录（你的消息、模型输出、工具调用和结果，包括读过的文件内容和命令输出）")),
    );
    body.append(wrap);
    body.append(
      el(
        "div",
        "settings-hint",
        tr("和终端相比少两样：不能让模型写摘要，报告里也不列出加载的扩展（网页这边拿不到运行中的会话对象）。"),
      ),
    );
    const foot = el("div", "settings-foot");
    const send = (delivery: "upload" | "zip") => {
      for (const b of foot.querySelectorAll<HTMLButtonElement>("button")) b.disabled = true;
      this.flash(delivery === "upload" ? tr("上传中…") : tr("打包中…"));
      this.host.act(() =>
        this.host.send({ type: "bug", sessionId, hint: desc.value.trim(), includeSession: include.checked, delivery }),
      );
    };
    const zip = el("button", "btn share-go", tr("导出 zip（自己看过再发）")) as HTMLButtonElement;
    zip.onclick = () => send("zip");
    const up = el("button", "btn primary share-go", tr("上传给 pi 开发者")) as HTMLButtonElement;
    up.onclick = () => send("upload");
    foot.append(el("span", "spacer"), zip, up);
    body.append(foot);
  }

  /** `share.*` / `bug.*`：进度一句话，完成后关表、在对话里留一条通知。 */
  handleMsg(msg: any): boolean {
    switch (msg.type as ServerFrameType) {
      case "share.progress":
      case "bug.progress":
        this.flash(String(msg.text ?? ""));
        break;
      case "share.done": {
        if (msg.error) {
          this.flash(tr("没有分享成功：{p1}", { p1: errText(msg) }), true);
          break;
        }
        this.host.closeSheet();
        const via = msg.via === "radius" ? tr("Radius（组织内可见）") : tr("私有 GitHub gist");
        this.host.chat.add({
          id: `n:${Date.now()}`,
          kind: "notice",
          text: tr("已分享到{p1}：{p2}{p3}", {
            p1: via,
            p2: msg.url,
            p3: msg.gistUrl ? `（gist：${msg.gistUrl}）` : "",
          }),
          level: "info",
        });
        void navigator.clipboard?.writeText(String(msg.url)).catch(() => {});
        window.open(String(msg.url), "_blank", "noopener");
        break;
      }
      case "bug.done": {
        if (msg.error) {
          this.flash(tr("没有提交成功：{p1}", { p1: errText(msg) }), true);
          break;
        }
        this.host.closeSheet();
        if (msg.download) {
          const a = document.createElement("a");
          a.href = String(msg.download);
          a.download = "";
          a.click();
        }
        this.host.chat.add({
          id: `n:${Date.now()}`,
          kind: "notice",
          text:
            msg.delivery === "upload"
              ? tr("bug 报告已上传给 pi 开发者，报告 ID：{p1}", { p1: msg.id })
              : tr("bug 报告已导出成 zip 并开始下载，报告 ID：{p1}", { p1: msg.id }),
          level: "info",
        });
        break;
      }
      default:
        return false;
    }
    return true;
  }
}
