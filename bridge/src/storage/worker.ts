/**
 * 搬家的重活都在这个子进程里做（D658）：统计、联机复制、删除。
 *
 * 为什么不在脑里直接做：几万个小文件会把 libuv 那几条线程占满，聊天、读会话都得排队。放在子进程里还顺带
 * 解决了「脑被换掉时怎么停」—— 它的 stdin 一断就自己退，副本留着，下次只补差量。
 *
 * 用法：stdin 收一行 `Order`，stdout 每行一条 `Report`。
 */
import { createInterface } from "node:readline";
import { freeBytes, HEADROOM } from "./prepare.ts";
import { codeOf, measureTree, removeTree, syncTree, type TreeSize } from "./tree.ts";

export interface Order {
  cmd: "measure" | "copy" | "remove";
  items: { key: string; from: string; to?: string }[];
}

export type Report =
  | { t: "size"; key: string; bytes: number; files: number }
  | { t: "total"; bytes: number; files: number }
  | { t: "progress"; bytes: number; files: number; current: string }
  | { t: "done" }
  | { t: "error"; code: string; message: string; params?: Record<string, number> };

/** 进度最多这么密：每个文件都报一次，管道和页面都受不了。 */
const EVERY_MS = 200;

function report(msg: Report): void {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

class Meter {
  private bytes = 0;
  private files = 0;
  private at = 0;
  current = "";
  readonly hooks = {
    onBytes: (n: number): void => {
      this.bytes += n;
      this.tick();
    },
    onFile: (): void => {
      this.files += 1;
      this.tick();
    },
  };
  private tick(): void {
    if (Date.now() - this.at >= EVERY_MS) this.flush();
  }
  flush(): void {
    this.at = Date.now();
    report({ t: "progress", bytes: this.bytes, files: this.files, current: this.current });
  }
}

async function measureAll(paths: string[]): Promise<TreeSize> {
  const total: TreeSize = { bytes: 0, files: 0 };
  for (const one of paths) {
    const size = await measureTree(one);
    total.bytes += size.bytes;
    total.files += size.files;
  }
  return total;
}

async function measure(order: Order): Promise<void> {
  for (const item of order.items) report({ t: "size", key: item.key, ...(await measureTree(item.from)) });
}

async function copy(order: Order): Promise<void> {
  const items = order.items.filter((item): item is typeof item & { to: string } => Boolean(item.to));
  const total = await measureAll(items.map((item) => item.from));
  report({ t: "total", ...total });
  // 已经复制过去的那部分不再占新空间：继续上次的复制时，按总量去要空间会冤枉它。
  const have = await measureAll(items.map((item) => item.to));
  const need = Math.max(0, total.bytes - have.bytes);
  const free = items.length ? freeBytes(items[0].to) : null;
  if (free !== null && free - need < HEADROOM) {
    report({ t: "error", code: "storage_no_space", message: "空间不够", params: { need, free } });
    return;
  }
  const meter = new Meter();
  for (const item of items) {
    meter.current = item.key;
    await syncTree(item.from, item.to, { ...meter.hooks, lenient: true });
  }
  meter.flush();
  report({ t: "done" });
}

async function remove(order: Order): Promise<void> {
  report({ t: "total", ...(await measureAll(order.items.map((item) => item.from))) });
  const meter = new Meter();
  for (const item of order.items) {
    meter.current = item.key;
    await removeTree(item.from, meter.hooks);
  }
  meter.flush();
  report({ t: "done" });
}

async function main(): Promise<void> {
  const lines = createInterface({ input: process.stdin });
  const first = await new Promise<string>((resolve) => lines.once("line", resolve));
  // 父进程没了（换脑、停机、崩溃）管道就断：别变成没人管的后台进程接着写盘。
  lines.on("close", () => process.exit(3));
  const order = JSON.parse(first) as Order;
  try {
    if (order.cmd === "measure") {
      await measure(order);
      report({ t: "done" });
    } else if (order.cmd === "copy") await copy(order);
    else await remove(order);
  } catch (err) {
    report({ t: "error", code: codeOf(err) || "ERROR", message: err instanceof Error ? err.message : String(err) });
  }
  // 管道写是异步的：等最后一行真的出去了再退，否则父进程会把「做完了」当成「崩了」。
  process.stdout.write("", () => process.exit(0));
}

void main();
