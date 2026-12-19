/**
 * Browser-level tests for Mermaid rendering in `web/src/md.ts` (doc mode) / `web/src/mermaid-view.ts`.
 *
 * Mermaid needs a real DOM (layout, SVG text measuring), so this bundles md.ts with esbuild and runs it
 * in Chromium, same pattern as mailhtml-browser.mjs.
 *
 *   node web/tests/mermaid-browser.mjs
 */
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { loadPlaywright } from "../../tools/playwright.mjs";

const bundled = await build({
  stdin: {
    contents: `export { renderMarkdown } from "./src/md.ts"; export { mermaidTheme } from "./src/mermaid-view.ts";`,
    resolveDir: fileURLToPath(new URL("..", import.meta.url)),
    loader: "ts",
  },
  bundle: true,
  format: "iife",
  globalName: "Md",
  platform: "browser",
  write: false,
  logLevel: "silent",
});
const code = bundled.outputFiles[0].text;
const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
const src = [
  "# 设计",
  "",
  "```mermaid",
  "classDiagram",
  "  class Foo { +bar() void }",
  "  Foo --> Baz",
  "```",
  "",
  "```mermaid",
  "sequenceDiagram",
  "  A->>B: <img src=x onerror=alert(1)>hi",
  "```",
  "",
  "```mermaid",
  "this is not a diagram",
  "```",
  "",
  // mermaid 把 flowchart 的标签当 HTML 放进 <foreignObject>，void 元素按 HTML 写法输出、不带自闭合斜杠：
  // 整段 SVG 当 XML 解析就报 tag mismatch（`Opening and ending tag mismatch: br line 1 and p`）、整张图白丢。
  // D439 当时只覆盖了时序图那一类（标签走 <text>，没有 HTML）。
  "```mermaid",
  "flowchart LR",
  '  A["第一行<br>第二行"] --> B[好]',
  "```",
  "",
  // 补自闭合时的左界：`<colgroup>` 不能因为前缀像 `<col>` 被改写成 `<colgroup/>`（那样闭合标签失了配对，
  // 第二次解析照样 parsererror、整张图依旧落红字）。
  "```mermaid",
  "flowchart LR",
  '  A["<table><colgroup><col></colgroup><tbody><tr><td>甲</td></tr></tbody></table>"] --> B[好]',
  "```",
  "",
  // 标签是文档内容：`securityLevel: "strict"` 的 DOMPurify 只清事件与 script，`<img src>` / `<video src>` /
  // `<link href>` / `<use href>` 照样放行，而请求是在 mermaid 量标签尺寸时就发了（比 svgNode 早得多）。
  // 所以地址与这些元素都必须在 dompurifyConfig 那一层掐掉：这里钉住「元素不在、正文还在」。
  "```mermaid",
  "flowchart LR",
  '  A["<img src=https://evil.example/p.png>甲"] --> B["<video src=https://evil.example/v.mp4>乙"]',
  '  B --> C["<link rel=stylesheet href=https://evil.example/x.css>丙"]',
  '  C --> D["<use href=https://evil.example/u.svg#i>丁"]',
  "```",
  "",
  "```js",
  "const a = 1;",
  "```",
].join("\n");

// try/finally：evaluate 里最长等 20 秒，中途抛错也要关掉 Chromium，否则 node 不退出、CI 上表现为挂住。
let out;
// 全程拦一遍外链请求：标签里的地址一旦漏到 DOM，这里就会记下来（图里的「不向任意地址发请求」）。
const requests = [];
try {
  const page = await browser.newPage({ locale: "zh-CN" });
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (!/^(data|about|blob):/.test(url)) {
      requests.push(url);
    }
    return route.abort();
  });
  await page.setContent('<!doctype html><html data-theme="mac-light"><body></body></html>');
  await page.addScriptTag({ content: code });

  out = await page.evaluate(async (src) => {
    const doc = document.createElement("article");
    doc.append(globalThis.Md.renderMarkdown(src, { doc: true }));
    document.body.append(doc);
    const chat = document.createElement("div");
    chat.append(globalThis.Md.renderMarkdown("```mermaid\ngraph TD\n A-->B\n```"));
    document.body.append(chat);
    const chatOpen = document.createElement("div");
    chatOpen.append(globalThis.Md.renderMarkdown("```mermaid\ngraph TD\n A-->B"));
    document.body.append(chatOpen);
    const end = Date.now() + 20000;
    while (Date.now() < end && document.querySelector('.md-mermaid[data-state="pending"]'))
      await new Promise((r) => setTimeout(r, 100));
    const boxes = [...doc.querySelectorAll(".md-mermaid")];
    const chatBox = chat.querySelector(".md-mermaid");
    chatBox?.querySelector(".md-mermaid-fig")?.click();
    const modal = document.querySelector(".md-mermaid-modal");
    const modalControls = modal?.querySelectorAll(".md-mermaid-ctl").length ?? 0;
    modal?.querySelector(".md-mermaid-close")?.click();
    await new Promise((r) => setTimeout(r, 250));
    return {
      states: boxes.map((b) => b.dataset.state),
      pending: boxes.filter((b) => b.dataset.state === "pending").length,
      svgs: boxes.map((b) => b.querySelectorAll(".md-mermaid-fig > svg").length),
      classText: boxes[0]?.querySelector(".md-mermaid-fig")?.textContent ?? "",
      svgWidth: boxes[0]?.querySelector(".md-mermaid-fig > svg")?.getAttribute("width") ?? null,
      svgViewBox: boxes[0]?.querySelector(".md-mermaid-fig > svg")?.viewBox?.baseVal?.width ?? null,
      seqHasImg: boxes[1]?.querySelectorAll("img").length ?? -1,
      seqHasOnerror: boxes[1]?.querySelectorAll("[onerror]").length ?? -1,
      seqText: boxes[1]?.textContent ?? "",
      errPre: boxes[2]?.querySelector("pre")?.textContent ?? "",
      errMsg: boxes[2]?.querySelector(".md-mermaid-err")?.textContent ?? "",
      flowState: boxes[3]?.dataset.state ?? null,
      flowSvgNs: boxes[3]?.querySelector("svg")?.namespaceURI ?? null,
      flowHasOnerror: boxes[3]?.querySelectorAll("[onerror]").length ?? -1,
      flowHasScript: boxes[3]?.querySelectorAll("script").length ?? -1,
      flowBr: boxes[3]?.querySelectorAll("br").length ?? -1,
      flowText: boxes[3]?.textContent ?? "",
      tableState: boxes[4]?.dataset.state ?? null,
      tableColgroup: boxes[4]?.querySelectorAll("colgroup").length ?? -1,
      tableText: boxes[4]?.textContent ?? "",
      urlState: boxes[5]?.dataset.state ?? null,
      urlFetchy:
        boxes[5]?.querySelectorAll("img, video, audio, source, track, iframe, embed, object, link, use, image")
          .length ?? -1,
      urlAnySrc: boxes[5]?.querySelectorAll("[src], [srcset], [poster], [data]").length ?? -1,
      urlText: boxes[5]?.textContent ?? "",
      jsPre: doc.querySelectorAll(":scope > .md-code > pre").length,
      chatMermaid: chat.querySelectorAll('.md-mermaid[data-state="ok"] .md-mermaid-fig > svg').length,
      chatTools: chatBox?.querySelectorAll(".md-mermaid-tool").length ?? 0,
      chatOpenMermaid: chatOpen.querySelectorAll(".md-mermaid").length,
      chatOpenPre: chatOpen.querySelectorAll("pre").length,
      modalOpened: Boolean(modal),
      modalControls,
      modalClosedAfterClick: !document.querySelector(".md-mermaid-modal"),
      strayTemp: document.querySelectorAll('body > [id^="dmd-mermaid-"]').length,
      themes: [
        globalThis.Md.mermaidTheme("mac-light"),
        globalThis.Md.mermaidTheme("mac-dark"),
        globalThis.Md.mermaidTheme(undefined),
      ],
    };
  }, src);
} finally {
  await browser.close();
}

assert.equal(out.pending, 0, "20 秒内没有图还停在 pending（渲染卡住时先看这条）");
assert.deepEqual(out.states, ["ok", "ok", "error", "ok", "ok", "ok"], "五张合法图渲染成功、坏图标成 error");
assert.deepEqual(out.svgs, [1, 1, 0, 1, 1, 1], "成功的块里是一张 svg，失败的块里没有");
assert.ok(out.classText.includes("Foo") && out.classText.includes("bar()"), "类图里有类名和方法名");
assert.ok(
  out.svgViewBox > 0 && Number(out.svgWidth) === Math.ceil(out.svgViewBox),
  "svg 按 viewBox 原始宽铺开（不是 width=100%，宽图靠横向滚动）",
);
assert.equal(out.seqHasImg, 0, "strict 模式下标签里的 <img> 被清掉");
assert.equal(out.seqHasOnerror, 0, "没有带 onerror 属性的元素进入页面");
assert.ok(out.seqText.includes("hi"), "清掉标签后正文还在");
assert.equal(out.errPre, "this is not a diagram", "坏图保留源码");
assert.match(out.errMsg, /^Mermaid 图渲染失败：/, "坏图下面写失败原因");
assert.equal(out.flowState, "ok", "flowchart 标签里的 <br> 不能让整张图失败（XML 解析前先补 void 标签的自闭合）");
assert.equal(out.flowSvgNs, "http://www.w3.org/2000/svg", "兜底解析出来的还是 SVG 命名空间，不是 HTML 里的一个块");
assert.equal(out.flowHasOnerror, 0, "标签里的事件属性被 strict 清掉");
assert.equal(out.flowHasScript, 0, "没有 script 进页面");
assert.equal(out.flowBr, 1, "标签里的 <br> 本身留着（换行是图的正常排版，不能靠删掉它绕过解析失败）");
assert.ok(out.flowText.includes("第一行") && out.flowText.includes("第二行"), "br 两边的字都在");
assert.equal(out.tableState, "ok", "标签里的 <colgroup> 不能被当成 <col> 改写成自闭合");
assert.equal(out.tableColgroup, 1, "colgroup 整块还在");
assert.ok(out.tableText.includes("甲"), "表格里的字还在");
assert.equal(out.urlState, "ok", "标签里带外链地址也不能让整张图失败");
assert.equal(out.urlFetchy, 0, "会发请求的元素（img/video/link/use…）不在输出里：地址在 DOMPurify 那层就被拒了");
assert.equal(out.urlAnySrc, 0, "没有任何 src/srcset/poster/data 属性留在图里");
// `<video>` 这类容器被整只删掉时，DOMPurify 连它里面的字一起删（`<video …>乙` → 空）：可接受，
// 比留一个 300×150 的空白框好。剩下三个节点的正文必须还在。
assert.ok(
  ["甲", "丙", "丁"].every((t) => out.urlText.includes(t)),
  "禁掉标签后，标签外的正文还在（image/link/use 那几个节点的字）",
);
assert.deepEqual(requests, [], "整个渲染过程零外链请求（请求发生在 mermaid 量标签尺寸时，比 svgNode 早得多）");
assert.equal(out.jsPre, 1, "普通代码块不受影响");
assert.equal(out.chatMermaid, 1, "聊天模式里已闭合的 mermaid 围栏直接画成图");
assert.equal(out.chatTools, 3, "图卡右上角有放大 / 源码 / 复制三个工具按钮");
assert.equal(out.chatOpenMermaid, 0, "流式未闭合的 mermaid 围栏不提前渲染");
assert.equal(out.chatOpenPre, 1, "流式未闭合的 mermaid 围栏保持代码块");
assert.equal(out.modalOpened, true, "点击图卡打开全屏交互查看器");
assert.ok(out.modalControls >= 9, "全屏查看器含复制/关闭/十字平移(5)/放大/缩小控件");
assert.equal(out.modalClosedAfterClick, true, "点关闭按钮能退出全屏查看器");
assert.equal(out.strayTemp, 0, "mermaid 的临时节点没有留在 body 里");
assert.deepEqual(out.themes, ["default", "dark", "dark"], "浅色主题用 default，其余用 dark");
console.log("mermaid-browser: ok", out.states);
