/**
 * 局域网市场与 git 载体配置的 WS 帧处理（从 bridge/src/index.ts 搬出来给体积预算腾空间）。
 *
 * 只读帧（list / sources / git.config）公网可看；写帧（publish / delete / install / uninstall /
 * git.config.set / git.publish）全部拒公网并过口令闸门，和原来 index.ts 里的口径一致。
 */
import type { PeerHost } from "./peer.ts";
import {
  marketDelete,
  marketInstall,
  marketList,
  marketPublish,
  marketSources,
  marketUninstall,
  type PublishInput,
} from "./market-lan.ts";
import { marketGitConfigView, saveMarketGitConfig } from "./market-git-config.ts";
import {
  archiveGitSkill,
  commitDiffGitSkill,
  createGitBranch,
  createGitTag,
  historyGitSkill,
  inspectGitSkill,
  probeGitCarriers,
  pullGitSkill,
  resetGitBinding,
  revertGitSkill,
  syncGitMirrors,
} from "./market-git-workbench.ts";
import { publishGitSkill } from "./market-git-publish.ts";
import { readMarketFavorites, toggleMarketFavorite } from "./market-favorites.ts";

export interface MarketWsContext {
  send: (payload: Record<string, unknown>) => void;
  broadcast: (payload: Record<string, unknown>) => void;
  publicReq: boolean;
  requireStepUp: () => Promise<boolean>;
  peer: PeerHost;
  pi: { cli: string };
}

type Frame = Record<string, unknown>;
const str = (v: unknown, max = 60): string | null => (typeof v === "string" ? v.slice(0, max) : null);

function reqIdOf(msg: Frame): string | null {
  return str(msg.reqId);
}

function cwdOf(msg: Frame): string | null {
  return typeof msg.cwd === "string" && msg.cwd ? msg.cwd : null;
}

function varsOf(msg: Frame): Record<string, string> {
  if (!msg.vars || typeof msg.vars !== "object" || Array.isArray(msg.vars)) return {};
  return Object.fromEntries(
    Object.entries(msg.vars as Record<string, unknown>).map(([k, v]) => [k, typeof v === "string" ? v : ""]),
  );
}

async function handleList(ctx: MarketWsContext, msg: Frame): Promise<void> {
  const cwd = cwdOf(msg);
  const reqId = reqIdOf(msg);
  try {
    const list = await marketList(ctx.peer, cwd);
    const items = ctx.publicReq ? list.items.map((it) => ({ ...it, installedPath: null })) : list.items;
    ctx.send({ type: "market.list", reqId, ...list, items });
  } catch (err) {
    const e = err as Error;
    ctx.send({ type: "market.list", reqId, items: [], peers: [], error: String(e?.message ?? err) });
  }
}

function handleSources(ctx: MarketWsContext, msg: Frame): void {
  const cwd = cwdOf(msg);
  const reqId = reqIdOf(msg);
  try {
    ctx.send({ type: "market.sources", reqId, ...marketSources(cwd) });
  } catch (err) {
    const e = err as Error;
    ctx.send({
      type: "market.sources",
      reqId,
      skills: [],
      extensions: [],
      mcp: [],
      error: String(e?.message ?? err),
    });
  }
}

/** 发布弹窗来源收藏：读免口令，写拒公网隧道（本地页面点星标不该弹口令）。 */
function handleFavorites(ctx: MarketWsContext, msg: Frame, write: boolean): void {
  const reqId = reqIdOf(msg);
  if (write && ctx.publicReq) {
    ctx.send({
      type: "market.favorites",
      reqId,
      keys: readMarketFavorites(),
      error: "通过公网访问时局域网市场只能查看",
    });
    return;
  }
  const keys = write ? toggleMarketFavorite(msg.key, msg.on, msg.linkedKeys) : readMarketFavorites();
  ctx.send({ type: "market.favorites", reqId, keys });
}

async function handleGitConfig(ctx: MarketWsContext, msg: Frame): Promise<void> {
  const reqId = reqIdOf(msg);
  if (msg.type === "market.git.config.set") {
    if (ctx.publicReq) {
      ctx.send({
        type: "market.git.config",
        reqId,
        error: "通过公网访问时不能修改 git 载体配置",
        ...marketGitConfigView(),
      });
      return;
    }
    if (!(await ctx.requireStepUp())) {
      ctx.send({
        type: "market.git.config",
        reqId,
        error: "要重新输入口令才能改 git 载体配置",
        ...marketGitConfigView(),
      });
      return;
    }
    try {
      const view = await saveMarketGitConfig({ org: msg.org, carriers: msg.carriers });
      ctx.send({ type: "market.git.config", reqId, ok: true, ...view });
    } catch (err) {
      ctx.send({
        type: "market.git.config",
        reqId,
        error: String((err as Error)?.message ?? err),
        ...marketGitConfigView(),
      });
    }
    return;
  }
  ctx.send({ type: "market.git.config", reqId, ...marketGitConfigView() });
}

type Done = (out: { ok: boolean; error?: string }) => void;

async function dispatchOp(ctx: MarketWsContext, op: string, msg: Frame, cwd: string | null, done: Done): Promise<void> {
  const publisher = str(msg.publisher, 200) ?? "";
  const id = str(msg.id, 200) ?? "";
  const scope = msg.scope === "project" ? "project" : "global";
  if (op === "market.publish") return done(await marketPublish(ctx.peer, msg.input as PublishInput));
  if (op === "market.git.publish") {
    const input = msg.input && typeof msg.input === "object" ? (msg.input as Record<string, unknown>) : {};
    return done(await publishGitSkill(input));
  }
  if (op === "market.delete") return done(await marketDelete(ctx.peer, cwd, publisher, id));
  if (op === "market.uninstall") return done(await marketUninstall(cwd, publisher, id));
  ctx.send({ type: "market.progress", reqId: reqIdOf(msg), text: "正在读取在线节点的清单…" });
  const installed = await marketInstall(ctx.peer, ctx.pi, cwd, publisher, id, scope, varsOf(msg), (text) =>
    ctx.send({ type: "market.progress", reqId: reqIdOf(msg), text }),
  );
  done(installed);
}

async function handleMarketOp(ctx: MarketWsContext, msg: Frame): Promise<void> {
  const op = str(msg.type, 40) ?? "";
  const reqId = reqIdOf(msg);
  const done: Done = (out) => {
    ctx.send({ type: "market.op", reqId, op, ...out });
    if (out.ok) ctx.broadcast({ type: "market.changed" });
    else ctx.send({ type: "notice", text: String(out.error ?? "市场操作失败"), level: "error" });
  };
  if (ctx.publicReq) return done({ ok: false, error: "通过公网访问时局域网市场只能查看" });
  if (!(await ctx.requireStepUp())) return done({ ok: false, error: "要重新输入口令才能改局域网市场" });
  try {
    await dispatchOp(ctx, op, msg, cwdOf(msg), done);
  } catch (err) {
    done({ ok: false, error: String((err as Error)?.message ?? err) });
  }
}

const OP_TYPES = new Set([
  "market.publish",
  "market.delete",
  "market.install",
  "market.uninstall",
  "market.git.publish",
]);

const WB_READ_OPS = new Set(["market.git.inspect", "market.git.history", "market.git.diff", "market.git.probe"]);

const WB_WRITE_OPS = new Set([
  "market.git.pull",
  "market.git.branch",
  "market.git.tag",
  "market.git.revert",
  "market.git.sync",
  "market.git.archive",
  "market.git.binding.reset",
]);

async function dispatchWorkbench(type: string, input: Frame): Promise<Record<string, unknown>> {
  if (type === "market.git.inspect") return { ...(await inspectGitSkill(input)) };
  if (type === "market.git.history") return await historyGitSkill(input);
  if (type === "market.git.diff") return await commitDiffGitSkill(input);
  if (type === "market.git.probe") return await probeGitCarriers();
  if (type === "market.git.pull") return await pullGitSkill(input);
  if (type === "market.git.branch") return await createGitBranch(input);
  if (type === "market.git.tag") return await createGitTag(input);
  if (type === "market.git.revert") return await revertGitSkill(input);
  if (type === "market.git.sync") return await syncGitMirrors(input);
  if (type === "market.git.archive") return await archiveGitSkill(input);
  return resetGitBinding(input);
}

async function handleWorkbench(ctx: MarketWsContext, type: string, msg: Frame): Promise<void> {
  const reqId = reqIdOf(msg);
  const reply = (out: Record<string, unknown>): void =>
    ctx.send({ type: "market.git.res", reqId, action: type, ...out });
  if (WB_WRITE_OPS.has(type)) {
    if (ctx.publicReq) return reply({ ok: false, error: "通过公网访问时局域网市场只能查看" });
    if (!(await ctx.requireStepUp())) return reply({ ok: false, error: "要重新输入口令才能改局域网市场" });
  }
  const input = msg.input && typeof msg.input === "object" ? (msg.input as Frame) : msg;
  try {
    const out = await dispatchWorkbench(type, input);
    reply(out);
    if (out.ok === true && WB_WRITE_OPS.has(type)) ctx.broadcast({ type: "market.changed" });
  } catch (err) {
    reply({ ok: false, error: String((err as Error)?.message ?? err) });
  }
}

/** 返回 true 表示这一帧属于市场模块；index.ts 只留一层转调。 */
export async function handleMarketFrame(type: string, msg: Frame, ctx: MarketWsContext): Promise<boolean> {
  if (type === "market.list") {
    await handleList(ctx, msg);
    return true;
  }
  if (type === "market.sources") {
    handleSources(ctx, msg);
    return true;
  }
  if (type === "market.favorites.get" || type === "market.favorites.set") {
    handleFavorites(ctx, msg, type === "market.favorites.set");
    return true;
  }
  if (type === "market.git.config" || type === "market.git.config.set") {
    await handleGitConfig(ctx, msg);
    return true;
  }
  if (WB_READ_OPS.has(type) || WB_WRITE_OPS.has(type)) {
    await handleWorkbench(ctx, type, msg);
    return true;
  }
  if (OP_TYPES.has(type)) {
    await handleMarketOp(ctx, msg);
    return true;
  }
  return false;
}
