/** 笔记附件与截图存储：写盘、sha256、路径越界检查与清理。 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ensureDir } from "../paths.ts";
import { itemAssetsDir, legacyAssetsDir } from "./paths.ts";
import { MAX_ASSET_BYTES, MAX_SHOT_BYTES, newId, type NoteAsset, type ShotMeta } from "./types.ts";

const IMAGE_EXT_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".zip": "application/zip",
};

export function sha256Buffer(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

export function mimeForName(name: string): string {
  const ext = path.extname(name).toLowerCase();
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

export function isImageMime(mime: string): boolean {
  return mime.toLowerCase().startsWith("image/") && mime.toLowerCase() in IMAGE_EXT_BY_MIME;
}

/** 提交内网通前给截图清单算 name / size / sha256（流式读，不把 20 MB 图吞进内存）。 */
export async function describeShots(paths: string[]): Promise<ShotMeta[]> {
  const out: ShotMeta[] = [];
  for (const file of paths.slice(0, 24)) {
    const st = await fs.promises.stat(file);
    if (!st.isFile()) throw new Error(`不是文件：${path.basename(file)}`);
    const sha256 = await new Promise<string>((resolve, reject) => {
      const hash = createHash("sha256");
      fs.createReadStream(file)
        .on("data", (chunk) => hash.update(chunk))
        .on("end", () => resolve(hash.digest("hex")))
        .on("error", reject);
    });
    out.push({ name: path.basename(file), size: st.size, sha256 });
  }
  return out;
}

function safeExt(name: string, fallback = ".bin"): string {
  const ext = path.extname(name).toLowerCase();
  return /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : fallback;
}

function safeOriginalName(name: string, fallback: string): string {
  const noCtrl = Array.from(path.basename(name || fallback))
    .filter((ch) => ch.charCodeAt(0) >= 32)
    .join("");
  const base = noCtrl.replace(/[<>:"/\\|?*]/g, "_").trim();
  return (base || fallback).slice(0, 120);
}

/** 解析 data URL（如 `data:image/png;base64,...`），返回 mime 与字节。 */
export function parseDataUrl(dataUrl: string): { mime: string; data: Buffer; ext: string } {
  const m = /^data:([a-z0-9.+/-]+);base64,([\s\S]+)$/i.exec(dataUrl.trim());
  if (!m) throw new Error("不是有效的数据 URL");
  const mime = m[1].toLowerCase();
  const data = Buffer.from(m[2], "base64");
  if (!data.length) throw new Error("文件内容是空的");
  const ext = IMAGE_EXT_BY_MIME[mime];
  if (!ext && mime.startsWith("image/")) throw new Error(`不支持的图片类型：${mime}`);
  return { mime, data, ext: ext ? `.${ext}` : ".bin" };
}

/** 把字节落盘进 `items/<noteId>/assets/` 并生成元数据；失败时不留文件。 */
export function writeAssetFile(
  noteId: string,
  params: { name: string; mime: string; data: Buffer; inline: boolean; isShot?: boolean },
): { asset: NoteAsset; absPath: string } {
  const limit = params.isShot ? MAX_SHOT_BYTES : MAX_ASSET_BYTES;
  if (!params.data.length) throw new Error("文件内容是空的");
  if (params.data.length > limit) {
    throw new Error(`文件太大（${Math.round(params.data.length / 1024 / 1024)} MB，上限 ${limit / 1024 / 1024} MB）`);
  }
  const dir = ensureDir(itemAssetsDir(noteId));
  const id = newId("a");
  const ext = safeExt(params.name, IMAGE_EXT_BY_MIME[params.mime] ? `.${IMAGE_EXT_BY_MIME[params.mime]}` : ".bin");
  const storedName = params.isShot ? nextShotName(dir, ext) : `${id}${ext}`;
  const absPath = path.join(dir, storedName);
  fs.writeFileSync(absPath, params.data);
  const kind: "image" | "file" = isImageMime(params.mime) ? "image" : "file";
  const asset: NoteAsset = {
    id,
    name: safeOriginalName(params.name, storedName),
    storedName,
    mime: params.mime,
    size: params.data.length,
    sha256: sha256Buffer(params.data),
    kind,
    inline: params.inline,
    createdAt: Date.now(),
  };
  return { asset, absPath };
}

function nextShotName(dir: string, ext: string): string {
  const cleanExt = ext.startsWith(".") ? ext : `.${ext}`;
  let n = 1;
  while (fs.existsSync(path.join(dir, `shot-${n}${cleanExt}`))) n += 1;
  return `shot-${n}${cleanExt}`;
}

/** 解析资产在磁盘上的安全绝对路径，越界一律返回 null。 */
export function resolveAssetPath(noteId: string, storedName: string): string | null {
  const base = path.resolve(itemAssetsDir(noteId));
  const abs = path.resolve(base, path.basename(storedName));
  if (!abs.startsWith(base + path.sep)) return null;
  return abs;
}

/** 只删属于该笔记目录内的文件。 */
export function removeAssetFile(noteId: string, fileOrName: string): void {
  const candidates = [path.resolve(itemAssetsDir(noteId)), path.resolve(legacyAssetsDir(noteId))];
  const abs = path.isAbsolute(fileOrName)
    ? path.resolve(fileOrName)
    : path.resolve(itemAssetsDir(noteId), path.basename(fileOrName));
  const own = candidates.some((dir) => abs.startsWith(dir + path.sep));
  if (!own) return;
  try {
    fs.rmSync(abs, { force: true });
  } catch {
    /* 已不存在 */
  }
}

export function removeNoteAssetsDir(noteId: string): void {
  for (const dir of [itemAssetsDir(noteId), legacyAssetsDir(noteId)]) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 目录本来就没有 */
    }
  }
}

export function assetAbsolutePaths(noteId: string, assets: NoteAsset[]): string[] {
  return assets
    .filter((a) => a.kind === "image")
    .map((a) => resolveAssetPath(noteId, a.storedName))
    .filter((p): p is string => Boolean(p));
}
