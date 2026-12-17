/**
 * 会话分享后继续聊天的回归：Copilot Responses 的条目带着「只有原连接认」的 item id /
 * encrypted_content / signature，直接在接收端重放会得到 401
 * `input item ID does not belong to this connection`（真实症状，见 #1054）。
 *
 * 这里用真实 pi + 本地假 Copilot 端点跑一遍：先做快照 + fork，再让 pi 在 fork 出的会话上
 * 发一句话；假端点只要看到历史里带连接绑定的 item state 就按 Copilot 的口径回 401。
 *
 * 跑法：`npm run build:bridge && node bridge/tests/session-share-replay.mjs`
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  acceptedSharesFile,
  forkSharedSession,
  markAcceptedShare,
  writeBranchSnapshot,
} from "../dist/peer-session-share.js";
import { acceptSessionShare } from "../dist/peer-session-share-api.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ROOT = path.join(REPO, ".scratch", "session-share-replay");
const AGENT = path.join(ROOT, "agent");
const TARGET = path.join(ROOT, "target");
const SESSIONS = path.join(ROOT, "sessions");
const SOURCE = path.join(ROOT, "source.jsonl");
const SNAPSHOT = path.join(ROOT, "snapshot.jsonl");
const LEGACY = path.join(ROOT, "legacy.jsonl");
const SOURCE_ID = "0190cccc-0000-7000-8000-0000000000a1";

fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(AGENT, { recursive: true });
fs.mkdirSync(TARGET, { recursive: true });
fs.mkdirSync(SESSIONS, { recursive: true });
process.env.PI_WEB_STATE = path.join(ROOT, "state");
process.env.PI_WEB_PI_PKG =
  process.env.PI_WEB_PI_PKG ??
  path.join(path.dirname(process.execPath), "node_modules", "@earendil-works", "pi-coding-agent");

const t = (n) => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();
// Copilot 的 item id 是不透明的长串（实测 424 字符），加密的 reasoning / item state 都在里面。
const CONNECTION_ID = crypto.randomBytes(318).toString("base64");
const callBase = "call_0123456789abcdef";
const usage = {
  input: 1,
  output: 1,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 2,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};
const user = (id, parentId, text, n) => ({
  type: "message",
  id,
  parentId,
  timestamp: t(n),
  message: { role: "user", content: [{ type: "text", text }], timestamp: Date.parse(t(n)) },
});
const assistant = (id, parentId, text, n) => ({
  type: "message",
  id,
  parentId,
  timestamp: t(n),
  message: {
    role: "assistant",
    content: [
      {
        type: "thinking",
        thinking: "old thought",
        thinkingSignature: JSON.stringify({
          type: "reasoning",
          id: CONNECTION_ID,
          encrypted_content: `enc:${CONNECTION_ID}`,
          summary: [],
          content: [],
        }),
      },
      { type: "text", text, textSignature: JSON.stringify({ v: 1, id: CONNECTION_ID }) },
      { type: "toolCall", id: `${callBase}|${CONNECTION_ID}`, name: "read", arguments: { path: "a.txt" } },
    ],
    api: "openai-responses",
    provider: "github-copilot",
    model: "gpt-6.2-sol",
    usage,
    stopReason: "toolUse",
    responseId: CONNECTION_ID,
    timestamp: Date.parse(t(n)),
  },
});
const toolResult = (id, parentId, callId, n) => ({
  type: "message",
  id,
  parentId,
  timestamp: t(n),
  message: {
    role: "toolResult",
    toolCallId: callId,
    toolName: "read",
    content: [{ type: "text", text: "hello" }],
    isError: false,
    timestamp: Date.parse(t(n)),
  },
});
const rows = [
  { type: "session", version: 3, id: SOURCE_ID, timestamp: t(0), cwd: TARGET },
  user("u1", null, "第一问", 1),
  assistant("a1", "u1", "历史回答", 2),
  toolResult("tr1", "a1", `${callBase}|${CONNECTION_ID}`, 3),
  user("u2", "tr1", "接着聊", 4),
];
const jsonl = (xs) => xs.map((x) => JSON.stringify(x)).join("\n") + "\n";
fs.writeFileSync(SOURCE, jsonl(rows));
fs.writeFileSync(LEGACY, jsonl(rows));
const sourceBefore = fs.readFileSync(SOURCE);

const badState = (input) =>
  (Array.isArray(input) ? input : []).filter(
    (it) =>
      it &&
      typeof it === "object" &&
      // Copilot 的 reasoning item 带 id + encrypted_content，只能由发它的那侧重放。
      ((it.type === "reasoning" && (typeof it.id === "string" || typeof it.encrypted_content === "string")) ||
        // 工具调用如果不是当前连接签发的 item id，也不该带 id 重放。
        ((it.type === "function_call" || it.type === "custom_tool_call") && typeof it.id === "string" && it.id !== "")),
  );

const seen = [];
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    if (req.method !== "POST") {
      res.writeHead(404);
      res.end();
      return;
    }
    const payload = JSON.parse(body || "{}");
    seen.push(payload);
    const bad = badState(payload.input);
    if (bad.length) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: { message: "input item ID does not belong to this connection", code: "input_item_id_not_found" },
        }),
      );
      return;
    }
    const item = {
      type: "message",
      id: "msg_stub",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: "stub reply", annotations: [] }],
    };
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ type: "response.created", response: { id: "resp_stub" } })}\n\n`);
    res.write(`data: ${JSON.stringify({ type: "response.output_item.done", output_index: 0, item })}\n\n`);
    res.write(
      `data: ${JSON.stringify({
        type: "response.completed",
        response: {
          id: "resp_stub",
          status: "completed",
          output: [item],
          usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 },
        },
      })}\n\n`,
    );
    res.end();
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
fs.writeFileSync(
  path.join(AGENT, "models.json"),
  JSON.stringify({
    providers: {
      "github-copilot": {
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "fixture",
        modelOverrides: {
          "gpt-6.2-sol": {
            name: "GPT-6.2 Sol",
            reasoning: true,
            input: ["text", "image"],
            cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
          },
        },
      },
    },
  }),
);

const cli = path.join(
  path.dirname(process.execPath),
  "node_modules",
  "@earendil-works",
  "pi-coding-agent",
  "dist",
  "bundle",
  "cli.js",
);
const runPi = (sessionFile) =>
  new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        cli,
        "--print",
        "--session",
        sessionFile,
        "--model",
        "github-copilot/gpt-6.2-sol",
        "--agent-dir",
        AGENT,
        "--no-extensions",
        "--no-skills",
        "--offline",
        "--no-context-files",
        "--no-prompt-templates",
        "--no-mcp",
        "--approve",
        "--tools",
        "read",
        "继续",
      ],
      {
        cwd: TARGET,
        env: { ...process.env, PI_AGENT_DIR: AGENT },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => child.kill(), 30_000);
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      resolve({ status, signal, stdout, stderr });
    });
  });

const parseRows = (file) =>
  fs
    .readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
const assertPortable = (file, label) => {
  const entries = parseRows(file)
    .slice(1)
    .filter((e) => e.type === "message");
  for (const entry of entries) {
    const message = entry.message;
    if (!message) continue;
    if (message.role === "assistant") {
      for (const block of message.content ?? []) {
        if (block?.type === "thinking") {
          assert.equal(block.thinkingSignature, undefined, `${label}: thinkingSignature 应被剥离`);
          assert.equal(block.thinking, "old thought", `${label}: thinking 文本保留`);
        }
        if (block?.type === "text") {
          assert.equal(block.textSignature, undefined, `${label}: textSignature 应被剥离`);
        }
        if (block?.type === "toolCall") {
          assert.equal(block.id, callBase, `${label}: toolCall id 去掉 |itemId`);
          assert.equal(block.thoughtSignature, undefined, `${label}: thoughtSignature 应被剥离`);
        }
      }
    }
    if (message.role === "toolResult") assert.equal(message.toolCallId, callBase, `${label}: toolCallId 去掉 |itemId`);
  }
};

const { stats } = await writeBranchSnapshot(SOURCE, SNAPSHOT);
const forked = await forkSharedSession(process.execPath, SNAPSHOT, TARGET, SESSIONS);
const legacyFork = await forkSharedSession(process.execPath, LEGACY, TARGET, SESSIONS);

assertPortable(forked.file, "新会话");
assertPortable(legacyFork.file, "旧文件 fork");

const run = await runPi(forked.file);

assert.equal(
  run.status,
  0,
  `继续聊天应成功；stdout=${JSON.stringify(run.stdout)} stderr=${JSON.stringify(run.stderr)}`,
);
assert.match(run.stdout, /stub reply/, "收到模型回复");
assert.equal(badState(seen.at(-1)?.input).length, 0, "发给模型的 input 里没有连接绑定的 item state");

assert.equal(stats.bytes, fs.statSync(SNAPSHOT).size, "卡片统计的字节数就是实际快照大小");
assertPortable(SNAPSHOT, "快照");
assert.equal(fs.readFileSync(SNAPSHOT, "utf8").includes(CONNECTION_ID), false, "快照不带连接绑定的 item state");
assert.deepEqual(fs.readFileSync(SOURCE), sourceBefore, "发送端原会话不被改写");

// 旧版已经接受过的会话（sidecar 里没有 portable 标记）：再点「基于它新建会话」时补洗那个文件。
const DIRTY = path.join(ROOT, "accepted-dirty.jsonl");
fs.writeFileSync(DIRTY, jsonl(rows));
markAcceptedShare("peer-legacy", "card-legacy", "legacy-session-id", false);
const dup = await acceptSessionShare(
  { get: () => undefined, locate: (sid) => (sid === "legacy-session-id" ? { file: DIRTY } : null) },
  {},
  { peer: "peer-legacy", id: "card-legacy", cwd: TARGET },
);
assert.equal(dup.dup, true, "重复接受返回 dup");
assertPortable(DIRTY, "旧已接受会话补洗");
assert.equal(
  JSON.parse(fs.readFileSync(acceptedSharesFile(), "utf8"))["peer-legacy:card-legacy"]?.portable,
  true,
  "补洗后记 portable 标记",
);

server.close();
console.log("session-share-replay: ok");
