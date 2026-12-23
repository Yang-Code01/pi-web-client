/** 桥的启动配置（端口 / 监听地址 / 隧道 / 内网通端口）：从 index.ts 搬出来给截屏问腾行数预算。 */
import { readJson, statePath } from "./paths.ts";

export interface Config {
  port: number;
  host: string;
  tunnelAuto: boolean;
  /** 局域网 peer 的 HTTP 端口（#45）；`PI_PEER=0` 关掉整块功能。 */
  peerPort: number;
}

export function loadConfig(): Config {
  const cfg = readJson<Partial<Config>>(statePath("config.json"), {});
  const portEnv = process.env.PI_WEB_PORT;
  const port = Number(portEnv?.length ? portEnv : typeof cfg.port === "number" && cfg.port ? cfg.port : 7864);
  const hostEnv = process.env.PI_WEB_HOST;
  const host = hostEnv?.length ? hostEnv : typeof cfg.host === "string" && cfg.host ? cfg.host : "127.0.0.1";
  const tunnelAuto = process.env.PI_WEB_TUNNEL === "1" ? true : cfg.tunnelAuto === true;
  const peerEnv = process.env.PI_PEER_PORT;
  const peerPort = Number(peerEnv?.length ? peerEnv : 7865);
  return { port, host, tunnelAuto, peerPort };
}
