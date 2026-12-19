/**
 * 局域网市场发布动作（从 ext-manager.ts 搬出来给体积预算腾空间）。
 * 两种入口共用：从已安装发布 v1 公告、发布技能到 git 载体（issue #1027 PR③）。
 */
import { tr } from "./i18n/index.ts";
import type { LanPublishState } from "./lan-publish-form.ts";

export interface LanPublishOpsHost {
  state: LanPublishState | null;
  busy: boolean;
  extScope: "global" | "project";
  cwd: string | null;
  selfNodeId: string | null;
  lanOp: (req: Record<string, unknown>, key?: string) => void;
  flash: (text: string, bad?: boolean) => void;
}

function submitGit(o: LanPublishOpsHost, p: LanPublishState): boolean {
  const [label, ...rest] = p.source.split(":");
  const sourcePath = rest.join(":");
  if (label !== tr("技能") || !sourcePath) {
    o.flash(tr("请先选一个技能来源。"), true);
    return false;
  }
  o.lanOp(
    {
      type: "market.git.publish",
      input: {
        sourcePath,
        id: p.id || p.name,
        name: p.name,
        description: p.description,
        category: p.category,
        publisher: o.selfNodeId,
        carrierIds: p.carrierIds,
      },
    },
    "publish:git",
  );
  return true;
}

function submitV1(o: LanPublishOpsHost, p: LanPublishState): boolean {
  const [label, ...rest] = p.source.split(":");
  const sourcePath = rest.join(":");
  if (!sourcePath) {
    o.flash(tr("请先选一个来源。"), true);
    return false;
  }
  let kind: "skill" | "mcp" | "extension" = "extension";
  if (label === tr("技能")) kind = "skill";
  else if (label === tr("MCP 服务")) kind = "mcp";
  o.lanOp({
    type: "market.publish",
    input: {
      item: {
        id: p.id || p.name,
        name: p.name,
        type: kind,
        delivery: kind === "mcp" ? "config-fragment" : "archive",
        category: p.category,
        description: p.description,
        version: p.version,
      },
      source: { kind, path: sourcePath, name: p.name },
      scope: p.scope,
      cwd: o.cwd,
    },
  });
  return true;
}

export function submitLanPublish(o: LanPublishOpsHost): boolean {
  const p = o.state;
  if (!p || o.busy) return false;
  if (p.kind === "git") return submitGit(o, p);
  return submitV1(o, p);
}
