import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

const { BilliardsFrames, billiardsFrame, decodeFrame, encodeFrame, MAX_FRAME_BYTES } =
  await import("../src/game/billiards/frames.ts");
const { BilliardsMatch } = await import("../src/game/billiards/match.ts");
const { BilliardsService } = await import("../src/game/billiards/service.ts");
const { handleBilliardsHttp } = await import("../src/game/billiards/http.ts");

function json(res: http.ServerResponse, status: number, body: unknown): void {
  const raw = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(raw) });
  res.end(raw);
}

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

/** 让假时钟按真实时间走：帧泵按真实 setInterval 跑，物理按假时钟推进（`stepMs` 是快进倍数）。 */
function fakeClock(start = 1_700_000_000_000, stepMs = 4) {
  const clock = { now: start, timer: null as ReturnType<typeof setInterval> | null };
  clock.timer = setInterval(() => {
    clock.now += stepMs;
  }, 4);
  const stop = (): void => {
    if (clock.timer !== null) clearInterval(clock.timer);
    clock.timer = null;
  };
  return { clock, stop };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** 收帧：`ms` 内能收到多少算多少（帧本来就是可丢的，测试只看下限与形状）。 */
async function collectFrames(
  url: string,
  opts: { ms: number; min: number },
): Promise<{ status: number; frames: ReturnType<typeof decodeFrame>[]; raw: string }> {
  const ctrl = new AbortController();
  const res = await fetch(url, { signal: ctrl.signal });
  if (!res.ok || !res.body) {
    ctrl.abort();
    return { status: res.status, frames: [], raw: "" };
  }
  const frames: ReturnType<typeof decodeFrame>[] = [];
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let raw = "";
  let rest = "";
  const deadline = Date.now() + opts.ms;
  ctrl.signal.addEventListener("abort", () => void reader.cancel().catch(() => undefined));
  while (frames.length < opts.min || Date.now() < deadline) {
    if (Date.now() > deadline + 1500) break;
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = decoder.decode(value, { stream: true });
    raw += chunk;
    rest += chunk;
    let at = rest.indexOf("\n");
    while (at >= 0) {
      const frame = decodeFrame(rest.slice(0, at));
      rest = rest.slice(at + 1);
      if (frame) frames.push(frame);
      at = rest.indexOf("\n");
    }
  }
  ctrl.abort();
  return { status: res.status, frames, raw };
}

async function startServer(service: InstanceType<typeof BilliardsService>) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const claimed = await handleBilliardsHttp({
      billiards: service,
      url,
      req,
      res,
      loopback: true,
      readBody,
      json,
    });
    if (!claimed) json(res, 404, { error: "not found" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return { server, base: `http://127.0.0.1:${address.port}` };
}

test("帧编码：快照投成帧（rev / shot / 球位），NDJSON 一行往返，超限不发", () => {
  const balls = [
    { number: 0, x: 12.345, y: -7.06, z: 28.575, potted: false },
    { number: 8, x: -100, y: 200, z: 28.575, potted: true },
  ];
  const snap = {
    rev: 7,
    phase: "rolling" as const,
    shot: 3,
    aim: { angle: 0, power: 0.5, spinX: 0, spinY: 0, elevation: 0 },
    balls,
    result: null,
    remaining: 15,
    turn: 0 as const,
    seats: [
      { group: null, remaining: 7, onEight: false, score: 0 },
      { group: null, remaining: 7, onEight: false, score: 0 },
    ],
    rack: 1,
    breakShot: true,
    open: true,
    calledPocket: null,
    clock: 60,
    winner: null,
    reason: null,
    matchOver: false,
    blocked: null,
  };
  const frame = billiardsFrame("1234", snap, 1_700_000_000_000);
  assert.equal(frame.tableId, "1234");
  assert.equal(frame.rev, 7);
  assert.equal(frame.shot, 3);
  assert.equal(frame.phase, "rolling");
  // 坐标圆到 0.1mm：整毫米会让 60Hz 的球看起来一顿一顿的。
  assert.equal(frame.balls[0].x, 12.3);
  assert.equal(frame.balls[0].y, -7.1);

  const line = encodeFrame(frame);
  assert.ok(line.endsWith("\n"));
  assert.ok(line.length < MAX_FRAME_BYTES);
  assert.deepEqual(decodeFrame(line), frame);
  // 空行（保活）与坏行都不算帧。
  assert.equal(decodeFrame(""), null);
  assert.equal(decodeFrame("{oops"), null);
  assert.equal(decodeFrame(JSON.stringify({ tableId: "1234" })), null);
  // 超上限的这一帧直接不发，不是截断。
  const big = { ...frame, tableId: "1".repeat(MAX_FRAME_BYTES) };
  assert.equal(encodeFrame(big), "");
});

test("帧泵：订阅立刻给当前一帧；滚球时同 rev 连发且球位在动；停稳补一帧；退订就停", async () => {
  const { clock, stop } = fakeClock();
  const match = new BilliardsMatch({ tableId: "1234", token: "tok", host: "n-a", hostName: "甲", now: clock.now });
  const shootAt = match.viewFor("n-a");
  const rolling = match.act("n-a", { kind: "shoot", aim: { angle: 0.3, power: 0.8 } }, shootAt.rev);
  assert.equal(rolling.snapshot.phase, "rolling");

  const frames = new BilliardsFrames(match, { now: () => clock.now, hz: 60 });
  const got: ReturnType<typeof decodeFrame>[] = [];
  const off = frames.subscribe((frame) => got.push(frame));
  // 迟到订阅者（断线重连 / 刚坐下）先拿到当前帧，不用等下一杆。
  assert.equal(got.length, 1);
  assert.equal(got[0]?.rev, rolling.rev);
  assert.equal(frames.rate, 60);

  await sleep(400);
  off();
  const whileRolling = got.slice();
  assert.ok(whileRolling.length >= 6, `200ms 内应有 6 帧以上，实际 ${whileRolling.length}`);
  const revs = new Set(whileRolling.map((frame) => frame?.rev));
  assert.equal(revs.size, 1, "同一杆里 rev 不变");
  assert.equal([...revs][0], rolling.rev);
  const cueFirst = whileRolling[0]?.balls.find((ball) => ball.number === 0);
  const cueLater = whileRolling[whileRolling.length - 1]?.balls.find((ball) => ball.number === 0);
  assert.ok(cueFirst && cueLater);
  assert.notEqual(`${cueFirst.x},${cueFirst.y}`, `${cueLater.x},${cueLater.y}`, "球位应当被物理推进");

  // 退订之后不再推进物理：没有订阅者就没有帧泵，桌子的时间戳不再被 tick。
  const frozen = match.snapshot();
  clock.now += 500;
  await sleep(60);
  assert.equal(match.snapshot().rev, frozen.rev);
  assert.deepEqual(
    match.snapshot().balls.map((ball) => ball.x),
    frozen.balls.map((ball) => ball.x),
  );
  frames.stop();
  stop();
});

test("帧泵：停稳那一刻补一帧（phase 不再是 rolling），30Hz 回退可用", async () => {
  // 假时钟快进 10 倍：一杆真实约 8s 的滚动压到 1s 内跑完。
  const { clock, stop } = fakeClock(1_700_000_000_000, 40);
  const match = new BilliardsMatch({ tableId: "5678", token: "tok", host: "n-a", hostName: "甲", now: clock.now });
  match.act("n-a", { kind: "shoot", aim: { angle: 0.2, power: 0.35 } }, match.viewFor("n-a").rev);

  const frames = new BilliardsFrames(match, { now: () => clock.now });
  frames.setHz(30);
  assert.equal(frames.rate, 30);
  const got: ReturnType<typeof decodeFrame>[] = [];
  const off = frames.subscribe((frame) => got.push(frame));
  const started = Date.now();
  while (Date.now() - started < 3000) {
    if (got.some((frame) => frame?.phase !== "rolling")) break;
    await sleep(20);
  }
  off();
  const last = got[got.length - 1];
  assert.ok(last, "停稳时应当补一帧");
  assert.notEqual(last?.phase, "rolling");
  // 30Hz：帧数大致是每秒 30（这里只查量级，不掐秒表）。
  assert.ok(got.length >= 3, `30Hz 下 1s 里发得太少（${got.length}）`);
  assert.ok(got.length <= 120, `30Hz 不该发这么多帧（${got.length}）`);
  frames.stop();
  stop();
});

test("帧率冒烟：真实时钟下 60Hz 至少 20 帧/700ms", async () => {
  const match = new BilliardsMatch({ tableId: "9999", token: "tok", host: "n-a", hostName: "甲" });
  match.act("n-a", { kind: "shoot", aim: { angle: 0.3, power: 0.8 } }, match.viewFor("n-a").rev);
  const frames = new BilliardsFrames(match);
  const got: ReturnType<typeof decodeFrame>[] = [];
  const off = frames.subscribe((frame) => got.push(frame));
  await sleep(700);
  off();
  frames.stop();
  assert.ok(got.length >= 20, `700ms 只发了 ${got.length} 帧`);
  assert.ok(got.length <= 60, `700ms 发了 ${got.length} 帧，不像 60Hz`);
});

test("HTTP 帧流：/game/billiards/frames 回 NDJSON，帧与 state 同一桌同一 rev；没开桌 404", async () => {
  const { clock, stop } = fakeClock();
  const service = new BilliardsService({ nodeId: "n-a", nickname: () => "甲", now: () => clock.now });
  const { server, base } = await startServer(service);
  try {
    const empty = await fetch(`${base}/game/billiards/frames`);
    assert.equal(empty.status, 404);
    await empty.body?.cancel();

    const opened = (await (await fetch(`${base}/game/billiards/open`, { method: "POST" })).json()) as {
      tableId: string;
      rev: number;
    };
    const shoot = await fetch(`${base}/game/billiards/act`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ act: { kind: "shoot", aim: { angle: 0.1, power: 0.9 } }, rev: opened.rev }),
    });
    const rolling = (await shoot.json()) as { rev: number; snapshot: { phase: string } };
    assert.equal(rolling.snapshot.phase, "rolling");

    const stream = await collectFrames(`${base}/game/billiards/frames`, { ms: 250, min: 6 });
    assert.equal(stream.status, 200);
    assert.ok(stream.frames.length >= 6, `帧流里应当有 6 帧以上，实际 ${stream.frames.length}`);
    for (const frame of stream.frames) {
      assert.equal(frame?.tableId, opened.tableId);
      assert.equal(frame?.rev, rolling.rev);
    }
    // 60Hz 下 250ms 最多 16 帧左右 —— 上限只防「一帧写很多遍」这类失控。
    assert.ok(stream.frames.length <= 40);

    // 重连就是重新订阅：同一条口子上还能拿到帧（帧不做重放，只给当前画面）。
    const again = await collectFrames(`${base}/game/billiards/frames`, { ms: 200, min: 3 });
    assert.ok(again.frames.length >= 3);
  } finally {
    stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("HTTP 帧流：局域网口要座位口令，口令错了看不到球", async () => {
  const { clock, stop } = fakeClock();
  const service = new BilliardsService({ nodeId: "n-a", nickname: () => "甲", now: () => clock.now });
  const { server, base } = await startServer(service);
  try {
    const opened = (await (await fetch(`${base}/game/billiards/open`, { method: "POST" })).json()) as {
      tableId: string;
      token: string;
      rev: number;
    };
    const joined = service.lanJoin({ tableId: opened.tableId, token: opened.token, nodeId: "n-b", nickname: "乙" });
    const query = `tableId=${opened.tableId}&token=${opened.token}&nodeId=n-b`;
    const denied = await fetch(`${base}/peer/game/billiards/frames?${query}`);
    assert.equal(denied.status, 403);
    await denied.body?.cancel();

    await fetch(`${base}/game/billiards/act`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ act: { kind: "shoot", aim: { angle: 0.1, power: 0.9 } }, rev: opened.rev }),
    });
    const ok = await collectFrames(`${base}/peer/game/billiards/frames?${query}&key=${joined.key}`, {
      ms: 200,
      min: 4,
    });
    assert.equal(ok.status, 200);
    assert.ok(ok.frames.length >= 4);
    assert.equal(ok.frames[0]?.tableId, opened.tableId);
    // 帧里不泄露座位口令 / 桌令牌：只有球位和版本。
    assert.ok(!ok.raw.includes(joined.key));
    assert.ok(!ok.raw.includes(opened.token));
  } finally {
    stop();
    service.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
