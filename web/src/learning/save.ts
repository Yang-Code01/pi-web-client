/**
 * 标记与页颜色的落盘动作（#870）：页面手上那份详情 + 一次增删 → 一条 POST。
 *
 * 两条页面（学习页与链页）都要用，所以单独一层：它只算「新的那份数组长什么样」，
 * 存取与重画留给调用方（两边的重画方式不一样：学习页整页重取，链页也是，但入口不同）。
 */
import { saveQa } from "./api.ts";
import type { Span } from "./anchor.ts";
import { addMark, removeMark, type QaMark } from "./marks.ts";
import type { PickWhere } from "./pick.ts";

/** 加一处标记 / 去掉落在 `remove` 上的那一处（两样都给就先加后删，页面不会这么用）。 */
export async function saveMarks(input: {
  ws: string;
  slug: string;
  id: string;
  where: PickWhere;
  /** 那一条问答现在的那份数组（`undefined` 当空）。 */
  existing: unknown;
  add?: QaMark;
  remove?: Span;
}): Promise<void> {
  let next: unknown = input.existing;
  if (input.add) next = addMark(next, input.add);
  if (input.remove) next = removeMark(next, input.remove);
  await saveQa({
    ws: input.ws,
    slug: input.slug,
    id: input.id,
    ...(input.where === "answer" ? { marks: next as QaMark[] } : { qmarks: next as QaMark[] }),
  });
}

/** 换一档页颜色（`null` 是清掉）。 */
export async function saveTone(input: { ws: string; slug: string; id: string; tone: number | null }): Promise<void> {
  await saveQa({ ws: input.ws, slug: input.slug, id: input.id, color: input.tone });
}
