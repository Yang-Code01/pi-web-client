/**
 * 演示文稿 HTTP 路由（D658）：由 `bridge/src/index.ts` 一行转调。
 *
 * 认领 `/api/slides/pdf`（D209 既有契约，从 index.ts 搬来不占其行数）与新增页管理端点：
 * `/meta`、`/page`、`/media`、`/write`、`/reuse`、`/reuse-list`。
 * 安全约束：公网隧道一律 403 `slides_public`；文件只由 `fileGrant(token)` 定位，不收任意路径；
 * 「重用幻灯片」的源文件也要求目标凭据有效，且源文件在本机可读（非隧道 + 已登录会话）。
 */
import type http from "node:http";
import fs from "node:fs";
import { fileGrant, grantIsStale, registerFileGrant } from "../sheet/index.ts";
import { slidesPdfFile, slidesPdfKey, slidesPdfStatus, slidesPdfEngineInfo } from "./index.ts";
import { listReusableSlides, loadSlideDeckAsync, reuseSlidesFromFile, saveSlideOps } from "./service.ts";
import type { SlidesPageWriteOp } from "./protocol.ts";

export interface SlidesHttpDeps {
  url: URL;
  req: http.IncomingMessage;
  res: http.ServerResponse;
  publicReq: boolean;
  readBody: (req: http.IncomingMessage) => Promise<unknown>;
  json: (res: http.ServerResponse, status: number, body: unknown, extra?: Record<string, string | string[]>) => void;
}

interface RouteCtx {
  deps: SlidesHttpDeps;
  grant: { abs: string; mtimeMs: number };
  token: string;
  body: Record<string, unknown>;
}

function asStr(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}

function asNum(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function fail(deps: SlidesHttpDeps, status: number, code: string, message: string): void {
  deps.json(deps.res, status, { error: message, code });
}

function statusForCode(code: string): number {
  switch (code) {
    case "slides_grant":
      return 403;
    case "slides_gone":
    case "slides_page_missing":
    case "slides_src_missing":
      return 404;
    case "slides_stale":
      return 409;
    case "slides_encrypted":
    case "slides_read_only":
      return 422;
    case "slides_too_big":
      return 413;
    default:
      return 400;
  }
}

async function resolveGrant(deps: SlidesHttpDeps, token: string): Promise<{ abs: string; mtimeMs: number } | null> {
  const g = fileGrant(token);
  if (!g) {
    fail(deps, 403, "sheet_grant", "预览凭据无效或已过期，请重新打开文件");
    return null;
  }
  try {
    const st = await fs.promises.stat(g.abs);
    if (grantIsStale(g, st.mtimeMs)) {
      fail(deps, 400, "sheet_stale", "文件已改变，请重新打开");
      return null;
    }
    return { abs: g.abs, mtimeMs: st.mtimeMs };
  } catch {
    fail(deps, 404, "sheet_gone", "文件已不在原处");
    return null;
  }
}

type Handler = (ctx: RouteCtx) => Promise<void> | void;

async function onMeta({ deps, grant }: RouteCtx): Promise<void> {
  const deck = await loadSlideDeckAsync(grant.abs);
  deps.json(deps.res, 200, { meta: deck.meta, mtime: grant.mtimeMs });
}

async function onPage({ deps, grant, body }: RouteCtx): Promise<void> {
  const deck = await loadSlideDeckAsync(grant.abs);
  const byIndex = typeof body.index === "number" ? deck.meta.slides[body.index]?.part : undefined;
  const part = asStr(body.part, byIndex ?? "");
  deps.json(deps.res, 200, { slide: deck.readSlide(part) });
}

async function onMedia({ deps, grant }: RouteCtx): Promise<void> {
  const key = deps.url.searchParams.get("key") ?? "";
  const deck = await loadSlideDeckAsync(grant.abs);
  const media = deck.readMedia(key);
  if (!media) {
    fail(deps, 404, "slides_media_missing", "找不到这张图片");
    return;
  }
  deps.res.writeHead(200, {
    "content-type": media.mime,
    "content-length": String(media.bytes.length),
    "cache-control": "private, max-age=3600",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  });
  deps.res.end(media.bytes);
}

function onWrite({ deps, grant, token, body }: RouteCtx): void {
  const rawOps = Array.isArray(body.ops) ? (body.ops as SlidesPageWriteOp[]).slice(0, 500) : [];
  if (!rawOps.length) {
    fail(deps, 400, "slides_write_empty", "没有要保存的改动");
    return;
  }
  const out = saveSlideOps(grant.abs, asNum(body.mtime, grant.mtimeMs), rawOps);
  registerFileGrant(token, grant.abs, out.mtime);
  deps.json(deps.res, 200, out);
}

function validLocalFile(p: string): boolean {
  if (!p || p.includes("\0") || !p.startsWith("/")) return false;
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function onReuse({ deps, grant, token, body }: RouteCtx): void {
  const srcAbs = asStr(body.srcAbs);
  if (!validLocalFile(srcAbs)) {
    fail(deps, 404, "slides_src_missing", "源演示文稿不存在或不可读");
    return;
  }
  const srcParts = Array.isArray(body.srcParts)
    ? body.srcParts
        .map((x) => asStr(x))
        .filter(Boolean)
        .slice(0, 500)
    : [];
  if (!srcParts.length) {
    fail(deps, 400, "slides_reuse_empty", "没有选择要插入的幻灯片");
    return;
  }
  const afterPart = body.afterPart === null ? null : asStr(body.afterPart) || null;
  const out = reuseSlidesFromFile(
    grant.abs,
    asNum(body.mtime, grant.mtimeMs),
    srcAbs,
    srcParts,
    afterPart,
    body.keepSourceFormatting !== false,
  );
  registerFileGrant(token, grant.abs, out.mtime);
  deps.json(deps.res, 200, out);
}

function onReuseList({ deps, body }: RouteCtx): void {
  const srcAbs = asStr(body.srcAbs);
  if (!validLocalFile(srcAbs)) {
    fail(deps, 404, "slides_src_missing", "源演示文稿不存在或不可读");
    return;
  }
  deps.json(deps.res, 200, listReusableSlides(srcAbs));
}

const ROUTES: Record<string, { method: string; run: Handler }> = {
  "/api/slides/meta": { method: "POST", run: onMeta },
  "/api/slides/page": { method: "POST", run: onPage },
  "/api/slides/media": { method: "GET", run: onMedia },
  "/api/slides/write": { method: "POST", run: onWrite },
  "/api/slides/reuse": { method: "POST", run: onReuse },
  "/api/slides/reuse-list": { method: "POST", run: onReuseList },
};

export async function handleSlidesRoute(deps: SlidesHttpDeps): Promise<boolean> {
  const path = deps.url.pathname;
  if (deps.publicReq) return denyPublicSync(deps, path);
  if (path === "/api/slides/pdf") {
    if (deps.req.method === "POST") return handlePdfPost(deps);
    if (deps.req.method === "GET") return handlePdfGet(deps);
    return false;
  }
  const spec = ROUTES[path];
  if (!spec) return false;
  return runRoute(deps, spec);
}

function denyPublicSync(deps: SlidesHttpDeps, path: string): boolean {
  if (path !== "/api/slides/pdf" && !ROUTES[path]) return false;
  fail(deps, 403, "slides_public", "通过公网访问时不提供演示文稿内容，回本机操作");
  return true;
}

async function runRoute(deps: SlidesHttpDeps, spec: { method: string; run: Handler }): Promise<boolean> {
  if (deps.req.method !== spec.method) return false;
  const isGet = spec.method === "GET";
  const body: Record<string, unknown> = isGet
    ? {}
    : ((await deps.readBody(deps.req).catch(() => ({}))) as Record<string, unknown>);
  const token = isGet ? (deps.url.searchParams.get("token") ?? "") : asStr(body.token);
  const grant = await resolveGrant(deps, token);
  if (!grant) return true;
  try {
    await spec.run({ deps, grant, token, body });
  } catch (err: unknown) {
    const e = err as { code?: string; message?: string };
    const code = asStr(e?.code, "slides_read");
    fail(deps, statusForCode(code), code, asStr(e?.message, "操作失败"));
  }
  return true;
}

async function handlePdfPost(deps: SlidesHttpDeps): Promise<boolean> {
  const body = (await deps.readBody(deps.req).catch(() => ({}))) as Record<string, unknown>;
  const grant = await resolveGrant(deps, asStr(body.token));
  if (!grant) return true;
  try {
    const st = await slidesPdfStatus(grant.abs, grant.mtimeMs, body.retry === true);
    deps.json(deps.res, 200, { ...st, engineLabel: slidesPdfEngineInfo().label });
  } catch (err: unknown) {
    const e = err as { code?: string; message?: string };
    const code = asStr(e?.code, "slides_pdf_failed");
    fail(deps, code === "slides_pdf_powerpoint" ? 503 : 502, code, asStr(e?.message, String(err)));
  }
  return true;
}

async function handlePdfGet(deps: SlidesHttpDeps): Promise<boolean> {
  const { url, res } = deps;
  const grant = await resolveGrant(deps, url.searchParams.get("token") ?? "");
  if (!grant) return true;
  const id = url.searchParams.get("id") ?? "";
  if (id !== slidesPdfKey(grant.abs, grant.mtimeMs)) {
    fail(deps, 404, "slides_pdf_gone", "幻灯片视图已失效，请重新生成");
    return true;
  }
  try {
    const pdf = await slidesPdfFile(id);
    if (!pdf) {
      res.writeHead(202, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
      res.end("幻灯片还在生成");
      return true;
    }
    const size = (await fs.promises.stat(pdf.file)).size;
    res.writeHead(200, {
      "content-type": "application/pdf",
      "content-length": String(size),
      "content-disposition": 'inline; filename="slides.pdf"',
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    fs.createReadStream(pdf.file).pipe(res);
    return true;
  } catch (err: unknown) {
    const e = err as { code?: string; message?: string };
    fail(deps, 502, asStr(e?.code, "slides_pdf_failed"), asStr(e?.message, String(err)));
    return true;
  }
}
