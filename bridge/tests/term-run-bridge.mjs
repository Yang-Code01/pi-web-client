/**
 * Probe: `term_run` 的回环口（#815 B）—— 扩展打的 `/api/term/*` 在一座真桥上走通。
 *
 * Covers: 网页会话的 pi 挂上了 web-terminal 扩展；run → read(waitMs) 拿到退出码与输出，页面收到
 * `term.opened {ai:true, owner}`；后台命令 run(wait 前) → read 在跑 → kill → 已结束；
 * 错 token 403；别的会话拿同一个 id → not-found；term.list 里 AI 标签带 ai / running / exitCode。
 *
 * 丢弃式 bridge + 脚本化 pi（同 preview-tool.mjs），不花模型 turn、不碰 7864。
 *
 *   npm --prefix bridge run build && node bridge/tests/term-run-bridge.mjs
 */
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { WebSocket } from "ws";
import { REPO } from "../../tools/paths.mjs";
import { freePort } from "../../tools/free-port.mjs";

const DIST = path.join(REPO, "bridge", "dist", "index.js");
const PORT = Number(process.env.TERM_RUN_PORT ?? (await freePort()));
const ROOT = path.join(REPO, ".scratch", "term-run-bridge");
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
const WORK = path.join(ROOT, "work");
const PI_LOG = path.join(ROOT, "fake-pi.jsonl");
const BASE = `http://127.0.0.1:${PORT}`;
const PASS = "term-run-pass";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${detail ? ` — ${detail}` : ""}`);
};

fs.rmSync(ROOT, { recursive: true, force: true });
for (const d of [STATE, AGENT, WORK]) fs.mkdirSync(d, { recursive: true });

const env = {
  ...process.env,
  PI_WEB_PORT: String(PORT),
  PI_WEB_STATE: STATE,
  PI_WEB_WHATS_NEW: "0",
  PI_WEB_TUNNEL: "0",
  PI_WEB_HOST: "127.0.0.1",
  PI_WEB_ROOT: path.join(REPO, "web", "dist"),
  PI_AGENT_DIR: AGENT,
  PI_BIN: path.join(REPO, "bridge", "tests", "fixtures", "fake-pi.mjs"),
  FAKE_PI_LOG: PI_LOG,
};
delete env.PI_HOST_LINK;
execFileSync(process.execPath, [DIST, "--passphrase", PASS], { env, stdio: "ignore" });
const bridge = spawn(process.execPath, [DIST], { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe"] });
let bridgeLog = "";
bridge.stdout.on("data", (b) => (bridgeLog += b.toString()));
bridge.stderr.on("data", (b) => (bridgeLog += b.toString()));

const piLog = () =>
  fs.existsSync(PI_LOG)
    ? fs
        .readFileSync(PI_LOG, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
const spawnLine = (sid) => piLog().find((l) => l.t === "argv" && (l.argv ?? []).includes(sid) && l.loopback);

const post = async (url, body) => {
  const res = await fetch(`${BASE}${url}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data };
};

const node = JSON.stringify(process.execPath);
const nodeCmd = (js) => (process.platform === "win32" ? `& ${node} -e "${js}"` : `${node} -e "${js}"`);

let exitCode = 1;
try {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${BASE}/healthz`)).ok) break;
    } catch {
      /* wait */
    }
    await sleep(200);
  }
  const login = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: PASS }),
  });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];

  const page = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie } });
  const seen = [];
  page.on("message", (b) => seen.push(JSON.parse(b.toString())));
  await new Promise((r) => page.on("open", r));

  async function makeSession(name) {
    const before = seen.filter((m) => m.type === "session" && m.state?.id).length;
    page.send(JSON.stringify({ type: "create", cwd: WORK, name }));
    for (let i = 0; i < 300; i++) {
      const list = seen.filter((m) => m.type === "session" && m.state?.id);
      if (list.length > before) return list.at(-1).state.id;
      await sleep(100);
    }
    throw new Error(`no session ${name}:\n${bridgeLog.slice(-1500)}`);
  }
  const A = await makeSession("term-a");
  const B = await makeSession("term-b");
  for (let i = 0; i < 100 && !(spawnLine(A) && spawnLine(B)); i++) await sleep(100);
  const aLine = spawnLine(A);
  const bLine = spawnLine(B);
  if (!aLine?.loopbackToken || !bLine?.loopbackToken) throw new Error("no loopback credential");
  const loaded = (aLine.argv ?? []).filter((arg, i, all) => all[i - 1] === "-e");
  check(
    "网页会话的 pi 挂上了 web-terminal 扩展",
    loaded.some((p) => /web-terminal\.ts$/.test(p)),
    loaded.join(","),
  );
  const ta = aLine.loopbackToken;
  const tb = bLine.loopbackToken;

  // 1) 跑完拿退出码与输出
  const run = await post("/api/term/run", { token: ta, command: nodeCmd("console.log('hi-'+1);process.exit(3)") });
  check(
    "run → ok + id",
    run.status === 200 && run.data.ok === true && typeof run.data.id === "string",
    JSON.stringify(run.data),
  );
  const id = run.data.id;
  const read = await post("/api/term/read", { token: ta, id, waitMs: 20000 });
  check(
    "read(waitMs) 等到退出：exit 3",
    read.data.running === false && read.data.exitCode === 3,
    JSON.stringify(read.data).slice(0, 300),
  );
  check("输出里有 hi-1", /hi-1/.test(String(read.data.output)));
  const opened = seen.find((m) => m.type === "term.opened" && m.id === id);
  check("页面收到 term.opened，标着 ai + owner", opened?.ai === true && opened?.owner === A, JSON.stringify(opened));
  check(
    "页面收到 term.exit",
    seen.some((m) => m.type === "term.exit" && m.id === id && m.code === 3),
  );

  // 2) 后台命令：在跑 → kill → 已结束
  const bg = await post("/api/term/run", { token: ta, command: nodeCmd("setInterval(()=>{},1000)") });
  const bgId = bg.data.id;
  const r1 = await post("/api/term/read", { token: ta, id: bgId, waitMs: 800 });
  check("后台命令 read → running", r1.data.running === true, JSON.stringify(r1.data).slice(0, 200));
  page.send(JSON.stringify({ type: "term.list" }));
  let list = null;
  for (let i = 0; i < 50 && !list; i++) {
    list = seen.find((m) => m.type === "term.list");
    await sleep(100);
  }
  const item = list?.items?.find((x) => x.id === bgId);
  check("term.list 里的 AI 标签带 ai / running", item?.ai === true && item?.running === true, JSON.stringify(item));
  const kill = await post("/api/term/kill", { token: ta, id: bgId });
  check("kill → ok", kill.data.ok === true, JSON.stringify(kill.data));
  const r2 = await post("/api/term/read", { token: ta, id: bgId, waitMs: 10000 });
  check("kill 之后 read → 已结束", r2.data.running === false, JSON.stringify(r2.data).slice(0, 200));

  // 3) 鉴权与归属
  const bad = await post("/api/term/run", { token: "nope", command: "echo x" });
  check("错 token → 403", bad.status === 403 && bad.data.reason === "bad-token", JSON.stringify(bad));
  const other = await post("/api/term/read", { token: tb, id });
  check("别的会话读同一个 id → not-found", other.data.reason === "not-found", JSON.stringify(other.data));
  const otherKill = await post("/api/term/kill", { token: tb, id: bgId });
  check("别的会话 kill → not-found", otherKill.data.reason === "not-found", JSON.stringify(otherKill.data));

  page.close();
  exitCode = results.every((r) => r.ok) ? 0 : 1;
} catch (err) {
  console.error(err);
  console.error(bridgeLog.slice(-2000));
} finally {
  bridge.kill();
  await sleep(300);
  console.log(exitCode === 0 ? "term-run-bridge: ok" : "term-run-bridge: FAIL");
  process.exit(exitCode);
}
