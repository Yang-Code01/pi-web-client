import { tr } from "../i18n/index.ts";
import { peerFileUrl } from "./file-url.ts";

/**
 * 内网通里的「复制」：一段文字、一张图。
 *
 * 文字一直是 `navigator.clipboard.writeText`；图片（用户 2026-12-02 第 ③ 条）之前完全没路
 * —— 点气泡只复制正文、菜单里只有「复制文字」。图片走 `clipboard.write` + `ClipboardItem`，
 * **只认 PNG**：Chromium 的剪贴板对 image/jpeg、image/webp 支持不全，GIF 更是没有对应格式，
 * 所以非 PNG 先落到 canvas 上重编一次（动图变第一帧，这是取舍，写在 D 里）。
 *
 * 失败一律返回 false 交给调用方说人话（右键另存 / 「下载」还在，不是死路）。
 */

/** `type` 由调用方给一句提示（页面的 `toast`）：模块不 import 页面状态，免得绕回去。 */
type Say = (text: string) => void;

/**
 * 复制一段文字。`ok` 是成功时那句提示（默认「已复制」）：
 * 同一条路上失败提示不能被后面一句成功盖掉（评审 #854-10），所以只在这里说一次。
 */
export async function copyText(text: string, say: Say, ok = tr("已复制")): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    say(ok);
  } catch {
    say(tr("复制不了，手动选吧"));
  }
}

/** 复制一张聊天里的图片（`id` 是取字节用的那一个：图片消息是消息 id，混合消息是 `fileId`）。 */
export async function copyImage(id: string, say: Say): Promise<void> {
  const ok = await copyImageBytes(peerFileUrl(id));
  say(ok ? tr("已复制图片") : tr("复制不了这张图"));
}

async function copyImageBytes(src: string): Promise<boolean> {
  if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) return false;
  try {
    const res = await fetch(src);
    if (!res.ok) return false;
    const blob = await res.blob();
    const png = blob.type === "image/png" ? blob : await toPng(blob);
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    return true;
  } catch {
    return false;
  }
}

/** 转 PNG：剪贴板只吃这一种；顺手把动图压成第一帧。 */
async function toPng(blob: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no 2d context");
    ctx.drawImage(bitmap, 0, 0);
    const out = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
    if (!out) throw new Error("toBlob failed");
    return out;
  } finally {
    bitmap.close();
  }
}
