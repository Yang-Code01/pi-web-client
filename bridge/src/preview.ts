import crypto from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { registerFileGrant } from "./sheet/index.ts";
import { gbkEncode, utf8Bytes } from "./sheet/gbk.ts";
import { scanSkillEntries } from "./skills.ts";
import { formatWslPath, parseWslPath, wslHostPathOf, wslHostToVirtual, wslToHost } from "./wsl.ts";

/**
 * File preview for session artifacts (md / html / images / pdf / text).
 *
 * The logged-in page asks `/api/preview` for a file; if the path is inside the session's cwd or
 * the session transcript mentions it, the bridge hands out a capability token bound to a root
 * directory. `/raw/<token>/<rel>` then serves files under that root without a cookie, so a
 * sandboxed iframe (opaque origin, no cookies) can still load the page's relative css / images.
 * Everything served from /raw carries a CSP sandbox, so even when opened in its own tab a
 * previewed page cannot read the bridge's cookies or call its API.
 */

export type PreviewKind =
  "markdown" | "html" | "image" | "pdf" | "text" | "sheet" | "slides" | "video" | "audio" | "binary" | "word";

export interface PreviewInfo {
  token: string;
  rel: string;
  name: string;
  abs: string;
  /** Root the token is scoped to: `rel` is relative to this, so a link inside the page can be
   * mapped back to an absolute path by the client (D63). */
  root: string;
  size: number;
  mtime: number;
  kind: PreviewKind;
  /** Only for `kind === "html"`: `/raw` 会注入 navScript（< 4 MB），页面首帧后报 `pi-painted`（D597）。 */
  navScript?: boolean;
  /** Only for `kind === "slides"`: how many pages we counted (null = unknown) and whether this
   * machine can render them here (no PowerPoint → the page says so instead of spinning). */
  slides?: { pages: number | null; engine: boolean };
}

/** `/raw` 给 html 注入 navScript（D63 的点击上报 + D597 的 `pi-painted`）的大小上限；
 *  ≥ 这个尺寸的文件不注入、直接流字节。`openPreview` 靠它告诉页面会不会报 `pi-painted`。 */
const NAV_SCRIPT_MAX_BYTES = 4 * 1024 * 1024;

const TOKEN_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_TOKENS = 500;
const tokens = new Map<string, { root: string; at: number }>();

const MD = new Set([".md", ".markdown", ".mdx"]);
const HTML = new Set([".html", ".htm", ".xhtml"]);
// D166: .xlsx/.xlsm get their own dialog. .csv/.tsv stay text; .xls/.ods/.xlsb stay binary and are
// only handed to the desktop app (#106).
const SHEET = new Set([".xlsx", ".xlsm"]);
// 浏览器内建查看器能渲染的 PDF：既不解析也不下载，直接让 iframe 指向 /raw。
const PDF = new Set([".pdf"]);
// #106: workbooks we refuse to parse but can still open in Excel (the grant is what /api/open takes).
const OPENABLE = new Set([".xlsx", ".xlsm", ".xlsb", ".xls", ".ods"]);
// D209: presentations get their own floating window (slides/Dialog), not the sheet grid.
const SLIDES = new Set([".pptx", ".pptm", ".ppsx", ".potx", ".ppt", ".pps"]);
// OLE-format decks (.ppt/.pps, or any password-protected package): no zip index to count pages from.
const LEGACY_SLIDES = new Set([".ppt", ".pps"]);
// WPS 文字预览：docx web 端直解；.doc/.wps/.rtf 等老格式桥端 WPS COM 转 docx 后同模型解析。
const WORD = new Set([".doc", ".docx", ".dot", ".rtf", ".wps", ".wpt"]);
// D209: desktop-openable files — /api/open grants a button. .pdf is never parsed in-app; .doc/.docx
// also get the in-app word preview (kindOf → "word"), the desktop button stays as the fallback.
const DOCS = new Set([".pdf", ".doc", ".docx"]);
// #542: video / audio play in the browser's own <video>/<audio>. avi/wmv/flv are listed too: the page
// tries, and when the element errors it falls back to "open with the desktop app" — one fallback path,
// no table of which codecs a browser happens to decode.
const VIDEO: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".ogv": "video/ogg",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".avi": "video/x-msvideo",
  ".wmv": "video/x-ms-wmv",
  ".flv": "video/x-flv",
};
const AUDIO: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".flac": "audio/flac",
  ".opus": "audio/ogg",
};
/** Everything /api/open will launch in the OS: workbooks, decks, documents, media (#542). */
export const OPENS_ON_DESKTOP = new Set([
  ...OPENABLE,
  ...SLIDES,
  ...DOCS,
  ...Object.keys(VIDEO),
  ...Object.keys(AUDIO),
]);
const IMAGE: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".avif": "image/avif",
};
const OTHER_MIME: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".pdf": "application/pdf",
  ".wasm": "application/wasm",
};

const isWin = process.platform === "win32";
const norm = (p: string) => (isWin ? path.resolve(p).toLowerCase() : path.resolve(p));

function isUnder(child: string, root: string): boolean {
  const rel = path.relative(norm(root), norm(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** A few KB tell text from binary well enough: NUL bytes or too many control characters. */
function looksText(file: string): boolean {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(8192);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    let odd = 0;
    for (let i = 0; i < n; i++) {
      const b = buf[i];
      if (b === 0) return false;
      if (b < 9 || (b > 13 && b < 32)) odd++;
    }
    return n === 0 || odd / n < 0.05;
  } catch {
    return false;
  } finally {
    if (fd != null) fs.closeSync(fd);
  }
}

const ATTACHABLE = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".avif", ".svg"]);
const MAX_ATTACH_BYTES = 30 * 1024 * 1024;

/** Raw bytes of an image chosen in the file picker, to attach it like a pasted image. */
export function readAttachableImage(rawPath: string): { mime: string; data: Buffer } {
  const clean = rawPath.trim();
  const wsl = parseWslPath(clean);
  const abs = wsl ? wslToHost(wsl.distro, wsl.linuxPath) : path.resolve(clean);
  const shown = wsl ? formatWslPath(wsl.distro, wsl.linuxPath) : abs;
  const ext = path.extname(abs).toLowerCase();
  if ((!wsl && !path.isAbsolute(clean)) || !ATTACHABLE.has(ext)) throw new Error("不是可以附加的图片");
  let st: fs.Stats;
  try {
    st = fs.statSync(abs);
  } catch {
    throw new Error(`文件不存在：${shown}`);
  }
  if (!st.isFile()) throw new Error(`不是文件：${shown}`);
  if (st.size > MAX_ATTACH_BYTES) throw new Error(`图片太大（${Math.round(st.size / 1024 / 1024)} MB）`);
  return { mime: IMAGE[ext], data: fs.readFileSync(abs) };
}

/**
 * Is this a zip (OOXML) package, or something wearing an .xlsx name? An encrypted workbook is a
 * CFB (OLE2) container even though it is still called .xlsx, so the extension alone lies.
 */
function isZipPackage(file: string): boolean {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, "r");
    const b = Buffer.alloc(4);
    if (fs.readSync(fd, b, 0, 4, 0) !== 4) return false;
    return b[0] === 0x50 && b[1] === 0x4b && (b[2] === 0x03 || b[2] === 0x05 || b[2] === 0x07);
  } catch {
    return false;
  } finally {
    if (fd != null) fs.closeSync(fd);
  }
}

export function kindOf(file: string): PreviewKind {
  const ext = path.extname(file).toLowerCase();
  if (MD.has(ext)) return "markdown";
  if (HTML.has(ext)) return "html";
  if (IMAGE[ext]) return "image";
  // PDF 必须先认掉：一旦落到 looksText() 的嗅探，加密/结构化 PDF 的前 8 KB 往往一个 NUL 都没有
  // （字段全是十六进制密文），会被判成 text，前端就把 %PDF- 头和压缩流当 UTF-8 渲染成满屏乱码。
  if (PDF.has(ext)) return "pdf";
  if (VIDEO[ext]) return "video";
  if (AUDIO[ext]) return "audio";
  // Not a zip inside: .xls renamed to .xlsx, or an encrypted package. Say so, don't half-parse it.
  if (SHEET.has(ext)) return isZipPackage(file) ? "sheet" : "binary";
  // Legacy/OLE decks have no zip index, but PowerPoint still opens them — don't downgrade them.
  if (SLIDES.has(ext)) return LEGACY_SLIDES.has(ext) || isZipPackage(file) ? "slides" : "binary";
  if (WORD.has(ext)) return "word";
  return looksText(file) ? "text" : "binary";
}

function mimeOf(file: string): string {
  const ext = path.extname(file).toLowerCase();
  if (HTML.has(ext)) return "text/html; charset=utf-8";
  if (IMAGE[ext]) return IMAGE[ext];
  if (VIDEO[ext]) return VIDEO[ext];
  if (AUDIO[ext]) return AUDIO[ext];
  if (OTHER_MIME[ext]) return OTHER_MIME[ext];
  if (MD.has(ext)) return "text/plain; charset=utf-8";
  return looksText(file) ? "text/plain; charset=utf-8" : "application/octet-stream";
}

function issue(root: string): string {
  const now = Date.now();
  for (const [t, v] of tokens) if (now - v.at > TOKEN_TTL_MS) tokens.delete(t);
  while (tokens.size >= MAX_TOKENS) tokens.delete(tokens.keys().next().value!);
  const token = crypto.randomBytes(24).toString("base64url");
  tokens.set(token, { root, at: now });
  return token;
}

/**
 * Where a caller-supplied path lands. Shared by `openPreview` and the `open_preview` trust check
 * (#225) so the path that gets checked is exactly the path that gets opened.
 * Throws a user-facing (Chinese) message when the path cannot even be resolved to one.
 */
export function resolvePreviewPath(session: { cwd: string }, rawPath: string): string {
  const raw = rawPath
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/^file:\/\/\/?/i, "");
  if (!raw) throw new Error("路径为空");
  const wsl = parseWslPath(raw);
  if (wsl) return wslToHost(wsl.distro, wsl.linuxPath);
  let decoded = raw;
  try {
    if (/%[0-9a-f]{2}/i.test(raw)) decoded = decodeURIComponent(raw);
  } catch {
    /* keep raw */
  }
  const wslDecoded = parseWslPath(decoded);
  if (wslDecoded) return wslToHost(wslDecoded.distro, wslDecoded.linuxPath);
  return path.isAbsolute(decoded) ? path.resolve(decoded) : path.resolve(session.cwd, decoded);
}

/** How much of the session transcript `open_preview` is allowed to read on every call. A long
 * session's transcript passes 10 MB easily; scanning it whole would stall the bridge for a tool
 * call. Only the tail is read, so a path mentioned very early stops counting once more than this
 * much newer history has piled on top of it (#225). */
export const TRANSCRIPT_TAIL_BYTES = 512 * 1024;

/** The form both the transcript text and the candidate path are compared in: any run of `/` or `\`
 * becomes one `/` (JSONL doubles every backslash, Windows treats both as separators) and Windows
 * compares case-insensitively (#225). The match is a plain substring — this is a "don't let the tool
 * roam the disk" guard, not a sandbox. */
function mentionForm(s: string): string {
  const slashed = s.replace(/[\\/]+/g, "/");
  return isWin ? slashed.toLowerCase() : slashed;
}

function transcriptTail(file: string): string | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - TRANSCRIPT_TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    const n = fs.readSync(fd, buf, 0, buf.length, start);
    return buf.subarray(0, n).toString("utf8");
  } catch {
    return null;
  } finally {
    if (fd != null) fs.closeSync(fd);
  }
}

/** #225: `open_preview` may only open what this session could already open by hand — a file under
 * the session cwd, or one the session transcript mentions (that is how pi hands over something it
 * wrote elsewhere). `openPreview` itself keeps D50's wider rule: /api/preview and /api/dirs serve
 * whatever the user clicked in the directory listing. */
export function isTrustedPreviewPath(
  session: { cwd: string; file: string | null },
  abs: string,
  extraRoots: string[] = [],
): boolean {
  if (isUnder(abs, session.cwd)) return true;
  // D209: the Jira download dir and the peer inbox are roots the *user* configured — a file sitting
  // in one of them is as clickable as one in the cwd, so the agent may open it too.
  if (extraRoots.some((root) => root && isUnder(abs, root))) return true;
  if (!session.file) return false;
  const tail = transcriptTail(session.file);
  if (tail === null) return false;
  const hay = mentionForm(tail);
  // 会话记录里可能写的是宿主 UNC，也可能是界面用的 `wsl://` 虚拟路径，两种写法都认（#1168）。
  const virtual = wslHostToVirtual(abs);
  return hay.includes(mentionForm(abs)) || (virtual !== null && hay.includes(mentionForm(virtual)));
}

/** 技能面板「查看」交给桥的是名字（`skill:<名字>`），不是路径 —— 公网那一侧因此拿不到技能目录。
 * 按 pi 的目录顺序解析（项目先于用户，同名取先找到的那份），和 pi 自己认的是同一份。 */
function skillViewFile(session: { cwd: string }, name: string): string | null {
  const wanted = name.trim();
  if (!wanted) return null;
  const hit = scanSkillEntries(session.cwd || null).find((s) => s.name === wanted);
  return hit ? path.join(hit.path, "SKILL.md") : null;
}

/** 面板专用语法（#462）：`skill:<名字>`。**只有 `/api/preview` 认它** —— `openPreview` 本身不认，
 * 所以 `open_preview` 工具那个口子拿不到这套语义（它先自己算一遍路径去做信任检查，认了就等于
 * 用一个自己没检查过的文件绕过 D190）。 */
export function isSkillPreviewPath(rawPath: string): boolean {
  return /^skill:/i.test(rawPath.trim());
}

/** 面板「查看」的入口：名字 → 那份 SKILL.md，再照旧交给 `openPreview`（stat / root / token / kind
 * 还是同一条路）。名字逐一比对盘上的扫描结果，从不拼路径，也没有越界一说。 */
export function openSkillPreview(
  session: { cwd: string; file: string | null },
  rawPath: string,
  pinRoots: string[] = [],
): PreviewInfo {
  const name = rawPath
    .trim()
    .replace(/^skill:/i, "")
    .trim();
  const file = skillViewFile(session, name);
  if (!file) throw new Error(`这个技能的 SKILL.md 不在盘上：${name || "（空名字）"}`);
  return openPreview(session, file, pinRoots);
}

/** Throws a user-facing (Chinese) message when the path may not be previewed. */
export function openPreview(
  session: { cwd: string; file: string | null },
  rawPath: string,
  pinRoots: string[] = [],
): PreviewInfo {
  const abs = resolvePreviewPath(session, rawPath);
  // Reads follow /api/dirs, which already lists any drive: a second, narrower rule here only made
  // the same path openable in one place and not the other (D50).
  const inCwd = isUnder(abs, session.cwd);
  const shown = wslHostToVirtual(abs) ?? abs;
  let st: fs.Stats;
  try {
    st = fs.statSync(abs);
  } catch {
    throw new Error(`文件不存在：${shown}`);
  }
  if (!st.isFile()) throw new Error(`不是文件：${shown}`);
  // Root = cwd when possible so `../assets/x.css` from a nested page still resolves. A caller that
  // names trusted roots (Jira attachment dir / peer inbox, D209) pins the token to the folder the
  // file actually sits in: the page gets no wider a read grant than the list it was clicked from.
  const pinned = pinRoots.find((root) => root && isUnder(abs, root)) ?? null;
  const root = pinned ?? (inCwd ? path.resolve(session.cwd) : path.dirname(abs));
  const rel = path.relative(root, abs).split(path.sep).map(encodeURIComponent).join("/");
  const kind = kindOf(abs);
  const token = issue(root);
  // The sheet endpoints never take a path from the page: this grant (path + mtime) is the only key.
  // #106/D209: the same grant is what /api/open accepts, so a file we refuse to parse can still be
  // opened in its desktop app (workbooks, decks, PDF/Word).
  const ext = path.extname(abs).toLowerCase();
  if (OPENS_ON_DESKTOP.has(ext)) registerFileGrant(token, abs, st.mtimeMs);
  // #1168: 对外字段（abs / root）给虚拟 `wsl://` 路径；token 仍是宿主根的内部凭据。
  const info: PreviewInfo = {
    token,
    rel,
    root: wslHostToVirtual(root) ?? root,
    name: path.basename(abs),
    abs: shown,
    size: st.size,
    mtime: st.mtimeMs,
    kind,
  };
  // 会被 /raw 注入 navScript 的 html 才带这个标记（D597 的加载占位靠它决定宽限）。
  if (kind === "html" && st.size < NAV_SCRIPT_MAX_BYTES) info.navScript = true;
  return info;
}

/**
 * Writable text files: only what this page opened through /api/preview, and only text ≤ 2 MB.
 * The token grants reads under a root directory, which is far wider than "this file" — writes
 * therefore never trust the token, only this registry (D50).
 */
const MAX_EDIT_BYTES = 2 * 1024 * 1024;
interface EditGrant {
  real: string;
  size: number;
  mtime: number;
  bom: boolean;
  /** 存回去时用的编码：打开时存的字节决定，别让 GBK 的表被改成 UTF-8（#113）。 */
  enc: "utf8" | "gbk";
}
const editable = new Map<string, Map<string, EditGrant>>();

function hasBom(file: string): boolean {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, "r");
    const b = Buffer.alloc(3);
    const n = fs.readSync(fd, b, 0, 3, 0);
    return n === 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf;
  } catch {
    return false;
  } finally {
    if (fd != null) fs.closeSync(fd);
  }
}

/** 合法 UTF-8 就是 UTF-8，否则按 GBK 看（本机实测 `new TextDecoder("gbk")` 可用）。 */
function sniffEncoding(file: string): "utf8" | "gbk" {
  try {
    return utf8Bytes(fs.readFileSync(file)) ? "utf8" : "gbk";
  } catch {
    return "utf8";
  }
}

export interface TextFile {
  text: string;
  enc: "utf8" | "gbk";
  bom: boolean;
}

/** 按文件自己的编码读文本：GBK 的文档读成 UTF-8 会整篇乱码（#113 的反向）。 */
export function readTextFile(file: string): TextFile {
  const buf = fs.readFileSync(file);
  const enc = utf8Bytes(buf) ? "utf8" : "gbk";
  const text = new TextDecoder(enc).decode(buf);
  return { text: text.charCodeAt(0) === 0xfeff ? text.slice(1) : text, enc, bom: hasBom(file) };
}

/** 按文件原来的编码与 BOM 写回；GBK 存不下的字直接拒绝，别写成半篇问号。 */
export function writeTextFile(file: string, text: string, enc: "utf8" | "gbk", bom: boolean): void {
  const encoded = enc === "gbk" ? gbkEncode(text) : { buf: Buffer.from(text, "utf8"), lost: [] };
  if (encoded.lost.length) fail(400, `这个文件是 GBK 编码，这些字存不进去：${encoded.lost.slice(0, 8).join(" ")}`);
  const payload = bom && enc === "utf8" ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), encoded.buf]) : encoded.buf;
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, payload);
  try {
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* the rename already moved it */
    }
    throw err;
  }
}

const canEdit = (info: PreviewInfo): boolean =>
  (info.kind === "markdown" || info.kind === "text") && info.size <= MAX_EDIT_BYTES;

/** 对外路径（`wsl://` 或宿主机路径）→ 可编辑表的键：WSL 用规范虚拟路径，其它沿用 `norm()`。 */
function editKey(raw: string): string {
  const wsl = parseWslPath(raw);
  if (wsl) return formatWslPath(wsl.distro, wsl.linuxPath);
  return wslHostToVirtual(raw) ?? norm(raw);
}

/** Remember a file as writable for this session, so `/api/save` has something to check against. */
export function rememberEditable(sessionId: string, info: PreviewInfo): void {
  if (!sessionId || !canEdit(info)) return;
  const real = wslHostPathOf(info.abs);
  let m = editable.get(sessionId);
  if (!m) {
    m = new Map();
    editable.set(sessionId, m);
  }
  if (m.size >= 200) m.clear();
  m.set(editKey(info.abs), {
    real,
    size: info.size,
    mtime: info.mtime,
    bom: hasBom(real),
    enc: sniffEncoding(real),
  });
}

export interface SaveResult {
  path: string;
  mtime: number;
  size: number;
}

function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

function uniqueCopy(file: string): string {
  const dir = path.dirname(file);
  const ext = path.extname(file);
  const base = path.basename(file, ext);
  for (let i = 1; i < 100; i++) {
    const cand = path.join(dir, i === 1 ? `${base}.copy${ext}` : `${base}.copy-${i}${ext}`);
    if (!fs.existsSync(cand)) return cand;
  }
  fail(409, "副本文档太多了，先清理一下");
}

/**
 * Write back a file the page edited. Optimistic lock on mtime + size: a file pi changed while it was
 * open is refused with 409 instead of being silently overwritten. `copy: true` writes a sibling
 * `<name>.copy<ext>` instead (the conflict bar's third choice).
 */
export function savePreviewFile(
  sessionId: string,
  input: { path?: unknown; text?: unknown; mtime?: unknown; size?: unknown; copy?: unknown },
): SaveResult {
  const rawPath = String(input.path ?? "").trim();
  if (!rawPath) fail(400, "路径为空");
  if (typeof input.text !== "string") fail(400, "内容必须是字符串");
  const text = input.text;
  if (Buffer.byteLength(text, "utf8") > MAX_EDIT_BYTES) fail(400, `内容超过 2 MB，浏览器里改不了这么大的文件`);
  const grant = editable.get(sessionId)?.get(editKey(rawPath));
  if (!grant) fail(403, "这个文件没有在本页打开过，不能直接保存");
  const shown = wslHostToVirtual(grant.real) ?? grant.real;
  let st: fs.Stats;
  try {
    st = fs.statSync(grant.real);
  } catch {
    fail(404, `文件不见了：${shown}`);
  }
  if (!st.isFile()) fail(400, `不是文件：${shown}`);
  const copy = input.copy === true;
  let target = grant.real;
  if (copy) {
    target = uniqueCopy(grant.real);
  } else {
    const mtime = Number(input.mtime);
    const size = Number(input.size);
    if (!Number.isFinite(mtime) || Math.abs(st.mtimeMs - mtime) > 0.5 || st.size !== size) {
      fail(409, "文件在你编辑期间被改过了");
    }
  }
  // 编码与分隔符都保持原样：GBK 的表按 GBK 写回，BOM 只配 UTF-8（#113）。
  writeTextFile(target, text, grant.enc, grant.bom);
  const after = fs.statSync(target);
  editable.get(sessionId)!.set(editKey(target), {
    real: target,
    size: after.size,
    mtime: after.mtimeMs,
    bom: grant.bom,
    enc: grant.enc,
  });
  return { path: wslHostToVirtual(target) ?? target, mtime: after.mtimeMs, size: after.size };
}

/**
 * Injected into every html page served from /raw (D63). It only *reports*: a click on a link is
 * posted to the viewer, nothing is cancelled, the page navigates exactly as it always did.
 *
 * The viewer needs this because the page runs in an opaque origin (no allow-same-origin), so the
 * parent cannot read `contentWindow.location` and cannot see that a navigation happened at all.
 * Reports are anonymous (`parent.postMessage("*")`): an opaque origin has no other way out.
 *
 * `pi-painted` (D597): 首帧出画前两帧 rAF 之后报一次。预览面板在 iframe 上面盖着「正在渲染页面…」
 * 占位，靠这一声（加 token 验人）摘掉；页面的脚本还没跑完 / 还在排版时，占位还在，用户看到的
 * 不是一片白屏。
 */
function navScript(token: string): string {
  // ASCII-only on purpose: the response is utf-8, but escaping keeps this safe to concatenate into
  // a document with any charset.
  const js = (s: string) =>
    JSON.stringify(s).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return `<script data-pi-nav="1">(function(){
var T=${js(token)};
function post(m){try{parent.postMessage(m,"*")}catch(e){}}
function rel(href){var u;try{u=new URL(href,location.href)}catch(e){return null}
var pre="/raw/"+T+"/",p=u.pathname||"";
if(p.indexOf(pre)!==0)return "";
var out=p.slice(pre.length);
try{out=out.split("/").map(decodeURIComponent).join("/")}catch(e){}
return out}
function tell(href){var r=rel(href);if(r===null)return;post({t:"pi-nav",tk:T,rel:r,href:String(href||""),y:window.scrollY||0})}
document.addEventListener("click",function(e){
var a=e.target&&e.target.closest?e.target.closest("a[href]"):null;
if(!a||a.target==="_blank"||a.hasAttribute("download"))return;
var h=a.getAttribute("href")||"";if(!h||h.charAt(0)==="#")return;tell(a.href)},true);
document.addEventListener("submit",function(e){var f=e.target;if(f&&f.action)tell(f.action)},true);
window.addEventListener("message",function(e){var d=e.data;if(!d||d.t!=="pi-scroll")return;
try{window.scrollTo(0,d.y||0)}catch(x){}});
var pend=0;
function beat(){pend=0;post({t:"pi-y",tk:T,y:window.scrollY||0})}
window.addEventListener("scroll",function(){if(pend)return;pend=1;requestAnimationFrame(beat)},{passive:true});
var painted=false;
function didPaint(){if(painted)return;painted=true;post({t:"pi-painted",tk:T})}
function whenPaint(){requestAnimationFrame(function(){requestAnimationFrame(didPaint)})}
if(document.readyState==="complete")whenPaint();else window.addEventListener("load",whenPaint);
})();</script>`;
}

/** Insert the nav script right after `<head>` (so a `location =` in head is still reported) or, when
 * there is no head, after `<body>`; last resort: in front. Byte-level so any encoding survives. */
function injectNav(buf: Buffer, script: Buffer): Buffer {
  const lower = buf.toString("latin1").toLowerCase();
  for (const tag of ["<head", "<body"]) {
    const i = lower.indexOf(tag);
    if (i < 0) continue;
    const close = lower.indexOf(">", i);
    if (close < 0) continue;
    return Buffer.concat([buf.subarray(0, close + 1), script, buf.subarray(close + 1)]);
  }
  return Buffer.concat([script, buf]);
}

/**
 * 媒体 / PDF / 带 Range 的响应不留在 keep-alive 上（同 peer/src/file-response.ts）：播放器会读一段
 * 停一段，响应先写完、keepAliveTimeout 到期时 Node 会把 socket 直接销毁，客户端剩下没读完的
 * body 就断了。
 */
function closesAfterResponse(mime: string, rangeHeader: string | undefined): boolean {
  return rangeHeader !== undefined || /^(video|audio)\//.test(mime) || mime.startsWith("application/pdf");
}

/** 把区间字节流给响应；客户端先走了就把读流也关掉。 */
function pipeFileRange(res: http.ServerResponse, file: string, start: number, end: number): void {
  const stream = fs.createReadStream(file, { start, end });
  res.on("close", () => stream.destroy());
  stream.on("error", () => res.destroy()).pipe(res);
}

/** `/raw/<token>/<rel>`: returns false when the url is not a raw url at all. */
export function serveRaw(req: http.IncomingMessage, res: http.ServerResponse, pathname: string): boolean {
  const m = /^\/raw\/([A-Za-z0-9_-]+)\/(.*)$/.exec(pathname);
  if (!m) return false;
  const deny = (status: number, text: string) => {
    res.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
    res.end(text);
  };
  if (req.method !== "GET" && req.method !== "HEAD") {
    deny(405, "method not allowed");
    return true;
  }
  const grant = tokens.get(m[1]);
  if (!grant || Date.now() - grant.at > TOKEN_TTL_MS) {
    deny(404, "预览链接已失效，回到页面重新打开预览");
    return true;
  }
  grant.at = Date.now();
  let rel: string;
  try {
    rel = m[2].split("/").map(decodeURIComponent).join(path.sep);
  } catch {
    deny(400, "bad path");
    return true;
  }
  const abs = path.resolve(grant.root, rel);
  if (!isUnder(abs, grant.root)) {
    deny(403, "forbidden");
    return true;
  }
  let st: fs.Stats;
  try {
    st = fs.statSync(abs);
  } catch {
    deny(404, "not found");
    return true;
  }
  if (!st.isFile()) {
    deny(404, "not found");
    return true;
  }
  const base = {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    // Opaque origin: scripts run, but cannot reach cookies, storage or the bridge API.
    "content-security-policy": "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads",
    "referrer-policy": "no-referrer",
  };
  const mime = mimeOf(abs);
  // html pages get the click reporter spliced in (D63). Everything else streams as-is.
  if (mime.startsWith("text/html") && st.size < NAV_SCRIPT_MAX_BYTES) {
    let buf: Buffer;
    try {
      buf = fs.readFileSync(abs);
    } catch {
      deny(404, "not found");
      return true;
    }
    const out = injectNav(buf, Buffer.from(navScript(m[1]), "utf8"));
    // 不要在这里锁 charset：原始字节没动（脚本是纯 ASCII 的），页面自己的 <meta charset> 说了算。
    // 锁成 utf-8 会把 GBK 的老页面变成乱码。
    res.writeHead(200, { ...base, "content-type": "text/html", "content-length": String(out.length) });
    res.end(req.method === "HEAD" ? undefined : out);
    return true;
  }
  // #542: single-range requests so a <video> can seek and start before the whole file is down.
  const head = { ...base, "content-type": mime, "accept-ranges": "bytes" };
  const range = parseRange(req.headers.range, st.size);
  if (range === "unsatisfiable") {
    res.writeHead(416, { ...head, "content-range": `bytes */${st.size}` });
    res.end();
    return true;
  }
  const [start, end] = range ?? [0, st.size - 1];
  res.writeHead(range ? 206 : 200, {
    ...head,
    ...(closesAfterResponse(mime, req.headers.range) ? { connection: "close" } : {}),
    "content-length": String(Math.max(0, end - start + 1)),
    ...(range ? { "content-range": `bytes ${start}-${end}/${st.size}` } : {}),
  });
  if (req.method === "HEAD" || st.size === 0) {
    res.end();
    return true;
  }
  pipeFileRange(res, abs, start, end);
  return true;
}

/**
 * One `Range: bytes=…` spec → inclusive [start, end], clamped to the file. null = serve the whole file
 * (no header, another unit, several ranges, or garbage — RFC 9110 lets a server ignore those);
 * "unsatisfiable" = a well-formed single range that starts past the end (→ 416).
 */
export function parseRange(header: string | undefined, size: number): [number, number] | "unsatisfiable" | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec((header ?? "").trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  if (m[1] === "") {
    const n = Number(m[2]);
    if (n === 0) return "unsatisfiable";
    return size === 0 ? "unsatisfiable" : [Math.max(0, size - n), size - 1];
  }
  const start = Number(m[1]);
  const end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (start >= size) return "unsatisfiable";
  if (end < start) return null;
  return [start, end];
}
