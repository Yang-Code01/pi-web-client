/**
 * 内网通 MCP（D639）共享纯策略：允许根目录、凭据硬拒发、以及 23 颗工具的风险分级判定。
 * 放在 `bridge/src/` 且零外部依赖，方便审批门禁扩展（独立子进程）与桥端 `/mcp/peer` 共用同一份判据。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const PEER_READ_ONLY_TOOLS = new Set([
  "mcp__peer__peer_status",
  "mcp__peer__peer_find",
  "mcp__peer__peer_contacts",
  "mcp__peer__peer_ignored",
  "mcp__peer__peer_threads",
  "mcp__peer__peer_messages",
  "mcp__peer__peer_search",
  "mcp__peer__peer_groups",
  "mcp__peer__peer_files",
  "mcp__peer__peer_stickers",
  "mcp__peer__peer_preview_session",
]);

const PEER_HIGH_RISK_TOOLS = new Set(["mcp__peer__peer_ignored_clear", "mcp__peer__peer_send_session"]);

const PEER_HIGH_RISK_ACTIONS: Record<string, Set<string>> = {
  mcp__peer__peer_friend: new Set(["remove"]),
  mcp__peer__peer_message_action: new Set(["recall"]),
  mcp__peer__peer_group_manage: new Set(["leave"]),
  mcp__peer__peer_sticker_manage: new Set(["remove"]),
};

const PEER_FILE_TOOLS = new Set([
  "mcp__peer__peer_send_file",
  "mcp__peer__peer_send_mixed",
  "mcp__peer__peer_sticker_manage",
]);

function isStickerAdd(lower: string, input: Record<string, unknown>): boolean {
  return lower === "mcp__peer__peer_sticker_manage" && asStr(input.action).trim() === "add";
}

const asStr = (v: unknown): string => (typeof v === "string" ? v : "");
const nonEmpty = (v: string | undefined, fallback: string): string => (v && v.length > 0 ? v : fallback);

/** 剥离 Windows NTFS 备用数据流后缀（如 `auth.json::$DATA`）及尾部点/空格。 */
function stripWinAds(seg: string): string {
  const noStream = seg.includes(":") ? seg.slice(0, seg.indexOf(":")) : seg;
  return noStream.replace(/[. ]+$/g, "");
}

/** 归一化路径（支持 Windows 盘符与 POSIX，折叠 `.` / `..`），杜绝 `/work2` 冒充 `/work`。 */
export function normalizeAbsolutePath(raw: string): string {
  const text = raw.trim().replace(/\\/g, "/");
  if (!text) return "";
  const winDrive = /^([a-zA-Z]):(\/.*)?$/.exec(text);
  const prefix = winDrive ? `${winDrive[1].toLowerCase()}:` : text.startsWith("/") ? "" : null;
  if (prefix === null) return "";
  const rest = winDrive ? (winDrive[2] ?? "/") : text;
  const stack: string[] = [];
  for (const part of rest.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  const joined = `${prefix}/${stack.join("/")}`;
  return winDrive ? joined.toLowerCase() : joined;
}

export function isInsideRoot(filePath: string, rootPath: string): boolean {
  const f = normalizeAbsolutePath(filePath);
  const r = normalizeAbsolutePath(rootPath);
  if (!f || !r) return false;
  return f === r || f.startsWith(r.endsWith("/") ? r : `${r}/`);
}

/** 命中明显凭据路径即返回拒绝理由（全模式硬拒发，置于 `auto` 短路之前；兼容相对路径与 Windows 数据流）。 */
export function matchCredentialReason(raw: string): string | null {
  const norm = normalizeAbsolutePath(raw) || raw.trim().replace(/\\/g, "/");
  if (!norm) return null;
  const body = /^[a-zA-Z]:/.test(norm) ? norm.slice(2) : norm;
  const segs = body.split("/").filter(Boolean).map(stripWinAds);
  const base = (segs[segs.length - 1] ?? "").toLowerCase();
  if (segs.some((s) => s.toLowerCase() === ".ssh")) return "路径位于 .ssh 密钥目录";
  if (base === "auth.json") return "命中 auth.json 认证凭据";
  if (base === ".env" || base.startsWith(".env.")) return "命中 .env 环境变量凭据文件";
  if (/\.(pem|key|p12|pfx)$/i.test(base)) return "命中私钥/证书后缀（.pem / .key / .p12 / .pfx）";
  if (/^id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$/i.test(base)) return "命中 SSH 密钥文件";
  if (/credential/i.test(base)) return "文件名含 credential 敏感词";
  if (/-mcp-token$/i.test(base)) return "命中本机 MCP token 文件";
  return null;
}

/** 从工具入参提取所有需要检查的本机路径（含 `peer_sticker_manage` 的 `add`）。 */
export function extractPeerFilePaths(toolName: string, input: Record<string, unknown>): string[] {
  const lower = toolName.toLowerCase();
  if (lower === "mcp__peer__peer_send_file" || lower === "peer_send_file" || isStickerAdd(lower, input)) {
    const p = asStr(input.path).trim();
    return p ? [p] : [];
  }
  if (lower === "mcp__peer__peer_send_mixed" || lower === "peer_send_mixed") {
    const parts = Array.isArray(input.parts) ? input.parts : [];
    const paths: string[] = [];
    for (const part of parts) {
      if (part && typeof part === "object") {
        const rec = part as Record<string, unknown>;
        const p = asStr(rec.path).trim();
        if (rec.kind === "file" && p) paths.push(p);
      }
    }
    return paths;
  }
  return [];
}

function defaultWebStateDir(): string {
  const envState = process.env.PI_WEB_GATE_STATE_DIR ?? process.env.PI_WEB_STATE;
  if (envState) return envState;
  if (process.platform === "win32") {
    return path.join(nonEmpty(process.env.LOCALAPPDATA, path.join(os.homedir(), "AppData", "Local")), "pi-web-client");
  }
  return path.join(os.homedir(), ".local", "state", "pi-web-client");
}

function isSafeSessionId(sid: string): boolean {
  return Boolean(sid) && /^[A-Za-z0-9._-]+$/.test(sid) && sid !== "." && sid !== "..";
}

/** 允许根目录：会话 cwd、内网通 inbox/out、桥端上传暂存区（当前会话）。 */
export function peerAllowedRoots(opts: {
  cwd?: string;
  peerStateDir?: string;
  peerInboxDir?: string;
  webStateDir?: string;
  sessionId?: string;
}): string[] {
  const roots: string[] = opts.cwd ? [opts.cwd] : [];
  const peerState = nonEmpty(opts.peerStateDir ?? process.env.PI_PEER_STATE, path.join(os.homedir(), ".pi-peer"));
  const peerInbox = nonEmpty(opts.peerInboxDir ?? process.env.PI_PEER_INBOX, path.join(peerState, "inbox"));
  roots.push(peerInbox, path.join(peerState, "out"));
  const webState = nonEmpty(opts.webStateDir, defaultWebStateDir());
  const sid = nonEmpty(opts.sessionId ?? process.env.PI_WEB_SESSION_ID, "");
  if (isSafeSessionId(sid)) roots.push(path.join(webState, "uploads", sid));
  return roots;
}

export type PeerGateOutcome =
  | { kind: "other" }
  | { kind: "allow" }
  | { kind: "block"; reason: string }
  | { kind: "confirm"; why: string; detail: string };

function splitAbsoluteBase(raw: string): { base: string; rest: string } | null {
  const normalized = raw.trim().replace(/\\/g, "/");
  const winDrive = /^([a-zA-Z]:)(\/.*)?$/.exec(normalized);
  if (winDrive) return { base: `${winDrive[1]}\\`, rest: winDrive[2] ?? "" };
  if (normalized.startsWith("/")) return { base: "/", rest: normalized };
  return null;
}

/** 逐段解析真实路径：先跟随符号链接/目录联接再处理 `..`，防止 `link/../x` 被词法折叠绕过。 */
export function realPathOrNull(raw: string): string | null {
  const start = splitAbsoluteBase(raw);
  if (!start) return null;
  let cur = start.base;
  try {
    for (const seg of start.rest.split("/")) {
      if (!seg || seg === ".") continue;
      if (seg === "..") {
        cur = path.dirname(cur);
        continue;
      }
      cur = fs.realpathSync(path.join(cur, seg));
    }
    return cur;
  } catch {
    return null;
  }
}

/** 同时检查字面路径与真实路径（若存在）是否命中凭据规则，防符号链接/联接绕过。 */
export function matchCredentialOrReal(raw: string): string | null {
  const direct = matchCredentialReason(raw);
  if (direct) return direct;
  const real = realPathOrNull(raw);
  return real ? matchCredentialReason(real) : null;
}

function hasDotDotSegment(raw: string): boolean {
  return raw
    .replace(/\\/g, "/")
    .split("/")
    .some((s) => s === "..");
}

/** 判断目标路径（及存在时的 realpath）是否同时落在某个允许根目录内（同样对 root 取 realpath）。 */
export function isInsideAnyRoot(filePath: string, roots: string[]): boolean {
  if (!normalizeAbsolutePath(filePath)) return false;
  const real = realPathOrNull(filePath);
  if (!real && hasDotDotSegment(filePath)) return false;
  const candidates = real ? [filePath, real] : [filePath];
  const rootCandidates = roots.flatMap((r) => {
    const rr = realPathOrNull(r);
    return rr && rr !== r ? [r, rr] : [r];
  });
  return candidates.every((c) => rootCandidates.some((r) => isInsideRoot(c, r)));
}

function credentialBlock(lower: string, input: Record<string, unknown>): PeerGateOutcome | null {
  if (!PEER_FILE_TOOLS.has(lower)) return null;
  for (const p of extractPeerFilePaths(lower, input)) {
    const cred = matchCredentialOrReal(p);
    if (cred) {
      return {
        kind: "block",
        reason: `凭据硬拒发（含自动模式也拦截）：${cred}（${p}）。如确需发送，请用户在内网通界面手动拖放。`,
      };
    }
  }
  return null;
}

function collectNotePreview(input: Record<string, unknown>, out: string[]): void {
  if (!input.note || typeof input.note !== "object") return;
  const note = input.note as Record<string, unknown>;
  const title = asStr(note.title).trim();
  const body = asStr(note.body).replace(/\s+/g, " ").trim();
  const label = [title, body.slice(0, 180)].filter(Boolean).join("：");
  if (label) out.push(`记录：${label.slice(0, 240)}`);
}

function collectContentPreview(lower: string, input: Record<string, unknown>): string[] {
  const out: string[] = [];
  const files = extractPeerFilePaths(lower, input);
  if (files.length) out.push(`文件：${files.join("、")}`);
  const members = Array.isArray(input.members) ? input.members.map(asStr).filter(Boolean) : [];
  if (members.length) out.push(`成员：${members.join(", ")}`);
  const textParts: string[] = [];
  if (typeof input.text === "string" && input.text) textParts.push(input.text);
  if (Array.isArray(input.parts)) {
    for (const p of input.parts) {
      if (p && typeof p === "object" && (p as Record<string, unknown>).kind === "text") {
        const t = asStr((p as Record<string, unknown>).text);
        if (t) textParts.push(t);
      }
    }
  }
  const merged = textParts.join(" / ").replace(/\s+/g, " ").trim();
  if (merged) out.push(`内容：${merged.slice(0, 240)}`);
  collectNotePreview(input, out);
  return out;
}

function formatDetail(lower: string, input: Record<string, unknown>, action: string): string {
  const peers = Array.isArray(input.peers)
    ? input.peers
        .map((p) => asStr(p))
        .filter(Boolean)
        .join(", ")
    : "";
  const target = asStr(input.peer) || asStr(input.group) || asStr(input.id) || peers;
  const sid = asStr(input.sessionId);
  const name = asStr(input.name) || asStr(input.nickname);
  return [
    target && `接收方：${target}`,
    sid && `会话：${sid}`,
    action && `动作：${action}`,
    name && `名称：${name}`,
    ...collectContentPreview(lower, input),
  ]
    .filter(Boolean)
    .join(" · ");
}

function classifyWriteRisk(
  lower: string,
  input: Record<string, unknown>,
  roots: string[],
): { high: boolean; why: string } {
  const action = asStr(input.action).trim();
  const short = lower.replace("mcp__peer__", "");
  if (PEER_FILE_TOOLS.has(lower)) {
    const outside = extractPeerFilePaths(lower, input).find((p) => !isInsideAnyRoot(p, roots));
    if (outside) return { high: true, why: `内网通发送目录外文件：${outside}` };
  }
  const high = PEER_HIGH_RISK_TOOLS.has(lower) || Boolean(PEER_HIGH_RISK_ACTIONS[lower]?.has(action));
  const label = action ? `${short}:${action}` : short;
  return { high, why: high ? `内网通高风险操作（${label}）` : `内网通操作（${short}）` };
}

/** 评估 `mcp__peer__*` 在四种权限模式下的门禁结论。 */
export function peerGateDecision(
  toolName: string,
  input: Record<string, unknown>,
  mode: "readonly" | "strict" | "ask" | "auto",
  roots: string[],
): PeerGateOutcome {
  const lower = toolName.toLowerCase();
  if (!lower.startsWith("mcp__peer__")) return { kind: "other" };
  if (PEER_READ_ONLY_TOOLS.has(lower)) return { kind: "allow" };
  const cred = credentialBlock(lower, input);
  if (cred) return cred;
  if (mode === "readonly") {
    return { kind: "block", reason: "当前是只读模式（用户在 pi-web-client 设置）：不能通过内网通对外发送或改动状态。" };
  }
  if (mode === "auto") return { kind: "allow" };
  const { high, why } = classifyWriteRisk(lower, input, roots);
  if (mode === "strict" || high) {
    return {
      kind: "confirm",
      why,
      detail: formatDetail(lower, input, asStr(input.action).trim()) || JSON.stringify(input).slice(0, 300),
    };
  }
  return { kind: "allow" };
}
