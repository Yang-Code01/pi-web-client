/**
 * WPS 文字预览 · 桥端路由：/api/word/docx?token= → 老格式转 docx 后流式回字节。
 * 鉴权/公网拒供镜像 slides-routes 的 grant 模式；读流挂 error（评审 round6 的教训：
 * stat 之后文件被删/占用时关响应，不让 fetch 挂住）。
 */
import type http from "node:http";
import fs from "node:fs";
import { ensureWordDocx, WordConvertError } from "./word-convert.ts";

export interface WordRouteDeps {
  publicReq: boolean;
  resolveGrant: (res: http.ServerResponse, token: string) => Promise<{ abs: string; mtimeMs: number } | null>;
  fail: (res: http.ServerResponse, status: number, code: string, message: string) => void;
}

/** 返回 true = 这条请求已处理。 */
export async function handleWordRoutes(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: WordRouteDeps,
): Promise<boolean> {
  if (url.pathname !== "/api/word/docx") return false;
  if (deps.publicReq) {
    deps.fail(res, 403, "word_public", "通过公网访问时不提供文档内容，回本机操作");
    return true;
  }
  const grant = await deps.resolveGrant(res, url.searchParams.get("token") ?? "");
  if (!grant) return true;
  try {
    const file = await ensureWordDocx(grant.abs, grant.mtimeMs);
    const size = (await fs.promises.stat(file)).size;
    res.writeHead(200, {
      "content-type": "application/octet-stream",
      "content-length": String(size),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    const stream = fs.createReadStream(file);
    stream.on("error", () => {
      if (!res.writableEnded && !res.destroyed) res.destroy();
    });
    // 客户端中途断开时销毁读流，否则 fd 挂到 GC
    res.on("close", () => stream.destroy());
    stream.pipe(res);
  } catch (err) {
    const e = err instanceof WordConvertError ? err : null;
    // 非 WordConvertError 的原始异常（带服务端绝对路径）不进客户端；细节只写日志
    if (!e) console.error("[word] 转换失败:", err);
    deps.fail(
      res,
      e?.code === "word_convert_timeout" ? 504 : 502,
      e?.code ?? "word_convert_failed",
      e?.message ?? "WPS 转换失败（细节见桥日志）",
    );
  }
  return true;
}
