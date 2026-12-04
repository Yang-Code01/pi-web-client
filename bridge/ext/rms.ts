/**
 * `launch_rms` / `close_rms` —— 让模型替你开（或关）桌面上的 RMS。
 *
 * RMS（ResourceManagerSystem / Resource Manager Explorer）是公司 PMS 里那颗「RMS起動」按钮拉起来的
 * 桌面程序：PMS 用登录拿到的 token 拼一条 `RMS://Bearer <token>/` 交给它。桥知道账号密码、也知道
 * 怎么拉起它（`bridge/src/rms.ts`），所以这两个工具只做转发。
 *
 * 和 `open_preview` 一样站在 cookie 闸前面：跑在 pi 子进程里没有 cookie，只带会话级令牌。
 * stdout 属于 RPC 协议：日志只能走 console.error。
 */

const textResult = (text: string, details: Record<string, unknown> = {}) => ({
  content: [{ type: "text" as const, text }],
  details,
});

interface RmsReply {
  ok?: boolean;
  already?: boolean;
  pids?: number[];
  closed?: number[];
  reason?: string;
  text?: string;
}

/** 已知 reason 只给一句**指令**；解释一律用桥回来的 `text`（同一句话不能有三个作者）。 */
const INSTRUCTIONS: Record<string, string> = {
  no_password: "让用户在「设置 → 工具 → 本机管理 → RMS」里填一次密码并保存。",
  no_account: "让用户先在本机管理的 RMS 页填 PMS 账号。",
  no_exe: "让用户在本机管理的 RMS 页改「程序路径」。",
  login_failed: "让用户确认 PMS 密码；改了密码要重新保存一次。",
  network: "让用户确认这台机器能连上 PMS（内网/VPN）。",
  no_start: "窗口弹出来又退了：让用户看桌面上的报错。",
  platform: "这个系统上起不了 RMS。",
};

async function call(action: "launch" | "close"): Promise<RmsReply> {
  const base = process.env.PI_WEB_LOOPBACK;
  const token = process.env.PI_WEB_LOOPBACK_TOKEN;
  if (!base || !token) throw new Error("RMS 通道未配置（缺 PI_WEB_LOOPBACK / PI_WEB_LOOPBACK_TOKEN）");
  const res = await fetch(`${base}/api/rms/tool/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
    // 桥要登录 PMS（最多 20 秒）+ 等它起来（2.5 秒），比它短就会把成功报成超时。
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await res.json().catch(() => ({}))) as RmsReply;
  if (!res.ok) {
    return { ok: false, reason: String(body.reason ?? `http-${res.status}`), text: String(body.text ?? "") };
  }
  return body;
}

function describe(reply: RmsReply): string {
  if (reply.ok && reply.already) return `RMS 本来就在跑（PID ${(reply.pids ?? []).join(", ")}），已经把它切到前台。`;
  if (reply.ok) return `RMS 起来了（PID ${(reply.pids ?? []).join(", ")}），桌面上的窗口就是它。`;
  const detail = String(reply.text ?? "").trim();
  const instruction = INSTRUCTIONS[String(reply.reason ?? "")] ?? "";
  return [detail, instruction].filter(Boolean).join("。") || "原因不明。";
}

const launchTool = {
  name: "launch_rms",
  label: "启动 RMS",
  description:
    "在这台机器的桌面上启动公司 PMS 的 RMS（ResourceManager System / Resource Manager Explorer）。桥会用存好的账号登录 PMS 拿 token 再拉起程序；它已经在跑时只会把窗口切到前台，不会重开。用户说「开一下 RMS」「帮我打开资源管理器」时用它。失败时 `ok:false` 的 `reason` 有：`no_password`/`no_account`（还没在本机管理里配）、`login_failed`（密码被拒）、`network`（连不上 PMS）、`no_start`（起来了又退）、`platform`（不在 Windows）。",
  promptSnippet: "launch_rms() → 在桌面上启动公司的 RMS（已在跑就切前台）",
  parameters: { type: "object", properties: {}, additionalProperties: false },
  async execute() {
    try {
      const reply = await call("launch");
      return textResult(describe(reply), reply as Record<string, unknown>);
    } catch (err: unknown) {
      const timedOut =
        (err as { name?: string })?.name === "TimeoutError" || (err as { name?: string })?.name === "AbortError";
      const why = timedOut ? "桥 30 秒没有回应（PMS 特别慢或者桥卡住了）。" : String((err as Error)?.message ?? err);
      return textResult(`没启动：${why}`, { ok: false, reason: "channel" });
    }
  },
};

const closeTool = {
  name: "close_rms",
  label: "关闭 RMS",
  description:
    "关掉桌面上的 RMS。**动手之前先问用户**：它里面可能正开着 SVN 的检出/提交，硬关会丢。返回关掉的进程号；本来没在跑时 `closed` 是空数组，不算失败。",
  promptSnippet: "close_rms() → 关掉桌面上的 RMS（先问用户）",
  parameters: { type: "object", properties: {}, additionalProperties: false },
  async execute() {
    try {
      const reply = await call("close");
      const closed = reply.closed ?? [];
      return textResult(
        reply.ok === false
          ? describe(reply)
          : closed.length
            ? `已关掉 RMS（PID ${closed.join(", ")}）。`
            : "RMS 本来就没在跑。",
        reply as Record<string, unknown>,
      );
    } catch (err: unknown) {
      const why = String((err as Error)?.message ?? err);
      return textResult(`没关成：${why}`, { ok: false, reason: "channel" });
    }
  },
};

/** 只用到 pi 扩展 API 的两个方法（其余地方照旧用具体类型，不引 whole-API 的类型包装）。 */
interface PiExtApi {
  registerTool: (tool: unknown) => void;
  on: (event: string, handler: () => void) => void;
}

export default function rmsTools(pi: PiExtApi): void {
  pi.registerTool(launchTool);
  pi.registerTool(closeTool);
  pi.on("session_start", () => {
    console.error("[rms] active");
  });
}
