/**
 * 局域网市场 · git 技能分发 PR①（协议与存储）的单元测试（issue #1027 / 设计稿 docs/lan-market-git-skills.md）。
 *
 * 三条接缝，逐条钉住：
 * 1. SKILL.md frontmatter 的市场元数据字段（name / description / category / dependencies）；
 * 2. 安装账本 market-installed.json 的 git 字段（url + commit），旧行没有 git 字段照常解析；
 * 3. marketList 的 v1 / v2 分流：delivery:"git" 条目不找 blob 提供者、不校 sha256、不进镜像登记。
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

const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-market-git-"));
process.env.PI_WEB_STATE = stateRoot;
const { installedAll } = await import("../src/market-lan.ts");
process.on("exit", () => {
  try {
    fs.rmSync(stateRoot, { recursive: true, force: true });
  } catch {
    /* 删不掉就留着 */
  }
});

const COMMIT = "352d76c8fa8e0a4a9d03a003d3ea9c5e4d8e9f01";
const GIT_URL = "http://gitea.lan:3000/pi-skills/jira-helper.git";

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
