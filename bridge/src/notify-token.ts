/**
 * D389：`/api/notify` 的凭据。一个本机 token 文件（首次用到时生成、600），脚本可以
 * `curl -H "X-Notify-Token: $(cat <state>/notify-token)"`。它只证明「你有本机文件系统权限」，
 * 所以回环之外一律不认（路由那边还挡了隧道）。
 *
 * 从 index.ts 搬出来给截屏问的接入代码腾行数预算（size-budget 只许变小）。
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { statePath } from "./paths.ts";

export function notifyToken(): string {
  const file = statePath("notify-token");
  try {
    const existing = fs.readFileSync(file, "utf8").trim();
    if (existing) return existing;
  } catch {
    /* 还没有：生成一份 */
  }
  const token = randomUUID().replace(/-/g, "");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, token, { mode: 0o600 });
  return token;
}
