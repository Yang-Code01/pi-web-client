/**
 * e2e 用例的模型（D559 / D560）：一条用例 = 状态目录 `e2e/<组>/<用例>/` 下的 `CASE.md` + `case.json`。
 *
 * 为什么不寄生在技能里（D559）：pi 每个会话都把技能清单（name + description + 路径）写进系统
 * 提示词，几十上百条回归用例就是每次会话几千 token，还会诱导模型自作主张挑一条跑。这里是一份
 * 独立存储，agent 只能靠 MCP 工具或显式 `read` 绝对路径碰到它。
 *
 * 组就是那一行组名字符串（D560）：没有组表、没有颜色与顺序，同名即同组，Jira 票号只是一种写法。
 */
import path from "node:path";

/** `case.json` 的落盘形状（`body` 在 `CASE.md` 里，不进这个文件）。 */
export interface E2eCaseMeta {
  /** 组名 = 身份（D560）。`ABC-123` 这种写法就是 Jira 票。 */
  group: string;
  /** 用例名（= 目录名）。也是会话名（D563）。 */
  name: string;
  /** 一条命令；空串 = 手工用例（只能「交给 agent 做」）。 */
  command: string;
  /** 跑这条用例的工作目录；空串 = 用执行时所在会话的 cwd。 */
  cwd: string;
  /** 期望摘要：跑完「对不对」的一句话判据。 */
  expect: string;
  /** 可选票号：组名不像票号时也能关联（D560 只把票号当写法，不设实体）。 */
  jira: string;
  /** 可选子组 / 套件名：同一组内按业务流程或组合套件细分。 */
  suite?: string;
  /** 可选前置依赖：同组内需先执行的用例名列表（用于依赖排序与组合执行）。 */
  dependsOn?: string[];
  tags: string[];
  createdAt: number;
  updatedAt: number;
}

/** 一次回归的结果（本机账本，D563：每用例只留最近 5 次）。 */
export interface E2eRun {
  at: number;
  result: "pass" | "fail" | "blocked";
  sessionId: string;
  note: string;
  /** 自动执行用例包时的完整步骤/日志/产物快照，供履历点击回看。 */
  snapshot?: object;
}

export interface E2eCase extends E2eCaseMeta {
  /** `CASE.md` 原文（前置 / 步骤 / 期望）。 */
  body: string;
  runs: E2eRun[];
}

/** 账本上限（D563）。多出来的从最旧的一端丢。 */
export const RUN_KEEP = 5;

/** 名字里不能有的字符：它们是路径分隔符或 Windows 的保留字符，落成目录名会直接炸。 */
const BAD_NAME = /[\\/:*?"<>|]/;

/**
 * 组名 / 用例名的合法性。返回错误文案（中文，直接给页面看），合法时返回 null。
 * 用例名还会当会话名用（D563），所以长度一起管住。
 */
export function checkName(kind: "组" | "用例", value: string): string | null {
  const s = String(value ?? "").trim();
  if (!s) return `请填写${kind}名`;
  if (s.length > 80) return `${kind}名最多 80 个字`;
  if (BAD_NAME.test(s)) return `${kind}名不能包含 \\ / : * ? " < > |`;
  // `.` / `..` 都以下点开头，这一条就够（别再单列，那是永远不成立的死条件）。
  if (s.startsWith(".")) return `${kind}名不能以点开头`;
  // 首尾空白在上面已经 trim 掉了，这里只剩「以点结尾」要挡。
  if (s.endsWith(".")) return `${kind}名不能以点结尾`;
  // Windows 的保留设备名（大小写不敏感，带扩展名也算）。
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(s)) return `${kind}名不能用系统保留名`;
  return null;
}

/** 组名像不像 Jira 票号（`ABC-123`）：面板据此多给一个跳 Jira 的入口（D560）。 */
export function looksLikeTicket(group: string): boolean {
  return /^[A-Z][A-Z0-9_]{1,19}-\d+$/.test(String(group ?? "").trim());
}

/**
 * 帧 / MCP 参数里的 `unknown` 收口：字符串原样、数字转字符串、别的一律空串。
 * 两处（frames / mcp）原来各存一份逐字相同的实现，改一处漏一处就会出两套口径。
 */
export function asText(v: unknown, max = 2000): string {
  let out = "";
  if (typeof v === "string") out = v;
  else if (typeof v === "number") out = String(v);
  return out.length > max ? out.slice(0, max) : out;
}

function stamp(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * 把盘上（或页面传来）的 `case.json` 收成一份完整的元数据。
 * 身份（组 / 用例）由调用方按目录决定，不从文件里信 —— 目录名才是真的。
 */
export function normalizeMeta(raw: unknown, group: string, name: string): E2eCaseMeta {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const tags = Array.isArray(o.tags)
    ? o.tags
        .map((t) => asText(t, 60))
        .filter(Boolean)
        .slice(0, 20)
    : [];
  const suite = asText(o.suite, 80).trim();
  const dependsOn = Array.isArray(o.dependsOn)
    ? [...new Set(o.dependsOn.map((d) => asText(d, 120).trim()).filter((d) => d && d !== name))].slice(0, 20)
    : [];
  return {
    group,
    name,
    command: asText(o.command, 4000).trim(),
    cwd: asText(o.cwd, 1000).trim(),
    expect: asText(o.expect, 4000).trim(),
    jira: asText(o.jira, 40).trim(),
    ...(suite ? { suite } : {}),
    ...(dependsOn.length ? { dependsOn } : {}),
    tags,
    createdAt: stamp(o.createdAt),
    updatedAt: stamp(o.updatedAt),
  };
}

/** 新用例的 `CASE.md` 骨架：照着填就能跑，也是「该写什么」的说明书。 */
export function caseTemplate(meta: Pick<E2eCaseMeta, "name" | "command">): string {
  const cmd = meta.command || "（在这里写要跑的命令；留空 = 手工用例）";
  return [
    `# ${meta.name}`,
    "",
    "## 前置",
    "",
    "- 环境：",
    "- 账号 / 数据：",
    "",
    "## 步骤",
    "",
    "1. ",
    "",
    "## 期望",
    "",
    "- ",
    "",
    "## 命令",
    "",
    "```bash",
    cmd,
    "```",
    "",
    "## 失败时",
    "",
    "- 贴错误原文（不要摘要）",
    "- 截图存到 `shots/` 下并写文件名",
    "",
  ].join("\n");
}

/** 一条用例的所在目录（`<state>/e2e/<组>/<用例>`）。 */
export function caseDir(root: string, group: string, name: string): string {
  return path.join(root, group, name);
}
