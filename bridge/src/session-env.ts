/**
 * 拼装 pi RPC 子进程环境变量（从 `sessions.ts` 拆出，守住行数预算并带上 `PI_WEB_SESSION_ID` / `PI_WEB_GATE_STATE_DIR`）。
 */
import fs from "node:fs";
import path from "node:path";
import { agentDir, stateDir } from "./paths.ts";
import { workflowHintFile } from "./workflowhint.ts";

/**
 * 换脑后 pi 进程还活着，它环境里的 loopback 令牌改不了；新脑的 Session 对象却会随机出一把新的，
 * gh 壳 / git 凭证等回调全部 401（D650）。所以起 pi 时按会话落盘，接管时读回来。
 */
function loopbackTokenFile(id: string): string {
  return path.join(stateDir(), "loopback", id);
}

function saveLoopbackToken(id: string, token: string): void {
  try {
    fs.mkdirSync(path.dirname(loopbackTokenFile(id)), { recursive: true });
    fs.writeFileSync(loopbackTokenFile(id), token, { mode: 0o600 });
  } catch (err) {
    console.error(`[loopback] 令牌没落盘，换脑后这个会话的回调会失效（${id}）：`, err);
  }
}

/** 接管时用：读不到（旧脑起的会话）就保留现有那把。 */
export function restoreLoopbackToken(id: string, fallback: string): string {
  try {
    return fs.readFileSync(loopbackTokenFile(id), "utf8").trim() || fallback;
  } catch {
    return fallback;
  }
}

export function buildSessionRpcEnv(opts: {
  id: string;
  allowFile: string;
  loopbackUrl?: string;
  loopbackToken?: string;
  extra?: Record<string, string>;
}): Record<string, string> {
  if (opts.loopbackToken) saveLoopbackToken(opts.id, opts.loopbackToken);
  return {
    PI_WEB_ALLOW_FILE: opts.allowFile,
    PI_WEB_SESSION_ID: opts.id,
    PI_WEB_GATE_STATE_DIR: stateDir(),
    PI_WEB_SETTINGS_FILE: path.join(agentDir(), "settings.json"),
    PI_WEB_WORKFLOW_FILE: workflowHintFile(opts.id),
    ...(opts.loopbackUrl && opts.loopbackToken
      ? { PI_WEB_LOOPBACK: opts.loopbackUrl, PI_WEB_LOOPBACK_TOKEN: opts.loopbackToken }
      : {}),
    ...opts.extra,
  };
}
