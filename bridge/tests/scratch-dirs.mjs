/**
 * 随手问的地盘（#86）：临时会话目录算在哪、怎么清。
 *
 * 纯函数级：直接 import paths.ts，不启动桥、不 spawn pi。这里钉的是「清空是幂等的、无条件安全的」
 * —— 桥启动时正是靠这一点，在任何会话存在之前把整个目录擦掉。
 *
 *   node bridge/tests/scratch-dirs.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resetScratchDir, scratchCwd, scratchRoot, scratchSessionsDir, statePath } from "../src/paths.ts";
import { planBootScratch, readScratchRecord, writeScratchRecord } from "../src/scratch-store.ts";

const KEY = "PI_WEB_STATE";
const saved = process.env[KEY];
const ROOT = path.join(os.tmpdir(), `pi-web-scratch-dirs-${process.pid}`);
fs.rmSync(ROOT, { recursive: true, force: true });

let n = 0;
const ok = (msg) => console.log(`  ok ${++n}  ${msg}`);

try {
  process.env[KEY] = ROOT;

  assert.equal(scratchRoot(), path.join(ROOT, "scratch"));
  assert.equal(scratchSessionsDir(), path.join(ROOT, "scratch", "sessions"));
  assert.equal(scratchCwd(), path.join(ROOT, "scratch", "cwd"));
  ok("三个路径都挂在 PI_WEB_STATE 下面（多开的第二份桥天然各清各的）");

  // 它必须在 pi 的会话根目录**之外**，否则就会被扫进列表。
  const { sessionsRoot } = await import("../src/paths.ts");
  assert.notEqual(path.dirname(scratchSessionsDir()), sessionsRoot());
  ok("临时会话目录不在 pi 的会话根目录里");

  resetScratchDir();
  assert.ok(fs.statSync(scratchSessionsDir()).isDirectory());
  assert.ok(fs.statSync(scratchCwd()).isDirectory());
  ok("第一次清理会建出两个空目录");

  fs.writeFileSync(path.join(scratchSessionsDir(), "leftover.jsonl"), "{}\n");
  fs.writeFileSync(path.join(scratchCwd(), "note.txt"), "x");
  resetScratchDir();
  assert.deepEqual(fs.readdirSync(scratchSessionsDir()), []);
  assert.deepEqual(fs.readdirSync(scratchCwd()), []);
  ok("残留（崩溃留下的会话文件、中性目录里的东西）被一起清掉");

  fs.rmSync(scratchRoot(), { recursive: true, force: true });
  resetScratchDir();
  assert.ok(fs.existsSync(scratchSessionsDir()));
  ok("目录整个不见了也不抛，直接重建");

  // 启动路径的语义：可以对着已经清空的目录再清一次。
  resetScratchDir();
  resetScratchDir();
  assert.deepEqual(fs.readdirSync(scratchRoot()).sort(), ["cwd", "sessions"]);
  ok("重复清理是幂等的，不会把目录删没了");

  // #1068：某一项被占着删不掉时 -> 其余项照删、失败要上报（不再静默吞掉）。
  fs.writeFileSync(path.join(scratchSessionsDir(), "stubborn.jsonl"), "{}\n");
  fs.writeFileSync(path.join(scratchCwd(), "throwaway.txt"), "x");
  const notes = [];
  resetScratchDir({
    log: (line) => notes.push(line),
    rm: (target) => {
      // 目录被活进程占着（Windows 上常见）：删它这一项失败，其余项照旧要清掉。
      if (target.endsWith("sessions")) throw new Error("EBUSY");
      fs.rmSync(target, { recursive: true, force: true });
    },
  });
  assert.ok(
    notes.some((l) => l.includes("sessions") && l.includes("EBUSY")),
    "删不掉的那一项要写进日志",
  );
  assert.deepEqual(fs.readdirSync(scratchCwd()), [], "其余项照样清掉，不因一项失败中止整轮");
  assert.ok(fs.existsSync(scratchSessionsDir()) && fs.existsSync(scratchCwd()), "两个目录照旧存在");
  ok("单项删除失败被上报，其余项照删");

  // 记录当前随手问的那份文件也住在临时目录里，整组清理时一起没了。
  fs.writeFileSync(path.join(scratchRoot(), "current.json"), '{"id":"x"}\n');
  resetScratchDir();
  assert.equal(fs.existsSync(path.join(scratchRoot(), "current.json")), false);
  ok("随手问的当前记录随临时目录一起清掉");

  // #1068：启动时清不清随手问临时目录的判定（纯函数）。
  assert.equal(planBootScratch(false, null, null), "wipe");
  assert.equal(planBootScratch(true, null, null), "defer");
  assert.equal(planBootScratch(true, ["s-1"], { id: "s-1", paused: false }), "keep");
  assert.equal(planBootScratch(true, [], { id: "s-1", paused: false }), "wipe");
  assert.equal(planBootScratch(true, [], { id: "s-1", paused: true }), "keep");
  assert.equal(planBootScratch(true, ["other"], null), "wipe");
  ok("启动清理判定：无壳清；有壳等快照，活着或暂停着才留，残留清掉");

  writeScratchRecord({ id: "s-9", paused: true });
  assert.deepEqual(readScratchRecord(), { id: "s-9", paused: true });
  resetScratchDir();
  assert.equal(readScratchRecord(), null);
  ok("当前随手问记录写了能读回、整组清理后没了");
} finally {
  if (saved === undefined) delete process.env[KEY];
  else process.env[KEY] = saved;
  fs.rmSync(ROOT, { recursive: true, force: true });
}

void statePath;
console.log(`\n${n} 项通过`);
