/**
 * 思维模型（#871）：一条回答里哪几张图被收进去了。
 *
 * 收的是**块序号**，不是图的副本：列表页拿那条回答的原文（`text`）重扫一遍块，按序号取那几张重画。
 * 存第二份图像就等于让「模型写的原文」和「被收藏的副本」慢慢漂开 —— 改了原文、收藏的还是旧的。
 */
import { scanStream, type Block } from "./stream.ts";

/** 被收的一块：原始序号 + 块本身（列表页照常 `renderBlock` 画它）。 */
export interface KeptBlock {
  index: number;
  block: Block;
}

/** 按序号取块：越界、重复、坏的序号都跳过（`kept` 是用户点出来的，不该让列表页崩）。 */
export function keptBlocks(text: string, kept: unknown): KeptBlock[] {
  if (!Array.isArray(kept) || !kept.length) return [];
  const blocks = scanStream(String(text ?? "")).done;
  const out: KeptBlock[] = [];
  const seen = new Set<number>();
  for (const raw of kept) {
    if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0) continue;
    if (seen.has(raw) || raw >= blocks.length) continue;
    seen.add(raw);
    out.push({ index: raw, block: blocks[raw] });
  }
  return out;
}

/** 只留「能画出来的图」：列表页那一格不该冒出文字块或存资料那行。 */
export function keptViews(text: string, kept: unknown): KeptBlock[] {
  return keptBlocks(text, kept).filter((item) => item.block?.t === "view");
}
