/**
 * issue 读数（#769）：issue 页签只列真 issue、`/issues/{n}` 撞上 PR 号要能说出来、
 * 评论拿不到时不许冒充「没有评论」。
 *
 * 用本地假 GitHub（`ctx.upstreamApi` 这个桥内测试缝）打真 HTTP，不碰网络、不碰账号。
 *
 *   node --experimental-strip-types bridge/tests/github-issue.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "pi-gh-issue-")));
// pickAccount / tokenOf 会读状态目录：指到临时目录，别让用例看到这台机器上真的 PAT。
process.env.PI_WEB_STATE = path.join(tmp, "state");
process.env.PI_AGENT_DIR = path.join(tmp, "agent");
fs.mkdirSync(process.env.PI_WEB_STATE, { recursive: true });
fs.mkdirSync(process.env.PI_AGENT_DIR, { recursive: true });

const { getCard, getIssue, getIssues, getPull } = await import("../src/github.ts");

const rows = {
  issue: (n, extra = {}) => ({
    number: n,
    title: `issue ${n}`,
    user: { login: "alice" },
    // 真 GitHub 的颜色带 #：这里必须带，否则「桥去掉 #」那条断言删了实现也照样绿。
    labels: [{ name: "bug", color: "#d73a4a" }],
    comments: 2,
    updated_at: "2026-11-28T10:00:00Z",
    html_url: `https://github.com/acme/demo/issues/${n}`,
    state: "open",
    body: "正文 **粗体**",
    ...extra,
  }),
  pull: (n) => ({
    number: n,
    title: `PR ${n}`,
    user: { login: "bob" },
    labels: [],
    updated_at: "2026-11-29T10:00:00Z",
    html_url: `https://github.com/acme/demo/pull/${n}`,
    draft: false,
    head: { ref: "feat" },
    base: { ref: "main" },
    additions: 3,
    deletions: 1,
    changed_files: 2,
    // `/issues` 里 PR 就长这样：多一个 pull_request 字段。
    pull_request: { url: "https://api.github.com/repos/acme/demo/pulls/8" },
  }),
};

/** 记录每条被请求的路径：断言「PR 号没去读评论」这类事只能看它。 */
const seen = [];
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  seen.push(url.pathname);
  const send = (status, body) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (url.pathname === "/repos/acme/demo/issues") {
    // 只有一个短页（2 条、没有 Link）：判到底，不会再问第二页。
    if (Number(url.searchParams.get("page") ?? 1) > 1) return send(200, []);
    return send(200, [rows.issue(7), rows.pull(8)]);
  }
  if (url.pathname === "/repos/acme/demo/issues/7") return send(200, rows.issue(7));
  if (url.pathname === "/repos/acme/demo/issues/7/comments") {
    return send(200, [
      { user: { login: "carol" }, body: "第一条", created_at: "2026-11-28T11:00:00Z" },
      { user: { login: "dave" }, body: "第二条", created_at: "2026-11-28T12:00:00Z" },
    ]);
  }
  // 评论端点坏了：详情仍要能读，但必须说「没读全」。
  if (url.pathname === "/repos/acme/demo/issues/9") return send(200, rows.issue(9));
  if (url.pathname === "/repos/acme/demo/issues/9/comments") return send(500, { message: "boom" });
  // 一个 PR 比 issue 多得多的大仓库：第一页 100 条全是 PR，issue 在第二页。
  // 末页听 Link 头（上游可能把 per_page 压小），所以这里必须真的回一条 rel="next"。
  if (url.pathname === "/repos/acme/crowded/issues") {
    if (url.searchParams.get("page") === "1") {
      res.writeHead(200, {
        "content-type": "application/json",
        link: '<https://api.github.com/repos/acme/crowded/issues?page=2>; rel="next"',
      });
      res.end(JSON.stringify(Array.from({ length: 100 }, (_, i) => rows.pull(1000 + i))));
      return;
    }
    if (url.searchParams.get("page") === "2") return send(200, [rows.issue(11), rows.pull(1001)]);
    return send(200, []);
  }
  // 一只「永远还有下一页」的仓库：翻到页数上限仍全是 PR，列表必须说没读全。
  if (url.pathname === "/repos/acme/buried/issues") {
    res.writeHead(200, {
      "content-type": "application/json",
      link: `<https://api.github.com/repos/acme/buried/issues?page=${Number(url.searchParams.get("page") ?? 1) + 1}>; rel="next"`,
    });
    res.end(JSON.stringify(Array.from({ length: 100 }, (_, i) => rows.pull(2000 + i))));
    return;
  }
  // 翻到第二页才坏掉的仓库：第一页已经有真 issue，第二页 403（额度用完）。
  if (url.pathname === "/repos/acme/flaky/issues") {
    if (url.searchParams.get("page") === "1") {
      res.writeHead(200, {
        "content-type": "application/json",
        link: '<https://api.github.com/repos/acme/flaky/issues?page=2>; rel="next"',
      });
      res.end(JSON.stringify([rows.issue(21), ...Array.from({ length: 99 }, (_, i) => rows.pull(3000 + i))]));
      return;
    }
    return send(403, { message: "API rate limit exceeded" });
  }
  // 首页一条 issue 都没有（全是 PR）、第二页才撞额度：这不是「首页失败」，不能整单报错。
  if (url.pathname === "/repos/acme/pronly/issues") {
    if (url.searchParams.get("page") === "1") {
      res.writeHead(200, {
        "content-type": "application/json",
        link: '<https://api.github.com/repos/acme/pronly/issues?page=2>; rel="next"',
      });
      res.end(JSON.stringify(Array.from({ length: 100 }, (_, i) => rows.pull(4000 + i))));
      return;
    }
    return send(403, { message: "API rate limit exceeded" });
  }
  // Link 说还有下一页、但下一页是空的：到底了，别再问第三页。
  if (url.pathname === "/repos/acme/hollow/issues") {
    if (url.searchParams.get("page") === "1") {
      res.writeHead(200, {
        "content-type": "application/json",
        link: '<https://api.github.com/repos/acme/hollow/issues?page=2>; rel="next"',
      });
      res.end(JSON.stringify([rows.issue(31), ...Array.from({ length: 99 }, (_, i) => rows.pull(5000 + i))]));
      return;
    }
    return send(200, []);
  }
  // 代理剥掉了 Link：满页（100 条）没给 next，也得自己再问一页。
  if (url.pathname === "/repos/acme/nolink/issues") {
    if (url.searchParams.get("page") === "1")
      return send(
        200,
        Array.from({ length: 100 }, (_, i) => rows.pull(6000 + i)),
      );
    if (url.searchParams.get("page") === "2") return send(200, [rows.issue(41)]);
    return send(200, []);
  }
  // 代理压到 per_page=10 又剥掉 Link，仓里 30 条：凑满 20 条之后还得确认一页，不能假装到底。
  if (url.pathname === "/repos/acme/thirty/issues") {
    const page = Number(url.searchParams.get("page") ?? "1");
    const from = (page - 1) * 10;
    return send(200, page <= 3 ? Array.from({ length: 10 }, (_, i) => rows.issue(800 + from + i)) : []);
  }
  // 只有一页、正好 20 条 issue 又没 Link：凑满 20 条就收工，这不是「没读全」。
  if (url.pathname === "/repos/acme/twenty/issues") {
    return send(
      200,
      url.searchParams.get("page") === "1" ? Array.from({ length: 20 }, (_, i) => rows.issue(700 + i)) : [],
    );
  }
  // 上游把 per_page 压到 10 又剥掉 Link：更小的整数倍也得再问一页。
  if (url.pathname === "/repos/acme/capped10/issues") {
    if (url.searchParams.get("page") === "1")
      return send(
        200,
        Array.from({ length: 10 }, (_, i) => rows.pull(9500 + i)),
      );
    if (url.searchParams.get("page") === "2") return send(200, [rows.issue(61)]);
    return send(200, []);
  }
  // 上游把 per_page 压到 30 又剥掉 Link：短页也不能当末页。
  if (url.pathname === "/repos/acme/capped/issues") {
    if (url.searchParams.get("page") === "1")
      return send(
        200,
        Array.from({ length: 30 }, (_, i) => rows.pull(7000 + i)),
      );
    if (url.searchParams.get("page") === "2") return send(200, [rows.issue(51)]);
    return send(200, []);
  }
  // 正好 20 条真 issue 且 Link 还有下一页：凑满上限提前收工，也是没读全。
  if (url.pathname === "/repos/acme/exact20/issues") {
    res.writeHead(200, {
      "content-type": "application/json",
      link: '<https://api.github.com/repos/acme/exact20/issues?page=2>; rel="next"',
    });
    res.end(JSON.stringify(Array.from({ length: 20 }, (_, i) => rows.issue(200 + i))));
    return;
  }
  // 一页就 25 条真 issue：slice(0,20) 截掉 5 条，也要标没读全。
  if (url.pathname === "/repos/acme/many/issues")
    return send(
      200,
      Array.from({ length: 25 }, (_, i) => rows.issue(100 + i)),
    );
  // Link 绕回读过的页：不能当末页。
  if (url.pathname === "/repos/acme/loop/issues") {
    const page = url.searchParams.get("page");
    const back = page === "1" ? 2 : 1;
    res.writeHead(200, {
      "content-type": "application/json",
      link: `<https://api.github.com/repos/acme/loop/issues?page=${back}>; rel="next"`,
    });
    res.end(JSON.stringify(Array.from({ length: 100 }, (_, i) => rows.pull(9000 + i))));
    return;
  }
  // 每页都像被截断（30 条、无 Link）、3 页预算用完仍是 PR：必须标没读全。
  if (url.pathname === "/repos/acme/cappedfull/issues")
    return send(
      200,
      Array.from({ length: 30 }, (_, i) => rows.pull(8000 + i)),
    );
  // 列表的 page>1 默认是空页（到底）：各用例自己覆盖需要第二页的那些仓库。
  if (/\/repos\/[^/]+\/[^/]+\/issues$/.test(url.pathname) && Number(url.searchParams.get("page") ?? 1) > 1) {
    return send(200, []);
  }
  // 8 号其实是 PR。
  if (url.pathname === "/repos/acme/demo/issues/8") return send(200, { ...rows.issue(8), pull_request: { url: "x" } });
  // PR 详情：三路评论全挂（403），但详情本身要能打开，并明确说评论没取到。
  if (url.pathname === "/repos/acme/comments/pulls/9") return send(200, { ...rows.pull(9), head: { sha: "abc123" } });
  if (url.pathname === "/repos/acme/comments/pulls/9/files") return send(200, []);
  if (/\/repos\/acme\/comments\/commits\/abc123\//.test(url.pathname))
    return send(200, { total_count: 0, check_runs: [], statuses: [] });
  if (/\/repos\/acme\/comments\/(issues|pulls)\/9\/(comments|reviews)$/.test(url.pathname))
    return send(403, { message: "forbidden" });
  return send(404, { message: `no route ${url.pathname}` });
});

let ctx;
before(async () => {
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  ctx = {
    publicReq: false,
    send: () => {},
    byLoopbackToken: () => null,
    upstreamApi: `http://127.0.0.1:${server.address().port}`,
    ghPath: null,
  };
});

after(() => {
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** 跑一个路由处理器，拿它写回去的状态与 JSON。 */
async function call(fn, params) {
  const url = new URL(`http://x/api?${new URLSearchParams({ cwd: process.cwd(), ...params })}`);
  return await new Promise((resolve) => {
    const res = {
      status: 0,
      writeHead(status) {
        this.status = status;
      },
      end(body) {
        resolve({ status: this.status, body: JSON.parse(String(body)) });
      },
    };
    // 路由层平时在 handleGithub 里接住 GithubError；用例里自己接，才能断言状态码。
    Promise.resolve(fn(res, url, ctx)).catch((err) => resolve({ status: err?.status ?? 0, err }));
  });
}

test("issue 列表：GitHub 把 PR 塞进来的那些行要滤掉", async () => {
  const r = await call(getIssues, { repo: "acme/demo" });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.deepEqual(
    r.body.issues.map((i) => i.number),
    [7],
  );
  assert.equal(r.body.issues[0].labels[0].name, "bug");
  // 桥去掉 `#`：页面按 `#${color}` 直接拼，留着会变成 `##d73a4a`。
  assert.equal(r.body.issues[0].labels[0].color, "d73a4a");
});

test("issue 详情：正文、状态、评论都映射成页面认识的名字", async () => {
  const r = await call(getIssue, { repo: "acme/demo", number: "7" });
  assert.equal(r.status, 200);
  assert.equal(r.body.kind, "issue");
  assert.equal(r.body.issue.number, 7);
  assert.equal(r.body.state, "open");
  assert.match(r.body.body, /粗体/);
  assert.deepEqual(
    r.body.comments.map((c) => c.author),
    ["carol", "dave"],
  );
  assert.equal(r.body.commentsTruncated, false);
});

test("issue 号撞上 PR：直接说这是 PR，别当一页残掉的 issue 画", async () => {
  seen.length = 0;
  const r = await call(getIssue, { repo: "acme/demo", number: "8" });
  assert.equal(r.body.kind, "pull");
  assert.equal(r.body.issue, null);
  // 既然是 PR，就不该再去读 issue 评论（那会拿到 PR 时间线里的半份东西）。
  assert.equal(
    seen.some((p) => p.endsWith("/comments")),
    false,
  );
});

test("评论端点坏了：详情照出，但标明没读全", async () => {
  const r = await call(getIssue, { repo: "acme/demo", number: "9" });
  assert.equal(r.body.kind, "issue");
  assert.deepEqual(r.body.comments, []);
  assert.equal(r.body.commentsTruncated, true);
});

test("卡片：kind=issue 读 issue，且与同号 PR 各存各的缓存", async () => {
  const asIssue = await call(getCard, { repo: "acme/demo", number: "7", kind: "issue" });
  assert.equal(asIssue.body.issue.title, "issue 7");
  assert.equal(asIssue.body.pull, undefined);
  const asPull = await call(getCard, { repo: "acme/demo", number: "7" });
  // 7 号没有 PR：卡片取不到就是 404，不能把 issue 的标题贴上去。
  assert.equal(asPull.status, 404);
});

test("卡片：kind=issue 撞上 PR 号时不给 issue 标题（不能把 PR 报成 issue）", async () => {
  seen.length = 0;
  const r = await call(getCard, { repo: "acme/demo", number: "8", kind: "issue" });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  // `/issues/8` 也返回对象，但它是 PR：按 issue 行缓存会把标题、标签、评论数都算错一套。
  assert.equal(r.body.issue, null);
  assert.equal(r.body.pull, undefined);
  // 第二次直接吃缓存：`issue: null` 本身就是正确答案，不用再打一次 REST。
  const again = await call(getCard, { repo: "acme/demo", number: "8", kind: "issue" });
  assert.equal(again.body.issue, null);
  assert.equal(seen.filter((p) => p === "/repos/acme/demo/issues/8").length, 1);
});

test("issue 列表：PR 占满前一页时继续翻，不许把名单滤成空的", async () => {
  seen.length = 0;
  const r = await call(getIssues, { repo: "acme/crowded" });
  assert.deepEqual(
    r.body.issues.map((i) => i.number),
    [11],
  );
  // 第二页真去要了：只取一页再本地滤，这条会红。
  assert.equal(seen.filter((p) => p === "/repos/acme/crowded/issues").length, 2);
});

test("issue 列表：翻到页数上限仍全是 PR 时，响应要标没读全", async () => {
  const r = await call(getIssues, { repo: "acme/buried" });
  assert.deepEqual(r.body.issues, []);
  // 空名单 + 没标记 = 页面画「这个仓库没有开着的 issue」，而这里明明只是没翻到。
  assert.equal(r.body.issuesTruncated, true);
});

test("issue 列表：第二页撞额度时，第一页读到的照出、只标没读全", async () => {
  seen.length = 0;
  const r = await call(getIssues, { repo: "acme/flaky" });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.deepEqual(
    r.body.issues.map((i) => i.number),
    [21],
  );
  assert.equal(r.body.issuesTruncated, true);
});

test("issue 列表：首页全是 PR、第二页撞额度，也是 200 + 没读全，不是整单错误", async () => {
  seen.length = 0;
  const r = await call(getIssues, { repo: "acme/pronly" });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.issues, []);
  assert.equal(r.body.issuesTruncated, true);
  assert.equal(seen.filter((p) => p === "/repos/acme/pronly/issues").length, 2);
});

test("issue 列表：Link 还说有下一页但本页是空的，就当到底（不再问、也不标没读全）", async () => {
  seen.length = 0;
  const r = await call(getIssues, { repo: "acme/hollow" });
  assert.equal(r.status, 200);
  assert.deepEqual(
    r.body.issues.map((i) => i.number),
    [31],
  );
  assert.equal(r.body.issuesTruncated, false);
  // 只该打两页：第一页 + 空的那一页。
  assert.equal(seen.filter((p) => p === "/repos/acme/hollow/issues").length, 2);
});

test("issue 列表：满页但上游没给 Link，也要自己翻下一页，不能静默丢", async () => {
  seen.length = 0;
  const r = await call(getIssues, { repo: "acme/nolink" });
  assert.equal(r.status, 200);
  assert.deepEqual(
    r.body.issues.map((i) => i.number),
    [41],
  );
  assert.equal(r.body.issuesTruncated, false);
  // 第一页（满 100 条、无 Link）→ 第二页（1 条 issue，不像被截断，收工）。
  assert.equal(seen.filter((p) => p === "/repos/acme/nolink/issues").length, 2);
});

test("issue 列表：上游压小 per_page 又没 Link，短页也要继续翻（按实际页长，不按请求页长）", async () => {
  seen.length = 0;
  const r = await call(getIssues, { repo: "acme/capped" });
  assert.equal(r.status, 200);
  assert.deepEqual(
    r.body.issues.map((i) => i.number),
    [51],
  );
  assert.equal(r.body.issuesTruncated, false);
});

test("issue 列表：页数预算用尽、每页都像被截断时，不能当成读到末页", async () => {
  seen.length = 0;
  const r = await call(getIssues, { repo: "acme/cappedfull" });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.issues, []);
  assert.equal(r.body.issuesTruncated, true);
  assert.equal(seen.filter((p) => p === "/repos/acme/cappedfull/issues").length, 3);
});

test("issue 列表：Link 绕回读过的页时，标没读全而不是当末页", async () => {
  seen.length = 0;
  const r = await call(getIssues, { repo: "acme/loop" });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.issues, []);
  assert.equal(r.body.issuesTruncated, true);
  assert.equal(seen.filter((p) => p === "/repos/acme/loop/issues").length, 2);
});

test("issue 列表：一页超过 20 条被截掉时，也要标没读全", async () => {
  const r = await call(getIssues, { repo: "acme/many" });
  assert.equal(r.status, 200);
  assert.equal(r.body.issues.length, 20);
  assert.equal(r.body.issues[0].number, 100);
  assert.equal(r.body.issuesTruncated, true);
});

test("issue 列表：正好凑满 20 条而 Link 还有下一页时，也要标没读全", async () => {
  const r = await call(getIssues, { repo: "acme/exact20" });
  assert.equal(r.status, 200);
  assert.equal(r.body.issues.length, 20);
  assert.equal(r.body.issuesTruncated, true);
});

test("issue 列表：上游把 per_page 压到 10 又没 Link，也要再问一页", async () => {
  const r = await call(getIssues, { repo: "acme/capped10" });
  assert.equal(r.status, 200);
  assert.deepEqual(
    r.body.issues.map((i) => i.number),
    [61],
  );
  assert.equal(r.body.issuesTruncated, false);
});

test("PR 详情：评论三路都取不到时，commentsTruncated 要是 true（别画成没人讨论）", async () => {
  const r = await call(getPull, { repo: "acme/comments", number: "9" });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.comments, []);
  assert.equal(r.body.commentsTruncated, true);
});

test("issue 列表：正好 20 条、无 Link，不该标成没读全", async () => {
  const r = await call(getIssues, { repo: "acme/twenty" });
  assert.equal(r.status, 200);
  assert.equal(r.body.issues.length, 20);
  assert.equal(r.body.issuesTruncated, false);
});

test("issue 列表：凑满 20 条后仍确认一页，被压到 10 条也没 Link 时能发现后面还有", async () => {
  const r = await call(getIssues, { repo: "acme/thirty" });
  assert.equal(r.status, 200);
  assert.equal(r.body.issues.length, 20);
  assert.equal(r.body.issuesTruncated, true);
});
