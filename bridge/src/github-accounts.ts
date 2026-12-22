/**
 * GitHub 多账号管理与凭证对齐（独立模块，供 `github.ts` 路由委派，避免拉大巨石文件）。
 *
 * 负责：
 * - 工作区根归一化（`git rev-parse --path-format=absolute --git-common-dir`），主检出与 worktree 共享；
 * - 本机 `<state>/github/accounts.json` 的 `workspace` 映射（不写仓库 `.pi/settings.json`）；
 * - 全局默认 `~/.pi/agent/settings.json` 的 `githubAccount` 读写（不改动系统 gh active）；
 * - 按需 `gh auth switch` / `gh auth logout`；
 * - 当前生效账号详情（头像、昵称、scopes、rate limit）2 分钟缓存；
 * - `git` HTTPS 凭证对齐环境变量（`GIT_CONFIG_*`）与回环口 `git-credential` / `context`。
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { agentDir, readJson, writeJson } from "./paths.ts";

const DETAIL_TTL_MS = 2 * 60_000;
const WS_ROOT_TTL_MS = 60_000;
const CACHE_MAX = 120;
const FETCH_TIMEOUT_MS = 10_000;

export type AccountSource = "session" | "workspace" | "project" | "global" | "active" | "pat-only" | "none";

export interface GithubAccountState {
  pats: Record<string, { addedAt: number }>;
  session: Record<string, string>;
  /** 本机工作区默认：归一化仓库根 key → login。不写入仓库 `.pi/settings.json`。 */
  workspace: Record<string, string>;
}

export interface ResolvedPick {
  login: string;
  kind: "gh" | "pat";
  source: AccountSource;
}

export interface AccountDetail {
  login: string;
  kind: "gh" | "pat";
  name: string;
  avatarUrl: string;
  htmlUrl: string;
  scopes: string[];
  scopesKind: "classic" | "fine-grained" | "none";
  rateLimit: {
    remaining: number;
    limit: number;
    resetAt: number;
  } | null;
  fetchedAt: number;
  cached: boolean;
}

export interface AccountRouteDeps {
  publicReq: boolean;
  upstreamApi?: string;
  cwdOf: (url: URL) => string;
  sessionOf: (req: http.IncomingMessage) => { id: string; cwd: string } | null;
  readState: () => GithubAccountState;
  writeState: (state: GithubAccountState) => void;
  pickAccount: (cwd: string, sessionId: string) => Promise<ResolvedPick>;
  tokenOf: (pick: ResolvedPick) => Promise<string | null>;
  repoOf: (cwd: string) => Promise<string | null>;
  resolveGh: () => string | null;
  ghVersion: (gh: string) => Promise<string>;
  runGh: (gh: string, args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
  resetCaches: () => void;
  readBody: (req: http.IncomingMessage) => Promise<Record<string, unknown>>;
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
  fail: (res: http.ServerResponse, status: number, code: string, message: string) => void;
}

const wsRootCache = new Map<string, { at: number; root: string }>();
const detailCache = new Map<string, { at: number; detail: AccountDetail }>();

function remember<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.set(key, value);
  while (map.size > CACHE_MAX) {
    const first = map.keys().next();
    if (first.done) return;
    map.delete(first.value);
  }
}

export function normalizeWsKey(dir: string, platform: NodeJS.Platform = process.platform): string {
  const abs = path.resolve(dir).replace(/[\\/]+$/, "");
  return platform === "win32" ? abs.toLowerCase() : abs;
}

function commonDirToRoot(commonDir: string): string {
  const trimmed = commonDir.trim();
  if (!trimmed) return "";
  const abs = path.resolve(trimmed);
  return path.basename(abs).toLowerCase() === ".git" ? path.dirname(abs) : abs;
}

/** 异步计算工作区根（主检出与所有 worktree 归组到同一路径；非 git 目录退回精确路径）。 */
export async function workspaceRootOf(cwd: string): Promise<string> {
  if (!cwd) return "";
  const resolved = path.resolve(cwd);
  const key = normalizeWsKey(resolved);
  const hit = wsRootCache.get(key);
  if (hit && Date.now() - hit.at < WS_ROOT_TTL_MS) return hit.root;
  const common = await new Promise<string>((resolve) => {
    execFile(
      "git",
      ["-C", resolved, "rev-parse", "--path-format=absolute", "--git-common-dir"],
      { encoding: "utf8", timeout: 4000, windowsHide: true },
      (err, stdout) => resolve(err ? "" : (stdout ?? "").trim()),
    );
  });
  const root = commonDirToRoot(common) || resolved;
  remember(wsRootCache, key, { at: Date.now(), root });
  return root;
}

export function readGlobalGithubAccount(): string | null {
  const raw = readJson<Record<string, unknown>>(path.join(agentDir(), "settings.json"), {});
  const v = raw.githubAccount;
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

export function writeGlobalGithubAccount(login: string): string {
  const file = path.join(agentDir(), "settings.json");
  const raw = readJson<Record<string, unknown>>(file, {});
  const clean = login.trim();
  if (clean) raw.githubAccount = clean;
  else delete raw.githubAccount;
  writeJson(file, raw);
  return file;
}

export function findWorkspaceAccount(workspace: Record<string, string>, cwd: string, wsRoot: string): string | null {
  if (wsRoot) {
    const byRoot = workspace[normalizeWsKey(wsRoot)];
    if (byRoot) return byRoot;
  }
  if (cwd) {
    const byCwd = workspace[normalizeWsKey(cwd)];
    if (byCwd) return byCwd;
  }
  return null;
}

export function parseOauthScopes(
  headerVal: string | null,
  tokenKind: "gh" | "pat",
): {
  scopes: string[];
  scopesKind: "classic" | "fine-grained" | "none";
} {
  const raw = (headerVal ?? "").trim();
  if (raw) {
    const scopes = raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    return { scopes, scopesKind: scopes.length ? "classic" : "none" };
  }
  return { scopes: [], scopesKind: tokenKind === "pat" ? "fine-grained" : "none" };
}

function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function isGitCredAlignEnabled(): boolean {
  return process.env.PI_WEB_GIT_CRED_ALIGN !== "0";
}

/**
 * 构造 `GIT_CONFIG_*`：为 `https://github.com` 注入临时 credential helper（先清空全局链再挂载）。
 * 保留已有的 `GIT_CONFIG_COUNT` 条目；设 `PI_WEB_GIT_CRED_ALIGN=0` 可一键退回系统凭证。
 */
export function gitCredEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  extDir: string = import.meta.dirname,
  extName: string = path.extname(import.meta.filename),
): Record<string, string> {
  if (!isGitCredAlignEnabled()) return {};
  const script = path.join(extDir, `github-git-cred${extName}`).replace(/\\/g, "/");
  const nodeBin = process.execPath.replace(/\\/g, "/");
  const nodeArgs = script.endsWith(".ts") ? "--experimental-strip-types " : "";
  const helper = `!${shQuote(nodeBin)} ${nodeArgs}${shQuote(script)}`;
  const start = Number.parseInt(baseEnv.GIT_CONFIG_COUNT ?? "0", 10);
  const idx = Number.isFinite(start) && start >= 0 ? start : 0;
  return {
    GIT_CONFIG_COUNT: String(idx + 2),
    [`GIT_CONFIG_KEY_${idx}`]: "credential.https://github.com.helper",
    [`GIT_CONFIG_VALUE_${idx}`]: "",
    [`GIT_CONFIG_KEY_${idx + 1}`]: "credential.https://github.com.helper",
    [`GIT_CONFIG_VALUE_${idx + 1}`]: helper,
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function strField(obj: Record<string, unknown>, key: string): string {
  const v = obj[key];
  return typeof v === "string" ? v.trim() : "";
}

async function fetchJsonWithHeaders(
  apiBase: string,
  token: string,
  apiPath: string,
): Promise<{ status: number; body: Record<string, unknown>; headers: Headers }> {
  const res = await fetch(`${apiBase}${apiPath}`, {
    headers: {
      accept: "application/vnd.github+json",
      "user-agent": "pi-web-client",
      "x-github-api-version": "2022-11-28",
      authorization: `Bearer ${token}`,
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  const text = await res.text();
  let body: Record<string, unknown> = {};
  if (text) {
    try {
      body = asRecord(JSON.parse(text));
    } catch {
      body = {};
    }
  }
  return { status: res.status, body, headers: res.headers };
}

function parseRateLimit(rateRes: { status: number; body: Record<string, unknown> } | null): AccountDetail["rateLimit"] {
  if (!rateRes || rateRes.status >= 400) return null;
  const resources = asRecord(rateRes.body.resources);
  const core = asRecord(resources.core);
  if (typeof core.limit !== "number") return null;
  return {
    remaining: typeof core.remaining === "number" ? core.remaining : 0,
    limit: core.limit,
    resetAt: (typeof core.reset === "number" ? core.reset : 0) * 1000,
  };
}

export async function fetchAccountDetail(opts: {
  upstreamApi?: string;
  pick: ResolvedPick;
  token: string | null;
  fresh?: boolean;
}): Promise<AccountDetail> {
  const key = `${opts.pick.login}\u0000${opts.pick.kind}`;
  const hit = detailCache.get(key);
  if (!opts.fresh && hit && Date.now() - hit.at < DETAIL_TTL_MS) {
    return { ...hit.detail, cached: true };
  }
  if (!opts.token) throw new Error("当前账号没有可用令牌，无法拉取详情");
  const base = opts.upstreamApi ?? "https://api.github.com";
  const [userRes, rateRes] = await Promise.all([
    fetchJsonWithHeaders(base, opts.token, "/user"),
    fetchJsonWithHeaders(base, opts.token, "/rate_limit").catch(() => null),
  ]);
  if (userRes.status === 401) throw new Error("GitHub 不认这个令牌：可能已过期或被撤销");
  if (userRes.status >= 400) throw new Error(strField(userRes.body, "message") || `GitHub 返回 ${userRes.status}`);
  const { scopes, scopesKind } = parseOauthScopes(userRes.headers.get("x-oauth-scopes"), opts.pick.kind);
  const detail: AccountDetail = {
    login: strField(userRes.body, "login") || opts.pick.login,
    kind: opts.pick.kind,
    name: strField(userRes.body, "name") || strField(userRes.body, "login") || opts.pick.login,
    avatarUrl: strField(userRes.body, "avatar_url"),
    htmlUrl: strField(userRes.body, "html_url") || `https://github.com/${opts.pick.login}`,
    scopes,
    scopesKind,
    rateLimit: parseRateLimit(rateRes),
    fetchedAt: Date.now(),
    cached: false,
  };
  remember(detailCache, key, { at: detail.fetchedAt, detail });
  return detail;
}

export function removeDanglingLogin(state: GithubAccountState, login: string): void {
  for (const [sid, val] of Object.entries(state.session)) {
    if (val === login) delete state.session[sid];
  }
  for (const [ws, val] of Object.entries(state.workspace)) {
    if (val === login) delete state.workspace[ws];
  }
}

async function handleGetDetail(res: http.ServerResponse, url: URL, deps: AccountRouteDeps): Promise<void> {
  const sessionId = url.searchParams.get("sessionId") ?? "";
  const cwd = deps.cwdOf(url);
  const fresh = url.searchParams.get("fresh") === "1";
  const pick = await deps.pickAccount(cwd, sessionId);
  if (!pick.login) {
    deps.fail(res, 404, "no_account", "当前没有可用 GitHub 账号");
    return;
  }
  const token = await deps.tokenOf(pick);
  try {
    const detail = await fetchAccountDetail({ upstreamApi: deps.upstreamApi, pick, token, fresh });
    deps.json(res, 200, { ok: true, detail });
  } catch (err) {
    deps.fail(res, 502, "detail_failed", err instanceof Error ? err.message : String(err));
  }
}

async function handleSetWorkspace(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: AccountRouteDeps,
): Promise<void> {
  if (deps.publicReq) return deps.fail(res, 403, "tunnel_readonly", "改工作区默认账号只能在本机做");
  const body = await deps.readBody(req);
  const cwd = strField(body, "cwd");
  const login = strField(body, "login");
  if (!cwd) return deps.fail(res, 400, "bad_args", "缺 cwd");
  const wsRoot = await workspaceRootOf(cwd);
  const key = normalizeWsKey(wsRoot);
  const state = deps.readState();
  if (login) state.workspace[key] = login;
  else delete state.workspace[key];
  deps.writeState(state);
  deps.json(res, 200, { ok: true, workspaceRoot: wsRoot, login });
}

async function handleSetGlobal(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: AccountRouteDeps,
): Promise<void> {
  if (deps.publicReq) return deps.fail(res, 403, "tunnel_readonly", "改全局默认账号只能在本机做");
  const body = await deps.readBody(req);
  const login = strField(body, "login");
  const file = writeGlobalGithubAccount(login);
  deps.json(res, 200, { ok: true, file, login });
}

async function handleGhSwitch(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: AccountRouteDeps,
): Promise<void> {
  if (deps.publicReq) return deps.fail(res, 403, "tunnel_readonly", "切换系统 gh 账号只能在本机做");
  const gh = deps.resolveGh();
  if (!gh) return deps.fail(res, 400, "no_gh", "这台机器还没装 gh");
  const body = await deps.readBody(req);
  const login = strField(body, "login");
  if (!login || !/^[\w.-]+$/.test(login)) return deps.fail(res, 400, "bad_args", "非法的登录名");
  const r = await deps.runGh(gh, ["auth", "switch", "--hostname", "github.com", "--user", login]);
  if (r.code !== 0) return deps.fail(res, 500, "switch_failed", (r.stderr || r.stdout).trim() || "gh auth switch 失败");
  deps.resetCaches();
  deps.json(res, 200, { ok: true, login });
}

async function handleGhLogout(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: AccountRouteDeps,
): Promise<void> {
  if (deps.publicReq) return deps.fail(res, 403, "tunnel_readonly", "退出登录只能在本机做");
  const gh = deps.resolveGh();
  if (!gh) return deps.fail(res, 400, "no_gh", "这台机器还没装 gh");
  const body = await deps.readBody(req);
  const login = strField(body, "login");
  if (!login || !/^[\w.-]+$/.test(login)) return deps.fail(res, 400, "bad_args", "非法的登录名");
  const r = await deps.runGh(gh, ["auth", "logout", "--hostname", "github.com", "--user", login]);
  if (r.code !== 0) return deps.fail(res, 500, "logout_failed", (r.stderr || r.stdout).trim() || "gh auth logout 失败");
  const state = deps.readState();
  if (!state.pats[login]) {
    removeDanglingLogin(state, login);
    deps.writeState(state);
    if (readGlobalGithubAccount() === login) writeGlobalGithubAccount("");
  }
  deps.resetCaches();
  deps.json(res, 200, { ok: true, login });
}

async function handleShimGitCred(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: AccountRouteDeps,
): Promise<void> {
  const session = deps.sessionOf(req);
  if (!session) return deps.fail(res, 401, "bad_token", "不是桥自己起的 pi 子进程");
  const pick = await deps.pickAccount(session.cwd, session.id);
  const token = await deps.tokenOf(pick);
  deps.json(res, 200, { ok: true, login: pick.login || null, token });
}

async function handleShimContext(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: AccountRouteDeps,
): Promise<void> {
  const session = deps.sessionOf(req);
  if (!session) return deps.fail(res, 401, "bad_token", "不是桥自己起的 pi 子进程");
  const [pick, wsRoot, repo] = await Promise.all([
    deps.pickAccount(session.cwd, session.id),
    workspaceRootOf(session.cwd),
    deps.repoOf(session.cwd),
  ]);
  const gh = deps.resolveGh();
  const ver = gh ? await deps.ghVersion(gh) : "";
  deps.json(res, 200, {
    ok: true,
    login: pick.login || null,
    source: pick.source,
    workspaceRoot: wsRoot,
    repo,
    ghVersion: ver,
    realGh: Boolean(gh),
    gitAlign: isGitCredAlignEnabled(),
  });
}

/** 旧口保留仅兼容既有 github-e2e.mjs 与 GithubPanel 回退菜单；新 UI 只写本机 /api/github/workspace-account。 */
async function handleSetProjectLegacy(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: AccountRouteDeps,
): Promise<void> {
  if (deps.publicReq) return deps.fail(res, 403, "tunnel_readonly", "改工作区设置只能在本机做");
  const body = await deps.readBody(req);
  const cwd = strField(body, "cwd");
  const login = strField(body, "login");
  if (!cwd || !fs.existsSync(cwd)) return deps.fail(res, 400, "bad_args", "缺一个存在的 cwd");
  const file = path.join(cwd, ".pi", "settings.json");
  const raw = readJson<Record<string, unknown>>(file, {});
  if (login) raw.githubAccount = login;
  else delete raw.githubAccount;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJson(file, raw);
  deps.json(res, 200, { ok: true, file });
}

async function handleSetSession(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: AccountRouteDeps,
): Promise<void> {
  if (deps.publicReq) return deps.fail(res, 403, "tunnel_readonly", "换账号只能在本机做");
  const body = await deps.readBody(req);
  const sessionId = strField(body, "sessionId");
  const login = strField(body, "login");
  if (!sessionId) return deps.fail(res, 400, "bad_args", "缺 sessionId");
  const state = deps.readState();
  if (login) state.session[sessionId] = login;
  else delete state.session[sessionId];
  deps.writeState(state);
  deps.json(res, 200, { ok: true });
}

interface RouteEntry {
  method: "GET" | "POST";
  handle: (req: http.IncomingMessage, res: http.ServerResponse, url: URL, deps: AccountRouteDeps) => Promise<void>;
}

const ACCOUNT_ROUTES: Record<string, RouteEntry> = {
  "/api/github/account": { method: "POST", handle: (req, res, _u, d) => handleSetSession(req, res, d) },
  "/api/github/project-account": { method: "POST", handle: (req, res, _u, d) => handleSetProjectLegacy(req, res, d) },
  "/api/github/account-detail": { method: "GET", handle: (_r, res, url, d) => handleGetDetail(res, url, d) },
  "/api/github/workspace-account": { method: "POST", handle: (req, res, _u, d) => handleSetWorkspace(req, res, d) },
  "/api/github/global-account": { method: "POST", handle: (req, res, _u, d) => handleSetGlobal(req, res, d) },
  "/api/github/gh-switch": { method: "POST", handle: (req, res, _u, d) => handleGhSwitch(req, res, d) },
  "/api/github/gh-logout": { method: "POST", handle: (req, res, _u, d) => handleGhLogout(req, res, d) },
  "/api/github/shim/git-credential": { method: "POST", handle: (req, res, _u, d) => handleShimGitCred(req, res, d) },
  "/api/github/shim/context": { method: "POST", handle: (req, res, _u, d) => handleShimContext(req, res, d) },
};

export async function handleGithubAccountRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: AccountRouteDeps,
): Promise<boolean> {
  const entry = ACCOUNT_ROUTES[url.pathname];
  if (entry?.method !== (req.method ?? "GET")) return false;
  await entry.handle(req, res, url, deps);
  return true;
}

export function resetGithubAccountCaches(): void {
  wsRootCache.clear();
  detailCache.clear();
}
