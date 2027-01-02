/**
 * 幻灯片两扇路由（2026-12 第二阶段从 index.ts 搬出，给体积棘轮腾行数）：
 * - /api/slides/pdf    D209 的 PowerPoint PDF 翻页（原样搬，契约不变）
 * - /api/slides/raster WPS kwpsconvert ppt2photo 的逐页栅格（.ppt 的内容来源）
 * - /api/word/docx     WPS 文字预览老格式转 docx（寄居在这里：index.ts 预算零余量，加不了接线）
 * 两条都走 /api/preview 同一张 grant token，公网一律拒（与 D209 同一条隐私口径）。
 */
import fs from "node:fs";
import http from "node:http";
import { slidesPdfFile, slidesPdfKey, slidesPdfStatus } from "./slides/index.ts";
import { ensureRaster, rasterPage } from "./slides-raster.ts";
import { handleWordRoutes } from "./word-routes.ts";

export interface SlidesRouteDeps {
  publicReq: boolean;
  resolveGrant: (res: http.ServerResponse, token: string) => Promise<{ abs: string; mtimeMs: number } | null>;
  fail: (res: http.ServerResponse, status: number, code: string, message: string) => void;
  json: (res: http.ServerResponse, status: number, obj: unknown) => void;
  readBody: (req: http.IncomingMessage) => Promise<Record<string, unknown>>;
}

interface Ctx {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  url: URL;
  deps: SlidesRouteDeps;
}

function bodyOf(b: Record<string, unknown>): { token: string; retry: boolean } {
  return { token: typeof b.token === "string" ? b.token : "", retry: b.retry === true };
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
function errCode(err: unknown): string {
  const c = (err as { code?: unknown } | null)?.code;
  return typeof c === "string" && c ? c : "";
}

function denyPublic(res: http.ServerResponse, deps: SlidesRouteDeps): boolean {
  deps.fail(res, 403, "slides_public", "通过公网访问时不提供演示文稿内容，回本机操作");
  return true;
}

async function pdfPost({ req, res, deps }: Ctx): Promise<boolean> {
  if (deps.publicReq) return denyPublic(res, deps);
  const body = bodyOf(await deps.readBody(req).catch(() => ({})));
  const grant = await deps.resolveGrant(res, body.token);
  if (!grant) return true;
  try {
    deps.json(res, 200, await slidesPdfStatus(grant.abs, grant.mtimeMs, body.retry));
    return true;
  } catch (err) {
    const code = errCode(err) || "slides_pdf_failed";
    deps.fail(res, code === "slides_pdf_powerpoint" ? 503 : 502, code, errMsg(err));
    return true;
  }
}

async function pdfGet({ res, url, deps }: Ctx): Promise<boolean> {
  if (deps.publicReq) return denyPublic(res, deps);
  const grant = await deps.resolveGrant(res, url.searchParams.get("token") ?? "");
  if (!grant) return true;
  const id = url.searchParams.get("id") ?? "";
  if (id !== slidesPdfKey(grant.abs, grant.mtimeMs)) {
    deps.fail(res, 404, "slides_pdf_gone", "幻灯片视图已失效，请重新生成");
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
  } catch (err) {
    const code = errCode(err) || "slides_pdf_failed";
    deps.fail(res, code === "slides_pdf_powerpoint" ? 503 : 502, code, errMsg(err));
    return true;
  }
}

async function rasterPost({ req, res, deps }: Ctx): Promise<boolean> {
  if (deps.publicReq) return denyPublic(res, deps);
  const body = bodyOf(await deps.readBody(req).catch(() => ({})));
  const grant = await deps.resolveGrant(res, body.token);
  if (!grant) return true;
  try {
    const pages = await ensureRaster(grant.abs, grant.mtimeMs);
    deps.json(res, 200, { pages: pages.length });
    return true;
  } catch (err) {
    const code = errCode(err) || "slides_raster_failed";
    deps.fail(res, code === "wps_missing" ? 503 : 502, code, errMsg(err));
    return true;
  }
}

async function rasterGet({ res, url, deps }: Ctx): Promise<boolean> {
  if (deps.publicReq) return denyPublic(res, deps);
  const grant = await deps.resolveGrant(res, url.searchParams.get("token") ?? "");
  if (!grant) return true;
  const n = Number(url.searchParams.get("page") ?? "0");
  const file = n > 0 ? rasterPage(grant.abs, grant.mtimeMs, n) : null;
  if (!file) {
    deps.fail(res, 404, "raster_gone", "这一页还没生成");
    return true;
  }
  let size: number;
  try {
    size = (await fs.promises.stat(file)).size;
  } catch {
    // rasterPage 与 stat 之间文件被清理：走 404 不炸进程
    deps.fail(res, 404, "raster_gone", "这一页还没生成");
    return true;
  }
  res.writeHead(200, {
    "content-type": "image/png",
    "content-length": String(size),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  const stream = fs.createReadStream(file);
  // stat 之后文件可能被 pruneRasterCache 删掉或被占用：不挂 error 时异常落全局兜底，
  // 已发 200 + content-length 的响应不会关，浏览器 fetch 挂住
  stream.on("error", () => {
    if (!res.writableEnded && !res.destroyed) res.destroy();
  });
  stream.pipe(res);
  return true;
}

/** 返回 true = 这条请求已处理。 */
export async function handleSlidesRoutes(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: SlidesRouteDeps,
): Promise<boolean> {
  // WPS 文字预览的字节端点搭这条入口（index.ts 预算零余量，接线只能寄居在这里）
  if (url.pathname === "/api/word/docx")
    return handleWordRoutes(req, res, url, {
      publicReq: deps.publicReq,
      resolveGrant: deps.resolveGrant,
      fail: deps.fail,
    });
  const ctx: Ctx = { req, res, url, deps };
  const key = url.pathname + req.method;
  if (key === "/api/slides/pdfPOST") return pdfPost(ctx);
  if (key === "/api/slides/pdfGET") return pdfGet(ctx);
  if (key === "/api/slides/rasterPOST") return rasterPost(ctx);
  if (key === "/api/slides/rasterGET") return rasterGet(ctx);
  return false;
}
