/** 「存储位置」的 HTTP 口（D658）：读一份快照，几个动作。全部只给本机用。 */
import type http from "node:http";
import { brainLink } from "../brainlink.ts";
import { runningBatches, runningBundles } from "../e2e/runner.ts";
import { json } from "../http-io.ts";
import { StorageManager } from "./manager.ts";
import { StorageError } from "./prepare.ts";
import type { StorageCheck, StorageSnapshot } from "./protocol.ts";

export interface StorageRouteDeps {
  log: (line: string) => void;
  /** 有几个会话这一轮正在跑（切换会打断它们）。 */
  running: () => number;
  /** 停下来、退出；有壳时壳会拉起下一个脑，那个脑先搬家。 */
  restart: () => void;
  readBody: (req: http.IncomingMessage) => Promise<{ dir?: unknown } | null>;
}

export type StorageRoute = (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  publicReq: boolean,
) => Promise<boolean>;

export function storageRoute(deps: StorageRouteDeps): StorageRoute {
  const manager = new StorageManager({
    log: deps.log,
    busy: () => ({ running: deps.running(), e2e: runningBundles().length + runningBatches().length }),
    respawn: () => brainLink() !== null,
    deploying: () => ["running", "observing"].includes(brainLink()?.deployState.phase ?? "idle"),
  });
  process.on("exit", () => manager.dispose());

  /** 做一个动作，回最新的样子；不认识的动作回 `null`。`dir` 不给 = 默认位置。 */
  const act = (action: string, dir: string | null): StorageSnapshot | StorageCheck | null => {
    if (action === "check") return manager.check(dir ?? "");
    if (action === "start") manager.start(dir);
    else if (action === "cancel") manager.cancel();
    else if (action === "purge") manager.purge();
    else if (action === "switch") {
      manager.requestSwitch();
      setTimeout(deps.restart, 200); // 让这条回包先出去
    } else return null;
    return manager.snapshot();
  };

  return async (req, res, url, publicReq) => {
    if (url.pathname !== "/api/storage" && !url.pathname.startsWith("/api/storage/")) return false;
    if (publicReq) {
      json(res, 403, { code: "storage_public", error: "存储位置只能在本机改" });
      return true;
    }
    try {
      const out = await answer(req, url.pathname.slice("/api/storage/".length));
      if (out) json(res, 200, out);
      else json(res, 404, { code: "storage_unknown", error: "没有这个操作" });
    } catch (err) {
      replyError(res, err, deps.log);
    }
    return true;
  };

  async function answer(req: http.IncomingMessage, action: string): Promise<StorageSnapshot | StorageCheck | null> {
    if (!action) return req.method === "GET" ? manager.snapshot() : null;
    if (req.method !== "POST") return null;
    const body = await deps.readBody(req);
    return act(action, typeof body?.dir === "string" ? body.dir : null);
  }
}

function replyError(res: http.ServerResponse, err: unknown, log: (line: string) => void): void {
  if (err instanceof StorageError) return json(res, 409, { code: err.code, error: err.message, params: err.params });
  log(`storage: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  json(res, 500, { code: "storage_failed", error: err instanceof Error ? err.message : String(err) });
}
