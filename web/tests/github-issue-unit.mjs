/**
 * issue 预览的前端纯函数（#769）：页签记忆、卡片缓存键、标签折行/配色、交接预填文案。
 * 这一层不碰 DOM：能在这里断言的东西不该靠探针去量像素。
 *
 * Run: node --experimental-strip-types web/tests/github-issue-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  cardCacheKey,
  ghCardLinks,
  ghIssueUrl,
  ghListUrl,
  ghPullUrl,
  GH_TAB_KEY,
  issueLabelsShown,
  issuePrompt,
  labelInk,
  tabFromStored,
} from "../src/github-shared.ts";
// 直接查英文词典里的函数条目：setLang 会写 document，纯函数测试不碰 DOM。
import { en } from "../src/i18n/en.ts";

test("页签记忆：只认 issues，脏值与没存过一律回 PR", () => {
  assert.equal(GH_TAB_KEY, "pi.ghpTab");
  assert.equal(tabFromStored("issues"), "issues");
  assert.equal(tabFromStored("pulls"), "pulls");
  assert.equal(tabFromStored(null), "pulls");
  assert.equal(tabFromStored(""), "pulls");
  assert.equal(tabFromStored("Issue"), "pulls");
});

test("卡片缓存键：同号的 PR 与 issue 各存各的，仓库名不分成大小写", () => {
  assert.notEqual(cardCacheKey("pull", "Acme/Widgets", 12), cardCacheKey("issue", "Acme/Widgets", 12));
  assert.equal(cardCacheKey("issue", "Acme/Widgets", 12), cardCacheKey("issue", "acme/widgets", 12));
});

test("标签折行：只露前 max 颗，余下折成 +N", () => {
  const labels = ["a", "b", "c", "d"].map((name) => ({ name, color: "ededed" }));
  assert.deepEqual(
    issueLabelsShown(labels, 2).shown.map((l) => l.name),
    ["a", "b"],
  );
  assert.equal(issueLabelsShown(labels, 2).more, 2);
  assert.equal(issueLabelsShown(labels, 9).more, 0);
  // 空标签（GitHub 允许 name 为空的脏数据）不该占一颗位置。
  assert.equal(
    issueLabelsShown(
      [
        { name: "", color: "" },
        { name: "x", color: "" },
      ],
      2,
    ).shown.length,
    1,
  );
  assert.equal(issueLabelsShown([], 2).more, 0);
  assert.equal(issueLabelsShown(undefined, 2).shown.length, 0);
});

test("标签字色：深底白字、浅底黑字，颜色不认识就交回主题", () => {
  // GitHub 的 bug 红（深）与经典淡紫（浅）—— 后者配白字实测读不出来，这就是这条要测的原因。
  assert.equal(labelInk("d73a4a"), "#f0f3f6");
  assert.equal(labelInk("d4c5f9"), "#1f2328");
  // 中亮度（亮度 0.33 / 0.40）：白字只有 2.5～2.8:1，黑字能到 5:1 —— 不能按亮度一刀切。
  assert.equal(labelInk("d876e3"), "#1f2328");
  assert.equal(labelInk("e99695"), "#1f2328");
  assert.equal(labelInk("#d73a4a"), "#f0f3f6");
  assert.equal(labelInk(""), "var(--text)");
  assert.equal(labelInk("not-a-color"), "var(--text)");
});

test("交接文案：URL 进正文，且明说先读再打算（不自动动手）", () => {
  const text = issuePrompt("https://github.com/acme/demo/issues/7");
  assert.match(text, /https:\/\/github\.com\/acme\/demo\/issues\/7/);
  assert.match(text, /我确认后再动手/);
});

test("评论数：英文 1 条用单数，其余用复数", () => {
  const entry = en["{p1} 条评论"];
  assert.equal(typeof entry, "function");
  assert.equal(entry({ p1: "1" }), "1 comment");
  assert.equal(entry({ p1: "2" }), "2 comments");
  assert.equal(entry({ p1: 0 }), "0 comments");
});

test("同号的 issue 链接与猜测 PR 卡只画一张（issue 与 PR 共用编号）", () => {
  const issueUrl = "https://github.com/acme/demo/issues/5";
  const pullUrl = "https://github.com/acme/demo/pull/5";
  const issuesOnly = ghCardLinks(`${issueUrl} 以及 PR #5`, "acme/demo", 3);
  assert.deepEqual(
    issuesOnly.map((l) => `${l.kind}:${l.id}`),
    ["issue:5"],
  );
  const pullsOnly = ghCardLinks(`${pullUrl} 以及 PR #5`, "acme/demo", 3);
  assert.deepEqual(
    pullsOnly.map((l) => `${l.kind}:${l.id}`),
    ["pull:5"],
  );
});

test("面板外链的地址拼法集中在一处", () => {
  assert.equal(ghPullUrl("acme/demo", 5), "https://github.com/acme/demo/pull/5");
  assert.equal(ghIssueUrl("acme/demo", 5), "https://github.com/acme/demo/issues/5");
  assert.equal(ghListUrl("acme/demo", "issues"), "https://github.com/acme/demo/issues");
  assert.equal(ghListUrl("acme/demo", "pulls"), "https://github.com/acme/demo/pulls");
});
