import type http from "node:http";
import { TABLE } from "./geom.ts";
import { DEFAULT_PARAMS, simulate, type Body, type PhysParams, type Shot } from "./physics.ts";
import { standardRack } from "./table.ts";

/**
 * 调参画布（D503 的开发工具，**不是玩家功能**）：只有回环能开，不挂在游戏页上。
 *
 * 为什么放在 peer 自己身上而不是网页客户端：物理住在 peer 里（D501 的权威在这里），
 * 页面要算一杆就得先经过桥；而这是个「改参数 → 立刻看轨迹」的工具，绕两跳没有意义。
 * 打开 `http://127.0.0.1:<peer 端口>/pool/dev/tune` 就能用。
 *
 * 它和正式代码共用同一个 `simulate()` —— 画布上看到的就是玩家会看到的。
 */

export interface PoolDevCtx {
  url: URL;
  req: http.IncomingMessage;
  res: http.ServerResponse;
  loopback: boolean;
  readBody: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
}

/** 认领了就返回 true（已经写过响应）。 */
export async function handlePoolDev(ctx: PoolDevCtx): Promise<boolean> {
  if (!ctx.url.pathname.startsWith("/pool/dev/")) return false;
  if (!ctx.loopback) {
    ctx.json(ctx.res, 403, { error: "只对回环开放" });
    return true;
  }
  if (ctx.url.pathname === "/pool/dev/tune" && ctx.req.method === "GET") {
    ctx.res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    ctx.res.end(TUNE_PAGE);
    return true;
  }
  if (ctx.url.pathname === "/pool/dev/rack" && ctx.req.method === "GET") {
    ctx.json(ctx.res, 200, { table: TABLE, balls: standardRack(), params: DEFAULT_PARAMS });
    return true;
  }
  if (ctx.url.pathname === "/pool/dev/simulate" && ctx.req.method === "POST") {
    const body = (await ctx.readBody(ctx.req).catch(() => null)) ?? {};
    const balls = Array.isArray(body.balls) ? (body.balls as Body[]) : null;
    const shot = body.shot as Shot | undefined;
    if (!balls || !shot) {
      ctx.json(ctx.res, 400, { error: "要 balls 与 shot" });
      return true;
    }
    const params = { ...DEFAULT_PARAMS, ...(body.params as Partial<PhysParams> | undefined) };
    const result = simulate(balls, shot, params);
    ctx.json(ctx.res, 200, {
      bodies: result.bodies,
      events: result.events,
      durMs: result.durMs,
      frames: result.samples.map((s) => s.positions),
    });
    return true;
  }
  ctx.json(ctx.res, 404, { error: "没有这个调参端点" });
  return true;
}

/** 一页 HTML：摆球、拖十个参数、出一杆、把这一杆存成基准杆。 */
const TUNE_PAGE = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>桌球 · 调参</title>
<style>
  :root { color-scheme: dark; }
  body { margin:0; background:#171c26; color:#eef1f7; font:13px/1.5 -apple-system,"PingFang SC",sans-serif; display:grid; grid-template-columns:1fr 292px; height:100vh; }
  #stage { position:relative; min-width:0; }
  canvas { display:block; width:100%; height:100%; }
  #side { border-left:1px solid #333c4e; background:#1d2330; padding:12px; overflow:auto; }
  h1 { font-size:13px; margin:0 0 10px; color:#b3bccc; font-weight:500; }
  .row { display:flex; align-items:center; gap:8px; margin:6px 0; font:11.5px/1.4 ui-monospace,Menlo,monospace; color:#a3adbf; }
  .row label { width:82px; }
  .row input[type=range] { flex:1; min-width:0; }
  .row b { width:46px; text-align:right; color:#eef1f7; font-weight:500; }
  button { border:1px solid #434d63; background:#2b3343; color:#eef1f7; border-radius:7px; padding:6px 10px; font:inherit; cursor:pointer; }
  button.primary { background:#0a84ff; border-color:#0a84ff; color:#04202b; font-weight:600; }
  hr { border:0; border-top:1px solid #333c4e; margin:10px 0; }
  #log { font:11px/1.5 ui-monospace,Menlo,monospace; color:#a3adbf; white-space:pre-wrap; }
  .muted { color:#6d7788; }
</style></head><body>
<div id="stage"><canvas id="cv"></canvas></div>
<div id="side">
  <h1>一杆 · 调参画布</h1>
  <div class="row"><label>角度</label><input id="angle" type="range" min="-180" max="180" step="0.5" value="0"><b id="angleV">0°</b></div>
  <div class="row"><label>力度</label><input id="power" type="range" min="5" max="100" step="1" value="60"><b id="powerV">60%</b></div>
  <div class="row"><label>前后旋</label><input id="fwd" type="range" min="-100" max="100" step="1" value="0"><b id="fwdV">0</b></div>
  <div class="row"><label>侧旋</label><input id="side" type="range" min="-100" max="100" step="1" value="0"><b id="sideV">0</b></div>
  <hr>
  <div id="params"></div>
  <hr>
  <div class="row" style="gap:8px">
    <button class="primary" id="shoot">出杆（空格）</button>
    <button id="reset">复位</button>
  </div>
  <div class="row" style="gap:8px;margin-top:8px">
    <button id="copy">存为基准杆</button>
  </div>
  <hr>
  <div id="log" class="muted">点台面上任意位置，把白球挪过去。</div>
</div>
<script>
const cv = document.getElementById("cv"), ctx = cv.getContext("2d");
const PARAMS = ["muSlide","muRoll","eBall","eCushion","muCushion","kThrow","kCushion","kFwd","spinDecay"];
let table = { W: 2540, H: 1270, R: 28.575 }, balls = [], params = {}, last = null, playing = null;
const $ = (id) => document.getElementById(id);
const shot = () => ({ angle: +$("angle").value * Math.PI / 180, power: +$("power").value / 100,
  spin: { fwd: +$("fwd").value / 100, side: +$("side").value / 100 } });

function fit() {
  const dpr = window.devicePixelRatio || 1;
  cv.width = cv.clientWidth * dpr; cv.height = cv.clientHeight * dpr;
  ctx.setTransform(dpr,0,0,dpr,0,0);
}
const sx = (x) => 30 + x / table.W * (cv.clientWidth - 60);
const sy = (y) => 30 + y / table.H * (cv.clientHeight - 60);

function draw() {
  const w = cv.clientWidth, h = cv.clientHeight;
  ctx.clearRect(0,0,w,h);
  ctx.fillStyle = "#1b5c42"; ctx.fillRect(sx(0), sy(0), sx(table.W)-sx(0), sy(table.H)-sy(0));
  ctx.strokeStyle = "#8a6440"; ctx.lineWidth = 12;
  ctx.strokeRect(sx(0), sy(0), sx(table.W)-sx(0), sy(table.H)-sy(0));
  for (const p of [[0,0],[table.W/2,0],[table.W,0],[0,table.H],[table.W/2,table.H],[table.W,table.H]]) {
    ctx.beginPath(); ctx.arc(sx(p[0]), sy(p[1]), 9, 0, Math.PI*2); ctx.fillStyle = "#0a1512"; ctx.fill();
  }
  const frame = playing ? playing[playing.i] : null;
  balls.forEach((b, id) => {
    const at = frame ? frame[id] : b;
    if (!at) return;
    const r = table.R / table.W * (cv.clientWidth - 60);
    ctx.beginPath(); ctx.arc(sx(at.x), sy(at.y), r, 0, Math.PI*2);
    ctx.fillStyle = id === 0 ? "#f7f7f5" : id === 8 ? "#15161a" : id > 8 ? "#e0a02a" : "#2f6fb5";
    ctx.fill();
    if (id) { ctx.fillStyle = "#fff"; ctx.font = "10px sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(String(id), sx(at.x), sy(at.y)); }
  });
  const cue = frame ? frame[0] : balls[0];
  if (cue) {
    const a = shot().angle;
    ctx.strokeStyle = "rgba(255,255,255,.5)"; ctx.setLineDash([6,5]);
    ctx.beginPath(); ctx.moveTo(sx(cue.x), sy(cue.y));
    ctx.lineTo(sx(cue.x) + Math.cos(a)*160, sy(cue.y) + Math.sin(a)*160); ctx.stroke();
    ctx.setLineDash([]);
  }
}

function play(frames) {
  playing = { frames, i: 0 };
  const tick = () => {
    if (!playing) return;
    draw();
    if (playing.i < playing.frames.length - 1) { playing.i++; requestAnimationFrame(tick); }
    else { const f = playing.frames[playing.frames.length-1]; balls = balls.map((b, id) => f[id] || { ...b, gone: true }); playing = null; draw(); }
  };
  tick();
}

async function shoot() {
  if (playing) return;
  const res = await fetch("/pool/dev/simulate", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ balls: balls.map((b, id) => ({ id, x: b.x, y: b.y, vx:0, vy:0, wx:0, wy:0, wz:0, on: !b.gone })), shot: shot(), params }) });
  const data = await res.json();
  $("log").textContent = data.durMs + "ms · 事件 " + data.events.length + " · 进袋 [" +
    data.events.filter(e => e.type === "pot").map(e => e.ball).join(",") + "]";
  last = data;
  play(data.frames);
}

async function reset() {
  const data = await (await fetch("/pool/dev/rack")).json();
  table = data.table; balls = data.balls; params = data.params; playing = null; last = null;
  renderParams(); fit(); draw();
}

function renderParams() {
  $("params").innerHTML = PARAMS.map((k) =>
    '<div class="row"><label>' + k + '</label><input data-p="' + k + '" type="range" min="0" max="' +
    (k.startsWith("e") || k.startsWith("k") ? 3 : 0.05) + '" step="0.001" value="' + params[k] + '"><b>' +
    (+params[k]).toFixed(3) + '</b></div>').join("");
  for (const el of document.querySelectorAll("[data-p]")) {
    el.oninput = () => { params[el.dataset.p] = +el.value; el.nextElementSibling.textContent = (+el.value).toFixed(3); };
  }
}

$("shoot").onclick = shoot;
$("reset").onclick = reset;
$("copy").onclick = () => {
  if (!last) return;
  const fixture = { name: "手调的一条", balls: balls.map((b, id) => ({ id, x: +b.x.toFixed(3), y: +b.y.toFixed(3) })),
    shot: shot(), expect: { cue: last.bodies[0] && { x: +last.bodies[0].x.toFixed(2), y: +last.bodies[0].y.toFixed(2) },
    potted: last.events.filter(e => e.type === "pot").map(e => e.ball).sort((a,b)=>a-b),
    firstHit: (last.events.find(e => e.type === "hit") || {}).b ?? null } };
  navigator.clipboard?.writeText(JSON.stringify(fixture, null, 2));
  $("log").textContent = "已复制成基准杆 JSON（放进 peer/test/fixtures/pool/）";
};
for (const id of ["angle","power","fwd","side"]) $(id).oninput = () => {
  $("angleV").textContent = $("angle").value + "°";
  $("powerV").textContent = $("power").value + "%";
  $("fwdV").textContent = $("fwd").value;
  $("sideV").textContent = $("side").value;
  draw();
};
cv.onclick = (e) => {
  const r = cv.getBoundingClientRect();
  balls[0] = { x: (e.clientX - r.left - 30) / (r.width - 60) * table.W, y: (e.clientY - r.top - 30) / (r.height - 60) * table.H };
  draw();
};
addEventListener("keydown", (e) => { if (e.code === "Space") { e.preventDefault(); shoot(); } });
addEventListener("resize", () => { fit(); draw(); });
reset();
</script></body></html>`;
