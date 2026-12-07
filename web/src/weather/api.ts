/**
 * 天气面板的取数口（#928）：只跟本机桥说话，一个外部域名都不碰。
 *
 * 六个接口都在 `bridge/src/weather.ts`（1 小时缓存 + 出站白名单）。这里的失败一律抛
 * `WeatherError`，面板自己决定是「保留旧数据 + 标一句」还是「整块空着」。
 */
import { req } from "../api.ts";
import type { AirSample, Districts, Forecast, GeoHit, IpFix, ReverseName } from "./types.ts";

export class WeatherError extends Error {
  readonly code: string;
  constructor(message: string, code = "weather") {
    super(message);
    this.name = "WeatherError";
    this.code = code;
  }
}

const q = (params: Record<string, string | number>): string =>
  Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join("&");

async function get<T>(path: string): Promise<T> {
  try {
    return await req<T>(path);
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err);
    throw new WeatherError(text, "weather");
  }
}

export const weatherApi = {
  forecast: (lat: number, lon: number): Promise<Forecast> =>
    get<Forecast>(`/api/weather/forecast?${q({ lat: lat.toFixed(3), lon: lon.toFixed(3) })}`),

  air: (points: [number, number][]): Promise<AirSample[]> =>
    get<AirSample[]>(
      `/api/weather/air?${q({ points: points.map(([a, b]) => `${a.toFixed(3)},${b.toFixed(3)}`).join(";") })}`,
    ),

  districts: (lat: number, lon: number): Promise<Districts> =>
    get<Districts>(`/api/weather/districts?${q({ lat: lat.toFixed(3), lon: lon.toFixed(3) })}`),

  geocode: (name: string): Promise<GeoHit[]> =>
    get<{ results?: GeoHit[] }>(`/api/weather/geocode?${q({ q: name })}`).then((r) => r.results ?? []),

  reverse: (lat: number, lon: number): Promise<ReverseName> =>
    get<ReverseName>(`/api/weather/reverse?${q({ lat: lat.toFixed(3), lon: lon.toFixed(3) })}`),

  /**
   * 出口 IP 的粗定位（城市级），浏览器定位拿不到时的兜底。拿不到就回 null，不抛。
   *
   * 为什么需要：Chromium 的定位走 Google 的网络定位服务，有的网络里根本连不上，
   * 用户允许了权限也只会一直等到 timeout。桥那边用同一个 BigDataCloud 域名按 IP 反查。
   */
  ipLocate: (): Promise<IpFix | null> => get<IpFix | null>("/api/weather/locate").catch(() => null),
};

/** 浏览器定位：3 秒拿不到就当失败（面板不该被一个权限框卡住）。 */
export function locate(): Promise<{ lat: number; lon: number } | null> {
  if (typeof navigator === "undefined" || !navigator.geolocation) return Promise.resolve(null);
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: { lat: number; lon: number } | null): void => {
      if (done) return;
      done = true;
      resolve(v);
    };
    const timer = setTimeout(() => finish(null), 3000);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        clearTimeout(timer);
        finish({ lat: pos.coords.latitude, lon: pos.coords.longitude });
      },
      () => {
        clearTimeout(timer);
        finish(null);
      },
      { timeout: 3000, maximumAge: 30 * 60 * 1000 },
    );
  });
}
