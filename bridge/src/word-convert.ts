/**
 * WPS 文字预览 · 桥端转换：老格式（.doc/.wps/.rtf/.wpt/.dot）走 WPS COM
 * （KWPS.Application → Documents.Open → SaveAs2(16)）转成 docx，按 abs+mtime 缓存；
 * .docx 本身由 web 端直解、不经过这里。取证见 .scratch/wps-doc-preview/PLAN.md：
 * kwpsconvert.exe 是薄壳（REA：子命令字符串不在 exe 里），COM 层是 KyWpsDocument::SaveAs2，
 * 实测 .doc → docx 3.2s（含 wps.exe 冷启），产物 parts 齐全。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { hashKey } from "./slides-raster.ts";

const TMP_ROOT = path.join(os.tmpdir(), "pi-word-convert");
const DONE_MARKER = "done";
const TIMEOUT_MS = 90_000;
const inflight = new Map<string, Promise<string>>();

export class WordConvertError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** PS 单引号串转义（路径进脚本，避免 -Command 传参歧义）。 */
const q = (s: string): string => "'" + s.replace(/'/g, "''") + "'";

const PS_BODY = `
$ErrorActionPreference = 'Stop'
$w = New-Object -ComObject KWPS.Application
$w.Visible = $false
try {
  $d = $w.Documents.Open(__SRC__, $false, $true)
  $d.SaveAs2(__OUT__, 16)
  $d.Close(0)
} finally {
  $w.Quit()
  [System.Runtime.Interopservices.Marshal]::ReleaseComObject($w) | Out-Null
}
`;

/** 转一份 docx 出来（缓存命中即返回）；并发同键去重，失败不缓存。 */
export function ensureWordDocx(abs: string, mtimeMs: number): Promise<string> {
  const dir = path.join(TMP_ROOT, hashKey(abs, mtimeMs));
  const out = path.join(dir, "doc.docx");
  if (fs.existsSync(out) && fs.existsSync(path.join(dir, DONE_MARKER))) return Promise.resolve(out);
  let run = inflight.get(dir);
  if (!run) {
    run = convert(abs, out, dir).finally(() => inflight.delete(dir));
    inflight.set(dir, run);
  }
  return run;
}

async function convert(abs: string, out: string, dir: string): Promise<string> {
  await fs.promises.mkdir(dir, { recursive: true });
  // replace 用回调形式：字符串形式会把替换串里的 $& / $' 等解析成替换模式，路径含这些就坏
  const script = PS_BODY.replace("__SRC__", () => q(abs)).replace("__OUT__", () => q(out));
  await new Promise<void>((resolve, reject) => {
    const ps = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script], {
      windowsHide: true,
    });
    let stderr = "";
    ps.stderr.on("data", (d: Buffer) => {
      stderr += d.toString();
    });
    const timer = setTimeout(() => {
      ps.kill();
      reject(new WordConvertError("word_convert_timeout", "WPS 转换超时"));
    }, TIMEOUT_MS);
    ps.on("error", (err) => {
      clearTimeout(timer);
      reject(new WordConvertError("word_convert_spawn", String(err?.message ?? err)));
    });
    ps.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new WordConvertError("word_convert_failed", stderr.trim().slice(0, 300) || `exit ${code}`));
    });
  });
  // WPS 对坏文件也「成功」出 PDF（取证实测）——这里同样不能只看退出码：产物必须存在且非空
  const size = fs.existsSync(out) ? fs.statSync(out).size : 0;
  if (!size) {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    throw new WordConvertError("word_convert_empty", "WPS 没有产出文档");
  }
  await fs.promises.writeFile(path.join(dir, DONE_MARKER), "");
  return out;
}
