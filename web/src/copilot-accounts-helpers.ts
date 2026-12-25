/**
 * GitHub Copilot 多账号管理弹窗的纯视图与 DOM 辅助函数（保持主弹窗文件在 800 行以内）。
 */

import { createEl as el } from "./chat.ts";
import { fmtDate, tr } from "./i18n/index.ts";

export interface PoolAccountView {
  id: string;
  login: string;
  enterpriseUrl?: string;
  authMode?: "exchange" | "direct";
  source?: "cli";
  addedAt: number;
  lastUsedAt?: number;
  isCurrent: boolean;
}

export interface CliSyncResultPayload {
  supported?: boolean;
  added?: unknown;
  skipped?: unknown;
  failed?: unknown;
  reason?: unknown;
}

export function mkBtn(cls: string, text = ""): HTMLButtonElement {
  const b = document.createElement("button");
  if (cls) b.className = cls;
  b.type = "button";
  if (text) b.textContent = text;
  return b;
}

export function strOf(v: unknown): string {
  return typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
}

/** 只允许 https 的 GitHub / GitHub Enterprise 验证地址，拦截非预期协议或钓鱼跳转。 */
export function trustedGithubUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") return null;
    if (u.hostname === "github.com" || u.hostname.endsWith(".github.com") || u.hostname.endsWith(".ghe.com")) {
      return u.href;
    }
    return null;
  } catch {
    return null;
  }
}

export function fmtResetDate(iso: string | null): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  return Number.isFinite(t) ? fmtDate(new Date(t)) : "—";
}

export function appendAccountBadges(nameRow: HTMLElement, acc: PoolAccountView): void {
  if (acc.isCurrent) nameRow.append(el("span", "lm-pill ok", tr("当前使用")));
  if (acc.enterpriseUrl) nameRow.append(el("span", "lm-pill info", "Enterprise"));
  if (acc.authMode === "direct") {
    const pill = el("span", "lm-pill info", tr("直连|authMode"));
    pill.title = tr("直连模式：直接使用原始 OAuth token 访问 Copilot API，无需换取短期 token");
    nameRow.append(pill);
  }
  if (acc.source === "cli") {
    const pill = el("span", "lm-pill", "CLI");
    pill.title = tr("来自本机 Copilot CLI 凭据");
    nameRow.append(pill);
  }
}

export function formatCliSyncBanner(raw: unknown, auto: boolean): { text: string; bad: boolean } {
  const payload = raw && typeof raw === "object" ? (raw as CliSyncResultPayload) : {};
  if (payload.supported === false) {
    return { text: strOf(payload.reason) || tr("当前平台暂不支持自动读取 Copilot CLI 凭据"), bad: true };
  }
  const added = Array.isArray(payload.added) ? payload.added.map(strOf).filter(Boolean) : [];
  const failed = Number(payload.failed ?? 0) || 0;
  const reason = strOf(payload.reason);
  if (added.length > 0) {
    const names = added.join(", ");
    const text = auto
      ? tr("已从 Copilot CLI 自动同步 {p1} 个账号：{p2}", { p1: String(added.length), p2: names })
      : tr("已从 Copilot CLI 同步 {p1} 个新账号：{p2}", { p1: String(added.length), p2: names });
    return { text: failed > 0 ? `${text} · ${tr("{p1} 个失败", { p1: String(failed) })}` : text, bad: false };
  }
  if (reason) return { text: reason, bad: true };
  if (failed > 0) return { text: tr("Copilot CLI 同步失败：{p1} 个凭据无法验证", { p1: String(failed) }), bad: true };
  return { text: tr("Copilot CLI 没有可新增的账号（已入池账号保持不变）"), bad: false };
}
