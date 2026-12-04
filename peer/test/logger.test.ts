import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_PEER_LOG_MAX_BYTES, PeerLogger } from "../src/logger.ts";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "peer-logger-"));
const read = (dir: string) => fs.readFileSync(path.join(dir, "peer.log"), "utf8");

test("stdout 报 EPIPE 之后只写文件：控制台不再被调用，说明只落一行", () => {
  const dir = tmp();
  const out: string[] = [];
  const stdout = new EventEmitter();
  const stderr = new EventEmitter();
  const logger = new PeerLogger({ dir, out: (line) => out.push(line) });
  logger.guardStreams({ stdout, stderr });

  logger.log("before");
  assert.equal(out.length, 1);
  stdout.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
  assert.equal(logger.consoleBroken, true);

  logger.log("after");
  assert.equal(out.length, 1, "控制台这一路必须已经关掉");
  const file = read(dir);
  assert.match(file, /before/);
  assert.match(file, /控制台输出不可用（EPIPE），之后只写 peer.log/);
  assert.match(file, /after/);
  assert.equal(file.match(/控制台输出不可用/g)?.length, 1, "只说明一次，不跟着错误刷屏");

  // stderr 的第二个错误也不该再写说明。
  stderr.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
  assert.equal(read(dir).match(/控制台输出不可用/g)?.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("控制台出口同步抛错也不逃成 uncaughtException，之后只写文件", () => {
  const dir = tmp();
  const logger = new PeerLogger({
    dir,
    out: () => {
      throw Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
    },
  });
  assert.doesNotThrow(() => logger.log("boom"));
  assert.equal(logger.consoleBroken, true);
  assert.match(read(dir), /boom/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("peer.log 越过上限轮转，只留一代", () => {
  const dir = tmp();
  const logger = new PeerLogger({
    dir,
    maxBytes: 80,
    now: () => new Date("2026-01-01T00:00:00.000Z"),
    out: () => {},
  });
  // 每行 32 字节：写 4 行只轮转一次，`.1` 里应当是前两行。
  for (let i = 0; i < 4; i += 1) logger.log(`line ${i}`);
  const file = path.join(dir, "peer.log");
  assert.equal(fs.existsSync(`${file}.1`), true, "越过上限后要有一代备份");
  assert.ok(fs.statSync(file).size <= 80, "当前这一代不超过上限");
  assert.ok(fs.readFileSync(`${file}.1`, "utf8").includes("line 0"), ".1 留的是轮转前的上一代");
  assert.equal(fs.existsSync(`${file}.2`), false, "只留一代");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("maxBytes=0：保持老行为，不轮转", () => {
  const dir = tmp();
  const logger = new PeerLogger({ dir, maxBytes: 0, out: () => {} });
  for (let i = 0; i < 20; i += 1) logger.log(`line ${i}`);
  const file = path.join(dir, "peer.log");
  assert.equal(fs.existsSync(`${file}.1`), false);
  assert.equal(fs.readFileSync(file, "utf8").trimEnd().split("\n").length, 20);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("默认上限是 8 MB", () => {
  assert.equal(DEFAULT_PEER_LOG_MAX_BYTES, 8 * 1024 * 1024);
});
