/**
 * #484 交接状态持久化 + 接棒会话的模型/启动参数继承。
 *
 * 拆出来既是单一职责，也让 `planHandoffLaunch` / `initialModelArgs` 能直接单测，不拉起整个 SessionManager。
 */
import { THINKING_LEVELS, type LaunchOptions } from "./launch.ts";
import { type ContextSettings } from "./context-policy.ts";
import { readJson, statePath, writeJson } from "./paths.ts";

export interface InitialModel {
  /** 来自 pi `get_state.model.provider`：两个 provider 卖同一个 model id（D454）时靠它消歧。 */
  provider?: string;
  /** 来自 pi `get_state.model.id`。 */
  model: string;
  /** 仅用于冷启完成前的 UI 预填，pi `get_state` 回来后会以权威值覆盖。 */
  name?: string;
  /** 来自 pi `get_state.thinkingLevel`。 */
  thinking?: string;
}

function cleanArg(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || /[\0\r\n]/.test(trimmed)) return undefined;
  return trimmed;
}

function cleanThinking(value: unknown): string | undefined {
  const s = cleanArg(value);
  return s && THINKING_LEVELS.has(s) ? s : undefined;
}

/**
 * 规划交接新会话的启动参数与初始模型：
 * - 原会话已知运行期模型时：把当前模型（provider + model + thinkingLevel）放进一次性的 `initialModel`，
 *   仅在新会话首次启动（尚未落盘会话文件、`resume` 为 false）时作为 `--provider` / `--model` / `--thinking`
 *   传给 pi，并从新会话的 `launch.json` 去掉旧的 `model` / `thinking`。这样 pi 会把 `model_change` 与
 *   `thinking_level_change` 写入新会话文件；日后用户在新会话里切了模型，休眠唤醒或 `/reload` 会按会话
 *   文件恢复，不会被 `launch.json` 里的旧 `--model` 覆回去。
 * - 原会话尚未拿到运行期模型（极少见的降级路径）：原样保留 `readLaunch(id)` 里的 `model` / `thinking`。
 * - 其余启动参数（`tools`、`extensions`、`offline` 等）始终原样继承。
 */
export function planHandoffLaunch(
  launch: LaunchOptions,
  active: { provider?: string; model?: string; modelName?: string; thinkingLevel?: string },
): { launch: LaunchOptions; initialModel?: InitialModel } {
  const model = cleanArg(active.model);
  if (!model) return { launch: { ...launch } };

  const provider = cleanArg(active.provider);
  const name = cleanArg(active.modelName);
  const thinking = cleanThinking(active.thinkingLevel) ?? cleanThinking(launch.thinking);

  const nextLaunch: LaunchOptions = { ...launch };
  delete nextLaunch.model;
  delete nextLaunch.thinking;

  const initialModel: InitialModel = {
    ...(provider ? { provider } : {}),
    model,
    ...(name ? { name } : {}),
    ...(thinking ? { thinking } : {}),
  };
  return { launch: nextLaunch, initialModel };
}

/**
 * 首次启动（未续接已有会话文件）时追加到 pi argv 的初始模型参数。
 * 拆成 `--provider` + `--model` 而不是拼成 `provider/id`：同 id 跨 provider（D454）或 id 自带 `/` / `:`
 * （如 OpenRouter 的 `anthropic/claude-3.5`、`cn:deepseek-v4.1-flash`）时没有歧义。
 */
export function initialModelArgs(m?: InitialModel | null): string[] {
  if (!m) return [];
  const model = cleanArg(m.model);
  if (!model) return [];
  const args: string[] = [];
  const provider = cleanArg(m.provider);
  if (provider) args.push("--provider", provider);
  args.push("--model", model);
  const thinking = cleanThinking(m.thinking);
  if (thinking) args.push("--thinking", thinking);
  return args;
}

/** 冷启完成前先在 SessionState 预填继承来的模型与思考档位；pi `get_state` 回来后会以权威值覆盖。 */
export function initialModelStatePatch(m?: InitialModel | null): Partial<{
  model: string;
  provider: string;
  modelName: string;
  thinkingLevel: string;
}> {
  if (!m) return {};
  return {
    model: m.model,
    ...(m.provider ? { provider: m.provider } : {}),
    ...(m.name ? { modelName: m.name } : {}),
    ...(m.thinking ? { thinkingLevel: m.thinking } : {}),
  };
}

/**
 * #484: 一个会话自己的上下文阈值覆盖，`{compactPercent, handoffEnabled, handoffPercent}`，
 * 缺键 = 跟随项目/全局。
 */
function contextFile(id: string): string {
  return statePath("context", `${id}.json`);
}

export function readContextOverride(id: string): ContextSettings {
  const raw = readJson<{ compactPercent?: unknown; handoffEnabled?: unknown; handoffPercent?: unknown }>(
    contextFile(id),
    {},
  );
  const out: ContextSettings = {};
  const compact = Number(raw?.compactPercent);
  if (Number.isFinite(compact) && compact !== 0) out.autoCompactPercent = Math.round(compact);
  if (typeof raw?.handoffEnabled === "boolean") out.autoHandoffEnabled = raw.handoffEnabled;
  const handoff = Number(raw?.handoffPercent);
  if (Number.isFinite(handoff) && handoff !== 0) out.autoHandoffPercent = Math.round(handoff);
  return out;
}

export function writeContextOverride(id: string, settings: ContextSettings): void {
  try {
    writeJson(contextFile(id), {
      compactPercent: settings.autoCompactPercent ?? null,
      handoffEnabled: settings.autoHandoffEnabled ?? null,
      handoffPercent: settings.autoHandoffPercent ?? null,
    });
  } catch {
    /* an unwritable state dir only costs persistence */
  }
}

/** 旧会话 → 接棒会话。侧栏的「已交接」徽标与那条「已交给 …」靠它，桥重启后还在。 */
function handoffFile(): string {
  return statePath("handoff.json");
}

export function readHandoffTo(id: string): string | null {
  const raw = readJson<Record<string, unknown>>(handoffFile(), {});
  const value = raw?.[id];
  return typeof value === "string" && value ? value : null;
}

export function writeHandoffTo(id: string, to: string): void {
  try {
    const raw = readJson<Record<string, unknown>>(handoffFile(), {});
    raw[id] = to;
    writeJson(handoffFile(), raw);
  } catch {
    /* persistence is a nicety: the in-memory state still carries it */
  }
}

/**
 * #484: 交接文档是唯一允许在只读模式下写的文件。路径写进闸门每次工具调用都会重读的那份 allow
 * 文件里，所以只放行这一个目标，别的写入照旧拦。
 */
export function writeHandoffPath(allowFilePath: string, file: string | null): void {
  try {
    const data = readJson<Record<string, unknown>>(allowFilePath, {});
    const next: Record<string, unknown> = { ...(data && typeof data === "object" ? data : {}) };
    if (file) next.handoffPath = file;
    else delete next.handoffPath;
    writeJson(allowFilePath, next);
  } catch {
    /* the gate falls back to plain permissions: the handoff then fails loudly instead of writing anywhere */
  }
}
