/**
 * GitHub Copilot 多账号池核心逻辑（存储、OAuth 设备码、切换、额度缓存）。
 *
 * 只管理 pi 官方 `github-copilot` provider 的凭据，与 4141 网关、`gh` CLI 无关。
 * - 池文件在 bridge state 目录 `copilot-accounts.json`（0600、原子写），进程内用串行队列保护 read-modify-write；
 * - 「当前使用」按 `auth.json` 里 `github-copilot.refresh` 与池中哪条一致判定；
 * - 写 `auth.json` 走 `CopilotAuthWriter`（pi 自带 `proper-lockfile` 加锁合并）。
 *   原型实测：运行中的 pi 按文件 revision 重读 `auth.json`，切号后下一轮请求即带新 token。
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { statePath } from "./paths.ts";
import { accountFrom, type CopilotAccountView } from "./copilot-credits.ts";
import { CopilotAuthWriter, errText, str } from "./copilot-auth-writer.ts";

export { errText, str };

const CLIENT_ID = Buffer.from("SXYxLmI1MDdhMDhjODdlY2ZlOTg=", "base64").toString("utf8");
const COPILOT_HEADERS: Record<string, string> = {
  accept: "application/json",
  "user-agent": "GitHubCopilotChat/0.35.0",
  "editor-version": "vscode/1.107.0",
  "editor-plugin-version": "copilot-chat/0.35.0",
  "copilot-integration-id": "vscode-chat",
};
const API_TIMEOUT_MS = 10_000;
const USAGE_TTL_MS = 60_000;
const USAGE_CONCURRENCY = 3;

export interface PoolAccount {
  id: string;
  login: string;
  enterpriseUrl?: string;
  refresh: string;
  access?: string;
  expires?: number;
  addedAt: number;
  lastUsedAt?: number;
}

interface StoredPool {
  version: 1;
  accounts: PoolAccount[];
}

/** 下发给前端的账号视图：绝不包含 refresh / access。 */
export interface PoolAccountView {
  id: string;
  login: string;
  enterpriseUrl?: string;
  addedAt: number;
  lastUsedAt?: number;
  isCurrent: boolean;
}

export interface CopilotAccountsState {
  accounts: PoolAccountView[];
  hasUnmanagedCurrent: boolean;
  currentLogin: string | null;
}

export interface CopilotUsageItem {
  accountId: string;
  login: string;
  quota: CopilotAccountView | null;
  overageCount: number | null;
  invalidAuth: boolean;
  error?: string;
  fetchedAt: number;
}

export interface OAuthDonePayload {
  loginId: string;
  ok: boolean;
  login?: string;
  accountId?: string;
  replaced?: boolean;
  cancelled?: boolean;
  error?: string;
}

export interface CopilotCoreDeps {
  writer: CopilotAuthWriter;
  fetchImpl?: typeof fetch;
  poolFile?: string;
  broadcast?: (msg: Record<string, unknown>) => void;
  log?: (line: string) => void;
}

export type OAuthOwner = object;

interface OAuthRun {
  id: string;
  abort: AbortController;
  domain: string;
  owner: OAuthOwner;
  targetAccountId?: string;
}

interface UsageData {
  login: string;
  quota: CopilotAccountView | null;
  overageCount: number | null;
  invalidAuth: boolean;
  error?: string;
}

interface QuotaCacheEntry {
  at: number;
  item: UsageData;
}
interface UpsertResult {
  account: PoolAccount;
  autoActivate: boolean;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

export function normalizeDomain(raw: string | undefined): string {
  const s = str(raw);
  if (!s) return "";
  try {
    const u = new URL(s.includes("://") ? s : `https://${s}`);
    return u.hostname === "github.com" ? "" : u.hostname;
  } catch {
    return "";
  }
}

/** GitHub Enterprise Server 的 API 域名规则：仅 `*.ghe.com` 这类托管域名是 `api.<d>`，自建域是 `https://<d>/api/v3`。 */
function apiBaseForDomain(domain: string): string {
  if (!domain || domain === "github.com") return "https://api.github.com";
  if (domain.endsWith(".ghe.com") || domain.endsWith(".github.com")) return `https://api.${domain}`;
  return `https://${domain}/api/v3`;
}

function oauthUrls(enterpriseUrl?: string): { web: string; api: string; token: string } {
  const apiOverride = process.env.PI_COPILOT_GITHUB_API_BASE?.trim().replace(/\/+$/, "");
  const d = normalizeDomain(enterpriseUrl) || "github.com";
  if (apiOverride) return { web: apiOverride, api: apiOverride, token: `${apiOverride}/copilot_internal/v2/token` };
  return {
    web: `https://${d}`,
    api: apiBaseForDomain(d),
    token: `https://api.${d}/copilot_internal/v2/token`,
  };
}

export async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, Math.max(items.length, 1)) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

async function postJson(
  url: string,
  body: Record<string, string>,
  fetcher: typeof fetch,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const res = await fetcher(url, {
    method: "POST",
    headers: { ...COPILOT_HEADERS, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(API_TIMEOUT_MS)]),
  });
  const data: unknown = await res.json().catch(() => ({}));
  const rec = isRecord(data) ? data : {};
  if (!res.ok && !rec.error) throw new Error(`请求 GitHub 失败（HTTP ${res.status}）`);
  return rec;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export class CopilotAccountPoolCore {
  private readonly deps: CopilotCoreDeps;
  private readonly poolFile: string;
  private readonly fetcher: typeof fetch;
  private readonly oauthRuns = new Map<string, OAuthRun>();
  private readonly usageCache = new Map<string, QuotaCacheEntry>();
  private writeChain: Promise<unknown> = Promise.resolve();

  constructor(deps: CopilotCoreDeps) {
    this.deps = deps;
    this.poolFile = deps.poolFile ?? statePath("copilot-accounts.json");
    this.fetcher = deps.fetchImpl ?? fetch;
  }

  /** 把会改池（或同时写 auth.json）的操作串行化，避免并发 read-modify-write 互相覆盖丢卡。 */
  private serial<T>(task: () => T | Promise<T>): Promise<T> {
    const runTask = async () => task();
    const next = this.writeChain.then(runTask, runTask);
    this.writeChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  readPool(): StoredPool {
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(this.poolFile, "utf8"));
      const rawList = isRecord(raw) ? raw.accounts : undefined;
      const list = Array.isArray(rawList) ? rawList : [];
      const valid = list.filter(
        (a): a is PoolAccount =>
          isRecord(a) && typeof a.id === "string" && typeof a.login === "string" && typeof a.refresh === "string",
      );
      return { version: 1, accounts: valid };
    } catch {
      return { version: 1, accounts: [] };
    }
  }

  private writePool(pool: StoredPool): void {
    fs.mkdirSync(path.dirname(this.poolFile), { recursive: true, mode: 0o700 });
    const tmp = `${this.poolFile}.tmp.${process.pid}.${Date.now().toString(36)}`;
    fs.writeFileSync(tmp, `${JSON.stringify(pool, null, 2)}\n`, { mode: 0o600 });
    try {
      fs.renameSync(tmp, this.poolFile);
    } catch (err) {
      fs.rmSync(tmp, { force: true });
      throw err;
    }
  }

  state(): CopilotAccountsState {
    const pool = this.readPool();
    const cur = this.deps.writer.readCurrent();
    const matched = cur ? pool.accounts.find((a) => a.refresh === cur.refresh) : undefined;
    return {
      accounts: pool.accounts.map((a) => ({
        id: a.id,
        login: a.login,
        enterpriseUrl: a.enterpriseUrl,
        addedAt: a.addedAt,
        lastUsedAt: a.lastUsedAt,
        isCurrent: Boolean(cur?.refresh && a.refresh === cur.refresh),
      })),
      hasUnmanagedCurrent: Boolean(cur && !matched),
      currentLogin: matched?.login ?? null,
    };
  }

  /** 按 `login`（不区分大小写）或 `refresh` 去重；若两个条件分别命中不同卡则合并成一条。 */
  private upsert(input: {
    login: string;
    refresh: string;
    access?: string;
    expires?: number;
    enterpriseUrl?: string;
  }): UpsertResult {
    const pool = this.readPool();
    const matches = pool.accounts.filter(
      (a) => a.login.toLowerCase() === input.login.toLowerCase() || a.refresh === input.refresh,
    );
    const base = matches[0];
    const account: PoolAccount = {
      id: base?.id ?? crypto.randomUUID().slice(0, 12),
      login: input.login,
      enterpriseUrl: input.enterpriseUrl ?? base?.enterpriseUrl,
      refresh: input.refresh,
      access: input.access,
      expires: input.expires,
      addedAt: base?.addedAt ?? Date.now(),
      lastUsedAt: base?.lastUsedAt,
    };
    const matchedIds = new Set(matches.map((m) => m.id));
    const insertAt = base ? pool.accounts.findIndex((a) => a.id === base.id) : pool.accounts.length;
    pool.accounts = pool.accounts.filter((a) => !matchedIds.has(a.id));
    pool.accounts.splice(insertAt, 0, account);
    this.writePool(pool);
    for (const m of matches) this.usageCache.delete(m.id);
    return { account, autoActivate: !this.deps.writer.readCurrent() && pool.accounts.length === 1 };
  }

  private async autoActivateIfNeeded(autoActivate: boolean, account: PoolAccount): Promise<void> {
    if (!autoActivate || this.deps.writer.readCurrent()) return;
    try {
      const credential: Record<string, unknown> = { type: "oauth", refresh: account.refresh };
      if (account.enterpriseUrl) credential.enterpriseUrl = account.enterpriseUrl;
      if (account.access && account.expires) {
        credential.access = account.access;
        credential.expires = account.expires;
      }
      await this.deps.writer.setCredential(credential, true);
    } catch (err) {
      this.deps.log?.(`copilot-accounts: auto-activate failed: ${errText(err)}`);
    }
  }

  importCurrent(): Promise<void> {
    return this.serial(async () => {
      const cur = this.deps.writer.readCurrent();
      if (!cur) throw new Error("auth.json 里当前没有 GitHub Copilot 登录凭据可导入");
      const login =
        (await this.fetchCopilotUser(cur.refresh, cur.enterpriseUrl).catch(() => null))?.login ??
        this.readPool().accounts.find((a) => a.refresh === cur.refresh)?.login;
      if (!login) throw new Error("导入失败：没能查到该凭据对应的 GitHub 账号名（网络不通或 token 已失效）");
      this.upsert({
        login,
        refresh: cur.refresh,
        access: cur.access,
        expires: cur.expires,
        enterpriseUrl: cur.enterpriseUrl,
      });
      this.deps.log?.(`copilot-accounts: import current ${login}`);
      this.notifyChanged();
    });
  }

  importToken(token: string, targetAccountId?: string, enterpriseUrl?: string): Promise<void> {
    return this.serial(async () => {
      const clean = str(token);
      if (clean.length < 8) throw new Error("token 太短或为空");
      const domainHint = normalizeDomain(enterpriseUrl);
      const login = await this.fetchTokenLogin(clean, domainHint).catch(() => null);
      if (!login) throw new Error("无法识别这个 GitHub token（无效、已过期或网络不通）");
      if (targetAccountId) {
        this.replaceTokenForAccount(targetAccountId, clean, login, domainHint || undefined);
      } else {
        const res = this.upsert({ login, refresh: clean, enterpriseUrl: domainHint || undefined });
        await this.autoActivateIfNeeded(res.autoActivate, res.account);
      }
      this.deps.log?.(`copilot-accounts: import token ${login}`);
      this.notifyChanged();
    });
  }

  switchTo(accountId: string): Promise<string> {
    return this.serial(async () => {
      const account = this.readPool().accounts.find((a) => a.id === accountId);
      if (!account) throw new Error("账号不在池子里");
      const refreshed = await this.exchangeCopilotToken(account.refresh, account.enterpriseUrl);
      const credential: Record<string, unknown> = {
        type: "oauth",
        refresh: account.refresh,
        access: refreshed.access,
        expires: refreshed.expires,
      };
      if (account.enterpriseUrl) credential.enterpriseUrl = account.enterpriseUrl;
      await this.deps.writer.setCredential(credential);
      const next = this.readPool();
      next.accounts = next.accounts.map((a) =>
        a.id === account.id
          ? { ...a, access: refreshed.access, expires: refreshed.expires, lastUsedAt: Date.now() }
          : a,
      );
      this.writePool(next);
      this.deps.log?.(`copilot-accounts: switch to ${account.login}`);
      this.notifyChanged();
      return account.login;
    });
  }

  remove(accountId: string, clearAuth: boolean): Promise<void> {
    return this.serial(async () => {
      const pool = this.readPool();
      const target = pool.accounts.find((a) => a.id === accountId);
      if (!target) return;
      this.writePool({ version: 1, accounts: pool.accounts.filter((a) => a.id !== accountId) });
      this.usageCache.delete(accountId);
      const cur = this.deps.writer.readCurrent();
      if (clearAuth && cur?.refresh === target.refresh) await this.deps.writer.clearCredential();
      this.deps.log?.(`copilot-accounts: remove ${target.login}`);
      this.notifyChanged();
    });
  }

  // ---------------------------------------------------------------- OAuth 设备码

  startOAuth(opts: {
    domain?: string;
    targetAccountId?: string;
    owner: OAuthOwner;
    onEvent: (msg: Record<string, unknown>) => void;
  }): Promise<void> {
    const cleanDomain = normalizeDomain(opts.domain);
    const domainLabel = cleanDomain || "github.com";
    const id = `cop_oauth_${crypto.randomUUID().slice(0, 8)}`;
    const abort = new AbortController();
    this.cancelOAuthForOwner(opts.owner);
    const run: OAuthRun = {
      id,
      abort,
      domain: cleanDomain,
      owner: opts.owner,
      targetAccountId: opts.targetAccountId,
    };
    this.oauthRuns.set(id, run);
    return (async () => {
      try {
        const dev = await postJson(
          `https://${domainLabel}/login/device/code`,
          { client_id: CLIENT_ID, scope: "read:user" },
          this.fetcher,
          abort.signal,
        );
        if (abort.signal.aborted) {
          this.oauthRuns.delete(id);
          return;
        }
        const deviceCode = str(dev.device_code);
        const userCode = str(dev.user_code);
        const verificationUri = str(dev.verification_uri);
        if (!deviceCode || !userCode || !verificationUri) throw new Error("GitHub 返回了无效的设备码响应");
        const interval = Math.max(2, Number(dev.interval) || 5);
        const expiresIn = Math.min(900, Math.max(60, Number(dev.expires_in) || 900));
        const expiresAt = Date.now() + expiresIn * 1000;
        opts.onEvent({ type: "copilotAccounts.oauth.started", loginId: id, userCode, verificationUri, expiresAt });
        void this.pollOAuth(run, `https://${domainLabel}`, deviceCode, interval * 1000, expiresAt, opts.onEvent).catch(
          () => undefined,
        );
      } catch (err) {
        this.oauthRuns.delete(id);
        if (!abort.signal.aborted) throw err;
      }
    })();
  }

  private async pollOAuth(
    run: OAuthRun,
    web: string,
    deviceCode: string,
    intervalInit: number,
    expiresAt: number,
    onEvent: (msg: Record<string, unknown>) => void,
  ): Promise<void> {
    const finish = (payload: OAuthDonePayload) => onEvent({ type: "copilotAccounts.oauth.done", ...payload });
    try {
      await sleep(1500, run.abort.signal);
      let interval = intervalInit;
      while (!run.abort.signal.aborted) {
        if (Date.now() > expiresAt) throw new Error("设备码已过期，请重新发起登录");
        const raw: Record<string, unknown> = await postJson(
          `${web}/login/oauth/access_token`,
          {
            client_id: CLIENT_ID,
            device_code: deviceCode,
            grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          },
          this.fetcher,
          run.abort.signal,
        ).catch((err: unknown): Record<string, unknown> => {
          if (run.abort.signal.aborted) throw err;
          return { error: "network_retry", error_description: errText(err) };
        });
        const code = str(raw.error);
        if (code === "authorization_pending" || code === "network_retry") {
          await sleep(interval, run.abort.signal);
          continue;
        }
        if (code === "slow_down") {
          interval += 5000;
          await sleep(interval, run.abort.signal);
          continue;
        }
        if (code) throw new Error(str(raw.error_description) || code);
        const token = str(raw.access_token);
        if (!token) throw new Error("GitHub 没有返回 access_token");
        await this.completeOAuthWithToken(run, token, finish);
        this.oauthRuns.delete(run.id);
        this.notifyChanged();
        return;
      }
      throw new Error("aborted");
    } catch (err) {
      this.oauthRuns.delete(run.id);
      if (run.abort.signal.aborted) {
        finish({ loginId: run.id, ok: false, cancelled: true });
        return;
      }
      finish({ loginId: run.id, ok: false, error: errText(err) });
    }
  }

  private async completeOAuthWithToken(
    run: OAuthRun,
    token: string,
    finish: (p: OAuthDonePayload) => void,
  ): Promise<void> {
    const domain = run.domain || undefined;
    const login = (await this.fetchTokenLogin(token, domain)) ?? `user-${Date.now().toString(36).slice(-4)}`;
    if (run.targetAccountId) {
      await this.serial(() => {
        this.replaceTokenForAccount(run.targetAccountId ?? "", token, login, domain);
      });
      finish({ loginId: run.id, ok: true, login, accountId: run.targetAccountId, replaced: true });
      return;
    }
    const accountId = await this.serial(async () => {
      const res = this.upsert({ login, refresh: token, enterpriseUrl: domain });
      await this.autoActivateIfNeeded(res.autoActivate, res.account);
      return res.account.id;
    });
    finish({ loginId: run.id, ok: true, login, accountId, replaced: false });
  }

  private replaceTokenForAccount(accountId: string, token: string, loginHint: string, domain?: string): void {
    const pool = this.readPool();
    const target = pool.accounts.find((a) => a.id === accountId);
    if (!target) throw new Error("要覆盖的账号不存在");
    const updated: PoolAccount = {
      ...target,
      login: loginHint || target.login,
      enterpriseUrl: domain ?? target.enterpriseUrl,
      refresh: token,
      access: undefined,
      expires: undefined,
    };
    // 若同一个 GitHub 账号（同 login 或同 refresh）已有另一张卡，合并掉那张重复卡
    const rest = pool.accounts.filter(
      (a) => a.id !== accountId && a.login.toLowerCase() !== updated.login.toLowerCase() && a.refresh !== token,
    );
    this.writePool({ version: 1, accounts: [...rest, updated] });
    this.usageCache.delete(accountId);
  }

  cancelOAuth(loginId: string): void {
    const run = this.oauthRuns.get(loginId);
    if (run) {
      run.abort.abort();
      this.oauthRuns.delete(run.id);
    }
  }

  cancelOAuthForOwner(owner: OAuthOwner): void {
    for (const run of [...this.oauthRuns.values()]) {
      if (run.owner === owner) this.cancelOAuth(run.id);
    }
  }

  // ---------------------------------------------------------------- GitHub / Copilot 接口

  /** 先查 `/copilot_internal/user` 拿 login；企业版 token 失败或 GHES 自定义域时退回标准 `/user` 接口。 */
  private async fetchTokenLogin(token: string, enterpriseUrl?: string): Promise<string | null> {
    const userInfo = await this.fetchCopilotUser(token, enterpriseUrl);
    if (userInfo?.login) return userInfo.login;
    const { api, web } = oauthUrls(enterpriseUrl);
    const candidateUrls =
      api !== "https://api.github.com" ? [`${api}/user`, `${web}/api/v3/user`] : ["https://api.github.com/user"];
    for (const url of candidateUrls) {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), API_TIMEOUT_MS);
        const res = await this.fetcher(url, {
          headers: { ...COPILOT_HEADERS, authorization: `Bearer ${token}` },
          signal: ctrl.signal,
        });
        clearTimeout(timer);
        if (res.ok) {
          const body: unknown = await res.json().catch(() => ({}));
          if (isRecord(body) && typeof body.login === "string" && body.login) return body.login;
        }
      } catch {
        /* 试下一个候选地址 */
      }
    }
    return null;
  }

  /** 用 token 拉一次 `copilot_internal/user`；401/403 返回标记 invalidAuth 的结果，其它失败返回 null。 */
  private async fetchCopilotUser(
    token: string,
    enterpriseUrl?: string,
  ): Promise<{ login: string; body: Record<string, unknown> } | null> {
    const { api } = oauthUrls(enterpriseUrl);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), API_TIMEOUT_MS);
    try {
      const res = await this.fetcher(`${api}/copilot_internal/user`, {
        headers: { ...COPILOT_HEADERS, authorization: `Bearer ${token}`, "x-github-api-version": "2026-06-01" },
        signal: ctrl.signal,
      });
      if (!res.ok) return null;
      const raw: unknown = await res.json().catch(() => null);
      if (!isRecord(raw)) return null;
      const login = typeof raw.login === "string" && raw.login ? raw.login : "";
      return { login, body: raw };
    } finally {
      clearTimeout(timer);
    }
  }

  private async exchangeCopilotToken(
    refresh: string,
    enterpriseUrl?: string,
  ): Promise<{ access: string; expires: number }> {
    const { token } = oauthUrls(enterpriseUrl);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), API_TIMEOUT_MS);
    try {
      const res = await this.fetcher(token, {
        headers: { ...COPILOT_HEADERS, authorization: `Bearer ${refresh}` },
        signal: ctrl.signal,
      });
      if (!res.ok) {
        if (res.status === 401 || res.status === 403)
          throw new Error("该账号凭据已失效，请重新 OAuth 授权或粘贴新 token");
        throw new Error(`换取 Copilot token 失败（HTTP ${res.status}）`);
      }
      const raw: unknown = await res.json().catch(() => null);
      if (!isRecord(raw) || typeof raw.token !== "string" || typeof raw.expires_at !== "number") {
        throw new Error("Copilot token 响应格式不正确");
      }
      return { access: raw.token, expires: raw.expires_at * 1000 - 60_000 };
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") throw new Error("换取 Copilot token 超时", { cause: err });
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async usage(accountIds?: string[], forceRefresh = false): Promise<CopilotUsageItem[]> {
    const all = this.readPool().accounts;
    const targets = accountIds?.length ? all.filter((a) => accountIds.includes(a.id)) : all;
    const now = Date.now();
    return mapPool(targets, USAGE_CONCURRENCY, async (a) => {
      const cached = this.usageCache.get(a.id);
      if (!forceRefresh && cached && now - cached.at < USAGE_TTL_MS) {
        return { ...cached.item, accountId: a.id, fetchedAt: cached.at };
      }
      const data = await this.loadUsage(a);
      const fetchedAt = Date.now();
      if (!data.invalidAuth) this.usageCache.set(a.id, { at: fetchedAt, item: data });
      return { ...data, accountId: a.id, fetchedAt };
    });
  }

  private async loadUsage(a: PoolAccount): Promise<UsageData> {
    const { api } = oauthUrls(a.enterpriseUrl);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), API_TIMEOUT_MS);
    try {
      const res = await this.fetcher(`${api}/copilot_internal/user`, {
        headers: { ...COPILOT_HEADERS, authorization: `Bearer ${a.refresh}`, "x-github-api-version": "2026-06-01" },
        signal: ctrl.signal,
      });
      if (res.status === 401 || res.status === 403) {
        return {
          login: a.login,
          quota: null,
          overageCount: null,
          invalidAuth: true,
          error: "凭据失效或无 Copilot 权限，请重新授权",
        };
      }
      if (!res.ok) {
        return {
          login: a.login,
          quota: null,
          overageCount: null,
          invalidAuth: false,
          error: `查询额度失败（HTTP ${res.status}）`,
        };
      }
      const raw: unknown = await res.json().catch(() => null);
      const body = isRecord(raw) ? raw : {};
      const quota = accountFrom(body);
      const snapshots = isRecord(body.quota_snapshots) ? body.quota_snapshots : {};
      const premium = isRecord(snapshots.premium_interactions) ? snapshots.premium_interactions : {};
      const overageCount = typeof premium.overage_count === "number" ? premium.overage_count : 0;
      const login = typeof body.login === "string" && body.login ? body.login : a.login;
      if (!quota) {
        return { login, quota: null, overageCount, invalidAuth: false, error: "该账号响应里没有积分额度数据" };
      }
      return { login, quota, overageCount, invalidAuth: false };
    } catch (err) {
      const msg = (err as { name?: string })?.name === "AbortError" ? "查询额度超时" : `查询额度出错：${errText(err)}`;
      return { login: a.login, quota: null, overageCount: null, invalidAuth: false, error: msg };
    } finally {
      clearTimeout(timer);
    }
  }

  notifyChanged(): void {
    this.deps.broadcast?.({ type: "copilotAccounts.state", ...this.state() });
  }
}
