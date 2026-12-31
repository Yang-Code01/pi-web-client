/**
 * copilot-credits —— 在 pi 的状态栏里显示 GitHub Copilot 的 AI credits
 * （⚡ 模型·档位 │ 本次 │ 会话 │ 账号）。
 *
 * 这份是装在 `~/.pi/agent/extensions/copilot-credits.ts` 的扩展的**仓库侧真源**：改这里，
 * 再同步到家目录。pi 自己会加载家目录扩展，桥不另挂 `-e`。
 *
 * 两个数的来源不同：
 * - 每次请求的积分：上游流里的 `copilot_usage.total_nano_aiu`（nano AIU，1e9 = 1 credit），
 *   「本次 / 会话」两档按请求累加；
 * - 账号总量：copilot-api-panel 网关的 `GET /v1/copilot/usage`。地址 `COPILOT_PANEL_URL`
 *   （默认 http://localhost:4141），钥匙 `COPILOT_PANEL_KEY`；没有钥匙就只显示本次 / 会话，
 *   账号额度一栏整个不出现。
 *
 * 与 `bridge/src/copilot-credits.ts` 不是一回事：那份是网页执行面板的积分记账（按会话
 * usage.cost 折算、对账 GitHub 账号接口）；这份只管 pi 状态栏显示，不落盘、不做判定。
 *
 * 仓库不依赖 pi 包（SDK 由 pi 在扩展加载时供给），所以不 import
 * `@earendil-works/pi-coding-agent`，钩子形状在本地声明（参照 `github-native-catalog.ts`
 * 与 `github-context.ts` 的做法）。stdout 属于 RPC 协议：日志只能走 console.error
 * （设 `COPILOT_CREDITS_DEBUG` 才打）。
 */

const PROVIDER = "copilot";
const BASE = (process.env.COPILOT_PANEL_URL ?? "http://localhost:4141").replace(/\/+$/, "");
const DEBUG = Boolean(process.env.COPILOT_CREDITS_DEBUG);

interface Credits {
  used: number;
  entitlement: number;
  percentRemaining: number;
  unlimited: boolean;
}

interface Quota {
  credits: Credits | null;
}

interface ExtCtx {
  hasUI?: boolean;
  model?: { provider?: string; id?: string };
  ui?: { setStatus(id: string, text: string | undefined): void };
}

interface UsageRow {
  total_nano_aiu?: unknown;
}

interface StreamMsg {
  model?: unknown;
  reasoning?: { effort?: unknown };
  copilot_usage?: UsageRow;
}

interface StreamData {
  response?: StreamMsg;
  message?: StreamMsg;
  copilot_usage?: UsageRow;
  model?: unknown;
}

interface ExtensionAPI {
  on(event: "session_start", handler: (event: unknown, ctx: ExtCtx) => Promise<void>): void;
  on(event: "before_agent_start", handler: () => void): void;
  on(event: "before_provider_request", handler: (event: { payload?: unknown }, ctx: ExtCtx) => void): void;
  on(
    event: "provider_stream_event",
    handler: (event: { provider?: string; data?: StreamData | null }, ctx: ExtCtx) => void,
  ): void;
  on(event: "agent_settled", handler: (event: unknown, ctx: ExtCtx) => Promise<void>): void;
  on(event: "model_select", handler: (event: unknown, ctx: ExtCtx) => void): void;
}

/** nano AIU → credit；数值小的时候多留几位小数，免得小请求显示成 0。 */
function fmtNano(nano: number): string {
  const v = nano / 1e9;
  return v >= 100 ? v.toFixed(1) : v >= 1 ? v.toFixed(2) : v.toFixed(4);
}

/** 请求档位：payload 里三处都可能带 effort，thinking 的两种形态单独认。 */
function effortOf(payload: unknown): string {
  const p = (payload ?? {}) as Record<string, unknown>;
  const reasoning = p.reasoning as { effort?: unknown } | undefined;
  const outputConfig = p.output_config as { effort?: unknown } | undefined;
  const e = p.reasoning_effort ?? reasoning?.effort ?? outputConfig?.effort;
  if (typeof e === "string") return e;
  const thinking = p.thinking as { type?: unknown; budget_tokens?: unknown } | undefined;
  if (thinking?.type === "enabled") return `budget:${String(thinking.budget_tokens)}`;
  if (thinking?.type === "adaptive") return "adaptive";
  return "off";
}

/** 上游替身模型名：response / message / 顶层三处都可能带。 */
function modelOf(data: StreamData | null | undefined): string | undefined {
  if (!data) return undefined;
  const m = data.response?.model ?? data.message?.model ?? data.model;
  return typeof m === "string" && m ? m : undefined;
}

/** 本次请求的积分（nano AIU）；没有或不是正数时 undefined。 */
function nanoOf(data: StreamData | null | undefined): number | undefined {
  if (!data) return undefined;
  const nano =
    data.copilot_usage?.total_nano_aiu ??
    data.response?.copilot_usage?.total_nano_aiu ??
    data.message?.copilot_usage?.total_nano_aiu;
  return typeof nano === "number" && nano > 0 ? nano : undefined;
}

interface CreditsState {
  actualModel: string | null;
  effort: string | null;
  lastNano: number;
  turnNano: number;
  sessionNano: number;
  quota: Quota | null;
}

function debugLog(state: CreditsState): void {
  if (!DEBUG) return;
  console.error(
    `[copilot-credits] model=${state.actualModel} effort=${state.effort} last=${fmtNano(state.lastNano)} turn=${fmtNano(state.turnNano)} session=${fmtNano(state.sessionNano)} quota=${JSON.stringify(state.quota?.credits ?? null)}`,
  );
}

function accountText(c: Credits): string {
  return c.unlimited
    ? `账号 ${c.used.toLocaleString()} / 不限`
    : `账号 ${c.used.toLocaleString()} / ${c.entitlement.toLocaleString()} (剩 ${c.percentRemaining}%)`;
}

export default function copilotCredits(pi: ExtensionAPI): void {
  let lastNano = 0;
  let turnNano = 0;
  let sessionNano = 0;
  let actualModel: string | null = null;
  let effort: string | null = null;
  let quota: Quota | null = null;
  let quotaError = false;

  const render = (ctx: ExtCtx) => {
    debugLog({ actualModel, effort, lastNano, turnNano, sessionNano, quota });
    if (!ctx?.hasUI) return;
    if (ctx.model?.provider !== PROVIDER && sessionNano === 0) {
      ctx.ui?.setStatus("copilot-credits", undefined);
      return;
    }
    const parts = [`⚡ ${actualModel ?? ctx.model?.id ?? "-"}${effort ? `·${effort}` : ""}`];
    parts.push(`本次 ${fmtNano(turnNano)}`, `会话 ${fmtNano(sessionNano)}`);
    const c = quota?.credits;
    if (c) parts.push(accountText(c));
    else if (quotaError) parts.push("账号 ?");
    ctx.ui?.setStatus("copilot-credits", `${parts.join(" │ ")} AIC`);
  };

  const refreshQuota = async (ctx: ExtCtx) => {
    const key = process.env.COPILOT_PANEL_KEY;
    if (!key) return;
    try {
      const res = await fetch(`${BASE}/v1/copilot/usage?refresh=1`, {
        headers: { authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(String(res.status));
      quota = (await res.json()) as Quota;
      quotaError = false;
    } catch {
      quotaError = true;
    }
    render(ctx);
  };

  pi.on("session_start", async (_event, ctx) => {
    lastNano = 0;
    turnNano = 0;
    sessionNano = 0;
    await refreshQuota(ctx);
  });

  pi.on("before_agent_start", () => {
    turnNano = 0;
  });

  pi.on("before_provider_request", (event, ctx) => {
    if (ctx.model?.provider !== PROVIDER) return;
    effort = effortOf(event.payload);
    actualModel = null;
  });

  pi.on("provider_stream_event", (event, ctx) => {
    if (event.provider !== PROVIDER) return;
    const model = modelOf(event.data);
    if (model) actualModel = model;
    const respEffort = event.data?.response?.reasoning?.effort;
    if (typeof respEffort === "string") effort = respEffort;
    const nano = nanoOf(event.data);
    if (nano !== undefined) {
      lastNano = nano;
      turnNano += nano;
      sessionNano += nano;
      render(ctx);
    }
  });

  pi.on("agent_settled", async (_event, ctx) => {
    await refreshQuota(ctx);
  });

  pi.on("model_select", (_event, ctx) => {
    actualModel = null;
    effort = null;
    render(ctx);
  });
}
