/**
 * 通过 pi 自带 `FileAuthStorageBackend`（proper-lockfile）安全地写 `auth.json` 的 `github-copilot` 键。
 *
 * 不直接 `fs.writeFileSync`：正在运行的 pi 子进程续期 token 时也走这把锁，绕开锁合并会丢 token。
 */

import fs from "node:fs";
import path from "node:path";
import { agentDir } from "./paths.ts";
import { piModule } from "./pimods.ts";

export const COPILOT_PROVIDER_ID = "github-copilot";

export function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

export function errText(err: unknown): string {
  return String((err as { message?: unknown } | undefined)?.message ?? err);
}

type LockFn = (current: string | undefined) => { result: undefined; next: string };
interface BackendLike {
  withLockAsync(fn: LockFn): Promise<unknown>;
}

interface BackendModule {
  FileAuthStorageBackend: new (file: string) => BackendLike;
}

export function authJsonFile(): string {
  return path.join(agentDir(), "auth.json");
}

function parseDoc(content: string | undefined): Record<string, unknown> {
  if (!content) return {};
  try {
    const parsed: unknown = JSON.parse(content.replace(/^\uFEFF/, ""));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export class CopilotAuthWriter {
  private readonly authFile: string;
  private readonly cli: string;
  private backendPromise: Promise<BackendLike> | null = null;

  constructor(cli: string, authFile?: string) {
    this.cli = cli;
    this.authFile = authFile ?? authJsonFile();
  }

  private backend(): Promise<BackendLike> {
    this.backendPromise ??= piModule<BackendModule>(this.cli, "core/auth-storage.js").then(
      (m) => new m.FileAuthStorageBackend(this.authFile),
    );
    return this.backendPromise;
  }

  /** 读取当前 `github-copilot` OAuth 凭据；文件不存在/损坏或非 OAuth 返回 null。 */
  readCurrent(): {
    refresh: string;
    access?: string;
    expires?: number;
    enterpriseUrl?: string;
    authMode?: "exchange" | "direct";
    apiBase?: string;
  } | null {
    try {
      const raw = fs.readFileSync(this.authFile, "utf8");
      const cred = parseDoc(raw)[COPILOT_PROVIDER_ID];
      if (!cred || typeof cred !== "object") return null;
      const rec = cred as Record<string, unknown>;
      if (rec.type !== "oauth" || typeof rec.refresh !== "string" || !rec.refresh) return null;
      const authMode = rec.authMode === "direct" || rec.authMode === "exchange" ? rec.authMode : undefined;
      return {
        refresh: rec.refresh,
        access: typeof rec.access === "string" ? rec.access : undefined,
        expires: typeof rec.expires === "number" ? rec.expires : undefined,
        enterpriseUrl: typeof rec.enterpriseUrl === "string" ? rec.enterpriseUrl : undefined,
        authMode,
        apiBase: typeof rec.apiBase === "string" ? rec.apiBase : undefined,
      };
    } catch {
      return null;
    }
  }

  async setCredential(credential: Record<string, unknown>, onlyIfMissing = false): Promise<void> {
    const backend = await this.backend();
    await backend.withLockAsync((cur) => {
      const doc = parseDoc(cur);
      if (onlyIfMissing && doc[COPILOT_PROVIDER_ID]) return { result: undefined, next: JSON.stringify(doc, null, 2) };
      doc[COPILOT_PROVIDER_ID] = credential;
      return { result: undefined, next: JSON.stringify(doc, null, 2) };
    });
  }

  async clearCredential(): Promise<void> {
    const backend = await this.backend();
    await backend.withLockAsync((cur) => {
      const doc = parseDoc(cur);
      delete doc[COPILOT_PROVIDER_ID];
      return { result: undefined, next: JSON.stringify(doc, null, 2) };
    });
  }
}
