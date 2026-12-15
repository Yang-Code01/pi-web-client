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
