/**
 * 局域网市场 · Gitea REST 客户端（git 技能分发：枚举 / 建仓 / 建 mirror / 触发同步 / 读 SKILL.md）。
 *
 * 只依赖 fetch，令牌走 `Authorization: token <PAT>`；错误把 Gitea 的 message 原样带出来，
 * 让非协作者 push / 组织不存在这类权限与配置问题直传，不在桥里吞成「操作失败」。
 */
import type { MarketGitCarrier } from "./market-git-config.ts";

export interface GiteaRepo {
  name: string;
  clone_url: string;
  html_url: string;
  default_branch: string;
  archived: boolean;
  mirror: boolean;
  original_url?: string;
  updated_at?: string;
  empty?: boolean;
}

export interface GiteaUser {
  login: string;
  email?: string;
}

export interface GiteaOptions {
  token?: string;
  /** 测试可注入；生产用全局 fetch。 */
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class GiteaError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function baseOf(carrier: MarketGitCarrier | string): string {
  const url = typeof carrier === "string" ? carrier : carrier.url;
  return url.replace(/\/+$/, "");
}

/** 仓库克隆地址：优先用 Gitea 返回的 clone_url，否则按实例根 + 组织/仓库名拼。 */
export function giteaCloneUrl(
  carrier: MarketGitCarrier | string,
  org: string,
  name: string,
  cloneUrl?: string,
): string {
  if (cloneUrl) return cloneUrl;
  return `${baseOf(carrier)}/${encodeURIComponent(org)}/${encodeURIComponent(name)}.git`;
}

function headersOf(token?: string, json = false): Record<string, string> {
  const h: Record<string, string> = { accept: "application/json" };
  if (json) h["content-type"] = "application/json";
  if (token) h.authorization = `token ${token}`;
  return h;
}

async function errorOf(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  if (text) {
    try {
      const body = JSON.parse(text) as { message?: unknown; error?: unknown };
      let msg = "";
      if (typeof body.message === "string") msg = body.message;
      else if (typeof body.error === "string") msg = body.error;
      if (msg) return msg;
    } catch {
      /* not json */
    }
  }
  return `Gitea 回 ${res.status}`;
}

async function requestJson<T>(
  carrier: MarketGitCarrier | string,
  token: string | undefined,
  method: string,
  path: string,
  body: unknown,
  opts: GiteaOptions = {},
): Promise<T> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const res = await fetchImpl(`${baseOf(carrier)}/api/v1${path}`, {
    method,
    headers: headersOf(token, body !== undefined),
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
  });
  if (!res.ok) throw new GiteaError(res.status, await errorOf(res));
  return (await res.json()) as T;
}

async function requestText(
  carrier: MarketGitCarrier | string,
  token: string | undefined,
  path: string,
  opts: GiteaOptions = {},
): Promise<string> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const res = await fetchImpl(`${baseOf(carrier)}/api/v1${path}`, {
    headers: { accept: "text/plain, */*", ...(token ? { authorization: `token ${token}` } : {}) },
    signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
  });
  if (!res.ok) throw new GiteaError(res.status, await errorOf(res));
  return await res.text();
}

function normalizeRepo(raw: unknown): GiteaRepo | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const name = typeof o.name === "string" ? o.name : "";
  if (!name) return null;
  return {
    name,
    clone_url: typeof o.clone_url === "string" ? o.clone_url : "",
    html_url: typeof o.html_url === "string" ? o.html_url : "",
    default_branch: typeof o.default_branch === "string" && o.default_branch ? o.default_branch : "main",
    archived: o.archived === true,
    mirror: o.mirror === true,
    original_url: typeof o.original_url === "string" ? o.original_url : undefined,
    updated_at: typeof o.updated_at === "string" ? o.updated_at : undefined,
    empty: o.empty === true,
  };
}

/** 当前令牌对应的 Gitea 用户（git 推拉的 Basic 用户名用它，避免把用户名写进配置）。 */
export function giteaCurrentUser(
  carrier: MarketGitCarrier | string,
  token: string,
  opts: GiteaOptions = {},
): Promise<GiteaUser> {
  return requestJson<GiteaUser>(carrier, token, "GET", "/user", undefined, opts);
}

/** 组织下的仓库（分页拉全，最多 1000 条）。 */
export async function giteaListOrgRepos(
  carrier: MarketGitCarrier | string,
  org: string,
  token?: string,
  opts: GiteaOptions = {},
): Promise<GiteaRepo[]> {
  const out: GiteaRepo[] = [];
  for (let page = 1; page <= 20; page++) {
    const rows = await requestJson<unknown[]>(
      carrier,
      token,
      "GET",
      `/orgs/${encodeURIComponent(org)}/repos?limit=50&page=${page}`,
      undefined,
      opts,
    );
    if (!Array.isArray(rows)) break;
    for (const raw of rows) {
      const repo = normalizeRepo(raw);
      if (repo) out.push(repo);
    }
    if (rows.length < 50) break;
  }
  return out;
}

export async function giteaGetRepo(
  carrier: MarketGitCarrier | string,
  org: string,
  name: string,
  token?: string,
  opts: GiteaOptions = {},
): Promise<GiteaRepo | null> {
  try {
    const raw = await requestJson<unknown>(
      carrier,
      token,
      "GET",
      `/repos/${encodeURIComponent(org)}/${encodeURIComponent(name)}`,
      undefined,
      opts,
    );
    return normalizeRepo(raw);
  } catch (err) {
    if (err instanceof GiteaError && err.status === 404) return null;
    throw err;
  }
}

/** 组织内首发建空仓（默认分支 main）。组织不存在时 Gitea 会回 404，原样抛给页面。 */
export async function giteaCreateOrgRepo(
  carrier: MarketGitCarrier | string,
  org: string,
  name: string,
  token: string,
  opts: GiteaOptions = {},
): Promise<GiteaRepo> {
  let raw: unknown;
  try {
    raw = await requestJson<unknown>(
      carrier,
      token,
      "POST",
      `/orgs/${encodeURIComponent(org)}/repos`,
      { name, private: false, auto_init: false, default_branch: "main" },
      opts,
    );
  } catch (err) {
    if (err instanceof GiteaError && err.status === 404) {
      throw new GiteaError(404, `组织「${org}」不存在，请先在 Gitea 上创建它再发布`);
    }
    throw err;
  }
  const repo = normalizeRepo(raw);
  if (!repo) throw new Error("Gitea 建仓回包没有仓库名");
  const empty = Boolean(raw && typeof raw === "object" && (raw as { empty?: unknown }).empty === true);
  return { ...repo, default_branch: repo.default_branch || "main", empty };
}

/** 在从载体上建一个指向主载体克隆地址的 pull-mirror。 */
export async function giteaCreateMirror(
  carrier: MarketGitCarrier | string,
  org: string,
  name: string,
  token: string,
  cloneAddr: string,
  opts: GiteaOptions = {},
): Promise<void> {
  await requestJson<unknown>(
    carrier,
    token,
    "POST",
    "/repos/migrate",
    { clone_addr: cloneAddr, repo_name: name, repo_owner: org, mirror: true, private: false, service: "git" },
    opts,
  );
}

/** 让 Gitea 立刻从主拉一次；周期 mirror 之外的「发布后即一致」。 */
export async function giteaSyncMirror(
  carrier: MarketGitCarrier | string,
  org: string,
  name: string,
  token: string,
  opts: GiteaOptions = {},
): Promise<void> {
  await requestJson<unknown>(
    carrier,
    token,
    "POST",
    `/repos/${encodeURIComponent(org)}/${encodeURIComponent(name)}/mirror-sync`,
    {},
    opts,
  );
}

/** 读仓库根某个文件（SKILL.md 元数据）。404 由调用方决定退回默认值。 */
export function giteaRawFile(
  carrier: MarketGitCarrier | string,
  org: string,
  name: string,
  filePath: string,
  ref: string,
  token?: string,
  opts: GiteaOptions = {},
): Promise<string> {
  const path = `/repos/${encodeURIComponent(org)}/${encodeURIComponent(name)}/raw/${filePath
    .split("/")
    .map(encodeURIComponent)
    .join("/")}?ref=${encodeURIComponent(ref)}`;
  return requestText(carrier, token, path, opts);
}

/** 某分支当前指向的 commit；空仓 / 分支暂不存在回空串。 */
export async function giteaBranchCommit(
  carrier: MarketGitCarrier | string,
  org: string,
  name: string,
  branch: string,
  token?: string,
  opts: GiteaOptions = {},
): Promise<string> {
  try {
    const raw = await requestJson<unknown>(
      carrier,
      token,
      "GET",
      `/repos/${encodeURIComponent(org)}/${encodeURIComponent(name)}/branches/${encodeURIComponent(branch)}`,
      undefined,
      opts,
    );
    const commit = raw && typeof raw === "object" ? (raw as { commit?: { id?: unknown } }).commit : undefined;
    return commit && typeof commit.id === "string" ? commit.id : "";
  } catch (err) {
    if (err instanceof GiteaError && (err.status === 404 || err.status === 409)) return "";
    throw err;
  }
}

export interface GiteaBranchInfo {
  name: string;
  commit: string;
}

export interface GiteaProbeResult {
  id: string;
  url: string;
  ok: boolean;
  latencyMs: number;
  login?: string;
  orgExists?: boolean;
  error?: string;
}

/** 列仓库分支；空仓或 404/409 返回空数组。 */
export async function giteaListBranches(
  carrier: MarketGitCarrier | string,
  org: string,
  name: string,
  token?: string,
  opts: GiteaOptions = {},
): Promise<GiteaBranchInfo[]> {
  try {
    const rows = await requestJson<unknown[]>(
      carrier,
      token,
      "GET",
      `/repos/${encodeURIComponent(org)}/${encodeURIComponent(name)}/branches?limit=50`,
      undefined,
      opts,
    );
    if (!Array.isArray(rows)) return [];
    const out: GiteaBranchInfo[] = [];
    for (const item of rows) {
      if (!item || typeof item !== "object") continue;
      const o = item as { name?: unknown; commit?: { id?: unknown } };
      if (typeof o.name !== "string" || !o.name) continue;
      out.push({ name: o.name, commit: typeof o.commit?.id === "string" ? o.commit.id : "" });
    }
    return out;
  } catch (err) {
    if (err instanceof GiteaError && (err.status === 404 || err.status === 409)) return [];
    throw err;
  }
}

/** 基于已有 ref 创建新分支。 */
export async function giteaCreateBranch(
  carrier: MarketGitCarrier | string,
  org: string,
  name: string,
  token: string,
  newBranch: string,
  oldRef: string,
  opts: GiteaOptions = {},
): Promise<GiteaBranchInfo> {
  const raw = await requestJson<{ name?: unknown; commit?: { id?: unknown } }>(
    carrier,
    token,
    "POST",
    `/repos/${encodeURIComponent(org)}/${encodeURIComponent(name)}/branches`,
    { new_branch_name: newBranch, old_ref_name: oldRef },
    opts,
  );
  return {
    name: typeof raw.name === "string" && raw.name ? raw.name : newBranch,
    commit: typeof raw.commit?.id === "string" ? raw.commit.id : "",
  };
}

/** 为指定 commit 创建轻量 tag。 */
export async function giteaCreateTag(
  carrier: MarketGitCarrier | string,
  org: string,
  name: string,
  token: string,
  tagName: string,
  target: string,
  message = "",
  opts: GiteaOptions = {},
): Promise<{ name: string; commit: string }> {
  const raw = await requestJson<{ name?: unknown; commit?: { sha?: unknown; id?: unknown } }>(
    carrier,
    token,
    "POST",
    `/repos/${encodeURIComponent(org)}/${encodeURIComponent(name)}/tags`,
    { tag_name: tagName, target, ...(message ? { message } : {}) },
    opts,
  );
  const sha =
    typeof raw.commit?.sha === "string" ? raw.commit.sha : typeof raw.commit?.id === "string" ? raw.commit.id : target;
  return { name: typeof raw.name === "string" && raw.name ? raw.name : tagName, commit: sha };
}

/** 归档 / 取消归档仓库（可逆下架，历史全保留）。 */
export async function giteaSetArchived(
  carrier: MarketGitCarrier | string,
  org: string,
  name: string,
  token: string,
  archived: boolean,
  opts: GiteaOptions = {},
): Promise<GiteaRepo> {
  const raw = await requestJson<unknown>(
    carrier,
    token,
    "PATCH",
    `/repos/${encodeURIComponent(org)}/${encodeURIComponent(name)}`,
    { archived },
    opts,
  );
  const repo = normalizeRepo(raw);
  if (!repo) throw new Error("Gitea 更新归档状态回包缺少仓库名");
  return repo;
}

/** 探测载体连通性、延迟、PAT 对应用户与固定组织是否存在。 */
export async function giteaProbeCarrier(
  carrier: MarketGitCarrier,
  token: string | undefined,
  org: string,
  opts: GiteaOptions = {},
): Promise<GiteaProbeResult> {
  const started = Date.now();
  try {
    let login: string | undefined;
    if (token) {
      login = (await giteaCurrentUser(carrier, token, opts)).login;
    } else {
      await requestJson<unknown>(carrier, undefined, "GET", "/version", undefined, opts);
    }
    let orgExists: boolean | undefined;
    if (org) {
      try {
        await requestJson<unknown>(carrier, token, "GET", `/orgs/${encodeURIComponent(org)}`, undefined, opts);
        orgExists = true;
      } catch (err) {
        if (err instanceof GiteaError && err.status === 404) orgExists = false;
        else throw err;
      }
    }
    return { id: carrier.id, url: carrier.url, ok: true, latencyMs: Date.now() - started, login, orgExists };
  } catch (err) {
    return {
      id: carrier.id,
      url: carrier.url,
      ok: false,
      latencyMs: Date.now() - started,
      error: String((err as Error)?.message ?? err),
    };
  }
}
