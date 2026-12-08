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
import { pickReviewSession, takeReviewRequest } from "../src/peer-handoff.ts";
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

/** 记下所有调用的假宿主。 */
function fakeHost(sessions, currentId = "") {
  const calls = [];
  return {
    calls,
    hasNote: () => false,
    openNote: () => calls.push("openNote"),
    sessions: () => sessions,
    currentId: () => currentId,
    openSession: (id) => calls.push(`openSession:${id}`),
    openReview: (repo, number, head) => calls.push(`openReview:${repo}#${number}@${head}`),
    closeSheet: () => calls.push("closeSheet"),
    toast: (text, bad) => calls.push(`toast:${bad ? "bad" : "ok"}:${text}`),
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

test("takeReviewRequest：没有那个仓库的会话 → 只提示，不切会话、不开评审", () => {
  const host = fakeHost([session("p", "/e/yqm/pi-web-client")]);
  takeReviewRequest(host, { repo: "acme/widgets", number: 661, head: "" });
  assert.equal(host.calls.length, 1);
  assert.match(host.calls[0], /^toast:bad:没有 acme\/widgets 的会话/);
});

test("takeReviewRequest：形状不对的请求整条丢掉（连提示都不弹）", () => {
  const host = fakeHost([session("w", "/d/widgets")]);
  takeReviewRequest(host, { repo: "acme/widgets", number: 0 });
  takeReviewRequest(host, { repo: "", number: 661 });
  assert.deepEqual(host.calls, []);
});

test("reviewDeepLinkHref：形状是 `?review=…&number=…[&head=…]`", () => {
  const url = new URL(
    reviewDeepLinkHref("http://127.0.0.1:7864", { repo: "acme/widgets", number: 661, head: "feat/x" }),
  );
  assert.equal(url.origin, "http://127.0.0.1:7864");
  assert.equal(url.pathname, "/");
  assert.equal(url.searchParams.get("review"), "acme/widgets");
  assert.equal(url.searchParams.get("number"), "661");
  assert.equal(url.searchParams.get("head"), "feat/x");
  // 没有分支时不带这个键：空值的 head 看着像「有分支，只是叫空字符串」。
  assert.equal(
    new URL(
      reviewDeepLinkHref("http://127.0.0.1:7864", { repo: "acme/widgets", number: 7, head: "" }),
    ).searchParams.has("head"),
    false,
  );
});

test("takeReviewDeepLink：读得到、抹得干净，别的 query 与 hash 不动", () => {
  const got = takeReviewDeepLink("http://h/?settings=tools&review=acme%2Fwidgets&number=661&head=feat%2Fx#/s/abc");
  assert.deepEqual(got?.req, { repo: "acme/widgets", number: 661, head: "feat/x" });
  assert.equal(got?.rest, "/?settings=tools#/s/abc");
  // 没带深链 / 地址本身就是坏的：当没有，不抛。
  assert.equal(takeReviewDeepLink("http://h/?settings=tools"), null);
  assert.equal(takeReviewDeepLink("not a url"), null);
});

test("深链往返：键名或形状漂了两边不再对得上，这条就会红", () => {
  const req = { repo: "acme/widgets", number: 661, head: "feat/x" };
  const back = takeReviewDeepLink(reviewDeepLinkHref("http://h", req));
  assert.deepEqual(back?.req, req);
  assert.equal(back?.rest, "/");
});
