/**
 * 提权终端的「另一半」：被 `-Verb RunAs` 拉起来、以管理员身份跑的小进程（D-admin-term）。
 *
 * Windows 不让未提权的父进程接管提权子进程的控制台，所以网页里的管理员终端不是桥直接 spawn 的：
 * 桥开一条随机名字的命名管道，用 UAC 拉起本脚本；本脚本（已提权）连回管道、自己用 node-pty 起 shell，
 * 再把输入输出按行 JSON 转发。桥那边把它当成普通终端（见 terminal.ts 的 `spawnElevated`）。
 *
 * 用法：node term-elevated-host.(js|ts) <pipe> <token>
 *
 * 管道断了（桥退出、标签被关）就杀掉 shell 退出；shell 退出就报 exit 再退出 —— 这里不留孤儿。
 */
import net from "node:net";
import * as pty from "node-pty";

interface SpawnMsg {
  t: "spawn";
  file: string;
  args: string[];
  cwd: string;
  cols: number;
  rows: number;
  env: Record<string, string>;
}

type InMsg = SpawnMsg | { t: "input"; d: string } | { t: "resize"; cols: number; rows: number } | { t: "kill" };

const [pipe, token] = process.argv.slice(2);
if (!pipe || !token) process.exit(2);

let proc: pty.IPty | null = null;
const sock = net.connect(pipe);
const send = (msg: Record<string, unknown>): void => {
  if (!sock.destroyed) sock.write(`${JSON.stringify(msg)}\n`);
};
let quitting = false;
const quit = (code: number): void => {
  // 只认第一次：之后管道 close 再触发的 quit(0) 不该把 spawn 失败的 quit(1) 盖掉。
  if (quitting) return;
  quitting = true;
  // 事件循环自己空了、下面两条都没来得及跑时，Node 也按这个码退。
  process.exitCode = code;
  try {
    proc?.kill();
  } catch {
    /* already gone */
  }
  sock.end(() => process.exit(code));
  // `end` 的回调在对端已断时可能不来：别挂着。
  setTimeout(() => process.exit(code), 1000).unref();
};

sock.on("connect", () => send({ t: "hello", token, pid: process.pid }));
sock.on("error", () => quit(1));
sock.on("close", () => quit(0));

let pending = "";
sock.setEncoding("utf8");
sock.on("data", (chunk: string) => {
  pending += chunk;
  let nl = pending.indexOf("\n");
  while (nl >= 0) {
    const line = pending.slice(0, nl);
    pending = pending.slice(nl + 1);
    nl = pending.indexOf("\n");
    let msg: InMsg;
    try {
      msg = JSON.parse(line) as InMsg;
    } catch {
      continue;
    }
    handle(msg);
  }
});

function handle(msg: InMsg): void {
  if (msg.t === "spawn") {
    if (proc) return;
    try {
      proc = pty.spawn(msg.file, msg.args, { name: "xterm-256color", cols: msg.cols, rows: msg.rows, cwd: msg.cwd, env: msg.env });
    } catch (err) {
      send({ t: "error", message: (err as Error).message });
      quit(1);
      return;
    }
    send({ t: "ready" });
    proc.onData((d) => send({ t: "data", d }));
    proc.onExit(({ exitCode }) => {
      send({ t: "exit", code: exitCode });
      proc = null;
      quit(0);
    });
    return;
  }
  if (!proc) return;
  if (msg.t === "input") proc.write(String(msg.d));
  else if (msg.t === "resize") {
    try {
      proc.resize(msg.cols, msg.rows);
    } catch {
      /* shell may be exiting */
    }
  } else if (msg.t === "kill") quit(0);
}
