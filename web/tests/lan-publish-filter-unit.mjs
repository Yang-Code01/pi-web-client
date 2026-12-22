/**
 * 发布弹窗左侧来源筛选的纯逻辑单测：六个芯片（全部 / 当前项目 / 其他项目 / 全局 / git 发布 / 收藏）、
 * git 仓名匹配只认技能、收藏按 `kind:path` 命中。
 *
 * 跑：`node --experimental-strip-types --test web/tests/lan-publish-filter-unit.mjs`
 *
 * 为什么能单测：判据在 `lan-publish-filter.ts`，那份不 import `chat.ts` / i18n。
 */
import assert from "node:assert/strict";
import { test } from "node:test";

const f = await import("../src/lan-publish-filter.ts");

const entry = (over = {}, item = {}) => ({
  kind: "skill",
  label: "技能",
  value: `skill:${item.path ?? "/p/alpha"}`,
  item: {
    id: "alpha",
    name: "alpha",
    description: "does things",
    path: "/p/alpha",
    scope: "project",
    origin: ".pi/skills",
    ...item,
  },
  ...over,
});

const input = (over = {}) => ({
  scope: "all",
  query: "",
  favorites: new Set(),
  gitRepos: new Set(),
  ...over,
});

test("gitRepoNamesFromItems 只收 type=skill 且 publisher 为 git:<org> 的仓名并转小写", () => {
  const names = f.gitRepoNamesFromItems([
    { type: "skill", publisher: "git:my-org", id: "Alpha" },
    { type: "skill", publisher: "git:my-org", id: "  " },
    { type: "skill", publisher: "node-1", id: "alpha" },
    { type: "skill", publisher: "git:other", id: "beta" },
    { type: "extension", publisher: "git:my-org", id: "alpha" },
    { publisher: "git:my-org", id: "no-type" },
    null,
  ]);
  assert.deepEqual([...names].sort(), ["alpha", "beta"]);
});

test("git 发布只命中技能类，名字或 id 忽略大小写对上仓名", () => {
  const repos = new Set(["alpha", "beta"]);
  assert.equal(f.isGitPublishedSource(entry(), repos), true);
  assert.equal(f.isGitPublishedSource(entry({}, { id: "x", name: "ALPHA" }), repos), true);
  assert.equal(f.isGitPublishedSource(entry({}, { id: "BETA", name: "pretty" }), repos), true);
  assert.equal(f.isGitPublishedSource(entry({}, { id: "gamma", name: "gamma" }), repos), false);
  // 扩展 / MCP 即使同名也不算。
  const ext = entry({ kind: "extension", value: "extension:/p/ext" }, { id: "alpha", name: "alpha" });
  assert.equal(f.isGitPublishedSource(ext, repos), false);
});

test("六个芯片各自筛得对，且与关键字 AND 叠加", () => {
  const list = [
    entry({}, { path: "/p/alpha", name: "alpha", scope: "project" }),
    entry({}, { id: "beta", path: "/p/beta", name: "beta", scope: "project", description: "searchable" }),
    entry({}, { path: "/o/alpha", name: "alpha", scope: "other", project: "other-proj" }),
    entry({}, { id: "gamma", path: "/u/gamma", name: "gamma", scope: "user" }),
  ];
  const values = (res) => res.map((e) => e.value);

  assert.deepEqual(values(f.filterPublishSources(list, input())), [
    "skill:/p/alpha",
    "skill:/p/beta",
    "skill:/o/alpha",
    "skill:/u/gamma",
  ]);
  assert.deepEqual(values(f.filterPublishSources(list, input({ scope: "project" }))), [
    "skill:/p/alpha",
    "skill:/p/beta",
  ]);
  assert.deepEqual(values(f.filterPublishSources(list, input({ scope: "other" }))), ["skill:/o/alpha"]);
  assert.deepEqual(values(f.filterPublishSources(list, input({ scope: "user" }))), ["skill:/u/gamma"]);
  assert.deepEqual(
    values(f.filterPublishSources(list, input({ scope: "git", gitRepos: new Set(["alpha", "gamma"]) }))),
    ["skill:/p/alpha", "skill:/o/alpha", "skill:/u/gamma"],
  );
  assert.deepEqual(
    values(f.filterPublishSources(list, input({ scope: "favorite", favorites: new Set(["skill:/p/beta"]) }))),
    ["skill:/p/beta"],
  );
  // 关键字筛选与芯片叠加。
  assert.deepEqual(
    values(f.filterPublishSources(list, input({ scope: "project", query: "gamma", gitRepos: new Set(["alpha"]) }))),
    [],
  );
  assert.deepEqual(values(f.filterPublishSources(list, input({ scope: "project", query: "search" }))), [
    "skill:/p/beta",
  ]);
  // 关键字也匹配 project 字段。
  assert.deepEqual(values(f.filterPublishSources(list, input({ query: "other-proj" }))), ["skill:/o/alpha"]);
});

test("六个计数正确，同名副本各自计", () => {
  const list = [
    entry({}, { path: "/p/alpha", name: "alpha", scope: "project" }),
    entry({
      kind: "skill",
      label: "技能",
      value: "skill:/p/alpha",
      item: { id: "alpha", name: "alpha", description: "", path: "/p/alpha", scope: "project" },
    }),
    entry({}, { id: "beta", path: "/o/beta", name: "beta", scope: "other" }),
    entry(
      { kind: "extension", value: "extension:/u/ext", label: "扩展" },
      { id: "ext", name: "ext", path: "/u/ext", scope: "user" },
    ),
  ];
  const counts = f.countPublishSources(list, new Set(["skill:/o/beta"]), new Set(["alpha"]));
  assert.deepEqual(counts, { all: 4, project: 2, other: 1, user: 1, git: 2, favorite: 1 });
});
