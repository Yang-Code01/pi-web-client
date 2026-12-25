/**
 * GitHub Copilot token 换取与 `direct` 模式兜底。
 *
 * 优先走 `/copilot_internal/v2/token`（`exchange`）；
 * 仅在收到 403/404 时回落到 `resolveCopilotDirectAuth`（`direct`，如 Copilot CLI 的 `gho_` token）；
 * 401 视为凭据已失效直接抛错。
 */

import {
  copilotUserApiBase,
  normalizeCopilotDomain,
  resolveCopilotDirectAuth,
} from "../ext/github-native-catalog-core.mjs";

export const COPILOT_HEADERS: Record<string, string> = {
  accept: "application/json",
  "user-agent": "GitHubCopilotChat/0.35.0",
  "editor-version": "vscode/1.107.0",
  "editor-plugin-version": "copilot-chat/0.35.0",
  "copilot-integration-id": "vscode-chat",
};

export const API_TIMEOUT_MS = 10_000;

export function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

export function oauthUrls(enterpriseUrl?: string): { web: string; api: string; token: string } {
  const apiOverride = process.env.PI_COPILOT_GITHUB_API_BASE?.trim().replace(/\/+$/, "");
  const d = normalizeCopilotDomain(enterpriseUrl) || "github.com";
  if (apiOverride) return { web: apiOverride, api: apiOverride, token: `${apiOverride}/copilot_internal/v2/token` };
  return {
    web: `https://${d}`,
    api: copilotUserApiBase(enterpriseUrl),
    token: `https://api.${d}/copilot_internal/v2/token`,
  };
}

export interface ResolvedCopilotToken {
  authMode: "exchange" | "direct";
  access: string;
  expires: number;
  apiBase?: string;
  extraCred: Record<string, unknown>;
}

export async function exchangeOrDirectCopilotToken(
  refresh: string,
  enterpriseUrl: string | undefined,
  fetcher: typeof fetch,
): Promise<ResolvedCopilotToken> {
  const { token } = oauthUrls(enterpriseUrl);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), API_TIMEOUT_MS);
  try {
    const res = await fetcher(token, {
      headers: { ...COPILOT_HEADERS, authorization: `Bearer ${refresh}` },
      signal: ctrl.signal,
    });
    if (res.ok) {
      const raw: unknown = await res.json().catch(() => null);
      if (!isRecord(raw) || typeof raw.token !== "string" || typeof raw.expires_at !== "number") {
        throw new Error("Copilot token 响应格式不正确");
      }
      return { authMode: "exchange", access: raw.token, expires: raw.expires_at * 1000 - 60_000, extraCred: {} };
    }
    if (res.status === 403 || res.status === 404) {
      const direct = await resolveCopilotDirectAuth(
        { type: "oauth", refresh, enterpriseUrl },
        { fetchImpl: fetcher, signal: ctrl.signal },
      );
      return {
        authMode: "direct",
        access: refresh,
        expires: Number(direct.credential.expires),
        apiBase: direct.apiBase,
        extraCred: {
          authMode: "direct",
          apiBase: direct.apiBase,
          ...(direct.credential.availableModelIds ? { availableModelIds: direct.credential.availableModelIds } : {}),
          ...(direct.credential.availableClassifierModelIds
            ? { availableClassifierModelIds: direct.credential.availableClassifierModelIds }
            : {}),
        },
      };
    }
    if (res.status === 401) throw new Error("该账号凭据已失效，请重新 OAuth 授权或粘贴新 token");
    throw new Error(`换取 Copilot token 失败（HTTP ${res.status}）`);
  } catch (err) {
    if ((err as { name?: string })?.name === "AbortError") throw new Error("换取 Copilot token 超时", { cause: err });
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
