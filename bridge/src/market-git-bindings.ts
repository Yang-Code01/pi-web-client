/**
 * 局域网市场 · git 技能的旁侧基线账本与受控同步边界规则。
 *
 * 绑定记录落在 `<state>/market-git/bindings.json`，不往 `.pi/skills`、`.claude/skills`、
 * `.codex/skills` 等本地源目录塞额外 dotfile，也不怕重新拷目录丢失历史基线。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readJson, statePath, writeJson } from "./paths.ts";

export interface SkillGitBinding {
  sourcePath: string;
  org: string;
  id: string;
  repoUrl: string;
  branch: string;
  baseCommit: string;
  managedFiles: string[];
  updatedAt: number;
}

interface BindingsFile {
  version: 1;
  items: Record<string, SkillGitBinding>;
}

const bindingsPath = (): string => statePath("market-git", "bindings.json");

const PROTECTED_ROOT_NAMES = new Set(["readme.md", "license", "license.md", ".gitignore", ".gitattributes"]);

/** 规范化相对路径：统一 POSIX 分隔符，拒绝绝对路径 / `..` / NUL。 */
export function normalizeRelPath(raw: string): string | null {
  const norm = raw.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!norm || norm.includes("\0") || norm.startsWith("/") || /^[A-Za-z]:/.test(norm)) return null;
  const parts = norm.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) return null;
  return parts.join("/");
}

/** 仓库自有保护文件：本地源目录没有时默认保留，不随发布误删。 */
export function isProtectedRepoFile(relPath: string): boolean {
  const norm = normalizeRelPath(relPath);
  if (!norm) return false;
  const lower = norm.toLowerCase();
  if (PROTECTED_ROOT_NAMES.has(lower)) return true;
  return lower.startsWith(".gitea/") || lower.startsWith(".github/");
}

/** 默认忽略项：不提交进技能仓库，也不在 pull 时被删除。 */
export function isIgnoredSkillFile(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!norm) return true;
  const parts = norm.split("/");
  return parts.some(
    (part) =>
      part === ".git" ||
      part === ".market-meta.json" ||
      part === "node_modules" ||
      part === ".DS_Store" ||
      part === "Thumbs.db",
  );
}

/** 按物理路径算绑定键；Windows 下统一小写。 */
export function bindingKeyOf(sourcePath: string): string {
  let resolved: string;
  try {
    resolved = fs.realpathSync(sourcePath);
  } catch {
    resolved = path.resolve(sourcePath);
  }
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/** 稳定仓库键（供 bindings.json 索引）。 */
export function repoKeyOf(org: string, id: string): string {
  return crypto.createHash("sha256").update(`git:${org}\u0000${id}`).digest("hex").slice(0, 20);
}

function readAll(): BindingsFile {
  const raw = readJson<unknown>(bindingsPath(), null);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { version: 1, items: {} };
  const obj = raw as { items?: unknown };
  if (!obj.items || typeof obj.items !== "object" || Array.isArray(obj.items)) return { version: 1, items: {} };
  return { version: 1, items: obj.items as Record<string, SkillGitBinding> };
}

export function listBindings(): SkillGitBinding[] {
  return Object.values(readAll().items);
}

export function getBinding(sourcePath: string): SkillGitBinding | null {
  const key = bindingKeyOf(sourcePath);
  return readAll().items[key] ?? null;
}

export function putBinding(entry: SkillGitBinding): SkillGitBinding {
  const file = readAll();
  const key = bindingKeyOf(entry.sourcePath);
  const clean: SkillGitBinding = {
    sourcePath: path.resolve(entry.sourcePath),
    org: entry.org,
    id: entry.id,
    repoUrl: entry.repoUrl,
    branch: entry.branch || "main",
    baseCommit: entry.baseCommit.toLowerCase(),
    managedFiles: [
      ...new Set(entry.managedFiles.map((p) => normalizeRelPath(p)).filter((p): p is string => Boolean(p))),
    ].sort(),
    updatedAt: entry.updatedAt || Date.now(),
  };
  file.items[key] = clean;
  writeJson(bindingsPath(), file);
  return clean;
}

export function removeBinding(sourcePath: string): boolean {
  const file = readAll();
  const key = bindingKeyOf(sourcePath);
  if (!(key in file.items)) return false;
  delete file.items[key];
  writeJson(bindingsPath(), file);
  return true;
}

/** 若技能目录本身是从市场安装的，读取 `.market-meta.json` 里的 `git.commit` 当初始基线。 */
export function initialBaseCommitOf(sourceDir: string): string {
  const meta = readJson<unknown>(path.join(sourceDir, ".market-meta.json"), null);
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return "";
  const git = (meta as { git?: unknown }).git;
  if (!git || typeof git !== "object" || Array.isArray(git)) return "";
  const commit = (git as { commit?: unknown }).commit;
  return typeof commit === "string" && /^[0-9a-f]{4,64}$/i.test(commit.trim()) ? commit.trim().toLowerCase() : "";
}
