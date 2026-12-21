/**
 * 局域网市场 · git 技能发布与仓库枚举（issue #1027 PR③④）的契约测试。
 *
 * 用两个本机假 Gitea HTTP 服务 + 临时裸仓：验证首发建仓、SKILL.md frontmatter 写入、push 主载体、
 * 从载体建 mirror 并触发 mirror-sync；再验证按组织枚举、archived 过滤、元数据读取与双写 manifest。
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-market-gitea-"));
process.env.PI_WEB_STATE = stateRoot;
process.on("exit", () => {
  try {
    fs.rmSync(stateRoot, { recursive: true, force: true });
  } catch {
    /* 删不掉就留着 */
  }
});

const { saveMarketGitConfig, carrierIdOf } = await import("../src/market-git-config.ts");
const { publishGitSkill } = await import("../src/market-git-publish.ts");
const { listGitCatalog } = await import("../src/market-git-catalog.ts");
const { giteaCreateOrgRepo } = await import("../src/market-git-api.ts");
const { frontmatter } = await import("../src/skills.ts");

function git(args, cwd) {
  return execFileSync("git", ["-c", "user.name=测试", "-c", "user.email=test@example.com", ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  }).trim();
}

function makeBareWithCommit(files) {
  const base = fs.mkdtempSync(path.join(stateRoot, "seed-"));
  const work = path.join(base, "work");
  const bare = path.join(base, "repo.git");
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(bare, { recursive: true });
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(work, name), content);
  git(["init", "-q"], work);
  git(["symbolic-ref", "HEAD", "refs/heads/main"], work);
  git(["init", "--bare", "-q"], bare);
  git(["add", "-A"], work);
  git(["commit", "--quiet", "-m", "seed"], work);
  git(["push", "--quiet", bare, "HEAD:refs/heads/main"], work);
  return { bare, commit: git(["rev-parse", "HEAD"], work) };
}

function bodyOf(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      try {
        resolve(text ? JSON.parse(text) : {});
      } catch {
        resolve({});
      }
    });
  });
}

async function startFakeGitea(expectedToken) {
  const state = { repos: new Map(), syncs: [], created: [], migrated: [], fail: false };
  const server = http.createServer(async (req, res) => {
    const send = (code, body) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    try {
      if (state.fail) return send(500, { message: "gitea down" });
      if (req.headers.authorization !== `token ${expectedToken}`) return send(401, { message: "unauthorized" });
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const p = url.pathname.replace(/^\/api\/v1/, "");
      const parts = p.split("/").filter(Boolean).map(decodeURIComponent);
      if (req.method === "GET" && p === "/user") return send(200, { login: "tester", email: "tester@example.com" });
      if (req.method === "GET" && parts[0] === "orgs" && parts[2] === "repos") {
        const org = parts[1];
        return send(
          200,
          [...state.repos.values()].filter((r) => r.owner === org),
        );
      }
      if (req.method === "POST" && parts[0] === "orgs" && parts[2] === "repos") {
        const org = parts[1];
        const body = await bodyOf(req);
        const name = String(body.name ?? "");
        if (!name) return send(422, { message: "name required" });
        const bare = path.join(stateRoot, "gitea", org, `${name}-${state.created.length}.git`);
        fs.mkdirSync(bare, { recursive: true });
        git(["init", "--bare", "-q"], bare);
        const repo = {
          owner: org,
          name,
          clone_url: bare,
          html_url: `${state.base}/${org}/${name}`,
          default_branch: "main",
          archived: false,
          mirror: false,
          updated_at: new Date().toISOString(),
          empty: true,
          bare,
        };
        state.repos.set(`${org}/${name}`, repo);
        state.created.push(`${org}/${name}`);
        return send(201, repo);
      }
      if (req.method === "POST" && p === "/repos/migrate") {
        const body = await bodyOf(req);
        const org = String(body.repo_owner ?? "");
        const name = String(body.repo_name ?? "");
        const repo = {
          owner: org,
          name,
          clone_url: `${state.base}/${org}/${name}.git`,
          html_url: `${state.base}/${org}/${name}`,
          default_branch: "main",
          archived: false,
          mirror: true,
          original_url: String(body.clone_addr ?? ""),
          updated_at: new Date().toISOString(),
          empty: false,
        };
        state.repos.set(`${org}/${name}`, repo);
        state.migrated.push(`${org}/${name}`);
        return send(201, repo);
      }
      if (req.method === "GET" && parts[0] === "repos" && parts.length === 3) {
        const repo = state.repos.get(`${parts[1]}/${parts[2]}`);
        if (!repo) return send(404, { message: "not found" });
        if (repo.bare) {
          try {
            git(["rev-parse", "--verify", "refs/heads/main"], repo.bare);
            repo.empty = false;
          } catch {
            repo.empty = true;
          }
        }
        return send(200, repo);
      }
      if (req.method === "POST" && parts[0] === "repos" && parts[3] === "mirror-sync") {
        const repo = state.repos.get(`${parts[1]}/${parts[2]}`);
        if (!repo) return send(404, { message: "not found" });
        if (!repo.mirror) return send(400, { message: "not a mirror" });
        state.syncs.push(`${parts[1]}/${parts[2]}`);
        return send(200, {});
      }
      if (req.method === "GET" && parts[0] === "repos" && parts[3] === "raw") {
        const repo = state.repos.get(`${parts[1]}/${parts[2]}`);
        if (!repo?.bare) return send(404, { message: "no repo" });
        const file = parts.slice(4).join("/");
        const ref = url.searchParams.get("ref") ?? repo.default_branch ?? "main";
        try {
          const content = git(["show", `${ref}:${file}`], repo.bare);
          res.writeHead(200, { "content-type": "text/plain" });
          return res.end(content);
        } catch {
          return send(404, { message: "no file" });
        }
      }
      if (req.method === "GET" && parts[0] === "repos" && parts[3] === "branches") {
        const repo = state.repos.get(`${parts[1]}/${parts[2]}`);
        if (!repo?.bare) return send(404, { message: "no repo" });
        try {
          const id = git(["rev-parse", `refs/heads/${parts[4]}`], repo.bare);
          return send(200, { commit: { id } });
        } catch {
          return send(404, { message: "no branch" });
        }
      }
      return send(404, { message: `no route ${req.method} ${p}` });
    } catch (err) {
      return send(500, { message: String(err?.message ?? err) });
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  state.base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  return { state, base: state.base, close: () => new Promise((resolve) => server.close(resolve)) };
}

function sourceSkill(dir, version = 1) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "SKILL.md"),
    `---\nname: 旧名字\ndescription: 旧描述\ncategory: 旧分类\n---\n\n# 技能正文 v${version}\n`,
  );
  fs.writeFileSync(path.join(dir, "helper.txt"), `helper v${version}\n`);
}

test("publishGitSkill: 首发建仓 + frontmatter 写入 + push 主载体 + 从载体 mirror 同步", async () => {
  const primary = await startFakeGitea("pat-primary");
  const secondary = await startFakeGitea("pat-secondary");
  try {
    const cfg = await saveMarketGitConfig({
      org: "pi-skills",
      carriers: [
        { url: primary.base, token: "pat-primary" },
        { url: secondary.base, token: "pat-secondary" },
      ],
    });
    const ids = cfg.carriers.map((c) => c.id);
    assert.equal(ids.length, 2);
    const emptySrc = path.join(stateRoot, "publish-empty");
    fs.mkdirSync(emptySrc, { recursive: true });
    const missingSkill = await publishGitSkill({ sourcePath: emptySrc, id: "no-skill", name: "无 SKILL" });
    assert.equal(missingSkill.ok, false);
    assert.match(missingSkill.error ?? "", /SKILL\.md/);
    const src = path.join(stateRoot, "publish-src");
    sourceSkill(src, 1);
    const out = await publishGitSkill({
      sourcePath: src,
      id: "demo-skill",
      name: "演示技能",
      description: "发布表单描述",
      category: "公司/演示",
      dependencies: "Node >= 22",
      publisher: "node-a",
      carrierIds: ids,
    });
    assert.equal(out.ok, true, out.error);
    assert.match(out.commit ?? "", /^[0-9a-f]{40}$/);
    assert.deepEqual(out.mirrors, [secondary.base]);
    assert.ok(primary.state.created.includes("pi-skills/demo-skill"));
    const repo = primary.state.repos.get("pi-skills/demo-skill");
    assert.ok(repo?.bare);
    assert.equal(git(["rev-parse", "refs/heads/main"], repo.bare), out.commit);
    const skillMd = git(["show", "main:SKILL.md"], repo.bare);
    const fm = frontmatter(skillMd);
    assert.equal(fm.name, "演示技能");
    assert.equal(fm.description, "发布表单描述");
    assert.equal(fm.category, "公司/演示");
    assert.equal(fm.dependencies, "Node >= 22");
    assert.match(git(["show", "main:helper.txt"], repo.bare), /helper v1/);
    assert.ok(secondary.state.migrated.includes("pi-skills/demo-skill"));
    assert.deepEqual(secondary.state.syncs, ["pi-skills/demo-skill"]);

    // 第二次发布：已有仓库走 clone + 覆盖 + push，不重复建仓，从载体再同步一次。
    sourceSkill(src, 2);
    const next = await publishGitSkill({
      sourcePath: src,
      id: "demo-skill",
      name: "演示技能",
      description: "第二版描述",
      category: "公司/演示",
      dependencies: "无",
      publisher: "node-a",
      carrierIds: ids,
    });
    assert.equal(next.ok, true, next.error);
    assert.notEqual(next.commit, out.commit);
    assert.equal(primary.state.created.length, 1);
    assert.equal(git(["show", "main:helper.txt"], repo.bare), "helper v2");
    assert.match(git(["show", "main:SKILL.md"], repo.bare), /第二版描述/);
    assert.equal(secondary.state.syncs.length, 2);
  } finally {
    await primary.close();
    await secondary.close();
  }
});

test("giteaCreateOrgRepo: 组织不存在时给出先建组织的提示", async () => {
  const fetchImpl = async () =>
    new Response(JSON.stringify({ message: "org not found" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  await assert.rejects(
    giteaCreateOrgRepo("https://gitea.example.com", "pi-skills", "demo", "pat", { fetchImpl }),
    /组织「pi-skills」不存在.*先.*创建/,
  );
});

test("listGitCatalog: 按组织枚举、archived 过滤、读 SKILL.md 元数据并双写 manifest（含 archive 清理与复活）", async () => {
  const gitea = await startFakeGitea("pat-catalog");
  try {
    const org = "pi-skills";
    const skillBare = makeBareWithCommit({
      "SKILL.md":
        "---\nname: Jira 助手\ndescription: >\n  从工单生成用例\ncategory: 公司/售后\ndependencies: Node >= 22\n---\n",
    });
    const archivedBare = makeBareWithCommit({ "SKILL.md": "---\nname: 已归档\n---\n" });
    gitea.state.repos.set(`${org}/jira-helper`, {
      owner: org,
      name: "jira-helper",
      clone_url: `${gitea.base}/${org}/jira-helper.git`,
      html_url: `${gitea.base}/${org}/jira-helper`,
      default_branch: "main",
      archived: false,
      mirror: false,
      updated_at: "2026-12-15T10:00:00.000Z",
      bare: skillBare.bare,
    });
    gitea.state.repos.set(`${org}/archived-skill`, {
      owner: org,
      name: "archived-skill",
      clone_url: `${gitea.base}/${org}/archived-skill.git`,
      html_url: `${gitea.base}/${org}/archived-skill`,
      default_branch: "main",
      archived: true,
      mirror: false,
      updated_at: "2026-12-15T09:00:00.000Z",
      bare: archivedBare.bare,
    });
    await saveMarketGitConfig({ org, carriers: [{ url: gitea.base, token: "pat-catalog" }] });
    assert.equal(carrierIdOf(gitea.base).length, 12);
    const manifestState = { published: [], tombstones: [] };
    const duals = [];
    const host = {
      marketManifestLocal: async () => manifestState,
      marketPublishLocal: async (frame) => {
        duals.push(frame);
        const len = frame.readUInt32BE(0);
        const body = JSON.parse(frame.subarray(4, 4 + len).toString("utf8"));
        if (body.action === "delete") manifestState.tombstones.push(body);
        else manifestState.published.push(body);
        return {};
      },
    };
    const out = await listGitCatalog(host);
    assert.deepEqual(out.errors, []);
    assert.equal(out.records.length, 1, "archived 仓库不列");
    const rec = out.records[0];
    assert.equal(rec.id, "jira-helper");
    assert.equal(rec.delivery, "git");
    assert.equal(rec.type, "skill");
    assert.equal(rec.name, "Jira 助手");
    assert.equal(rec.description, "从工单生成用例");
    assert.equal(rec.category, "公司/售后");
    assert.equal(rec.dependencies, "Node >= 22");
    assert.equal(rec.publisher, `git:${org}`);
    assert.deepEqual(rec.git, {
      url: `${gitea.base}/${org}/jira-helper.git`,
      commit: skillBare.commit,
    });
    assert.match(rec.sha256, /^[0-9a-f]{64}$/);
    assert.equal(duals.length, 1, "枚举结果双写进本机 manifest");
    const frame = duals[0];
    const len = frame.readUInt32BE(0);
    const manifest = JSON.parse(frame.subarray(4, 4 + len).toString("utf8"));
    assert.equal(manifest.action, "mirror");
    assert.equal(manifest.delivery, "git");
    assert.deepEqual(manifest.git, rec.git);

    // archive 后再次枚举：不返回该仓库，并给本机 manifest 里旧记录发 delete 墓碑。
    gitea.state.repos.get(`${org}/jira-helper`).archived = true;
    const archived = await listGitCatalog(host);
    assert.deepEqual(archived.records, []);
    const tomb = manifestState.tombstones.find((t) => t.publisher === `git:${org}` && t.id === "jira-helper");
    assert.ok(tomb, "archive 后写墓碑清理旧 manifest 记录");
    assert.equal(tomb.action, "delete");
    assert.ok(tomb.version > rec.version);

    // unarchive 后再次枚举：记录 version/at 抬到墓碑之上，能复活。
    gitea.state.repos.get(`${org}/jira-helper`).archived = false;
    const revived = await listGitCatalog(host);
    assert.equal(revived.records.length, 1);
    assert.ok(revived.records[0].version > tomb.version);
    assert.ok(revived.records[0].at > tomb.at);

    // 枚举失败（瞬时不可达）不能把本机旧 manifest 记录当删仓清理。
    const tombCount = manifestState.tombstones.length;
    gitea.state.fail = true;
    const failed = await listGitCatalog(host);
    assert.ok(failed.errors.length > 0);
    assert.equal(manifestState.tombstones.length, tombCount);
  } finally {
    await gitea.close();
  }
});

test("marketList: 组织枚举不到已删仓库时，别的节点的旧记录不显示，并写规范化 publisher 的墓碑", async () => {
  const { marketList } = await import("../src/market-lan.ts");
  const gitea = await startFakeGitea("pat-catalog");
  try {
    // 组织里已经没有 jira-helper（仓库被删）；本机配置写的是 CAS3，旧记录来自另一个配置成小写的节点。
    await saveMarketGitConfig({ org: "CAS3", carriers: [{ url: gitea.base, token: "pat-catalog" }] });
    const localManifest = {
      schema: "pi-lan-market/1",
      proto: 1,
      nodeId: "node-a",
      nickname: "小 A",
      hostname: "host-a",
      generatedAt: Date.now(),
      published: [],
      tombstones: [],
      blobs: [],
    };
    const remoteManifest = {
      ...localManifest,
      nodeId: "node-b",
      nickname: "小 B",
      published: [
        {
          schema: "pi-lan-market/1",
          action: "publish",
          publisher: "git:cas3",
          id: "jira-helper",
          type: "skill",
          name: "Jira 助手",
          description: "生成用例",
          version: 1,
          category: "",
          nickname: "cas3",
          hostname: "host-b",
          at: 5000,
          delivery: "git",
          size: 0,
          sha256: "c".repeat(64),
          dependencies: "",
          notes: "",
          git: { url: `${gitea.base}/CAS3/jira-helper.git`, commit: "a".repeat(40) },
        },
      ],
      blobs: [],
    };
    const written = [];
    const host = {
      view: () => ({
        enabled: true,
        running: true,
        reason: "",
        status: {
          nodeId: "node-a",
          nickname: "小 A",
          hostname: "host-a",
          port: 7865,
          online: [{ nodeId: "node-b", nickname: "小 B", hostname: "host-b", addr: "10.0.0.2", port: 7865 }],
        },
      }),
      marketManifestLocal: async () => localManifest,
      marketManifestRemote: async () => remoteManifest,
      marketBlobRemote: async () => {
        throw new Error("没有字节");
      },
      marketPublishLocal: async (frame) => {
        const len = frame.readUInt32BE(0);
        const body = JSON.parse(frame.subarray(4, 4 + len).toString("utf8"));
        if (body.action === "delete") {
          written.push(body);
          localManifest.tombstones.push(body);
        }
        return {};
      },
    };
    const list = await marketList(host, stateRoot);
    assert.equal(
      list.items.find((x) => x.id === "jira-helper"),
      undefined,
      "枚举不到的已删仓库不显示",
    );
    const tomb = written.find((t) => t.publisher === "git:cas3" && t.id === "jira-helper");
    assert.ok(tomb, "把规范化 publisher 的墓碑写进本机 manifest，别个节点也会收敛");
    assert.ok(tomb.version > 1);
  } finally {
    await gitea.close();
  }
});
