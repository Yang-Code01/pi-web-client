/**
 * 空气质量地图（#928）：DataV 的区县多边形按 CN AQI 着色。
 *
 * 没有底图（Apple Maps 拿不到），所以只画区县轮廓 + 区名 + 我的位置 —— 看起来像，
 * 但不冒充 Apple 地图。色标在第 3 个参数里给（`var(--wx-aqi-*)` 与 model 的插值色）。
 */
import { aqiColor, aqiLevel, cnAqi, type AirPoint } from "./model.ts";
import { tr } from "../i18n/index.ts";
import type { DistrictFeature, Districts, Ring } from "./types.ts";

const esc = (s: string): string =>
  String(s).replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c] ?? c);

/** 多边形与多多边形都摊成一层环（内环也在里面，DataV 的区县基本没有洞）。 */
function ringsOfGeometry(geom: DistrictFeature["geometry"]): Ring[] {
  if (geom.type === "Polygon") return geom.coordinates as Ring[];
  return (geom.coordinates as Ring[][]).flat();
}

interface Projector {
  x: (lon: number) => number;
  y: (lat: number) => number;
}

/** 经纬度 → 视图坐标（等距圆柱 + cos(lat) 修正）；给了 focus 就按容器宽高比铺满。 */
function projector(
  features: DistrictFeature[],
  w: number,
  h: number,
  pad: number,
  focus: [number, number] | null,
  span: number,
): Projector {
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const f of features) {
    for (const ring of ringsOfGeometry(f.geometry)) {
      for (const [lon, lat] of ring) {
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
      }
    }
  }
  if (!Number.isFinite(minLon)) {
    minLon = 0;
    maxLon = 1;
    minLat = 0;
    maxLat = 1;
  }
  if (focus) {
    const k = Math.cos((focus[0] * Math.PI) / 180);
    const latSpan = span;
    const lonSpan = (latSpan * (w / h)) / k;
    minLat = focus[0] - latSpan / 2;
    maxLat = focus[0] + latSpan / 2;
    minLon = focus[1] - lonSpan / 2;
    maxLon = focus[1] + lonSpan / 2;
  }
  const kx = Math.cos((((minLat + maxLat) / 2) * Math.PI) / 180) || 1e-6;
  const dx = (maxLon - minLon) * kx || 1e-6;
  const dy = maxLat - minLat || 1e-6;
  const s = Math.min((w - pad * 2) / dx, (h - pad * 2) / dy);
  const ox = pad + (w - pad * 2 - dx * s) / 2;
  const oy = pad + (h - pad * 2 - dy * s) / 2;
  return {
    x: (lon: number) => ox + (lon - minLon) * kx * s,
    y: (lat: number) => oy + (maxLat - lat) * s,
  };
}

const pathOf = (geom: DistrictFeature["geometry"], p: Projector): string =>
  ringsOfGeometry(geom)
    .map((ring) => `M${ring.map(([lon, lat]) => `${p.x(lon).toFixed(1)} ${p.y(lat).toFixed(1)}`).join("L")}Z`)
    .join("");

/** 每个区县一个 AQI（取区中心点那一份）。 */
export type DistrictAir = Map<string, AirPoint>;

export interface MapOpts {
  districts: Districts;
  air: DistrictAir;
  center: [number, number];
  w: number;
  h: number;
  labels?: boolean;
  zoom?: number;
  layer?: "aqi" | "pm25";
  /** 中心 + 跨度（度）；给了就按容器宽高比铺满。 */
  focus?: [number, number] | null;
  span?: number;
  labelMin?: number;
}

/** PM2.5 浓度的色（与 AQI 同一套分级色，只是阈值换成浓度）。 */
function pmColor(v: number | undefined): string {
  const val = v ?? 0;
  if (val <= 35) return aqiColor(val * (50 / 35));
  if (val <= 75) return aqiColor(50 + ((val - 35) / 40) * 50);
  if (val <= 115) return aqiColor(100 + ((val - 75) / 40) * 50);
  if (val <= 150) return aqiColor(150 + ((val - 115) / 35) * 50);
  return aqiColor(200 + Math.min(300, ((val - 150) / 100) * 100));
}

export function mapSvg(o: MapOpts): string {
  const { districts, air } = o;
  const p = projector(districts.features, o.w, o.h, Math.min(o.w, o.h) * 0.04, o.focus ?? null, o.span ?? 1.1);
  const zoom = o.zoom ?? 1;
  const cx = o.w / 2;
  const cy = o.h / 2;
  const minLabel = o.labelMin ?? 46;

  const shapes = districts.features.map((f) => {
    const sample = air.get(f.properties.name);
    const fill = o.layer === "pm25" ? pmColor(sample?.pm2_5) : aqiColor(cnAqi(sample ?? null));
    return `<path class="wx-district" d="${pathOf(f.geometry, p)}" fill="${fill}" fill-opacity=".82"
      stroke="var(--wx-map-line)" stroke-width=".8" data-name="${esc(f.properties.name)}"/>`;
  });

  const names = !o.labels
    ? ""
    : districts.features
        .map((f) => {
          const [lon, lat] = f.properties.center;
          let x0 = Infinity;
          let x1 = -Infinity;
          for (const ring of ringsOfGeometry(f.geometry)) {
            for (const pt of ring) {
              const px = p.x(pt[0]);
              if (px < x0) x0 = px;
              if (px > x1) x1 = px;
            }
          }
          if (x1 - x0 < minLabel) return "";
          return `<text x="${p.x(lon).toFixed(1)}" y="${p.y(lat).toFixed(1)}" class="wx-dist-label" text-anchor="middle">${esc(f.properties.name)}</text>`;
        })
        .join("");

  const mx = p.x(o.center[1]);
  const my = p.y(o.center[0]);
  return `<svg class="wx-map" viewBox="0 0 ${o.w} ${o.h}" preserveAspectRatio="xMidYMid slice" aria-label="${esc(tr("空气质量地图"))}">
    <rect width="${o.w}" height="${o.h}" class="wx-map-bg"/>
    <g transform="translate(${cx} ${cy}) scale(${zoom}) translate(${-cx} ${-cy})">
      ${shapes.join("")}
      ${names}
      <g class="wx-me">
        <circle cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="9" class="wx-me-halo"/>
        <circle cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="6.5" class="wx-me-ring"/>
        <text x="${(mx - 12).toFixed(1)}" y="${(my + 22).toFixed(1)}" class="wx-dist-label" text-anchor="end">${esc(tr("我的位置"))}</text>
      </g>
    </g>
  </svg>`;
}

export interface LegendOpts {
  w?: number;
  h?: number;
  layer?: "aqi" | "pm25";
}

/** 竖排色阶 + 读数（0–500）。 */
export function legendSvg({ w = 26, h = 210, layer = "aqi" }: LegendOpts = {}): string {
  const pad = 12;
  const points = [0, layer === "pm25" ? 35 : 50, layer === "pm25" ? 75 : 100, 150, 200, 300, 500];
  const top = 500;
  const bands = points.slice(1).map((value, i) => {
    const y0 = pad + h - (value / top) * h;
    const y1 = pad + h - (points[i] / top) * h;
    const color = layer === "pm25" ? pmColor(value) : aqiColor(value);
    return `<rect x="0" y="${y0.toFixed(1)}" width="${w}" height="${(y1 - y0 + 0.6).toFixed(1)}" fill="${color}"/>`;
  });
  const ticks = points
    .map((v) => {
      const y = pad + h - (v / top) * h;
      return `<text x="${w + 5}" y="${(y + 3).toFixed(1)}" class="wx-ax">${v}</text>`;
    })
    .join("");
  return `<svg class="wx-legend-svg" viewBox="0 0 ${w + 44} ${h + pad * 2}" aria-hidden="true">
    <rect x="0" y="${pad}" width="${w}" height="${h}" rx="4" class="wx-legend-bg"/>
    ${bands.join("")}${ticks}
  </svg>`;
}

/** 离「我的位置」最近的那一片区县 + 它的读数。 */
export function nearestReadout(
  samples: { name: string; lat: number; lon: number; air: AirPoint }[],
  center: [number, number],
): { district: string; aqi: number | null; level: string; pm25: number } | null {
  if (!samples.length) return null;
  let best = samples[0];
  let bestD = Infinity;
  for (const s of samples) {
    const d = (s.lat - center[0]) ** 2 + (s.lon - center[1]) ** 2;
    if (d < bestD) {
      bestD = d;
      best = s;
    }
  }
  const aqi = cnAqi(best.air);
  return { district: best.name, aqi, level: aqiLevel(aqi), pm25: best.air.pm2_5 ?? 0 };
}
