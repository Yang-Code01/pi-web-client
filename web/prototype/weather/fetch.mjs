/**
 * 原型用的数据快照：把真实接口的一次响应存成 data.json。
 * 原型页面只吃这份快照（自包含、离线可开、可复现），
 * 正式实现会把这些请求搬进桥（`/api/weather/*` + 1 小时缓存）。
 *
 * Run: node web/prototype/weather/fetch.mjs
 */
import fs from "node:fs";
import path from "node:path";

const OUT = path.join(import.meta.dirname, "src", "data.json");

/** 侧栏城市（取自 macOS 天气截图里那几座）。 */
const CITIES = [
  { id: "yuhuatai", name: "雨花台区", sub: "我的位置 · 家", lat: 31.9955, lon: 118.7446, kind: "current" },
  { id: "wangjiang", name: "望江县", sub: "安徽省", lat: 30.1244, lon: 116.6941 },
  { id: "ninghai", name: "宁海县", sub: "浙江省", lat: 29.2881, lon: 121.4297 },
  { id: "gulou", name: "南京市鼓楼区", sub: "江苏省", lat: 32.0666, lon: 118.7698 },
  { id: "shanghai", name: "上海市", sub: "上海市", lat: 31.2304, lon: 121.4737 },
  { id: "beijing", name: "北京", sub: "北京市", lat: 39.9042, lon: 116.4074 },
  { id: "shanghai2", name: "上海", sub: "上海市", lat: 31.1503, lon: 121.4756 },
];

/** 主城市（仪表盘 / 大地图都按它取）。 */
const ACTIVE = CITIES[0];

const HOURLY = [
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
];
const DAILY = [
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
];

const qs = (params) => new URLSearchParams(params).toString();

async function getJSON(url) {
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
}

function forecastURL(city, extra = {}) {
  return `https://api.open-meteo.com/v1/forecast?${qs({
    latitude: city.lat,
    longitude: city.lon,
    current: [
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
    ].join(","),
    hourly: HOURLY.join(","),
    daily: DAILY.join(","),
    timezone: "Asia/Shanghai",
    wind_speed_unit: "ms",
    past_days: 1,
    forecast_days: 10,
    ...extra,
  })}`;
}

/** 每座城市都拉一份完整预报：原型要能真的点城市切换（截图里侧栏就有七座）。 */
async function cityPage(city) {
  const forecast = await getJSON(forecastURL(city));
  return {
    id: city.id,
    name: city.name,
    sub: city.sub,
    kind: city.kind ?? null,
    lat: city.lat,
    lon: city.lon,
    current: forecast.current,
    daily: forecast.daily,
    hourly: forecast.hourly,
    forecast,
  };
}

/** 空气质量：区县中心逐个取（大地图按区着色）。 */
async function airPoints(points) {
  const lat = points.map((p) => p.lat).join(",");
  const lon = points.map((p) => p.lon).join(",");
  const url = `https://air-quality-api.open-meteo.com/v1/air-quality?${qs({
    latitude: lat,
    longitude: lon,
    current: "us_aqi,pm2_5,pm10,nitrogen_dioxide,sulphur_dioxide,carbon_monoxide,ozone",
    hourly: "pm2_5,pm10,us_aqi",
    timezone: "Asia/Shanghai",
    forecast_days: 3,
  })}`;
  const raw = await getJSON(url);
  const list = Array.isArray(raw) ? raw : [raw];
  return list.map((r, i) => ({ ...points[i], air: r.current, hourly: r.hourly }));
}

async function main() {
  console.log("cities…");
  const cities = [];
  for (const c of CITIES) cities.push(await cityPage(c));

  console.log("districts…");
  const geo = await getJSON("https://geo.datav.aliyun.com/areas_v3/bound/320100_full.json");
  const centers = geo.features.map((f) => ({
    name: f.properties.name,
    lat: f.properties.center[1],
    lon: f.properties.center[0],
  }));

  console.log("air quality (districts + grid)…");
  const grid = [];
  for (let dx = -3; dx <= 3; dx += 1) {
    for (let dy = -3; dy <= 3; dy += 1) {
      grid.push({ lat: +(ACTIVE.lat + dy * 0.06).toFixed(3), lon: +(ACTIVE.lon + dx * 0.065).toFixed(3) });
    }
  }
  const districtAir = await airPoints(centers);
  const gridAir = await airPoints(grid);

  const data = {
    builtAt: new Date().toISOString(),
    cities,
    activeId: ACTIVE.id,
    map: {
      districts: geo,
      districtAir: districtAir.map((d) => ({ name: d.name, lat: d.lat, lon: d.lon, air: d.air })),
      grid: gridAir.map((g) => ({ lat: g.lat, lon: g.lon, air: g.air })),
    },
  };
  fs.writeFileSync(OUT, JSON.stringify(data));
  console.log("wrote", OUT, (fs.statSync(OUT).size / 1024).toFixed(0) + "KB");
}

await main();
