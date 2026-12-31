/**
 * Unit: 演示文稿逆向批次（D658）的桥端离线测试：
 * - CFB / 老 .ppt 二进制只读解析（三份真实样本）；
 * - .pptx 只读解析（页序按 sldIdLst 不按文件名、主题色、占位符/空占位、富文本 run、图片、表格、切换、动画）；
 * - 页级写回 round-trip（复制含图片页 + 独立备注、删除/移动/隐藏/备注、节、临时引用 `@ref`、`setSections`、`.bak`、mtime 乐观锁）；
 * - 跨文件「重用幻灯片」保留源格式（注册新母版、原文件留 `.bak`）；
 * - HTTP 路由守卫：公网一律 403 `slides_public`，无效 token 403。
 *
 * Run: node --experimental-strip-types bridge/tests/slides-wpp-unit.mjs
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildDeck } from "./fixtures/slides-deck.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "pi-slides-wpp-"));
process.env.PI_WEB_STATE = path.join(ROOT, "state");

const { CfbFile, isOleFile } = await import("../src/slides/cfb.ts");
const { loadPptBinary, readPptBinarySlide } = await import("../src/slides/ppt-binary.ts");
const { loadPptxDocSync, readPptxSlide, readPptxMedia } = await import("../src/slides/pptx.ts");
const { saveSlideOps, reuseSlidesFromFile, listReusableSlides, loadSlideDeck } =
  await import("../src/slides/service.ts");
const { handleSlidesRoute } = await import("../src/slides/http.ts");

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${detail ? ` — ${detail}` : ""}`);
};
const deckPath = (name) => path.join(ROOT, name);
let seq = 0;
function writeDeck(opts, name = `deck-${++seq}.pptx`) {
  const p = deckPath(name);
  fs.writeFileSync(p, buildDeck(opts));
  return p;
}

// ---------------------------------------------------------------- 1. 老 .ppt（CFB + MS-PPT）
{
  const dir = path.join(HERE, "fixtures", "slides");
  const slidesBytes = new Uint8Array(fs.readFileSync(path.join(dir, "slides.ppt")));
  check("fixture slides.ppt 是 OLE2 复合文档", isOleFile(slidesBytes));
  const cfb = new CfbFile(slidesBytes);
  const docStream = cfb.readStream("PowerPoint Document");
  check(
    "CfbFile 能读出 PowerPoint Document 流",
    Boolean(docStream) && docStream.length > 1000,
    `${docStream?.length} bytes`,
  );
  check("CfbFile 找不到的流返回 null", cfb.readStream("No Such Stream") === null);

  const d1 = loadPptBinary(path.join(dir, "slides.ppt"));
  check("slides.ppt 解析出 2 页", d1.meta.slides.length === 2, JSON.stringify(d1.meta.slides.map((s) => s.title)));
  check(
    "slides.ppt 标题正确",
    d1.meta.slides[0].title === "First slide title" && d1.meta.slides[1].title === "Second slide",
  );
  check("slides.ppt 标记为只读并带原因", d1.meta.readOnly === true && Boolean(d1.meta.readOnlyReason));
  const s1 = readPptBinarySlide(d1, d1.meta.slides[0].part);
  check("slides.ppt 第 1 页有形状", s1.shapes.length > 0);

  const d2 = loadPptBinary(path.join(dir, "plain.ppt"));
  check(
    "plain.ppt（无 CurrentUser 顺序流容错）解析出 1 页",
    d2.meta.slides.length === 1,
    `title=${d2.meta.slides[0]?.title}`,
  );
  check("plain.ppt 标题正确", d2.meta.slides[0]?.title === "Lorem ipsum");

  const d3 = loadPptBinary(path.join(dir, "shapes.ppt"));
  check("shapes.ppt 解析出 1 页", d3.meta.slides.length === 1);
  check("shapes.ppt 标题正确", d3.meta.slides[0]?.title === "Red bold text");
  const s3 = readPptBinarySlide(d3, d3.meta.slides[0].part);
  check(
    "shapes.ppt 含图片形状",
    s3.shapes.some((sh) => sh.kind === "pic"),
  );
}

// ---------------------------------------------------------------- 2. .pptx 解析
{
  const p = writeDeck({
    count: 4,
    order: [3, 1, 2, 4],
    withPic: true,
    withTable: true,
    transition: { kind: "push", spd: "med", advTm: 4000 },
    anim: true,
  });
  const doc = loadPptxDocSync(p);
  const titles = doc.meta.slides.map((s) => s.title);
  check(
    "页序按 sldIdLst（乱序文件 slide3/1/2/4）",
    titles.join("|") === "自绘验收 第 3 页|自绘验收 第 1 页|自绘验收 第 2 页|自绘验收 第 4 页",
    titles.join(" | "),
  );
  check("首张 part 是 slide3.xml", doc.meta.slides[0].part === "ppt/slides/slide3.xml");
  check(
    "主题 accent1 解析为 #2563eb",
    doc.meta.theme.colors.accent1?.toLowerCase() === "#2563eb",
    doc.meta.theme.colors.accent1,
  );
  check(
    "主题 dk1（sysClr windowText）解析为深色而非白色",
    doc.meta.theme.colors.dk1?.toLowerCase() === "#000000",
    doc.meta.theme.colors.dk1,
  );
  const secs = doc.meta.sections;
  check("节解析：开场 / 正文", secs.length === 2 && secs[0].name === "开场" && secs[1].name === "正文");
  check("开场节只含第 3 页 id", secs[0].slideIds.join(",") === "258", secs[0].slideIds.join(","));

  const s3 = readPptxSlide(doc, "ppt/slides/slide3.xml");
  const body = s3.shapes.find((sh) => sh.phType === "body");
  const runs = body?.text?.paras[0]?.runs ?? [];
  check("富文本 run 数量为 2", runs.length === 2, JSON.stringify(runs.map((r) => r.t)));
  check("主题色 run（schemeClr accent1）解析", runs[0]?.color?.toLowerCase() === "#2563eb", runs[0]?.color);
  check(
    "富文本格式（粗/斜/下划线/sRGB 色）保留",
    runs[1]?.bold === true &&
      runs[1]?.italic === true &&
      runs[1]?.underline === true &&
      runs[1]?.color?.toLowerCase() === "#e86e25",
    JSON.stringify(runs[1]),
  );
  check(
    "切换解析为 push + 自动换片 4000ms",
    s3.transition.kind === "push" && s3.transition.advTm === 4000,
    JSON.stringify(s3.transition),
  );

  const s1 = readPptxSlide(doc, "ppt/slides/slide1.xml");
  check(
    "动画解析出目标 spid=3（presetId=10）",
    s1.anim.length > 0 && s1.anim[0].targets.some((t) => t.spid === "3" && t.presetId === 10),
    JSON.stringify(s1.anim),
  );
  const pic = s1.shapes.find((sh) => sh.kind === "pic");
  const tbl = s1.shapes.find((sh) => sh.kind === "table");
  check("图片形状带 src", pic?.src === "ppt/media/image1.png", pic?.src ?? "");
  const media = pic ? readPptxMedia(doc, pic.src) : null;
  check("readPptxMedia 读出 PNG 字节", Boolean(media) && media.mime === "image/png" && media.bytes.length > 50);
  check(
    "表格形状解析列与单元格文字",
    tbl?.table?.cols.length === 2 && tbl?.table?.rows[0]?.cells[0]?.text.paras[0]?.runs[0]?.t === "列1",
  );
  check(
    "母版信息与版式已解析",
    doc.meta.masters.length === 1 && doc.meta.layouts.length === 2,
    `masters=${doc.meta.masters.length} layouts=${doc.meta.layouts.length}`,
  );
  check(
    "母版装饰不在左栏大纲条目里",
    doc.meta.slides.every((s) => s.outline.every((o) => !o.text.includes("FooterDeco"))),
  );

  const pEmpty = writeDeck({ count: 3, emptyBodyAt: [2] });
  const docEmpty = loadPptxDocSync(pEmpty);
  const sx = readPptxSlide(docEmpty, "ppt/slides/slide2.xml");
  const emptyBody = sx.shapes.find((sh) => sh.phType === "body");
  check(
    "空占位标记 emptyPlaceholder + 版式提示文字",
    emptyBody?.emptyPlaceholder === true && emptyBody.placeholderText === "单击此处添加文本",
    JSON.stringify(emptyBody?.placeholderText),
  );
}

// ---------------------------------------------------------------- 3. 写回 round-trip
{
  const p = writeDeck({ count: 3, withPic: true, transition: { kind: "fade" } });
  const doc = loadPptxDocSync(p);
  const part1 = doc.meta.slides[0].part;
  const part2 = doc.meta.slides[1].part;
  const layout2 =
    doc.meta.layouts.find((l) => l.part === "ppt/slideLayouts/slideLayout2.xml")?.part ??
    "ppt/slideLayouts/slideLayout2.xml";

  const res1 = saveSlideOps(p, fs.statSync(p).mtimeMs, [
    { t: "dupSlide", part: part1, refId: "dup1" },
    { t: "setNotes", part: part1, text: "原页备注" },
    { t: "setNotes", part: "@dup1", text: "复制页备注" },
    { t: "hideSlide", part: part2, hidden: true },
  ]);
  check("dupSlide + 备注 + 隐藏后 4 页", res1.meta.slides.length === 4, String(res1.meta.slides.length));
  check("首次保存留下 .bak 原稿", fs.existsSync(`${p}.bak`), res1.backupPath);
  const dupTitleIdx = res1.meta.slides.findIndex((s, i) => i > 0 && s.title === res1.meta.slides[0].title);
  check("复制页紧随原页且标题一致", dupTitleIdx === 1, String(dupTitleIdx));
  const deck1 = loadSlideDeck(p);
  const orig = deck1.readSlide(part1);
  const dupPart = dupTitleIdx >= 0 ? res1.meta.slides[dupTitleIdx].part : "";
  const dup = dupPart ? deck1.readSlide(dupPart) : null;
  check(
    "原页与复制页的备注不串",
    orig.notes === "原页备注" && dup?.notes === "复制页备注",
    `${orig.notes} | ${dup?.notes}`,
  );
  const dupPic = dup?.shapes.find((sh) => sh.kind === "pic");
  const dupMedia = dupPic ? deck1.readMedia(dupPic.src) : null;
  check("复制含图片页后新页图片字节可读", Boolean(dupMedia) && dupMedia.bytes.length > 50, `${dupMedia?.bytes.length}`);
  check(
    "隐藏页写回 show=0",
    res1.meta.slides.some((s) => s.hidden && s.part === part2),
  );
  check("备注预览进入 meta", res1.meta.slides[0].notesPreview.includes("原页备注"));
  const secAfterDup = res1.meta.sections;
  check(
    "复制页归入原页所在节（节 id 列表同步数字 slideId）",
    secAfterDup[0].slideIds.length >= 2,
    JSON.stringify(secAfterDup),
  );

  // moveSlide / delSlide / setNotes 更新 / 新页 + 临时引用 + setSections
  const cur = loadPptxDocSync(p);
  const m1 = cur.meta.slides[0].part;
  const m2 = cur.meta.slides.find((s) => s.title === "自绘验收 第 2 页").part;
  const lastPart = cur.meta.slides[cur.meta.slides.length - 1].part;
  const res2 = saveSlideOps(p, res1.mtime, [
    { t: "newSlide", afterPart: null, layoutPart: layout2, refId: "n1" },
    { t: "newSlide", afterPart: "@n1", layoutPart: layout2, refId: "n2" },
    { t: "hideSlide", part: "@n2", hidden: true },
    { t: "setNotes", part: "@n2", text: "新页备注" },
    { t: "setSections", sections: [{ id: "", name: "我的节", parts: ["@n1", "@n2"] }] },
    { t: "moveSlide", part: m2, afterPart: lastPart },
    { t: "delSlide", part: m1 },
  ]);
  const r2titles = res2.meta.slides.map((s) => s.title);
  check("临时引用 @n1/@n2 可被后续 hide/notes/节引用", res2.meta.slides.length === 5, `${res2.meta.slides.length}`);
  check("同一间隙倒序插入保住 n1 在 n2 前", res2.meta.slides[0].index === 0 && res2.meta.slides[1].index === 1);
  check(
    "n2 隐藏与备注生效",
    res2.meta.slides[1].hidden === true && res2.meta.slides[1].notesPreview.includes("新页备注"),
    JSON.stringify(res2.meta.slides[1]),
  );
  check(
    "setSections 重建节并保留新节名",
    res2.meta.sections.length === 1 &&
      res2.meta.sections[0].name === "我的节" &&
      res2.meta.sections[0].slideIds.length >= 2,
    JSON.stringify(res2.meta.sections),
  );
  check(
    "delSlide 后被删页的 part 不在 meta 里",
    res2.meta.slides.every((s) => s.part !== m1),
  );
  check("moveSlide 把原第 2 页移到最后", r2titles[r2titles.length - 1] === "自绘验收 第 2 页", r2titles.join(" | "));
  const deck2 = loadSlideDeck(p);
  check("setNotes 的新页备注落盘", deck2.readSlide(res2.meta.slides[1].part).notes === "新页备注");

  // 删除最后一页保护
  const pOne = writeDeck({ count: 1, noSections: true });
  const dOne = loadPptxDocSync(pOne);
  const rOne = saveSlideOps(pOne, fs.statSync(pOne).mtimeMs, [{ t: "delSlide", part: dOne.meta.slides[0].part }]);
  check(
    "删除最后一页：保留一页并写 warning",
    rOne.meta.slides.length === 1 && rOne.meta.degraded.length > 0,
    JSON.stringify(rOne.meta.degraded),
  );

  // 节增删改排
  const pSec = writeDeck({ count: 3 });
  const dSec = loadPptxDocSync(pSec);
  const rSec1 = saveSlideOps(pSec, fs.statSync(pSec).mtimeMs, [
    { t: "renameSection", id: dSec.meta.sections[0].id, name: "序章" },
    { t: "addSection", name: "新节", beforePart: dSec.meta.slides[2].part },
  ]);
  check(
    "节改名 / 新增节后 3 节",
    rSec1.meta.sections.length === 3 && rSec1.meta.sections[0].name === "序章",
    JSON.stringify(rSec1.meta.sections.map((s) => s.name)),
  );
  const rSec2 = saveSlideOps(pSec, rSec1.mtime, [
    { t: "moveSection", id: rSec1.meta.sections[1].id, dir: -1 },
    { t: "removeSection", id: rSec1.meta.sections[0].id },
  ]);
  check(
    "moveSection / removeSection 生效",
    rSec2.meta.sections.length === 2,
    JSON.stringify(rSec2.meta.sections.map((s) => s.name)),
  );

  // mtime 乐观锁
  const pStale = writeDeck({ count: 2 });
  const beforeBytes = fs.readFileSync(pStale);
  let staleCode = "";
  try {
    saveSlideOps(pStale, fs.statSync(pStale).mtimeMs - 5000, [
      { t: "hideSlide", part: loadPptxDocSync(pStale).meta.slides[0].part, hidden: true },
    ]);
  } catch (e) {
    staleCode = e.code ?? "";
  }
  check(
    "旧 mtime 写回被拒 slides_stale 且文件未被改",
    staleCode === "slides_stale" && Buffer.compare(beforeBytes, fs.readFileSync(pStale)) === 0,
    staleCode,
  );
}

// ---------------------------------------------------------------- 4. 重用幻灯片
{
  const target = writeDeck({ count: 2, titlePrefix: "目标" }, "target.pptx");
  const source = writeDeck({ count: 2, titlePrefix: "来源" }, "source.pptx");
  const dTarget = loadPptxDocSync(target);
  const dSource = loadPptxDocSync(source);
  check("listReusableSlides 列出源文件两页", listReusableSlides(source).pages.length === 2);
  check("listReusableSlides 标题正确", listReusableSlides(source).pages[0].title === "来源 第 1 页");
  const out = reuseSlidesFromFile(
    target,
    fs.statSync(target).mtimeMs,
    source,
    [dSource.meta.slides[0].part],
    dTarget.meta.slides[0].part,
    true,
  );
  check("重用后目标 3 页", out.meta.slides.length === 3, String(out.meta.slides.length));
  check(
    "导入页标题正确且插在指定页后",
    out.meta.slides[1].title === "来源 第 1 页",
    out.meta.slides.map((s) => s.title).join(" | "),
  );
  check(
    "保留源格式导入后母版数增加",
    out.meta.masters.length > dTarget.meta.masters.length,
    `${out.meta.masters.length}`,
  );
  check("重用写入后目标留 .bak", fs.existsSync(`${target}.bak`));
  const deckT = loadSlideDeck(target);
  const imported = deckT.readSlide(out.meta.slides[1].part);
  check(
    "导入页内容可读（有正文文字）",
    imported.shapes.some((sh) => sh.text?.paras?.some((p) => p.runs.some((r) => r.t.length > 0))),
  );
}

// ---------------------------------------------------------------- 5. HTTP 路由守卫
{
  const calls = [];
  const deps = (pathname, publicReq) => ({
    url: new URL(`http://127.0.0.1/api/slides/${pathname}`),
    req: { method: "POST" },
    res: {},
    publicReq,
    readBody: async () => ({ token: "invalid-token-xyz" }),
    json: (_res, status, body) => calls.push({ status, body }),
  });
  let handled = await handleSlidesRoute(deps("meta", true));
  check(
    "公网请求 slides 路由一律 403 slides_public",
    handled === true && calls[0]?.status === 403 && calls[0]?.body?.code === "slides_public",
    JSON.stringify(calls[0]),
  );
  calls.length = 0;
  handled = await handleSlidesRoute(deps("write", false));
  check(
    "无效 token 写回被拒 403 sheet_grant",
    handled === true && calls[0]?.status === 403 && calls[0]?.body?.code === "sheet_grant",
    JSON.stringify(calls[0]),
  );
  calls.length = 0;
  handled = await handleSlidesRoute(deps("meta", false));
  check("无效 token 读 meta 被拒 403", handled === true && calls[0]?.status === 403, JSON.stringify(calls[0]));
  calls.length = 0;
  handled = await handleSlidesRoute(deps("pdf", true));
  check(
    "公网 PDF 纸面对照同样 403 slides_public",
    handled === true && calls[0]?.body?.code === "slides_public",
    JSON.stringify(calls[0]),
  );
}

const failed = results.filter((r) => !r.ok);
console.log(`\nslides-wpp-unit: ${results.length - failed.length}/${results.length} ok`);
if (failed.length) {
  for (const f of failed) console.log(`  FAILED: ${f.name}`);
  process.exit(1);
}
fs.rmSync(ROOT, { recursive: true, force: true });
