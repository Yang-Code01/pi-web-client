/**
 * 剪贴板复制带提示（从 app.ts 搬出，体积棘轮）：http 局域网（非安全上下文）
 * 浏览器不给剪贴板，走 fail 回调由调用方提示。
 */
export function copyClipboard(text: string, ok: () => void, fail: () => void): void {
  if (navigator.clipboard) void navigator.clipboard.writeText(text).then(ok, fail);
  else fail();
}
