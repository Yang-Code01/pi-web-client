/**
 * 自动评审修复轮的回执切分（`web/src/receipt.ts`，D462 补记）。
 *
 * 对话里那条回复以前就是一整块原始 JSON；现在页面把「人话小结」照常排开、
 * 把回执折成一张卡。切错了的两种代价都很难看：把普通回答里的 JSON 示例折走，
 * 或者老会话里那条纯 JSON 没被认出来、又摊回一大坨。
 *
 *   node --experimental-strip-types web/tests/receipt-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { asReceipt, normVerdict, receiptIn, streamingProse } from "../src/receipt.ts";

const receipt = {
  verdicts: [
    { path: "a.ts", line: 849, verdict: "fixed", why: "缓存类型改成可空" },
    { path: "b.ts", line: 0, verdict: "false positive", why: "这条不成立" },
    { path: "c.ts", line: 12, verdict: "不改", why: "留到下一轮" },
  ],
  note: "改了 a，判掉 b，c 下一轮",
};

test("围栏写法：小结留作正文，回执从正文里摘掉", () => {
  const text = [
    "第 3 轮 3 条意见都核实了：a 已修，b 误报，c 留到下一轮。",
    "",
    "```json",
    JSON.stringify(receipt),
    "```",
    "",
  ].join("\n");
  const cut = receiptIn(text);
  assert.ok(cut);
  assert.equal(cut.prose.includes('"verdicts"'), false, "正文里不该留着回执");
  assert.equal(cut.receipt.fixed, 1);
  assert.equal(cut.receipt.fp, 1);
  assert.equal(cut.receipt.wont, 1);
  assert.equal(cut.receipt.items.length, 3);
  assert.equal(cut.receipt.note, receipt.note);
  assert.match(cut.receipt.raw, /\n {2}"verdicts"/, "原文是格式化过的 JSON");
});

test("老会话：整条就是一个 JSON，正文为空", () => {
  const cut = receiptIn(JSON.stringify(receipt));
  assert.ok(cut);
  assert.equal(cut.prose, "");
  assert.equal(cut.receipt.items.length, 3);
});

test("没有围栏、JSON 贴在最后：前面的小结仍然留下", () => {
  const cut = receiptIn(`小结：都处理了。\n${JSON.stringify(receipt)}`);
  assert.ok(cut);
  assert.equal(cut.prose, "小结：都处理了。");
  assert.equal(cut.receipt.fixed, 1);
});

test("围栏后面还有话：不摘（回执必须落在末尾，免得把示例折走）", () => {
  const cut = receiptIn(`小结在这里。\n\`\`\`json\n${JSON.stringify(receipt)}\n\`\`\`\n提交 cedea8a 已推送。`);
  assert.equal(cut, null);
});

test("正文中间的示例回执块不折", () => {
  const text = [`回执长这样：`, "```json", JSON.stringify(receipt), "```", "按这个格式写就行。"].join("\n");
  assert.equal(receiptIn(text), null);
});

test("普通回答里的 JSON 示例不折：没有 verdicts / 已知判定", () => {
  assert.equal(receiptIn('配置长这样：\n```json\n{"theme":"dark","size":14}\n```'), null);
  assert.equal(receiptIn('{"a":1}'), null);
  assert.equal(receiptIn("就是一段人话，没有回执"), null);
  assert.equal(receiptIn(""), null);
  // 工具入参示例里的 path 不该被当成判定（桥端 parseVerdict 也会丢掉没有 verdict 的条目）
  assert.equal(receiptIn('调用长这样：\n```json\n{"items":[{"path":"a.ts","line":3}]}\n```'), null);
  assert.equal(receiptIn('{"items":[{"path":"a.ts","line":3}]}'), null);
});

test("只有 path 没有 verdict 的条目丢掉，不影响同一条回复里的真判定", () => {
  const cut = receiptIn(
    JSON.stringify({
      items: [
        { path: "a.ts", line: 3 },
        { path: "b.ts", verdict: "fixed" },
      ],
    }),
  );
  assert.ok(cut);
  assert.equal(cut.receipt.items.length, 1);
  assert.equal(cut.receipt.items[0].path, "b.ts");
});

test("findings 写法与桥端 verdictList 取同一批键", () => {
  const cut = receiptIn(JSON.stringify({ findings: [{ path: "a.ts", verdict: "fixed" }] }));
  assert.ok(cut);
  assert.equal(cut.receipt.fixed, 1);
  assert.equal(cut.receipt.items.length, 1);
});

test("空 verdicts 不遮住 items / findings", () => {
  const viaItems = receiptIn(JSON.stringify({ verdicts: [], items: [{ path: "a.ts", verdict: "fixed" }] }));
  assert.ok(viaItems);
  assert.equal(viaItems.receipt.fixed, 1);
  const viaFindings = receiptIn(
    JSON.stringify({ verdicts: [], items: [], findings: [{ path: "b.ts", verdict: "wontfix" }] }),
  );
  assert.ok(viaFindings);
  assert.equal(viaFindings.receipt.wont, 1);
});

test("verdicts 映射与 items 同时出现时按桥端优先级取 items", () => {
  const cut = receiptIn(
    JSON.stringify({
      verdicts: { 0: { path: "a.ts", verdict: "fixed" } },
      items: [{ path: "b.ts", verdict: "wontfix" }],
    }),
  );
  assert.ok(cut);
  assert.equal(cut.receipt.wont, 1);
  assert.equal(cut.receipt.fixed, 0);
});

test("why / note 里带代码围栏也能折：围栏收尾取最后一个", () => {
  const receipt = {
    verdicts: [{ path: "a.ts", verdict: "fixed", why: "改成：\n```ts\nconst a = 1;\n```\n这样" }],
    note: "说明里带 ```",
  };
  const cut = receiptIn(`小结。\n\`\`\`json\n${JSON.stringify(receipt)}\n\`\`\``);
  assert.ok(cut);
  assert.equal(cut.prose, "小结。");
  assert.equal(cut.receipt.fixed, 1);
  assert.ok(cut.receipt.items[0].why.includes("```ts"));
});

test("正文里落单的 { / [ 不影响尾扫", () => {
  const cut = receiptIn(
    `把 \`{\` 补上，看 [1 这里的说明\n${JSON.stringify({ verdicts: [{ path: "a.ts", verdict: "fixed" }] })}`,
  );
  assert.ok(cut);
  assert.equal(cut.receipt.fixed, 1);
  assert.ok(cut.prose.includes("补上"));
});

test("verdicts 写成对象映射也认；只有 path 没有 verdict 的条目不收", () => {
  const cut = receiptIn(
    JSON.stringify({ verdicts: { 0: { verdict: "fixed", why: "改了" }, 1: { path: "b.ts", why: "没写判定" } } }),
  );
  assert.ok(cut);
  assert.equal(cut.receipt.items.length, 1);
  assert.equal(cut.receipt.fixed, 1);
});

test("items 写法与宽松判定词", () => {
  const cut = receiptIn(
    JSON.stringify({
      items: [
        { path: "a.ts", verdict: "FP" },
        { path: "b.ts", verdict: "done" },
      ],
    }),
  );
  assert.ok(cut);
  assert.equal(cut.receipt.fp, 1);
  assert.equal(cut.receipt.fixed, 1);
  assert.equal(normVerdict("false_positive"), "false-positive");
  assert.equal(normVerdict("WONT FIX"), "wontfix");
  assert.equal(normVerdict("随便"), "");
});

test("顶层数组（老会话整条就是数组）也认，与桥端 verdictList 一致", () => {
  const bare = receiptIn(JSON.stringify(receipt.verdicts));
  assert.ok(bare);
  assert.equal(bare.prose, "");
  assert.equal(bare.receipt.items.length, 3);
  assert.equal(bare.receipt.fp, 1);
  const fenced = receiptIn(`小结。\n\`\`\`json\n${JSON.stringify(receipt.verdicts)}\n\`\`\``);
  assert.ok(fenced);
  assert.equal(fenced.prose, "小结。");
  assert.equal(fenced.receipt.fixed, 1);
  // 无围栏、正文 + 换行 + 裸数组：尾扫也得认 `[`，否则原始 JSON 又会摊出来
  const tailed = receiptIn(`小结。\n${JSON.stringify([{ path: "a.ts", verdict: "fixed", why: "含 ] 的说明" }])}`);
  assert.ok(tailed);
  assert.equal(tailed.prose, "小结。");
  assert.equal(tailed.receipt.fixed, 1);
  assert.equal(tailed.receipt.items[0].why, "含 ] 的说明");
});

test("正文里有落单的半角引号也不影响尾扫（引号只在 JSON 里算字符串边界）", () => {
  const cut = receiptIn(
    `结论是"修了\n${JSON.stringify({ verdicts: [{ path: "a.ts", verdict: "fixed", why: "没动别处" }] })}`,
  );
  assert.ok(cut);
  assert.equal(cut.prose, '结论是"修了');
  assert.equal(cut.receipt.fixed, 1);
});

test("条目很多（超过旧窗口 40）时尾扫也认得出外层括号", () => {
  const many = Array.from({ length: 60 }, (_, i) => ({ path: `f${i}.ts`, verdict: "fixed", why: `第 ${i} 条` }));
  const cut = receiptIn(`小结。\n${JSON.stringify({ verdicts: many })}`);
  assert.ok(cut);
  assert.equal(cut.prose, "小结。");
  assert.equal(cut.receipt.items.length, 60);
});

test("why 以 ``` 结尾也不会把收尾围栏认成字符串里的反引号", () => {
  const receipt = { verdicts: [{ path: "a.ts", verdict: "fixed", why: "a```" }], note: "带 ```" };
  const cut = receiptIn(`小结。\n\`\`\`json\n${JSON.stringify(receipt)}\n\`\`\``);
  assert.ok(cut);
  assert.equal(cut.prose, "小结。");
  assert.equal(cut.receipt.fixed, 1);
});

test("CRLF 换行的围栏也认", () => {
  const receipt = { verdicts: [{ path: "a.ts", verdict: "fixed" }] };
  const cut = receiptIn(`小结。\r\n\`\`\`json\r\n${JSON.stringify(receipt, null, 2).replace(/\n/g, "\r\n")}\r\n\`\`\``);
  assert.ok(cut);
  assert.equal(cut.prose, "小结。");
  assert.equal(cut.receipt.fixed, 1);
});

test("字符串里带花括号也不配错：按 JSON 的字符串规则扫", () => {
  const tricky = { verdicts: [{ path: "a.ts", verdict: "fixed", why: "把 `{a:1}` 换成对象" }], note: "含 } 的说明" };
  const cut = receiptIn(`说明。\n\`\`\`json\n${JSON.stringify(tricky)}\n\`\`\``);
  assert.ok(cut);
  assert.equal(cut.receipt.items[0].why, "把 `{a:1}` 换成对象");
});

// 无围栏那条路走的是 bridge/src/review-verdicts.ts 的 topLevelJsonRanges（不是 JSON.parse），
// 单独喂一份带括号与转义的尾随 JSON，否则「按 JSON 的字符串规则扫」这句只测到了 JSON.parse。
test("无围栏尾随 JSON：尾扫不把字符串里的 } 当结尾", () => {
  const tricky = {
    verdicts: [{ path: "a.ts", verdict: "fixed", why: '含 "引号" 与 } 的说明' }],
    note: "结尾带 { 的说明",
  };
  const cut = receiptIn(`说明。\n${JSON.stringify(tricky)}`);
  assert.ok(cut);
  assert.equal(cut.prose, "说明。");
  assert.equal(cut.receipt.items[0].why, '含 "引号" 与 } 的说明');
  assert.equal(cut.receipt.note, "结尾带 { 的说明");
});

test("无围栏：正文先贴形似回执的示例、真正的回执在后，取最后一份", () => {
  const example = JSON.stringify({ verdicts: [{ path: "example.ts", verdict: "fixed" }], note: "示例" });
  const real = JSON.stringify({ verdicts: [{ path: "real.ts", verdict: "fixed" }], note: "真的" });
  const cut = receiptIn(`照着这个格式：${example}\n本轮：${real}`);
  assert.ok(cut);
  assert.equal(cut.receipt.items[0].path, "real.ts");
  assert.equal(cut.receipt.note, "真的");
});

test("流式：前面贴 [1,2] 示例时别把回执之前的正文一起藏", () => {
  const src = '小结。\n先看 [1,2] 这个坐标\n{"verdicts":[{"path":"a.ts","verdict":"fixed"';
  assert.equal(streamingProse(src), "小结。\n先看 [1,2] 这个坐标");
});

test("围栏漏了收尾 ```：开口那行不留在正文里渲染成空代码块", () => {
  const body = JSON.stringify({ verdicts: [{ path: "a.ts", verdict: "fixed" }] });
  const cut = receiptIn(`小结。\n\`\`\`json\n${body}`);
  assert.ok(cut);
  assert.equal(cut.prose, "小结。");
});

test("无围栏：回执后面还接一句不折（与桥端同一口径）", () => {
  const body = JSON.stringify({ verdicts: [{ path: "a.ts", verdict: "fixed" }] });
  assert.equal(receiptIn(`小结。\n${body}\n就这样。`), null);
});

test("asReceipt 直接喂非对象 / 空数组一律 null；非空顶层数组算回执", () => {
  assert.equal(asReceipt(null), null);
  assert.equal(asReceipt([]), null);
  assert.equal(asReceipt({ verdicts: [] }), null);
  assert.equal(asReceipt({ verdicts: [{ why: "只有理由" }] }), null);
  const arr = asReceipt([{ path: "a.ts", verdict: "fixed" }]);
  assert.ok(arr);
  assert.equal(arr.items.length, 1);
  assert.equal(arr.note, "");
});

// 页面与桥共用 bridge/src/review-verdicts.ts 的同一份实现，所以不再和桥端逐值对比
// （两侧引同一个函数，断言恒为真）。这里改成固定词表：新增一种写法时这条表也要跟着补。
test("判定词表：每种写法都归到对应三类", () => {
  const table = {
    fixed: ["fixed", "FIXED", "fix", "done", "yes", "修了", "已修", "  Fixed  "],
    "false-positive": ["false positive", "false_positive", "FP", "invalid", "no", "误报"],
    wontfix: ["wontfix", "WONT FIX", "wont-fix", "won't fix", "won’t fix", "skip", "later", "不改", "不值得改"],
  };
  for (const [kind, words] of Object.entries(table)) {
    for (const w of words) assert.equal(normVerdict(w), kind, JSON.stringify(w));
  }
  assert.equal(normVerdict("随便"), "");
  assert.equal(normVerdict(""), "");
});

// 流式期间（delta 逐段追加）：回执围栏一出现就只画小结，别让原始 JSON 一点点摊出来。
test("streamingProse：正在写的回执先藏起来，只留小结", () => {
  const partial = '改了 3 处。\n```json\n{"verdicts":[{"path":"a.ts","line":3,"verdict":"fix';
  assert.equal(streamingProse(partial), "改了 3 处。");
  const done = '改了 3 处。\n```json\n{"verdicts":[{"path":"a.ts","verdict":"fixed"}]}\n```';
  assert.equal(streamingProse(done), "改了 3 处。");
  const arr = '说明。\n```json\n[{"path":"a.ts","verdict":"fixed"}]';
  assert.equal(streamingProse(arr), "说明。");
});

test("streamingProse：回执已收尾（闭合围栏后还有换行）仍只画小结", () => {
  // 收尾的 ``` 也满足开口样式；只取最后一个开口时 body 为空，函数会误判成「不是回执」。
  const done = '改了 3 处。\n```json\n{"verdicts":[{"path":"a.ts","verdict":"fixed"}]}\n```\n';
  assert.equal(streamingProse(done), "改了 3 处。");
});

test("streamingProse：正文中间已闭合的回执示例后面还接话时不藏", () => {
  const text = '格式长这样：\n```json\n{"verdicts":[{"path":"a.ts","verdict":"fixed"}]}\n```\n按这个写就行';
  assert.equal(streamingProse(text), null);
});

test("receiptIn：与小结同一行的 ```json 不算围栏（桥端也只认行首）", () => {
  const text = '小结 ```json\n{"verdicts":[{"path":"a.ts","verdict":"fixed"}]}\n```';
  assert.equal(receiptIn(text), null);
});

test("streamingProse：键序不是 first / 前面带冒号的裸回执也先藏", () => {
  assert.equal(streamingProse('Receipt: {"verdicts":[{"path":"a.ts","verdict":"fixed"}]}'), "Receipt:");
  assert.equal(streamingProse('Done. {"note":"ok","verdicts":[{"path":"b.ts","verdict":"fixed"}]}'), "Done.");
  assert.equal(streamingProse('Done. [{"verdict":"fixed","path":"c.ts"}]'), "Done.");
});

test("streamingProse：正文中间引的裸回执示例后面还接话时不藏", () => {
  const text = '示例：\n{"verdicts":[{"path":"a.ts"}]}\n这段是解释，不是回执';
  assert.equal(streamingProse(text), null);
});

test("streamingProse：普通代码块 / 还没到围栏的正文照旧实时显示", () => {
  assert.equal(streamingProse("看看这个：\n```ts\nconst x = 1;\n```"), null);
  assert.equal(streamingProse("正在改 web/src/chat.ts"), null);
  assert.equal(streamingProse('```json\n{"foo":1}\n```'), null);
});

// 键名别名与桥端 parseVerdict 对齐：模型写 file/startLine 时卡片也得有位置。
test("asReceipt：认 file / startLine / start_line / reason / note 别名", () => {
  const a = asReceipt({ verdicts: [{ file: "a.ts", startLine: 7, verdict: "fixed", reason: "改了" }] });
  assert.ok(a);
  assert.equal(a.items[0].path, "a.ts");
  assert.equal(a.items[0].line, 7);
  assert.equal(a.items[0].why, "改了");
  const b = asReceipt({ items: [{ file: "b.ts", start_line: "9", verdict: "wontfix", note: "不改" }] });
  assert.ok(b);
  assert.equal(b.items[0].path, "b.ts");
  assert.equal(b.items[0].line, 9);
  assert.equal(b.items[0].why, "不改");
});

test("streamingProse：裸 JSON（老会话写法）也先藏，只留小结", () => {
  assert.equal(streamingProse('说明。{"verdicts":[{"path":"a.ts","verdict":"fix'), "说明。");
  assert.equal(streamingProse('[{"path":"a.ts","verdict":"fixed"}]'), "");
  assert.equal(streamingProse('配置：{"theme":"dark"}'), null);
});
