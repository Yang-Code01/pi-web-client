/**
 * 评审用哪个模型的查询：从 `review-panel.ts` 拆出来（那边是巨石，新逻辑一律进模块）。
 *
 * 视图不做目录查询（不然它的单测就得养一份假目录），所以这里只认 catalog 与当前会话。
 */
import { sameModel } from "./model-sheet.ts";
import type { ModelInfo } from "./types.ts";

/** 面板上挑过的模型；没挑（或挑的已下架）给 null。 */
export function reviewModelInfo(
  models: readonly ModelInfo[],
  want: string,
  session: { provider?: string } | null | undefined,
): ModelInfo | null {
  const id = want.trim();
  if (!id) return null;
  const byKey = models.find((m) => `${m.provider}/${m.id}` === id);
  if (byKey) return byKey;
  return models.find((m) => sameModel(m, { provider: session?.provider, id })) ?? null;
}

/**
 * 面板没单独挑模型时，评审真正会用的那个：跟着会话当前的模型走。
 *
 * **按 provider/id 认，不只按 id**：两个 provider 可以卖同一个 id（本机 wb2api 与 wb2_mac 都卖
 * `cn:glm-5.4`），只按 id `find()` 会把评审派到另一个来源上——那次就是掉线的远端网关（D454）。
 */
export function reviewDefaultModel(
  models: readonly ModelInfo[],
  session: { provider?: string; model?: string } | null | undefined,
): ModelInfo | null {
  const id = (session?.model ?? "").trim();
  if (!id) return null;
  const provider = (session?.provider ?? "").trim();
  return models.find((m) => sameModel(m, { provider, id })) ?? null;
}

/** 记录卡上的模型名字（按 `run.id` 索引）；查不到就不给，界面回退显示 id 本身。 */
export function reviewModelLabels(
  models: readonly ModelInfo[],
  runs: readonly { id: string; model?: string; provider?: string }[],
): Record<string, string> {
  const byFull = new Map(models.map((m) => [`${m.provider}/${m.id}`, m.name]));
  const byId = new Map(models.map((m) => [m.id, m.name]));
  const out: Record<string, string> = {};
  for (const run of runs) {
    const id = (run.model ?? "").trim();
    if (!id) continue;
    const full = (run.provider ?? "").trim() ? `${run.provider}/${id}` : id;
    const hit = byFull.get(full) ?? byId.get(id);
    if (hit) out[run.id] = hit;
  }
  return out;
}
