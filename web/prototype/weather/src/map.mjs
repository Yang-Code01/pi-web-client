/**
 * 空气质量地图：区县多边形按 AQI 上色（数据来自 DataV GeoAtlas + Open-Meteo 空气质量）。
 *
 * 底图没有道路（Apple Maps 拿不到），所以只画区县轮廓 + 河流留白 + 地名；
 * 这也是为什么它看起来「像」，但不会冒充 Apple 地图。
 */
import { aqiColor, aqiLevel, cnAqi } from "./model.mjs";

const esc = (s) => String(s).replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c]);

/** 取一个多边形的所有环，拼成 SVG path。 */
function ringsOf(geom) {
  if (geom.type === "Polygon") return [geom.coordinates];
  return geom.coordinates;
}

/** 经纬度 → 视图坐标（等距圆柱投影 + cos(lat) 修正）。 */
function projector(features, w, h, pad = 8, bounds = null, focus = null, span = 1.1) {
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const f of features) {
    for (const poly of ringsOf(f.geometry)) {
      for (const ring of poly) {
        for (const [lon, lat] of ring) {
          if (lon < minLon) minLon = lon;
          if (lon > maxLon) maxLon = lon;
          if (lat < minLat) minLat = lat;
          if (lat > maxLat) maxLat = lat;
        }
      }
    }
  }
  if (bounds) {
    [minLon, minLat, maxLon, maxLat] = bounds;
  }
  /* 只给中心 + 跨度时，按容器宽高比算框：不然南北向的市域会缩成中间一条。 */
  if (focus) {
    const k = Math.cos((focus[0] * Math.PI) / 180);
    const latSpan = span;
    const lonSpan = (latSpan * (w / h)) / k;
    minLat = focus[0] - latSpan / 2;
    maxLat = focus[0] + latSpan / 2;
    minLon = focus[1] - lonSpan / 2;
    maxLon = focus[1] + lonSpan / 2;
  }
  const kx = Math.cos((((minLat + maxLat) / 2) * Math.PI) / 180);
  const dx = (maxLon - minLon) * kx || 1e-6;
  const dy = maxLat - minLat || 1e-6;
  const s = Math.min((w - pad * 2) / dx, (h - pad * 2) / dy);
  const ox = pad + (w - pad * 2 - dx * s) / 2;
  const oy = pad + (h - pad * 2 - dy * s) / 2;
  return {
    x: (lon) => ox + (lon - minLon) * kx * s,
    y: (lat) => oy + (maxLat - lat) * s,
  };
}

const pathOf = (geom, p) =>
  ringsOf(geom)
    .map((poly) =>
      poly
        .map((ring) => `M${ring.map(([lon, lat]) => `${p.x(lon).toFixed(1)} ${p.y(lat).toFixed(1)}`).join("L")}Z`)
        .join(""),
    )
    .join("");

const PM25_COLOR = (v) => {
  const stops = [
    [0, "#3ddc63"],
    [35, "#9ede3f"],
    [75, "#ffd036"],
    [115, "#ff8a3d"],
    [150, "#ff5a4d"],
    [250, "#c6407a"],
    [500, "#8b2a53"],
  ];
  for (let i = 1; i < stops.length; i += 1) {
    if (v <= stops[i][0]) return aqiColor(Math.min(500, Math.max(0, v)) * (500 / stops[i][0]) * 0.2 + v);
  }
  return "#8b2a53";
};

/**
 * @param {object} o
 * @param {object} o.map 快照里的 map 段（districts / districtAir / grid）
 * @param {[number,number]} o.center 我的位置
 * @param {number} o.w
 * @param {number} o.h
 * @param {boolean} [o.labels] 是否画区县名
 * @param {number} [o.zoom] 缩放（1 = 整域）
 * @param {"aqi"|"pm25"} [o.layer]
 */
export function mapSvg(o) {
  const { districts, districtAir } = o.map;
  const p = projector(
    districts.features,
    o.w,
    o.h,
    Math.min(o.w, o.h) * 0.04,
    o.bounds ?? null,
    o.focus ?? null,
    o.span ?? 1.1,
  );
  const zoom = o.zoom ?? 1;
  const cx = o.w / 2;
  const cy = o.h / 2;
  const airOf = new Map(districtAir.map((d) => [d.name, cnAqi(d.air)]));
  const pmOf = new Map(districtAir.map((d) => [d.name, d.air?.pm2_5 ?? 0]));

  const feats = districts.features.map((f) => {
    const value = o.layer === "pm25" ? pmOf.get(f.properties.name) : airOf.get(f.properties.name);
    const fill = o.layer === "pm25" ? PM25_COLOR(value ?? 0) : aqiColor(value ?? 0);
    return `<path class="wx-district" d="${pathOf(f.geometry, p)}" fill="${fill}" fill-opacity=".82"
      stroke="rgba(12,22,34,.55)" stroke-width=".8" data-name="${esc(f.properties.name)}"/>`;
  });

  const minLabel = o.labelMin ?? 46;
  const names = !o.labels
    ? ""
    : districts.features
        .map((f) => {
          const [lon, lat] = f.properties.center;
          let x0 = Infinity;
          let x1 = -Infinity;
          for (const poly of ringsOf(f.geometry)) {
            for (const ring of poly) {
              for (const pt of ring) {
                const px = p.x(pt[0]);
                if (px < x0) x0 = px;
                if (px > x1) x1 = px;
              }
            }
          }
          if (x1 - x0 < minLabel) return "";
          return `<text x="${p.x(lon).toFixed(1)}" y="${p.y(lat).toFixed(1)}" class="wx-dist-label" text-anchor="middle">${esc(f.properties.name)}</text>`;
        })
        .join("");

  const mx = p.x(o.center[1]);
  const my = p.y(o.center[0]);
  const par = o.fit === "meet" ? "xMidYMid meet" : "xMidYMid slice";
  return `<svg class="wx-map" viewBox="0 0 ${o.w} ${o.h}" preserveAspectRatio="${par}" aria-label="空气质量地图">
    <defs>
      <radialGradient id="wxMapGlow" cx="50%" cy="42%" r="70%">
        <stop offset="0" stop-color="#1b2a3d"/><stop offset="1" stop-color="#0d1621"/>
      </radialGradient>
      <filter id="wxMapBlur"><feGaussianBlur stdDeviation="10"/></filter>
    </defs>
    <rect width="${o.w}" height="${o.h}" fill="url(#wxMapGlow)"/>
    <g transform="translate(${cx} ${cy}) scale(${zoom}) translate(${-cx} ${-cy})">
      ${feats.join("")}
      ${names}
      <g class="wx-me">
        <circle cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="9" fill="rgba(20,26,34,.82)"/>
        <circle cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="6.5" fill="none" stroke="rgba(255,255,255,.9)" stroke-width="1.4"/>
        <text x="${(mx - 12).toFixed(1)}" y="${(my + 22).toFixed(1)}" class="wx-dist-label" text-anchor="end">我的位置</text>
      </g>
    </g>
  </svg>`;
}

/** 图例：竖排色阶 + 读数。 */
export function legendSvg({ w = 26, h = 210, layer = "aqi" }) {
  const pad = 12;
  const points = layer === "pm25" ? [0, 35, 75, 115, 150, 250, 500] : [0, 50, 100, 150, 200, 300, 500];
  const bands = points.slice(1).map((top, i) => {
    const y0 = pad + h - (top / 500) * h;
    const y1 = pad + h - (points[i] / 500) * h;
    const color = layer === "pm25" ? PM25_COLOR(top) : aqiColor(top);
    return `<rect x="0" y="${y0.toFixed(1)}" width="${w}" height="${(y1 - y0 + 0.6).toFixed(1)}" fill="${color}"/>`;
  });
  const ticks = points
    .map((v) => {
      const y = pad + h - (v / 500) * h;
      return `<text x="${w + 5}" y="${(y + 3).toFixed(1)}" class="wx-ax">${v}</text>`;
    })
    .join("");
  return `<svg class="wx-legend-svg" viewBox="0 0 ${w + 44} ${h + pad * 2}" aria-hidden="true">
    <rect x="0" y="${pad}" width="${w}" height="${h}" rx="4" fill="rgba(0,0,0,.25)"/>
    ${bands.join("")}${ticks}
  </svg>`;
}

export function mapReadout(map, center) {
  const air = map.districtAir.reduce(
    (best, d) => {
      const dist = (d.lat - center[0]) ** 2 + (d.lon - center[1]) ** 2;
      return dist < best.dist ? { ...d, dist } : best;
    },
    { dist: Infinity },
  );
  const aqi = cnAqi(air.air);
  return { district: air.name, aqi, level: aqiLevel(aqi), pm25: air.air?.pm2_5 };
}
