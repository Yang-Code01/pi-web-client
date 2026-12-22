/**
 * 局域网市场 · git 技能安装 / 更新 / 离线缓存与配置门禁的流程测试（issue #1027 PR②③）。
 *
 * 用本机临时裸仓当 Gitea 仓库：真走 git fetch / 检出 / 重新安装、账本 commit 记账与离线回退。
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-market-git-flow-"));
process.env.PI_WEB_STATE = stateRoot;
process.on("exit", () => {
  try {
    fs.rmSync(stateRoot, { recursive: true, force: true });
  } catch {
    /* 删不掉就留着 */
  }
});

const { marketInstall, marketList } = await import("../src/market-lan.ts");
const { normalizeGitRef } = await import("../src/market-git.ts");
const { installedAll } = await import("../src/market-store.ts");
const { updateSkillFrontmatter } = await import("../src/market-git-skill.ts");
const { saveMarketGitConfig, readMarketGitConfig, marketGitConfigView, carrierIdOf } =
  await import("../src/market-git-config.ts");
const { gitCandidates } = await import("../src/market-git-install.ts");
const { frontmatter } = await import("../src/skills.ts");

const SELF = "node-a";
const STATUS = { nodeId: SELF, nickname: "小 A", hostname: "host-a", port: 7865, online: [] };

function git(args, cwd) {
  return execFileSync("git", ["-c", "user.name=测试", "-c", "user.email=test@example.com", ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  }).trim();
}

let repoNo = 0;
function makeRepo(version = 1) {
  repoNo += 1;
  const base = path.join(stateRoot, `repo-${repoNo}`);
  const work = path.join(base, "work");
  const bare = path.join(base, "bare.git");
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(bare, { recursive: true });
  fs.writeFileSync(
    path.join(work, "SKILL.md"),
    `---\nname: 演示技能\ndescription: 测试用技能\ncategory: 公司/演示\ndependencies: |\n  无\n---\n\n# 正文 v${version}\n`,
  );
  fs.writeFileSync(path.join(work, "note.txt"), `v${version}\n`);
  git(["init", "-q"], work);
  git(["symbolic-ref", "HEAD", "refs/heads/main"], work);
  git(["init", "--bare", "-q"], bare);
  git(["add", "-A"], work);
  git(["commit", "--quiet", "-m", `v${version}`], work);
  const sha = git(["rev-parse", "HEAD"], work);
  git(["push", "--quiet", bare, "HEAD:refs/heads/main"], work);
  return {
    bare,
    work,
    sha,
    commitVersion: (n) => {
      fs.writeFileSync(path.join(work, "note.txt"), `v${n}\n`);
      git(["add", "-A"], work);
      git(["commit", "--quiet", "-m", `v${n}`], work);
      const next = git(["rev-parse", "HEAD"], work);
      git(["push", "--quiet", bare, "HEAD:refs/heads/main"], work);
      return next;
    },
  };
}

function fakeHost(manifest) {
  return {
    view: () => ({ enabled: true, running: true, reason: "", status: STATUS }),
    marketManifestLocal: async () => manifest,
    marketManifestRemote: async () => {
      throw new Error("404");
    },
    marketBlobRemote: async () => {
      throw new Error("没有字节");
    },
    marketPublishLocal: async () => ({}),
  };
}

const HTTP_GIT_URL = "http://127.0.0.1:1/pi-skills/git-skill.git";

function gitRecord(url, commit, at = 2000) {
  return {
    schema: "pi-lan-market/1",
    action: "publish",
    publisher: SELF,
    id: "git-skill",
    type: "skill",
    name: "演示技能",
    description: "测试用技能",
    version: 1,
    category: "公司/演示",
    nickname: "小 A",
    hostname: "host-a",
    at,
    delivery: "git",
    size: 0,
    sha256: "b".repeat(64),
    dependencies: "无",
    notes: "",
    git: { url, commit },
  };
}

test("normalizeGitRef: 只放行 http(s)/ssh/git 协议与 scp 形式，拒绝参数注入与 ext/file", () => {
  const commit = "a".repeat(40);
  assert.deepEqual(normalizeGitRef({ url: "https://gitea.example.com/o/r.git", commit }), {
    url: "https://gitea.example.com/o/r.git",
    commit,
  });
  assert.equal(normalizeGitRef({ url: "git@gitea.example.com:o/r.git", commit })?.url, "git@gitea.example.com:o/r.git");
  for (const url of ["-u--help", "ext::sh -c id", "file:///tmp/r.git", "javascript:alert(1)", "http:///no-host"]) {
    assert.equal(normalizeGitRef({ url, commit }), undefined, url);
  }
});

function manifestOf(rec) {
  return {
    schema: "pi-lan-market/1",
    proto: 1,
    nodeId: SELF,
    nickname: "小 A",
    hostname: "host-a",
    generatedAt: Date.now(),
    published: [rec],
    tombstones: [],
    blobs: [],
  };
}

test("updateSkillFrontmatter: 替换顶层块标量并保留其余键与正文", () => {
  const text = "---\nname: 旧名\ndescription: >\n  第一行\n  第二行\ntools: bash\n---\n\n# 正文\n";
  const next = updateSkillFrontmatter(text, {
    name: "新名",
    description: "新的描述",
    category: "公司/演示",
    dependencies: "Node >= 22",
  });
  const fm = frontmatter(next);
  assert.equal(fm.name, "新名");
  assert.equal(fm.description, "新的描述");
  assert.equal(fm.category, "公司/演示");
  assert.equal(fm.dependencies, "Node >= 22");
  assert.match(next, /tools: bash/);
  assert.match(next, /# 正文/);
  assert.doesNotMatch(next, /第一行/);
});

test("updateSkillFrontmatter: 没有 frontmatter 时在开头建一段", () => {
  const next = updateSkillFrontmatter("# 只有正文\n", { name: "n", description: "d" });
  assert.match(next, /^---\n/);
  assert.equal(frontmatter(next).name, "n");
  assert.match(next, /# 只有正文/);
});

test("updateSkillFrontmatter: frontmatter 缺少闭合 --- 时报错而不是重复老内容", () => {
  assert.throws(() => updateSkillFrontmatter("---\nname: 旧名\n", { name: "新名" }), /缺少闭合的 ---/);
});

test("updateSkillFrontmatter: 替换多行 plain 标量与嵌套映射时连缩进续行一起清掉", () => {
  const text = "---\nname: 旧名\ndescription: 第一行\n  第二行\ncategory:\n  nested: x\n---\n\n# 正文\n";
  const next = updateSkillFrontmatter(text, { name: "新名", description: "新描述", category: "新分类" });
  assert.doesNotMatch(next, /第二行/);
  assert.doesNotMatch(next, /nested: x/);
  assert.equal(frontmatter(next).description, "新描述");
  assert.match(next, /# 正文/);
});

test("updateSkillFrontmatter: 块标量里的缩进 --- 不当成 frontmatter 闭合", () => {
  const text = "---\nname: 旧名\ndescription: |\n  第一段\n  ---\n  第二段\ncategory: 旧分类\n---\n\n# 正文\n";
  const next = updateSkillFrontmatter(text, { name: "新名", description: "新描述", category: "新分类" });
  assert.equal(frontmatter(next).name, "新名");
  assert.equal(frontmatter(next).category, "新分类");
  assert.equal(frontmatter(next).description, "新描述");
  assert.doesNotMatch(next, /第一段/);
  assert.match(next, /# 正文/);
});

test("frontmatter: 含双引号与反斜杠的值写出后再读回不丢转义", () => {
  const raw = 'say "hi" \\ path';
  const next = updateSkillFrontmatter("---\nname: x\n---\n", { description: raw });
  assert.equal(frontmatter(next).description, raw);
});

test("git 载体配置：规范化 URL、按 id 去重、组织校验", async () => {
  const view = await saveMarketGitConfig({
    org: "pi-skills",
    carriers: [{ url: "https://gitea.example.com/" }, { url: "ftp://bad" }, { url: "https://gitea.example.com" }],
  });
  assert.equal(view.org, "pi-skills");
  assert.equal(view.carriers.length, 1);
  assert.equal(view.carriers[0].url, "https://gitea.example.com");
  assert.equal(view.carriers[0].hasToken, false);
  assert.equal(readMarketGitConfig().org, "pi-skills");
  assert.equal(marketGitConfigView().carriers[0].hasToken, false);
  const many = Array.from({ length: 21 }, (_, i) => ({ url: `https://gitea${i + 1}.example.com` }));
  const overflow = await saveMarketGitConfig({
    org: "pi-skills",
    carriers: [...many.slice(0, 20), { ...many[20], token: "overflow-pat" }],
  });
  assert.equal(overflow.carriers.length, 20);
  const overflowPat = path.join(stateRoot, "market-git", "pat", `${carrierIdOf("https://gitea21.example.com")}.secret`);
  assert.equal(fs.existsSync(overflowPat), false, "被截断的第 21 个载体不写 PAT");
  await assert.rejects(saveMarketGitConfig({ org: "bad/org", carriers: [{ url: "https://gitea.example.com" }] }));
  fs.rmSync(path.join(stateRoot, "market-git"), { recursive: true, force: true });
});

test("gitCandidates: 主地址在前，其余配置载体按同名 mirror 追加并去重", () => {
  const carriers = [
    { id: "a", url: "https://g1.example.com" },
    { id: "b", url: "https://g2.example.com" },
  ];
  const list = gitCandidates("https://g1.example.com/pi-skills/demo.git", "pi-skills", "demo", carriers);
  assert.equal(list.length, 2);
  assert.equal(list[0].kind, "primary");
  assert.equal(list[0].carrier?.id, "a");
  assert.equal(list[1].url, "https://g2.example.com/pi-skills/demo.git");
  assert.equal(list[1].kind, "mirror");
});

test("marketInstall: git 安装 / 更新检测 / 远端回滚 / 离线缓存回退", async () => {
  const repo = makeRepo(1);
  // 把合法的 https 地址在测试里重写到本机裸仓，走完整 manifest → gate → git fetch 链路。
  const bareUrl = `file:///${repo.bare.replace(/\\/g, "/")}`;
  process.env.GIT_CONFIG_COUNT = "1";
  process.env.GIT_CONFIG_KEY_0 = `url.${bareUrl}.insteadOf`;
  process.env.GIT_CONFIG_VALUE_0 = HTTP_GIT_URL;
  try {
    const rec1 = gitRecord(HTTP_GIT_URL, repo.sha, 2000);
    const installed1 = await marketInstall(
      fakeHost(manifestOf(rec1)),
      { cli: "pi" },
      stateRoot,
      SELF,
      "git-skill",
      "global",
      {},
    );
    assert.equal(installed1.ok, true, installed1.error);
    const target = path.join(stateRoot, "market-home", "skills", "git-skill");
    assert.match(fs.readFileSync(path.join(target, "note.txt"), "utf8"), /v1/);
    const row1 = installedAll(stateRoot).find((r) => r.publisher === SELF && r.id === "git-skill");
    assert.deepEqual(row1?.git, { url: HTTP_GIT_URL, commit: repo.sha });
    assert.equal(row1?.gitSource, "primary");

    const sha2 = repo.commitVersion(2);
    const list = await marketList(fakeHost(manifestOf(gitRecord(HTTP_GIT_URL, sha2, 3000))), stateRoot);
    const item = list.items.find((x) => x.id === "git-skill");
    assert.equal(item?.installed, true);
    assert.equal(item?.installedPath, target, "marketList 暴露账本 installedPath 供工作台与收藏精确联动");
    assert.equal(item?.hasUpdate, true, "远端 commit 变了就是有新版本");
    const updated = await marketInstall(
      fakeHost(manifestOf(gitRecord(HTTP_GIT_URL, sha2, 3000))),
      { cli: "pi" },
      stateRoot,
      SELF,
      "git-skill",
      "global",
      {},
    );
    assert.equal(updated.ok, true, updated.error);
    assert.match(fs.readFileSync(path.join(target, "note.txt"), "utf8"), /v2/);
    assert.equal(installedAll(stateRoot).find((r) => r.publisher === SELF && r.id === "git-skill")?.git?.commit, sha2);

    // 远端回滚到旧 commit：本地缓存里两个 commit 都在，不算「领先」，不提示更新。
    const rolledBack = await marketList(fakeHost(manifestOf(gitRecord(HTTP_GIT_URL, repo.sha, 3500))), stateRoot);
    assert.equal(rolledBack.items.find((x) => x.id === "git-skill")?.hasUpdate, false);

    // 远端不可达：marketInstall 走本地缓存退回已装 commit，标 offline。
    const moved = `${repo.bare}.away`;
    fs.renameSync(repo.bare, moved);
    try {
      const offline = await marketInstall(
        fakeHost(manifestOf(gitRecord(HTTP_GIT_URL, "d".repeat(40), 4000))),
        { cli: "pi" },
        stateRoot,
        SELF,
        "git-skill",
        "global",
        {},
      );
      assert.equal(offline.ok, true, offline.error);
      assert.equal(offline.source, "offline");
      assert.equal(offline.commit, sha2);
      const row = installedAll(stateRoot).find((r) => r.publisher === SELF && r.id === "git-skill");
      assert.equal(row?.gitSource, "offline");
      assert.equal(row?.git?.commit, sha2);
    } finally {
      fs.renameSync(moved, repo.bare);
    }
  } finally {
    delete process.env.GIT_CONFIG_COUNT;
    delete process.env.GIT_CONFIG_KEY_0;
    delete process.env.GIT_CONFIG_VALUE_0;
  }
});
