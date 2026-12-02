/**
 * 设置 →「扩展」页最上面那一行「pi 本体」（#49）：当前版本、最新版、「更新 pi」按钮与确认框，
 * 更新走的是和扩展操作同一个 picli 控制台。
 *
 * 从 app.ts 拆出（docs/PLAN-app-split.md 第 3 阶段）。只搬代码不改逻辑：对 App 的依赖都在 `PiUpdateHost` 里。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { pushEscLayer, type SurfaceKind, type SurfaceOpts } from "./modal.ts";
import { ExtManager } from "./ext-manager.ts";
import { type Me, type SessionState } from "./types.ts";
import { type ServerFrameType } from "./frames.ts";
import { type SettingsTab } from "./settings-view.ts";

export interface PiUpdateHost {
  send(msg: unknown): void;
  act: (run: () => void) => void;
  closeModal: () => void;
  readonly currentId: string | null;
  readonly extMgr: ExtManager;
  readonly me: Me;
  opFor: (key: string) => { key: string; op: string; state: "queued" | "running" } | undefined;
  overlay: (node: HTMLElement, kind?: SurfaceKind, opts?: SurfaceOpts) => void;
  paintSettings: () => void;
  piCli: (req: Record<string, unknown>, key: string) => void;
  renderQueue: () => void;
  readonly session: SessionState | null;
  settingsTab: SettingsTab;
}

export class PiUpdatePanel {
  private readonly host: PiUpdateHost;

  constructor(host: PiUpdateHost) {
    this.host = host;
  }

  /** #49 pi 本体：the version check's answer, the last self-update's outcome, and whether a check is in flight. */
  private piUpd: { latest: string | null; source?: string; checkedAt: number; update: boolean; error?: string } | null =
    null;

  private piChecking = false;

  piUpdRun: "running" | "ok" | "fail" | null = null;

  /**
   * #49: one row for the CLI the bridge drives — current version, the latest release, and a single
   * 更新 button that runs `pi update` through the same console as the extension operations. The
   * check is lazy (first paint of this page, then the bridge's 30-minute cache) and 「重新检查」
   * bypasses that cache.
   */
  paint(body: HTMLElement): void {
    const box = el("div", "ext-pi");
    const row = el("div", "settings-foot");
    row.append(el("span", "pi-name", tr("pi 本体")), el("span", "pi-ver", `pi ${this.host.me.pi}`));
    const upd = this.piUpd;
    const hint = el("span", "settings-hint");
    if (this.piChecking) hint.textContent = tr("联网检查版本中…");
    else if (!upd) hint.textContent = "";
    else if (upd.error) hint.textContent = tr("没查到最新版：{p1}", { p1: upd.error });
    else
      hint.textContent = tr("最新 {p1}（{p2}） · 检查于 {p3}", {
        p1: upd.latest ?? "",
        p2: upd.source ?? "",
        p3: new Date(upd.checkedAt).toLocaleTimeString(),
      });
    row.append(hint, el("span", "spacer"));
    const recheck = el("button", "btn ghost", tr("重新检查")) as HTMLButtonElement;
    recheck.disabled = this.piChecking;
    recheck.title = tr("绕过桥的 30 分钟缓存，重新问一次");
    recheck.onclick = () => this.check(true);
    row.append(recheck);
    const busy = Boolean(this.host.me.public) || Boolean(this.host.opFor("pi")) || this.piUpdRun === "running";
    if (upd?.update || (upd && upd.error)) {
      const go = el(
        "button",
        "btn primary",
        this.piUpdRun === "running" ? tr("更新中…") : tr("更新 pi"),
      ) as HTMLButtonElement;
      go.disabled = busy;
      go.onclick = () => this.confirm(false);
      row.append(go);
    } else if (upd && !upd.error) {
      row.append(el("span", "settings-hint", tr("已是最新")));
    }
    box.append(row);
    if (this.piUpdRun === "ok") {
      box.append(
        el(
          "div",
          "login-result",
          tr("已更新到 {p1}。已开着的会话仍是旧版本，新开的会话自动用新版。", { p1: this.host.me.pi }),
        ),
      );
      const tools = el("div", "settings-foot");
      if (this.host.session?.owned) {
        const again = el("button", "btn", tr("重启当前会话")) as HTMLButtonElement;
        again.disabled = Boolean(this.host.session.running);
        again.title = this.host.session.running ? tr("这一轮结束后再重启") : tr("重启这个会话的 pi，读到新版本");
        again.onclick = () => {
          const sessionId = this.host.currentId;
          if (!sessionId) return;
          this.host.act(() => this.host.send({ type: "reload", sessionId }));
        };
        tools.append(again);
      }
      const log = el("button", "btn ghost", tr("看更新日志"));
      log.onclick = () => {
        this.host.settingsTab = "changelog";
        this.host.paintSettings();
      };
      tools.append(log);
      box.append(tools);
    } else if (this.piUpdRun === "fail") {
      box.append(el("div", "login-result bad", tr("更新失败：看下面的输出。常见原因是网络，或上一次更新只换了一半。")));
      const force = el("button", "btn", tr("强制重装（--force）")) as HTMLButtonElement;
      force.disabled = busy;
      force.title = tr("不带 --force 时，已经是最新就什么都不做；强制重装会真的再装一遍");
      force.onclick = () => this.confirm(true);
      box.append(force);
    }
    body.append(box);
  }

  check(force = false): void {
    if (this.piChecking) return;
    this.piChecking = true;
    this.host.send({ type: "pi.update.check", ...(force ? { force: true } : {}) });
    // #308: this runs *inside* paintPiUpdate → paintExtSettings → paintSettings. Repainting here would
    // replace the pane synchronously and let the outer frame keep appending to the detached node —
    // two switches and two managers on the first paint. One microtask later the outer paint is done.
    queueMicrotask(() => this.host.extMgr.paintExtIfOpen());
  }

  /** The update replaces the globally installed pi: say what that costs before running it. */
  private confirm(force: boolean): void {
    if (document.querySelector(".modal")) return;
    const modal = el("div", "modal hi");
    const form = el("form");
    const h = el("h2", "", force ? tr("强制重装 pi？") : tr("更新 pi？"));
    h.style.margin = "0";
    h.style.fontSize = "16px";
    const latest =
      this.piUpd?.latest && this.piUpd.update
        ? tr("（{p1} → {p2}）", { p1: this.host.me.pi, p2: this.piUpd.latest })
        : tr("（当前 {p1}）", { p1: this.host.me.pi });
    const p = el(
      "p",
      "",
      tr("要联网，可能几分钟；会替换全局安装的 pi{p1}。期间不要关页面；失败没有自动回滚，重装可再点一次。", {
        p1: latest,
      }),
    );
    p.style.color = "var(--faint)";
    p.style.fontSize = "13px";
    p.style.margin = "0";
    const btns = el("div", "settings-foot");
    btns.append(el("span", "spacer"));
    const cancel = el("button", "btn ghost", tr("取消"));
    cancel.type = "button";
    cancel.onclick = () => this.host.closeModal();
    const ok = el("button", "btn primary", force ? tr("强制重装") : tr("更新"));
    ok.type = "submit";
    btns.append(cancel, ok);
    form.append(h, p, btns);
    modal.append(form);
    form.onsubmit = (ev) => {
      ev.preventDefault();
      this.host.closeModal();
      this.piUpdRun = "running";
      this.host.piCli({ op: "pkg.update", target: "self", ...(force ? { force: true } : {}) }, "pi");
    };
    // dialog-geom: 不装抓手 —— alert 形确认：同上（更新 pi 的确认）
    this.host.overlay(modal);
    pushEscLayer({ el: modal, onEsc: () => modal.remove() });
  }

  /** `pi.update.status`：桥回来的版本检查结果。 */
  handleMsg(msg: any): boolean {
    switch (msg.type as ServerFrameType) {
      case "pi.update.status": {
        this.piChecking = false;
        if (msg.current) this.host.me.pi = String(msg.current);
        this.piUpd = {
          latest: msg.latest ? String(msg.latest) : null,
          source: msg.source ? String(msg.source) : undefined,
          checkedAt: Number(msg.checkedAt) || Date.now(),
          update: msg.update === true,
          ...(msg.error ? { error: String(msg.error) } : {}),
        };
        this.host.extMgr.paintExtIfOpen();
        this.host.renderQueue();
        break;
      }
      default:
        return false;
    }
    return true;
  }
}
