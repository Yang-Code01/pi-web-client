/**
 * 自写 SVG 的安全线（#866）：模型画的图是不可信内容，进 DOM 之前先过这一层。
 *
 * 这一层**不碰 document**（先做字符串 / 结构层的净化，挂节点是最后一步）：于是它能在 node 里单测，
 * 也就能保证「同一个输入永远同一个输出」——安全线要是靠 DOM 的怪脾气，就没法证明它真的清干净了。
 *
 * 要它守住的四件事（与 `docs/PLAN-learning.md` §8.3 一一对应）：
 * ① 脚本 / 样式表 / 外链图 / 内嵌 HTML / 链接元素整段删掉；② 事件属性与外部引用删掉，
 * 行内 `style` 只留四个画图属性；③ 每张图的 id 加命名空间并改写引用（两张都叫 `arrow` 不许串）；
 * ④ 没有 `viewBox` 或超过 12KB 的直接拒，返回一句人话。
 *
 *   node --experimental-strip-types web/tests/learning-agent-svg-unit.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";

const { prepareSvg, readCss } = await import("../src/learning/agent-svg.ts");

const svg = (inner, attrs = 'viewBox="0 0 720 300"') => `<svg ${attrs}>${inner}</svg>`;

test("干净的一张图：原样留下，能量出 viewBox 的宽", () => {
  const out = prepareSvg(svg('<rect x="1" y="2" width="30" height="10" fill="var(--ink)"/>'), "d1");
  assert.equal(out.ok, true);
  assert.equal(out.width, 720);
  assert.match(out.markup, /<rect /);
  // XML 大小写敏感：`viewBox` 被写成 `viewbox` 的话浏览器就不认这个画布了。
  assert.match(out.markup, /viewBox="0 0 720 300"/);
  // `var()` 只在 CSS 语境里解释得开：presentation attribute 里写它就是 black（用户报过整张图发黑）。
  assert.match(out.markup, /style="fill:var\(--ink\)"/);
  assert.doesNotMatch(out.markup, /fill="var\(--ink\)"/);
});

test("带 var() 的几个属性并成一条 style；外链 url() 仍不留", () => {
  const out = prepareSvg(
    svg('<rect fill="var(--surface)" stroke="var(--border)" stroke-width="1.5" style="opacity:.9"/>'),
    "d3",
  );
  assert.equal(out.ok, true);
  assert.match(out.markup, /stroke-width="1\.5"/);
  assert.match(out.markup, /style="fill:var\(--surface\);stroke:var\(--border\);opacity:\.9"/);
  const evil = prepareSvg(svg('<rect fill="url(https://evil/x.svg#a)"/>'), "d3");
  assert.doesNotMatch(evil.markup, /evil/);
});

test("脚本整段删掉；样式表只抄规则、markup 里没有 <style>", () => {
  const out = prepareSvg(svg("<script>alert(1)</script><style>rect{fill:red}</style><g/>"), "d1");
  assert.equal(out.ok, true);
  assert.doesNotMatch(out.markup, /script|alert|style|<g[^>]*fill/i);
  assert.match(out.markup, /<g\/?>/);
  // 规则本身留着（挂节点时逐条搬成行内样式），但原文不进 DOM。
  assert.match(out.css, /rect\s*\{\s*fill:\s*red/);
});

test("类名留着、样式表里的类选择器能对上（模型爱用「类 + style」画填充色）", () => {
  const out = prepareSvg(
    svg('<style>.card{fill:#eef;stroke:#8aa4e8}</style><rect class="card" width="10" height="10"/>'),
    "d2",
  );
  assert.equal(out.ok, true);
  assert.match(out.markup, /class="card"/);
  assert.match(out.css, /\.card/);
  // 样式表里的值不许带外链。
  const urly = prepareSvg(svg("<style>rect{fill:url(https://evil/x.svg#a)}</style><rect/>"), "d2");
  assert.equal(readCss(urly.css).length, 0);
});

test("样式表：只认画图属性，位置 / 动画 / 外链整条丢", () => {
  const rules = readCss(
    "@import url(https://evil/x.css);" +
      ".a,.b{fill:var(--ink);position:fixed;animation:x 1s}" +
      "@media print{.c{fill:red}}" +
      ".d{stroke:url(https://evil/x.svg#p);opacity:.5}",
  );
  const decls = rules.flatMap((rule) => rule.decls);
  assert.deepEqual(
    decls.map(([name]) => name),
    ["fill", "opacity"],
  );
  assert.deepEqual(
    rules.map((rule) => rule.selectors),
    [[".a", ".b"], [".d"]],
  );
});

test("外链图、内嵌 HTML 删掉；链接元素拆掉但里面的字留着", () => {
  const out = prepareSvg(
    svg(
      '<image href="https://evil/x.png"/><foreignObject><b>x</b></foreignObject><a href="https://evil"><text>图上那句</text></a>',
    ),
    "d1",
  );
  assert.equal(out.ok, true);
  assert.doesNotMatch(out.markup, /image|foreignObject|evil/i);
  // `/<a /` 漏掉无属性的 `<a>`：那样开标签留在串里、关标签被拆掉，markup 不平衡，整张图挂不上。
  assert.doesNotMatch(out.markup, /<\/?a[\s>/]/, "链接元素本身不留下");
  assert.match(out.markup, /<text>图上那句<\/text>/, "但它包着的字要留着");
});

test("渐变 / 图案的坐标系属性留着（丢了就退回 objectBoundingBox，图画错位）", () => {
  const out = prepareSvg(
    svg(
      '<defs><linearGradient id="g" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="10" y2="0" spreadMethod="pad"><stop offset="0" stop-color="var(--ink)"/></linearGradient><pattern id="p" patternUnits="userSpaceOnUse" width="4" height="4"><rect width="1" height="1"/></pattern><mask id="m" maskUnits="userSpaceOnUse"><rect width="9" height="9"/></mask></defs><rect width="10" height="10" fill="url(#g)"/>',
    ),
    "d1",
  );
  assert.equal(out.ok, true, out.ok ? "" : out.reason);
  assert.match(out.markup, /gradientUnits="userSpaceOnUse"/);
  assert.match(out.markup, /spreadMethod="pad"/);
  assert.match(out.markup, /patternUnits="userSpaceOnUse"/);
  assert.match(out.markup, /maskUnits="userSpaceOnUse"/);
});

test("事件属性一个不留", () => {
  const out = prepareSvg(svg('<g onclick="steal()" onload="x()" onbegin="y()"><rect width="4" height="4"/></g>'), "d1");
  assert.equal(out.ok, true);
  assert.doesNotMatch(out.markup, /onclick|onload|onbegin|steal|\(\)/);
});

test("外部引用删掉、内部引用保留并改写；`<use>` 指向外链时只丢属性", () => {
  const out = prepareSvg(svg('<use xlink:href="https://evil/x.svg#a"/><use href="#arrow"/><marker id="arrow"/>'), "d7");
  assert.equal(out.ok, true);
  assert.doesNotMatch(out.markup, /evil/);
  assert.match(out.markup, /href="#d7-arrow"/);
  assert.match(out.markup, /id="d7-arrow"/);
});

test("行内 style 只留 fill / stroke / stroke-width / opacity", () => {
  const out = prepareSvg(svg('<rect style="fill:var(--ink);stroke:var(--rule);position:fixed;opacity:.5;x:1"/>'), "d1");
  assert.equal(out.ok, true);
  assert.match(out.markup, /fill:var\(--ink\)/);
  assert.match(out.markup, /stroke:var\(--rule\)/);
  assert.match(out.markup, /opacity:\.5|opacity:0\.5/);
  assert.doesNotMatch(out.markup, /position|fixed|;x:1/);
});

test("两张都叫 arrow 的图各用各的命名空间，引用不会串", () => {
  const one = '<marker id="arrow"/><path marker-end="url(#arrow)"/>';
  const a = prepareSvg(svg(one), "d1");
  const b = prepareSvg(svg(one), "d2");
  assert.equal(a.ok && b.ok, true);
  assert.match(a.markup, /id="d1-arrow"/);
  assert.match(a.markup, /url\(#d1-arrow\)/);
  assert.match(b.markup, /id="d2-arrow"/);
  assert.match(b.markup, /url\(#d2-arrow\)/);
  assert.doesNotMatch(a.markup, /d2-arrow/);
});

test("根节点上的 width / height 去掉（尺寸由 viewBox 决定），矩形自己的宽高留着", () => {
  const out = prepareSvg(
    svg('<rect width="30" height="10"/>', 'viewBox="0 0 720 300" width="1200" height="500"'),
    "d1",
  );
  assert.equal(out.ok, true);
  const root = out.markup.slice(0, out.markup.indexOf(">") + 1);
  assert.doesNotMatch(root, /width=|height=/);
  assert.match(out.markup, /<rect width="30" height="10"/);
});

test("没有 viewBox：拒，并说清为什么", () => {
  const out = prepareSvg("<svg><rect width='3' height='3'/></svg>", "d1");
  assert.equal(out.ok, false);
  assert.match(out.reason, /viewBox/);
});

test("超过 12KB：拒，并说清是太大了", () => {
  const big = svg(`<path d="${"M0 0 L1 1 ".repeat(1400)}"/>`);
  assert.ok(big.length > 12 * 1024, "夹具本身要够大");
  const out = prepareSvg(big, "d1");
  assert.equal(out.ok, false);
  assert.match(out.reason, /太大/);
});

test("标签没闭合 / 不是 svg：拒，不抛异常", () => {
  for (const bad of ['<svg viewBox="0 0 720 300"><g><rect></svg>', "<div>not svg</div>", ""]) {
    const out = prepareSvg(bad, "d1");
    assert.equal(out.ok, false, bad);
    assert.ok(out.reason.length > 0);
  }
});

test("根上补了 xmlns：不写的模型也照样能被当成 SVG（否则 XML 解析出来是没有 .style 的普通 Element）", () => {
  const bare = prepareSvg('<svg viewBox="0 0 10 10"><rect x="1" y="1" width="5" height="5"/></svg>', "d9");
  assert.equal(bare.ok, true);
  assert.match(bare.markup, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 10 10">/);

  // 模型自己写了一条也不许出现两条（白名单不放 xmlns 进来，我们那条永远只有一个）。
  const says = prepareSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>', "d9");
  assert.equal((says.markup.match(/xmlns=/g) ?? []).length, 1);
});

test("不认识的变量补 currentColor 兜底（深色模式里冒出黑块就是这个）", () => {
  const out = prepareSvg(svg('<rect fill="var(--totally-made-up)"/>'), "d1");
  assert.equal(out.ok, true);
  assert.match(out.markup, /fill:var\(--totally-made-up, currentColor\)/, "不认识的变量要带兜底值");
  // 认识的变量保持原样，别在样式里堆一串 fallback（`--fg` 在 tokens.css 里有别名）。
  const ink = prepareSvg(svg('<rect fill="var(--ink)"/><rect fill="var(--fg)"/>'), "d2");
  assert.match(ink.markup, /fill:var\(--ink\)/);
  assert.match(ink.markup, /fill:var\(--fg\)/);
});
