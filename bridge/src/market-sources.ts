/**
 * 局域网市场 · 「从已安装发布」的候选来源（D248）：技能目录、loose 扩展、mcp.json 里的服务。
 * 从 market-lan.ts 摘出来给体积预算腾空间（那边只许变小）。
 *
 * 发布候选的技能扫描独立于 `skills.ts` 的 `skillRoots()`：额外覆盖项目与用户级的
 * `.claude/skills`、`.codex/skills`，按物理路径去重、保留跨目录同名副本并附带 `origin`
 * 目录标签，避免影响 pi 会话本身加载的技能集合。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { frontmatter } from "./skills.ts";
import { looseExtensions } from "./market.ts";
import { mcpFiles } from "./extmgr.ts";
import { agentDir, readJson, statePath } from "./paths.ts";
import { marketRoot } from "./market-store.ts";

export interface MarketSourceItem {
  id: string;
  name: string;
  description: string;
  path: string;
  scope: string;
  kind: string;
  /** 来源目录标签（如 `.pi/skills`、`.claude/skills`、`~/.codex/skills`）；旧桥不下发。 */
  origin?: string;
  /** 其他项目的显示名（仅 scope === "other" 下发）。 */
  project?: string;
  /** 其他项目的工程根目录（仅 scope === "other" 下发）。 */
  projectPath?: string;
}
export interface MarketSources {
  skills: MarketSourceItem[];
  extensions: MarketSourceItem[];
  mcp: MarketSourceItem[];
}

export interface MarketSourcesOpts {
  home?: string;
  agent?: string;
  /** 已知的其他项目根；缺省读本机工作区状态（workspaces.json），传 `[]` 可关掉跨项目扫描。 */
  projects?: string[];
}

interface PublishSkillRoot {
  scope: "user" | "project" | "other";
  dir: string;
  origin: string;
  project?: string;
  projectPath?: string;
}

function projectAncestors(cwd: string): string[] {
  const dirs: string[] = [];
  let dir = path.resolve(cwd);
  for (;;) {
    dirs.push(dir);
    if (fs.existsSync(path.join(dir, ".git"))) break;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return dirs;
}

function homeOrigin(target: string, home: string): string {
  const rel = path.relative(path.resolve(home), path.resolve(target));
  if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
    return `~/${rel.split(path.sep).join("/")}`;
  }
  return target.split(path.sep).join("/");
}

function otherProjectRoots(cwd: string | null, home: string, projects: string[] | undefined): PublishSkillRoot[] {
  const skip = new Set<string>();
  skip.add(pathKey(home));
  if (cwd) {
    skip.add(pathKey(cwd));
    for (const dir of projectAncestors(cwd)) skip.add(pathKey(dir));
  }
  const seen = new Set<string>();
  const out: PublishSkillRoot[] = [];
  for (const raw of projects ?? []) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    const abs = path.resolve(raw);
    const key = pathKey(abs);
    if (skip.has(key) || seen.has(key)) continue;
    if (path.dirname(abs) === abs) continue;
    seen.add(key);
    const project = path.basename(abs) || abs;
    out.push(
      { scope: "other", dir: path.join(abs, ".pi", "skills"), origin: ".pi/skills", project, projectPath: abs },
      { scope: "other", dir: path.join(abs, ".agents", "skills"), origin: ".agents/skills", project, projectPath: abs },
      { scope: "other", dir: path.join(abs, ".claude", "skills"), origin: ".claude/skills", project, projectPath: abs },
      { scope: "other", dir: path.join(abs, ".codex", "skills"), origin: ".codex/skills", project, projectPath: abs },
    );
  }
  return out;
}

/** 发布候选技能目录：不动 `skills.ts` 的 `skillRoots()`，额外纳入 `.claude/skills` 与 `.codex/skills`。 */
export function marketSkillRoots(cwd: string | null, opts: MarketSourcesOpts = {}): PublishSkillRoot[] {
  const home = opts.home ?? os.homedir();
  const agent = opts.agent ?? agentDir();
  const roots: PublishSkillRoot[] = [];
  if (cwd) {
    roots.push({ scope: "project", dir: path.join(cwd, ".pi", "skills"), origin: ".pi/skills" });
    for (const dir of projectAncestors(cwd)) {
      roots.push(
        { scope: "project", dir: path.join(dir, ".agents", "skills"), origin: ".agents/skills" },
        { scope: "project", dir: path.join(dir, ".claude", "skills"), origin: ".claude/skills" },
        { scope: "project", dir: path.join(dir, ".codex", "skills"), origin: ".codex/skills" },
      );
    }
  }
  roots.push(...otherProjectRoots(cwd, home, opts.projects));
  const agentSkills = path.join(agent, "skills");
  roots.push(
    { scope: "user", dir: agentSkills, origin: homeOrigin(agentSkills, home) },
    { scope: "user", dir: path.join(home, ".agents", "skills"), origin: "~/.agents/skills" },
    { scope: "user", dir: path.join(home, ".claude", "skills"), origin: "~/.claude/skills" },
    { scope: "user", dir: path.join(home, ".codex", "skills"), origin: "~/.codex/skills" },
  );
  return roots;
}

function pathKey(abs: string): string {
  let resolved: string;
  try {
    resolved = fs.realpathSync(abs);
  } catch {
    resolved = path.resolve(abs);
  }
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function scanPublishSkills(cwd: string | null, opts: MarketSourcesOpts = {}): MarketSourceItem[] {
  const seen = new Set<string>();
  const out: MarketSourceItem[] = [];
  for (const root of marketSkillRoots(cwd, opts)) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isFile()) continue;
      const abs = path.join(root.dir, entry.name);
      const key = pathKey(abs);
      if (seen.has(key)) continue;
      let text: string;
      try {
        text = fs.readFileSync(path.join(abs, "SKILL.md"), "utf8");
      } catch {
        continue;
      }
      const fm = frontmatter(text);
      const name = fm.name ?? entry.name;
      seen.add(key);
      out.push({
        id: name,
        name,
        description: fm.description ?? "",
        path: abs,
        scope: root.scope,
        kind: "skill",
        origin: root.origin,
        ...(root.scope === "other" ? { project: root.project, projectPath: root.projectPath } : {}),
      });
    }
  }
  return out;
}

/** 本机工作区列表里的工程根（不含手动组）；只读状态文件，不跑 git。 */
function workspaceProjectRoots(): string[] {
  const data = readJson<{ groups?: { key?: unknown; manual?: unknown }[] }>(statePath("workspaces.json"), {});
  return (data.groups ?? [])
    .filter((g) => g && g.manual !== true && typeof g.key === "string" && g.key.trim())
    .map((g) => g.key as string);
}

/** 「从已安装发布」的候选：技能目录、loose 扩展、mcp.json 里的服务。 */
export function marketSources(cwd: string | null, opts: MarketSourcesOpts = {}): MarketSources {
  const home = opts.home ?? os.homedir();
  const skills = scanPublishSkills(cwd, { ...opts, projects: opts.projects ?? workspaceProjectRoots() });
  const extensions: MarketSourceItem[] = looseExtensions(cwd)
    .filter((x) => x.scope !== "builtin")
    .map((x) => {
      const extPath = path.join(
        x.scope === "project" ? path.join(cwd ?? process.cwd(), ".pi") : marketRoot("global", cwd),
        "extensions",
        x.id,
      );
      return {
        id: x.id,
        name: x.label,
        description: x.how,
        scope: x.scope,
        kind: "extension",
        path: extPath,
        origin: x.scope === "project" ? ".pi/extensions" : homeOrigin(path.dirname(extPath), home),
      };
    });
  const mcp: MarketSourceItem[] = [];
  for (const file of mcpFiles(cwd)) {
    const json = readJson<{ mcpServers?: Record<string, Record<string, unknown>> }>(file, {});
    const servers = json.mcpServers ?? {};
    const isProject = file.includes(`${path.sep}.pi${path.sep}`);
    for (const name of Object.keys(servers)) {
      const rawDesc = servers[name]?.command ?? servers[name]?.url;
      mcp.push({
        id: name,
        name,
        description: typeof rawDesc === "string" ? rawDesc : "",
        path: file,
        scope: isProject ? "project" : "global",
        kind: "mcp",
        origin: isProject ? ".pi/mcp.json" : homeOrigin(file, home),
      });
    }
  }
  return { skills, extensions, mcp };
}
