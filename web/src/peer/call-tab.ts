/** 当前文档的 id：每次加载都不同，复制标签页也不会共用。 */
export function tabId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return Math.random().toString(36).slice(2);
  }
}
