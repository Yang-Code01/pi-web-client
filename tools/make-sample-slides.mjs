/**
 * 生成演示文稿工作台（D658）的验收样张：一份 10 页中文 16:9 .pptx。
 *
 * 内容：封面 / 目录 / 三栏卡片（入场动画）/ 富文本与自动编号 / 表格 / 原生柱状图 /
 * 原生饼图 / 自选图形流程 / 自动编号落地清单 / 结尾；含 3 个节（开篇 / 核心能力 / 结尾）、
 * 多种切换（fade / push / wipe）、备注。
 *
 * Run: node --experimental-strip-types tools/make-sample-slides.mjs [--out <file>]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { strToU8, zipSync } from "../bridge/node_modules/fflate/esm/index.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const args = process.argv.slice(2);
const outIdx = args.indexOf("--out");
const OUT =
  outIdx >= 0 && args[outIdx + 1]
    ? path.resolve(args[outIdx + 1])
    : path.join(REPO, "docs", "examples", "wps-slides-showcase.pptx");

const A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const P = "http://schemas.openxmlformats.org/presentationml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const C = "http://schemas.openxmlformats.org/drawingml/2006/chart";
const P14 = "http://schemas.microsoft.com/office/powerpoint/2010/main";

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function solid(color) {
  return `<a:solidFill><a:srgbClr val="${color.replace("#", "")}"/></a:solidFill>`;
}

function lineXml(color, w = 12700) {
  return color ? `<a:ln w="${w}">${solid(color)}</a:ln>` : "";
}

function themeXml() {
  const accent = ["2F6FEB", "E86E25", "10B981", "F59E0B", "8B5CF6", "EF4444"];
  const schemes = accent.map((c, i) => `<a:accent${i + 1}><a:srgbClr val="${c}"/></a:accent${i + 1}>`).join("");
  return `<a:theme xmlns:a="${A}" name="WPS 样张主题"><a:themeElements><a:clrScheme name="演示样张"><a:dk1><a:sysClr val="windowText" lastClr="1D2433"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="334155"/></a:dk2><a:lt2><a:srgbClr val="F1F5F9"/></a:lt2>${schemes}<a:hlink><a:srgbClr val="2563EB"/></a:hlink><a:folHlink><a:srgbClr val="7C3AED"/></a:folHlink></a:clrScheme><a:fontScheme name="演示样张"><a:majorFont><a:latin typeface="Microsoft YaHei"/><a:ea typeface="Microsoft YaHei"/></a:majorFont><a:minorFont><a:latin typeface="Microsoft YaHei"/><a:ea typeface="Microsoft YaHei"/></a:minorFont></a:fontScheme><a:fmtScheme name="演示样张"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:gradFill><a:gsLst><a:gs pos="0"><a:schemeClr val="phClr"><a:lumOff val="20000"/></a:schemeClr></a:gs><a:gs pos="100000"><a:schemeClr val="phClr"><a:lumMod val="80000"/></a:schemeClr></a:gs></a:gsLst><a:lin ang="5400000" scaled="1"/></a:gradFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="28575"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
}

function bgXml(color) {
  return `<p:bg><p:bgPr>${solid(color)}<a:effectLst/></p:bgPr></p:bg>`;
}

function runXml(r) {
  const attrs = [
    `lang="zh-CN"`,
    `sz="${Math.round((r.size ?? 18) * 100)}"`,
    r.bold ? `b="1"` : "",
    r.italic ? `i="1"` : "",
    r.underline ? `u="sng"` : "",
    r.strike ? `strike="sngStrike"` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const fill = r.color ? `<a:solidFill><a:srgbClr val="${r.color.replace("#", "")}"/></a:solidFill>` : "";
  return `<a:r><a:rPr ${attrs}>${fill}${r.font ? `<a:latin typeface="${esc(r.font)}"/><a:ea typeface="${esc(r.font)}"/>` : ""}</a:rPr><a:t>${esc(r.t)}</a:t></a:r>`;
}

function paraXml(p) {
  if (typeof p === "string") p = { runs: [{ t: p }] };
  const pPrAttrs = [`algn="${p.align ?? "l"}"`, p.level ? `lvl="${p.level}"` : ""].filter(Boolean).join(" ");
  let bullets = "";
  if (p.num) bullets = `<a:buAutoNum type="${p.num}"/>`;
  else if (p.bullet === false) bullets = `<a:buNone/>`;
  else if (p.bullet) bullets = `<a:buChar char="${esc(p.bullet)}"/>`;
  const marL = p.marL ?? (p.level ? 285750 * p.level + 228600 : undefined);
  const pPr = `<a:pPr ${pPrAttrs}${marL !== undefined ? ` marL="${marL}" indent="-228600"` : ""}>${bullets}<a:buClr>${solid(p.bulletColor ?? "2F6FEB")}</a:buClr>${p.spaceAfter ? `<a:spcAft><a:spcPts val="${p.spaceAfter * 100}"/></a:spcAft>` : ""}</a:pPr>`;
  const runs = p.runs ?? [{ t: "" }];
  const body = runs
    .map((r) => {
      if (r.link) {
        const attrs = `lang="zh-CN" sz="${Math.round((r.size ?? 18) * 100)}"${r.bold ? ` b="1"` : ""}${r.underline ? ` u="sng"` : ""}`;
        return `<a:r><a:rPr ${attrs}><a:solidFill><a:srgbClr val="${(r.color ?? "#2563EB").replace("#", "")}"/></a:solidFill></a:rPr><a:t>${esc(r.t)}</a:t></a:r><a:r><a:rPr lang="zh-CN" sz="${Math.round((r.size ?? 18) * 100)}" u="sng"><a:hyperlink xmlns:r="${R}" r:id="rIdLink"/></a:rPr><a:t> </a:t></a:r>`;
      }
      return runXml(r);
    })
    .join("");
  const end = `<a:endParaRPr lang="zh-CN" sz="${Math.round((p.runs?.[0]?.size ?? p.size ?? 18) * 100)}"/>`;
  return `<a:p>${pPr}${body}${end}</a:p>`;
}

function textBody(paras, opts = {}) {
  const anchor = opts.anchor ?? "t";
  const ins = opts.ins ?? { l: 91440, t: 45720, r: 91440, b: 45720 };
  return `<p:txBody><a:bodyPr lIns="${ins.l}" tIns="${ins.t}" rIns="${ins.r}" bIns="${ins.b}" anchor="${anchor}" wrap="square"/><a:lstStyle/>${paras.map(paraXml).join("")}</p:txBody>`;
}

let nextId = 2;
function sp(o) {
  const id = o.id ?? nextId++;
  const x = o.x ?? 0;
  const y = o.y ?? 0;
  const w = o.w ?? 1000000;
  const h = o.h ?? 500000;
  const ph = o.ph ? `<p:ph type="${o.ph}"${o.phIdx !== undefined ? ` idx="${o.phIdx}"` : ""}/>` : "";
  const geom = o.geom ?? "rect";
  const adj = o.adj !== undefined ? `<a:avLst><a:gd name="adj" fmla="val ${o.adj}"/></a:avLst>` : "<a:avLst/>";
  const fill = o.fill ? solid(o.fill) : o.noFill ? "<a:noFill/>" : "";
  const line = o.lineColor ? lineXml(o.lineColor, o.lineWidth ?? 12700) : o.noLine ? "<a:ln><a:noFill/></a:ln>" : "";
  const tx = o.paras ? textBody(o.paras, o.txOpts) : "<p:txBody><a:bodyPr/><a:lstStyle/><a:p/></p:txBody>";
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${esc(o.name ?? `Shape ${id}`)}"/><p:cNvSpPr${o.txBox ? ` txBox="1"` : ""}/><p:nvPr>${ph}</p:nvPr></p:nvSpPr><p:spPr><a:xfrm${o.rot ? ` rot="${Math.round(o.rot * 60000)}"` : ""}><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="${geom}">${adj}</a:prstGeom>${fill}${line}</p:spPr>${tx}</p:sp>`;
}

function tableXml(id, x, y, w, h, cols, rows) {
  const colW = cols.map(() => Math.round(w / cols.length));
  const rowH = Math.round(h / rows.length);
  const trXml = rows
    .map((row, ri) => {
      const cells = row
        .map((cell, ci) => {
          const header = ri === 0;
          const fill = header ? "2F6FEB" : ci === 0 ? "EAF1FD" : ri % 2 === 0 ? "F7FAFE" : "FFFFFF";
          const runs = (Array.isArray(cell) ? cell : [{ t: cell }]).map((c) => ({
            t: c.t ?? c,
            bold: header || ci === 0 || c.bold,
            color: header ? "FFFFFF" : (c.color ?? "1D2433"),
            size: c.size ?? 14,
          }));
          return `<a:tc><a:txBody><a:bodyPr lIns="91440" tIns="45720" rIns="91440" bIns="45720" anchor="ctr"/><a:lstStyle/><a:p><a:pPr algn="${header ? "ctr" : ci === 0 ? "l" : "r"}"/><a:r><a:rPr lang="zh-CN" sz="${Math.round((runs[0]?.size ?? 14) * 100)}"${runs[0]?.bold ? ` b="1"` : ""}><a:solidFill><a:srgbClr val="${(runs[0]?.color ?? "1D2433").replace("#", "")}"/></a:solidFill></a:rPr><a:t>${esc(runs[0]?.t ?? "")}</a:t></a:r></a:p></a:txBody><a:tcPr anchor="ctr">${solid(fill)}<a:lnL w="9525">${solid("D6E0F5")}</a:lnL><a:lnR w="9525">${solid("D6E0F5")}</a:lnR><a:lnT w="9525">${solid("D6E0F5")}</a:lnT><a:lnB w="9525">${solid("D6E0F5")}</a:lnB></a:tcPr></a:tc>`;
        })
        .join("");
      return `<a:tr h="${rowH}">${cells}</a:tr>`;
    })
    .join("");
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="表格 ${id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"/><a:tblGrid>${colW.map((cw) => `<a:gridCol w="${cw}"/>`).join("")}</a:tblGrid>${trXml}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

function chartFrameXml(id, x, y, w, h, rId) {
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="图表 ${id}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="${C}" xmlns:r="${R}" r:id="${rId}"/></a:graphicData></a:graphic></p:graphicFrame>`;
}

function barChartXml() {
  const cats = ["Q1", "Q2", "Q3", "Q4"];
  const ser = (name, vals, color) =>
    `<c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:strRef><c:strCache><c:pt idx="0"><c:v>${name}</c:v></c:pt></c:strCache></c:strRef></c:tx><c:spPr>${solid(color)}</c:spPr><c:cat><c:strRef><c:strCache>${cats.map((c, i) => `<c:pt idx="${i}"><c:v>${c}</c:v></c:pt>`).join("")}</c:strCache></c:strRef></c:cat><c:val><c:numRef><c:numCache>${vals.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join("")}</c:numCache></c:numRef></c:val></c:ser>`;
  return `<c:chartSpace xmlns:c="${C}" xmlns:a="${A}" xmlns:r="${R}"><c:chart><c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" sz="1400" b="1"/><a:t>季度营收与成本（万元）</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:layout/><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>${ser("营收", [42, 58, 63, 81], "2F6FEB")}${ser("成本", [28, 33, 36, 44], "E86E25")}</c:barChart></c:plotArea></c:chart></c:chartSpace>`;
}

function pieChartXml() {
  const cats = ["桌面端", "移动端", "Web 端", "其他"];
  const vals = [42, 33, 19, 6];
  return `<c:chartSpace xmlns:c="${C}" xmlns:a="${A}" xmlns:r="${R}"><c:chart><c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" sz="1400" b="1"/><a:t>市场份额分布（%）</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:layout/><c:pieChart><c:varyColors val="1"/><c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:strRef><c:strCache><c:pt idx="0"><c:v>占比</c:v></c:pt></c:strCache></c:strRef></c:tx><c:cat><c:strRef><c:strCache>${cats.map((c, i) => `<c:pt idx="${i}"><c:v>${c}</c:v></c:pt>`).join("")}</c:strCache></c:strRef></c:cat><c:val><c:numRef><c:numCache>${vals.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join("")}</c:numCache></c:numRef></c:val></c:ser></c:pieChart></c:plotArea></c:chart></c:chartSpace>`;
}

function transitionXml(kind, spd = "med") {
  if (!kind) return "";
  const inner = kind === "push" ? `<p:push dir="l"/>` : kind === "wipe" ? `<p:wipe dir="l"/>` : `<p:fade/>`;
  return `<p:transition spd="${spd}">${inner}</p:transition>`;
}

function animClicksXml(ids) {
  const groups = ids
    .map(
      (spid, i) =>
        `<p:par><p:cTn id="${i + 3}" presetID="10" presetClass="entr" presetSubtype="0" fill="hold" nodeType="clickEffect"><p:stCondLst/><p:childTnLst><p:set><p:cBhvr><p:cTn id="${100 + i}" dur="1" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn><p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl><p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set></p:childTnLst></p:cTn></p:par>`,
    )
    .join("");
  return `<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>${groups}</p:childTnLst></p:cTn><p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst><p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst></p:seq></p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>`;
}

function slideXml(o) {
  const bg = o.bg ? bgXml(o.bg) : `<p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>`;
  const rels = [];
  if (o.chart) rels.push(`<Relationship Id="rId2" Type="${R}/chart" Target="../charts/chart${o.chart}.xml"/>`);
  if (o.link)
    rels.push(`<Relationship Id="rIdLink" Type="${R}/hyperlink" Target="https://example.com/" TargetMode="External"/>`);
  return {
    xml: `<p:sld xmlns:a="${A}" xmlns:r="${R}" xmlns:p="${P}"><p:cSld>${bg}<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${o.shapes.join("")}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>${transitionXml(o.transition, o.spd)}${o.anim ? animClicksXml(o.anim) : ""}</p:sld>`,
    rels: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join("")}</Relationships>`,
  };
}

const W = 12192000;
const H = 6858000;

// ---------------------------------------------------------------- 各页内容

const titleBar = (text, accent = "2F6FEB") => [
  sp({
    x: 640000,
    y: 430000,
    w: 9000000,
    h: 700000,
    txBox: true,
    noFill: true,
    noLine: true,
    paras: [{ runs: [{ t: text, size: 30, bold: true, color: "#1D2433" }] }],
  }),
  sp({ x: 640000, y: 1120000, w: 620000, h: 72000, geom: "roundRect", adj: 50000, fill: accent, noLine: true }),
];

const slides = [];

// 1 封面（深蓝底）
slides.push({
  layout: 1,
  bg: "0F2747",
  transition: "fade",
  shapes: [
    sp({ x: 0, y: 0, w: 420000, h: H, fill: "E86E25", noLine: true }),
    sp({ x: 8200000, y: -1000000, w: 5600000, h: 5600000, geom: "ellipse", fill: "17386A", noLine: true }),
    sp({
      x: 1300000,
      y: 2150000,
      w: 9200000,
      h: 500000,
      txBox: true,
      noFill: true,
      noLine: true,
      paras: [{ runs: [{ t: "D658 · 演示文稿工作台样张", size: 16, bold: true, color: "#FFB37E" }] }],
    }),
    sp({
      x: 1300000,
      y: 2700000,
      w: 9500000,
      h: 1200000,
      txBox: true,
      noFill: true,
      noLine: true,
      paras: [{ runs: [{ t: "WPS 演示能力 1:1 复刻", size: 50, bold: true, color: "#FFFFFF" }] }],
    }),
    sp({
      x: 1300000,
      y: 4050000,
      w: 9000000,
      h: 1000000,
      txBox: true,
      noFill: true,
      noLine: true,
      paras: [
        { runs: [{ t: "REA 逆向 + OOXML 自绘 + 页级写回", size: 22, color: "#D6E4FA" }] },
        { runs: [{ t: "第一期：高保真预览 · 全屏放映 · 页管理", size: 18, color: "#9DB7DD" }] },
      ],
    }),
    sp({
      x: 1300000,
      y: 5850000,
      w: 8000000,
      h: 400000,
      txBox: true,
      noFill: true,
      noLine: true,
      paras: [{ runs: [{ t: "pi-web-client · 2026 · 现场验收演示", size: 14, color: "#7F9CC7" }] }],
    }),
  ],
});

// 2 目录
slides.push({
  layout: 2,
  transition: "fade",
  shapes: [
    ...titleBar("目录"),
    sp({
      x: 640000,
      y: 1500000,
      w: 6400000,
      h: 4300000,
      txBox: true,
      noFill: true,
      noLine: true,
      txOpts: { ins: { l: 45720, t: 45720, r: 45720, b: 45720 } },
      paras: [
        { num: "arabicPeriod", runs: [{ t: "逆向与边界：本机 WPS 12.1.30324 的能力清单", size: 22 }], spaceAfter: 16 },
        { num: "arabicPeriod", runs: [{ t: "高保真自绘画布：形状 / 文本 / 表格 / 图表", size: 22 }], spaceAfter: 16 },
        { num: "arabicPeriod", runs: [{ t: "全屏放映：切换 / 动画 / 墨迹 / 右键菜单", size: 22 }], spaceAfter: 16 },
        {
          num: "arabicPeriod",
          runs: [{ t: "页与节管理写回：撤销重做 / .bak / 重用幻灯片", size: 22 }],
          spaceAfter: 16,
        },
      ],
    }),
    sp({
      x: 7600000,
      y: 1650000,
      w: 3900000,
      h: 3700000,
      geom: "roundRect",
      adj: 8000,
      fill: "F2F6FE",
      lineColor: "D6E0F5",
      paras: [
        { runs: [{ t: "本期交付", size: 20, bold: true, color: "#2F6FEB" }], spaceAfter: 10 },
        { bullet: "•", bulletColor: "E86E25", runs: [{ t: "自绘页 / 纸面对照双视图", size: 14 }], spaceAfter: 6 },
        { bullet: "•", bulletColor: "E86E25", runs: [{ t: "老 .ppt 二进制只读解析", size: 14 }], spaceAfter: 6 },
        { bullet: "•", bulletColor: "E86E25", runs: [{ t: "全屏放映与演讲者备注", size: 14 }], spaceAfter: 6 },
        { bullet: "•", bulletColor: "E86E25", runs: [{ t: "跨文件重用幻灯片", size: 14 }], spaceAfter: 6 },
      ],
      txOpts: { ins: { l: 228600, t: 182880, r: 228600, b: 182880 } },
    }),
  ],
});

// 3 三栏卡片（含入场动画）
const card = (x, accent, soft, title, lines) =>
  sp({
    x,
    y: 1800000,
    w: 3400000,
    h: 3900000,
    geom: "roundRect",
    adj: 8000,
    fill: soft,
    lineColor: accent,
    paras: [
      { runs: [{ t: title, size: 22, bold: true, color: accent }], align: "ctr", spaceAfter: 14 },
      ...lines.map((t) => ({
        bullet: "•",
        bulletColor: accent,
        runs: [{ t, size: 14, color: "#1D2433" }],
        spaceAfter: 8,
      })),
    ],
    txOpts: { anchor: "t", ins: { l: 228600, t: 228600, r: 182880, b: 182880 } },
  });
const p3CardIds = [100, 101, 102];
slides.push({
  layout: 2,
  transition: "push",
  anim: p3CardIds,
  shapes: [
    ...titleBar("核心能力一览"),
    sp({
      ...{},
      id: p3CardIds[0],
      x: 640000,
      y: 1800000,
      w: 3400000,
      h: 3900000,
      geom: "roundRect",
      adj: 8000,
      fill: "F1F6FE",
      lineColor: "2F6FEB",
      paras: [
        { runs: [{ t: "① 高保真预览", size: 22, bold: true, color: "#2F6FEB" }], align: "ctr", spaceAfter: 14 },
        { bullet: "•", bulletColor: "2F6FEB", runs: [{ t: "OOXML 形状 / 渐变 / 阴影", size: 14 }], spaceAfter: 8 },
        { bullet: "•", bulletColor: "2F6FEB", runs: [{ t: "富文本多 run 与超链接", size: 14 }], spaceAfter: 8 },
        { bullet: "•", bulletColor: "2F6FEB", runs: [{ t: "表格与原生矢量图表", size: 14 }], spaceAfter: 8 },
      ],
      txOpts: { ins: { l: 228600, t: 228600, r: 182880, b: 182880 } },
    }),
    sp({
      ...{},
      id: p3CardIds[1],
      x: 4340000,
      y: 1800000,
      w: 3400000,
      h: 3900000,
      geom: "roundRect",
      adj: 8000,
      fill: "FFF4EC",
      lineColor: "E86E25",
      paras: [
        { runs: [{ t: "② 全屏放映", size: 22, bold: true, color: "#E86E25" }], align: "ctr", spaceAfter: 14 },
        { bullet: "•", bulletColor: "E86E25", runs: [{ t: "切换效果与自动换片", size: 14 }], spaceAfter: 8 },
        { bullet: "•", bulletColor: "E86E25", runs: [{ t: "点击步进入动画预览", size: 14 }], spaceAfter: 8 },
        { bullet: "•", bulletColor: "E86E25", runs: [{ t: "激光笔 / 画笔 / 黑屏白屏", size: 14 }], spaceAfter: 8 },
      ],
      txOpts: { ins: { l: 228600, t: 228600, r: 182880, b: 182880 } },
    }),
    sp({
      ...{},
      id: p3CardIds[2],
      x: 8040000,
      y: 1800000,
      w: 3400000,
      h: 3900000,
      geom: "roundRect",
      adj: 8000,
      fill: "EAF8F1",
      lineColor: "10B981",
      paras: [
        { runs: [{ t: "③ 页管理写回", size: 22, bold: true, color: "#10B981" }], align: "ctr", spaceAfter: 14 },
        { bullet: "•", bulletColor: "10B981", runs: [{ t: "新建 / 复制 / 删除 / 移动", size: 14 }], spaceAfter: 8 },
        { bullet: "•", bulletColor: "10B981", runs: [{ t: "节管理、备注与隐藏", size: 14 }], spaceAfter: 8 },
        { bullet: "•", bulletColor: "10B981", runs: [{ t: "撤销重做 + mtime 乐观锁", size: 14 }], spaceAfter: 8 },
      ],
      txOpts: { ins: { l: 228600, t: 228600, r: 182880, b: 182880 } },
    }),
  ],
});
void card;

// 4 富文本与自动编号
slides.push({
  layout: 2,
  transition: "push",
  link: true,
  shapes: [
    ...titleBar("富文本与自动编号"),
    sp({
      x: 640000,
      y: 1500000,
      w: 5200000,
      h: 4400000,
      txBox: true,
      noFill: true,
      noLine: true,
      txOpts: { ins: { l: 91440, t: 91440, r: 91440, b: 91440 } },
      paras: [
        {
          runs: [
            { t: "同一段里混合不同格式：", size: 18 },
            { t: "加粗", size: 18, bold: true },
            { t: "、", size: 18 },
            { t: "斜体", size: 18, italic: true },
            { t: "、", size: 18 },
            { t: "下划线", size: 18, underline: true },
            { t: " 和 ", size: 18 },
            { t: "橙色强调", size: 18, bold: true, color: "#E86E25" },
            { t: "。", size: 18 },
          ],
          spaceAfter: 14,
        },
        { bullet: "•", bulletColor: "2F6FEB", level: 1, runs: [{ t: "二级项目符号与缩进", size: 16 }], spaceAfter: 8 },
        {
          bullet: "•",
          bulletColor: "2F6FEB",
          level: 1,
          runs: [{ t: "更多层级自动递增编号", size: 16 }],
          spaceAfter: 14,
        },
        { runs: [{ t: "点这里打开外部链接", size: 16, link: true }], spaceAfter: 6 },
      ],
    }),
    sp({
      x: 6400000,
      y: 1550000,
      w: 5100000,
      h: 4200000,
      geom: "roundRect",
      adj: 6000,
      fill: "F7FAFE",
      lineColor: "D6E0F5",
      txOpts: { ins: { l: 274320, t: 228600, r: 228600, b: 182880 } },
      paras: [
        { runs: [{ t: "自动编号列表", size: 20, bold: true, color: "#2F6FEB" }], spaceAfter: 12 },
        { num: "arabicPeriod", runs: [{ t: "在文本框里自动生成 1. 2. 3.", size: 16 }], spaceAfter: 10 },
        { num: "arabicPeriod", runs: [{ t: "删除或插入条目后序号连续", size: 16 }], spaceAfter: 10 },
        { num: "arabicPeriod", runs: [{ t: "与 WPS / PowerPoint 一致", size: 16 }], spaceAfter: 10 },
        { num: "arabicPeriod", runs: [{ t: "可直接复制到你的演示文稿", size: 16 }], spaceAfter: 10 },
      ],
    }),
  ],
});

// 5 表格
slides.push({
  layout: 2,
  transition: "push",
  shapes: [
    ...titleBar("数据表格", "E86E25"),
    tableXml(
      100,
      760000,
      1650000,
      10600000,
      3950000,
      ["季度", "营收（万元）", "成本（万元）", "毛利率"],
      [
        ["季度", "营收（万元）", "成本（万元）", "毛利率"],
        ["Q1", "42", "28", "33.3%"],
        ["Q2", "58", "33", "43.1%"],
        ["Q3", "63", "36", "42.9%"],
        ["Q4", "81", "44", "45.7%"],
        ["全年", "244", "141", "42.2%"],
      ],
    ),
    sp({
      x: 760000,
      y: 5750000,
      w: 10000000,
      h: 450000,
      txBox: true,
      noFill: true,
      noLine: true,
      paras: [{ runs: [{ t: "表头使用主题强调色，首列加粗，行间有浅色交替底纹", size: 12, color: "#6B7686" }] }],
    }),
  ],
});

// 6 柱状图
slides.push({
  layout: 2,
  transition: "wipe",
  chart: 1,
  shapes: [
    ...titleBar("季度营收与成本（原生柱状图）"),
    chartFrameXml(100, 760000, 1550000, 7100000, 4400000, "rId2"),
    sp({
      x: 8200000,
      y: 1750000,
      w: 3200000,
      h: 3800000,
      geom: "roundRect",
      adj: 7000,
      fill: "FFF4EC",
      lineColor: "E86E25",
      txOpts: { ins: { l: 228600, t: 182880, r: 228600, b: 182880 } },
      paras: [
        { runs: [{ t: "读数要点", size: 18, bold: true, color: "#E86E25" }], spaceAfter: 12 },
        { bullet: "•", bulletColor: "E86E25", runs: [{ t: "Q4 营收 81 万，环比 +29%", size: 14 }], spaceAfter: 8 },
        { bullet: "•", bulletColor: "E86E25", runs: [{ t: "成本增速低于营收", size: 14 }], spaceAfter: 8 },
        { bullet: "•", bulletColor: "E86E25", runs: [{ t: "毛利率逐季抬升", size: 14 }], spaceAfter: 8 },
      ],
    }),
  ],
});

// 7 饼图
slides.push({
  layout: 2,
  transition: "wipe",
  chart: 2,
  shapes: [
    ...titleBar("市场份额（原生饼图）", "10B981"),
    chartFrameXml(100, 900000, 1500000, 6200000, 4600000, "rId2"),
    sp({
      x: 7600000,
      y: 1750000,
      w: 3800000,
      h: 3900000,
      geom: "roundRect",
      adj: 7000,
      fill: "EAF8F1",
      lineColor: "10B981",
      txOpts: { ins: { l: 228600, t: 182880, r: 228600, b: 182880 } },
      paras: [
        { runs: [{ t: "份额结构", size: 18, bold: true, color: "#10B981" }], spaceAfter: 12 },
        { num: "arabicPeriod", runs: [{ t: "桌面端 42%：核心生产力场景", size: 14 }], spaceAfter: 8 },
        { num: "arabicPeriod", runs: [{ t: "移动端 33%：随时查看与轻改", size: 14 }], spaceAfter: 8 },
        { num: "arabicPeriod", runs: [{ t: "Web 端 19%：协作与分享", size: 14 }], spaceAfter: 8 },
        { num: "arabicPeriod", runs: [{ t: "其他 6%：嵌入式预览", size: 14 }], spaceAfter: 8 },
      ],
    }),
  ],
});

// 8 自选图形流程
const step = (x, n, title, fill) =>
  sp({
    x,
    y: 2100000,
    w: 2150000,
    h: 2000000,
    geom: "roundRect",
    adj: 12000,
    fill,
    noLine: true,
    txOpts: { anchor: "ctr", ins: { l: 137160, t: 91440, r: 137160, b: 91440 } },
    paras: [
      { runs: [{ t: `${n} ${title}`, size: 18, bold: true, color: "#FFFFFF" }], align: "ctr", spaceAfter: 6 },
      { runs: [{ t: "自绘形状组合", size: 12, color: "#F1F5F9" }], align: "ctr" },
    ],
  });
slides.push({
  layout: 2,
  transition: "push",
  shapes: [
    ...titleBar("流程与自选图形", "8B5CF6"),
    step(640000, "1", "解析 OOXML", "2F6FEB"),
    sp({ x: 2950000, y: 2750000, w: 520000, h: 700000, geom: "rightArrow", fill: "E86E25", noLine: true }),
    step(3650000, "2", "自绘画布", "10B981"),
    sp({ x: 5950000, y: 2750000, w: 520000, h: 700000, geom: "rightArrow", fill: "E86E25", noLine: true }),
    step(6650000, "3", "页管理写回", "8B5CF6"),
    sp({ x: 9650000, y: 4880000, w: 1500000, h: 1500000, geom: "star5", fill: "F59E0B", noLine: true }),
    sp({
      x: 8950000,
      y: 1800000,
      w: 2400000,
      h: 500000,
      txBox: true,
      noFill: true,
      noLine: true,
      paras: [{ runs: [{ t: "一条完整的处理链", size: 14, bold: true, color: "#8B5CF6" }], align: "ctr" }],
    }),
  ],
});

// 9 落地清单
slides.push({
  layout: 2,
  transition: "fade",
  shapes: [
    ...titleBar("落地清单：下一步可以做什么", "F59E0B"),
    sp({
      x: 640000,
      y: 1650000,
      w: 5600000,
      h: 4200000,
      txBox: true,
      noFill: true,
      noLine: true,
      para: undefined,
      txOpts: { ins: { l: 91440, t: 91440, r: 91440, b: 91440 } },
      paras: [
        { num: "arabicPeriod", runs: [{ t: "用本机 WPS 打开样张对照自绘页", size: 18 }], spaceAfter: 14 },
        { num: "arabicPeriod", runs: [{ t: "在「幻灯片放映」里试 F5 与右键墨迹", size: 18 }], spaceAfter: 14 },
        { num: "arabicPeriod", runs: [{ t: "切到「纸面对照」核对原稿排版", size: 18 }], spaceAfter: 14 },
        { num: "arabicPeriod", runs: [{ t: "拖动页签 → 保存 → 看 .bak 原稿", size: 18 }], spaceAfter: 14 },
      ],
    }),
    sp({
      x: 6700000,
      y: 1700000,
      w: 4900000,
      h: 4000000,
      geom: "roundRect",
      adj: 7000,
      fill: "FFFAE8",
      lineColor: "F59E0B",
      txOpts: { ins: { l: 228600, t: 228600, r: 228600, b: 182880 } },
      paras: [
        { runs: [{ t: "第二期候选", size: 20, bold: true, color: "#B45309" }], spaceAfter: 12 },
        { bullet: "•", bulletColor: "F59E0B", runs: [{ t: "元素级文字与形状格式编辑", size: 14 }], spaceAfter: 8 },
        { bullet: "•", bulletColor: "F59E0B", runs: [{ t: "切换参数与动画编辑写回", size: 14 }], spaceAfter: 8 },
        { bullet: "•", bulletColor: "F59E0B", runs: [{ t: "批注写回与母版编辑", size: 14 }], spaceAfter: 8 },
      ],
    }),
  ],
});

// 10 结尾（深蓝底）
slides.push({
  layout: 1,
  bg: "0F2747",
  transition: "fade",
  shapes: [
    sp({ x: 0, y: 0, w: 320000, h: H, fill: "2F6FEB", noLine: true }),
    sp({ x: 8400000, y: -1800000, w: 6000000, h: 6000000, geom: "ellipse", fill: "17386A", noLine: true }),
    sp({
      x: 1300000,
      y: 2350000,
      w: 9600000,
      h: 1200000,
      txBox: true,
      noFill: true,
      noLine: true,
      paras: [{ runs: [{ t: "谢谢 · 欢迎现场试用", size: 48, bold: true, color: "#FFFFFF" }] }],
    }),
    sp({
      x: 1300000,
      y: 3700000,
      w: 9200000,
      h: 700000,
      txBox: true,
      noFill: true,
      noLine: true,
      paras: [
        { runs: [{ t: "在站内工作台打开本文件，或点「用本机程序打开」交给 WPS 演示", size: 20, color: "#C7D8F2" }] },
      ],
    }),
    sp({
      x: 1300000,
      y: 5600000,
      w: 8000000,
      h: 400000,
      txBox: true,
      noFill: true,
      noLine: true,
      paras: [{ runs: [{ t: "pi-web-client · D658 · 演示文稿工作台", size: 14, color: "#7F9CC7" }] }],
    }),
  ],
});

// ---------------------------------------------------------------- 组装包

const LAYOUT_DEFS = [
  {
    type: "title",
    name: "标题幻灯片",
    shapes: [
      sp({
        id: 2,
        name: "Title",
        ph: "ctrTitle",
        x: 1400000,
        y: 1700000,
        w: 9400000,
        h: 1700000,
        txOpts: { anchor: "ctr" },
      }),
      sp({ id: 3, name: "Subtitle", ph: "subTitle", phIdx: 1, x: 1400000, y: 3550000, w: 9400000, h: 900000 }),
    ],
  },
  {
    type: "obj",
    name: "标题和内容",
    shapes: [
      sp({ id: 2, name: "Title", ph: "title", x: 640000, y: 430000, w: 10500000, h: 700000 }),
      sp({ id: 3, name: "Body", ph: "body", phIdx: 1, x: 760000, y: 1550000, w: 10600000, h: 4500000 }),
    ],
  },
  {
    type: "twoColTx",
    name: "两栏内容",
    shapes: [
      sp({ id: 2, name: "Title", ph: "title", x: 640000, y: 430000, w: 10500000, h: 700000 }),
      sp({ id: 3, name: "Body1", ph: "body", phIdx: 1, x: 640000, y: 1550000, w: 5100000, h: 4500000 }),
      sp({ id: 4, name: "Body2", ph: "body", phIdx: 2, x: 6350000, y: 1550000, w: 5100000, h: 4500000 }),
    ],
  },
  {
    type: "blank",
    name: "空白",
    shapes: [],
  },
];

const files = {};
const slideOverrides = slides
  .map(
    (_, i) =>
      `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
  )
  .join("");
const layoutOverrides = LAYOUT_DEFS.map(
  (_, i) =>
    `<Override PartName="/ppt/slideLayouts/slideLayout${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>`,
).join("");
files["[Content_Types].xml"] = strToU8(
  `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>${layoutOverrides}<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/><Override PartName="/ppt/charts/chart1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/><Override PartName="/ppt/charts/chart2.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>${slideOverrides}</Types>`,
);
files["_rels/.rels"] = strToU8(
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
);

const sldIds = slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${10 + i}"/>`).join("");
const secList = [
  { name: "开篇", ids: [256, 257] },
  { name: "核心能力", ids: [258, 259, 260, 261, 262, 263, 264] },
  { name: "结尾", ids: [265] },
];
files["ppt/presentation.xml"] = strToU8(
  `<p:presentation xmlns:p="${P}" xmlns:r="${R}"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${sldIds}</p:sldIdLst><p:sldSz cx="${W}" cy="${H}" type="screen16x9"/><p:notesSz cx="${H}" cy="${W}"/><p:extLst><p:ext uri="{521415D9-36F7-43E2-AB2F-B90AF26B5E84}"><p14:sectionLst xmlns:p14="${P14}">${secList
    .map(
      (s, i) =>
        `<p14:section name="${s.name}" id="{BBBB00${i + 1}-${String(i + 1).repeat(4)}-4444-8888-${String(i + 1).repeat(12)}}"><p14:sldIdLst>${s.ids.map((id) => `<p14:sldId id="${id}"/>`).join("")}</p14:sldIdLst></p14:section>`,
    )
    .join("")}</p14:sectionLst></p:ext></p:extLst></p:presentation>`,
);

const presRels = [
  `<Relationship Id="rId1" Type="${R}/slideMaster" Target="slideMasters/slideMaster1.xml"/>`,
  ...slides.map((_, i) => `<Relationship Id="rId${10 + i}" Type="${R}/slide" Target="slides/slide${i + 1}.xml"/>`),
].join("");
files["ppt/_rels/presentation.xml.rels"] = strToU8(
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels}</Relationships>`,
);
files["ppt/theme/theme1.xml"] = strToU8(themeXml());
files["ppt/charts/chart1.xml"] = strToU8(barChartXml());
files["ppt/charts/chart2.xml"] = strToU8(pieChartXml());

files["ppt/slideMasters/slideMaster1.xml"] = strToU8(
  `<p:sldMaster xmlns:a="${A}" xmlns:r="${R}" xmlns:p="${P}"><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${sp({ id: 2, name: "MasterBar", x: 0, y: 6780000, w: W, h: 78000, fill: "2F6FEB", noLine: true })}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst>${LAYOUT_DEFS.map((_, i) => `<p:sldLayoutId id="${2147483649 + i}" r:id="rId${i + 1}"/>`).join("")}</p:sldLayoutIdLst></p:sldMaster>`,
);
files["ppt/slideMasters/_rels/slideMaster1.xml.rels"] = strToU8(
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${LAYOUT_DEFS.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${R}/slideLayout" Target="../slideLayouts/slideLayout${i + 1}.xml"/>`).join("")}<Relationship Id="rId9" Type="${R}/theme" Target="../theme/theme1.xml"/></Relationships>`,
);

LAYOUT_DEFS.forEach((l, i) => {
  files[`ppt/slideLayouts/slideLayout${i + 1}.xml`] = strToU8(
    `<p:sldLayout xmlns:a="${A}" xmlns:r="${R}" xmlns:p="${P}" type="${l.type}" preserve="1"><p:cSld name="${esc(l.name)}"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${l.shapes.join("")}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`,
  );
  files[`ppt/slideLayouts/_rels/slideLayout${i + 1}.xml.rels`] = strToU8(
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`,
  );
});

slides.forEach((s, i) => {
  const made = slideXml(s);
  files[`ppt/slides/slide${i + 1}.xml`] = strToU8(made.xml);
  const layoutIdx = s.layout ?? 2;
  const extra = s.chart ? `<Relationship Id="rId2" Type="${R}/chart" Target="../charts/chart${s.chart}.xml"/>` : "";
  const link = s.link
    ? `<Relationship Id="rIdLink" Type="${R}/hyperlink" Target="https://example.com/" TargetMode="External"/>`
    : "";
  files[`ppt/slides/_rels/slide${i + 1}.xml.rels`] = strToU8(
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/slideLayout" Target="../slideLayouts/slideLayout${layoutIdx}.xml"/>${extra}${link}</Relationships>`,
  );
});

// 用桥自己的写回逻辑补备注（顺带生成 notesMaster / notesSlide 与关联）
const { applySlidesOpsToFiles } = await import("../bridge/src/slides/pptx-write.ts");
const notes = {
  1: "开场：本样张用来说明第一期交付的能力边界与现场验收路径。",
  3: "三张卡片会在放映时按点击逐步出现（入场动画）。",
  5: "表格支持合并单元格、底色与交替底纹；这里演示表头强调色。",
  6: "柱状图与饼图都是原生 chart part，工作台会直接画成矢量图，不是回退截图。",
  9: "下一步可以继续做元素级格式编辑、切换与动画参数写回、批注写回。",
  10: "结尾页：可点「用本机程序打开」交给 WPS 演示，或继续在站内预览。",
};
applySlidesOpsToFiles(
  files,
  Object.entries(notes).map(([n, text]) => ({ t: "setNotes", part: `ppt/slides/slide${n}.xml`, text })),
);

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, zipSync(files, { level: 6 }));
console.log(`wrote ${OUT} (${fs.statSync(OUT).size} bytes, ${slides.length} slides)`);
