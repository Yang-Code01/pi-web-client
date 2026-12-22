/**
 * GitHub 多账号管理接口（对应 `bridge/src/github-accounts.ts`）。
 * 拆成独立小模块，避免拉大已达上限的 `web/src/api.ts`。
 */
import type { GhAccountDetail } from "./github-shared.ts";

async function reqJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "same-origin", ...init });
  const text = await res.text();
  let data: { ok?: boolean; error?: string } | null;
  try {
    data = text ? (JSON.parse(text) as { ok?: boolean; error?: string }) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    throw new Error(data?.error ?? `HTTP ${res.status}`);
  }
  return data as T;
}

function postJson<T>(url: string, body: unknown): Promise<T> {
  return reqJson<T>(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

export const ghAccountsApi = {
  detail: (sessionId: string, cwd: string, fresh = false) =>
    reqJson<{ ok: true; detail: GhAccountDetail }>(
      `/api/github/account-detail?sessionId=${encodeURIComponent(sessionId)}&cwd=${encodeURIComponent(cwd)}` +
        (fresh ? "&fresh=1" : ""),
    ),
  setWorkspaceAccount: (cwd: string, login: string) =>
    postJson<{ ok: true; workspaceRoot: string; login: string }>("/api/github/workspace-account", { cwd, login }),
  setGlobalAccount: (login: string) =>
    postJson<{ ok: true; file: string; login: string }>("/api/github/global-account", { login }),
  switchGhActive: (login: string) => postJson<{ ok: true; login: string }>("/api/github/gh-switch", { login }),
  logoutGhAccount: (login: string) => postJson<{ ok: true; login: string }>("/api/github/gh-logout", { login }),
};
