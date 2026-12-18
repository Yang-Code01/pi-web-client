/**
 * 会话的来历：这条会话是本桥开的（`web`）还是从磁盘 / 终端捡来的（`disk`）。
 * 移出 `sessions.ts`（#1068，行数棘轮）；文件本身不记谁开的，所以跨重启落一份到
 * `web-sessions.json`，侧栏要靠它把网页会话与终端会话分开。
 */
import { readJson, statePath, writeJson } from "./paths.ts";

let webOrigins: Set<string> | null = null;

function readWebOrigins(): Set<string> {
  if (webOrigins) return webOrigins;
  const raw = readJson<unknown>(statePath("web-sessions.json"), []);
  webOrigins = new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : []);
  return webOrigins;
}

export function setWebOrigin(id: string, on: boolean): void {
  const all = readWebOrigins();
  if (all.has(id) === on) return;
  if (on) all.add(id);
  else all.delete(id);
  try {
    writeJson(statePath("web-sessions.json"), [...all]);
  } catch {
    /* an unwritable state dir only costs persistence */
  }
}

export function forgetOrigin(id: string): void {
  setWebOrigin(id, false);
}

export function originOf(id: string): "web" | "disk" {
  return readWebOrigins().has(id) ? "web" : "disk";
}
