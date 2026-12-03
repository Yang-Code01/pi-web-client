/**
 * 提权终端的「另一半」：被 `-Verb RunAs` 拉起来、以管理员身份跑的小进程（D489 / D496）。
 *
 * Windows 不让未提权的父进程接管提权子进程的控制台，所以网页里的管理员终端不是桥直接 spawn 的：
 * 桥开一条随机名字的命名管道，用 UAC 拉起本脚本；本脚本（已提权）连回管道、自己用 node-pty 起 shell，
 * 再把输入输出按行 JSON 转发。桥那边把它当成普通终端（见 terminal.ts 的 `spawnElevated` / `ElevatedBroker`）。
 *
 * 两种用法：
 * - 一次性（D489，用户点「管理员」）：消息不带 `tid`，只起一个 shell，它退出本进程就退出；
 * - 常驻中转（D496，AI 的 `term_run({admin:true})`）：`spawn` 带 `keep: true` 与任务 id `tid`，
 *   同一条管道上可以起多个提权进程，各自退出不影响中转；管道断了才退出。
 *
 * 用法：node term-elevated-host.(js|ts) <pipe> <token>
 *
 * 管道断了（桥退出、授权作废、标签被关）就杀掉所有 shell 退出 —— 这里不留孤儿。
 */
import net from "node:net";
import { spawn } from "node:child_process";
import * as pty from "node-pty";
import { installHiddenFork } from "./hidden-fork.ts";

// 收 shell 时 node-pty 会 fork 一个进程枚举控制台，不许它弹窗口（见 hidden-fork.ts）。
installHiddenFork();

interface SpawnMsg {
  t: "spawn";
  tid?: string;
  /** 常驻中转：shell 退出后不退出本进程。 */
  keep?: boolean;
  file: string;
  args: string[];
  cwd: string;
  cols: number;
  rows: number;
  env: Record<string, string>;
}

type InMsg =
  | SpawnMsg
  | { t: "input"; tid?: string; d: string }
  | { t: "resize"; tid?: string; cols: number; rows: number }
  | { t: "kill"; tid?: string };

const [pipe, token] = process.argv.slice(2);
if (!pipe || !token) process.exit(2);

const procs = new Map<string, pty.IPty>();
let broker = false;
const sock = net.connect(pipe);
const send = (msg: Record<string, unknown>): void => {
  if (!sock.destroyed) sock.write(`${JSON.stringify(msg)}\n`);
};

/** 整棵进程树：shell 里再起的进程（node、安装器）也要一起走。本进程已提权，杀得动。 */
const killTree = (p: pty.IPty): void => {
  if (process.platform === "win32" && p.pid) {
    try {
      spawn("taskkill", ["/PID", String(p.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on(
        "error",
        () => {},
      );
    } catch {
      /* best effort */
    }
  }
  try {
    p.kill();
  } catch {
    /* already gone */
  }
};

let quitting = false;
const quit = (code: number): void => {
  // 只认第一次：之后管道 close 再触发的 quit(0) 不该把 spawn 失败的 quit(1) 盖掉。
  if (quitting) return;
  quitting = true;
  // 事件循环自己空了、下面两条都没来得及跑时，Node 也按这个码退。
  process.exitCode = code;
  for (const p of procs.values()) killTree(p);
  procs.clear();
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
  const tid = String(msg.tid ?? "");
  if (msg.t === "spawn") {
    if (msg.keep) broker = true;
    // 一次性模式只起一个 shell；常驻模式同一个 tid 不重复起。
    if (procs.has(tid) || (!broker && procs.size > 0)) return;
    let p: pty.IPty;
    try {
      p = pty.spawn(msg.file, msg.args, {
        name: "xterm-256color",
        cols: msg.cols,
        rows: msg.rows,
        cwd: msg.cwd,
        env: msg.env,
      });
    } catch (err) {
      send({ t: "error", tid, message: (err as Error).message });
      if (!broker) quit(1);
      return;
    }
    procs.set(tid, p);
    send({ t: "ready", tid, pid: p.pid });
    p.onData((d) => send({ t: "data", tid, d }));
    p.onExit(({ exitCode }) => {
      if (procs.get(tid) === p) procs.delete(tid);
      send({ t: "exit", tid, code: exitCode });
      if (!broker) quit(0);
    });
    return;
  }
  const p = procs.get(tid);
  if (!p) return;
  if (msg.t === "input") p.write(String(msg.d));
  else if (msg.t === "resize") {
    try {
      p.resize(msg.cols, msg.rows);
    } catch {
      /* shell may be exiting */
    }
  } else if (msg.t === "kill") {
    if (broker) killTree(p);
    else quit(0);
  }
}
