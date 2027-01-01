/**
 * 放映入口：桥端 /raw/<token>/<rel> 拿字节 → 解包 → 预解码图片 → 开放映。
 *
 * 字节走现成的 /raw 口（serveRaw，bridge/src/preview.ts）：token 与 /api/preview 同一张、
 * root 钉死 + isUnder 防越界，桥端零改动。坏包 / 非 pptx 抛错，调用方（app.ts）负责
 * 回落到 D209 的 PDF 翻页路（本机有 PowerPoint 时那条路更准）。
 */
import type { PreviewInfo } from "../../types.ts";
import { parsePptx } from "./oxml.ts";
import { primeImages, type RenderCache } from "./render.ts";
import { openWpsShow, type ShowHandle } from "./show.ts";

export async function openWpsShowFor(info: PreviewInfo, onExit: () => void): Promise<ShowHandle> {
  const res = await fetch(`/raw/${info.token}/${info.rel}`);
  if (!res.ok) throw new Error(`/raw 取字节失败：${res.status}`);
  const buf = await res.arrayBuffer();
  const deck = await parsePptx(buf);
  if (!deck.slides.length) throw new Error("包里一页幻灯片都没有");
  const cache: RenderCache = { images: new Map() };
  await primeImages(cache, deck);
  return openWpsShow(deck, cache, onExit);
}
