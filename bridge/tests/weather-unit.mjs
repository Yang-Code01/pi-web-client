/**
 * 天气接口的单元测试（#926 / D542）：不打外网、不起桥，直接调 `handleWeather`。
 *
 *   node --experimental-transform-types bridge/tests/weather-unit.mjs
 *
 * 钉的是四件事：参数校验、出站白名单、同键并发合并 + TTL、失败重试一次。
 */
import assert from "node:assert/strict";
import {
  handleWeather,
  nearestCity,
  inChina,
  upstream,
  upstreamAllowed,
  validCoord,
  __expireWeatherCache,
  __resetWeatherCache,
  __setWeatherFetcher,
  __weatherCacheSize,
} from "../src/weather.ts";

const FORECAST = JSON.stringify({ hourly: { time: ["2026-12-05T23:00"] }, current: { temperature_2m: 17 } });

/** 假 res：记下状态码与 body。 */
function res() {
  const out = { status: 0, body: "", headers: {} };
  return {
    out,
    writeHead(status, headers) {
      out.status = status;
      out.headers = headers ?? {};
    },
    end(body) {
      out.body = body ?? "";
    },
    set statusCode(v) {
      out.status = v;
    },
  };
}

const req = { method: "GET" };

/** 打一次某个路由。 */
async function call(path, fetcher) {
  __setWeatherFetcher(fetcher);
  const r = res();
  const handled = await handleWeather(req, r, new URL(`http://127.0.0.1:7864${path}`));
  return { handled, ...r.out };
}

let upstreamCalls = 0;
const okFetch = async () => {
  upstreamCalls += 1;
  return new Response(FORECAST, { status: 200 });
};

// 1. 参数校验 -------------------------------------------------------------
assert.equal(validCoord(31.99, 118.72), true);
assert.equal(validCoord(Number.NaN, 118.72), false);
assert.equal(validCoord(91, 0), false);
assert.equal(validCoord(0, 181), false);

__resetWeatherCache();
let r = await call("/api/weather/forecast?lat=abc&lon=118.72", okFetch);
assert.equal(r.status, 400);
assert.equal(JSON.parse(r.body).code, "bad_coord");

assert.equal((await call("/api/weather/air?points=31.9,118.6;oops", okFetch)).status, 400, "坏坐标组要 400");
assert.equal(JSON.parse((await call("/api/weather/air?points=31.9,118.6;oops", okFetch)).body).code, "bad_points");
assert.equal((await call("/api/weather/air?points=", okFetch)).status, 400, "空 points 要 400");
assert.equal((await call("/api/weather/geocode?q=", okFetch)).status, 400, "空 q 要 400");
assert.equal((await call("/api/weather/nope", okFetch)).status, 404);

// 2. 白名单 ---------------------------------------------------------------
assert.equal(upstreamAllowed("https://api.open-meteo.com/v1/forecast"), true);
assert.equal(upstreamAllowed("https://evil.example.com/x"), false);
assert.equal(upstreamAllowed("http://api.open-meteo.com/v1/forecast"), false, "必须 https");
assert.equal(upstreamAllowed("not a url"), false);

// 3. 拼 URL：参数按 key 排序（缓存键才稳） --------------------------------
const u1 = upstream("https://api.open-meteo.com/v1/forecast", { b: "2", a: "1" });
const u2 = upstream("https://api.open-meteo.com/v1/forecast", { a: "1", b: "2" });
assert.equal(u1, u2);
assert.ok(u1.endsWith("?a=1&b=2"));

// 4. 缓存：两次请求只打一次上游 -------------------------------------------
__resetWeatherCache();
upstreamCalls = 0;
const first = await call("/api/weather/forecast?lat=31.99&lon=118.72", okFetch);
assert.equal(first.status, 200);
assert.ok(first.body.includes("temperature_2m"));
await call("/api/weather/forecast?lat=31.99&lon=118.72", okFetch);
assert.equal(upstreamCalls, 1, "第二次应当命中缓存");

// 参数微调（0.0001 度）落在同一个缓存键上
await call("/api/weather/forecast?lat=31.9901&lon=118.7201", okFetch);
assert.equal(upstreamCalls, 1, "坐标按三位小数规整后是同一个键");

// 换成另一个点就是另一个键
await call("/api/weather/forecast?lat=32.05&lon=118.78", okFetch);
assert.equal(upstreamCalls, 2);
assert.equal(__weatherCacheSize(), 2);

// 过期后重新取
__expireWeatherCache();
await call("/api/weather/forecast?lat=31.99&lon=118.72", okFetch);
assert.equal(upstreamCalls, 3, "TTL 过期要重新取");

// 5. 同键并发只打一次上游 --------------------------------------------------
__resetWeatherCache();
upstreamCalls = 0;
let release;
const pending = new Promise((resolve) => {
  release = resolve;
});
const slowFetch = async () => {
  upstreamCalls += 1;
  await pending;
  return new Response(FORECAST, { status: 200 });
};
__setWeatherFetcher(slowFetch);
const r1 = res();
const r2 = res();
const p1 = handleWeather(req, r1, new URL("http://x/api/weather/forecast?lat=30.1&lon=120.2"));
const p2 = handleWeather(req, r2, new URL("http://x/api/weather/forecast?lat=30.1&lon=120.2"));
await new Promise((resolve) => setTimeout(resolve, 10));
release();
await Promise.all([p1, p2]);
assert.equal(upstreamCalls, 1, "并发同键合并成一次上游调用");
assert.equal(r1.out.status, 200);
assert.equal(r2.out.status, 200);

// 6. 失败重试一次 ----------------------------------------------------------
__resetWeatherCache();
let attempts = 0;
const flaky = async () => {
  attempts += 1;
  if (attempts === 1) throw new Error("boom");
  return new Response(FORECAST, { status: 200 });
};
r = await call("/api/weather/forecast?lat=30.1&lon=120.2", flaky);
assert.equal(attempts, 2, "第一次失败要重试一次");
assert.equal(r.status, 200);

__resetWeatherCache();
attempts = 0;
const alwaysBad = async () => {
  attempts += 1;
  return new Response("nope", { status: 500 });
};
r = await call("/api/weather/forecast?lat=30.1&lon=120.2", alwaysBad);
assert.equal(attempts, 2, "两次都失败");
assert.equal(r.status, 502);
assert.ok(r.body.includes("upstream"), "错误里要说清是上游的问题");

// 7. 跳转要逐跳核对白名单 --------------------------------------------------
__resetWeatherCache();
// 每一跳都往外跳：重试也一样，所以两次都必须被拒。
const redirected = async () => new Response("", { status: 307, headers: { location: "https://evil.example.com/x" } });
r = await call("/api/weather/forecast?lat=30.1&lon=120.2", redirected);
assert.equal(r.status, 502, "跳到白名单外的地址要拒");
assert.ok(r.body.includes("白名单"), "错误里要说清被白名单拦住");

// 8. DataV：最近的城市 -----------------------------------------------------
const areas = [
  { adcode: 320100, name: "南京市", level: "city", lat: 32.0415, lng: 118.7674 },
  { adcode: 340100, name: "合肥市", level: "city", lat: 31.8206, lng: 117.2272 },
  { adcode: 320114, name: "雨花台区", level: "district", lat: 31.9955, lng: 118.7446 },
  { adcode: 100000, name: "中华人民共和国", level: "country", lat: 39.915, lng: 116.368 },
];
assert.equal(nearestCity(areas, 31.9955, 118.7446).adcode, 320100, "区县坐标落到它的地级市");
assert.equal(nearestCity(areas, 31.82, 117.22).adcode, 340100);
assert.equal(nearestCity([], 31.99, 118.72), null);

assert.equal(inChina(31.99, 118.72), true);
assert.equal(inChina(48.85, 2.35), false, "巴黎不在 DataV 的覆盖范围");

// 9. IP 兜底定位：不带坐标查，拿不到回 null --------------------------------
__resetWeatherCache();
const IPFIX = JSON.stringify({ latitude: 31.94, longitude: 118.68, city: "南京市", principalSubdivision: "江苏省" });
let locateCalls = 0;
let locateUrl = "";
const ipFetch = async (href) => {
  locateCalls += 1;
  locateUrl = String(href);
  return new Response(IPFIX, { status: 200 });
};
r = await call("/api/weather/locate", ipFetch);
assert.equal(r.status, 200);
const fix = JSON.parse(r.body);
assert.equal(fix.city, "南京市");
assert.equal(fix.region, "江苏省");
assert.deepEqual([fix.lat, fix.lon], [31.94, 118.68], "坐标原样回给前端");
assert.ok(locateUrl.startsWith("https://api.bigdatacloud.net/"), "走白名单里的 IP 反查");
assert.ok(!/[?&](latitude|longitude)=/.test(locateUrl), "不带坐标才是 IP 定位");

// 同一份结果走缓存：再打一次不再问上游。
r = await call("/api/weather/locate", ipFetch);
assert.equal(JSON.parse(r.body).city, "南京市");
assert.equal(locateCalls, 1, "1 小时缓存内只打一次上游");

// 上游挂了也是 200 + null：前端据此退到「选一座城市」，不该报错。
__resetWeatherCache();
const ipBroken = async () => {
  throw new Error("boom");
};
r = await call("/api/weather/locate", ipBroken);
assert.equal(r.status, 200);
assert.equal(r.body, "null");

// 上游给回来的坐标不合法：同样回 null。
__resetWeatherCache();
const ipBad = async () => new Response(JSON.stringify({ latitude: 999, longitude: 1 }), { status: 200 });
r = await call("/api/weather/locate", ipBad);
assert.equal(r.body, "null");

// 字段是 null / 空串：`Number(null)` 是 0，而 0,0 又是合法坐标 —— 不能变成「几内亚湾定位」。
for (const bad of [
  { latitude: null, longitude: null, city: "x", principalSubdivision: "y" },
  { latitude: "", longitude: "", city: "x", principalSubdivision: "y" },
]) {
  __resetWeatherCache();
  const f = async () => new Response(JSON.stringify(bad), { status: 200 });
  r = await call("/api/weather/locate", f);
  assert.equal(r.body, "null", `${JSON.stringify(bad)} 不能静默变 0,0`);
}

__setWeatherFetcher(null);
console.log("weather-unit: 全部通过");
