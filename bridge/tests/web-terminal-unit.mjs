/**
 * `term_run` 等结果时终端标签被用户关掉（#1183：进度条上可以单停一条）：给模型的话要说清命令已停。
 *
 * Run: node --experimental-strip-types bridge/tests/web-terminal-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import webTerminal from "../ext/web-terminal.ts";

async function termRunWith(readReply) {
  const tools = new Map();
  webTerminal({ registerTool: (tool) => tools.set(tool.name, tool), on: () => {} });
  process.env.PI_WEB_LOOPBACK = "http://bridge.invalid";
  process.env.PI_WEB_LOOPBACK_TOKEN = "t";
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => Response.json(String(url).endsWith("/run") ? { ok: true, id: "t1" } : readReply);
  try {
    const result = await tools.get("term_run").execute("c1", { command: "npm i" });
    return result.content[0].text;
  } finally {
    globalThis.fetch = real;
  }
}

test("标签不存在了：说明标签被关闭、命令已停止", async () => {
  const text = await termRunWith({ ok: false, reason: "not-found", text: "没有这个终端" });
  assert.match(text, /终端标签 t1 被关掉/);
  assert.match(text, /命令已经停止/);
  assert.doesNotMatch(text, /可能还在跑/);
});

test("别的读取失败仍说命令可能还在跑", async () => {
  const text = await termRunWith({ ok: false, reason: "http-500", text: "boom" });
  assert.match(text, /可能还在跑/);
});
