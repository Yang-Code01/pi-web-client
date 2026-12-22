/**
 * GitHub 账号动态感知扩展（仿 `workflow-guard.ts`）：
 * 每轮 `before_agent_start` 向桥回环口取当前会话生效的 gh 账号，写入系统提示段 `pi-web-github`。
 * 切换账号后自动在段内注明「已从 A 切换为 B」，不插聊天气泡、不落环境变量明文令牌。
 */

export interface GithubContextInfo {
  ok: boolean;
  login: string | null;
  source: string;
  workspaceRoot: string;
  repo: string | null;
  ghVersion: string;
  realGh: boolean;
  gitAlign: boolean;
}

const SOURCE_TEXT = {
  session: "会话临时覆盖",
  workspace: "工作区默认（本机按仓库根共享）",
  project: "项目 .pi/settings.json（只读兜底）",
  global: "全局默认（~/.pi/agent/settings.json）",
  active: "系统 gh active",
  "pat-only": "本机保存的 PAT",
  none: "未配置",
} satisfies Record<string, string>;

export function formatGithubContextSection(ctx: GithubContextInfo, prevLogin: string): string {
  const lines = ["<pi-web-github>"];
  if (!ctx.login) {
    lines.push("- 当前生效账号：未配置可用 GitHub 账号（写操作需先在面板登录或添加 PAT）");
  } else {
    const how = SOURCE_TEXT[ctx.source as keyof typeof SOURCE_TEXT] ?? ctx.source;
    lines.push(`- 当前生效账号：${ctx.login}（来源：${how}）`);
    if (prevLogin && prevLogin !== ctx.login) {
      lines.push(`- 变更提示：已从 ${prevLogin} 切换为 ${ctx.login}，后续 gh 与 HTTPS git 操作默认使用 ${ctx.login}。`);
    }
  }
  if (ctx.workspaceRoot) lines.push(`- 作用域仓库根：${ctx.workspaceRoot}`);
  if (ctx.repo) lines.push(`- 远端仓库：${ctx.repo}`);
  lines.push(
    `- gh 通道：${ctx.realGh ? `gh ${ctx.ghVersion || "已安装"}（经 pi-web-client 壳代理）` : "未装 gh，走内置 REST 实现"}`,
  );
  lines.push(
    `- git HTTPS 凭证：${ctx.gitAlign ? "已通过临时 GIT_CONFIG_* helper 与当前 gh 账号对齐" : "沿用系统原有 git 凭证（仅 gh 壳与代码评审注入令牌）"}`,
  );
  lines.push("- 说明：执行 gh pr create / merge 等命令时默认使用上述账号，无需手动传 GH_TOKEN。");
  lines.push("</pi-web-github>");
  return lines.join("\n");
}

async function fetchContext(): Promise<GithubContextInfo | null> {
  const base = process.env.PI_WEB_LOOPBACK ?? "";
  const token = process.env.PI_WEB_LOOPBACK_TOKEN ?? "";
  if (!base || !token) return null;
  try {
    const res = await fetch(`${base}/api/github/shim/context`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-pi-loopback": token },
      body: "{}",
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as GithubContextInfo;
    return data?.ok ? data : null;
  } catch {
    return null;
  }
}

interface PiHookHost {
  on(
    event: "before_agent_start",
    handler: (event: { systemPromptOptions?: { sections?: Record<string, string> } }) => Promise<void>,
  ): void;
}

export default function githubContext(pi: PiHookHost): void {
  let lastLogin = "";

  pi.on("before_agent_start", async (event) => {
    const ctx = await fetchContext();
    if (!ctx) return;
    const options = event?.systemPromptOptions;
    if (!options) return;
    options.sections = options.sections ?? {};
    options.sections["pi-web-github"] = formatGithubContextSection(ctx, lastLogin);
    lastLogin = ctx.login ?? "";
  });
}
