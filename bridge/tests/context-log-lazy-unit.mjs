/**
 * D556：桥侧 ctxlog 的「先报有、后取明细」。
 *
 * 切会话 / 冷启只推一帧 meta（`lazy: true`，不带行），明细由上下文面板经
 * `GET /api/context/log?id=` 自己取；取过的行数变成新的增量基线，之后 `emitCtxLog`
 * 只推尾巴。跑法：
 *
 *   node --experimental-transform-types --test bridge/tests/context-log-lazy-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const { emitCtxLog, emitCtxLogMeta, takeCtxLogSnapshot, contextLogApi } = await import(
  pathToFileURL(path.join(REPO, "bridge", "src", "context-log.ts")).href
);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ctxlog-lazy-"));
let n = 0;

/** 每个用例一份文件 + 一份 host，免得追加的行串到下一个用例。 */
function makeHost(kinds = ["a", "b", "c"]) {
  const file = path.join(tmp, `log-${++n}.jsonl`);
  fs.writeFileSync(file, kinds.map((kind, i) => JSON.stringify({ seq: i + 1, kind })).join("\n") + "\n");
  const frames = [];
  return {
    file,
    frames,
    host: {
      state: { id: "s1" },
      ctxBaseline: null,
      contextLogFile: () => file,
      emitWs: (payload) => frames.push(payload),
    },
  };
}

test("切会话只报「有」：一帧 meta，不带行，基线清空", () => {
  const { frames, host } = makeHost();
  host.ctxBaseline = 3;
  emitCtxLogMeta(host);
  assert.equal(host.ctxBaseline, null, "基线清空 —— 之后的增量不跟着推");
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0], { type: "ctxlog", sessionId: "s1", full: true, total: 0, lines: [], lazy: true });
});

test("基线是 null 时增量连文件都不读", () => {
  const { frames, host } = makeHost();
  emitCtxLog(host);
  assert.equal(frames.length, 0);
});

test("panel 取明细：整份给出去，行数变成新基线", () => {
  const { host } = makeHost();
  const lines = takeCtxLogSnapshot(host);
  assert.deepEqual(
    lines.map((l) => l.kind),
    ["a", "b", "c"],
  );
  assert.equal(host.ctxBaseline, 3);
});

test("取过明细之后，增量只从基线往后推", () => {
  const { file, frames, host } = makeHost();
  takeCtxLogSnapshot(host);
  fs.appendFileSync(file, JSON.stringify({ seq: 4, kind: "d" }) + "\n");
  emitCtxLog(host);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].full, false);
  assert.deepEqual(
    frames[0].lines.map((l) => l.kind),
    ["d"],
  );
  assert.equal(host.ctxBaseline, 4);
});

test("没有新行时不推空帧", () => {
  const { frames, host } = makeHost();
  takeCtxLogSnapshot(host);
  emitCtxLog(host);
  assert.equal(frames.length, 0);
});

function fakeRes() {
  const res = {
    status: 0,
    headers: {},
    body: "",
    writeHead(status, headers) {
      res.status = status;
      res.headers = headers ?? {};
    },
    end(text) {
      res.body = text;
    },
  };
  return res;
}

test("GET /api/context/log：认识的会话 200 + 明细", () => {
  const { host } = makeHost();
  const res = fakeRes();
  const session = { takeContextLogSnapshot: () => takeCtxLogSnapshot(host) };
  contextLogApi(res, new URL("http://x/api/context/log?id=s1"), { get: (id) => (id === "s1" ? session : undefined) });
  assert.equal(res.status, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.sessionId, "s1");
  assert.equal(body.total, 3);
  assert.equal(body.lines.length, 3);
});

test("GET /api/context/log：不认识的会话 404，不替面板猜", () => {
  const res = fakeRes();
  contextLogApi(res, new URL("http://x/api/context/log?id=nope"), { get: () => undefined });
  assert.equal(res.status, 404);
  assert.deepEqual(JSON.parse(res.body), { error: "no_session" });
});
