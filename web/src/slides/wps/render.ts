/**
 * 放映渲染器：中间模型 → Canvas 2D。WPS 自己用 Skia（office6/skia.dll，取证见 PLAN.md），
 * Canvas 2D 是 Web 侧的对等选择。单位换算一次到底：k = px/EMU = min(W/cx, H/cy)；
 * 1pt = 12700 EMU → ptPx = 12700 * k。整页居中、黑边补满（WPS 4:3 黑边颜色留差分校准）。
 *
 * 第一阶段覆盖：rect/roundRect/ellipse/rightArrow/triangle/diamond/star5/hexagon/chevron、solid/grad 填充、描边、
 * 旋转/翻转、文本（段对齐/项目符号/主题色/主题字体）、图片（srcRect 裁剪 + 旋转）、表格、图表（柱/线/饼，见 chart.ts）。
 * 动画不画（与 WPS 的差异进差分校准清单）。
 */
import type { Color, Deck, Fill, Ln, Para, Shape } from "./oxml.ts";
import { drawChart } from "./chart.ts";

const EMU_PER_PT = 12700;

export interface RenderCache {
  images: Map<Uint8Array, ImageBitmap>;
}

/** schemeClr → 主题色槽别名（clrMap 缺省时的默认映射兜底；clrMap 在时 resolveColor 优先读它）。 */
const SCHEME_ALIAS: Record<string, string> = { tx1: "dk1", bg1: "lt1", tx2: "dk2", bg2: "lt2" };

/** 没写颜色的文字走主题文字色 tx1（经 clrMap 映射）：深色模板里是浅字，不能硬写成黑。 */
const TX1: Color = { scheme: "tx1" };

export function resolveColor(c: Color | undefined, deck: Deck, fallback = "000000"): string {
  if (!c) return fallback;
  // clrMap（幻灯片 clrMapOvr > 版式 clrMapOvr > 母版 clrMap，解析期算好）优先：
  // 反转映射（bg1=dk1、tx1=lt1）的深色模板不读它会被画成浅底深字、与原稿配色相反
  const base =
    c.rgb ??
    (c.scheme
      ? deck.theme.colors.get(deck.clrMap?.[c.scheme] ?? SCHEME_ALIAS[c.scheme] ?? c.scheme)?.rgb
      : undefined) ??
    fallback;
  return applyMods(base, c);
}

/** lumMod/lumOff/tint/shade 变体的近似变换：tint 往白混、shade/lumMod 缩放、lumOff 加白；精确公式留差分校准。 */
function applyMods(hex: string, c: Color): string {
  const { tint, shade, lumMod, lumOff } = c;
  if (tint === undefined && shade === undefined && lumMod === undefined && lumOff === undefined) return hex;
  return hexRgb(hex)
    .map((v0) => {
      let v = v0;
      if (tint !== undefined) v = v * tint + 255 * (1 - tint);
      if (shade !== undefined) v = v * shade;
      if (lumMod !== undefined) v = v * lumMod;
      if (lumOff !== undefined) v = v + lumOff * 255;
      return Math.round(Math.min(255, Math.max(0, v)));
    })
    .map((v) => v.toString(16).padStart(2, "0"))
    .join("");
}

function family(deck: Deck, font?: string): string {
  // +mj-lt / +mn-lt 是主题字体引用，要解成主题里的实际字族名，不能当字面字体用。
  const f = font === "+mj-lt" ? deck.theme.majorFont : font === "+mn-lt" ? deck.theme.minorFont : font;
  if (f !== undefined && f !== "") return f;
  const minor = deck.theme.minorFont;
  return minor !== "" ? minor : "sans-serif";
}

function fontString(fam: string, b: boolean, i: boolean, px: number): string {
  // CJK 兜底照 WPS：指定字体没有中文字形时落宋体（WPS 的默认 CJK 回退），再才到 sans-serif。
  return `${b ? "bold " : ""}${i ? "italic " : ""}${px}px ${JSON.stringify(fam)}, "SimSun", sans-serif`;
}

function hexRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  const full =
    h.length === 3
      ? h
          .split("")
          .map((c) => c + c)
          .join("")
      : h;
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** 带 alpha 的 CSS 色：<a:alpha val="12000"> 的半透明白不读就是白板。 */
export function cssColor(c: Color | undefined, deck: Deck, fallback = "000000"): string {
  const hex = resolveColor(c, deck, fallback);
  const a = c?.alpha;
  if (a == null || a >= 1) return "#" + hex;
  const [r, g, b] = hexRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}

function paintFill(ctx: CanvasRenderingContext2D, fill: Fill, deck: Deck, w: number, h: number): void {
  if (fill.kind === "solid" && fill.color) {
    ctx.fillStyle = cssColor(fill.color, deck);
    ctx.fill();
  } else if (fill.kind === "grad" && fill.stops?.length) {
    const rad = ((fill.ang ?? 0) * Math.PI) / 180;
    const cx = w / 2,
      cy = h / 2;
    const dx = Math.cos(rad) * Math.max(w, h) * 0.75;
    const dy = Math.sin(rad) * Math.max(w, h) * 0.75;
    const g = ctx.createLinearGradient(cx - dx, cy - dy, cx + dx, cy + dy);
    for (const s of fill.stops) g.addColorStop(Math.min(1, Math.max(0, s.pos)), cssColor(s.color, deck));
    ctx.fillStyle = g;
    ctx.fill();
  }
}

function paintLn(ctx: CanvasRenderingContext2D, ln: Ln, deck: Deck, k: number): void {
  if (ln.none || !ln.color) return;
  ctx.strokeStyle = cssColor(ln.color, deck);
  ctx.lineWidth = Math.max(1, (ln.w ?? 9525) * k);
  ctx.stroke();
}

function prstPath(
  ctx: CanvasRenderingContext2D,
  prst: string,
  w: number,
  h: number,
  adj: Record<string, number>,
): void {
  ctx.beginPath();
  switch (prst) {
    case "ellipse":
    case "oval":
      ctx.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      break;
    case "roundRect": {
      const r = (Math.min(adj.adj ?? 18, 50) / 100) * Math.min(w, h);
      ctx.moveTo(r, 0);
      ctx.arcTo(w, 0, w, h, r);
      ctx.arcTo(w, h, 0, h, r);
      ctx.arcTo(0, h, 0, 0, r);
      ctx.arcTo(0, 0, w, 0, r);
      ctx.closePath();
      break;
    }
    case "rightArrow": {
      const ah = (Math.min(adj.adj1 ?? 50, 100) / 100) * h * 0.5;
      // OOXML：箭头长度按 adj2 × min(宽, 高)，细长箭头不致走样
      const aw = (Math.min(adj.adj2 ?? 50, 100) / 100) * Math.min(w, h);
      ctx.moveTo(0, h / 2 - ah);
      ctx.lineTo(w - aw, h / 2 - ah);
      ctx.lineTo(w - aw, 0);
      ctx.lineTo(w, h / 2);
      ctx.lineTo(w - aw, h);
      ctx.lineTo(w - aw, h / 2 + ah);
      ctx.lineTo(0, h / 2 + ah);
      ctx.closePath();
      break;
    }
    case "line":
    case "straightConnector1": // OOXML 是从左上到右下的对角线；宽 0 的竖线也有长度
      ctx.moveTo(0, 0);
      ctx.lineTo(w, h);
      break;
    default:
      // rect 及未实现 prst 一律按矩形（差异进校准清单）
      if (!polyPath(ctx, prst, w, h, adj)) ctx.rect(0, 0, w, h);
  }
}

/** 多边形类几何：三角 / 菱形 / 五角星 / 六边形 / 箭头段（chevron）；不认识返回 false。 */
function polyPath(
  ctx: CanvasRenderingContext2D,
  prst: string,
  w: number,
  h: number,
  adj: Record<string, number>,
): boolean {
  switch (prst) {
    case "triangle":
      ctx.moveTo(w / 2, 0);
      ctx.lineTo(w, h);
      ctx.lineTo(0, h);
      ctx.closePath();
      break;
    case "diamond":
      ctx.moveTo(w / 2, 0);
      ctx.lineTo(w, h / 2);
      ctx.lineTo(w / 2, h);
      ctx.lineTo(0, h / 2);
      ctx.closePath();
      break;
    case "star5": {
      // 五角星：外圈顶点在上、内圈半径 = adj/50000（默认 19098 ≈ 0.382，正五角星比例）；撑满包围盒
      const inner = Math.min(Math.max(adj.adj ?? 19098, 0), 50000) / 50000;
      for (let i = 0; i < 10; i++) {
        const f = i % 2 === 0 ? 1 : inner;
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        const px = w / 2 + (w / 2) * f * Math.cos(a);
        const py = h / 2 + (h / 2) * f * Math.sin(a);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      break;
    }
    case "hexagon": {
      const a = Math.min(w, h) * ((adj.adj ?? 25000) / 100000);
      ctx.moveTo(0, h / 2);
      ctx.lineTo(a, 0);
      ctx.lineTo(w - a, 0);
      ctx.lineTo(w, h / 2);
      ctx.lineTo(w - a, h);
      ctx.lineTo(a, h);
      ctx.closePath();
      break;
    }
    case "chevron": {
      const a = Math.min(w, h) * ((adj.adj ?? 50000) / 100000);
      ctx.moveTo(0, 0);
      ctx.lineTo(w - a, 0);
      ctx.lineTo(w, h / 2);
      ctx.lineTo(w - a, h);
      ctx.lineTo(0, h);
      ctx.lineTo(a, h / 2);
      ctx.closePath();
      break;
    }
    default:
      return false;
  }
  return true;
}

/** 换行机会：空格处 + CJK 逐字（中文没空格，整句当一个词就永远不换行）。 */
const CJK_RE = /[\u1100-\u11FF\u3000-\u303F\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/;
function tokens(t: string): string[] {
  const out: string[] = [];
  for (const part of t.split(/(\s+)/)) {
    if (!part) continue;
    if (/^\s+$/.test(part)) {
      out.push(part);
      continue;
    }
    let buf = "";
    for (const ch of part) {
      if (CJK_RE.test(ch)) {
        if (buf) {
          out.push(buf);
          buf = "";
        }
        out.push(ch);
      } else buf += ch;
    }
    if (buf) out.push(buf);
  }
  return out;
}

interface Tok {
  wd: string;
  w: number;
  font: string;
  color: string;
}

function alignOffset(align: string | undefined, lw: number, maxW: number): number {
  // wrap=none 的 maxW 是 Infinity：对齐偏移会算成 Infinity，fillText 画不出来
  if (!Number.isFinite(maxW)) return 0;
  if (align === "ctr") return Math.max(0, (maxW - lw) / 2);
  if (align === "r") return Math.max(0, maxW - lw);
  return 0;
}

/** 排词分行（不画）：drawRuns 画与 anchor=ctr 量文本块高共用。 */
function splitLines(ctx: CanvasRenderingContext2D, deck: Deck, para: Para, maxW: number, ptPx: number): Tok[][] {
  const szPt = para.runs[0]?.sz ?? 18;
  const lines: Tok[][] = [[]];
  let lineW = 0;
  for (const r of para.runs) {
    const rpx = (r.sz ?? szPt) * ptPx;
    const font = fontString(family(deck, r.font), !!r.b, !!r.i, rpx);
    const color = cssColor(r.color ?? TX1, deck);
    for (const wd of tokens(r.t)) {
      if (!wd) continue;
      if (wd === "\n") {
        lines.push([]);
        lineW = 0;
        continue;
      }
      ctx.font = font;
      const w = ctx.measureText(wd).width;
      if (lineW + w > maxW && lineW > 0) {
        lines.push([]);
        lineW = 0;
      }
      lines[lines.length - 1].push({ wd, w, font, color });
      lineW += w;
    }
  }
  return lines;
}

/** 段字号：行高与文本块总高都按段内最大字号，两处必须同口径，否则垂直锚定偏下/溢出。 */
function paraSzPt(para: Para): number {
  let szMax = 0;
  for (const r of para.runs) szMax = Math.max(szMax, r.sz ?? 0);
  return szMax || 18;
}

/** 项目符号宽：placeSpText 量行数与 drawPara 实际绘制必须同口径，
 *  否则接近行宽的列表项绘制时多折行而量算没算，文字块偏下、底锚溢出。 */
function bulletWidth(ctx: CanvasRenderingContext2D, deck: Deck, para: Para, ptPx: number): number {
  if (!para.bullet) return 0;
  const szPt = para.runs[0]?.sz ?? 18;
  ctx.font = fontString(family(deck), false, false, szPt * ptPx);
  return ctx.measureText(para.bullet + " ").width;
}

/** 段内逐 run 排词换行（px 坐标已就位）；先分行再逐行对齐，返回下一段顶部 y。 */
function drawRuns(
  ctx: CanvasRenderingContext2D,
  deck: Deck,
  para: Para,
  x: number,
  y: number,
  maxW: number,
  ptPx: number,
  bulletW: number,
): number {
  const szPt = paraSzPt(para);
  const lineH = szPt * ptPx * 1.2;
  const ascent = szPt * ptPx * 0.8;
  const lines = splitLines(ctx, deck, para, maxW, ptPx);
  for (const line of lines) {
    const lw = line.reduce((a, t) => a + t.w, 0);
    let cx = x + bulletW;
    cx += alignOffset(para.align, lw, maxW);
    for (const t of line) {
      ctx.font = t.font;
      ctx.fillStyle = t.color;
      ctx.fillText(t.wd, cx, y + ascent);
      cx += t.w;
    }
    y += lineH;
  }
  return y;
}

/** 画一段，返回下一段的 y（px）。bullet 照 WPS 实拍：符号紧贴文字、悬挂缩进。 */
function drawPara(
  ctx: CanvasRenderingContext2D,
  deck: Deck,
  para: Para,
  x: number,
  y: number,
  width: number,
  ptPx: number,
): number {
  const szPt = para.runs[0]?.sz ?? 18;
  const px = szPt * ptPx;
  const ascent = px * 0.8;
  // 空段落（正文里常用作空行：没 run 或只有空 run）不画项目符号：PowerPoint/WPS 空段也不显符号
  const hasText = para.runs.some((r) => r.t !== "");
  const bulletW = para.bullet && hasText ? bulletWidth(ctx, deck, para, ptPx) : 0;
  if (para.bullet && hasText) {
    ctx.font = fontString(family(deck), false, false, px);
    ctx.fillStyle = para.bullet ? cssColor(para.runs[0]?.color ?? TX1, deck) : "#000000";
    ctx.fillText(para.bullet + " ", x, y + ascent);
  }
  // 段对齐 ctr/r 多行逐行对齐（近似 WPS）；整段重排留差分校准
  return drawRuns(ctx, deck, para, x, y, Math.max(10, width - bulletW), ptPx, bulletW);
}

function applyXfrm(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  rot?: number,
  flipH?: boolean,
  flipV?: boolean,
  k = 1,
): void {
  ctx.translate(x * k, y * k);
  if (rot) {
    ctx.translate((w * k) / 2, (h * k) / 2);
    ctx.rotate((rot * Math.PI) / 180);
    ctx.translate(-(w * k) / 2, -(h * k) / 2);
  }
  if (flipH) {
    ctx.translate(w * k, 0);
    ctx.scale(-1, 1);
  }
  if (flipV) {
    ctx.translate(0, h * k);
    ctx.scale(1, -1);
  }
}

function textInsets(
  shape: Extract<Shape, { kind: "sp" }>,
  k: number,
  W: number,
): { lIns: number; tIns: number; maxW: number } {
  const body = shape.body;
  return {
    lIns: (body?.lIns ?? 91440) * k,
    tIns: (body?.tIns ?? 45720) * k,
    maxW: body?.wrap === "none" ? Number.POSITIVE_INFINITY : W - ((body?.lIns ?? 91440) + (body?.rIns ?? 91440)) * k,
  };
}

function placeSpText(
  ctx: CanvasRenderingContext2D,
  deck: Deck,
  shape: Extract<Shape, { kind: "sp" }>,
  k: number,
  ptPx: number,
  W: number,
  H: number,
): void {
  if (!shape.paras.some((p) => p.runs.length)) return;
  const { lIns, tIns, maxW } = textInsets(shape, k, W);
  let ty = tIns;
  const anchor = shape.body?.anchor;
  if (anchor === "ctr" || anchor === "b") {
    // 垂直锚定按文本块总高算：单段换行/软换行时按一行算会整体偏下
    let total = 0;
    for (const p of shape.paras) {
      // 与绘制同口径：带项目符号的段按 maxW - bulletW 换行（drawPara 给 drawRuns 的就是这个宽）
      const effW = p.bullet ? Math.max(10, maxW - bulletWidth(ctx, deck, p, ptPx)) : maxW;
      const n = splitLines(ctx, deck, p, effW, ptPx).length;
      total += n * paraSzPt(p) * ptPx * 1.2;
    }
    const bIns = (shape.body?.bIns ?? 45720) * k;
    ty = anchor === "ctr" ? Math.max(tIns, (H - total) / 2) : Math.max(tIns, H - total - bIns);
  }
  for (const p of shape.paras) ty = drawPara(ctx, deck, p, lIns, ty, maxW, ptPx);
}

/** 表格：格填充 + 格文本 + 细网格线；表样式部件（tableStyles）不读，差异记清单。 */
function drawTbl(
  ctx: CanvasRenderingContext2D,
  deck: Deck,
  shape: Extract<Shape, { kind: "tbl" }>,
  k: number,
  ptPx: number,
): void {
  const { x, y } = shape.xfrm;
  const colW = shape.cols.map((c) => c * k);
  ctx.save();
  ctx.strokeStyle = "rgba(128,128,128,0.55)";
  ctx.lineWidth = 1;
  let cy = y * k;
  for (const row of shape.rows) {
    const rh = Math.max(1, (row.h || 300000) * k);
    let cx = x * k;
    let ci = 0;
    for (const cell of row.cells) {
      const cw = colW.slice(ci, ci + cell.span).reduce((a, b) => a + b, 0) || colW[ci] || 0;
      ci += cell.span;
      if (cell.fill.kind !== "none") {
        // paintFill 的渐变坐标按原点算：先平移到格子左上再建路径，远离原点的格子不错位
        ctx.save();
        ctx.translate(cx, cy);
        ctx.beginPath();
        ctx.rect(0, 0, cw, rh);
        paintFill(ctx, cell.fill, deck, cw, rh);
        ctx.restore();
      }
      ctx.beginPath();
      ctx.rect(cx, cy, cw, rh);
      ctx.stroke();
      const lIns = 91440 * k;
      let ty = cy + 45720 * k;
      for (const p of cell.paras) ty = drawPara(ctx, deck, p, cx + lIns, ty, cw - lIns * 2, ptPx);
      cx += cw;
    }
    cy += rh;
  }
  ctx.restore();
}

function drawSp(
  ctx: CanvasRenderingContext2D,
  deck: Deck,
  shape: Extract<Shape, { kind: "sp" }>,
  k: number,
  ptPx: number,
): void {
  const { x, y, w, h, rot, flipH, flipV } = shape.xfrm;
  const W = w * k,
    H = h * k;
  ctx.save();
  applyXfrm(ctx, x, y, w, h, rot, flipH, flipV, k);
  prstPath(ctx, shape.prst, W, H, shape.adj);
  paintFill(ctx, shape.fill, deck, W, H);
  paintLn(ctx, shape.ln, deck, k);
  ctx.restore();
  // 文字不跟 flip 镜像/倒置（PPT/WPS 行为）：文字层只平移 + 旋转
  ctx.save();
  applyXfrm(ctx, x, y, w, h, rot, false, false, k);
  placeSpText(ctx, deck, shape, k, ptPx, W, H);
  ctx.restore();
}

function drawPic(
  ctx: CanvasRenderingContext2D,
  shape: Extract<Shape, { kind: "pic" }>,
  k: number,
  cache: RenderCache,
): void {
  const { x, y, w, h, rot, flipH, flipV } = shape.xfrm;
  ctx.save();
  applyXfrm(ctx, x, y, w, h, rot, flipH, flipV, k);
  const img = shape.blob ? cache.images.get(shape.blob) : undefined;
  if (img) {
    const s = shape.src;
    const sx = img.width * (s?.l ?? 0);
    const sy = img.height * (s?.t ?? 0);
    const sw = img.width * (1 - (s?.l ?? 0) - (s?.r ?? 0));
    const sh = img.height * (1 - (s?.t ?? 0) - (s?.b ?? 0));
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w * k, h * k);
  }
  ctx.restore();
}

/** 组缩放：把子形状几何换算到幻灯片坐标（递归到嵌套），画布不缩放；字号/描边宽保持原比例。 */
/** 每轴仿射：幻灯片坐标 = s·v + t（s 负号表示该轴镜像）。 */
interface Aff {
  sx: number;
  sy: number;
  tx: number;
  ty: number;
}

function flattenChild(c: Shape, a: Aff): Shape {
  const x = c.xfrm;
  const mirX = a.sx < 0;
  const mirY = a.sy < 0;
  // 镜像后 nx(v.x) 可能是右边：x/y 取两条映射边的 min
  const x1 = a.sx * x.x + a.tx;
  const x2 = a.sx * (x.x + x.w) + a.tx;
  const y1 = a.sy * x.y + a.ty;
  const y2 = a.sy * (x.y + x.h) + a.ty;
  const xf = {
    ...x,
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    w: Math.abs(a.sx) * x.w,
    h: Math.abs(a.sy) * x.h,
    // 组的镜像要 XOR 进子形状自己的 flip：否则翻转组里的箭头/三角/图片朝向不变。
    // 文字不受影响：drawSp 的文字层本来就不跟 flip 镜像（PPT/WPS 行为）
    flipH: mirX ? !x.flipH : x.flipH,
    flipV: mirY ? !x.flipV : x.flipV,
    // 单轴镜像还要把旋转角取反：M·R(θ) = R(-θ)·M，否则翻转组里带旋转的子形状角度错。
    // 双轴镜像（-I）与旋转可交换，不动；rot 可能未写
    rot: x.rot === undefined || mirX === mirY ? x.rot : -x.rot,
    chX: undefined,
    chY: undefined,
    chW: undefined,
    chH: undefined,
  };
  if (c.kind !== "grp") return { ...c, xfrm: xf };
  // 嵌套组：把它的内映射（和自身 flip）复合进传给子形状的仿射；内组只剩 rot
  const g = c.xfrm;
  const gSx = g.chW ? g.w / g.chW : 1;
  const gSy = g.chH ? g.h / g.chH : 1;
  const agx = g.x + g.w / 2;
  const agy = g.y + g.h / 2;
  const gx = g.x;
  const gy = g.y;
  const gcx = g.chX ?? 0;
  const gcy = g.chY ?? 0;
  const sx = g.flipH ? -a.sx * gSx : a.sx * gSx;
  const tx = a.sx * (g.flipH ? 2 * agx - gx + gcx * gSx : gx - gcx * gSx) + a.tx;
  const sy = g.flipV ? -a.sy * gSy : a.sy * gSy;
  const ty = a.sy * (g.flipV ? 2 * agy - gy + gcy * gSy : gy - gcy * gSy) + a.ty;
  return {
    ...c,
    xfrm: xf,
    flat: true,
    children: c.children.map((gc) => flattenChild(gc, { sx, sy, tx, ty })),
  };
}

/** 组：子形状按组的仿射（缩放/翻转）换算后逐个画。 */
function drawGroup(
  ctx: CanvasRenderingContext2D,
  deck: Deck,
  shape: Extract<Shape, { kind: "grp" }>,
  k: number,
  ptPx: number,
  cache: RenderCache,
): void {
  const { x, y, w, h, rot, flipH, flipV, chX, chY, chW, chH } = shape.xfrm;
  ctx.save();
  if (rot) {
    ctx.translate((x + w / 2) * k, (y + h / 2) * k);
    ctx.rotate((rot * Math.PI) / 180);
    ctx.translate(-(x + w / 2) * k, -(y + h / 2) * k);
  }
  // 组缩放与翻转都换算成子形状几何仿射，画布不缩不镜像：文字层永不被镜像，
  // 字号/描边宽保持原比例（PPT/WPS 缩放组不改字号，翻组不镜像文字）
  const sx = chW ? w / chW : 1;
  const sy = chH ? h / chH : 1;
  const a: Aff = { sx, sy, tx: x - (chX ?? 0) * sx, ty: y - (chY ?? 0) * sy };
  if (flipH && !shape.flat) {
    a.tx = 2 * (x + w / 2) - a.tx;
    a.sx = -a.sx;
  }
  if (flipV && !shape.flat) {
    a.ty = 2 * (y + h / 2) - a.ty;
    a.sy = -a.sy;
  }
  // flat 的子组已被 flattenChild 换算到幻灯片坐标，再映射会多算一次偏移
  for (const c of shape.children) drawShape(ctx, deck, shape.flat ? c : flattenChild(c, a), k, ptPx, cache);
  ctx.restore();
}

export function drawShape(
  ctx: CanvasRenderingContext2D,
  deck: Deck,
  shape: Shape,
  k: number,
  ptPx: number,
  cache: RenderCache,
): void {
  if (shape.kind === "grp") {
    drawGroup(ctx, deck, shape, k, ptPx, cache);
    return;
  }
  if (shape.kind === "tbl") {
    drawTbl(ctx, deck, shape, k, ptPx);
    return;
  }
  if (shape.kind === "chart") {
    const { x, y, w, h } = shape.xfrm;
    const box = { x: x * k, y: y * k, w: w * k, h: h * k };
    drawChart(ctx, shape.chart, box, { color: (c) => cssColor(c, deck), font: family(deck) }, ptPx);
    return;
  }
  if (shape.kind === "sp") drawSp(ctx, deck, shape, k, ptPx);
  else drawPic(ctx, shape, k, cache);
}

/** 预解码全部图片（进放映前 await 一次）。 */
export async function primeImages(cache: RenderCache, deck: Deck): Promise<void> {
  const seen = new Set<Uint8Array>();
  const collect = async (shapes: Shape[]) => {
    for (const s of shapes) {
      if (s.kind === "grp") await collect(s.children);
      else if (s.kind === "pic" && s.blob && !seen.has(s.blob)) {
        seen.add(s.blob);
        try {
          cache.images.set(s.blob, await createImageBitmap(new Blob([s.blob as BlobPart])));
        } catch {
          /* 坏图留空 */
        }
      }
    }
  };
  for (const sl of deck.slides) {
    // 图片背景也预解码：drawSlide 同步画，不能等 createImageBitmap
    if (sl.bg?.kind === "image" && sl.bg.blob && !seen.has(sl.bg.blob)) {
      seen.add(sl.bg.blob);
      try {
        cache.images.set(sl.bg.blob, await createImageBitmap(new Blob([sl.bg.blob as BlobPart])));
      } catch {
        /* 坏图留空 */
      }
    }
    await collect(sl.shapes);
  }
}

/** 画一页：index 为页号；W×H 画布像素。 */
export function drawSlide(
  ctx: CanvasRenderingContext2D,
  deck: Deck,
  index: number,
  W: number,
  H: number,
  cache: RenderCache,
): void {
  const slide = deck.slides[index];
  // clrMap 按页在解析期算好：渲染调用链只带 deck，同步逐页绘制前写入当前页的映射给 resolveColor 读
  deck.clrMap = slide?.clrMap;
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, W, H);
  const k = Math.min(W / deck.cx, H / deck.cy);
  const ox = (W - deck.cx * k) / 2;
  const oy = (H - deck.cy * k) / 2;
  ctx.save();
  ctx.translate(ox, oy);
  const SW = deck.cx * k,
    SH = deck.cy * k;
  // 按页面矩形裁剪：页外暂存的形状/图不画进黑边区被观众看到
  ctx.beginPath();
  ctx.rect(0, 0, SW, SH);
  ctx.clip();
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, SW, SH);
  if (slide?.bg && slide.bg.kind !== "none") {
    ctx.beginPath();
    ctx.rect(0, 0, SW, SH);
    if (slide.bg.kind === "image") {
      const img = slide.bg.blob ? cache.images.get(slide.bg.blob) : undefined;
      if (img) ctx.drawImage(img, 0, 0, SW, SH);
    } else {
      paintFill(ctx, slide.bg, deck, SW, SH);
    }
  }
  const ptPx = EMU_PER_PT * k;
  for (const s of slide?.shapes ?? []) drawShape(ctx, deck, s, k, ptPx, cache);
  ctx.restore();
}
