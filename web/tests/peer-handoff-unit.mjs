/**
 * 内网通 → 主界面的跨页动作（#961）：挑会话、接手一次「把这个 PR 交给评审」、URL 深链的形状校验。
 *
 * 这一层不碰 DOM 也不算 HTTP：`pickReviewSession()` 是纯函数，`takeReviewRequest()` 只调宿主给的
 * 那几个回调，深链那对 `reviewDeepLinkHref()` / `takeReviewDeepLink()` 只吃一个字符串 ——
 * 放这里测比靠探针便宜得多（真要在探针里验「切会话 + 开评审页签」，得先起一条会话）。
 *
 * Run: node --experimental-strip-types web/tests/peer-handoff-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  defaultReviewSessionName,
  pickReviewDir,
  pickReviewSession,
  reviewPrefillText,
  takeReviewRequest,
} from "../src/peer-handoff.ts";
import { cleanReviewRequest, reviewDeepLinkHref, takeReviewDeepLink } from "../src/peer/review-handoff.ts";

const session = (id, cwd, extra = {}) => ({
  id,
  name: id,
  cwd,
  updatedAt: 0,
  ...extra,
});

test("pickReviewSession：认目录名，不认路径前缀", () => {
  const sessions = [session("a", "/d/cas3-onecas-api"), session("b", "/e/yqm/pi-web-client")];
  assert.equal(pickReviewSession(sessions, "", "dentsusoken/cas3-onecas-api")?.id, "a");
  assert.equal(pickReviewSession(sessions, "", "yang-cod01/pi-web-client")?.id, "b");
});

test("pickReviewSession：大小写、结尾分隔符、Windows 路径都算同一个", () => {
  const sessions = [session("a", "E:\\yqm\\PI-WEB-CLIENT\\")];
  assert.equal(pickReviewSession(sessions, "", "acme/pi-web-client")?.id, "a");
});

test("pickReviewSession：当前会话优先；否则最近动过的那个", () => {
  const sessions = [session("old", "/d/widgets", { updatedAt: 10 }), session("new", "/e/widgets", { updatedAt: 99 })];
  assert.equal(pickReviewSession(sessions, "", "acme/widgets")?.id, "new");
  assert.equal(pickReviewSession(sessions, "old", "acme/widgets")?.id, "old");
});

test("pickReviewSession：随手问不参与；对不上就不猜（返回 null）", () => {
  const sessions = [session("scratch", "/tmp/widgets", { scratch: true }), session("other", "/d/other-repo")];
  assert.equal(pickReviewSession(sessions, "", "acme/widgets"), null);
  assert.equal(pickReviewSession([], "", "acme/widgets"), null);
  assert.equal(pickReviewSession([session("x", "/d/widgets")], "", ""), null);
});

test("cleanReviewRequest：只放形状对的请求过去", () => {
  assert.deepEqual(cleanReviewRequest({ repo: "acme/widgets", number: 661, head: " feat/x " }), {
    repo: "acme/widgets",
    number: 661,
    head: "feat/x",
    title: "",
    base: "",
    branch: "",
  });
  assert.equal(cleanReviewRequest({ repo: "acme/widgets", number: 0 }), null);
  assert.equal(cleanReviewRequest({ repo: "not a repo", number: 1 }), null);
  assert.equal(cleanReviewRequest({ repo: "acme/widgets/extra", number: 1 }), null);
  assert.equal(cleanReviewRequest({ repo: "acme/widgets", number: -3 }), null);
  assert.equal(cleanReviewRequest(null), null);
  // 分支名只是给右栏填一下，太长就截掉，别让一句提示被它撑成一条。
  const long = cleanReviewRequest({ repo: "acme/widgets", number: 1, head: "b".repeat(400) });
  assert.equal(long?.head.length, 200);
});

test("cleanReviewRequest：标题 / base / 原始分支去空白、截 200 字、缺省当空串", () => {
  assert.deepEqual(
    cleanReviewRequest({
      repo: "acme/widgets",
      number: 661,
      head: " feat/x ",
      title: "  加颗钮  ",
      base: " main ",
      branch: " feat/fork ",
    }),
    { repo: "acme/widgets", number: 661, head: "feat/x", title: "加颗钮", base: "main", branch: "feat/fork" },
  );
  const clipped = cleanReviewRequest({
    repo: "acme/widgets",
    number: 1,
    title: "t".repeat(400),
    base: "b".repeat(400),
    branch: "f".repeat(400),
  });
  assert.equal(clipped?.title.length, 200);
  assert.equal(clipped?.base.length, 200);
  assert.equal(clipped?.branch.length, 200);
});

/** 记下所有调用的假宿主。 */
function fakeHost(sessions, currentId = "", extras = {}) {
  const calls = [];
  const presets = [];
  return {
    calls,
    presets,
    hasNote: () => false,
    openNote: () => calls.push("openNote"),
    sessions: () => sessions,
    currentId: () => currentId,
    openSession: (id) => calls.push(`openSession:${id}`),
    openReview: (repo, number, head) => calls.push(`openReview:${repo}#${number}@${head}`),
    closeSheet: () => calls.push("closeSheet"),
    toast: (text, bad) => calls.push(`toast:${bad ? "bad" : "ok"}:${text}`),
    workspaceDirs: () => extras.workspaceDirs ?? [],
    recentCwds: () => extras.recentCwds ?? [],
    ready: () => extras.ready ?? true,
    openReviewSession: (preset) => {
      presets.push(preset);
      calls.push("openReviewSession");
    },
  };
}

test("takeReviewRequest：有会话 → 关弹框、切会话、开评审、回一句", () => {
  const host = fakeHost([session("w", "/d/widgets", { name: "改造 widgets" })]);
  takeReviewRequest(host, { repo: "acme/widgets", number: 661, head: "feat/x" });
  assert.deepEqual(host.calls, [
    "closeSheet",
    "openSession:w",
    "openReview:acme/widgets#661@feat/x",
    // 提示里要写清落到哪儿，说的是会话名而不是仓库名。
    "toast:ok:已切到「改造 widgets」，在右栏「代码评审」里评 acme/widgets#661",
  ]);
});

test("takeReviewRequest：没有同仓库会话 → 请宿主按预设开新会话并预填，不切会话、不开评审、不弹红字", () => {
  const host = fakeHost([session("p", "/e/yqm/pi-web-client")], "", {
    workspaceDirs: ["/d/other", "/d/widgets"],
  });
  takeReviewRequest(host, {
    repo: "acme/widgets",
    number: 661,
    head: "feat/x",
    branch: "feat/x",
    title: "加颗钮",
    base: "main",
  });
  assert.deepEqual(host.calls, ["openReviewSession"]);
  assert.deepEqual(host.presets, [
    {
      name: "RV-feat/x",
      cwd: "/d/widgets",
      prefill:
        "/skill:code-review\n\n仓库：acme/widgets；PR #661 加颗钮（feat/x → main）\nhttps://github.com/acme/widgets/pull/661",
    },
  ]);
});

test("takeReviewRequest：无会话且拿不到 PR 字段 → 名字回退 RV-#号，目录留空交给弹层默认，预填省略", () => {
  const host = fakeHost([session("p", "/e/yqm/pi-web-client")]);
  takeReviewRequest(host, { repo: "acme/widgets", number: 661, head: "" });
  assert.deepEqual(host.calls, ["openReviewSession"]);
  assert.deepEqual(host.presets, [
    {
      name: "RV-#661",
      cwd: "",
      prefill: "/skill:code-review\n\n仓库：acme/widgets；PR #661\nhttps://github.com/acme/widgets/pull/661",
    },
  ]);
});

test("defaultReviewSessionName：RV-分支名（保留斜杠 / fork 原始 head），拿不到分支回退 RV-#号", () => {
  assert.equal(defaultReviewSessionName("feature/foo", 661), "RV-feature/foo");
  assert.equal(defaultReviewSessionName("  feat/fork  ", 661), "RV-feat/fork");
  assert.equal(defaultReviewSessionName("", 661), "RV-#661");
  assert.equal(defaultReviewSessionName("   ", 7), "RV-#7");
});

test("pickReviewDir：工作区组 > 最近用过的目录 > 会话（含归档、按更新时间倒序）", () => {
  const repo = "acme/widgets";
  const sessions = [
    session("old", "/z/widgets", { updatedAt: 10 }),
    session("new", "/y/widgets", { updatedAt: 99, archived: true }),
  ];
  assert.equal(
    pickReviewDir({ workspaces: ["/d/other", "/x/widgets"], recentCwds: ["/w/widgets"], sessions }, repo),
    "/x/widgets",
  );
  assert.equal(pickReviewDir({ workspaces: ["/d/other"], recentCwds: ["/w/widgets"], sessions }, repo), "/w/widgets");
  assert.equal(pickReviewDir({ workspaces: [], recentCwds: [], sessions }, repo), "/y/widgets");
});

test("pickReviewDir：大小写、末尾分隔符、Windows 反斜杠都算同一个；对不上 / 空仓库返回 null", () => {
  const m = (workspaces, repo = "acme/widgets") => pickReviewDir({ workspaces, recentCwds: [], sessions: [] }, repo);
  assert.equal(m(["E:\\yqm\\PI-WIDGETS\\"], "acme/pi-widgets"), "E:\\yqm\\PI-WIDGETS\\");
  assert.equal(m(["/d/other"]), null);
  assert.equal(m(["/d/widgets"], ""), null);
  assert.equal(m([""]), null);
});

test("reviewPrefillText：完整版 + fork / 缺字段的省略规则（沿用评审抬头格式）", () => {
  const base = { repo: "acme/widgets", number: 661, title: "加颗钮", head: "feat/x", branch: "feat/x", base: "main" };
  assert.equal(
    reviewPrefillText(base),
    "/skill:code-review\n\n仓库：acme/widgets；PR #661 加颗钮（feat/x → main）\nhttps://github.com/acme/widgets/pull/661",
  );
  // fork PR：head 是空的（右栏检出判据不用 fork 分支），但 branch 带着原始分支名 → 预填仍写 branch
  assert.match(reviewPrefillText({ ...base, head: "", branch: "feat/fork" }), /（feat\/fork → main）/);
  assert.equal(
    reviewPrefillText({ ...base, title: "" }),
    "/skill:code-review\n\n仓库：acme/widgets；PR #661（feat/x → main）\nhttps://github.com/acme/widgets/pull/661",
  );
  assert.equal(
    reviewPrefillText({ ...base, head: "", base: "" }),
    "/skill:code-review\n\n仓库：acme/widgets；PR #661 加颗钮（feat/x → ?）\nhttps://github.com/acme/widgets/pull/661",
  );
  assert.equal(
    reviewPrefillText({ ...base, head: "", branch: "", base: "" }),
    "/skill:code-review\n\n仓库：acme/widgets；PR #661 加颗钮\nhttps://github.com/acme/widgets/pull/661",
  );
  assert.equal(
    reviewPrefillText({ repo: "acme/widgets", number: 661, title: "", head: "", branch: "", base: "" }),
    "/skill:code-review\n\n仓库：acme/widgets；PR #661\nhttps://github.com/acme/widgets/pull/661",
  );
});

test("takeReviewRequest：形状不对的请求整条丢掉（连提示都不弹）", () => {
  const host = fakeHost([session("w", "/d/widgets")]);
  takeReviewRequest(host, { repo: "acme/widgets", number: 0 });
  takeReviewRequest(host, { repo: "", number: 661 });
  assert.deepEqual(host.calls, []);
});

test("reviewDeepLinkHref：形状是 `?review=…&number=…[&head=…][&title=…][&base=…][&branch=…]`", () => {
  const url = new URL(
    reviewDeepLinkHref("http://127.0.0.1:7864", {
      repo: "acme/widgets",
      number: 661,
      head: "feat/x",
      title: "加颗钮",
      base: "main",
      branch: "feat/fork",
    }),
  );
  assert.equal(url.origin, "http://127.0.0.1:7864");
  assert.equal(url.pathname, "/");
  assert.equal(url.searchParams.get("review"), "acme/widgets");
  assert.equal(url.searchParams.get("number"), "661");
  assert.equal(url.searchParams.get("head"), "feat/x");
  assert.equal(url.searchParams.get("title"), "加颗钮");
  assert.equal(url.searchParams.get("base"), "main");
  assert.equal(url.searchParams.get("branch"), "feat/fork");
  // 空的可选键不写进 URL：空值的键看着像「有这项，只是叫空字符串」。
  const bare = new URL(
    reviewDeepLinkHref("http://127.0.0.1:7864", {
      repo: "acme/widgets",
      number: 7,
      head: "",
      title: "",
      base: "",
      branch: "",
    }),
  );
  for (const k of ["head", "title", "base", "branch"]) assert.equal(bare.searchParams.has(k), false, k);
});

test("takeReviewDeepLink：读得到、抹得干净，别的 query 与 hash 不动", () => {
  const got = takeReviewDeepLink(
    "http://h/?settings=tools&review=acme%2Fwidgets&number=661&head=feat%2Fx&title=%E5%8A%A0%E9%A2%97%E9%92%AE&base=main&branch=feat%2Ffork#/s/abc",
  );
  assert.deepEqual(got?.req, {
    repo: "acme/widgets",
    number: 661,
    head: "feat/x",
    title: "加颗钮",
    base: "main",
    branch: "feat/fork",
  });
  assert.equal(got?.rest, "/?settings=tools#/s/abc");
  // 旧深链（没有新键）照样认，新字段当空串。
  const old = takeReviewDeepLink("http://h/?review=acme%2Fwidgets&number=661&head=feat%2Fx");
  assert.deepEqual(old?.req, { repo: "acme/widgets", number: 661, head: "feat/x", title: "", base: "", branch: "" });
  // 没带深链 / 地址本身就是坏的：当没有，不抛。
  assert.equal(takeReviewDeepLink("http://h/?settings=tools"), null);
  assert.equal(takeReviewDeepLink("not a url"), null);
});

test("深链往返：键名或形状漂了两边不再对得上，这条就会红", () => {
  const req = { repo: "acme/widgets", number: 661, head: "feat/x", title: "加颗钮", base: "main", branch: "feat/x" };
  const back = takeReviewDeepLink(reviewDeepLinkHref("http://h", req));
  assert.deepEqual(back?.req, req);
  assert.equal(back?.rest, "/");
});
