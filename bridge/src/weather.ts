/**
 * 天气面板的数据口（#925 / D542）。
 *
 * 五个只读上游、一份 1 小时缓存、一份出站白名单：
 * - 前端只跟桥说话，浏览器一个外部域名都不连 —— 远程 / 隧道客户端也照常工作；
 * - 白名单写死在本文件里，跟 jira 同款做法：拼不出别的 host，跳转也逐跳核对；
 * - 缓存按「端点 + 规整参数」存整份 JSON，同一键的并发请求合并成一次上游调用。
 *
 * 路由都在这里，`index.ts` 只接线（同 `handleJira`）。
 */
import type http from "node:http";

/** 上游域名白名单：五个端点各一个（BigDataCloud 会 307 到 api-bdc.io，两个都要）。 */
export const UPSTREAM_HOSTS: ReadonlySet<string> = new Set([
  "api.open-meteo.com",
  "air-quality-api.open-meteo.com",
  "geocoding-api.open-meteo.com",
  "geo.datav.aliyun.com",
  "api.bigdatacloud.net",
  "api-bdc.io",
]);

const TTL_HOUR = 60 * 60 * 1000;
const TTL_DAY = 24 * TTL_HOUR;
const TIMEOUT_MS = 12_000;
const MAX_ENTRIES = 400;
const MAX_POINTS = 50;
const MAX_Q = 64;
/** DataV 的坐标覆盖范围（中国 + 一点余量）：超出就当成境外，不查边界。 */
const CN_BOX = { minLat: 3, maxLat: 54, minLon: 72, maxLon: 136 };

interface Entry {
  at: number;
  body: string;
  ttl: number;
}
/** 取上游的那个函数；单测可以换掉它（不必真打外网）。 */
let fetcher: typeof fetch = (input, init) => fetch(input, init);
const cache = new Map<string, Entry>();
const inflight = new Map<string, Promise<string>>();

const FORECAST_HOURLY = [
  "temperature_2m",
  "apparent_temperature",
  "precipitation_probability",
  "precipitation",
  "weather_code",
  "cloud_cover",
  "wind_speed_10m",
  "wind_direction_10m",
  "wind_gusts_10m",
  "visibility",
  "relative_humidity_2m",
  "dew_point_2m",
  "pressure_msl",
  "uv_index",
].join(",");

const FORECAST_DAILY = [
  "weather_code",
  "temperature_2m_max",
  "temperature_2m_min",
  "temperature_2m_mean",
  "precipitation_sum",
  "precipitation_probability_max",
  "uv_index_max",
  "sunrise",
  "sunset",
  "daylight_duration",
  "moon_phase",
  "moonrise",
  "moonset",
  "wind_gusts_10m_max",
].join(",");

const CURRENT = [
  "temperature_2m",
  "apparent_temperature",
  "relative_humidity_2m",
  "precipitation",
  "weather_code",
  "cloud_cover",
  "pressure_msl",
  "wind_speed_10m",
  "wind_direction_10m",
  "wind_gusts_10m",
  "visibility",
  "is_day",
].join(",");

const AIR_CURRENT = "us_aqi,pm2_5,pm10,nitrogen_dioxide,sulphur_dioxide,carbon_monoxide,ozone";

/** 上游 JSON 里的字段可能是任意东西：只要字符串，别的都当空（`reverse` 生产路径在用）。 */
function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

// ---------------------------------------------------------------- 入口

/** `/api/weather/*` 的接线口：返回 true 表示这个请求归它管。 */
export async function handleWeather(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith("/api/weather/")) return false;
  const method = req.method ?? "GET";
  if (method !== "GET" && method !== "HEAD") {
    return fail(res, 405, "bad_method", "天气接口只读");
  }
  const route = url.pathname.slice("/api/weather/".length);
  try {
    switch (route) {
      case "forecast":
        return await forecast(res, url);
      case "air":
        return await air(res, url);
      case "districts":
        return await districts(res, url);
      case "geocode":
        return await geocode(res, url);
      case "reverse":
        return await reverse(res, url);
      case "locate":
        return await ipLocate(res);
      default:
        return fail(res, 404, "not_found", "没有这个天气接口");
    }
  } catch (err) {
    return fail(res, 502, "upstream", upstreamMessage(err));
  }
}

// ---------------------------------------------------------------- 五个端点

async function forecast(res: http.ServerResponse, url: URL): Promise<boolean> {
  const point = coord(url, res);
  if (!point) return true;
  const key = `forecast:${point.key}`;
  const body = await cachedJson(key, TTL_HOUR, () => {
    const u = upstream("https://api.open-meteo.com/v1/forecast", {
      latitude: String(point.lat),
      longitude: String(point.lon),
      current: CURRENT,
      hourly: FORECAST_HOURLY,
      daily: FORECAST_DAILY,
      timezone: "auto",
      wind_speed_unit: "ms",
      past_days: "1",
      forecast_days: "10",
    });
    return fetchText(u);
  });
  return ok(res, body);
}

async function air(res: http.ServerResponse, url: URL): Promise<boolean> {
  const raw = url.searchParams.get("points") ?? "";
  const points = raw
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => s.split(",").map(Number));
  if (!points.length || points.length > MAX_POINTS || points.some((p) => !validCoord(p[0], p[1]))) {
    return fail(res, 400, "bad_points", `points 形如 lat,lon;lat,lon，最多 ${MAX_POINTS} 组`);
  }
  const key = `air:${points.map((p) => `${p[0].toFixed(3)},${p[1].toFixed(3)}`).join(";")}`;
  const body = await cachedJson(key, TTL_HOUR, () => {
    const u = upstream("https://air-quality-api.open-meteo.com/v1/air-quality", {
      latitude: points.map((p) => String(p[0])).join(","),
      longitude: points.map((p) => String(p[1])).join(","),
      current: AIR_CURRENT,
      timezone: "auto",
      forecast_days: "3",
    });
    return fetchText(u);
  });
  return ok(res, body);
}

async function districts(res: http.ServerResponse, url: URL): Promise<boolean> {
  const point = coord(url, res);
  if (!point) return true;
  if (!inChina(point.lat, point.lon)) return ok(res, JSON.stringify({ features: [] }));
  const city = await nearestCityOf(point.lat, point.lon);
  if (!city) return ok(res, JSON.stringify({ features: [] }));
  const body = await cachedJson(`districts:${city.adcode}`, TTL_DAY * 7, () =>
    fetchText(upstream(`https://geo.datav.aliyun.com/areas_v3/bound/${city.adcode}_full.json`, {})),
  );
  return ok(res, body);
}

async function geocode(res: http.ServerResponse, url: URL): Promise<boolean> {
  const q = (url.searchParams.get("q") ?? "").trim().slice(0, MAX_Q);
  if (!q) return fail(res, 400, "bad_query", "q 不能为空");
  const key = `geocode:${q}`;
  const body = await cachedJson(key, TTL_DAY, () =>
    fetchText(
      upstream("https://geocoding-api.open-meteo.com/v1/search", {
        name: q,
        count: "8",
        language: "zh",
        format: "json",
      }),
    ),
  );
  return ok(res, body);
}

async function reverse(res: http.ServerResponse, url: URL): Promise<boolean> {
  const point = coord(url, res);
  if (!point) return true;
  const key = `reverse:${point.key}`;
  try {
    const body = await cachedJson(key, TTL_DAY, () =>
      fetchText(
        upstream("https://api.bigdatacloud.net/data/reverse-geocode-client", {
          latitude: String(point.lat),
          longitude: String(point.lon),
          localityLanguage: "zh",
        }),
      ),
    );
    const data = JSON.parse(body) as Record<string, unknown>;
    // 只回前端要的三段名字：整份 2KB 的行政区划没必要过网。
    return ok(
      res,
      JSON.stringify({
        city: text(data.city) || text(data.principalSubdivision),
        region: text(data.principalSubdivision),
        locality: text(data.locality),
      }),
    );
  } catch {
    // 反查失败不是错误：前端会退回「我的位置 + 坐标」。
    return ok(res, JSON.stringify({ city: "", region: "", locality: "" }));
  }
}

/**
 * 按出口 IP 粗定位（城市级），浏览器拿不到定位时的兜底。
 *
 * 为什么不换别的定位通道：Chromium 的定位走 Google 的网络定位服务，这台网络里连不上
 * （`https://www.googleapis.com/geolocation/v1/geolocate` 返回 000），用户允许了权限也只会
 * 等到 timeout。BigDataCloud 这个端点不带坐标就是 IP 反查，跟反查同一个白名单域名，
 * 精度到城市，对天气够用。拿不到就回 `null`，前端退回「选一座城市」。
 */
async function ipLocate(res: http.ServerResponse): Promise<boolean> {
  try {
    const body = await cachedJson("locate:ip", TTL_HOUR, () =>
      fetchText(upstream("https://api.bigdatacloud.net/data/reverse-geocode-client", { localityLanguage: "zh" })),
    );
    const data = JSON.parse(body) as Record<string, unknown>;
    // 缺失 / null 的字段不能让 Number() 静默变 0：`Number(null)` 是 0，而 0,0 是合法坐标
    // （几内亚湾），那就成了「假定位」—— 前端会拿一片海上的天气冒充你的位置。只认数字字段。
    const lat = typeof data.latitude === "number" ? data.latitude : Number.NaN;
    const lon = typeof data.longitude === "number" ? data.longitude : Number.NaN;
    if (!validCoord(lat, lon)) return ok(res, "null");
    return ok(
      res,
      JSON.stringify({
        lat,
        lon,
        city: text(data.city) || text(data.principalSubdivision),
        region: text(data.principalSubdivision),
      }),
    );
  } catch {
    // 兜底也不是错误：前端照常退到「选一座城市」。
    return ok(res, "null");
  }
}

// ---------------------------------------------------------------- DataV 行政区

interface Area {
  adcode: number;
  name: string;
  level: string;
  lat: number;
  lng: number;
}

/** 从 DataV 的 `all.json` 里挑离这点最近的城市（区县中心也能落到它的地级市）。 */
export function nearestCity(areas: Area[], lat: number, lon: number): Area | null {
  let best: Area | null = null;
  let bestD = Infinity;
  for (const a of areas) {
    if (a.level !== "city" || !Number.isFinite(a.lat) || !Number.isFinite(a.lng)) continue;
    const dLat = (a.lat - lat) * 1;
    const dLon = (a.lng - lon) * Math.cos((lat * Math.PI) / 180);
    const d = dLat * dLat + dLon * dLon;
    if (d < bestD) {
      bestD = d;
      best = a;
    }
  }
  return best;
}

async function nearestCityOf(lat: number, lon: number): Promise<Area | null> {
  const text = await cachedJson("datav:areas", TTL_DAY * 7, () =>
    fetchText(upstream("https://geo.datav.aliyun.com/areas_v3/bound/all.json", {})),
  );
  try {
    const areas = JSON.parse(text) as Area[];
    if (!Array.isArray(areas)) return null;
    return nearestCity(areas, lat, lon);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- 规范小件

/** lat/lon 合法性（NaN、越界都不收）。 */
export function validCoord(lat: number, lon: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
}

export function inChina(lat: number, lon: number): boolean {
  return lat >= CN_BOX.minLat && lat <= CN_BOX.maxLat && lon >= CN_BOX.minLon && lon <= CN_BOX.maxLon;
}

/** 白名单判定：只认 https + 表里的 host。 */
export function upstreamAllowed(href: string): boolean {
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return false;
  }
  return u.protocol === "https:" && UPSTREAM_HOSTS.has(u.hostname);
}

/** 拼上游 URL（参数按 key 排序，缓存键才稳）。 */
export function upstream(base: string, params: Record<string, string>): string {
  const qs = new URLSearchParams();
  for (const k of Object.keys(params).sort()) qs.set(k, params[k]);
  return `${base}?${qs.toString()}`;
}

function coord(url: URL, res: http.ServerResponse): { lat: number; lon: number; key: string } | null {
  const lat = Number(url.searchParams.get("lat"));
  const lon = Number(url.searchParams.get("lon"));
  if (!validCoord(lat, lon)) {
    fail(res, 400, "bad_coord", "lat / lon 必须是合法数字");
    return null;
  }
  return { lat, lon, key: `${lat.toFixed(3)},${lon.toFixed(3)}` };
}

function upstreamMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw === "timeout") return "上游 12 秒没有回应";
  if (raw === "blocked") return "上游不在白名单里";
  if (raw === "status") return "上游返回了错误状态";
  return raw.slice(0, 200);
}

function ok(res: http.ServerResponse, body: string): boolean {
  res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(body);
  return true;
}

function fail(res: http.ServerResponse, status: number, code: string, error: string): boolean {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify({ error, code }));
  return true;
}

// ---------------------------------------------------------------- 缓存与取数

/** 同键并发合并 + TTL；失败重试一次，两次都败才往上传。 */
async function cachedJson(key: string, ttl: number, load: () => Promise<string>): Promise<string> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.body;
  const busy = inflight.get(key);
  if (busy) return busy;
  const task = (async () => {
    try {
      const body = await once(load);
      put(key, body, ttl);
      return body;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, task);
  return task;
}

async function once(load: () => Promise<string>): Promise<string> {
  try {
    return await load();
  } catch {
    return await load();
  }
}

function put(key: string, body: string, ttl: number): void {
  if (cache.size >= MAX_ENTRIES) {
    const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) cache.delete(oldest[0]);
  }
  cache.set(key, { at: Date.now(), body, ttl });
}

/** 手动取上游：逐跳核对白名单、12s 超时、非 2xx 一律当失败。 */
async function fetchText(href: string): Promise<string> {
  let target = href;
  for (let hop = 0; hop < 3; hop += 1) {
    if (!upstreamAllowed(target)) throw new Error("blocked");
    let res: Response;
    try {
      res = await fetcher(target, {
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { accept: "application/json", "user-agent": "pi-web-client weather" },
      });
    } catch (err) {
      if (err instanceof Error && err.name === "TimeoutError") throw new Error("timeout", { cause: err });
      throw err;
    }
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get("location");
      if (!next) throw new Error("status");
      target = new URL(next, target).toString();
      continue;
    }
    if (!res.ok) throw new Error(`upstream ${res.status}`);
    return await res.text();
  }
  throw new Error("status");
}

// ---------------------------------------------------------------- 测试用

/** 单测用：换掉取上游的函数（传 null 复原）。 */
export function __setWeatherFetcher(fn: typeof fetch | null): void {
  fetcher = fn ?? ((input, init) => fetch(input, init));
}

/** 单测用：把所有缓存条目标成过期。 */
export function __expireWeatherCache(): void {
  for (const entry of cache.values()) entry.at = 0;
}

/** 单测用：清空缓存与进行中的请求。 */
export function __resetWeatherCache(): void {
  cache.clear();
  inflight.clear();
}

export function __weatherCacheSize(): number {
  return cache.size;
}
