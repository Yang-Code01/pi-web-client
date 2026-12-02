/**
 * `term_run` 的回环接口（#815 B）：模型经 `bridge/ext/web-terminal.ts` 在网页终端里跑命令。
 *
 * 路由本身（`/api/term/<action>`）在 index.ts，鉴权同 `/api/preview/open`（只认回环 + 会话 token）；
 * 这里只放「拿到会话之后做什么」，好让测试直接拿本机 `Terminals` 驱动，不用起整座桥。
 *
 * - AI 标签归属开它的会话（`owner`）：别的会话拿同一个 id 一律 `not-found`，不泄露它存在；
 * - 退出后标签留着（退出码 + 输出可查），用户在页面上关掉才没有；
 * - `read` 的 `waitMs` 是长轮询：命令还在跑就等到退出或超时再回，扩展循环调用它，
 *   这样换脑（热部署）、单次 HTTP 断了都能接着等。
 */
import type { TerminalsLike } from "./term-remote.ts";
import type { TermMeta } from "./terminal.ts";
import { plainTerminalText } from "./term-log.ts";

export type TermAction = "run" | "read" | "send" | "kill";

export interface TermApiDeps {
  terminals: TerminalsLike;
  /** 会话的工作目录：`run` 没给 cwd 时用它。 */
  sessionCwd: string;
  sessionId: string;
  /** 新开的 AI 标签告诉页面（页面画标签、不切过去）。 */
  announce: (opened: Record<string, unknown>) => void;
  /** 测试里调小。 */
  pollMs?: number;
}

export interface TermApiReply {
  status: number;
  body: Record<string, unknown>;
}

/** 长轮询上限：别让一次 HTTP 挂太久（中间的代理 / 换脑都可能把它掐掉）。 */
export const MAX_WAIT_MS = 25_000;
const DEFAULT_TAIL = 8_000;
const MAX_TAIL = 100_000;

export { plainTerminalText };

function notFound(): TermApiReply {
  return {
    status: 200,
    body: { ok: false, reason: "not-found", text: "没有这个终端（id 不对，或者已经被用户关掉了）。" },
  };
}

async function mine(deps: TermApiDeps, id: string): Promise<TermMeta | null> {
  if (!id) return null;
  const meta = await deps.terminals.describe(id);
  if (!meta || !meta.ai || meta.owner !== deps.sessionId) return null;
  return meta;
}

async function snapshot(deps: TermApiDeps, id: string, meta: TermMeta, tail: number): Promise<Record<string, unknown>> {
  const raw = (await deps.terminals.history(id)) ?? "";
  const text = plainTerminalText(raw).replace(/\s+$/, "");
  const truncated = text.length > tail;
  return {
    ok: true,
    id,
    running: meta.running === true,
    exitCode: meta.exitCode ?? null,
    startedAt: meta.startedAt,
    endedAt: meta.endedAt ?? null,
    command: meta.command,
    cwd: meta.cwd,
    output: truncated ? text.slice(-tail) : text,
    truncated,
    logPath: meta.logPath ?? null,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 终端的 errCode → 给扩展的 reason。 */
const RUN_REASON: Record<string, string> = {
  term_ai_limit: "limit",
  term_admin_needs_grant: "needs-grant",
  term_admin_unsupported: "admin-unsupported",
  term_admin_failed: "admin-failed",
};

export async function handleTermApi(
  action: TermAction,
  body: Record<string, unknown>,
  deps: TermApiDeps,
): Promise<TermApiReply> {
  switch (action) {
    case "run": {
      const command = typeof body.command === "string" ? body.command : "";
      if (!command.trim()) return { status: 200, body: { ok: false, reason: "command", text: "command 不能为空。" } };
      const cwd = typeof body.cwd === "string" && body.cwd.trim() ? body.cwd : deps.sessionCwd;
      const admin = body.admin === true;
      let opened: Awaited<ReturnType<TerminalsLike["open"]>>;
      try {
        const spec = { command, cwd, owner: deps.sessionId };
        // 管理员（#816）：会话没有授权时回 needs-grant，扩展先问用户、同意了再带 grant 重发（这时才弹 UAC）。
        opened = admin
          ? await deps.terminals.openAdmin({ ...spec, grant: body.grant === true })
          : await deps.terminals.open(spec);
      } catch (err) {
        return { status: 200, body: { ok: false, reason: "spawn", text: String((err as Error)?.message ?? err) } };
      }
      if ("error" in opened)
        return {
          status: 200,
          body: { ok: false, reason: RUN_REASON[opened.errCode ?? ""] ?? "spawn", text: opened.error },
        };
      deps.announce({ ...opened });
      return { status: 200, body: { ok: true, id: opened.id, shell: opened.shell, cwd: opened.cwd } };
    }
    case "read": {
      const id = String(body.id ?? "");
      let meta = await mine(deps, id);
      if (!meta) return notFound();
      const waitMs = Math.min(Math.max(Number(body.waitMs) || 0, 0), MAX_WAIT_MS);
      const tail = Math.min(Math.max(Number(body.tail) || DEFAULT_TAIL, 200), MAX_TAIL);
      const until = Date.now() + waitMs;
      const step = deps.pollMs ?? 250;
      while (meta.running && Date.now() < until) {
        await sleep(Math.min(step, Math.max(until - Date.now(), 0)));
        const next = await mine(deps, id);
        if (!next) return notFound();
        meta = next;
      }
      return { status: 200, body: await snapshot(deps, id, meta, tail) };
    }
    case "send": {
      const id = String(body.id ?? "");
      const meta = await mine(deps, id);
      if (!meta) return notFound();
      if (!meta.running)
        return {
          status: 200,
          body: { ok: false, reason: "exited", text: `命令已经结束（exit ${meta.exitCode ?? "?"}），没法再输入。` },
        };
      const text = typeof body.text === "string" ? body.text : "";
      if (!deps.terminals.write(id, text)) {
        // 检查与写入之间命令刚好退了：别回 ok 把输入悄悄丢掉。
        const after = await mine(deps, id);
        return {
          status: 200,
          body: { ok: false, reason: "exited", text: `命令已经结束（exit ${after?.exitCode ?? "?"}），没法再输入。` },
        };
      }
      return { status: 200, body: { ok: true } };
    }
    case "kill": {
      const id = String(body.id ?? "");
      const meta = await mine(deps, id);
      if (!meta) return notFound();
      if (!meta.running)
        return { status: 200, body: { ok: true, alreadyExited: true, exitCode: meta.exitCode ?? null } };
      deps.terminals.kill(id);
      return { status: 200, body: { ok: true } };
    }
  }
}
