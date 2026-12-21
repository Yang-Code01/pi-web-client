/**
 * 局域网市场 · 安装账本与落盘（issue #1027 PR①「协议与存储」的存储半边）。
 *
 * 从 `market-lan.ts` 摘出来的原因和 `market-zip.ts` / `market-e2e.ts` 一样：账本这摊是独立
 * 关注点，正适合独立成模块（market-lan.ts 已低于 800 行上限，由 ESLint `max-lines` 接管）。
 *
 * 与三套安装器隔离：自己写 market-installed.json 与 .market-meta.json，不碰 .pi-store.json / marker.local。
 * git 技能多一个 `git` 字段（url + commit，D609）；读取时过 `normalizeGitRef`，坏数据丢字段保行。
 */
import fs from "node:fs";
import path from "node:path";
import { agentDir, readJson, writeJson } from "./paths.ts";
import { gitPublisherKey, normalizeGitRef, type MarketGitRef } from "./market-git.ts";
import type { MarketType } from "./market-lan.ts";

export interface InstalledRecord {
  publisher: string;
  id: string;
  version: number;
  sha256: string;
  installedAt: number;
  scope: "global" | "project";
  type: MarketType;
  name: string;
  path: string | null;
  /** git 技能才有（issue #1027）：仓库 URL + 装的那个 commit；v1 行为 undefined。 */
  git?: MarketGitRef;
  /** 装的时候从哪来：主载体 / 镜像（可能陈旧）/ 离线缓存（可能不是最新）。 */
  gitSource?: "primary" | "mirror" | "offline";
}

/**
 * 市场自己的安装根。生产里 PI_WEB_STATE 不设，落 agentDir()（pi 会扫描到）。
 * 多开测试环境给每个实例注入不同的 PI_WEB_STATE，用它隔开三台机器的已安装状态，
 * 免得三份 bridge 共用同一个 ~/.pi/agent 导致「A 装了 B 也显示已装」。
 */
export function marketRoot(scope: "global" | "project", cwd: string | null): string {
  if (scope === "project") return path.join(cwd ?? process.cwd(), ".pi");
  const state = process.env.PI_WEB_STATE;
  return state ? path.join(path.resolve(state), "market-home") : agentDir();
}
function ledgerPath(scope: "global" | "project", cwd: string | null): string {
  return path.join(marketRoot(scope, cwd), "market-installed.json");
}
function readLedger(file: string): InstalledRecord[] {
  const rows = readJson<unknown>(file, []);
  if (!Array.isArray(rows)) return [];
  // SAFETY: 账本是自己 writeJson 写的、下面已逐行收窄成对象；缺字段由 InstalledRecord 的
  // 消费方（列表 / 卸载）容忍，git 字段另过 normalizeGitRef，不在这里逐字段重建。
  return rows
    .filter((r): r is Record<string, unknown> => Boolean(r) && typeof r === "object" && !Array.isArray(r))
    .map((r) => ({ ...(r as unknown as InstalledRecord), git: normalizeGitRef(r.git) }));
}
export function installedAll(cwd: string | null): InstalledRecord[] {
  return [...readLedger(ledgerPath("global", cwd)), ...readLedger(ledgerPath("project", cwd))];
}
/** 目标路径上是否已有东西（包括符号链接本身，不跟随链接）。 */
export function targetPresent(target: string): boolean {
  try {
    fs.lstatSync(target);
    return true;
  } catch {
    return false;
  }
}
/** 只有账本里这个 (publisher,id) 记的就是该目标路径时才允许覆盖；手工放的同名目录一律拒绝。 */
export function ledgerOwnsTarget(cwd: string | null, publisher: string, id: string, target: string): boolean {
  const abs = path.resolve(target);
  return installedAll(cwd).some((r) => {
    if (gitPublisherKey(r.publisher) !== gitPublisherKey(publisher) || r.id !== id || !r.path) return false;
    return path.resolve(r.path) === abs;
  });
}

/** 安装前的本地同名检查：已有东西且不是本市场装的那份时返回错误文案，否则 null。 */
export function localSkillConflict(cwd: string | null, publisher: string, id: string, target: string): string | null {
  if (!targetPresent(target) || ledgerOwnsTarget(cwd, publisher, id, target)) return null;
  return `已经有同名技能：${target}（不是本市场安装的；请先手动移除或重命名）`;
}
export function putLedger(scope: "global" | "project", cwd: string | null, rec: InstalledRecord): void {
  const file = ledgerPath(scope, cwd);
  const same = (r: InstalledRecord): boolean =>
    gitPublisherKey(r.publisher) === gitPublisherKey(rec.publisher) && r.id === rec.id;
  const rows = readLedger(file).filter((r) => !same(r));
  rows.push(rec);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJson(file, rows);
}
export function dropLedger(cwd: string | null, publisher: string, id: string): InstalledRecord[] {
  const hit: InstalledRecord[] = [];
  for (const scope of ["global", "project"] as const) {
    const file = ledgerPath(scope, cwd);
    const rows = readLedger(file);
    const found = rows.find((r) => gitPublisherKey(r.publisher) === gitPublisherKey(publisher) && r.id === id);
    if (found) {
      hit.push(found);
      writeJson(
        file,
        rows.filter((r) => r !== found),
      );
    }
  }
  return hit;
}
export function writeMeta(dir: string, rec: InstalledRecord): void {
  writeJson(path.join(dir, ".market-meta.json"), {
    publisher: rec.publisher,
    id: rec.id,
    version: rec.version,
    sha256: rec.sha256,
    installedAt: rec.installedAt,
    scope: rec.scope,
    ...(rec.git ? { git: rec.git } : {}),
  });
}
