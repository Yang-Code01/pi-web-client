/**
 * `copilotAccounts.*` WS 帧路由（把协议接线和安全门禁从 `copilot-accounts-core.ts` 分开）。
 */

import { CopilotAccountPoolCore, type OAuthOwner } from "./copilot-accounts-core.ts";
import { CopilotAuthWriter } from "./copilot-auth-writer.ts";

export interface CopilotFrameCtx {
  pool: CopilotAccountPoolCore;
  owner: OAuthOwner;
  send: (msg: Record<string, unknown>) => void;
  requireStepUp: () => Promise<boolean>;
  sessionRefresh?: (sessionId: string) => void;
}

/** 给 `index.ts` 的一行组装入口：返回 `pool`（供 ws close 清理）与 `handle`（路由委派）。 */
export function createCopilotAccountsBridge(opts: {
  cli: string;
  broadcast: (msg: Record<string, unknown>) => void;
  log: (line: string) => void;
  sessionRefresh: (sessionId: string) => void;
}): {
  pool: CopilotAccountPoolCore;
  handle: (
    mType: string,
    msg: Record<string, unknown>,
    owner: OAuthOwner,
    send: (m: Record<string, unknown>) => void,
    requireStepUp: () => Promise<boolean>,
  ) => Promise<boolean>;
} {
  const pool = new CopilotAccountPoolCore({
    writer: new CopilotAuthWriter(opts.cli),
    broadcast: opts.broadcast,
    log: opts.log,
  });
  return {
    pool,
    handle: (mType, msg, owner, send, requireStepUp) =>
      handleCopilotAccountsFrame(mType, msg, { pool, owner, send, requireStepUp, sessionRefresh: opts.sessionRefresh }),
  };
}

import { errText, str } from "./copilot-auth-writer.ts";

function sendAction(ctx: CopilotFrameCtx, ok: boolean, action: string, extra: Record<string, unknown> = {}): void {
  ctx.send({ type: "copilotAccounts.action.result", ok, action, ...extra });
}

async function guarded(
  ctx: CopilotFrameCtx,
  action: string,
  run: () => Promise<Record<string, unknown>>,
): Promise<boolean> {
  if (!(await ctx.requireStepUp())) return true;
  try {
    const extra = await run();
    sendAction(ctx, true, action, extra);
  } catch (err) {
    sendAction(ctx, false, action, { error: errText(err) });
  }
  return true;
}

type ActionRunner = (m: Record<string, unknown>, ctx: CopilotFrameCtx) => Promise<Record<string, unknown>>;

const GUARDED_ACTIONS: Record<string, ActionRunner> = {
  "copilotAccounts.importCurrent": async (_m, ctx) => {
    await ctx.pool.importCurrent();
    return {};
  },
  "copilotAccounts.importToken": async (m, ctx) => {
    await ctx.pool.importToken(str(m.token), str(m.accountId) || undefined, str(m.domain));
    return {};
  },
  "copilotAccounts.switch": async (m, ctx) => {
    const login = await ctx.pool.switchTo(str(m.accountId));
    ctx.sessionRefresh?.(str(m.sessionId));
    return { login };
  },
  "copilotAccounts.remove": async (m, ctx) => {
    await ctx.pool.remove(str(m.accountId), m.clearAuth === true);
    return {};
  },
  "copilotAccounts.syncCli": async (_m, ctx) => {
    const sync = await ctx.pool.syncFromCli({ includeDismissed: true });
    return { sync };
  },
};

/** 处理 `copilotAccounts.*` 帧；不是本功能帧返回 false。 */
export async function handleCopilotAccountsFrame(
  mType: string,
  msg: Record<string, unknown>,
  ctx: CopilotFrameCtx,
): Promise<boolean> {
  if (!mType.startsWith("copilotAccounts.")) return false;
  const guardedRunner = GUARDED_ACTIONS[mType];
  if (guardedRunner) return guarded(ctx, mType.slice("copilotAccounts.".length), () => guardedRunner(msg, ctx));

  switch (mType) {
    case "copilotAccounts.list":
      ctx.send({ type: "copilotAccounts.state", ...ctx.pool.state() });
      if (msg.autoSync === true) {
        void ctx.pool
          .syncFromCli({ includeDismissed: false })
          .then((sync) => {
            if (sync.added.length > 0) ctx.send({ type: "copilotAccounts.sync.result", auto: true, ...sync });
          })
          .catch(() => undefined);
      }
      return true;
    case "copilotAccounts.usage": {
      const ids = Array.isArray(msg.accountIds) ? msg.accountIds.map(String) : undefined;
      const items = await ctx.pool.usage(ids, msg.refresh === true);
      ctx.send({ type: "copilotAccounts.usage.result", items });
      return true;
    }
    case "copilotAccounts.oauth.start":
      try {
        await ctx.pool.startOAuth({
          domain: typeof msg.domain === "string" ? msg.domain : undefined,
          targetAccountId: str(msg.accountId) || undefined,
          owner: ctx.owner,
          onEvent: ctx.send,
        });
      } catch (err) {
        ctx.send({ type: "copilotAccounts.oauth.start.error", error: errText(err) });
      }
      return true;
    case "copilotAccounts.oauth.cancel":
      ctx.pool.cancelOAuth(str(msg.loginId));
      return true;
    case "copilotAccounts.oauth.cancelAll":
      ctx.pool.cancelOAuthForOwner(ctx.owner);
      return true;
    default:
      return false;
  }
}
