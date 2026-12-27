/** 来源标记（D639）：只有 `"pi"` 是合法值，其它一律忽略（不升协议主版本号）。 */
export type Via = "pi";

export function viaOf(raw: unknown): { via?: "pi" } {
  return raw === "pi" ? { via: "pi" } : {};
}

export function viaFrom(obj: unknown): { via?: "pi" } {
  if (!obj || typeof obj !== "object") return {};
  return viaOf((obj as { via?: unknown }).via);
}
