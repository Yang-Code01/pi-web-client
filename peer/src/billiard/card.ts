// 台球邀请卡：**一条普通的文字消息**，靠固定文案携带桌号与加入码。
//
// 为什么不用结构化字段（斗地主那样加 `game` 附加字段）：本功能是从 main 独立做的，
// 不改消息协议就意味着 —— 旧版 peer 收到也只是一句人话（"🎱 台球邀请…"），
// 不会出现"未知字段被丢/被拒"的兼容问题，也不需要动 messages.ts 的收发与历史落盘。
// 代价是页面渲染邀请卡时要正则解析一次正文，解析失败就按普通文本显示。

export const INVITE_PREFIX = "🎱 台球邀请";
const TABLE_RE = /桌号\s*(\d{4})/;
const TOKEN_RE = /加入码\s*([0-9a-f]{16})/;

export interface BilliardInvite {
  tableId: string;
  token: string;
  /** 发这张卡的人（页面从消息的 from 取，转发无效） */
  host: string;
  hostName: string;
}

/** 正文模板：桌号在前（人能读）、加入码在后（要复制得动） */
export function buildInvite(tableId: string, token: string, hostName: string): string {
  return `${INVITE_PREFIX} · ${hostName || "有人"} 邀你来打一局台球\n桌号 ${tableId} · 加入码 ${token}`;
}

/** 从任意一段正文里抠出邀请（不是邀请就返回 null，页面照常显示文本） */
export function parseInvite(text: string): { tableId: string; token: string } | null {
  if (!text.includes(INVITE_PREFIX)) return null;
  const table = TABLE_RE.exec(text);
  const token = TOKEN_RE.exec(text);
  if (!table || !token) return null;
  return { tableId: table[1], token: token[1] };
}
