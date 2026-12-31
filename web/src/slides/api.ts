/**
 * 演示文稿前端 API 封装（复用 `api.ts` 导出的 `req`，不往 `api.ts` 加行数）。
 * 协议类型直接来自 `bridge/src/slides/protocol.ts`（`SHARED_BRIDGE` 白名单共享）。
 */
import { req } from "../api.ts";
import type {
  SlidesMeta,
  SlidesPageWriteOp,
  SlidesSlide,
  SlidesWriteResult,
} from "../../../bridge/src/slides/protocol.ts";

export interface SlidesMetaResponse {
  meta: SlidesMeta;
  mtime: number;
}

export const slidesApi = {
  meta: (token: string) =>
    req<SlidesMetaResponse>("/api/slides/meta", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    }),

  page: (token: string, part: string) =>
    req<{ slide: SlidesSlide }>("/api/slides/page", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, part }),
    }),

  write: (token: string, mtime: number, ops: SlidesPageWriteOp[]) =>
    req<SlidesWriteResult>("/api/slides/write", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, mtime, ops }),
    }),

  mediaUrl: (token: string, key: string) =>
    `/api/slides/media?token=${encodeURIComponent(token)}&key=${encodeURIComponent(key)}`,

  reuseList: (token: string, srcAbs: string) =>
    req<{ format: string; pages: { part: string; title: string; index: number }[] }>("/api/slides/reuse-list", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, srcAbs }),
    }),

  reuse: (
    token: string,
    mtime: number,
    srcAbs: string,
    srcParts: string[],
    afterPart: string | null,
    keepSourceFormatting: boolean,
  ) =>
    req<SlidesWriteResult & { warnings: string[] }>("/api/slides/reuse", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token,
        mtime,
        srcAbs,
        srcParts,
        afterPart,
        keepSourceFormatting,
      }),
    }),

  pdf: (token: string, retry = false) =>
    req<{ id: string; status: "ready" | "pending" | "failed"; error?: string; code?: string; engineLabel?: string }>(
      "/api/slides/pdf",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, retry }),
      },
    ),

  pdfUrl: (id: string, token: string) =>
    `/api/slides/pdf?id=${encodeURIComponent(id)}&token=${encodeURIComponent(token)}`,
};
