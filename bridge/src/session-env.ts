/**
 * 拼装 pi RPC 子进程环境变量（从 `sessions.ts` 拆出，守住行数预算并带上 `PI_WEB_SESSION_ID` / `PI_WEB_GATE_STATE_DIR`）。
 */
import path from "node:path";
import { agentDir, stateDir } from "./paths.ts";
import { workflowHintFile } from "./workflowhint.ts";

export function buildSessionRpcEnv(opts: {
  id: string;
  allowFile: string;
  loopbackUrl?: string;
  loopbackToken?: string;
  extra?: Record<string, string>;
}): Record<string, string> {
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
