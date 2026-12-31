/**
 * OOXML 预设几何（`a:prstGeom`）→ SVG path 生成器（D658）。
 * 每种形状对应一个 `(w, h, adj) => path` 小函数，入口只查表分发；未列入的形状回退矩形。
 */

type Adj = Record<string, number> | undefined;
type ShapeGen = (w: number, h: number, adj: Adj) => string;

const f = (n: number) => Math.round(n * 100) / 100;
const P = (x: number, y: number) => `${f(x)} ${f(y)}`;

function poly(pts: [number, number][], close = true): string {
  if (!pts.length) return "";
  return `M ${pts.map(([x, y]) => P(x, y)).join(" L ")}${close ? " Z" : ""}`;
}

function rectPath(w: number, h: number): string {
  return poly([
    [0, 0],
    [w, 0],
    [w, h],
    [0, h],
  ]);
}

const adjVal = (a: Adj, k: string, def: number) => a?.[k] ?? def;
const adjFrac = (a: Adj, k: string, def: number) => adjVal(a, k, def) / 100000;

function roundRectPath(w: number, h: number, r: number): string {
  const rr = Math.max(0.5, Math.min(r, w / 2, h / 2));
  return `M ${P(rr, 0)} H ${f(w - rr)} A ${f(rr)} ${f(rr)} 0 0 1 ${P(w, rr)} V ${f(h - rr)} A ${f(rr)} ${f(rr)} 0 0 1 ${P(w - rr, h)} H ${f(rr)} A ${f(rr)} ${f(rr)} 0 0 1 ${P(0, h - rr)} V ${f(rr)} A ${f(rr)} ${f(rr)} 0 0 1 ${P(rr, 0)} Z`;
}

function ellipsePath(w: number, h: number): string {
  return `M ${P(w / 2, 0)} A ${f(w / 2)} ${f(h / 2)} 0 1 1 ${P(w / 2, h)} A ${f(w / 2)} ${f(h / 2)} 0 1 1 ${P(w / 2, 0)} Z`;
}

function arcPath(cx: number, cy: number, rx: number, ry: number, startDeg: number, endDeg: number): string {
  const a0 = (startDeg * Math.PI) / 180;
  const a1 = (endDeg * Math.PI) / 180;
  const x0 = cx + rx * Math.cos(a0);
  const y0 = cy + ry * Math.sin(a0);
  const x1 = cx + rx * Math.cos(a1);
  const y1 = cy + ry * Math.sin(a1);
  const large = Math.abs(endDeg - startDeg) > 180 ? 1 : 0;
  const sweep = endDeg > startDeg ? 1 : 0;
  return `M ${P(cx, cy)} L ${P(x0, y0)} A ${f(rx)} ${f(ry)} 0 ${large} ${sweep} ${P(x1, y1)} Z`;
}

function starPoints(n: number, w: number, h: number, innerRatio = 0.45): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < n * 2; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / n;
    const r = i % 2 === 0 ? 1 : innerRatio;
    out.push([w / 2 + Math.cos(a) * (w / 2) * r, h / 2 + Math.sin(a) * (h / 2) * r]);
  }
  return out;
}

function regularPoly(n: number, w: number, h: number): string {
  const pts: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = (i * 2 * Math.PI) / n - Math.PI / 2;
    pts.push([w / 2 + Math.cos(a) * w * 0.48, h / 2 + Math.sin(a) * h * 0.48]);
  }
  return poly(pts);
}

function arrowShape(w: number, h: number, dir: "r" | "l" | "u" | "d", adj: Adj): string {
  const headLen = Math.max(0.15, Math.min(0.6, adjVal(adj, "adj1", 50000) / 100000));
  const t = (1 - Math.max(0.1, Math.min(0.9, adjVal(adj, "adj2", 50000) / 100000))) / 2;
  if (dir === "r") {
    const hx = w * (1 - headLen);
    return poly([
      [0, h * t],
      [hx, h * t],
      [hx, 0],
      [w, h / 2],
      [hx, h],
      [hx, h * (1 - t)],
      [0, h * (1 - t)],
    ]);
  }
  if (dir === "l") {
    const hx = w * headLen;
    return poly([
      [w, h * t],
      [hx, h * t],
      [hx, 0],
      [0, h / 2],
      [hx, h],
      [hx, h * (1 - t)],
      [w, h * (1 - t)],
    ]);
  }
  if (dir === "u")
    return poly([
      [w * t, h],
      [w * t, h * (1 - headLen)],
      [0, h * (1 - headLen)],
      [w / 2, 0],
      [w, h * (1 - headLen)],
      [w * (1 - t), h * (1 - headLen)],
      [w * (1 - t), h],
    ]);
  return poly([
    [w * t, 0],
    [w * t, h * headLen],
    [0, h * headLen],
    [w / 2, h],
    [w, h * headLen],
    [w * (1 - t), h * headLen],
    [w * (1 - t), 0],
  ]);
}

const FAMILIES: Record<string, ShapeGen> = {
  rect: (w, h) => rectPath(w, h),
  textBox: (w, h) => rectPath(w, h),
  roundRect: (w, h, a) => roundRectPath(w, h, Math.min(w, h) * adjFrac(a, "adj", 16667)),
  round1Rect: (w, h, a) => {
    const r = Math.min(Math.min(w, h) * adjFrac(a, "adj", 16667), w / 2, h / 2);
    return `M 0 0 H ${f(w - r)} A ${f(r)} ${f(r)} 0 0 1 ${P(w, r)} V ${f(h)} H 0 Z`;
  },
  round2SameRect: (w, h, a) => {
    const r = Math.min(Math.min(w, h) * adjFrac(a, "adj", 16667), w / 2, h / 2);
    return `M ${P(r, 0)} H ${f(w - r)} A ${f(r)} ${f(r)} 0 0 1 ${P(w, r)} V ${f(h)} H 0 V ${f(r)} A ${f(r)} ${f(r)} 0 0 1 ${P(r, 0)} Z`;
  },
  ellipse: ellipsePath,
  oval: ellipsePath,
  triangle: (w, h) =>
    poly([
      [w / 2, 0],
      [w, h],
      [0, h],
    ]),
  rtTriangle: (w, h) =>
    poly([
      [0, 0],
      [w, h],
      [0, h],
    ]),
  diamond: (w, h) =>
    poly([
      [w / 2, 0],
      [w, h / 2],
      [w / 2, h],
      [0, h / 2],
    ]),
  parallelogram: (w, h, a) => {
    const dx = w * adjFrac(a, "adj", 25000);
    return poly([
      [dx, 0],
      [w, 0],
      [w - dx, h],
      [0, h],
    ]);
  },
  trapezoid: (w, h, a) => {
    const dx = w * adjFrac(a, "adj", 25000);
    return poly([
      [dx, 0],
      [w - dx, 0],
      [w, h],
      [0, h],
    ]);
  },
  nonIsoscelesTrapezoid: (w, h) =>
    poly([
      [w * 0.2, 0],
      [w * 0.8, 0],
      [w, h],
      [0, h],
    ]),
  homePlate: (w, h, a) => {
    const dx = w * adjFrac(a, "adj", 27721);
    return poly([
      [0, 0],
      [w - dx, 0],
      [w, h / 2],
      [w - dx, h],
      [0, h],
    ]);
  },
  pentagon: (w, h) =>
    poly([
      [w * 0.1, 0],
      [w * 0.9, 0],
      [w, h * 0.7],
      [w / 2, h],
      [0, h * 0.7],
    ]),
  hexagon: (w, h, a) => {
    const dx = w * adjFrac(a, "adj", 25000);
    return poly([
      [dx, 0],
      [w - dx, 0],
      [w, h / 2],
      [w - dx, h],
      [dx, h],
      [0, h / 2],
    ]);
  },
  octagon: (w, h) => {
    const c = Math.min(w, h) * 0.25;
    return poly([
      [c, 0],
      [w - c, 0],
      [w, c],
      [w, h - c],
      [w - c, h],
      [c, h],
      [0, h - c],
      [0, c],
    ]);
  },
  heptagon: (w, h) => regularPoly(7, w, h),
  decagon: (w, h) => regularPoly(10, w, h),
  dodecagon: (w, h) => regularPoly(12, w, h),
  plus: plusPath,
  mathPlus: plusPath,
  mathMinus: (w, h) => {
    const s = h * 0.3;
    return poly([
      [0, (h - s) / 2],
      [w, (h - s) / 2],
      [w, (h + s) / 2],
      [0, (h + s) / 2],
    ]);
  },
  mathMultiply: (w, h) => poly(starPoints(4, w, h, 0.32)),
  mathEqual: (w, h) =>
    `${rectPath(w, h * 0.25)} ${poly([
      [0, h * 0.6],
      [w, h * 0.6],
      [w, h * 0.85],
      [0, h * 0.85],
    ])}`,
  chevron: (w, h, a) => {
    const dx = Math.min(w * 0.5, h * adjFrac(a, "adj", 50000));
    return poly([
      [0, 0],
      [w - dx, 0],
      [w, h / 2],
      [w - dx, h],
      [0, h],
      [dx, h / 2],
    ]);
  },
  donut: (w, h) => donutPath(w, h, 0.5),
  blockArc: (w, h) => donutPath(w, h, 0.6),
  pie: (w, h) => arcPath(w / 2, h / 2, w / 2, h / 2, -45, 200),
  chord: (w, h) => arcPath(w / 2, h / 2, w / 2, h / 2, -45, 200),
  pieWedge: (w, h) =>
    poly([
      [w / 2, h / 2],
      [w, 0],
      [w, h],
    ]),
  heart: (w, h) =>
    `M ${P(w / 2, h)} C ${P(-w * 0.2, h * 0.4)} ${P(0, -h * 0.2)} ${P(w / 2, h * 0.25)} C ${P(w, -h * 0.2)} ${P(w * 1.2, h * 0.4)} ${P(w / 2, h)} Z`,
  sun: (w, h) => poly(starPoints(16, w, h, 0.65)),
  moon: (w, h) =>
    `M ${P(w * 0.8, h * 0.05)} A ${f(w * 0.5)} ${f(h * 0.5)} 0 1 0 ${P(w * 0.8, h * 0.95)} A ${f(w * 0.42)} ${f(h * 0.42)} 0 1 1 ${P(w * 0.8, h * 0.05)} Z`,
  cloud: (w, h) =>
    `M ${P(w * 0.2, h * 0.85)} C ${P(-w * 0.05, h * 0.85)} ${P(-w * 0.02, h * 0.45)} ${P(w * 0.2, h * 0.45)} C ${P(w * 0.2, h * 0.1)} ${P(w * 0.6, h * 0.05)} ${P(w * 0.65, h * 0.35)} C ${P(w * 0.9, h * 0.25)} ${P(w * 1.05, h * 0.6)} ${P(w * 0.85, h * 0.75)} C ${P(w * 0.85, h * 0.92)} ${P(w * 0.4, h * 0.92)} ${P(w * 0.2, h * 0.85)} Z`,
  lightningBolt: (w, h) =>
    poly([
      [w * 0.6, 0],
      [w * 0.15, h * 0.55],
      [w * 0.45, h * 0.55],
      [w * 0.35, h],
      [w * 0.85, h * 0.4],
      [w * 0.55, h * 0.4],
    ]),
  frame: (w, h) =>
    `${rectPath(w, h)} ${poly([
      [w * 0.12, h * 0.12],
      [w * 0.12, h * 0.88],
      [w * 0.88, h * 0.88],
      [w * 0.88, h * 0.12],
    ])}`,
  halfFrame: (w, h) => {
    const t = Math.min(w, h) * 0.2;
    return poly([
      [0, 0],
      [w, 0],
      [w - t, t],
      [t, t],
      [t, h - t],
      [0, h],
    ]);
  },
  corner: (w, h) =>
    poly([
      [0, 0],
      [w, 0],
      [w, h * 0.3],
      [w * 0.3, h * 0.3],
      [w * 0.3, h],
      [0, h],
    ]),
  diagStripe: (w, h) =>
    poly([
      [0, h * 0.35],
      [w * 0.65, 0],
      [w, 0],
      [0, h * 0.65],
    ]),
  cube: (w, h) =>
    `M ${P(w * 0.25, 0)} H ${f(w)} V ${f(h * 0.75)} L ${P(w * 0.75, h)} H 0 V ${f(h * 0.25)} Z M 0 ${f(h * 0.25)} L ${P(w * 0.75, h * 0.25)} V ${f(h)} M ${P(w * 0.75, h * 0.25)} L ${P(w, 0)}`,
  can: (w, h) =>
    `M 0 ${f(h * 0.1)} A ${f(w / 2)} ${f(h * 0.1)} 0 0 1 ${P(w, h * 0.1)} V ${f(h * 0.9)} A ${f(w / 2)} ${f(h * 0.1)} 0 0 1 0 ${f(h * 0.9)} Z`,
  bevel: (w, h) => {
    const t = Math.min(w, h) * 0.12;
    return `${rectPath(w, h)} ${poly([
      [t, t],
      [w - t, t],
      [w - t, h - t],
      [t, h - t],
    ])} M 0 0 L ${P(t, t)} M ${P(w, 0)} L ${P(w - t, t)} M ${P(w, h)} L ${P(w - t, h - t)} M 0 ${f(h)} L ${P(t, h - t)}`;
  },
  foldedCorner: (w, h) =>
    `M 0 0 H ${f(w * 0.75)} L ${P(w, h * 0.25)} V ${f(h)} H 0 Z M ${P(w * 0.75, 0)} V ${f(h * 0.25)} H ${f(w)}`,
  plaque: (w, h) => {
    const c = Math.min(w, h) * 0.2;
    return `M ${f(c)} 0 H ${f(w - c)} Q ${f(w - c)} ${f(c)} ${f(w)} ${f(c)} V ${f(h - c)} Q ${f(w - c)} ${f(h - c)} ${f(w - c)} ${f(h)} H ${f(c)} Q ${f(c)} ${f(h - c)} 0 ${f(h - c)} V ${f(c)} Q ${f(c)} 0 ${f(c)} 0 Z`;
  },
  irregularSeal1: (w, h) => poly(starPoints(12, w, h, 0.55)),
  irregularSeal2: (w, h) => poly(starPoints(14, w, h, 0.6)),
  leftBracket: (w, h) => `M ${f(w)} 0 H 0 V ${f(h)} H ${f(w)}`,
  rightBracket: (w, h) => `M 0 0 H ${f(w)} V ${f(h)} H 0`,
  leftBrace: bracePathL,
  rightBrace: bracePathR,
  leftRightBrace: (w, h) => `${bracePathL(w, h)} ${bracePathR(w, h)}`,
  wave: wavePath,
  doubleWave: wavePath,
  gear6: (w, h) => poly(starPoints(12, w, h, 0.72)),
  gear9: (w, h) => poly(starPoints(18, w, h, 0.75)),
};

function plusPath(w: number, h: number, a: Adj): string {
  const s = Math.min(w, h) * adjFrac(a, "adj", 25000);
  const ox = (w - s) / 2;
  const oy = (h - s) / 2;
  return poly([
    [ox, 0],
    [ox + s, 0],
    [ox + s, oy],
    [w, oy],
    [w, oy + s],
    [ox + s, oy + s],
    [ox + s, h],
    [ox, h],
    [ox, oy + s],
    [0, oy + s],
    [0, oy],
    [ox, oy],
  ]);
}

function donutPath(w: number, h: number, inner: number): string {
  const ir = w * inner;
  return `M ${f(w / 2 + w / 2)} ${f(h / 2)} A ${f(w / 2)} ${f(h / 2)} 0 1 0 ${f(w / 2 - w / 2)} ${f(h / 2)} A ${f(w / 2)} ${f(h / 2)} 0 1 0 ${f(w / 2 + w / 2)} ${f(h / 2)} Z M ${P(w / 2 + ir / 2, h / 2)} A ${f(ir / 2)} ${f((h * inner) / 2)} 0 1 1 ${P(w / 2 - ir / 2, h / 2)} A ${f(ir / 2)} ${f((h * inner) / 2)} 0 1 1 ${P(w / 2 + ir / 2, h / 2)} Z`;
}

function bracePathL(w: number, h: number): string {
  return `M ${f(w)} 0 Q ${f(w * 0.3)} 0 ${f(w * 0.3)} ${f(h * 0.25)} Q ${f(w * 0.3)} ${f(h * 0.5)} 0 ${f(h * 0.5)} Q ${f(w * 0.3)} ${f(h * 0.5)} ${f(w * 0.3)} ${f(h * 0.75)} Q ${f(w * 0.3)} ${f(h)} ${f(w)} ${f(h)}`;
}

function bracePathR(w: number, h: number): string {
  return `M 0 0 Q ${f(w * 0.7)} 0 ${f(w * 0.7)} ${f(h * 0.25)} Q ${f(w * 0.7)} ${f(h * 0.5)} ${f(w)} ${f(h * 0.5)} Q ${f(w * 0.7)} ${f(h * 0.5)} ${f(w * 0.7)} ${f(h * 0.75)} Q ${f(w * 0.7)} ${f(h)} 0 ${f(h)}`;
}

function wavePath(w: number, h: number): string {
  return `M 0 ${f(h * 0.25)} C ${f(w * 0.25)} ${f(-h * 0.1)} ${f(w * 0.3)} ${f(h * 0.6)} ${f(w * 0.5)} ${f(h * 0.3)} C ${f(w * 0.7)} 0 ${f(w * 0.8)} ${f(h * 0.5)} ${f(w)} ${f(h * 0.2)} V ${f(h * 0.8)} C ${f(w * 0.8)} ${f(h * 1.05)} ${f(w * 0.7)} ${f(h * 0.55)} ${f(w * 0.5)} ${f(h * 0.85)} C ${f(w * 0.3)} ${f(h * 1.1)} ${f(w * 0.25)} ${f(h * 0.45)} 0 ${f(h * 0.85)} Z`;
}

function lookupSpecial(name: string, w: number, h: number, adj: Adj): string | undefined {
  if (name === "line" || name === "straightConnector1") return `M 0 0 L ${P(w, h)}`;
  if (/^star\d+$/.test(name)) {
    const n = Number(name.slice(4));
    return poly(starPoints(Math.min(32, Math.max(3, n)), w, h, 0.42));
  }
  if (name === "rightArrow") return arrowShape(w, h, "r", adj);
  if (name === "leftArrow") return arrowShape(w, h, "l", adj);
  if (name === "upArrow") return arrowShape(w, h, "u", adj);
  if (name === "downArrow") return arrowShape(w, h, "d", adj);
  if (name === "quadArrow")
    return `${arrowShape(w, h, "r", adj)} ${arrowShape(w, h, "l", adj)} ${arrowShape(w, h, "u", adj)} ${arrowShape(w, h, "d", adj)}`;
  if (name.startsWith("flowChart")) return flowChartPath(name, w, h);
  return undefined;
}

function flowChartPath(name: string, w: number, h: number): string {
  if (name === "flowChartDecision") return FAMILIES.diamond(w, h, undefined);
  if (name === "flowChartTerminator" || name === "flowChartTermination") return roundRectPath(w, h, h / 2);
  if (name === "flowChartConnector") return ellipsePath(w, h);
  return poly([
    [w * 0.15, 0],
    [w, 0],
    [w * 0.85, h],
    [0, h],
  ]);
}

export function presetPath(input: { geom?: string; w: number; h: number; adj?: Record<string, number> }): string {
  const { w, h, adj } = input;
  const name = input.geom ?? "rect";
  const special = lookupSpecial(name, w, h, adj);
  if (special !== undefined) return special;
  return FAMILIES[name]?.(w, h, adj) ?? rectPath(w, h);
}
