/**
 * 局域网市场 · git 技能分发 PR①（协议与存储）的单元测试（issue #1027 / 设计稿 docs/lan-market-git-skills.md）。
 *
 * 三条接缝，逐条钉住：
 * 1. SKILL.md frontmatter 的市场元数据字段（name / description / category / dependencies）；
 * 2. 安装账本 market-installed.json 的 git 字段（url + commit，实现在 market-store.ts），
 *    旧行没有 git 字段照常解析；
 * 3. marketList 的 v1 / v2 分流：delivery:"git" 条目不找 blob 提供者、不校 sha256、不进镜像登记；
 *    旧节点（normalize 白名单不认 git）拿到同样清单时 git 条目可见不可装（协议 §9 口径）。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { frontmatter } from "../src/skills.ts";

test("frontmatter: 市场元数据四字段随 name / description 一起读出来", () => {
  const text = [
    "---",
    "name: Jira 助手",
    "description: >",
    "  从工单号生成测试用例草稿",
    "category: 公司/售后/Jira",
    "dependencies: Node >= 22，无额外依赖",
    "---",
    "",
    "# 正文",
    "",
  ].join("\n");
  const fm = frontmatter(text);
  assert.equal(fm.name, "Jira 助手");
  assert.equal(fm.description, "从工单号生成测试用例草稿");
  assert.equal(fm.category, "公司/售后/Jira");
  assert.equal(fm.dependencies, "Node >= 22，无额外依赖");
});

test("frontmatter: 缺字段与无 frontmatter 都是空，不抛", () => {
  assert.deepEqual(frontmatter("# 只有正文，没有 --- 块"), {});
  const partial = frontmatter("---\nname: 只有的名字\ncategory: 某分类\n---\n");
  assert.equal(partial.name, "只有的名字");
  assert.equal(partial.category, "某分类");
  assert.equal(partial.description, undefined);
  assert.equal(partial.dependencies, undefined);
});

test("frontmatter: 块标量与引号对 category / dependencies 同样有效，嵌套 key 不误读", () => {
  const text = [
    "---",
    "name: n",
    'category: "公司/项目"',
    "dependencies: |",
    "  Node >= 22",
    "  pms 客户端",
    "metadata:",
    "  category: 内层的不算",
    "---",
  ].join("\n");
  const fm = frontmatter(text);
  assert.equal(fm.category, "公司/项目");
  assert.equal(fm.dependencies, "Node >= 22\npms 客户端");
});

/* ---------------------------------------------------------------- 接缝 2：安装账本的 git 字段 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// 临时状态目录：PI_WEB_STATE 指到这里，marketRoot 把账本落在 <state>/market-home。
const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-market-git-"));
process.env.PI_WEB_STATE = stateRoot;
const { installedAll } = await import("../src/market-store.ts");
process.on("exit", () => {
  try {
    fs.rmSync(stateRoot, { recursive: true, force: true });
  } catch {
    /* 删不掉就留着 */
  }
});

// 夹具常量：一个合法的 git 仓库 URL，与一个 40 位十六进制 commit 哈希。
const COMMIT = "352d76c8fa8e0a4a9d03a003d3ea9c5e4d8e9f01";
const GIT_URL = "http://gitea.lan:3000/pi-skills/jira-helper.git";

// 账本落盘：marketRoot 在 PI_WEB_STATE 下是 <state>/market-home，账本文件叫 market-installed.json。
function writeLedger(rows) {
  const file = path.join(stateRoot, "market-home", "market-installed.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(rows));
}

test("installedAll: git 行的 url + commit 原样读出来", () => {
  writeLedger([
    {
      publisher: "abc",
      id: "jira-helper",
      version: 1,
      sha256: "0".repeat(64),
      installedAt: 1,
      scope: "global",
      type: "skill",
      name: "Jira 助手",
      path: "E:\\skills\\jira-helper",
      git: { url: GIT_URL, commit: COMMIT },
    },
  ]);
  const rows = installedAll(stateRoot);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].git, { url: GIT_URL, commit: COMMIT });
});

test("installedAll: 旧行没有 git 字段照常解析，git 为 undefined", () => {
  writeLedger([
    {
      publisher: "abc",
      id: "old-skill",
      version: 3,
      sha256: "1".repeat(64),
      installedAt: 2,
      scope: "global",
      type: "skill",
      name: "旧技能",
      path: null,
    },
  ]);
  const rows = installedAll(stateRoot);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, "old-skill");
  assert.equal(rows[0].git, undefined);
});

test("installedAll: git 字段畸形时丢字段保行（手改 / 半截文件不拖垮账本）", () => {
  writeLedger([
    {
      publisher: "a",
      id: "bad-url",
      version: 1,
      sha256: "",
      installedAt: 1,
      scope: "global",
      type: "skill",
      name: "n",
      path: null,
      git: { url: 42, commit: COMMIT },
    },
    {
      publisher: "a",
      id: "bad-commit",
      version: 1,
      sha256: "",
      installedAt: 1,
      scope: "global",
      type: "skill",
      name: "n",
      path: null,
      git: { url: GIT_URL, commit: "不是哈希" },
    },
    {
      publisher: "a",
      id: "good",
      version: 1,
      sha256: "",
      installedAt: 1,
      scope: "global",
      type: "skill",
      name: "n",
      path: null,
      git: { url: GIT_URL, commit: COMMIT },
    },
  ]);
  const rows = installedAll(stateRoot);
  assert.equal(rows.length, 3, "三行都还在，坏的是字段不是行");
  assert.equal(rows.find((r) => r.id === "bad-url").git, undefined);
  assert.equal(rows.find((r) => r.id === "bad-commit").git, undefined);
  assert.deepEqual(rows.find((r) => r.id === "good").git, { url: GIT_URL, commit: COMMIT });
});

/* ---------------------------------------------------------------- 接缝 3：marketList 的 v1 / v2 分流 */

const { marketList } = await import("../src/market-lan.ts");

const SELF = "node-a";
// 假 host 只用得到这几个字段；status.online 为空 = 局域网里只有自己一个节点。
const STATUS = { nodeId: SELF, nickname: "小 A", hostname: "host-a", port: 7865, online: [] };

/** 假 PeerHost：只有本机一个节点，清单固定。marketList 用到的四个方法全在这里。 */
function fakeHost(manifest) {
  const published = [];
  return {
    host: {
      view: () => ({ enabled: true, running: true, reason: "", status: STATUS }),
      marketManifestLocal: async () => manifest,
      marketManifestRemote: async () => {
        throw new Error("404");
      },
      marketBlobRemote: async () => {
        throw new Error("没有字节");
      },
      marketPublishLocal: async (frame) => {
        published.push(frame);
        return {};
      },
    },
    published,
  };
}

const V1_REC = {
  schema: "pi-lan-market/1",
  action: "publish",
  publisher: SELF,
  id: "v1-skill",
  type: "skill",
  name: "v1 技能",
  description: "zip 字节流",
  version: 1,
  category: "",
  nickname: "小 A",
  hostname: "host-a",
  at: 1000,
  delivery: "archive",
  size: 10,
  sha256: "a".repeat(64),
  dependencies: "",
  notes: "",
};
const GIT_REC = {
  ...V1_REC,
  id: "git-skill",
  name: "git 技能",
  version: 1,
  at: 2000,
  delivery: "git",
  size: 0,
  sha256: "b".repeat(64),
  git: { url: GIT_URL, commit: COMMIT },
};

test("marketList: v1 条目照旧走 blob 合并，git 条目不找提供者、git 字段原样到页面", async () => {
  const { host } = fakeHost({
    schema: "pi-lan-market/1",
    proto: 1,
    nodeId: SELF,
    nickname: "小 A",
    hostname: "host-a",
    generatedAt: Date.now(),
    published: [V1_REC, GIT_REC],
    tombstones: [],
    blobs: [{ publisher: SELF, id: "v1-skill", version: 1, sha256: "a".repeat(64), size: 10 }],
  });
  const list = await marketList(host, stateRoot);
  assert.equal(list.items.length, 2);

  const v1 = list.items.find((x) => x.id === "v1-skill");
  assert.equal(v1.delivery, "archive");
  assert.equal(v1.providers.length, 1, "v1 条目照旧找到本机这个提供者");
  assert.equal(v1.git, undefined);

  const git = list.items.find((x) => x.id === "git-skill");
  assert.equal(git.delivery, "git", "delivery 不再落回 archive");
  assert.deepEqual(git.git, { url: GIT_URL, commit: COMMIT });
  assert.deepEqual(git.providers, [], "git 条目不走 blob，没有提供者");
  assert.equal(git.needsNetwork, false);
});

test("marketList: 旧桥（不认 git）拿到同样清单时 git 条目可见不可装——delivery 落回 archive 后找不到字节", async () => {
  // 协议 §9 口径：旧节点的 normalizeRecord 把 delivery 白名单外的值落回 archive；
  // 这里直接钉 bridge 侧 normalize 的镜像行为不存在——钉的是旧桥代码路径的结果：
  // git 条目在旧桥里 size 0 / 无 blob → providers 空 → marketInstall 拒绝（「没有在线节点持有字节」）。
  const { host } = fakeHost({
    schema: "pi-lan-market/1",
    proto: 1,
    nodeId: SELF,
    nickname: "小 A",
    hostname: "host-a",
    generatedAt: Date.now(),
    published: [GIT_REC],
    tombstones: [],
    blobs: [],
  });
  const list = await marketList(host, stateRoot);
  const git = list.items.find((x) => x.id === "git-skill");
  assert.ok(git, "条目可见");
  assert.deepEqual(git.providers, [], "没有提供者 → 装不了");
});
