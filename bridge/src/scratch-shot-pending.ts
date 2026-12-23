/**
 * 截屏问（#1111）：待发区落盘读写 + 跨进程共用的图片校验 / 管道路径小工具。
 *
 * 待发区里的截图可能因为「暂停后随手问被清空 / 桥热部署重启 / 补发到一半失败」而跨进程留存，
 * 所以落盘与回读必须兜住坏文件、超大 base64、非 jpeg/png 项，绝不把半个坏快照喂给会话。
 */
import fs from "node:fs";
import path from "node:path";
import type { ScratchShotImage, ScratchShotPendingView } from "./scratch-shot-protocol.ts";

export const MAX_IMAGE_DATA = 12 * 1024 * 1024;
const MAX_PENDING_ITEMS = 50;
const CAPTURE_IMAGE_TYPES = new Set(["image/jpeg", "image/png"]);

/** 校验一张待上传/已缓存的截图：base64 正文 + jpeg/png。 */
export function isScratchShotImage(raw: unknown): raw is ScratchShotImage {
  if (!raw || typeof raw !== "object") return false;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.data !== "string" || !rec.data) return false;
  if (rec.data.length > MAX_IMAGE_DATA || !/^[A-Za-z0-9+/=\r\n]+$/.test(rec.data)) return false;
  return typeof rec.mimeType === "string" && CAPTURE_IMAGE_TYPES.has(rec.mimeType);
}

function isPendingItem(raw: unknown): raw is ScratchShotPendingView {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.id !== "string" || !rec.id || typeof rec.text !== "string" || !rec.text.trim()) return false;
  return Array.isArray(rec.images) && rec.images.length > 0 && rec.images.every(isScratchShotImage);
}

/** 读持久化的待发区；文件不存在、损坏或不是数组都退回 `[]`。 */
export function readPendingFile(file: string): ScratchShotPendingView[] {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(isPendingItem)
      .slice(0, MAX_PENDING_ITEMS)
      .map((item) => ({
        id: item.id,
        text: item.text,
        images: item.images.map((img) => ({ data: img.data, mimeType: img.mimeType })),
      }));
  } catch {
    return [];
  }
}

/** 原子写待发区（先写 `.tmp` 再 rename，进程中途被杀也不会留下半个 JSON）。 */
export function writePendingFile(
  file: string,
  items: readonly ScratchShotPendingView[],
  log: (line: string) => void,
): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(items)}\n`, "utf8");
    fs.renameSync(tmp, file);
  } catch (err) {
    log(`scratch-shot: 待发区写盘失败（${file}）：${err instanceof Error ? err.message : String(err)}`);
  }
}

/** 助手与桥共享的本地触发管道名（名字里带本次桥运行的随机 token，不对外暴露）。 */
export function shotPipePath(token: string): string {
  return process.platform === "win32" ? `\\\\.\\pipe\\pwc-shot-${token}` : `/tmp/pwc-shot-${token}.sock`;
}
