/**
 * 跑一轮热部署 worker（`scripts/hotdeploy.mjs`）。
 *
 * 单独一个文件管两件事：
 * - spawn 失败（EAGAIN、入口被删）只发 `error`、不发 `exit`：不接住就是未捕获异常崩壳，await 也
 *   永远不结算，deploy 卡在 running，之后每一轮都被「已有一轮在跑」吞掉。
 * - 失败原因：退出码只说「失败」，原因在 worker 写的 state.json 里（见 `hotdeploy.ts` 的
 *   `deployFailReason`）。
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { deployFailReason } from "../hotdeploy.ts";

export interface DeployRunOptions {
  root: string;
  port: number;
  /** 壳与 worker 之间的会话通道。 */
  sock: string;
  /** 正在跑的脑的 buildId；空串表示没有脑，不短路。 */
  brainBuildId: string;
  branch?: string;
  stash?: boolean;
  log: (line: string) => void;
}

export interface DeployRunResult {
  code: number;
  spawnError: Error | null;
  /** 失败时给用户看的一句话（尽量带上 worker 报的真实原因）；成功时是空串。 */
  reason: string;
}

export async function runDeployWorker(opts: DeployRunOptions): Promise<DeployRunResult> {
  const { root, port, sock, brainBuildId, branch, stash, log } = opts;
  // 壳自己的参数一律用「开关 + 值」的写法：worker 是 indexOf 找开关、取下一个参数。
  const args = [path.join(root, "scripts", "hotdeploy.mjs"), "--mode", "brain", "--port", String(port)];
  if (branch) args.push("--branch", branch);
  if (stash) args.push("--stash");
  // 「已是最新」要比的是正在跑的脑，不是磁盘上的产物：上一轮编好了、换脑失败时两者不一样。
  args.push("--running", brainBuildId);
  log(`部署开始：node ${args.join(" ")}`);
  const startedAt = Date.now();
  const child = spawn(process.execPath, args, {
    cwd: root,
    env: { ...process.env, PI_WEB_PORT: String(port), PI_HOST_LINK: sock },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const relay = (chunk: Buffer): void => {
    for (const line of chunk.toString("utf8").split("\n")) if (line.trim()) log(`deploy| ${line}`);
  };
  child.stdout.on("data", relay);
  child.stderr.on("data", relay);
  const spawnState = { error: null as Error | null };
  const code: number = await new Promise<number>((resolve) => {
    let settled = false;
    const done = (n: number): void => {
      if (settled) return;
      settled = true;
      resolve(n);
    };
    child.on("error", (err) => {
      spawnState.error = err;
      log(`部署子进程起不来：${err.message}`);
      done(-1);
    });
    child.on("exit", (c, s) => done(c ?? (s ? 1 : 0)));
  });
  const failed = spawnState.error !== null || code !== 0;
  return {
    code,
    spawnError: spawnState.error,
    reason: failed ? deployFailReason(spawnState.error, code, startedAt) : "",
  };
}
