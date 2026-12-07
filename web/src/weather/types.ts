/**
 * 天气面板的数据形状（#928）：五个接口里真正用到的字段。
 *
 * 这些类型跟 `bridge/src/weather.ts` 的口径一致 —— 那边把上游整份 JSON 透传，
 * 这里只声明面板会读的部分，多出来的字段就当没有。
 */

/** Open-Meteo 的小时序列：所有数组等长、下标就是同一个时刻。 */
export interface WeatherHourly {
  time: string[];
  temperature_2m: number[];
  apparent_temperature: number[];
  precipitation_probability: number[];
  precipitation: number[];
  weather_code: number[];
  cloud_cover: number[];
  wind_speed_10m: number[];
  wind_direction_10m: number[];
  wind_gusts_10m: number[];
  visibility: number[];
  relative_humidity_2m: number[];
  dew_point_2m: number[];
  pressure_msl: number[];
  uv_index: number[];
}

export interface WeatherDaily {
  time: string[];
  weather_code: number[];
  temperature_2m_max: number[];
  temperature_2m_min: number[];
  temperature_2m_mean: number[];
  precipitation_sum: number[];
  precipitation_probability_max: number[];
  uv_index_max: number[];
  sunrise: string[];
  sunset: string[];
  daylight_duration: number[];
  moon_phase: number[];
  moonrise: string[];
  moonset: string[];
  wind_gusts_10m_max: number[];
}

export interface WeatherCurrent {
  time: string;
  temperature_2m: number;
  apparent_temperature: number;
  relative_humidity_2m: number;
  precipitation: number;
  weather_code: number;
  cloud_cover: number;
  pressure_msl: number;
  wind_speed_10m: number;
  wind_direction_10m: number;
  wind_gusts_10m: number;
  visibility: number;
  is_day: number;
  uv_index?: number;
  dew_point_2m?: number;
}

export interface Forecast {
  latitude: number;
  longitude: number;
  timezone: string;
  current: WeatherCurrent;
  hourly: WeatherHourly;
  daily: WeatherDaily;
}

export interface AirNow {
  pm2_5: number;
  pm10: number;
  nitrogen_dioxide: number;
  sulphur_dioxide: number;
  carbon_monoxide: number;
  ozone: number;
  us_aqi?: number;
}

export interface AirSample {
  latitude: number;
  longitude: number;
  current: AirNow;
}

/** DataV 的行政区 GeoJSON（只用到这些字段）。 */
export type Ring = [number, number][];
export type Polygon = Ring[];
export interface DistrictProps {
  adcode: number;
  name: string;
  center: [number, number];
  level: string;
}
export interface DistrictFeature {
  type: "Feature";
  properties: DistrictProps;
  geometry: { type: "Polygon" | "MultiPolygon"; coordinates: Polygon[] | Polygon };
}
export interface Districts {
  type: "FeatureCollection";
  features: DistrictFeature[];
}

export interface GeoHit {
  id: number;
  name: string;
  latitude: number;
  longitude: number;
  admin1?: string;
  country?: string;
}

export interface ReverseName {
  city: string;
  region: string;
  locality: string;
}

/** `/api/weather/locate` 的回报：桥按出口 IP 粗定的位置（城市级）。 */
export interface IpFix {
  lat: number;
  lon: number;
  city: string;
  region: string;
}

/** 侧栏里的一格：面板自己的模型，不是接口形状。 */
export interface City {
  id: string;
  name: string;
  sub: string;
  lat: number;
  lon: number;
  /** 「我的位置」那一格：定位来的，不能删，也不能拖走。 */
  mine?: boolean;
}
