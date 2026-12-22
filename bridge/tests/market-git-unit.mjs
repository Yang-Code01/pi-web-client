/**
 * 局域网市场 · git 技能分发 PR①（协议与存储）的单元测试（issue #1027 / 设计稿 docs/lan-market-git-skills.md）。
 *
 * 三条接缝，逐条钉住：
 * 1. SKILL.md frontmatter 的市场元数据字段（name / description / category / dependencies）；
 * 2. 安装账本 market-installed.json 的 git 字段（url + commit，实现在 market-store.ts），
 *    旧行没有 git 字段照常解析；
 * 3. marketList 的 v1 / v2 分流：delivery:"git" 条目不找 blob 提供者、不校 sha256、不进镜像登记；
 *    旧节点（normalize 白名单不认 git）拿到同样清单时 git 条目可见不可装（协议 §9 口径）；
 *    peer 侧 normalizeRecord 双写落地：git 字段经 ingest 不被洗掉，畸形丢字段保行。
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

test("frontmatter: CRLF 行尾时最后一行的字段不被吞（Windows 的 SKILL.md）", () => {
  const text = [
    "---",
    'name: "e2e-report-template"',
    'category: "其他"',
    'description: "E2E 测试报告（結果ブック）的格式唯一来源"',
    "---",
    "",
    "# 正文",
  ].join("\r\n");
  const fm = frontmatter(text);
  assert.equal(fm.name, "e2e-report-template");
  assert.equal(fm.category, "其他");
  assert.equal(fm.description, "E2E 测试报告（結果ブック）的格式唯一来源");
});

/* ---------------------------------------------------------------- 接缝 2：安装账本的 git 字段 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// 临时状态目录：PI_WEB_STATE 指到这里，marketRoot 把账本落在 <state>/market-home。
const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-market-git-"));
process.env.PI_WEB_STATE = stateRoot;
const { installedAll, localSkillConflict } = await import("../src/market-store.ts");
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

const { marketInstall, marketList } = await import("../src/market-lan.ts");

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
  assert.equal(git.needsNetwork, true);
});

test("peer normalizeRecord: git 条目双写落地不被洗掉，畸形 git 丢字段保行", async () => {
  const { normalizeRecord: peerNormalize } = await import("../../peer/src/market.ts");
  const rec = peerNormalize(GIT_REC);
  assert.equal(rec.delivery, "git");
  assert.deepEqual(rec.git, { url: GIT_URL, commit: COMMIT }, "ingest 一过 git 字段还在");
  const bad = peerNormalize({ ...GIT_REC, git: { url: GIT_URL, commit: "不是十六进制!!" } });
  assert.equal(bad.id, "git-skill", "行还在");
  assert.equal(bad.git, undefined, "畸形 git 丢字段");
});

test("marketList: v1 节点（旧白名单）拿到同样清单时 git 条目可见不可装", async () => {
  // 协议 §9 口径：旧节点的 normalizeRecord 把 delivery 白名单外的值落回 "archive"，git 字段被洗掉。
  // 这里模拟那份旧 normalize 的输出再喂给现行 marketList：
  // delivery 落回 archive、size 0、无 blob → providers 空 → marketInstall 拒绝（「没有在线节点持有字节」）。
  const oldNodeNormalize = (raw) => {
    const deliveries = ["archive", "source-ref", "config-fragment"];
    const rest = { ...raw };
    delete rest.git;
    return { ...rest, delivery: deliveries.includes(raw.delivery) ? raw.delivery : "archive" };
  };
  const { host } = fakeHost({
    schema: "pi-lan-market/1",
    proto: 1,
    nodeId: SELF,
    nickname: "小 A",
    hostname: "host-a",
    generatedAt: Date.now(),
    published: [oldNodeNormalize(GIT_REC)],
    tombstones: [],
    blobs: [],
  });
  const list = await marketList(host, stateRoot);
  const git = list.items.find((x) => x.id === "git-skill");
  assert.ok(git, "条目可见");
  assert.equal(git.delivery, "archive");
  assert.equal(git.git, undefined);
  assert.deepEqual(git.providers, [], "没有提供者 → 装不了");
});

test("marketInstall: git 载体不可达且无本地缓存时给出明确错误，不解空 zip", async () => {
  const missing = { ...GIT_REC, git: { url: "http://127.0.0.1:1/no-such-git-repo.git", commit: COMMIT } };
  const { host } = fakeHost({
    schema: "pi-lan-market/1",
    proto: 1,
    nodeId: SELF,
    nickname: "小 A",
    hostname: "host-a",
    generatedAt: Date.now(),
    published: [missing],
    tombstones: [],
    blobs: [],
  });
  const res = await marketInstall(host, { cli: "pi" }, stateRoot, SELF, "git-skill", "global", {});
  assert.equal(res.ok, false);
  assert.match(res.error ?? "", /git 载体都拉不到/);
});

test("marketList / marketInstall: 本地已有同名技能时标 localExists，且安装拒绝覆盖", async () => {
  const localDir = path.join(stateRoot, "market-home", "skills", "git-skill");
  fs.rmSync(localDir, { recursive: true, force: true });
  fs.mkdirSync(localDir, { recursive: true });
  const original = "手工放的技能\n";
  fs.writeFileSync(path.join(localDir, "SKILL.md"), original);
  try {
    const rec = { ...GIT_REC, git: { url: "http://127.0.0.1:1/no-such-git-repo.git", commit: COMMIT } };
    const { host } = fakeHost({
      schema: "pi-lan-market/1",
      proto: 1,
      nodeId: SELF,
      nickname: "小 A",
      hostname: "host-a",
      generatedAt: Date.now(),
      published: [rec],
      tombstones: [],
      blobs: [],
    });
    const list = await marketList(host, stateRoot);
    const item = list.items.find((x) => x.id === "git-skill");
    assert.equal(item.localExists, true, "本地已有同名目录要标出来");
    assert.equal(item.installed, false, "不在账本里不算市场已安装");
    const res = await marketInstall(host, { cli: "pi" }, stateRoot, SELF, "git-skill", "global", {});
    assert.equal(res.ok, false);
    assert.match(res.error ?? "", /已经有同名技能/);
    assert.equal(fs.readFileSync(path.join(localDir, "SKILL.md"), "utf8"), original, "本地文件不能被覆盖");
  } finally {
    fs.rmSync(localDir, { recursive: true, force: true });
  }
});

test("marketList: 本地同名技能在项目 .agents/skills 下也算 localExists", async () => {
  const agentsRoot = path.join(stateRoot, ".agents");
  const localDir = path.join(agentsRoot, "skills", "git-skill");
  fs.rmSync(agentsRoot, { recursive: true, force: true });
  fs.mkdirSync(localDir, { recursive: true });
  fs.writeFileSync(path.join(localDir, "SKILL.md"), "用户自己的同名技能\n");
  try {
    const rec = { ...GIT_REC, git: { url: "http://127.0.0.1:1/no-such-git-repo.git", commit: COMMIT } };
    const { host } = fakeHost({
      schema: "pi-lan-market/1",
      proto: 1,
      nodeId: SELF,
      nickname: "小 A",
      hostname: "host-a",
      generatedAt: Date.now(),
      published: [rec],
      tombstones: [],
      blobs: [],
    });
    const list = await marketList(host, stateRoot);
    const item = list.items.find((x) => x.id === "git-skill");
    assert.equal(item.localExists, true, "项目 .agents/skills 下同名也要标出来");
    assert.equal(fs.readFileSync(path.join(localDir, "SKILL.md"), "utf8"), "用户自己的同名技能\n");
  } finally {
    fs.rmSync(agentsRoot, { recursive: true, force: true });
  }
});

test("localSkillConflict: 非账本同名目录拒绝，账本拥有该路径才放行", () => {
  const owned = path.join(stateRoot, "owned-skill");
  fs.mkdirSync(owned, { recursive: true });
  try {
    assert.match(localSkillConflict(stateRoot, "p1", "owned-skill", owned) ?? "", /已经有同名技能/);
    writeLedger([
      {
        publisher: "p1",
        id: "owned-skill",
        version: 1,
        sha256: "2".repeat(64),
        installedAt: 1,
        scope: "global",
        type: "skill",
        name: "owned-skill",
        path: owned,
      },
    ]);
    assert.equal(localSkillConflict(stateRoot, "p1", "owned-skill", owned), null);
  } finally {
    writeLedger([]);
    fs.rmSync(owned, { recursive: true, force: true });
  }
});

/* ---------------------------------------------------------------- 接缝 4：git:<org> 发布者大小写 */

test("marketList: git:<org> 发布者不分大小写——一个节点的墓碑压掉另一个节点的小写记录", async () => {
  // 实测：A 节点配置 org=CAS3、C 节点配置 org=cas3，同一仓库各写一条镜像记录。
  // 仓库删除后 A 的清理墓碑 publisher 是 git:CAS3，C 的旧记录 publisher 是 git:cas3——
  // 按字符串精确比较就成了两个条目，C 的记录永远压不掉，市场里一直显示还能点安装。
  const lower = { ...GIT_REC, publisher: "git:cas3", id: "git-skill", version: 1, at: 2000 };
  const { host } = fakeHost({
    schema: "pi-lan-market/1",
    proto: 1,
    nodeId: SELF,
    nickname: "小 A",
    hostname: "host-a",
    generatedAt: Date.now(),
    published: [lower],
    tombstones: [
      { schema: "pi-lan-market/1", action: "delete", publisher: "git:CAS3", id: "git-skill", version: 2, at: 3000 },
    ],
    blobs: [],
  });
  const list = await marketList(host, stateRoot);
  assert.equal(
    list.items.find((x) => x.id === "git-skill"),
    undefined,
    "删仓墓碑要压掉大小写不同的同一发布者记录",
  );
});

test("marketList: git:<org> 发布者大小写不同不产生重复条目，条目 publisher 规范成小写", async () => {
  const upper = { ...GIT_REC, publisher: "git:CAS3", id: "git-skill", version: 1, at: 2000 };
  const lower = { ...GIT_REC, publisher: "git:cas3", id: "git-skill", version: 1, at: 2001 };
  const { host } = fakeHost({
    schema: "pi-lan-market/1",
    proto: 1,
    nodeId: SELF,
    nickname: "小 A",
    hostname: "host-a",
    generatedAt: Date.now(),
    published: [upper, lower],
    tombstones: [],
    blobs: [],
  });
  const list = await marketList(host, stateRoot);
  const rows = list.items.filter((x) => x.id === "git-skill");
  assert.equal(rows.length, 1, "同 (git:<org>, id) 只留一条");
  assert.equal(rows[0].publisher, "git:cas3", "对外 publisher 统一成小写");
  assert.equal(rows[0].at, 2001, "取 (version,at) 更大的那条");
});
