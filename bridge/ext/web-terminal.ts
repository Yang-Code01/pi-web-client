/**
 * `term_run` / `term_read` / `term_send` / `term_kill`（#815 B）——让模型在**网页终端**里跑命令，
 * 不在用户桌面上开窗口。
 *
 * 命令跑在页面终端的一个「AI 标签」里：用户随时点开就看得到、也能在里面打字；它不抢焦点、不弹窗。
 * 真正起进程的是桥（有壳时是壳，热部署换脑不断），这里只带着会话凭据敲桥的回环口
 * （`/api/term/*`，鉴权同 open-preview：PI_WEB_LOOPBACK + PI_WEB_LOOPBACK_TOKEN）。
 *
 * `wait` 时在**这里**循环长轮询 `/api/term/read?waitMs`：单次 HTTP 断了、桥换脑了都接着等，
 * 超时也不杀进程，把 id 交给模型以后再读。
 *
 * stdout 属于 RPC 协议：日志只能走 console.error。
 */

const textResult = (text: string, details: Record<string, unknown> = {}) => ({
  content: [{ type: "text" as const, text }],
  details,
});

interface ReadReply {
  ok: boolean;
  reason?: string;
  text?: string;
  id?: string;
  running?: boolean;
  exitCode?: number | null;
  output?: string;
  truncated?: boolean;
  startedAt?: number;
  endedAt?: number | null;
  logPath?: string | null;
}

/** 一次长轮询最多等多久（桥那边上限 25 秒）。 */
const POLL_MS = 20_000;
/** 回给模型的输出尾巴。 */
const RESULT_TAIL = 8_000;

async function post(action: string, payload: Record<string, unknown>, timeoutMs = 10_000): Promise<any> {
  const base = process.env.PI_WEB_LOOPBACK;
  const token = process.env.PI_WEB_LOOPBACK_TOKEN;
  if (!base || !token) throw new Error("网页终端通道未配置（缺 PI_WEB_LOOPBACK / PI_WEB_LOOPBACK_TOKEN）");
  const res = await fetch(`${base}/api/term/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token, ...payload }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = (await res.json().catch(() => ({}))) as any;
  if (!res.ok)
    return { ok: false, reason: String(body?.reason ?? `http-${res.status}`), text: String(body?.text ?? "") };
  return body;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      resolve();
    });
  });

function lastLines(text: string, n: number): string {
  return text.split("\n").slice(-n).join("\n");
}

function describe(r: ReadReply, id: string): string {
  const head = r.running
    ? `命令还在跑（终端标签 ${id}）。之后用 term_read({id:"${id}"}) 看进度，term_send 输入，term_kill 停掉。`
    : `命令已结束，exit ${r.exitCode ?? "?"}（终端标签 ${id}）。`;
  const out = (r.output ?? "").trim();
  const trunc = r.truncated ? "（只给了末尾）" : "";
  // 完整输出落在文件里（命令结束后是去掉控制码的纯文本），要细看就 read 它。
  const log = r.logPath ? `\n完整输出：${r.logPath}` : "";
  return `${head}\n${out ? `输出${trunc}：\n${out}` : "没有输出。"}${log}`;
}

/** 长轮询直到退出、超时或被取消；中间断线重试几次（热部署换脑时会断一下）。 */
/**
 * 管理员授权（#816）：走 pi 的确认通道（网页上是审批卡，和 approval-gate 同一套）。
 * 没有界面（hasUI=false）就不提权——不替用户做这个决定。
 */
async function askGrant(
  ctx: any,
  command: string,
): Promise<{ ok: true } | { ok: false; reason: string; text: string }> {
  if (!ctx?.ui?.confirm || ctx.hasUI === false) {
    return {
      ok: false,
      reason: "no-ui",
      text: "这个会话没有可用的审批界面，没法问用户要管理员权限；把命令告诉用户，让他自己跑。",
    };
  }
  const ok = await ctx.ui.confirm(
    "允许 AI 以管理员身份跑命令？",
    `第一条：${command}\n同意后会弹一次 UAC。本会话内之后的管理员命令不再询问；空闲 30 分钟或会话关闭后作废。`,
    { timeout: 5 * 60 * 1000 },
  );
  if (!ok)
    return {
      ok: false,
      reason: "denied",
      text: "用户没有同意管理员权限，命令没有跑。别换法子提权，把命令告诉用户或换不需要管理员的做法。",
    };
  return { ok: true };
}

async function waitFor(
  id: string,
  timeoutSec: number,
  signal: AbortSignal | undefined,
  onUpdate: ((u: any) => void) | undefined,
): Promise<ReadReply> {
  const until = Date.now() + timeoutSec * 1000;
  let last: ReadReply = { ok: true, id, running: true, output: "" };
  let failures = 0;
  while (!signal?.aborted) {
    const left = until - Date.now();
    if (left <= 0) break;
    try {
      const r = (await post(
        "read",
        { id, waitMs: Math.min(POLL_MS, left), tail: RESULT_TAIL },
        Math.min(POLL_MS, left) + 10_000,
      )) as ReadReply;
      if (!r.ok) return r;
      failures = 0;
      last = r;
      onUpdate?.(textResult(lastLines((r.output ?? "").trim(), 12) || "（还没有输出）", { id, running: r.running }));
      if (!r.running) return r;
    } catch (err) {
      failures += 1;
      console.error(`[web-terminal] read ${id} failed (${failures}): ${String((err as Error)?.message ?? err)}`);
      if (failures >= 8)
        return { ok: false, reason: "channel", text: `连不上桥：${String((err as Error)?.message ?? err)}` };
      await sleep(Math.min(1000 * failures, 5000), signal);
    }
  }
  return last;
}

const WHEN =
  "在用户的**网页终端**里开一个「AI 标签」跑命令：用户随时能看、能输入，不弹桌面窗口、不抢焦点。用在：需要打开命令行窗口的、长时间运行或需要人看着 / 交互的（dev server、安装、watch）、需要管理员权限的（admin:true）。" +
  "不要用 Start-Process / start / cmd /c start / open -a Terminal 开桌面窗口，也不要让用户自己开（管理员）窗口再粘贴命令。普通的一次性短命令继续用 bash。" +
  "Windows 上命令由 PowerShell 执行（-Command），其它系统由 $SHELL -lc 执行。";

const termRun = {
  name: "term_run",
  label: "在网页终端里跑命令",
  description: `${WHEN} wait=true（默认）时等到命令结束或 timeoutSec（默认 600）；超时不杀进程，返回标签 id，之后用 term_read 看。wait=false 立刻返回 id。`,
  promptSnippet:
    "term_run(command, cwd?, admin?, wait?, timeoutSec?) → 在网页终端的 AI 标签里跑命令（代替开桌面命令行窗口）",
  parameters: {
    type: "object",
    properties: {
      command: { type: "string", description: "要跑的命令（Windows 上是 PowerShell 语法）" },
      cwd: { type: "string", description: "工作目录，默认会话目录" },
      admin: {
        type: "boolean",
        description:
          "以管理员身份运行（Windows）。会话第一次用时会先问用户、再弹一次 UAC；之后本会话内不再询问，空闲 30 分钟作废",
      },
      wait: { type: "boolean", description: "等命令结束再返回，默认 true" },
      timeoutSec: { type: "number", description: "wait 时最多等多少秒，默认 600" },
    },
    required: ["command"],
    additionalProperties: false,
  },
  async execute(_id: string, params: any, signal?: AbortSignal, onUpdate?: (u: any) => void, ctx?: any) {
    const command = String(params?.command ?? "");
    if (!command.trim()) return textResult("command 不能为空。", { ok: false, reason: "command" });
    const admin = params?.admin === true;
    let run: any;
    try {
      run = await post("run", { command, cwd: params?.cwd, admin }, admin ? 160_000 : 15_000);
      if (admin && !run.ok && run.reason === "needs-grant") {
        // #816：会话第一次用管理员——先在网页上问用户（审批卡），同意了才弹 UAC。授权在本会话内有效，空闲 30 分钟作废。
        const granted = await askGrant(ctx, command);
        if (!granted.ok) return textResult(granted.text, { ok: false, reason: granted.reason });
        run = await post("run", { command, cwd: params?.cwd, admin, grant: true }, 160_000);
      }
    } catch (err) {
      return textResult(`没跑起来：${String((err as Error)?.message ?? err)}`, { ok: false, reason: "channel" });
    }
    if (!run.ok) return textResult(`没跑起来：${run.text || run.reason}`, { ok: false, reason: run.reason });
    const id = String(run.id);
    if (params?.wait === false) {
      return textResult(`已在网页终端的 AI 标签里启动（id ${id}）。用 term_read({id:"${id}"}) 看输出。`, {
        ok: true,
        id,
        running: true,
      });
    }
    const timeoutSec = Math.min(Math.max(Number(params?.timeoutSec) || 600, 1), 24 * 3600);
    const r = await waitFor(id, timeoutSec, signal, onUpdate);
    // 标签是刚开出来的，查不到就只能是被关掉了：关标签会连命令一起停（#1183 进度条上的「停止」）。
    if (!r.ok && r.reason === "not-found")
      return textResult(`终端标签 ${id} 被关掉了（通常是用户点了停止或关闭），命令已经停止。要重跑先问用户。`, {
        ok: false,
        id,
        running: false,
        reason: r.reason,
      });
    if (!r.ok)
      return textResult(`读结果失败：${r.text || r.reason}。命令可能还在跑，标签 id ${id}。`, {
        ok: false,
        id,
        reason: r.reason,
      });
    return textResult(describe(r, id), { ok: true, id, running: r.running, exitCode: r.exitCode ?? null });
  },
};

const termRead = {
  name: "term_read",
  label: "看网页终端里的命令",
  description:
    "读 term_run 开的 AI 标签：是否还在跑、退出码、输出末尾。waitSec>0 时最多等这么久（命令结束就提前返回）。",
  promptSnippet: "term_read(id, tail?, waitSec?) → 看 AI 终端标签的输出 / 退出码",
  parameters: {
    type: "object",
    properties: {
      id: { type: "string" },
      tail: { type: "number", description: "输出末尾多少字符，默认 8000" },
      waitSec: { type: "number", description: "命令还在跑时最多等几秒，默认 0" },
    },
    required: ["id"],
    additionalProperties: false,
  },
  async execute(_id: string, params: any, signal?: AbortSignal, onUpdate?: (u: any) => void) {
    const id = String(params?.id ?? "");
    const waitSec = Math.max(Number(params?.waitSec) || 0, 0);
    let r: ReadReply;
    try {
      r =
        waitSec > 0
          ? await waitFor(id, waitSec, signal, onUpdate)
          : await post("read", { id, tail: Number(params?.tail) || RESULT_TAIL });
    } catch (err) {
      return textResult(`读不到：${String((err as Error)?.message ?? err)}`, { ok: false, reason: "channel" });
    }
    if (!r.ok) return textResult(`读不到：${r.text || r.reason}`, { ok: false, reason: r.reason });
    return textResult(describe(r, id), { ok: true, id, running: r.running, exitCode: r.exitCode ?? null });
  },
};

const termSend = {
  name: "term_send",
  label: "往网页终端里输入",
  description: "往还在跑的 AI 标签里输入文字（相当于在终端里打字）。要回车就在末尾带 \\r。",
  promptSnippet: "term_send(id, text) → 往 AI 终端标签里输入",
  parameters: {
    type: "object",
    properties: { id: { type: "string" }, text: { type: "string" } },
    required: ["id", "text"],
    additionalProperties: false,
  },
  async execute(_id: string, params: any) {
    try {
      const r = await post("send", { id: String(params?.id ?? ""), text: String(params?.text ?? "") });
      return r.ok
        ? textResult("已输入。", { ok: true })
        : textResult(`没输入：${r.text || r.reason}`, { ok: false, reason: r.reason });
    } catch (err) {
      return textResult(`没输入：${String((err as Error)?.message ?? err)}`, { ok: false, reason: "channel" });
    }
  },
};

const termKill = {
  name: "term_kill",
  label: "停掉网页终端里的命令",
  description: "停掉 AI 标签里还在跑的命令。标签留着（输出与退出码还能 term_read），用户在页面上关掉才没有。",
  promptSnippet: "term_kill(id) → 停掉 AI 终端标签里的命令",
  parameters: {
    type: "object",
    properties: { id: { type: "string" } },
    required: ["id"],
    additionalProperties: false,
  },
  async execute(_id: string, params: any) {
    try {
      const r = await post("kill", { id: String(params?.id ?? "") });
      if (!r.ok) return textResult(`没停：${r.text || r.reason}`, { ok: false, reason: r.reason });
      return textResult(r.alreadyExited ? `命令早就结束了（exit ${r.exitCode ?? "?"}）。` : "已停掉。", { ok: true });
    } catch (err) {
      return textResult(`没停：${String((err as Error)?.message ?? err)}`, { ok: false, reason: "channel" });
    }
  },
};

export default function webTerminal(pi: any): void {
  for (const tool of [termRun, termRead, termSend, termKill]) pi.registerTool(tool);
  pi.on("session_start", async () => {
    console.error("[web-terminal] active");
  });
}
