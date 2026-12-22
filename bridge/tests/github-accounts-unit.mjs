/**
 * gh 多账号管理、凭证对齐与 AI 动态感知扩展单测（D615）。
 *
 *   node --experimental-strip-types bridge/tests/github-accounts-unit.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "pi-gh-accts-")));
process.env.PI_WEB_STATE = path.join(tmp, "state");
process.env.PI_AGENT_DIR = path.join(tmp, "agent");
fs.mkdirSync(process.env.PI_WEB_STATE, { recursive: true });
fs.mkdirSync(process.env.PI_AGENT_DIR, { recursive: true });

const {
  fetchAccountDetail,
  findWorkspaceAccount,
  gitCredEnv,
  handleGithubAccountRoute,
  normalizeWsKey,
  parseOauthScopes,
  readGlobalGithubAccount,
  resetGithubAccountCaches,
} = await import("../src/github-accounts.ts");
const { handleGithub } = await import("../src/github.ts");
const { formatGithubContextSection } = await import("../ext/github-context.ts");

test("normalizeWsKey 与 findWorkspaceAccount：Windows 大小写归一且优先仓库根", () => {
  assert.equal(normalizeWsKey("E:\\Repo\\Sub\\", "win32"), path.resolve("E:\\Repo\\Sub").toLowerCase());
  const map = {
    [normalizeWsKey("/repo/main")]: "root-acct",
    [normalizeWsKey("/repo/other-cwd")]: "cwd-acct",
  };
  assert.equal(findWorkspaceAccount(map, "/repo/wt-a", "/repo/main"), "root-acct");
  assert.equal(findWorkspaceAccount(map, "/repo/other-cwd", "/repo/unknown"), "cwd-acct");
  assert.equal(findWorkspaceAccount(map, "/repo/none", "/repo/none"), null);
});

test("parseOauthScopes：区分 classic 与 fine-grained PAT", () => {
  assert.deepEqual(parseOauthScopes("repo, read:org, workflow", "gh"), {
    scopes: ["repo", "read:org", "workflow"],
    scopesKind: "classic",
  });
  assert.deepEqual(parseOauthScopes(null, "pat"), {
    scopes: [],
    scopesKind: "fine-grained",
  });
  assert.deepEqual(parseOauthScopes("", "gh"), {
    scopes: [],
    scopesKind: "none",
  });
});

test("gitCredEnv：追加而非覆盖 GIT_CONFIG_COUNT，且支持 PI_WEB_GIT_CRED_ALIGN=0 回退", () => {
  delete process.env.PI_WEB_GIT_CRED_ALIGN;
  const env = gitCredEnv({ GIT_CONFIG_COUNT: "1" }, "/app/bridge/src", ".ts");
  assert.equal(env.GIT_CONFIG_COUNT, "3");
  assert.equal(env.GIT_CONFIG_KEY_1, "credential.https://github.com.helper");
  assert.equal(env.GIT_CONFIG_VALUE_1, "");
  assert.equal(env.GIT_CONFIG_KEY_2, "credential.https://github.com.helper");
  assert.match(env.GIT_CONFIG_VALUE_2, /github-git-cred\.ts/);

  process.env.PI_WEB_GIT_CRED_ALIGN = "0";
  try {
    assert.deepEqual(gitCredEnv({}, "/app/bridge/src", ".ts"), {});
  } finally {
    delete process.env.PI_WEB_GIT_CRED_ALIGN;
  }
});

test("formatGithubContextSection：首次无变更提示，切换后显式提示从 A 切到 B", () => {
  const ctx = {
    ok: true,
    login: "alice",
    source: "workspace",
    workspaceRoot: "/repo/main",
    repo: "org/repo",
    ghVersion: "2.102.0",
    realGh: true,
    gitAlign: true,
  };
  const first = formatGithubContextSection(ctx, "");
  assert.match(first, /当前生效账号：alice/);
  assert.doesNotMatch(first, /变更提示/);

  const switched = formatGithubContextSection({ ...ctx, login: "bob", source: "session" }, "alice");
  assert.match(switched, /已从 alice 切换为 bob/);
  assert.match(switched, /临时 GIT_CONFIG_\* helper/);
});

test("fetchAccountDetail：拉 /user + scopes + rate_limit，并命中 2 分钟缓存", async () => {
  resetGithubAccountCaches();
  let hits = 0;
  const srv = http.createServer((req, res) => {
    hits += 1;
    if (req.url === "/user") {
      res.writeHead(200, { "content-type": "application/json", "x-oauth-scopes": "repo, workflow" });
      res.end(
        JSON.stringify({
          login: "alice",
          name: "Alice W",
          avatar_url: "https://ex/a.png",
          html_url: "https://github.com/alice",
        }),
      );
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        resources: { core: { remaining: 4800, limit: 5000, reset: Math.floor(Date.now() / 1000) + 1800 } },
      }),
    );
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const d1 = await fetchAccountDetail({
      upstreamApi: base,
      pick: { login: "alice", kind: "gh", source: "active" },
      token: "tok",
    });
    assert.equal(d1.cached, false);
    assert.deepEqual(d1.scopes, ["repo", "workflow"]);
    assert.equal(d1.rateLimit?.remaining, 4800);
    assert.equal(hits, 2);

    const d2 = await fetchAccountDetail({
      upstreamApi: base,
      pick: { login: "alice", kind: "gh", source: "active" },
      token: "tok",
    });
    assert.equal(d2.cached, true);
    assert.equal(hits, 2);

    const d3 = await fetchAccountDetail({
      upstreamApi: base,
      pick: { login: "alice", kind: "gh", source: "active" },
      token: "tok",
      fresh: true,
    });
    assert.equal(d3.cached, false);
    assert.equal(hits, 4);
  } finally {
    srv.close();
  }
});

test("handleGithubAccountRoute：工作区默认只写状态对象不碰 .pi/settings.json，隧道访客 403", async () => {
  const repoDir = path.join(tmp, "repo");
  fs.mkdirSync(repoDir, { recursive: true });
  const state = { pats: {}, session: {}, workspace: {} };
  const makeRes = () => {
    const out = { status: 0, body: null };
    return {
      out,
      res: {},
      json: (_r, s, b) => {
        out.status = s;
        out.body = b;
      },
      fail: (_r, s, c, m) => {
        out.status = s;
        out.body = { ok: false, code: c, error: m };
      },
    };
  };
  const baseDeps = (publicReq, bodyObj) => {
    const r = makeRes();
    return {
      out: r.out,
      deps: {
        publicReq,
        cwdOf: () => repoDir,
        sessionOf: () => ({ id: "s1", cwd: repoDir }),
        readState: () => state,
        writeState: (s) => Object.assign(state, s),
        pickAccount: async () => ({ login: "alice", kind: "gh", source: "workspace" }),
        tokenOf: async () => "tok-1",
        repoOf: async () => "org/repo",
        resolveGh: () => "/usr/bin/gh",
        ghVersion: async () => "2.102.0",
        runGh: async () => ({ code: 0, stdout: "", stderr: "" }),
        resetCaches: () => {},
        readBody: async () => bodyObj,
        json: r.json,
        fail: r.fail,
      },
    };
  };

  const ro = baseDeps(true, { cwd: repoDir, login: "alice" });
  await handleGithubAccountRoute({ method: "POST" }, {}, new URL("http://x/api/github/workspace-account"), ro.deps);
  assert.equal(ro.out.status, 403);

  const ws = baseDeps(false, { cwd: repoDir, login: "alice" });
  await handleGithubAccountRoute({ method: "POST" }, {}, new URL("http://x/api/github/workspace-account"), ws.deps);
  assert.equal(ws.out.status, 200);
  assert.equal(findWorkspaceAccount(state.workspace, repoDir, repoDir), "alice");
  assert.equal(fs.existsSync(path.join(repoDir, ".pi", "settings.json")), false);

  const gl = baseDeps(false, { login: "bob" });
  await handleGithubAccountRoute({ method: "POST" }, {}, new URL("http://x/api/github/global-account"), gl.deps);
  assert.equal(gl.out.status, 200);
  assert.equal(readGlobalGithubAccount(), "bob");
});

test("handleGithub：本机请求 /api/github/state 允许外部评审仓 cwd，隧道访客仍锁定会话 cwd", async () => {
  const sessDir = path.join(tmp, "sess-repo");
  const extDir = path.join(tmp, "ext-repo");
  fs.mkdirSync(sessDir, { recursive: true });
  fs.mkdirSync(extDir, { recursive: true });
  const callState = async (publicReq) => {
    let body = "";
    let status = 0;
    const res = {
      writeHead: (s) => {
        status = s;
      },
      end: (b) => {
        body = String(b ?? "");
      },
    };
    await handleGithub(
      { method: "GET" },
      res,
      new URL(`http://x/api/github/state?sessionId=s1&cwd=${encodeURIComponent(extDir)}`),
      {
        publicReq,
        send: () => {},
        byLoopbackToken: () => null,
        sessionCwd: () => sessDir,
        ghPath: null,
      },
    );
    return { status, data: JSON.parse(body) };
  };
  const local = await callState(false);
  assert.equal(local.status, 200);
  assert.equal(local.data.workspaceRoot, path.resolve(extDir));

  const tunnel = await callState(true);
  assert.equal(tunnel.status, 200);
  assert.equal(tunnel.data.workspaceRoot, path.resolve(sessDir));
});

test("handleGithub：DELETE /api/github/pat 清理悬挂引用并刷新状态缓存", async () => {
  const repoDir = path.join(tmp, "pat-repo");
  fs.mkdirSync(repoDir, { recursive: true });
  const acctFile = path.join(process.env.PI_WEB_STATE, "github", "accounts.json");
  fs.mkdirSync(path.dirname(acctFile), { recursive: true });
  fs.writeFileSync(
    acctFile,
    JSON.stringify({
      pats: { "temp-pat": { addedAt: Date.now() } },
      session: { s9: "temp-pat" },
      workspace: { [normalizeWsKey(repoDir)]: "temp-pat" },
    }),
  );
  const callDel = async () => {
    let status = 0;
    const res = {
      writeHead: (s) => {
        status = s;
      },
      end: () => {},
    };
    await handleGithub({ method: "DELETE" }, res, new URL("http://x/api/github/pat?login=temp-pat"), {
      publicReq: false,
      send: () => {},
      byLoopbackToken: () => null,
      ghPath: null,
    });
    return status;
  };
  assert.equal(await callDel(), 200);
  const saved = JSON.parse(fs.readFileSync(acctFile, "utf8"));
  assert.equal(saved.pats["temp-pat"], undefined);
  assert.equal(saved.session.s9, undefined);
  assert.equal(saved.workspace[normalizeWsKey(repoDir)], undefined);
});
