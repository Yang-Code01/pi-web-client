/**
 * `Messages` 需要的那些依赖 —— 单独放一份，是为了让「谁能给谁发消息」这件事有一个可读的
 * 形状（构造器里那 12 行内联类型一长串，看的人分不清哪些是它会用到的）。
 *
 * 拆成模块只为给 `messages.ts` 的行数预算让位（D498、`docs/PLAN-app-split.md` §3）。
 */
import type { PeerConfig } from "./config.ts";
import type { Discovery } from "./discovery.ts";
import type { History } from "./history.ts";
import type { Outbox } from "./outbox.ts";
import type { Relations } from "./peers.ts";
import type { Groups } from "./groups.ts";
import type { Reads } from "./reads.ts";

export interface MessagesCtx {
  cfg: PeerConfig;
  nodeId: string;
  discovery: Discovery;
  history: History;
  outbox: Outbox | null;
  relations: Relations;
  groups: Groups;
  reads: Reads;
  log: (msg: string) => void;
}
