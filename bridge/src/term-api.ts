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

/**
 * 终端输出 → 给模型看的纯文本：去掉 CSI / OSC 控制序列，`\r\n` 归一，
 * 行内的 `\r`（进度条重画）只留最后一段。
 */
// 控制字符用字符串里的 \u 转义拼正则（字面正则里写控制字符会被 lint 拦）。
const OSC = new RegExp("\u001b\\][^\u0007\u001b]*(?:\u0007|\u001b\\\\)", "g");
const CSI = new RegExp("\u001b\\[[0-9;?]*[ -/]*[@-~]", "g");
const CHARSET = new RegExp("\u001b[()][0-9A-Za-z]", "g");
const SHORT_ESC = new RegExp("\u001b[=>78MDEc]", "g");
const CONTROL = new RegExp("[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]", "g");

export function plainTerminalText(raw: string): string {
  const noEsc = raw.replace(OSC, "").replace(CSI, "").replace(CHARSET, "").replace(SHORT_ESC, "");
  return noEsc
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => {
      const parts = line.split("\r");
      // 末尾的空段是「回车后还没写东西」，取最后一段有内容的。
      for (let i = parts.length - 1; i >= 0; i--) if (parts[i]) return parts[i];
      return "";
    })
    .join("\n")
    .replace(CONTROL, "");
}

function notFound(): TermApiReply {
  return { status: 200, body: { ok: false, reason: "not-found", text: "没有这个终端（id 不对，或者已经被用户关掉了）。" } };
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

export async function handleTermApi(action: TermAction, body: Record<string, unknown>, deps: TermApiDeps): Promise<TermApiReply> {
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
        opened = admin ? await deps.terminals.openAdmin({ ...spec, grant: body.grant === true }) : await deps.terminals.open(spec);
      } catch (err) {
        return { status: 200, body: { ok: false, reason: "spawn", text: String((err as Error)?.message ?? err) } };
      }
      if ("error" in opened) return { status: 200, body: { ok: false, reason: RUN_REASON[opened.errCode ?? ""] ?? "spawn", text: opened.error } };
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
      if (!meta.running) return { status: 200, body: { ok: false, reason: "exited", text: `命令已经结束（exit ${meta.exitCode ?? "?"}），没法再输入。` } };
      const text = typeof body.text === "string" ? body.text : "";
      deps.terminals.write(id, text);
      return { status: 200, body: { ok: true } };
    }
    case "kill": {
      const id = String(body.id ?? "");
      const meta = await mine(deps, id);
      if (!meta) return notFound();
      if (!meta.running) return { status: 200, body: { ok: true, alreadyExited: true, exitCode: meta.exitCode ?? null } };
      deps.terminals.kill(id);
      return { status: 200, body: { ok: true } };
    }
  }
}
