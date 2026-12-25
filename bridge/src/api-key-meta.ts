/** `apiKey` 配置值的形状判定（models.json / auth.json 共用）：永不回显明文。 */
export type ApiKeyMode = "none" | "env" | "command" | "literal";

export interface ApiKeyMeta {
  mode: ApiKeyMode;
  /** 仅 env / command 模式返回原文；literal 与 none 恒为空串。 */
  display: string;
}

export const ENV_REF_RE = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/;

export function classifyApiKey(raw: unknown): ApiKeyMeta {
  if (typeof raw !== "string" || !raw.trim()) return { mode: "none", display: "" };
  const t = raw.trim();
  if (t.startsWith("!")) return { mode: "command", display: t };
  if (ENV_REF_RE.test(t)) return { mode: "env", display: t };
  return { mode: "literal", display: "" };
}
