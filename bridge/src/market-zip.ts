/**
 * 市场包的 zip 打包 / 解包（协议 §6 的 `payload/**` 约定）。
 *
 * 从 `market-lan.ts` 摘出来的一份纯工具：e2e 用例（D555）也要打同样的包，
 * 而 `market-lan.ts` 是登记在 `size-budget.json` 里的巨石文件，只许变小。
 */
import fs from "node:fs";
import path from "node:path";
import { unzipSync, zipSync } from "fflate";

export const MAX_FILE = 16 * 1024 * 1024;
export const MAX_TOTAL = 64 * 1024 * 1024;
export const MAX_FILES = 400;

export function safeName(raw: string): string {
  const s = String(raw ?? "").trim();
  if (!s || s === "." || s === ".." || s.length > 64 || /[/\\\0]/.test(s))
    throw new Error("名字不合法（不能有路径分隔符）");
  return s;
}

/** zip 里的文件名必须落在 payload/ 下，不接受绝对路径、..、盘符、NUL、node_modules。 */
export function safeRelative(name: string): string {
  const p = name.replace(/\\/g, "/");
  if (
    !p.startsWith("payload/") ||
    p.includes("\0") ||
    p.split("/").includes("..") ||
    /^[A-Za-z]:/.test(p) ||
    p.includes("node_modules/")
  )
    return "";
  const rel = p.slice("payload/".length);
  return rel && !rel.endsWith("/") ? rel : "";
}

export function extractPayload(zip: Buffer): Map<string, Uint8Array> {
  const entries = unzipSync(new Uint8Array(zip));
  const out = new Map<string, Uint8Array>();
  let total = 0;
  let count = 0;
  for (const [name, data] of Object.entries(entries)) {
    if (name === "manifest.json") continue;
    const rel = safeRelative(name);
    if (!rel) continue;
    if (++count > MAX_FILES) throw new Error(`文件太多（上限 ${MAX_FILES}）`);
    if (data.byteLength > MAX_FILE) throw new Error(`单文件太大（上限 16 MB）：${rel}`);
    total += data.byteLength;
    if (total > MAX_TOTAL) throw new Error("解压后总量超过 64 MB");
    out.set(rel, data);
  }
  return out;
}

/** 把本机目录打成 `payload/**` 的 zip（一键发布）。`prefix` 指 zip 里那层目录（e2e 用例按用例名分层）。 */
export function zipDirectory(dir: string, prefix = "payload/"): Buffer<ArrayBufferLike> {
  const abs = path.resolve(dir);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new Error(`找不到目录：${abs}`);
  const files: Record<string, Uint8Array> = {};
  let count = 0;
  let total = 0;
  const walk = (cur: string, rel: string): void => {
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      const name = ent.name;
      if (name === "node_modules" || name === ".git" || name === "market-installed.json") continue;
      const next = path.join(cur, name);
      const relNext = rel ? `${rel}/${name}` : name;
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        walk(next, relNext);
        continue;
      }
      if (!ent.isFile()) continue;
      const data = fs.readFileSync(next);
      if (++count > MAX_FILES) throw new Error(`文件太多（上限 ${MAX_FILES}）`);
      if (data.byteLength > MAX_FILE) throw new Error(`单文件太大（上限 16 MB）：${relNext}`);
      total += data.byteLength;
      if (total > MAX_TOTAL) throw new Error("打包后总量超过 64 MB");
      files[`${prefix}${relNext}`] = new Uint8Array(data);
    }
  };
  walk(abs, "");
  return Buffer.from(zipSync(files, { level: 6 }));
}

export function writePayload(files: Map<string, Uint8Array>, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const [rel, data] of files) {
    const out = path.resolve(dest, rel);
    const inside = path.resolve(dest);
    if (out !== inside && !out.startsWith(inside + path.sep)) throw new Error(`路径越界：${rel}`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, Buffer.from(data));
  }
}
