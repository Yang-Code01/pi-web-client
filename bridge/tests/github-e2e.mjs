/**
 * GitHub 通道的桥端（#661）：假 gh + 假 GitHub + 临时状态目录，真跑 HTTP，不碰网络也不碰真令牌。
 *
 * 测的是**外部行为**：这个会话该用哪个账号、认不认得出仓库、隧道访客能干什么、上游 401 怎么映射。
 * 假 gh 沿用桥里已有的 `PI_WEB_GH_JS` 测试缝（`bridge/tests/fixtures/fake-gh.mjs`），
 * 假 GitHub 顶替 `https://api.github.com`（`ctx.upstreamApi`，生产不传）。
 *
 *   node --experimental-strip-types bridge/tests/github-e2e.mjs
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const REPO = path.resolve(import.meta.dirname, "..", "..");
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "pi-github-e2e-")));
// 状态目录必须是这条用例自己的：写到真桥的状态目录里会污染本机的账号偏好与 PAT。
process.env.PI_WEB_STATE = path.join(tmp, "state");
process.env.PI_AGENT_DIR = path.join(tmp, "agent");
fs.mkdirSync(process.env.PI_WEB_STATE, { recursive: true });
fs.mkdirSync(process.env.PI_AGENT_DIR, { recursive: true });

const GH_STATE = path.join(tmp, "gh-state.json");
process.env.PI_WEB_GH_JS = path.join(REPO, "bridge", "tests", "fixtures", "fake-gh.mjs");
process.env.FAKE_GH_STATE = GH_STATE;
process.env.FAKE_GH_ACCOUNTS = JSON.stringify([
  { login: "Yang-Code01", active: true },
  { login: "qingmin-new", active: false },
]);

const { handleGithub, resetGithubCaches, seenLinks } = await import("../src/github.ts");
const { ghLinksIn } = await import("../../web/src/github-shared.ts");

/** 一个带 GitHub 远端的工作目录（真 `git remote get-url`，不联网）。 */
const work = path.join(tmp, "work", "widgets");
fs.mkdirSync(work, { recursive: true });
execFileSync("git", ["init", "-q"], { cwd: work });
execFileSync("git", ["remote", "add", "origin", "git@github.com:acme/widgets.git"], { cwd: work });

const emptyDir = path.join(tmp, "work", "plain");
fs.mkdirSync(emptyDir, { recursive: true });

// ---------------------------------------------------------------- 假 GitHub（上游）

// 上游被打了几次：checkRuns / status 是 checks 的两个来源，三个 comments 是评论的三个来源。
const up = {
  hits: {
    pulls: 0,
    pull: 0,
    files: 0,
    user: 0,
    checkRuns: 0,
    status: 0,
    issueComments: 0,
    reviewComments: 0,
    reviews: 0,
  },
  mode: "ok",
  lastPullPath: "",
};
/** 这台假 GitHub 有没有 CI：默认有；用例可以关掉，模拟没有 workflow 的仓库。 */
const ci = { enabled: true };
/** 这个 PR 是不是已合并。GitHub 上合并后 `state` 仍是 `closed`，只有 `merged` 分得开。 */
let merged = false;
/** 各提交上的 check-runs 与 commit status。key 是 sha，没有就是「这个提交上什么都没有」。 */
const COMMIT_REPORTS = {
  "sha-head-12": {
    checkRuns: [
      { name: "typecheck", status: "completed", conclusion: "success" },
      { name: "unit / bridge", status: "completed", conclusion: "success" },
      { name: "ui / chrome", status: "in_progress" },
    ],
    status: { state: "pending", statuses: [{ context: "deploy / preview", state: "success" }] },
  },
};
/** 用例可改的开关：假上游要不要切页、每页几行、要不要带 Link 头、Link 是否绕圈、哪一路回 500。 */
const paging = { enabled: false, size: 2, link: true, loop: false, fullPages: 0, fail: "", failPage: 0 };
/** 切页用例的评论：行内 5 条、评审 3 条，页长 2 时行内要翻 3 页、评审翻 2 页。 */
const PAGED_COMMENTS = {
  inline: [1, 2, 3, 4, 5].map((i) => ({
    user: { login: `inline-${i}` },
    body: `行内 ${i}`,
    created_at: `2026-11-24T04:${String(i).padStart(2, "0")}:00Z`,
  })),
  reviews: [1, 2, 3].map((i) => ({
    user: { login: `rev-${i}` },
    body: `评审 ${i}`,
    state: "COMMENTED",
    submitted_at: `2026-11-24T05:${String(i).padStart(2, "0")}:00Z`,
  })),
};
/**
 * 把一份完整列表按上游的口径切成一页。
 *
 * GitHub 会尊重请求里的 `per_page`（上限 100），没带就是默认 30。这里再被 `paging.size` 封顶：
 * 用例用小页长逼出翻页，被测方带不带 `per_page`、带多少都逃不掉。页码超过末页就回空数组（不是 404）。
 */
function pageOf(list, url) {
  const page = Number(url.searchParams.get("page") ?? 1);
  const size = Math.min(Number(url.searchParams.get("per_page") ?? 30), paging.size);
  return { slice: list.slice((page - 1) * size, page * size), page, size };
}
const PULLS = [
  {
    number: 12,
    title: "fix(ask): 问卷残影跟着会话走",
    draft: false,
    user: { login: "acme-bot" },
    head: { ref: "fix/ask", sha: "sha-head-12" },
    base: { ref: "main" },
    updated_at: "2026-11-24T03:00:00Z",
    html_url: "https://github.com/acme/widgets/pull/12",
    additions: 105,
    deletions: 21,
    changed_files: 5,
    state: "open",
    merged: false,
    merged_at: null,
  },
];

const upstream = http.createServer((req, res) => {
  const url = new URL(req.url, "http://gh.test");
  const send = (status, body) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  /** 切页的一页：永远带 `rel="next"`（真 GitHub 在末页不带；这里让被测方自己靠「短页 / 空页」收手）。 */
  const sendPage = (status, body) => {
    const size = url.searchParams.get("per_page") ?? 30;
    const page = Number(url.searchParams.get("page") ?? 1);
    const headers = { "content-type": "application/json" };
    // `loop`：Link 永远指回第 1 页（真上游不会；模拟被代理 / 中间件改写）。
    if (paging.link)
      headers.link = `<http://${req.headers.host}${url.pathname}?per_page=${size}&page=${paging.loop ? 1 : page + 1}>; rel="next"`;
    res.writeHead(status, headers);
    res.end(JSON.stringify(body));
  };
  if (up.mode === "401") return send(401, { message: "Bad credentials" });
  // `fail`：路径以它结尾的那一路回 500；`failPage`：只在该页码回 500（第 1 页正常 → 翻到一半才出错）。
  if (
    paging.fail &&
    url.pathname.endsWith(`/${paging.fail}`) &&
    (!paging.failPage || Number(url.searchParams.get("page") ?? 1) === paging.failPage)
  ) {
    return send(500, { message: "boom" });
  }
  if (url.pathname === "/user") {
    up.hits.user += 1;
    return send(200, { login: "pat-user" });
  }
  if (url.pathname === "/repos/acme/widgets/pulls") {
    up.hits.pulls += 1;
    return send(200, PULLS);
  }
  up.lastPullPath = url.pathname;
  const pull = /^\/repos\/[\w.-]+\/[\w.-]+\/pulls\/(\d+)$/.exec(url.pathname);
  if (pull && url.pathname.startsWith("/repos/acme/widgets/")) {
    up.hits.pull += 1;
    return send(200, {
      ...PULLS[0],
      state: merged ? "closed" : "open",
      merged,
      merged_at: merged ? "2026-11-24T06:00:00Z" : null,
    });
  }
  // ---- checks 的两个来源（真 GitHub 也是这两个端点，都按提交 sha 取）。
  const checkRuns = /^\/repos\/acme\/widgets\/commits\/([\w-]+)\/check-runs$/.exec(url.pathname);
  if (checkRuns) {
    up.hits.checkRuns += 1;
    // 没有 CI 的仓库：这个提交上没有 check-run（上游回空列表，不是 404）。
    const found = ci.enabled ? COMMIT_REPORTS[checkRuns[1]] : undefined;
    const all = found ? found.checkRuns : [];
    if (paging.enabled) return sendPage(200, { total_count: all.length, check_runs: pageOf(all, url).slice });
    return send(200, { total_count: all.length, check_runs: all });
  }
  if (/^\/repos\/acme\/widgets\/commits\/([\w-]+)\/status$/.test(url.pathname)) {
    up.hits.status += 1;
    const found = ci.enabled ? COMMIT_REPORTS[url.pathname.split("/").at(-2)] : undefined;
    return send(200, found?.status ?? { state: "pending", total_count: 0, statuses: [] });
  }
  // ---- 评论的三个来源。
  // `fullPages`：行内评论这一路前 N 页都是满页（行是现造的，不是那 5 条真的），之后回空页。
  // 真 GitHub 会给 Link；这里是「没有 Link、只能靠行数判断」时的夹具，也给页数上限用例用（N 给大）。
  if (paging.enabled && paging.fullPages > 0 && /\/pulls\/\d+\/comments$/.test(url.pathname)) {
    up.hits.reviewComments += 1;
    const size = Number(url.searchParams.get("per_page") ?? 30);
    const page = Number(url.searchParams.get("page") ?? 1);
    const n = page <= paging.fullPages ? size : 0;
    return send(
      200,
      Array.from({ length: n }, (_, i) => ({
        user: { login: `row-${page}-${i}` },
        body: "x",
        created_at: "2026-11-24T04:00:00Z",
      })),
    );
  }
  /** 三路评论共用：不切页就整份给；切页就按 `per_page` / `page` 给一页。 */
  const sendComments = (rows) => {
    if (!paging.enabled) return send(200, rows);
    return sendPage(200, pageOf(rows, url).slice);
  };
  const issueComments = /^\/repos\/acme\/widgets\/issues\/(\d+)\/comments$/.exec(url.pathname);
  if (issueComments) {
    up.hits.issueComments += 1;
    const rows = merged
      ? [{ user: { login: "acme-bot" }, body: "已合并，谢谢。", created_at: "2026-11-24T05:00:00Z" }]
      : [];
    return sendComments(rows);
  }
  const reviewComments = /^\/repos\/acme\/widgets\/pulls\/(\d+)\/comments$/.exec(url.pathname);
  if (reviewComments) {
    up.hits.reviewComments += 1;
    const rows = paging.enabled
      ? PAGED_COMMENTS.inline
      : [{ user: { login: "reviewer-a" }, body: "这里建议抽成一个函数。", created_at: "2026-11-24T04:10:00Z" }];
    return sendComments(rows);
  }
  const reviews = /^\/repos\/acme\/widgets\/pulls\/(\d+)\/reviews$/.exec(url.pathname);
  if (reviews) {
    up.hits.reviews += 1;
    const rows = paging.enabled
      ? PAGED_COMMENTS.reviews
      : [{ user: { login: "reviewer-b" }, body: "LGTM", state: "APPROVED", submitted_at: "2026-11-24T04:50:00Z" }];
    return sendComments(rows);
  }
  const files = /^\/repos\/acme\/widgets\/pulls\/(\d+)\/files$/.exec(url.pathname);
  if (files) {
    up.hits.files += 1;
    return send(200, [
      {
        filename: "bridge/src/sessions.ts",
        status: "modified",
        additions: 18,
        deletions: 3,
        patch: "@@ -1,2 +1,3 @@\n-old\n+new",
      },
    ]);
  }
  send(404, { message: "Not Found" });
});
const upBase = await new Promise((r) =>
  upstream.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${upstream.address().port}`)),
);

// ---------------------------------------------------------------- 被测的桥

/** 页面推帧的落点（`ctx.send`）。 */
const frames = [];
/** 会话级 loopback 令牌 → 会话。真桥由 `SessionsManager.byLoopbackToken` 提供，这里是一张表。 */
const sessions = {
  "tok-s1": { id: "s1", cwd: work },
  "tok-s2": { id: "s2", cwd: work },
  "tok-s3": { id: "s3", cwd: emptyDir },
};

const bridge = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://bridge.test");
  const ctx = {
    publicReq: req.headers["x-test-tunnel"] === "1",
    send: (frame) => frames.push(frame),
    byLoopbackToken: (token) => sessions[token] ?? null,
    // 真桥里是 `SessionsManager.get(id).state.cwd`：会话在的时候，URL 里的 `cwd` 不作数。
    sessionCwd: (id) => ({ s1: work, s2: work, s3: emptyDir })[id] ?? null,
    upstreamApi: upBase,
    // 只给这条用例：假装这台机器没装 gh。
    ghPath: req.headers["x-test-no-gh"] === "1" ? null : undefined,
  };
  if (await handleGithub(req, res, url, ctx)) return;
  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: "no such route" }));
});
const base = await new Promise((r) =>
  bridge.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${bridge.address().port}`)),
);

async function call(method, route, body, headers = {}) {
  const res = await fetch(base + route, {
    method,
    headers: { ...(body ? { "content-type": "application/json" } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 非 JSON 也照原样带回去，断言更好写 */
  }
  return { status: res.status, json, text };
}

const state = (sessionId, headers = {}) =>
  call("GET", `/api/github/state?sessionId=${sessionId}&cwd=${encodeURIComponent(work)}`, null, headers);

/** 回到「什么都没设过」：清掉会话选择、工作区偏好、全局偏好，再清缓存。 */
function freshPrefs() {
  fs.rmSync(path.join(process.env.PI_WEB_STATE, "github", "accounts.json"), { force: true });
  fs.rmSync(path.join(work, ".pi", "settings.json"), { force: true });
  fs.rmSync(path.join(process.env.PI_AGENT_DIR, "settings.json"), { force: true });
  resetGithubCaches();
}

test("state：默认用 gh 的 active 账号，并从 git 远端认出仓库", async () => {
  freshPrefs();
  const r = await state("s1");
  assert.equal(r.status, 200);
  assert.equal(r.json.gh, true);
  assert.equal(r.json.ghState, "ok");
  assert.deepEqual(r.json.accounts, [
    { login: "Yang-Code01", kind: "gh", active: true },
    { login: "qingmin-new", kind: "gh", active: false },
  ]);
  assert.deepEqual(r.json.session, { login: "Yang-Code01", kind: "gh", source: "active" });
  assert.equal(r.json.repo, "acme/widgets");
  assert.equal(r.json.readonly, false);
});

test("state：这个会话临时选的账号压过工作区与 active", async () => {
  resetGithubCaches();
  const set = await call("POST", "/api/github/account", { sessionId: "s1", login: "qingmin-new" });
  assert.equal(set.status, 200);
  const r = await state("s1");
  assert.deepEqual(r.json.session, { login: "qingmin-new", kind: "gh", source: "session" });
});

test("state：工作区设置压过全局设置，全局压过 active", async () => {
  resetGithubCaches();
  // 工作区：这个目录的 .pi/settings.json
  fs.mkdirSync(path.join(work, ".pi"), { recursive: true });
  fs.writeFileSync(path.join(work, ".pi", "settings.json"), JSON.stringify({ githubAccount: "qingmin-new" }));
  fs.writeFileSync(
    path.join(process.env.PI_AGENT_DIR, "settings.json"),
    JSON.stringify({ githubAccount: "Yang-Code01" }),
  );
  const project = await state("s2");
  assert.deepEqual(project.json.session, { login: "qingmin-new", kind: "gh", source: "project" }, "工作区设置压过全局");

  // 换一个没有工作区设置的目录：全局那条生效
  const global = await call("GET", `/api/github/state?sessionId=s3&cwd=${encodeURIComponent(emptyDir)}`);
  assert.deepEqual(global.json.session, { login: "Yang-Code01", kind: "gh", source: "global" });
});

test("state：没装 gh 时说得出是哪一档，不编造账号", async () => {
  resetGithubCaches();
  const r = await state("s1", { "x-test-no-gh": "1" });
  assert.equal(r.json.gh, false);
  assert.equal(r.json.ghState, "no-gh");
  assert.deepEqual(r.json.accounts, []);
  assert.equal(r.json.session, null);
});

test("state：gh 没登录时是「登录态读不到」，不是「没装」", async () => {
  resetGithubCaches();
  fs.writeFileSync(GH_STATE, "logged-out");
  const r = await state("s1");
  assert.equal(r.json.gh, true);
  assert.equal(r.json.ghState, "logged-out");
  assert.deepEqual(r.json.accounts, []);
  fs.rmSync(GH_STATE, { force: true });
  resetGithubCaches();
});

test("隧道访客：读照常并标 readonly，写一律 403", async () => {
  const read = await state("s1", { "x-test-tunnel": "1" });
  assert.equal(read.status, 200);
  assert.equal(read.json.readonly, true);
  const write = await call(
    "POST",
    "/api/github/account",
    { sessionId: "s1", login: "qingmin-new" },
    { "x-test-tunnel": "1" },
  );
  assert.equal(write.status, 403);
  assert.equal(write.json.code, "tunnel_readonly");
});

test("pulls：一行一个归一化的 PR，带上仓库与匿名标记", async () => {
  freshPrefs();
  const r = await call("GET", `/api/github/pulls?sessionId=s1&cwd=${encodeURIComponent(work)}`);
  assert.equal(r.status, 200);
  assert.equal(r.json.repo, "acme/widgets");
  assert.equal(r.json.login, "Yang-Code01");
  assert.equal(r.json.anonymous, false);
  assert.deepEqual(r.json.pulls, [
    {
      number: 12,
      title: "fix(ask): 问卷残影跟着会话走",
      draft: false,
      author: "acme-bot",
      head: "fix/ask",
      base: "main",
      updatedAt: "2026-11-24T03:00:00Z",
      url: "https://github.com/acme/widgets/pull/12",
      additions: 105,
      deletions: 21,
      changedFiles: 5,
    },
  ]);
});

test("pulls：没有令牌时标成匿名（照样能读公开仓库）", async () => {
  resetGithubCaches();
  const r = await call("GET", `/api/github/pulls?sessionId=s1&cwd=${encodeURIComponent(work)}`, null, {
    "x-test-no-gh": "1",
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.anonymous, true);
  assert.equal(r.json.login, null);
  assert.equal(r.json.pulls.length, 1);
});

test("pulls：目录没有 GitHub 远端时说清楚，不瞎猜", async () => {
  resetGithubCaches();
  const r = await call("GET", `/api/github/pulls?sessionId=s3&cwd=${encodeURIComponent(emptyDir)}`);
  assert.equal(r.status, 409);
  assert.equal(r.json.code, "no-repo");
});

test("cwd：会话存在时以会话自己的目录为准（URL 里那个不算）", async () => {
  resetGithubCaches();
  const r = await call("GET", `/api/github/state?sessionId=s1&cwd=${encodeURIComponent(emptyDir)}`);
  assert.equal(r.status, 200);
  assert.equal(r.json.repo, "acme/widgets", "emptyDir 没有远端，但 s1 的目录是 work");
});

test("读接口：repo / cwd 先校验再拼进上游（隧道访客也能打这两条）", async () => {
  resetGithubCaches();
  up.hits.pulls = 0;
  // 用桥不认识的 sessionId：已知会话的 cwd 以会话为准（上一条），这里验的是 URL 参数本身。
  // `..` 与 `?` 都能改写 `/repos/<repo>/…` 那段：要么拿到任意端点，要么往上游注入查询参数。
  for (const repo of ["../../user", "acme/widgets?state=all", "acme", "acme/widgets/../.."]) {
    const r = await call(
      "GET",
      `/api/github/pulls?sessionId=s9&cwd=${encodeURIComponent(work)}&repo=${encodeURIComponent(repo)}`,
    );
    assert.equal(r.status, 400, `repo=${repo} 要拒`);
    assert.equal(r.json.code, "bad_args");
  }
  // cwd 会被原样交给 `git -C` 与工作区设置：相对路径、带 `..`、不存在的目录都不收。
  for (const cwd of ["..", "./x", `${work}/..`, path.join(tmp, "nope")]) {
    const r = await call("GET", `/api/github/pulls?sessionId=s9&cwd=${encodeURIComponent(cwd)}`);
    assert.equal(r.status, 400, `cwd=${cwd} 要拒`);
    assert.equal(r.json.code, "bad_args");
  }
  assert.equal(up.hits.pulls ?? 0, 0, "被拒的请求一条也不许打到上游");
});

test("pr：正文 + 文件差异 + 真实的 checks 与评论", async () => {
  resetGithubCaches();
  ci.enabled = true;
  merged = false;
  const r = await call("GET", `/api/github/pr?sessionId=s1&cwd=${encodeURIComponent(work)}&number=12`);
  assert.equal(r.status, 200);
  assert.equal(r.json.pull.number, 12);
  assert.equal(r.json.files.length, 1);
  assert.equal(r.json.files[0].path, "bridge/src/sessions.ts");
  assert.match(r.json.files[0].patch, /^-old$/m);
  // 样本字段不许再出现：checks 与评论都从上游拿，页面上不该再有「示例数据」。
  assert.equal(r.json.sample, undefined, "sample 字段已删除");
  assert.equal(r.json.state, "open");
  assert.equal(r.json.merged, false);
  // check-runs 与 commit status 是两套东西，合起来才是 GitHub 页面上那一条 checks 栏。
  assert.equal(up.hits.checkRuns, 1, "check-runs 读的是 PR 的 head sha");
  assert.equal(up.hits.status, 1);
  assert.deepEqual(
    r.json.checks.map((c) => `${c.name}:${c.state}`),
    ["typecheck:success", "unit / bridge:success", "ui / chrome:pending", "deploy / preview:success"],
    "checks = check-runs + commit status，保持上游顺序",
  );
  assert.equal(r.json.comments.length, 2, "行内 review 评论 + review 正文，按时间排；没有会话评论就不编");
  assert.deepEqual(
    r.json.comments.map((c) => `${c.author}@${c.at}`),
    ["reviewer-a@2026-11-24T04:10:00Z", "reviewer-b@2026-11-24T04:50:00Z"],
    "两种评论按时间排，作者与时间来自上游",
  );
  assert.equal(r.json.comments[0].kind, "review");
  assert.equal(r.json.comments[1].kind, "review");
  assert.equal(r.json.comments[1].path, undefined, "评审正文没有文件标");
});

test("pr：已合并的 PR 是 merged，不是 closed（GitHub 上两者 state 都是 closed）", async () => {
  resetGithubCaches();
  ci.enabled = true;
  merged = true;
  const r = await call("GET", `/api/github/pr?sessionId=s1&cwd=${encodeURIComponent(work)}&number=12`);
  assert.equal(r.status, 200);
  assert.equal(r.json.state, "closed", "state 仍是 GitHub 的原值，给已经认得它的调用方");
  assert.equal(r.json.merged, true);
  assert.equal(r.json.mergedAt, "2026-11-24T06:00:00Z");
  // 已合并的 PR：会话评论也一并读出来，一样按时间排在流里。
  assert.equal(r.json.comments.at(-1)?.kind, "issue");
  assert.equal(r.json.comments.at(-1)?.author, "acme-bot");
});

test("pr：没有 CI 的仓库 checks 是空数组（页面据此不画那一行）", async () => {
  resetGithubCaches();
  ci.enabled = false;
  merged = false;
  const r = await call("GET", `/api/github/pr?sessionId=s1&cwd=${encodeURIComponent(work)}&number=12`);
  assert.equal(r.status, 200);
  assert.equal(r.json.merged, false);
  assert.deepEqual(r.json.checks, []);
});

/** 切页用例的公共收尾：不管断言过没过，都把假上游恢复成「不切页」。 */
function pagingOff() {
  paging.enabled = false;
  paging.size = 2;
  paging.link = true;
  paging.loop = false;
  paging.fullPages = 0;
  paging.fail = "";
  paging.failPage = 0;
  merged = false;
  ci.enabled = true;
}

test("pr：上游切页时跟着 Link 把 check-runs 与三路评论都取全（不是只拿第一页）", async () => {
  resetGithubCaches();
  paging.enabled = true;
  paging.link = true;
  ci.enabled = true;
  merged = true; // 会话评论这一路也有内容：三路都要翻
  try {
    const r = await call("GET", `/api/github/pr?sessionId=s1&cwd=${encodeURIComponent(work)}&number=12`);
    assert.equal(r.status, 200);
    // 页长 2：check-runs 3 条要翻两页才取全（旧代码只读第一页）
    assert.deepEqual(
      r.json.checks.map((c) => c.name),
      ["typecheck", "unit / bridge", "ui / chrome", "deploy / preview"],
      "checks 跟着 Link 翻页，不再是只有第一页",
    );
    // 按时间排成一条流：行内 04:01–04:05 → acme-bot 05:00 → 评审 05:01–05:03
    assert.deepEqual(
      r.json.comments.map((c) => `${c.kind}:${c.author}`),
      [
        "review:inline-1",
        "review:inline-2",
        "review:inline-3",
        "review:inline-4",
        "review:inline-5",
        "issue:acme-bot",
        "review:rev-1",
        "review:rev-2",
        "review:rev-3",
      ],
      "三路评论各自翻页取全后再按时间排",
    );
    assert.equal(r.json.checksTruncated, false, "读全了就不标截断");
    assert.equal(r.json.commentsTruncated, false, "读全了就不标截断");
  } finally {
    pagingOff();
  }
});

test("pr：Link 头绕圈时不会死循环，已拿到的行照样返回", async () => {
  resetGithubCaches();
  paging.enabled = true;
  paging.loop = true;
  ci.enabled = true;
  try {
    const r = await call("GET", `/api/github/pr?sessionId=s1&cwd=${encodeURIComponent(work)}&number=12`);
    assert.equal(r.status, 200);
    // 行内评论这一路：Link 永远指回第 1 页 → 读到第 1 页（2 条）就停，不重复、不死循环
    assert.deepEqual(
      r.json.comments.filter((c) => c.author.startsWith("inline-")).map((c) => c.author),
      ["inline-1", "inline-2"],
      "Link 指回读过的页就停：只有第 1 页，不重复、不死循环",
    );
  } finally {
    pagingOff();
  }
});

test("pr：上游不带 Link 头时按「满页就再问一页、短页即末页」取全", async () => {
  resetGithubCaches();
  paging.enabled = true;
  paging.link = false;
  paging.size = 100; // 评审 3 条 < 一页：短页就该停，不该再多问一页
  paging.fullPages = 3; // 行内评论：3 页满页 + 第 4 页空（共 300 行现造）
  ci.enabled = true;
  try {
    const r = await call("GET", `/api/github/pr?sessionId=s1&cwd=${encodeURIComponent(work)}&number=12`);
    assert.equal(r.status, 200);
    // 行内：300 条现造的（满页 → 再问，直到空页）；评审 3 条（满页 2 + 短页 1）
    const inline = r.json.comments.filter((c) => c.author.startsWith("row-")).length;
    assert.equal(inline, 300, "没有 Link 头：满页就再问一页，直到空页才停");
    assert.deepEqual(
      r.json.comments.filter((c) => c.author.startsWith("rev-")).map((c) => c.author),
      ["rev-1", "rev-2", "rev-3"],
      "短页就是末页",
    );
  } finally {
    pagingOff();
  }
});

test("pr：永远满页的异常上游：最多翻 20 页就停，行数不会无限涨", async () => {
  resetGithubCaches();
  paging.enabled = true;
  paging.link = false; // 没有 Link、每页都是满页：只剩页数上限这一道防线
  paging.fullPages = 1000;
  ci.enabled = true;
  try {
    const r = await call("GET", `/api/github/pr?sessionId=s1&cwd=${encodeURIComponent(work)}&number=12`);
    assert.equal(r.status, 200);
    const rows = r.json.comments.filter((c) => c.author.startsWith("row-")).length;
    assert.equal(rows, 20 * 100, "20 页 × 每页 100 = 2000 行就停");
    assert.equal(r.json.commentsTruncated, true, "翻到上限停下：要告诉页面这份评论没读全");
    assert.equal(r.json.checksTruncated, false, "checks 那两路是读全的");
  } finally {
    pagingOff();
  }
});

test("pr：三路评论里有一路 500，另两路照常返回", async () => {
  resetGithubCaches();
  paging.fail = "reviews";
  try {
    const r = await call("GET", `/api/github/pr?sessionId=s1&cwd=${encodeURIComponent(work)}&number=12`);
    assert.equal(r.status, 200);
    assert.deepEqual(
      r.json.comments.map((c) => c.author),
      ["reviewer-a"],
      "挂掉的那一路当空的，不拖累另两路，也不拖垮整个详情",
    );
    assert.equal(r.json.commentsTruncated, false, "第 1 页就读不到 = 那一路没有，不算「读了一半」");
  } finally {
    pagingOff();
  }
});

test("pr：翻到第 2 页才出错：已拿到的行照样给，并标上「没读全」", async () => {
  resetGithubCaches();
  paging.enabled = true;
  paging.fail = "comments"; // 行内评论（`/pulls/12/comments`）这一路
  paging.failPage = 2;
  ci.enabled = true;
  try {
    const r = await call("GET", `/api/github/pr?sessionId=s1&cwd=${encodeURIComponent(work)}&number=12`);
    assert.equal(r.status, 200);
    assert.deepEqual(
      r.json.comments.map((c) => c.author),
      ["inline-1", "inline-2", "rev-1", "rev-2", "rev-3"],
      "第 1 页的两条还在，不因为第 2 页出错就整路丢掉；评审那一路没受影响",
    );
    assert.equal(r.json.commentsTruncated, true, "后半没拿到，要告诉页面");
  } finally {
    pagingOff();
  }
});

test("card：只回一行，并且 60 秒内不重复问上游", async () => {
  resetGithubCaches();
  up.hits.pull = 0;
  const first = await call("GET", "/api/github/card?repo=acme/widgets&number=12");
  assert.equal(first.status, 200);
  assert.equal(first.json.pull.number, 12);
  assert.equal(up.hits.pull, 1);
  const second = await call("GET", "/api/github/card?repo=acme/widgets&number=12");
  assert.equal(second.json.pull.number, 12);
  assert.equal(up.hits.pull, 1, "第二次走缓存，不再打上游");
});

test("上游不认令牌时映射成 401，不是 500", async () => {
  resetGithubCaches();
  up.mode = "401";
  const r = await call("GET", `/api/github/pr?sessionId=s1&cwd=${encodeURIComponent(work)}&number=12`);
  assert.equal(r.status, 401);
  assert.equal(r.json.code, "unauthorized");
  up.mode = "ok";
});

test("PAT：存之前先问一次 GitHub 这枚令牌是谁的，页面只见登录名", async () => {
  freshPrefs();
  const r = await call("PUT", "/api/github/pat", { token: "ghp_sentinel_token" });
  assert.equal(r.status, 200);
  assert.equal(r.json.login, "pat-user", "登录名来自上游 /user，不是页面自己说的");
  assert.equal(r.json.encrypted, process.platform === "win32", "非 Windows 明文 + 0600，Windows 走 DPAPI");
  assert.equal(up.hits.user, 1);

  const st = await state("s1");
  assert.ok(
    st.json.accounts.some((a) => a.login === "pat-user" && a.kind === "pat"),
    "PAT 账号出现在账号表里",
  );
  assert.deepEqual(st.json.pats, ["pat-user"], "另外单独给一份「谁存了 PAT」，界面用来打标");

  // 页面拿不到令牌本体，磁盘上也不许出现在 accounts.json 里
  const raw = fs.readFileSync(path.join(process.env.PI_WEB_STATE, "github", "accounts.json"), "utf8");
  assert.ok(!raw.includes("ghp_sentinel_token"), "accounts.json 里不该有令牌");
});

test("PAT：没装 gh 时它就是写操作的唯一靠山（账号来源标 pat-only）", async () => {
  resetGithubCaches();
  const st = await call("GET", `/api/github/state?sessionId=s1&cwd=${encodeURIComponent(emptyDir)}`, null, {
    "x-test-no-gh": "1",
  });
  assert.equal(st.json.gh, false);
  assert.deepEqual(st.json.session, { login: "pat-user", kind: "pat", source: "pat-only" });
  const pulls = await call("GET", `/api/github/pulls?sessionId=s1&cwd=${encodeURIComponent(work)}`, null, {
    "x-test-no-gh": "1",
  });
  assert.equal(pulls.json.anonymous, false, "有 PAT 就不是匿名");
});

test("PAT：隧道访客存不了、删不了", async () => {
  const put = await call("PUT", "/api/github/pat", { token: "x" }, { "x-test-tunnel": "1" });
  assert.equal(put.status, 403);
  const del = await call("DELETE", "/api/github/pat?login=pat-user", null, { "x-test-tunnel": "1" });
  assert.equal(del.status, 403);
});

test("PAT：删掉之后账号表与磁盘都不留", async () => {
  const del = await call("DELETE", "/api/github/pat?login=pat-user");
  assert.equal(del.status, 200);
  const st = await state("s1");
  assert.ok(!st.json.accounts.some((a) => a.login === "pat-user"));
  assert.deepEqual(st.json.pats, []);
  const dir = path.join(process.env.PI_WEB_STATE, "github", "pat");
  const left = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  assert.deepEqual(left, [], "令牌文件也删掉了");
});

test("shim identity：只认会话级 loopback 令牌", async () => {
  resetGithubCaches();
  const none = await call("POST", "/api/github/shim/identity", {});
  assert.equal(none.status, 401);
  const bad = await call("POST", "/api/github/shim/identity", {}, { "x-pi-loopback": "nope" });
  assert.equal(bad.status, 401);
  const ok = await call("POST", "/api/github/shim/identity", {}, { "x-pi-loopback": "tok-s1" });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.sessionId, "s1");
  assert.equal(ok.json.login, "Yang-Code01");
  assert.equal(ok.json.token, "gho_fake_Yang-Code01");
  assert.ok(ok.json.realGh, "有真 gh 时把它的路径也给壳");
  assert.equal(ok.json.api, upBase, "壳的 REST 兜底也知道打哪个上游");
});

test("shim report：`pr create` 成功 → 桥推出 github.pr 帧", async () => {
  frames.length = 0;
  const r = await call(
    "POST",
    "/api/github/shim/report",
    {
      argv: ["pr", "create", "--fill"],
      exit: 0,
      stdout: "https://github.com/acme/widgets/pull/42\n",
      stderr: "",
      login: "Yang-Code01",
    },
    { "x-pi-loopback": "tok-s1" },
  );
  assert.equal(r.status, 200);
  assert.deepEqual(frames, [
    {
      type: "github.pr",
      sessionId: "s1",
      repo: "acme/widgets",
      number: 42,
      url: "https://github.com/acme/widgets/pull/42",
      login: "Yang-Code01",
    },
  ]);
});

test("shim report：认出链接但不是新建 → 只发 github.seen", async () => {
  frames.length = 0;
  await call(
    "POST",
    "/api/github/shim/report",
    {
      argv: ["pr", "view", "12"],
      exit: 0,
      stdout: "state:\tOPEN\nhttps://github.com/acme/widgets/pull/12\n",
      stderr: "",
    },
    { "x-pi-loopback": "tok-s1" },
  );
  assert.equal(frames.length, 1);
  assert.equal(frames[0].type, "github.seen");
  assert.equal(frames[0].links[0].kind, "pull");
  assert.equal(frames[0].links[0].id, "12");
});

test("shim report：命令失败时不发帧，也不编造链接", async () => {
  frames.length = 0;
  const r = await call(
    "POST",
    "/api/github/shim/report",
    { argv: ["pr", "create"], exit: 1, stdout: "", stderr: "https://github.com/acme/widgets/pull/99\nboom" },
    { "x-pi-loopback": "tok-s1" },
  );
  assert.equal(r.status, 200);
  assert.equal(r.json.opened, false);
  assert.deepEqual(frames, []);
});

test("shim report：没有 loopback 令牌就拒绝", async () => {
  const r = await call("POST", "/api/github/shim/report", { argv: ["pr", "list"] });
  assert.equal(r.status, 401);
});

test("桥与页面认链接的口径一致（同一批样本必须得出一样的 kind / repo / id）", () => {
  // US38：解析器有两份（跨包难共享），但口径不能分叉 —— 改动一处忘了另一处，这条会红。
  const samples = [
    "https://github.com/acme/widgets/pull/12",
    "看这个 https://github.com/acme/widgets/pull/12。另外 https://gitlab.com/a/b/pull/3",
    "https://github.com/a/b/issues/7\nhttps://github.com/a/b/commit/deadbeef",
    "https://github.com/my-org.name/repo_1.x/pull/99",
    "https://github.com/a/b/pull/1 https://github.com/a/b/pull/1",
    "没有链接",
  ];
  for (const text of samples) {
    const bridge = seenLinks(text).map((l) => `${l.kind}|${l.repo}|${l.id}`);
    const page = ghLinksIn(text).map((l) => `${l.kind}|${l.repo}|${l.id}`);
    assert.deepEqual(page, bridge, `口径分叉：${text}`);
  }
});

test("工作区默认账号：能写进 .pi/settings.json，并且下一个会话就读到了（US15）", async () => {
  freshPrefs();
  const w = await call("POST", "/api/github/project-account", { cwd: work, login: "qingmin-new" });
  assert.equal(w.status, 200);
  const onDisk = JSON.parse(fs.readFileSync(path.join(work, ".pi", "settings.json"), "utf8"));
  assert.equal(onDisk.githubAccount, "qingmin-new", "写的是项目文件，跟着仓库走");
  resetGithubCaches();
  const st = await call("GET", `/api/github/state?sessionId=s-new&cwd=${encodeURIComponent(work)}`);
  assert.deepEqual(st.json.session, { login: "qingmin-new", kind: "gh", source: "project" }, "新会话读到了它");
  // 清空同一入口也能做
  await call("POST", "/api/github/project-account", { cwd: work, login: "" });
  const cleared = JSON.parse(fs.readFileSync(path.join(work, ".pi", "settings.json"), "utf8"));
  assert.equal(cleared.githubAccount, undefined);
  freshPrefs();
});

test("隧道访客：改工作区设置也 403", async () => {
  const r = await call("POST", "/api/github/project-account", { cwd: work, login: "x" }, { "x-test-tunnel": "1" });
  assert.equal(r.status, 403);
  assert.equal(r.json.code, "tunnel_readonly");
});

test("pr：每个文件带 GitHub 的 diff 锚点（点一行就落到那个文件）", async () => {
  resetGithubCaches();
  const r = await call("GET", `/api/github/pr?sessionId=s1&cwd=${encodeURIComponent(work)}&number=12`);
  const file = r.json.files[0];
  assert.match(file.anchor, /^diff-[0-9a-f]{64}$/, "锚点是 diff-<sha256(路径)>");
  // 口径：同一路径必须是同一个锚点（前端拼 #anchor 用的就是它）
  const again = await call("GET", `/api/github/pr?sessionId=s1&cwd=${encodeURIComponent(work)}&number=12`);
  assert.equal(again.json.files[0].anchor, file.anchor);
});

test("pr：显式给 repo 时不按会话 cwd 算（跨仓链接卡不会显示本仓同号 PR）", async () => {
  resetGithubCaches();
  up.lastPullPath = "";
  // 会话 cwd 是 acme/widgets，但卡片来自另一个仓库：路由必须照 repo 打过去。
  await call(
    "GET",
    `/api/github/pr?sessionId=s1&cwd=${encodeURIComponent(work)}&number=12&repo=Yang-Code01/pi-web-client`,
  );
  assert.match(
    up.lastPullPath,
    /^\/repos\/Yang-Code01\/pi-web-client\/pulls\//,
    `按卡片里的仓库打了：${up.lastPullPath}`,
  );
});

test.after(() => {
  bridge.close();
  upstream.close();
});
