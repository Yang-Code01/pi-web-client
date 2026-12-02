import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import type http from "node:http";
import { handlePoolDev, type PoolDevCtx } from "../src/pool/dev.ts";

/**
 * 调参画布是**开发工具**，但它的两条端点照样得有人看着：它是唯一能改十个参数的地方，
 * 参数写错了要在这里先红，而不是等玩家发现「球会穿模」。
 */

function fake(method: string, path: string, opts: { loopback?: boolean; body?: unknown } = {}) {
  const out: { status: number; body: unknown; html?: string } = { status: 0, body: null };
  const res = {
    writeHead(status: number) {
      out.status = status;
      return res;
    },
    end(text?: string) {
      out.html = text;
      return res;
    },
  } as unknown as http.ServerResponse;
  const ctx: PoolDevCtx = {
    url: new URL(path, "http://127.0.0.1:1"),
    req: { method } as http.IncomingMessage,
    res,
    loopback: opts.loopback !== false,
    readBody: async () => (opts.body ?? {}) as Record<string, unknown>,
    json: (_res, status, body) => {
      out.status = status;
      out.body = body;
    },
  };
  return { ctx, out };
}

test("调参端点只对回环开放", async () => {
  const { ctx, out } = fake("GET", "/pool/dev/tune", { loopback: false });
  assert.equal(await handlePoolDev(ctx), true);
  assert.equal(out.status, 403);
});

test("不属于调参的路径原样交回去", async () => {
  const { ctx } = fake("GET", "/peer/status");
  assert.equal(await handlePoolDev(ctx), false);
});

test("GET /pool/dev/rack 给出台面、标准开局与十项默认参数", async () => {
  const { ctx, out } = fake("GET", "/pool/dev/rack");
  assert.equal(await handlePoolDev(ctx), true);
  const body = out.body as { table: { W: number }; balls: unknown[]; params: Record<string, number> };
  assert.equal(out.status, 200);
  assert.equal(body.table.W, 2540);
  assert.equal(body.balls.length, 16);
  assert.deepEqual(Object.keys(body.params).sort(), [
    "eBall",
    "eCushion",
    "kCushion",
    "kFwd",
    "kThrow",
    "muCushion",
    "muRoll",
    "muSlide",
    "spinDecay",
  ]);
});

test("POST /pool/dev/simulate 回一杆的球位、事件与帧，参数覆盖生效", async () => {
  const body = {
    balls: [
      { id: 0, x: 500, y: 635, vx: 0, vy: 0, wx: 0, wy: 0, wz: 0, on: true },
      { id: 1, x: 1100, y: 635, vx: 0, vy: 0, wx: 0, wy: 0, wz: 0, on: true },
    ],
    shot: { angle: 0, power: 0.5, spin: { fwd: 0, side: 0 } },
  };
  const { ctx, out } = fake("POST", "/pool/dev/simulate", { body });
  assert.equal(await handlePoolDev(ctx), true);
  const result = out.body as { frames: unknown[]; events: { type: string }[]; durMs: number };
  assert.equal(out.status, 200);
  assert.ok(result.frames.length > 1);
  assert.ok(result.events.some((e) => e.type === "hit"));
  assert.ok(result.durMs > 0);

  // 把滑动摩擦调成 0 附近，白球会滚得更远 —— 覆盖参数确实进到了内核里
  const slow = await (async () => {
    const f = fake("POST", "/pool/dev/simulate", { body: { ...body, params: { muRoll: 0.05 } } });
    await handlePoolDev(f.ctx);
    return f.out.body as { durMs: number };
  })();
  assert.ok(slow.durMs < result.durMs, `摩擦调大该更早停下（${slow.durMs} vs ${result.durMs}）`);
});

test("调参页的脚本本身能过语法检查（不然打开就是一页空白）", async () => {
  const { ctx, out } = fake("GET", "/pool/dev/tune");
  await handlePoolDev(ctx);
  const html = out.html ?? "";
  const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1];
  assert.ok(script && script.length > 500, "调参页里应该有脚本");
  assert.doesNotThrow(() => new vm.Script(script), "调参页脚本有语法错误");
  assert.ok(html.includes("canvas"), "页面上得有块画布");
});
