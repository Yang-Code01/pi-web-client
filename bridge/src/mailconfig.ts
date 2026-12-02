/**
 * 邮箱面板的配置、策略与审计（这一层不碰网络，纯读写 + 判定）。
 *
 * 三件事分开：
 *   1. `MailConfig` 落 `<状态目录>/mail/config.json`，照 Jira 的惯例存明文凭据 —— 页面只拿掩码，
 *      日志不带凭据（`bridge/src/jira.ts` 同一口径）。想换成 DPAPI 加密是后续的事，别在路由里散着判。
 *      OAuth 账号的 refresh/access token 与授权码同档：也只在本机，页面只拿 `hasToken`。
 *   2. `policyDenial()` 是**给 AI 的唯一判据**（agent 工具走它）。页面口是人自己动手，不过它 ——
 *      两边各拦各的：AI 看策略与白名单，人只看「账号停用 / 隧道访客」（D264）。
 *   3. 审计只追加、不进模型上下文 —— 它存在的理由是「谁在什么时候用哪个账号发了什么」能事后查，
 *      顺便当日发信上限的计数来源。
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ensureDir, readJsonChecked, statePath } from "./paths.ts";
import { bareAddress, isEmailAddress } from "./mailaddr.ts";

export type MailPreset =
  | "163"
  | "126"
  | "yeah"
  | "qiye163"
  | "qq"
  | "exmail"
  | "aliyun"
  | "aliyunqy"
  | "sina"
  | "189"
  | "gmail"
  | "outlook"
  | "m365"
  | "icloud"
  | "yahoo"
  | "zoho"
  | "yandex"
  | "custom";

export interface MailEndpoint {
  host: string;
  port: number;
  secure: boolean;
}

/** 认证方式：授权码（IMAP LOGIN / SMTP AUTH PLAIN）或 Microsoft OAuth2（XOAUTH2 / OAuth2）。 */
export type MailAuth = "password" | "oauth";

/**
 * Microsoft OAuth2 的配置与令牌。
 *
 * 为什么非要有这条路：微软 2024-09-16 起关掉了 Outlook 个人账号（outlook.com / hotmail）的
 * IMAP/POP/SMTP 基础认证，应用密码也不例外；公司 Microsoft 365 更早在 2022 年就关了。
 * 授权码填得再对，服务器也只会回 `AUTHENTICATIONFAILED` —— 所以这两个预设只能走 OAuth。
 *
 * `refreshToken` / `accessToken` 跟授权码一个档次（只在本机、页面拿不到，`publicAccount()`
 * 只给 `hasToken`）；设备码登录与刷新在 `bridge/src/mailoauth.ts`，这一层不碰网络。
 */
/** 租户留空时用这个：多租户应用与个人账号都能登（单租户应用要自己填租户 ID / 域名）。 */
export const DEFAULT_TENANT = "common";

export interface MailOAuth {
  /** Entra 应用的 Application (client) ID。公共客户端，不需要 client secret。 */
  clientId: string;
  /** `organizations`（公司/学校）、`common`（也可以是个人的），或具体租户 id / 域名。 */
  tenant: string;
  refreshToken: string;
  accessToken: string;
  /** access token 到期时间（毫秒时间戳）；0 = 没有或未知（当成过期）。 */
  expiresAt: number;
  /** 授权时登进来的账号（UPN）；只给页面看「登录成了谁」，不参与任何判定。 */
  upn: string;
}

export interface MailAccount {
  id: string;
  label: string;
  address: string;
  preset: MailPreset;
  imap: MailEndpoint;
  smtp: MailEndpoint;
  /** 登录名：网易就是整个地址，但企业邮有别名的情况，所以单独存一份。 */
  user: string;
  /** 客户端授权码（不是登录密码）。页面只看得到掩码。OAuth 账号留空。 */
  secret: string;
  /** 认证方式；老配置里没有这个字段时按 `password` 读。 */
  auth: MailAuth;
  /** 只有 `auth === "oauth"` 时有值。 */
  oauth: MailOAuth | null;
  enabled: boolean;
  verifiedAt: number | null;
  /** 上次验证失败的原因，只留一行；页面用它解释「为什么没连上」。 */
  lastError: string | null;
}

/** 每个开关拦的是什么，写在 `docs/` 与设置页里；这里只存值。 */
export interface MailPolicy {
  read: boolean;
  send: boolean;
  draft: boolean;
  attachments: boolean;
  mutate: boolean;
  confirmSend: boolean;
  /** 收件人白名单（完整地址或 `@域名`）；空数组 = 不限。 */
  recipients: string[];
  /** 每账号每日成功发信上限；0 = 不限。 */
  dailySendLimit: number;
  /** agent 能用的账号；空数组 = 全部启用账号。 */
  accountIds: string[];
}

export interface MailConfig {
  version: 1;
  accounts: MailAccount[];
  policy: MailPolicy;
  defaultAccount: string | null;
}

export const DEFAULT_POLICY: MailPolicy = {
  read: true,
  send: true,
  draft: true,
  attachments: false,
  mutate: false,
  confirmSend: true,
  recipients: [],
  dailySendLimit: 50,
  accountIds: [],
};

/**
 * 常见邮箱的服务器。网易排在最前（这一栏最常填的就是它），后面按国内、国外分。
 * `custom` 不给默认值 —— 填错了要人说，不要猜。
 *
 * `domain` 是个人邮箱的默认域名，新账号选完类型后表单把 `@域名` 直接带出来；企业邮
 * （qiye163 / exmail / aliyunqy）的域名随公司走，不能猜，所以不写。
 *
 * 只列 993/465 这两组「隐式 TLS」的端口，唯一例外是 Outlook / Microsoft 365 与 iCloud：它们把 587
 * 留给 STARTTLS，`secure: false` 时 nodemailer 会自己升级。
 *
 * `auth` 是这类邮箱允许的认证方式，第一个是表单默认值；不写就是只能填授权码。
 * Outlook 个人账号与 Microsoft 365 只能走 OAuth（基础认证被微软关了，见 `MailOAuth`）。
 */
export const PRESETS: Record<
  Exclude<MailPreset, "custom">,
  { label: string; domain?: string; imap: MailEndpoint; smtp: MailEndpoint; auth?: MailAuth[] }
> = {
  "163": {
    label: "163 邮箱",
    domain: "163.com",
    imap: { host: "imap.163.com", port: 993, secure: true },
    smtp: { host: "smtp.163.com", port: 465, secure: true },
  },
  "126": {
    label: "126 邮箱",
    domain: "126.com",
    imap: { host: "imap.126.com", port: 993, secure: true },
    smtp: { host: "smtp.126.com", port: 465, secure: true },
  },
  yeah: {
    label: "yeah.net",
    domain: "yeah.net",
    imap: { host: "imap.yeah.net", port: 993, secure: true },
    smtp: { host: "smtp.yeah.net", port: 465, secure: true },
  },
  qiye163: {
    label: "网易企业邮",
    imap: { host: "imap.qiye.163.com", port: 993, secure: true },
    smtp: { host: "smtp.qiye.163.com", port: 465, secure: true },
  },
  qq: {
    label: "QQ 邮箱",
    domain: "qq.com",
    imap: { host: "imap.qq.com", port: 993, secure: true },
    smtp: { host: "smtp.qq.com", port: 465, secure: true },
  },
  exmail: {
    label: "腾讯企业邮",
    imap: { host: "imap.exmail.qq.com", port: 993, secure: true },
    smtp: { host: "smtp.exmail.qq.com", port: 465, secure: true },
  },
  aliyun: {
    label: "阿里云邮箱",
    domain: "aliyun.com",
    imap: { host: "imap.aliyun.com", port: 993, secure: true },
    smtp: { host: "smtp.aliyun.com", port: 465, secure: true },
  },
  aliyunqy: {
    label: "阿里企业邮",
    imap: { host: "imap.qiye.aliyun.com", port: 993, secure: true },
    smtp: { host: "smtp.qiye.aliyun.com", port: 465, secure: true },
  },
  sina: {
    label: "新浪邮箱",
    domain: "sina.com",
    imap: { host: "imap.sina.com", port: 993, secure: true },
    smtp: { host: "smtp.sina.com", port: 465, secure: true },
  },
  "189": {
    label: "天翼邮箱",
    domain: "189.cn",
    imap: { host: "imap.189.cn", port: 993, secure: true },
    smtp: { host: "smtp.189.cn", port: 465, secure: true },
  },
  gmail: {
    label: "Gmail",
    domain: "gmail.com",
    imap: { host: "imap.gmail.com", port: 993, secure: true },
    smtp: { host: "smtp.gmail.com", port: 465, secure: true },
  },
  outlook: {
    label: "Outlook / Hotmail",
    domain: "outlook.com",
    // 个人账号的基础认证 2024-09-16 起被微软关了，应用密码也不行。
    auth: ["oauth"],
    imap: { host: "outlook.office365.com", port: 993, secure: true },
    smtp: { host: "smtp.office365.com", port: 587, secure: false },
  },
  m365: {
    label: "Microsoft 365（公司/学校）",
    // 地址跟着公司域名走，不猜；认证同样只剩 OAuth。
    auth: ["oauth"],
    imap: { host: "outlook.office365.com", port: 993, secure: true },
    smtp: { host: "smtp.office365.com", port: 587, secure: false },
  },
  icloud: {
    label: "iCloud 邮箱",
    domain: "icloud.com",
    imap: { host: "imap.mail.me.com", port: 993, secure: true },
    smtp: { host: "smtp.mail.me.com", port: 587, secure: false },
  },
  yahoo: {
    label: "Yahoo 邮箱",
    domain: "yahoo.com",
    imap: { host: "imap.mail.yahoo.com", port: 993, secure: true },
    smtp: { host: "smtp.mail.yahoo.com", port: 465, secure: true },
  },
  zoho: {
    label: "Zoho 邮箱",
    domain: "zoho.com",
    imap: { host: "imap.zoho.com", port: 993, secure: true },
    smtp: { host: "smtp.zoho.com", port: 465, secure: true },
  },
  yandex: {
    label: "Yandex 邮箱",
    domain: "yandex.com",
    imap: { host: "imap.yandex.com", port: 993, secure: true },
    smtp: { host: "smtp.yandex.com", port: 465, secure: true },
  },
};

/**
 * 下拉框里的顺序。不用 `Object.keys(PRESETS)`：`"126"` / `"163"` / `"189"` 是数字样字符串，
 * 会被当成整数键排到最前面，于是 163 落到第二位、天翼跑到 yean 前面。顺序要自己写。
 */
export const PRESET_IDS: MailPreset[] = [
  "163",
  "126",
  "yeah",
  "qiye163",
  "qq",
  "exmail",
  "aliyun",
  "aliyunqy",
  "sina",
  "189",
  "gmail",
  "outlook",
  "m365",
  "icloud",
  "yahoo",
  "zoho",
  "yandex",
  "custom",
];

function configFile(): string {
  return statePath("mail", "config.json");
}

function auditFile(): string {
  return statePath("mail", "audit.jsonl");
}

/** 授权码掩码：16 位留头尾各 2 位。空串原样返回（未填就是未填）。 */
export function maskSecret(secret: string): string {
  const s = String(secret ?? "").trim();
  if (!s) return "";
  if (s.length <= 4) return "*".repeat(s.length);
  return `${s.slice(0, 2)}${"*".repeat(s.length - 4)}${s.slice(-2)}`;
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === "boolean" ? v : fallback;
}

function strList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => str(x)).filter(Boolean);
}

function endpointOf(raw: any, fallback: MailEndpoint): MailEndpoint {
  const port = Number(raw?.port);
  return {
    host: str(raw?.host) || fallback.host,
    port: Number.isFinite(port) && port > 0 && port < 65536 ? port : fallback.port,
    secure: bool(raw?.secure, fallback.secure),
  };
}

function presetOf(raw: unknown): MailPreset {
  const p = str(raw) as MailPreset;
  return PRESET_IDS.includes(p) ? p : "custom";
}

/** 读回来的 OAuth 块：缺字段就当空，`clientId` 为空视为「没配」。 */
function oauthOf(raw: any): MailOAuth | null {
  if (!raw || typeof raw !== "object") return null;
  const clientId = str(raw.clientId);
  if (!clientId) return null;
  const expiresAt = Number(raw.expiresAt);
  return {
    clientId,
    tenant: str(raw.tenant) || DEFAULT_TENANT,
    refreshToken: str(raw.refreshToken),
    accessToken: str(raw.accessToken),
    expiresAt: Number.isFinite(expiresAt) && expiresAt > 0 ? expiresAt : 0,
    upn: str(raw.upn),
  };
}

/** 坏文件（半截 / 非 JSON / 字段丢失）当「没有这个账号」丢掉，别把面板卡在错误态。 */
export function readMailConfig(): MailConfig {
  return readMailConfigChecked().config;
}

/**
 * 读配置，并且**把「文件读不出来」这件事交出去**。
 *
 * 以前读坏了就当空配置，下一次任何写入（改个权限开关、`/api/mail/repair`）都把 `accounts: []`
 * 落盘，账号与授权码永久消失（实测：截断一份 config.json，再点一下开关，文件里的授权码没了）。
 * 现在写操作先看这里：文件坏了就拒写，让用户自己去修/删，别拿默认值盖掉他的东西（D264）。
 */
export function readMailConfigChecked(): { config: MailConfig; error: string | null } {
  const { ok, value, error } = readJsonChecked<Partial<MailConfig> | null>(configFile(), null);
  const raw = ok && value && typeof value === "object" ? value : {};
  const accounts: MailAccount[] = [];
  for (const item of Array.isArray(raw.accounts) ? raw.accounts : []) {
    const a = item as Partial<MailAccount>;
    const address = str(a.address);
    const secret = str(a.secret);
    if (!address) continue;
    const preset = presetOf(a.preset);
    const fallback = preset === "custom" ? { host: "", port: 993, secure: true } : PRESETS[preset].imap;
    const smtpFallback = preset === "custom" ? { host: "", port: 465, secure: true } : PRESETS[preset].smtp;
    const oauth = oauthOf(a.oauth);
    accounts.push({
      id: str(a.id) || `m${randomUUID().slice(0, 8)}`,
      label: str(a.label) || address,
      address,
      preset,
      imap: endpointOf(a.imap, fallback),
      smtp: endpointOf(a.smtp, smtpFallback),
      user: str(a.user) || address,
      secret,
      // 老配置没这个字段：有 OAuth 令牌就按 oauth 读，否则就是授权码。
      auth: a.auth === "oauth" || (a.auth !== "password" && !!oauth?.refreshToken) ? "oauth" : "password",
      oauth,
      enabled: bool(a.enabled, true),
      verifiedAt: typeof a.verifiedAt === "number" ? a.verifiedAt : null,
      lastError: a.lastError ? str(a.lastError) : null,
    });
  }
  const p = (raw.policy && typeof raw.policy === "object" ? raw.policy : {}) as Partial<MailPolicy>;
  const policy: MailPolicy = {
    read: bool(p.read, DEFAULT_POLICY.read),
    send: bool(p.send, DEFAULT_POLICY.send),
    draft: bool(p.draft, DEFAULT_POLICY.draft),
    attachments: bool(p.attachments, DEFAULT_POLICY.attachments),
    mutate: bool(p.mutate, DEFAULT_POLICY.mutate),
    confirmSend: bool(p.confirmSend, DEFAULT_POLICY.confirmSend),
    recipients: strList(p.recipients),
    dailySendLimit:
      typeof p.dailySendLimit === "number" && p.dailySendLimit >= 0
        ? Math.floor(p.dailySendLimit)
        : DEFAULT_POLICY.dailySendLimit,
    accountIds: strList(p.accountIds),
  };
  const wanted = str(raw.defaultAccount);
  return {
    config: {
      version: 1,
      accounts,
      policy,
      defaultAccount: wanted && accounts.some((a) => a.id === wanted) ? wanted : (accounts[0]?.id ?? null),
    },
    // 解析失败与「文件不存在」不是一回事：前者要人管，后者就是还没配。
    error: ok ? null : String(error ?? "config.json 读不出来"),
  };
}

export function writeMailConfig(config: MailConfig): void {
  const file = configFile();
  ensureDir(path.dirname(file));
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
  // Windows 上没有 POSIX 权限位；别的平台把组/其他用户收掉。尽力而为，不因为失败拒绝保存。
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* 尽力而为 */
  }
}

export function findAccount(config: MailConfig, id?: string | null): MailAccount | null {
  if (id) return config.accounts.find((a) => a.id === id) ?? null;
  const def = config.defaultAccount;
  return (
    config.accounts.find((a) => a.id === def) ?? config.accounts.find((a) => a.enabled) ?? config.accounts[0] ?? null
  );
}

/** 发给页面的形状：永远不含 `secret`，也不含 OAuth 令牌。 */
export function publicAccount(a: MailAccount) {
  const auth: MailAuth = a.auth === "oauth" ? "oauth" : "password";
  return {
    id: a.id,
    label: a.label,
    address: a.address,
    preset: a.preset,
    imap: a.imap,
    smtp: a.smtp,
    user: a.user,
    auth,
    secretMask: maskSecret(a.secret),
    hasSecret: a.secret.length > 0,
    /** 有没有 refresh token —— 页面上写「已登录 / 未登录」，不给令牌本身。 */
    hasToken: !!a.oauth?.refreshToken,
    oauthClientId: a.oauth?.clientId ?? "",
    oauthTenant: a.oauth?.tenant ?? "",
    oauthUpn: a.oauth?.upn ?? "",
    enabled: a.enabled,
    verifiedAt: a.verifiedAt,
    lastError: a.lastError,
  };
}

// ---------------------------------------------------------------- 策略判定

export type MailAction = "read" | "send" | "draft" | "attachments" | "mutate";

const ACTION_LABEL: Record<MailAction, string> = {
  read: "读邮件",
  send: "发邮件",
  draft: "存草稿",
  attachments: "取附件",
  mutate: "改邮箱状态",
};

/**
 * 这个动作允许吗？允许返回 `null`，不允许返回稳定的错误码。
 * 调用方**只**看这个函数，别在路由里自己念 `policy.send`。
 */
export function policyDenial(config: MailConfig, action: MailAction, account?: MailAccount | null): string | null {
  const p = config.policy;
  if (!p[action]) return `policy-denied:${action}`;
  if (account) {
    if (!account.enabled) return "no-account";
    if (p.accountIds.length && !p.accountIds.includes(account.id)) return `policy-denied:account`;
  }
  return null;
}

/** 策略拒绝时给人看的一句话（模型和页面读同一句）。 */
export function denialText(code: string): string {
  const [, key] = code.split(":");
  if (key && key in ACTION_LABEL) return `设置里的「${ACTION_LABEL[key as MailAction]}」是关着的，这次没有执行。`;
  if (key === "account") return "设置里没把这个账号开放给 AI。";
  if (code === "no-account") return "这个账号被停用了（或者没有可用账号）。";
  return "被邮箱设置里的权限挡住了。";
}

/** 白名单校验：`@域名` 后缀匹配，或整串相等（不分大小写）。空白名单 = 不限。
 *  `Name <a@b.com>` 按裸地址算 —— 带显示名的收件人不能绕过名单，也不该因为带了名字被拦。 */
export function recipientsDenied(config: MailConfig, addrs: string[]): string[] {
  const list = config.policy.recipients.map((x) => x.toLowerCase());
  if (!list.length) return [];
  return addrs.filter((raw) => {
    const addr = bareAddress(raw).toLowerCase();
    if (!addr) return false;
    if (!addr.includes("@")) return true;
    return !list.some((rule) => (rule.startsWith("@") ? addr.endsWith(bareAddress(rule)) : addr === bareAddress(rule)));
  });
}

// ---------------------------------------------------------------- 审计

export interface AuditEntry {
  t: number;
  account: string;
  from: string;
  to: string[];
  subject: string;
  messageId?: string;
  by: "agent" | "page";
  tool?: string;
  ok: boolean;
  error?: string;
}

function day(t: number): string {
  return new Date(t).toISOString().slice(0, 10);
}

export function appendAudit(entry: AuditEntry): void {
  const line = { ...entry, d: day(entry.t) };
  try {
    const file = auditFile();
    ensureDir(path.dirname(file));
    fs.appendFileSync(file, `${JSON.stringify(line)}\n`);
    // 审计里有收件人与主题：跟 config.json 一样只给自己读（POSIX 有效，Windows 上无害）。
    try {
      fs.chmodSync(file, 0o600);
    } catch {
      /* 文件系统不支持就算了，别因为记账失败让一次发送失败 */
    }
  } catch {
    // 记账失败不能让一次发送失败：上层已经发出去了，这里只是少一行历史。
  }
}

/**
 * 当天某账号成功发出的封数。只读尾部 64KB —— 审计文件是只追加的，越老的行越用不着。
 *
 * **只数 AI 发的**（`by === "agent"`）：日上限是「AI 一天能替你发几封」，你自己在面板里点的那些
 * 不算 —— 这句话设置页里写着，以前这里没照办（D264）。
 */
export function sentToday(accountId: string, now = Date.now(), by: "agent" | "page" = "agent"): number {
  let text = "";
  try {
    const file = auditFile();
    const size = fs.statSync(file).size;
    const from = Math.max(0, size - 64 * 1024);
    const fd = fs.openSync(file, "r");
    try {
      const buf = Buffer.alloc(size - from);
      fs.readSync(fd, buf, 0, buf.length, from);
      text = buf.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return 0;
  }
  const want = day(now);
  let n = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      // 草稿也写在同一个审计文件里（`messageId: "draft"`）：它没发出去，不该占日上限。
      if (row?.ok && row?.d === want && row?.account === accountId && row?.by === by && row?.messageId !== "draft") n++;
    } catch {
      // 半截行（正好切在尾部窗口边界）跳过。
    }
  }
  return n;
}

/** 设置页「最近的活动」：倒序取 n 条，只给页面看，不进模型上下文。 */
export function recentAudit(n = 20): AuditEntry[] {
  let text = "";
  try {
    const size = fs.statSync(auditFile()).size;
    const from = Math.max(0, size - 96 * 1024);
    const fd = fs.openSync(auditFile(), "r");
    try {
      const buf = Buffer.alloc(size - from);
      fs.readSync(fd, buf, 0, buf.length, from);
      text = buf.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
  const rows: AuditEntry[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      // 同上：边界上的半截行。
    }
  }
  return rows.slice(-n).reverse();
}

// ---------------------------------------------------------------- 校验

export interface AccountInput {
  id?: string;
  label?: string;
  address?: string;
  preset?: string;
  imap?: Partial<MailEndpoint>;
  smtp?: Partial<MailEndpoint>;
  user?: string;
  secret?: string;
  enabled?: boolean;
  /** `password` / `oauth`；不给就看预设与旧值。 */
  auth?: string;
  /** OAuth 账号的 Entra 应用 id 与租户（令牌不从页面收）。 */
  oauthClientId?: string;
  oauthTenant?: string;
}

/** 这类预设允许的认证方式；`custom` 只给授权码——要 OAuth 就选 Microsoft 365。 */
export function presetAuthMethods(preset: MailPreset): MailAuth[] {
  if (preset === "custom") return ["password"];
  return PRESETS[preset].auth ?? ["password"];
}

const CLIENT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 把页面/工具递来的账号输入合成一份完整账号。`secret` 传空或传回掩码 = 保留原值（编辑时不重填授权码）。
 * 返回 `{ error }` 时调用方原样回 400，别自己拼提示。
 *
 * OAuth 账号：令牌只能由 `saveOAuthTokens()` 写（设备码登录换回来的），这里**不接受**页面传来的
 * 令牌 —— 只保留旧值。换认证方式 / 换应用 / 换租户时旧令牌作废（换应用后它已经不适用了）。
 */
export function normalizeAccount(
  input: AccountInput,
  prev?: MailAccount | null,
): { account?: MailAccount; error?: string } {
  const preset = presetOf(input.preset ?? prev?.preset);
  const address = str(input.address) || prev?.address || "";
  // 地址口径只有 `mailaddr.ts` 一份（带显示名 / 引号都由它判）。
  if (!isEmailAddress(address)) return { error: "邮箱地址不像一个地址（例如 you@163.com）" };
  const methods = presetAuthMethods(preset);
  const asked = str(input.auth) as MailAuth;
  const auth: MailAuth = asked === "oauth" || asked === "password" ? asked : (prev?.auth ?? methods[0] ?? "password");
  if (!methods.includes(auth)) return { error: "这个邮箱类型不支持这种认证方式" };

  let secret = "";
  let oauth: MailOAuth | null = null;
  if (auth === "password") {
    const secretRaw = str(input.secret);
    const masked = prev ? maskSecret(prev.secret) : "";
    const keepSecret = !secretRaw || (masked && (secretRaw === masked || secretRaw.includes("****")));
    secret = keepSecret ? (prev?.secret ?? "") : secretRaw.replace(/\s+/g, "");
  } else {
    const clientId = str(input.oauthClientId) || prev?.oauth?.clientId || "";
    if (!clientId) return { error: "要填 Microsoft 应用的客户端 ID（Application ID）" };
    if (!CLIENT_ID_RE.test(clientId))
      return { error: "客户端 ID 应该是一串 GUID（xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx）" };
    // 留空走 common：多租户应用与个人账号都能登；单租户应用要自己填租户 ID / 域名（页面提示里写着）。
    const tenant = str(input.oauthTenant) || prev?.oauth?.tenant || DEFAULT_TENANT;
    // 换应用 / 换租户：旧令牌属于上一个应用，留着只会在连接时报 invalid_grant。
    const sameApp = prev?.auth === "oauth" && prev.oauth?.clientId === clientId && prev.oauth?.tenant === tenant;
    oauth = {
      clientId,
      tenant,
      refreshToken: sameApp ? (prev?.oauth?.refreshToken ?? "") : "",
      accessToken: sameApp ? (prev?.oauth?.accessToken ?? "") : "",
      expiresAt: sameApp ? (prev?.oauth?.expiresAt ?? 0) : 0,
      upn: sameApp ? (prev?.oauth?.upn ?? "") : "",
    };
  }

  const base = preset === "custom" ? null : PRESETS[preset];
  const imap = endpointOf(input.imap, base?.imap ?? prev?.imap ?? { host: "", port: 993, secure: true });
  const smtp = endpointOf(input.smtp, base?.smtp ?? prev?.smtp ?? { host: "", port: 465, secure: true });
  if (!imap.host) return { error: "IMAP 服务器地址没填" };
  if (!smtp.host) return { error: "SMTP 服务器地址没填" };
  return {
    account: {
      id: prev?.id ?? str(input.id) ?? "",
      label: str(input.label) || prev?.label || address,
      address,
      preset,
      imap,
      smtp,
      user: str(input.user) || prev?.user || address,
      secret,
      auth,
      oauth,
      enabled: typeof input.enabled === "boolean" ? input.enabled : (prev?.enabled ?? true),
      verifiedAt: prev?.verifiedAt ?? null,
      lastError: prev?.lastError ?? null,
    },
  };
}

export function newAccountId(): string {
  return `m${randomUUID().slice(0, 8)}`;
}

/**
 * 把设备码登录换回来的令牌写进账号。返回 false 表示没写成（账号不在了 / 文件坏了）。
 *
 * 整份重读再写，不拿调用方手里的快照回写：刷新令牌可能发生在一次读信/发信的中间，
 * 用旧快照写回会把别的页面刚改的权限开关抹掉。
 */
export function saveOAuthTokens(
  id: string,
  tokens: { accessToken: string; refreshToken: string; expiresAt: number; upn?: string },
): boolean {
  const { config, error } = readMailConfigChecked();
  if (error) return false;
  const account = config.accounts.find((a) => a.id === id);
  if (!account || account.auth !== "oauth" || !account.oauth) return false;
  account.oauth = {
    ...account.oauth,
    accessToken: tokens.accessToken,
    // 微软不一定每次都回新的 refresh token；回了就用新的（旧的可能已被轮换作废）。
    refreshToken: tokens.refreshToken || account.oauth.refreshToken,
    expiresAt: tokens.expiresAt,
    upn: tokens.upn || account.oauth.upn,
  };
  writeMailConfig(config);
  return true;
}

/** 退出登录：只清令牌，账号与服务器配置留着（下一次点「用 Microsoft 登录」重新拿）。 */
export function clearOAuthTokens(id: string): boolean {
  const { config, error } = readMailConfigChecked();
  if (error) return false;
  const account = config.accounts.find((a) => a.id === id);
  if (!account || !account.oauth) return false;
  account.oauth = { ...account.oauth, accessToken: "", refreshToken: "", expiresAt: 0, upn: "" };
  writeMailConfig(config);
  return true;
}

export { configFile as mailConfigFile, auditFile as mailAuditFile };
