/**
 * 会话分享的桥端 seam：用真实 pi 的 `SessionManager.forkFrom` 建新会话，不调模型。
 *
 * 覆盖：
 *  A. 快照只取当前分支（被放弃的分支不出现），原文件一个字节都不改
 *  B. 快照保留图片等原始内容，卡片统计与快照一致
 *  C. fork 得到新 id、新 cwd、父会话指向收到的文件；目标目录不存在时拒绝
 *
 * 跑法：`npm run build:bridge && node bridge/tests/session-share-unit.mjs`
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { forkSharedSession, shareStats, writeBranchSnapshot } from "../dist/peer-session-share.js";
import { statSessionShare } from "../dist/peer-session-share-api.js";
import { handleSessionShareRoutes } from "../dist/peer-session-share-router.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ROOT = path.join(REPO, ".scratch", "session-share-unit");
const AGENT = path.join(ROOT, "agent");
const TARGET = path.join(ROOT, "target");
const SESSIONS = path.join(ROOT, "sessions");
const SOURCE = path.join(ROOT, "source.jsonl");
const SNAPSHOT = path.join(ROOT, "snapshot.jsonl");
const SOURCE_ID = "0190cccc-0000-7000-8000-000000000001";

fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(AGENT, { recursive: true });
fs.mkdirSync(TARGET, { recursive: true });
fs.mkdirSync(SESSIONS, { recursive: true });
process.env.PI_WEB_STATE = path.join(ROOT, "state");
process.env.PI_WEB_PI_PKG =
  process.env.PI_WEB_PI_PKG ??
  path.join(path.dirname(process.execPath), "node_modules", "@earendil-works", "pi-coding-agent");

const t = (n) => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();
const user = (id, parentId, text, n, extra = {}) => ({
  type: "message",
  id,
  parentId,
  timestamp: t(n),
  message: { role: "user", content: [{ type: "text", text }, ...(extra.content ?? [])], timestamp: Date.parse(t(n)) },
});
const asst = (id, parentId, text, n) => ({
  type: "message",
  id,
  parentId,
  timestamp: t(n),
  message: {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "x",
    provider: "x",
    model: "m",
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: Date.parse(t(n)),
  },
});
const image = { type: "image", data: "aGVsbG8=", mimeType: "image/png" };
const rows = [
  { type: "session", version: 3, id: SOURCE_ID, timestamp: t(0), cwd: REPO },
  user("u1", null, "第一问", 1),
  asst("a1", "u1", "第一答", 2),
  user("u2", "a1", "被放弃的问题", 3),
  asst("a2", "u2", "被放弃的回答", 4),
  user("u3", "a1", "第二问", 5, { content: [image] }),
  asst("a3", "u3", "第二答", 6),
  user("u4", "a3", "第三问", 7),
  asst("a4", "u4", "第三答", 8),
];
fs.writeFileSync(SOURCE, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
const before = fs.readFileSync(SOURCE);
const old = new Date(Date.now() - 3600_000);
fs.utimesSync(SOURCE, old, old);

const { stats } = await writeBranchSnapshot(SOURCE, SNAPSHOT);
assert.deepEqual(await shareStats(SOURCE), stats, "发送前统计与快照一致，且只算当前分支");
assert.deepEqual(
  await statSessionShare({ locate: () => ({ file: SOURCE }) }, "x"),
  stats,
  "统计端点按 sessionId 定位到同一个文件",
);
assert.equal(stats.messages, 6, "当前分支 3 问 3 答");
assert.equal(stats.tools, 0);
assert.ok(stats.bytes > 0);

const snapRows = fs
  .readFileSync(SNAPSHOT, "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));
assert.equal(snapRows.length, 7, "头 + 当前分支 6 条，不含被放弃的 u2/a2");
assert.deepEqual(
  snapRows.slice(1).map((r) => r.id),
  ["u1", "a1", "u3", "a3", "u4", "a4"],
);
const imagePart = snapRows.find((r) => r.id === "u3")?.message?.content?.find((p) => p.type === "image");
assert.equal(imagePart?.data, image.data, "快照保留图片原始 base64");
assert.equal(Buffer.compare(before, fs.readFileSync(SOURCE)), 0, "原会话不被改写");

const forked = await forkSharedSession(process.execPath, SNAPSHOT, TARGET, SESSIONS);
assert.notEqual(forked.sessionId, SOURCE_ID);
assert.equal(path.dirname(forked.file), SESSIONS);
const forkRows = fs
  .readFileSync(forked.file, "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));
const forkHeader = forkRows[0];
assert.equal(forkHeader.cwd, path.resolve(TARGET));
assert.equal(forkHeader.id, forked.sessionId);
assert.equal(forkHeader.parentSession, path.resolve(SNAPSHOT));
assert.equal(forkRows.length, 7, "fork 复制收到的全部分支条目");
assert.equal(Buffer.compare(before, fs.readFileSync(SOURCE)), 0, "fork 也不改写原会话");

await assert.rejects(
  () => forkSharedSession(process.execPath, SNAPSHOT, path.join(ROOT, "missing"), SESSIONS),
  /目标目录不存在/,
);

// 公网（隧道）进来的请求，即使带着有效 cookie，也不能发送 / 统计 / 预览 / 接受会话。
for (const pathname of [
  "/api/peer/session-share/send",
  "/api/peer/session-share/stats",
  "/api/peer/session-share/preview",
  "/api/peer/session-share/accept",
]) {
  let status = 0;
  let body = "";
  const res = {
    writeHead(code) {
      status = code;
    },
    end(chunk) {
      body += chunk ?? "";
    },
  };
  const handled = await handleSessionShareRoutes({
    req: { method: "POST" },
    res,
    url: new URL(`http://127.0.0.1${pathname}`),
    sessions: {},
    peer: {},
    publicReq: true,
    readBody: async () => ({}),
  });
  assert.equal(handled, true, `${pathname} 应被会话分享路由接管`);
  assert.equal(status, 403, `${pathname} 在公网应 403`);
  assert.match(body, /session_share_public/);
}

console.log("session-share-unit: ok");
