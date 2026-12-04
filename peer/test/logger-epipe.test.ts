import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

/**
 * 回归：peer 的 stdout 管道断开后不能进入
 * `write EPIPE → uncaughtException → log() → console.log → write EPIPE` 的死循环。
 *
 * 用真子进程，因为 EPIPE 来自真实的管道：父进程把读端 destroy 掉，子进程下一次
 * console.log 才会撞上。修好之前这个夹具会写出几千行调用栈，几秒就能把 peer.log 刷到 MB 级。
 */
test("stdout 管道断开后不再 EPIPE 死循环", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "peer-epipe-"));
  const fixture = path.join(import.meta.dirname, "fixtures", "epipe-child.mjs");
  const child = spawn(process.execPath, [fixture, dir], { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (b: Buffer) => (stderr += b.toString()));

  // 先让它写出 boot，再把读端关掉：之后每一次 console.log 都是 EPIPE。
  await new Promise((r) => setTimeout(r, 60));
  child.stdout?.destroy();
  const [code] = await once(child, "exit");

  assert.equal(code, 0, `子进程应正常退出，stderr=${stderr.slice(-500)}`);
  const file = fs.readFileSync(path.join(dir, "peer.log"), "utf8");
  assert.doesNotMatch(file, /uncaughtException/, "EPIPE 不该再变成 uncaughtException");
  assert.equal(file.match(/控制台输出不可用/g)?.length, 1, "只落一行「控制台不可用」");
  const lines = file.trimEnd().split("\n");
  assert.ok(lines.length < 400, `日志不应爆炸：${lines.length} 行`);
  assert.match(file, /done crashes=0/);
  fs.rmSync(dir, { recursive: true, force: true });
});
