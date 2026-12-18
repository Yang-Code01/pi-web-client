/**
 * 局域网市场 · 「从已安装发布」的候选来源（D248）：技能目录、loose 扩展、mcp.json 里的服务。
 * 从 market-lan.ts 摘出来给体积预算腾空间（那边只许变小）。
 */
import path from "node:path";
import { scanSkillEntries } from "./skills.ts";
import { looseExtensions } from "./market.ts";
import { mcpFiles } from "./extmgr.ts";
import { readJson } from "./paths.ts";
import { marketRoot } from "./market-store.ts";

export interface MarketSourceItem {
  id: string;
  name: string;
  description: string;
  path: string;
  scope: string;
  kind: string;
}
export interface MarketSources {
  skills: MarketSourceItem[];
  extensions: MarketSourceItem[];
  mcp: MarketSourceItem[];
}

/** 「从已安装发布」的候选：技能目录、loose 扩展、mcp.json 里的服务。 */
export function marketSources(cwd: string | null): MarketSources {
  const skills: MarketSourceItem[] = scanSkillEntries(cwd).map((s) => ({
    id: s.name,
    name: s.name,
    description: s.description,
    path: s.path ?? "",
    scope: s.source,
    kind: "skill",
  }));
  const extensions: MarketSourceItem[] = looseExtensions(cwd)
    .filter((x) => x.scope !== "builtin")
    .map((x) => ({
      id: x.id,
      name: x.label,
      description: x.how,
      scope: x.scope,
      kind: "extension",
      path: path.join(
        x.scope === "project" ? path.join(cwd ?? process.cwd(), ".pi") : marketRoot("global", cwd),
        "extensions",
        x.id,
      ),
    }));
  const mcp: MarketSourceItem[] = [];
  for (const file of mcpFiles(cwd)) {
    const json = readJson<{ mcpServers?: Record<string, Record<string, unknown>> }>(file, {});
    const servers = json.mcpServers ?? {};
    for (const name of Object.keys(servers)) {
      const rawDesc = servers[name]?.command ?? servers[name]?.url;
      mcp.push({
        id: name,
        name,
        description: typeof rawDesc === "string" ? rawDesc : "",
        path: file,
        scope: file.includes(`${path.sep}.pi${path.sep}`) ? "project" : "global",
        kind: "mcp",
      });
    }
  }
  return { skills, extensions, mcp };
}
