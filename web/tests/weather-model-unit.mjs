/**
 * 天气面板的纯数据换算（#929 / D542）：AQI、风级、风向、时间话术、月相、符号映射。
 *
 *   node --experimental-strip-types web/tests/weather-model-unit.mjs
 *
 * 这些函数不碰 DOM、不碰网络，所以这里直接断言数字 —— 面板上看到的每个值都从它们来。
 */
import assert from "node:assert/strict";
import {
  aqiLevel,
  clockText,
  cnAqi,
  dateLine,
  dayName,
  dayPart,
  iaqi,
  moonName,
  rangeFrac,
  round,
  uvLevel,
  windDir,
  windLevel,
} from "../src/weather/model.ts";
import { GLYPH_OF_CODE, conditionKey, glyphName } from "../src/weather/icons.ts";

// 1. AQI 分段（HJ 633-2012）------------------------------------------------
assert.equal(iaqi("pm25", 0), 0);
assert.equal(iaqi("pm25", 35), 50);
assert.equal(iaqi("pm25", 75), 100);
assert.equal(iaqi("pm25", 115), 150);
assert.equal(iaqi("pm25", 500), 500);
assert.equal(iaqi("pm25", 900), 500, "超出表头按 500 封顶");
assert.equal(iaqi("pm10", 50), 50);
assert.equal(iaqi("pm10", 150), 100);
assert.equal(iaqi("co", 2), 50, "CO 表里是 mg/m³");
assert.equal(iaqi("o3", 160), 50);
assert.equal(iaqi("pm25", Number.NaN), 0);

// 六项取最大：臭氧 180 比 PM2.5 10 高
const mixed = cnAqi({ pm2_5: 10, ozone: 180 });
assert.ok(mixed !== null && mixed > 50 && mixed < 100, `臭氧 180 应落在 50–100 之间，实际 ${mixed}`);
// CO 进来是 µg/m³：3000 µg = 3 mg → 略高于 50
const co = cnAqi({ carbon_monoxide: 3000 });
assert.ok(co !== null && co > 50 && co < 100, `CO 3000µg/m³ 应落在 50–100，实际 ${co}`);
assert.equal(cnAqi(null), null);
assert.equal(cnAqi({}), 0);

assert.equal(aqiLevel(50), "优");
assert.equal(aqiLevel(51), "良");
assert.equal(aqiLevel(150), "轻度污染");
assert.equal(aqiLevel(201), "重度污染");
assert.equal(aqiLevel(500), "严重污染");
assert.equal(aqiLevel(null), "—");

// 2. 风 ---------------------------------------------------------------------
assert.equal(windLevel(0.2), 0);
assert.equal(windLevel(0.3), 1);
assert.equal(windLevel(3.3), 2);
assert.equal(windLevel(3.4), 3);
assert.equal(windLevel(10.8), 6);
assert.equal(windLevel(40), 12);
assert.equal(windLevel(undefined), 0);

assert.equal(windDir(0), "北");
assert.equal(windDir(45), "东北");
assert.equal(windDir(90), "东");
assert.equal(windDir(180), "南");
assert.equal(windDir(315), "西北");
assert.equal(windDir(350), "北");
assert.equal(windDir(undefined), "—");

// 3. 时间话术 ---------------------------------------------------------------
assert.equal(dayPart(0), "凌晨");
assert.equal(dayPart(6), "早上");
assert.equal(dayPart(9), "上午");
assert.equal(dayPart(12), "中午");
assert.equal(dayPart(15), "下午");
assert.equal(dayPart(23), "晚上");

assert.equal(clockText("2026-12-05T00:00", false), "凌晨12时");
assert.equal(clockText("2026-12-05T06:51", true), "早上6:51");
assert.equal(clockText("2026-12-05T12:00", true), "中午12:00");
assert.equal(clockText("2026-12-05T23:30", true), "晚上11:30");
assert.equal(clockText(undefined), "");

const today = "2026-12-05";
assert.equal(dayName(today, today), "今天");
assert.equal(dayName("2026-12-06", today), "明天");
assert.equal(dayName("2026-12-08", today), "周二");
assert.equal(dayName("2026-12-12", today), "周六");
assert.equal(dateLine("2026-12-05"), "2026年12月5日 星期六");

// 4. 月相 -------------------------------------------------------------------
assert.equal(moonName(0.02), "新月");
assert.equal(moonName(0.25), "上弦月");
assert.equal(moonName(0.5), "满月");
assert.equal(moonName(0.85), "残月");
assert.equal(moonName(0.99), "新月");

// 5. 紫外线 ---------------------------------------------------------------
assert.equal(uvLevel(0), "低");
assert.equal(uvLevel(2.9), "低");
assert.equal(uvLevel(3), "中等");
assert.equal(uvLevel(6), "高");
assert.equal(uvLevel(8), "非常高");
assert.equal(uvLevel(11), "极高");

// 6. 小数学 ---------------------------------------------------------------
assert.equal(round(1.2345, 2), 1.23);
assert.equal(round(undefined), 0);
assert.equal(rangeFrac(5, 0, 10), 0.5);
assert.equal(rangeFrac(-5, 0, 10), 0);
assert.equal(rangeFrac(50, 0, 10), 1);
assert.equal(rangeFrac(5, 5, 5), 0.5, "区间为 0 时落在中间");

// 7. 天气码 → 符号 ----------------------------------------------------------
assert.equal(glyphName(0, 1), "clear");
assert.equal(glyphName(0, 0), "clearNight", "夜里晴换成月亮");
assert.equal(glyphName(2, 0), "partlyNight");
assert.equal(glyphName(3, 1), "overcast");
assert.equal(glyphName(61, 1), "rain");
assert.equal(glyphName(95, 1), "thunder");
assert.equal(glyphName(71, 1), "snow");
assert.equal(glyphName(51, 1), "drizzle");
assert.equal(glyphName(1234, 1), "cloudy", "没见过的码退回多云");
assert.equal(conditionKey(0, 1), "晴");
assert.equal(conditionKey(65, 1), "大雨");
assert.equal(conditionKey(45, 1), "雾");

// WMO 码覆盖：这几个区间里不能有空洞
for (const code of [
  0, 1, 2, 3, 45, 48, 51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 71, 73, 75, 77, 80, 81, 82, 85, 86, 95, 96, 99,
]) {
  assert.ok(GLYPH_OF_CODE[code], `weather_code ${code} 没有对应符号`);
}

console.log("weather-model-unit: 全部通过");
