/**
 * 局域网市场 · git 技能管理工作台单测与集成测试：
 * 覆盖 bindings.json 基线账本、受控同步保护边界、6 态状态机、3-way 冲突拦截、TOCTOU 护栏、
 * 历史与安全回滚、分支/Tag、载体探测/补建 Mirror 与 Archive/Unarchive。
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-market-git-wb-"));
process.env.PI_WEB_STATE = stateRoot;
process.on("exit", () => {
  try {
    fs.rmSync(stateRoot, { recursive: true, force: true });
  } catch {
    /* 清理失败不阻断测试 */
  }
});

const {
  getBinding,
  putBinding,
  removeBinding,
  isProtectedRepoFile,
  isIgnoredSkillFile,
  normalizeRelPath,
  initialBaseCommitOf,
} = await import("../src/market-git-bindings.ts");
const { computeSyncState, computeThreeWayFiles, parseUnifiedDiff } = await import("../src/market-git-sync.ts");
const { saveMarketGitConfig } = await import("../src/market-git-config.ts");
const { publishGitSkill } = await import("../src/market-git-publish.ts");
const {
  archiveGitSkill,
  commitDiffGitSkill,
  createGitBranch,
  createGitTag,
  historyGitSkill,
  inspectGitSkill,
  probeGitCarriers,
  pullGitSkill,
  resetGitBinding,
  revertGitSkill,
  syncGitMirrors,
} = await import("../src/market-git-workbench.ts");

function git(args, cwd) {
  return execFileSync("git", ["-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  }).trim();
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const txt = Buffer.concat(chunks).toString("utf8");
      try {
        resolve(txt ? JSON.parse(txt) : {});
      } catch {
        resolve({});
      }
    });
  });
}

async function startFakeGitea(token) {
  const state = { repos: new Map(), syncs: [], created: [], migrated: [], tags: [], branches: [] };
  const server = http.createServer(async (req, res) => {
    const send = (code, body) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `token ${token}`) return send(401, { message: "unauthorized" });
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const p = url.pathname.replace(/^\/api\/v1/, "");
    const parts = p.split("/").filter(Boolean).map(decodeURIComponent);

    if (req.method === "GET" && p === "/user") return send(200, { login: "alice" });
    if (req.method === "GET" && parts[0] === "orgs" && parts.length === 2) return send(200, { username: parts[1] });

    if (req.method === "POST" && parts[0] === "orgs" && parts[2] === "repos") {
      const body = await readJsonBody(req);
      const bare = path.join(stateRoot, "gitea", parts[1], `${body.name}-${state.created.length}.git`);
      fs.mkdirSync(bare, { recursive: true });
      git(["init", "--bare", "-q"], bare);
      git(["symbolic-ref", "HEAD", "refs/heads/main"], bare);
      const repo = {
        owner: parts[1],
        name: body.name,
        clone_url: bare,
        html_url: `${state.base}/${parts[1]}/${body.name}`,
        default_branch: "main",
        archived: false,
        mirror: false,
        empty: true,
        updated_at: new Date().toISOString(),
        bare,
      };
      state.repos.set(`${parts[1]}/${body.name}`, repo);
      state.created.push(`${parts[1]}/${body.name}`);
      return send(201, repo);
    }

    if (req.method === "POST" && p === "/repos/migrate") {
      const body = await readJsonBody(req);
      const repo = {
        owner: body.repo_owner,
        name: body.repo_name,
        clone_url: `${state.base}/${body.repo_owner}/${body.repo_name}.git`,
        html_url: `${state.base}/${body.repo_owner}/${body.repo_name}`,
        default_branch: "main",
        archived: false,
        mirror: true,
        original_url: body.clone_addr,
        updated_at: new Date().toISOString(),
      };
      state.repos.set(`${body.repo_owner}/${body.repo_name}`, repo);
      state.migrated.push(`${body.repo_owner}/${body.repo_name}`);
      return send(201, repo);
    }

    if (parts[0] === "repos" && parts.length >= 3) {
      const key = `${parts[1]}/${parts[2]}`;
      const repo = state.repos.get(key);
      if (!repo) return send(404, { message: "not found" });
      if (repo.bare) {
        try {
          git(["rev-parse", "--verify", "refs/heads/main"], repo.bare);
          repo.empty = false;
        } catch {
          repo.empty = true;
        }
      }
      if (req.method === "GET" && parts.length === 3) return send(200, repo);
      if (req.method === "PATCH" && parts.length === 3) {
        const body = await readJsonBody(req);
        if (typeof body.archived === "boolean") repo.archived = body.archived;
        return send(200, repo);
      }
      if (req.method === "GET" && parts[3] === "branches" && parts.length === 4) {
        if (!repo.bare) return send(200, []);
        const raw = git(["for-each-ref", "--format=%(refname:short) %(objectname)", "refs/heads"], repo.bare);
        const list = raw
          .split(/\r?\n/)
          .filter(Boolean)
          .map((l) => {
            const [name, commit] = l.split(" ");
            return { name, commit: { id: commit } };
          });
        return send(200, list);
      }
      if (req.method === "GET" && parts[3] === "branches" && parts.length === 5) {
        if (!repo.bare) return send(404, { message: "no bare" });
        try {
          const id = git(["rev-parse", `refs/heads/${parts[4]}`], repo.bare);
          return send(200, { name: parts[4], commit: { id } });
        } catch {
          return send(404, { message: "no branch" });
        }
      }
      if (req.method === "POST" && parts[3] === "branches") {
        const body = await readJsonBody(req);
        const ref = body.old_ref_name || "main";
        const sha = git(["rev-parse", ref], repo.bare);
        git(["update-ref", `refs/heads/${body.new_branch_name}`, sha], repo.bare);
        state.branches.push(body.new_branch_name);
        return send(201, { name: body.new_branch_name, commit: { id: sha } });
      }
      if (req.method === "POST" && parts[3] === "tags") {
        const body = await readJsonBody(req);
        const sha = git(["rev-parse", body.target || "main"], repo.bare);
        git(["update-ref", `refs/tags/${body.tag_name}`, sha], repo.bare);
        state.tags.push(body.tag_name);
        return send(201, { name: body.tag_name, commit: { sha } });
      }
      if (req.method === "POST" && parts[3] === "mirror-sync") {
        state.syncs.push(key);
        return send(200, {});
      }
    }
    return send(404, { message: `no route ${req.method} ${p}` });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  state.base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  return { state, base: state.base, close: () => new Promise((resolve) => server.close(resolve)) };
}

test("bindings 与受控边界规则：路径安全、保护名单、忽略名单、基线读写", () => {
  assert.equal(normalizeRelPath("prompts/a.md"), "prompts/a.md");
  assert.equal(normalizeRelPath("../evil"), null);
  assert.equal(normalizeRelPath("C:/evil"), null);
  assert.equal(isProtectedRepoFile("README.md"), true);
  assert.equal(isProtectedRepoFile("LICENSE"), true);
  assert.equal(isProtectedRepoFile(".gitea/workflows/check.yml"), true);
  assert.equal(isProtectedRepoFile("SKILL.md"), false);
  assert.equal(isIgnoredSkillFile("node_modules/pkg/index.js"), true);
  assert.equal(isIgnoredSkillFile(".market-meta.json"), true);
  assert.equal(isIgnoredSkillFile("scripts/run.mjs"), false);

  const dir = path.join(stateRoot, "bind-demo");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, ".market-meta.json"), JSON.stringify({ git: { commit: "ABCDEF1234" } }));
  assert.equal(initialBaseCommitOf(dir), "abcdef1234");
  putBinding({
    sourcePath: dir,
    org: "pi-skills",
    id: "bind-demo",
    repoUrl: "https://git.example/pi-skills/bind-demo.git",
    branch: "main",
    baseCommit: "1234567890",
    managedFiles: ["SKILL.md"],
    updatedAt: 1000,
  });
  assert.equal(getBinding(dir)?.baseCommit, "1234567890");
  assert.equal(removeBinding(dir), true);
  assert.equal(getBinding(dir), null);
});

test("parseUnifiedDiff 与 computeThreeWayFiles / computeSyncState: 覆盖 6 态与冲突保护", async () => {
  const parsed = parseUnifiedDiff("@@ -1,2 +1,2 @@\n line1\n-old\n+new\n");
  assert.equal(parsed.ins, 1);
  assert.equal(parsed.del, 1);
  assert.equal(parsed.diff.length, 4);

  const base = new Map([["SKILL.md", Buffer.from("v1\n")]]);
  const local = new Map([["SKILL.md", Buffer.from("local-v2\n")]]);
  const remote = new Map([
    ["SKILL.md", Buffer.from("remote-v2\n")],
    ["README.md", Buffer.from("# Repo Doc\n")],
  ]);
  const out = await computeThreeWayFiles({
    base,
    local,
    remote,
    ignored: ["node_modules/"],
    hasBase: true,
    repoExists: true,
    remoteMoved: true,
  });
  assert.equal(out.hasConflicts, true);
  assert.equal(out.files.find((f) => f.path === "SKILL.md")?.status, "C");
  assert.equal(out.files.find((f) => f.path === "README.md")?.status, "S");
  assert.equal(out.files.find((f) => f.path === "node_modules/")?.status, "I");

  assert.equal(
    computeSyncState({
      repoExists: false,
      archived: false,
      behindCount: 0,
      hasLocalChanges: true,
      hasConflicts: false,
      hasBase: false,
    }),
    "untracked",
  );
  assert.equal(
    computeSyncState({
      repoExists: true,
      archived: true,
      behindCount: 0,
      hasLocalChanges: false,
      hasConflicts: false,
      hasBase: true,
    }),
    "archived",
  );
  assert.equal(
    computeSyncState({
      repoExists: true,
      archived: false,
      behindCount: 2,
      hasLocalChanges: true,
      hasConflicts: false,
      hasBase: true,
    }),
    "diverged",
  );
  assert.equal(
    computeSyncState({
      repoExists: true,
      archived: false,
      behindCount: 2,
      hasLocalChanges: false,
      hasConflicts: false,
      hasBase: true,
    }),
    "behind",
  );
  assert.equal(
    computeSyncState({
      repoExists: true,
      archived: false,
      behindCount: 0,
      hasLocalChanges: true,
      hasConflicts: false,
      hasBase: true,
    }),
    "ahead",
  );
  assert.equal(
    computeSyncState({
      repoExists: true,
      archived: false,
      behindCount: 0,
      hasLocalChanges: false,
      hasConflicts: false,
      hasBase: true,
    }),
    "clean",
  );
});

test("工作台全链路：首发建仓、保护文件保留、冲突拦截、历史/回滚、分支/Tag、Mirror 补建与 Archive", async () => {
  const primary = await startFakeGitea("pat-p");
  const mirror = await startFakeGitea("pat-m");
  try {
    const cfg = await saveMarketGitConfig({
      org: "pi-skills",
      carriers: [
        { url: primary.base, token: "pat-p" },
        { url: mirror.base, token: "pat-m" },
      ],
    });
    const src = path.join(stateRoot, "wb-skill");
    fs.mkdirSync(path.join(src, "node_modules"), { recursive: true });
    fs.writeFileSync(path.join(src, "SKILL.md"), "---\nname: 工作台测试\ndescription: v1\n---\n\n# V1\n");
    fs.writeFileSync(path.join(src, "guide.md"), "guide v1\n");
    fs.writeFileSync(path.join(src, "node_modules", "ignored.js"), "skip");

    // 1. 首发前 inspect -> untracked
    const pre = await inspectGitSkill({ sourcePath: src, id: "wb-skill" });
    assert.equal(pre.ok, true, pre.error);
    assert.equal(pre.state, "untracked");
    assert.equal(
      pre.files?.some((f) => f.status === "I" && f.path.includes("node_modules")),
      true,
    );

    // 2. 首发建仓 + 自定义 commit message + notes + Tag（先只选主载体，留 mirror 测试补建）
    const pub1 = await publishGitSkill({
      sourcePath: src,
      id: "wb-skill",
      name: "工作台测试",
      description: "v1",
      notes: "首发备注",
      message: "feat: initial wb-skill",
      tag: "v1.0.0",
      carrierIds: [cfg.carriers[0].id],
    });
    assert.equal(pub1.ok, true, pub1.error);
    assert.equal(pub1.tag, "v1.0.0");
    assert.equal(getBinding(src)?.baseCommit, pub1.commit);
    const repo = primary.state.repos.get("pi-skills/wb-skill");
    assert.match(git(["log", "-1", "--format=%s", "refs/heads/main"], repo.bare), /initial wb-skill/);
    assert.match(git(["show", "main:SKILL.md"], repo.bare), /首发备注/);

    // 3. 模拟同事在远端添加受保护文件 README.md 与 .gitea/workflows/lint.yml 并修改 SKILL.md
    const peerWork = path.join(stateRoot, "peer-clone");
    git(["clone", "--quiet", repo.bare, peerWork], stateRoot);
    fs.mkdirSync(path.join(peerWork, ".gitea", "workflows"), { recursive: true });
    fs.writeFileSync(path.join(peerWork, "README.md"), "# Keep Me\n");
    fs.writeFileSync(path.join(peerWork, ".gitea", "workflows", "lint.yml"), "name: lint\n");
    fs.writeFileSync(path.join(peerWork, "SKILL.md"), "---\nname: 工作台测试\ndescription: peer-v2\n---\n\n# Peer\n");
    git(["add", "-A"], peerWork);
    git(["commit", "--quiet", "-m", "docs: add README and CI"], peerWork);
    const peerSha = git(["rev-parse", "HEAD"], peerWork);
    git(["push", "--quiet", repo.bare, "HEAD:refs/heads/main"], peerWork);

    // 4. 本地同时修改 SKILL.md -> inspect 必报 diverged + C 冲突 + S 保护文件
    fs.writeFileSync(path.join(src, "SKILL.md"), "---\nname: 工作台测试\ndescription: local-v2\n---\n\n# Local\n");
    const div = await inspectGitSkill({ sourcePath: src, id: "wb-skill" });
    assert.equal(div.state, "diverged");
    assert.equal(div.behindCount, 1);
    assert.equal(div.files?.find((f) => f.path === "SKILL.md")?.status, "C");
    assert.equal(div.files?.find((f) => f.path === "README.md")?.status, "S");
    assert.equal(div.files?.find((f) => f.path === ".gitea/workflows/lint.yml")?.status, "S");

    // 5. TOCTOU 护栏：带旧 baseCommit 或空 baseCommit（带 selectedPaths）发布必须被拒
    const blocked = await publishGitSkill({
      sourcePath: src,
      id: "wb-skill",
      baseCommit: pub1.commit,
      message: "should block",
      carrierIds: [cfg.carriers[0].id],
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.conflict, true);
    assert.equal(blocked.remoteHead, peerSha);

    const blockedEmptyBase = await publishGitSkill({
      sourcePath: src,
      id: "wb-skill",
      baseCommit: "",
      selectedPaths: ["SKILL.md"],
      message: "should block empty base",
      carrierIds: [cfg.carriers[0].id],
    });
    assert.equal(blockedEmptyBase.ok, false);
    assert.equal(blockedEmptyBase.conflict, true);

    // 5b. pullGitSkill 遇冲突时不覆盖本地改动，返回 conflict: true + conflicts 列表
    const pullConflict = await pullGitSkill({ sourcePath: src, id: "wb-skill", branch: "main" });
    assert.equal(pullConflict.ok, false);
    assert.equal(pullConflict.conflict, true);
    assert.ok(pullConflict.conflicts?.includes("SKILL.md"));
    assert.match(fs.readFileSync(path.join(src, "SKILL.md"), "utf8"), /local-v2/);

    // 6. forceOverwrite 仍生成新提交（保留历史）且不误删 README.md / CI
    const forced = await publishGitSkill({
      sourcePath: src,
      id: "wb-skill",
      baseCommit: pub1.commit,
      message: "chore: resolve via local snapshot",
      selectedPaths: ["SKILL.md"],
      forceOverwrite: true,
      carrierIds: [cfg.carriers[0].id],
    });
    assert.equal(forced.ok, true, forced.error);
    assert.equal(git(["show", "main:README.md"], repo.bare), "# Keep Me");
    assert.equal(git(["show", "main:.gitea/workflows/lint.yml"], repo.bare), "name: lint");
    assert.equal(git(["show", "main:guide.md"], repo.bare), "guide v1");

    // 7. 历史与 diff
    const hist = await historyGitSkill({ sourcePath: src, id: "wb-skill" });
    assert.equal(hist.ok, true);
    assert.ok(hist.commits.length >= 3);
    assert.ok(hist.commits.some((c) => c.tags.includes("v1.0.0")));
    const cdiff = await commitDiffGitSkill({ sourcePath: src, id: "wb-skill", commit: forced.commit });
    assert.equal(cdiff.ok, true);
    assert.ok(cdiff.diff.length > 0);

    // 8. 安全回滚到 pub1（生成新 commit 且保留 README.md 与 CI）
    const rev = await revertGitSkill({ sourcePath: src, id: "wb-skill", commit: pub1.commit, mode: "commit" });
    assert.equal(rev.ok, true, rev.error);
    assert.match(git(["show", "main:SKILL.md"], repo.bare), /# V1/);
    assert.equal(git(["show", "main:README.md"], repo.bare), "# Keep Me");
    assert.equal(git(["show", "main:.gitea/workflows/lint.yml"], repo.bare), "name: lint");

    // 9. 分支 / Tag / 探测 / 补建 Mirror / Pull / Binary 保真 / 本地回滚清理 / Archive / Unarchive / ResetBinding
    const br = await createGitBranch({ sourcePath: src, id: "wb-skill", newBranch: "feat/v2", fromRef: "main" });
    assert.equal(br.ok, true);
    const tg = await createGitTag({ sourcePath: src, id: "wb-skill", tag: "v1.1.0", commit: rev.commit });
    assert.equal(tg.ok, true);
    const probed = await probeGitCarriers();
    assert.equal(probed.probes.length, 2);
    assert.equal(probed.probes[0].ok, true);
    assert.equal(probed.probes[0].orgExists, true);
    const synced = await syncGitMirrors({ id: "wb-skill", carrierId: cfg.carriers[1].id, createIfMissing: true });
    assert.equal(synced.ok, true);
    assert.deepEqual(synced.synced, [mirror.base]);
    assert.ok(mirror.state.migrated.includes("pi-skills/wb-skill"));

    // 先把本地 SKILL.md 恢复到基线内容再模拟远端推进，测试 3-way pull 无冲突合并与二进制原字节保真
    const binBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0x00, 0xfe]);
    fs.writeFileSync(
      path.join(src, "SKILL.md"),
      "---\nname: 工作台测试\ndescription: v1\nnotes: 首发备注\n---\n\n# V1\n",
    );
    putBinding({
      sourcePath: src,
      org: "pi-skills",
      id: "wb-skill",
      repoUrl: repo.clone_url,
      branch: "main",
      baseCommit: pub1.commit,
      managedFiles: ["SKILL.md", "guide.md"],
      updatedAt: Date.now(),
    });
    fs.writeFileSync(path.join(src, "extra-local.txt"), "remove on local revert\n");
    git(["pull", "--quiet", "--rebase", "origin", "main"], peerWork);
    fs.writeFileSync(path.join(peerWork, "icon.bin"), binBytes);
    git(["add", "icon.bin"], peerWork);
    git(["commit", "--quiet", "-m", "chore: add binary asset"], peerWork);
    const binSha = git(["rev-parse", "HEAD"], peerWork);
    git(["push", "--quiet", repo.bare, "HEAD:refs/heads/main"], peerWork);

    const pulled = await pullGitSkill({ sourcePath: src, id: "wb-skill", branch: "main" });
    assert.equal(pulled.ok, true, pulled.error);
    assert.equal(pulled.commit, binSha);
    assert.equal(
      fs.readFileSync(path.join(src, "icon.bin")).equals(binBytes),
      true,
      "二进制文件经 snapshotCommit 拉回必须原字节保真",
    );

    // 本地回滚到 pub1：应清理之后新增的未受保护文件 extra-local.txt 与 icon.bin，但保留 node_modules
    const localRev = await revertGitSkill({ sourcePath: src, id: "wb-skill", commit: pub1.commit, mode: "local" });
    assert.equal(localRev.ok, true, localRev.error);
    assert.equal(fs.existsSync(path.join(src, "extra-local.txt")), false);
    assert.equal(fs.existsSync(path.join(src, "icon.bin")), false);
    assert.equal(fs.existsSync(path.join(src, "node_modules", "ignored.js")), true);

    const arch = await archiveGitSkill({ id: "wb-skill", archived: true });
    assert.equal(arch.archived, true);
    assert.equal((await inspectGitSkill({ sourcePath: src, id: "wb-skill" })).state, "archived");
    const unarch = await archiveGitSkill({ id: "wb-skill", archived: false });
    assert.equal(unarch.archived, false);
    assert.equal(resetGitBinding({ sourcePath: src }).removed, true);
  } finally {
    await primary.close();
    await mirror.close();
  }
});

test("CRLF 工作区与发布元数据回写：首发后与旧版遗留本地文件预检都应为 clean", async () => {
  const primary = await startFakeGitea("pat-crlf");
  try {
    const cfg = await saveMarketGitConfig({
      org: "pi-skills",
      carriers: [{ url: primary.base, token: "pat-crlf" }],
    });
    const src = path.join(stateRoot, "crlf-skill");
    fs.mkdirSync(src, { recursive: true });
    const crlf = (s) => s.replace(/\n/g, "\r\n");
    const original = "---\nname: crlf-test\ndescription: 说明\n---\n\n# Body\n";
    fs.writeFileSync(path.join(src, "SKILL.md"), crlf(original));
    fs.writeFileSync(path.join(src, "guide.md"), crlf("guide\nline2\n"));

    const pub = await publishGitSkill({
      sourcePath: src,
      id: "crlf-test",
      name: "crlf-test",
      description: "说明",
      category: "其他",
      carrierIds: [cfg.carriers[0].id],
    });
    assert.equal(pub.ok, true, pub.error);
    const repo = primary.state.repos.get("pi-skills/crlf-test");
    assert.equal(git(["show", "main:SKILL.md"], repo.bare).includes("\r"), false);
    const after = fs.readFileSync(path.join(src, "SKILL.md"), "utf8");
    assert.match(after, /category: "其他"/);
    assert.ok(after.includes("\r\n"), "回写本地 SKILL.md 应保留原 CRLF");

    const clean = await inspectGitSkill({ sourcePath: src, id: "crlf-test" });
    assert.equal(clean.state, "clean", JSON.stringify(clean.files));
    assert.equal((clean.files ?? []).length, 0);

    // 模拟旧版发布留下的本地状态：SKILL.md 仍是发布前的 frontmatter（无引号、无默认分类）。
    fs.writeFileSync(path.join(src, "SKILL.md"), crlf(original));
    const legacy = await inspectGitSkill({ sourcePath: src, id: "crlf-test" });
    assert.equal(legacy.state, "clean", JSON.stringify(legacy.files));

    // 旧状态直接再点一次发布：内容与基线等价时生成空提交，但本地 frontmatter 会被补齐。
    const republish = await publishGitSkill({
      sourcePath: src,
      id: "crlf-test",
      name: "crlf-test",
      description: "说明",
      category: "其他",
      carrierIds: [cfg.carriers[0].id],
    });
    assert.equal(republish.ok, true, republish.error);
    assert.equal(republish.commit, pub.commit);
    assert.match(fs.readFileSync(path.join(src, "SKILL.md"), "utf8"), /category: "其他"/);

    // 本地真正修改内容或元数据仍必须报 ahead。
    fs.writeFileSync(path.join(src, "SKILL.md"), crlf(original.replace("说明", "改过的说明")));
    assert.equal((await inspectGitSkill({ sourcePath: src, id: "crlf-test" })).state, "ahead");
    fs.writeFileSync(path.join(src, "SKILL.md"), crlf(original).replace("# Body", "# Changed"));
    assert.equal((await inspectGitSkill({ sourcePath: src, id: "crlf-test" })).state, "ahead");
  } finally {
    await primary.close();
  }
});

test("发布时表单未填 description：不吞掉本地 CRLF SKILL.md 里新增的 description，且产生真实提交", async () => {
  const primary = await startFakeGitea("pat-crlf-desc");
  try {
    const cfg = await saveMarketGitConfig({
      org: "pi-skills",
      carriers: [{ url: primary.base, token: "pat-crlf-desc" }],
    });
    const src = path.join(stateRoot, "crlf-desc-skill");
    fs.mkdirSync(src, { recursive: true });
    const crlf = (s) => s.replace(/\n/g, "\r\n");
    const withoutDesc = "---\nname: crlf-desc\ncategory: 其他\n---\n\n# Body\n";
    fs.writeFileSync(path.join(src, "SKILL.md"), crlf(withoutDesc));
    const first = await publishGitSkill({
      sourcePath: src,
      id: "crlf-desc",
      name: "crlf-desc",
      description: "",
      category: "其他",
      carrierIds: [cfg.carriers[0].id],
    });
    assert.equal(first.ok, true, first.error);

    // 本地新增 description 作为 frontmatter 的最后一行；表单没填 description（dialog 元数据面板留空）。
    const withDesc = "---\nname: crlf-desc\ncategory: 其他\ndescription: 本地新增的说明\n---\n\n# Body\n";
    fs.writeFileSync(path.join(src, "SKILL.md"), crlf(withDesc));
    const second = await publishGitSkill({
      sourcePath: src,
      id: "crlf-desc",
      name: "crlf-desc",
      description: "",
      category: "其他",
      carrierIds: [cfg.carriers[0].id],
    });
    assert.equal(second.ok, true, second.error);
    assert.notEqual(second.commit, first.commit, "应当推送一个新提交，而不是空提交");
    const repo = primary.state.repos.get("pi-skills/crlf-desc");
    assert.match(git(["show", "main:SKILL.md"], repo.bare), /description: "本地新增的说明"/);
    const local = fs.readFileSync(path.join(src, "SKILL.md"), "utf8");
    assert.match(local, /description: "本地新增的说明"/);
    assert.equal((await inspectGitSkill({ sourcePath: src, id: "crlf-desc" })).state, "clean");
  } finally {
    await primary.close();
  }
});
