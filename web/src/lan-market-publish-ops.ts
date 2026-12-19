/**
 * 局域网市场发布动作（从 ext-manager.ts 搬出来给体积预算腾空间）。
 * 三种入口共用：从已安装发布 v1 公告、手工 zip、发布技能到 git 载体（issue #1027 PR③）。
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
  setBusy: (id: string | null) => void;
  newReqId: () => string;
  requestMarket: () => void;
  clearDraft: () => void;
  paint: () => void;
}

async function submitZip(o: LanPublishOpsHost, p: LanPublishState): Promise<void> {
  if (!p.file) {
    o.flash(tr("请先选一个 zip 文件。"), true);
    return;
  }
  o.setBusy(o.newReqId());
  o.paint();
  try {
    const res = await fetch("/api/market/publish-zip", {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: p.file,
    });
    const out = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    o.setBusy(null);
    o.flash(out.ok ? tr("已保存") : String(out.error ?? tr("操作失败")), !out.ok);
    if (out.ok) o.clearDraft();
    o.requestMarket();
    o.paint();
  } catch (err) {
    o.setBusy(null);
    o.flash(String((err as Error)?.message ?? err), true);
    o.paint();
  }
}

function submitGit(o: LanPublishOpsHost, p: LanPublishState): void {
  const [label, ...rest] = p.source.split(":");
  const sourcePath = rest.join(":");
  if (label !== tr("技能") || !sourcePath) {
    o.flash(tr("请先选一个技能来源。"), true);
    return;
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
}

function submitV1(o: LanPublishOpsHost, p: LanPublishState): void {
  const [label, ...rest] = p.source.split(":");
  const sourcePath = rest.join(":");
  if (!sourcePath) {
    o.flash(tr("请先选一个来源。"), true);
    return;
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
      scope: o.extScope,
      cwd: o.cwd,
    },
  });
}

export async function submitLanPublish(o: LanPublishOpsHost): Promise<void> {
  const p = o.state;
  if (!p || o.busy) return;
  if (p.kind === "zip") return submitZip(o, p);
  if (p.kind === "git") return submitGit(o, p);
  submitV1(o, p);
}
