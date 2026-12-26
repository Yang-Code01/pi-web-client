/**
 * 订餐（`bridge/src/meal.ts`）：对着一台假 MCP 跑完整条路，不碰真系统。
 *
 * 守的是：存之前先验登录、会话没了自动重登、被拒不当成功、密码错了不反复去撞、
 * 换地址必须重填密码、密码不回给页面、公网进不来。
 *
 *   node --experimental-strip-types --test bridge/tests/meal-unit.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const state = fs.mkdtempSync(path.join(os.tmpdir(), "meal-"));
process.env.PI_WEB_STATE = state;
const { handleMeal, urlProblem } = await import("../src/meal.ts");
const { parseMeals, parseRpc } = await import("../src/meal-mcp.ts");

const fake = { sessions: new Map(), logins: 0, password: "right", days: { "2026-12-28": false } };
let mcp, bridge, mcpUrl, base;

function tool(sid, name, args) {
  if (name === "login") {
    fake.logins++;
    if (args.password !== fake.password) return ["工号或密码错误", true];
    fake.sessions.set(sid, true);
    return ["登录成功", false];
  }
  if (!fake.sessions.get(sid)) return ["认证有问题：还没有登录。", true];
  if (name === "list_meals") {
    // 字段名照真服务器（hyron-ordering-system 的 mcp-server/src/tools.ts）。
    const days = Object.entries(fake.days).map(([date, ordered]) => ({ date, ordered, canModify: true }));
    days.push({ date: "2026-12-27", ordered: false, canModify: false, whyNot: "休息日" });
    return [
      JSON.stringify({ cycle: args.cycle, deadlineTime: "15:00", currentDate: "2026-12-26", room: null, days }),
      false,
    ];
  }
  if (args.date === "2026-12-01") return ["2026-12-01 已截止，不能改", true];
  if (args.date === "2026-12-30") return [JSON.stringify({ date: args.date, ordered: !args.ordered }), false];
  if (args.date === "2026-12-31") return [JSON.stringify({ date: args.date, ordered: null }), false];
  fake.days[args.date] = args.ordered;
  return [JSON.stringify({ date: args.date, ordered: args.ordered, applied: true }), false];
}

const listen = (srv) => new Promise((r) => srv.listen(0, "127.0.0.1", () => r(srv.address().port)));

before(async () => {
  mcp = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const msg = JSON.parse(raw);
    let sid = req.headers["mcp-session-id"];
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "text/event-stream", ...(sid ? { "mcp-session-id": sid } : {}) });
      res.end(`event: message\ndata: ${JSON.stringify(body)}\n\n`);
    };
    if (msg.method === "initialize") {
      sid = `s${fake.sessions.size + 1}`;
      fake.sessions.set(sid, false);
      return send(200, { jsonrpc: "2.0", id: msg.id, result: {} });
    }
    if (!fake.sessions.has(sid)) return send(400, { jsonrpc: "2.0", id: null, error: { message: "not initialized" } });
    if (msg.id === undefined) return res.writeHead(202).end();
    const [text, isError] = tool(sid, msg.params.name, msg.params.arguments);
    send(200, { jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text }], isError } });
  });
  mcpUrl = `http://127.0.0.1:${await listen(mcp)}/mcp`;
  bridge = http.createServer((req, res) =>
    handleMeal(req, res, new URL(req.url, "http://x"), req.headers["x-public"] === "1"),
  );
  base = `http://127.0.0.1:${await listen(bridge)}/api/sys/meal`;
});

after(() => {
  for (const s of [mcp, bridge]) {
    s.closeAllConnections();
    s.close();
  }
  fs.rmSync(state, { recursive: true, force: true });
});

async function call(pathname, body, headers = {}) {
  const res = await fetch(
    base + pathname,
    body ? { method: "POST", body: JSON.stringify(body), headers } : { headers },
  );
  return { status: res.status, body: await res.json() };
}

test("没配过：给默认地址，查询说先填工号", async () => {
  const s = await call("");
  assert.match(s.body.url, /^http.*\/mcp$/);
  assert.equal(s.body.hasPassword, false);
  assert.equal((await call("/list")).body.code, "meal_setup");
});

test("密码错：不保存", async () => {
  const r = await call("/config", { url: mcpUrl, userCode: "T1", password: "wrong" });
  assert.equal(r.body.error, "工号或密码错误");
  assert.equal((await call("")).body.hasPassword, false);
});

test("存好后能查能订，状态里没有密码，落盘不是明文（Windows）", async () => {
  const saved = await call("/config", { url: mcpUrl, userCode: "T1", password: "right" });
  assert.deepEqual(saved.body, { url: mcpUrl, userCode: "T1", hasPassword: true });
  if (process.platform === "win32")
    assert.ok(!fs.readFileSync(path.join(state, "meal", "password.secret")).includes("right"));
  assert.equal((await call("/set", { date: "2026-12-28", ordered: true })).status, 200);
  const { text, ...list } = (await call("/list?cycle=2027-01")).body;
  assert.ok(text);
  assert.deepEqual(list, {
    days: [
      { date: "2026-12-27", ordered: false, editable: false, reason: "休息日" },
      { date: "2026-12-28", ordered: true, editable: true, reason: "" },
    ],
    room: "",
    deadline: "15:00",
    today: "2026-12-26",
  });
});

test("订餐系统拒绝：是错误，原因原样带回", async () => {
  const r = await call("/set", { date: "2026-12-01", ordered: true });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, "2026-12-01 已截止，不能改");
  // 没报错、但回查出来不是要的状态：一样不算成功。
  for (const date of ["2026-12-30", "2026-12-31"]) {
    const skipped = await call("/set", { date, ordered: true });
    assert.equal(skipped.body.code, "meal_refused", date);
  }
});

test("对面重启、会话没了：自动重登；并发只登录一次", async () => {
  fake.sessions.clear();
  const logins = fake.logins;
  const all = await Promise.all([call("/list"), call("/list"), call("/list")]);
  assert.deepEqual(
    all.map((r) => r.status),
    [200, 200, 200],
  );
  assert.equal(fake.logins, logins + 1);
});

test("换地址或工号不重填密码就拒绝", async () => {
  const r = await call("/config", { url: "http://127.0.0.1:9/mcp", userCode: "T1", password: "" });
  assert.equal(r.body.code, "meal_setup");
  assert.equal((await call("")).body.url, mcpUrl);
});

test("密码在对面被改掉：只撞一次，不反复重试", async () => {
  fake.password = "changed";
  fake.sessions.clear();
  const logins = fake.logins;
  for (let i = 0; i < 3; i++) assert.equal((await call("/list")).body.code, "meal_login");
  assert.equal(fake.logins, logins + 1);
  assert.equal((await call("/config", { url: mcpUrl, userCode: "T1", password: "changed" })).status, 200);
  assert.equal((await call("/list")).status, 200);
});

test("公网一律 403；参数不对不发出去", async () => {
  assert.equal((await call("", null, { "x-public": "1" })).status, 403);
  assert.equal((await call("/set", { date: "明天", ordered: true })).status, 400);
  assert.equal((await call("/set", { date: "2026-12-28", ordered: "false" })).status, 400);
});

test("文字回包：认得出就解析，认不出不猜", () => {
  const of = (text, data = null) => parseMeals({ text, data, isError: false });
  assert.deepEqual(of("2026-12-29（周二） 未订 可改\n2026-12-28（周一） 已订 不能改：已截止"), [
    { date: "2026-12-28", ordered: true, editable: false, reason: "（周一） 已订 不能改：已截止" },
    { date: "2026-12-29", ordered: false, editable: true, reason: "" },
  ]);
  assert.deepEqual(of("周期 2026-12-21 到 2027-01-20，一切正常"), []);
  assert.equal(of("x", { a: { list: [{ date: "2026-12-28", ordered: true }] } }).length, 1);
});

test("parseRpc 认普通 JSON 与 SSE；地址校验", () => {
  assert.equal(parseRpc('{"id":3,"result":{}}', 3).id, 3);
  assert.equal(parseRpc('event: message\r\ndata: {"id":3,"result":{}}\r\n\r\n', 3).id, 3);
  assert.equal(parseRpc("<html>", 3), null);
  assert.equal(urlProblem("http://h:1/mcp"), null);
  for (const bad of ["", "h:1/mcp", "ftp://h/mcp", "http://a:b@h/mcp"]) assert.ok(urlProblem(bad), bad);
});
