/**
 * 读取本机 GitHub Copilot CLI 已登录的 OAuth 凭据。
 *
 * 当前仅实现 Windows 凭据管理器（`CredEnumerateW("*.copilot-cli")`）；
 * 其它平台诚实返回 `supported: false` 并保留注入接口（`CopilotCoreDeps.readCliTokens`）供后续扩展与单测。
 * 全程只在内存中处理 token，不落盘、不打印明文。
 */

import { spawn } from "node:child_process";
import { normalizeCopilotDomain } from "../ext/github-native-catalog-core.mjs";

export interface CliAccountToken {
  login: string;
  host: string;
  enterpriseUrl?: string;
  token: string;
}

export interface CliSyncSourceResult {
  supported: boolean;
  accounts: CliAccountToken[];
  reason?: string;
}

export interface CliSyncSummary {
  supported: boolean;
  added: string[];
  skipped: number;
  failed: number;
  reason?: string;
}

const TARGET_RE = /^https?:\/\/([^/:]+):([^/:.]+)(?::github)?\.copilot-cli$/i;

const WIN_CRED_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class PiCopilotCliCreds {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public uint Flags;
    public uint Type;
    public string TargetName;
    public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize;
    public IntPtr CredentialBlob;
    public uint Persist;
    public uint AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredEnumerateW(string filter, uint flag, out int count, out IntPtr pCredentials);
  [DllImport("advapi32.dll", SetLastError = true)]
  private static extern bool CredFree(IntPtr buffer);
  public static List<string[]> ReadAll() {
    var result = new List<string[]>();
    int count;
    IntPtr pCreds;
    if (!CredEnumerateW("*.copilot-cli", 0, out count, out pCreds)) return result;
    try {
      int ptrSize = IntPtr.Size;
      for (int i = 0; i < count; i++) {
        IntPtr p = Marshal.ReadIntPtr(pCreds, i * ptrSize);
        CREDENTIAL c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
        if (c.CredentialBlob == IntPtr.Zero || c.CredentialBlobSize == 0) continue;
        byte[] raw = new byte[c.CredentialBlobSize];
        Marshal.Copy(c.CredentialBlob, raw, 0, raw.Length);
        string val = Encoding.UTF8.GetString(raw);
        if (val.IndexOf((char)0) >= 0) val = Encoding.Unicode.GetString(raw);
        val = val.Trim();
        if (val.Length < 8) continue;
        result.Add(new string[] { c.TargetName ?? "", c.UserName ?? "", val });
      }
    } finally {
      CredFree(pCreds);
    }
    return result;
  }
}
"@
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$items = @([PiCopilotCliCreds]::ReadAll() | ForEach-Object {
  [PSCustomObject]@{ target = $_[0]; user = $_[1]; token = $_[2] }
})
if ($items.Count -eq 0) { "[]" } else { $items | ConvertTo-Json -Compress -Depth 3 }
`;

/** 稳定去重键（用于记住被用户手动移除的 CLI 账号，避免打开弹窗反复拉回）。 */
export function cliAccountKey(login: string, enterpriseUrl?: string): string {
  const host = normalizeCopilotDomain(enterpriseUrl) || "github.com";
  return `${host.toLowerCase()}:${login.trim().toLowerCase()}`;
}

/** 解析 Windows 凭据管理器 target / user；过滤 MCP OAuth、chunk 等无关条目。 */
export function parseCliTarget(
  target: string,
  userName?: string,
): { host: string; login: string; enterpriseUrl?: string } | null {
  const cleanTarget = target.trim();
  const m = TARGET_RE.exec(cleanTarget);
  if (!m) return null;
  const host = m[1].toLowerCase();
  const login = m[2].trim();
  if (!host || !login) return null;
  if (userName && userName.includes("://") && !userName.toLowerCase().startsWith(`https://${host}:`)) {
    if (!userName.toLowerCase().startsWith(`http://${host}:`)) return null;
  }
  const enterprise = normalizeCopilotDomain(host);
  return { host, login, enterpriseUrl: enterprise || undefined };
}

/** 同一 host+login 常有 `.copilot-cli` 与 `:github.copilot-cli` 两条相同凭据；优先保留不带 `:github` 的条目。 */
export function dedupeCliEntries(entries: { target: string; user?: string; token: string }[]): CliAccountToken[] {
  const byKey = new Map<string, { item: CliAccountToken; canonical: boolean }>();
  for (const row of entries) {
    const parsed = parseCliTarget(row.target, row.user);
    const token = typeof row.token === "string" ? row.token.trim() : "";
    if (!parsed || token.length < 8 || token.includes("\0")) continue;
    const key = cliAccountKey(parsed.login, parsed.enterpriseUrl);
    const canonical = !/:github\.copilot-cli$/i.test(row.target.trim());
    const existing = byKey.get(key);
    if (!existing || (!existing.canonical && canonical)) {
      byKey.set(key, {
        item: { login: parsed.login, host: parsed.host, enterpriseUrl: parsed.enterpriseUrl, token },
        canonical,
      });
    }
  }
  return [...byKey.values()].map((v) => v.item);
}

function readWindowsCreds(): Promise<CliSyncSourceResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let settled = false;
    const finish = (res: CliSyncSourceResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(res);
    };
    const encoded = Buffer.from(WIN_CRED_SCRIPT, "utf16le").toString("base64");
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      finish({ supported: true, accounts: [], reason: "读取 Windows 凭据管理器超时" });
    }, 10_000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", () => {
      /* 忽略 stderr，绝不把系统错误内容里的潜在信息透出 */
    });
    child.on("error", () => finish({ supported: false, accounts: [], reason: "未找到 powershell.exe，无法读取凭据" }));
    child.on("close", (code) => {
      if (code !== 0) {
        finish({ supported: true, accounts: [], reason: "读取 Windows 凭据管理器失败" });
        return;
      }
      try {
        const trimmed = stdout.trim();
        const parsed: unknown = trimmed ? JSON.parse(trimmed) : [];
        const list = Array.isArray(parsed) ? parsed : [parsed];
        const rows = list.filter(
          (r): r is { target: string; user?: string; token: string } =>
            Boolean(r) &&
            typeof r === "object" &&
            typeof (r as Record<string, unknown>).target === "string" &&
            typeof (r as Record<string, unknown>).token === "string",
        );
        finish({ supported: true, accounts: dedupeCliEntries(rows) });
      } catch {
        finish({ supported: true, accounts: [], reason: "解析 Windows 凭据管理器输出失败" });
      }
    });
  });
}

export async function readCopilotCliTokens(): Promise<CliSyncSourceResult> {
  if (process.platform === "win32") return readWindowsCreds();
  return { supported: false, accounts: [], reason: "当前平台暂不支持自动读取 Copilot CLI 凭据" };
}
