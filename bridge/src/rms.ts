/**
 * 本机管理 · RMS 一键启动（`/api/sys/rms*`）。
 *
 * 它干的就是 PMS 网页上那颗「RMS起動」按钮干的事：
 *   1. `POST <baseUrl>/api/login` `{accountId, password}` → `token`
 *   2. 把 `RMS://Bearer <token>/` 当**唯一一个**参数交给 `ResourceManagerSystem.exe`
 *      （Windows 走注册表登记的 `RMS` 协议，命令是 `"…\ResourceManagerSystem.exe" "%1"`）。
 *
 * 真机实测（2026-12，这台机器）：
 * - 不带参数启动 → 弹「PMSから起動してください。」然后退出，token 是硬要求；
 * - 参数必须**整体加引号**（Windows 会把空格当分隔符），否则同样起不来；
 * - 它是单实例，第二个进程只会弹「リソース管理システムはすでに実行中です。」——
 *   所以已经在跑时这里改成「把那个窗口切到前台」。
 *
 * 三条边界：
 * - 只在 Windows 上有意义：exe 是 .NET WinForms，靠注册表协议拉起；其它平台明确「不支持」。
 * - 公网隧道一律 403：它会在主机桌面上开窗口、还会用存着的密码去登录。
 * - 密码落盘走 `dpapi.ts`（Windows 上 DPAPI 加密，其它平台 0600 明文），配置文件里只有地址与账号。
 */
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { spawn } from "node:child_process";
import { SecretError, readSecret, removeSecret, writeSecret } from "./dpapi.ts";
import { readJsonChecked, statePath, writeJson } from "./paths.ts";
import { parseJson, runPowerShell } from "./ps.ts";

/** exe 名字（进程名要与它一致，`tasklist` 按名字过滤）。 */
const PROC = "ResourceManagerSystem.exe";
/** 装机路径就是注册表里那一条；换机器版本不同时改设置里的「程序路径」。 */
const EXE_DEFAULT = "C:\\Program Files (x86)\\hyron-js\\RMS\\ResourceManagerSystem.exe";
const BASE_DEFAULT = "https://10.6.3.2";
const MAX_BODY = 8 * 1024;
/** 拉起之后等多久再回头看它在不在：它起不来时会立刻退出，2.5 秒够弹窗了。 */
const SETTLE_MS = 2500;

export interface RmsConfig {
  baseUrl: string;
  account: string;
  exePath: string;
}

interface RmsStored extends RmsConfig {
  version: 1;
}

export interface RmsStatus {
  /** 非 Windows 一律 false（页面据此显示「这个系统不支持」。 */
  supported: boolean;
  running: boolean;
  pids: number[];
  exeFound: boolean;
  config: RmsConfig & { hasPassword: boolean };
  updatedAt: number;
}

export interface RmsLaunchReply {
  ok: boolean;
  /** 本来就在跑：没有新起进程，只是把窗口提到了前台。 */
  already: boolean;
  pids: number[];
}

export interface RmsCloseReply {
  ok: boolean;
  closed: number[];
}

export class RmsError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function dir(): string {
  return statePath("rms");
}

/** JSON 字符串 → 普通对象；解析失败、返回 HTML 之类一律 null。 */
function parseObject(text: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function configFile(): string {
  return path.join(dir(), "config.json");
}

function secretFile(): string {
  return path.join(dir(), "password.secret");
}

const DEFAULTS: RmsStored = { version: 1, baseUrl: BASE_DEFAULT, account: "", exePath: EXE_DEFAULT };

/** 读配置。坏文件按「还没配过」处理，默认值顶上（地址与 exe 路径都有合理默认）。 */
function readConfig(): RmsStored {
  const { value } = readJsonChecked<RmsStored>(configFile(), DEFAULTS);
  const baseUrl = typeof value?.baseUrl === "string" && value.baseUrl.trim() ? value.baseUrl.trim() : BASE_DEFAULT;
  return {
    version: 1,
    baseUrl: baseUrl.replace(/\/+$/, ""),
    account: typeof value?.account === "string" ? value.account.trim() : "",
    exePath: typeof value?.exePath === "string" && value.exePath.trim() ? value.exePath.trim() : EXE_DEFAULT,
  };
}

function writeConfig(cfg: RmsConfig): void {
  const stored: RmsStored = {
    version: 1,
    baseUrl: cfg.baseUrl.replace(/\/+$/, ""),
    account: cfg.account,
    exePath: cfg.exePath,
  };
  writeJson(configFile(), stored);
}

/** 存着的密码。解不开（换过 Windows 用户 / 换过机器）就当没存，逼着重新填一次。 */
async function readPassword(): Promise<string> {
  let file;
  try {
    file = await readSecret(secretFile());
  } catch (err) {
    if (err instanceof SecretError) {
      removeSecret(secretFile());
      return "";
    }
    throw err;
  }
  if (!file) return "";
  try {
    const parsed = JSON.parse(file.secret) as { password?: unknown };
    return typeof parsed.password === "string" ? parsed.password : "";
  } catch {
    removeSecret(secretFile());
    return "";
  }
}

async function savePassword(password: string): Promise<void> {
  await writeSecret(secretFile(), JSON.stringify({ password }));
}

// ---------------------------------------------------------------- 地址与登录

/** 地址的毛病（中文）或 null。不接受带账号密码的 URL —— 那份凭据属于下面那两格。 */
export function baseUrlProblem(raw: string): string | null {
  if (!raw) return "请填 PMS 地址";
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "PMS 地址要是完整地址，形如 https://10.6.3.2";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "PMS 地址只支持 http / https";
  if (url.username || url.password) return "PMS 地址里不要带账号密码，登录用下面两格";
  if (!url.hostname) return "PMS 地址里没有主机名";
  return null;
}

/**
 * 从登录回执里取 token；拿不到就抛带中文原因的 `RmsError`。
 * PMS 的失败回执是 `{error:[{msg}]}`，成功是 `{token, user:{…}}`。
 */
export function tokenFromLogin(status: number, text: string): string {
  const data = parseObject(text);
  if (!data) {
    const looksHtml = /^\s*</.test(text);
    throw new RmsError(
      "bad_json",
      502,
      looksHtml ? `PMS 地址返回的是网页，不是接口（HTTP ${status}）` : `PMS 返回的不是 JSON（HTTP ${status}）`,
    );
  }
  const error = data.error;
  if (Array.isArray(error) && error.length) {
    const first = error[0] as { msg?: unknown } | undefined;
    const msg = typeof first?.msg === "string" && first.msg.trim() ? first.msg.trim() : "账号或密码不对";
    throw new RmsError("login_failed", 401, msg);
  }
  const token = typeof data.token === "string" ? data.token : "";
  if (!token) throw new RmsError("no_token", 401, "登录回执里没有 token");
  return token;
}

/**
 * 拿 token。**这条请求不校验证书**：PMS 用的是自签证书（CN=172.28.1.63，2023 年签给自己，2033 到期），
 * 严格校验连不上（openssl 报 self-signed，curl 报 60）。例外只放开这一次请求，别处照旧。
 */
function postLogin(baseUrl: string, account: string, password: string): Promise<string> {
  let url: URL;
  try {
    url = new URL(`${baseUrl.replace(/\/+$/, "")}/api/login`);
  } catch {
    return Promise.reject(new RmsError("bad_base", 400, "PMS 地址不对，形如 https://10.6.3.2"));
  }
  const payload = JSON.stringify({ accountId: account, password });
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json",
    "content-length": String(Buffer.byteLength(payload)),
  };
  const secure = url.protocol !== "http:";
  return new Promise<string>((resolve, reject) => {
    const request = (secure ? https : http).request(
      url,
      { method: "POST", headers, timeout: 20_000, ...(secure ? { rejectUnauthorized: false } : {}) },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          try {
            resolve(tokenFromLogin(res.statusCode ?? 0, Buffer.concat(chunks).toString("utf8")));
          } catch (err) {
            reject(err instanceof Error ? err : new Error(String(err)));
          }
        });
      },
    );
    request.on("timeout", () => request.destroy(new RmsError("network", 504, "PMS 20 秒没有响应")));
    request.on("error", (err: Error) =>
      reject(err instanceof RmsError ? err : new RmsError("network", 502, `连不上 PMS（${url.host}）`)),
    );
    request.end(payload);
  });
}

// ---------------------------------------------------------------- 进程

/** 正在跑的 RMS 进程号。用 `tasklist` 而不是 PowerShell：这条要轮询，几百毫秒和几十毫秒是两回事。 */
async function runningPids(): Promise<number[]> {
  if (process.platform !== "win32") return [];
  const out = await new Promise<string>((resolve) => {
    const child = spawn("tasklist.exe", ["/fi", `imagename eq ${PROC}`, "/fo", "csv", "/nh"], {
      windowsHide: true,
    });
    let text = "";
    child.stdout.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
    child.on("error", () => resolve(""));
    child.on("close", () => resolve(text));
  });
  // 没有匹配时 tasklist 打的是本地化的一句话（中文/日文都见过），所以只认恰好是 CSV 行的那种。
  const pids: number[] = [];
  for (const line of out.split(/\r?\n/)) {
    const hit = /^"ResourceManagerSystem\.exe","(\d+)"/i.exec(line.trim());
    if (hit) pids.push(Number(hit[1]));
  }
  return pids;
}

const WIN32_FOCUS = `
Add-Type -Namespace RmsWin -Name Native -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
'@
`;

/** 把已经开着的那扇窗提到前面。它最小化过就先还原（SW_RESTORE = 9）。 */
async function focusWindow(pid: number): Promise<boolean> {
  const script =
    WIN32_FOCUS +
    `
$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue
if (-not $p) { [pscustomobject]@{ ok = $false; reason = 'gone' } | ConvertTo-Json -Compress; exit 0 }
$h = $p.MainWindowHandle
if ($h -eq 0) { [pscustomobject]@{ ok = $false; reason = 'no_window' } | ConvertTo-Json -Compress; exit 0 }
[RmsWin.Native]::ShowWindow($h, 9) | Out-Null
$ok = [RmsWin.Native]::SetForegroundWindow($h)
[pscustomobject]@{ ok = [bool]$ok } | ConvertTo-Json -Compress
`;
  const result = await runPowerShell(script, 15_000);
  const data = parseJson<{ ok?: boolean; reason?: string }>(result.stdout);
  return data?.ok === true;
}

/** 关掉。先递一记「你退吧」（CloseMainWindow），5 秒不走就杀。 */
async function closeProcesses(pids: number[]): Promise<number[]> {
  const ids = pids.map((pid) => String(pid)).join(",");
  const script = `
$closed = @()
foreach ($procId in @(${ids})) {
  $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
  if (-not $p) { continue }
  $null = $p.CloseMainWindow()
  if (-not $p.WaitForExit(5000)) { $p.Kill(); $p.WaitForExit(2000) }
  $closed += $procId
}
[pscustomobject]@{ closed = $closed } | ConvertTo-Json -Compress
`;
  const result = await runPowerShell(script, 20_000);
  const data = parseJson<{ closed?: number[] }>(result.stdout);
  return Array.isArray(data?.closed) ? data.closed : [];
}

function exePathOrThrow(cfg: RmsStored): string {
  if (!fs.existsSync(cfg.exePath)) {
    throw new RmsError("no_exe", 400, `找不到 RMS 程序：${cfg.exePath}（在设置里改「程序路径」）`);
  }
  return cfg.exePath;
}

/** 一次性接口：已经在跑就只切前台，没跑就登录 → 拉起 → 回头确认它还活着。 */
async function launch(): Promise<RmsLaunchReply> {
  if (process.platform !== "win32") {
    throw new RmsError("platform", 400, "只有 Windows 上能启动 RMS（它是 .NET 桌面程序）");
  }
  const running = await runningPids();
  if (running.length) {
    await focusWindow(running[0]);
    return { ok: true, already: true, pids: running };
  }
  const cfg = readConfig();
  const problem = baseUrlProblem(cfg.baseUrl);
  if (problem) throw new RmsError("bad_base", 400, problem);
  if (!cfg.account) throw new RmsError("no_account", 400, "还没填 PMS 账号");
  const password = await readPassword();
  if (!password) throw new RmsError("no_password", 400, "还没存密码：在 RMS 页的密码框里填一次并保存");
  const exe = exePathOrThrow(cfg);
  const token = await postLogin(cfg.baseUrl, cfg.account, password);
  // spawn-visible-ok: 这就是功能本身 —— 用户要的是桌面上那个 RMS 窗口，不是后台进程。
  const child = spawn(exe, [`RMS://Bearer ${token}/`], { detached: true, stdio: "ignore" });
  child.unref();
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  const after = await runningPids();
  if (!after.length) {
    throw new RmsError("no_start", 502, "RMS 起来了又立刻退出：看一眼桌面上的报错窗口，多半是 token 被 PMS 拒了");
  }
  return { ok: true, already: false, pids: after };
}

/** 状态：给页面画「运行中 · PID」那一行，也顺便让它知道 exe 还在不在、密码存过没有。 */
export async function readStatus(): Promise<RmsStatus> {
  const cfg = readConfig();
  const pids = await runningPids();
  return {
    supported: process.platform === "win32",
    running: pids.length > 0,
    pids,
    exeFound: fs.existsSync(cfg.exePath),
    config: { ...cfg, hasPassword: Boolean(await readPassword()) },
    updatedAt: Date.now(),
  };
}

// ---------------------------------------------------------------- HTTP

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function readBody(req: http.IncomingMessage): Promise<Record<string, unknown> | null> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text.trim()) return resolve(null);
      try {
        const parsed = JSON.parse(text) as unknown;
        resolve(parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null);
      } catch {
        reject(new Error("bad json"));
      }
    });
    req.on("error", reject);
  });
}

interface SavedConfig {
  config: RmsConfig;
  hasPassword: boolean;
}

/** 存设置。密码框留空表示「不改」，填了才覆盖 —— 面板每次打开都会回填密码，留空不会误清。 */
async function saveConfig(body: Record<string, unknown> | null): Promise<SavedConfig> {
  const baseUrl = typeof body?.baseUrl === "string" ? body.baseUrl.trim() : "";
  const account = typeof body?.account === "string" ? body.account.trim() : "";
  const exePath = typeof body?.exePath === "string" ? body.exePath.trim() : "";
  const password = typeof body?.password === "string" ? body.password : "";
  const problem = baseUrlProblem(baseUrl);
  if (problem) throw new RmsError("bad_base", 400, problem);
  if (!account) throw new RmsError("no_account", 400, "请填 PMS 账号");
  const cfg: RmsConfig = { baseUrl, account, exePath: exePath || EXE_DEFAULT };
  writeConfig(cfg);
  if (password) await savePassword(password);
  return { config: cfg, hasPassword: Boolean(await readPassword()) };
}

interface Reply {
  status: number;
  body: unknown;
}

async function closeRms(): Promise<RmsCloseReply> {
  return { ok: true, closed: await closeProcesses(await runningPids()) };
}

function methodNotAllowed(): Reply {
  return { status: 405, body: { error: "这个接口不支持这个请求方法", code: "rms_method" } };
}

/** 页面那套动作。路径形如 `/api/sys/rms[/<action>]`，动作名就是最后一段。 */
async function routePage(req: http.IncomingMessage, url: URL): Promise<Reply> {
  const action = url.pathname.replace(/^\/api\/sys\/rms\/?/, "");
  if (!action) {
    if (req.method !== "GET") return methodNotAllowed();
    return { status: 200, body: await readStatus() };
  }
  if (action === "password") return { status: 200, body: { password: await readPassword() } };
  if (action !== "launch" && action !== "close" && action !== "config") {
    return { status: 404, body: { error: `没有这个动作：${action}`, code: "rms_action" } };
  }
  if (req.method !== "POST") return methodNotAllowed();
  if (action === "launch") return { status: 200, body: await launch() };
  if (action === "close") return { status: 200, body: await closeRms() };
  return { status: 200, body: await saveConfig(await readBody(req).catch(() => null)) };
}

/** 扩展那套动作：形状与页面不同（`{ok, reason, text}`），失败原因直接给模型看。 */
async function routeTool(action: string): Promise<Reply> {
  if (action === "status") return { status: 200, body: { ok: true, status: await readStatus() } };
  if (action === "launch") return { status: 200, body: await launch() };
  if (action === "close") return { status: 200, body: await closeRms() };
  return { status: 404, body: { ok: false, reason: "unknown-action", text: `没有这个动作：${action}` } };
}

function pageFailure(err: unknown): Reply {
  if (err instanceof RmsError) return { status: err.status, body: { error: err.message, code: err.code } };
  return { status: 500, body: { error: "RMS 操作失败", code: "rms_failed" } };
}

function toolFailure(err: unknown): Reply {
  if (err instanceof RmsError) {
    return { status: err.status, body: { ok: false, reason: err.code, text: err.message } };
  }
  return { status: 500, body: { ok: false, reason: "rms_failed", text: "RMS 操作失败" } };
}

/**
 * `/api/sys/rms*`：页面用的口子（cookie 闸之后，与本机管理其它写接口同一条边界）。
 * 返回 true 表示这个请求归它管。
 */
export async function handleRms(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  publicReq: boolean,
): Promise<boolean> {
  if (url.pathname !== "/api/sys/rms" && !url.pathname.startsWith("/api/sys/rms/")) return false;
  if (publicReq) {
    json(res, 403, { error: "公网不能操作本机桌面程序；回本机操作", code: "public_rms" });
    return true;
  }
  try {
    const reply = await routePage(req, url);
    json(res, reply.status, reply.body);
  } catch (err) {
    const reply = pageFailure(err);
    json(res, reply.status, reply.body);
  }
  return true;
}

/** 扩展（agent）用的口子：cookie 闸之前，只认本机回环 + 会话级令牌，动作与页面那套完全一样。 */
export async function handleRmsTool(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  publicReq: boolean,
  byToken: (token: string) => unknown,
): Promise<boolean> {
  if (!url.pathname.startsWith("/api/rms/tool/")) return false;
  if (publicReq) {
    json(res, 403, { ok: false, reason: "tunnel", text: "RMS 工具口只接受本机回环的请求（公网隧道进不来）。" });
    return true;
  }
  const body = await readBody(req).catch(() => null);
  const token = typeof body?.token === "string" ? body.token : "";
  if (!token || !byToken(token)) {
    json(res, 403, { ok: false, reason: "bad-token", text: "凭据不对：这个工具只能在网页会话里用。" });
    return true;
  }
  try {
    const reply = await routeTool(url.pathname.slice("/api/rms/tool/".length));
    json(res, reply.status, reply.body);
  } catch (err) {
    const reply = toolFailure(err);
    json(res, reply.status, reply.body);
  }
  return true;
}
