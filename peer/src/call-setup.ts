import type { PeerConfig } from "./config.ts";
import type { Discovery } from "./discovery.ts";
import type { History } from "./history.ts";
import { CallService } from "./call.ts";

/** 通话服务的依赖装配：`http.ts` 只调用它，避免把一堆默认值又塞回请求处理里。 */
export function createCalls(input: {
  nodeId: string;
  cfg: PeerConfig;
  discovery: Discovery;
  history: History;
  log: (msg: string) => void;
}): CallService {
  return new CallService({
    nodeId: input.nodeId,
    nickname: input.cfg.nickname,
    port: input.cfg.port,
    dnd: () => input.cfg.dnd,
    discovery: input.discovery,
    history: input.history,
    bridgePort: Number(process.env.PI_BRIDGE_PORT) || 7864,
    media: input.cfg.media,
    log: input.log,
  });
}
