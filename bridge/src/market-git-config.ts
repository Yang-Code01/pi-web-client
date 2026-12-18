/**
 * 局域网市场 · git 技能分发的本机配置（issue #1027 / D606）。
 *
 * 载体列表与固定组织落 `<state>/market-git/config.json`；每个载体一把 Gitea PAT，
 * 存在 `<state>/market-git/pat/<carrierId>.secret`，走 dpapi.ts（Windows DPAPI，其余 0600 明文）。
 * 页面永远拿不到令牌本体，只拿 `hasToken`。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import { readJson, statePath, writeJson } from "./paths.ts";
import { readSecret, removeSecret, writeSecret } from "./dpapi.ts";

export interface MarketGitCarrier {
  /** URL 的稳定短哈希；令牌文件名与页面勾选都按它走。 */
  id: string;
  /** Gitea 实例根地址，已去尾斜杠。 */
  url: string;
}

export interface MarketGitConfig {
  /** 每团队一个固定组织（Gitea org），市场页按它枚举仓库。 */
  org: string;
  carriers: MarketGitCarrier[];
}

export interface MarketGitCarrierView {
  id: string;
  url: string;
  hasToken: boolean;
}

export interface MarketGitConfigView {
  org: string;
  carriers: MarketGitCarrierView[];
}

export interface MarketGitConfigInput {
  org?: unknown;
  carriers?: unknown;
}

interface RawCarrier {
  url?: unknown;
  token?: unknown;
  clearToken?: unknown;
}

const MAX_CARRIERS = 20;
const configPath = (): string => statePath("market-git", "config.json");
const patPath = (id: string): string => statePath("market-git", "pat", `${id}.secret`);

/** 规范化的实例根地址：http(s)、无尾斜杠、无查询。 */
export function normalizeCarrierUrl(raw: unknown): string {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return "";
  try {
    const u = new URL(text);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return "";
  }
}

export function carrierIdOf(url: string): string {
  const norm = normalizeCarrierUrl(url);
  return crypto.createHash("sha1").update(norm).digest("hex").slice(0, 12);
}

function sanitizeOrg(raw: unknown): string {
  const org = typeof raw === "string" ? raw.trim() : "";
  if (!org) return "";
  if (org.length > 100 || org.includes("/") || /[\\\0\s]/.test(org)) return "";
  return org;
}

function sanitizeCarriers(raw: unknown): MarketGitCarrier[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: MarketGitCarrier[] = [];
  for (const item of raw) {
    if (out.length >= MAX_CARRIERS) break;
    const rawUrl =
      typeof item === "string" ? item : item && typeof item === "object" ? (item as { url?: unknown }).url : undefined;
    const url = normalizeCarrierUrl(rawUrl);
    if (!url) continue;
    const id = carrierIdOf(url);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, url });
  }
  return out;
}

export function readMarketGitConfig(): MarketGitConfig {
  const raw = readJson<unknown>(configPath(), null);
  const obj = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const org = sanitizeOrg(obj.org);
  const carriers = sanitizeCarriers(obj.carriers);
  return { org, carriers: carriers.map((c) => ({ id: c.id, url: c.url })) };
}

/** 配置视图：逐载体问一次令牌文件在不在，不读令牌内容。 */
export function marketGitConfigView(cfg: MarketGitConfig = readMarketGitConfig()): MarketGitConfigView {
  return {
    org: cfg.org,
    carriers: cfg.carriers.map((c) => ({ id: c.id, url: c.url, hasToken: fs.existsSync(patPath(c.id)) })),
  };
}

/** 存配置并顺手写/清令牌；返回新视图。令牌只写不读，空串表示不改。 */
export async function saveMarketGitConfig(input: MarketGitConfigInput): Promise<MarketGitConfigView> {
  const org = sanitizeOrg(input.org);
  const rawList = Array.isArray(input.carriers) ? (input.carriers as RawCarrier[]) : [];
  const carriers = sanitizeCarriers(rawList.map((c) => (c && typeof c === "object" ? c.url : c)));
  if (carriers.length && !org) throw new Error("配置了载体时组织不能为空");
  writeJson(configPath(), { org, carriers });
  for (const raw of rawList) {
    if (!raw || typeof raw !== "object") continue;
    const url = normalizeCarrierUrl(raw.url);
    if (!url) continue;
    const id = carrierIdOf(url);
    if (raw.clearToken === true) {
      removeSecret(patPath(id));
      continue;
    }
    const token = typeof raw.token === "string" ? raw.token.trim() : "";
    if (token) await writeSecret(patPath(id), token);
  }
  return marketGitConfigView({ org, carriers });
}

export async function carrierToken(id: string): Promise<string> {
  const file = patPath(id);
  if (!fs.existsSync(file)) return "";
  const secret = await readSecret(file);
  return secret?.secret?.trim() ?? "";
}

export async function hasCarrierToken(id: string): Promise<boolean> {
  try {
    return Boolean(await carrierToken(id));
  } catch {
    return false;
  }
}

/** 按候选 URL 找它属于哪个已配置载体（取最长前缀匹配）。 */
export function carrierMatching(carriers: MarketGitCarrier[], rawUrl: string): MarketGitCarrier | undefined {
  const target = rawUrl.trim();
  let best: MarketGitCarrier | undefined;
  for (const c of carriers) {
    if (target === c.url || target.startsWith(`${c.url}/`)) {
      if (!best || c.url.length > best.url.length) best = c;
    }
  }
  return best;
}

/** 按候选 URL 找它属于哪个已配置载体（例如克隆 URL 的主机/前缀）。 */
export function carrierForUrl(
  cfg: MarketGitConfig,
  rawUrl: string,
): { carrier: MarketGitCarrier; relative: string } | null {
  const best = carrierMatching(cfg.carriers, rawUrl);
  if (!best) return null;
  const target = rawUrl.trim();
  const relative = target.startsWith(`${best.url}/`) ? target.slice(best.url.length + 1) : "";
  return { carrier: best, relative };
}
