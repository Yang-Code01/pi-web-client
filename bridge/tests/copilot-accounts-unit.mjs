/**
 * GitHub Copilot 多账号池（`copilot-accounts-core.ts` + `copilot-accounts.ts` + `copilot-auth-writer.ts`）单测。
 *
 * 全部使用临时目录和假 fetchImpl：不碰真 `~/.pi/agent/auth.json`、不发外网请求。
 * 真写 `auth.json` 时用 pi 自带的 `FileAuthStorageBackend`（走 proper-lockfile），顺便验证并发写不丢其它 provider。
 *
 * 运行：
 *   node --experimental-strip-types --test bridge/tests/copilot-accounts-unit.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const { resolvePi } = await import("../src/pi.ts");
const { piPackageDir } = await import("../src/pimods.ts");
const PI_PKG_RESOLVED = piPackageDir(resolvePi().cli);

const { CopilotAccountPoolCore } = await import("../src/copilot-accounts-core.ts");
const { CopilotAuthWriter } = await import("../src/copilot-auth-writer.ts");
const { handleCopilotAccountsFrame } = await import("../src/copilot-accounts.ts");
const { cliAccountKey, dedupeCliEntries, parseCliTarget } = await import("../src/copilot-cli-sync.ts");

const PI_PKG = PI_PKG_RESOLVED;
process.env.PI_WEB_PI_PKG = PI_PKG;

function setupEnv(initialAuth = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cop-pool-test-"));
  const authFile = path.join(dir, "auth.json");
  const poolFile = path.join(dir, "pool.json");
  if (initialAuth) fs.writeFileSync(authFile, JSON.stringify(initialAuth, null, 2));
  const calls = [];
  const state = {
    pollResults: [],
    failUsageFor: new Set(),
    failTokenFor: new Set(),
  };
  const fakeFetch = async (url, init = {}) => {
    const u = String(url);
    const headers = new Headers(init.headers || {});
    const auth = (headers.get("authorization") || "").replace(/^Bearer /, "");
    calls.push({ url: u, method: init.method || "GET", auth, body: init.body ? JSON.parse(String(init.body)) : null });
    if (u.endsWith("/login/device/code")) {
      return jsonRes({
        device_code: "dc-1",
        user_code: "ABCD-1234",
        verification_uri: "https://github.com/login/device",
        interval: 1,
        expires_in: 300,
      });
    }
    if (u.endsWith("/login/oauth/access_token")) {
      const next = state.pollResults.shift() || { access_token: "gho_oauth_new" };
      return jsonRes(next);
    }
    if (u.endsWith("/copilot_internal/user")) {
      if (state.failUsageFor.has(auth) || state.failTokenFor.has(auth))
        return jsonRes({ message: "Bad credentials" }, 401);
      const map = {
        gho_refresh_A: ["alice", "individual", 1500, 500, 33.3],
        gho_refresh_B: ["bob", "business", 500000, 459744.3, 91.9],
        gho_oauth_new: ["carol", "business", 100000, 80000, 80],
        tok_imported: ["dave", "individual", 300, 200, 66.6],
      };
      const row = map[auth] || ["unknown", "business", 100, 50, 50];
      return jsonRes({
        login: row[0],
        copilot_plan: row[1],
        quota_reset_date_utc: "2027-01-01T00:00:00.000Z",
        quota_snapshots: {
          premium_interactions: {
            entitlement: row[2],
            used: row[3] === 0 ? 0 : Math.round((row[2] - row[3]) * 10) / 10,
            remaining: row[3],
            quota_remaining: row[3],
            credits_used: Math.round(row[2] - row[3]),
            percent_remaining: row[4],
            unlimited: false,
            overage_permitted: true,
            overage_count: 12,
          },
        },
      });
    }
    if (u.endsWith("/copilot_internal/v2/token")) {
      if (state.failTokenFor.has(auth)) return jsonRes({ message: "token expired" }, 401);
      return jsonRes({ token: `cop-acc-${auth}`, expires_at: Math.floor(Date.now() / 1000) + 1800 });
    }
    return jsonRes({ message: "not found" }, 404);
  };

  const writer = new CopilotAuthWriter(PI_PKG, authFile);
  const broadcasts = [];
  const pool = new CopilotAccountPoolCore({
    writer,
    fetchImpl: fakeFetch,
    poolFile,
    broadcast: (m) => broadcasts.push(m),
    log: () => {},
  });
  return { dir, authFile, poolFile, calls, state, pool, broadcasts };
}

function jsonRes(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}

test("importToken：池空时首个账号自动写入 auth.json；后续入池不覆盖当前号", async () => {
  const e = setupEnv();
  await e.pool.importToken("gho_refresh_B");
  assert.equal(e.pool.state().accounts.length, 1);
  assert.equal(e.pool.state().accounts[0].login, "bob");
  assert.equal(e.pool.state().accounts[0].isCurrent, true);
  assert.equal(e.writer?.readCurrent, undefined);
  const doc1 = JSON.parse(fs.readFileSync(e.authFile, "utf8"));
  assert.equal(doc1["github-copilot"].refresh, "gho_refresh_B");

  await e.pool.importToken("gho_refresh_A");
  // 池里已有 bob 且 auth.json 当前也是 bob，再入池 alice 不应把当前号切走
  assert.equal(e.pool.state().accounts.length, 2);
  assert.equal(JSON.parse(fs.readFileSync(e.authFile, "utf8"))["github-copilot"].refresh, "gho_refresh_B");
  assert.equal(e.pool.state().accounts.find((a) => a.login === "alice").isCurrent, false);
  assert.equal(JSON.stringify(e.pool.state()).includes("gho_refresh_B"), false, "下发视图绝不带 refresh token");
});

test("switchTo：用 refresh 换出新 access 并加锁写 auth.json，不破坏其它 provider，下一轮 revision 可读", async () => {
  const e = setupEnv({
    "github-copilot": { type: "oauth", refresh: "gho_refresh_B", access: "old", expires: Date.now() + 600000 },
    other: { type: "api_key", key: "keep-key" },
  });
  await e.pool.importToken("gho_refresh_B"); // bob 入池（覆盖但 refresh 相同）
  await e.pool.importToken("gho_refresh_A"); // alice 入池

  // 20 个并发向 auth.json 写无关键，同时切到 alice：两路都走 pi 的 proper-lockfile
  const { FileAuthStorageBackend } = await import(pathToFileURL(path.join(PI_PKG, "dist/core/auth-storage.js")).href);
  const storage = new FileAuthStorageBackend(e.authFile);
  await Promise.all([
    e.pool.switchTo(e.pool.state().accounts.find((a) => a.login === "alice").id),
    ...Array.from({ length: 10 }, (_, i) =>
      storage.withLockAsync(async (cur) => {
        const d = JSON.parse(cur);
        d[`side-${i}`] = i;
        return { result: undefined, next: JSON.stringify(d, null, 2) };
      }),
    ),
  ]);

  const doc = JSON.parse(fs.readFileSync(e.authFile, "utf8"));
  assert.equal(doc["github-copilot"].refresh, "gho_refresh_A");
  assert.equal(doc["github-copilot"].access, "cop-acc-gho_refresh_A");
  assert.equal(doc.other.key, "keep-key", "不动 auth.json 其它 provider");
  for (let i = 0; i < 10; i++) assert.equal(doc[`side-${i}`], i, `并发写入 side-${i} 不丢`);
  assert.equal(e.pool.state().currentLogin, "alice");
  assert.equal(e.broadcasts.at(-1).type, "copilotAccounts.state");

  // 失效凭据切号：报错明确且不动现有 auth.json
  e.state.failTokenFor.add("gho_refresh_B");
  const bobId = e.pool.state().accounts.find((a) => a.login === "bob").id;
  await assert.rejects(() => e.pool.switchTo(bobId), /凭据已失效/);
  assert.equal(JSON.parse(fs.readFileSync(e.authFile, "utf8"))["github-copilot"].refresh, "gho_refresh_A");
});

test("usage：返回积分快照、超额数、缓存 60s、强制刷新绕缓存、401 标 invalidAuth 且不崩", async () => {
  const e = setupEnv({ "github-copilot": { type: "oauth", refresh: "gho_refresh_B" } });
  await e.pool.importToken("gho_refresh_B");
  await e.pool.importToken("gho_refresh_A");

  const before = e.calls.filter((c) => c.url.endsWith("/copilot_internal/user")).length;
  const first = await e.pool.usage(undefined, true);
  assert.equal(first.length, 2);
  const bob = first.find((u) => u.login === "bob");
  assert.equal(bob.quota.plan, "business");
  assert.equal(bob.quota.entitlement, 500000);
  assert.equal(bob.quota.remaining, 459744.3);
  assert.equal(bob.overageCount, 12);
  assert.equal(bob.quota.resetUtc, "2027-01-01T00:00:00.000Z");

  // 第二次非强制：直接命中缓存，不发新的 usage HTTP 请求
  const cached = await e.pool.usage(undefined, false);
  assert.equal(
    e.calls.filter((c) => c.url.endsWith("/copilot_internal/user")).length - before,
    2,
    "首次 force=1 拉 2 个账号，第二次命中缓存不再发请求",
  );
  assert.equal(cached.length, 2);

  // 单个账号 refresh 失效 → invalidAuth=true，其它账号仍正常返回
  e.state.failUsageFor.add("gho_refresh_A");
  const refreshed = await e.pool.usage(undefined, true);
  assert.equal(refreshed.find((u) => u.login === "bob").quota.entitlement, 500000);
  assert.equal(refreshed.find((u) => u.login === "alice").invalidAuth, true);
});

test("OAuth 设备码：入池不改当前号；目标卡重授权覆盖凭据且合并重复卡", async (t) => {
  const e = setupEnv({ "github-copilot": { type: "oauth", refresh: "gho_refresh_B" } });
  await e.pool.importToken("gho_refresh_B");
  e.state.pollResults.push({ error: "authorization_pending" }, { access_token: "gho_oauth_new" });
  const events = [];
  const owner = {};
  await e.pool.startOAuth({ owner, onEvent: (m) => events.push(m) });
  await new Promise((resolve, reject) => {
    const t0 = Date.now();
    const id = setInterval(() => {
      const done = events.find((m) => m.type === "copilotAccounts.oauth.done");
      if (done) {
        clearInterval(id);
        done.ok ? resolve() : reject(new Error(done.error));
      } else if (Date.now() - t0 > 6000) {
        clearInterval(id);
        reject(new Error("timeout: " + JSON.stringify(events)));
      }
    }, 50);
  });
  assert.equal(e.pool.state().accounts.length, 2);
  assert.equal(e.pool.state().accounts.find((a) => a.login === "carol").isCurrent, false);
  assert.equal(JSON.parse(fs.readFileSync(e.authFile, "utf8"))["github-copilot"].refresh, "gho_refresh_B");

  // 对 bob 卡片点重新授权，OAuth 拿到 carol 的 token → bob 卡变为 carol，原 carol 卡合并掉，不重复
  const bobId = e.pool.state().accounts.find((a) => a.login === "bob").id;
  const events2 = [];
  await e.pool.startOAuth({ owner, targetAccountId: bobId, onEvent: (m) => events2.push(m) });
  await new Promise((resolve, reject) => {
    const t0 = Date.now();
    const id = setInterval(() => {
      const done = events2.find((m) => m.type === "copilotAccounts.oauth.done");
      if (done) {
        clearInterval(id);
        done.ok ? resolve() : reject(new Error(done.error));
      } else if (Date.now() - t0 > 6000) {
        clearInterval(id);
        reject(new Error("timeout"));
      }
    }, 50);
  });
  assert.equal(e.pool.state().accounts.length, 1);
  assert.equal(e.pool.state().accounts[0].login, "carol");
  assert.equal(e.pool.state().accounts[0].id, bobId, "重授权保留目标卡 id");
  t.diagnostic("OAuth flow verified");
});

test("importCurrent + remove：池外当前凭据提示导入；移除当前号时按 clearAuth 决定是否清 auth.json", async () => {
  const e = setupEnv({ "github-copilot": { type: "oauth", refresh: "gho_refresh_B", access: "a", expires: 12345 } });
  assert.equal(e.pool.state().hasUnmanagedCurrent, true);
  assert.equal(e.pool.state().accounts.length, 0);
  await e.pool.importCurrent();
  assert.equal(e.pool.state().hasUnmanagedCurrent, false);
  assert.equal(e.pool.state().accounts[0].isCurrent, true);
  const id = e.pool.state().accounts[0].id;

  await e.pool.remove(id, false);
  assert.equal(e.pool.state().accounts.length, 0);
  assert.equal(e.pool.state().hasUnmanagedCurrent, true, "clearAuth=false 保留 auth.json");

  await e.pool.importCurrent();
  await e.pool.remove(e.pool.state().accounts[0].id, true);
  assert.equal(e.pool.state().hasUnmanagedCurrent, false);
  assert.equal(
    fs.existsSync(e.authFile) ? JSON.parse(fs.readFileSync(e.authFile, "utf8"))["github-copilot"] : undefined,
    undefined,
  );
});

test("WS 门禁：写操作全过 requireStepUp，拒绝时不执行；视图不泄露 token", async () => {
  const e = setupEnv();
  let allowed = false;
  let stepCalls = 0;
  const sent = [];
  const ctx = {
    pool: e.pool,
    owner: {},
    send: (m) => sent.push(m),
    requireStepUp: async () => {
      stepCalls++;
      return allowed;
    },
  };
  assert.equal(await handleCopilotAccountsFrame("copilotAccounts.importToken", { token: "gho_refresh_B" }, ctx), true);
  assert.equal(e.pool.state().accounts.length, 0, "未过 step-up 不写池");
  assert.equal(stepCalls, 1);

  allowed = true;
  await handleCopilotAccountsFrame("copilotAccounts.importToken", { token: "gho_refresh_B" }, ctx);
  assert.equal(e.pool.state().accounts.length, 1);
  assert.equal(sent.at(-1).type, "copilotAccounts.action.result");
  assert.equal(sent.at(-1).ok, true);
  assert.equal(JSON.stringify(sent).includes("gho_refresh_B"), false, "所有回包帧都不含 token 明文");

  await handleCopilotAccountsFrame("copilotAccounts.list", {}, ctx);
  assert.equal(sent.at(-1).type, "copilotAccounts.state");
  assert.equal(await handleCopilotAccountsFrame("copilotAccounts.other", {}, ctx), false);
  assert.equal(await handleCopilotAccountsFrame("auth.list", {}, ctx), false);
});

test("并发 importToken 串行化不丢卡；同 login 或同 refresh 去重合并", async () => {
  const e = setupEnv();
  await Promise.all([e.pool.importToken("gho_refresh_B"), e.pool.importToken("gho_refresh_A")]);
  assert.equal(e.pool.state().accounts.length, 2);

  // 用 refresh B 的 token 覆盖指定卡：若 login 与另一张卡相同则合并
  const alice = e.pool.state().accounts.find((a) => a.login === "alice");
  await e.pool.importToken("gho_refresh_B", alice.id);
  assert.equal(e.pool.state().accounts.length, 1, "覆盖指定卡后同 refresh/login 不重复开卡");
  assert.equal(e.pool.state().accounts[0].login, "bob");

  // 文件 0600 权限（POSIX 上有效）
  if (process.platform !== "win32") {
    const mode = fs.statSync(e.poolFile).mode & 0o777;
    assert.equal(mode, 0o600);
  }
});

test("WS 切换把 sessionId 传给 sessionRefresh；enterprise token 走 GHES /api/v3/user 回退", async () => {
  const e = setupEnv();
  let refreshedSid = null;
  const sent = [];
  const ctx = {
    pool: e.pool,
    owner: {},
    send: (m) => sent.push(m),
    requireStepUp: async () => true,
    sessionRefresh: (sid) => {
      refreshedSid = sid;
    },
  };
  await handleCopilotAccountsFrame("copilotAccounts.importToken", { token: "gho_refresh_A" }, ctx);
  await handleCopilotAccountsFrame(
    "copilotAccounts.switch",
    { accountId: e.pool.state().accounts[0].id, sessionId: "sess-123" },
    ctx,
  );
  assert.equal(refreshedSid, "sess-123");
  assert.equal(sent.at(-1).ok, true);

  // GHES 私有域名：api.<host> 不通，但 https://<host>/api/v3/user 通
  const customFetch = async (url) => {
    const u = String(url);
    if (u === "https://ghe.internal.local/api/v3/user") return jsonRes({ login: "ghe-user" });
    if (u.includes("/api/v3/copilot_internal/user")) return jsonRes({ message: "no" }, 404);
    return jsonRes({ message: "not found" }, 404);
  };
  const pool2 = new CopilotAccountPoolCore({
    writer: new CopilotAuthWriter(PI_PKG, path.join(e.dir, "auth2.json")),
    fetchImpl: customFetch,
    poolFile: path.join(e.dir, "pool2.json"),
  });
  await pool2.importToken("gho_ghe_enterprise_tok", undefined, "ghe.internal.local");
  assert.equal(pool2.state().accounts[0].login, "ghe-user");
  assert.equal(pool2.state().accounts[0].enterpriseUrl, "ghe.internal.local");
});

test("取消进行中的 OAuth 下发 cancelled:true 且不触发错误横幅语义", async () => {
  const e = setupEnv();
  e.state.pollResults.length = 0;
  // 模拟 authorization_pending 永远挂起
  const events = [];
  const owner = {};
  await e.pool.startOAuth({
    owner,
    onEvent: (m) => events.push(m),
  });
  // 直接取消当前 run
  e.pool.cancelOAuthForOwner(owner);
  await new Promise((r) => setTimeout(r, 1800));
  const done = events.find((m) => m.type === "copilotAccounts.oauth.done");
  assert.ok(done, "取消后收到 oauth.done");
  assert.equal(done.ok, false);
  assert.equal(done.cancelled, true);
});

test("direct 模式：/v2/token 返回 403/404 时回落到 /copilot_internal/user 并写入 apiBase；401 不回落", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cop-direct-test-"));
  const authFile = path.join(dir, "auth.json");
  const poolFile = path.join(dir, "pool.json");
  fs.writeFileSync(authFile, JSON.stringify({ other: { type: "api_key", key: "keep" } }, null, 2));
  const fakeFetch = async (url) => {
    const u = String(url);
    if (u.endsWith("/copilot_internal/v2/token")) return jsonRes({ message: "Forbidden" }, 403);
    if (u.endsWith("/copilot_internal/user")) {
      return jsonRes({
        login: "cli-user",
        copilot_plan: "business",
        endpoints: { api: "https://api.business.githubcopilot.com" },
      });
    }
    if (u === "https://api.business.githubcopilot.com/models") {
      return jsonRes({
        data: [
          {
            id: "gpt-direct-1",
            model_picker_enabled: true,
            supported_endpoints: ["/responses"],
            capabilities: { type: "chat", limits: { max_context_window_tokens: 128000, max_output_tokens: 16384 } },
          },
          {
            id: "dec-direct-1",
            capabilities: { type: "decisions" },
            policy: { state: "enabled" },
          },
        ],
      });
    }
    return jsonRes({ message: "not found" }, 404);
  };
  const pool = new CopilotAccountPoolCore({
    writer: new CopilotAuthWriter(PI_PKG, authFile),
    fetchImpl: fakeFetch,
    poolFile,
  });
  await pool.importToken("gho_direct_tok_123");
  const acc = pool.state().accounts[0];
  assert.equal(acc.login, "cli-user");
  assert.equal(acc.authMode, "direct");
  // 首个账号为 direct 时自动激活应完整写入 access/expires/apiBase/availableModelIds
  const autoDoc = JSON.parse(fs.readFileSync(authFile, "utf8"));
  assert.equal(autoDoc["github-copilot"].authMode, "direct");
  assert.equal(autoDoc["github-copilot"].access, "gho_direct_tok_123");
  assert.equal(typeof autoDoc["github-copilot"].expires, "number");
  assert.equal(autoDoc["github-copilot"].apiBase, "https://api.business.githubcopilot.com");
  assert.deepEqual(autoDoc["github-copilot"].availableModelIds, ["gpt-direct-1"]);
  await pool.switchTo(acc.id);
  const doc = JSON.parse(fs.readFileSync(authFile, "utf8"));
  assert.equal(doc["github-copilot"].authMode, "direct");
  assert.equal(doc["github-copilot"].refresh, "gho_direct_tok_123");
  assert.equal(doc["github-copilot"].access, "gho_direct_tok_123");
  assert.equal(doc["github-copilot"].apiBase, "https://api.business.githubcopilot.com");
  assert.deepEqual(doc["github-copilot"].availableModelIds, ["gpt-direct-1"]);
  assert.deepEqual(doc["github-copilot"].availableClassifierModelIds, ["dec-direct-1"]);
  assert.equal(doc.other.key, "keep");

  // 401 绝不回落为 direct
  const pool401 = new CopilotAccountPoolCore({
    writer: new CopilotAuthWriter(PI_PKG, path.join(dir, "auth401.json")),
    fetchImpl: async (url) => {
      if (String(url).endsWith("/copilot_internal/v2/token")) return jsonRes({ message: "Bad credentials" }, 401);
      return jsonRes({ login: "bad-user", copilot_plan: "business" });
    },
    poolFile: path.join(dir, "pool401.json"),
  });
  await pool401.importToken("gho_revoked_tok");
  await assert.rejects(() => pool401.switchTo(pool401.state().accounts[0].id), /凭据已失效/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("Copilot CLI 同步：target 解析去重、保留已有同名账号、移除后自动跳过且手动可拉回、StepUp 门禁", async () => {
  assert.equal(parseCliTarget("ab30.copilot-mcp-oauth", ""), null);
  assert.equal(parseCliTarget("copilot-keychain-chunk.abc", ""), null);
  assert.deepEqual(parseCliTarget("https://github.com:Alice-1.copilot-cli", "https://github.com:Alice-1"), {
    host: "github.com",
    login: "Alice-1",
    enterpriseUrl: undefined,
  });
  const deduped = dedupeCliEntries([
    {
      target: "https://github.com:xliqing3:github.copilot-cli",
      user: "https://github.com:xliqing3:github",
      token: "gho_dup_token",
    },
    { target: "https://github.com:xliqing3.copilot-cli", user: "https://github.com:xliqing3", token: "gho_cli_direct" },
    {
      target: "https://github.com:xyang-qingmin.copilot-cli",
      user: "https://github.com:xyang-qingmin",
      token: "gho_existing_other",
    },
  ]);
  assert.equal(deduped.length, 2);
  assert.equal(deduped.find((d) => d.login === "xliqing3").token, "gho_cli_direct");
  assert.equal(cliAccountKey("Alice"), "github.com:alice");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cop-cli-sync-"));
  const authFile = path.join(dir, "auth.json");
  const poolFile = path.join(dir, "pool.json");
  fs.writeFileSync(
    authFile,
    JSON.stringify({ "github-copilot": { type: "oauth", refresh: "ghu_pool_existing" } }, null, 2),
  );
  const fakeFetch = async (url, init = {}) => {
    const u = String(url);
    const auth = new Headers(init.headers || {}).get("authorization") || "";
    if (u.endsWith("/copilot_internal/v2/token")) {
      if (auth.includes("gho_cli_direct")) return jsonRes({ message: "Forbidden" }, 403);
      return jsonRes({ token: "cop-exch", expires_at: Math.floor(Date.now() / 1000) + 1800 });
    }
    if (u.endsWith("/copilot_internal/user")) {
      const login = auth.includes("gho_cli_direct") || auth.includes("gho_replaced_tok") ? "xliqing3" : "xyang-qingmin";
      return jsonRes({
        login,
        copilot_plan: "business",
        endpoints: { api: "https://api.business.githubcopilot.com" },
      });
    }
    return jsonRes({ data: [] });
  };
  const pool = new CopilotAccountPoolCore({
    writer: new CopilotAuthWriter(PI_PKG, authFile),
    fetchImpl: fakeFetch,
    poolFile,
    readCliTokens: async () => ({ supported: true, accounts: deduped }),
  });
  await pool.importCurrent();

  // 自动同步（autoSync=true）：新增 xliqing3（direct, source=cli），保留现有 xyang-qingmin（不覆盖 ghu_pool_existing）
  const sent = [];
  let allowStep = false;
  const ctx = {
    pool,
    owner: {},
    send: (m) => sent.push(m),
    requireStepUp: async () => allowStep,
  };
  await handleCopilotAccountsFrame("copilotAccounts.list", { autoSync: true }, ctx);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(pool.state().accounts.length, 2);
  assert.equal(pool.state().accounts.find((a) => a.login === "xyang-qingmin").isCurrent, true);
  const cliAcc = pool.state().accounts.find((a) => a.login === "xliqing3");
  assert.equal(cliAcc.authMode, "direct");
  assert.equal(cliAcc.source, "cli");
  assert.ok(
    sent.some((m) => m.type === "copilotAccounts.sync.result" && m.auto === true && m.added.includes("xliqing3")),
  );

  // 移除来自 CLI 的账号后，再次自动同步不会拉回
  await pool.remove(cliAcc.id, false);
  const autoAgain = await pool.syncFromCli({ includeDismissed: false });
  assert.deepEqual(autoAgain.added, []);
  assert.equal(pool.state().accounts.length, 1);

  // 手动同步若读取失败/超时（有 reason），不得清空 dismissedCliKeys
  const failReadPool = new CopilotAccountPoolCore({
    writer: new CopilotAuthWriter(PI_PKG, authFile),
    fetchImpl: fakeFetch,
    poolFile,
    readCliTokens: async () => ({ supported: true, accounts: [], reason: "读取 Windows 凭据管理器超时" }),
  });
  const failRes = await failReadPool.syncFromCli({ includeDismissed: true });
  assert.equal(failRes.reason, "读取 Windows 凭据管理器超时");
  assert.ok(pool.readPool().dismissedCliKeys.includes("github.com:xliqing3"));

  // 手动同步走 StepUp 门禁：拒绝时不拉回，通过后可重新拉回
  await handleCopilotAccountsFrame("copilotAccounts.syncCli", {}, ctx);
  assert.equal(pool.state().accounts.length, 1);
  allowStep = true;
  await handleCopilotAccountsFrame("copilotAccounts.syncCli", {}, ctx);
  assert.equal(pool.state().accounts.length, 2);
  assert.ok(sent.at(-1).sync.added.includes("xliqing3"));

  // 替换 CLI 卡片的凭据后，原 CLI key 仍记入 dismissedCliKeys，避免旧 CLI token 反弹
  const reloadedCli = pool.state().accounts.find((a) => a.login === "xliqing3");
  await pool.importToken("gho_replaced_tok", reloadedCli.id);
  assert.equal(pool.state().accounts.find((a) => a.login === "xliqing3").source, undefined);
  assert.ok(pool.readPool().dismissedCliKeys.includes("github.com:xliqing3"));

  // 跨 host 同名账号（github.com:xliqing3 与 company.ghe.com:xliqing3）不得互相覆盖
  const ghePool = new CopilotAccountPoolCore({
    writer: new CopilotAuthWriter(PI_PKG, path.join(dir, "auth-ghe.json")),
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes("ghe.com") && u.endsWith("/copilot_internal/user")) {
        return jsonRes({
          login: "xliqing3",
          copilot_plan: "enterprise",
          endpoints: { api: "https://copilot-api.company.ghe.com" },
        });
      }
      if (u.endsWith("/copilot_internal/v2/token")) return jsonRes({ message: "Forbidden" }, 403);
      return jsonRes({
        login: "xliqing3",
        copilot_plan: "business",
        endpoints: { api: "https://api.business.githubcopilot.com" },
      });
    },
    poolFile: path.join(dir, "pool-ghe.json"),
    readCliTokens: async () => ({
      supported: true,
      accounts: [
        { login: "xliqing3", host: "github.com", token: "gho_pub_tok" },
        { login: "xliqing3", host: "company.ghe.com", enterpriseUrl: "company.ghe.com", token: "gho_ghe_tok" },
      ],
    }),
  });
  await ghePool.syncFromCli();
  assert.equal(ghePool.state().accounts.length, 2, "不同 host 同 login 必须并存不覆盖");
  assert.equal(fs.existsSync(path.join(dir, "auth-ghe.json")), false, "自动同步即使池空也不静默写入 auth.json");

  // 普通 list（不带 autoSync）不应触发 CLI 扫描
  let scanCalls = 0;
  const noScanPool = new CopilotAccountPoolCore({
    writer: new CopilotAuthWriter(PI_PKG, path.join(dir, "auth-ns.json")),
    fetchImpl: fakeFetch,
    poolFile: path.join(dir, "pool-ns.json"),
    readCliTokens: async () => {
      scanCalls++;
      return { supported: true, accounts: [] };
    },
  });
  await handleCopilotAccountsFrame("copilotAccounts.list", {}, { ...ctx, pool: noScanPool });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(scanCalls, 0);

  // 不支持的平台诚实返回 supported: false
  const unsupportedPool = new CopilotAccountPoolCore({
    writer: new CopilotAuthWriter(PI_PKG, path.join(dir, "auth-u.json")),
    fetchImpl: fakeFetch,
    poolFile: path.join(dir, "pool-u.json"),
    readCliTokens: async () => ({ supported: false, accounts: [], reason: "unsupported" }),
  });
  const resU = await unsupportedPool.syncFromCli();
  assert.equal(resU.supported, false);
  fs.rmSync(dir, { recursive: true, force: true });
});
