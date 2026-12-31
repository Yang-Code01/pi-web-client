/**
 * 合成测试用最小 .pptx（D658）：单测与样例生成器共用。
 * 可配置页数、页序（sldIdLst 指向乱序文件）、图片、空占位、节、切换、动画。
 */
import { zipSync, strToU8 } from "fflate";

const A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const P = "http://schemas.openxmlformats.org/presentationml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

export const TINY_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

export function themeXml() {
  return `<a:theme xmlns:a="${A}" name="Office Theme"><a:themeElements><a:clrScheme name="Office"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F2937"/></a:dk2><a:lt2><a:srgbClr val="F3F4F6"/></a:lt2><a:accent1><a:srgbClr val="2563EB"/></a:accent1><a:accent2><a:srgbClr val="E86E25"/></a:accent2><a:accent3><a:srgbClr val="10B981"/></a:accent3><a:accent4><a:srgbClr val="F59E0B"/></a:accent4><a:accent5><a:srgbClr val="8B5CF6"/></a:accent5><a:accent6><a:srgbClr val="EF4444"/></a:accent6><a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme><a:fontScheme name="Office"><a:majorFont><a:latin typeface="Calibri"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/></a:minorFont></a:fontScheme><a:fmtScheme name="Office"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:gradFill><a:gsLst><a:gs pos="0"><a:schemeClr val="phClr"><a:lumOff val="20000"/></a:schemeClr></a:gs><a:gs pos="100000"><a:schemeClr val="phClr"><a:lumMod val="80000"/></a:schemeClr></a:gs></a:gsLst><a:lin ang="5400000" scaled="1"/></a:gradFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
}

function slideXml(o) {
  const { i, title, emptyBody, hidden, transition, anim } = o;
  const bg = `<p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>`;
  const titlePh = i === 0 ? "ctrTitle" : "title";
  const body = emptyBody
    ? `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="zh-CN"/></a:p></p:txBody></p:sp>`
    : `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr lvl="0"><a:buChar char="•"/></a:pPr><a:r><a:rPr lang="zh-CN" sz="2400"><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></a:rPr><a:t>高保真要点 A</a:t></a:r><a:r><a:rPr lang="zh-CN" sz="2400" b="1" i="1" u="sng"><a:solidFill><a:srgbClr val="E86E25"/></a:solidFill></a:rPr><a:t>加粗强调</a:t></a:r></a:p></p:txBody></p:sp>`;
  const trans = transition
    ? `<p:transition${transition.advClick === false ? ' advClick="0"' : ""} spd="${transition.spd ?? "med"}"${transition.advTm ? ` advTm="${transition.advTm}"` : ""}><p:${transition.kind ?? "fade"}/></p:transition>`
    : "";
  const timing =
    anim && i === 0
      ? `<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst><p:par><p:cTn id="3" fill="hold"><p:stCondLst><p:cond delay="indefinite"/></p:stCondLst><p:childTnLst><p:par><p:cTn id="4" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst><p:par><p:cTn id="5" presetID="10" presetClass="entr" presetSubtype="0" fill="hold" nodeType="clickEffect"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst><p:set><p:cBhvr><p:cTn id="6" dur="1" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn><p:tgtEl><p:spTgt spid="3"/></p:tgtEl><p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:seq></p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>`
      : "";
  return `<p:sld xmlns:a="${A}" xmlns:r="${R}" xmlns:p="${P}"${hidden ? ' show="0"' : ""}><p:cSld>${bg}<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="${titlePh}"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" sz="3600" b="1"/><a:t>${title}</a:t></a:r></a:p></p:txBody></p:sp>${body}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>${trans}${timing}</p:sld>`;
}

/**
 * 生成 .pptx 字节。
 * opts: count, titlePrefix, order（1-based 页序数组，默认 [1..count]）、emptyBodyAt、hiddenAt、
 * withPic、withTable、withSectionExtension、transition、anim、noSections
 */
export function buildDeck(opts = {}) {
  const count = opts.count ?? 4;
  const titlePrefix = opts.titlePrefix ?? "自绘验收";
  const order = opts.order ?? Array.from({ length: count }, (_, i) => i + 1);
  const files = {};
  const slideOverrides = Array.from(
    { length: count },
    (_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
  ).join("");
  files["[Content_Types].xml"] = strToU8(
    `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/slideLayouts/slideLayout2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>${slideOverrides}</Types>`,
  );
  files["_rels/.rels"] = strToU8(
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
  );
  const sldIds = order.map((n) => `<p:sldId id="${255 + n}" r:id="rId${10 + n}"/>`).join("");
  const secExt =
    opts.noSections === true
      ? ""
      : `<p:extLst><p:ext uri="{521415D9-36F7-43E2-AB2F-B90AF26B5E84}"><p14:sectionLst xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main"><p14:section name="开场" id="{AAAA0001-1111-1111-1111-111111111111}"><p14:sldIdLst><p14:sldId id="${255 + order[0]}"/></p14:sldIdLst></p14:section><p14:section name="正文" id="{AAAA0002-2222-2222-2222-222222222222}"><p14:sldIdLst>${order.slice(1).map((n) => `<p14:sldId id="${255 + n}"/>`).join("")}</p14:sldIdLst></p14:section></p14:sectionLst></p:ext></p:extLst>`;
  files["ppt/presentation.xml"] = strToU8(
    `<p:presentation xmlns:p="${P}" xmlns:r="${R}"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${sldIds}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000" type="screen16x9"/>${secExt}</p:presentation>`,
  );
  const presRels = [
    `<Relationship Id="rId1" Type="${R}/slideMaster" Target="slideMasters/slideMaster1.xml"/>`,
    ...Array.from({ length: count }, (_, i) => `<Relationship Id="rId${10 + i + 1}" Type="${R}/slide" Target="slides/slide${i + 1}.xml"/>`),
  ].join("");
  files["ppt/_rels/presentation.xml.rels"] = strToU8(
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels}</Relationships>`,
  );
  files["ppt/theme/theme1.xml"] = strToU8(themeXml());
  files["ppt/media/image1.png"] = new Uint8Array(Buffer.from(TINY_PNG_B64, "base64"));
  files["ppt/slideMasters/slideMaster1.xml"] = strToU8(
    `<p:sldMaster xmlns:a="${A}" xmlns:r="${R}" xmlns:p="${P}"><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="FooterDeco"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="6700000"/><a:ext cx="12192000" cy="158000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:schemeClr val="accent2"/></a:solidFill></p:spPr><p:txBody><a:bodyPr/><a:p/></p:txBody></p:sp></p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="1" r:id="rId1"/><p:sldLayoutId id="2" r:id="rId2"/></p:sldLayoutIdLst></p:sldMaster>`,
  );
  files["ppt/slideMasters/_rels/slideMaster1.xml.rels"] = strToU8(
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="${R}/slideLayout" Target="../slideLayouts/slideLayout2.xml"/><Relationship Id="rId3" Type="${R}/theme" Target="../theme/theme1.xml"/></Relationships>`,
  );
  for (const [i, type] of ["title", "obj"].entries()) {
    files[`ppt/slideLayouts/slideLayout${i + 1}.xml`] = strToU8(
      `<p:sldLayout xmlns:a="${A}" xmlns:r="${R}" xmlns:p="${P}" type="${type}"><p:cSld name="${type === "title" ? "标题幻灯片" : "标题和内容"}"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="${type === "title" ? "ctrTitle" : "title"}"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="900000" y="700000"/><a:ext cx="10392000" cy="1400000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" sz="4000"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:rPr><a:t>单击此处添加标题</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="900000" y="2400000"/><a:ext cx="10392000" cy="3600000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr lvl="0"><a:buChar char="•"/></a:pPr><a:r><a:rPr lang="zh-CN" sz="2400"/><a:t>单击此处添加文本</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sldLayout>`,
    );
    files[`ppt/slideLayouts/_rels/slideLayout${i + 1}.xml.rels`] = strToU8(
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`,
    );
  }
  for (let i = 0; i < count; i++) {
    const num = i + 1;
    const hidden = Array.isArray(opts.hiddenAt) ? opts.hiddenAt.includes(num) : false;
    const emptyBody = Array.isArray(opts.emptyBodyAt) && opts.emptyBodyAt.includes(num);
    const ff = { i, title: `${titlePrefix} 第 ${num} 页`, hidden, emptyBody, transition: opts.transition, anim: opts.anim };
    let s = slideXml(ff);
    const extras = [];
    if (opts.withPic && num === 1) {
      extras.push(
        `<p:pic><p:nvPicPr><p:cNvPr id="4" name="pic1"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="800000" y="4200000"/><a:ext cx="1000000" cy="1000000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`,
      );
    }
    if (opts.withTable && num === 1) {
      extras.push(
        `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="5" name="tbl"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="2200000" y="4200000"/><a:ext cx="5000000" cy="1200000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid><a:gridCol w="2500000"/><a:gridCol w="2500000"/></a:tblGrid><a:tr h="600000"><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="zh-CN"/><a:t>列1</a:t></a:r></a:p></a:txBody><a:tcPr><a:solidFill><a:srgbClr val="D9E2F3"/></a:solidFill></a:tcPr></a:tc><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="zh-CN"/><a:t>列2</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`,
      );
    }
    if (extras.length) s = s.replace("</p:spTree>", `${extras.join("")}</p:spTree>`);
    files[`ppt/slides/slide${num}.xml`] = strToU8(s);
    const layoutIdx = num === 1 ? 1 : 2;
    const rels = [`<Relationship Id="rId1" Type="${R}/slideLayout" Target="../slideLayouts/slideLayout${layoutIdx}.xml"/>`];
    if (opts.withPic && num === 1) rels.push(`<Relationship Id="rId2" Type="${R}/image" Target="../media/image1.png"/>`);
    files[`ppt/slides/_rels/slide${num}.xml.rels`] = strToU8(
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join("")}</Relationships>`,
    );
  }
  return zipSync(files, { level: 6 });
}
